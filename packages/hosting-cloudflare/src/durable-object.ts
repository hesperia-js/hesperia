import { DurableObject } from "cloudflare:workers";
import { staticAuthorityPayloadCodec, staticAuthorityPolicy } from "hesperia/runtime";
import type {
  CandidateHistoryLink,
  ClosedClosureBindingsV1,
  FreshnessChoice,
  NativeModuleRuntimeV1,
  OperationRow,
  ResolvedInvalidationBudgets,
  StaticGenerationAdmissionResultV1,
  ScopeFenceRow,
} from "hesperia/runtime";
import {
  ConfiguredProviderJobReceiver,
  StaticDurableAuthorityPort,
  captureStaticProjectPolicy,
  snapshotRegenerationBuildObservation,
} from "@hesperia/hosting/internal/provider-runtime";
import type { StaticProjectPolicyCapture } from "@hesperia/hosting/internal/provider-runtime";
import type {
  createFilesystemServerEntry,
  filesystemServerEntryOwner,
  createFilesystemStaticProviderServerEntry,
  captureFilesystemStaticProviderRevisionPolicy,
  filesystemStaticProviderServerEntryOwner,
  FilesystemStaticProviderServerEntryFactoryInputV1,
  RegenerationBuildObservation,
} from "@hesperia/hosting/internal";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  bindCloudflareConfiguredProvider,
  purgeCloudflareArtifacts,
  readCloudflarePayload,
  resolveCloudflareWakeMemberships,
  uploadCloudflareArtifact,
  writeCloudflarePayload,
} from "./static-authority.ts";
import { captureCloudflareGeneratedInvalidationPolicy } from "./startup-policy.ts";
import type { ArtifactCache } from "./worker.ts";

type Runtime = NativeModuleRuntimeV1;
type Driver = Parameters<Runtime["issueConfiguredProviderInstallation"]>[3];
type Configuration = Parameters<Runtime["issueConfiguredProviderInstallation"]>[2];
type ProviderCommand = Exclude<keyof Driver, "configuration">;
type ProviderMethod<K extends ProviderCommand> = Extract<Driver[K], (...args: never[]) => unknown>;
type ProviderInput<K extends ProviderCommand> = Parameters<ProviderMethod<K>>[0];
type ProviderValue<K extends ProviderCommand> = Awaited<ReturnType<ProviderMethod<K>>>;
type ProviderUse<K extends ProviderCommand> = Parameters<ProviderMethod<K>>[1];
type AuthorityReadInput = ProviderInput<"authorityRead">;
type AuthorityReadPlan = AuthorityReadInput["plan"];
type AuthorityReadResult = ProviderValue<"authorityRead">["result"];
type PayloadReadResult = ProviderValue<"payloadRead">["result"];
type SelectorManifestContent = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "selector-manifest" }
>["content"];
type AuthorityPage = Extract<AuthorityReadResult, { readonly kind: "page" }>["page"];
type AuthorityRow = AuthorityPage["rows"][number];
type AppliedSelectorRangeAssociation = Extract<
  AuthorityRow,
  { readonly exactPlanDigest: string; readonly rangeRef: unknown }
>;
type EffectiveIntentRow = Extract<AuthorityRow, { readonly indexState: "pending" | "active" }>;
type SelectorProgressRow = Extract<AuthorityRow, { readonly coveredCount: number }>;
type PublicationRevisionRow = Extract<AuthorityRow, { readonly currentRevision: string }>;
type SupersededRevisionRow = Extract<AuthorityRow, { readonly supersededBy: string }>;
type KeyAssociationRow = Extract<AuthorityRow, { readonly keyEpoch: string }>;
type AuthorityQuery = AuthorityReadPlan["query"];
type AuthorityCommitPlan = Parameters<
  typeof staticAuthorityPolicy.validateAuthorityCommitCapabilities
>[1];
type AuthorityTransitionPlan = Extract<
  AuthorityCommitPlan,
  { readonly kind: "transition" }
>["plan"];
type SelectedGenerationStartSelection = NonNullable<
  Parameters<typeof staticAuthorityPolicy.prepareGenerationStart>[0]["selection"]
>;
type AdmissionCandidateRow = Extract<
  AuthorityRow,
  { readonly candidateSequence: number; readonly lastMutation: unknown }
>;
type CandidateInitializationClosureRow = Extract<
  AuthorityRow,
  { readonly disposition: "not-created" | "candidate-expired" }
>;
type CandidateMutationPlan = Extract<
  AuthorityTransitionPlan,
  {
    readonly kind:
      | "create-admission-candidate"
      | "advance-admission-candidate"
      | "retire-admission-candidate"
      | "retire-admission-candidate-wake"
      | "link-admission-preparation"
      | "expire-unaccepted-candidate";
  }
>;
type CandidateExpiryEvidence = Extract<
  CandidateMutationPlan,
  { readonly kind: "expire-unaccepted-candidate" }
>["expiry"];
type CommitExclusionReceipt = NonNullable<CommitAttemptRow["negativeReceipt"]>;
type AdmissionPreparationPlanRef = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "admission-plan" }
>["ref"];
type CandidateMutationReceipt = Extract<
  NonNullable<CommitAttemptRow["positiveReceipt"]>,
  { readonly candidateId: string }
>;
type SelectedBeginReceipt = Extract<
  NonNullable<CommitAttemptRow["positiveReceipt"]>,
  { readonly kind: "selected-begin" }
>;
type CandidateMutationLocator = AdmissionCandidateRow["lastMutation"];
type AdmissionPreparationContent = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "admission-plan" }
>["content"];
type CandidateEnvelopeContent = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "admission-candidate" }
>["content"];
type CandidateInitializationContent = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "candidate-initialization" }
>["content"];
type CanonicalIntentContent = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "canonical-intent" }
>["content"];
type AttemptRow = Extract<
  AuthorityRow,
  { readonly ownerEpoch: number; readonly progressVersion: number }
>;
type RegenerationRetryStateRow = Extract<
  AuthorityRow,
  { readonly configuredAdditionalAttempts: number }
>;
type AdmissionCommitResult = Exclude<
  Extract<DoAlarmTransactionResult, { readonly kind: "applied" }>["admission"],
  null
>;
type AdmissionAcceptedResult = Extract<AdmissionCommitResult, { readonly kind: "accepted" }>;
type LinkedAdmissionExpiryRead = Parameters<
  typeof staticAuthorityPolicy.planUnacceptedCandidateExpiry
>[0]["linkedAdmission"];
type CloseCandidateInitializationPlan = Extract<
  AuthorityTransitionPlan,
  { readonly kind: "close-candidate-initialization" }
>;
interface AppliedInvalidationAdmissionPlanPreflight {
  readonly planRef: AuthorityCommitPlanRef;
  readonly plan: Extract<AuthorityCommitPlan, { readonly kind: "admission" }>;
  readonly receipt: AdmissionTransitionReceipt;
}
interface CandidateInitializationClosurePreflight {
  readonly initialization: CandidateInitializationContent;
  readonly anchor: RegenerationRequestAnchorContent;
  readonly currentCandidate: CandidatePreflight | null;
  readonly currentKeyRow: KeyAssociationRow | null;
}
type AdmissionTransitionReceipt = AdmissionAcceptedResult["receipt"];
type ExternalStepRow = Extract<
  AuthorityRow,
  { readonly stepId: string; readonly exactTargetDigest: string }
>;
type VariantGenerationRow = Extract<AuthorityRow, { readonly currentGenerationId: string }>;
type VariantPointerRow = Extract<
  AuthorityRow,
  { readonly artifacts: unknown; readonly generationId: string }
>;
type FrozenOutcomeContent = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "frozen-outcomes" }
>["content"];
type ProducerAssociationContent = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "producer-association" }
>["content"];
type FinalizedTagFactsContent = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "raw-finalized-tags" }
>["content"];
type SelectorIndexRow = Extract<AuthorityRow, { readonly selectorDigest: string }>;
type WakeScheduleDecisionInput = Parameters<
  typeof staticAuthorityPolicy.buildWakeScheduleDecisionPlan
>[0];
type InvalidationPurgeExpectedEffectsProjectionInput = Parameters<
  typeof staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects
>[0];
type InvalidationPurgeExpectedEffectsProjection = Extract<
  Awaited<ReturnType<typeof staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects>>,
  { readonly kind: "complete" }
>;
type InvalidationPurgeExpectedEffect =
  InvalidationPurgeExpectedEffectsProjection["effects"][number];
type RequiredPurgeInvalidationSettlementReconciliationInput = Parameters<
  typeof staticAuthorityPolicy.reconcileRequiredPurgeInvalidationSettlement
>[0];
type RequiredPurgeSettlementEvidence = Pick<
  RequiredPurgeInvalidationSettlementReconciliationInput,
  "projectionInput" | "currentScopeRead" | "currentJoinRead" | "stepReads"
>;
type RequiredPurgeStepSettlementRead = RequiredPurgeSettlementEvidence["stepReads"][number];
type InvalidationPurgeStrongRead = RequiredPurgeSettlementEvidence["currentScopeRead"];
type ProviderActionRequestContent = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "provider-request" }
>["content"];
type ProviderReceiptContent = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "provider-receipt" }
>["content"];
type ProviderObservationContent = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "provider-observation" }
>["content"];
type GenerationStartContent = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "generation-start" }
>["content"];
type WakeEnvelopeContent = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "wake-envelope" }
>["content"];
type ExternalStepPreparationPlan = Extract<
  AuthorityTransitionPlan,
  { readonly kind: "prepare-external-step" }
>;
type FullAcceptedClockBinding = Exclude<
  ReturnType<typeof staticAuthorityPolicy.makeRecoveryAcceptedClockBinding>,
  null
>;
interface ExternalStepPreparationPreflight {
  readonly operation: OperationRow;
  readonly attempt: AttemptRow;
  readonly prior: ExternalStepRow | null;
  readonly request: ProviderActionRequestContent;
  readonly anchor: RegenerationRequestAnchorContent | null;
  readonly acceptedOperationClock: FullAcceptedClockBinding | null;
  readonly orphanExclusionFence: number | null;
}
interface ExternalStepStatePreflight {
  readonly operation: OperationRow;
  readonly attempt: AttemptRow;
  readonly row: ExternalStepRow;
  readonly preparation: ExternalStepPreparationPlan;
  readonly receipt: ProviderReceiptContent | null;
  readonly observation: ProviderObservationContent | null;
}
interface WakeMembershipPreflight {
  readonly operation: OperationRow;
  readonly attempt: AttemptRow;
  readonly envelope: WakeEnvelopeContent;
}
interface GenerationStartPreflight {
  readonly operation: OperationRow;
  readonly attempt: AttemptRow;
  readonly start: GenerationStartContent;
  readonly canonicalIntent: CanonicalIntentContent;
  readonly currentGeneration: VariantGenerationRow | null;
  readonly selectedCandidate: AdmissionCandidateRow | null;
  readonly selectedPending:
    | (NonNullable<SelectedGenerationStartSelection["pending"]> & {
        readonly proposalId: string;
      })
    | null;
  readonly revisionVersion: number;
}
interface RecoveryAdmissionPreflight {
  readonly operation: OperationRow;
  readonly originalClock: FullAcceptedClockBinding;
  readonly acceptedClock: Extract<
    AuthorityTransitionPlan,
    { readonly kind: "admit-recovery" }
  >["acceptedClock"];
  readonly nextWakeMembership: WakeMembershipRow;
  readonly nextWake: WakeEnvelopeContent;
}
interface RetentionPreflight {
  readonly operation: OperationRow;
  readonly originalClock: FullAcceptedClockBinding;
}
interface OperationSettlementPreflight {
  readonly operation: OperationRow;
  readonly attempt: AttemptRow;
  readonly outcomes: FrozenOutcomeContent;
  readonly acceptedClock: FullAcceptedClockBinding;
  readonly activationPlan: AuthorityCommitPlan | null;
  readonly requiredPurgeEvidence: RequiredPurgeSettlementEvidence | null;
  readonly requiredPurgeExpectedEffects: InvalidationPurgeExpectedEffectsProjection | null;
  readonly settlementWake: {
    readonly envelopeId: string;
    readonly membership: WakeMembershipRow;
  } | null;
}
interface PublicationPreflight {
  readonly operation: OperationRow;
  readonly attempt: AttemptRow;
  readonly retryState: RegenerationRetryStateRow;
  readonly association: ProducerAssociationContent;
  readonly generationStart: GenerationStartContent;
  readonly rawTagFacts: FinalizedTagFactsContent;
  readonly variantGeneration: VariantGenerationRow;
  readonly pointer: VariantPointerRow | null;
  readonly publicationRevision: PublicationRevisionRow;
  readonly matchedIntentRows: readonly EffectiveIntentRow[];
  readonly matchedSelectorRows: readonly SelectorIndexRow[];
}
interface RefreshWakeSchedulePreflight {
  readonly input: WakeScheduleDecisionInput;
  readonly resolved: readonly {
    readonly envelopeId: string;
    readonly membership: WakeMembershipRow;
    readonly marker: CommitAttemptRow;
    readonly successorId: string | null;
    readonly successor: WakeMembershipRow | null;
  }[];
}
interface PublicationRetryPreflight {
  readonly operation: OperationRow;
  readonly attempt: AttemptRow;
  readonly retryState: RegenerationRetryStateRow;
  readonly reusableOutput: Extract<
    PayloadReadResult,
    { readonly phase: "read"; readonly kind: "producer-association" }
  >["content"];
  readonly failureObservation: ProviderObservationContent;
  readonly publicationStep: ExternalStepRow;
  readonly publicationRequest: ProviderActionRequestContent;
  readonly publicationReceipt: ProviderReceiptContent;
  readonly currentGeneration: VariantGenerationRow;
  readonly currentRevision: Extract<AuthorityRow, { readonly currentRevision: string }>;
  readonly generationStart: GenerationStartContent;
  readonly nextWakeMembership: WakeMembershipRow;
  readonly nextWake: WakeEnvelopeContent;
  readonly priorWakeMembership: WakeMembershipRow;
  readonly priorWake: WakeEnvelopeContent;
}
type NativeTransitionPreflight =
  | { readonly kind: "external-step-preparation"; readonly value: ExternalStepPreparationPreflight }
  | { readonly kind: "external-step-state"; readonly value: ExternalStepStatePreflight }
  | { readonly kind: "wake-membership"; readonly value: WakeMembershipPreflight }
  | { readonly kind: "begin-generation"; readonly value: GenerationStartPreflight }
  | { readonly kind: "admit-recovery"; readonly value: RecoveryAdmissionPreflight }
  | { readonly kind: "operation-settlement"; readonly value: OperationSettlementPreflight }
  | { readonly kind: "publication"; readonly value: PublicationPreflight }
  | { readonly kind: "schedule-publication-retry"; readonly value: PublicationRetryPreflight }
  | { readonly kind: "retention"; readonly value: RetentionPreflight }
  | { readonly kind: "refresh-wake-schedule"; readonly value: RefreshWakeSchedulePreflight }
  | {
      readonly kind: "other-operation";
      readonly operation: OperationRow;
      readonly attempt: AttemptRow;
    };
type AuthorityCommitPlanRead = Extract<
  ProviderValue<"payloadRead">["result"],
  { readonly phase: "read"; readonly kind: "authority-commit-plan" }
>;
type AuthorityCommitPlanRef = AuthorityCommitPlanRead["ref"];
type CommitAttemptRow = Extract<AuthorityRow, { readonly expectedConditionsDigest: string }>;
type AuthorityTransitionResult = ProviderValue<"authorityTransition">["result"];
type AppliedTransition = Extract<AuthorityTransitionResult, { readonly kind: "applied" }>;
type MaterializationReceipt = Extract<
  AuthorityTransitionResult,
  { readonly rangeDigest: string; readonly progressVersion: number }
>;
type DoAlarmTransactionResult = ProviderValue<"doAlarmTransaction">;
async function authorityConditionsDigestMatches(plan: AuthorityCommitPlan): Promise<boolean> {
  try {
    return (
      (await staticAuthorityPolicy.deriveAuthorityExpectedConditionsDigest(plan)) ===
      plan.expectedConditionsDigest
    );
  } catch {
    return false;
  }
}
type PreparedDispatchInput = Extract<
  ProviderInput<"authorityTransition">,
  { readonly kind: "dispatch-prepared" }
>;
type PreparedDispatchFacts = PreparedDispatchInput["facts"];
type PreparedDispatchGate = PreparedDispatchInput["gate"];
type PreparedDispatchToken = PreparedDispatchFacts["dispatch"];
type NativeDoCommand = "authorityTransition" | "admitOperation" | "doAlarmTransaction";
type ResolvedWakeAddition = { readonly membership: WakeMembershipRow; readonly envelopeId: string };
type DoAlarmApplyEffect = NonNullable<AuthorityCommitPlan["doAlarmEffect"]>;
interface PreparedWakeScheduleChange {
  readonly expectedScheduleVersion: number;
  readonly nextScheduleVersion: number;
  readonly nextRowVersion: number;
  readonly nextAlarmAt: number | null;
  readonly additions: readonly ResolvedWakeAddition[];
  readonly removals: readonly string[];
}

interface CandidatePreflight {
  readonly key: KeyAssociationRow["key"];
  readonly candidateId: string;
  readonly candidateSequence: number;
  readonly row: AdmissionCandidateRow;
}
interface AdmissionPreflight {
  readonly candidate: CandidatePreflight;
  readonly initialization: CandidateInitializationContent;
  readonly preparation: AdmissionPreparationContent;
  readonly candidateEnvelope: CandidateEnvelopeContent;
  readonly canonicalIntent: CanonicalIntentContent;
  readonly manifest: SelectorManifestContent;
  readonly canonicalIntentDigest: string;
  readonly initialWakeEnvelopeId: string | null;
}
type RegenerationRequestAnchorContent = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "regeneration-request-anchor" }
>["content"];
interface CandidateMutationPreflight {
  readonly candidate: CandidatePreflight;
  readonly currentCandidate: CandidatePreflight | null;
  readonly initialization: CandidateInitializationContent;
  readonly candidateEnvelope: CandidateEnvelopeContent;
  readonly canonicalIntent: CanonicalIntentContent;
  readonly manifest: SelectorManifestContent;
  readonly preparation: AdmissionPreparationContent | null;
  readonly anchor: RegenerationRequestAnchorContent | null;
  readonly initialWakeEnvelopeId: string | null;
}
interface LocalPreparedDispatchRecord {
  readonly context: ReturnType<Runtime["actualExecutionContextFor"]>;
  readonly preparationUse: ProviderUse<NativeDoCommand>;
  readonly configuration: Configuration;
  readonly command: NativeDoCommand;
  readonly facts: PreparedDispatchFacts;
  readonly planRef: AuthorityCommitPlanRef;
  readonly exactPlanDigest: string;
  readonly action: "apply" | "exclude";
  readonly plan: AuthorityCommitPlan;
  readonly addedWakeMemberships: readonly ResolvedWakeAddition[];
  readonly selectorAssociation: AppliedSelectorRangeAssociation | null;
  readonly initialSelectorProjection: {
    readonly effectiveIntent: EffectiveIntentRow;
    readonly progress: SelectorProgressRow;
  } | null;
  readonly selectorActivationManifest: SelectorManifestContent | null;
  readonly selectorActivationManifestDigest: string | null;
  readonly admissionPreflight: AdmissionPreflight | null;
  readonly candidateMutationPreflight: CandidateMutationPreflight | null;
  readonly initializationClosurePreflight: CandidateInitializationClosurePreflight | null;
  readonly nativeTransitionPreflight: NativeTransitionPreflight | null;
  readonly nativeCall: () => Promise<DoAlarmTransactionResult>;
}
type PreparedAuthorityProgram = Omit<LocalPreparedDispatchRecord, "nativeCall">;
type WakeMembershipRow = Extract<
  AuthorityRow,
  { readonly envelope: unknown; readonly dueAt: number }
>;

type StoredAuthorityRow = {
  readonly row_kind: string;
  readonly row_key: string;
  readonly row_json: string;
};

type StoredWakeMembership = {
  readonly envelope_id: string;
  readonly due_at: number;
  readonly membership_json: string;
};

type StoredWakeSchedule = {
  readonly earliest_due_at: number | null;
  readonly schedule_version: number;
  readonly row_version: number;
};

type StoredAppliedSelectorRange = {
  readonly from_sequence: number;
  readonly association_json: string;
};

interface CursorValue {
  readonly queryKind: Exclude<
    AuthorityQuery["kind"],
    "wake-memberships" | "applied-selector-ranges"
  >;
  readonly rowKind: string;
  readonly rowKey: string;
}

interface WakeCursorValue {
  readonly queryKind: "wake-memberships";
  readonly dueAt: number;
  readonly operationId: string;
  readonly attemptId: string;
  readonly sequence: number;
  readonly envelopeObjectKey: string;
  readonly envelopeId: string;
}

interface AppliedSelectorRangeCursorValue {
  readonly queryKind: "applied-selector-ranges";
  readonly fromSequence: number;
}

interface AuthorityScan {
  readonly rows: readonly AuthorityRow[];
  readonly nextCursor: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function freezeTree<T>(value: T, seen = new WeakSet<object>()): T {
  if (
    typeof value !== "object" ||
    value === null ||
    ArrayBuffer.isView(value) ||
    value instanceof ArrayBuffer
  )
    return value;

  const object = value as object;

  if (seen.has(object)) return value;
  seen.add(object);

  for (const child of Object.values(object)) freezeTree(child, seen);

  return Object.freeze(object) as T;
}
function safeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function sameKeyAddress(left: unknown, right: unknown): boolean {
  return (
    isRecord(left) &&
    isRecord(right) &&
    left.scopeKey === right.scopeKey &&
    left.revision === right.revision &&
    left.keyDigest === right.keyDigest
  );
}
function samePayloadRef(left: unknown, right: unknown): boolean {
  if (!isRecord(left) || !isRecord(right)) return false;

  return (
    left.kind === right.kind &&
    left.objectKey === right.objectKey &&
    left.digest === right.digest &&
    left.byteLength === right.byteLength
  );
}

function sameFreshness(
  left: EffectiveIntentRow["freshness"],
  right: EffectiveIntentRow["freshness"],
): boolean {
  return (
    left.mode === right.mode &&
    (left.mode === "revoke" ||
      (right.mode === "retain-old" && left.finiteStaleWindowMs === right.finiteStaleWindowMs))
  );
}
function encodePart(value: string): string {
  return encodeURIComponent(value);
}

function sortKey(kind: string, ...parts: readonly string[]): string {
  return kind + "#" + parts.map(encodePart).join("#");
}

function queryScopeKey(query: AuthorityQuery): string {
  if (query.kind === "key") return query.key.scopeKey;
  if (query.kind === "selected-pending") return query.address.scopeKey;

  return query.scopeKey;
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";

  for (const byte of bytes) binary += String.fromCharCode(byte);

  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function decodeBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padding = "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(normalized + padding);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);

  return bytes;
}

function encodeCursor(
  value: CursorValue | WakeCursorValue | AppliedSelectorRangeCursorValue,
): string {
  return encodeBase64Url(new TextEncoder().encode(JSON.stringify(value)));
}

function decodeCursor(
  cursor: string | null,
): CursorValue | WakeCursorValue | AppliedSelectorRangeCursorValue | undefined {
  if (cursor === null) return undefined;

  try {
    const value: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(decodeBase64Url(cursor)),
    );

    if (!isRecord(value) || typeof value.queryKind !== "string") return undefined;

    if (
      value.queryKind === "wake-memberships" &&
      safeInteger(value.dueAt) &&
      nonempty(value.operationId) &&
      nonempty(value.attemptId) &&
      safeInteger(value.sequence) &&
      value.sequence >= 1 &&
      nonempty(value.envelopeObjectKey) &&
      nonempty(value.envelopeId)
    )
      return value as unknown as WakeCursorValue;

    if (value.queryKind === "applied-selector-ranges") {
      if (safeInteger(value.fromSequence) && value.fromSequence >= 0)
        return value as unknown as AppliedSelectorRangeCursorValue;

      return undefined;
    }

    if (typeof value.rowKind === "string" && typeof value.rowKey === "string")
      return value as unknown as CursorValue;
  } catch {
    return undefined;
  }

  return undefined;
}

function readAuthorityRow(
  sql: SqlStorage,
  scopeKey: string,
  rowKind: string,
  rowKey: string,
): AuthorityRow | null | undefined {
  const rows = sql
    .exec<StoredAuthorityRow>(
      "SELECT row_kind, row_key, row_json FROM authority_rows WHERE scope_key = ? AND row_kind = ? AND row_key = ?",
      scopeKey,
      rowKind,
      rowKey,
    )
    .toArray();

  if (rows.length === 0) return null;
  if (rows.length !== 1) return undefined;

  return parseAuthorityRow(rows[0]!.row_json, rows[0]!.row_kind, rows[0]!.row_key);
}

function checkedScopeFenceRow(
  row: AuthorityRow | null | undefined,
  scopeKey: string,
): ScopeFenceRow | null | undefined {
  if (row === null || row === undefined) return row;
  return staticAuthorityPayloadCodec.isScopeFenceRow(row) && row.scopeKey === scopeKey
    ? row
    : undefined;
}

function checkedOperationRow(
  row: AuthorityRow | null | undefined,
  scopeKey: string,
  operationId: string,
): OperationRow | null | undefined {
  if (row === null || row === undefined) return row;
  return staticAuthorityPayloadCodec.isOperationRow(row) &&
    row.scopeKey === scopeKey &&
    row.operationId === operationId
    ? row
    : undefined;
}

function readScopeFenceRow(sql: SqlStorage, scopeKey: string): ScopeFenceRow | null | undefined {
  return checkedScopeFenceRow(
    readAuthorityRow(sql, scopeKey, "scope-fence", sortKey("scope-fence")),
    scopeKey,
  );
}

function readOperationRow(
  sql: SqlStorage,
  scopeKey: string,
  operationId: string,
): OperationRow | null | undefined {
  return checkedOperationRow(
    readAuthorityRow(sql, scopeKey, "operation", sortKey("operation", operationId)),
    scopeKey,
    operationId,
  );
}

function writeAuthorityRow(sql: SqlStorage, scopeKey: string, row: AuthorityRow): void {
  if (
    ("winnerCandidateId" in row && row.address.scopeKey !== scopeKey) ||
    ("proposalId" in row && "terminalCommitAttemptId" in row && row.scopeKey !== scopeKey) ||
    ("kind" in row &&
      (row.kind === "selected-reserved" ||
        row.kind === "selected-join" ||
        row.kind === "selected-closed") &&
      row.key.scopeKey !== scopeKey)
  )
    throw new TypeError("Selected authority rows must remain in their configured scope");

  const address = authorityRowAddress(row);

  if (!address || !("rowVersion" in row))
    throw new TypeError("Only addressed, versioned authority rows use this table");

  sql.exec(
    "INSERT INTO authority_rows (scope_key, row_kind, row_key, row_version, row_json) VALUES (?, ?, ?, ?, ?) ON CONFLICT(scope_key, row_kind, row_key) DO UPDATE SET row_version = excluded.row_version, row_json = excluded.row_json",
    scopeKey,
    address.rowKind,
    address.rowKey,
    row.rowVersion,
    JSON.stringify(row),
  );
}

function scopeFence(sql: SqlStorage, scopeKey: string): number | undefined {
  const row = readScopeFenceRow(sql, scopeKey);

  if (row === null) return 0;
  return row?.fence;
}

function readWakeSchedule(
  sql: SqlStorage,
  scopeKey: string,
): StoredWakeSchedule | null | undefined {
  const rows = sql
    .exec<StoredWakeSchedule>(
      "SELECT earliest_due_at, schedule_version, row_version FROM wake_schedule WHERE scope_key = ?",
      scopeKey,
    )
    .toArray();

  if (rows.length === 0) return null;
  if (rows.length !== 1) return undefined;

  const row = rows[0]!;

  return (row.earliest_due_at === null || safeInteger(row.earliest_due_at)) &&
    safeInteger(row.schedule_version) &&
    row.schedule_version >= 0 &&
    safeInteger(row.row_version) &&
    row.row_version >= 0
    ? row
    : undefined;
}

function readWakeMembershipById(
  sql: SqlStorage,
  scopeKey: string,
  envelopeId: string,
): WakeMembershipRow | null | undefined {
  const rows = sql
    .exec<StoredWakeMembership>(
      "SELECT envelope_id, due_at, membership_json FROM wake_memberships WHERE scope_key = ? AND envelope_id = ?",
      scopeKey,
      envelopeId,
    )
    .toArray();

  if (rows.length === 0) return null;
  if (rows.length !== 1) return undefined;

  const row = parseAuthorityRow(rows[0]!.membership_json);

  return row &&
    staticAuthorityPayloadCodec.isWakeMembership(row) &&
    rows[0]!.envelope_id === envelopeId &&
    rows[0]!.due_at === row.dueAt
    ? row
    : undefined;
}

function sameWakeMembership(left: WakeMembershipRow, right: WakeMembershipRow): boolean {
  return (
    samePayloadRef(left.envelope, right.envelope) &&
    left.dueAt === right.dueAt &&
    left.operationId === right.operationId &&
    left.attemptId === right.attemptId &&
    left.sequence === right.sequence &&
    left.rowVersion === right.rowVersion
  );
}

function prepareWakeScheduleChange(
  sql: SqlStorage,
  scopeKey: string,
  effect: DoAlarmApplyEffect,
  additions: readonly ResolvedWakeAddition[],
): PreparedWakeScheduleChange | undefined {
  const schedule = readWakeSchedule(sql, scopeKey);

  if (
    schedule === undefined ||
    (schedule?.schedule_version ?? 0) !== effect.expectedScheduleVersion ||
    effect.expectedScheduleVersion >= Number.MAX_SAFE_INTEGER ||
    effect.add.length !== additions.length
  )
    return undefined;

  const removed = new Set<string>();

  for (const envelopeId of effect.remove) {
    if (!nonempty(envelopeId) || removed.has(envelopeId)) return undefined;

    const membership = readWakeMembershipById(sql, scopeKey, envelopeId);

    if (!membership) return undefined;

    removed.add(envelopeId);
  }

  const added = new Set<string>();

  for (let index = 0; index < additions.length; index++) {
    const addition = additions[index]!;
    const expected = effect.add[index]!;
    const existing = readWakeMembershipById(sql, scopeKey, addition.envelopeId);

    if (
      !nonempty(addition.envelopeId) ||
      added.has(addition.envelopeId) ||
      !sameWakeMembership(addition.membership, expected) ||
      existing !== null
    )
      return undefined;

    added.add(addition.envelopeId);
  }

  const placeholders = effect.remove.map(() => "?").join(", ");
  const query =
    effect.remove.length === 0
      ? "SELECT MIN(due_at) AS earliest_due_at FROM wake_memberships WHERE scope_key = ?"
      : "SELECT MIN(due_at) AS earliest_due_at FROM wake_memberships WHERE scope_key = ? AND envelope_id NOT IN (" +
        placeholders +
        ")";
  const remaining = sql
    .exec<{ readonly earliest_due_at: number | null }>(query, scopeKey, ...effect.remove)
    .toArray();

  if (
    remaining.length !== 1 ||
    (remaining[0]!.earliest_due_at !== null && !safeInteger(remaining[0]!.earliest_due_at))
  )
    return undefined;

  let nextAlarmAt = remaining[0]!.earliest_due_at;

  for (const addition of additions)
    if (nextAlarmAt === null || addition.membership.dueAt < nextAlarmAt)
      nextAlarmAt = addition.membership.dueAt;

  if (nextAlarmAt !== effect.nextAlarmAt) return undefined;

  return {
    expectedScheduleVersion: effect.expectedScheduleVersion,
    nextScheduleVersion: effect.expectedScheduleVersion + 1,
    nextRowVersion: (schedule?.row_version ?? 0) + 1,
    nextAlarmAt,
    additions: Object.freeze([...additions]),
    removals: Object.freeze([...effect.remove]),
  };
}

async function commitWakeScheduleChange(
  storage: DurableObjectStorage,
  sql: SqlStorage,
  scopeKey: string,
  change: PreparedWakeScheduleChange,
): Promise<void> {
  for (const envelopeId of change.removals)
    sql.exec(
      "DELETE FROM wake_memberships WHERE scope_key = ? AND envelope_id = ?",
      scopeKey,
      envelopeId,
    );

  for (const addition of change.additions)
    sql.exec(
      "INSERT INTO wake_memberships (scope_key, envelope_id, due_at, membership_json) VALUES (?, ?, ?, ?)",
      scopeKey,
      addition.envelopeId,
      addition.membership.dueAt,
      JSON.stringify(addition.membership),
    );

  sql.exec(
    "INSERT INTO wake_schedule (scope_key, earliest_due_at, schedule_version, row_version) VALUES (?, ?, ?, ?) ON CONFLICT(scope_key) DO UPDATE SET earliest_due_at = excluded.earliest_due_at, schedule_version = excluded.schedule_version, row_version = excluded.row_version",
    scopeKey,
    change.nextAlarmAt,
    change.nextScheduleVersion,
    change.nextRowVersion,
  );

  if (change.nextAlarmAt === null) await storage.deleteAlarm();
  else await storage.setAlarm(change.nextAlarmAt);
}
function authorityRowAddress(
  row: AuthorityRow,
): { readonly rowKind: string; readonly rowKey: string } | undefined {
  if ("winnerCandidateId" in row && "address" in row)
    return {
      rowKind: "selected-pending",
      rowKey: sortKey(
        "selected-pending",
        staticAuthorityPolicy.deriveSelectedPendingKey(row.address),
      ),
    };

  if ("proposalId" in row && "terminalCommitAttemptId" in row)
    return {
      rowKind: "selected-pre-candidate-closure",
      rowKey: sortKey("selected-pre-candidate-closure", row.proposalId),
    };

  if ("candidateId" in row && "lastMutation" in row)
    return {
      rowKind: "candidate",
      rowKey: sortKey(
        "candidate",
        row.key.revision,
        row.key.keyDigest,
        String(row.candidateSequence),
        row.candidateId,
      ),
    };

  if ("candidateId" in row && "disposition" in row)
    return {
      rowKind: "initialization-closure",
      rowKey: sortKey("initialization-closure", row.candidateId),
    };

  if ("currentRevision" in row)
    return { rowKind: "publication-revision", rowKey: sortKey("publication-revision") };

  if ("supersededBy" in row)
    return { rowKind: "superseded-revision", rowKey: sortKey("superseded-revision", row.revision) };

  if ("keyEpoch" in row)
    return { rowKind: "key", rowKey: sortKey("key", row.key.revision, row.key.keyDigest) };

  if ("initialAttemptId" in row && "canonicalIntent" in row)
    return { rowKind: "operation", rowKey: sortKey("operation", row.operationId) };

  if ("clock" in row && "attemptId" in row)
    return { rowKind: "attempt", rowKey: sortKey("attempt", row.operationId, row.attemptId) };

  if ("configuredAdditionalAttempts" in row)
    return {
      rowKind: "regeneration-retry-state",
      rowKey: sortKey("regeneration-retry-state", row.operationId),
    };

  if ("indexState" in row)
    return { rowKind: "effective-intent", rowKey: sortKey("effective-intent", row.operationId) };

  if ("selectorDigest" in row)
    return {
      rowKind: "selector-index",
      rowKey: sortKey(
        "selector-index",
        row.selectorDigest,
        row.operationId,
        row.selectorSetId,
        String(row.sequence),
      ),
    };

  if ("coveredCount" in row)
    return {
      rowKind: "selector-progress",
      rowKey: sortKey("selector-progress", row.operationId, row.selectorSetId),
    };

  if ("earliestDueAt" in row) return { rowKind: "wake-schedule", rowKey: sortKey("wake-schedule") };

  if ("currentGenerationId" in row)
    return { rowKind: "variant-generation", rowKey: sortKey("variant-generation", row.variantId) };

  if ("artifacts" in row && "generationId" in row)
    return { rowKind: "variant-pointer", rowKey: sortKey("variant-pointer", row.variantId) };

  if ("stepId" in row)
    return { rowKind: "external-step", rowKey: sortKey("external-step", row.stepId) };

  if ("commitAttemptId" in row && "status" in row)
    return { rowKind: "commit-attempt", rowKey: sortKey("commit-attempt", row.commitAttemptId) };

  if ("fence" in row && "scopeKey" in row)
    return { rowKind: "scope-fence", rowKey: sortKey("scope-fence") };

  return undefined;
}

function parseAuthorityRow(
  json: string,
  expectedRowKind?: string,
  expectedRowKey?: string,
): AuthorityRow | undefined {
  try {
    const value: unknown = JSON.parse(json);

    if (!isRecord(value) || !safeInteger(value.rowVersion) || value.rowVersion < 0)
      return undefined;

    if (
      (expectedRowKind === "selected-pending" &&
        !staticAuthorityPayloadCodec.isSelectedPendingRow(value)) ||
      (expectedRowKind === "selected-pre-candidate-closure" &&
        !staticAuthorityPayloadCodec.isSelectedPreCandidateClosureRow(value)) ||
      (expectedRowKind === "key" &&
        "kind" in value &&
        !staticAuthorityPayloadCodec.isSelectedKeyAssociationRow(value))
    )
      return undefined;

    const row = value as unknown as AuthorityRow;

    if (expectedRowKind !== undefined || expectedRowKey !== undefined) {
      const address = authorityRowAddress(row);

      if (!address || address.rowKind !== expectedRowKind || address.rowKey !== expectedRowKey)
        return undefined;
    }

    return row;
  } catch {
    return undefined;
  }
}

function parseAppliedSelectorRange(
  json: string,
):
  | Extract<AuthorityRow, { readonly exactPlanDigest: string; readonly rangeRef: unknown }>
  | undefined {
  try {
    const value: unknown = JSON.parse(json);

    return staticAuthorityPayloadCodec.isAppliedSelectorRangeAssociationRow(value)
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

function writeAppliedSelectorRangeAssociation(
  sql: SqlStorage,
  association: Extract<
    AuthorityRow,
    { readonly exactPlanDigest: string; readonly rangeRef: unknown }
  >,
): boolean {
  if (
    !staticAuthorityPayloadCodec.isAppliedSelectorRangeAssociationRow(association) ||
    !nonempty(association.scopeKey) ||
    !nonempty(association.operationId) ||
    !nonempty(association.selectorSetId)
  )
    return false;

  const existing = sql
    .exec<StoredAppliedSelectorRange>(
      "SELECT from_sequence, association_json FROM applied_selector_ranges WHERE scope_key = ? AND operation_id = ? AND selector_set_id = ? AND from_sequence = ?",
      association.scopeKey,
      association.operationId,
      association.selectorSetId,
      association.fromSequence,
    )
    .toArray();

  if (existing.length > 1) return false;

  if (existing.length === 1) {
    const stored = parseAppliedSelectorRange(existing[0]!.association_json);

    return (
      existing[0]!.from_sequence === association.fromSequence &&
      stored !== undefined &&
      stored.commitAttemptId === association.commitAttemptId &&
      stored.transitionId === association.transitionId &&
      stored.throughSequenceExclusive === association.throughSequenceExclusive &&
      stored.manifestDigest === association.manifestDigest &&
      samePayloadRef(stored.planRef, association.planRef) &&
      stored.exactPlanDigest === association.exactPlanDigest &&
      samePayloadRef(stored.rangeRef, association.rangeRef) &&
      stored.rangeDigest === association.rangeDigest
    );
  }

  try {
    sql.exec(
      "INSERT INTO applied_selector_ranges (scope_key, operation_id, selector_set_id, from_sequence, through_sequence_exclusive, commit_attempt_id, transition_id, association_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      association.scopeKey,
      association.operationId,
      association.selectorSetId,
      association.fromSequence,
      association.throughSequenceExclusive,
      association.commitAttemptId,
      association.transitionId,
      JSON.stringify(association),
    );

    return true;
  } catch {
    return false;
  }
}

function pageAppliedSelectorRanges(
  sql: SqlStorage,
  query: Extract<AuthorityQuery, { readonly kind: "applied-selector-ranges" }>,
  limit: number,
  cursor: AppliedSelectorRangeCursorValue | undefined,
): AuthorityScan | undefined {
  if (
    !nonempty(query.scopeKey) ||
    !nonempty(query.operationId) ||
    !nonempty(query.selectorSetId) ||
    (cursor !== undefined && cursor.queryKind !== query.kind)
  )
    return undefined;

  const stored = cursor
    ? sql
        .exec<StoredAppliedSelectorRange>(
          "SELECT from_sequence, association_json FROM applied_selector_ranges WHERE scope_key = ? AND operation_id = ? AND selector_set_id = ? AND from_sequence > ? ORDER BY from_sequence ASC LIMIT ?",
          query.scopeKey,
          query.operationId,
          query.selectorSetId,
          cursor.fromSequence,
          limit + 1,
        )
        .toArray()
    : sql
        .exec<StoredAppliedSelectorRange>(
          "SELECT from_sequence, association_json FROM applied_selector_ranges WHERE scope_key = ? AND operation_id = ? AND selector_set_id = ? ORDER BY from_sequence ASC LIMIT ?",
          query.scopeKey,
          query.operationId,
          query.selectorSetId,
          limit + 1,
        )
        .toArray();
  const hasMore = stored.length > limit;
  const selected = hasMore ? stored.slice(0, limit) : stored;
  const rows: AuthorityRow[] = [];

  for (const item of selected) {
    const association = parseAppliedSelectorRange(item.association_json);

    if (
      !association ||
      !safeInteger(item.from_sequence) ||
      item.from_sequence !== association.fromSequence ||
      association.scopeKey !== query.scopeKey ||
      association.operationId !== query.operationId ||
      association.selectorSetId !== query.selectorSetId
    )
      return undefined;

    rows.push(association);
  }

  const last = selected[selected.length - 1];

  return {
    rows,
    nextCursor:
      hasMore && last
        ? encodeCursor({ queryKind: query.kind, fromSequence: last.from_sequence })
        : null,
  };
}

function pageRows(
  sql: SqlStorage,
  query: AuthorityQuery,
  limit: number,
  cursor: string | null,
  selectorDigest: string | null,
): AuthorityScan | undefined {
  const decoded = decodeCursor(cursor);

  if (cursor !== null && (!decoded || decoded.queryKind !== query.kind)) return undefined;

  const scopeKey = queryScopeKey(query);

  if (query.kind === "applied-selector-ranges")
    return pageAppliedSelectorRanges(
      sql,
      query,
      limit,
      decoded && decoded.queryKind === "applied-selector-ranges" ? decoded : undefined,
    );

  if (query.kind === "variant-pointers") {
    const pointerCursor = decoded as CursorValue | undefined;

    if (
      pointerCursor &&
      (pointerCursor.rowKind !== "variant-pointer" || !nonempty(pointerCursor.rowKey))
    )
      return undefined;

    const storedPointers = sql
      .exec<StoredAuthorityRow>(
        "SELECT row_kind, row_key, row_json FROM authority_rows WHERE scope_key = ? AND row_kind = ?",
        scopeKey,
        "variant-pointer",
      )
      .toArray();
    const pointers: VariantPointerRow[] = [];

    for (const stored of storedPointers) {
      const row = parseAuthorityRow(stored.row_json, stored.row_kind, stored.row_key);

      if (
        !row ||
        !("artifacts" in row) ||
        !("generationId" in row) ||
        !nonempty(row.variantId) ||
        stored.row_key !== sortKey("variant-pointer", row.variantId)
      )
        return undefined;

      pointers.push(row as VariantPointerRow);
    }

    pointers.sort((left, right) => left.variantId.localeCompare(right.variantId));

    for (let index = 1; index < pointers.length; index++) {
      if (pointers[index - 1]!.variantId.localeCompare(pointers[index]!.variantId) >= 0)
        return undefined;
    }

    const afterVariantId = pointerCursor?.rowKey ?? null;
    const remaining =
      afterVariantId === null
        ? pointers
        : pointers.filter((pointer) => pointer.variantId.localeCompare(afterVariantId) > 0);
    const hasMore = remaining.length > limit;
    const selected = hasMore ? remaining.slice(0, limit) : remaining;
    const last = selected[selected.length - 1];

    return {
      rows: selected,
      nextCursor:
        hasMore && last
          ? encodeCursor({
              queryKind: "variant-pointers",
              rowKind: "variant-pointer",
              rowKey: last.variantId,
            })
          : null,
    };
  }

  if (query.kind === "wake-memberships") {
    if (!safeInteger(query.dueBefore)) return undefined;

    const wakeCursor = decoded as WakeCursorValue | undefined;

    if (
      wakeCursor &&
      (!safeInteger(wakeCursor.dueAt) ||
        !nonempty(wakeCursor.operationId) ||
        !nonempty(wakeCursor.attemptId) ||
        !safeInteger(wakeCursor.sequence) ||
        wakeCursor.sequence < 1 ||
        !nonempty(wakeCursor.envelopeObjectKey) ||
        !nonempty(wakeCursor.envelopeId))
    )
      return undefined;

    const fields = [
      "due_at",
      "json_extract(membership_json, '$.operationId')",
      "json_extract(membership_json, '$.attemptId')",
      "json_extract(membership_json, '$.sequence')",
      "json_extract(membership_json, '$.envelope.objectKey')",
      "envelope_id",
    ];
    const order = fields.join(", ");
    const whereParams: (string | number)[] = [];
    let afterPredicate = "";

    if (wakeCursor) {
      const values: (string | number)[] = [
        wakeCursor.dueAt,
        wakeCursor.operationId,
        wakeCursor.attemptId,
        wakeCursor.sequence,
        wakeCursor.envelopeObjectKey,
        wakeCursor.envelopeId,
      ];
      const terms = fields.map((field, index) => {
        const equalPrefix = fields
          .slice(0, index)
          .map((prior) => prior + " = ?")
          .join(" AND ");

        whereParams.push(...values.slice(0, index), values[index]!);
        return "(" + (equalPrefix ? equalPrefix + " AND " : "") + field + " > ?)";
      });

      afterPredicate = " AND (" + terms.join(" OR ") + ")";
    }

    const rows = sql
      .exec<StoredWakeMembership>(
        "SELECT envelope_id, due_at, membership_json FROM wake_memberships WHERE scope_key = ? AND due_at < ?" +
          afterPredicate +
          " ORDER BY " +
          order +
          " LIMIT ?",
        scopeKey,
        query.dueBefore,
        ...whereParams,
        limit + 1,
      )
      .toArray();
    const parsed: { readonly membership: WakeMembershipRow; readonly envelopeId: string }[] = [];

    for (const stored of rows) {
      const membership = parseAuthorityRow(stored.membership_json);

      if (
        !membership ||
        !staticAuthorityPayloadCodec.isWakeMembership(membership) ||
        !nonempty(stored.envelope_id) ||
        !safeInteger(stored.due_at) ||
        stored.due_at !== membership.dueAt ||
        !nonempty(membership.operationId) ||
        !nonempty(membership.attemptId) ||
        !safeInteger(membership.sequence) ||
        membership.sequence < 1 ||
        !nonempty(membership.envelope.objectKey)
      )
        return undefined;

      parsed.push({ membership, envelopeId: stored.envelope_id });
    }

    const compare = (left: WakeMembershipRow, right: WakeMembershipRow): number => {
      if (left.dueAt !== right.dueAt) return left.dueAt - right.dueAt;

      if (left.operationId !== right.operationId)
        return left.operationId < right.operationId ? -1 : 1;

      if (left.attemptId !== right.attemptId) return left.attemptId < right.attemptId ? -1 : 1;
      if (left.sequence !== right.sequence) return left.sequence - right.sequence;
      const leftKey = left.envelope.objectKey;
      const rightKey = right.envelope.objectKey;

      return leftKey === rightKey ? 0 : leftKey < rightKey ? -1 : 1;
    };

    for (let index = 1; index < parsed.length; index++) {
      if (compare(parsed[index - 1]!.membership, parsed[index]!.membership) > 0) return undefined;
    }

    const hasMore = parsed.length > limit;
    const selected = hasMore ? parsed.slice(0, limit) : parsed;
    const last = selected[selected.length - 1];

    return {
      rows: selected.map((entry) => entry.membership),
      nextCursor:
        hasMore && last
          ? encodeCursor({
              queryKind: "wake-memberships",
              dueAt: last.membership.dueAt,
              operationId: last.membership.operationId,
              attemptId: last.membership.attemptId,
              sequence: last.membership.sequence,
              envelopeObjectKey: last.membership.envelope.objectKey,
              envelopeId: last.envelopeId,
            })
          : null,
    };
  }

  const exact = exactAuthorityRowKey(query);
  const prefix = prefixAuthorityRowKey(query, selectorDigest);

  if (query.kind === "join-live") {
    if (cursor !== null || limit < 2) return undefined;

    const operation = sql
      .exec<StoredAuthorityRow>(
        "SELECT row_kind, row_key, row_json FROM authority_rows WHERE scope_key = ? AND row_kind = ? AND row_key = ?",
        scopeKey,
        "operation",
        sortKey("operation", query.operationId),
      )
      .toArray();
    const attempt = sql
      .exec<StoredAuthorityRow>(
        "SELECT row_kind, row_key, row_json FROM authority_rows WHERE scope_key = ? AND row_kind = ? AND row_key = ?",
        scopeKey,
        "attempt",
        sortKey("attempt", query.operationId, query.attemptId),
      )
      .toArray();

    if (operation.length > 1 || attempt.length > 1) return undefined;

    const rows: AuthorityRow[] = [];

    const storedOperation = operation[0];

    if (storedOperation) {
      const row = checkedOperationRow(
        parseAuthorityRow(
          storedOperation.row_json,
          storedOperation.row_kind,
          storedOperation.row_key,
        ),
        scopeKey,
        query.operationId,
      );

      if (!row) return undefined;
      rows.push(row);
    }

    const storedAttempt = attempt[0];

    if (storedAttempt) {
      const row = parseAuthorityRow(
        storedAttempt.row_json,
        storedAttempt.row_kind,
        storedAttempt.row_key,
      );

      if (!row) return undefined;
      rows.push(row);
    }

    return { rows, nextCursor: null };
  }

  if (exact !== null) {
    if (cursor !== null) return undefined;
    const stored = sql
      .exec<StoredAuthorityRow>(
        "SELECT row_kind, row_key, row_json FROM authority_rows WHERE scope_key = ? AND row_kind = ? AND row_key = ?",
        scopeKey,
        exact.rowKind,
        exact.rowKey,
      )
      .toArray();

    if (stored.length > 1) return undefined;
    if (stored.length === 0) return { rows: [], nextCursor: null };

    const row = parseAuthorityRow(stored[0]!.row_json, stored[0]!.row_kind, stored[0]!.row_key);

    if (!row) return undefined;
    if (query.kind === "scope-fence" && !checkedScopeFenceRow(row, scopeKey)) return undefined;

    if (query.kind === "operation" && !checkedOperationRow(row, scopeKey, query.operationId))
      return undefined;

    if (
      query.kind === "key" &&
      "kind" in row &&
      (!staticAuthorityPayloadCodec.isSelectedKeyAssociationRow(row) ||
        !("key" in row) ||
        !sameKeyAddress(row.key, query.key) ||
        !samePayloadRef(row.key.keyBytes, query.key.keyBytes))
    )
      return undefined;

    if (
      query.kind === "selected-pending" &&
      (!staticAuthorityPayloadCodec.isSelectedPendingRow(row) ||
        row.address.scopeKey !== query.address.scopeKey ||
        row.address.revision !== query.address.revision ||
        row.address.compatibilityDigest !== query.address.compatibilityDigest ||
        !samePayloadRef(row.address.selectedRow, query.address.selectedRow))
    )
      return undefined;

    if (
      query.kind === "selected-pre-candidate-closure" &&
      (!staticAuthorityPayloadCodec.isSelectedPreCandidateClosureRow(row) ||
        row.scopeKey !== query.scopeKey ||
        row.proposalId !== query.proposalId)
    )
      return undefined;

    return {
      rows: [row],
      nextCursor: null,
    };
  }

  const after = decoded as CursorValue | undefined;
  const params: (string | number)[] = [scopeKey];
  let where = "scope_key = ?";

  if (query.kind === "selector" && prefix === null) return undefined;
  if (after && (!nonempty(after.rowKind) || !nonempty(after.rowKey))) return undefined;

  if (
    after &&
    (query.kind === "pending-intents" || query.kind === "active-intents") &&
    (after.rowKind !== "effective-intent" || !after.rowKey.startsWith("effective-intent#"))
  )
    return undefined;

  if (prefix !== null) {
    if (
      after &&
      (after.rowKind !== prefix.rowKind || !after.rowKey.startsWith(prefix.rowKeyPrefix))
    )
      return undefined;

    where += " AND row_kind = ? AND substr(row_key, 1, length(?)) = ?";
    params.push(prefix.rowKind, prefix.rowKeyPrefix, prefix.rowKeyPrefix);

    if (after) {
      where += " AND row_key > ?";
      params.push(after.rowKey);
    }
  } else if (after) {
    where += " AND (row_kind > ? OR (row_kind = ? AND row_key > ?))";
    params.push(after.rowKind, after.rowKind, after.rowKey);
  }

  if (query.kind === "pending-intents" || query.kind === "active-intents") {
    where += " AND row_kind = ?";
    params.push("effective-intent");
  }

  const stored = sql
    .exec<StoredAuthorityRow>(
      "SELECT row_kind, row_key, row_json FROM authority_rows WHERE " +
        where +
        " ORDER BY row_kind ASC, row_key ASC LIMIT ?",
      ...params,
      limit + 1,
    )
    .toArray();
  const hasMore = stored.length > limit;
  const selected = hasMore ? stored.slice(0, limit) : stored;
  const result: AuthorityRow[] = [];

  for (const item of selected) {
    const row = parseAuthorityRow(item.row_json, item.row_kind, item.row_key);

    if (!row) return undefined;

    if (
      (query.kind === "pending-intents" || query.kind === "active-intents") &&
      (!("indexState" in row) ||
        row.indexState !== (query.kind === "pending-intents" ? "pending" : "active"))
    )
      continue;

    if (query.kind === "variant" && (!("variantId" in row) || row.variantId !== query.variantId))
      continue;

    result.push(row);
  }

  const last = selected[selected.length - 1];

  return {
    rows: result,
    nextCursor:
      hasMore && last
        ? encodeCursor({
            queryKind: query.kind,
            rowKind: last.row_kind,
            rowKey: last.row_key,
          })
        : null,
  };
}

function readCurrentCandidateByKey(
  sql: SqlStorage,
  scopeKey: string,
  key: KeyAssociationRow["key"],
): CandidatePreflight | null | undefined {
  let cursor: string | null = null;
  let latest: CandidatePreflight | null = null;
  const sequences = new Set<number>();

  for (;;) {
    const page = pageRows(sql, { kind: "candidate-by-key", scopeKey, key }, 128, cursor, null);

    if (!page) return undefined;

    for (const row of page.rows) {
      if (
        !("candidateId" in row) ||
        !("candidateSequence" in row) ||
        !("lastMutation" in row) ||
        !sameKeyAddress(row.key, key) ||
        !Number.isSafeInteger(row.candidateSequence) ||
        row.candidateSequence < 1 ||
        sequences.has(row.candidateSequence)
      )
        return undefined;

      sequences.add(row.candidateSequence);
      const candidate = row as AdmissionCandidateRow;

      if (!latest || candidate.candidateSequence > latest.candidateSequence)
        latest = {
          key,
          candidateId: candidate.candidateId,
          candidateSequence: candidate.candidateSequence,
          row: candidate,
        };
    }

    if (page.nextCursor === null) return latest;
    cursor = page.nextCursor;
  }
}

interface VerifiedCandidateHistory {
  readonly fence: number;
  readonly rows: readonly CandidatePreflight[];
  readonly latest: CandidatePreflight | null;
}

async function readVerifiedCandidateHistory(
  sql: SqlStorage,
  configuration: Configuration,
  bucket: R2Bucket,
  scopeKey: string,
  key: KeyAssociationRow["key"],
  use: ProviderUse<NativeDoCommand>,
): Promise<VerifiedCandidateHistory | undefined> {
  const initialFence = scopeFence(sql, scopeKey);

  if (initialFence === undefined || key.scopeKey !== scopeKey) return undefined;
  const keyResult = await readCloudflarePayload(
    configuration,
    bucket,
    {
      plan: {
        phase: "read-sealed",
        kind: "idempotency-key",
        scopeKey,
        ref: key.keyBytes,
      },
    },
    use,
  );

  if (
    keyResult.result.kind !== "idempotency-key" ||
    !samePayloadRef(keyResult.result.ref, key.keyBytes) ||
    !(keyResult.result.content instanceof Uint8Array)
  )
    return undefined;

  const storedKeyBytes = keyResult.result.content.slice();
  const sameHistoryKey = (value: unknown): boolean =>
    isRecord(value) && sameKeyAddress(value, key) && samePayloadRef(value.keyBytes, key.keyBytes);
  const sameOptionalRef = (left: unknown, right: unknown): boolean =>
    left === null && right === null ? true : samePayloadRef(left, right);
  const normalizedReplacement = (value: CandidateInitializationContent["replacement"]) =>
    value.kind === "full-expiry"
      ? { ...value, fullExpiry: { ...value.fullExpiry, expectedFence: 0 } }
      : value;

  const scan = (): readonly CandidatePreflight[] | undefined => {
    const rows: CandidatePreflight[] = [];
    let cursor: string | null = null;

    for (;;) {
      const page = pageRows(sql, { kind: "candidate-by-key", scopeKey, key }, 128, cursor, null);

      if (!page) return undefined;

      for (const value of page.rows) {
        if (
          !staticAuthorityPayloadCodec.isAdmissionCandidateRow(value) ||
          !sameHistoryKey(value.key) ||
          !Number.isSafeInteger(value.candidateSequence) ||
          value.candidateSequence < 1
        )
          return undefined;

        rows.push({
          key,
          candidateId: value.candidateId,
          candidateSequence: value.candidateSequence,
          row: value,
        });
      }

      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }

    rows.sort((left, right) => left.candidateSequence - right.candidateSequence);

    if (
      rows.some(
        (candidate, index) =>
          index > 0 && candidate.candidateSequence === rows[index - 1]!.candidateSequence,
      )
    )
      return undefined;

    return rows;
  };

  const rows = scan();

  if (!rows) return undefined;

  const linksByCandidate = new Map<string, CandidateHistoryLink[]>();
  const createBasesByCandidate = new Map<
    string,
    Extract<CandidateMutationPlan, { readonly kind: "create-admission-candidate" }>["replacement"]
  >();
  const closuresBySequence = new Map<number, CandidateInitializationClosureRow>();
  const closurePreviousCandidates = new Map<number, CandidateHistoryLink | null>();

  const verifyClosure = async (
    closure: NonNullable<CandidateInitializationContent["priorInitializationClosure"]>,
    expectedSequence: number,
  ): Promise<CandidateInitializationContent | undefined> => {
    const closureRow = closure.row;

    if (
      !initializationClosureMatches(sql, scopeKey, closureRow) ||
      !sameHistoryKey(closureRow.key) ||
      closureRow.rowVersion !== 1 ||
      closureRow.terminalCommitAttemptId !== closure.receipt.commitAttemptId ||
      !samePayloadRef(closureRow.initialization, closureRow.expiry.initialization)
    )
      return undefined;

    const priorResult = await readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "candidate-initialization",
          scopeKey,
          ref: closureRow.initialization,
        },
      },
      use,
    );

    if (
      priorResult.result.kind !== "candidate-initialization" ||
      !samePayloadRef(priorResult.result.ref, closureRow.initialization)
    )
      return undefined;

    const prior = priorResult.result.content;
    let priorIdentity: ReturnType<typeof staticAuthorityPolicy.deriveCandidateIdentity>;

    try {
      priorIdentity = staticAuthorityPolicy.deriveCandidateIdentity(prior.basis);
    } catch {
      return undefined;
    }

    if (
      !sameHistoryKey(prior.basis.key) ||
      prior.basis.candidateSequence !== expectedSequence ||
      prior.identity.candidateId !== priorIdentity.candidateId ||
      prior.identity.operationId !== priorIdentity.operationId ||
      prior.identity.initialAttemptId !== priorIdentity.initialAttemptId ||
      closureRow.candidateId !== priorIdentity.candidateId ||
      closureRow.expiry.operationId !== priorIdentity.operationId ||
      prior.request.kind !== "regeneration" ||
      closureRow.expiry.outcome !== "timed-out-before-admission" ||
      !samePolicyInstant(closureRow.expiry.fixedDeadline, prior.request.anchor.fixedDeadline) ||
      closureRow.expiry.observedAt.epochMs < closureRow.expiry.fixedDeadline.epochMs
    )
      return undefined;

    const anchorResult = await readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "regeneration-request-anchor",
          scopeKey,
          ref: closureRow.expiry.requestAnchor,
        },
      },
      use,
    );

    if (
      anchorResult.result.kind !== "regeneration-request-anchor" ||
      !samePayloadRef(anchorResult.result.ref, closureRow.expiry.requestAnchor) ||
      !(await sameAuthorityValue(anchorResult.result.content, prior.request.anchor))
    )
      return undefined;

    const marker = readAuthorityRow(
      sql,
      scopeKey,
      "commit-attempt",
      sortKey("commit-attempt", closureRow.terminalCommitAttemptId),
    );

    if (
      !staticAuthorityPayloadCodec.isCommitAttemptRow(marker) ||
      marker.scopeKey !== scopeKey ||
      marker.status !== "applied" ||
      marker.negativeReceipt !== null ||
      marker.exactPlanDigest !== marker.plan.digest ||
      closure.receipt.transitionId !== marker.transitionId ||
      closure.receipt.commitAttemptId !== marker.commitAttemptId ||
      !samePayloadRef(closure.receipt.plan, marker.plan) ||
      closure.receipt.exactPlanDigest !== marker.exactPlanDigest ||
      !(await sameAuthorityValue(marker.positiveReceipt, closure.receipt))
    )
      return undefined;

    const planResult = await readCloudflarePayload(
      configuration,
      bucket,
      { plan: { phase: "read-sealed", kind: "authority-commit-plan", scopeKey, ref: marker.plan } },
      use,
    );

    if (
      planResult.result.kind !== "authority-commit-plan" ||
      !samePayloadRef(planResult.result.ref, marker.plan)
    )
      return undefined;

    const plan = planResult.result.content;

    if (
      plan.kind !== "transition" ||
      plan.commitAttemptId !== marker.commitAttemptId ||
      plan.transitionId !== marker.transitionId ||
      plan.expectedConditionsDigest !== marker.expectedConditionsDigest ||
      !(await authorityConditionsDigestMatches(plan))
    )
      return undefined;

    if (closureRow.disposition === "not-created") {
      if (
        closureRow.candidateHistory !== null ||
        plan.plan.kind !== "close-candidate-initialization" ||
        !("candidateMutation" in closure.receipt) ||
        closure.receipt.candidateMutation !== null ||
        closure.receipt.operationId !== null ||
        closure.receipt.status !== "applied" ||
        closure.receipt.rowVersion !== marker.rowVersion ||
        closure.receipt.resultingFence !== plan.plan.expectedFence + 1 ||
        marker.expectedFence !== plan.plan.expectedFence ||
        !samePayloadRef(plan.plan.initialization, closureRow.initialization) ||
        !sameExpiryEvidence(plan.plan.expiry, closureRow.expiry)
      )
        return undefined;

      const close = plan.plan;
      let closureIdentity: ReturnType<
        typeof staticAuthorityPolicy.deriveInitializationClosureIdentity
      >;

      try {
        closureIdentity = staticAuthorityPolicy.deriveInitializationClosureIdentity(
          prior.basis,
          close.resolutionSequence,
        );
      } catch {
        return undefined;
      }

      if (
        closureIdentity.transitionId !== marker.transitionId ||
        closureIdentity.commitAttemptId !== marker.commitAttemptId
      )
        return undefined;

      const rebuilt = staticAuthorityPolicy.makeCloseCandidateInitializationPlan({
        basis: prior.basis,
        initialization: close.initialization,
        record: prior,
        expiry: close.expiry,
        resolutionSequence: close.resolutionSequence,
        createAttemptSequence: close.createAttemptSequence,
        anchor: anchorResult.result.content,
        anchorRef: close.expiry.requestAnchor,
        excludedCreatePrefix: close.excludedCreatePrefix,
        createAttempt: close.createAttempt,
        expectedCurrentCandidate: close.expectedCurrentCandidate,
        expectedKeyRowVersion: close.expectedKeyRowVersion,
        expectedFence: close.expectedFence,
      });

      if (!rebuilt || !(await sameAuthorityValue(rebuilt, close))) return undefined;
      const matchesPriorCreate = (value: AuthorityCommitPlan, sequence: number): boolean => {
        if (value.kind !== "transition" || value.plan.kind !== "create-admission-candidate")
          return false;

        const create = value.plan;
        const physical = staticAuthorityPolicy.deriveCandidateCreateAttemptIdentity(
          prior.basis,
          sequence,
        );
        const previous =
          sequence === 1
            ? null
            : staticAuthorityPolicy.deriveCandidateCreateAttemptIdentity(prior.basis, sequence - 1)
                .commitAttemptId;

        return (
          value.scopeKey === scopeKey &&
          value.transitionId === physical.transitionId &&
          value.commitAttemptId === physical.commitAttemptId &&
          create.scopeKey === scopeKey &&
          create.publicationRevision === key.revision &&
          create.expectedInitializationClosureVersion === null &&
          create.transitionId === physical.transitionId &&
          create.commitAttemptId === physical.commitAttemptId &&
          create.physicalAttempt.physicalSequence === sequence &&
          create.physicalAttempt.transitionId === physical.transitionId &&
          create.physicalAttempt.commitAttemptId === physical.commitAttemptId &&
          create.supersedesCreateCommitAttemptId === previous &&
          sameHistoryKey(create.key) &&
          samePayloadRef(create.initialization, closureRow.initialization) &&
          create.candidate.candidateId === priorIdentity.candidateId &&
          create.candidate.candidateSequence === expectedSequence &&
          create.candidate.operationId === priorIdentity.operationId &&
          create.candidate.initialAttemptId === priorIdentity.initialAttemptId &&
          create.candidate.admissionAttemptSequence === priorIdentity.admissionAttemptSequence &&
          create.candidate.admissionTransitionId === priorIdentity.admissionTransitionId &&
          create.candidate.admissionCommitAttemptId === priorIdentity.admissionCommitAttemptId &&
          create.candidate.candidateCreateAttemptSequence === sequence &&
          create.candidate.candidateCreateTransitionId === physical.transitionId &&
          create.candidate.candidateCreateCommitAttemptId === physical.commitAttemptId &&
          create.candidate.rowVersion === 1 &&
          create.candidate.fence === create.expectedFence + 1 &&
          create.candidate.state === "prepared" &&
          create.candidate.expiry === null &&
          create.candidate.lastMutation.mutationKind === "create-candidate" &&
          create.candidate.lastMutation.mutationSequence === 0 &&
          create.candidate.lastMutation.priorCandidateVersion === null &&
          create.candidate.lastMutation.candidateRowVersion === 1 &&
          create.candidate.lastMutation.transitionId === physical.transitionId &&
          create.candidate.lastMutation.commitAttemptId === physical.commitAttemptId &&
          sameHistoryKey(create.candidate.key) &&
          samePayloadRef(create.candidate.initialization, closureRow.initialization) &&
          samePayloadRef(create.candidate.canonicalIntent, prior.canonicalIntent) &&
          samePayloadRef(create.candidate.selectorManifest, prior.selectorManifest) &&
          samePayloadRef(
            create.candidate.regenerationRequestAnchor,
            closureRow.expiry.requestAnchor,
          ) &&
          sameStoredAuthorityJson(create.candidate.selectedDecision, prior.selectedDecision)
        );
      };
      let previousCreateExclusionFence: number | null = null;

      for (let sequence = 1; sequence <= close.excludedCreatePrefix.length; sequence++) {
        const expected = staticAuthorityPolicy.deriveCandidateCreateAttemptIdentity(
          prior.basis,
          sequence,
        );
        const excluded = await readExcludedCommitPlan(
          sql,
          configuration,
          bucket,
          scopeKey,
          expected.commitAttemptId,
          use,
        );

        if (
          !excluded ||
          excluded.plan.kind !== "transition" ||
          excluded.plan.plan.kind !== "create-admission-candidate" ||
          !matchesPriorCreate(excluded.plan, sequence) ||
          excluded.marker.expectedFence !== excluded.plan.plan.expectedFence ||
          excluded.receipt.rowVersion !== excluded.marker.rowVersion ||
          excluded.receipt.operationId !== null ||
          excluded.receipt.resultingFence < excluded.plan.plan.expectedFence ||
          excluded.receipt.resultingFence > close.expectedFence ||
          (previousCreateExclusionFence !== null &&
            excluded.plan.plan.expectedFence < previousCreateExclusionFence) ||
          !(await sameAuthorityValue(excluded.receipt, close.excludedCreatePrefix[sequence - 1]))
        )
          return undefined;

        previousCreateExclusionFence = excluded.receipt.resultingFence;
      }

      if (close.createAttempt.kind === "prepared") {
        const prepared = await readCloudflarePayload(
          configuration,
          bucket,
          {
            plan: {
              phase: "read-sealed",
              kind: "authority-commit-plan",
              scopeKey,
              ref: close.createAttempt.plan,
            },
          },
          use,
        );

        if (
          prepared.result.kind !== "authority-commit-plan" ||
          !samePayloadRef(prepared.result.ref, close.createAttempt.plan) ||
          close.createAttempt.exactPlanDigest !== close.createAttempt.plan.digest ||
          prepared.result.content.kind !== "transition" ||
          prepared.result.content.plan.kind !== "create-admission-candidate" ||
          prepared.result.content.commitAttemptId !== close.createAttempt.commitAttemptId ||
          !matchesPriorCreate(prepared.result.content, close.createAttemptSequence) ||
          (previousCreateExclusionFence !== null &&
            prepared.result.content.plan.expectedFence < previousCreateExclusionFence) ||
          !(await authorityConditionsDigestMatches(prepared.result.content))
        )
          return undefined;
      }

      if (close.createAttempt.kind === "excluded") {
        const excluded = await readExcludedCommitPlan(
          sql,
          configuration,
          bucket,
          scopeKey,
          close.createAttempt.receipt.commitAttemptId,
          use,
        );

        if (
          !excluded ||
          excluded.plan.kind !== "transition" ||
          excluded.plan.plan.kind !== "create-admission-candidate" ||
          !matchesPriorCreate(excluded.plan, close.createAttemptSequence) ||
          excluded.marker.expectedFence !== excluded.plan.plan.expectedFence ||
          excluded.receipt.rowVersion !== excluded.marker.rowVersion ||
          excluded.receipt.operationId !== null ||
          excluded.receipt.resultingFence < excluded.plan.plan.expectedFence ||
          excluded.receipt.resultingFence > close.expectedFence ||
          (previousCreateExclusionFence !== null &&
            excluded.plan.plan.expectedFence < previousCreateExclusionFence) ||
          !(await sameAuthorityValue(excluded.receipt, close.createAttempt.receipt))
        )
          return undefined;
      }

      closurePreviousCandidates.set(expectedSequence, close.expectedCurrentCandidate);

      for (let sequence = 1; sequence < close.resolutionSequence; sequence++) {
        const expected = staticAuthorityPolicy.deriveInitializationClosureIdentity(
          prior.basis,
          sequence,
        );
        const excluded = await readExcludedCommitPlan(
          sql,
          configuration,
          bucket,
          scopeKey,
          expected.commitAttemptId,
          use,
        );

        if (
          !excluded ||
          excluded.plan.kind !== "transition" ||
          excluded.plan.plan.kind !== "close-candidate-initialization" ||
          excluded.plan.transitionId !== expected.transitionId ||
          excluded.plan.plan.resolutionSequence !== sequence ||
          excluded.marker.expectedFence !== excluded.plan.plan.expectedFence ||
          excluded.receipt.rowVersion !== excluded.marker.rowVersion ||
          excluded.receipt.operationId !== null ||
          excluded.receipt.resultingFence !== excluded.plan.plan.expectedFence ||
          excluded.receipt.resultingFence > close.expectedFence ||
          !samePayloadRef(excluded.plan.plan.initialization, close.initialization) ||
          !samePayloadRef(excluded.plan.plan.expiry.initialization, close.initialization) ||
          !samePayloadRef(excluded.plan.plan.expiry.requestAnchor, close.expiry.requestAnchor) ||
          excluded.plan.plan.expiry.operationId !== priorIdentity.operationId ||
          excluded.plan.plan.expiry.outcome !== close.expiry.outcome ||
          !samePolicyInstant(excluded.plan.plan.expiry.fixedDeadline, close.expiry.fixedDeadline) ||
          excluded.plan.plan.expiry.observedAt.epochMs <
            excluded.plan.plan.expiry.fixedDeadline.epochMs
        )
          return undefined;
      }
    } else {
      const history = closureRow.candidateHistory;

      if (
        history === null ||
        !("mutationKind" in closure.receipt) ||
        (plan.plan.kind !== "expire-unaccepted-candidate" &&
          plan.plan.kind !== "retire-admission-candidate") ||
        (plan.plan.kind === "expire-unaccepted-candidate"
          ? closure.receipt.mutationKind !== "expire-candidate" ||
            !samePayloadRef(plan.plan.initialization, closureRow.initialization)
          : closure.receipt.mutationKind !== "retire-candidate") ||
        plan.plan.candidateId !== priorIdentity.candidateId ||
        !sameHistoryKey(plan.plan.key) ||
        plan.plan.expectedCandidateVersion + 1 !== closure.receipt.candidateRowVersion ||
        plan.plan.mutationSequence !== closure.receipt.mutationSequence ||
        closure.receipt.candidateId !== priorIdentity.candidateId ||
        closure.receipt.candidateState !== "excluded" ||
        !sameExpiryEvidence(closure.receipt.expiry, closureRow.expiry) ||
        !sameExpiryEvidence(plan.plan.expiry, closureRow.expiry) ||
        history.candidateId !== priorIdentity.candidateId ||
        history.candidateSequence !== expectedSequence ||
        history.candidateRowVersion !== closure.receipt.candidateRowVersion ||
        history.lastMutation.priorCandidateVersion !== plan.plan.expectedCandidateVersion ||
        history.lastMutation.candidateRowVersion !== closure.receipt.candidateRowVersion ||
        history.lastMutation.commitAttemptId !== closure.receipt.commitAttemptId ||
        history.lastMutation.transitionId !== closure.receipt.transitionId ||
        history.lastMutation.mutationKind !== closure.receipt.mutationKind ||
        history.lastMutation.mutationSequence !== closure.receipt.mutationSequence ||
        marker.expectedFence !== plan.plan.expectedFence ||
        closure.receipt.resultingFence !== plan.plan.expectedFence + 1
      )
        return undefined;
    }

    const existing = closuresBySequence.get(expectedSequence);

    if (existing && !(await sameAuthorityValue(existing, closureRow))) return undefined;
    closuresBySequence.set(expectedSequence, closureRow);
    return prior;
  };

  for (const candidate of rows) {
    const row = candidate.row;
    const rowKeyResult = await readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "idempotency-key",
          scopeKey,
          ref: row.key.keyBytes,
        },
      },
      use,
    );

    if (
      rowKeyResult.result.kind !== "idempotency-key" ||
      !samePayloadRef(rowKeyResult.result.ref, row.key.keyBytes) ||
      !(rowKeyResult.result.content instanceof Uint8Array) ||
      !sameByteArrays(rowKeyResult.result.content, storedKeyBytes) ||
      row.candidateId !== candidate.candidateId ||
      row.candidateSequence !== candidate.candidateSequence ||
      row.rowVersion !== row.lastMutation.candidateRowVersion ||
      row.lastMutation.mutationSequence + 1 !== row.rowVersion ||
      !Number.isSafeInteger(row.candidateCreateAttemptSequence) ||
      row.candidateCreateAttemptSequence < 1
    )
      return undefined;

    const initializationResult = await readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "candidate-initialization",
          scopeKey,
          ref: row.initialization,
        },
      },
      use,
    );

    if (
      initializationResult.result.kind !== "candidate-initialization" ||
      !samePayloadRef(initializationResult.result.ref, row.initialization)
    )
      return undefined;

    const initialization = initializationResult.result.content;
    let closure = initialization.priorInitializationClosure;
    let priorSequence = row.candidateSequence - 1;

    while (closure !== null) {
      if (priorSequence < 1) return undefined;
      const prior = await verifyClosure(closure, priorSequence);

      if (!prior) return undefined;
      closure = prior.priorInitializationClosure;
      priorSequence -= 1;
    }

    let identity: ReturnType<typeof staticAuthorityPolicy.deriveCandidateIdentity>;

    try {
      identity = staticAuthorityPolicy.deriveCandidateIdentity(initialization.basis);
    } catch {
      return undefined;
    }

    if (
      !sameHistoryKey(initialization.basis.key) ||
      initialization.basis.scopeKey !== scopeKey ||
      initialization.basis.publicationRevision !== key.revision ||
      initialization.basis.candidateSequence !== row.candidateSequence ||
      row.initialization.objectKey !==
        staticAuthorityPolicy.deriveCandidateInitializationKey(initialization.basis) ||
      !samePayloadRef(initialization.canonicalIntent, row.canonicalIntent) ||
      !samePayloadRef(initialization.selectorManifest, row.selectorManifest) ||
      identity.candidateId !== row.candidateId ||
      identity.candidateSequence !== row.candidateSequence ||
      identity.operationId !== row.operationId ||
      identity.initialAttemptId !== row.initialAttemptId ||
      initialization.identity.candidateId !== identity.candidateId ||
      initialization.identity.candidateSequence !== identity.candidateSequence ||
      initialization.identity.operationId !== identity.operationId ||
      initialization.identity.initialAttemptId !== identity.initialAttemptId ||
      initialization.identity.candidateCreateTransitionId !==
        identity.candidateCreateTransitionId ||
      initialization.identity.candidateCreateCommitAttemptId !==
        identity.candidateCreateCommitAttemptId ||
      initialization.identity.admissionAttemptSequence !== identity.admissionAttemptSequence ||
      initialization.identity.admissionTransitionId !== identity.admissionTransitionId ||
      initialization.identity.admissionCommitAttemptId !== identity.admissionCommitAttemptId ||
      initialization.identity.candidateEnvelopeId !== identity.candidateEnvelopeId
    )
      return undefined;

    const envelopeResult = await readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "admission-candidate",
          scopeKey,
          ref: row.envelope,
        },
      },
      use,
    );
    const intentResult = await readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "canonical-intent",
          scopeKey,
          ref: row.canonicalIntent,
        },
      },
      use,
    );

    if (
      envelopeResult.result.kind !== "admission-candidate" ||
      !samePayloadRef(envelopeResult.result.ref, row.envelope) ||
      intentResult.result.kind !== "canonical-intent" ||
      !samePayloadRef(intentResult.result.ref, row.canonicalIntent)
    )
      return undefined;

    const envelope = envelopeResult.result.content;
    const intent = intentResult.result.content;

    if (
      !sameHistoryKey(envelope.key) ||
      !samePayloadRef(intent.idempotencyKey, key.keyBytes) ||
      intent.applicationId !== configuration.applicationId ||
      intent.publicationId !== configuration.publicationId ||
      intent.partitionId !== configuration.partitionId ||
      intent.publicationRevision !== key.revision ||
      !samePayloadRef(intent.selectorManifest, row.selectorManifest) ||
      !samePayloadRef(envelope.initialization, row.initialization) ||
      !samePayloadRef(envelope.canonicalIntent, row.canonicalIntent) ||
      !samePayloadRef(envelope.selectorManifest, row.selectorManifest) ||
      !sameStoredAuthorityJson(envelope.selectedDecision, initialization.selectedDecision) ||
      !sameStoredAuthorityJson(row.selectedDecision, initialization.selectedDecision) ||
      !sameOptionalRef(envelope.regenerationRequestAnchor, row.regenerationRequestAnchor) ||
      envelope.candidateId !== identity.candidateId ||
      envelope.operationId !== identity.operationId ||
      envelope.initialAttemptId !== identity.initialAttemptId ||
      envelope.candidateSequence !== identity.candidateSequence ||
      envelope.candidateCreateTransitionId !== identity.candidateCreateTransitionId ||
      envelope.candidateCreateCommitAttemptId !== identity.candidateCreateCommitAttemptId ||
      envelope.admissionAttemptSequence !== identity.admissionAttemptSequence ||
      envelope.admissionTransitionId !== identity.admissionTransitionId ||
      envelope.admissionCommitAttemptId !== identity.admissionCommitAttemptId ||
      envelope.candidateEnvelopeId !== identity.candidateEnvelopeId ||
      envelope.acceptedClock !== null ||
      envelope.acceptedDeadline !== null ||
      (intent.operationKind === "regenerate") !== (initialization.request.kind === "regeneration")
    )
      return undefined;

    if (initialization.request.kind === "regeneration") {
      if (row.regenerationRequestAnchor === null) return undefined;
      const anchorResult = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "regeneration-request-anchor",
            scopeKey,
            ref: row.regenerationRequestAnchor,
          },
        },
        use,
      );

      if (
        anchorResult.result.kind !== "regeneration-request-anchor" ||
        !samePayloadRef(anchorResult.result.ref, row.regenerationRequestAnchor) ||
        !(await sameAuthorityValue(anchorResult.result.content, initialization.request.anchor))
      )
        return undefined;
    } else if (row.regenerationRequestAnchor !== null) {
      return undefined;
    }

    let createCommitAttemptId: string | null = null;
    let createTransitionId: string | null = null;
    let previousCreateExclusionFence: number | null = null;

    for (
      let physicalSequence = 1;
      physicalSequence <= row.candidateCreateAttemptSequence;
      physicalSequence++
    ) {
      let physical: ReturnType<typeof staticAuthorityPolicy.deriveCandidateCreateAttemptIdentity>;

      try {
        physical = staticAuthorityPolicy.deriveCandidateCreateAttemptIdentity(
          initialization.basis,
          physicalSequence,
        );
      } catch {
        return undefined;
      }

      const markerValue = readAuthorityRow(
        sql,
        scopeKey,
        "commit-attempt",
        sortKey("commit-attempt", physical.commitAttemptId),
      );

      if (
        !staticAuthorityPayloadCodec.isCommitAttemptRow(markerValue) ||
        markerValue.scopeKey !== scopeKey ||
        markerValue.commitAttemptId !== physical.commitAttemptId ||
        markerValue.transitionId !== physical.transitionId ||
        markerValue.exactPlanDigest !== markerValue.plan.digest
      )
        return undefined;

      const planResult = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "authority-commit-plan",
            scopeKey,
            ref: markerValue.plan,
          },
        },
        use,
      );

      if (
        planResult.result.kind !== "authority-commit-plan" ||
        !samePayloadRef(planResult.result.ref, markerValue.plan)
      )
        return undefined;

      const createPlan = planResult.result.content;

      if (
        createPlan.kind !== "transition" ||
        createPlan.commitAttemptId !== physical.commitAttemptId ||
        createPlan.transitionId !== physical.transitionId ||
        markerValue.expectedConditionsDigest !== createPlan.expectedConditionsDigest ||
        !(await authorityConditionsDigestMatches(createPlan)) ||
        createPlan.plan.kind !== "create-admission-candidate"
      )
        return undefined;

      const create = createPlan.plan;
      const replacementBase =
        create.replacement.kind === "expired-initialization"
          ? create.replacement.base
          : create.replacement;

      if (
        (replacementBase.kind === "full-expiry" &&
          (replacementBase.fullExpiry.expectedFence !== create.expectedFence ||
            !sameHistoryKey(replacementBase.fullExpiry.key))) ||
        create.scopeKey !== scopeKey ||
        create.publicationRevision !== key.revision ||
        create.expectedInitializationClosureVersion !== null ||
        create.physicalAttempt.physicalSequence !== physicalSequence ||
        create.physicalAttempt.transitionId !== physical.transitionId ||
        create.physicalAttempt.commitAttemptId !== physical.commitAttemptId ||
        create.transitionId !== physical.transitionId ||
        create.commitAttemptId !== physical.commitAttemptId ||
        markerValue.expectedFence !== create.expectedFence ||
        (previousCreateExclusionFence !== null &&
          create.expectedFence < previousCreateExclusionFence) ||
        !sameHistoryKey(create.key) ||
        (initialization.priorInitializationClosure === null
          ? create.replacement.kind === "expired-initialization" ||
            !(await sameAuthorityValue(
              normalizedReplacement(create.replacement),
              normalizedReplacement(initialization.replacement),
            ))
          : create.replacement.kind !== "expired-initialization" ||
            initialization.replacement.kind === "selected-reservation" ||
            !(await sameAuthorityValue(
              create.replacement.priorInitialization,
              initialization.priorInitializationClosure,
            )) ||
            !(await sameAuthorityValue(
              normalizedReplacement(create.replacement.base),
              normalizedReplacement(initialization.replacement),
            ))) ||
        !samePayloadRef(create.initialization, row.initialization) ||
        create.candidate.candidateId !== row.candidateId ||
        create.candidate.candidateSequence !== row.candidateSequence ||
        create.candidate.operationId !== identity.operationId ||
        create.candidate.initialAttemptId !== identity.initialAttemptId ||
        create.candidate.admissionAttemptSequence !== identity.admissionAttemptSequence ||
        create.candidate.admissionTransitionId !== identity.admissionTransitionId ||
        create.candidate.admissionCommitAttemptId !== identity.admissionCommitAttemptId ||
        create.candidate.rowVersion !== 1 ||
        create.candidate.fence !== create.expectedFence + 1 ||
        create.candidate.state !== "prepared" ||
        !sameStoredAuthorityJson(
          create.candidate.selectedDecision,
          initialization.selectedDecision,
        ) ||
        create.candidate.expiry !== null ||
        create.candidate.wakeRetired !== (create.initialAlarmWake === null) ||
        !(await sameAuthorityValue(create.candidate.initialAlarmWake, create.initialAlarmWake)) ||
        create.candidate.candidateCreateAttemptSequence !== physicalSequence ||
        create.candidate.candidateCreateTransitionId !== physical.transitionId ||
        create.candidate.candidateCreateCommitAttemptId !== physical.commitAttemptId ||
        !sameHistoryKey(create.candidate.key) ||
        !samePayloadRef(create.candidate.initialization, row.initialization) ||
        !samePayloadRef(create.candidate.envelope, row.envelope) ||
        !samePayloadRef(create.candidate.canonicalIntent, row.canonicalIntent) ||
        !samePayloadRef(create.candidate.selectorManifest, row.selectorManifest) ||
        !sameOptionalRef(
          create.candidate.regenerationRequestAnchor,
          row.regenerationRequestAnchor,
        ) ||
        create.candidate.lastMutation.mutationKind !== "create-candidate" ||
        create.candidate.lastMutation.mutationSequence !== 0 ||
        create.candidate.lastMutation.priorCandidateVersion !== null ||
        create.candidate.lastMutation.candidateRowVersion !== 1 ||
        create.candidate.lastMutation.transitionId !== physical.transitionId ||
        create.candidate.lastMutation.commitAttemptId !== physical.commitAttemptId
      )
        return undefined;

      const expectedSuperseded =
        physicalSequence === 1
          ? null
          : staticAuthorityPolicy.deriveCandidateCreateAttemptIdentity(
              initialization.basis,
              physicalSequence - 1,
            ).commitAttemptId;

      if (create.supersedesCreateCommitAttemptId !== expectedSuperseded) return undefined;

      if (physicalSequence < row.candidateCreateAttemptSequence) {
        if (
          markerValue.status !== "excluded" ||
          markerValue.positiveReceipt !== null ||
          markerValue.negativeReceipt === null ||
          markerValue.negativeReceipt.rowVersion !== markerValue.rowVersion ||
          markerValue.negativeReceipt.operationId !== null ||
          markerValue.negativeReceipt.resultingFence < create.expectedFence ||
          markerValue.negativeReceipt.resultingFence > initialFence ||
          !staticAuthorityPolicy.validateCommitExclusionReceipt(
            createPlan,
            markerValue.plan,
            markerValue.exactPlanDigest,
            markerValue.negativeReceipt,
          )
        )
          return undefined;

        previousCreateExclusionFence = markerValue.negativeReceipt.resultingFence;
      } else {
        const positive = markerValue.positiveReceipt;

        if (
          markerValue.status !== "applied" ||
          markerValue.negativeReceipt !== null ||
          !positive ||
          !("candidateId" in positive) ||
          !("mutationSequence" in positive) ||
          positive.mutationKind !== "create-candidate" ||
          positive.mutationSequence !== 0 ||
          positive.candidateId !== row.candidateId ||
          positive.candidateRowVersion !== 1 ||
          positive.candidateState !== "prepared" ||
          positive.expiry !== null ||
          (row.rowVersion === 1 && row.fence !== create.expectedFence + 1) ||
          !(await sameAuthorityValue(create.initialAlarmWake, row.initialAlarmWake)) ||
          positive.transitionId !== physical.transitionId ||
          positive.commitAttemptId !== physical.commitAttemptId ||
          !samePayloadRef(positive.plan, markerValue.plan) ||
          positive.exactPlanDigest !== markerValue.exactPlanDigest ||
          positive.resultingFence !== create.expectedFence + 1
        )
          return undefined;

        createCommitAttemptId = physical.commitAttemptId;
        createTransitionId = physical.transitionId;
        createBasesByCandidate.set(row.candidateId, create.replacement);
      }
    }

    if (
      createCommitAttemptId !== row.candidateCreateCommitAttemptId ||
      createTransitionId !== row.candidateCreateTransitionId
    )
      return undefined;

    if (row.candidateCreateAttemptSequence < Number.MAX_SAFE_INTEGER) {
      let nextCreate: ReturnType<typeof staticAuthorityPolicy.deriveCandidateCreateAttemptIdentity>;

      try {
        nextCreate = staticAuthorityPolicy.deriveCandidateCreateAttemptIdentity(
          initialization.basis,
          row.candidateCreateAttemptSequence + 1,
        );
      } catch {
        return undefined;
      }

      if (
        readAuthorityRow(
          sql,
          scopeKey,
          "commit-attempt",
          sortKey("commit-attempt", nextCreate.commitAttemptId),
        ) !== null
      )
        return undefined;
    }

    const candidateLinks: CandidateHistoryLink[] = [];
    const createLocator: CandidateMutationLocator = {
      mutationKind: "create-candidate",
      mutationSequence: 0,
      priorCandidateVersion: null,
      candidateRowVersion: 1,
      transitionId: row.candidateCreateTransitionId,
      commitAttemptId: row.candidateCreateCommitAttemptId,
    };

    candidateLinks.push({
      candidateId: row.candidateId,
      candidateSequence: row.candidateSequence,
      candidateRowVersion: 1,
      candidateCreateCommitAttemptId: row.candidateCreateCommitAttemptId,
      lastMutation: createLocator,
    });

    let locator = row.lastMutation;
    let candidateVersion = row.rowVersion;
    let pendingAdmission: Extract<AuthorityCommitPlan, { readonly kind: "admission" }> | null =
      null;
    let pendingRetirement: Extract<
      AuthorityTransitionPlan,
      { readonly kind: "retire-admission-candidate" }
    > | null = null;
    let pendingCarrier: Extract<
      AuthorityTransitionPlan,
      { readonly kind: "link-admission-preparation" }
    > | null = null;

    while (locator.mutationSequence > 0) {
      if (
        locator.candidateRowVersion !== candidateVersion ||
        locator.priorCandidateVersion !== candidateVersion - 1 ||
        locator.mutationSequence !== candidateVersion - 1
      )
        return undefined;

      const markerValue = readAuthorityRow(
        sql,
        scopeKey,
        "commit-attempt",
        sortKey("commit-attempt", locator.commitAttemptId),
      );

      if (
        !staticAuthorityPayloadCodec.isCommitAttemptRow(markerValue) ||
        markerValue.status !== "applied" ||
        markerValue.scopeKey !== scopeKey ||
        markerValue.negativeReceipt !== null ||
        markerValue.commitAttemptId !== locator.commitAttemptId ||
        markerValue.transitionId !== locator.transitionId ||
        markerValue.exactPlanDigest !== markerValue.plan.digest ||
        !markerValue.positiveReceipt
      )
        return undefined;

      const positive = markerValue.positiveReceipt;
      const mutationReceipt =
        "candidateId" in positive && "mutationKind" in positive
          ? (positive as CandidateMutationReceipt)
          : "candidateMutation" in positive && positive.candidateMutation !== null
            ? positive.candidateMutation
            : null;

      if (
        !mutationReceipt ||
        mutationReceipt.candidateId !== row.candidateId ||
        mutationReceipt.transitionId !== locator.transitionId ||
        mutationReceipt.commitAttemptId !== locator.commitAttemptId ||
        mutationReceipt.mutationSequence !== locator.mutationSequence ||
        mutationReceipt.candidateRowVersion !== locator.candidateRowVersion ||
        mutationReceipt.mutationKind !== locator.mutationKind ||
        !samePayloadRef(mutationReceipt.plan, markerValue.plan) ||
        mutationReceipt.exactPlanDigest !== markerValue.exactPlanDigest ||
        mutationReceipt.resultingFence !== (markerValue.expectedFence ?? -1) + 1 ||
        (candidateVersion === row.rowVersion && mutationReceipt.resultingFence !== row.fence)
      )
        return undefined;

      candidateLinks.push({
        candidateId: row.candidateId,
        candidateSequence: row.candidateSequence,
        candidateRowVersion: locator.candidateRowVersion,
        candidateCreateCommitAttemptId: row.candidateCreateCommitAttemptId,
        lastMutation: locator,
      });

      const planResult = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "authority-commit-plan",
            scopeKey,
            ref: markerValue.plan,
          },
        },
        use,
      );

      if (
        planResult.result.kind !== "authority-commit-plan" ||
        !samePayloadRef(planResult.result.ref, markerValue.plan)
      )
        return undefined;

      const plan = planResult.result.content;

      if (
        plan.commitAttemptId !== locator.commitAttemptId ||
        plan.transitionId !== locator.transitionId ||
        markerValue.expectedConditionsDigest !== plan.expectedConditionsDigest ||
        !(await authorityConditionsDigestMatches(plan))
      )
        return undefined;

      const planFence =
        plan.kind === "admission"
          ? plan.plan.expectedFence
          : plan.kind === "transition" && "expectedFence" in plan.plan
            ? plan.plan.expectedFence
            : null;

      if (planFence === null || markerValue.expectedFence !== planFence) return undefined;

      if (
        ((pendingAdmission !== null || pendingRetirement !== null) &&
          (plan.kind !== "transition" || plan.plan.kind !== "link-admission-preparation")) ||
        (pendingCarrier !== null &&
          (plan.kind !== "transition" || plan.plan.kind !== "advance-admission-candidate"))
      )
        return undefined;

      let expectedPrevious: CandidateMutationLocator | undefined;

      if (plan.kind === "admission") {
        const admission = plan.plan;
        const effect = admission.candidateEffect;

        if (admission.supersedesCommitAttemptId !== null) {
          const preparationResult = await readCloudflarePayload(
            configuration,
            bucket,
            {
              plan: {
                phase: "read-sealed",
                kind: "admission-plan",
                scopeKey,
                ref: admission.admissionPreparation,
              },
            },
            use,
          );

          if (
            preparationResult.result.kind !== "admission-plan" ||
            !samePayloadRef(preparationResult.result.ref, admission.admissionPreparation)
          )
            return undefined;

          const retrySequence = await readVerifiedAdmissionRetrySequence(
            sql,
            configuration,
            bucket,
            scopeKey,
            row,
            initialization,
            preparationResult.result.content,
            plan,
            use,
          );

          if (
            retrySequence === undefined ||
            plan.commitAttemptId !==
              staticAuthorityPolicy.deriveAdmissionRetryCommitAttemptId({
                scopeKey,
                publicationRevision: key.revision,
                candidateId: row.candidateId,
                logicalTransitionId: row.admissionTransitionId,
                expectedCandidateVersion: effect.expectedCandidateVersion,
                mutationSequence: retrySequence.sequence,
              })
          )
            return undefined;
        }

        const acceptedOperation = readOperationRow(sql, scopeKey, row.operationId);
        const acceptedAttempt = readAuthorityRow(
          sql,
          scopeKey,
          "attempt",
          sortKey("attempt", row.operationId, row.initialAttemptId),
        );
        const acceptedClockRef = {
          operationId: row.operationId,
          attemptId: row.initialAttemptId,
          acceptedAt: admission.acceptedClockBinding.acceptedAt,
          fixedDeadline: admission.acceptedClockBinding.fixedDeadline,
          durableRowVersion: 1,
        };

        if (
          pendingAdmission !== null ||
          pendingCarrier !== null ||
          !("candidateMutation" in positive) ||
          positive.status !== "applied" ||
          positive.operationId !== row.operationId ||
          positive.rowVersion !== markerValue.rowVersion ||
          positive.transitionId !== markerValue.transitionId ||
          positive.commitAttemptId !== markerValue.commitAttemptId ||
          !samePayloadRef(positive.plan, markerValue.plan) ||
          positive.exactPlanDigest !== markerValue.exactPlanDigest ||
          positive.resultingFence !== mutationReceipt.resultingFence ||
          !acceptedOperation ||
          !sameAcceptedClockRef(acceptedOperation.acceptedClockBinding, acceptedClockRef) ||
          !acceptedAttempt ||
          !("ownerEpoch" in acceptedAttempt) ||
          !sameAcceptedClockRef(acceptedAttempt.clock, acceptedClockRef) ||
          mutationReceipt.candidateState !== "accepted" ||
          effect.candidateId !== row.candidateId ||
          admission.candidateId !== row.candidateId ||
          admission.operationId !== row.operationId ||
          admission.initialAttemptId !== row.initialAttemptId ||
          admission.publicationRevision !== key.revision ||
          admission.wake.provider !== "cloudflare" ||
          admission.acceptedClockBinding.operationId !== row.operationId ||
          admission.acceptedClockBinding.attemptId !== row.initialAttemptId ||
          admission.acceptedClockBinding.source !== "initial-admission" ||
          admission.acceptedClockObservation.clockId !== "trusted-local-policy-clock" ||
          admission.acceptedClockObservation.observedAt !==
            admission.acceptedClockBinding.acceptedAt.epochMs ||
          !Number.isSafeInteger(admission.acceptedClockBinding.acceptedAt.epochMs) ||
          admission.acceptedClockBinding.acceptedAt.observationId.length === 0 ||
          !samePolicyInstant(
            admission.regenerationFixedDeadline,
            initialization.request.kind === "regeneration"
              ? initialization.request.anchor.fixedDeadline
              : null,
          ) ||
          effect.expectedCandidateVersion !== locator.priorCandidateVersion ||
          effect.mutationSequence !== locator.mutationSequence ||
          effect.expectedLastMutation.mutationKind !== "link-preparation" ||
          effect.expectedState !== "admission-plan-ready" ||
          effect.nextState !== "accepted" ||
          effect.nextWakeRetired !== true ||
          effect.expectedInitializationClosureVersion !== null ||
          !sameHistoryKey(admission.key) ||
          !samePayloadRef(admission.canonicalIntent, row.canonicalIntent) ||
          !samePayloadRef(admission.selectorManifest, row.selectorManifest) ||
          !sameOptionalRef(admission.regenerationRequestAnchor, row.regenerationRequestAnchor) ||
          !samePayloadRef(effect.initialization, row.initialization) ||
          !samePayloadRef(effect.expectedPreparation, admission.admissionPreparation) ||
          effect.nextAdmissionCommitAttemptId !== plan.commitAttemptId ||
          admission.commitAttemptId !== plan.commitAttemptId ||
          admission.transitionId !== effect.expectedAdmissionTransitionId ||
          (admission.supersedesCommitAttemptId === null &&
            effect.expectedAdmissionCommitAttemptId !== plan.commitAttemptId) ||
          !(await sameAuthorityValue(effect.expectedInitialAlarmWake, row.initialAlarmWake))
        )
          return undefined;

        pendingAdmission = plan;
        expectedPrevious = effect.expectedLastMutation;
      } else if (plan.kind === "transition") {
        const body = plan.plan;

        if (
          body.kind === "create-admission-candidate" ||
          body.kind === "close-candidate-initialization" ||
          !("candidateId" in body) ||
          !("key" in body) ||
          !("expectedCandidateVersion" in body) ||
          !("mutationSequence" in body) ||
          body.candidateId !== row.candidateId ||
          body.expectedCandidateVersion !== locator.priorCandidateVersion ||
          body.mutationSequence !== locator.mutationSequence ||
          !sameHistoryKey(body.key) ||
          ("initialization" in body && !samePayloadRef(body.initialization, row.initialization))
        )
          return undefined;

        let mutationIdentity: ReturnType<
          typeof staticAuthorityPolicy.deriveCandidateMutationIdentity
        >;

        try {
          mutationIdentity = staticAuthorityPolicy.deriveCandidateMutationIdentity({
            scopeKey,
            publicationRevision: key.revision,
            candidateId: row.candidateId,
            expectedCandidateVersion: body.expectedCandidateVersion,
            mutationSequence: body.mutationSequence,
          });
        } catch {
          return undefined;
        }

        if (
          mutationIdentity.transitionId !== body.transitionId ||
          mutationIdentity.commitAttemptId !== body.commitAttemptId
        )
          return undefined;

        if (body.kind === "advance-admission-candidate") {
          if (
            locator.mutationKind !== "confirm-alarm-carrier" ||
            body.mutation.phase !== "alarm-confirmed" ||
            body.expectedState !== "prepared" ||
            locator.mutationSequence !== 1 ||
            row.initialAlarmWake === null ||
            body.mutation.provider !== "cloudflare" ||
            body.mutation.evidence.provider !== "cloudflare" ||
            body.mutation.evidence.operationId !== row.operationId ||
            body.mutation.evidence.attemptId !== row.initialAttemptId ||
            body.mutation.evidence.envelopeId !== identity.candidateEnvelopeId ||
            body.mutation.evidence.queueStepId !== null ||
            body.mutation.evidence.scheduleVersion === null ||
            mutationReceipt.candidateState !== "carrier-confirmed" ||
            (pendingCarrier !== null &&
              !(await sameAuthorityValue(body.mutation.evidence, pendingCarrier.expectedCarrier)))
          )
            return undefined;

          pendingCarrier = null;
        } else if (body.kind === "link-admission-preparation") {
          if (
            locator.mutationKind !== "link-preparation" ||
            mutationReceipt.candidateState !== "admission-plan-ready"
          )
            return undefined;

          let assigned: ReturnType<typeof staticAuthorityPolicy.deriveAdmissionAttemptIdentity>;

          try {
            assigned = staticAuthorityPolicy.deriveAdmissionAttemptIdentity({
              scopeKey,
              publicationRevision: key.revision,
              candidateId: row.candidateId,
              candidateSequence: row.candidateSequence,
              admissionAttemptSequence: body.nextAdmissionAttemptSequence,
            });
          } catch {
            return undefined;
          }

          const preparationResult = await readCloudflarePayload(
            configuration,
            bucket,
            {
              plan: {
                phase: "read-sealed",
                kind: "admission-plan",
                scopeKey,
                ref: body.preparation,
              },
            },
            use,
          );

          if (
            preparationResult.result.kind !== "admission-plan" ||
            !samePayloadRef(preparationResult.result.ref, body.preparation)
          )
            return undefined;

          const preparation = preparationResult.result.content;

          if (
            body.expectedInitializationClosureVersion !== null ||
            body.expectedState !== "carrier-confirmed" ||
            body.expectedAdmissionAttemptSequence !== body.nextAdmissionAttemptSequence ||
            body.nextAdmissionAttemptSequence !== row.admissionAttemptSequence ||
            body.admissionTransitionId !== row.admissionTransitionId ||
            body.admissionCommitAttemptId !==
              (pendingAdmission?.plan.candidateEffect.expectedAdmissionCommitAttemptId ??
                row.admissionCommitAttemptId) ||
            !samePayloadRef(body.preparation, row.admissionPlan) ||
            body.admissionTransitionId !== assigned.admissionTransitionId ||
            body.admissionCommitAttemptId !== assigned.admissionCommitAttemptId ||
            preparation.candidateId !== row.candidateId ||
            preparation.operationId !== row.operationId ||
            preparation.attemptId !== row.initialAttemptId ||
            preparation.transitionId !== body.admissionTransitionId ||
            preparation.commitAttemptId !== body.admissionCommitAttemptId ||
            preparation.publicationRevision !== key.revision ||
            preparation.expectedCandidateVersion !== body.expectedCandidateVersion ||
            preparation.expectedFence !== body.expectedFence ||
            !sameOptionalRef(
              preparation.regenerationRequestAnchor,
              row.regenerationRequestAnchor,
            ) ||
            !samePolicyInstant(
              preparation.fixedDeadline,
              initialization.request.kind === "regeneration"
                ? initialization.request.anchor.fixedDeadline
                : null,
            ) ||
            preparation.handoffEvidence === null ||
            !(await sameAuthorityValue(preparation.handoffEvidence, body.expectedCarrier)) ||
            (pendingRetirement !== null &&
              (!samePayloadRef(body.preparation, pendingRetirement.expectedPreparation) ||
                body.admissionTransitionId !==
                  pendingRetirement.admissionIdentity.assignedAdmissionTransitionId ||
                body.admissionCommitAttemptId !==
                  pendingRetirement.expectedAdmissionCommitAttemptId)) ||
            (pendingAdmission !== null &&
              (!samePayloadRef(body.preparation, pendingAdmission.plan.admissionPreparation) ||
                body.admissionTransitionId !==
                  pendingAdmission.plan.candidateEffect.expectedAdmissionTransitionId ||
                body.admissionCommitAttemptId !==
                  pendingAdmission.plan.candidateEffect.expectedAdmissionCommitAttemptId ||
                preparation.revisionAuthorityVersion !==
                  pendingAdmission.plan.revisionAuthorityVersion ||
                (pendingAdmission.plan.supersedesCommitAttemptId === null &&
                  (preparation.expectedKeyEpoch !== pendingAdmission.plan.expectedKeyEpoch ||
                    preparation.expectedKeyRowVersion !==
                      pendingAdmission.plan.expectedKeyRowVersion)) ||
                preparation.replacementOf !== pendingAdmission.plan.replacementOf ||
                (initialization.request.kind === "regeneration" &&
                  !(await sameAuthorityValue(
                    preparation.atomicWake,
                    pendingAdmission.plan.wake.atomicWake,
                  ))) ||
                pendingAdmission.plan.expectedFence < body.expectedFence + 1 ||
                !(await sameAuthorityValue(
                  body.expectedCarrier,
                  pendingAdmission.plan.wake.evidence,
                ))))
          )
            return undefined;

          pendingAdmission = null;
          pendingRetirement = null;
          pendingCarrier = body;
        } else if (body.kind === "retire-admission-candidate") {
          const linked = body.admissionIdentity;
          const excluded = await readExcludedCommitPlan(
            sql,
            configuration,
            bucket,
            scopeKey,
            body.excludedAttempt.commitAttemptId,
            use,
          );

          if (
            locator.mutationKind !== "retire-candidate" ||
            mutationReceipt.candidateState !== "excluded" ||
            body.expectedState !== "admission-plan-ready" ||
            body.expectedLastMutation.mutationKind !== "link-preparation" ||
            linked.candidateId !== row.candidateId ||
            linked.historySequence !== linked.excludedHistory.length + 1 ||
            linked.currentAdmissionCommitAttemptId !== body.excludedAttempt.commitAttemptId ||
            body.expectedAdmissionCommitAttemptId !== linked.assignedAdmissionCommitAttemptId ||
            !samePayloadRef(linked.linkedPreparation, body.expectedPreparation) ||
            !sameExpiryEvidence(body.expiry, mutationReceipt.expiry) ||
            !excluded ||
            !(await sameAuthorityValue(excluded.receipt, body.excludedAttempt)) ||
            excluded.plan.kind !== "admission" ||
            excluded.plan.plan.candidateId !== row.candidateId ||
            excluded.plan.plan.operationId !== row.operationId ||
            excluded.plan.plan.initialAttemptId !== row.initialAttemptId ||
            excluded.plan.transitionId !== linked.assignedAdmissionTransitionId ||
            excluded.plan.commitAttemptId !== linked.currentAdmissionCommitAttemptId ||
            !sameHistoryKey(excluded.plan.plan.key) ||
            !samePayloadRef(excluded.plan.plan.canonicalIntent, row.canonicalIntent) ||
            !samePayloadRef(excluded.plan.plan.selectorManifest, row.selectorManifest) ||
            !samePayloadRef(excluded.plan.plan.admissionPreparation, body.expectedPreparation) ||
            excluded.plan.plan.candidateEffect.expectedCandidateVersion !==
              body.expectedCandidateVersion ||
            !sameCandidateMutationLocator(
              excluded.plan.plan.candidateEffect.expectedLastMutation,
              body.expectedLastMutation,
            )
          )
            return undefined;

          if (linked.historySequence === 1) {
            if (
              linked.currentAdmissionCommitAttemptId !== linked.assignedAdmissionCommitAttemptId ||
              excluded.plan.plan.supersedesCommitAttemptId !== null
            )
              return undefined;
          } else {
            const preparationResult = await readCloudflarePayload(
              configuration,
              bucket,
              {
                plan: {
                  phase: "read-sealed",
                  kind: "admission-plan",
                  scopeKey,
                  ref: body.expectedPreparation,
                },
              },
              use,
            );

            if (
              preparationResult.result.kind !== "admission-plan" ||
              !samePayloadRef(preparationResult.result.ref, body.expectedPreparation)
            )
              return undefined;

            const retry = await readVerifiedAdmissionRetrySequence(
              sql,
              configuration,
              bucket,
              scopeKey,
              row,
              initialization,
              preparationResult.result.content,
              excluded.plan,
              use,
            );

            if (
              !retry ||
              retry.sequence !== linked.historySequence ||
              !(await sameAuthorityValue(retry.exclusions, linked.excludedHistory)) ||
              excluded.plan.commitAttemptId !==
                staticAuthorityPolicy.deriveAdmissionRetryCommitAttemptId({
                  scopeKey,
                  publicationRevision: key.revision,
                  candidateId: row.candidateId,
                  logicalTransitionId: linked.assignedAdmissionTransitionId,
                  expectedCandidateVersion: body.expectedCandidateVersion,
                  mutationSequence: retry.sequence,
                })
            )
              return undefined;
          }

          pendingRetirement = body;
        } else if (body.kind === "retire-admission-candidate-wake") {
          if (
            locator.mutationKind !== "retire-candidate-wake" ||
            mutationReceipt.candidateState !== "excluded" ||
            body.expectedState !== "excluded" ||
            row.initialAlarmWake === null ||
            !(await sameAuthorityValue(body.wake, row.initialAlarmWake))
          )
            return undefined;
        } else if (body.kind === "expire-unaccepted-candidate") {
          if (
            locator.mutationKind !== "expire-candidate" ||
            mutationReceipt.candidateState !== "excluded" ||
            initialization.request.kind !== "regeneration" ||
            !sameExpiryEvidence(body.expiry, mutationReceipt.expiry) ||
            !samePayloadRef(body.expiry.initialization, row.initialization) ||
            !samePayloadRef(body.expiry.requestAnchor, row.regenerationRequestAnchor) ||
            body.expiry.operationId !== row.operationId ||
            !samePolicyInstant(
              body.expiry.fixedDeadline,
              initialization.request.anchor.fixedDeadline,
            ) ||
            body.expiry.observedAt.epochMs < body.expiry.fixedDeadline.epochMs
          )
            return undefined;
        } else {
          return undefined;
        }

        if ("expectedLastMutation" in body) expectedPrevious = body.expectedLastMutation;
      } else {
        return undefined;
      }

      if (locator.mutationSequence === 1) {
        const createLink: CandidateMutationLocator = {
          mutationKind: "create-candidate",
          mutationSequence: 0,
          priorCandidateVersion: null,
          candidateRowVersion: 1,
          transitionId: row.candidateCreateTransitionId,
          commitAttemptId: row.candidateCreateCommitAttemptId,
        };

        if (expectedPrevious && !sameCandidateMutationLocator(expectedPrevious, createLink))
          return undefined;

        locator = createLink;
      } else if (expectedPrevious) {
        if (
          expectedPrevious.mutationSequence !== locator.mutationSequence - 1 ||
          expectedPrevious.candidateRowVersion !== locator.mutationSequence ||
          expectedPrevious.priorCandidateVersion !== locator.mutationSequence - 2
        )
          return undefined;

        locator = expectedPrevious;
      } else {
        let previousIdentity: ReturnType<
          typeof staticAuthorityPolicy.deriveCandidateMutationIdentity
        >;

        try {
          previousIdentity = staticAuthorityPolicy.deriveCandidateMutationIdentity({
            scopeKey,
            publicationRevision: key.revision,
            candidateId: row.candidateId,
            expectedCandidateVersion: locator.mutationSequence - 1,
            mutationSequence: locator.mutationSequence - 1,
          });
        } catch {
          return undefined;
        }

        const previousMarker = readAuthorityRow(
          sql,
          scopeKey,
          "commit-attempt",
          sortKey("commit-attempt", previousIdentity.commitAttemptId),
        );

        if (
          !staticAuthorityPayloadCodec.isCommitAttemptRow(previousMarker) ||
          previousMarker.status !== "applied" ||
          !previousMarker.positiveReceipt
        )
          return undefined;

        const previousPositive = previousMarker.positiveReceipt;
        const previousMutationReceipt =
          "candidateId" in previousPositive && "mutationKind" in previousPositive
            ? (previousPositive as CandidateMutationReceipt)
            : "candidateMutation" in previousPositive && previousPositive.candidateMutation !== null
              ? previousPositive.candidateMutation
              : null;

        if (
          !previousMutationReceipt ||
          previousMutationReceipt.transitionId !== previousIdentity.transitionId ||
          previousMutationReceipt.commitAttemptId !== previousIdentity.commitAttemptId ||
          previousMutationReceipt.candidateId !== row.candidateId ||
          previousMutationReceipt.mutationSequence !== locator.mutationSequence - 1 ||
          previousMutationReceipt.candidateRowVersion !== locator.mutationSequence
        )
          return undefined;

        locator = {
          mutationKind: previousMutationReceipt.mutationKind,
          mutationSequence: previousMutationReceipt.mutationSequence,
          priorCandidateVersion: locator.mutationSequence - 2,
          candidateRowVersion: previousMutationReceipt.candidateRowVersion,
          transitionId: previousMutationReceipt.transitionId,
          commitAttemptId: previousMutationReceipt.commitAttemptId,
        };
      }

      candidateVersion -= 1;
    }

    if (
      !sameCandidateMutationLocator(locator, createLocator) ||
      candidateVersion !== 1 ||
      pendingAdmission !== null ||
      pendingRetirement !== null ||
      pendingCarrier !== null
    )
      return undefined;

    linksByCandidate.set(row.candidateId, candidateLinks);
  }

  const candidatesBySequence = new Map(
    rows.map((candidate) => [candidate.candidateSequence, candidate]),
  );
  const knownSequences = new Set([...candidatesBySequence.keys(), ...closuresBySequence.keys()]);
  const orderedSequences = [...knownSequences].sort((left, right) => left - right);

  if (orderedSequences.some((sequence, index) => sequence !== index + 1)) return undefined;

  for (const sequence of orderedSequences) {
    const candidate = candidatesBySequence.get(sequence);
    const closed = closuresBySequence.get(sequence);

    if (!candidate && (!closed || closed.disposition !== "not-created")) return undefined;
    if (candidate && closed && closed.disposition === "not-created") return undefined;

    if (candidate && closed?.disposition === "candidate-expired") {
      const history = closed.candidateHistory;
      const links = linksByCandidate.get(candidate.candidateId);

      if (
        !history ||
        !links ||
        !links.some(
          (link) =>
            link.candidateId === history.candidateId &&
            link.candidateSequence === history.candidateSequence &&
            link.candidateRowVersion === history.candidateRowVersion &&
            link.candidateCreateCommitAttemptId === history.candidateCreateCommitAttemptId &&
            sameCandidateMutationLocator(link.lastMutation, history.lastMutation),
        )
      )
        return undefined;
    }

    if (closurePreviousCandidates.has(sequence)) {
      const previous = closurePreviousCandidates.get(sequence);
      const preceding = rows.filter((entry) => entry.candidateSequence < sequence).at(-1);

      if (
        !preceding
          ? previous !== null
          : !previous ||
            previous.candidateId !== preceding.candidateId ||
            !linksByCandidate
              .get(preceding.candidateId)
              ?.some(
                (link) =>
                  link.candidateSequence === previous.candidateSequence &&
                  link.candidateRowVersion === previous.candidateRowVersion &&
                  link.candidateCreateCommitAttemptId === previous.candidateCreateCommitAttemptId &&
                  sameCandidateMutationLocator(link.lastMutation, previous.lastMutation),
              )
      )
        return undefined;
    }
  }

  const priorCandidateFromReplacement = (
    value:
      | Extract<
          CandidateMutationPlan,
          { readonly kind: "create-admission-candidate" }
        >["replacement"]
      | undefined,
  ): CandidateHistoryLink | null | undefined => {
    if (!value) return undefined;
    const replacement = value.kind === "expired-initialization" ? value.base : value;

    if (replacement.kind === "selected-reservation") {
      return replacement.originalBase.kind === "original"
        ? replacement.originalBase.base.priorCandidate
        : replacement.originalBase.previousCandidate;
    }

    return replacement.priorCandidate;
  };

  for (const [index, candidate] of rows.entries()) {
    const replacement = createBasesByCandidate.get(candidate.candidateId);
    const prior = priorCandidateFromReplacement(replacement);

    if (prior === undefined) return undefined;

    if (index === 0) {
      if (prior !== null) return undefined;
      continue;
    }

    const previous = rows[index - 1]!;
    const previousHistory = linksByCandidate.get(previous.candidateId);

    if (
      !previousHistory ||
      prior === null ||
      !previousHistory.some(
        (link) =>
          link.candidateId === prior.candidateId &&
          link.candidateSequence === prior.candidateSequence &&
          link.candidateRowVersion === prior.candidateRowVersion &&
          link.candidateCreateCommitAttemptId === prior.candidateCreateCommitAttemptId &&
          sameCandidateMutationLocator(link.lastMutation, prior.lastMutation),
      )
    )
      return undefined;
  }

  const finalFence = scopeFence(sql, scopeKey);
  const finalRows = scan();

  if (
    finalFence !== initialFence ||
    !finalRows ||
    finalRows.length !== rows.length ||
    finalRows.some((candidate, index) => !sameStoredAuthorityJson(candidate.row, rows[index]!.row))
  )
    return undefined;

  return {
    fence: initialFence,
    rows,
    latest: rows.at(-1) ?? null,
  };
}

function readCandidateById(
  sql: SqlStorage,
  scopeKey: string,
  key: KeyAssociationRow["key"],
  candidateId: string,
): CandidatePreflight | null | undefined {
  let cursor: string | null = null;
  let found: CandidatePreflight | null = null;

  for (;;) {
    const page = pageRows(sql, { kind: "candidate-by-key", scopeKey, key }, 128, cursor, null);

    if (!page) return undefined;

    for (const row of page.rows) {
      if (!("candidateId" in row) || !("candidateSequence" in row) || !("lastMutation" in row))
        return undefined;

      if (row.candidateId === candidateId) {
        if (found) return undefined;

        const candidate = row as AdmissionCandidateRow;

        found = {
          key,
          candidateId,
          candidateSequence: candidate.candidateSequence,
          row: candidate,
        };
      }
    }

    if (page.nextCursor === null) return found;
    cursor = page.nextCursor;
  }
}

function directAuthorityDeadline(
  plan: AuthorityCommitPlan,
): AttemptRow["clock"]["fixedDeadline"] | null | undefined {
  if (plan.kind === "admission") return plan.plan.regenerationFixedDeadline;

  const transition = plan.plan;

  switch (transition.kind) {
    case "elect-selected-pending":
      return transition.anchor.fixedDeadline;
    case "join-selected-pending":
    case "close-selected-pre-candidate":
    case "terminalize-selected-pending":
    case "fence-selected-no-publication":
      return undefined;
    case "advance-admission-candidate":
    case "expire-unaccepted-candidate":
    case "prepare-external-step":
    case "schedule-publication-retry":
      return transition.fixedDeadline;
    case "create-admission-candidate":
    case "retire-admission-candidate":
    case "retire-admission-candidate-wake":
    case "link-admission-preparation":
    case "close-candidate-initialization":
    case "takeover":
    case "admit-recovery":
    case "begin-generation":
    case "publish-generation":
    case "wake-membership":
    case "external-step-state":
    case "retention":
    case "timeout-attempt":
    case "settle-initial":
    case "settle-recovery":
    case "revoke-operation":
    case "record-shared-live-activation":
    case "bind-static-revision-policy":
    case "finish-delivery":
    case "materialize-selector-range":
    case "activate-selector":
    case "refresh-wake-schedule":
      return undefined;
  }

  const unhandled: never = transition;

  return unhandled;
}

function samePolicyInstant(
  left: { readonly epochMs: number; readonly observationId: string } | null,
  right: { readonly epochMs: number; readonly observationId: string } | null,
): boolean {
  return left === null || right === null
    ? left === right
    : left.epochMs === right.epochMs && left.observationId === right.observationId;
}

function sameExpiryEvidence(
  left: CandidateExpiryEvidence | null,
  right: CandidateExpiryEvidence | null,
): boolean {
  return left === null || right === null
    ? left === right
    : samePayloadRef(left.initialization, right.initialization) &&
        samePayloadRef(left.requestAnchor, right.requestAnchor) &&
        left.operationId === right.operationId &&
        left.fixedDeadline.epochMs === right.fixedDeadline.epochMs &&
        left.fixedDeadline.observationId === right.fixedDeadline.observationId &&
        left.observedAt.epochMs === right.observedAt.epochMs &&
        left.observedAt.observationId === right.observedAt.observationId &&
        left.outcome === right.outcome;
}

function sameCandidateMutationReceipt(
  left: CandidateMutationReceipt,
  right: CandidateMutationReceipt,
): boolean {
  return (
    sameExpiryEvidence(left.expiry, right.expiry) &&
    left.transitionId === right.transitionId &&
    left.commitAttemptId === right.commitAttemptId &&
    left.mutationKind === right.mutationKind &&
    left.mutationSequence === right.mutationSequence &&
    samePayloadRef(left.plan, right.plan) &&
    left.exactPlanDigest === right.exactPlanDigest &&
    left.candidateId === right.candidateId &&
    left.candidateRowVersion === right.candidateRowVersion &&
    left.candidateState === right.candidateState &&
    left.resultingFence === right.resultingFence
  );
}

function sameCommitExclusionReceipt(
  left: CommitExclusionReceipt | null,
  right: CommitExclusionReceipt,
): boolean {
  return (
    left !== null &&
    left.transitionId === right.transitionId &&
    left.commitAttemptId === right.commitAttemptId &&
    samePayloadRef(left.plan, right.plan) &&
    left.exactPlanDigest === right.exactPlanDigest &&
    left.status === right.status &&
    left.reason === right.reason &&
    left.resultingFence === right.resultingFence &&
    left.rowVersion === right.rowVersion &&
    left.operationId === right.operationId &&
    left.resultingKeyEpoch === right.resultingKeyEpoch
  );
}

function initializationClosureMatches(
  sql: SqlStorage,
  scopeKey: string,
  expected: CandidateInitializationClosureRow,
): boolean {
  const actual = readAuthorityRow(
    sql,
    scopeKey,
    "initialization-closure",
    sortKey("initialization-closure", expected.candidateId),
  );

  return (
    actual !== null &&
    actual !== undefined &&
    "disposition" in actual &&
    samePayloadRef(actual.initialization, expected.initialization) &&
    actual.candidateId === expected.candidateId &&
    sameKeyAddress(actual.key, expected.key) &&
    samePayloadRef(actual.key.keyBytes, expected.key.keyBytes) &&
    samePayloadRef(actual.expiry.initialization, expected.expiry.initialization) &&
    samePayloadRef(actual.expiry.requestAnchor, expected.expiry.requestAnchor) &&
    actual.expiry.operationId === expected.expiry.operationId &&
    actual.expiry.fixedDeadline.epochMs === expected.expiry.fixedDeadline.epochMs &&
    actual.expiry.fixedDeadline.observationId === expected.expiry.fixedDeadline.observationId &&
    actual.expiry.observedAt.epochMs === expected.expiry.observedAt.epochMs &&
    actual.expiry.observedAt.observationId === expected.expiry.observedAt.observationId &&
    actual.expiry.outcome === expected.expiry.outcome &&
    actual.disposition === expected.disposition &&
    actual.terminalCommitAttemptId === expected.terminalCommitAttemptId &&
    actual.rowVersion === expected.rowVersion &&
    (actual.candidateHistory === null) === (expected.candidateHistory === null) &&
    (actual.candidateHistory === null ||
      (expected.candidateHistory !== null &&
        actual.candidateHistory.candidateId === expected.candidateHistory.candidateId &&
        actual.candidateHistory.candidateSequence === expected.candidateHistory.candidateSequence &&
        actual.candidateHistory.candidateRowVersion ===
          expected.candidateHistory.candidateRowVersion &&
        actual.candidateHistory.candidateCreateCommitAttemptId ===
          expected.candidateHistory.candidateCreateCommitAttemptId &&
        sameCandidateMutationLocator(
          actual.candidateHistory.lastMutation,
          expected.candidateHistory.lastMutation,
        )))
  );
}

function sameCandidateMutationLocator(
  left: CandidateMutationLocator,
  right: CandidateMutationLocator,
): boolean {
  return (
    left.mutationKind === right.mutationKind &&
    left.mutationSequence === right.mutationSequence &&
    left.priorCandidateVersion === right.priorCandidateVersion &&
    left.candidateRowVersion === right.candidateRowVersion &&
    left.transitionId === right.transitionId &&
    left.commitAttemptId === right.commitAttemptId
  );
}

function appliedAdmissionReceiptMatchesCandidate(
  value: unknown,
  candidate: AdmissionCandidateRow,
): boolean {
  if (
    !staticAuthorityPayloadCodec.isCommitAttemptRow(value) ||
    value.scopeKey !== candidate.key.scopeKey ||
    value.commitAttemptId !== candidate.admissionCommitAttemptId ||
    value.transitionId !== candidate.lastMutation.transitionId ||
    value.plan.digest !== value.exactPlanDigest ||
    value.status !== "applied" ||
    value.negativeReceipt !== null ||
    value.positiveReceipt === null ||
    candidate.state !== "accepted" ||
    candidate.lastMutation.mutationKind !== "admit-candidate" ||
    candidate.lastMutation.commitAttemptId !== candidate.admissionCommitAttemptId ||
    candidate.lastMutation.candidateRowVersion !== candidate.rowVersion
  )
    return false;

  const receipt = value.positiveReceipt;

  if (!("candidateMutation" in receipt) || receipt.candidateMutation === null) return false;

  const mutation = receipt.candidateMutation;

  return (
    receipt.status === "applied" &&
    receipt.operationId === candidate.operationId &&
    receipt.transitionId === value.transitionId &&
    receipt.commitAttemptId === value.commitAttemptId &&
    receipt.rowVersion === value.rowVersion &&
    samePayloadRef(receipt.plan, value.plan) &&
    receipt.exactPlanDigest === value.exactPlanDigest &&
    receipt.resultingFence === candidate.fence &&
    mutation.transitionId === value.transitionId &&
    mutation.commitAttemptId === value.commitAttemptId &&
    mutation.mutationKind === "admit-candidate" &&
    mutation.mutationSequence === candidate.lastMutation.mutationSequence &&
    samePayloadRef(mutation.plan, value.plan) &&
    mutation.exactPlanDigest === value.exactPlanDigest &&
    mutation.candidateId === candidate.candidateId &&
    mutation.candidateRowVersion === candidate.rowVersion &&
    mutation.candidateState === "accepted" &&
    mutation.resultingFence === candidate.fence
  );
}

async function sameAuthorityValue(left: unknown, right: unknown): Promise<boolean> {
  try {
    return (
      (await staticAuthorityPayloadCodec.digestValue(left)) ===
      (await staticAuthorityPayloadCodec.digestValue(right))
    );
  } catch {
    return false;
  }
}

async function readAdmissionPreflight(
  sql: SqlStorage,
  configuration: Configuration,
  bucket: R2Bucket,
  planRef: AuthorityCommitPlanRef,
  envelopePlan: Extract<AuthorityCommitPlan, { readonly kind: "admission" }>,
  canonicalIntent: CanonicalIntentContent,
  manifest: SelectorManifestContent,
  use: ProviderUse<NativeDoCommand>,
): Promise<AdmissionPreflight | undefined> {
  const admission = envelopePlan.plan;
  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);

  if (
    planRef.kind !== "authority-commit-plan" ||
    planRef.digest.length === 0 ||
    planRef.objectKey !==
      staticAuthorityPolicy.deriveAuthorityCommitPlanKey(scopeKey, envelopePlan.commitAttemptId)
  )
    return undefined;

  const candidate = readCandidateById(sql, scopeKey, admission.key, admission.candidateId);

  if (!candidate) return undefined;

  const anchorRef = candidate.row.regenerationRequestAnchor;
  const [keyResult, initializationResult, preparationResult, envelopeResult, anchorResult] =
    await Promise.all([
      readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "idempotency-key",
            scopeKey,
            ref: candidate.row.key.keyBytes,
          },
        },
        use,
      ),
      readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "candidate-initialization",
            scopeKey,
            ref: candidate.row.initialization,
          },
        },
        use,
      ),
      readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "admission-plan",
            scopeKey,
            ref: admission.admissionPreparation,
          },
        },
        use,
      ),
      readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "admission-candidate",
            scopeKey,
            ref: candidate.row.envelope,
          },
        },
        use,
      ),
      anchorRef === null
        ? Promise.resolve(null)
        : readCloudflarePayload(
            configuration,
            bucket,
            {
              plan: {
                phase: "read-sealed",
                kind: "regeneration-request-anchor",
                scopeKey,
                ref: anchorRef,
              },
            },
            use,
          ),
    ]);

  if (
    keyResult.result.kind !== "idempotency-key" ||
    !samePayloadRef(keyResult.result.ref, candidate.row.key.keyBytes) ||
    !(keyResult.result.content instanceof Uint8Array) ||
    initializationResult.result.kind !== "candidate-initialization" ||
    preparationResult.result.kind !== "admission-plan" ||
    envelopeResult.result.kind !== "admission-candidate"
  )
    return undefined;

  const initialization = initializationResult.result.content;
  const preparation = preparationResult.result.content;
  const candidateEnvelope = envelopeResult.result.content;
  const anchor =
    anchorResult?.result.kind === "regeneration-request-anchor"
      ? anchorResult.result.content
      : undefined;
  const row = candidate.row;
  const effect = admission.candidateEffect;
  const purgeCapture = admission.invalidationPurgeCapture;
  const purgeCaptureRequired =
    canonicalIntent.operationKind === "invalidate" && canonicalIntent.requiredPurge === "required";
  let purgeCaptureValid =
    admission.initialNextRecoverySequence === 1 && purgeCaptureRequired === (purgeCapture !== null);

  if (purgeCapture !== null) {
    const { captureDigest, ...captureContent } = purgeCapture;
    const expectedCaptureDigest = await staticAuthorityPayloadCodec.digestValue({
      domain: "hesperia-static-authority/invalidation-purge-capture",
      version: 1,
      capture: captureContent,
    });

    purgeCaptureValid =
      purgeCaptureValid &&
      staticAuthorityPayloadCodec.isInvalidationPurgeCapture(purgeCapture) &&
      captureDigest === expectedCaptureDigest &&
      purgeCapture.scopeKey === scopeKey &&
      purgeCapture.publicationRevision === admission.publicationRevision &&
      purgeCapture.revisionAuthorityVersion === admission.revisionAuthorityVersion &&
      purgeCapture.scopeFence === admission.expectedFence &&
      purgeCapture.candidateId === row.candidateId &&
      purgeCapture.expectedCandidateVersion === row.rowVersion &&
      samePayloadRef(purgeCapture.linkedPreparation, admission.admissionPreparation) &&
      samePayloadRef(purgeCapture.selectorManifest, admission.selectorManifest) &&
      purgeCapture.manifestDigest === manifest.canonicalDigest &&
      Number.isSafeInteger(purgeCapture.scannedPointerCount) &&
      purgeCapture.scannedPointerCount >= purgeCapture.generations.length &&
      Number.isSafeInteger(purgeCapture.completedPageCount) &&
      purgeCapture.completedPageCount >= 1 &&
      nonempty(purgeCapture.enumerationDigest) &&
      purgeCapture.generations.every(
        (generation, index) =>
          generation.pointerRowVersion >= 1 &&
          generation.generationOrdinal >= 1 &&
          generation.variantVersion >= 1 &&
          generation.variantId === generation.finalizedTags.variantId &&
          generation.generationId === generation.finalizedTags.generationId &&
          samePayloadRef(generation.finalizedTags.rawTags, generation.rawTagFacts) &&
          samePayloadRef(generation.artifacts.association, generation.finalizedTags.association) &&
          generation.matchingSelectorDigests.length > 0 &&
          new Set(generation.matchingSelectorDigests).size ===
            generation.matchingSelectorDigests.length &&
          (index === 0 ||
            purgeCapture.generations[index - 1]!.variantId.localeCompare(generation.variantId) < 0),
      );

    for (const generation of purgeCapture.generations) {
      if (!(await sameAuthorityValue(generation.artifacts.tags, generation.finalizedTags))) {
        purgeCaptureValid = false;
        break;
      }
    }
  }

  if (!purgeCaptureValid) return undefined;

  if (
    !initialization ||
    !preparation ||
    !candidateEnvelope ||
    (anchorRef !== null && !anchor) ||
    !samePayloadRef(initializationResult.result.ref, row.initialization) ||
    !samePayloadRef(preparationResult.result.ref, admission.admissionPreparation) ||
    !samePayloadRef(envelopeResult.result.ref, row.envelope) ||
    !samePayloadRef(row.initialization, effect.initialization) ||
    !samePayloadRef(row.admissionPlan, admission.admissionPreparation) ||
    !sameKeyAddress(row.key, admission.key) ||
    !samePayloadRef(row.key.keyBytes, admission.key.keyBytes) ||
    row.state !== "admission-plan-ready" ||
    row.expiry !== null ||
    row.rowVersion !== effect.expectedCandidateVersion ||
    row.fence > admission.expectedFence ||
    !sameCandidateMutationLocator(row.lastMutation, effect.expectedLastMutation) ||
    row.lastMutation.candidateRowVersion !== row.rowVersion ||
    row.lastMutation.mutationSequence + 1 !== effect.mutationSequence ||
    row.candidateId !== admission.candidateId ||
    row.operationId !== admission.operationId ||
    row.initialAttemptId !== admission.initialAttemptId ||
    row.admissionTransitionId !== effect.expectedAdmissionTransitionId ||
    row.admissionCommitAttemptId !== effect.expectedAdmissionCommitAttemptId ||
    admission.transitionId !== row.admissionTransitionId ||
    admission.commitAttemptId !== envelopePlan.commitAttemptId ||
    admission.commitAttemptId !== effect.nextAdmissionCommitAttemptId ||
    preparation.candidateId !== row.candidateId ||
    preparation.operationId !== row.operationId ||
    preparation.attemptId !== row.initialAttemptId ||
    preparation.transitionId !== row.admissionTransitionId ||
    preparation.commitAttemptId !== row.admissionCommitAttemptId ||
    (canonicalIntent.operationKind === "invalidate"
      ? preparation.expectedCandidateVersion >= Number.MAX_SAFE_INTEGER ||
        preparation.expectedFence >= Number.MAX_SAFE_INTEGER ||
        preparation.expectedCandidateVersion + 1 !== row.rowVersion ||
        preparation.expectedFence + 1 !== row.fence ||
        row.lastMutation.mutationKind !== "link-preparation" ||
        row.lastMutation.priorCandidateVersion !== preparation.expectedCandidateVersion ||
        row.lastMutation.candidateRowVersion !== row.rowVersion
      : preparation.expectedCandidateVersion !== row.rowVersion ||
        preparation.expectedFence !== row.fence) ||
    preparation.publicationRevision !== row.key.revision ||
    preparation.revisionAuthorityVersion !== admission.revisionAuthorityVersion ||
    (admission.supersedesCommitAttemptId === null &&
      (preparation.expectedKeyEpoch !== admission.expectedKeyEpoch ||
        preparation.expectedKeyRowVersion !== admission.expectedKeyRowVersion)) ||
    preparation.replacementOf !== admission.replacementOf ||
    !samePayloadRef(preparationResult.result.ref, row.admissionPlan) ||
    !samePayloadRef(row.canonicalIntent, admission.canonicalIntent) ||
    !samePayloadRef(row.selectorManifest, admission.selectorManifest) ||
    !samePayloadRef(canonicalIntent.selectorManifest, row.selectorManifest) ||
    !samePayloadRef(canonicalIntent.idempotencyKey, row.key.keyBytes) ||
    row.key.keyDigest !== canonicalIntent.idempotencyKey.digest ||
    !samePayloadRef(candidateEnvelope.initialization, row.initialization) ||
    candidateEnvelope.candidateId !== row.candidateId ||
    candidateEnvelope.operationId !== row.operationId ||
    candidateEnvelope.initialAttemptId !== row.initialAttemptId ||
    candidateEnvelope.candidateSequence !== row.candidateSequence ||
    candidateEnvelope.admissionAttemptSequence !== row.admissionAttemptSequence ||
    candidateEnvelope.admissionTransitionId !== row.admissionTransitionId ||
    candidateEnvelope.admissionCommitAttemptId !==
      initialization.identity.admissionCommitAttemptId ||
    candidateEnvelope.admissionCommitAttemptId !== row.admissionCommitAttemptId ||
    !sameKeyAddress(candidateEnvelope.key, row.key) ||
    !samePayloadRef(candidateEnvelope.key.keyBytes, row.key.keyBytes) ||
    !samePayloadRef(candidateEnvelope.canonicalIntent, row.canonicalIntent) ||
    !samePayloadRef(candidateEnvelope.selectorManifest, row.selectorManifest) ||
    (candidateEnvelope.regenerationRequestAnchor === null) !==
      (row.regenerationRequestAnchor === null) ||
    (candidateEnvelope.regenerationRequestAnchor !== null &&
      row.regenerationRequestAnchor !== null &&
      !samePayloadRef(
        candidateEnvelope.regenerationRequestAnchor,
        row.regenerationRequestAnchor,
      )) ||
    candidateEnvelope.acceptedClock !== null ||
    candidateEnvelope.acceptedDeadline !== null ||
    initialization.basis.scopeKey !== scopeKey ||
    initialization.basis.publicationRevision !== row.key.revision ||
    !sameKeyAddress(initialization.basis.key, row.key) ||
    !samePayloadRef(initialization.basis.key.keyBytes, row.key.keyBytes) ||
    initialization.basis.candidateSequence !== row.candidateSequence ||
    !samePayloadRef(initialization.canonicalIntent, row.canonicalIntent) ||
    !samePayloadRef(initialization.selectorManifest, row.selectorManifest) ||
    initialization.identity.candidateId !== row.candidateId ||
    initialization.identity.operationId !== row.operationId ||
    initialization.identity.initialAttemptId !== row.initialAttemptId ||
    initialization.identity.candidateSequence !== row.candidateSequence ||
    initialization.identity.admissionAttemptSequence !== row.admissionAttemptSequence ||
    initialization.identity.admissionTransitionId !== row.admissionTransitionId ||
    initialization.identity.admissionCommitAttemptId !== row.admissionCommitAttemptId ||
    !Number.isSafeInteger(row.candidateCreateAttemptSequence) ||
    row.candidateCreateAttemptSequence < 1 ||
    !Number.isSafeInteger(row.candidateSequence) ||
    row.candidateSequence < 1 ||
    !Number.isSafeInteger(row.admissionAttemptSequence) ||
    row.admissionAttemptSequence < 1 ||
    !Number.isSafeInteger(row.rowVersion) ||
    row.rowVersion < 1 ||
    !Number.isSafeInteger(admission.expectedFence) ||
    admission.expectedFence < 1 ||
    effect.expectedInitializationClosureVersion !== null ||
    effect.expectedState !== "admission-plan-ready" ||
    effect.nextState !== "accepted" ||
    effect.nextWakeRetired !== true ||
    !samePayloadRef(effect.expectedPreparation, row.admissionPlan) ||
    !(await sameAuthorityValue(effect.expectedInitialAlarmWake, row.initialAlarmWake)) ||
    !row.handoffEvidence ||
    preparation.handoffEvidence === null ||
    admission.wake.provider !== "cloudflare" ||
    admission.wake.evidence.provider !== "cloudflare" ||
    admission.wake.evidence.operationId !== row.operationId ||
    admission.wake.evidence.attemptId !== row.initialAttemptId ||
    admission.wake.evidence.queueStepId !== null ||
    admission.wake.evidence.scheduleVersion === null ||
    !(await sameAuthorityValue(row.handoffEvidence, preparation.handoffEvidence)) ||
    !(await sameAuthorityValue(row.handoffEvidence, admission.wake.evidence)) ||
    admission.wake.atomicWake === null ||
    (canonicalIntent.operationKind === "invalidate"
      ? preparation.atomicWake !== null
      : preparation.atomicWake === null ||
        !(await sameAuthorityValue(preparation.atomicWake, admission.wake.atomicWake))) ||
    admission.acceptedClockBinding.operationId !== admission.operationId ||
    admission.acceptedClockBinding.attemptId !== admission.initialAttemptId ||
    admission.acceptedClockBinding.source !== "initial-admission" ||
    admission.acceptedClockObservation.clockId !== "trusted-local-policy-clock" ||
    admission.acceptedClockObservation.observedAt !==
      admission.acceptedClockBinding.acceptedAt.epochMs ||
    !Number.isSafeInteger(admission.acceptedClockBinding.acceptedAt.epochMs) ||
    admission.acceptedClockBinding.acceptedAt.observationId.length === 0 ||
    admission.publicationRevision !== row.key.revision ||
    admission.publicationRevision !== canonicalIntent.publicationRevision ||
    (canonicalIntent.operationKind === "invalidate") !== (admission.initialRetryState === null) ||
    (canonicalIntent.operationKind === "invalidate" &&
      (anchorRef !== null ||
        admission.regenerationRequestAnchor !== null ||
        admission.regenerationFixedDeadline !== null ||
        preparation.fixedDeadline !== null)) ||
    (canonicalIntent.operationKind === "regenerate" &&
      (!anchor ||
        anchor.operationId !== row.operationId ||
        anchorRef === null ||
        admission.regenerationRequestAnchor === null ||
        !samePayloadRef(admission.regenerationRequestAnchor, anchorRef) ||
        !samePayloadRef(preparation.regenerationRequestAnchor, anchorRef) ||
        admission.regenerationFixedDeadline?.epochMs !== anchor.fixedDeadline.epochMs ||
        admission.regenerationFixedDeadline?.observationId !== anchor.fixedDeadline.observationId ||
        preparation.fixedDeadline?.epochMs !== anchor.fixedDeadline.epochMs ||
        preparation.fixedDeadline?.observationId !== anchor.fixedDeadline.observationId ||
        initialization.request.kind !== "regeneration" ||
        initialization.request.anchor.fixedDeadline.epochMs !== anchor.fixedDeadline.epochMs ||
        initialization.request.anchor.fixedDeadline.observationId !==
          anchor.fixedDeadline.observationId)) ||
    (canonicalIntent.operationKind === "invalidate" &&
      initialization.request.kind !== "invalidation")
  )
    return undefined;

  if (preparation.atomicWake === null) {
    if (
      canonicalIntent.operationKind !== "invalidate" ||
      admission.wake.provider !== "cloudflare" ||
      admission.acceptedClockObservation.observedAt > Date.now()
    )
      return undefined;

    const expectedWake = await staticAuthorityPolicy.prepareInitialCloudflareWake({
      candidate: row,
      canonicalIntent,
      lifecycleBudgets: canonicalIntent.invalidationBudgets,
      acceptedAt: admission.acceptedClockBinding.acceptedAt,
      acceptedClockObservation: admission.acceptedClockObservation,
    });

    if (
      expectedWake.kind !== "ready" ||
      !sameWakeMembership(expectedWake.membership, admission.wake.atomicWake) ||
      !(await sameAuthorityValue(expectedWake.binding, admission.acceptedClockBinding))
    )
      return undefined;

    const wakeResult = await readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "wake-envelope",
          scopeKey,
          ref: expectedWake.envelopeRef,
        },
      },
      use,
    );

    if (
      wakeResult.result.kind !== "wake-envelope" ||
      !samePayloadRef(wakeResult.result.ref, expectedWake.envelopeRef) ||
      !(await sameAuthorityValue(wakeResult.result.content, expectedWake.envelope))
    )
      return undefined;
  }

  let identity: ReturnType<typeof staticAuthorityPolicy.deriveCandidateIdentity>;
  let createAttempt: ReturnType<typeof staticAuthorityPolicy.deriveCandidateCreateAttemptIdentity>;
  let admissionIdentity: ReturnType<typeof staticAuthorityPolicy.deriveAdmissionAttemptIdentity>;

  try {
    identity = staticAuthorityPolicy.deriveCandidateIdentity(initialization.basis);
    createAttempt = staticAuthorityPolicy.deriveCandidateCreateAttemptIdentity(
      initialization.basis,
      row.candidateCreateAttemptSequence,
    );
    admissionIdentity = staticAuthorityPolicy.deriveAdmissionAttemptIdentity({
      scopeKey,
      publicationRevision: row.key.revision,
      candidateId: row.candidateId,
      candidateSequence: row.candidateSequence,
      admissionAttemptSequence: row.admissionAttemptSequence,
    });
  } catch {
    return undefined;
  }

  if (
    identity.candidateId !== row.candidateId ||
    identity.operationId !== row.operationId ||
    identity.initialAttemptId !== row.initialAttemptId ||
    identity.candidateSequence !== row.candidateSequence ||
    identity.admissionTransitionId !== row.admissionTransitionId ||
    identity.admissionCommitAttemptId !== initialization.identity.admissionCommitAttemptId ||
    createAttempt.transitionId !== row.candidateCreateTransitionId ||
    createAttempt.commitAttemptId !== row.candidateCreateCommitAttemptId ||
    admissionIdentity.admissionTransitionId !== row.admissionTransitionId ||
    row.admissionCommitAttemptId !== admissionIdentity.admissionCommitAttemptId ||
    candidateEnvelope.candidateCreateTransitionId !== identity.candidateCreateTransitionId ||
    candidateEnvelope.candidateCreateCommitAttemptId !== identity.candidateCreateCommitAttemptId
  )
    return undefined;

  const closure = readAuthorityRow(
    sql,
    scopeKey,
    "initialization-closure",
    sortKey("initialization-closure", row.candidateId),
  );

  if (closure !== null) return undefined;

  if (
    admission.initialRetryState !== null &&
    (admission.initialRetryState.scopeKey !== scopeKey ||
      admission.initialRetryState.operationId !== row.operationId ||
      admission.initialRetryState.configuredAdditionalAttempts !==
        canonicalIntent.publicationRetryBudget?.additionalAttempts ||
      admission.initialRetryState.remainingAdditionalAttempts !==
        admission.initialRetryState.configuredAdditionalAttempts ||
      admission.initialRetryState.nextAttemptIndex !== 0 ||
      admission.initialRetryState.nextRetryAt !== null ||
      admission.initialRetryState.originalDeadline.epochMs !== anchor?.fixedDeadline.epochMs ||
      admission.initialRetryState.originalDeadline.observationId !==
        anchor?.fixedDeadline.observationId ||
      admission.initialRetryState.reusableOutput !== null ||
      admission.initialRetryState.rowVersion !== 1)
  )
    return undefined;

  if (admission.supersedesCommitAttemptId === null) {
    if (
      admission.commitAttemptId !== row.admissionCommitAttemptId ||
      admission.candidateEffect.expectedAdmissionCommitAttemptId !== row.admissionCommitAttemptId
    )
      return undefined;
  } else {
    const retrySequence = await readVerifiedAdmissionRetrySequence(
      sql,
      configuration,
      bucket,
      scopeKey,
      row,
      initialization,
      preparation,
      envelopePlan,
      use,
    );

    if (retrySequence === undefined) return undefined;
    const retryId = staticAuthorityPolicy.deriveAdmissionRetryCommitAttemptId({
      scopeKey,
      publicationRevision: row.key.revision,
      candidateId: row.candidateId,
      logicalTransitionId: row.admissionTransitionId,
      expectedCandidateVersion: row.rowVersion,
      mutationSequence: retrySequence.sequence,
    });

    if (admission.commitAttemptId !== retryId) return undefined;
  }

  let initialWakeEnvelopeId: string | null = null;

  if (row.initialAlarmWake !== null) {
    const resolved = await resolveCloudflareWakeMemberships(
      configuration,
      bucket,
      [row.initialAlarmWake],
      use,
    );

    if (!resolved || resolved.length !== 1) return undefined;
    initialWakeEnvelopeId = resolved[0]!.envelopeId;
  }

  return {
    candidate,
    initialization,
    preparation,
    candidateEnvelope,
    canonicalIntent,
    manifest,
    canonicalIntentDigest: admission.canonicalIntent.digest,
    initialWakeEnvelopeId,
  };
}

interface ExcludedCommitPlanPreflight {
  readonly marker: CommitAttemptRow;
  readonly plan: AuthorityCommitPlan;
  readonly receipt: CommitExclusionReceipt;
}

async function readExcludedCommitPlan(
  sql: SqlStorage,
  configuration: Configuration,
  bucket: R2Bucket,
  scopeKey: string,
  commitAttemptId: string,
  use: ProviderUse<NativeDoCommand>,
): Promise<ExcludedCommitPlanPreflight | undefined> {
  const markerValue = readAuthorityRow(
    sql,
    scopeKey,
    "commit-attempt",
    sortKey("commit-attempt", commitAttemptId),
  );

  if (
    !markerValue ||
    !staticAuthorityPayloadCodec.isCommitAttemptRow(markerValue) ||
    markerValue.status !== "excluded" ||
    !markerValue.negativeReceipt ||
    markerValue.commitAttemptId !== commitAttemptId
  )
    return undefined;

  const marker = markerValue;
  const exclusionReceipt = markerValue.negativeReceipt;
  const planResult = await readCloudflarePayload(
    configuration,
    bucket,
    {
      plan: {
        phase: "read-sealed",
        kind: "authority-commit-plan",
        scopeKey,
        ref: marker.plan,
      },
    },
    use,
  );

  if (
    planResult.result.kind !== "authority-commit-plan" ||
    !samePayloadRef(planResult.result.ref, marker.plan)
  )
    return undefined;

  const plan = planResult.result.content;

  if (
    marker.scopeKey !== scopeKey ||
    plan.scopeKey !== scopeKey ||
    marker.positiveReceipt !== null ||
    plan.commitAttemptId !== commitAttemptId ||
    marker.transitionId !== plan.transitionId ||
    marker.exactPlanDigest !== marker.plan.digest ||
    marker.expectedConditionsDigest !== plan.expectedConditionsDigest ||
    !(await authorityConditionsDigestMatches(plan)) ||
    !staticAuthorityPolicy.validateCommitExclusionReceipt(
      plan,
      marker.plan,
      marker.exactPlanDigest,
      exclusionReceipt,
    )
  )
    return undefined;

  return { marker, plan, receipt: exclusionReceipt };
}

async function readVerifiedAdmissionRetrySequence(
  sql: SqlStorage,
  configuration: Configuration,
  bucket: R2Bucket,
  scopeKey: string,
  candidate: AdmissionCandidateRow,
  initialization: CandidateInitializationContent,
  preparation: AdmissionPreparationContent,
  current: Extract<AuthorityCommitPlan, { readonly kind: "admission" }>,
  use: ProviderUse<NativeDoCommand>,
): Promise<
  { readonly sequence: number; readonly exclusions: readonly CommitExclusionReceipt[] } | undefined
> {
  const admission = current.plan;
  const effect = admission.candidateEffect;
  let assigned: ReturnType<typeof staticAuthorityPolicy.deriveAdmissionAttemptIdentity>;

  try {
    assigned = staticAuthorityPolicy.deriveAdmissionAttemptIdentity({
      scopeKey,
      publicationRevision: candidate.key.revision,
      candidateId: candidate.candidateId,
      candidateSequence: candidate.candidateSequence,
      admissionAttemptSequence: candidate.admissionAttemptSequence,
    });
  } catch {
    return undefined;
  }

  if (
    candidate.key.scopeKey !== scopeKey ||
    current.scopeKey !== scopeKey ||
    assigned.admissionTransitionId !== candidate.admissionTransitionId ||
    assigned.admissionCommitAttemptId !== effect.expectedAdmissionCommitAttemptId ||
    current.transitionId !== assigned.admissionTransitionId ||
    current.commitAttemptId !== admission.commitAttemptId ||
    admission.transitionId !== assigned.admissionTransitionId ||
    admission.candidateId !== candidate.candidateId ||
    admission.operationId !== candidate.operationId ||
    admission.initialAttemptId !== candidate.initialAttemptId ||
    admission.publicationRevision !== candidate.key.revision ||
    !sameKeyAddress(admission.key, candidate.key) ||
    !samePayloadRef(admission.key.keyBytes, candidate.key.keyBytes) ||
    !samePayloadRef(admission.canonicalIntent, candidate.canonicalIntent) ||
    !samePayloadRef(admission.selectorManifest, candidate.selectorManifest) ||
    !samePayloadRef(admission.admissionPreparation, candidate.admissionPlan) ||
    preparation.candidateId !== candidate.candidateId ||
    preparation.operationId !== candidate.operationId ||
    preparation.attemptId !== candidate.initialAttemptId ||
    preparation.transitionId !== assigned.admissionTransitionId ||
    preparation.commitAttemptId !== assigned.admissionCommitAttemptId ||
    preparation.publicationRevision !== candidate.key.revision ||
    preparation.revisionAuthorityVersion !== admission.revisionAuthorityVersion ||
    !samePolicyInstant(preparation.fixedDeadline, admission.regenerationFixedDeadline) ||
    effect.candidateId !== candidate.candidateId ||
    !samePayloadRef(effect.initialization, candidate.initialization) ||
    effect.expectedInitializationClosureVersion !== null ||
    effect.expectedState !== "admission-plan-ready" ||
    effect.nextState !== "accepted" ||
    effect.nextWakeRetired !== true ||
    effect.expectedLastMutation.candidateRowVersion !== effect.expectedCandidateVersion ||
    effect.mutationSequence !== effect.expectedLastMutation.mutationSequence + 1 ||
    !(await sameAuthorityValue(effect.expectedInitialAlarmWake, candidate.initialAlarmWake)) ||
    effect.expectedAdmissionTransitionId !== assigned.admissionTransitionId ||
    effect.nextAdmissionCommitAttemptId !== current.commitAttemptId ||
    !samePayloadRef(effect.expectedPreparation, candidate.admissionPlan) ||
    admission.supersedesCommitAttemptId === null ||
    admission.selectedPending !== undefined ||
    admission.selectedReservation !== undefined ||
    initialization.replacement.kind === "selected-reservation"
  )
    return undefined;

  const initialExpiry =
    initialization.replacement.kind === "full-expiry"
      ? initialization.replacement.fullExpiry
      : null;

  if (
    initialExpiry === null
      ? preparation.expectedKeyEpoch !== null ||
        preparation.expectedKeyRowVersion !== null ||
        preparation.replacementOf !== null ||
        preparation.replacementLookupUntil !== null
      : preparation.expectedKeyEpoch !== initialExpiry.expectedKeyEpoch ||
        preparation.expectedKeyRowVersion !== initialExpiry.expectedKeyRowVersion ||
        preparation.replacementOf !== initialExpiry.previousOperationId ||
        !sameKeyAddress(initialExpiry.key, candidate.key) ||
        !samePayloadRef(initialExpiry.key.keyBytes, candidate.key.keyBytes) ||
        !samePolicyInstant(
          preparation.replacementLookupUntil,
          initialExpiry.authoritativeLookupUntil,
        )
  )
    return undefined;

  const history: ExcludedCommitPlanPreflight[] = [];
  const seen = new Set<string>();
  let predecessorId: string | null = admission.supersedesCommitAttemptId;

  while (predecessorId !== null) {
    if (seen.has(predecessorId)) return undefined;
    seen.add(predecessorId);
    const predecessor = await readExcludedCommitPlan(
      sql,
      configuration,
      bucket,
      scopeKey,
      predecessorId,
      use,
    );

    if (!predecessor || predecessor.plan.kind !== "admission") return undefined;
    history.push(predecessor);
    predecessorId = predecessor.plan.plan.supersedesCommitAttemptId;
  }

  history.reverse();
  if (history.length === 0 || !Number.isSafeInteger(history.length + 1)) return undefined;

  let expectedKeyEpoch = preparation.expectedKeyEpoch;
  let expectedKeyRowVersion = preparation.expectedKeyRowVersion;
  let previousFence: number | null = null;

  for (const [index, entry] of history.entries()) {
    if (entry.plan.kind !== "admission") return undefined;
    const prior = entry.plan.plan;
    const priorEffect = prior.candidateEffect;
    const expectedId =
      index === 0
        ? assigned.admissionCommitAttemptId
        : staticAuthorityPolicy.deriveAdmissionRetryCommitAttemptId({
            scopeKey,
            publicationRevision: candidate.key.revision,
            candidateId: candidate.candidateId,
            logicalTransitionId: candidate.admissionTransitionId,
            expectedCandidateVersion: effect.expectedCandidateVersion,
            mutationSequence: index + 1,
          });

    if (
      entry.marker.scopeKey !== scopeKey ||
      entry.marker.expectedFence !== prior.expectedFence ||
      entry.marker.positiveReceipt !== null ||
      entry.receipt.rowVersion !== entry.marker.rowVersion ||
      entry.receipt.operationId !== candidate.operationId ||
      entry.plan.scopeKey !== scopeKey ||
      entry.plan.commitAttemptId !== expectedId ||
      entry.plan.transitionId !== candidate.admissionTransitionId ||
      prior.commitAttemptId !== expectedId ||
      prior.transitionId !== candidate.admissionTransitionId ||
      prior.supersedesCommitAttemptId !==
        (index === 0 ? null : history[index - 1]!.plan.commitAttemptId) ||
      prior.candidateId !== candidate.candidateId ||
      prior.operationId !== candidate.operationId ||
      prior.initialAttemptId !== candidate.initialAttemptId ||
      prior.selectedPending !== undefined ||
      prior.selectedReservation !== undefined ||
      prior.expectedRevisionRowVersion !== admission.expectedRevisionRowVersion ||
      prior.nextKeyEpoch !==
        staticAuthorityPolicy.deriveAdmissionKeyEpoch(
          candidate.key,
          candidate.admissionTransitionId,
        ) ||
      prior.publicationRevision !== candidate.key.revision ||
      prior.revisionAuthorityVersion !== admission.revisionAuthorityVersion ||
      !sameKeyAddress(prior.key, candidate.key) ||
      !samePayloadRef(prior.key.keyBytes, candidate.key.keyBytes) ||
      !samePayloadRef(prior.canonicalIntent, candidate.canonicalIntent) ||
      !samePayloadRef(prior.selectorManifest, candidate.selectorManifest) ||
      !samePayloadRef(prior.admissionPreparation, candidate.admissionPlan) ||
      (prior.regenerationRequestAnchor === null
        ? candidate.regenerationRequestAnchor !== null
        : !samePayloadRef(prior.regenerationRequestAnchor, candidate.regenerationRequestAnchor)) ||
      !samePolicyInstant(prior.regenerationFixedDeadline, admission.regenerationFixedDeadline) ||
      !(await sameAuthorityValue(prior.acceptedClockBinding, admission.acceptedClockBinding)) ||
      !(await sameAuthorityValue(
        prior.acceptedClockObservation,
        admission.acceptedClockObservation,
      )) ||
      !(await sameAuthorityValue(prior.wake, admission.wake)) ||
      priorEffect.candidateId !== candidate.candidateId ||
      !samePayloadRef(priorEffect.initialization, candidate.initialization) ||
      priorEffect.expectedCandidateVersion !== effect.expectedCandidateVersion ||
      priorEffect.mutationSequence !== effect.mutationSequence ||
      !sameCandidateMutationLocator(
        priorEffect.expectedLastMutation,
        effect.expectedLastMutation,
      ) ||
      priorEffect.expectedState !== "admission-plan-ready" ||
      priorEffect.expectedInitializationClosureVersion !== null ||
      priorEffect.nextState !== "accepted" ||
      priorEffect.nextWakeRetired !== true ||
      !(await sameAuthorityValue(
        priorEffect.expectedInitialAlarmWake,
        candidate.initialAlarmWake,
      )) ||
      priorEffect.expectedAdmissionTransitionId !== candidate.admissionTransitionId ||
      priorEffect.expectedAdmissionCommitAttemptId !== assigned.admissionCommitAttemptId ||
      priorEffect.nextAdmissionCommitAttemptId !== expectedId ||
      !samePayloadRef(priorEffect.expectedPreparation, candidate.admissionPlan) ||
      prior.expectedKeyEpoch !== expectedKeyEpoch ||
      prior.expectedKeyRowVersion !== expectedKeyRowVersion ||
      (previousFence !== null && prior.expectedFence < previousFence) ||
      entry.receipt.resultingFence < prior.expectedFence
    )
      return undefined;

    const expiry = entry.plan.exclusion.keyExpiry;

    if (initialExpiry === null) {
      if (
        prior.replacement !== null ||
        prior.replacementOf !== null ||
        expiry !== null ||
        entry.receipt.resultingKeyEpoch !== null
      )
        return undefined;
    } else {
      if (
        prior.replacement === null ||
        expiry === null ||
        expectedKeyEpoch === null ||
        expectedKeyRowVersion === null ||
        prior.replacementOf !== initialExpiry.previousOperationId ||
        prior.replacement.previousOperationId !== initialExpiry.previousOperationId ||
        prior.replacement.expectedKeyEpoch !== expectedKeyEpoch ||
        prior.replacement.expectedKeyRowVersion !== expectedKeyRowVersion ||
        prior.replacement.expectedFence !== prior.expectedFence ||
        !sameKeyAddress(prior.replacement.key, candidate.key) ||
        !samePayloadRef(prior.replacement.key.keyBytes, candidate.key.keyBytes) ||
        !samePolicyInstant(
          prior.replacement.authoritativeLookupUntil,
          initialExpiry.authoritativeLookupUntil,
        ) ||
        !(await sameAuthorityValue(expiry.condition, prior.replacement)) ||
        expiry.nextKeyEpoch !== prior.nextKeyEpoch ||
        expiry.nextFence !== prior.expectedFence + 1 ||
        entry.receipt.resultingFence !== expiry.nextFence ||
        entry.receipt.resultingKeyEpoch !== expiry.nextKeyEpoch ||
        !Number.isSafeInteger(expectedKeyRowVersion + 1)
      )
        return undefined;

      expectedKeyEpoch = expiry.nextKeyEpoch;
      expectedKeyRowVersion += 1;
    }

    previousFence = entry.receipt.resultingFence;
  }

  if (
    admission.supersedesCommitAttemptId !== history[history.length - 1]!.plan.commitAttemptId ||
    admission.expectedKeyEpoch !== expectedKeyEpoch ||
    admission.expectedKeyRowVersion !== expectedKeyRowVersion ||
    admission.nextKeyEpoch !==
      staticAuthorityPolicy.deriveAdmissionKeyEpoch(
        candidate.key,
        candidate.admissionTransitionId,
      ) ||
    (previousFence !== null && admission.expectedFence < previousFence)
  )
    return undefined;

  if (initialExpiry === null) {
    if (
      admission.replacement !== null ||
      admission.replacementOf !== null ||
      current.exclusion.keyExpiry !== null
    )
      return undefined;
  } else if (
    admission.replacement === null ||
    current.exclusion.keyExpiry === null ||
    admission.replacementOf !== initialExpiry.previousOperationId ||
    admission.replacement.previousOperationId !== initialExpiry.previousOperationId ||
    admission.replacement.expectedKeyEpoch !== expectedKeyEpoch ||
    admission.replacement.expectedKeyRowVersion !== expectedKeyRowVersion ||
    admission.replacement.expectedFence !== admission.expectedFence ||
    !sameKeyAddress(admission.replacement.key, candidate.key) ||
    !samePayloadRef(admission.replacement.key.keyBytes, candidate.key.keyBytes) ||
    !samePolicyInstant(
      admission.replacement.authoritativeLookupUntil,
      initialExpiry.authoritativeLookupUntil,
    ) ||
    !(await sameAuthorityValue(current.exclusion.keyExpiry.condition, admission.replacement)) ||
    current.exclusion.keyExpiry.nextKeyEpoch !== admission.nextKeyEpoch ||
    current.exclusion.keyExpiry.nextFence !== admission.expectedFence + 1
  )
    return undefined;

  return { sequence: history.length + 1, exclusions: history.map((entry) => entry.receipt) };
}

async function readAppliedCandidateMutationPlan(
  sql: SqlStorage,
  configuration: Configuration,
  bucket: R2Bucket,
  scopeKey: string,
  receipt: CandidateMutationReceipt,
  use: ProviderUse<NativeDoCommand>,
): Promise<{ readonly marker: CommitAttemptRow; readonly plan: AuthorityCommitPlan } | undefined> {
  const markerValue = readAuthorityRow(
    sql,
    scopeKey,
    "commit-attempt",
    sortKey("commit-attempt", receipt.commitAttemptId),
  );

  if (
    !markerValue ||
    !staticAuthorityPayloadCodec.isCommitAttemptRow(markerValue) ||
    markerValue.status !== "applied" ||
    markerValue.positiveReceipt === null
  )
    return undefined;

  const marker = markerValue as CommitAttemptRow;

  if (!(await sameAuthorityValue(marker.positiveReceipt, receipt))) return undefined;
  const planResult = await readCloudflarePayload(
    configuration,
    bucket,
    {
      plan: {
        phase: "read-sealed",
        kind: "authority-commit-plan",
        scopeKey,
        ref: marker.plan,
      },
    },
    use,
  );
  const plan =
    planResult.result.kind === "authority-commit-plan" ? planResult.result.content : undefined;

  if (
    !plan ||
    plan.commitAttemptId !== receipt.commitAttemptId ||
    plan.transitionId !== receipt.transitionId ||
    !samePayloadRef(marker.plan, receipt.plan) ||
    marker.exactPlanDigest !== receipt.exactPlanDigest ||
    marker.expectedConditionsDigest !== plan.expectedConditionsDigest ||
    !(await authorityConditionsDigestMatches(plan))
  )
    return undefined;

  return { marker, plan };
}

function candidateHistoryMatches(
  candidate: AdmissionCandidateRow,
  history: CandidateHistoryLink,
): boolean {
  return (
    candidate.candidateId === history.candidateId &&
    candidate.candidateSequence === history.candidateSequence &&
    candidate.rowVersion === history.candidateRowVersion &&
    candidate.candidateCreateCommitAttemptId === history.candidateCreateCommitAttemptId &&
    sameCandidateMutationLocator(candidate.lastMutation, history.lastMutation)
  );
}

function sameAcceptedClockRef(left: AttemptRow["clock"], right: AttemptRow["clock"]): boolean {
  return (
    left.operationId === right.operationId &&
    left.attemptId === right.attemptId &&
    samePolicyInstant(left.acceptedAt, right.acceptedAt) &&
    samePolicyInstant(left.fixedDeadline, right.fixedDeadline) &&
    left.durableRowVersion === right.durableRowVersion
  );
}

async function readInitialAcceptedClockBinding(
  sql: SqlStorage,
  configuration: Configuration,
  bucket: R2Bucket,
  operation: OperationRow,
  use: ProviderUse<NativeDoCommand>,
): Promise<FullAcceptedClockBinding | undefined> {
  const candidate = readCurrentCandidateByKey(sql, operation.scopeKey, operation.key);

  if (
    !candidate ||
    candidate.row.operationId !== operation.operationId ||
    candidate.row.state !== "accepted" ||
    candidate.row.lastMutation.mutationKind !== "admit-candidate" ||
    candidate.row.admissionCommitAttemptId !== candidate.row.lastMutation.commitAttemptId
  )
    return undefined;

  const markerValue = readAuthorityRow(
    sql,
    operation.scopeKey,
    "commit-attempt",
    sortKey("commit-attempt", candidate.row.admissionCommitAttemptId),
  );

  if (
    !markerValue ||
    !staticAuthorityPayloadCodec.isCommitAttemptRow(markerValue) ||
    markerValue.status !== "applied" ||
    markerValue.positiveReceipt === null
  )
    return undefined;

  const marker = markerValue as CommitAttemptRow;
  const planResult = await readCloudflarePayload(
    configuration,
    bucket,
    {
      plan: {
        phase: "read-sealed",
        kind: "authority-commit-plan",
        scopeKey: operation.scopeKey,
        ref: marker.plan,
      },
    },
    use,
  );
  const planRead = planResult.result;

  if (planRead.kind !== "authority-commit-plan") return undefined;
  const plan = planRead.content;

  if (
    !plan ||
    plan.kind !== "admission" ||
    plan.plan.operationId !== operation.operationId ||
    plan.plan.candidateId !== candidate.row.candidateId ||
    plan.commitAttemptId !== candidate.row.admissionCommitAttemptId ||
    marker.transitionId !== plan.transitionId ||
    !samePayloadRef(marker.plan, planRead.ref) ||
    marker.expectedConditionsDigest !== plan.expectedConditionsDigest ||
    !samePayloadRef(plan.plan.canonicalIntent, operation.canonicalIntent) ||
    !(await authorityConditionsDigestMatches(plan))
  )
    return undefined;

  return plan.plan.acceptedClockBinding;
}

async function readAttemptAcceptedClockBinding(
  sql: SqlStorage,
  configuration: Configuration,
  bucket: R2Bucket,
  operation: OperationRow,
  attempt: AttemptRow,
  use: ProviderUse<NativeDoCommand>,
): Promise<FullAcceptedClockBinding | undefined> {
  if (attempt.kind === "initial") {
    const original = await readInitialAcceptedClockBinding(
      sql,
      configuration,
      bucket,
      operation,
      use,
    );

    if (
      original &&
      original.source === "initial-admission" &&
      sameAcceptedClockRef(attempt.clock, operation.acceptedClockBinding)
    )
      return original;

    return undefined;
  }

  const original = await readInitialAcceptedClockBinding(
    sql,
    configuration,
    bucket,
    operation,
    use,
  );

  if (!original) return undefined;
  const recovery = staticAuthorityPolicy.makeRecoveryAcceptedClockBinding({
    original,
    operationId: operation.operationId,
    attemptId: attempt.attemptId,
    acceptedAt: attempt.clock.acceptedAt,
  });

  if (
    !recovery ||
    recovery.source !== "recovery-admission" ||
    !sameAcceptedClockRef(attempt.clock, {
      operationId: recovery.operationId,
      attemptId: recovery.attemptId,
      acceptedAt: recovery.acceptedAt,
      fixedDeadline: recovery.fixedDeadline,
      durableRowVersion: attempt.clock.durableRowVersion,
    })
  )
    return undefined;

  return recovery;
}

async function readAppliedInvalidationAdmissionPlan(
  sql: SqlStorage,
  configuration: Configuration,
  bucket: R2Bucket,
  operation: OperationRow,
  use: ProviderUse<NativeDoCommand>,
): Promise<AppliedInvalidationAdmissionPlanPreflight | undefined> {
  const planRef = operation.invalidationPurgePlan;

  if (
    planRef === null ||
    operation.operationKind !== "invalidate" ||
    operation.requiredPurge !== "required"
  )
    return undefined;

  const loaded = await readCloudflarePayload(
    configuration,
    bucket,
    {
      plan: {
        phase: "read-sealed",
        kind: "authority-commit-plan",
        scopeKey: operation.scopeKey,
        ref: planRef,
      },
    },
    use,
  );

  if (
    loaded.result.kind !== "authority-commit-plan" ||
    !samePayloadRef(loaded.result.ref, planRef) ||
    loaded.result.content.kind !== "admission"
  )
    return undefined;

  const plan = loaded.result.content as Extract<
    AuthorityCommitPlan,
    { readonly kind: "admission" }
  >;
  const markerValue = readAuthorityRow(
    sql,
    operation.scopeKey,
    "commit-attempt",
    sortKey("commit-attempt", plan.commitAttemptId),
  );

  if (
    !markerValue ||
    !("expectedConditionsDigest" in markerValue) ||
    markerValue.status !== "applied" ||
    !markerValue.positiveReceipt ||
    markerValue.negativeReceipt !== null ||
    markerValue.commitAttemptId !== plan.commitAttemptId ||
    markerValue.transitionId !== plan.transitionId ||
    !samePayloadRef(markerValue.plan, planRef) ||
    markerValue.exactPlanDigest !== planRef.digest ||
    markerValue.expectedConditionsDigest !== plan.expectedConditionsDigest ||
    plan.scopeKey !== operation.scopeKey ||
    plan.plan.operationId !== operation.operationId ||
    plan.plan.initialAttemptId !== operation.initialAttemptId ||
    plan.plan.initialNextRecoverySequence !== 1 ||
    plan.plan.invalidationPurgeCapture === null ||
    !sameKeyAddress(plan.plan.key, operation.key) ||
    !samePayloadRef(plan.plan.canonicalIntent, operation.canonicalIntent) ||
    !samePayloadRef(plan.plan.selectorManifest, operation.selectorManifest) ||
    !samePayloadRef(planRef, operation.invalidationPurgePlan) ||
    !(await authorityConditionsDigestMatches(plan))
  )
    return undefined;

  const receipt = markerValue.positiveReceipt;

  if (
    !("candidateMutation" in receipt) ||
    receipt.candidateMutation === null ||
    receipt.status !== "applied" ||
    receipt.operationId !== operation.operationId ||
    receipt.transitionId !== plan.transitionId ||
    receipt.commitAttemptId !== plan.commitAttemptId ||
    !samePayloadRef(receipt.plan, planRef) ||
    receipt.exactPlanDigest !== planRef.digest ||
    receipt.candidateMutation.transitionId !== plan.transitionId ||
    receipt.candidateMutation.commitAttemptId !== plan.commitAttemptId ||
    receipt.candidateMutation.candidateId !== plan.plan.candidateId ||
    receipt.candidateMutation.mutationKind !== "admit-candidate"
  )
    return undefined;

  return {
    planRef,
    plan,
    receipt: receipt as AdmissionTransitionReceipt,
  };
}

interface InvalidationPurgeStepSettlementSnapshot {
  readonly effect: InvalidationPurgeExpectedEffect;
  readonly externalStep: ExternalStepRow | null;
  readonly preparationMarker: CommitAttemptRow | null;
  readonly preparationPlan: AuthorityCommitPlan | null;
  readonly requestRead: RequiredPurgeStepSettlementRead["requestRead"];
  readonly receiptRead: RequiredPurgeStepSettlementRead["receiptRead"];
  readonly observationRead: RequiredPurgeStepSettlementRead["observationRead"];
}
interface InvalidationPurgeStrongSnapshot {
  readonly fence: number;
  readonly scopeRead: InvalidationPurgeStrongRead;
  readonly joinRead: InvalidationPurgeStrongRead;
  readonly operation: OperationRow;
  readonly attempt: AttemptRow;
}
function sameByteArrays(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;

  for (let index = 0; index < left.byteLength; index++)
    if (left[index] !== right[index]) return false;

  return true;
}
function sameStoredAuthorityJson(left: unknown, right: unknown): boolean {
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}
function readInvalidationPurgeStrongSnapshot(
  sql: SqlStorage,
  projectionInput: InvalidationPurgeExpectedEffectsProjectionInput,
): InvalidationPurgeStrongSnapshot | undefined {
  const scopeKey = projectionInput.operation.scopeKey;
  const scopeValue = readScopeFenceRow(sql, scopeKey);

  if (!scopeValue || !("fence" in scopeValue) || !("rowVersion" in scopeValue)) return undefined;
  const scopeRow = scopeValue as ScopeFenceRow;
  const fence = scopeFence(sql, scopeKey);

  if (
    fence === undefined ||
    !safeInteger(fence) ||
    fence < 1 ||
    scopeRow.scopeKey !== scopeKey ||
    scopeRow.fence !== fence ||
    !safeInteger(scopeRow.rowVersion) ||
    scopeRow.rowVersion < 1
  )
    return undefined;

  const operationValue = readOperationRow(sql, scopeKey, projectionInput.operation.operationId);
  const attemptValue = readAuthorityRow(
    sql,
    scopeKey,
    "attempt",
    sortKey("attempt", projectionInput.operation.operationId, projectionInput.attempt.attemptId),
  );

  if (
    !operationValue ||
    !("initialAttemptId" in operationValue) ||
    !attemptValue ||
    !("ownerEpoch" in attemptValue) ||
    !sameStoredAuthorityJson(operationValue, projectionInput.operation) ||
    !sameStoredAuthorityJson(attemptValue, projectionInput.attempt) ||
    scopeFence(sql, scopeKey) !== fence
  )
    return undefined;

  return {
    fence,
    scopeRead: {
      query: { kind: "scope-fence", scopeKey },
      page: {
        rows: [scopeRow],
        nextCursor: null,
        fence,
        consistency: "single-region-strong",
      },
    },
    joinRead: {
      query: {
        kind: "join-live",
        scopeKey,
        operationId: projectionInput.operation.operationId,
        attemptId: projectionInput.attempt.attemptId,
      },
      page: {
        rows: [operationValue, attemptValue],
        nextCursor: null,
        fence,
        consistency: "single-region-strong",
      },
    },
    operation: operationValue as OperationRow,
    attempt: attemptValue as AttemptRow,
  };
}
async function readCloudflareInvalidationPurgeProjectionInput(
  sql: SqlStorage,
  configuration: Configuration,
  bucket: R2Bucket,
  operation: OperationRow,
  attempt: AttemptRow,
  use: ProviderUse<NativeDoCommand>,
): Promise<InvalidationPurgeExpectedEffectsProjectionInput | undefined> {
  if (
    configuration.resources.provider !== "cloudflare" ||
    operation.operationKind !== "invalidate" ||
    operation.requiredPurge !== "required" ||
    attempt.operationId !== operation.operationId
  )
    return undefined;

  const [appliedAdmission, intentResult, acceptedClock] = await Promise.all([
    readAppliedInvalidationAdmissionPlan(sql, configuration, bucket, operation, use),
    readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "canonical-intent",
          scopeKey: operation.scopeKey,
          ref: operation.canonicalIntent,
        },
      },
      use,
    ),
    readAttemptAcceptedClockBinding(sql, configuration, bucket, operation, attempt, use),
  ]);

  if (
    !appliedAdmission ||
    intentResult.result.kind !== "canonical-intent" ||
    !samePayloadRef(intentResult.result.ref, operation.canonicalIntent) ||
    !acceptedClock
  )
    return undefined;

  return {
    operation,
    attempt,
    canonicalIntentRef: operation.canonicalIntent,
    canonicalIntent: intentResult.result.content,
    acceptedAdmissionPlanRef: appliedAdmission.planRef,
    acceptedAdmissionPlan: appliedAdmission.plan,
    acceptedAdmissionReceipt: appliedAdmission.receipt,
    acceptedOperationClock: { ref: attempt.clock, content: acceptedClock },
    finalizedTagFacts: null,
    configuration,
  };
}
async function readInvalidationPurgeStepSettlementSnapshots(
  sql: SqlStorage,
  configuration: Configuration,
  bucket: R2Bucket,
  projected: InvalidationPurgeExpectedEffectsProjection,
  use: ProviderUse<NativeDoCommand>,
): Promise<InvalidationPurgeStepSettlementSnapshot[] | undefined> {
  const snapshots: InvalidationPurgeStepSettlementSnapshot[] = [];

  for (const effect of projected.effects) {
    if (effect.provider !== "cloudflare") return undefined;
    const externalValue = readAuthorityRow(
      sql,
      projected.scopeKey,
      "external-step",
      sortKey("external-step", effect.stepId),
    );
    const markerValue = readAuthorityRow(
      sql,
      projected.scopeKey,
      "commit-attempt",
      sortKey("commit-attempt", effect.firstPreparationCommitAttemptId),
    );

    if (externalValue === undefined || markerValue === undefined) return undefined;
    if (externalValue !== null && !("stepId" in externalValue)) return undefined;

    if (markerValue !== null && !staticAuthorityPayloadCodec.isCommitAttemptRow(markerValue))
      return undefined;

    const externalStep = externalValue === null ? null : (externalValue as ExternalStepRow);
    const preparationMarker = markerValue === null ? null : (markerValue as CommitAttemptRow);

    if (
      (externalStep !== null && externalStep.stepId !== effect.stepId) ||
      (preparationMarker !== null &&
        preparationMarker.commitAttemptId !== effect.firstPreparationCommitAttemptId)
    )
      return undefined;

    let preparationPlan: AuthorityCommitPlan | null = null;
    let requestRead: RequiredPurgeStepSettlementRead["requestRead"] = null;

    if (preparationMarker !== null) {
      const planResult = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "authority-commit-plan",
            scopeKey: projected.scopeKey,
            ref: preparationMarker.plan,
          },
        },
        use,
      );

      if (
        planResult.result.kind !== "authority-commit-plan" ||
        !samePayloadRef(planResult.result.ref, preparationMarker.plan)
      )
        return undefined;

      preparationPlan = planResult.result.content;

      const requestResult = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "provider-request",
            scopeKey: projected.scopeKey,
            ref: effect.requestRef,
          },
        },
        use,
      );

      if (
        requestResult.result.kind === "provider-request" &&
        samePayloadRef(requestResult.result.ref, effect.requestRef)
      ) {
        const encodedRequest = await staticAuthorityPayloadCodec.encode(
          "provider-request",
          requestResult.result.content,
        );

        if (
          !(await sameAuthorityValue(requestResult.result.content, effect.request)) ||
          encodedRequest.digest !== effect.requestRef.digest ||
          encodedRequest.bytes.byteLength !== effect.requestRef.byteLength ||
          !samePayloadRef(requestResult.result.ref, effect.requestRef) ||
          encodedRequest.bytes.byteLength !== effect.requestBytes.byteLength ||
          encodedRequest.bytes.some((byte, index) => byte !== effect.requestBytes[index])
        )
          return undefined;

        requestRead = {
          ref: requestResult.result.ref,
          content: requestResult.result.content,
          bytes: encodedRequest.bytes,
        };
      } else if (requestResult.result.kind !== "absent") {
        return undefined;
      }

      if (preparationMarker.status === "applied" && externalStep !== null && requestRead === null)
        return undefined;
    }

    let receiptRead: RequiredPurgeStepSettlementRead["receiptRead"] = null;

    if (externalStep?.receipt !== null && externalStep?.receipt !== undefined) {
      const receiptResult = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "provider-receipt",
            scopeKey: projected.scopeKey,
            ref: externalStep.receipt,
          },
        },
        use,
      );

      if (
        receiptResult.result.kind !== "provider-receipt" ||
        !samePayloadRef(receiptResult.result.ref, externalStep.receipt)
      )
        return undefined;

      receiptRead = { ref: receiptResult.result.ref, content: receiptResult.result.content };
    }

    let observationRead: RequiredPurgeStepSettlementRead["observationRead"] = null;

    if (externalStep?.observation !== null && externalStep?.observation !== undefined) {
      const observationResult = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "provider-observation",
            scopeKey: projected.scopeKey,
            ref: externalStep.observation,
          },
        },
        use,
      );

      if (
        observationResult.result.kind !== "provider-observation" ||
        !samePayloadRef(observationResult.result.ref, externalStep.observation)
      )
        return undefined;

      observationRead = {
        ref: observationResult.result.ref,
        content: observationResult.result.content,
      };
    }

    snapshots.push({
      effect,
      externalStep,
      preparationMarker,
      preparationPlan,
      requestRead,
      receiptRead,
      observationRead,
    });
  }

  return snapshots;
}
async function readCloudflareRequiredPurgeSettlementEvidence(
  storage: DurableObjectStorage,
  sql: SqlStorage,
  projectionInput: InvalidationPurgeExpectedEffectsProjectionInput,
  projected: InvalidationPurgeExpectedEffectsProjection,
  snapshots: readonly InvalidationPurgeStepSettlementSnapshot[],
): Promise<RequiredPurgeSettlementEvidence | undefined> {
  if (snapshots.length !== projected.effects.length) return undefined;
  return storage.transaction(async () => {
    const strong = readInvalidationPurgeStrongSnapshot(sql, projectionInput);

    if (!strong) return undefined;
    const stepReads: RequiredPurgeStepSettlementRead[] = [];

    for (let index = 0; index < projected.effects.length; index++) {
      const effect = projected.effects[index]!;
      const snapshot = snapshots[index]!;

      if (snapshot.effect.stepId !== effect.stepId) return undefined;
      const externalValue = readAuthorityRow(
        sql,
        projected.scopeKey,
        "external-step",
        sortKey("external-step", effect.stepId),
      );
      const markerValue = readAuthorityRow(
        sql,
        projected.scopeKey,
        "commit-attempt",
        sortKey("commit-attempt", effect.firstPreparationCommitAttemptId),
      );

      if (
        externalValue === undefined ||
        markerValue === undefined ||
        !sameStoredAuthorityJson(externalValue, snapshot.externalStep) ||
        !sameStoredAuthorityJson(markerValue, snapshot.preparationMarker)
      )
        return undefined;

      stepReads.push({
        externalStepRead: {
          query: {
            kind: "external-step",
            scopeKey: projected.scopeKey,
            stepId: effect.stepId,
          },
          page: {
            rows: snapshot.externalStep === null ? [] : [snapshot.externalStep],
            nextCursor: null,
            fence: strong.fence,
            consistency: "single-region-strong",
          },
        },
        preparationMarkerRead: {
          query: {
            kind: "commit-attempt",
            scopeKey: projected.scopeKey,
            commitAttemptId: effect.firstPreparationCommitAttemptId,
          },
          page: {
            rows: snapshot.preparationMarker === null ? [] : [snapshot.preparationMarker],
            nextCursor: null,
            fence: strong.fence,
            consistency: "single-region-strong",
          },
        },
        preparationPlan: snapshot.preparationPlan,
        requestRead: snapshot.requestRead,
        receiptRead: snapshot.receiptRead,
        observationRead: snapshot.observationRead,
      });
    }

    if (scopeFence(sql, projected.scopeKey) !== strong.fence) return undefined;
    return {
      projectionInput,
      currentScopeRead: strong.scopeRead,
      currentJoinRead: strong.joinRead,
      stepReads,
    };
  });
}

async function readNativeTransitionPreflight(
  storage: DurableObjectStorage,
  sql: SqlStorage,
  configuration: Configuration,
  bucket: R2Bucket,
  planRef: AuthorityCommitPlanRef,
  envelopePlan: Extract<AuthorityCommitPlan, { readonly kind: "transition" }>,
  action: "apply" | "exclude",
  use: ProviderUse<NativeDoCommand>,
): Promise<NativeTransitionPreflight | undefined> {
  const mutation = envelopePlan.plan;
  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);

  if (mutation.kind === "prepare-external-step") {
    if (mutation.address.action === "queue-send" || mutation.candidateCondition !== null)
      return undefined;

    const operationValue = readOperationRow(sql, scopeKey, mutation.address.operationId);
    const attemptValue = readAuthorityRow(
      sql,
      scopeKey,
      "attempt",
      sortKey("attempt", mutation.address.operationId, mutation.address.attemptId),
    );
    const rowValue = readAuthorityRow(
      sql,
      scopeKey,
      "external-step",
      sortKey("external-step", mutation.stepId),
    );

    if (
      !operationValue ||
      !("initialAttemptId" in operationValue) ||
      !attemptValue ||
      !("ownerEpoch" in attemptValue) ||
      rowValue === undefined ||
      mutation.expectedRowVersion !== null ||
      rowValue !== null ||
      operationValue.operationId !== mutation.address.operationId ||
      attemptValue.operationId !== mutation.address.operationId ||
      attemptValue.attemptId !== mutation.address.attemptId ||
      attemptValue.kind !== mutation.address.phase
    )
      return undefined;

    const operation = operationValue as OperationRow;
    const attempt = attemptValue as AttemptRow;
    const [requestResult, anchorResult] = await Promise.all([
      readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "provider-request",
            scopeKey,
            ref: mutation.exactRequest,
          },
        },
        use,
      ),
      mutation.regenerationRequestAnchor === null
        ? Promise.resolve(null)
        : readCloudflarePayload(
            configuration,
            bucket,
            {
              plan: {
                phase: "read-sealed",
                kind: "regeneration-request-anchor",
                scopeKey,
                ref: mutation.regenerationRequestAnchor,
              },
            },
            use,
          ),
    ]);

    if (
      requestResult.result.kind !== "provider-request" ||
      !samePayloadRef(requestResult.result.ref, mutation.exactRequest) ||
      (mutation.regenerationRequestAnchor !== null &&
        anchorResult?.result.kind !== "regeneration-request-anchor")
    )
      return undefined;

    const request = requestResult.result.content;
    const anchor =
      anchorResult?.result.kind === "regeneration-request-anchor"
        ? anchorResult.result.content
        : null;
    const actionMatches =
      mutation.address.action === "render"
        ? request.kind === "render"
        : mutation.address.action === "artifact-upload"
          ? request.kind === "artifact-upload"
          : mutation.address.action === "cdn-purge"
            ? request.kind === "cdn-purge-cloudflare"
            : request.kind === "publish-generation";

    if (
      !actionMatches ||
      (mutation.regenerationRequestAnchor === null
        ? operation.regenerationRequestAnchor !== null
        : anchor === null ||
          !samePayloadRef(operation.regenerationRequestAnchor, mutation.regenerationRequestAnchor))
    )
      return undefined;

    let orphanExclusionFence: number | null = null;
    let acceptedOperationClock: FullAcceptedClockBinding | null = null;

    if (mutation.address.action === "cdn-purge") {
      if (
        request.kind !== "cdn-purge-cloudflare" ||
        operation.operationKind !== "invalidate" ||
        operation.requiredPurge !== "required" ||
        mutation.regenerationRequestAnchor !== null
      )
        return undefined;

      if (action === "apply") {
        const operationPreparationPhases =
          attempt.kind === "initial"
            ? [
                "accepted-initial",
                "initial-working",
                "waiting-external",
                "waiting-wake",
                "index-pending",
              ]
            : ["recovery-working", "waiting-external", "waiting-wake", "index-pending"];
        const attemptPreparationPhases =
          attempt.kind === "initial"
            ? [
                "accepted-initial",
                "initial-working",
                "waiting-external",
                "waiting-wake",
                "index-pending",
              ]
            : ["recovery-working", "waiting-external", "waiting-wake", "index-pending"];

        if (
          !operationPreparationPhases.includes(operation.phase) ||
          !attemptPreparationPhases.includes(attempt.phase) ||
          (attempt.kind === "initial"
            ? operation.activeRecoveryAttempt !== null
            : operation.activeRecoveryAttempt !== attempt.attemptId)
        )
          return undefined;
      }

      const projectionInput = await readCloudflareInvalidationPurgeProjectionInput(
        sql,
        configuration,
        bucket,
        operation,
        attempt,
        use,
      );

      if (!projectionInput) return undefined;
      const projected =
        await staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects(projectionInput);

      if (projected.kind !== "complete") return undefined;
      const effect = projected.effects.find((candidate) => candidate.stepId === mutation.stepId);

      if (
        !effect ||
        effect.provider !== "cloudflare" ||
        !sameStoredAuthorityJson(effect.address, mutation.address) ||
        effect.preparationTransitionId !== mutation.transitionId ||
        effect.firstPreparationCommitAttemptId !== mutation.commitAttemptId ||
        !samePayloadRef(effect.requestRef, mutation.exactRequest) ||
        effect.exactTargetDigest !== mutation.exactTargetDigest ||
        !samePolicyInstant(effect.fixedDeadline, mutation.fixedDeadline)
      )
        return undefined;

      const encodedRequest = await staticAuthorityPayloadCodec.encode("provider-request", request);

      if (
        !(await sameAuthorityValue(request, effect.request)) ||
        encodedRequest.digest !== effect.requestRef.digest ||
        encodedRequest.bytes.byteLength !== effect.requestRef.byteLength ||
        !sameByteArrays(encodedRequest.bytes, effect.requestBytes)
      )
        return undefined;

      const preparationRead = await storage.transaction(async () => {
        const strong = readInvalidationPurgeStrongSnapshot(sql, projectionInput);
        const markerValue = readAuthorityRow(
          sql,
          scopeKey,
          "commit-attempt",
          sortKey("commit-attempt", effect.firstPreparationCommitAttemptId),
        );
        const externalStepValue = readAuthorityRow(
          sql,
          scopeKey,
          "external-step",
          sortKey("external-step", effect.stepId),
        );

        if (
          !strong ||
          (action === "apply"
            ? strong.fence !== mutation.expectedFence
            : strong.fence < mutation.expectedFence) ||
          markerValue === undefined ||
          markerValue === null ||
          !staticAuthorityPayloadCodec.isCommitAttemptRow(markerValue) ||
          markerValue.status !== "prepared" ||
          markerValue.rowVersion !== 1 ||
          markerValue.positiveReceipt !== null ||
          markerValue.negativeReceipt !== null ||
          markerValue.commitAttemptId !== effect.firstPreparationCommitAttemptId ||
          markerValue.transitionId !== effect.preparationTransitionId ||
          markerValue.expectedFence !== mutation.expectedFence ||
          !samePayloadRef(markerValue.plan, planRef) ||
          markerValue.exactPlanDigest !== planRef.digest ||
          markerValue.expectedConditionsDigest !== envelopePlan.expectedConditionsDigest ||
          externalStepValue === undefined ||
          externalStepValue !== null
        )
          return undefined;

        return { strong, marker: markerValue };
      });

      if (!preparationRead) return undefined;
      const storedMatch = await staticAuthorityPolicy.matchStoredInvalidationPurgePreparation({
        projectionInput,
        currentScopeRead: preparationRead.strong.scopeRead,
        markerRead: {
          query: {
            kind: "commit-attempt",
            scopeKey,
            commitAttemptId: effect.firstPreparationCommitAttemptId,
          },
          page: {
            rows: [preparationRead.marker],
            nextCursor: null,
            fence: preparationRead.strong.fence,
            consistency: "single-region-strong",
          },
        },
        plan: envelopePlan,
      });

      if (
        storedMatch.kind !== "matched" ||
        storedMatch.marker.status !== "prepared" ||
        storedMatch.marker.rowVersion !== 1 ||
        storedMatch.effect.provider !== "cloudflare" ||
        storedMatch.effect.stepId !== mutation.stepId ||
        !sameStoredAuthorityJson(storedMatch.effect.address, mutation.address) ||
        storedMatch.effect.preparationTransitionId !== mutation.transitionId ||
        storedMatch.effect.firstPreparationCommitAttemptId !== mutation.commitAttemptId ||
        !samePayloadRef(storedMatch.effect.requestRef, mutation.exactRequest) ||
        storedMatch.effect.exactTargetDigest !== mutation.exactTargetDigest ||
        !sameByteArrays(encodedRequest.bytes, storedMatch.effect.requestBytes) ||
        !sameStoredAuthorityJson(storedMatch.marker, preparationRead.marker) ||
        !sameStoredAuthorityJson(storedMatch.plan, envelopePlan)
      )
        return undefined;

      const stillCurrent = await storage.transaction(async () => {
        const strong = readInvalidationPurgeStrongSnapshot(sql, projectionInput);
        const currentMarker = readAuthorityRow(
          sql,
          scopeKey,
          "commit-attempt",
          sortKey("commit-attempt", effect.firstPreparationCommitAttemptId),
        );
        const externalStepValue = readAuthorityRow(
          sql,
          scopeKey,
          "external-step",
          sortKey("external-step", effect.stepId),
        );

        return Boolean(
          strong &&
          strong.fence === preparationRead.strong.fence &&
          currentMarker !== undefined &&
          sameStoredAuthorityJson(currentMarker, preparationRead.marker) &&
          externalStepValue === null,
        );
      });

      if (!stillCurrent) return undefined;

      if (action === "exclude") {
        const observedAt = Date.now();

        if (
          mutation.address.phase !== "initial" ||
          attempt.kind !== "initial" ||
          operation.initialAttemptId !== attempt.attemptId ||
          operation.activeRecoveryAttempt !== null ||
          mutation.fixedDeadline === null ||
          !samePolicyInstant(mutation.fixedDeadline, attempt.clock.fixedDeadline) ||
          !Number.isSafeInteger(observedAt) ||
          observedAt < mutation.fixedDeadline.epochMs
        )
          return undefined;

        orphanExclusionFence = preparationRead.strong.fence;
      }

      acceptedOperationClock = projectionInput.acceptedOperationClock.content;
    } else {
      if (
        request.kind === "cdn-purge-aws" ||
        request.kind === "cdn-purge-cloudflare" ||
        request.kind === "cdn-purge-vercel"
      )
        return undefined;

      const rebuilt = await staticAuthorityPolicy.prepareExternalStep({
        scopeKey,
        address: mutation.address,
        request,
        regenerationRequestAnchor:
          anchor === null ? null : { ref: mutation.regenerationRequestAnchor!, content: anchor },
        acceptedOperationClock: null,
        clockObservation: {
          clockId: "trusted-local-policy-clock",
          observedAt: mutation.preparedAt.epochMs,
        },
        expectedFence: mutation.expectedFence,
        expectedRowVersion: mutation.expectedRowVersion,
        candidateCondition: mutation.candidateCondition,
      });

      if (
        rebuilt.kind !== "ready" ||
        !(await sameAuthorityValue(rebuilt.plan, mutation)) ||
        rebuilt.stepId !== mutation.stepId ||
        rebuilt.exactTargetDigest !== mutation.exactTargetDigest
      )
        return undefined;
    }

    return {
      kind: "external-step-preparation",
      value: {
        operation,
        attempt,
        prior: null,
        request,
        anchor,
        acceptedOperationClock,
        orphanExclusionFence,
      },
    };
  }

  if (mutation.kind === "external-step-state") {
    const rowValue = readAuthorityRow(
      sql,
      scopeKey,
      "external-step",
      sortKey("external-step", mutation.stepId),
    );

    if (
      !rowValue ||
      !("stepId" in rowValue) ||
      !("exactTargetDigest" in rowValue) ||
      rowValue.rowVersion !== mutation.expectedRowVersion ||
      rowValue.address.action === "queue-send" ||
      rowValue.preparation.candidateCondition !== null
    )
      return undefined;

    const row = rowValue as ExternalStepRow;
    const preparationResult = await readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "authority-commit-plan",
          scopeKey,
          ref: row.preparation.plan,
        },
      },
      use,
    );

    if (
      preparationResult.result.kind !== "authority-commit-plan" ||
      preparationResult.result.content.kind !== "transition" ||
      preparationResult.result.content.plan.kind !== "prepare-external-step"
    )
      return undefined;

    const preparation = preparationResult.result.content.plan;
    const preparationCommit = readAuthorityRow(
      sql,
      scopeKey,
      "commit-attempt",
      sortKey("commit-attempt", row.preparation.commitAttemptId),
    );

    if (
      !preparationCommit ||
      !("expectedConditionsDigest" in preparationCommit) ||
      preparationCommit.status !== "applied" ||
      preparationCommit.exactPlanDigest !== row.preparation.exactPlanDigest ||
      preparationCommit.transitionId !== row.preparation.transitionId ||
      !samePayloadRef(preparationCommit.plan, row.preparation.plan) ||
      preparation.stepId !== row.stepId ||
      preparation.transitionId !== row.preparation.transitionId ||
      preparation.commitAttemptId !== row.preparation.commitAttemptId ||
      preparation.address.operationId !== row.address.operationId ||
      preparation.address.attemptId !== row.address.attemptId ||
      !samePayloadRef(preparation.exactRequest, row.exactRequest) ||
      preparation.exactTargetDigest !== row.exactTargetDigest ||
      preparation.fixedDeadline?.epochMs !== row.fixedDeadline?.epochMs ||
      preparation.fixedDeadline?.observationId !== row.fixedDeadline?.observationId ||
      row.preparation.candidateCondition !== null ||
      !(await authorityConditionsDigestMatches(preparationResult.result.content))
    )
      return undefined;

    const operationValue = readOperationRow(sql, scopeKey, row.address.operationId);
    const attemptValue = readAuthorityRow(
      sql,
      scopeKey,
      "attempt",
      sortKey("attempt", row.address.operationId, row.address.attemptId),
    );

    if (
      !operationValue ||
      !("initialAttemptId" in operationValue) ||
      !attemptValue ||
      !("ownerEpoch" in attemptValue) ||
      attemptValue.kind !== row.address.phase
    )
      return undefined;

    if (
      (preparation.regenerationRequestAnchor === null) !==
        (operationValue.regenerationRequestAnchor === null) ||
      (preparation.regenerationRequestAnchor !== null &&
        operationValue.regenerationRequestAnchor !== null &&
        !samePayloadRef(
          preparation.regenerationRequestAnchor,
          operationValue.regenerationRequestAnchor,
        ))
    )
      return undefined;

    if (row.address.action === "cdn-purge") {
      if (
        operationValue.operationKind !== "invalidate" ||
        operationValue.requiredPurge !== "required"
      )
        return undefined;

      const projectionInput = await readCloudflareInvalidationPurgeProjectionInput(
        sql,
        configuration,
        bucket,
        operationValue as OperationRow,
        attemptValue as AttemptRow,
        use,
      );

      if (!projectionInput) return undefined;
      const matchRead = await storage.transaction(async () => {
        const strong = readInvalidationPurgeStrongSnapshot(sql, projectionInput);
        const currentStep = readAuthorityRow(
          sql,
          scopeKey,
          "external-step",
          sortKey("external-step", row.stepId),
        );
        const currentMarker = readAuthorityRow(
          sql,
          scopeKey,
          "commit-attempt",
          sortKey("commit-attempt", row.preparation.commitAttemptId),
        );

        if (
          !strong ||
          strong.fence !== mutation.expectedFence ||
          currentStep === undefined ||
          !sameStoredAuthorityJson(currentStep, row) ||
          currentMarker === undefined ||
          currentMarker === null ||
          !staticAuthorityPayloadCodec.isCommitAttemptRow(currentMarker) ||
          !sameStoredAuthorityJson(currentMarker, preparationCommit)
        )
          return undefined;

        return { strong, marker: currentMarker };
      });

      if (!matchRead) return undefined;
      const storedMatch = await staticAuthorityPolicy.matchStoredInvalidationPurgePreparation({
        projectionInput,
        currentScopeRead: matchRead.strong.scopeRead,
        markerRead: {
          query: {
            kind: "commit-attempt",
            scopeKey,
            commitAttemptId: row.preparation.commitAttemptId,
          },
          page: {
            rows: [matchRead.marker],
            nextCursor: null,
            fence: matchRead.strong.fence,
            consistency: "single-region-strong",
          },
        },
        plan: preparationResult.result.content,
      });

      if (
        storedMatch.kind !== "matched" ||
        storedMatch.plan.kind !== "transition" ||
        storedMatch.plan.plan.kind !== "prepare-external-step" ||
        storedMatch.effect.provider !== "cloudflare" ||
        storedMatch.effect.stepId !== row.stepId ||
        !sameStoredAuthorityJson(storedMatch.effect.address, row.address) ||
        !samePayloadRef(storedMatch.effect.requestRef, row.exactRequest) ||
        storedMatch.effect.exactTargetDigest !== row.exactTargetDigest ||
        !samePolicyInstant(row.fixedDeadline, storedMatch.effect.fixedDeadline) ||
        storedMatch.effect.preparationTransitionId !== row.preparation.transitionId ||
        storedMatch.effect.firstPreparationCommitAttemptId !== row.preparation.commitAttemptId ||
        row.preparation.preparationRowVersion !== 1 ||
        !samePayloadRef(row.preparation.plan, storedMatch.marker.plan) ||
        row.preparation.exactPlanDigest !== storedMatch.marker.exactPlanDigest ||
        row.preparation.candidateCondition !== null ||
        !samePolicyInstant(row.preparedAt, storedMatch.plan.plan.preparedAt) ||
        !sameStoredAuthorityJson(storedMatch.marker, matchRead.marker) ||
        !sameStoredAuthorityJson(storedMatch.plan, preparationResult.result.content)
      )
        return undefined;

      const stillCurrent = await storage.transaction(async () => {
        const strong = readInvalidationPurgeStrongSnapshot(sql, projectionInput);
        const currentStep = readAuthorityRow(
          sql,
          scopeKey,
          "external-step",
          sortKey("external-step", row.stepId),
        );
        const currentMarker = readAuthorityRow(
          sql,
          scopeKey,
          "commit-attempt",
          sortKey("commit-attempt", row.preparation.commitAttemptId),
        );

        return Boolean(
          strong &&
          strong.fence === matchRead.strong.fence &&
          currentStep !== undefined &&
          sameStoredAuthorityJson(currentStep, row) &&
          currentMarker !== undefined &&
          sameStoredAuthorityJson(currentMarker, matchRead.marker),
        );
      });

      if (!stillCurrent) return undefined;
    }

    const [receiptResult, observationResult] = await Promise.all([
      mutation.receipt === null
        ? Promise.resolve(null)
        : readCloudflarePayload(
            configuration,
            bucket,
            {
              plan: {
                phase: "read-sealed",
                kind: "provider-receipt",
                scopeKey,
                ref: mutation.receipt,
              },
            },
            use,
          ),
      mutation.observation === null
        ? Promise.resolve(null)
        : readCloudflarePayload(
            configuration,
            bucket,
            {
              plan: {
                phase: "read-sealed",
                kind: "provider-observation",
                scopeKey,
                ref: mutation.observation,
              },
            },
            use,
          ),
    ]);

    if (
      mutation.receipt !== null &&
      (receiptResult?.result.kind !== "provider-receipt" ||
        !samePayloadRef(receiptResult.result.ref, mutation.receipt))
    )
      return undefined;

    if (
      mutation.observation !== null &&
      (observationResult?.result.kind !== "provider-observation" ||
        !samePayloadRef(observationResult.result.ref, mutation.observation))
    )
      return undefined;

    const receipt = receiptResult?.result.kind === "provider-receipt" ? mutation.receipt : null;
    const observation =
      observationResult?.result.kind === "provider-observation" ? mutation.observation : null;
    const observedAt =
      mutation.nextState === "armed"
        ? mutation.armedAt
        : mutation.nextState === "handoff-observed"
          ? mutation.handoffObservedAt
          : (mutation.handoffObservedAt ?? mutation.armedAt ?? row.preparedAt);

    if (observedAt === null) return undefined;
    const rebuilt = staticAuthorityPolicy.buildExternalStepStatePlan({
      scopeKey,
      operationId: row.address.operationId,
      row,
      nextState: mutation.nextState,
      observedAt,
      receipt,
      observation,
      expectedFence: mutation.expectedFence,
      commitAttemptId: mutation.commitAttemptId,
    });

    if (!rebuilt || !(await sameAuthorityValue(rebuilt, mutation))) return undefined;
    return {
      kind: "external-step-state",
      value: {
        operation: operationValue as OperationRow,
        attempt: attemptValue as AttemptRow,
        row,
        preparation,
        receipt:
          receiptResult?.result.kind === "provider-receipt" ? receiptResult.result.content : null,
        observation:
          observationResult?.result.kind === "provider-observation"
            ? observationResult.result.content
            : null,
      },
    };
  }

  if (mutation.kind === "wake-membership") {
    const operationValue = readOperationRow(sql, scopeKey, mutation.operationId);
    const attemptValue = readAuthorityRow(
      sql,
      scopeKey,
      "attempt",
      sortKey("attempt", mutation.operationId, mutation.attemptId),
    );
    const envelopeResult = await readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "wake-envelope",
          scopeKey,
          ref: mutation.envelope,
        },
      },
      use,
    );

    if (
      !operationValue ||
      !("initialAttemptId" in operationValue) ||
      !attemptValue ||
      !("ownerEpoch" in attemptValue) ||
      envelopeResult.result.kind !== "wake-envelope" ||
      !samePayloadRef(envelopeResult.result.ref, mutation.envelope) ||
      mutation.evidence.provider !== "cloudflare" ||
      mutation.evidence.operationId !== mutation.operationId ||
      mutation.evidence.attemptId !== mutation.attemptId ||
      mutation.evidence.queueStepId !== null ||
      mutation.evidence.scheduleVersion === null
    )
      return undefined;

    const operation = operationValue as OperationRow;
    const attempt = attemptValue as AttemptRow;
    const envelope = envelopeResult.result.content;

    if (
      operation.rowVersion !== mutation.expectedOperationVersion ||
      attempt.attemptId !== mutation.attemptId ||
      envelope.operationId !== mutation.operationId ||
      envelope.attemptId !== mutation.attemptId ||
      envelope.attemptKind !== attempt.kind ||
      envelope.envelopeId !== mutation.evidence.envelopeId ||
      envelope.acceptedClockBinding.operationId !== operation.operationId ||
      envelope.acceptedClockBinding.attemptId !== attempt.attemptId ||
      !sameAcceptedClockRef(envelope.acceptedClockBinding, attempt.clock)
    )
      return undefined;

    const acceptedClock = await readAttemptAcceptedClockBinding(
      sql,
      configuration,
      bucket,
      operation,
      attempt,
      use,
    );

    if (!acceptedClock) return undefined;
    const rebuilt = await staticAuthorityPolicy.buildWakeMembership(scopeKey, {
      operation,
      attempt,
      acceptedClock,
      acceptedClockRef: attempt.clock,
      evidence: mutation.evidence,
      dueAt: envelope.dueAt,
      continuationSequence: envelope.continuationSequence,
      candidate: envelope.candidate,
      work: envelope.work,
      expectedFence: mutation.expectedFence,
      expectedOperationVersion: mutation.expectedOperationVersion,
      commitAttemptId: mutation.commitAttemptId,
    });

    if (
      rebuilt.kind !== "ready" ||
      !samePayloadRef(rebuilt.envelopeRef, mutation.envelope) ||
      !(await sameAuthorityValue(rebuilt.envelope, envelope)) ||
      !(await sameAuthorityValue(rebuilt.plan, mutation))
    )
      return undefined;

    return {
      kind: "wake-membership",
      value: {
        operation,
        attempt,
        envelope,
      },
    };
  }

  if (mutation.kind === "begin-generation") {
    const operationValue = readOperationRow(sql, scopeKey, mutation.operationId);
    const attemptValue = readAuthorityRow(
      sql,
      scopeKey,
      "attempt",
      sortKey("attempt", mutation.operationId, mutation.attemptId),
    );
    const startResult = await readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "generation-start",
          scopeKey,
          ref: mutation.start,
        },
      },
      use,
    );

    if (
      !operationValue ||
      !("initialAttemptId" in operationValue) ||
      !attemptValue ||
      !("ownerEpoch" in attemptValue) ||
      startResult.result.kind !== "generation-start" ||
      !samePayloadRef(startResult.result.ref, mutation.start)
    )
      return undefined;

    const operation = operationValue as OperationRow;
    const attempt = attemptValue as AttemptRow;
    const start = startResult.result.content;
    const currentGenerationValue = readAuthorityRow(
      sql,
      scopeKey,
      "variant-generation",
      sortKey("variant-generation", mutation.variantId),
    );

    if (
      currentGenerationValue === undefined ||
      (mutation.expectedVariantGenerationVersion === null
        ? currentGenerationValue !== null
        : !currentGenerationValue ||
          !("currentGenerationId" in currentGenerationValue) ||
          currentGenerationValue.rowVersion !== mutation.expectedVariantGenerationVersion)
    )
      return undefined;

    const currentGeneration =
      currentGenerationValue && "currentGenerationId" in currentGenerationValue
        ? currentGenerationValue
        : null;
    const revisionValue = readAuthorityRow(
      sql,
      scopeKey,
      "publication-revision",
      sortKey("publication-revision"),
    );
    const intentResult = await readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "canonical-intent",
          scopeKey,
          ref: operation.canonicalIntent,
        },
      },
      use,
    );

    if (
      !revisionValue ||
      !("currentRevision" in revisionValue) ||
      intentResult.result.kind !== "canonical-intent" ||
      !samePayloadRef(intentResult.result.ref, operation.canonicalIntent) ||
      start.scopeKey !== scopeKey ||
      start.publicationRevision !== revisionValue.currentRevision ||
      start.variantId !== mutation.variantId ||
      start.attemptId !== mutation.attemptId ||
      start.generationOrdinal !== mutation.nextGenerationOrdinal ||
      start.pageId !==
        (intentResult.result.content.operationKind === "regenerate"
          ? intentResult.result.content.regenerationTarget.pageId
          : start.pageId) ||
      operation.operationKind !== "regenerate" ||
      attempt.rowVersion !== mutation.expectedAttemptVersion ||
      attempt.attemptId !== mutation.attemptId ||
      attempt.operationId !== mutation.operationId ||
      attempt.clock.operationId !== mutation.operationId ||
      attempt.clock.attemptId !== mutation.attemptId ||
      start.scopeFenceAtStart > mutation.expectedFence ||
      start.generationOrdinal !== (currentGeneration?.currentGenerationOrdinal ?? 0) + 1
    )
      return undefined;

    let selection: SelectedGenerationStartSelection | undefined;
    let selectedCandidate: AdmissionCandidateRow | null = null;
    let selectedPending: GenerationStartPreflight["selectedPending"] = null;
    const canonicalIntent = intentResult.result.content;
    const selectedTarget =
      canonicalIntent.operationKind === "regenerate" &&
      "selectedRow" in canonicalIntent.regenerationTarget
        ? canonicalIntent.regenerationTarget
        : null;

    if (selectedTarget === null && mutation.selectedPending !== undefined) return undefined;

    if (selectedTarget !== null) {
      if (operation.regenerationRequestAnchor === null || !("selectedRow" in start))
        return undefined;

      const anchorResult = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "regeneration-request-anchor",
            scopeKey,
            ref: operation.regenerationRequestAnchor,
          },
        },
        use,
      );

      if (
        anchorResult.result.kind !== "regeneration-request-anchor" ||
        !samePayloadRef(anchorResult.result.ref, operation.regenerationRequestAnchor)
      )
        return undefined;

      const anchorRead = anchorResult.result;

      if (!("version" in anchorRead.content) || anchorRead.content.version !== 2) return undefined;

      const candidate = readCandidateById(
        sql,
        scopeKey,
        operation.key,
        anchorRead.content.candidateId,
      );

      if (
        !candidate ||
        candidate.row.state !== "accepted" ||
        candidate.row.operationId !== operation.operationId
      )
        return undefined;

      selectedCandidate = candidate.row;

      const candidateHistory = await readVerifiedCandidateHistory(
        sql,
        configuration,
        bucket,
        scopeKey,
        candidate.key,
        use,
      );

      if (
        !candidateHistory ||
        candidateHistory.fence !== mutation.expectedFence ||
        !candidateHistory.latest ||
        !sameStoredAuthorityJson(candidateHistory.latest.row, candidate.row)
      )
        return undefined;

      const admissionMarkerValue = readAuthorityRow(
        sql,
        scopeKey,
        "commit-attempt",
        sortKey("commit-attempt", candidate.row.admissionCommitAttemptId),
      );

      if (
        !appliedAdmissionReceiptMatchesCandidate(admissionMarkerValue, candidate.row) ||
        !staticAuthorityPayloadCodec.isCommitAttemptRow(admissionMarkerValue)
      )
        return undefined;

      const admissionMarker = admissionMarkerValue as CommitAttemptRow;
      const admissionPlanResult = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "authority-commit-plan",
            scopeKey,
            ref: admissionMarker.plan,
          },
        },
        use,
      );

      if (admissionPlanResult.result.kind !== "authority-commit-plan") return undefined;
      const admissionPlan = admissionPlanResult.result.content;

      if (
        admissionPlan.kind !== "admission" ||
        !samePayloadRef(admissionPlanResult.result.ref, admissionMarker.plan) ||
        admissionMarker.transitionId !== admissionPlan.transitionId ||
        admissionMarker.expectedConditionsDigest !== admissionPlan.expectedConditionsDigest ||
        admissionMarker.exactPlanDigest !== admissionPlanResult.result.ref.digest ||
        admissionMarker.expectedFence !== admissionPlan.plan.expectedFence ||
        admissionPlan.scopeKey !== scopeKey ||
        admissionPlan.plan.operationId !== operation.operationId ||
        admissionPlan.plan.initialAttemptId !== operation.initialAttemptId ||
        admissionPlan.plan.candidateId !== candidate.row.candidateId ||
        admissionPlan.plan.transitionId !== candidate.row.admissionTransitionId ||
        admissionPlan.plan.commitAttemptId !== candidate.row.admissionCommitAttemptId ||
        !sameKeyAddress(admissionPlan.plan.key, operation.key) ||
        !samePayloadRef(admissionPlan.plan.key.keyBytes, operation.key.keyBytes) ||
        !samePayloadRef(admissionPlan.plan.canonicalIntent, operation.canonicalIntent) ||
        !samePayloadRef(admissionPlan.plan.canonicalIntent, candidate.row.canonicalIntent) ||
        !samePayloadRef(admissionPlan.plan.selectorManifest, candidate.row.selectorManifest) ||
        !samePayloadRef(
          admissionPlan.plan.candidateEffect.initialization,
          candidate.row.initialization,
        ) ||
        admissionPlan.plan.candidateEffect.candidateId !== candidate.row.candidateId ||
        admissionPlan.plan.candidateEffect.expectedCandidateVersion !==
          candidate.row.lastMutation.priorCandidateVersion ||
        admissionPlan.plan.candidateEffect.mutationSequence !==
          candidate.row.lastMutation.mutationSequence ||
        admissionPlan.plan.candidateEffect.nextAdmissionCommitAttemptId !==
          candidate.row.admissionCommitAttemptId ||
        admissionPlan.plan.candidateEffect.nextState !== "accepted" ||
        candidate.row.admissionPlan === null ||
        !samePayloadRef(admissionPlan.plan.admissionPreparation, candidate.row.admissionPlan) ||
        !samePayloadRef(admissionPlan.plan.regenerationRequestAnchor, anchorRead.ref) ||
        !samePolicyInstant(
          admissionPlan.plan.regenerationFixedDeadline,
          anchorRead.content.fixedDeadline,
        ) ||
        !samePolicyInstant(
          admissionPlan.plan.acceptedClockBinding.fixedDeadline,
          anchorRead.content.fixedDeadline,
        ) ||
        admissionPlan.plan.initialRetryState?.scopeKey !== scopeKey ||
        admissionPlan.plan.initialRetryState?.operationId !== operation.operationId ||
        admissionPlan.plan.initialRetryState?.configuredAdditionalAttempts !==
          anchorRead.content.publicationRetryBudget.additionalAttempts ||
        !samePolicyInstant(
          admissionPlan.plan.initialRetryState?.originalDeadline ?? null,
          anchorRead.content.fixedDeadline,
        ) ||
        admissionPlan.plan.expectedFence + 1 !== candidate.row.fence ||
        candidate.row.rowVersion !== candidate.row.lastMutation.candidateRowVersion ||
        !(await authorityConditionsDigestMatches(admissionPlan))
      )
        return undefined;

      const [candidateEnvelopeResult, initializationResult, selectedRowResult] = await Promise.all([
        readCloudflarePayload(
          configuration,
          bucket,
          {
            plan: {
              phase: "read-sealed",
              kind: "admission-candidate",
              scopeKey,
              ref: candidate.row.envelope,
            },
          },
          use,
        ),
        readCloudflarePayload(
          configuration,
          bucket,
          {
            plan: {
              phase: "read-sealed",
              kind: "candidate-initialization",
              scopeKey,
              ref: candidate.row.initialization,
            },
          },
          use,
        ),
        readCloudflarePayload(
          configuration,
          bucket,
          {
            plan: {
              phase: "read-sealed",
              kind: "static-selected-row",
              scopeKey,
              ref: selectedTarget.selectedRow,
            },
          },
          use,
        ),
      ]);

      if (
        candidateEnvelopeResult.result.kind !== "admission-candidate" ||
        !samePayloadRef(candidateEnvelopeResult.result.ref, candidate.row.envelope) ||
        initializationResult.result.kind !== "candidate-initialization" ||
        !samePayloadRef(initializationResult.result.ref, candidate.row.initialization) ||
        selectedRowResult.result.kind !== "static-selected-row" ||
        !samePayloadRef(selectedRowResult.result.ref, selectedTarget.selectedRow)
      )
        return undefined;

      if ("kind" in selectedTarget && selectedTarget.kind === "selected-regeneration") {
        const condition = mutation.selectedPending;

        if (
          !condition ||
          condition.release.kind !== "no-predecessor" ||
          currentGeneration !== null ||
          mutation.expectedVariantGenerationVersion !== null
        )
          return undefined;

        const pendingValue = readAuthorityRow(
          sql,
          scopeKey,
          "selected-pending",
          sortKey(
            "selected-pending",
            staticAuthorityPolicy.deriveSelectedPendingKey(condition.binding.address),
          ),
        );

        if (
          !staticAuthorityPayloadCodec.isSelectedPendingRow(pendingValue) ||
          pendingValue.state.kind !== "pending" ||
          pendingValue.rowVersion !== condition.expectedRowVersion ||
          pendingValue.predecessor.kind !== "no-generation" ||
          !(await sameAuthorityValue(pendingValue.binding, condition.binding)) ||
          pendingValue.rowVersion >= Number.MAX_SAFE_INTEGER
        )
          return undefined;

        const electionMarker = readAuthorityRow(
          sql,
          scopeKey,
          "commit-attempt",
          sortKey("commit-attempt", pendingValue.binding.electionCommitAttemptId),
        );

        if (
          !staticAuthorityPayloadCodec.isCommitAttemptRow(electionMarker) ||
          electionMarker.status !== "applied" ||
          !electionMarker.positiveReceipt ||
          !("kind" in electionMarker.positiveReceipt) ||
          !staticAuthorityPayloadCodec.isSelectedPendingReceipt(electionMarker.positiveReceipt) ||
          electionMarker.positiveReceipt.kind !== "selected-elect"
        )
          return undefined;

        const [electionPlanResult, proposalResult] = await Promise.all([
          readCloudflarePayload(
            configuration,
            bucket,
            {
              plan: {
                phase: "read-sealed",
                kind: "authority-commit-plan",
                scopeKey,
                ref: electionMarker.plan,
              },
            },
            use,
          ),
          readCloudflarePayload(
            configuration,
            bucket,
            {
              plan: {
                phase: "read-sealed",
                kind: "selected-election-proposal",
                scopeKey,
                ref: pendingValue.binding.proposal,
              },
            },
            use,
          ),
        ]);

        if (
          electionPlanResult.result.kind !== "authority-commit-plan" ||
          !samePayloadRef(electionPlanResult.result.ref, electionMarker.plan) ||
          electionPlanResult.result.content.kind !== "transition" ||
          electionPlanResult.result.content.plan.kind !== "elect-selected-pending" ||
          proposalResult.result.kind !== "selected-election-proposal" ||
          !samePayloadRef(proposalResult.result.ref, pendingValue.binding.proposal) ||
          !(await sameAuthorityValue(
            proposalResult.result.content.address,
            pendingValue.address,
          )) ||
          !samePayloadRef(
            proposalResult.result.content.compatibility,
            pendingValue.compatibility,
          ) ||
          proposalResult.result.content.electionCommitAttemptId !==
            electionMarker.commitAttemptId ||
          proposalResult.result.content.electionTransitionId !== electionMarker.transitionId ||
          !samePayloadRef(
            electionPlanResult.result.content.plan.conditions.proposal,
            pendingValue.binding.proposal,
          ) ||
          !samePayloadRef(
            electionPlanResult.result.content.plan.conditions.compatibility,
            pendingValue.compatibility,
          ) ||
          !(await sameAuthorityValue(
            electionPlanResult.result.content.plan.initializerTemplate,
            proposalResult.result.content.initializerTemplate,
          )) ||
          !(await sameAuthorityValue(
            electionPlanResult.result.content.plan.originalReplacement,
            proposalResult.result.content.originalReplacement,
          )) ||
          !(await sameAuthorityValue(
            electionPlanResult.result.content.plan.anchor,
            proposalResult.result.content.anchor,
          )) ||
          readAuthorityRow(
            sql,
            scopeKey,
            "selected-pre-candidate-closure",
            sortKey("selected-pre-candidate-closure", proposalResult.result.content.proposalId),
          ) !== null
        )
          return undefined;

        selectedPending = {
          row: pendingValue,
          electionMarker,
          electionReceipt: electionMarker.positiveReceipt,
          electionPlan: {
            ref: electionPlanResult.result.ref,
            content: electionPlanResult.result.content,
          },
          condition,
          proposalId: proposalResult.result.content.proposalId,
        };
      } else if (mutation.selectedPending !== undefined) {
        return undefined;
      }

      selection = {
        candidate: candidate.row,
        candidateEnvelope: candidateEnvelopeResult.result,
        initialization: initializationResult.result,
        canonicalIntent,
        regenerationRequestAnchor: {
          ref: anchorRead.ref,
          content: anchorRead.content,
        },
        selectedRow: {
          ref: selectedRowResult.result.ref,
          content: selectedRowResult.result.content,
        },
        ...(selectedPending ? { pending: selectedPending } : {}),
      };
    } else if ("selectedRow" in start) {
      return undefined;
    }

    const acceptedClock = await readAttemptAcceptedClockBinding(
      sql,
      configuration,
      bucket,
      operation,
      attempt,
      use,
    );

    if (!acceptedClock) return undefined;
    const rebuilt = await staticAuthorityPolicy.prepareGenerationStart({
      scopeKey,
      operation,
      attempt,
      acceptedClock,
      acceptedClockRef: attempt.clock,
      publicationRevision: start.publicationRevision,
      revisionAuthorityVersion: revisionValue.rowVersion,
      expectedFence: mutation.expectedFence,
      expectedVariantGeneration: currentGeneration,
      variantId: start.variantId,
      generationId: start.generationId,
      passId: start.passId,
      startedAt: start.startedAt,
      ageStalePolicy: start.ageStalePolicy,
      oldOutputFreshness: start.oldOutputFreshness,
      pageId: start.pageId,
      routeId: start.routeId,
      routeNodeId: start.routeNodeId,
      routeAncestorIds: start.routeAncestorIds,
      routeTreeIdentity: start.routeTreeIdentity,
      buildIdentity: start.buildIdentity,
      selection,
      commitAttemptId: mutation.commitAttemptId,
    });

    if (
      rebuilt.kind !== "ready" ||
      !samePayloadRef(rebuilt.ref, mutation.start) ||
      !(await sameAuthorityValue(rebuilt.start, start)) ||
      !(await sameAuthorityValue(rebuilt.plan, mutation))
    )
      return undefined;

    return {
      kind: "begin-generation",
      value: {
        operation,
        attempt,
        start,
        canonicalIntent: intentResult.result.content,
        currentGeneration,
        selectedCandidate,
        selectedPending,
        revisionVersion: revisionValue.rowVersion,
      },
    };
  }

  if (mutation.kind === "admit-recovery") {
    const operationValue = readOperationRow(sql, scopeKey, mutation.operationId);
    const attemptValue = readAuthorityRow(
      sql,
      scopeKey,
      "attempt",
      sortKey("attempt", mutation.operationId, mutation.attemptId),
    );

    if (!operationValue || !("initialAttemptId" in operationValue) || attemptValue !== null)
      return undefined;

    const operation = operationValue as OperationRow;

    if (
      operation.rowVersion !== mutation.expectedOperationVersion ||
      operation.activeRecoveryAttempt !== null ||
      operation.initialSettlement === null ||
      mutation.recoverySequence !== mutation.expectedNextRecoverySequence ||
      mutation.nextRecoverySequence !== mutation.recoverySequence + 1 ||
      !Number.isSafeInteger(mutation.nextRecoverySequence) ||
      mutation.nextRecoverySequence >= Number.MAX_SAFE_INTEGER ||
      mutation.wake.provider !== "cloudflare" ||
      mutation.wake.atomicWake === null ||
      mutation.wake.atomicWake.envelope.kind !== "wake-envelope" ||
      mutation.wake.evidence.provider !== "cloudflare" ||
      mutation.wake.evidence.scheduleVersion === null ||
      !envelopePlan.doAlarmEffect ||
      envelopePlan.doAlarmEffect.add.length !== 1 ||
      envelopePlan.doAlarmEffect.remove.length !== 0 ||
      envelopePlan.doAlarmEffect.expectedScheduleVersion !==
        mutation.wake.evidence.scheduleVersion ||
      !sameWakeMembership(envelopePlan.doAlarmEffect.add[0]!, mutation.wake.atomicWake)
    )
      return undefined;

    const identity = staticAuthorityPolicy.deriveRecoveryAttemptIdentity(scopeKey, operation);

    if (
      !identity ||
      identity.sequence !== mutation.recoverySequence ||
      identity.attemptId !== mutation.attemptId ||
      mutation.expectedNextRecoverySequence !== operation.nextRecoverySequence ||
      scopeFence(sql, scopeKey) !== mutation.expectedFence
    )
      return undefined;

    const originalClock = await readInitialAcceptedClockBinding(
      sql,
      configuration,
      bucket,
      operation,
      use,
    );

    if (!originalClock || originalClock.source !== "initial-admission") return undefined;
    const acceptedClockRef = {
      operationId: mutation.acceptedClock.operationId,
      attemptId: mutation.acceptedClock.attemptId,
      acceptedAt: mutation.acceptedClock.acceptedAt,
      fixedDeadline: mutation.acceptedClock.fixedDeadline,
      durableRowVersion: operation.rowVersion + 1,
    };
    const envelopeResult = await readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "wake-envelope",
          scopeKey,
          ref: mutation.wake.atomicWake.envelope as Extract<
            PayloadReadResult,
            { readonly phase: "read"; readonly kind: "wake-envelope" }
          >["ref"],
        },
      },
      use,
    );

    if (
      envelopeResult.result.kind !== "wake-envelope" ||
      !samePayloadRef(envelopeResult.result.ref, mutation.wake.atomicWake.envelope) ||
      envelopeResult.result.content.operationId !== operation.operationId ||
      envelopeResult.result.content.attemptId !== mutation.attemptId ||
      envelopeResult.result.content.attemptKind !== "recovery" ||
      envelopeResult.result.content.dueAt !== mutation.wake.atomicWake.dueAt ||
      envelopeResult.result.content.continuationSequence !== mutation.wake.atomicWake.sequence ||
      !sameAcceptedClockRef(envelopeResult.result.content.acceptedClockBinding, acceptedClockRef) ||
      envelopeResult.result.content.candidate !== null
    )
      return undefined;

    const rebuilt = staticAuthorityPolicy.makeRecoveryAdmissionPlan({
      scopeKey,
      operation,
      originalClock,
      originalClockRef: operation.acceptedClockBinding,
      acceptedAt: mutation.acceptedClock.acceptedAt,
      acceptedClockObservation: {
        clockId: "trusted-local-policy-clock",
        observedAt: mutation.acceptedClock.acceptedAt.epochMs,
      },
      wake: mutation.wake,
      expectedFence: mutation.expectedFence,
      commitAttemptId: mutation.commitAttemptId,
    });

    if (
      rebuilt.kind !== "ready" ||
      rebuilt.attemptId !== mutation.attemptId ||
      !(await sameAuthorityValue(rebuilt.acceptedClock, mutation.acceptedClock)) ||
      !(await sameAuthorityValue(rebuilt.plan, mutation))
    )
      return undefined;

    return {
      kind: "admit-recovery",
      value: {
        operation,
        originalClock,
        acceptedClock: mutation.acceptedClock,
        nextWakeMembership: mutation.wake.atomicWake,
        nextWake: envelopeResult.result.content,
      },
    };
  }

  if (
    mutation.kind === "timeout-attempt" ||
    mutation.kind === "settle-initial" ||
    mutation.kind === "settle-recovery"
  ) {
    const operationValue = readOperationRow(sql, scopeKey, mutation.operationId);
    const attemptValue = readAuthorityRow(
      sql,
      scopeKey,
      "attempt",
      sortKey("attempt", mutation.operationId, mutation.attemptId),
    );

    if (
      !operationValue ||
      !("initialAttemptId" in operationValue) ||
      !attemptValue ||
      !("ownerEpoch" in attemptValue)
    )
      return undefined;

    const operation = operationValue as OperationRow;
    const attempt = attemptValue as AttemptRow;

    if (
      operation.rowVersion !== mutation.expectedOperationVersion ||
      attempt.rowVersion !== mutation.expectedAttemptVersion ||
      operation.operationId !== mutation.operationId ||
      attempt.operationId !== operation.operationId ||
      attempt.attemptId !== mutation.attemptId
    )
      return undefined;

    const outcomesResult = await readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "frozen-outcomes",
          scopeKey,
          ref: mutation.outcomes,
        },
      },
      use,
    );

    if (
      outcomesResult.result.kind !== "frozen-outcomes" ||
      !samePayloadRef(outcomesResult.result.ref, mutation.outcomes)
    )
      return undefined;

    const outcomes = outcomesResult.result.content;
    const acceptedClock = await readAttemptAcceptedClockBinding(
      sql,
      configuration,
      bucket,
      operation,
      attempt,
      use,
    );

    if (!acceptedClock) return undefined;

    let appliedAdmissionForRequiredPurge: AppliedInvalidationAdmissionPlanPreflight | null = null;
    let requiredPurgeEvidence: RequiredPurgeSettlementEvidence | null = null;
    let requiredPurgeExpectedEffects: InvalidationPurgeExpectedEffectsProjection | null = null;

    if (operation.operationKind === "invalidate" && operation.requiredPurge === "required") {
      const appliedAdmission = await readAppliedInvalidationAdmissionPlan(
        sql,
        configuration,
        bucket,
        operation,
        use,
      );
      const capture = appliedAdmission?.plan.plan.invalidationPurgeCapture;

      if (
        !appliedAdmission ||
        !capture ||
        !staticAuthorityPayloadCodec.isInvalidationPurgeCapture(capture)
      )
        return undefined;

      appliedAdmissionForRequiredPurge = appliedAdmission;
    }

    let activationPlan: AuthorityCommitPlan | null = null;

    if (mutation.selectorActivationReceipt !== null) {
      const activationReceipt = mutation.selectorActivationReceipt;
      const activationResult = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "authority-commit-plan",
            scopeKey,
            ref: activationReceipt.plan,
          },
        },
        use,
      );

      if (
        activationResult.result.kind !== "authority-commit-plan" ||
        activationResult.result.content.kind !== "transition" ||
        activationResult.result.content.plan.kind !== "activate-selector" ||
        activationResult.result.content.plan.operationId !== operation.operationId
      )
        return undefined;

      const loadedActivationPlan = activationResult.result.content;
      const activationMarker = readAuthorityRow(
        sql,
        scopeKey,
        "commit-attempt",
        sortKey("commit-attempt", loadedActivationPlan.commitAttemptId),
      );

      if (
        !activationMarker ||
        !("expectedConditionsDigest" in activationMarker) ||
        activationMarker.status !== "applied" ||
        !activationMarker.positiveReceipt ||
        !samePayloadRef(activationMarker.plan, activationReceipt.plan) ||
        !(await sameAuthorityValue(activationMarker.positiveReceipt, activationReceipt))
      )
        return undefined;

      activationPlan = loadedActivationPlan;
    }

    let canonicalIntentForSettlement: CanonicalIntentContent | null = null;

    if (mutation.selectorActivationReceipt !== null) {
      const intentResult = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "canonical-intent",
            scopeKey,
            ref: operation.canonicalIntent,
          },
        },
        use,
      );

      if (
        intentResult.result.kind !== "canonical-intent" ||
        !samePayloadRef(intentResult.result.ref, operation.canonicalIntent) ||
        activationPlan === null
      )
        return undefined;

      canonicalIntentForSettlement = intentResult.result.content;
    }

    const completedAt =
      mutation.kind === "timeout-attempt" ? mutation.observedAt : mutation.settledAt;
    let settlementWake: {
      readonly envelopeId: string;
      readonly membership: WakeMembershipRow;
    } | null = null;
    let checkedAlarmEffect: DoAlarmApplyEffect | null = null;

    if (envelopePlan.doAlarmEffect !== null) {
      const effect = envelopePlan.doAlarmEffect;

      if (effect.add.length !== 0 || effect.remove.length !== 1) return undefined;
      const envelopeId = effect.remove[0]!;
      const membership = readWakeMembershipById(sql, scopeKey, envelopeId);
      const before = prepareWakeScheduleChange(sql, scopeKey, effect, []);

      if (
        !membership ||
        !before ||
        membership.envelope.kind !== "wake-envelope" ||
        membership.operationId !== operation.operationId ||
        membership.attemptId !== attempt.attemptId ||
        membership.dueAt > completedAt.epochMs
      )
        return undefined;

      const wake = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "wake-envelope",
            scopeKey,
            ref: membership.envelope,
          },
        },
        use,
      );

      if (
        wake.result.kind !== "wake-envelope" ||
        !samePayloadRef(wake.result.ref, membership.envelope) ||
        wake.result.content.envelopeId !== envelopeId ||
        wake.result.content.operationId !== operation.operationId ||
        wake.result.content.attemptId !== attempt.attemptId ||
        wake.result.content.attemptKind !== attempt.kind ||
        wake.result.content.continuationSequence !== membership.sequence ||
        wake.result.content.dueAt !== membership.dueAt ||
        !sameAcceptedClockRef(wake.result.content.acceptedClockBinding, attempt.clock)
      )
        return undefined;

      const current = readWakeMembershipById(sql, scopeKey, envelopeId);
      const after = prepareWakeScheduleChange(sql, scopeKey, effect, []);

      if (
        !current ||
        !sameWakeMembership(current, membership) ||
        !after ||
        after.expectedScheduleVersion !== before.expectedScheduleVersion ||
        after.nextAlarmAt !== before.nextAlarmAt
      )
        return undefined;

      settlementWake = { envelopeId, membership: current };
      checkedAlarmEffect = {
        expectedScheduleVersion: after.expectedScheduleVersion,
        add: [],
        remove: [envelopeId],
        nextAlarmAt: after.nextAlarmAt,
      };
    }

    if (operation.operationKind === "invalidate" && operation.requiredPurge === "required") {
      if (
        !appliedAdmissionForRequiredPurge ||
        mutation.selectorActivationReceipt === null ||
        activationPlan === null ||
        canonicalIntentForSettlement === null
      )
        return undefined;

      const projectionInput: InvalidationPurgeExpectedEffectsProjectionInput = {
        operation,
        attempt,
        canonicalIntentRef: operation.canonicalIntent,
        canonicalIntent: canonicalIntentForSettlement,
        acceptedAdmissionPlanRef: appliedAdmissionForRequiredPurge.planRef,
        acceptedAdmissionPlan: appliedAdmissionForRequiredPurge.plan,
        acceptedAdmissionReceipt: appliedAdmissionForRequiredPurge.receipt,
        acceptedOperationClock: { ref: attempt.clock, content: acceptedClock },
        finalizedTagFacts: null,
        configuration,
      };
      const projectedResult =
        await staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects(projectionInput);

      if (projectedResult.kind !== "complete") return undefined;
      const snapshots = await readInvalidationPurgeStepSettlementSnapshots(
        sql,
        configuration,
        bucket,
        projectedResult,
        use,
      );

      if (!snapshots) return undefined;
      const evidence = await readCloudflareRequiredPurgeSettlementEvidence(
        storage,
        sql,
        projectionInput,
        projectedResult,
        snapshots,
      );

      if (!evidence) return undefined;
      // Sealed reads enforce canonical payload bytes, so these encodings are the stored bytes exactly.
      const storedOutcomesSeal = await staticAuthorityPayloadCodec.encode(
        "frozen-outcomes",
        outcomes,
      );
      const storedPlanSeal = await staticAuthorityPayloadCodec.encode(
        "authority-commit-plan",
        envelopePlan,
      );

      if (
        storedOutcomesSeal.digest !== mutation.outcomes.digest ||
        storedOutcomesSeal.bytes.byteLength !== mutation.outcomes.byteLength ||
        mutation.outcomes.objectKey !==
          staticAuthorityPayloadCodec.deriveObjectKey(
            scopeKey,
            "frozen-outcomes",
            storedOutcomesSeal.digest,
          ) ||
        storedPlanSeal.digest !== planRef.digest ||
        storedPlanSeal.bytes.byteLength !== planRef.byteLength ||
        planRef.objectKey !==
          staticAuthorityPolicy.deriveAuthorityCommitPlanKey(scopeKey, envelopePlan.commitAttemptId)
      )
        return undefined;

      const reconciled = await staticAuthorityPolicy.reconcileRequiredPurgeInvalidationSettlement({
        projectionInput,
        currentScopeRead: evidence.currentScopeRead,
        currentJoinRead: evidence.currentJoinRead,
        stepReads: evidence.stepReads,
        activationPlan,
        activationReceipt: mutation.selectorActivationReceipt,
        settledAt: completedAt,
        storedOutcomesRef: mutation.outcomes,
        storedOutcomesBytes: storedOutcomesSeal.bytes,
        storedPlanRef: planRef,
        storedPlanBytes: storedPlanSeal.bytes,
        doAlarmEffect: checkedAlarmEffect,
      });

      if (reconciled.kind !== "matched") return undefined;
      requiredPurgeEvidence = evidence;
      requiredPurgeExpectedEffects = projectedResult;
    } else if (mutation.selectorActivationReceipt !== null) {
      if (canonicalIntentForSettlement === null) return undefined;
      const rebuilt = await staticAuthorityPolicy.buildNoPurgeInvalidationSettlement({
        operation,
        attempt,
        canonicalIntentRef: operation.canonicalIntent,
        canonicalIntent: canonicalIntentForSettlement,
        activationPlan: activationPlan!,
        activationReceipt: mutation.selectorActivationReceipt,
        settledAt: completedAt,
        commitAttemptId: mutation.commitAttemptId,
      });

      if (
        rebuilt.kind !== "ready" ||
        !samePayloadRef(rebuilt.outcomesRef, mutation.outcomes) ||
        !(await sameAuthorityValue(rebuilt.outcomes, outcomes)) ||
        !(await sameAuthorityValue(rebuilt.plan, mutation))
      )
        return undefined;
    } else if (mutation.kind === "timeout-attempt") {
      const rebuilt = await staticAuthorityPolicy.buildTimeoutAttemptPlan({
        operation,
        attempt,
        outcomesRef: mutation.outcomes,
        outcomes,
        observedAt: mutation.observedAt,
        commitAttemptId: mutation.commitAttemptId,
      });

      if (rebuilt.kind !== "ready" || !(await sameAuthorityValue(rebuilt.plan, mutation)))
        return undefined;
    } else {
      const rebuilt = await staticAuthorityPolicy.buildAttemptSettlementPlan({
        operation,
        attempt,
        outcomesRef: mutation.outcomes,
        outcomes,
        settledAt: mutation.settledAt,
        commitAttemptId: mutation.commitAttemptId,
      });

      if (rebuilt.kind !== "ready" || !(await sameAuthorityValue(rebuilt.plan, mutation)))
        return undefined;
    }

    return {
      kind: "operation-settlement",
      value: {
        operation,
        attempt,
        outcomes,
        acceptedClock,
        activationPlan,
        requiredPurgeEvidence,
        requiredPurgeExpectedEffects,
        settlementWake,
      },
    };
  }

  if (mutation.kind === "publish-generation") {
    const operationValue = readOperationRow(sql, scopeKey, mutation.operationId);
    const attemptValue = readAuthorityRow(
      sql,
      scopeKey,
      "attempt",
      sortKey("attempt", mutation.operationId, mutation.generationStart.attemptId),
    );
    const retryValue = readAuthorityRow(
      sql,
      scopeKey,
      "regeneration-retry-state",
      sortKey("regeneration-retry-state", mutation.operationId),
    );
    const generationValue = readAuthorityRow(
      sql,
      scopeKey,
      "variant-generation",
      sortKey("variant-generation", mutation.generationStart.variantId),
    );
    const pointerValue = readAuthorityRow(
      sql,
      scopeKey,
      "variant-pointer",
      sortKey("variant-pointer", mutation.generationStart.variantId),
    );
    const revisionValue = readAuthorityRow(
      sql,
      scopeKey,
      "publication-revision",
      sortKey("publication-revision"),
    );

    if (
      !operationValue ||
      !("initialAttemptId" in operationValue) ||
      !attemptValue ||
      !("ownerEpoch" in attemptValue) ||
      !retryValue ||
      !("remainingAdditionalAttempts" in retryValue) ||
      !generationValue ||
      !("currentGenerationId" in generationValue) ||
      pointerValue === undefined ||
      !revisionValue ||
      !("currentRevision" in revisionValue)
    )
      return undefined;

    const operation = operationValue as OperationRow;
    const attempt = attemptValue as AttemptRow;
    const retryState = retryValue as RegenerationRetryStateRow;
    const variantGeneration = generationValue as VariantGenerationRow;
    const pointer = pointerValue === null ? null : (pointerValue as VariantPointerRow);
    const publicationRevision = revisionValue as PublicationRevisionRow;
    const start = mutation.generationStart;
    const basis = mutation.readBasis;

    if (
      mutation.scopeKey !== scopeKey ||
      operation.operationKind !== "regenerate" ||
      operation.phase === "terminal" ||
      operation.phase === "revoked" ||
      operation.phase === "timed-out" ||
      attempt.phase === "terminal" ||
      attempt.phase === "revoked" ||
      attempt.phase === "timed-out" ||
      attempt.operationId !== operation.operationId ||
      attempt.attemptId !== start.attemptId ||
      (attempt.kind === "initial"
        ? operation.initialAttemptId !== attempt.attemptId ||
          operation.activeRecoveryAttempt !== null
        : operation.activeRecoveryAttempt !== attempt.attemptId) ||
      start.scopeKey !== scopeKey ||
      start.attemptId !== attempt.attemptId ||
      start.variantId !== basis.variantId ||
      start.variantVersion !== mutation.expectedVariantVersion ||
      start.publicationRevision !== basis.publicationRevision ||
      !(await sameAuthorityValue(start, mutation.outputs.expectedStart)) ||
      !samePayloadRef(basis.generationStart, variantGeneration.currentGenerationStart) ||
      !samePayloadRef(basis.candidateAssociation, mutation.outputs.association) ||
      !(await sameAuthorityValue(basis.candidateFinalizedTags, mutation.outputs.finalizedTags)) ||
      !(await sameAuthorityValue(basis.candidateArtifactSet, mutation.outputs.artifactSet)) ||
      basis.expectedVariantGenerationVersion !== variantGeneration.rowVersion ||
      !nonempty(basis.candidateReadDigest) ||
      basis.expectedPointerRowVersion !== (pointer?.rowVersion ?? null) ||
      variantGeneration.variantId !== start.variantId ||
      variantGeneration.pageId !== start.pageId ||
      variantGeneration.currentGenerationId !== start.generationId ||
      variantGeneration.currentGenerationOrdinal !== start.generationOrdinal ||
      variantGeneration.currentPassId !== start.passId ||
      variantGeneration.currentAttemptId !== start.attemptId ||
      variantGeneration.scopeFenceAtStart !== start.scopeFenceAtStart ||
      publicationRevision.currentRevision !== basis.publicationRevision ||
      publicationRevision.authorityVersion !== basis.revisionAuthorityVersion ||
      operation.key.revision !== basis.publicationRevision ||
      scopeFence(sql, scopeKey) !== basis.expectedFence ||
      basis.expectedFence < start.scopeFenceAtStart ||
      mutation.expectedRetryStateVersion === null ||
      retryState.rowVersion !== mutation.expectedRetryStateVersion ||
      retryState.operationId !== operation.operationId ||
      retryState.scopeKey !== scopeKey ||
      retryState.nextAttemptIndex !== mutation.attemptIndex ||
      retryState.originalDeadline.epochMs !== mutation.fixedOverallDeadline?.epochMs ||
      retryState.originalDeadline.observationId !== mutation.fixedOverallDeadline?.observationId ||
      mutation.fixedOverallDeadline === null ||
      operation.regenerationRequestAnchor === null ||
      !Number.isSafeInteger(mutation.attemptIndex) ||
      mutation.attemptIndex < 0 ||
      mutation.attemptIndex > retryState.configuredAdditionalAttempts ||
      retryState.remainingAdditionalAttempts < 0 ||
      retryState.configuredAdditionalAttempts < retryState.remainingAdditionalAttempts ||
      retryState.remainingAdditionalAttempts !==
        retryState.configuredAdditionalAttempts - mutation.attemptIndex ||
      (retryState.reusableOutput !== null &&
        !samePayloadRef(retryState.reusableOutput, mutation.outputs.association)) ||
      (pointer !== null &&
        (pointer.scopeKey !== scopeKey ||
          pointer.variantId !== start.variantId ||
          pointer.pageId !== start.pageId ||
          pointer.generationOrdinal >= start.generationOrdinal))
    )
      return undefined;

    const [associationResult, startResult, tagsResult, anchorResult] = await Promise.all([
      readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "producer-association",
            scopeKey,
            ref: mutation.outputs.association,
          },
        },
        use,
      ),
      readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "generation-start",
            scopeKey,
            ref: basis.generationStart,
          },
        },
        use,
      ),
      readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "raw-finalized-tags",
            scopeKey,
            ref: mutation.outputs.finalizedTags.rawTags,
          },
        },
        use,
      ),
      readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "regeneration-request-anchor",
            scopeKey,
            ref: operation.regenerationRequestAnchor,
          },
        },
        use,
      ),
    ]);

    if (
      associationResult.result.kind !== "producer-association" ||
      !samePayloadRef(associationResult.result.ref, mutation.outputs.association) ||
      startResult.result.kind !== "generation-start" ||
      !samePayloadRef(startResult.result.ref, basis.generationStart) ||
      tagsResult.result.kind !== "raw-finalized-tags" ||
      !samePayloadRef(tagsResult.result.ref, mutation.outputs.finalizedTags.rawTags) ||
      anchorResult.result.kind !== "regeneration-request-anchor" ||
      !samePayloadRef(anchorResult.result.ref, operation.regenerationRequestAnchor)
    )
      return undefined;

    const association = associationResult.result.content;
    const generationStart = startResult.result.content;
    const rawTagFacts = tagsResult.result.content;
    const anchor = anchorResult.result.content;

    if (
      !(await sameAuthorityValue(generationStart, start)) ||
      !(await sameAuthorityValue(association.start, start)) ||
      rawTagFacts.variantId !== start.variantId ||
      rawTagFacts.pageId !== start.pageId ||
      mutation.outputs.finalizedTags.variantId !== start.variantId ||
      mutation.outputs.finalizedTags.pageId !== start.pageId ||
      mutation.outputs.finalizedTags.generationId !== start.generationId ||
      mutation.outputs.finalizedTags.generationOrdinal !== start.generationOrdinal ||
      mutation.outputs.finalizedTags.passId !== start.passId ||
      mutation.outputs.finalizedTags.attemptId !== start.attemptId ||
      mutation.outputs.finalizedTags.variantVersion !== start.variantVersion ||
      mutation.outputs.finalizedTags.scopeFenceAtStart !== start.scopeFenceAtStart ||
      !samePayloadRef(mutation.outputs.finalizedTags.association, mutation.outputs.association) ||
      !samePayloadRef(mutation.outputs.finalizedTags.rawTags, association.rawTags) ||
      !samePayloadRef(mutation.outputs.artifactSet.association, mutation.outputs.association) ||
      !samePayloadRef(
        mutation.outputs.artifactSet.tags.association,
        mutation.outputs.association,
      ) ||
      anchor.operationId !== operation.operationId ||
      !samePolicyInstant(anchor.fixedDeadline, mutation.fixedOverallDeadline)
    )
      return undefined;

    const generationStartSeal = await staticAuthorityPayloadCodec.encode("generation-start", start);
    const associationSeal = await staticAuthorityPayloadCodec.encode(
      "producer-association",
      association,
    );
    const tagsSeal = await staticAuthorityPayloadCodec.encode("raw-finalized-tags", rawTagFacts);

    if (
      generationStartSeal.digest !== basis.generationStart.digest ||
      generationStartSeal.bytes.byteLength !== basis.generationStart.byteLength ||
      basis.generationStart.objectKey !==
        staticAuthorityPayloadCodec.deriveObjectKey(
          scopeKey,
          "generation-start",
          generationStartSeal.digest,
        ) ||
      associationSeal.digest !== mutation.outputs.association.digest ||
      associationSeal.bytes.byteLength !== mutation.outputs.association.byteLength ||
      mutation.outputs.association.objectKey !==
        staticAuthorityPayloadCodec.deriveObjectKey(
          scopeKey,
          "producer-association",
          associationSeal.digest,
        ) ||
      tagsSeal.digest !== mutation.outputs.finalizedTags.rawTags.digest ||
      tagsSeal.bytes.byteLength !== mutation.outputs.finalizedTags.rawTags.byteLength ||
      mutation.outputs.finalizedTags.rawTags.objectKey !==
        staticAuthorityPayloadCodec.deriveObjectKey(scopeKey, "raw-finalized-tags", tagsSeal.digest)
    )
      return undefined;

    for (const intentRow of basis.matchedIntentRows) {
      const address = authorityRowAddress(intentRow);

      if (!address) return undefined;
      const current = readAuthorityRow(sql, scopeKey, address.rowKind, address.rowKey);

      if (!current || !(await sameAuthorityValue(current, intentRow))) return undefined;
    }

    for (const selectorRow of basis.matchedSelectorRows) {
      const address = authorityRowAddress(selectorRow);

      if (!address) return undefined;
      const current = readAuthorityRow(sql, scopeKey, address.rowKind, address.rowKey);

      if (!current || !(await sameAuthorityValue(current, selectorRow))) return undefined;
    }

    return {
      kind: "publication",
      value: {
        operation,
        attempt,
        retryState,
        association,
        generationStart,
        rawTagFacts,
        variantGeneration,
        pointer,
        publicationRevision,
        matchedIntentRows: basis.matchedIntentRows,
        matchedSelectorRows: basis.matchedSelectorRows,
      },
    };
  }

  if (mutation.kind === "refresh-wake-schedule") {
    if (
      !envelopePlan.doAlarmEffect ||
      !(await sameAuthorityValue(envelopePlan.doAlarmEffect, mutation.effect)) ||
      mutation.effect.add.length !== 0
    )
      return undefined;

    const fenceBefore = scopeFence(sql, scopeKey);
    const scheduleBeforeValue = readWakeSchedule(sql, scopeKey);

    if (
      fenceBefore === undefined ||
      fenceBefore !== mutation.expectedFence ||
      !scheduleBeforeValue ||
      scheduleBeforeValue.schedule_version !== mutation.expectedScheduleVersion ||
      scheduleBeforeValue.row_version !== mutation.expectedScheduleRowVersion
    )
      return undefined;

    const scheduleBefore: WakeScheduleDecisionInput["scheduleBefore"] = {
      row: {
        scopeKey,
        earliestDueAt: scheduleBeforeValue.earliest_due_at,
        scheduleVersion: scheduleBeforeValue.schedule_version,
        rowVersion: scheduleBeforeValue.row_version,
      },
      fence: fenceBefore,
      consistency: "single-region-strong",
    };
    const pages: WakeScheduleDecisionInput["pages"][number][] = [];
    let cursor: string | null = null;
    const seenCursors = new Set<string>();

    do {
      const query = {
        kind: "wake-memberships" as const,
        scopeKey,
        dueBefore: Number.MAX_SAFE_INTEGER,
        cursor,
      };
      const pageSchedule = readWakeSchedule(sql, scopeKey);
      const pageFence = scopeFence(sql, scopeKey);
      const scanned = pageRows(sql, query, 100, cursor, null);

      if (
        !pageSchedule ||
        pageSchedule.schedule_version !== scheduleBeforeValue.schedule_version ||
        pageSchedule.row_version !== scheduleBeforeValue.row_version ||
        pageFence !== fenceBefore ||
        !scanned ||
        (scanned.nextCursor !== null && seenCursors.has(scanned.nextCursor))
      )
        return undefined;

      if (scanned.nextCursor !== null) seenCursors.add(scanned.nextCursor);

      const envelopePayloads: WakeScheduleDecisionInput["pages"][number]["envelopePayloads"][number][] =
        [];

      for (const membership of scanned.rows as WakeMembershipRow[]) {
        if (membership.envelope.kind === "admission-candidate") {
          const payload = await readCloudflarePayload(
            configuration,
            bucket,
            {
              plan: {
                phase: "read-sealed",
                kind: "admission-candidate",
                scopeKey,
                ref: membership.envelope,
              },
            },
            use,
          );

          if (
            payload.result.kind !== "admission-candidate" ||
            !samePayloadRef(payload.result.ref, membership.envelope)
          )
            return undefined;

          envelopePayloads.push({
            kind: "candidate",
            ref: membership.envelope,
            content: payload.result.content,
          });
        } else if (membership.envelope.kind === "wake-envelope") {
          const payload = await readCloudflarePayload(
            configuration,
            bucket,
            {
              plan: {
                phase: "read-sealed",
                kind: "wake-envelope",
                scopeKey,
                ref: membership.envelope,
              },
            },
            use,
          );

          if (
            payload.result.kind !== "wake-envelope" ||
            !samePayloadRef(payload.result.ref, membership.envelope)
          )
            return undefined;

          envelopePayloads.push({
            kind: "wake",
            ref: membership.envelope,
            content: payload.result.content,
          });
        } else {
          return undefined;
        }
      }

      pages.push({
        query,
        page: {
          requestCursor: cursor,
          rows: scanned.rows as WakeMembershipRow[],
          nextCursor: scanned.nextCursor,
          scheduleVersion: scheduleBeforeValue.schedule_version,
          fence: fenceBefore,
          consistency: "single-region-strong",
        },
        envelopePayloads,
      });
      cursor = scanned.nextCursor;
    } while (cursor !== null);

    const resolved: RefreshWakeSchedulePreflight["resolved"][number][] = [];

    for (const resolution of mutation.resolutions ?? []) {
      if (resolution.kind === "candidate-terminal") return undefined;
      const markerValue = readAuthorityRow(
        sql,
        scopeKey,
        "commit-attempt",
        sortKey("commit-attempt", resolution.receipt.commitAttemptId),
      );

      if (
        !markerValue ||
        !staticAuthorityPayloadCodec.isCommitAttemptRow(markerValue) ||
        markerValue.status !== "applied" ||
        markerValue.scopeKey !== scopeKey ||
        markerValue.commitAttemptId !== resolution.receipt.commitAttemptId ||
        markerValue.transitionId !== resolution.receipt.transitionId ||
        markerValue.exactPlanDigest !== resolution.receipt.exactPlanDigest ||
        markerValue.rowVersion !== resolution.receipt.rowVersion ||
        !samePayloadRef(markerValue.plan, resolution.receipt.plan) ||
        !(await sameAuthorityValue(markerValue.positiveReceipt, resolution.receipt))
      )
        return undefined;

      const sealed = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "authority-commit-plan",
            scopeKey,
            ref: resolution.receipt.plan,
          },
        },
        use,
      );

      if (
        sealed.result.kind !== "authority-commit-plan" ||
        !samePayloadRef(sealed.result.ref, resolution.receipt.plan) ||
        !(await sameAuthorityValue(sealed.result.content, resolution.plan)) ||
        sealed.result.content.scopeKey !== scopeKey ||
        sealed.result.content.commitAttemptId !== markerValue.commitAttemptId ||
        sealed.result.content.expectedConditionsDigest !== markerValue.expectedConditionsDigest
      )
        return undefined;

      const named = await resolveCloudflareWakeMemberships(
        configuration,
        bucket,
        [resolution.membership],
        use,
      );

      if (!named || named.length !== 1 || !mutation.effect.remove.includes(named[0]!.envelopeId))
        return undefined;

      const current = readWakeMembershipById(sql, scopeKey, named[0]!.envelopeId);

      if (!current || !sameWakeMembership(current, resolution.membership)) return undefined;
      const operation = readOperationRow(sql, scopeKey, resolution.membership.operationId);
      const attempt = readAuthorityRow(
        sql,
        scopeKey,
        "attempt",
        sortKey("attempt", resolution.membership.operationId, resolution.membership.attemptId),
      );

      if (
        !operation ||
        !("initialAttemptId" in operation) ||
        operation.operationId !== resolution.membership.operationId ||
        !attempt ||
        !("clock" in attempt) ||
        attempt.operationId !== resolution.membership.operationId ||
        attempt.attemptId !== resolution.membership.attemptId
      )
        return undefined;

      let successorId: string | null = null;
      let successor: WakeMembershipRow | null = null;

      if (resolution.kind === "successor") {
        if (resolution.successorMembership.operationId !== resolution.membership.operationId)
          return undefined;

        const namedSuccessor = await resolveCloudflareWakeMemberships(
          configuration,
          bucket,
          [resolution.successorMembership],
          use,
        );

        if (!namedSuccessor || namedSuccessor.length !== 1) return undefined;
        successorId = namedSuccessor[0]!.envelopeId;
        successor = readWakeMembershipById(sql, scopeKey, successorId) ?? null;

        if (!successor || !sameWakeMembership(successor, resolution.successorMembership))
          return undefined;
      }

      resolved.push({
        envelopeId: named[0]!.envelopeId,
        membership: current,
        marker: markerValue,
        successorId,
        successor,
      });
    }

    const fenceAfter = scopeFence(sql, scopeKey);
    const scheduleAfterValue = readWakeSchedule(sql, scopeKey);

    if (
      fenceAfter !== fenceBefore ||
      !scheduleAfterValue ||
      scheduleAfterValue.schedule_version !== scheduleBeforeValue.schedule_version ||
      scheduleAfterValue.row_version !== scheduleBeforeValue.row_version ||
      scheduleAfterValue.earliest_due_at !== scheduleBeforeValue.earliest_due_at
    )
      return undefined;

    const scheduleAfter: WakeScheduleDecisionInput["scheduleAfter"] = {
      row: {
        scopeKey,
        earliestDueAt: scheduleAfterValue.earliest_due_at,
        scheduleVersion: scheduleAfterValue.schedule_version,
        rowVersion: scheduleAfterValue.row_version,
      },
      fence: fenceAfter,
      consistency: "single-region-strong",
    };
    const decisionInput: WakeScheduleDecisionInput = {
      scopeKey,
      expectedFence: fenceBefore,
      scheduleBefore,
      pages,
      scheduleAfter,
      resolutions: mutation.resolutions ?? [],
    };
    const rebuilt = await staticAuthorityPolicy.buildWakeScheduleDecisionPlan(decisionInput);

    if (
      rebuilt.kind !== "ready" ||
      rebuilt.plan === null ||
      !(await sameAuthorityValue(rebuilt.effect, mutation.effect)) ||
      !(await sameAuthorityValue(rebuilt.plan, mutation))
    )
      return undefined;

    return {
      kind: "refresh-wake-schedule",
      value: { input: decisionInput, resolved },
    };
  }

  if (mutation.kind === "schedule-publication-retry") {
    const operationValue = readOperationRow(sql, scopeKey, mutation.operationId);
    const attemptValue = readAuthorityRow(
      sql,
      scopeKey,
      "attempt",
      sortKey("attempt", mutation.operationId, mutation.attemptId),
    );
    const retryStateValue = readAuthorityRow(
      sql,
      scopeKey,
      "regeneration-retry-state",
      sortKey("regeneration-retry-state", mutation.operationId),
    );

    if (
      !operationValue ||
      !("initialAttemptId" in operationValue) ||
      !attemptValue ||
      !("ownerEpoch" in attemptValue) ||
      !retryStateValue ||
      !("remainingAdditionalAttempts" in retryStateValue)
    )
      return undefined;

    const operation = operationValue as OperationRow;
    const attempt = attemptValue as AttemptRow;
    const retryState = retryStateValue as RegenerationRetryStateRow;

    if (
      operation.operationKind !== "regenerate" ||
      operation.rowVersion !== mutation.expectedOperationVersion ||
      retryState.rowVersion !== mutation.expectedRetryRowVersion ||
      attempt.operationId !== operation.operationId ||
      attempt.attemptId !== mutation.attemptId ||
      (attempt.kind === "initial"
        ? operation.initialAttemptId !== attempt.attemptId ||
          operation.activeRecoveryAttempt !== null
        : operation.activeRecoveryAttempt !== attempt.attemptId) ||
      operation.phase === "terminal" ||
      operation.phase === "revoked" ||
      operation.phase === "timed-out" ||
      attempt.phase === "terminal" ||
      attempt.phase === "revoked" ||
      attempt.phase === "timed-out" ||
      !samePolicyInstant(retryState.originalDeadline, attempt.clock.fixedDeadline) ||
      !samePolicyInstant(retryState.originalDeadline, mutation.fixedDeadline) ||
      (retryState.reusableOutput !== null &&
        !samePayloadRef(retryState.reusableOutput, mutation.reusableOutput)) ||
      operation.regenerationRequestAnchor === null
    )
      return undefined;

    const [associationResult, observationResult, anchorResult] = await Promise.all([
      readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "producer-association",
            scopeKey,
            ref: mutation.reusableOutput,
          },
        },
        use,
      ),
      readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "provider-observation",
            scopeKey,
            ref: mutation.failureObservation,
          },
        },
        use,
      ),
      readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "regeneration-request-anchor",
            scopeKey,
            ref: operation.regenerationRequestAnchor,
          },
        },
        use,
      ),
    ]);

    if (
      associationResult.result.kind !== "producer-association" ||
      !samePayloadRef(associationResult.result.ref, mutation.reusableOutput) ||
      observationResult.result.kind !== "provider-observation" ||
      !samePayloadRef(observationResult.result.ref, mutation.failureObservation) ||
      anchorResult.result.kind !== "regeneration-request-anchor" ||
      !samePayloadRef(anchorResult.result.ref, operation.regenerationRequestAnchor)
    )
      return undefined;

    const reusableOutput = associationResult.result.content;
    const failureObservation = observationResult.result.content;
    const anchor = anchorResult.result.content;

    if (
      failureObservation.kind !== "response-received" ||
      reusableOutput.start.scopeKey !== scopeKey ||
      reusableOutput.start.attemptId !== attempt.attemptId ||
      reusableOutput.start.scopeFenceAtStart !== mutation.expectedFence ||
      anchor.operationId !== operation.operationId ||
      !samePolicyInstant(anchor.fixedDeadline, mutation.fixedDeadline) ||
      !samePolicyInstant(anchor.fixedDeadline, attempt.clock.fixedDeadline)
    )
      return undefined;

    const operationStepValue = readAuthorityRow(
      sql,
      scopeKey,
      "external-step",
      sortKey("external-step", failureObservation.stepId),
    );
    const generationValue = readAuthorityRow(
      sql,
      scopeKey,
      "variant-generation",
      sortKey("variant-generation", reusableOutput.start.variantId),
    );
    const revisionValue = readAuthorityRow(
      sql,
      scopeKey,
      "publication-revision",
      sortKey("publication-revision"),
    );
    const alarmEffect = envelopePlan.doAlarmEffect;

    if (
      !operationStepValue ||
      !("stepId" in operationStepValue) ||
      !("exactTargetDigest" in operationStepValue) ||
      !generationValue ||
      !("currentGenerationId" in generationValue) ||
      !revisionValue ||
      !("currentRevision" in revisionValue) ||
      !alarmEffect ||
      alarmEffect.add.length !== 1 ||
      alarmEffect.remove.length !== 1 ||
      alarmEffect.add[0]!.envelope.kind !== "wake-envelope"
    )
      return undefined;

    const publicationStep = operationStepValue as ExternalStepRow;
    const currentGeneration = generationValue as VariantGenerationRow;
    const currentRevision = revisionValue as Extract<
      AuthorityRow,
      { readonly currentRevision: string }
    >;
    const retryWakeMembership = alarmEffect.add[0]!;
    const priorWakeMembership = readWakeMembershipById(sql, scopeKey, alarmEffect.remove[0]!);

    if (
      !priorWakeMembership ||
      priorWakeMembership.operationId !== operation.operationId ||
      priorWakeMembership.attemptId !== attempt.attemptId ||
      priorWakeMembership.envelope.kind !== "wake-envelope" ||
      retryWakeMembership.envelope.kind !== "wake-envelope" ||
      retryWakeMembership.operationId !== operation.operationId ||
      retryWakeMembership.attemptId !== attempt.attemptId ||
      retryWakeMembership.dueAt !== mutation.nextRetryAt ||
      retryWakeMembership.rowVersion !== 1 ||
      retryWakeMembership.sequence <= priorWakeMembership.sequence ||
      publicationStep.address.operationId !== operation.operationId ||
      publicationStep.address.attemptId !== attempt.attemptId ||
      publicationStep.address.phase !== attempt.kind ||
      publicationStep.address.action !== "publication" ||
      publicationStep.state !== "observed" ||
      publicationStep.fixedDeadline === null ||
      !samePolicyInstant(publicationStep.fixedDeadline, attempt.clock.fixedDeadline) ||
      !samePayloadRef(publicationStep.observation, mutation.failureObservation) ||
      !samePayloadRef(publicationStep.receipt, failureObservation.receipt) ||
      currentGeneration.currentGenerationId !== reusableOutput.start.generationId ||
      currentGeneration.currentGenerationOrdinal !== reusableOutput.start.generationOrdinal ||
      currentGeneration.currentPassId !== reusableOutput.start.passId ||
      currentGeneration.currentAttemptId !== attempt.attemptId ||
      currentGeneration.variantId !== reusableOutput.start.variantId ||
      currentGeneration.pageId !== reusableOutput.start.pageId ||
      currentGeneration.scopeFenceAtStart !== mutation.expectedFence ||
      currentRevision.currentRevision !== reusableOutput.start.publicationRevision ||
      currentRevision.currentRevision !== operation.key.revision ||
      scopeFence(sql, scopeKey) !== mutation.expectedFence
    )
      return undefined;

    const [requestResult, receiptResult, startResult, nextWakeResult, priorWakeResult] =
      await Promise.all([
        readCloudflarePayload(
          configuration,
          bucket,
          {
            plan: {
              phase: "read-sealed",
              kind: "provider-request",
              scopeKey,
              ref: publicationStep.exactRequest,
            },
          },
          use,
        ),
        readCloudflarePayload(
          configuration,
          bucket,
          {
            plan: {
              phase: "read-sealed",
              kind: "provider-receipt",
              scopeKey,
              ref: failureObservation.receipt,
            },
          },
          use,
        ),
        readCloudflarePayload(
          configuration,
          bucket,
          {
            plan: {
              phase: "read-sealed",
              kind: "generation-start",
              scopeKey,
              ref: currentGeneration.currentGenerationStart,
            },
          },
          use,
        ),
        readCloudflarePayload(
          configuration,
          bucket,
          {
            plan: {
              phase: "read-sealed",
              kind: "wake-envelope",
              scopeKey,
              ref: retryWakeMembership.envelope,
            },
          },
          use,
        ),
        readCloudflarePayload(
          configuration,
          bucket,
          {
            plan: {
              phase: "read-sealed",
              kind: "wake-envelope",
              scopeKey,
              ref: priorWakeMembership.envelope,
            },
          },
          use,
        ),
      ]);

    if (
      requestResult.result.kind !== "provider-request" ||
      !samePayloadRef(requestResult.result.ref, publicationStep.exactRequest) ||
      receiptResult.result.kind !== "provider-receipt" ||
      !samePayloadRef(receiptResult.result.ref, failureObservation.receipt) ||
      startResult.result.kind !== "generation-start" ||
      nextWakeResult.result.kind !== "wake-envelope" ||
      priorWakeResult.result.kind !== "wake-envelope" ||
      !samePayloadRef(nextWakeResult.result.ref, retryWakeMembership.envelope) ||
      !samePayloadRef(priorWakeResult.result.ref, priorWakeMembership.envelope)
    )
      return undefined;

    const publicationRequest = requestResult.result.content;
    const publicationReceipt = receiptResult.result.content;
    const generationStart = startResult.result.content;
    const retryWake = nextWakeResult.result.content;
    const priorWake = priorWakeResult.result.content;
    const generationStartSeal = await staticAuthorityPayloadCodec.encode(
      "generation-start",
      reusableOutput.start,
    );

    if (
      publicationRequest.kind !== "publish-generation" ||
      publicationRequest.generationId !== reusableOutput.start.generationId ||
      !samePayloadRef(publicationRequest.artifactSet.association, mutation.reusableOutput) ||
      !samePayloadRef(publicationRequest.artifactSet.tags.association, mutation.reusableOutput) ||
      (await staticAuthorityPayloadCodec.digestValue(publicationRequest)) !==
        publicationStep.exactTargetDigest ||
      publicationReceipt.kind !== "provider-failure" ||
      !samePolicyInstant(publicationReceipt.observedAt, failureObservation.observedAt) ||
      !(await sameAuthorityValue(generationStart, reusableOutput.start)) ||
      generationStartSeal.digest !== currentGeneration.currentGenerationStart.digest ||
      generationStartSeal.bytes.byteLength !==
        currentGeneration.currentGenerationStart.byteLength ||
      currentGeneration.currentGenerationStart.objectKey !==
        staticAuthorityPayloadCodec.deriveObjectKey(
          scopeKey,
          "generation-start",
          generationStartSeal.digest,
        ) ||
      retryWake.operationId !== operation.operationId ||
      retryWake.attemptId !== attempt.attemptId ||
      retryWake.attemptKind !== attempt.kind ||
      retryWake.dueAt !== mutation.nextRetryAt ||
      retryWake.continuationSequence !== retryWakeMembership.sequence ||
      !sameAcceptedClockRef(retryWake.acceptedClockBinding, attempt.clock) ||
      retryWake.candidate !== null ||
      priorWake.operationId !== operation.operationId ||
      priorWake.attemptId !== attempt.attemptId ||
      priorWake.attemptKind !== attempt.kind ||
      priorWake.dueAt !== priorWakeMembership.dueAt ||
      priorWake.continuationSequence !== priorWakeMembership.sequence ||
      !sameAcceptedClockRef(priorWake.acceptedClockBinding, attempt.clock) ||
      priorWake.candidate !== null ||
      priorWakeMembership.dueAt > failureObservation.observedAt.epochMs
    )
      return undefined;

    const rebuilt = staticAuthorityPolicy.buildPublicationRetryPlan({
      operation,
      attempt,
      retryState,
      attemptIndex: retryState.nextAttemptIndex,
      failedAt: failureObservation.observedAt,
      reusableOutput: mutation.reusableOutput,
      failureObservation: mutation.failureObservation,
      expectedFence: mutation.expectedFence,
      commitAttemptId: mutation.commitAttemptId,
    });

    if (rebuilt.kind !== "ready" || !(await sameAuthorityValue(rebuilt.plan, mutation)))
      return undefined;

    return {
      kind: "schedule-publication-retry",
      value: {
        operation,
        attempt,
        retryState,
        reusableOutput,
        failureObservation,
        publicationStep,
        publicationRequest,
        publicationReceipt,
        currentGeneration,
        currentRevision,
        generationStart,
        nextWakeMembership: retryWakeMembership,
        nextWake: retryWake,
        priorWakeMembership,
        priorWake,
      },
    };
  }

  if (mutation.kind === "retention") {
    if (envelopePlan.doAlarmEffect !== null) return undefined;
    const operationValue = readOperationRow(sql, scopeKey, mutation.operationId);

    if (
      !operationValue ||
      !("initialAttemptId" in operationValue) ||
      operationValue.operationId !== mutation.operationId ||
      operationValue.rowVersion !== mutation.expectedOperationVersion ||
      operationValue.activeRecoveryAttempt !== null ||
      operationValue.initialSettlement === null
    )
      return undefined;

    const operation = operationValue as OperationRow;
    const originalClock = await readInitialAcceptedClockBinding(
      sql,
      configuration,
      bucket,
      operation,
      use,
    );

    if (!originalClock || originalClock.source !== "initial-admission") return undefined;
    const keyValue = readAuthorityRow(
      sql,
      scopeKey,
      "key",
      sortKey("key", operation.key.revision, operation.key.keyDigest),
    );

    if (
      !keyValue ||
      !("keyEpoch" in keyValue) ||
      "kind" in keyValue ||
      keyValue.operationId !== operation.operationId ||
      (keyValue.lookupUntil !== null &&
        (mutation.lookupUntil.epochMs > keyValue.lookupUntil.epochMs ||
          (mutation.lookupUntil.epochMs === keyValue.lookupUntil.epochMs &&
            mutation.lookupUntil.observationId !== keyValue.lookupUntil.observationId)))
    )
      return undefined;

    const rebuilt = staticAuthorityPolicy.buildRetentionTransitionPlan({
      operation,
      originalClockRef: operation.acceptedClockBinding,
      originalClock,
      now: mutation.lookupUntil,
      commitAttemptId: mutation.commitAttemptId,
    });

    if (rebuilt.kind !== "ready" || !(await sameAuthorityValue(rebuilt.plan, mutation)))
      return undefined;

    return {
      kind: "retention",
      value: { operation, originalClock },
    };
  }

  if (mutation.kind === "revoke-operation") {
    const operationValue = readOperationRow(sql, scopeKey, mutation.operationId);
    const attemptValue = readAuthorityRow(
      sql,
      scopeKey,
      "attempt",
      sortKey("attempt", mutation.operationId, mutation.attemptId),
    );

    if (
      !operationValue ||
      !("initialAttemptId" in operationValue) ||
      !attemptValue ||
      !("ownerEpoch" in attemptValue)
    )
      return undefined;

    const operation = operationValue as OperationRow;
    const attempt = attemptValue as AttemptRow;
    const currentAttemptId =
      operation.activeRecoveryAttempt ??
      operation.latestOutcome?.attemptId ??
      operation.initialAttemptId;

    if (
      operation.rowVersion !== mutation.expectedOperationVersion ||
      operation.operationId !== mutation.operationId ||
      attempt.operationId !== operation.operationId ||
      attempt.attemptId !== mutation.attemptId ||
      currentAttemptId !== attempt.attemptId ||
      operation.phase === "terminal" ||
      operation.phase === "revoked" ||
      attempt.kind !==
        (operation.activeRecoveryAttempt !== null
          ? "recovery"
          : (operation.latestOutcome?.source ?? "initial"))
    )
      return undefined;

    if (envelopePlan.doAlarmEffect?.add.length) return undefined;
    const removedMemberships =
      envelopePlan.doAlarmEffect?.remove.map((envelopeId) =>
        readWakeMembershipById(sql, scopeKey, envelopeId),
      ) ?? [];

    if (
      removedMemberships.some(
        (membership) =>
          !membership ||
          membership.operationId !== operation.operationId ||
          membership.attemptId !== attempt.attemptId,
      )
    )
      return undefined;

    return {
      kind: "other-operation",
      operation,
      attempt,
    };
  }

  return undefined;
}

async function readCandidateInitializationClosurePreflight(
  sql: SqlStorage,
  configuration: Configuration,
  bucket: R2Bucket,
  scopeKey: string,
  plan: CloseCandidateInitializationPlan,
  use: ProviderUse<NativeDoCommand>,
): Promise<CandidateInitializationClosurePreflight | undefined> {
  const initializationResult = await readCloudflarePayload(
    configuration,
    bucket,
    {
      plan: {
        phase: "read-sealed",
        kind: "candidate-initialization",
        scopeKey,
        ref: plan.initialization,
      },
    },
    use,
  );

  if (
    initializationResult.result.kind !== "candidate-initialization" ||
    !samePayloadRef(initializationResult.result.ref, plan.initialization)
  )
    return undefined;

  const initialization = initializationResult.result.content;

  if (initialization.request.kind !== "regeneration") return undefined;
  const anchorResult = await readCloudflarePayload(
    configuration,
    bucket,
    {
      plan: {
        phase: "read-sealed",
        kind: "regeneration-request-anchor",
        scopeKey,
        ref: plan.expiry.requestAnchor,
      },
    },
    use,
  );

  if (
    anchorResult.result.kind !== "regeneration-request-anchor" ||
    !samePayloadRef(anchorResult.result.ref, plan.expiry.requestAnchor)
  )
    return undefined;

  const anchor = anchorResult.result.content;
  const currentFence = scopeFence(sql, scopeKey);
  const closure = readAuthorityRow(
    sql,
    scopeKey,
    "initialization-closure",
    sortKey("initialization-closure", initialization.identity.candidateId),
  );
  const currentCandidate = readCurrentCandidateByKey(sql, scopeKey, initialization.basis.key);
  const keyValue = readAuthorityRow(
    sql,
    scopeKey,
    "key",
    sortKey("key", initialization.basis.key.revision, initialization.basis.key.keyDigest),
  );

  if (
    currentFence !== plan.expectedFence ||
    closure !== null ||
    currentCandidate === undefined ||
    keyValue === undefined ||
    plan.expiry.outcome !== "timed-out-before-admission" ||
    plan.expiry.operationId !== initialization.identity.operationId ||
    !samePayloadRef(plan.expiry.initialization, plan.initialization) ||
    plan.expiry.observedAt.epochMs < plan.expiry.fixedDeadline.epochMs ||
    plan.expiry.fixedDeadline.epochMs !== anchor.fixedDeadline.epochMs ||
    plan.expiry.fixedDeadline.observationId !== anchor.fixedDeadline.observationId ||
    anchor.operationId !== initialization.identity.operationId ||
    !(await sameAuthorityValue(initialization.request.anchor, anchor)) ||
    (plan.expectedCurrentCandidate === null) !== (currentCandidate === null) ||
    (plan.expectedCurrentCandidate !== null &&
      (!currentCandidate ||
        !candidateHistoryMatches(currentCandidate.row, plan.expectedCurrentCandidate) ||
        currentCandidate.candidateId === initialization.identity.candidateId)) ||
    (plan.expectedKeyRowVersion === null) !== (keyValue === null) ||
    (plan.expectedKeyRowVersion !== null &&
      (!keyValue ||
        !("keyEpoch" in keyValue) ||
        keyValue.rowVersion !== plan.expectedKeyRowVersion))
  )
    return undefined;

  for (let index = 0; index < plan.excludedCreatePrefix.length; index++) {
    const expected = staticAuthorityPolicy.deriveCandidateCreateAttemptIdentity(
      initialization.basis,
      index + 1,
    );
    const receipt = plan.excludedCreatePrefix[index]!;

    if (
      receipt.commitAttemptId !== expected.commitAttemptId ||
      receipt.transitionId !== expected.transitionId
    )
      return undefined;

    const excluded = await readExcludedCommitPlan(
      sql,
      configuration,
      bucket,
      scopeKey,
      expected.commitAttemptId,
      use,
    );

    if (
      !excluded ||
      !(await sameAuthorityValue(excluded.receipt, receipt)) ||
      excluded.plan.kind !== "transition" ||
      excluded.plan.plan.kind !== "create-admission-candidate" ||
      excluded.plan.plan.candidate.candidateId !== initialization.identity.candidateId ||
      excluded.plan.plan.physicalAttempt.physicalSequence !== index + 1
    )
      return undefined;
  }

  const currentIdentity = staticAuthorityPolicy.deriveCandidateCreateAttemptIdentity(
    initialization.basis,
    plan.createAttemptSequence,
  );
  const currentCreateAttemptId =
    plan.createAttempt.kind === "excluded"
      ? plan.createAttempt.receipt.commitAttemptId
      : plan.createAttempt.commitAttemptId;

  if (currentCreateAttemptId !== currentIdentity.commitAttemptId) return undefined;

  if (plan.createAttempt.kind === "absent") {
    const marker = readAuthorityRow(
      sql,
      scopeKey,
      "commit-attempt",
      sortKey("commit-attempt", currentIdentity.commitAttemptId),
    );

    if (marker !== null) return undefined;
    const inspection = await readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "inspect-commit-plan",
          scopeKey,
          commitAttemptId: currentIdentity.commitAttemptId,
        },
      },
      use,
    );

    if (inspection.result.kind !== "absent") return undefined;
  } else if (plan.createAttempt.kind === "prepared") {
    const markerValue = readAuthorityRow(
      sql,
      scopeKey,
      "commit-attempt",
      sortKey("commit-attempt", currentIdentity.commitAttemptId),
    );

    if (
      !markerValue ||
      !staticAuthorityPayloadCodec.isCommitAttemptRow(markerValue) ||
      markerValue.status !== "prepared" ||
      markerValue.scopeKey !== scopeKey ||
      markerValue.commitAttemptId !== currentIdentity.commitAttemptId ||
      markerValue.rowVersion !== plan.createAttempt.expectedMarkerVersion
    )
      return undefined;

    const marker = markerValue as CommitAttemptRow;

    if (
      !samePayloadRef(marker.plan, plan.createAttempt.plan) ||
      marker.exactPlanDigest !== plan.createAttempt.exactPlanDigest
    )
      return undefined;

    const storedPlanResult = await readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "authority-commit-plan",
          scopeKey,
          ref: plan.createAttempt.plan,
        },
      },
      use,
    );
    const storedPlan =
      storedPlanResult.result.kind === "authority-commit-plan"
        ? storedPlanResult.result.content
        : undefined;

    if (
      !storedPlan ||
      storedPlan.kind !== "transition" ||
      storedPlan.plan.kind !== "create-admission-candidate" ||
      storedPlan.commitAttemptId !== currentIdentity.commitAttemptId ||
      storedPlan.plan.candidate.candidateId !== initialization.identity.candidateId ||
      storedPlan.plan.physicalAttempt.physicalSequence !== plan.createAttemptSequence ||
      storedPlan.expectedConditionsDigest !== marker.expectedConditionsDigest ||
      !(await authorityConditionsDigestMatches(storedPlan))
    )
      return undefined;
  } else {
    const excluded = await readExcludedCommitPlan(
      sql,
      configuration,
      bucket,
      scopeKey,
      currentIdentity.commitAttemptId,
      use,
    );

    if (
      !excluded ||
      !(await sameAuthorityValue(excluded.receipt, plan.createAttempt.receipt)) ||
      excluded.plan.kind !== "transition" ||
      excluded.plan.plan.kind !== "create-admission-candidate" ||
      excluded.plan.plan.candidate.candidateId !== initialization.identity.candidateId ||
      excluded.plan.plan.physicalAttempt.physicalSequence !== plan.createAttemptSequence
    )
      return undefined;
  }

  if (
    initialization.priorInitializationClosure !== null &&
    !initializationClosureMatches(sql, scopeKey, initialization.priorInitializationClosure.row)
  )
    return undefined;

  const rebuilt = staticAuthorityPolicy.makeCloseCandidateInitializationPlan({
    basis: initialization.basis,
    initialization: plan.initialization,
    record: initialization,
    expiry: plan.expiry,
    resolutionSequence: plan.resolutionSequence,
    createAttemptSequence: plan.createAttemptSequence,
    anchor,
    anchorRef: plan.expiry.requestAnchor,
    excludedCreatePrefix: plan.excludedCreatePrefix,
    createAttempt: plan.createAttempt,
    expectedCurrentCandidate: plan.expectedCurrentCandidate,
    expectedKeyRowVersion: plan.expectedKeyRowVersion,
    expectedFence: plan.expectedFence,
  });

  if (!rebuilt || !(await sameAuthorityValue(rebuilt, plan))) return undefined;
  return {
    initialization,
    anchor,
    currentCandidate,
    currentKeyRow: keyValue && "keyEpoch" in keyValue ? keyValue : null,
  };
}

async function readCandidateMutationPreflight(
  sql: SqlStorage,
  configuration: Configuration,
  bucket: R2Bucket,
  envelopePlan: Extract<AuthorityCommitPlan, { readonly kind: "transition" }>,
  use: ProviderUse<NativeDoCommand>,
): Promise<CandidateMutationPreflight | undefined> {
  const mutation = envelopePlan.plan;

  if (
    mutation.kind !== "create-admission-candidate" &&
    mutation.kind !== "advance-admission-candidate" &&
    mutation.kind !== "retire-admission-candidate" &&
    mutation.kind !== "retire-admission-candidate-wake" &&
    mutation.kind !== "link-admission-preparation" &&
    mutation.kind !== "expire-unaccepted-candidate"
  )
    return undefined;

  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);
  const creating = mutation.kind === "create-admission-candidate";
  const key = mutation.key;
  const candidateId = creating ? mutation.candidate.candidateId : mutation.candidateId;
  const persisted = creating ? null : readCandidateById(sql, scopeKey, key, candidateId);

  if (!creating && !persisted) return undefined;
  const candidate = creating
    ? {
        key,
        candidateId,
        candidateSequence: mutation.candidate.candidateSequence,
        row: mutation.candidate as AdmissionCandidateRow,
      }
    : persisted!;
  const initializationRef =
    mutation.kind === "retire-admission-candidate" ||
    mutation.kind === "retire-admission-candidate-wake"
      ? candidate.row.initialization
      : mutation.initialization;
  const currentCandidate = readCurrentCandidateByKey(sql, scopeKey, key);
  const envelopeRef = candidate.row.envelope;
  const anchorRef = candidate.row.regenerationRequestAnchor;
  let preparationRef: AdmissionPreparationPlanRef | null = null;

  if (mutation.kind === "link-admission-preparation") preparationRef = mutation.preparation;
  else if (mutation.kind === "retire-admission-candidate")
    preparationRef = mutation.expectedPreparation;
  else if (mutation.kind === "expire-unaccepted-candidate")
    preparationRef = mutation.expectedAdmissionPlan;
  else if (
    mutation.kind === "advance-admission-candidate" &&
    mutation.mutation.phase === "arm-after-preparation"
  )
    preparationRef = mutation.mutation.supersedesPreparation;

  const [
    initializationResult,
    envelopeResult,
    intentResult,
    manifestResult,
    preparationResult,
    anchorResult,
  ] = await Promise.all([
    readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "candidate-initialization",
          scopeKey,
          ref: initializationRef,
        },
      },
      use,
    ),
    readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "admission-candidate",
          scopeKey,
          ref: envelopeRef,
        },
      },
      use,
    ),
    readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "canonical-intent",
          scopeKey,
          ref: candidate.row.canonicalIntent,
        },
      },
      use,
    ),
    readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "selector-manifest",
          scopeKey,
          ref: candidate.row.selectorManifest,
        },
      },
      use,
    ),
    preparationRef === null
      ? Promise.resolve(null)
      : readCloudflarePayload(
          configuration,
          bucket,
          {
            plan: {
              phase: "read-sealed",
              kind: "admission-plan",
              scopeKey,
              ref: preparationRef,
            },
          },
          use,
        ),
    anchorRef === null
      ? Promise.resolve(null)
      : readCloudflarePayload(
          configuration,
          bucket,
          {
            plan: {
              phase: "read-sealed",
              kind: "regeneration-request-anchor",
              scopeKey,
              ref: anchorRef,
            },
          },
          use,
        ),
  ]);

  if (
    initializationResult.result.kind !== "candidate-initialization" ||
    envelopeResult.result.kind !== "admission-candidate" ||
    intentResult.result.kind !== "canonical-intent" ||
    manifestResult.result.kind !== "selector-manifest" ||
    (preparationRef !== null && preparationResult?.result.kind !== "admission-plan") ||
    (anchorRef !== null && anchorResult?.result.kind !== "regeneration-request-anchor")
  )
    return undefined;

  const initialization = initializationResult.result.content;
  const candidateEnvelope = envelopeResult.result.content;
  const canonicalIntent = intentResult.result.content;
  const manifest = manifestResult.result.content;
  const preparationRead =
    preparationResult?.result.kind === "admission-plan" ? preparationResult.result : null;
  const preparation = preparationRead === null ? null : preparationRead.content;
  const anchor =
    anchorResult?.result.kind === "regeneration-request-anchor"
      ? anchorResult.result.content
      : null;

  let identity: ReturnType<typeof staticAuthorityPolicy.deriveCandidateIdentity>;

  try {
    identity = staticAuthorityPolicy.deriveCandidateIdentity(initialization.basis);
  } catch {
    return undefined;
  }

  if (
    !samePayloadRef(initializationResult.result.ref, initializationRef) ||
    !samePayloadRef(envelopeResult.result.ref, envelopeRef) ||
    !samePayloadRef(intentResult.result.ref, candidate.row.canonicalIntent) ||
    !samePayloadRef(manifestResult.result.ref, candidate.row.selectorManifest) ||
    !samePayloadRef(candidate.row.initialization, initializationRef) ||
    !sameKeyAddress(initialization.basis.key, key) ||
    initialization.basis.scopeKey !== scopeKey ||
    initialization.basis.publicationRevision !== key.revision ||
    initialization.identity.candidateId !== identity.candidateId ||
    initialization.identity.operationId !== identity.operationId ||
    initialization.identity.initialAttemptId !== identity.initialAttemptId ||
    candidateEnvelope.candidateId !== identity.candidateId ||
    candidateEnvelope.operationId !== identity.operationId ||
    candidateEnvelope.initialAttemptId !== identity.initialAttemptId ||
    candidateEnvelope.candidateSequence !== identity.candidateSequence ||
    candidateEnvelope.candidateCreateTransitionId !== identity.candidateCreateTransitionId ||
    candidateEnvelope.candidateCreateCommitAttemptId !== identity.candidateCreateCommitAttemptId ||
    candidateEnvelope.admissionAttemptSequence !== identity.admissionAttemptSequence ||
    candidateEnvelope.admissionTransitionId !== identity.admissionTransitionId ||
    candidateEnvelope.admissionCommitAttemptId !== identity.admissionCommitAttemptId ||
    !samePayloadRef(candidateEnvelope.initialization, initializationRef) ||
    !samePayloadRef(candidateEnvelope.canonicalIntent, candidate.row.canonicalIntent) ||
    !samePayloadRef(candidateEnvelope.selectorManifest, candidate.row.selectorManifest) ||
    !sameKeyAddress(candidateEnvelope.key, key) ||
    !samePayloadRef(candidateEnvelope.key.keyBytes, key.keyBytes) ||
    !samePayloadRef(initialization.canonicalIntent, candidate.row.canonicalIntent) ||
    !samePayloadRef(initialization.selectorManifest, candidate.row.selectorManifest) ||
    !samePayloadRef(canonicalIntent.selectorManifest, candidate.row.selectorManifest) ||
    !samePayloadRef(canonicalIntent.idempotencyKey, key.keyBytes) ||
    canonicalIntent.idempotencyKey.digest !== key.keyDigest ||
    canonicalIntent.publicationRevision !== key.revision ||
    manifest.count !== manifest.entries.length ||
    (anchorRef === null) !== (initialization.request.kind === "regeneration" ? false : true) ||
    (anchorRef === null &&
      (initialization.request.kind !== "invalidation" ||
        candidateEnvelope.regenerationRequestAnchor !== null)) ||
    (anchorRef !== null &&
      (!anchor ||
        initialization.request.kind !== "regeneration" ||
        !samePayloadRef(anchorRef, candidate.row.regenerationRequestAnchor) ||
        anchor.operationId !== identity.operationId ||
        initialization.request.anchor.operationId !== anchor.operationId ||
        initialization.request.anchor.fixedDeadline.epochMs !== anchor.fixedDeadline.epochMs ||
        initialization.request.anchor.fixedDeadline.observationId !==
          anchor.fixedDeadline.observationId ||
        !(await sameAuthorityValue(initialization.request.anchor, anchor)) ||
        !samePayloadRef(candidateEnvelope.regenerationRequestAnchor, anchorRef))) ||
    (preparationRef !== null &&
      (!preparation || !preparationRead || !samePayloadRef(preparationRead.ref, preparationRef)))
  )
    return undefined;

  let manifestDigest: string;

  try {
    manifestDigest = await staticAuthorityPayloadCodec.digestValue({
      selectorSetId: manifest.selectorSetId,
      entries: manifest.entries,
      count: manifest.count,
    });
  } catch {
    return undefined;
  }

  if (manifestDigest !== manifest.canonicalDigest) return undefined;

  if (mutation.kind === "create-admission-candidate") {
    const currentFence = scopeFence(sql, scopeKey);
    const create = mutation;

    if (
      initialization.replacement.kind === "selected-reservation" ||
      create.replacement.kind === "selected-reservation"
    )
      return undefined;

    if (
      currentFence === undefined ||
      currentFence !== create.expectedFence ||
      create.candidate.rowVersion !== 1 ||
      create.candidate.fence !== create.expectedFence + 1 ||
      create.candidate.state !== "prepared" ||
      create.candidate.expiry !== null
    )
      return undefined;

    let previousCreateExclusion: CommitExclusionReceipt | null = null;

    if (create.physicalAttempt.physicalSequence === 1) {
      if (create.supersedesCreateCommitAttemptId !== null) return undefined;
    } else {
      const expectedPrevious = staticAuthorityPolicy.deriveCandidateCreateAttemptIdentity(
        initialization.basis,
        create.physicalAttempt.physicalSequence - 1,
      );

      if (create.supersedesCreateCommitAttemptId !== expectedPrevious.commitAttemptId)
        return undefined;

      const previousMarkerValue = readAuthorityRow(
        sql,
        scopeKey,
        "commit-attempt",
        sortKey("commit-attempt", expectedPrevious.commitAttemptId),
      );

      if (
        !previousMarkerValue ||
        !staticAuthorityPayloadCodec.isCommitAttemptRow(previousMarkerValue) ||
        previousMarkerValue.status !== "excluded" ||
        !previousMarkerValue.negativeReceipt
      )
        return undefined;

      const previousMarker = previousMarkerValue;
      const previousExclusion = previousMarkerValue.negativeReceipt;
      const previousPlanResult = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "authority-commit-plan",
            scopeKey,
            ref: previousMarker.plan,
          },
        },
        use,
      );
      const previousPlan =
        previousPlanResult.result.kind === "authority-commit-plan"
          ? previousPlanResult.result.content
          : undefined;

      if (
        !previousPlan ||
        previousPlan.kind !== "transition" ||
        previousPlan.plan.kind !== "create-admission-candidate" ||
        previousPlan.commitAttemptId !== expectedPrevious.commitAttemptId ||
        previousPlan.plan.candidate.candidateId !== create.candidate.candidateId ||
        previousPlan.plan.physicalAttempt.physicalSequence !==
          create.physicalAttempt.physicalSequence - 1 ||
        !staticAuthorityPolicy.validateCommitExclusionReceipt(
          previousPlan,
          previousMarker.plan,
          previousMarker.exactPlanDigest,
          previousExclusion,
        )
      )
        return undefined;

      previousCreateExclusion = previousExclusion;
    }

    let rebuiltCreate: Awaited<ReturnType<typeof staticAuthorityPolicy.prepareCandidateCreation>>;

    try {
      rebuiltCreate = await staticAuthorityPolicy.prepareCandidateCreation({
        basis: initialization.basis,
        canonicalIntent,
        canonicalIntentRef: candidate.row.canonicalIntent,
        selectorManifest: candidate.row.selectorManifest,
        replacement: initialization.replacement,
        priorInitializationClosure: initialization.priorInitializationClosure,
        expectedFence: create.expectedFence,
        revisionAuthorityVersion: create.revisionAuthorityVersion,
        requestAnchor: anchor,
        physicalSequence: create.physicalAttempt.physicalSequence,
        previousCreateExclusion,
        initialAlarmWake: create.initialAlarmWake,
      });
    } catch {
      return undefined;
    }

    if (
      rebuiltCreate.kind !== "ready" ||
      !samePayloadRef(rebuiltCreate.prepared.initialization.ref, create.initialization) ||
      !samePayloadRef(rebuiltCreate.prepared.envelope.ref, create.candidate.envelope) ||
      !(await sameAuthorityValue(rebuiltCreate.prepared.plan, create))
    )
      return undefined;
  }

  if (mutation.kind === "advance-admission-candidate") {
    if (
      mutation.mutation.phase !== "alarm-confirmed" ||
      !persisted ||
      scopeFence(sql, scopeKey) !== mutation.expectedFence
    )
      return undefined;

    let mutationIdentity: ReturnType<typeof staticAuthorityPolicy.deriveCandidateMutationIdentity>;

    try {
      mutationIdentity = staticAuthorityPolicy.deriveCandidateMutationIdentity({
        scopeKey,
        publicationRevision: key.revision,
        candidateId,
        expectedCandidateVersion: mutation.expectedCandidateVersion,
        mutationSequence: mutation.mutationSequence,
      });
    } catch {
      return undefined;
    }

    const rebuilt = staticAuthorityPolicy.makeAdvanceAdmissionCandidatePlan({
      candidate: persisted.row,
      mutationIdentity,
      mutation: mutation.mutation,
      anchor: anchorRef === null ? null : { ref: anchorRef, content: anchor! },
      currentScopeFence: mutation.expectedFence,
    });

    if (!rebuilt || !(await sameAuthorityValue(rebuilt, mutation))) return undefined;
  }

  if (mutation.kind === "link-admission-preparation") {
    if (!persisted || !preparation || scopeFence(sql, scopeKey) !== mutation.expectedFence)
      return undefined;

    let mutationIdentity: ReturnType<typeof staticAuthorityPolicy.deriveCandidateMutationIdentity>;

    try {
      mutationIdentity = staticAuthorityPolicy.deriveCandidateMutationIdentity({
        scopeKey,
        publicationRevision: key.revision,
        candidateId,
        expectedCandidateVersion: mutation.expectedCandidateVersion,
        mutationSequence: mutation.mutationSequence,
      });
    } catch {
      return undefined;
    }

    const currentRevisionValue = readAuthorityRow(
      sql,
      scopeKey,
      "publication-revision",
      sortKey("publication-revision"),
    );

    if (
      !currentRevisionValue ||
      !("currentRevision" in currentRevisionValue) ||
      preparation.revisionAuthorityVersion !== currentRevisionValue.rowVersion
    )
      return undefined;

    const rebuilt = await staticAuthorityPolicy.prepareAdmissionPreparation(scopeKey, {
      candidate: persisted.row,
      mutationIdentity,
      expectedCarrier: mutation.expectedCarrier,
      currentScopeFence: mutation.expectedFence,
      revisionAuthorityVersion: preparation.revisionAuthorityVersion,
      expectedKeyEpoch: preparation.expectedKeyEpoch,
      expectedKeyRowVersion: preparation.expectedKeyRowVersion,
      requestAnchor: anchorRef === null ? null : { ref: anchorRef, content: anchor! },
      replacementOf: preparation.replacementOf,
      replacementLookupUntil: preparation.replacementLookupUntil,
      atomicWake: preparation.atomicWake,
    });

    if (
      rebuilt.kind !== "ready" ||
      !samePayloadRef(rebuilt.ref, mutation.preparation) ||
      !(await sameAuthorityValue(rebuilt.content, preparation)) ||
      !(await sameAuthorityValue(rebuilt.linkPlan, mutation))
    )
      return undefined;
  }

  if (mutation.kind === "expire-unaccepted-candidate") {
    if (
      !persisted ||
      !anchor ||
      mutation.expiry.outcome !== "timed-out-before-admission" ||
      mutation.expiry.observedAt.epochMs < mutation.expiry.fixedDeadline.epochMs ||
      mutation.expiry.fixedDeadline.epochMs !== anchor.fixedDeadline.epochMs ||
      mutation.expiry.fixedDeadline.observationId !== anchor.fixedDeadline.observationId ||
      mutation.expiry.operationId !== candidate.row.operationId ||
      !samePayloadRef(mutation.expiry.initialization, candidate.row.initialization) ||
      !samePayloadRef(mutation.expiry.requestAnchor, anchorRef)
    )
      return undefined;

    let priorRetirement: CandidateMutationReceipt | null = null;
    let linkedAdmission: LinkedAdmissionExpiryRead | null = null;

    if (mutation.expectedState === "excluded") {
      priorRetirement = mutation.priorRetirement;
      const prior = await readAppliedCandidateMutationPlan(
        sql,
        configuration,
        bucket,
        scopeKey,
        priorRetirement,
        use,
      );

      if (
        !prior ||
        prior.plan.kind !== "transition" ||
        prior.plan.plan.kind !== "retire-admission-candidate" ||
        priorRetirement.candidateId !== candidateId ||
        priorRetirement.candidateState !== "excluded" ||
        priorRetirement.candidateRowVersion !== candidate.row.rowVersion ||
        !sameCandidateMutationLocator(candidate.row.lastMutation, {
          mutationKind: priorRetirement.mutationKind,
          mutationSequence: priorRetirement.mutationSequence,
          priorCandidateVersion: priorRetirement.candidateRowVersion - 1,
          candidateRowVersion: priorRetirement.candidateRowVersion,
          transitionId: priorRetirement.transitionId,
          commitAttemptId: priorRetirement.commitAttemptId,
        })
      )
        return undefined;
    } else if (mutation.expectedState === "admission-plan-ready") {
      if (
        !mutation.admissionFence ||
        mutation.admissionFence.kind !== "admission-marker-absent" ||
        mutation.admissionFence.expectedAdmissionMarkerVersion !== null ||
        !samePayloadRef(
          mutation.admissionFence.admission.linkedPreparation,
          candidate.row.admissionPlan,
        )
      )
        return undefined;

      const admissionMarker = readAuthorityRow(
        sql,
        scopeKey,
        "commit-attempt",
        sortKey(
          "commit-attempt",
          mutation.admissionFence.admission.currentAdmissionCommitAttemptId,
        ),
      );

      if (admissionMarker === undefined || admissionMarker !== null) return undefined;
      const planInspection = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "inspect-commit-plan",
            scopeKey,
            commitAttemptId: mutation.admissionFence.admission.currentAdmissionCommitAttemptId,
          },
        },
        use,
      );

      if (planInspection.result.kind !== "absent") return undefined;
      linkedAdmission = {
        kind: "absent",
        identity: mutation.admissionFence.admission,
        planInspection: planInspection.result,
      };
    }

    let mutationIdentity: ReturnType<typeof staticAuthorityPolicy.deriveCandidateMutationIdentity>;

    try {
      mutationIdentity = staticAuthorityPolicy.deriveCandidateMutationIdentity({
        scopeKey,
        publicationRevision: key.revision,
        candidateId,
        expectedCandidateVersion: mutation.expectedCandidateVersion,
        mutationSequence: mutation.mutationSequence,
      });
    } catch {
      return undefined;
    }

    const decision = staticAuthorityPolicy.planUnacceptedCandidateExpiry({
      candidate: candidate.row,
      currentScopeFence: mutation.expectedFence,
      initialization,
      anchor,
      expiry: mutation.expiry,
      mutation: mutationIdentity,
      linkedAdmission,
      priorRetirement,
    });

    if (decision.kind !== "expire" || !(await sameAuthorityValue(decision.plan, mutation)))
      return undefined;
  }

  if (mutation.kind === "retire-admission-candidate") {
    if (
      !persisted ||
      candidate.row.state !== "admission-plan-ready" ||
      !candidate.row.admissionPlan ||
      !samePayloadRef(candidate.row.admissionPlan, mutation.expectedPreparation) ||
      candidate.row.admissionCommitAttemptId !== mutation.expectedAdmissionCommitAttemptId ||
      !sameCandidateMutationLocator(candidate.row.lastMutation, mutation.expectedLastMutation) ||
      mutation.admissionIdentity.candidateId !== candidateId ||
      !samePayloadRef(mutation.admissionIdentity.linkedPreparation, candidate.row.admissionPlan) ||
      mutation.admissionIdentity.assignedAdmissionTransitionId !==
        candidate.row.admissionTransitionId ||
      mutation.admissionIdentity.assignedAdmissionCommitAttemptId !==
        initialization.identity.admissionCommitAttemptId ||
      mutation.admissionIdentity.currentAdmissionCommitAttemptId !==
        mutation.excludedAttempt.commitAttemptId ||
      mutation.admissionIdentity.historySequence !==
        mutation.admissionIdentity.excludedHistory.length + 1
    )
      return undefined;

    const excluded = await readExcludedCommitPlan(
      sql,
      configuration,
      bucket,
      scopeKey,
      mutation.excludedAttempt.commitAttemptId,
      use,
    );

    if (
      !excluded ||
      !(await sameAuthorityValue(excluded.receipt, mutation.excludedAttempt)) ||
      excluded.plan.kind !== "admission" ||
      excluded.plan.plan.candidateId !== candidateId ||
      excluded.plan.plan.operationId !== candidate.row.operationId ||
      excluded.plan.plan.initialAttemptId !== candidate.row.initialAttemptId ||
      excluded.plan.plan.transitionId !== candidate.row.admissionTransitionId ||
      !samePayloadRef(excluded.plan.plan.admissionPreparation, candidate.row.admissionPlan) ||
      excluded.plan.plan.candidateEffect.expectedCandidateVersion !== candidate.row.rowVersion ||
      !sameCandidateMutationLocator(
        excluded.plan.plan.candidateEffect.expectedLastMutation,
        candidate.row.lastMutation,
      )
    )
      return undefined;

    if (mutation.admissionIdentity.historySequence === 1) {
      if (
        mutation.admissionIdentity.currentAdmissionCommitAttemptId !==
          mutation.admissionIdentity.assignedAdmissionCommitAttemptId ||
        excluded.plan.plan.supersedesCommitAttemptId !== null
      )
        return undefined;
    } else {
      if (!preparation) return undefined;
      const retry = await readVerifiedAdmissionRetrySequence(
        sql,
        configuration,
        bucket,
        scopeKey,
        candidate.row,
        initialization,
        preparation,
        excluded.plan,
        use,
      );

      if (
        !retry ||
        retry.sequence !== mutation.admissionIdentity.historySequence ||
        !(await sameAuthorityValue(retry.exclusions, mutation.admissionIdentity.excludedHistory)) ||
        excluded.plan.commitAttemptId !==
          staticAuthorityPolicy.deriveAdmissionRetryCommitAttemptId({
            scopeKey,
            publicationRevision: key.revision,
            candidateId,
            logicalTransitionId: mutation.admissionIdentity.assignedAdmissionTransitionId,
            expectedCandidateVersion: candidate.row.rowVersion,
            mutationSequence: retry.sequence,
          })
      )
        return undefined;
    }

    if (mutation.expiry !== null) {
      if (
        !anchor ||
        mutation.expiry.observedAt.epochMs < mutation.expiry.fixedDeadline.epochMs ||
        mutation.expiry.fixedDeadline.epochMs !== anchor.fixedDeadline.epochMs ||
        mutation.expiry.fixedDeadline.observationId !== anchor.fixedDeadline.observationId
      )
        return undefined;

      let mutationIdentity: ReturnType<
        typeof staticAuthorityPolicy.deriveCandidateMutationIdentity
      >;

      try {
        mutationIdentity = staticAuthorityPolicy.deriveCandidateMutationIdentity({
          scopeKey,
          publicationRevision: key.revision,
          candidateId,
          expectedCandidateVersion: mutation.expectedCandidateVersion,
          mutationSequence: mutation.mutationSequence,
        });
      } catch {
        return undefined;
      }

      const decision = staticAuthorityPolicy.planUnacceptedCandidateExpiry({
        candidate: candidate.row,
        currentScopeFence: mutation.expectedFence,
        initialization,
        anchor,
        expiry: mutation.expiry,
        mutation: mutationIdentity,
        linkedAdmission: {
          kind: "excluded",
          identity: mutation.admissionIdentity,
          receipt: mutation.excludedAttempt,
          plan: excluded.plan as Extract<AuthorityCommitPlan, { readonly kind: "admission" }>,
        },
        priorRetirement: null,
      });

      if (
        decision.kind !== "retire-linked-exclusion" ||
        !(await sameAuthorityValue(decision.plan, mutation))
      )
        return undefined;
    }
  }

  if (mutation.kind === "retire-admission-candidate-wake") {
    if (
      !persisted ||
      candidate.row.state !== "excluded" ||
      candidate.row.wakeRetired ||
      candidate.row.initialAlarmWake === null ||
      !sameWakeMembership(candidate.row.initialAlarmWake, mutation.wake) ||
      candidate.row.rowVersion !== mutation.expectedCandidateVersion ||
      candidate.row.lastMutation.mutationSequence + 1 !== mutation.mutationSequence
    )
      return undefined;
  }

  if (
    !creating &&
    (!persisted ||
      candidate.row.candidateId !== candidateId ||
      candidate.row.candidateSequence !== identity.candidateSequence ||
      candidate.row.operationId !== identity.operationId ||
      candidate.row.initialAttemptId !== identity.initialAttemptId ||
      candidate.row.admissionTransitionId !== identity.admissionTransitionId ||
      !samePayloadRef(candidate.row.envelope, envelopeRef) ||
      currentCandidate === undefined ||
      currentCandidate === null ||
      currentCandidate.candidateId !== candidateId ||
      currentCandidate.row.rowVersion !== candidate.row.rowVersion)
  )
    return undefined;

  if (currentCandidate === undefined) return undefined;
  let initialWakeEnvelopeId: string | null = null;

  if (candidate.row.initialAlarmWake !== null) {
    const resolved = await resolveCloudflareWakeMemberships(
      configuration,
      bucket,
      [candidate.row.initialAlarmWake],
      use,
    );

    if (!resolved || resolved.length !== 1) return undefined;
    initialWakeEnvelopeId = resolved[0]!.envelopeId;
  }

  return {
    candidate,
    currentCandidate,
    initialization,
    candidateEnvelope,
    canonicalIntent,
    manifest,
    preparation,
    anchor,
    initialWakeEnvelopeId,
  };
}

function exactAuthorityRowKey(
  query: AuthorityQuery,
): { readonly rowKind: string; readonly rowKey: string } | null {
  switch (query.kind) {
    case "selected-pending":
      return {
        rowKind: "selected-pending",
        rowKey: sortKey(
          "selected-pending",
          staticAuthorityPolicy.deriveSelectedPendingKey(query.address),
        ),
      };
    case "selected-pre-candidate-closure":
      return {
        rowKind: "selected-pre-candidate-closure",
        rowKey: sortKey("selected-pre-candidate-closure", query.proposalId),
      };
    case "scope-fence":
      return { rowKind: "scope-fence", rowKey: sortKey("scope-fence") };
    case "publication-revision":
      return { rowKind: "publication-revision", rowKey: sortKey("publication-revision") };
    case "superseded-revision":
      return {
        rowKind: "superseded-revision",
        rowKey: sortKey("superseded-revision", query.revision),
      };
    case "key":
      return {
        rowKind: "key",
        rowKey: sortKey("key", query.key.revision, query.key.keyDigest),
      };
    case "operation":
      return { rowKind: "operation", rowKey: sortKey("operation", query.operationId) };
    case "join-live":
      return null;
    case "regeneration-retry-state":
      return {
        rowKind: "regeneration-retry-state",
        rowKey: sortKey("regeneration-retry-state", query.operationId),
      };
    case "candidate-by-key":
    case "wake-memberships":
    case "pending-intents":
    case "active-intents":
    case "variant":
    case "selector":
    case "variant-pointers":
    case "wake-schedule":
      return null;
    case "initialization-closure":
      return {
        rowKind: "initialization-closure",
        rowKey: sortKey("initialization-closure", query.candidateId),
      };
    case "commit-attempt":
      return {
        rowKind: "commit-attempt",
        rowKey: sortKey("commit-attempt", query.commitAttemptId),
      };
    case "external-step":
      return { rowKind: "external-step", rowKey: sortKey("external-step", query.stepId) };
    case "variant-generation":
      return {
        rowKind: "variant-generation",
        rowKey: sortKey("variant-generation", query.variantId),
      };
    case "selector-materialization-progress":
      return {
        rowKind: "selector-progress",
        rowKey: sortKey("selector-progress", query.operationId, query.selectorSetId),
      };
    case "applied-selector-ranges":
      return null;
  }
}

function prefixAuthorityRowKey(
  query: AuthorityQuery,
  selectorDigest: string | null,
): { readonly rowKind: string; readonly rowKeyPrefix: string } | null {
  switch (query.kind) {
    case "candidate-by-key":
      return {
        rowKind: "candidate",
        rowKeyPrefix: sortKey("candidate", query.key.revision, query.key.keyDigest) + "#",
      };
    case "selector":
      return selectorDigest === null
        ? null
        : {
            rowKind: "selector-index",
            rowKeyPrefix: sortKey("selector-index", selectorDigest) + "#",
          };
    default:
      return null;
  }
}

type CloudflareDeferredInput = Omit<
  Parameters<typeof createFilesystemServerEntry>[0],
  "nativeRuntime" | "closureBindings" | "moduleCustody" | "runRequestSessionLifetime"
>;
type CloudflareStartupImports = {
  start<T>(
    role: "request-input" | "plans" | "hosting-runtime",
    invoke: () => Promise<T>,
  ): Promise<T>;
};
type CloudflareStaticProviderStartupImports = {
  start<T>(
    role: "static-plans" | "hosting-static-runtime" | "static-data-binding",
    invoke: () => Promise<T>,
  ): Promise<T>;
};
type CloudflareNativeEntryStartupImports = {
  start<T>(
    role:
      | "request-input"
      | "plans"
      | "hosting-runtime"
      | "entries-importer"
      | "route"
      | "static-plans"
      | "hosting-static-runtime"
      | "static-data-binding",
    invoke: () => Promise<T>,
  ): Promise<T>;
};
type CloudflarePerOwnerInput = {
  readonly input: CloudflareDeferredInput;
  readonly requestRuntime: {
    readonly createFilesystemServerEntry: typeof createFilesystemServerEntry;
    readonly filesystemServerEntryOwner: typeof filesystemServerEntryOwner;
  };
};
type CloudflareStaticProviderInput = {
  readonly input: FilesystemStaticProviderServerEntryFactoryInputV1;
  readonly hostingRuntime: {
    readonly createFilesystemStaticProviderServerEntry: typeof createFilesystemStaticProviderServerEntry;
    readonly filesystemStaticProviderServerEntryOwner: typeof filesystemStaticProviderServerEntryOwner;
    readonly captureFilesystemStaticProviderRevisionPolicy: typeof captureFilesystemStaticProviderRevisionPolicy;
  };
  readonly nativeOwner: CloudflareNativeOwnerModule;
};
type CloudflareProviderEntryInput = CloudflarePerOwnerInput | CloudflareStaticProviderInput;
type CloudflareProviderEntryOwnerV1<Entry extends object> = {
  readonly version: 1;
  readonly entry: Entry;
  readonly buildIdentity: string;
  beginClose(): void;
  drain(): Promise<void>;
};
type CloudflareStaticProviderInputFactoryModule = {
  readonly __hesperia_create_static_provider_entry_input_v1: (
    imports: CloudflareStaticProviderStartupImports,
  ) => Promise<CloudflareStaticProviderInput>;
};
type CloudflareNativeOwnerModule = {
  readonly createNativeModuleEntryBridge: (buildIdentity: string) => CloudflareNativeBridge;
};
type CloudflareNativeBridge = {
  readonly nativeRuntime: Runtime;
  readonly entryCapability: object;
  readonly moduleCustody: object;
  readonly runRequestSessionLifetime: Parameters<
    typeof createFilesystemServerEntry
  >[0]["runRequestSessionLifetime"];
  admitRequestScope(
    createScope: () => {
      run<Result>(store: object, operation: () => Result): Result;
      getStore(): object | undefined;
    },
  ): void;
  admitClosureBindings(value: unknown): void;
  failEntryBootstrap(reason: unknown): void;
  createEntry<Input, Entry extends object>(
    input: (imports: CloudflareNativeEntryStartupImports) => Promise<Input>,
    capability: object,
    construct: (
      input: Input,
      pair: ClosedClosureBindingsV1,
    ) => Promise<{
      readonly entry: Entry;
      readonly companion: CloudflareProviderEntryOwnerV1<Entry>;
    }>,
  ): Promise<Entry>;
  ownerForEntry<Entry extends object>(entry: Entry): CloudflareProviderEntryOwnerV1<Entry>;
};
/** @internal Fixed same-build generated constructor input; never an RPC value. */
export interface CloudflareGeneratedPerOwnerBootstrap {
  readonly buildIdentity: string;
  readonly closureBindings: unknown;
  readonly importNativeOwner: () => Promise<{
    readonly createNativeModuleEntryBridge: (buildIdentity: string) => CloudflareNativeBridge;
  }>;
  readonly importPerOwnerInput: () => Promise<{
    readonly __hesperia_create_per_owner_entry_input_v1: (
      imports: CloudflareStartupImports,
    ) => Promise<CloudflarePerOwnerInput>;
  }>;
  readonly configuration: Pick<
    Configuration,
    "schemaVersion" | "applicationId" | "publicationId" | "partitionId" | "resources"
  >;
  readonly invalidationPolicy: Readonly<{
    freshness?: "revoke" | "retain";
    invalidationFreshness?: FreshnessChoice;
    invalidationBudgets: ResolvedInvalidationBudgets;
    staleRetentionMs?: number;
  }>;
  readonly bucket: R2Bucket;
}
/** @internal Verified same-build STATIC-role owner and selected-row factory for the DO. */
interface CloudflareGeneratedStaticProviderBootstrap {
  readonly kind: "static-provider";
  readonly buildIdentity: string;
  readonly staticClosureBindings: unknown;
  readonly regenerationBuildObservation?: RegenerationBuildObservation;
  readonly importNativeOwner: () => Promise<CloudflareNativeOwnerModule>;
  readonly importStaticProviderInput: () => Promise<CloudflareStaticProviderInputFactoryModule>;
  readonly configuration: CloudflareGeneratedPerOwnerBootstrap["configuration"];
  readonly invalidationPolicy: CloudflareGeneratedPerOwnerBootstrap["invalidationPolicy"];
  readonly bucket: R2Bucket;
}
type CloudflareGeneratedBootstrap =
  | CloudflareGeneratedPerOwnerBootstrap
  | CloudflareGeneratedStaticProviderBootstrap;
type CloudflareProviderEntryInputFactory = (
  imports: CloudflareNativeEntryStartupImports,
) => Promise<CloudflareProviderEntryInput>;
type CloudflareProviderEntryConstructor = (
  input: CloudflareProviderEntryInput,
  pair: ClosedClosureBindingsV1,
) => Promise<{
  readonly entry: object;
  readonly companion: CloudflareProviderEntryOwnerV1<object>;
}>;

type CloudflareStableReadConfiguration = CloudflareGeneratedBootstrap["configuration"];

function sameCloudflareStableConfiguration(
  left: CloudflareStableReadConfiguration,
  right: CloudflareStableReadConfiguration,
): boolean {
  const leftResources = left.resources;
  const rightResources = right.resources;

  return (
    left.schemaVersion === right.schemaVersion &&
    left.applicationId === right.applicationId &&
    left.publicationId === right.publicationId &&
    left.partitionId === right.partitionId &&
    leftResources.provider === "cloudflare" &&
    rightResources.provider === "cloudflare" &&
    leftResources.accountId === rightResources.accountId &&
    leftResources.workerName === rightResources.workerName &&
    leftResources.durableObjectClassName === rightResources.durableObjectClassName &&
    leftResources.durableObjectNamespaceId === rightResources.durableObjectNamespaceId &&
    leftResources.r2BucketName === rightResources.r2BucketName
  );
}

type CloudflareDeploymentObservation = NonNullable<
  Extract<AuthorityReadResult, { readonly kind: "page" }>["page"]["cloudflareDeploymentObservation"]
>;
const cloudflareObservedDrivers = new WeakMap<Driver, CloudflareDeploymentObservation>();

type CloudflareStartupPolicyCandidate = {
  readonly entry: object;
  readonly companion: object;
  readonly runtime: Runtime;
  readonly binding: Parameters<Runtime["beginProviderJobExecution"]>[1];
  readonly configuration: Configuration;
  readonly observation: CloudflareDeploymentObservation;
  readonly bytes: Uint8Array;
  readonly digest: string;
};
const cloudflareStartupPolicyCandidates = new WeakMap<Driver, CloudflareStartupPolicyCandidate>();
const cloudflareLocalDriverFactories = new WeakMap<
  StaticAuthorityDurableObject,
  (
    configuration: Configuration,
    bucket: R2Bucket,
    artifactCache: Pick<ArtifactCache, "purgeTargets">,
  ) => Driver
>();
const cloudflareObservedExecutions = new WeakMap<
  object,
  {
    readonly authority: StaticAuthorityDurableObject;
    readonly configuration: Configuration;
    readonly observation: CloudflareDeploymentObservation;
  }
>();
const cloudflarePerOwnerActivationReady: boolean = false;
const MAX_STATIC_GENERATION_ADMISSION_RESPONSE_BYTES = 65_536;
const nativeReflectApply = Reflect.apply;
const nativeScopeRun = AsyncLocalStorage.prototype.run;
const nativeScopeGetStore = AsyncLocalStorage.prototype.getStore;

interface CloudflareLocalAlarmStartup {
  readonly bridge: CloudflareNativeBridge;
  readonly companion: CloudflareProviderEntryOwnerV1<object>;
  readonly localOwner: object;
  readonly startupOriginals: readonly Promise<unknown>[];
  readonly observation: CloudflareDeploymentObservation;
  readonly entry: object;
  readonly binding: Parameters<Runtime["beginProviderJobExecution"]>[1];
  readonly receiver: ConfiguredProviderJobReceiver;
  readonly regenerationBuildObservation?: RegenerationBuildObservation;
  readonly staticProjectPolicy?: StaticProjectPolicyCapture;
  readonly staticRevisionPolicy?: Awaited<
    ReturnType<typeof captureFilesystemStaticProviderRevisionPolicy>
  >;
  readonly invalidationPolicy?: Parameters<
    ConfiguredProviderJobReceiver["startCloudflareInvalidationCandidate"]
  >[3];
  readonly freshness?: "revoke" | "retain";
  readonly staleRetentionMs?: number;
}

/** SQLite-backed authority rows for one fixed Durable Object scope. */
export class StaticAuthorityDurableObject extends DurableObject<unknown> {
  readonly #preparedDispatches = new WeakMap<object, LocalPreparedDispatchRecord>();

  readonly #generatedBootstrap: CloudflareGeneratedBootstrap | undefined;
  readonly #stableReadConfiguration: CloudflareStableReadConfiguration | undefined;
  readonly #bootstrapEnvironment: unknown;

  async #startConfiguredStartup(): Promise<CloudflareLocalAlarmStartup> {
    const generated = this.#generatedBootstrap;

    if (!cloudflarePerOwnerActivationReady || !generated)
      throw new TypeError(
        "Cloudflare per-owner startup is held until verified factory and Runtime failure custody are joined",
      );

    const originals: Promise<unknown>[] = [];
    let bridge: CloudflareNativeBridge | undefined;
    let bridgeRecordedAdmissionFailure = false;
    let entryConstructionInvoked = false;
    let awaitedOriginal: Promise<unknown> | undefined;
    let inputOriginal: Promise<unknown> | undefined;
    let constructOriginal: Promise<unknown> | undefined;
    let constructionOriginal: Promise<unknown> | undefined;
    let bodyCancelThrew = false;
    let bodyCancelFailure: unknown;

    try {
      const loopbacks: unknown = this.ctx.exports;

      if (loopbacks === null || (typeof loopbacks !== "object" && typeof loopbacks !== "function"))
        throw new TypeError("Cloudflare alarm requires its current Worker exports");

      const cache = (loopbacks as { readonly ArtifactCache?: unknown }).ArtifactCache;

      if (
        cache === null ||
        (typeof cache !== "object" && typeof cache !== "function") ||
        typeof (cache as { readonly purgeTargets?: unknown }).purgeTargets !== "function"
      )
        throw new TypeError("Cloudflare alarm requires its current ArtifactCache loopback");

      const artifactCache = cache as Pick<ArtifactCache, "purgeTargets">;
      const stable = generated.configuration;
      const policy = captureCloudflareGeneratedInvalidationPolicy(generated.invalidationPolicy);
      const env = this.#bootstrapEnvironment;

      if (
        !Object.isFrozen(stable) ||
        !Object.isFrozen(stable.resources) ||
        stable.resources.provider !== "cloudflare" ||
        !isRecord(env) ||
        !nonempty(env.CLOUDFLARE_DEPLOYMENT_READ_TOKEN) ||
        !isRecord(env.CF_VERSION_METADATA) ||
        !nonempty(env.CF_VERSION_METADATA.id)
      )
        throw new TypeError("Cloudflare deployment observation bindings are incomplete");

      const regenerationBuildObservation =
        "staticClosureBindings" in generated
          ? snapshotRegenerationBuildObservation(generated.regenerationBuildObservation)
          : undefined;
      const staticProjectPolicy =
        regenerationBuildObservation === undefined
          ? undefined
          : captureStaticProjectPolicy(
              policy,
              regenerationBuildObservation,
              "HESPERIA_STATIC_POLICY_OVERRIDES" in env
                ? { kind: "present", value: env.HESPERIA_STATIC_POLICY_OVERRIDES }
                : { kind: "absent" },
            );
      const observedVersionId = env.CF_VERSION_METADATA.id;

      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(observedVersionId)
      )
        throw new TypeError("Cloudflare Worker version identity is invalid");

      const observedVersionKey = observedVersionId.toLowerCase();
      const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(stable);
      const fenceBefore = scopeFence(this.ctx.storage.sql, scopeKey);
      const revisionBefore = readAuthorityRow(
        this.ctx.storage.sql,
        scopeKey,
        "publication-revision",
        sortKey("publication-revision"),
      );

      if (
        fenceBefore === undefined ||
        revisionBefore === undefined ||
        (revisionBefore !== null && !("currentRevision" in revisionBefore))
      )
        throw new TypeError("Cloudflare deployment authority snapshot is unavailable");

      const endpoint =
        "https://api.cloudflare.com/client/v4/accounts/" +
        encodeURIComponent(stable.resources.accountId) +
        "/workers/scripts/" +
        encodeURIComponent(stable.resources.workerName) +
        "/deployments";
      const responseOriginal = fetch(endpoint, {
        method: "GET",
        headers: { Authorization: "Bearer " + env.CLOUDFLARE_DEPLOYMENT_READ_TOKEN },
      });

      originals.push(responseOriginal);
      awaitedOriginal = responseOriginal;
      const response = await responseOriginal;

      awaitedOriginal = undefined;
      const bodyOriginal = response.text();

      originals.push(bodyOriginal);
      awaitedOriginal = bodyOriginal;
      let body: string;

      try {
        body = await bodyOriginal;
      } catch (reason) {
        if (response.body !== null) {
          try {
            const cancelOriginal = response.body.cancel();

            originals.push(cancelOriginal);

            try {
              await cancelOriginal;
            } catch {}
          } catch (failure) {
            bodyCancelThrew = true;
            bodyCancelFailure = failure;
          }
        }

        throw reason;
      }

      awaitedOriginal = undefined;
      const decoded: unknown = JSON.parse(body);

      if (
        !response.ok ||
        !isRecord(decoded) ||
        decoded.success !== true ||
        !isRecord(decoded.result) ||
        !Array.isArray(decoded.result.deployments) ||
        decoded.result.deployments.length === 0 ||
        !isRecord(decoded.result.deployments[0])
      )
        throw new TypeError("Cloudflare active deployment observation failed");

      const deployment = decoded.result.deployments[0];

      if (
        !nonempty(deployment.id) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(deployment.id) ||
        deployment.strategy !== "percentage" ||
        !Array.isArray(deployment.versions) ||
        deployment.versions.length === 0
      )
        throw new TypeError("Cloudflare active deployment is invalid");

      const versions: { versionId: string; percentage: number }[] = [];
      const seenVersions = new Set<string>();
      let totalPercentage = 0;

      for (const version of deployment.versions) {
        if (
          !isRecord(version) ||
          !nonempty(version.version_id) ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            version.version_id,
          ) ||
          typeof version.percentage !== "number" ||
          !Number.isFinite(version.percentage) ||
          version.percentage < 0.01 ||
          version.percentage > 100 ||
          seenVersions.has(version.version_id.toLowerCase())
        )
          throw new TypeError("Cloudflare active deployment has invalid version membership");

        seenVersions.add(version.version_id.toLowerCase());
        totalPercentage += version.percentage;
        versions.push({ versionId: version.version_id, percentage: version.percentage });
      }

      if (
        Math.abs(totalPercentage - 100) > Number.EPSILON * 100 * versions.length ||
        !seenVersions.has(observedVersionKey)
      )
        throw new TypeError("Cloudflare active deployment does not include this Worker version");

      const versionIds = versions.map((version) => version.versionId).sort();

      if (versions.length !== 1 || versions[0]?.percentage !== 100)
        throw new TypeError(
          "Cloudflare multi-version serving is held until request and build ownership are joined",
        );

      const fenceAfter = scopeFence(this.ctx.storage.sql, scopeKey);
      const revisionAfter = readAuthorityRow(
        this.ctx.storage.sql,
        scopeKey,
        "publication-revision",
        sortKey("publication-revision"),
      );

      if (
        fenceAfter !== fenceBefore ||
        revisionAfter === undefined ||
        !(await sameAuthorityValue(revisionBefore, revisionAfter))
      )
        throw new TypeError("Cloudflare authority changed during deployment observation");

      const configuration: Configuration = Object.freeze({
        ...stable,
        publicationRevision: deployment.id,
      });
      const observation: CloudflareDeploymentObservation = freezeTree({
        scopeKey,
        expectedFence: fenceBefore,
        previousRevision: revisionBefore,
        activatedIdentity: deployment.id,
        versionId: observedVersionId,
        versionIds,
        sourceEvidenceDigest: await staticAuthorityPayloadCodec.digestValue({
          domain: "hesperia-static-authority/cloudflare-deployment-observation",
          version: 1,
          accountId: stable.resources.accountId,
          workerName: stable.resources.workerName,
          deploymentId: deployment.id,
          versionId: observedVersionId,
          percentage: 100,
          versions,
          responseBodyDigest: await staticAuthorityPayloadCodec.digestValue(body),
        }),
      });
      const creatorImport = generated.importNativeOwner();

      originals.push(creatorImport);
      awaitedOriginal = creatorImport;
      const creator = await creatorImport;

      awaitedOriginal = undefined;
      bridge = creator.createNativeModuleEntryBridge(generated.buildIdentity);
      const admittedBridge = bridge;

      try {
        admittedBridge.admitRequestScope(() => {
          const scope = new AsyncLocalStorage<object>();

          return Object.freeze({
            run<Result>(store: object, operation: () => Result): Result {
              return nativeReflectApply(nativeScopeRun, scope, [store, operation]) as Result;
            },
            getStore(): object | undefined {
              return nativeReflectApply(nativeScopeGetStore, scope, []) as object | undefined;
            },
          });
        });
        admittedBridge.admitClosureBindings(
          "staticClosureBindings" in generated
            ? generated.staticClosureBindings
            : generated.closureBindings,
        );
      } catch (reason) {
        bridgeRecordedAdmissionFailure = true;
        throw reason;
      }

      let factoryInput: CloudflareProviderEntryInputFactory;
      let factoryConstructor: CloudflareProviderEntryConstructor;
      let staticHostingRuntime: CloudflareStaticProviderInput["hostingRuntime"] | undefined;

      if (!("staticClosureBindings" in generated)) {
        const factoryImport = generated.importPerOwnerInput();

        originals.push(factoryImport);
        awaitedOriginal = factoryImport;
        const factory = await factoryImport;

        awaitedOriginal = undefined;
        factoryInput = (startupImports) =>
          factory.__hesperia_create_per_owner_entry_input_v1(startupImports);
        factoryConstructor = (input, pair) => {
          if (!("requestRuntime" in input))
            throw new TypeError("The request factory returned no request entry runtime");

          const original = (async () => {
            const entry = input.requestRuntime.createFilesystemServerEntry({
              ...input.input,
              nativeRuntime: admittedBridge.nativeRuntime,
              moduleCustody: admittedBridge.moduleCustody,
              closureBindings: pair,
              runRequestSessionLifetime: admittedBridge.runRequestSessionLifetime,
            });

            return { entry, companion: input.requestRuntime.filesystemServerEntryOwner(entry) };
          })();

          constructOriginal = original;
          originals.push(original);
          return original;
        };
      } else {
        const factoryImport = generated.importStaticProviderInput();

        originals.push(factoryImport);
        awaitedOriginal = factoryImport;
        const factory = await factoryImport;

        awaitedOriginal = undefined;
        factoryInput = (startupImports) =>
          factory.__hesperia_create_static_provider_entry_input_v1(startupImports);
        factoryConstructor = (input, pair) => {
          if (!("hostingRuntime" in input) || !("nativeOwner" in input))
            throw new TypeError("The STATIC factory returned no checked Hosting or Native owner");

          if (
            input.nativeOwner.createNativeModuleEntryBridge !==
            creator.createNativeModuleEntryBridge
          )
            throw new TypeError("The STATIC factory differs from the admitted Native owner");

          const original = (async () => {
            const entry = await input.hostingRuntime.createFilesystemStaticProviderServerEntry({
              ...input.input,
              nativeRuntime: admittedBridge.nativeRuntime,
              moduleCustody: admittedBridge.moduleCustody,
              closureBindings: pair,
            });

            staticHostingRuntime = input.hostingRuntime;
            return {
              entry,
              companion: input.hostingRuntime.filesystemStaticProviderServerEntryOwner(entry),
            };
          })();

          constructOriginal = original;
          originals.push(original);
          return original;
        };
      }

      entryConstructionInvoked = true;
      const construction = admittedBridge.createEntry<CloudflareProviderEntryInput, object>(
        (startupImports) => {
          const original = factoryInput(startupImports);

          inputOriginal = original;
          originals.push(original);
          return original;
        },
        admittedBridge.entryCapability,
        (loaded, pair) => factoryConstructor(loaded, pair),
      );

      constructionOriginal = construction;
      originals.push(construction);
      awaitedOriginal = construction;
      const entry = await construction;

      awaitedOriginal = undefined;
      const companion = admittedBridge.ownerForEntry(entry);

      if (admittedBridge.nativeRuntime.ownerForEntry(entry) !== companion)
        throw new TypeError("The Cloudflare entry and Runtime do not share their exact companion");

      const bound = this.#installConfiguredProviderForEntry(
        admittedBridge.nativeRuntime,
        entry,
        admittedBridge.moduleCustody,
        generated.buildIdentity,
        configuration,
        generated.bucket,
        artifactCache,
        observation,
      );
      let staticRevisionPolicy:
        | Awaited<ReturnType<typeof captureFilesystemStaticProviderRevisionPolicy>>
        | undefined;

      if ("staticClosureBindings" in generated) {
        if (!staticHostingRuntime || !staticProjectPolicy)
          throw new TypeError("The STATIC startup has no owning policy producer");

        const original = staticHostingRuntime.captureFilesystemStaticProviderRevisionPolicy({
          entry,
          companion,
          nativeRuntime: admittedBridge.nativeRuntime,
          moduleCustody: admittedBridge.moduleCustody,
          configuration: bound.configuration,
          observation,
          project: staticProjectPolicy,
          invalidationBudgets: policy.invalidationBudgets,
        });

        originals.push(original);
        awaitedOriginal = original;
        staticRevisionPolicy = await original;
        awaitedOriginal = undefined;

        if (staticRevisionPolicy.kind === "captured")
          cloudflareStartupPolicyCandidates.set(bound.driver, {
            entry: bound.entry,
            companion,
            runtime: bound.runtime,
            binding: bound.binding,
            configuration: bound.configuration,
            observation,
            bytes: staticRevisionPolicy.bytes.slice(),
            digest: staticRevisionPolicy.digest,
          });
      }

      const authority = new StaticDurableAuthorityPort(
        bound.runtime,
        bound.entry,
        bound.configuration,
      );
      const receiver = new ConfiguredProviderJobReceiver(
        bound.runtime,
        authority,
        bound.configuration,
        staticRevisionPolicy === undefined
          ? undefined
          : { entry: bound.entry, binding: bound.binding, candidate: staticRevisionPolicy },
      );
      const projectChoice = Object.hasOwn(policy, "freshness") ? policy.freshness : undefined;
      const projectWindow = Object.hasOwn(policy, "staleRetentionMs")
        ? policy.staleRetentionMs
        : undefined;
      const resolvedFreshness = Object.hasOwn(policy, "invalidationFreshness")
        ? policy.invalidationFreshness
        : undefined;
      const invalidationPolicy =
        resolvedFreshness?.mode === "revoke"
          ? Object.freeze({
              configuration: bound.configuration,
              freshness: resolvedFreshness,
              requiredPurge: "required" as const,
              invalidationBudgets: policy.invalidationBudgets,
            })
          : undefined;

      return Object.freeze({
        bridge: admittedBridge,
        companion,
        localOwner: bound,
        startupOriginals: Object.freeze([...originals]),
        observation,
        entry: bound.entry,
        binding: bound.binding,
        receiver,
        ...(regenerationBuildObservation !== undefined && staticProjectPolicy !== undefined
          ? {
              regenerationBuildObservation,
              staticProjectPolicy,
              staticRevisionPolicy,
            }
          : {}),
        ...(invalidationPolicy === undefined ? {} : { invalidationPolicy }),
        ...(projectChoice === undefined ? {} : { freshness: projectChoice }),
        ...(projectWindow === undefined ? {} : { staleRetentionMs: projectWindow }),
      });
    } catch (reason) {
      const failures: unknown[] = [reason];

      if (bodyCancelThrew) failures.push(bodyCancelFailure);
      let drain: Promise<void> | undefined;

      if (bridge) {
        if (!entryConstructionInvoked && !bridgeRecordedAdmissionFailure) {
          try {
            bridge.failEntryBootstrap(reason);
          } catch (failure) {
            failures.push(failure);
          }
        }

        try {
          bridge.nativeRuntime.beginClose();
        } catch (failure) {
          failures.push(failure);
        }

        try {
          drain = bridge.nativeRuntime.drain();
        } catch (failure) {
          failures.push(failure);
        }
      }

      try {
        const settled = await Promise.allSettled(originals);

        for (let index = 0; index < settled.length; index++) {
          const outcome = settled[index]!;
          const original = originals[index];
          const propagatedConstructionFailure =
            awaitedOriginal === constructionOriginal &&
            (original === inputOriginal || original === constructOriginal) &&
            Object.is(outcome.status === "rejected" ? outcome.reason : undefined, reason);

          if (
            outcome.status === "rejected" &&
            original !== awaitedOriginal &&
            !propagatedConstructionFailure
          )
            failures.push(outcome.reason);
        }
      } catch (failure) {
        failures.push(failure);
      }

      if (drain) {
        try {
          await drain;
        } catch (failure) {
          failures.push(failure);
        }
      }

      if (failures.length === 1) throw reason;
      throw new AggregateError(failures, "Cloudflare per-owner startup and cleanup failed");
    }
  }

  async alarm(): Promise<void> {
    const startup = await this.#startConfiguredStartup();
    const failures: unknown[] = [];

    try {
      const started = startup.receiver.startCloudflareAlarm(startup.entry, startup.binding);

      if (started.kind === "producer-threw") {
        try {
          await started.executionRetired;
        } catch (retirementFailure) {
          throw new AggregateError(
            [started.cause, retirementFailure],
            "Cloudflare alarm producer and execution retirement failed",
          );
        }

        throw started.cause;
      }

      const outcomes = await Promise.allSettled([
        started.operation.result,
        started.operation.settled,
        started.operation.retired,
        started.executionRetired,
      ] as const);
      const rejected = outcomes
        .filter((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected")
        .map((outcome) => outcome.reason);

      if (rejected.length === 1) throw rejected[0];

      if (rejected.length > 1)
        throw new AggregateError(rejected, "Cloudflare alarm work did not retire");

      const result = outcomes[0];
      const settlement = outcomes[1];

      if (result.status !== "fulfilled" || settlement.status !== "fulfilled")
        throw new TypeError("Cloudflare alarm originals did not settle");

      if (result.value.kind === "retry-alarm")
        throw new Error("Cloudflare alarm remains " + result.value.reason);

      if (
        result.value.kind !== "alarm-rearmed" ||
        settlement.value.kind !== "alarm-settled" ||
        settlement.value.result.kind !== "alarm-rearmed" ||
        result.value.scheduleVersion !== settlement.value.result.scheduleVersion
      )
        throw new TypeError("Cloudflare alarm result and settlement do not match");
    } catch (failure) {
      failures.push(failure);
    }

    try {
      startup.bridge.nativeRuntime.beginClose();
    } catch (failure) {
      failures.push(failure);
    }

    try {
      await startup.bridge.nativeRuntime.drain();
    } catch (failure) {
      failures.push(failure);
    }

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Cloudflare alarm and owner retirement failed");
  }

  #installConfiguredProviderForEntry(
    runtime: Runtime,
    entry: object,
    moduleCustody: object,
    expectedBuildIdentity: string,
    configuration: Configuration,
    bucket: R2Bucket,
    artifactCache: Pick<ArtifactCache, "purgeTargets">,
    observation: CloudflareDeploymentObservation,
  ) {
    if (
      !expectedBuildIdentity ||
      runtime.buildIdentity !== expectedBuildIdentity ||
      configuration.resources.provider !== "cloudflare" ||
      !Object.isFrozen(configuration) ||
      !Object.isFrozen(configuration.resources)
    )
      throw new TypeError("Cloudflare startup requires its fixed build and configuration");

    const owner = runtime.ownerForEntry(entry);
    const driver = createCloudflareConfiguredProviderDriver(
      this,
      configuration,
      bucket,
      artifactCache,
    );

    cloudflareObservedDrivers.set(driver, observation);
    const { installation, binding } = bindCloudflareConfiguredProvider(
      runtime,
      entry,
      moduleCustody,
      configuration,
      driver,
    );

    return Object.freeze({ runtime, entry, owner, configuration, driver, installation, binding });
  }

  constructor(
    ctx: DurableObjectState,
    env: unknown,
    generatedBootstrap?: CloudflareGeneratedBootstrap,
    stableReadConfiguration?: CloudflareStableReadConfiguration,
  ) {
    super(ctx, env);

    if (
      stableReadConfiguration !== undefined &&
      (!Object.isFrozen(stableReadConfiguration) ||
        !Object.isFrozen(stableReadConfiguration.resources) ||
        stableReadConfiguration.schemaVersion !== 1 ||
        !nonempty(stableReadConfiguration.applicationId) ||
        !nonempty(stableReadConfiguration.publicationId) ||
        !nonempty(stableReadConfiguration.partitionId) ||
        stableReadConfiguration.resources.provider !== "cloudflare" ||
        !nonempty(stableReadConfiguration.resources.accountId) ||
        !nonempty(stableReadConfiguration.resources.workerName) ||
        !nonempty(stableReadConfiguration.resources.durableObjectClassName) ||
        !nonempty(stableReadConfiguration.resources.durableObjectNamespaceId) ||
        !nonempty(stableReadConfiguration.resources.r2BucketName) ||
        (generatedBootstrap !== undefined &&
          !sameCloudflareStableConfiguration(
            stableReadConfiguration,
            generatedBootstrap.configuration,
          )))
    )
      throw new TypeError("Cloudflare read configuration conflicts with its generated bootstrap");

    this.#generatedBootstrap = generatedBootstrap;
    this.#stableReadConfiguration = stableReadConfiguration ?? generatedBootstrap?.configuration;
    this.#bootstrapEnvironment = env;
    cloudflareLocalDriverFactories.set(this, (configuration, bucket, artifactCache) =>
      this.#createLocalDriver(configuration, bucket, artifactCache),
    );

    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS authority_rows (scope_key TEXT NOT NULL, row_kind TEXT NOT NULL, row_key TEXT NOT NULL, row_version INTEGER NOT NULL, row_json TEXT NOT NULL, PRIMARY KEY (scope_key, row_kind, row_key)) WITHOUT ROWID",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS wake_memberships (scope_key TEXT NOT NULL, envelope_id TEXT NOT NULL, due_at INTEGER NOT NULL, membership_json TEXT NOT NULL, PRIMARY KEY (scope_key, envelope_id)) WITHOUT ROWID",
    );
    ctx.storage.sql.exec(
      "CREATE INDEX IF NOT EXISTS wake_memberships_due ON wake_memberships (scope_key, due_at, envelope_id)",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS wake_schedule (scope_key TEXT NOT NULL PRIMARY KEY, earliest_due_at INTEGER, schedule_version INTEGER NOT NULL, row_version INTEGER NOT NULL) WITHOUT ROWID",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS applied_selector_ranges (scope_key TEXT NOT NULL, operation_id TEXT NOT NULL, selector_set_id TEXT NOT NULL, from_sequence INTEGER NOT NULL, through_sequence_exclusive INTEGER NOT NULL, commit_attempt_id TEXT NOT NULL, transition_id TEXT NOT NULL, association_json TEXT NOT NULL, PRIMARY KEY (scope_key, operation_id, selector_set_id, from_sequence), UNIQUE (scope_key, commit_attempt_id)) WITHOUT ROWID",
    );
  }

  #matchesStaticPolicyCandidate(
    context: ReturnType<Runtime["actualExecutionContextFor"]>,
    configuration: Configuration,
    candidate: CloudflareStartupPolicyCandidate | undefined,
    plan: Extract<AuthorityTransitionPlan, { readonly kind: "bind-static-revision-policy" }>,
  ): boolean {
    const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);

    return (
      !!candidate &&
      candidate.configuration === configuration &&
      candidate.binding === context.binding &&
      candidate.runtime.actualExecutionContextFor(context.execution) === context &&
      candidate.runtime.ownerForEntry(candidate.entry) === candidate.companion &&
      candidate.observation.scopeKey === scopeKey &&
      candidate.observation.activatedIdentity === configuration.publicationRevision &&
      plan.scopeKey === scopeKey &&
      plan.revision === configuration.publicationRevision &&
      plan.transitionId ===
        staticAuthorityPolicy.deriveStaticRevisionPolicyTransitionId(scopeKey, plan.revision) &&
      plan.commitAttemptId ===
        staticAuthorityPolicy.deriveAuthorityCommitAttemptId(scopeKey, plan.transitionId) &&
      plan.policy.digest === candidate.digest &&
      plan.policy.byteLength === candidate.bytes.byteLength &&
      plan.policy.objectKey ===
        staticAuthorityPayloadCodec.deriveObjectKey(
          scopeKey,
          "static-revision-policy",
          candidate.digest,
        )
    );
  }

  async #prepareAuthorityDispatch(
    context: ReturnType<Runtime["actualExecutionContextFor"]>,
    configuration: Configuration,
    command: NativeDoCommand,
    use: ProviderUse<NativeDoCommand>,
    bucket: R2Bucket,
    action: "apply" | "exclude",
    planRef: AuthorityCommitPlanRef,
    exactPlanDigest: string,
    expectedMarkerVersion: number,
    capabilities: Parameters<typeof staticAuthorityPolicy.validateAuthorityCommitCapabilities>[2],
    startupPolicy?: CloudflareStartupPolicyCandidate,
  ): Promise<PreparedDispatchFacts | undefined> {
    const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);

    if (
      configuration.resources.provider !== "cloudflare" ||
      use.context !== context ||
      use.commandUse.command !== command ||
      !Number.isSafeInteger(expectedMarkerVersion) ||
      expectedMarkerVersion < 1 ||
      planRef.kind !== "authority-commit-plan" ||
      planRef.digest !== exactPlanDigest
    )
      return undefined;

    const loadedPlan = await readCloudflarePayload(
      configuration,
      bucket,
      {
        plan: {
          phase: "read-sealed",
          kind: "authority-commit-plan",
          scopeKey,
          ref: planRef,
        },
      },
      use,
    );
    const plan =
      loadedPlan.result.kind === "authority-commit-plan"
        ? freezeTree(loadedPlan.result.content)
        : undefined;

    if (
      !plan ||
      plan.scopeKey !== scopeKey ||
      plan.commitAttemptId.length === 0 ||
      plan.transitionId.length === 0 ||
      planRef.objectKey !==
        staticAuthorityPolicy.deriveAuthorityCommitPlanKey(scopeKey, plan.commitAttemptId)
    )
      return undefined;

    if (!(await authorityConditionsDigestMatches(plan))) return undefined;

    if (plan.kind === "transition" && plan.plan.kind === "bind-static-revision-policy") {
      const binding = plan.plan;

      if (
        !this.#matchesStaticPolicyCandidate(context, configuration, startupPolicy, binding) ||
        !startupPolicy ||
        plan.doAlarmEffect !== null
      )
        return undefined;

      const candidate = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "static-revision-policy",
            scopeKey,
            ref: binding.policy,
          },
        },
        use,
      );

      if (
        candidate.result.kind !== "static-revision-policy" ||
        !samePayloadRef(candidate.result.ref, binding.policy) ||
        candidate.result.content.scopeKey !== scopeKey ||
        candidate.result.content.revision !== binding.revision
      )
        return undefined;

      const encoded = await staticAuthorityPayloadCodec.encode(
        "static-revision-policy",
        candidate.result.content,
      );

      if (
        encoded.digest !== startupPolicy.digest ||
        !sameByteArrays(encoded.bytes, startupPolicy.bytes)
      )
        return undefined;
    }

    if (plan.kind === "transition" && plan.plan.kind === "record-shared-live-activation") {
      const observed = cloudflareObservedExecutions.get(context);
      const activation = plan.plan;
      const previous = observed?.observation.previousRevision ?? null;

      if (
        !observed ||
        observed.authority !== this ||
        observed.configuration !== configuration ||
        observed.observation.scopeKey !== scopeKey ||
        observed.observation.activatedIdentity !== configuration.publicationRevision ||
        activation.activatedIdentity !== observed.observation.activatedIdentity ||
        activation.expectedFence !== observed.observation.expectedFence ||
        activation.expectedRevisionRowVersion !== (previous?.rowVersion ?? null) ||
        activation.supersededActivation !== (previous?.currentRevision ?? null) ||
        activation.sharedAuthorityVersion !== (previous?.authorityVersion ?? 0) + 1
      )
        return undefined;

      const evidence = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "shared-live-activation",
            scopeKey,
            ref: activation.activationEvidence,
          },
        },
        use,
      );

      if (
        evidence.result.kind !== "shared-live-activation" ||
        !samePayloadRef(evidence.result.ref, activation.activationEvidence) ||
        evidence.result.content.scopeKey !== scopeKey ||
        evidence.result.content.activatedIdentity !== observed.observation.activatedIdentity ||
        evidence.result.content.previousActivation !== (previous?.currentRevision ?? null) ||
        evidence.result.content.sharedAuthorityVersion !== activation.sharedAuthorityVersion ||
        evidence.result.content.cloudflareVersionId !== observed.observation.versionId ||
        !(await sameAuthorityValue(
          evidence.result.content.cloudflareVersionIds,
          observed.observation.versionIds,
        )) ||
        evidence.result.content.sourceEvidenceDigest !== observed.observation.sourceEvidenceDigest
      )
        return undefined;
    }

    if (
      plan.kind === "transition" &&
      (plan.plan.kind === "elect-selected-pending" || plan.plan.kind === "join-selected-pending")
    ) {
      if (action === "apply") {
        const conditions = plan.plan.conditions;
        const revision = readAuthorityRow(
          this.ctx.storage.sql,
          scopeKey,
          "publication-revision",
          sortKey("publication-revision"),
        );
        const fence = scopeFence(this.ctx.storage.sql, scopeKey);

        if (
          !revision ||
          !("currentRevision" in revision) ||
          revision.scopeKey !== scopeKey ||
          conditions.address.scopeKey !== scopeKey ||
          revision.currentRevision !== configuration.publicationRevision ||
          revision.currentRevision !== conditions.address.revision ||
          revision.rowVersion !== conditions.expectedRevisionVersion ||
          fence !== conditions.expectedFence ||
          !revision.staticPolicy ||
          revision.staticPolicy.version !== conditions.expectedStaticPolicy.version ||
          revision.staticPolicy.commitAttemptId !==
            conditions.expectedStaticPolicy.commitAttemptId ||
          !samePayloadRef(revision.staticPolicy.policy, conditions.expectedStaticPolicy.policy)
        )
          return undefined;
      }

      return undefined;
    }

    if (
      plan.kind === "transition" &&
      (plan.plan.kind === "close-selected-pre-candidate" ||
        plan.plan.kind === "terminalize-selected-pending" ||
        plan.plan.kind === "fence-selected-no-publication")
    )
      return undefined;

    const directDeadline = directAuthorityDeadline(plan);
    let regenerationRequestAnchor =
      plan.kind === "admission"
        ? plan.plan.regenerationRequestAnchor
        : "regenerationRequestAnchor" in plan.plan
          ? plan.plan.regenerationRequestAnchor
          : null;
    let executionDeadline = directDeadline === undefined ? null : directDeadline;

    if (regenerationRequestAnchor !== null) {
      const anchorResult = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "regeneration-request-anchor",
            scopeKey,
            ref: regenerationRequestAnchor,
          },
        },
        use,
      );
      const anchor =
        anchorResult.result.kind === "regeneration-request-anchor"
          ? anchorResult.result.content
          : undefined;

      if (
        !anchor ||
        directDeadline === null ||
        (directDeadline !== undefined &&
          (directDeadline.epochMs !== anchor.fixedDeadline.epochMs ||
            directDeadline.observationId !== anchor.fixedDeadline.observationId))
      )
        return undefined;

      executionDeadline = anchor.fixedDeadline;
    }

    const marker = readAuthorityRow(
      this.ctx.storage.sql,
      plan.scopeKey,
      "commit-attempt",
      sortKey("commit-attempt", plan.commitAttemptId),
    );

    if (
      !marker ||
      !("expectedConditionsDigest" in marker) ||
      marker.status !== "prepared" ||
      marker.rowVersion !== expectedMarkerVersion ||
      marker.commitAttemptId !== plan.commitAttemptId ||
      marker.transitionId !== plan.transitionId ||
      !samePayloadRef(marker.plan, planRef) ||
      marker.exactPlanDigest !== exactPlanDigest ||
      marker.expectedConditionsDigest !== plan.expectedConditionsDigest
    )
      return undefined;

    if (
      !(await staticAuthorityPolicy.validateAuthorityCommitCapabilities(
        context,
        plan,
        capabilities,
        action,
      ))
    )
      return undefined;

    let selectorAssociation: AppliedSelectorRangeAssociation | null = null;
    let initialSelectorProjection: LocalPreparedDispatchRecord["initialSelectorProjection"] = null;
    let selectorActivationManifest: SelectorManifestContent | null = null;
    let selectorActivationManifestDigest: string | null = null;
    let admissionPreflight: AdmissionPreflight | null = null;
    let candidateMutationPreflight: CandidateMutationPreflight | null = null;
    let initializationClosurePreflight: CandidateInitializationClosurePreflight | null = null;
    let nativeTransitionPreflight: NativeTransitionPreflight | null = null;

    if (action === "apply" && plan.kind === "admission") {
      const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);
      const [intentResult, manifestResult] = await Promise.all([
        readCloudflarePayload(
          configuration,
          bucket,
          {
            plan: {
              phase: "read-sealed",
              kind: "canonical-intent",
              scopeKey,
              ref: plan.plan.canonicalIntent,
            },
          },
          use,
        ),
        readCloudflarePayload(
          configuration,
          bucket,
          {
            plan: {
              phase: "read-sealed",
              kind: "selector-manifest",
              scopeKey,
              ref: plan.plan.selectorManifest,
            },
          },
          use,
        ),
      ]);
      const intent =
        intentResult.result.kind === "canonical-intent" ? intentResult.result.content : undefined;
      const manifest =
        manifestResult.result.kind === "selector-manifest"
          ? manifestResult.result.content
          : undefined;

      if (!intent || !manifest) return undefined;

      const projection = await staticAuthorityPolicy.buildInitialSelectorProjection({
        scopeKey,
        admissionPlanRef: planRef,
        admission: plan,
        canonicalIntent: intent,
        manifest,
      });

      if (projection.kind !== "ready") return undefined;

      admissionPreflight =
        (await readAdmissionPreflight(
          this.ctx.storage.sql,
          configuration,
          bucket,
          planRef,
          plan,
          intent,
          manifest,
          use,
        )) ?? null;
      if (!admissionPreflight) return undefined;
      initialSelectorProjection = {
        effectiveIntent: projection.effectiveIntent,
        progress: projection.progress,
      };
    } else if (
      action === "apply" &&
      plan.kind === "transition" &&
      plan.plan.kind === "activate-selector"
    ) {
      const activation = plan.plan;

      if (plan.doAlarmEffect !== null) return undefined;
      const manifestResult = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "selector-manifest",
            scopeKey: plan.scopeKey,
            ref: activation.selectorSet,
          },
        },
        use,
      );
      const manifest =
        manifestResult.result.kind === "selector-manifest"
          ? manifestResult.result.content
          : undefined;

      if (!manifest) return undefined;
      let manifestDigest: string;

      try {
        manifestDigest = await staticAuthorityPayloadCodec.digestValue(manifest);
      } catch {
        return undefined;
      }

      const verification = activation.verification;
      const currentFence = scopeFence(this.ctx.storage.sql, plan.scopeKey);
      const intentValue = readAuthorityRow(
        this.ctx.storage.sql,
        plan.scopeKey,
        "effective-intent",
        sortKey("effective-intent", activation.operationId),
      );
      const progressValue = readAuthorityRow(
        this.ctx.storage.sql,
        plan.scopeKey,
        "selector-progress",
        sortKey("selector-progress", activation.operationId, manifest.selectorSetId),
      );

      if (
        currentFence === undefined ||
        currentFence !== activation.expectedFence ||
        manifestDigest !== verification.manifestDigest ||
        manifest.selectorSetId !== verification.selectorSetId ||
        manifest.entries.length !== verification.expectedCount ||
        verification.observedCount !== verification.expectedCount ||
        verification.nextSequence !== manifest.entries.length + 1 ||
        !nonempty(verification.indexDigest) ||
        !intentValue ||
        !staticAuthorityPayloadCodec.isEffectiveIntentRow(intentValue) ||
        intentValue.indexState !== "pending" ||
        intentValue.operationId !== activation.operationId ||
        !samePayloadRef(intentValue.manifest, activation.selectorSet) ||
        !progressValue ||
        !staticAuthorityPayloadCodec.isSelectorMaterializationProgressRow(progressValue) ||
        progressValue.operationId !== activation.operationId ||
        progressValue.selectorSetId !== manifest.selectorSetId ||
        progressValue.manifestDigest !== manifestDigest ||
        progressValue.coveredCount !== manifest.entries.length ||
        progressValue.nextSequence !== verification.nextSequence ||
        progressValue.nextCursor !== null ||
        progressValue.coverageDigest !== verification.coverageDigest ||
        progressValue.progressVersion !== activation.expectedProgress ||
        progressValue.progressVersion !== verification.progressVersion ||
        progressValue.fence !== currentFence ||
        progressValue.fence !== activation.expectedFence ||
        progressValue.fence !== verification.fence ||
        progressValue.rowVersion !== verification.rowVersion
      )
        return undefined;

      selectorActivationManifest = freezeTree(manifest);
      selectorActivationManifestDigest = manifestDigest;
    } else if (
      action === "apply" &&
      plan.kind === "transition" &&
      plan.plan.kind === "materialize-selector-range"
    ) {
      const materialization = plan.plan.plan;
      const rangeContent = plan.plan.rangeContent;
      const currentFence = scopeFence(this.ctx.storage.sql, plan.scopeKey);
      const intentRow = readAuthorityRow(
        this.ctx.storage.sql,
        plan.scopeKey,
        "effective-intent",
        sortKey("effective-intent", materialization.operationId),
      );

      if (
        currentFence === undefined ||
        currentFence !== materialization.expectedFence ||
        !intentRow ||
        !("indexState" in intentRow) ||
        !staticAuthorityPayloadCodec.isEffectiveIntentRow(intentRow) ||
        !staticAuthorityPayloadCodec.isSelectorRange(rangeContent) ||
        intentRow.operationId !== materialization.operationId ||
        intentRow.indexState !== "pending" ||
        !samePayloadRef(intentRow.manifest, materialization.selectorSet)
      )
        return undefined;

      const manifestResult = await readCloudflarePayload(
        configuration,
        bucket,
        {
          plan: {
            phase: "read-sealed",
            kind: "selector-manifest",
            scopeKey: plan.scopeKey,
            ref: materialization.selectorSet,
          },
        },
        use,
      );
      const manifest =
        manifestResult.result.kind === "selector-manifest"
          ? manifestResult.result.content
          : undefined;

      if (!manifest || rangeContent.selectorSetId !== manifest.selectorSetId) return undefined;

      const progressRow = readAuthorityRow(
        this.ctx.storage.sql,
        plan.scopeKey,
        "selector-progress",
        sortKey("selector-progress", materialization.operationId, manifest.selectorSetId),
      );

      if (
        !progressRow ||
        !("coveredCount" in progressRow) ||
        !staticAuthorityPayloadCodec.isSelectorMaterializationProgressRow(progressRow) ||
        progressRow.operationId !== materialization.operationId ||
        progressRow.selectorSetId !== manifest.selectorSetId
      )
        return undefined;

      const entryResults = await Promise.all(
        rangeContent.rows.map((row) =>
          readCloudflarePayload(
            configuration,
            bucket,
            {
              plan: {
                phase: "read-sealed",
                kind: "selector-entry",
                scopeKey: plan.scopeKey,
                ref: row.selectorEntry,
              },
            },
            use,
          ),
        ),
      );
      const entries = entryResults.map((result, index) =>
        result.result.kind === "selector-entry"
          ? { ref: rangeContent.rows[index]!.selectorEntry, content: result.result.content }
          : undefined,
      );

      if (entries.some((entry) => entry === undefined)) return undefined;

      let attemptResolution:
        | { readonly kind: "first" }
        | {
            readonly kind: "after-exclusion";
            readonly predecessorPlan: AuthorityCommitPlan;
            readonly predecessorMarker: CommitAttemptRow;
          };

      if (materialization.physicalAttemptSequence === 1) {
        if (
          materialization.supersedesCommitAttemptId !== null ||
          materialization.supersededExclusion !== null
        )
          return undefined;

        attemptResolution = { kind: "first" };
      } else {
        const predecessorCommitAttemptId = materialization.supersedesCommitAttemptId;

        if (
          !Number.isSafeInteger(materialization.physicalAttemptSequence) ||
          materialization.physicalAttemptSequence < 2 ||
          !predecessorCommitAttemptId ||
          !materialization.supersededExclusion ||
          materialization.supersededExclusion.commitAttemptId !== predecessorCommitAttemptId ||
          materialization.supersededExclusion.transitionId !== materialization.transitionId
        )
          return undefined;

        const predecessorMarkerValue = readAuthorityRow(
          this.ctx.storage.sql,
          plan.scopeKey,
          "commit-attempt",
          sortKey("commit-attempt", predecessorCommitAttemptId),
        );

        if (
          !predecessorMarkerValue ||
          !staticAuthorityPayloadCodec.isCommitAttemptRow(predecessorMarkerValue) ||
          predecessorMarkerValue.status !== "excluded" ||
          !predecessorMarkerValue.negativeReceipt
        )
          return undefined;

        const predecessorMarker = predecessorMarkerValue as CommitAttemptRow;
        const predecessorPlanResult = await readCloudflarePayload(
          configuration,
          bucket,
          {
            plan: {
              phase: "read-sealed",
              kind: "authority-commit-plan",
              scopeKey: plan.scopeKey,
              ref: predecessorMarker.plan,
            },
          },
          use,
        );
        const predecessorPlan =
          predecessorPlanResult.result.kind === "authority-commit-plan"
            ? predecessorPlanResult.result.content
            : undefined;

        if (
          !predecessorPlan ||
          predecessorPlan.commitAttemptId !== predecessorCommitAttemptId ||
          predecessorPlan.transitionId !== materialization.transitionId
        )
          return undefined;

        attemptResolution = {
          kind: "after-exclusion",
          predecessorPlan,
          predecessorMarker,
        };
      }

      const rebuilt = await staticAuthorityPolicy.buildSelectorMaterialization({
        scopeKey: plan.scopeKey,
        intent: intentRow,
        currentProgress: progressRow,
        manifestRef: materialization.selectorSet,
        manifest,
        entries: entries as NonNullable<(typeof entries)[number]>[],
        nextCursor: materialization.nextCursor,
        currentScopeFence: currentFence,
        attemptResolution,
      });

      if (
        rebuilt.kind !== "ready" ||
        (await staticAuthorityPayloadCodec.digestValue(rebuilt.plan)) !==
          (await staticAuthorityPayloadCodec.digestValue(materialization)) ||
        (await staticAuthorityPayloadCodec.digestValue(rebuilt.transactionInput.rangeContent)) !==
          (await staticAuthorityPayloadCodec.digestValue(rangeContent))
      )
        return undefined;

      selectorAssociation =
        (await staticAuthorityPolicy.buildAppliedSelectorRangeAssociation({
          scopeKey: plan.scopeKey,
          planRef,
          exactPlanDigest,
          plan,
        })) ?? null;

      if (!selectorAssociation) return undefined;
    }

    if (
      action === "apply" &&
      plan.kind === "transition" &&
      plan.plan.kind === "close-candidate-initialization"
    ) {
      if (plan.doAlarmEffect !== null) return undefined;
      initializationClosurePreflight =
        (await readCandidateInitializationClosurePreflight(
          this.ctx.storage.sql,
          configuration,
          bucket,
          plan.scopeKey,
          plan.plan,
          use,
        )) ?? null;
      if (!initializationClosurePreflight) return undefined;
    }

    if (
      action === "apply" &&
      plan.kind === "transition" &&
      (plan.plan.kind === "create-admission-candidate" ||
        plan.plan.kind === "advance-admission-candidate" ||
        plan.plan.kind === "retire-admission-candidate" ||
        plan.plan.kind === "retire-admission-candidate-wake" ||
        plan.plan.kind === "link-admission-preparation" ||
        plan.plan.kind === "expire-unaccepted-candidate")
    ) {
      candidateMutationPreflight =
        (await readCandidateMutationPreflight(
          this.ctx.storage.sql,
          configuration,
          bucket,
          plan,
          use,
        )) ?? null;
      if (!candidateMutationPreflight) return undefined;
    }

    if (candidateMutationPreflight) {
      const candidateAnchorRef = candidateMutationPreflight.candidate.row.regenerationRequestAnchor;

      if ("regenerationRequestAnchor" in plan.plan) {
        if (
          (candidateAnchorRef === null) !== (regenerationRequestAnchor === null) ||
          (candidateAnchorRef !== null &&
            regenerationRequestAnchor !== null &&
            !samePayloadRef(candidateAnchorRef, regenerationRequestAnchor))
        )
          return undefined;
      } else {
        regenerationRequestAnchor = candidateAnchorRef;
      }

      if (candidateMutationPreflight.anchor !== null)
        executionDeadline = candidateMutationPreflight.anchor.fixedDeadline;
    }

    if (initializationClosurePreflight) {
      if (
        plan.kind !== "transition" ||
        plan.plan.kind !== "close-candidate-initialization" ||
        (regenerationRequestAnchor !== null &&
          !samePayloadRef(regenerationRequestAnchor, plan.plan.expiry.requestAnchor)) ||
        (executionDeadline !== null &&
          (executionDeadline.epochMs !== plan.plan.expiry.fixedDeadline.epochMs ||
            executionDeadline.observationId !== plan.plan.expiry.fixedDeadline.observationId))
      )
        return undefined;

      regenerationRequestAnchor = plan.plan.expiry.requestAnchor;
      executionDeadline = plan.plan.expiry.fixedDeadline;
    }

    let historicalOrphanExclusionCandidate = false;

    if (
      action === "exclude" &&
      plan.kind === "transition" &&
      plan.plan.kind === "prepare-external-step" &&
      plan.plan.address.action === "cdn-purge" &&
      plan.plan.address.phase === "initial" &&
      plan.plan.fixedDeadline !== null
    ) {
      const transition = plan.plan;
      const operationValue = readOperationRow(
        this.ctx.storage.sql,
        scopeKey,
        transition.address.operationId,
      );
      const attemptValue = readAuthorityRow(
        this.ctx.storage.sql,
        scopeKey,
        "attempt",
        sortKey("attempt", transition.address.operationId, transition.address.attemptId),
      );
      const operation =
        operationValue && "initialAttemptId" in operationValue
          ? (operationValue as OperationRow)
          : null;
      const attempt =
        attemptValue && "ownerEpoch" in attemptValue ? (attemptValue as AttemptRow) : null;
      const currentFence = scopeFence(this.ctx.storage.sql, scopeKey);
      const observedAt = Date.now();

      historicalOrphanExclusionCandidate = Boolean(
        operation &&
        attempt &&
        transition.fixedDeadline !== null &&
        operation.operationId === transition.address.operationId &&
        operation.operationKind === "invalidate" &&
        operation.requiredPurge === "required" &&
        operation.initialAttemptId === transition.address.attemptId &&
        operation.activeRecoveryAttempt === null &&
        attempt.operationId === transition.address.operationId &&
        attempt.attemptId === transition.address.attemptId &&
        attempt.kind === "initial" &&
        samePolicyInstant(attempt.clock.fixedDeadline, transition.fixedDeadline) &&
        Number.isSafeInteger(observedAt) &&
        observedAt >= transition.fixedDeadline.epochMs &&
        currentFence !== undefined &&
        currentFence >= transition.expectedFence,
      );
    }

    if (
      (action === "apply" &&
        plan.kind === "transition" &&
        (plan.plan.kind === "prepare-external-step" ||
          plan.plan.kind === "external-step-state" ||
          plan.plan.kind === "wake-membership" ||
          plan.plan.kind === "begin-generation" ||
          plan.plan.kind === "schedule-publication-retry" ||
          plan.plan.kind === "revoke-operation" ||
          plan.plan.kind === "retention" ||
          plan.plan.kind === "admit-recovery" ||
          plan.plan.kind === "timeout-attempt" ||
          plan.plan.kind === "settle-initial" ||
          plan.plan.kind === "settle-recovery" ||
          plan.plan.kind === "publish-generation" ||
          plan.plan.kind === "refresh-wake-schedule")) ||
      historicalOrphanExclusionCandidate
    ) {
      if (plan.kind !== "transition") return undefined;

      nativeTransitionPreflight =
        (await readNativeTransitionPreflight(
          this.ctx.storage,
          this.ctx.storage.sql,
          configuration,
          bucket,
          planRef,
          plan,
          action,
          use,
        )) ?? null;
      if (!nativeTransitionPreflight) return undefined;
    }

    if (nativeTransitionPreflight?.kind === "external-step-preparation") {
      regenerationRequestAnchor =
        nativeTransitionPreflight.value.operation.regenerationRequestAnchor;
      executionDeadline = nativeTransitionPreflight.value.attempt.clock.fixedDeadline;
    } else if (nativeTransitionPreflight?.kind === "external-step-state") {
      regenerationRequestAnchor =
        nativeTransitionPreflight.value.preparation.regenerationRequestAnchor;
      executionDeadline = nativeTransitionPreflight.value.attempt.clock.fixedDeadline;
    } else if (nativeTransitionPreflight?.kind === "wake-membership") {
      regenerationRequestAnchor =
        nativeTransitionPreflight.value.operation.regenerationRequestAnchor;
      executionDeadline = nativeTransitionPreflight.value.attempt.clock.fixedDeadline;
    } else if (nativeTransitionPreflight?.kind === "begin-generation") {
      regenerationRequestAnchor =
        nativeTransitionPreflight.value.operation.regenerationRequestAnchor;
      executionDeadline =
        "fixedDeadline" in nativeTransitionPreflight.value.start
          ? nativeTransitionPreflight.value.start.fixedDeadline
          : nativeTransitionPreflight.value.attempt.clock.fixedDeadline;
    } else if (nativeTransitionPreflight?.kind === "schedule-publication-retry") {
      regenerationRequestAnchor =
        nativeTransitionPreflight.value.operation.regenerationRequestAnchor;
      executionDeadline = nativeTransitionPreflight.value.attempt.clock.fixedDeadline;
    } else if (nativeTransitionPreflight?.kind === "admit-recovery") {
      regenerationRequestAnchor =
        nativeTransitionPreflight.value.operation.regenerationRequestAnchor;
      executionDeadline = nativeTransitionPreflight.value.acceptedClock.fixedDeadline;
    } else if (nativeTransitionPreflight?.kind === "publication") {
      regenerationRequestAnchor =
        nativeTransitionPreflight.value.operation.regenerationRequestAnchor;
      executionDeadline = nativeTransitionPreflight.value.retryState.originalDeadline;
    }

    const addedWakeMemberships =
      action !== "apply" || plan.doAlarmEffect === null
        ? []
        : await resolveCloudflareWakeMemberships(
            configuration,
            bucket,
            plan.doAlarmEffect.add,
            use,
          );

    if (
      !addedWakeMemberships ||
      (action === "apply" &&
        plan.doAlarmEffect !== null &&
        addedWakeMemberships.length !== plan.doAlarmEffect.add.length)
    )
      return undefined;

    const token = Object.freeze({}) as unknown as PreparedDispatchToken;
    const dispatchId = [
      "cloudflare",
      plan.scopeKey,
      plan.commitAttemptId,
      action,
      String(expectedMarkerVersion),
    ].join("/");

    staticAuthorityPolicy.bindPreparedDispatchIdentity(token, dispatchId);

    const facts: PreparedDispatchFacts = Object.freeze({
      dispatch: token,
      action,
      commitAttemptId: plan.commitAttemptId,
      transitionId: plan.transitionId,
      plan,
      exactPlanDigest,
      markerVersion: expectedMarkerVersion,
      executionDeadline,
      regenerationRequestAnchor,
    });

    const dispatchProgram: PreparedAuthorityProgram = Object.freeze({
      context,
      preparationUse: use,
      configuration,
      command,
      facts,
      planRef,
      exactPlanDigest,
      action,
      plan,
      addedWakeMemberships: Object.freeze([...addedWakeMemberships]),
      selectorAssociation,
      initialSelectorProjection,
      selectorActivationManifest,
      selectorActivationManifestDigest,
      admissionPreflight,
      candidateMutationPreflight,
      initializationClosurePreflight,
      nativeTransitionPreflight,
    });
    const nativeCall = () =>
      this.ctx.storage.transaction(async () =>
        this.#applyPreparedAuthorityProgram(dispatchProgram),
      );

    this.#preparedDispatches.set(token, Object.freeze({ ...dispatchProgram, nativeCall }));

    return facts;
  }

  #dispatchPreparedAuthority(
    context: ReturnType<Runtime["actualExecutionContextFor"]>,
    configuration: Configuration,
    command: "authorityTransition",
    use: ProviderUse<"authorityTransition">,
    facts: PreparedDispatchFacts,
    gate: PreparedDispatchGate,
  ): Promise<ProviderValue<"authorityTransition">>;

  #dispatchPreparedAuthority(
    context: ReturnType<Runtime["actualExecutionContextFor"]>,
    configuration: Configuration,
    command: "admitOperation",
    use: ProviderUse<"admitOperation">,
    facts: PreparedDispatchFacts,
    gate: PreparedDispatchGate,
  ): Promise<ProviderValue<"admitOperation">>;

  #dispatchPreparedAuthority(
    context: ReturnType<Runtime["actualExecutionContextFor"]>,
    configuration: Configuration,
    command: "doAlarmTransaction",
    use: ProviderUse<"doAlarmTransaction">,
    facts: PreparedDispatchFacts,
    gate: PreparedDispatchGate,
  ): Promise<ProviderValue<"doAlarmTransaction">>;

  #dispatchPreparedAuthority(
    context: ReturnType<Runtime["actualExecutionContextFor"]>,
    configuration: Configuration,
    command: NativeDoCommand,
    use: ProviderUse<NativeDoCommand>,
    facts: PreparedDispatchFacts,
    gate: PreparedDispatchGate,
  ): Promise<
    | ProviderValue<"authorityTransition">
    | ProviderValue<"admitOperation">
    | ProviderValue<"doAlarmTransaction">
  > {
    const record = this.#preparedDispatches.get(facts.dispatch);

    if (
      !record ||
      record.context !== context ||
      record.preparationUse.context !== context ||
      record.preparationUse.commandUse.command !== command ||
      use.context !== context ||
      use.commandUse.command !== command ||
      record.configuration !== configuration ||
      record.command !== command ||
      record.facts !== facts ||
      record.plan !== facts.plan ||
      record.exactPlanDigest !== facts.exactPlanDigest ||
      record.action !== facts.action ||
      !staticAuthorityPolicy.validatePreparedDispatchGate(context, facts, gate)
    )
      throw new TypeError(
        "Cloudflare dispatch requires its exact local prepared command and Core gate",
      );

    this.#preparedDispatches.delete(facts.dispatch);

    return record.nativeCall().then((applied) => {
      if (command === "doAlarmTransaction") return applied;

      if (command === "authorityTransition") {
        if (applied.kind === "applied" && applied.commit) {
          if (
            record.plan.kind === "transition" &&
            record.plan.plan.kind === "materialize-selector-range" &&
            applied.commit.kind === "applied"
          ) {
            const materialization = record.plan.plan.plan;

            if (
              applied.commit.receipt.operationId !== materialization.operationId ||
              applied.commit.receipt.commitAttemptId !== materialization.commitAttemptId ||
              !samePayloadRef(applied.commit.receipt.plan, record.planRef) ||
              applied.commit.receipt.exactPlanDigest !== record.exactPlanDigest
            )
              return { result: { kind: "unavailable" } } as ProviderValue<"authorityTransition">;

            const receipt: MaterializationReceipt = {
              operationId: materialization.operationId,
              selectorSetId: record.plan.plan.rangeContent.selectorSetId,
              manifestDigest: materialization.manifestDigest,
              fromSequence: materialization.fromSequence,
              throughSequenceExclusive: materialization.throughSequenceExclusive,
              sourceCursor: materialization.sourceCursor,
              nextCursor: materialization.nextCursor,
              rangeDigest: materialization.rangeDigest,
              coverageDigest: materialization.nextCoverageDigest,
              progressVersion: materialization.nextProgress,
              fence: applied.commit.receipt.resultingFence,
              rowVersion: materialization.expectedProgressRowVersion + 1,
            };

            return { result: receipt } as ProviderValue<"authorityTransition">;
          }

          return { result: applied.commit } as ProviderValue<"authorityTransition">;
        }

        if (applied.kind === "excluded")
          return {
            result: { kind: "excluded", receipt: applied.receipt },
          } as ProviderValue<"authorityTransition">;

        if (applied.kind === "unknown")
          return { result: applied } as ProviderValue<"authorityTransition">;

        return { result: { kind: "unavailable" } } as ProviderValue<"authorityTransition">;
      }

      if (applied.kind === "applied")
        return (applied.admission ??
          applied.commit ?? { kind: "unavailable" }) as ProviderValue<"admitOperation">;

      if (applied.kind === "excluded")
        return { kind: "excluded", receipt: applied.receipt } as ProviderValue<"admitOperation">;

      if (applied.kind === "unknown")
        return {
          kind: "unknown",
          commitAttemptId: applied.commitAttemptId,
        } as ProviderValue<"admitOperation">;

      return { kind: "unavailable" } as ProviderValue<"admitOperation">;
    });
  }

  async #applyInitializationClosureProgram(
    record: PreparedAuthorityProgram,
    marker: CommitAttemptRow,
    scheduleVersion: number,
    alarmAt: number | null,
  ): Promise<DoAlarmTransactionResult> {
    const plan = record.plan;
    const preflight = record.initializationClosurePreflight;

    if (
      plan.kind !== "transition" ||
      plan.plan.kind !== "close-candidate-initialization" ||
      record.action !== "apply" ||
      !preflight ||
      plan.doAlarmEffect !== null ||
      record.addedWakeMemberships.length !== 0
    )
      return { kind: "unavailable" };

    const closurePlan = plan.plan;
    const scopeKey = plan.scopeKey;
    const sql = this.ctx.storage.sql;
    const actualFence = scopeFence(sql, scopeKey);
    const scopeFenceValue = readScopeFenceRow(sql, scopeKey);
    const closureValue = readAuthorityRow(
      sql,
      scopeKey,
      "initialization-closure",
      sortKey("initialization-closure", preflight.initialization.identity.candidateId),
    );
    const candidate = readCurrentCandidateByKey(sql, scopeKey, preflight.initialization.basis.key);
    const keyValue = readAuthorityRow(
      sql,
      scopeKey,
      "key",
      sortKey(
        "key",
        preflight.initialization.basis.key.revision,
        preflight.initialization.basis.key.keyDigest,
      ),
    );
    let createAttemptMarker: AuthorityRow | null | undefined;

    if (closurePlan.createAttempt.kind === "absent") {
      createAttemptMarker = readAuthorityRow(
        sql,
        scopeKey,
        "commit-attempt",
        sortKey("commit-attempt", closurePlan.createAttempt.commitAttemptId),
      );
    } else if (closurePlan.createAttempt.kind === "prepared") {
      createAttemptMarker = readAuthorityRow(
        sql,
        scopeKey,
        "commit-attempt",
        sortKey("commit-attempt", closurePlan.createAttempt.commitAttemptId),
      );
    } else {
      createAttemptMarker = readAuthorityRow(
        sql,
        scopeKey,
        "commit-attempt",
        sortKey("commit-attempt", closurePlan.createAttempt.receipt.commitAttemptId),
      );
    }

    const nextFence = closurePlan.expectedFence + 1;

    if (
      actualFence === undefined ||
      actualFence !== closurePlan.expectedFence ||
      closurePlan.expectedFence >= Number.MAX_SAFE_INTEGER ||
      scopeFenceValue === undefined ||
      (scopeFenceValue &&
        "fence" in scopeFenceValue &&
        (!Number.isSafeInteger(scopeFenceValue.rowVersion) ||
          scopeFenceValue.rowVersion >= Number.MAX_SAFE_INTEGER)) ||
      marker.rowVersion >= Number.MAX_SAFE_INTEGER ||
      closureValue === undefined ||
      closureValue !== null ||
      keyValue === undefined ||
      createAttemptMarker === undefined ||
      (closurePlan.expectedKeyRowVersion === null) !== (keyValue === null) ||
      (closurePlan.expectedKeyRowVersion !== null &&
        (!keyValue ||
          !("keyEpoch" in keyValue) ||
          keyValue.rowVersion !== closurePlan.expectedKeyRowVersion)) ||
      (closurePlan.expectedCurrentCandidate === null) !== (candidate === null) ||
      (closurePlan.expectedCurrentCandidate !== null &&
        (!candidate ||
          !candidateHistoryMatches(candidate.row, closurePlan.expectedCurrentCandidate) ||
          candidate.candidateId === preflight.initialization.identity.candidateId)) ||
      (closurePlan.createAttempt.kind === "absent"
        ? createAttemptMarker !== null
        : closurePlan.createAttempt.kind === "prepared"
          ? !createAttemptMarker ||
            !("expectedConditionsDigest" in createAttemptMarker) ||
            createAttemptMarker.status !== "prepared" ||
            createAttemptMarker.rowVersion !== closurePlan.createAttempt.expectedMarkerVersion ||
            !samePayloadRef(createAttemptMarker.plan, closurePlan.createAttempt.plan) ||
            createAttemptMarker.exactPlanDigest !== closurePlan.createAttempt.exactPlanDigest
          : !createAttemptMarker ||
            !("expectedConditionsDigest" in createAttemptMarker) ||
            createAttemptMarker.status !== "excluded" ||
            !sameCommitExclusionReceipt(
              createAttemptMarker.negativeReceipt,
              closurePlan.createAttempt.receipt,
            ))
    )
      return { kind: "conflict", scheduleVersion };

    const row: CandidateInitializationClosureRow = {
      initialization: closurePlan.initialization,
      candidateId: preflight.initialization.identity.candidateId,
      key: preflight.initialization.basis.key,
      expiry: closurePlan.expiry,
      disposition: "not-created",
      candidateHistory: null,
      terminalCommitAttemptId: closurePlan.commitAttemptId,
      rowVersion: 1,
    };
    const receipt: AppliedTransition["receipt"] = {
      transitionId: closurePlan.transitionId,
      commitAttemptId: closurePlan.commitAttemptId,
      plan: record.planRef,
      exactPlanDigest: record.exactPlanDigest,
      status: "applied",
      resultingFence: nextFence,
      rowVersion: marker.rowVersion + 1,
      operationId: null,
      candidateMutation: null,
    };
    const nextMarker: CommitAttemptRow = {
      ...marker,
      status: "applied",
      positiveReceipt: receipt,
      negativeReceipt: null,
      rowVersion: marker.rowVersion + 1,
    };
    const nextScopeFence: ScopeFenceRow =
      scopeFenceValue && "fence" in scopeFenceValue
        ? {
            ...scopeFenceValue,
            fence: nextFence,
            rowVersion: scopeFenceValue.rowVersion + 1,
          }
        : { scopeKey, fence: nextFence, rowVersion: 1 };

    writeAuthorityRow(sql, scopeKey, row);
    writeAuthorityRow(sql, scopeKey, nextScopeFence);
    writeAuthorityRow(sql, scopeKey, nextMarker);
    return {
      kind: "applied",
      scheduleVersion,
      alarmAt,
      admission: null,
      commit: { kind: "applied", receipt },
      receipt,
      wakeEffect: null,
    };
  }

  async #applyCandidateMutationProgram(
    record: PreparedAuthorityProgram,
    marker: CommitAttemptRow,
    scheduleVersion: number,
    alarmAt: number | null,
  ): Promise<DoAlarmTransactionResult> {
    const plan = record.plan;
    const preflight = record.candidateMutationPreflight;

    if (
      plan.kind !== "transition" ||
      record.action !== "apply" ||
      !preflight ||
      (plan.plan.kind !== "create-admission-candidate" &&
        plan.plan.kind !== "advance-admission-candidate" &&
        plan.plan.kind !== "retire-admission-candidate" &&
        plan.plan.kind !== "retire-admission-candidate-wake" &&
        plan.plan.kind !== "link-admission-preparation" &&
        plan.plan.kind !== "expire-unaccepted-candidate")
    )
      return { kind: "unavailable" };

    const mutation = plan.plan;
    const sql = this.ctx.storage.sql;
    const scopeKey = plan.scopeKey;
    const expectedFence = mutation.expectedFence;
    const actualFence = scopeFence(sql, scopeKey);
    const scopeFenceValue = readScopeFenceRow(sql, scopeKey);
    const closure = readAuthorityRow(
      sql,
      scopeKey,
      "initialization-closure",
      sortKey("initialization-closure", preflight.candidate.candidateId),
    );
    const nextFence = expectedFence + 1;
    const candidate =
      mutation.kind === "create-admission-candidate"
        ? preflight.candidate.row
        : readCandidateById(sql, scopeKey, mutation.key, mutation.candidateId)?.row;
    const current = readCurrentCandidateByKey(
      sql,
      scopeKey,
      mutation.kind === "create-admission-candidate" ? mutation.key : mutation.key,
    );
    const revisionValue = readAuthorityRow(
      sql,
      scopeKey,
      "publication-revision",
      sortKey("publication-revision"),
    );
    const latestRevision =
      revisionValue && "currentRevision" in revisionValue ? revisionValue : null;
    let wakeChange: PreparedWakeScheduleChange | null | undefined;

    if (plan.doAlarmEffect === null) {
      wakeChange = record.addedWakeMemberships.length === 0 ? null : undefined;
    } else {
      wakeChange = prepareWakeScheduleChange(
        sql,
        scopeKey,
        plan.doAlarmEffect,
        record.addedWakeMemberships,
      );
    }

    if (
      actualFence === undefined ||
      actualFence !== expectedFence ||
      expectedFence >= Number.MAX_SAFE_INTEGER ||
      scopeFenceValue === undefined ||
      (scopeFenceValue &&
        "fence" in scopeFenceValue &&
        (!Number.isSafeInteger(scopeFenceValue.rowVersion) ||
          scopeFenceValue.rowVersion >= Number.MAX_SAFE_INTEGER)) ||
      marker.rowVersion >= Number.MAX_SAFE_INTEGER ||
      closure === undefined ||
      (mutation.kind !== "retire-admission-candidate-wake" && closure !== null) ||
      !candidate ||
      !latestRevision ||
      latestRevision.rowVersion < 1 ||
      ((mutation.kind === "create-admission-candidate" ||
        mutation.kind === "advance-admission-candidate" ||
        mutation.kind === "link-admission-preparation") &&
        latestRevision.currentRevision !== candidate.key.revision) ||
      (!current && mutation.kind !== "create-admission-candidate") ||
      (current &&
        mutation.kind !== "create-admission-candidate" &&
        current.candidateId !== candidate?.candidateId) ||
      wakeChange === undefined
    )
      return { kind: "conflict", scheduleVersion };

    if (mutation.kind === "create-admission-candidate") {
      const create = mutation;
      const currentKey = readAuthorityRow(
        sql,
        scopeKey,
        "key",
        sortKey("key", create.key.revision, create.key.keyDigest),
      );
      const baseReplacement =
        create.replacement.kind === "expired-initialization"
          ? create.replacement.base
          : create.replacement;

      if (baseReplacement.kind === "selected-reservation") return { kind: "unavailable" };
      const fullExpiryObservedAt = baseReplacement.kind === "full-expiry" ? Date.now() : null;

      if (
        create.scopeKey !== scopeKey ||
        create.publicationRevision !== latestRevision.currentRevision ||
        create.revisionAuthorityVersion !== latestRevision.rowVersion ||
        create.candidate.candidateId !== preflight.candidate.candidateId ||
        create.candidate.candidateSequence !== preflight.candidate.candidateSequence ||
        create.candidate.candidateCreateAttemptSequence !==
          create.physicalAttempt.physicalSequence ||
        create.candidate.rowVersion !== 1 ||
        create.candidate.fence !== nextFence ||
        create.candidate.state !== "prepared" ||
        create.candidate.expiry !== null ||
        create.candidate.wakeRetired !== (create.initialAlarmWake === null) ||
        create.candidate.lastMutation.mutationKind !== "create-candidate" ||
        create.candidate.lastMutation.mutationSequence !== 0 ||
        create.candidate.lastMutation.priorCandidateVersion !== null ||
        create.candidate.lastMutation.candidateRowVersion !== 1 ||
        create.candidate.lastMutation.transitionId !== create.transitionId ||
        create.candidate.lastMutation.commitAttemptId !== create.commitAttemptId ||
        create.physicalAttempt.transitionId !== create.transitionId ||
        create.physicalAttempt.commitAttemptId !== create.commitAttemptId ||
        create.candidate.candidateCreateTransitionId !== create.transitionId ||
        create.candidate.candidateCreateCommitAttemptId !== create.commitAttemptId ||
        !samePayloadRef(create.candidate.initialization, create.initialization) ||
        !samePayloadRef(create.candidate.envelope, preflight.candidate.row.envelope) ||
        currentKey === undefined ||
        !sameKeyAddress(create.candidate.key, create.key) ||
        !samePayloadRef(create.candidate.key.keyBytes, create.key.keyBytes) ||
        (baseReplacement.kind === "empty-key" &&
          (current !== null ||
            currentKey !== null ||
            baseReplacement.expectedCandidateVersion !== null ||
            baseReplacement.expectedKeyAssociationVersion !== null ||
            baseReplacement.expectedKeyEpoch !== null ||
            baseReplacement.priorCandidate !== null)) ||
        (baseReplacement.kind === "retired-candidate" &&
          (!current ||
            current.row.candidateId !== baseReplacement.priorCandidate?.candidateId ||
            current.row.candidateSequence !== baseReplacement.priorCandidate?.candidateSequence ||
            current.row.rowVersion !== baseReplacement.expectedCandidateVersion ||
            current.row.state !== "excluded" ||
            create.candidate.candidateSequence !==
              baseReplacement.priorCandidate.candidateSequence + 1 ||
            !current.row.wakeRetired ||
            !sameCandidateMutationLocator(
              current.row.lastMutation,
              baseReplacement.priorCandidate.lastMutation,
            ) ||
            currentKey !== null ||
            baseReplacement.expectedKeyAssociationVersion !== null ||
            baseReplacement.expectedKeyEpoch !== null)) ||
        (baseReplacement.kind === "full-expiry" &&
          (!current ||
            current.row.candidateId !== baseReplacement.priorCandidate.candidateId ||
            current.row.candidateSequence !== baseReplacement.priorCandidate.candidateSequence ||
            current.row.rowVersion !== baseReplacement.expectedCandidateVersion ||
            current.row.rowVersion !== baseReplacement.priorCandidate.candidateRowVersion ||
            current.row.candidateCreateCommitAttemptId !==
              baseReplacement.priorCandidate.candidateCreateCommitAttemptId ||
            current.row.operationId !== baseReplacement.fullExpiry.previousOperationId ||
            !samePayloadRef(current.row.key.keyBytes, create.key.keyBytes) ||
            current.row.state !== "accepted" ||
            create.candidate.candidateSequence !==
              baseReplacement.priorCandidate.candidateSequence + 1 ||
            !current.row.wakeRetired ||
            !sameCandidateMutationLocator(
              current.row.lastMutation,
              baseReplacement.priorCandidate.lastMutation,
            ) ||
            !currentKey ||
            !("keyEpoch" in currentKey) ||
            "kind" in currentKey ||
            !sameKeyAddress(baseReplacement.fullExpiry.key, create.key) ||
            !samePayloadRef(baseReplacement.fullExpiry.key.keyBytes, create.key.keyBytes) ||
            !sameKeyAddress(currentKey.key, baseReplacement.fullExpiry.key) ||
            !samePayloadRef(currentKey.key.keyBytes, baseReplacement.fullExpiry.key.keyBytes) ||
            currentKey.rowVersion !== baseReplacement.fullExpiry.expectedKeyRowVersion ||
            currentKey.keyEpoch !== baseReplacement.fullExpiry.expectedKeyEpoch ||
            currentKey.operationId !== baseReplacement.fullExpiry.previousOperationId ||
            currentKey.lookupUntil === null ||
            currentKey.lookupUntil.epochMs !==
              baseReplacement.fullExpiry.authoritativeLookupUntil.epochMs ||
            currentKey.lookupUntil.observationId !==
              baseReplacement.fullExpiry.authoritativeLookupUntil.observationId ||
            fullExpiryObservedAt === null ||
            !Number.isSafeInteger(fullExpiryObservedAt) ||
            fullExpiryObservedAt < baseReplacement.fullExpiry.authoritativeLookupUntil.epochMs ||
            baseReplacement.fullExpiry.expectedFence !== expectedFence)) ||
        (create.replacement.kind === "expired-initialization" &&
          !initializationClosureMatches(
            sql,
            scopeKey,
            create.replacement.priorInitialization.row,
          )) ||
        (create.initialAlarmWake === null
          ? plan.doAlarmEffect !== null || record.addedWakeMemberships.length !== 0
          : plan.doAlarmEffect === null ||
            plan.doAlarmEffect.remove.length !== 0 ||
            plan.doAlarmEffect.add.length !== 1 ||
            !sameWakeMembership(plan.doAlarmEffect.add[0]!, create.initialAlarmWake) ||
            record.addedWakeMemberships.length !== 1 ||
            !sameWakeMembership(
              record.addedWakeMemberships[0]!.membership,
              create.initialAlarmWake,
            ))
      )
        return { kind: "conflict", scheduleVersion };
    }

    if (mutation.kind === "advance-admission-candidate") {
      const alarmEvidence =
        mutation.mutation.phase === "alarm-confirmed" ? mutation.mutation.evidence : null;
      const actualWake =
        alarmEvidence === null
          ? null
          : readWakeMembershipById(sql, scopeKey, alarmEvidence.envelopeId);
      const alarmNow = Date.now();

      if (
        plan.doAlarmEffect !== null ||
        record.addedWakeMemberships.length !== 0 ||
        !alarmEvidence ||
        !actualWake ||
        candidate.initialAlarmWake === null ||
        !sameWakeMembership(actualWake, candidate.initialAlarmWake) ||
        alarmEvidence.provider !== "cloudflare" ||
        alarmEvidence.scheduleVersion !== scheduleVersion ||
        !Number.isSafeInteger(alarmNow) ||
        actualWake.dueAt > alarmNow ||
        (mutation.fixedDeadline !== null && alarmNow >= mutation.fixedDeadline.epochMs) ||
        mutation.mutation.phase !== "alarm-confirmed" ||
        mutation.mutation.provider !== "cloudflare" ||
        candidate.state !== mutation.expectedState ||
        (candidate.state !== "prepared" && candidate.state !== "carrier-unknown") ||
        candidate.rowVersion !== mutation.expectedCandidateVersion ||
        candidate.fence > expectedFence ||
        candidate.expiry !== null ||
        candidate.admissionPlan !== null ||
        candidate.initialAlarmWake === null ||
        candidate.rowVersion >= Number.MAX_SAFE_INTEGER ||
        candidate.lastMutation.mutationSequence + 1 !== mutation.mutationSequence ||
        mutation.mutation.evidence.provider !== "cloudflare" ||
        mutation.mutation.evidence.operationId !== candidate.operationId ||
        mutation.mutation.evidence.attemptId !== candidate.initialAttemptId ||
        mutation.mutation.evidence.envelopeId !== preflight.candidateEnvelope.candidateEnvelopeId ||
        mutation.mutation.evidence.queueStepId !== null ||
        mutation.mutation.evidence.scheduleVersion === null
      )
        return { kind: "conflict", scheduleVersion };
    }

    if (mutation.kind === "link-admission-preparation") {
      const linkedPreparation = preflight.preparation;

      if (
        !linkedPreparation ||
        candidate.state !== "carrier-confirmed" ||
        candidate.rowVersion !== mutation.expectedCandidateVersion ||
        candidate.fence > expectedFence ||
        candidate.expiry !== null ||
        candidate.admissionPlan !== null ||
        !candidate.handoffEvidence ||
        !staticAuthorityPolicy.sameProviderEvidence(
          candidate.handoffEvidence,
          mutation.expectedCarrier,
        ) ||
        candidate.candidateId !== mutation.candidateId ||
        candidate.admissionAttemptSequence !== mutation.expectedAdmissionAttemptSequence ||
        linkedPreparation.expectedCandidateVersion !== candidate.rowVersion ||
        linkedPreparation.expectedFence !== expectedFence ||
        linkedPreparation.candidateId !== candidate.candidateId ||
        linkedPreparation.operationId !== candidate.operationId ||
        linkedPreparation.attemptId !== candidate.initialAttemptId ||
        linkedPreparation.transitionId !== mutation.admissionTransitionId ||
        linkedPreparation.commitAttemptId !== mutation.admissionCommitAttemptId ||
        candidate.rowVersion >= Number.MAX_SAFE_INTEGER ||
        candidate.lastMutation.mutationSequence + 1 !== mutation.mutationSequence
      )
        return { kind: "conflict", scheduleVersion };
    }

    if (mutation.kind === "expire-unaccepted-candidate") {
      const expiry = mutation.expiry;
      const noWakeChange = plan.doAlarmEffect === null && record.addedWakeMemberships.length === 0;
      const expectedAdmissionPlanMatches =
        mutation.expectedAdmissionPlan === null
          ? candidate.admissionPlan === null
          : samePayloadRef(candidate.admissionPlan, mutation.expectedAdmissionPlan);
      let absentAdmissionMarker = true;

      if (mutation.admissionFence !== null) {
        const admissionMarker = readAuthorityRow(
          sql,
          scopeKey,
          "commit-attempt",
          sortKey(
            "commit-attempt",
            mutation.admissionFence.admission.currentAdmissionCommitAttemptId,
          ),
        );

        absentAdmissionMarker =
          mutation.admissionFence.expectedAdmissionMarkerVersion === null &&
          admissionMarker === null;
      }

      let priorRetirementMatches = mutation.priorRetirement === null;

      if (mutation.priorRetirement !== null) {
        const priorMarkerValue = readAuthorityRow(
          sql,
          scopeKey,
          "commit-attempt",
          sortKey("commit-attempt", mutation.priorRetirement.commitAttemptId),
        );

        priorRetirementMatches =
          !!priorMarkerValue &&
          staticAuthorityPayloadCodec.isCommitAttemptRow(priorMarkerValue) &&
          priorMarkerValue.status === "applied" &&
          priorMarkerValue.positiveReceipt !== null &&
          "candidateId" in priorMarkerValue.positiveReceipt &&
          sameCandidateMutationReceipt(
            priorMarkerValue.positiveReceipt as CandidateMutationReceipt,
            mutation.priorRetirement,
          );
      }

      if (
        !noWakeChange ||
        mutation.expectedClosureVersion !== null ||
        !mutation.preserveAlarmWake ||
        !sameCandidateMutationLocator(candidate.lastMutation, mutation.expectedLastMutation) ||
        candidate.rowVersion !== mutation.expectedCandidateVersion ||
        candidate.state !== mutation.expectedState ||
        candidate.expiry !== null ||
        !expectedAdmissionPlanMatches ||
        !priorRetirementMatches ||
        !absentAdmissionMarker ||
        !samePayloadRef(candidate.initialization, expiry.initialization) ||
        !samePayloadRef(candidate.regenerationRequestAnchor, expiry.requestAnchor) ||
        expiry.operationId !== candidate.operationId ||
        expiry.outcome !== "timed-out-before-admission" ||
        expiry.observedAt.epochMs < expiry.fixedDeadline.epochMs ||
        mutation.regenerationRequestAnchor === null ||
        mutation.fixedDeadline?.epochMs !== expiry.fixedDeadline.epochMs ||
        mutation.fixedDeadline?.observationId !== expiry.fixedDeadline.observationId ||
        candidate.rowVersion >= Number.MAX_SAFE_INTEGER ||
        candidate.lastMutation.mutationSequence + 1 !== mutation.mutationSequence
      )
        return { kind: "conflict", scheduleVersion };
    }

    if (mutation.kind === "retire-admission-candidate") {
      const attemptMarker = readAuthorityRow(
        sql,
        scopeKey,
        "commit-attempt",
        sortKey("commit-attempt", mutation.excludedAttempt.commitAttemptId),
      );
      const receipt =
        attemptMarker &&
        "expectedConditionsDigest" in attemptMarker &&
        attemptMarker.scopeKey === scopeKey &&
        attemptMarker.commitAttemptId === mutation.excludedAttempt.commitAttemptId
          ? attemptMarker.negativeReceipt
          : null;

      if (
        plan.doAlarmEffect !== null ||
        record.addedWakeMemberships.length !== 0 ||
        mutation.expectedClosureVersion !== null ||
        !mutation.preserveAlarmWake ||
        candidate.state !== "admission-plan-ready" ||
        candidate.rowVersion !== mutation.expectedCandidateVersion ||
        candidate.expiry !== null ||
        !sameCandidateMutationLocator(candidate.lastMutation, mutation.expectedLastMutation) ||
        candidate.rowVersion !== mutation.expectedCandidateVersion ||
        !samePayloadRef(candidate.admissionPlan, mutation.expectedPreparation) ||
        candidate.admissionCommitAttemptId !== mutation.expectedAdmissionCommitAttemptId ||
        mutation.admissionIdentity.candidateId !== candidate.candidateId ||
        mutation.admissionIdentity.currentAdmissionCommitAttemptId !==
          mutation.excludedAttempt.commitAttemptId ||
        !samePayloadRef(mutation.admissionIdentity.linkedPreparation, candidate.admissionPlan) ||
        !attemptMarker ||
        !("expectedConditionsDigest" in attemptMarker) ||
        attemptMarker.status !== "excluded" ||
        receipt === null ||
        !samePayloadRef(attemptMarker.plan, mutation.excludedAttempt.plan) ||
        attemptMarker.exactPlanDigest !== mutation.excludedAttempt.exactPlanDigest ||
        !sameCommitExclusionReceipt(receipt, mutation.excludedAttempt) ||
        candidate.rowVersion >= Number.MAX_SAFE_INTEGER ||
        candidate.lastMutation.mutationSequence + 1 !== mutation.mutationSequence ||
        (mutation.expiry !== null &&
          (mutation.expiry.observedAt.epochMs < mutation.expiry.fixedDeadline.epochMs ||
            !samePayloadRef(candidate.initialization, mutation.expiry.initialization) ||
            !samePayloadRef(candidate.regenerationRequestAnchor, mutation.expiry.requestAnchor)))
      )
        return { kind: "conflict", scheduleVersion };
    }

    if (mutation.kind === "retire-admission-candidate-wake") {
      const currentWakeId = preflight.initialWakeEnvelopeId;
      const closureRow = closure && "disposition" in closure ? closure : null;

      if (
        plan.doAlarmEffect === null ||
        mutation.expectedWakeRetired !== false ||
        mutation.expectedState !== "excluded" ||
        candidate.state !== "excluded" ||
        candidate.wakeRetired !== false ||
        candidate.rowVersion !== mutation.expectedCandidateVersion ||
        candidate.initialAlarmWake === null ||
        !sameWakeMembership(candidate.initialAlarmWake, mutation.wake) ||
        plan.doAlarmEffect.add.length !== 0 ||
        plan.doAlarmEffect.remove.length !== 1 ||
        plan.doAlarmEffect.remove[0] !== currentWakeId ||
        mutation.expectedScheduleVersion !== scheduleVersion ||
        plan.doAlarmEffect.expectedScheduleVersion !== scheduleVersion ||
        record.addedWakeMemberships.length !== 0 ||
        (candidate.expiry === null
          ? closure !== null
          : !closureRow ||
            closureRow.disposition !== "candidate-expired" ||
            closureRow.candidateId !== candidate.candidateId ||
            !samePayloadRef(closureRow.initialization, candidate.initialization) ||
            !sameExpiryEvidence(closureRow.expiry, candidate.expiry) ||
            !closureRow.candidateHistory ||
            closureRow.candidateHistory.candidateId !== candidate.candidateId ||
            closureRow.candidateHistory.candidateSequence !== candidate.candidateSequence ||
            closureRow.candidateHistory.candidateRowVersion !== candidate.rowVersion ||
            closureRow.candidateHistory.candidateCreateCommitAttemptId !==
              candidate.candidateCreateCommitAttemptId ||
            !sameCandidateMutationLocator(
              closureRow.candidateHistory.lastMutation,
              candidate.lastMutation,
            ) ||
            closureRow.terminalCommitAttemptId !==
              closureRow.candidateHistory.lastMutation.commitAttemptId) ||
        candidate.rowVersion >= Number.MAX_SAFE_INTEGER ||
        candidate.lastMutation.mutationSequence + 1 !== mutation.mutationSequence
      )
        return { kind: "conflict", scheduleVersion };
    }

    if (
      mutation.kind !== "create-admission-candidate" &&
      !sameKeyAddress(candidate.key, mutation.key)
    )
      return { kind: "conflict", scheduleVersion };

    let nextCandidate: AdmissionCandidateRow;
    let mutationKind: CandidateMutationReceipt["mutationKind"];
    let mutationSequence: number;

    if (mutation.kind === "create-admission-candidate") {
      nextCandidate = mutation.candidate;
      mutationKind = "create-candidate";
      mutationSequence = 0;
    } else {
      const identity = staticAuthorityPolicy.deriveCandidateMutationIdentity({
        scopeKey,
        publicationRevision: mutation.key.revision,
        candidateId: mutation.candidateId,
        expectedCandidateVersion: mutation.expectedCandidateVersion,
        mutationSequence: mutation.mutationSequence,
      });

      if (
        identity.transitionId !== mutation.transitionId ||
        identity.commitAttemptId !== mutation.commitAttemptId
      )
        return { kind: "conflict", scheduleVersion };

      let nextState = candidate.state;
      let nextAdmissionPlan = candidate.admissionPlan;
      let nextAdmissionAttemptSequence = candidate.admissionAttemptSequence;
      let nextAdmissionTransitionId = candidate.admissionTransitionId;
      let nextAdmissionCommitAttemptId = candidate.admissionCommitAttemptId;
      let nextHandoffEvidence = candidate.handoffEvidence;

      if (mutation.kind === "advance-admission-candidate") {
        if (mutation.mutation.phase !== "alarm-confirmed")
          return { kind: "conflict", scheduleVersion };

        nextState = "carrier-confirmed";
        nextHandoffEvidence = mutation.mutation.evidence;
        mutationKind = "confirm-alarm-carrier";
      } else if (mutation.kind === "link-admission-preparation") {
        nextState = "admission-plan-ready";
        nextAdmissionPlan = mutation.preparation;
        nextAdmissionAttemptSequence = mutation.nextAdmissionAttemptSequence;
        nextAdmissionTransitionId = mutation.admissionTransitionId;
        nextAdmissionCommitAttemptId = mutation.admissionCommitAttemptId;
        mutationKind = "link-preparation";
      } else if (mutation.kind === "expire-unaccepted-candidate") {
        nextState = "excluded";
        mutationKind = "expire-candidate";
      } else if (mutation.kind === "retire-admission-candidate") {
        nextState = "excluded";
        mutationKind = "retire-candidate";
      } else {
        nextState = "excluded";
        mutationKind = "retire-candidate-wake";
      }

      mutationSequence = mutation.mutationSequence;
      nextCandidate = {
        ...candidate,
        state: nextState,
        admissionPlan: nextAdmissionPlan,
        admissionAttemptSequence: nextAdmissionAttemptSequence,
        admissionTransitionId: nextAdmissionTransitionId,
        admissionCommitAttemptId: nextAdmissionCommitAttemptId,
        handoffEvidence: nextHandoffEvidence,
        expiry:
          mutation.kind === "expire-unaccepted-candidate" ||
          mutation.kind === "retire-admission-candidate"
            ? mutation.expiry
            : candidate.expiry,
        wakeRetired:
          mutation.kind === "retire-admission-candidate-wake" ? true : candidate.wakeRetired,
        fence: nextFence,
        rowVersion: candidate.rowVersion + 1,
        lastMutation: {
          mutationKind,
          mutationSequence,
          priorCandidateVersion: candidate.rowVersion,
          candidateRowVersion: candidate.rowVersion + 1,
          transitionId: mutation.transitionId,
          commitAttemptId: mutation.commitAttemptId,
        },
      };
    }

    const receipt: CandidateMutationReceipt = {
      expiry: nextCandidate.expiry,
      transitionId: mutation.transitionId,
      commitAttemptId: mutation.commitAttemptId,
      mutationKind,
      mutationSequence,
      plan: record.planRef,
      exactPlanDigest: record.exactPlanDigest,
      candidateId: nextCandidate.candidateId,
      candidateRowVersion: nextCandidate.rowVersion,
      candidateState: nextCandidate.state,
      resultingFence: nextFence,
    };
    const nextMarker: CommitAttemptRow = {
      ...marker,
      status: "applied",
      positiveReceipt: receipt,
      negativeReceipt: null,
      rowVersion: marker.rowVersion + 1,
    };
    const nextScopeFence: ScopeFenceRow =
      scopeFenceValue && "fence" in scopeFenceValue
        ? {
            ...scopeFenceValue,
            fence: nextFence,
            rowVersion: scopeFenceValue.rowVersion + 1,
          }
        : { scopeKey, fence: nextFence, rowVersion: 1 };

    writeAuthorityRow(sql, scopeKey, nextCandidate);

    if (
      (mutation.kind === "expire-unaccepted-candidate" ||
        (mutation.kind === "retire-admission-candidate" && mutation.expiry !== null)) &&
      nextCandidate.expiry !== null
    ) {
      const candidateHistory = {
        candidateId: nextCandidate.candidateId,
        candidateSequence: nextCandidate.candidateSequence,
        candidateRowVersion: nextCandidate.rowVersion,
        candidateCreateCommitAttemptId: nextCandidate.candidateCreateCommitAttemptId,
        lastMutation: nextCandidate.lastMutation,
      };
      const terminalClosure: CandidateInitializationClosureRow = {
        initialization: nextCandidate.initialization,
        candidateId: nextCandidate.candidateId,
        key: nextCandidate.key,
        expiry: nextCandidate.expiry,
        disposition: "candidate-expired",
        candidateHistory,
        terminalCommitAttemptId: mutation.commitAttemptId,
        rowVersion: 1,
      };

      writeAuthorityRow(sql, scopeKey, terminalClosure);
    }

    writeAuthorityRow(sql, scopeKey, nextScopeFence);
    writeAuthorityRow(sql, scopeKey, nextMarker);
    if (wakeChange) await commitWakeScheduleChange(this.ctx.storage, sql, scopeKey, wakeChange);

    const resultingScheduleVersion = wakeChange?.nextScheduleVersion ?? scheduleVersion;
    const resultingAlarmAt = wakeChange ? wakeChange.nextAlarmAt : alarmAt;
    const wakeEffect =
      wakeChange && wakeChange.additions.length === 1 && wakeChange.nextAlarmAt !== null
        ? {
            membership: wakeChange.additions[0]!.membership,
            scheduleVersion: wakeChange.nextScheduleVersion,
            alarmAt: wakeChange.nextAlarmAt,
          }
        : null;

    return {
      kind: "applied",
      scheduleVersion: resultingScheduleVersion,
      alarmAt: resultingAlarmAt,
      admission: null,
      commit: { kind: "candidate-mutated", receipt },
      receipt,
      wakeEffect,
    };
  }

  async #applyAdmissionProgram(
    record: PreparedAuthorityProgram,
    marker: CommitAttemptRow,
    scheduleVersion: number,
  ): Promise<DoAlarmTransactionResult> {
    const plan = record.plan;
    const preflight = record.admissionPreflight;
    const projection = record.initialSelectorProjection;

    if (
      plan.kind !== "admission" ||
      record.action !== "apply" ||
      !preflight ||
      !projection ||
      plan.doAlarmEffect === null ||
      plan.plan.wake.provider !== "cloudflare" ||
      plan.plan.wake.atomicWake === null ||
      plan.doAlarmEffect.add.length !== 1 ||
      !sameWakeMembership(plan.doAlarmEffect.add[0]!, plan.plan.wake.atomicWake) ||
      record.addedWakeMemberships.length !== 1 ||
      !sameWakeMembership(record.addedWakeMemberships[0]!.membership, plan.plan.wake.atomicWake)
    )
      return { kind: "unavailable" };

    const sql = this.ctx.storage.sql;
    const admission = plan.plan;
    const scopeKey = plan.scopeKey;
    const candidate = readCandidateById(sql, scopeKey, admission.key, admission.candidateId);
    const currentCandidate = readCurrentCandidateByKey(sql, scopeKey, admission.key);
    const actualFence = scopeFence(sql, scopeKey);
    const revisionValue = readAuthorityRow(
      sql,
      scopeKey,
      "publication-revision",
      sortKey("publication-revision"),
    );
    const supersededRevision = readAuthorityRow(
      sql,
      scopeKey,
      "superseded-revision",
      sortKey("superseded-revision", admission.publicationRevision),
    );
    const keyValue = readAuthorityRow(
      sql,
      scopeKey,
      "key",
      sortKey("key", admission.key.revision, admission.key.keyDigest),
    );
    const operationValue = readOperationRow(sql, scopeKey, admission.operationId);
    const attemptValue = readAuthorityRow(
      sql,
      scopeKey,
      "attempt",
      sortKey("attempt", admission.operationId, admission.initialAttemptId),
    );
    const retryValue = readAuthorityRow(
      sql,
      scopeKey,
      "regeneration-retry-state",
      sortKey("regeneration-retry-state", admission.operationId),
    );
    const intentValue = readAuthorityRow(
      sql,
      scopeKey,
      "effective-intent",
      sortKey("effective-intent", admission.operationId),
    );
    const progressValue = readAuthorityRow(
      sql,
      scopeKey,
      "selector-progress",
      sortKey("selector-progress", admission.operationId, preflight.manifest.selectorSetId),
    );
    const closureValue = readAuthorityRow(
      sql,
      scopeKey,
      "initialization-closure",
      sortKey("initialization-closure", admission.candidateId),
    );
    const candidateWake = preflight.candidate.row.initialAlarmWake;
    const candidateWakeEnvelopeId = candidateWake === null ? null : preflight.initialWakeEnvelopeId;
    const wakeEffect = prepareWakeScheduleChange(
      sql,
      scopeKey,
      plan.doAlarmEffect,
      record.addedWakeMemberships,
    );
    const revision = revisionValue && "currentRevision" in revisionValue ? revisionValue : null;
    const nextFence = admission.expectedFence + 1;
    const scopeFenceValue = readScopeFenceRow(sql, scopeKey);

    if (
      actualFence === undefined ||
      actualFence !== admission.expectedFence ||
      admission.expectedFence >= Number.MAX_SAFE_INTEGER ||
      scopeFenceValue === undefined ||
      (scopeFenceValue &&
        "fence" in scopeFenceValue &&
        (!Number.isSafeInteger(scopeFenceValue.rowVersion) ||
          scopeFenceValue.rowVersion >= Number.MAX_SAFE_INTEGER)) ||
      !candidate ||
      !currentCandidate ||
      currentCandidate.candidateId !== admission.candidateId ||
      currentCandidate.candidateSequence !== candidate.candidateSequence ||
      currentCandidate.row.rowVersion !== candidate.row.rowVersion ||
      candidate.candidateId !== preflight.candidate.candidateId ||
      candidate.row.rowVersion !== admission.candidateEffect.expectedCandidateVersion ||
      candidate.row.fence > admission.expectedFence ||
      candidate.row.state !== "admission-plan-ready" ||
      candidate.row.expiry !== null ||
      candidate.row.wakeRetired !== (candidateWake === null) ||
      !sameCandidateMutationLocator(
        candidate.row.lastMutation,
        admission.candidateEffect.expectedLastMutation,
      ) ||
      !samePayloadRef(candidate.row.admissionPlan, admission.admissionPreparation) ||
      !samePayloadRef(candidate.row.initialization, admission.candidateEffect.initialization) ||
      candidate.row.operationId !== admission.operationId ||
      candidate.row.initialAttemptId !== admission.initialAttemptId ||
      candidate.row.admissionTransitionId !==
        admission.candidateEffect.expectedAdmissionTransitionId ||
      candidate.row.admissionCommitAttemptId !==
        admission.candidateEffect.expectedAdmissionCommitAttemptId ||
      !samePayloadRef(candidate.row.canonicalIntent, admission.canonicalIntent) ||
      !samePayloadRef(candidate.row.selectorManifest, admission.selectorManifest) ||
      (candidate.row.initialAlarmWake === null) !==
        (admission.candidateEffect.expectedInitialAlarmWake === null) ||
      (candidate.row.initialAlarmWake !== null &&
        admission.candidateEffect.expectedInitialAlarmWake !== null &&
        !sameWakeMembership(
          candidate.row.initialAlarmWake,
          admission.candidateEffect.expectedInitialAlarmWake,
        )) ||
      (candidateWakeEnvelopeId !== null &&
        !plan.doAlarmEffect.remove.includes(candidateWakeEnvelopeId)) ||
      wakeEffect === undefined ||
      wakeEffect.expectedScheduleVersion !== scheduleVersion ||
      plan.doAlarmEffect.expectedScheduleVersion !== scheduleVersion ||
      revisionValue === null ||
      !revision ||
      revision.currentRevision !== admission.publicationRevision ||
      revision.rowVersion !== admission.expectedRevisionRowVersion ||
      revision.rowVersion !== admission.revisionAuthorityVersion ||
      supersededRevision === undefined ||
      supersededRevision !== null ||
      !sameKeyAddress(candidate.row.key, admission.key) ||
      keyValue === undefined ||
      operationValue === undefined ||
      operationValue !== null ||
      attemptValue === undefined ||
      attemptValue !== null ||
      retryValue === undefined ||
      retryValue !== null ||
      intentValue === undefined ||
      intentValue !== null ||
      progressValue === undefined ||
      progressValue !== null ||
      closureValue === undefined ||
      closureValue !== null ||
      !staticAuthorityPolicy.validateAdmissionKeyAssociation(admission, {
        key: admission.key,
        keyEpoch: admission.nextKeyEpoch,
        canonicalIntentDigest: admission.canonicalIntent.digest,
        operationId: admission.operationId,
        phase: "accepted-initial",
        acceptedClockBinding: {
          operationId: admission.operationId,
          attemptId: admission.initialAttemptId,
          acceptedAt: admission.acceptedClockBinding.acceptedAt,
          fixedDeadline: admission.acceptedClockBinding.fixedDeadline,
          durableRowVersion: 1,
        },
        initialSettlement: null,
        latestOutcome: null,
        lookupUntil: null,
        rowVersion: 1,
      }) ||
      admission.nextKeyEpoch !==
        staticAuthorityPolicy.deriveAdmissionKeyEpoch(admission.key, admission.transitionId) ||
      (admission.expectedKeyRowVersion === null
        ? keyValue !== null || admission.expectedKeyEpoch !== null || admission.replacement !== null
        : !keyValue ||
          !("keyEpoch" in keyValue) ||
          "kind" in keyValue ||
          keyValue.rowVersion !== admission.expectedKeyRowVersion ||
          keyValue.keyEpoch !== admission.expectedKeyEpoch ||
          admission.replacement === null ||
          admission.replacementOf !== admission.replacement.previousOperationId ||
          !sameKeyAddress(admission.replacement.key, admission.key) ||
          admission.replacement.expectedKeyRowVersion !== keyValue.rowVersion ||
          admission.replacement.expectedKeyEpoch !== keyValue.keyEpoch ||
          admission.replacement.expectedFence !== admission.expectedFence ||
          keyValue.operationId !== admission.replacement.previousOperationId ||
          keyValue.lookupUntil === null ||
          keyValue.lookupUntil.epochMs !== admission.replacement.authoritativeLookupUntil.epochMs ||
          keyValue.lookupUntil.observationId !==
            admission.replacement.authoritativeLookupUntil.observationId) ||
      (admission.replacement === null && admission.replacementOf !== null) ||
      admission.acceptedClockBinding.operationId !== admission.operationId ||
      admission.acceptedClockBinding.attemptId !== admission.initialAttemptId ||
      admission.acceptedClockBinding.source !== "initial-admission" ||
      admission.acceptedClockObservation.clockId !== "trusted-local-policy-clock" ||
      admission.acceptedClockObservation.observedAt !==
        admission.acceptedClockBinding.acceptedAt.epochMs ||
      !Number.isSafeInteger(admission.acceptedClockBinding.acceptedAt.epochMs) ||
      admission.acceptedClockBinding.acceptedAt.observationId.length === 0 ||
      admission.candidateEffect.nextState !== "accepted" ||
      admission.candidateEffect.nextWakeRetired !== true ||
      admission.candidateEffect.mutationSequence !==
        candidate.row.lastMutation.mutationSequence + 1 ||
      candidate.row.rowVersion >= Number.MAX_SAFE_INTEGER ||
      marker.rowVersion >= Number.MAX_SAFE_INTEGER ||
      (keyValue && "keyEpoch" in keyValue && keyValue.rowVersion >= Number.MAX_SAFE_INTEGER) ||
      projection.effectiveIntent.operationId !== admission.operationId ||
      projection.effectiveIntent.indexState !== "pending" ||
      projection.effectiveIntent.rowVersion !== 1 ||
      projection.effectiveIntent.cutoffFence !== nextFence ||
      projection.progress.operationId !== admission.operationId ||
      projection.progress.selectorSetId !== preflight.manifest.selectorSetId ||
      projection.progress.manifestDigest !== preflight.manifest.canonicalDigest ||
      projection.progress.nextSequence !== 1 ||
      projection.progress.nextCursor !== null ||
      projection.progress.coveredCount !== 0 ||
      projection.progress.progressVersion !== 0 ||
      projection.progress.fence !== nextFence ||
      projection.progress.rowVersion !== 1
    )
      return { kind: "conflict", scheduleVersion };

    if (
      admission.initialNextRecoverySequence !== 1 ||
      (preflight.canonicalIntent.operationKind === "invalidate" &&
        preflight.canonicalIntent.requiredPurge === "required") !==
        (admission.invalidationPurgeCapture !== null) ||
      (admission.invalidationPurgeCapture !== null &&
        (admission.invalidationPurgeCapture.scopeFence !== admission.expectedFence ||
          admission.invalidationPurgeCapture.scopeFence !== actualFence ||
          admission.invalidationPurgeCapture.candidateId !== candidate.row.candidateId ||
          admission.invalidationPurgeCapture.expectedCandidateVersion !==
            candidate.row.rowVersion ||
          !samePayloadRef(
            admission.invalidationPurgeCapture.linkedPreparation,
            candidate.row.admissionPlan,
          ) ||
          !samePayloadRef(
            admission.invalidationPurgeCapture.selectorManifest,
            candidate.row.selectorManifest,
          )))
    )
      return { kind: "conflict", scheduleVersion };

    const acceptedClockRef = {
      operationId: admission.operationId,
      attemptId: admission.initialAttemptId,
      acceptedAt: admission.acceptedClockBinding.acceptedAt,
      fixedDeadline: admission.acceptedClockBinding.fixedDeadline,
      durableRowVersion: 1,
    } as const;
    const operation: OperationRow = {
      scopeKey,
      operationId: admission.operationId,
      key: admission.key,
      regenerationRequestAnchor: admission.regenerationRequestAnchor,
      canonicalIntent: admission.canonicalIntent,
      selectorManifest: admission.selectorManifest,
      operationKind: preflight.canonicalIntent.operationKind,
      freshness: preflight.canonicalIntent.freshness,
      requiredPurge: preflight.canonicalIntent.requiredPurge,
      invalidationPurgePlan: admission.invalidationPurgeCapture === null ? null : record.planRef,
      acceptedClockBinding: acceptedClockRef,
      phase: "accepted-initial",
      initialAttemptId: admission.initialAttemptId,
      activeRecoveryAttempt: null,
      nextRecoverySequence: admission.initialNextRecoverySequence,
      initialSettlement: null,
      latestOutcome: null,
      rowVersion: 1,
    };
    const attempt: AttemptRow = {
      operationId: admission.operationId,
      attemptId: admission.initialAttemptId,
      kind: "initial",
      clock: acceptedClockRef,
      phase: "accepted-initial",
      ownerEpoch: 1,
      progressVersion: 0,
      rowVersion: 1,
    };
    const previousKey = keyValue && "keyEpoch" in keyValue ? keyValue : null;
    const nextKey: KeyAssociationRow = {
      key: admission.key,
      keyEpoch: admission.nextKeyEpoch,
      canonicalIntentDigest: preflight.canonicalIntentDigest,
      operationId: admission.operationId,
      phase: "accepted-initial",
      acceptedClockBinding: acceptedClockRef,
      initialSettlement: null,
      latestOutcome: null,
      lookupUntil: null,
      rowVersion: previousKey ? previousKey.rowVersion + 1 : 1,
    };

    if (!staticAuthorityPolicy.validateAdmissionKeyAssociation(admission, nextKey))
      return { kind: "conflict", scheduleVersion };

    const nextCandidate: AdmissionCandidateRow = {
      ...candidate.row,
      admissionCommitAttemptId: admission.candidateEffect.nextAdmissionCommitAttemptId,
      state: admission.candidateEffect.nextState,
      wakeRetired: admission.candidateEffect.nextWakeRetired,
      fence: nextFence,
      rowVersion: candidate.row.rowVersion + 1,
      lastMutation: {
        mutationKind: "admit-candidate",
        mutationSequence: admission.candidateEffect.mutationSequence,
        priorCandidateVersion: candidate.row.rowVersion,
        candidateRowVersion: candidate.row.rowVersion + 1,
        transitionId: admission.transitionId,
        commitAttemptId: admission.commitAttemptId,
      },
    };
    const candidateMutation: CandidateMutationReceipt = {
      expiry: null,
      transitionId: admission.transitionId,
      commitAttemptId: admission.commitAttemptId,
      mutationKind: "admit-candidate",
      mutationSequence: admission.candidateEffect.mutationSequence,
      plan: record.planRef,
      exactPlanDigest: record.exactPlanDigest,
      candidateId: admission.candidateId,
      candidateRowVersion: nextCandidate.rowVersion,
      candidateState: nextCandidate.state,
      resultingFence: nextFence,
    };
    const receipt: AdmissionTransitionReceipt = {
      transitionId: admission.transitionId,
      commitAttemptId: admission.commitAttemptId,
      plan: record.planRef,
      exactPlanDigest: record.exactPlanDigest,
      status: "applied",
      resultingFence: nextFence,
      rowVersion: marker.rowVersion + 1,
      operationId: admission.operationId,
      candidateMutation,
    };
    const nextMarker: CommitAttemptRow = {
      ...marker,
      status: "applied",
      positiveReceipt: receipt,
      negativeReceipt: null,
      rowVersion: marker.rowVersion + 1,
    };
    const nextScopeFence: ScopeFenceRow =
      scopeFenceValue && "fence" in scopeFenceValue
        ? {
            ...scopeFenceValue,
            fence: nextFence,
            rowVersion: scopeFenceValue.rowVersion + 1,
          }
        : { scopeKey, fence: nextFence, rowVersion: 1 };

    if (admission.initialRetryState !== null && admission.initialRetryState.rowVersion !== 1)
      return { kind: "conflict", scheduleVersion };

    writeAuthorityRow(sql, scopeKey, nextCandidate);
    writeAuthorityRow(sql, scopeKey, nextKey);
    writeAuthorityRow(sql, scopeKey, operation);
    writeAuthorityRow(sql, scopeKey, attempt);
    writeAuthorityRow(sql, scopeKey, projection.effectiveIntent);
    writeAuthorityRow(sql, scopeKey, projection.progress);

    if (admission.initialRetryState !== null)
      writeAuthorityRow(sql, scopeKey, admission.initialRetryState);

    writeAuthorityRow(sql, scopeKey, nextScopeFence);
    writeAuthorityRow(sql, scopeKey, nextMarker);
    await commitWakeScheduleChange(this.ctx.storage, sql, scopeKey, wakeEffect);

    const result: AdmissionAcceptedResult = {
      kind: "accepted",
      operation,
      receipt,
    };

    return {
      kind: "applied",
      scheduleVersion: wakeEffect.nextScheduleVersion,
      alarmAt: wakeEffect.nextAlarmAt,
      admission: result,
      commit: { kind: "applied", receipt },
      receipt,
      wakeEffect:
        wakeEffect.additions.length === 1 && wakeEffect.nextAlarmAt !== null
          ? {
              membership: wakeEffect.additions[0]!.membership,
              scheduleVersion: wakeEffect.nextScheduleVersion,
              alarmAt: wakeEffect.nextAlarmAt,
            }
          : null,
    };
  }

  async #applyNativeTransitionProgram(
    record: PreparedAuthorityProgram,
    marker: CommitAttemptRow,
    scheduleVersion: number,
    alarmAt: number | null,
  ): Promise<DoAlarmTransactionResult> {
    const plan = record.plan;
    const preflight = record.nativeTransitionPreflight;

    if (plan.kind !== "transition" || record.action !== "apply" || !preflight)
      return { kind: "unavailable" };

    const transition = plan.plan;
    const scopeKey = plan.scopeKey;
    const sql = this.ctx.storage.sql;
    const actualFence = scopeFence(sql, scopeKey);
    const scopeFenceValue = readScopeFenceRow(sql, scopeKey);
    const schedule = readWakeSchedule(sql, scopeKey);
    const scheduleVersionNow = schedule?.schedule_version ?? 0;
    const alarmAtNow = schedule?.earliest_due_at ?? null;
    const wakeChange =
      plan.doAlarmEffect === null
        ? record.addedWakeMemberships.length === 0
          ? null
          : undefined
        : prepareWakeScheduleChange(sql, scopeKey, plan.doAlarmEffect, record.addedWakeMemberships);

    if (
      actualFence === undefined ||
      actualFence !== (marker.expectedFence ?? actualFence) ||
      scopeFenceValue === undefined ||
      (scopeFenceValue &&
        "fence" in scopeFenceValue &&
        (!Number.isSafeInteger(scopeFenceValue.rowVersion) ||
          scopeFenceValue.rowVersion >= Number.MAX_SAFE_INTEGER)) ||
      marker.rowVersion >= Number.MAX_SAFE_INTEGER ||
      wakeChange === undefined ||
      schedule === undefined ||
      scheduleVersionNow !== scheduleVersion ||
      alarmAtNow !== alarmAt
    )
      return { kind: "conflict", scheduleVersion };

    if (transition.kind === "prepare-external-step") {
      if (
        preflight.kind !== "external-step-preparation" ||
        plan.doAlarmEffect !== null ||
        record.addedWakeMemberships.length !== 0 ||
        transition.expectedRowVersion !== null
      )
        return { kind: "unavailable" };

      const { operation, attempt } = preflight.value;
      const currentOperation = readOperationRow(sql, scopeKey, transition.address.operationId);
      const currentAttempt = readAuthorityRow(
        sql,
        scopeKey,
        "attempt",
        sortKey("attempt", transition.address.operationId, transition.address.attemptId),
      );
      const existingStep = readAuthorityRow(
        sql,
        scopeKey,
        "external-step",
        sortKey("external-step", transition.stepId),
      );

      if (
        !currentOperation ||
        !("initialAttemptId" in currentOperation) ||
        !currentAttempt ||
        !("ownerEpoch" in currentAttempt) ||
        currentOperation.rowVersion !== operation.rowVersion ||
        currentAttempt.rowVersion !== attempt.rowVersion ||
        currentOperation.operationId !== operation.operationId ||
        currentAttempt.attemptId !== transition.address.attemptId ||
        existingStep !== null
      )
        return { kind: "conflict", scheduleVersion };

      const step: ExternalStepRow = {
        stepId: transition.stepId,
        address: transition.address,
        exactRequest: transition.exactRequest,
        exactTargetDigest: transition.exactTargetDigest,
        fixedDeadline: transition.fixedDeadline,
        state: "prepared",
        preparation: {
          transitionId: transition.transitionId,
          commitAttemptId: transition.commitAttemptId,
          plan: record.planRef,
          exactPlanDigest: record.exactPlanDigest,
          preparationRowVersion: 1,
          candidateCondition: transition.candidateCondition,
        },
        preparedAt: transition.preparedAt,
        armedAt: null,
        handoffObservedAt: null,
        receipt: null,
        observation: null,
        rowVersion: 1,
      };
      const receipt: AppliedTransition["receipt"] = {
        transitionId: transition.transitionId,
        commitAttemptId: transition.commitAttemptId,
        plan: record.planRef,
        exactPlanDigest: record.exactPlanDigest,
        status: "applied",
        resultingFence: actualFence,
        rowVersion: marker.rowVersion + 1,
        operationId: transition.address.operationId,
        candidateMutation: null,
      };
      const nextMarker: CommitAttemptRow = {
        ...marker,
        status: "applied",
        positiveReceipt: receipt,
        negativeReceipt: null,
        rowVersion: marker.rowVersion + 1,
      };

      writeAuthorityRow(sql, scopeKey, step);
      writeAuthorityRow(sql, scopeKey, nextMarker);
      return {
        kind: "applied",
        scheduleVersion,
        alarmAt,
        admission: null,
        commit: { kind: "applied", receipt },
        receipt,
        wakeEffect: null,
      };
    }

    if (transition.kind === "external-step-state") {
      if (
        preflight.kind !== "external-step-state" ||
        plan.doAlarmEffect !== null ||
        record.addedWakeMemberships.length !== 0
      )
        return { kind: "unavailable" };

      const { operation, attempt, row } = preflight.value;
      const currentOperation = readOperationRow(sql, scopeKey, row.address.operationId);
      const currentAttempt = readAuthorityRow(
        sql,
        scopeKey,
        "attempt",
        sortKey("attempt", row.address.operationId, row.address.attemptId),
      );
      const currentStep = readAuthorityRow(
        sql,
        scopeKey,
        "external-step",
        sortKey("external-step", transition.stepId),
      );

      if (
        !currentOperation ||
        !("initialAttemptId" in currentOperation) ||
        !currentAttempt ||
        !("ownerEpoch" in currentAttempt) ||
        !currentStep ||
        !("stepId" in currentStep) ||
        currentOperation.rowVersion !== operation.rowVersion ||
        currentAttempt.rowVersion !== attempt.rowVersion ||
        currentStep.rowVersion !== transition.expectedRowVersion ||
        currentStep.stepId !== row.stepId ||
        currentStep.exactTargetDigest !== row.exactTargetDigest
      )
        return { kind: "conflict", scheduleVersion };

      const nextStep: ExternalStepRow = {
        ...currentStep,
        state: transition.nextState,
        armedAt: transition.armedAt,
        handoffObservedAt: transition.handoffObservedAt,
        receipt: transition.receipt,
        observation: transition.observation,
        rowVersion: currentStep.rowVersion + 1,
      };

      if (currentStep.rowVersion >= Number.MAX_SAFE_INTEGER)
        return { kind: "conflict", scheduleVersion };

      const receipt: AppliedTransition["receipt"] = {
        transitionId: transition.transitionId,
        commitAttemptId: transition.commitAttemptId,
        plan: record.planRef,
        exactPlanDigest: record.exactPlanDigest,
        status: "applied",
        resultingFence: actualFence,
        rowVersion: marker.rowVersion + 1,
        operationId: row.address.operationId,
        candidateMutation: null,
      };
      const nextMarker: CommitAttemptRow = {
        ...marker,
        status: "applied",
        positiveReceipt: receipt,
        negativeReceipt: null,
        rowVersion: marker.rowVersion + 1,
      };

      writeAuthorityRow(sql, scopeKey, nextStep);
      writeAuthorityRow(sql, scopeKey, nextMarker);
      return {
        kind: "applied",
        scheduleVersion,
        alarmAt,
        admission: null,
        commit: { kind: "applied", receipt },
        receipt,
        wakeEffect: null,
      };
    }

    if (transition.kind === "wake-membership") {
      if (
        preflight.kind !== "wake-membership" ||
        plan.doAlarmEffect === null ||
        plan.doAlarmEffect.add.length !== 1 ||
        plan.doAlarmEffect.remove.length !== 0 ||
        record.addedWakeMemberships.length !== 1 ||
        !samePayloadRef(plan.doAlarmEffect.add[0]!.envelope, transition.envelope) ||
        plan.doAlarmEffect.expectedScheduleVersion !== scheduleVersion ||
        !samePayloadRef(record.addedWakeMemberships[0]!.membership.envelope, transition.envelope)
      )
        return { kind: "unavailable" };

      const { operation, attempt, envelope } = preflight.value;
      const currentOperation = readOperationRow(sql, scopeKey, transition.operationId);
      const currentAttempt = readAuthorityRow(
        sql,
        scopeKey,
        "attempt",
        sortKey("attempt", transition.operationId, transition.attemptId),
      );
      const expectedMembership = {
        envelope: transition.envelope,
        dueAt: envelope.dueAt,
        operationId: envelope.operationId,
        attemptId: envelope.attemptId,
        sequence: envelope.continuationSequence,
        rowVersion: 1,
      } satisfies WakeMembershipRow;

      if (
        !currentOperation ||
        !("initialAttemptId" in currentOperation) ||
        !currentAttempt ||
        !("ownerEpoch" in currentAttempt) ||
        currentOperation.rowVersion !== transition.expectedOperationVersion ||
        currentOperation.rowVersion !== operation.rowVersion ||
        currentAttempt.rowVersion !== attempt.rowVersion ||
        !sameWakeMembership(plan.doAlarmEffect.add[0]!, expectedMembership) ||
        !sameWakeMembership(record.addedWakeMemberships[0]!.membership, expectedMembership) ||
        envelope.operationId !== transition.operationId ||
        envelope.attemptId !== transition.attemptId ||
        envelope.attemptKind !== attempt.kind ||
        !sameAcceptedClockRef(envelope.acceptedClockBinding, attempt.clock)
      )
        return { kind: "conflict", scheduleVersion };

      const receipt: AppliedTransition["receipt"] = {
        transitionId: transition.transitionId,
        commitAttemptId: transition.commitAttemptId,
        plan: record.planRef,
        exactPlanDigest: record.exactPlanDigest,
        status: "applied",
        resultingFence: actualFence,
        rowVersion: marker.rowVersion + 1,
        operationId: transition.operationId,
        candidateMutation: null,
      };
      const nextMarker: CommitAttemptRow = {
        ...marker,
        status: "applied",
        positiveReceipt: receipt,
        negativeReceipt: null,
        rowVersion: marker.rowVersion + 1,
      };

      writeAuthorityRow(sql, scopeKey, nextMarker);
      await commitWakeScheduleChange(this.ctx.storage, sql, scopeKey, wakeChange!);
      const committedWake = wakeChange!.additions[0]!;

      return {
        kind: "applied",
        scheduleVersion: wakeChange!.nextScheduleVersion,
        alarmAt: wakeChange!.nextAlarmAt,
        admission: null,
        commit: { kind: "applied", receipt },
        receipt,
        wakeEffect:
          wakeChange!.nextAlarmAt === null
            ? null
            : {
                membership: committedWake.membership,
                scheduleVersion: wakeChange!.nextScheduleVersion,
                alarmAt: wakeChange!.nextAlarmAt,
              },
      };
    }

    if (transition.kind === "admit-recovery") {
      if (
        preflight.kind !== "admit-recovery" ||
        preflight.value.operation.rowVersion !== transition.expectedOperationVersion ||
        !plan.doAlarmEffect ||
        plan.doAlarmEffect.add.length !== 1 ||
        plan.doAlarmEffect.remove.length !== 0 ||
        record.addedWakeMemberships.length !== 1 ||
        !sameWakeMembership(plan.doAlarmEffect.add[0]!, preflight.value.nextWakeMembership) ||
        !sameWakeMembership(
          record.addedWakeMemberships[0]!.membership,
          preflight.value.nextWakeMembership,
        ) ||
        transition.wake.provider !== "cloudflare" ||
        transition.wake.evidence.provider !== "cloudflare" ||
        transition.wake.evidence.scheduleVersion === null ||
        plan.doAlarmEffect.expectedScheduleVersion !== transition.wake.evidence.scheduleVersion ||
        actualFence !== transition.expectedFence ||
        transition.expectedNextRecoverySequence !== transition.recoverySequence ||
        transition.nextRecoverySequence !== transition.recoverySequence + 1
      )
        return { kind: "unavailable" };

      const { operation, nextWakeMembership, nextWake } = preflight.value;
      const currentOperation = readOperationRow(sql, scopeKey, transition.operationId);
      const currentAttempt = readAuthorityRow(
        sql,
        scopeKey,
        "attempt",
        sortKey("attempt", transition.operationId, transition.attemptId),
      );

      if (
        !currentOperation ||
        !("initialAttemptId" in currentOperation) ||
        currentAttempt === undefined ||
        currentAttempt !== null ||
        currentOperation.rowVersion !== transition.expectedOperationVersion ||
        currentOperation.rowVersion !== operation.rowVersion ||
        !(await sameAuthorityValue(currentOperation, operation)) ||
        currentOperation.operationId !== transition.operationId ||
        currentOperation.activeRecoveryAttempt !== null ||
        currentOperation.initialSettlement === null ||
        currentOperation.nextRecoverySequence !== transition.expectedNextRecoverySequence ||
        currentOperation.nextRecoverySequence >= Number.MAX_SAFE_INTEGER ||
        currentOperation.rowVersion >= Number.MAX_SAFE_INTEGER ||
        marker.rowVersion >= Number.MAX_SAFE_INTEGER ||
        transition.attemptId !== nextWakeMembership.attemptId ||
        nextWake.operationId !== transition.operationId ||
        nextWake.attemptId !== transition.attemptId ||
        nextWake.attemptKind !== "recovery" ||
        !sameAcceptedClockRef(nextWake.acceptedClockBinding, {
          operationId: transition.acceptedClock.operationId,
          attemptId: transition.acceptedClock.attemptId,
          acceptedAt: transition.acceptedClock.acceptedAt,
          fixedDeadline: transition.acceptedClock.fixedDeadline,
          durableRowVersion: currentOperation.rowVersion + 1,
        }) ||
        transition.acceptedClock.operationId !== transition.operationId ||
        transition.acceptedClock.attemptId !== transition.attemptId
      )
        return { kind: "conflict", scheduleVersion };

      const acceptedClockRef: AttemptRow["clock"] = {
        operationId: transition.acceptedClock.operationId,
        attemptId: transition.acceptedClock.attemptId,
        acceptedAt: transition.acceptedClock.acceptedAt,
        fixedDeadline: transition.acceptedClock.fixedDeadline,
        durableRowVersion: currentOperation.rowVersion + 1,
      };
      const nextOperation: OperationRow = {
        ...currentOperation,
        phase: "waiting-wake",
        activeRecoveryAttempt: transition.attemptId,
        nextRecoverySequence: transition.nextRecoverySequence,
        rowVersion: currentOperation.rowVersion + 1,
      };
      const nextAttempt: AttemptRow = {
        operationId: transition.operationId,
        attemptId: transition.attemptId,
        kind: "recovery",
        clock: acceptedClockRef,
        phase: "waiting-wake",
        ownerEpoch: 1,
        progressVersion: 0,
        rowVersion: 1,
      };
      const receipt: AppliedTransition["receipt"] = {
        transitionId: transition.transitionId,
        commitAttemptId: transition.commitAttemptId,
        plan: record.planRef,
        exactPlanDigest: record.exactPlanDigest,
        status: "applied",
        resultingFence: actualFence,
        rowVersion: marker.rowVersion + 1,
        operationId: transition.operationId,
        candidateMutation: null,
      };
      const nextMarker: CommitAttemptRow = {
        ...marker,
        status: "applied",
        positiveReceipt: receipt,
        negativeReceipt: null,
        rowVersion: marker.rowVersion + 1,
      };

      if (
        !wakeChange ||
        !safeInteger(wakeChange.nextAlarmAt) ||
        wakeChange.additions.length !== 1 ||
        wakeChange.removals.length !== 0 ||
        !(await sameAuthorityValue(wakeChange.additions[0]!.membership, nextWakeMembership))
      )
        return { kind: "conflict", scheduleVersion };

      writeAuthorityRow(sql, scopeKey, nextOperation);
      writeAuthorityRow(sql, scopeKey, nextAttempt);
      writeAuthorityRow(sql, scopeKey, nextMarker);
      await commitWakeScheduleChange(this.ctx.storage, sql, scopeKey, wakeChange);
      return {
        kind: "applied",
        scheduleVersion: wakeChange.nextScheduleVersion,
        alarmAt: wakeChange.nextAlarmAt,
        admission: null,
        commit: { kind: "applied", receipt },
        receipt,
        wakeEffect: {
          membership: wakeChange.additions[0]!.membership,
          scheduleVersion: wakeChange.nextScheduleVersion,
          alarmAt: wakeChange.nextAlarmAt,
        },
      };
    }

    if (
      transition.kind === "timeout-attempt" ||
      transition.kind === "settle-initial" ||
      transition.kind === "settle-recovery"
    ) {
      if (
        preflight.kind !== "operation-settlement" ||
        plan.doAlarmEffect?.add.length ||
        record.addedWakeMemberships.length !== 0
      )
        return { kind: "unavailable" };

      const { operation, attempt } = preflight.value;

      if (operation.operationKind === "invalidate" && operation.requiredPurge === "required") {
        const evidence = preflight.value.requiredPurgeEvidence;
        const expectedEffects = preflight.value.requiredPurgeExpectedEffects;

        if (
          !evidence ||
          !expectedEffects ||
          expectedEffects.scopeKey !== scopeKey ||
          expectedEffects.operationId !== transition.operationId ||
          expectedEffects.attemptId !== transition.attemptId ||
          expectedEffects.effects.length !== evidence.stepReads.length ||
          evidence.currentScopeRead.page.fence > actualFence ||
          evidence.currentJoinRead.page.fence !== evidence.currentScopeRead.page.fence ||
          scopeFence(sql, scopeKey) !== actualFence
        )
          return { kind: "conflict", scheduleVersion };

        for (let index = 0; index < expectedEffects.effects.length; index++) {
          const effect = expectedEffects.effects[index]!;
          const read = evidence.stepReads[index]!;

          if (
            read.externalStepRead.query.kind !== "external-step" ||
            read.externalStepRead.query.scopeKey !== scopeKey ||
            read.externalStepRead.query.stepId !== effect.stepId ||
            read.preparationMarkerRead.query.kind !== "commit-attempt" ||
            read.preparationMarkerRead.query.scopeKey !== scopeKey ||
            read.preparationMarkerRead.query.commitAttemptId !==
              effect.firstPreparationCommitAttemptId ||
            read.externalStepRead.page.fence !== evidence.currentScopeRead.page.fence ||
            read.preparationMarkerRead.page.fence !== evidence.currentScopeRead.page.fence ||
            read.externalStepRead.page.rows.length > 1 ||
            read.preparationMarkerRead.page.rows.length > 1
          )
            return { kind: "conflict", scheduleVersion };

          const expectedStep = read.externalStepRead.page.rows[0] ?? null;
          const expectedPreparation = read.preparationMarkerRead.page.rows[0] ?? null;
          const currentStep = readAuthorityRow(
            sql,
            scopeKey,
            "external-step",
            sortKey("external-step", effect.stepId),
          );
          const currentPreparation = readAuthorityRow(
            sql,
            scopeKey,
            "commit-attempt",
            sortKey("commit-attempt", effect.firstPreparationCommitAttemptId),
          );

          if (
            currentStep === undefined ||
            currentPreparation === undefined ||
            !(await sameAuthorityValue(currentStep, expectedStep)) ||
            !(await sameAuthorityValue(currentPreparation, expectedPreparation))
          )
            return { kind: "conflict", scheduleVersion };
        }
      }

      const projection = transition.projection;
      const currentOperation = readOperationRow(sql, scopeKey, transition.operationId);
      const currentAttempt = readAuthorityRow(
        sql,
        scopeKey,
        "attempt",
        sortKey("attempt", transition.operationId, transition.attemptId),
      );

      if (
        !currentOperation ||
        !("initialAttemptId" in currentOperation) ||
        !currentAttempt ||
        !("ownerEpoch" in currentAttempt) ||
        currentOperation.rowVersion !== transition.expectedOperationVersion ||
        currentOperation.rowVersion !== operation.rowVersion ||
        currentAttempt.rowVersion !== transition.expectedAttemptVersion ||
        currentAttempt.rowVersion !== attempt.rowVersion ||
        currentOperation.operationId !== transition.operationId ||
        currentAttempt.operationId !== transition.operationId ||
        currentAttempt.attemptId !== transition.attemptId ||
        !(await sameAuthorityValue(currentOperation, operation)) ||
        !(await sameAuthorityValue(currentAttempt, attempt)) ||
        projection.operation.nextRowVersion !== currentOperation.rowVersion + 1 ||
        projection.attempt.nextRowVersion !== currentAttempt.rowVersion + 1 ||
        projection.operation.nextRecoverySequence !== currentOperation.nextRecoverySequence ||
        !samePayloadRef(
          projection.operation.nextInitialSettlement,
          attempt.kind === "initial" ? transition.outcomes : currentOperation.initialSettlement,
        ) ||
        projection.operation.nextLatestOutcome.attemptId !== transition.attemptId ||
        projection.operation.nextLatestOutcome.source !== attempt.kind ||
        !samePayloadRef(projection.operation.nextLatestOutcome.result, transition.outcomes) ||
        !samePolicyInstant(
          projection.operation.nextLatestOutcome.settledAt,
          transition.kind === "timeout-attempt" ? transition.observedAt : transition.settledAt,
        ) ||
        projection.operation.nextLatestOutcome.rowVersion !==
          (currentOperation.latestOutcome === null
            ? 1
            : currentOperation.latestOutcome.rowVersion + 1) ||
        projection.operation.nextActiveRecoveryAttempt !==
          (attempt.kind === "recovery" ? null : currentOperation.activeRecoveryAttempt) ||
        projection.operation.nextPhase !==
          (currentOperation.phase === "revoked" ? "revoked" : "initial-settled") ||
        projection.attempt.nextPhase !==
          (currentAttempt.phase === "revoked"
            ? "revoked"
            : transition.kind === "timeout-attempt"
              ? "timed-out"
              : "terminal") ||
        currentOperation.rowVersion >= Number.MAX_SAFE_INTEGER ||
        currentAttempt.rowVersion >= Number.MAX_SAFE_INTEGER ||
        marker.rowVersion >= Number.MAX_SAFE_INTEGER
      )
        return { kind: "conflict", scheduleVersion };

      if (plan.doAlarmEffect) {
        const expectedWake = preflight.value.settlementWake;

        if (
          !expectedWake ||
          plan.doAlarmEffect.add.length !== 0 ||
          plan.doAlarmEffect.remove.length !== 1 ||
          plan.doAlarmEffect.remove[0] !== expectedWake.envelopeId
        )
          return { kind: "conflict", scheduleVersion };

        const membership = readWakeMembershipById(sql, scopeKey, expectedWake.envelopeId);

        if (
          !membership ||
          !sameWakeMembership(membership, expectedWake.membership) ||
          membership.operationId !== transition.operationId ||
          membership.attemptId !== transition.attemptId
        )
          return { kind: "conflict", scheduleVersion };
      } else if (preflight.value.settlementWake !== null) {
        return { kind: "conflict", scheduleVersion };
      }

      const nextOperation: OperationRow = {
        ...currentOperation,
        phase: projection.operation.nextPhase,
        activeRecoveryAttempt: projection.operation.nextActiveRecoveryAttempt,
        nextRecoverySequence: projection.operation.nextRecoverySequence,
        initialSettlement: projection.operation.nextInitialSettlement,
        latestOutcome: projection.operation.nextLatestOutcome,
        rowVersion: projection.operation.nextRowVersion,
      };
      const nextAttempt: AttemptRow = {
        ...currentAttempt,
        phase: projection.attempt.nextPhase,
        rowVersion: projection.attempt.nextRowVersion,
      };
      const receipt: AppliedTransition["receipt"] = {
        transitionId: transition.transitionId,
        commitAttemptId: transition.commitAttemptId,
        plan: record.planRef,
        exactPlanDigest: record.exactPlanDigest,
        status: "applied",
        resultingFence: actualFence,
        rowVersion: marker.rowVersion + 1,
        operationId: transition.operationId,
        candidateMutation: null,
      };
      const nextMarker: CommitAttemptRow = {
        ...marker,
        status: "applied",
        positiveReceipt: receipt,
        negativeReceipt: null,
        rowVersion: marker.rowVersion + 1,
      };

      writeAuthorityRow(sql, scopeKey, nextOperation);
      writeAuthorityRow(sql, scopeKey, nextAttempt);
      writeAuthorityRow(sql, scopeKey, nextMarker);
      if (wakeChange) await commitWakeScheduleChange(this.ctx.storage, sql, scopeKey, wakeChange);
      return {
        kind: "applied",
        scheduleVersion: wakeChange?.nextScheduleVersion ?? scheduleVersion,
        alarmAt: wakeChange ? wakeChange.nextAlarmAt : alarmAt,
        admission: null,
        commit: { kind: "applied", receipt },
        receipt,
        wakeEffect: null,
      };
    }

    if (transition.kind === "begin-generation") {
      if (preflight.kind !== "begin-generation") return { kind: "unavailable" };
      const { operation, attempt, start, currentGeneration, selectedCandidate } = preflight.value;
      const selected = preflight.value.selectedPending;

      if ((transition.selectedPending === undefined) !== (selected === null))
        return { kind: "unavailable" };

      const currentOperation = readOperationRow(sql, scopeKey, transition.operationId);
      const currentAttempt = readAuthorityRow(
        sql,
        scopeKey,
        "attempt",
        sortKey("attempt", transition.operationId, transition.attemptId),
      );
      const currentGenerationValue = readAuthorityRow(
        sql,
        scopeKey,
        "variant-generation",
        sortKey("variant-generation", transition.variantId),
      );
      const revisionValue = readAuthorityRow(
        sql,
        scopeKey,
        "publication-revision",
        sortKey("publication-revision"),
      );
      const revision = revisionValue && "currentRevision" in revisionValue ? revisionValue : null;
      const currentSelectedCandidate =
        selectedCandidate === null
          ? null
          : readCandidateById(sql, scopeKey, selectedCandidate.key, selectedCandidate.candidateId);
      const currentSelectedCandidateMarker =
        selectedCandidate === null
          ? null
          : readAuthorityRow(
              sql,
              scopeKey,
              "commit-attempt",
              sortKey("commit-attempt", selectedCandidate.admissionCommitAttemptId),
            );
      const selectedCandidateIsCurrent =
        selectedCandidate === null
          ? !("selectedRow" in start)
          : currentSelectedCandidate !== null &&
            currentSelectedCandidate !== undefined &&
            currentSelectedCandidate.row.state === "accepted" &&
            appliedAdmissionReceiptMatchesCandidate(
              currentSelectedCandidateMarker,
              currentSelectedCandidate.row,
            ) &&
            currentSelectedCandidate.row.rowVersion === selectedCandidate.rowVersion &&
            currentSelectedCandidate.row.fence === selectedCandidate.fence &&
            currentSelectedCandidate.row.candidateId === selectedCandidate.candidateId &&
            currentSelectedCandidate.row.operationId === selectedCandidate.operationId &&
            currentSelectedCandidate.row.initialAttemptId === selectedCandidate.initialAttemptId &&
            sameKeyAddress(currentSelectedCandidate.row.key, selectedCandidate.key) &&
            samePayloadRef(
              currentSelectedCandidate.row.key.keyBytes,
              selectedCandidate.key.keyBytes,
            ) &&
            samePayloadRef(
              currentSelectedCandidate.row.initialization,
              selectedCandidate.initialization,
            ) &&
            samePayloadRef(currentSelectedCandidate.row.envelope, selectedCandidate.envelope) &&
            samePayloadRef(
              currentSelectedCandidate.row.regenerationRequestAnchor,
              selectedCandidate.regenerationRequestAnchor,
            ) &&
            samePayloadRef(
              currentSelectedCandidate.row.canonicalIntent,
              selectedCandidate.canonicalIntent,
            ) &&
            samePayloadRef(
              currentSelectedCandidate.row.selectorManifest,
              selectedCandidate.selectorManifest,
            ) &&
            "selectedRow" in start &&
            selectedCandidate.regenerationRequestAnchor !== null &&
            samePayloadRef(
              selectedCandidate.regenerationRequestAnchor,
              start.regenerationRequestAnchor,
            );

      if (
        !selectedCandidateIsCurrent ||
        !currentOperation ||
        !("initialAttemptId" in currentOperation) ||
        !currentAttempt ||
        !("ownerEpoch" in currentAttempt) ||
        currentOperation.rowVersion !== operation.rowVersion ||
        currentAttempt.rowVersion !== transition.expectedAttemptVersion ||
        currentAttempt.rowVersion !== attempt.rowVersion ||
        currentGenerationValue === undefined ||
        (transition.expectedVariantGenerationVersion === null) !==
          (currentGenerationValue === null) ||
        (transition.expectedVariantGenerationVersion !== null &&
          (!currentGenerationValue ||
            !("currentGenerationId" in currentGenerationValue) ||
            currentGenerationValue.rowVersion !== transition.expectedVariantGenerationVersion)) ||
        !revision ||
        revision.currentRevision !== start.publicationRevision ||
        actualFence !== transition.expectedFence ||
        start.generationOrdinal !== transition.nextGenerationOrdinal ||
        start.scopeFenceAtStart > transition.expectedFence
      )
        return { kind: "conflict", scheduleVersion };

      const prior =
        currentGenerationValue && "currentGenerationId" in currentGenerationValue
          ? currentGenerationValue
          : null;

      if (
        (prior?.currentGenerationOrdinal ?? 0) + 1 !== start.generationOrdinal ||
        (currentGeneration !== null && currentGeneration.rowVersion !== prior?.rowVersion)
      )
        return { kind: "conflict", scheduleVersion };

      if (selected && transition.selectedPending) {
        if (
          plan.doAlarmEffect !== null ||
          wakeChange !== null ||
          currentGenerationValue !== null ||
          transition.expectedVariantGenerationVersion !== null ||
          transition.selectedPending.release.kind !== "no-predecessor" ||
          !("fixedDeadline" in start) ||
          start.variantVersion !== 1 ||
          start.scopeFenceAtStart !== actualFence ||
          revision.rowVersion !== preflight.value.revisionVersion
        )
          return { kind: "unavailable" };

        const currentPending = readAuthorityRow(
          sql,
          scopeKey,
          "selected-pending",
          sortKey(
            "selected-pending",
            staticAuthorityPolicy.deriveSelectedPendingKey(selected.row.address),
          ),
        );
        const currentElectionMarker = readAuthorityRow(
          sql,
          scopeKey,
          "commit-attempt",
          sortKey("commit-attempt", selected.row.binding.electionCommitAttemptId),
        );
        const closure = readAuthorityRow(
          sql,
          scopeKey,
          "selected-pre-candidate-closure",
          sortKey("selected-pre-candidate-closure", selected.proposalId),
        );

        if (
          !staticAuthorityPayloadCodec.isSelectedPendingRow(currentPending) ||
          !staticAuthorityPayloadCodec.isCommitAttemptRow(currentElectionMarker) ||
          closure !== null ||
          currentPending.state.kind !== "pending" ||
          currentPending.predecessor.kind !== "no-generation" ||
          currentPending.rowVersion !== transition.selectedPending.expectedRowVersion ||
          currentPending.rowVersion >= Number.MAX_SAFE_INTEGER ||
          currentElectionMarker.status !== "applied" ||
          !(await sameAuthorityValue(currentPending, selected.row)) ||
          !(await sameAuthorityValue(currentElectionMarker, selected.electionMarker)) ||
          !(await sameAuthorityValue(currentPending.binding, transition.selectedPending.binding)) ||
          !samePolicyInstant(currentPending.anchor.fixedDeadline, start.fixedDeadline)
        )
          return { kind: "conflict", scheduleVersion };
      }

      const phase =
        attempt.kind === "initial" ? ("initial-working" as const) : ("recovery-working" as const);
      const nextOperation: OperationRow = {
        ...currentOperation,
        phase,
        rowVersion: currentOperation.rowVersion + 1,
      };
      const nextAttempt: AttemptRow = {
        ...currentAttempt,
        phase,
        rowVersion: currentAttempt.rowVersion + 1,
      };
      const nextGeneration: VariantGenerationRow = {
        scopeKey,
        variantId: start.variantId,
        pageId: start.pageId,
        currentGenerationId: start.generationId,
        currentGenerationOrdinal: start.generationOrdinal,
        currentPassId: start.passId,
        currentAttemptId: start.attemptId,
        currentGenerationStart: transition.start,
        scopeFenceAtStart: start.scopeFenceAtStart,
        rowVersion: (prior?.rowVersion ?? 0) + 1,
      };

      if (
        currentOperation.rowVersion >= Number.MAX_SAFE_INTEGER ||
        currentAttempt.rowVersion >= Number.MAX_SAFE_INTEGER ||
        (prior && prior.rowVersion >= Number.MAX_SAFE_INTEGER)
      )
        return { kind: "conflict", scheduleVersion };

      const receipt: AppliedTransition["receipt"] = {
        transitionId: transition.transitionId,
        commitAttemptId: transition.commitAttemptId,
        plan: record.planRef,
        exactPlanDigest: record.exactPlanDigest,
        status: "applied",
        resultingFence: actualFence,
        rowVersion: marker.rowVersion + 1,
        operationId: transition.operationId,
        candidateMutation: null,
      };
      const selectedReceipt: SelectedBeginReceipt | null =
        selected && transition.selectedPending
          ? {
              kind: "selected-begin",
              receipt,
              binding: selected.row.binding,
              pendingRowVersion: selected.row.rowVersion + 1,
              start: transition.start,
              variantVersion: nextGeneration.rowVersion,
            }
          : null;
      const nextMarker: CommitAttemptRow = {
        ...marker,
        status: "applied",
        positiveReceipt: selectedReceipt ?? receipt,
        negativeReceipt: null,
        rowVersion: marker.rowVersion + 1,
      };

      if (selected && selectedReceipt) {
        const finalFence = readScopeFenceRow(sql, scopeKey);
        const finalSchedule = readWakeSchedule(sql, scopeKey);
        const finalMarker = readAuthorityRow(
          sql,
          scopeKey,
          "commit-attempt",
          sortKey("commit-attempt", transition.commitAttemptId),
        );
        const finalOperation = readOperationRow(sql, scopeKey, transition.operationId);
        const finalAttempt = readAuthorityRow(
          sql,
          scopeKey,
          "attempt",
          sortKey("attempt", transition.operationId, transition.attemptId),
        );
        const finalGeneration = readAuthorityRow(
          sql,
          scopeKey,
          "variant-generation",
          sortKey("variant-generation", transition.variantId),
        );
        const finalRevision = readAuthorityRow(
          sql,
          scopeKey,
          "publication-revision",
          sortKey("publication-revision"),
        );
        const finalCandidate = selectedCandidate
          ? readCandidateById(sql, scopeKey, selectedCandidate.key, selectedCandidate.candidateId)
          : undefined;
        const finalAdmissionMarker = selectedCandidate
          ? readAuthorityRow(
              sql,
              scopeKey,
              "commit-attempt",
              sortKey("commit-attempt", selectedCandidate.admissionCommitAttemptId),
            )
          : undefined;
        const currentPending = readAuthorityRow(
          sql,
          scopeKey,
          "selected-pending",
          sortKey(
            "selected-pending",
            staticAuthorityPolicy.deriveSelectedPendingKey(selected.row.address),
          ),
        );
        const currentElectionMarker = readAuthorityRow(
          sql,
          scopeKey,
          "commit-attempt",
          sortKey("commit-attempt", selected.row.binding.electionCommitAttemptId),
        );
        const observedAt = Date.now();

        if (
          finalFence === undefined ||
          finalSchedule === undefined ||
          !sameStoredAuthorityJson(finalFence, scopeFenceValue) ||
          !sameStoredAuthorityJson(finalSchedule, schedule) ||
          !sameStoredAuthorityJson(finalMarker, marker) ||
          !sameStoredAuthorityJson(finalOperation, currentOperation) ||
          !sameStoredAuthorityJson(finalAttempt, currentAttempt) ||
          !sameStoredAuthorityJson(finalGeneration, currentGenerationValue) ||
          !sameStoredAuthorityJson(finalRevision, revisionValue) ||
          !finalCandidate ||
          !currentSelectedCandidate ||
          !sameStoredAuthorityJson(finalCandidate.row, currentSelectedCandidate.row) ||
          !sameStoredAuthorityJson(finalAdmissionMarker, currentSelectedCandidateMarker) ||
          !("fixedDeadline" in start) ||
          !("regenerationRequestAnchor" in start) ||
          !Number.isSafeInteger(observedAt) ||
          observedAt < start.startedAt.epochMs ||
          observedAt >= start.fixedDeadline.epochMs ||
          !samePolicyInstant(record.facts.executionDeadline, start.fixedDeadline) ||
          !samePayloadRef(
            record.facts.regenerationRequestAnchor,
            start.regenerationRequestAnchor,
          ) ||
          !staticAuthorityPayloadCodec.isSelectedPendingRow(currentPending) ||
          currentPending.rowVersion !== selected.row.rowVersion ||
          currentPending.state.kind !== "pending" ||
          !sameStoredAuthorityJson(currentPending, selected.row) ||
          !staticAuthorityPayloadCodec.isCommitAttemptRow(currentElectionMarker) ||
          currentElectionMarker.status !== "applied" ||
          currentElectionMarker.rowVersion !== selected.electionMarker.rowVersion ||
          !sameStoredAuthorityJson(currentElectionMarker, selected.electionMarker) ||
          !samePayloadRef(currentElectionMarker.plan, selected.electionMarker.plan) ||
          readAuthorityRow(
            sql,
            scopeKey,
            "selected-pre-candidate-closure",
            sortKey("selected-pre-candidate-closure", selected.proposalId),
          ) !== null
        )
          return { kind: "conflict", scheduleVersion };

        const finalGate = staticAuthorityPolicy.checkPreparedDispatchAtCallsite(
          record.context,
          record.facts,
          { clockId: "trusted-local-policy-clock", observedAt },
        );

        if (
          finalGate.kind !== "allowed" ||
          !staticAuthorityPolicy.validatePreparedDispatchGate(
            record.context,
            record.facts,
            finalGate.gate,
          )
        )
          return { kind: "unavailable" };

        writeAuthorityRow(sql, scopeKey, {
          ...currentPending,
          rowVersion: currentPending.rowVersion + 1,
          state: {
            kind: "started",
            start: transition.start,
            beginCommitAttemptId: transition.commitAttemptId,
          },
        });
      }

      writeAuthorityRow(sql, scopeKey, nextOperation);
      writeAuthorityRow(sql, scopeKey, nextAttempt);
      writeAuthorityRow(sql, scopeKey, nextGeneration);
      writeAuthorityRow(sql, scopeKey, nextMarker);
      if (wakeChange) await commitWakeScheduleChange(this.ctx.storage, sql, scopeKey, wakeChange);
      return {
        kind: "applied",
        scheduleVersion: wakeChange?.nextScheduleVersion ?? scheduleVersion,
        alarmAt: wakeChange ? wakeChange.nextAlarmAt : alarmAt,
        admission: null,
        commit: selectedReceipt
          ? { kind: "selected-begin-applied", receipt: selectedReceipt }
          : { kind: "applied", receipt },
        receipt: selectedReceipt ?? receipt,
        wakeEffect:
          wakeChange && wakeChange.additions.length === 1 && wakeChange.nextAlarmAt !== null
            ? {
                membership: wakeChange.additions[0]!.membership,
                scheduleVersion: wakeChange.nextScheduleVersion,
                alarmAt: wakeChange.nextAlarmAt,
              }
            : null,
      };
    }

    if (transition.kind === "publish-generation") {
      if (
        preflight.kind !== "publication" ||
        (plan.doAlarmEffect !== null && plan.doAlarmEffect.add.length !== 0) ||
        record.addedWakeMemberships.length !== 0
      )
        return { kind: "unavailable" };

      const {
        operation,
        attempt,
        retryState,
        variantGeneration,
        pointer,
        publicationRevision,
        matchedIntentRows,
        matchedSelectorRows,
      } = preflight.value;
      const currentOperation = readOperationRow(sql, scopeKey, transition.operationId);
      const currentAttempt = readAuthorityRow(
        sql,
        scopeKey,
        "attempt",
        sortKey("attempt", transition.operationId, transition.generationStart.attemptId),
      );
      const currentRetryState = readAuthorityRow(
        sql,
        scopeKey,
        "regeneration-retry-state",
        sortKey("regeneration-retry-state", transition.operationId),
      );
      const currentGenerationValue = readAuthorityRow(
        sql,
        scopeKey,
        "variant-generation",
        sortKey("variant-generation", transition.generationStart.variantId),
      );
      const currentPointerValue = readAuthorityRow(
        sql,
        scopeKey,
        "variant-pointer",
        sortKey("variant-pointer", transition.generationStart.variantId),
      );
      const currentRevisionValue = readAuthorityRow(
        sql,
        scopeKey,
        "publication-revision",
        sortKey("publication-revision"),
      );

      if (
        !currentOperation ||
        !("initialAttemptId" in currentOperation) ||
        !currentAttempt ||
        !("ownerEpoch" in currentAttempt) ||
        !currentRetryState ||
        !("remainingAdditionalAttempts" in currentRetryState) ||
        !currentGenerationValue ||
        !("currentGenerationId" in currentGenerationValue) ||
        currentPointerValue === undefined ||
        !currentRevisionValue ||
        !("currentRevision" in currentRevisionValue)
      )
        return { kind: "conflict", scheduleVersion };

      const currentGeneration = currentGenerationValue as VariantGenerationRow;
      const currentPointer =
        currentPointerValue === null ? null : (currentPointerValue as VariantPointerRow);
      const currentRevision = currentRevisionValue as PublicationRevisionRow;
      const start = transition.generationStart;
      const basis = transition.readBasis;

      if (
        currentOperation.rowVersion !== operation.rowVersion ||
        currentAttempt.rowVersion !== attempt.rowVersion ||
        currentRetryState.rowVersion !== transition.expectedRetryStateVersion ||
        currentRetryState.rowVersion !== retryState.rowVersion ||
        currentGeneration.rowVersion !== basis.expectedVariantGenerationVersion ||
        currentGeneration.rowVersion !== variantGeneration.rowVersion ||
        currentRevision.rowVersion !== publicationRevision.rowVersion ||
        currentPointer?.rowVersion !== (basis.expectedPointerRowVersion ?? undefined) ||
        (basis.expectedPointerRowVersion === null && currentPointer !== null) ||
        (basis.expectedPointerRowVersion !== null && currentPointer === null) ||
        !(await sameAuthorityValue(currentOperation, operation)) ||
        !(await sameAuthorityValue(currentAttempt, attempt)) ||
        !(await sameAuthorityValue(currentRetryState, retryState)) ||
        !(await sameAuthorityValue(currentGeneration, variantGeneration)) ||
        !(await sameAuthorityValue(currentPointer, pointer)) ||
        !(await sameAuthorityValue(currentRevision, publicationRevision)) ||
        actualFence !== basis.expectedFence ||
        currentOperation.operationId !== transition.operationId ||
        currentOperation.operationKind !== "regenerate" ||
        currentOperation.phase === "terminal" ||
        currentOperation.phase === "revoked" ||
        currentOperation.phase === "timed-out" ||
        currentAttempt.operationId !== transition.operationId ||
        currentAttempt.attemptId !== start.attemptId ||
        (currentAttempt.kind === "initial"
          ? currentOperation.initialAttemptId !== currentAttempt.attemptId ||
            currentOperation.activeRecoveryAttempt !== null
          : currentOperation.activeRecoveryAttempt !== currentAttempt.attemptId) ||
        currentRetryState.operationId !== transition.operationId ||
        currentRetryState.scopeKey !== scopeKey ||
        currentRetryState.nextAttemptIndex !== transition.attemptIndex ||
        currentRetryState.originalDeadline.epochMs !== transition.fixedOverallDeadline?.epochMs ||
        currentRetryState.originalDeadline.observationId !==
          transition.fixedOverallDeadline?.observationId ||
        transition.fixedOverallDeadline === null ||
        currentOperation.regenerationRequestAnchor === null ||
        currentGeneration.currentGenerationId !== start.generationId ||
        currentGeneration.currentGenerationOrdinal !== start.generationOrdinal ||
        currentGeneration.currentPassId !== start.passId ||
        currentGeneration.currentAttemptId !== start.attemptId ||
        currentGeneration.variantId !== start.variantId ||
        currentGeneration.pageId !== start.pageId ||
        currentRevision.currentRevision !== basis.publicationRevision ||
        currentRevision.authorityVersion !== basis.revisionAuthorityVersion ||
        basis.generationStart.kind !== "generation-start" ||
        basis.expectedVariantGenerationVersion !== transition.expectedVariantVersion ||
        transition.expectedVariantVersion !== start.variantVersion ||
        currentOperation.rowVersion >= Number.MAX_SAFE_INTEGER ||
        currentAttempt.rowVersion >= Number.MAX_SAFE_INTEGER ||
        currentRetryState.rowVersion < 1 ||
        currentGeneration.rowVersion >= Number.MAX_SAFE_INTEGER ||
        currentRevision.rowVersion < 1 ||
        (currentPointer && currentPointer.rowVersion >= Number.MAX_SAFE_INTEGER) ||
        actualFence >= Number.MAX_SAFE_INTEGER ||
        marker.rowVersion >= Number.MAX_SAFE_INTEGER
      )
        return { kind: "conflict", scheduleVersion };

      for (const intentRow of matchedIntentRows) {
        const address = authorityRowAddress(intentRow);

        if (!address) return { kind: "conflict", scheduleVersion };
        const current = readAuthorityRow(sql, scopeKey, address.rowKind, address.rowKey);

        if (!current || !(await sameAuthorityValue(current, intentRow)))
          return { kind: "conflict", scheduleVersion };
      }

      for (const selectorRow of matchedSelectorRows) {
        const address = authorityRowAddress(selectorRow);

        if (!address) return { kind: "conflict", scheduleVersion };
        const current = readAuthorityRow(sql, scopeKey, address.rowKind, address.rowKey);

        if (!current || !(await sameAuthorityValue(current, selectorRow)))
          return { kind: "conflict", scheduleVersion };
      }

      if (plan.doAlarmEffect) {
        for (const envelopeId of plan.doAlarmEffect.remove) {
          const membership = readWakeMembershipById(sql, scopeKey, envelopeId);

          if (
            !membership ||
            membership.operationId !== transition.operationId ||
            membership.attemptId !== start.attemptId
          )
            return { kind: "conflict", scheduleVersion };
        }
      }

      const nextFence = actualFence + 1;
      const nextPointer: VariantPointerRow = {
        scopeKey,
        variantId: start.variantId,
        pageId: start.pageId,
        generationId: start.generationId,
        generationStart: basis.generationStart,
        generationOrdinal: start.generationOrdinal,
        variantVersion: start.variantVersion,
        finalizedTags: transition.outputs.finalizedTags,
        artifacts: transition.outputs.artifactSet,
        rowVersion: (currentPointer?.rowVersion ?? 0) + 1,
      };
      const fenceValue = readScopeFenceRow(sql, scopeKey);

      if (
        fenceValue === undefined ||
        (fenceValue &&
          "fence" in fenceValue &&
          (!Number.isSafeInteger(fenceValue.rowVersion) ||
            fenceValue.rowVersion >= Number.MAX_SAFE_INTEGER))
      )
        return { kind: "conflict", scheduleVersion };

      const nextScopeFence: ScopeFenceRow =
        fenceValue && "fence" in fenceValue
          ? { ...fenceValue, fence: nextFence, rowVersion: fenceValue.rowVersion + 1 }
          : { scopeKey, fence: nextFence, rowVersion: 1 };
      const receipt: AppliedTransition["receipt"] = {
        transitionId: transition.transitionId,
        commitAttemptId: transition.commitAttemptId,
        plan: record.planRef,
        exactPlanDigest: record.exactPlanDigest,
        status: "applied",
        resultingFence: nextFence,
        rowVersion: marker.rowVersion + 1,
        operationId: transition.operationId,
        candidateMutation: null,
      };
      const nextMarker: CommitAttemptRow = {
        ...marker,
        status: "applied",
        positiveReceipt: receipt,
        negativeReceipt: null,
        rowVersion: marker.rowVersion + 1,
      };

      if (wakeChange === undefined) return { kind: "conflict", scheduleVersion };
      writeAuthorityRow(sql, scopeKey, nextPointer);
      writeAuthorityRow(sql, scopeKey, nextScopeFence);
      writeAuthorityRow(sql, scopeKey, nextMarker);
      if (wakeChange) await commitWakeScheduleChange(this.ctx.storage, sql, scopeKey, wakeChange);
      return {
        kind: "applied",
        scheduleVersion: wakeChange?.nextScheduleVersion ?? scheduleVersion,
        alarmAt: wakeChange ? wakeChange.nextAlarmAt : alarmAt,
        admission: null,
        commit: { kind: "applied", receipt },
        receipt,
        wakeEffect: null,
      };
    }

    if (transition.kind === "refresh-wake-schedule") {
      if (
        preflight.kind !== "refresh-wake-schedule" ||
        !plan.doAlarmEffect ||
        plan.doAlarmEffect.add.length !== 0 ||
        !(await sameAuthorityValue(plan.doAlarmEffect, transition.effect)) ||
        record.addedWakeMemberships.length !== 0
      )
        return { kind: "unavailable" };

      const schedule = readWakeSchedule(sql, scopeKey);
      const actualScheduleVersion = schedule?.schedule_version ?? 0;
      const actualScheduleRowVersion = schedule?.row_version ?? 0;
      const fence = scopeFence(sql, scopeKey);

      for (const expected of preflight.value.resolved) {
        const current = readWakeMembershipById(sql, scopeKey, expected.envelopeId);
        const marker = readAuthorityRow(
          sql,
          scopeKey,
          "commit-attempt",
          sortKey("commit-attempt", expected.marker.commitAttemptId),
        );

        if (
          !current ||
          !sameWakeMembership(current, expected.membership) ||
          !marker ||
          !sameStoredAuthorityJson(marker, expected.marker)
        )
          return { kind: "conflict", scheduleVersion };

        if (expected.successorId !== null) {
          const successor = readWakeMembershipById(sql, scopeKey, expected.successorId);

          if (
            !successor ||
            !expected.successor ||
            !sameWakeMembership(successor, expected.successor)
          )
            return { kind: "conflict", scheduleVersion };
        }
      }

      const refreshChange = prepareWakeScheduleChange(
        sql,
        scopeKey,
        transition.effect,
        record.addedWakeMemberships,
      );

      if (
        schedule === undefined ||
        !schedule ||
        actualScheduleVersion !== transition.expectedScheduleVersion ||
        actualScheduleRowVersion !== transition.expectedScheduleRowVersion ||
        fence !== transition.expectedFence ||
        fence !== actualFence ||
        !refreshChange ||
        refreshChange.additions.length !== 0 ||
        refreshChange.removals.length !== preflight.value.resolved.length ||
        refreshChange.nextAlarmAt !== transition.effect.nextAlarmAt ||
        marker.rowVersion >= Number.MAX_SAFE_INTEGER
      )
        return { kind: "conflict", scheduleVersion };

      const receipt: AppliedTransition["receipt"] = {
        transitionId: transition.transitionId,
        commitAttemptId: transition.commitAttemptId,
        plan: record.planRef,
        exactPlanDigest: record.exactPlanDigest,
        status: "applied",
        resultingFence: actualFence,
        rowVersion: marker.rowVersion + 1,
        operationId: null,
        candidateMutation: null,
      };
      const nextMarker: CommitAttemptRow = {
        ...marker,
        status: "applied",
        positiveReceipt: receipt,
        negativeReceipt: null,
        rowVersion: marker.rowVersion + 1,
      };

      writeAuthorityRow(sql, scopeKey, nextMarker);
      await commitWakeScheduleChange(this.ctx.storage, sql, scopeKey, refreshChange);
      return {
        kind: "applied",
        scheduleVersion: refreshChange.nextScheduleVersion,
        alarmAt: refreshChange.nextAlarmAt,
        admission: null,
        commit: { kind: "applied", receipt },
        receipt,
        wakeEffect: null,
      };
    }

    if (transition.kind === "revoke-operation") {
      if (
        preflight.kind !== "other-operation" ||
        (plan.doAlarmEffect !== null && plan.doAlarmEffect.add.length !== 0) ||
        record.addedWakeMemberships.length !== 0
      )
        return { kind: "unavailable" };

      const { operation, attempt } = preflight;
      const currentOperation = readOperationRow(sql, scopeKey, transition.operationId);
      const currentAttempt = readAuthorityRow(
        sql,
        scopeKey,
        "attempt",
        sortKey("attempt", transition.operationId, transition.attemptId),
      );

      if (
        !currentOperation ||
        !("initialAttemptId" in currentOperation) ||
        !currentAttempt ||
        !("ownerEpoch" in currentAttempt) ||
        currentOperation.rowVersion !== transition.expectedOperationVersion ||
        currentOperation.rowVersion !== operation.rowVersion ||
        currentAttempt.rowVersion !== attempt.rowVersion ||
        currentOperation.operationId !== operation.operationId ||
        currentAttempt.operationId !== operation.operationId ||
        currentAttempt.attemptId !== attempt.attemptId ||
        operation.activeRecoveryAttempt !== currentOperation.activeRecoveryAttempt ||
        operation.latestOutcome?.attemptId !== currentOperation.latestOutcome?.attemptId ||
        currentOperation.phase === "terminal" ||
        currentOperation.phase === "revoked" ||
        currentOperation.rowVersion >= Number.MAX_SAFE_INTEGER ||
        currentAttempt.rowVersion >= Number.MAX_SAFE_INTEGER ||
        marker.rowVersion >= Number.MAX_SAFE_INTEGER
      )
        return { kind: "conflict", scheduleVersion };

      if (plan.doAlarmEffect) {
        for (const envelopeId of plan.doAlarmEffect.remove) {
          const membership = readWakeMembershipById(sql, scopeKey, envelopeId);

          if (
            !membership ||
            membership.operationId !== transition.operationId ||
            membership.attemptId !== transition.attemptId
          )
            return { kind: "conflict", scheduleVersion };
        }
      }

      const nextOperation: OperationRow = {
        ...currentOperation,
        phase: "revoked",
        activeRecoveryAttempt: null,
        rowVersion: currentOperation.rowVersion + 1,
      };
      const nextAttempt: AttemptRow = {
        ...currentAttempt,
        phase: "revoked",
        rowVersion: currentAttempt.rowVersion + 1,
      };
      const receipt: AppliedTransition["receipt"] = {
        transitionId: transition.transitionId,
        commitAttemptId: transition.commitAttemptId,
        plan: record.planRef,
        exactPlanDigest: record.exactPlanDigest,
        status: "applied",
        resultingFence: actualFence,
        rowVersion: marker.rowVersion + 1,
        operationId: transition.operationId,
        candidateMutation: null,
      };
      const nextMarker: CommitAttemptRow = {
        ...marker,
        status: "applied",
        positiveReceipt: receipt,
        negativeReceipt: null,
        rowVersion: marker.rowVersion + 1,
      };

      writeAuthorityRow(sql, scopeKey, nextOperation);
      writeAuthorityRow(sql, scopeKey, nextAttempt);
      writeAuthorityRow(sql, scopeKey, nextMarker);
      if (wakeChange) await commitWakeScheduleChange(this.ctx.storage, sql, scopeKey, wakeChange);
      return {
        kind: "applied",
        scheduleVersion: wakeChange?.nextScheduleVersion ?? scheduleVersion,
        alarmAt: wakeChange ? wakeChange.nextAlarmAt : alarmAt,
        admission: null,
        commit: { kind: "applied", receipt },
        receipt,
        wakeEffect: null,
      };
    }

    if (transition.kind === "schedule-publication-retry") {
      if (
        preflight.kind !== "schedule-publication-retry" ||
        !plan.doAlarmEffect ||
        plan.doAlarmEffect.add.length !== 1 ||
        plan.doAlarmEffect.remove.length !== 1 ||
        record.addedWakeMemberships.length !== 1 ||
        !sameWakeMembership(
          record.addedWakeMemberships[0]!.membership,
          plan.doAlarmEffect.add[0]!,
        ) ||
        !samePayloadRef(
          record.addedWakeMemberships[0]!.membership.envelope,
          preflight.value.nextWakeMembership.envelope,
        ) ||
        plan.doAlarmEffect.add[0]!.dueAt !== transition.nextRetryAt ||
        plan.doAlarmEffect.remove[0] !== preflight.value.priorWake.envelopeId
      )
        return { kind: "unavailable" };

      const {
        operation,
        attempt,
        retryState,
        reusableOutput,
        failureObservation,
        publicationStep,
        publicationRequest,
        publicationReceipt,
        currentGeneration,
        currentRevision,
        generationStart,
        nextWakeMembership,
        nextWake,
        priorWakeMembership,
        priorWake,
      } = preflight.value;
      const currentOperation = readOperationRow(sql, scopeKey, transition.operationId);
      const currentAttempt = readAuthorityRow(
        sql,
        scopeKey,
        "attempt",
        sortKey("attempt", transition.operationId, transition.attemptId),
      );
      const currentRetryState = readAuthorityRow(
        sql,
        scopeKey,
        "regeneration-retry-state",
        sortKey("regeneration-retry-state", transition.operationId),
      );
      const currentStep = readAuthorityRow(
        sql,
        scopeKey,
        "external-step",
        sortKey("external-step", publicationStep.stepId),
      );
      const currentGenerationValue = readAuthorityRow(
        sql,
        scopeKey,
        "variant-generation",
        sortKey("variant-generation", currentGeneration.variantId),
      );
      const currentRevisionValue = readAuthorityRow(
        sql,
        scopeKey,
        "publication-revision",
        sortKey("publication-revision"),
      );
      const currentPriorWake = readWakeMembershipById(sql, scopeKey, priorWake.envelopeId);

      if (
        !currentOperation ||
        !("initialAttemptId" in currentOperation) ||
        !currentAttempt ||
        !("ownerEpoch" in currentAttempt) ||
        !currentRetryState ||
        !("remainingAdditionalAttempts" in currentRetryState) ||
        !currentStep ||
        !("stepId" in currentStep) ||
        !("exactTargetDigest" in currentStep) ||
        !currentGenerationValue ||
        !("currentGenerationId" in currentGenerationValue) ||
        !currentRevisionValue ||
        !("currentRevision" in currentRevisionValue) ||
        !currentPriorWake ||
        currentOperation.rowVersion !== transition.expectedOperationVersion ||
        currentOperation.rowVersion !== operation.rowVersion ||
        currentAttempt.rowVersion !== attempt.rowVersion ||
        currentRetryState.rowVersion !== transition.expectedRetryRowVersion ||
        currentRetryState.rowVersion !== retryState.rowVersion ||
        currentStep.rowVersion !== publicationStep.rowVersion ||
        currentGenerationValue.rowVersion !== currentGeneration.rowVersion ||
        currentRevisionValue.rowVersion !== currentRevision.rowVersion ||
        !(await sameAuthorityValue(currentOperation, operation)) ||
        !(await sameAuthorityValue(currentAttempt, attempt)) ||
        !(await sameAuthorityValue(currentRetryState, retryState)) ||
        !(await sameAuthorityValue(currentStep, publicationStep)) ||
        !(await sameAuthorityValue(currentGenerationValue, currentGeneration)) ||
        !(await sameAuthorityValue(currentRevisionValue, currentRevision)) ||
        !(await sameAuthorityValue(currentPriorWake, priorWakeMembership)) ||
        actualFence !== transition.expectedFence ||
        transition.expectedFence !== marker.expectedFence ||
        currentOperation.rowVersion >= Number.MAX_SAFE_INTEGER ||
        currentAttempt.rowVersion >= Number.MAX_SAFE_INTEGER ||
        currentRetryState.rowVersion >= Number.MAX_SAFE_INTEGER ||
        marker.rowVersion >= Number.MAX_SAFE_INTEGER ||
        currentGeneration.currentAttemptId !== transition.attemptId ||
        currentRevision.currentRevision !== generationStart.publicationRevision ||
        publicationStep.state !== "observed" ||
        publicationRequest.kind !== "publish-generation" ||
        publicationReceipt.kind !== "provider-failure" ||
        failureObservation.kind !== "response-received" ||
        reusableOutput.start.attemptId !== attempt.attemptId ||
        generationStart.attemptId !== attempt.attemptId ||
        nextWake.operationId !== transition.operationId ||
        nextWake.attemptId !== transition.attemptId ||
        nextWake.dueAt !== transition.nextRetryAt ||
        priorWake.operationId !== transition.operationId ||
        priorWake.attemptId !== transition.attemptId ||
        priorWake.dueAt > failureObservation.observedAt.epochMs
      )
        return { kind: "conflict", scheduleVersion };

      const nextOperation: OperationRow = {
        ...currentOperation,
        phase: "waiting-wake",
        rowVersion: currentOperation.rowVersion + 1,
      };
      const nextAttempt: AttemptRow = {
        ...currentAttempt,
        phase: "waiting-wake",
        rowVersion: currentAttempt.rowVersion + 1,
      };
      const nextRetryState: RegenerationRetryStateRow = {
        ...currentRetryState,
        remainingAdditionalAttempts: transition.remainingAdditionalAttempts,
        nextAttemptIndex: transition.completedAdditionalAttempts,
        nextRetryAt: transition.nextRetryAt,
        reusableOutput: transition.reusableOutput,
        rowVersion: currentRetryState.rowVersion + 1,
      };
      const receipt: AppliedTransition["receipt"] = {
        transitionId: transition.transitionId,
        commitAttemptId: transition.commitAttemptId,
        plan: record.planRef,
        exactPlanDigest: record.exactPlanDigest,
        status: "applied",
        resultingFence: actualFence,
        rowVersion: marker.rowVersion + 1,
        operationId: transition.operationId,
        candidateMutation: null,
      };
      const nextMarker: CommitAttemptRow = {
        ...marker,
        status: "applied",
        positiveReceipt: receipt,
        negativeReceipt: null,
        rowVersion: marker.rowVersion + 1,
      };

      if (
        !wakeChange ||
        !safeInteger(wakeChange.nextAlarmAt) ||
        wakeChange.additions.length !== 1 ||
        wakeChange.removals.length !== 1 ||
        !(await sameAuthorityValue(wakeChange.additions[0]!.membership, nextWakeMembership)) ||
        wakeChange.removals[0] !== priorWake.envelopeId
      )
        return { kind: "conflict", scheduleVersion };

      writeAuthorityRow(sql, scopeKey, nextOperation);
      writeAuthorityRow(sql, scopeKey, nextAttempt);
      writeAuthorityRow(sql, scopeKey, nextRetryState);
      writeAuthorityRow(sql, scopeKey, nextMarker);
      await commitWakeScheduleChange(this.ctx.storage, sql, scopeKey, wakeChange);
      return {
        kind: "applied",
        scheduleVersion: wakeChange.nextScheduleVersion,
        alarmAt: wakeChange.nextAlarmAt,
        admission: null,
        commit: { kind: "applied", receipt },
        receipt,
        wakeEffect: {
          membership: wakeChange.additions[0]!.membership,
          scheduleVersion: wakeChange.nextScheduleVersion,
          alarmAt: wakeChange.nextAlarmAt,
        },
      };
    }

    return { kind: "unavailable" };
  }

  async #applyPreparedAuthorityProgram(
    record: PreparedAuthorityProgram,
  ): Promise<DoAlarmTransactionResult> {
    const { plan, planRef, exactPlanDigest, action, configuration } = record;
    const sql = this.ctx.storage.sql;
    const scopeKey = plan.scopeKey;
    const expectedScope = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);
    const schedule = readWakeSchedule(sql, scopeKey);

    if (scopeKey !== expectedScope || schedule === undefined) return { kind: "unavailable" };

    const scheduleVersion = schedule?.schedule_version ?? 0;
    const alarmAt = schedule?.earliest_due_at ?? null;
    const markerValue = readAuthorityRow(
      sql,
      scopeKey,
      "commit-attempt",
      sortKey("commit-attempt", plan.commitAttemptId),
    );

    if (!markerValue || !("expectedConditionsDigest" in markerValue))
      return { kind: "unknown", commitAttemptId: plan.commitAttemptId };

    const marker = markerValue as CommitAttemptRow;

    if (
      marker.status !== "prepared" ||
      marker.rowVersion !== record.facts.markerVersion ||
      marker.commitAttemptId !== record.facts.commitAttemptId ||
      marker.transitionId !== record.facts.transitionId ||
      !samePayloadRef(marker.plan, planRef) ||
      marker.exactPlanDigest !== exactPlanDigest ||
      exactPlanDigest !== planRef.digest ||
      marker.expectedConditionsDigest !== plan.expectedConditionsDigest
    )
      return { kind: "unknown", commitAttemptId: plan.commitAttemptId };

    if (action === "exclude")
      return this.#applyExclusionProgram(record, marker, scheduleVersion, alarmAt);

    if (
      plan.kind === "transition" &&
      (plan.plan.kind === "elect-selected-pending" || plan.plan.kind === "join-selected-pending")
    ) {
      const conditions = plan.plan.conditions;
      const revision = readAuthorityRow(
        sql,
        scopeKey,
        "publication-revision",
        sortKey("publication-revision"),
      );
      const fence = scopeFence(sql, scopeKey);

      if (
        !revision ||
        !("currentRevision" in revision) ||
        revision.scopeKey !== scopeKey ||
        conditions.address.scopeKey !== scopeKey ||
        revision.currentRevision !== configuration.publicationRevision ||
        revision.currentRevision !== conditions.address.revision ||
        revision.rowVersion !== conditions.expectedRevisionVersion ||
        fence !== conditions.expectedFence ||
        marker.expectedFence !== conditions.expectedFence ||
        !revision.staticPolicy ||
        revision.staticPolicy.version !== conditions.expectedStaticPolicy.version ||
        revision.staticPolicy.commitAttemptId !== conditions.expectedStaticPolicy.commitAttemptId ||
        !samePayloadRef(revision.staticPolicy.policy, conditions.expectedStaticPolicy.policy)
      )
        return { kind: "conflict", scheduleVersion };

      return { kind: "unavailable" };
    }

    if (
      plan.kind === "transition" &&
      (plan.plan.kind === "prepare-external-step" ||
        plan.plan.kind === "external-step-state" ||
        plan.plan.kind === "wake-membership" ||
        plan.plan.kind === "begin-generation" ||
        plan.plan.kind === "admit-recovery" ||
        plan.plan.kind === "timeout-attempt" ||
        plan.plan.kind === "settle-initial" ||
        plan.plan.kind === "settle-recovery" ||
        plan.plan.kind === "publish-generation" ||
        plan.plan.kind === "schedule-publication-retry" ||
        plan.plan.kind === "revoke-operation" ||
        plan.plan.kind === "refresh-wake-schedule")
    )
      return this.#applyNativeTransitionProgram(record, marker, scheduleVersion, alarmAt);

    if (plan.kind === "transition" && plan.plan.kind === "close-candidate-initialization")
      return this.#applyInitializationClosureProgram(record, marker, scheduleVersion, alarmAt);

    if (
      plan.kind === "transition" &&
      (plan.plan.kind === "create-admission-candidate" ||
        plan.plan.kind === "advance-admission-candidate" ||
        plan.plan.kind === "retire-admission-candidate" ||
        plan.plan.kind === "retire-admission-candidate-wake" ||
        plan.plan.kind === "link-admission-preparation" ||
        plan.plan.kind === "expire-unaccepted-candidate")
    )
      return this.#applyCandidateMutationProgram(record, marker, scheduleVersion, alarmAt);

    if (plan.kind === "admission")
      return this.#applyAdmissionProgram(record, marker, scheduleVersion);

    if (plan.kind !== "transition") return { kind: "unavailable" };

    if (plan.plan.kind === "record-shared-live-activation")
      return this.#applySharedLiveActivation(record, marker, scheduleVersion, alarmAt);

    if (plan.plan.kind === "bind-static-revision-policy")
      return this.#applyStaticRevisionPolicyBinding(record, marker, scheduleVersion, alarmAt);

    if (plan.plan.kind === "retention")
      return this.#applyRetention(record, marker, scheduleVersion, alarmAt);

    if (plan.plan.kind === "activate-selector")
      return this.#applySelectorActivation(record, marker, scheduleVersion, alarmAt);

    if (plan.plan.kind !== "materialize-selector-range") return { kind: "unavailable" };
    const materialization = plan.plan.plan;
    const rangeContent = plan.plan.rangeContent;
    const association = record.selectorAssociation;
    const fenceRead = readScopeFenceRow(sql, scopeKey);

    if (fenceRead === undefined) return { kind: "unavailable" };
    const actualFence = fenceRead && "fence" in fenceRead ? fenceRead.fence : 0;
    const intentValue = readAuthorityRow(
      sql,
      scopeKey,
      "effective-intent",
      sortKey("effective-intent", materialization.operationId),
    );
    const progressValue = readAuthorityRow(
      sql,
      scopeKey,
      "selector-progress",
      sortKey("selector-progress", materialization.operationId, rangeContent.selectorSetId),
    );

    const wakeChange =
      plan.doAlarmEffect === null
        ? record.addedWakeMemberships.length === 0
          ? null
          : undefined
        : prepareWakeScheduleChange(sql, scopeKey, plan.doAlarmEffect, record.addedWakeMemberships);

    if (
      wakeChange === undefined ||
      actualFence !== materialization.expectedFence ||
      !intentValue ||
      !staticAuthorityPayloadCodec.isEffectiveIntentRow(intentValue) ||
      intentValue.indexState !== "pending" ||
      intentValue.operationId !== materialization.operationId ||
      !samePayloadRef(intentValue.manifest, materialization.selectorSet) ||
      !progressValue ||
      !staticAuthorityPayloadCodec.isSelectorMaterializationProgressRow(progressValue) ||
      progressValue.operationId !== materialization.operationId ||
      progressValue.selectorSetId !== rangeContent.selectorSetId ||
      progressValue.manifestDigest !== materialization.manifestDigest ||
      progressValue.fence > actualFence ||
      progressValue.progressVersion !== materialization.expectedProgress ||
      progressValue.rowVersion !== materialization.expectedProgressRowVersion ||
      progressValue.nextSequence !== materialization.fromSequence ||
      progressValue.nextCursor !== materialization.sourceCursor ||
      progressValue.coverageDigest !== materialization.expectedCoverageDigest ||
      materialization.nextProgress !== materialization.expectedProgress + 1 ||
      materialization.throughSequenceExclusive <= materialization.fromSequence ||
      rangeContent.operationId !== materialization.operationId ||
      rangeContent.selectorSetId !== rangeContent.rows[0]?.selectorSetId ||
      rangeContent.fromSequence !== materialization.fromSequence ||
      rangeContent.throughSequenceExclusive !== materialization.throughSequenceExclusive ||
      rangeContent.rangeDigest !== materialization.rangeDigest ||
      rangeContent.rows.length !==
        materialization.throughSequenceExclusive - materialization.fromSequence ||
      !association ||
      association.scopeKey !== scopeKey ||
      association.operationId !== materialization.operationId ||
      association.selectorSetId !== rangeContent.selectorSetId ||
      association.manifestDigest !== materialization.manifestDigest ||
      association.fromSequence !== materialization.fromSequence ||
      association.throughSequenceExclusive !== materialization.throughSequenceExclusive ||
      association.commitAttemptId !== materialization.commitAttemptId ||
      association.transitionId !== materialization.transitionId ||
      !samePayloadRef(association.planRef, planRef) ||
      association.exactPlanDigest !== exactPlanDigest ||
      !samePayloadRef(association.rangeRef, materialization.range) ||
      association.rangeDigest !== materialization.rangeDigest ||
      progressValue.rowVersion >= Number.MAX_SAFE_INTEGER ||
      actualFence >= Number.MAX_SAFE_INTEGER ||
      marker.rowVersion >= Number.MAX_SAFE_INTEGER
    )
      return { kind: "conflict", scheduleVersion };

    for (let index = 0; index < rangeContent.rows.length; index++) {
      const row = rangeContent.rows[index]!;
      const expectedSequence = materialization.fromSequence + index;

      if (
        row.sequence !== expectedSequence ||
        row.operationId !== materialization.operationId ||
        row.selectorSetId !== rangeContent.selectorSetId ||
        !samePayloadRef(row.manifest, intentValue.manifest) ||
        row.operationKind !== intentValue.operationKind ||
        !sameFreshness(row.freshness, intentValue.freshness) ||
        row.requiredPurge !== intentValue.requiredPurge ||
        !Number.isSafeInteger(row.rowVersion) ||
        row.rowVersion < 1 ||
        row.acceptedAt.epochMs !== intentValue.acceptedAt.epochMs ||
        row.acceptedAt.observationId !== intentValue.acceptedAt.observationId ||
        row.effectiveAt.epochMs !== intentValue.effectiveAt.epochMs ||
        row.effectiveAt.observationId !== intentValue.effectiveAt.observationId ||
        row.cutoffFence !== intentValue.cutoffFence
      )
        return { kind: "unavailable" };

      const existing = readAuthorityRow(
        sql,
        scopeKey,
        "selector-index",
        sortKey(
          "selector-index",
          row.selectorDigest,
          row.operationId,
          row.selectorSetId,
          String(row.sequence),
        ),
      );

      if (existing !== null) return { kind: "conflict", scheduleVersion };
    }

    const existingAssociation = sql
      .exec<StoredAppliedSelectorRange>(
        "SELECT from_sequence, association_json FROM applied_selector_ranges WHERE scope_key = ? AND operation_id = ? AND selector_set_id = ? AND from_sequence = ?",
        association.scopeKey,
        association.operationId,
        association.selectorSetId,
        association.fromSequence,
      )
      .toArray();

    if (existingAssociation.length !== 0) return { kind: "conflict", scheduleVersion };

    const nextFence = actualFence + 1;
    const nextScopeFence: ScopeFenceRow =
      fenceRead && "fence" in fenceRead
        ? { ...fenceRead, fence: nextFence, rowVersion: fenceRead.rowVersion + 1 }
        : { scopeKey, fence: nextFence, rowVersion: 1 };
    const nextProgress: SelectorProgressRow = {
      ...progressValue,
      nextSequence: materialization.throughSequenceExclusive,
      nextCursor: materialization.nextCursor,
      coveredCount: materialization.throughSequenceExclusive - 1,
      coverageDigest: materialization.nextCoverageDigest,
      progressVersion: materialization.nextProgress,
      fence: nextFence,
      rowVersion: progressValue.rowVersion + 1,
    };
    const receipt: AppliedTransition["receipt"] = {
      transitionId: materialization.transitionId,
      commitAttemptId: materialization.commitAttemptId,
      plan: planRef,
      exactPlanDigest,
      status: "applied",
      resultingFence: nextFence,
      rowVersion: marker.rowVersion + 1,
      operationId: materialization.operationId,
      candidateMutation: null,
    };
    const nextMarker: CommitAttemptRow = {
      ...marker,
      status: "applied",
      positiveReceipt: receipt,
      negativeReceipt: null,
      rowVersion: marker.rowVersion + 1,
    };

    if (!writeAppliedSelectorRangeAssociation(sql, association))
      return { kind: "conflict", scheduleVersion };

    for (const row of rangeContent.rows) writeAuthorityRow(sql, scopeKey, row);
    writeAuthorityRow(sql, scopeKey, nextProgress);
    writeAuthorityRow(sql, scopeKey, nextScopeFence);
    writeAuthorityRow(sql, scopeKey, nextMarker);

    if (wakeChange) await commitWakeScheduleChange(this.ctx.storage, sql, scopeKey, wakeChange);

    const resultingScheduleVersion = wakeChange?.nextScheduleVersion ?? scheduleVersion;
    const resultingAlarmAt = wakeChange ? wakeChange.nextAlarmAt : alarmAt;
    const wakeEffect =
      wakeChange && wakeChange.additions.length === 1 && wakeChange.nextAlarmAt !== null
        ? {
            membership: wakeChange.additions[0]!.membership,
            scheduleVersion: wakeChange.nextScheduleVersion,
            alarmAt: wakeChange.nextAlarmAt,
          }
        : null;

    return {
      kind: "applied",
      scheduleVersion: resultingScheduleVersion,
      alarmAt: resultingAlarmAt,
      admission: null,
      commit: { kind: "applied", receipt },
      receipt,
      wakeEffect,
    };
  }

  #applyExclusionProgram(
    record: PreparedAuthorityProgram,
    marker: CommitAttemptRow,
    scheduleVersion: number,
    alarmAt: number | null,
  ): DoAlarmTransactionResult {
    const { plan, planRef, exactPlanDigest } = record;
    const sql = this.ctx.storage.sql;
    const markerOnlyAdmission = plan.kind === "admission" && plan.exclusion.keyExpiry === null;
    const markerOnlyCandidate =
      plan.kind === "transition" &&
      (plan.plan.kind === "create-admission-candidate" ||
        plan.plan.kind === "advance-admission-candidate" ||
        plan.plan.kind === "link-admission-preparation" ||
        plan.plan.kind === "retire-admission-candidate" ||
        plan.plan.kind === "expire-unaccepted-candidate" ||
        plan.plan.kind === "retire-admission-candidate-wake");

    if (
      record.addedWakeMemberships.length !== 0 ||
      (plan.doAlarmEffect !== null && !markerOnlyAdmission && !markerOnlyCandidate)
    )
      return { kind: "unavailable" };

    const actualFence = scopeFence(sql, plan.scopeKey);

    if (actualFence === undefined) return { kind: "unavailable" };

    let orphanExclusionFence: number | null = null;

    if (
      record.action === "exclude" &&
      plan.kind === "transition" &&
      plan.plan.kind === "prepare-external-step" &&
      plan.plan.address.action === "cdn-purge" &&
      record.nativeTransitionPreflight?.kind === "external-step-preparation"
    )
      orphanExclusionFence = record.nativeTransitionPreflight.value.orphanExclusionFence;

    if (orphanExclusionFence !== null) {
      if (
        plan.kind !== "transition" ||
        plan.plan.kind !== "prepare-external-step" ||
        plan.plan.address.action !== "cdn-purge"
      )
        return { kind: "unknown", commitAttemptId: plan.commitAttemptId };

      const transition = plan.plan;
      const preflight = record.nativeTransitionPreflight;

      if (
        !preflight ||
        preflight.kind !== "external-step-preparation" ||
        preflight.value.orphanExclusionFence !== orphanExclusionFence
      )
        return { kind: "unknown", commitAttemptId: plan.commitAttemptId };

      const currentOperationValue = readOperationRow(
        sql,
        plan.scopeKey,
        transition.address.operationId,
      );
      const currentAttemptValue = readAuthorityRow(
        sql,
        plan.scopeKey,
        "attempt",
        sortKey("attempt", transition.address.operationId, transition.address.attemptId),
      );
      const currentMarkerValue = readAuthorityRow(
        sql,
        plan.scopeKey,
        "commit-attempt",
        sortKey("commit-attempt", plan.commitAttemptId),
      );
      const expectedStepValue = readAuthorityRow(
        sql,
        plan.scopeKey,
        "external-step",
        sortKey("external-step", transition.stepId),
      );
      const observedAt = Date.now();

      if (
        !currentOperationValue ||
        !("initialAttemptId" in currentOperationValue) ||
        !currentAttemptValue ||
        !("ownerEpoch" in currentAttemptValue) ||
        expectedStepValue !== null ||
        expectedStepValue === undefined ||
        currentMarkerValue === undefined ||
        currentMarkerValue === null ||
        !staticAuthorityPayloadCodec.isCommitAttemptRow(currentMarkerValue)
      )
        return { kind: "unknown", commitAttemptId: plan.commitAttemptId };

      const currentOperation = currentOperationValue as OperationRow;
      const currentAttempt = currentAttemptValue as AttemptRow;

      if (
        !sameStoredAuthorityJson(currentOperation, preflight.value.operation) ||
        !sameStoredAuthorityJson(currentAttempt, preflight.value.attempt) ||
        currentOperation.operationId !== transition.address.operationId ||
        currentOperation.initialAttemptId !== transition.address.attemptId ||
        currentOperation.activeRecoveryAttempt !== null ||
        currentOperation.operationKind !== "invalidate" ||
        currentOperation.requiredPurge !== "required" ||
        currentAttempt.operationId !== transition.address.operationId ||
        currentAttempt.attemptId !== transition.address.attemptId ||
        currentAttempt.kind !== "initial" ||
        transition.address.phase !== "initial" ||
        preflight.value.operation.initialAttemptId !== transition.address.attemptId ||
        preflight.value.operation.activeRecoveryAttempt !== null ||
        preflight.value.attempt.kind !== "initial" ||
        transition.expectedRowVersion !== null ||
        transition.candidateCondition !== null ||
        transition.regenerationRequestAnchor !== null ||
        transition.fixedDeadline === null ||
        !samePolicyInstant(transition.fixedDeadline, currentAttempt.clock.fixedDeadline) ||
        !Number.isSafeInteger(observedAt) ||
        observedAt < transition.fixedDeadline.epochMs ||
        !Number.isSafeInteger(transition.expectedFence) ||
        transition.expectedFence < 0 ||
        !Number.isSafeInteger(orphanExclusionFence) ||
        orphanExclusionFence < transition.expectedFence ||
        marker.scopeKey !== plan.scopeKey ||
        marker.status !== "prepared" ||
        marker.rowVersion !== record.facts.markerVersion ||
        marker.rowVersion !== 1 ||
        marker.commitAttemptId !== plan.commitAttemptId ||
        marker.transitionId !== plan.transitionId ||
        marker.expectedFence !== transition.expectedFence ||
        !samePayloadRef(marker.plan, record.planRef) ||
        marker.exactPlanDigest !== record.exactPlanDigest ||
        record.exactPlanDigest !== record.planRef.digest ||
        marker.expectedConditionsDigest !== plan.expectedConditionsDigest ||
        marker.positiveReceipt !== null ||
        marker.negativeReceipt !== null ||
        marker.rowVersion >= Number.MAX_SAFE_INTEGER ||
        actualFence >= Number.MAX_SAFE_INTEGER
      )
        return { kind: "unknown", commitAttemptId: plan.commitAttemptId };

      if (actualFence !== orphanExclusionFence) return { kind: "conflict", scheduleVersion };
      const currentMarker = currentMarkerValue as CommitAttemptRow;

      if (
        !sameStoredAuthorityJson(currentMarker, marker) ||
        currentMarker.status !== "prepared" ||
        currentMarker.rowVersion !== record.facts.markerVersion ||
        currentMarker.rowVersion !== 1 ||
        currentMarker.commitAttemptId !== plan.commitAttemptId ||
        currentMarker.transitionId !== plan.transitionId ||
        currentMarker.expectedFence !== transition.expectedFence ||
        !samePayloadRef(currentMarker.plan, record.planRef) ||
        currentMarker.exactPlanDigest !== record.exactPlanDigest ||
        currentMarker.expectedConditionsDigest !== plan.expectedConditionsDigest ||
        currentMarker.positiveReceipt !== null ||
        currentMarker.negativeReceipt !== null
      )
        return { kind: "unknown", commitAttemptId: plan.commitAttemptId };

      const receipt: CommitExclusionReceipt = {
        transitionId: plan.transitionId,
        commitAttemptId: plan.commitAttemptId,
        plan: record.planRef,
        exactPlanDigest: record.exactPlanDigest,
        status: "excluded",
        reason: plan.exclusion.reason,
        resultingFence: actualFence,
        rowVersion: marker.rowVersion + 1,
        operationId: null,
        resultingKeyEpoch: null,
      };

      if (
        !staticAuthorityPolicy.validateCommitExclusionReceipt(
          plan,
          record.planRef,
          record.exactPlanDigest,
          receipt,
          actualFence,
        )
      )
        return { kind: "unavailable" };

      const nextMarker: CommitAttemptRow = {
        ...marker,
        status: "excluded",
        positiveReceipt: null,
        negativeReceipt: receipt,
        rowVersion: marker.rowVersion + 1,
      };

      writeAuthorityRow(sql, plan.scopeKey, nextMarker);
      return {
        kind: "excluded",
        scheduleVersion,
        alarmAt,
        receipt,
        wakeEffect: null,
      };
    }

    const expectedFence =
      plan.kind === "admission"
        ? plan.plan.expectedFence
        : "expectedFence" in plan.plan
          ? plan.plan.expectedFence
          : actualFence;

    if (
      (markerOnlyAdmission || markerOnlyCandidate
        ? actualFence < expectedFence
        : actualFence !== expectedFence) ||
      actualFence >= Number.MAX_SAFE_INTEGER ||
      marker.rowVersion >= Number.MAX_SAFE_INTEGER
    )
      return { kind: "conflict", scheduleVersion };

    let resultingFence = actualFence;
    let resultingKeyEpoch: CommitExclusionReceipt["resultingKeyEpoch"] = null;
    const operationId: string | null =
      plan.kind === "admission"
        ? plan.plan.operationId
        : "operationId" in plan.plan
          ? plan.plan.operationId
          : null;
    let updatedKey: KeyAssociationRow | null = null;
    let updatedFence: ScopeFenceRow | null = null;

    if (plan.kind === "admission" && plan.exclusion.keyExpiry !== null) {
      const keyExpiry = plan.exclusion.keyExpiry;
      const condition = keyExpiry.condition;
      const replacement = plan.plan.replacement;

      if (
        replacement === null ||
        !sameKeyAddress(condition.key, plan.plan.key) ||
        !sameKeyAddress(condition.key, replacement.key) ||
        condition.previousOperationId !== plan.plan.replacementOf ||
        condition.previousOperationId !== replacement.previousOperationId ||
        condition.expectedKeyEpoch !== plan.plan.expectedKeyEpoch ||
        condition.expectedKeyEpoch !== replacement.expectedKeyEpoch ||
        condition.expectedKeyRowVersion !== plan.plan.expectedKeyRowVersion ||
        condition.expectedKeyRowVersion !== replacement.expectedKeyRowVersion ||
        condition.expectedFence !== plan.plan.expectedFence ||
        condition.expectedFence !== replacement.expectedFence ||
        condition.authoritativeLookupUntil.epochMs !==
          replacement.authoritativeLookupUntil.epochMs ||
        condition.authoritativeLookupUntil.observationId !==
          replacement.authoritativeLookupUntil.observationId ||
        keyExpiry.nextKeyEpoch !== plan.plan.nextKeyEpoch ||
        keyExpiry.nextFence !== plan.plan.expectedFence + 1 ||
        plan.plan.nextKeyEpoch !==
          staticAuthorityPolicy.deriveAdmissionKeyEpoch(plan.plan.key, plan.plan.transitionId)
      )
        return { kind: "unavailable" };

      const keyValue = readAuthorityRow(
        sql,
        plan.scopeKey,
        "key",
        sortKey("key", condition.key.revision, condition.key.keyDigest),
      );
      const priorOperation = readOperationRow(sql, plan.scopeKey, condition.previousOperationId);
      const revisionValue = readAuthorityRow(
        sql,
        plan.scopeKey,
        "publication-revision",
        sortKey("publication-revision"),
      );
      const fenceValue = readScopeFenceRow(sql, plan.scopeKey);

      if (
        !keyValue ||
        !("keyEpoch" in keyValue) ||
        "kind" in keyValue ||
        keyValue.keyEpoch !== condition.expectedKeyEpoch ||
        keyValue.rowVersion !== condition.expectedKeyRowVersion ||
        keyValue.operationId !== condition.previousOperationId ||
        !sameKeyAddress(keyValue.key, condition.key) ||
        keyValue.lookupUntil === null ||
        keyValue.lookupUntil.epochMs !== condition.authoritativeLookupUntil.epochMs ||
        keyValue.lookupUntil.observationId !== condition.authoritativeLookupUntil.observationId ||
        !priorOperation ||
        !("initialAttemptId" in priorOperation) ||
        !("phase" in priorOperation) ||
        priorOperation.operationId !== condition.previousOperationId ||
        !sameKeyAddress(priorOperation.key, condition.key) ||
        !["initial-settled", "terminal", "revoked", "timed-out"].includes(
          String(priorOperation.phase),
        ) ||
        !revisionValue ||
        !("currentRevision" in revisionValue) ||
        revisionValue.currentRevision !== plan.plan.publicationRevision ||
        revisionValue.authorityVersion !== plan.plan.revisionAuthorityVersion ||
        (fenceValue !== null && (!fenceValue || !("fence" in fenceValue))) ||
        keyValue.rowVersion >= Number.MAX_SAFE_INTEGER ||
        priorOperation.rowVersion >= Number.MAX_SAFE_INTEGER ||
        revisionValue.rowVersion >= Number.MAX_SAFE_INTEGER
      )
        return { kind: "conflict", scheduleVersion };

      updatedKey = {
        ...keyValue,
        keyEpoch: keyExpiry.nextKeyEpoch,
        rowVersion: keyValue.rowVersion + 1,
      };
      resultingFence = keyExpiry.nextFence;
      resultingKeyEpoch = keyExpiry.nextKeyEpoch;
      updatedFence =
        fenceValue && "fence" in fenceValue
          ? { ...fenceValue, fence: resultingFence, rowVersion: fenceValue.rowVersion + 1 }
          : { scopeKey: plan.scopeKey, fence: resultingFence, rowVersion: 1 };
    }

    const receipt: CommitExclusionReceipt = {
      transitionId: plan.transitionId,
      commitAttemptId: plan.commitAttemptId,
      plan: planRef,
      exactPlanDigest,
      status: "excluded",
      reason: plan.exclusion.reason,
      resultingFence,
      rowVersion: marker.rowVersion + 1,
      operationId,
      resultingKeyEpoch,
    };

    if (
      !staticAuthorityPolicy.validateCommitExclusionReceipt(plan, planRef, exactPlanDigest, receipt)
    )
      return { kind: "unavailable" };

    const nextMarker: CommitAttemptRow = {
      ...marker,
      status: "excluded",
      positiveReceipt: null,
      negativeReceipt: receipt,
      rowVersion: marker.rowVersion + 1,
    };

    if (updatedKey) writeAuthorityRow(sql, plan.scopeKey, updatedKey);
    if (updatedFence) writeAuthorityRow(sql, plan.scopeKey, updatedFence);
    writeAuthorityRow(sql, plan.scopeKey, nextMarker);

    return {
      kind: "excluded",
      scheduleVersion,
      alarmAt,
      receipt,
      wakeEffect: null,
    };
  }

  #applyStaticRevisionPolicyBinding(
    record: PreparedAuthorityProgram,
    marker: CommitAttemptRow,
    scheduleVersion: number,
    alarmAt: number | null,
  ): DoAlarmTransactionResult {
    const plan = record.plan;

    if (
      plan.kind !== "transition" ||
      plan.plan.kind !== "bind-static-revision-policy" ||
      plan.doAlarmEffect !== null ||
      record.addedWakeMemberships.length !== 0
    )
      return { kind: "unavailable" };

    const binding = plan.plan;
    const sql = this.ctx.storage.sql;
    const fence = scopeFence(sql, plan.scopeKey);
    const row = readAuthorityRow(
      sql,
      plan.scopeKey,
      "publication-revision",
      sortKey("publication-revision"),
    );

    if (
      fence === undefined ||
      fence !== binding.expectedFence ||
      !row ||
      !("currentRevision" in row) ||
      row.scopeKey !== plan.scopeKey ||
      row.currentRevision !== binding.revision ||
      row.authorityVersion !== binding.expectedAuthorityVersion ||
      row.rowVersion !== binding.expectedRevisionRowVersion ||
      !samePayloadRef(row.activationEvidence, binding.activationEvidence) ||
      Object.hasOwn(row, "staticPolicy") ||
      marker.expectedFence !== binding.expectedFence ||
      !Number.isSafeInteger(row.rowVersion) ||
      row.rowVersion < 1 ||
      row.rowVersion >= Number.MAX_SAFE_INTEGER ||
      !Number.isSafeInteger(marker.rowVersion) ||
      marker.rowVersion < 1 ||
      marker.rowVersion >= Number.MAX_SAFE_INTEGER
    )
      return { kind: "conflict", scheduleVersion };

    const receipt: AppliedTransition["receipt"] = {
      transitionId: binding.transitionId,
      commitAttemptId: binding.commitAttemptId,
      plan: record.planRef,
      exactPlanDigest: record.exactPlanDigest,
      status: "applied",
      resultingFence: fence,
      rowVersion: marker.rowVersion + 1,
      operationId: null,
      candidateMutation: null,
    };
    const nextRevision: PublicationRevisionRow = {
      ...row,
      staticPolicy: {
        version: 1,
        policy: binding.policy,
        commitAttemptId: binding.commitAttemptId,
      },
      rowVersion: row.rowVersion + 1,
    };
    const nextMarker: CommitAttemptRow = {
      ...marker,
      status: "applied",
      positiveReceipt: receipt,
      negativeReceipt: null,
      rowVersion: marker.rowVersion + 1,
    };

    writeAuthorityRow(sql, plan.scopeKey, nextRevision);
    writeAuthorityRow(sql, plan.scopeKey, nextMarker);
    return {
      kind: "applied",
      scheduleVersion,
      alarmAt,
      admission: null,
      commit: { kind: "applied", receipt },
      receipt,
      wakeEffect: null,
    };
  }

  #applySharedLiveActivation(
    record: PreparedAuthorityProgram,
    marker: CommitAttemptRow,
    scheduleVersion: number,
    alarmAt: number | null,
  ): DoAlarmTransactionResult {
    const plan = record.plan;

    if (
      plan.kind !== "transition" ||
      plan.plan.kind !== "record-shared-live-activation" ||
      plan.doAlarmEffect !== null ||
      record.addedWakeMemberships.length !== 0
    )
      return { kind: "unavailable" };

    const activation = plan.plan;
    const sql = this.ctx.storage.sql;
    const scopeKey = plan.scopeKey;
    const actualFence = scopeFence(sql, scopeKey);
    const revisionValue = readAuthorityRow(
      sql,
      scopeKey,
      "publication-revision",
      sortKey("publication-revision"),
    );

    if (
      actualFence === undefined ||
      actualFence !== activation.expectedFence ||
      revisionValue === undefined ||
      activation.expectedFence >= Number.MAX_SAFE_INTEGER ||
      marker.rowVersion >= Number.MAX_SAFE_INTEGER
    )
      return { kind: "conflict", scheduleVersion };

    const currentRevision =
      revisionValue && "currentRevision" in revisionValue ? revisionValue : null;

    if (
      (currentRevision?.rowVersion ?? null) !== activation.expectedRevisionRowVersion ||
      (activation.supersededActivation === null
        ? currentRevision !== null
        : currentRevision?.currentRevision !== activation.supersededActivation) ||
      (currentRevision !== null &&
        (!Number.isSafeInteger(currentRevision.rowVersion) ||
          currentRevision.rowVersion >= Number.MAX_SAFE_INTEGER))
    )
      return { kind: "conflict", scheduleVersion };

    let superseded: SupersededRevisionRow | null = null;

    if (activation.supersededActivation !== null) {
      const prior = readAuthorityRow(
        sql,
        scopeKey,
        "superseded-revision",
        sortKey("superseded-revision", activation.supersededActivation),
      );

      if (prior !== null) return { kind: "conflict", scheduleVersion };

      superseded = {
        scopeKey,
        revision: activation.supersededActivation,
        supersededBy: activation.activatedIdentity,
        authorityVersion: activation.sharedAuthorityVersion,
        activationEvidence: activation.activationEvidence,
        ...(currentRevision?.staticPolicy === undefined
          ? {}
          : { staticPolicy: currentRevision.staticPolicy }),
        rowVersion: 1,
      };
    }

    const nextFence = activation.expectedFence + 1;
    const nextRevision: PublicationRevisionRow = {
      scopeKey,
      currentRevision: activation.activatedIdentity,
      authorityVersion: activation.sharedAuthorityVersion,
      activationEvidence: activation.activationEvidence,
      rowVersion: (currentRevision?.rowVersion ?? 0) + 1,
    };
    const fenceValue = readScopeFenceRow(sql, scopeKey);

    if (fenceValue === undefined) return { kind: "conflict", scheduleVersion };
    const nextFenceRow: ScopeFenceRow =
      fenceValue === null
        ? { scopeKey, fence: nextFence, rowVersion: 1 }
        : { ...fenceValue, fence: nextFence, rowVersion: fenceValue.rowVersion + 1 };
    const receipt: AppliedTransition["receipt"] = {
      transitionId: activation.transitionId,
      commitAttemptId: activation.commitAttemptId,
      plan: record.planRef,
      exactPlanDigest: record.exactPlanDigest,
      status: "applied",
      resultingFence: nextFence,
      rowVersion: marker.rowVersion + 1,
      operationId: null,
      candidateMutation: null,
    };
    const nextMarker: CommitAttemptRow = {
      ...marker,
      status: "applied",
      positiveReceipt: receipt,
      negativeReceipt: null,
      rowVersion: marker.rowVersion + 1,
    };

    writeAuthorityRow(sql, scopeKey, nextRevision);
    writeAuthorityRow(sql, scopeKey, nextFenceRow);
    if (superseded) writeAuthorityRow(sql, scopeKey, superseded);
    writeAuthorityRow(sql, scopeKey, nextMarker);

    return {
      kind: "applied",
      scheduleVersion,
      alarmAt,
      admission: null,
      commit: { kind: "applied", receipt },
      receipt,
      wakeEffect: null,
    };
  }

  #applySelectorActivation(
    record: PreparedAuthorityProgram,
    marker: CommitAttemptRow,
    scheduleVersion: number,
    alarmAt: number | null,
  ): DoAlarmTransactionResult {
    const plan = record.plan;
    const manifest = record.selectorActivationManifest;
    const manifestDigest = record.selectorActivationManifestDigest;

    if (
      plan.kind !== "transition" ||
      plan.plan.kind !== "activate-selector" ||
      plan.doAlarmEffect !== null ||
      record.addedWakeMemberships.length !== 0 ||
      !manifest ||
      manifestDigest === null
    )
      return { kind: "unavailable" };

    const activation = plan.plan;
    const verification = activation.verification;
    const scopeKey = plan.scopeKey;
    const sql = this.ctx.storage.sql;
    const actualFence = scopeFence(sql, scopeKey);

    if (actualFence === undefined) return { kind: "unavailable" };
    const intentValue = readAuthorityRow(
      sql,
      scopeKey,
      "effective-intent",
      sortKey("effective-intent", activation.operationId),
    );
    const progressValue = readAuthorityRow(
      sql,
      scopeKey,
      "selector-progress",
      sortKey("selector-progress", activation.operationId, manifest.selectorSetId),
    );

    if (
      actualFence !== activation.expectedFence ||
      actualFence !== verification.fence ||
      manifestDigest !== verification.manifestDigest ||
      manifest.selectorSetId !== verification.selectorSetId ||
      manifest.entries.length !== verification.expectedCount ||
      verification.observedCount !== verification.expectedCount ||
      verification.nextSequence !== manifest.entries.length + 1 ||
      !nonempty(verification.indexDigest) ||
      !intentValue ||
      !staticAuthorityPayloadCodec.isEffectiveIntentRow(intentValue) ||
      intentValue.indexState !== "pending" ||
      intentValue.operationId !== activation.operationId ||
      !samePayloadRef(intentValue.manifest, activation.selectorSet) ||
      !progressValue ||
      !staticAuthorityPayloadCodec.isSelectorMaterializationProgressRow(progressValue) ||
      progressValue.operationId !== activation.operationId ||
      progressValue.selectorSetId !== manifest.selectorSetId ||
      progressValue.manifestDigest !== manifestDigest ||
      progressValue.coveredCount !== manifest.entries.length ||
      progressValue.nextSequence !== verification.nextSequence ||
      progressValue.nextCursor !== null ||
      progressValue.coverageDigest !== verification.coverageDigest ||
      progressValue.progressVersion !== activation.expectedProgress ||
      progressValue.progressVersion !== verification.progressVersion ||
      progressValue.fence !== actualFence ||
      progressValue.rowVersion !== verification.rowVersion ||
      actualFence >= Number.MAX_SAFE_INTEGER ||
      intentValue.rowVersion >= Number.MAX_SAFE_INTEGER ||
      progressValue.rowVersion >= Number.MAX_SAFE_INTEGER ||
      marker.rowVersion >= Number.MAX_SAFE_INTEGER
    )
      return { kind: "conflict", scheduleVersion };

    const nextFence = actualFence + 1;
    const nextIntent: EffectiveIntentRow = {
      ...intentValue,
      indexState: "active",
      rowVersion: intentValue.rowVersion + 1,
    };
    const nextProgress: SelectorProgressRow = {
      ...progressValue,
      fence: nextFence,
      rowVersion: progressValue.rowVersion + 1,
    };
    const fenceValue = readScopeFenceRow(sql, scopeKey);

    if (fenceValue === undefined) return { kind: "unavailable" };

    if (
      fenceValue &&
      "fence" in fenceValue &&
      (!Number.isSafeInteger(fenceValue.rowVersion) ||
        fenceValue.rowVersion >= Number.MAX_SAFE_INTEGER)
    )
      return { kind: "conflict", scheduleVersion };

    const nextScopeFence: ScopeFenceRow =
      fenceValue && "fence" in fenceValue
        ? { ...fenceValue, fence: nextFence, rowVersion: fenceValue.rowVersion + 1 }
        : { scopeKey, fence: nextFence, rowVersion: 1 };
    const receipt: AppliedTransition["receipt"] = {
      transitionId: activation.transitionId,
      commitAttemptId: activation.commitAttemptId,
      plan: record.planRef,
      exactPlanDigest: record.exactPlanDigest,
      status: "applied",
      resultingFence: nextFence,
      rowVersion: marker.rowVersion + 1,
      operationId: activation.operationId,
      candidateMutation: null,
    };
    const nextMarker: CommitAttemptRow = {
      ...marker,
      status: "applied",
      positiveReceipt: receipt,
      negativeReceipt: null,
      rowVersion: marker.rowVersion + 1,
    };

    writeAuthorityRow(sql, scopeKey, nextIntent);
    writeAuthorityRow(sql, scopeKey, nextProgress);
    writeAuthorityRow(sql, scopeKey, nextScopeFence);
    writeAuthorityRow(sql, scopeKey, nextMarker);
    return {
      kind: "applied",
      scheduleVersion,
      alarmAt,
      admission: null,
      commit: { kind: "applied", receipt },
      receipt,
      wakeEffect: null,
    };
  }

  #applyRetention(
    record: PreparedAuthorityProgram,
    marker: CommitAttemptRow,
    scheduleVersion: number,
    alarmAt: number | null,
  ): DoAlarmTransactionResult {
    const plan = record.plan;
    const preflight = record.nativeTransitionPreflight;

    if (
      plan.kind !== "transition" ||
      plan.plan.kind !== "retention" ||
      plan.doAlarmEffect !== null ||
      record.addedWakeMemberships.length !== 0 ||
      !preflight ||
      preflight.kind !== "retention"
    )
      return { kind: "unavailable" };

    const transition = plan.plan;

    if (preflight.value.operation.rowVersion !== transition.expectedOperationVersion)
      return { kind: "conflict", scheduleVersion };

    const sql = this.ctx.storage.sql;
    const operationValue = readOperationRow(sql, plan.scopeKey, transition.operationId);

    if (
      !operationValue ||
      !("initialAttemptId" in operationValue) ||
      operationValue.operationId !== transition.operationId ||
      operationValue.rowVersion !== transition.expectedOperationVersion ||
      operationValue.rowVersion >= Number.MAX_SAFE_INTEGER ||
      marker.rowVersion >= Number.MAX_SAFE_INTEGER
    )
      return { kind: "conflict", scheduleVersion };

    const key = operationValue.key;
    const keyValue = readAuthorityRow(
      sql,
      plan.scopeKey,
      "key",
      sortKey("key", key.revision, key.keyDigest),
    );

    if (
      !keyValue ||
      !("keyEpoch" in keyValue) ||
      "kind" in keyValue ||
      keyValue.operationId !== transition.operationId ||
      keyValue.rowVersion >= Number.MAX_SAFE_INTEGER ||
      !Number.isSafeInteger(transition.lookupUntil.epochMs) ||
      !nonempty(transition.lookupUntil.observationId)
    )
      return { kind: "conflict", scheduleVersion };

    if (
      keyValue.lookupUntil !== null &&
      (transition.lookupUntil.epochMs > keyValue.lookupUntil.epochMs ||
        (transition.lookupUntil.epochMs === keyValue.lookupUntil.epochMs &&
          transition.lookupUntil.observationId !== keyValue.lookupUntil.observationId))
    )
      return { kind: "conflict", scheduleVersion };

    const actualFence = scopeFence(sql, plan.scopeKey);

    if (actualFence === undefined) return { kind: "unavailable" };

    const nextKey: KeyAssociationRow = {
      ...keyValue,
      lookupUntil: transition.lookupUntil,
      rowVersion: keyValue.rowVersion + 1,
    };
    const receipt: AppliedTransition["receipt"] = {
      transitionId: transition.transitionId,
      commitAttemptId: transition.commitAttemptId,
      plan: record.planRef,
      exactPlanDigest: record.exactPlanDigest,
      status: "applied",
      resultingFence: actualFence,
      rowVersion: marker.rowVersion + 1,
      operationId: transition.operationId,
      candidateMutation: null,
    };
    const nextMarker: CommitAttemptRow = {
      ...marker,
      status: "applied",
      positiveReceipt: receipt,
      negativeReceipt: null,
      rowVersion: marker.rowVersion + 1,
    };

    writeAuthorityRow(sql, plan.scopeKey, nextKey);
    writeAuthorityRow(sql, plan.scopeKey, nextMarker);

    return {
      kind: "applied",
      scheduleVersion,
      alarmAt,
      admission: null,
      commit: { kind: "applied", receipt },
      receipt,
      wakeEffect: null,
    };
  }

  async #prepareCommitMarker(
    planRef: AuthorityCommitPlanRef,
    plan: AuthorityCommitPlan,
    exactPlanDigest: string,
  ): Promise<AuthorityTransitionResult> {
    const scopeKey = plan.scopeKey;

    if (
      !nonempty(scopeKey) ||
      planRef.kind !== "authority-commit-plan" ||
      planRef.digest !== exactPlanDigest ||
      plan.commitAttemptId.length === 0 ||
      plan.transitionId.length === 0 ||
      plan.expectedConditionsDigest.length === 0 ||
      planRef.objectKey !==
        staticAuthorityPolicy.deriveAuthorityCommitPlanKey(scopeKey, plan.commitAttemptId)
    )
      return {
        kind: "identity-conflict",
        commitAttemptId: plan.commitAttemptId,
      };

    if (!(await authorityConditionsDigestMatches(plan)))
      return {
        kind: "identity-conflict",
        commitAttemptId: plan.commitAttemptId,
      };

    const expectedFence =
      plan.kind === "admission"
        ? plan.plan.expectedFence
        : plan.plan.kind === "elect-selected-pending" || plan.plan.kind === "join-selected-pending"
          ? plan.plan.conditions.expectedFence
          : "expectedFence" in plan.plan
            ? plan.plan.expectedFence
            : null;
    const row: CommitAttemptRow = {
      scopeKey,
      commitAttemptId: plan.commitAttemptId,
      transitionId: plan.transitionId,
      plan: planRef,
      exactPlanDigest,
      expectedConditionsDigest: plan.expectedConditionsDigest,
      expectedFence,
      status: "prepared",
      positiveReceipt: null,
      negativeReceipt: null,
      rowVersion: 1,
    };
    const rowKey = sortKey("commit-attempt", plan.commitAttemptId);

    try {
      return await this.ctx.storage.transaction(async () => {
        const existingRows = this.ctx.storage.sql
          .exec<StoredAuthorityRow>(
            "SELECT row_kind, row_key, row_json FROM authority_rows WHERE scope_key = ? AND row_kind = ? AND row_key = ?",
            scopeKey,
            "commit-attempt",
            rowKey,
          )
          .toArray();

        if (existingRows.length > 1) return { kind: "unavailable" };

        const parsed = existingRows[0]
          ? parseAuthorityRow(
              existingRows[0]!.row_json,
              existingRows[0]!.row_kind,
              existingRows[0]!.row_key,
            )
          : undefined;

        if (parsed && !("expectedConditionsDigest" in parsed)) return { kind: "unavailable" };

        const existing = parsed && "expectedConditionsDigest" in parsed ? parsed : undefined;

        if (existing) {
          if (
            existing.scopeKey !== scopeKey ||
            existing.commitAttemptId !== plan.commitAttemptId ||
            existing.transitionId !== plan.transitionId ||
            !samePayloadRef(existing.plan, planRef) ||
            existing.exactPlanDigest !== exactPlanDigest ||
            existing.expectedConditionsDigest !== plan.expectedConditionsDigest ||
            existing.expectedFence !== expectedFence
          )
            return {
              kind: "identity-conflict",
              commitAttemptId: plan.commitAttemptId,
            };

          if (existing.status !== "prepared")
            return {
              kind: "unknown",
              commitAttemptId: plan.commitAttemptId,
            };

          return {
            kind: "existing-same",
            commitAttemptId: plan.commitAttemptId,
            plan: planRef,
            markerVersion: existing.rowVersion,
            exactPlanDigest,
          };
        }

        this.ctx.storage.sql.exec(
          "INSERT INTO authority_rows (scope_key, row_kind, row_key, row_version, row_json) VALUES (?, ?, ?, ?, ?)",
          scopeKey,
          "commit-attempt",
          rowKey,
          row.rowVersion,
          JSON.stringify(row),
        );

        return {
          kind: "prepared",
          commitAttemptId: plan.commitAttemptId,
          plan: planRef,
          markerVersion: row.rowVersion,
          exactPlanDigest,
        };
      });
    } catch {
      return {
        kind: "unknown",
        commitAttemptId: plan.commitAttemptId,
      };
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (
      request.method === "POST" &&
      url.pathname === "/__hesperia/static-generation-admission" &&
      url.search === ""
    )
      return this.#fetchStaticGenerationAdmission(request);

    if (
      request.method !== "POST" ||
      url.pathname !== "/__hesperia/authority-read" ||
      url.search !== ""
    ) {
      if (request.body !== null) {
        const cancelOriginal = request.body.cancel();

        await cancelOriginal;
      }

      return new Response(null, { status: 404 });
    }

    if (request.body === null) return new Response(null, { status: 400 });
    const requestLengthText = request.headers.get("content-length");
    const requestLength =
      requestLengthText !== null && /^(0|[1-9][0-9]*)$/.test(requestLengthText)
        ? Number(requestLengthText)
        : NaN;

    if (!Number.isSafeInteger(requestLength) || requestLength < 1) {
      const cancelOriginal = request.body.cancel();

      await cancelOriginal;
      return new Response(null, { status: 400 });
    }

    const body = request.body;
    let reader: ReadableStreamDefaultReader<Uint8Array>;

    try {
      reader = body.getReader();
    } catch (reason) {
      try {
        const cancelOriginal = body.cancel(reason);

        await cancelOriginal;
      } catch (failure) {
        throw new AggregateError(
          [reason, failure],
          "Cloudflare authority request body acquisition and cancellation failed",
        );
      }

      throw reason;
    }

    const chunks: Uint8Array[] = [];
    let total = 0;

    try {
      for (;;) {
        const readOriginal = reader.read();
        const part = await readOriginal;

        if (part.done) {
          if (total !== requestLength)
            throw new TypeError("Cloudflare authority request ended before its fixed length");

          break;
        }

        if (
          !(part.value instanceof Uint8Array) ||
          !Number.isSafeInteger(total + part.value.byteLength) ||
          total + part.value.byteLength > requestLength
        )
          throw new TypeError("Cloudflare authority request contains invalid bytes");

        chunks.push(part.value.slice());
        total += part.value.byteLength;
      }
    } catch (reason) {
      const failures: unknown[] = [reason];

      try {
        const cancelOriginal = reader.cancel(reason);

        await cancelOriginal;
      } catch (failure) {
        failures.push(failure);
      }

      try {
        reader.releaseLock();
      } catch (failure) {
        failures.push(failure);
      }

      if (failures.length === 1) throw reason;
      throw new AggregateError(failures, "Cloudflare authority request body and cleanup failed");
    }

    reader.releaseLock();
    const bytes = new Uint8Array(total);
    let offset = 0;

    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }

    let value: unknown;

    try {
      value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
    } catch {
      return new Response(null, { status: 400 });
    }

    if (
      !isRecord(value) ||
      !isRecord(value.query) ||
      !Number.isSafeInteger(value.limit) ||
      value.consistentRead !== true
    )
      return new Response(null, { status: 400 });

    const result = await this.#readAuthorityPage(value as unknown as AuthorityReadPlan);
    const envelope = { result };
    const responseBody = JSON.stringify(envelope);

    if (
      (await staticAuthorityPayloadCodec.digestValue(envelope)) !==
      (await staticAuthorityPayloadCodec.digestValue(JSON.parse(responseBody)))
    )
      throw new TypeError("Cloudflare authority response is not losslessly representable");

    const responseBytes = new TextEncoder().encode(responseBody);

    return new Response(responseBytes, {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-length": String(responseBytes.byteLength),
      },
    });
  }

  async #fetchStaticGenerationAdmission(request: Request): Promise<Response> {
    const body = request.body;

    if (body === null) return new Response(null, { status: 400 });

    const generated = this.#generatedBootstrap;
    const stable = generated?.configuration;
    const env = this.#bootstrapEnvironment;

    if (
      !cloudflarePerOwnerActivationReady ||
      !generated ||
      !("staticClosureBindings" in generated) ||
      !stable ||
      !Object.isFrozen(stable) ||
      !Object.isFrozen(stable.resources) ||
      stable.resources.provider !== "cloudflare" ||
      !isRecord(env) ||
      !isRecord(env.STATIC_AUTHORITY) ||
      typeof env.STATIC_AUTHORITY.idFromName !== "function"
    ) {
      await body.cancel();
      return this.#staticGenerationAdmissionResponse({ kind: "unavailable" });
    }

    let scopeKey: string;
    let matchesScope: boolean;

    try {
      scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(stable);
      const namespace = env.STATIC_AUTHORITY as unknown as Pick<
        DurableObjectNamespace,
        "idFromName"
      >;

      matchesScope = this.ctx.id.equals(namespace.idFromName(scopeKey));
    } catch (reason) {
      await body.cancel(reason);
      return this.#staticGenerationAdmissionResponse({ kind: "unavailable" });
    }

    if (!matchesScope) {
      await body.cancel();
      return this.#staticGenerationAdmissionResponse({ kind: "unavailable" });
    }

    const readCurrentRevision = (): PublicationRevisionRow | undefined => {
      const revision = readAuthorityRow(
        this.ctx.storage.sql,
        scopeKey,
        "publication-revision",
        sortKey("publication-revision"),
      );

      return revision && "currentRevision" in revision ? revision : undefined;
    };
    const expectedRevision = readCurrentRevision();

    if (!expectedRevision || expectedRevision.scopeKey !== scopeKey || request.signal.aborted) {
      await body.cancel(request.signal.reason);
      return this.#staticGenerationAdmissionResponse({ kind: "unavailable" });
    }

    const revisionIsCurrent = (): boolean => {
      const actual = readCurrentRevision();

      return (
        !!actual &&
        actual.scopeKey === scopeKey &&
        actual.currentRevision === expectedRevision.currentRevision &&
        actual.rowVersion === expectedRevision.rowVersion &&
        actual.authorityVersion === expectedRevision.authorityVersion &&
        samePayloadRef(actual.activationEvidence, expectedRevision.activationEvidence)
      );
    };

    let startup: CloudflareLocalAlarmStartup | undefined;
    const failures: unknown[] = [];
    let earlyCancellation: Promise<void> | undefined;
    let earlyCancellationFailed = false;
    const cancelBeforeJob = (reason: unknown): void => {
      if (earlyCancellation || earlyCancellationFailed) return;

      try {
        earlyCancellation = body.cancel(reason);
        void earlyCancellation.catch(() => undefined);
      } catch (failure) {
        earlyCancellationFailed = true;
        failures.push(failure);
      }
    };
    const cancelOnAbort = (): void => cancelBeforeJob(request.signal.reason);

    try {
      request.signal.addEventListener("abort", cancelOnAbort, { once: true });
      if (request.signal.aborted) cancelOnAbort();
      if (!request.signal.aborted) startup = await this.#startConfiguredStartup();
    } catch (reason) {
      failures.push(reason);
      cancelBeforeJob(reason);
    } finally {
      try {
        request.signal.removeEventListener("abort", cancelOnAbort);
      } catch (failure) {
        failures.push(failure);
      }
    }

    if (earlyCancellation) {
      try {
        await earlyCancellation;
      } catch (failure) {
        failures.push(failure);
      }
    }

    if (!startup) {
      if (failures.length === 1) throw failures[0];

      if (failures.length > 1)
        throw new AggregateError(failures, "Static admission startup and body cleanup failed");

      return this.#staticGenerationAdmissionResponse({ kind: "unavailable" });
    }

    let result: StaticGenerationAdmissionResultV1 = { kind: "unavailable" };
    let trigger: "visitor" | "explicit" | undefined;

    try {
      if (
        failures.length > 0 ||
        request.signal.aborted ||
        !revisionIsCurrent() ||
        startup.observation.scopeKey !== scopeKey ||
        startup.observation.activatedIdentity !== expectedRevision.currentRevision
      ) {
        if (!earlyCancellation && !earlyCancellationFailed)
          await body.cancel(request.signal.reason);
      } else {
        let started: ReturnType<ConfiguredProviderJobReceiver["startCloudflareStaticAdmission"]>;

        try {
          started = startup.receiver.startCloudflareStaticAdmission(
            startup.entry,
            startup.binding,
            request,
          );
        } catch (reason) {
          try {
            await body.cancel(reason);
          } catch (cleanupFailure) {
            throw new AggregateError(
              [reason, cleanupFailure],
              "Static admission start and body cleanup failed",
            );
          }

          throw reason;
        }

        if (started.kind === "producer-threw") {
          const producerFailures: unknown[] = [started.cause];
          let cancelOriginal: Promise<void> | undefined;

          try {
            if (body.locked)
              throw new TypeError("Static admission body was locked before job start");

            cancelOriginal = body.cancel(started.cause);
          } catch (failure) {
            producerFailures.push(failure);
          }

          const cleanup = await Promise.allSettled([
            started.executionRetired,
            ...(cancelOriginal ? [cancelOriginal] : []),
          ]);

          for (const outcome of cleanup)
            if (outcome.status === "rejected") producerFailures.push(outcome.reason);

          if (producerFailures.length === 1) throw producerFailures[0];
          throw new AggregateError(
            producerFailures,
            "Static admission producer and cleanup failed",
          );
        }

        const outcomes = await Promise.allSettled([
          started.operation.result,
          started.operation.settled,
          started.operation.retired,
          started.executionRetired,
        ] as const);
        const rejected = outcomes
          .filter((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected")
          .map((outcome) => outcome.reason);

        if (rejected.length === 1) throw rejected[0];

        if (rejected.length > 1)
          throw new AggregateError(rejected, "Static admission work did not retire");

        const operation = outcomes[0];
        const settlement = outcomes[1];

        if (operation.status !== "fulfilled" || settlement.status !== "fulfilled")
          throw new TypeError("Static admission did not retain its actual result and settlement");

        if (operation.value.kind === "retry-static-generation") {
          if (
            settlement.value.kind !== "unresolved" ||
            settlement.value.result.kind !== "retry-static-generation" ||
            operation.value.reason !== settlement.value.reason ||
            operation.value.reason !== settlement.value.result.reason
          )
            throw new TypeError("Static admission result and settlement do not match");

          result = { kind: operation.value.reason };
        } else if (operation.value.kind === "static-admission-input") {
          const captured = operation.value.request;

          if (
            settlement.value.result !== operation.value ||
            request.signal.aborted ||
            captured.scopeKey !== scopeKey ||
            captured.applicationId !== stable.applicationId ||
            captured.publicationId !== stable.publicationId ||
            captured.partitionId !== stable.partitionId ||
            captured.publicationRevision !== expectedRevision.currentRevision ||
            captured.selectedRow.row.buildIdentity !== generated.buildIdentity ||
            !revisionIsCurrent()
          )
            throw new TypeError("Static admission input lost its configured scope or revision");

          // The verified body is still only data; selected-row and ingress authority are separate.
          trigger = captured.selectedRow.request.kind;
          result = { kind: "unavailable" };
        } else {
          throw new TypeError("The provider job returned an unrelated static admission result");
        }
      }
    } catch (failure) {
      failures.push(failure);
    }

    try {
      startup.bridge.nativeRuntime.beginClose();
    } catch (failure) {
      failures.push(failure);
    }

    try {
      await startup.bridge.nativeRuntime.drain();
    } catch (failure) {
      failures.push(failure);
    }

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Static admission and execution retirement failed");

    return this.#staticGenerationAdmissionResponse(result, trigger);
  }

  #staticGenerationAdmissionResponse(
    result: StaticGenerationAdmissionResultV1,
    trigger?: "visitor" | "explicit",
  ): Response {
    const text = JSON.stringify(
      trigger === undefined ? { version: 1, result } : { version: 3, trigger, result },
    );
    const bytes = new TextEncoder().encode(text);

    if (bytes.byteLength < 1 || bytes.byteLength > MAX_STATIC_GENERATION_ADMISSION_RESPONSE_BYTES)
      throw new TypeError("Static generation admission response exceeds its fixed byte bound");

    return new Response(bytes, {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-length": String(bytes.byteLength),
      },
    });
  }

  async #readAuthorityPage(plan: AuthorityReadPlan): Promise<AuthorityReadResult> {
    let scopeKey: string;

    try {
      scopeKey = queryScopeKey(plan.query);
    } catch {
      return { kind: "unavailable" };
    }

    const stableConfiguration = this.#stableReadConfiguration;
    const env = this.#bootstrapEnvironment;

    if (
      !stableConfiguration ||
      !Object.isFrozen(stableConfiguration) ||
      !Object.isFrozen(stableConfiguration.resources) ||
      stableConfiguration.resources.provider !== "cloudflare" ||
      !isRecord(env) ||
      !isRecord(env.STATIC_AUTHORITY) ||
      typeof env.STATIC_AUTHORITY.idFromName !== "function"
    )
      return { kind: "unavailable" };

    try {
      if (scopeKey !== staticAuthorityPolicy.deriveConfiguredScopeKey(stableConfiguration))
        return { kind: "unavailable" };

      const namespace = env.STATIC_AUTHORITY as unknown as Pick<
        DurableObjectNamespace,
        "idFromName"
      >;

      if (!this.ctx.id.equals(namespace.idFromName(scopeKey))) return { kind: "unavailable" };
    } catch {
      return { kind: "unavailable" };
    }

    if (
      !nonempty(scopeKey) ||
      !Number.isSafeInteger(plan.limit) ||
      plan.limit < 1 ||
      plan.consistentRead !== true
    )
      return { kind: "unavailable" };

    let selectorDigest: string | null = null;

    if (plan.query.kind === "selector") {
      try {
        selectorDigest = await staticAuthorityPayloadCodec.digestValue(plan.query.selector);
      } catch {
        return { kind: "unavailable" };
      }
    }

    try {
      return (await this.ctx.storage.transaction(async () => {
        const fence = scopeFence(this.ctx.storage.sql, scopeKey);

        if (fence === undefined) return { kind: "unavailable" };

        if (plan.query.kind === "wake-schedule") {
          if (plan.cursor !== null) return { kind: "unavailable" };
          const schedule = readWakeSchedule(this.ctx.storage.sql, scopeKey);

          if (schedule === undefined) return { kind: "unavailable" };
          const rows: AuthorityRow[] =
            schedule === null
              ? []
              : [
                  {
                    scopeKey,
                    earliestDueAt: schedule.earliest_due_at,
                    scheduleVersion: schedule.schedule_version,
                    rowVersion: schedule.row_version,
                  },
                ];

          return {
            kind: "page",
            page: {
              rows,
              nextCursor: null,
              fence,
              consistency: "single-region-strong",
            },
          };
        }

        if (plan.query.kind === "wake-memberships") {
          const schedule = readWakeSchedule(this.ctx.storage.sql, scopeKey);

          if (!schedule) return { kind: "unavailable" };
          const scanned = pageRows(
            this.ctx.storage.sql,
            plan.query,
            plan.limit,
            plan.cursor,
            selectorDigest,
          );

          if (!scanned) return { kind: "unavailable" };
          return {
            kind: "wake-membership-page",
            page: {
              requestCursor: plan.cursor,
              rows: scanned.rows as WakeMembershipRow[],
              nextCursor: scanned.nextCursor,
              scheduleVersion: schedule.schedule_version,
              fence,
              consistency: "single-region-strong",
            },
          };
        }

        const scanned = pageRows(
          this.ctx.storage.sql,
          plan.query,
          plan.limit,
          plan.cursor,
          selectorDigest,
        );

        if (!scanned) return { kind: "unavailable" };

        return {
          kind: "page",
          page: {
            rows: scanned.rows,
            nextCursor: scanned.nextCursor,
            fence,
            consistency: "single-region-strong",
          },
        };
      })) as AuthorityReadResult;
    } catch {
      return { kind: "unavailable" };
    }
  }

  #createLocalDriver(
    configuration: Configuration,
    bucket: R2Bucket,
    artifactCache: Pick<ArtifactCache, "purgeTargets">,
  ): Driver {
    if (configuration.resources.provider !== "cloudflare")
      throw new TypeError("Cloudflare driver requires its local authority and fixed configuration");

    const driver: Driver = {
      configuration,
      payloadWrite: (input, use) => {
        if (!cloudflareUseMatches(configuration, "payloadWrite", use))
          return Promise.resolve({
            result: { kind: "unavailable" },
          } as ProviderValue<"payloadWrite">);

        const write = input.plan;

        if (
          write.kind === "authority-commit-plan" &&
          write.content.kind === "transition" &&
          write.content.plan.kind === "bind-static-revision-policy" &&
          !this.#matchesStaticPolicyCandidate(
            use.context,
            configuration,
            cloudflareStartupPolicyCandidates.get(driver),
            write.content.plan,
          )
        )
          return Promise.resolve({
            result: { kind: "unavailable" },
          } as ProviderValue<"payloadWrite">);

        return writeCloudflarePayload(configuration, bucket, input, use);
      },
      payloadRead: (input, use) =>
        cloudflareUseMatches(configuration, "payloadRead", use)
          ? readCloudflarePayload(configuration, bucket, input, use)
          : Promise.resolve({ result: { kind: "unavailable" } } as ProviderValue<"payloadRead">),
      authorityRead: (input, use) => {
        if (!cloudflareUseMatches(configuration, "authorityRead", use))
          return Promise.resolve({
            result: { kind: "unavailable" },
          } as ProviderValue<"authorityRead">);

        let requestedScope: string;

        try {
          requestedScope = queryScopeKey(input.plan.query);
        } catch {
          return Promise.resolve({
            result: { kind: "unavailable" },
          } as ProviderValue<"authorityRead">);
        }

        if (requestedScope !== staticAuthorityPolicy.deriveConfiguredScopeKey(configuration))
          return Promise.resolve({
            result: { kind: "unavailable" },
          } as ProviderValue<"authorityRead">);

        return this.#readAuthorityPage(input.plan).then(async (result) => {
          const observation = cloudflareObservedDrivers.get(driver);

          if (
            input.plan.query.kind === "publication-revision" &&
            observation &&
            result.kind === "page" &&
            input.plan.cursor === null &&
            result.page.nextCursor === null &&
            result.page.fence === observation.expectedFence &&
            result.page.rows.length <= 1 &&
            (await sameAuthorityValue(result.page.rows[0] ?? null, observation.previousRevision))
          ) {
            cloudflareObservedExecutions.set(use.context, {
              authority: this,
              configuration,
              observation,
            });
            return {
              result: {
                ...result,
                page: { ...result.page, cloudflareDeploymentObservation: observation },
              },
            } as ProviderValue<"authorityRead">;
          }

          return { result } as ProviderValue<"authorityRead">;
        });
      },
      authorityTransition: (input, use) => {
        if (!cloudflareUseMatches(configuration, "authorityTransition", use))
          return Promise.resolve({
            result: { kind: "unavailable" },
          } as ProviderValue<"authorityTransition">);

        if (input.kind === "prepare-commit")
          return (async () => {
            const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);
            const loaded = await readCloudflarePayload(
              configuration,
              bucket,
              {
                plan: {
                  phase: "read-sealed",
                  kind: "authority-commit-plan",
                  scopeKey,
                  ref: input.plan,
                },
              },
              use,
            );
            const plan =
              loaded.result.kind === "authority-commit-plan" ? loaded.result.content : undefined;

            if (!plan || plan.commitAttemptId !== input.commitAttemptId)
              return { result: { kind: "unavailable" } } as ProviderValue<"authorityTransition">;

            if (
              plan.kind === "transition" &&
              plan.plan.kind === "bind-static-revision-policy" &&
              !this.#matchesStaticPolicyCandidate(
                use.context,
                configuration,
                cloudflareStartupPolicyCandidates.get(driver),
                plan.plan,
              )
            )
              return { result: { kind: "unavailable" } } as ProviderValue<"authorityTransition">;

            const result = await this.#prepareCommitMarker(input.plan, plan, input.exactPlanDigest);

            return { result } as ProviderValue<"authorityTransition">;
          })();

        if (input.kind === "prepare-dispatch")
          return (async () => {
            const facts = await this.#prepareAuthorityDispatch(
              use.context,
              configuration,
              "authorityTransition",
              use,
              bucket,
              input.action,
              input.plan,
              input.exactPlanDigest,
              input.expectedMarkerVersion,
              input.capabilities,
              cloudflareStartupPolicyCandidates.get(driver),
            );

            return {
              result: facts ? { kind: "prepared", facts } : { kind: "unavailable" },
            } as ProviderValue<"authorityTransition">;
          })();

        return this.#dispatchPreparedAuthority(
          use.context,
          configuration,
          "authorityTransition",
          use,
          input.facts,
          input.gate,
        );
      },
      admitOperation: (input, use) => {
        if (!cloudflareUseMatches(configuration, "admitOperation", use))
          return Promise.resolve({ kind: "unavailable" } as ProviderValue<"admitOperation">);

        if (input.phase === "prepare-dispatch")
          return (async () => {
            const facts = await this.#prepareAuthorityDispatch(
              use.context,
              configuration,
              "admitOperation",
              use,
              bucket,
              input.action,
              input.plan,
              input.exactPlanDigest,
              input.expectedPreparedMarkerVersion,
              input.capabilities,
            );

            return facts
              ? ({ kind: "prepared", facts } as ProviderValue<"admitOperation">)
              : ({ kind: "unavailable" } as ProviderValue<"admitOperation">);
          })();

        return this.#dispatchPreparedAuthority(
          use.context,
          configuration,
          "admitOperation",
          use,
          input.facts,
          input.gate,
        );
      },
      doAlarmTransaction: (input, use) => {
        if (!cloudflareUseMatches(configuration, "doAlarmTransaction", use))
          return Promise.resolve({ kind: "unavailable" } as ProviderValue<"doAlarmTransaction">);

        if (input.phase === "prepare-dispatch")
          return (async () => {
            const facts = await this.#prepareAuthorityDispatch(
              use.context,
              configuration,
              "doAlarmTransaction",
              use,
              bucket,
              input.action,
              input.plan,
              input.exactPlanDigest,
              input.expectedPreparedMarkerVersion,
              input.capabilities,
            );

            return facts
              ? ({ kind: "prepared", facts } as ProviderValue<"doAlarmTransaction">)
              : ({ kind: "unavailable" } as ProviderValue<"doAlarmTransaction">);
          })();

        return this.#dispatchPreparedAuthority(
          use.context,
          configuration,
          "doAlarmTransaction",
          use,
          input.facts,
          input.gate,
        );
      },
      artifactUpload: (input, use) =>
        cloudflareUseMatches(configuration, "artifactUpload", use)
          ? uploadCloudflareArtifact(configuration, bucket, input, use)
          : Promise.resolve({ kind: "unavailable" } as ProviderValue<"artifactUpload">),
      providerPurge: (input, use) =>
        purgeCloudflareArtifacts(configuration, bucket, artifactCache, input, use),
      queueSend: () => {
        throw new TypeError("Cloudflare has no SQS queue-send route");
      },
      deliveryFinish: () => {
        throw new TypeError("Cloudflare has no SQS delivery-finish route");
      },
    };

    return Object.freeze(driver);
  }
}

function cloudflareUseMatches<K extends ProviderCommand>(
  configuration: Configuration,
  command: K,
  use: ProviderUse<K>,
): boolean {
  return (
    configuration.resources.provider === "cloudflare" &&
    use.context !== null &&
    typeof use.context === "object" &&
    use.commandUse.command === command
  );
}

/** Build the fixed provider driver from the actual local DO and configured bindings. */
export function createCloudflareConfiguredProviderDriver(
  authority: StaticAuthorityDurableObject,
  configuration: Configuration,
  bucket: R2Bucket,
  artifactCache: Pick<ArtifactCache, "purgeTargets">,
): Driver {
  const factory = cloudflareLocalDriverFactories.get(authority);

  if (!factory) throw new TypeError("Cloudflare driver requires its actual local authority");
  return factory(configuration, bucket, artifactCache);
}
