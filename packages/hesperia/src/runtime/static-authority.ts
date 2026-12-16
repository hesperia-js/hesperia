import { isRecord, sameData, staticAuthorityPayloadCodec } from "./static-authority-codec.ts";
import {
  actualExecutionBuildMatches,
  actualProviderInvocationMatches,
  actualProviderJobBuildMatches,
} from "./native-owner.ts";
import type {
  ActualExecutionContext,
  AcceptedClockBinding,
  AcceptedClockBindingRef,
  AdmissionCandidateAcceptanceEffect,
  AdmissionCandidateEnvelope,
  AdmissionCandidateRow,
  AdmissionCommitPlan,
  AdmissionPreparationPlan,
  AdmissionPreparationPlanRef,
  AdmissionWake,
  AttemptKind,
  AuthorityCommitPlan,
  AuthorityCommitPlanRef,
  AuthorityCommitConditions,
  CommitExclusionPlan,
  DoAlarmApplyEffect,
  KeyExpiryEffect,
  KeyEpoch,
  AuthorityDispatchGate,
  AuthorityDispatchGateRecord,
  AuthorityDispatchGateResult,
  AuthorityDispatchPurpose,
  AuthorityTransitionPlan,
  BoundFinalizedTagSet,
  CandidateCarrierMutation,
  CandidateCarrierPreparationCondition,
  CandidateCarrierRequestBudget,
  CandidateCarrierRequestBudgetInput,
  CandidateCarrierRequestBudgetResult,
  CandidateCarrierStepDraft,
  CandidateCreateAttemptIdentity,
  CandidateExpiryEvidence,
  CandidateHistoryLink,
  CandidateIdentity,
  CandidateIdentityBasis,
  CandidateMutationIdentity,
  CandidateMutationIdentityBasis,
  CandidateMutationReceipt,
  CandidateTerminalReceipt,
  CandidateInitializationRecord,
  CandidateInitializationRef,
  CandidateReplacementCondition,
  ClockObservation,
  CloseCandidateInitializationPlan,
  CommitAttemptId,
  CommitExclusionReceipt,
  CompleteArtifactSet,
  CompleteAuthorityReadToken,
  CompleteAuthorityReadRecord,
  CreateAdmissionCandidatePlan,
  DeliveryDecisionPlan,
  EffectiveIntentRow,
  ExpireUnacceptedCandidatePlan,
  ExternalStepAddress,
  ExternalStepId,
  ExternalStepPreparationInput,
  ExternalStepPreparationIdentity,
  ExternalStepPreparationIdentityBasis,
  ExternalStepRow,
  ExternalStepStatePlan,
  FreshHandoffObservation,
  FreshHandoffObservationRecord,
  FullExpiryCondition,
  FullExpiryProof,
  FullExpiryProofRecord,
  GenerationStart,
  GenerationStartRef,
  InitializationClosureIdentity,
  InitializationClosureReceipt,
  KeyAddress,
  KeyAssociationRow,
  LinkedAdmissionAttemptIdentity,
  LinkedAdmissionExpiryRead,
  LinkAdmissionPreparationPlan,
  MaterializeSelectorPlan,
  MaterializeSelectorInput,
  ActivateSelectorPlan,
  SelectorIndexVerificationReceipt,
  SelectorIndexVerificationRecord,
  SelectorVerificationCondition,
  OperationTransitionPlan,
  PolicyInstant,
  PreparedAuthorityDispatch,
  PreparedAuthorityDispatchFacts,
  ProviderActionRequest,
  ProviderHandoffEvidence,
  ProviderHandoffProof,
  ProviderHandoffProofRecord,
  ProviderReceiptRef,
  ProviderReceipt,
  PublicationPlan,
  PublicationReadBasis,
  PublicationReadRequest,
  ReadDigest,
  RegenerationRequestAnchor,
  RegenerationRequestAnchorRef,
  ResolvedAgeStalePolicy,
  ResolvedGenerationBudget,
  ResolvedInvalidationBudgets,
  ResolvedPublicationRetryBudget,
  RetireAdmissionCandidatePlan,
  RetentionTransitionPlan,
  RefreshWakeSchedulePlan,
  RetireAdmissionCandidateWakePlan,
  RowVersion,
  ScopeKey,
  SealedPayloadRef,
  SemanticSelector,
  SelectorIndexRow,
  SelectorIndexRange,
  SelectorRangeRef,
  SelectorManifest,
  SelectorManifestRef,
  StaticSelectedRowPayloadV1,
  ServingAuthorityView,
  ServingAuthorityReadToken,
  ServingAuthorityReadRecord,
  StaticProviderConfiguration,
  TransitionId,
  TransitionReceipt,
  VariantGenerationRow,
  VariantPointerRow,
  WakeMembership,
  WakeMembershipResolution,
  WakeEnvelope,
  WakeMembershipPlan,
  WakeScheduleRow,
  PayloadKind,
  PayloadContentMap,
  PayloadWriteHandoff,
  PayloadWriteHandoffRecord,
  PayloadWriteGateResult,
  PayloadWritePlan,
  CandidateResolutionPayloadPlan,
  AuthorityCommitCapabilities,
  AdmissionAttemptIdentity,
  AdmissionAttemptIdentityBasis,
  AdmissionRetryIdentityBasis,
  ExistingCandidateReplacementCondition,
  FrozenOutcome,
  FrozenOutcomeSet,
  FrozenOutcomeSetRef,
  LatestOutcomeRow,
  OperationSettlementProjection,
  OperationRow,
  AttemptRow,
  ProviderObservationRef,
  ProviderRequestRef,
  ProviderObjectKey,
  QueueDurabilityProfile,
  QueueDurabilityProfileRecord,
  QueueDurabilityObservation,
  ReceivedDelivery,
  ReceivedDeliveryRecord,
  SharedLiveActivationEvidenceRef,
  SharedLiveActivationProof,
  SharedLiveActivationProofRecord,
} from "./static-authority-types.ts";

export type {
  ActualExecutionContext,
  ActualProducerContext,
  BoundServerExecution,
  ConfiguredProviderDriver,
  OwnedProviderInvocation,
  ProviderBodyOutcome,
  ProviderBodyReader,
  ProviderBodyResource,
  ProviderCleanupToken,
  ProviderCommandUseView,
  ProviderDriverUse,
  ServerExecutionContext,
  ServerExecutionUse,
  ServerProducerOperation,
  ServerScopeHandle,
} from "./static-authority-types.ts";

export interface CandidateInitializationBuildInput {
  readonly basis: CandidateIdentityBasis;
  readonly canonicalIntent: import("./static-authority-types.ts").CanonicalIntent;
  readonly canonicalIntentRef: import("./static-authority-types.ts").CanonicalIntentRef;
  readonly selectorManifest: SelectorManifestRef;
  readonly replacement: ExistingCandidateReplacementCondition;
  readonly priorInitializationClosure: InitializationClosureReceipt | null;
  readonly expectedFence: number;
  readonly revisionAuthorityVersion: RowVersion;
  readonly requestAnchor: RegenerationRequestAnchor | null;
}

export interface CandidateCreateBuildInput extends CandidateInitializationBuildInput {
  readonly existingInitialization?: {
    readonly ref: CandidateInitializationRef;
    readonly content: CandidateInitializationRecord;
  };
  readonly physicalSequence: number;
  readonly previousCreateExclusion: CommitExclusionReceipt | null;
  readonly initialAlarmWake: WakeMembership | null;
}

/** Inputs observed by the fixed provider for an already applied selected election. */
export interface SelectedCandidateRead<K extends "authorityRead" | "payloadRead"> {
  readonly input: import("./static-authority-types.ts").ProviderInput<K>;
  readonly invocation: object;
  readonly result: import("./static-authority-types.ts").ProviderValue<K>;
}

export interface SelectedCandidateCreateBuildInput {
  readonly context: ActualExecutionContext;
  readonly proposalRead: SelectedCandidateRead<"payloadRead">;
  readonly electionPlanRead: SelectedCandidateRead<"payloadRead">;
  readonly selectedRowRead: SelectedCandidateRead<"payloadRead">;
  readonly compatibilityRead: SelectedCandidateRead<"payloadRead">;
  readonly intentRead: SelectedCandidateRead<"payloadRead">;
  readonly manifestRead: SelectedCandidateRead<"payloadRead">;
  readonly selectorRead: SelectedCandidateRead<"payloadRead">;
  readonly keyBytesRead: SelectedCandidateRead<"payloadRead">;
  readonly markerRead: SelectedCandidateRead<"authorityRead">;
  readonly pendingRead: SelectedCandidateRead<"authorityRead">;
  readonly reservationRead: SelectedCandidateRead<"authorityRead">;
  readonly closureRead: SelectedCandidateRead<"authorityRead">;
  readonly revisionRead: SelectedCandidateRead<"authorityRead">;
  readonly candidateRead: SelectedCandidateRead<"authorityRead">;
  readonly initializationClosureRead: SelectedCandidateRead<"authorityRead">;
  readonly expectedFence: number;
  readonly revisionAuthorityVersion: RowVersion;
  readonly physicalSequence: number;
  readonly previousCreateExclusion: CommitExclusionReceipt | null;
  readonly initialAlarmWake: WakeMembership | null;
}

export type SelectedCandidateCreateBuildResult =
  | CandidateCreatePreparationResult
  | {
      readonly kind: "unknown" | "unavailable";
    };

export interface CandidateCreatePrepared {
  readonly initialization: {
    readonly ref: CandidateInitializationRef;
    readonly content: CandidateInitializationRecord;
    readonly bytes: Uint8Array;
  };
  readonly requestAnchor: {
    readonly ref: RegenerationRequestAnchorRef;
    readonly content: RegenerationRequestAnchor;
    readonly bytes: Uint8Array;
  } | null;
  readonly envelope: {
    readonly ref: SealedPayloadRef<"admission-candidate">;
    readonly content: AdmissionCandidateEnvelope;
    readonly bytes: Uint8Array;
  };
  readonly plan: CreateAdmissionCandidatePlan;
}

export type CandidateCreatePreparationResult =
  | { readonly kind: "ready"; readonly prepared: CandidateCreatePrepared }
  | { readonly kind: "mismatch"; readonly reason: "basis" | "intent" | "anchor" | "replacement" };

export type CandidateInitializationBuildResult =
  | {
      readonly kind: "complete";
      readonly identity: CandidateIdentity;
      readonly record: CandidateInitializationRecord;
      readonly objectKey: string;
    }
  | { readonly kind: "mismatch"; readonly reason: "basis" | "intent" | "anchor" | "replacement" };

export interface CandidateExpiryPlanInput {
  readonly candidate: AdmissionCandidateRow;
  readonly currentScopeFence: number;
  readonly initialization: CandidateInitializationRecord;
  readonly anchor: RegenerationRequestAnchor;
  readonly expiry: CandidateExpiryEvidence;
  readonly mutation: CandidateMutationIdentity;
  readonly linkedAdmission: LinkedAdmissionExpiryRead | null;
  readonly priorRetirement: CandidateMutationReceipt | null;
}

export type CandidateExpiryPlanDecision =
  | { readonly kind: "expire"; readonly plan: ExpireUnacceptedCandidatePlan }
  | {
      readonly kind: "prepare-linked-marker";
      readonly identity: LinkedAdmissionAttemptIdentity;
      readonly planRef: SealedPayloadRef<"authority-commit-plan">;
      readonly plan: Extract<AuthorityCommitPlan, { readonly kind: "admission" }>;
    }
  | {
      readonly kind: "exclude-linked-marker";
      readonly identity: LinkedAdmissionAttemptIdentity;
      readonly marker: Extract<LinkedAdmissionExpiryRead, { readonly kind: "prepared" }>["marker"];
      readonly plan: Extract<AuthorityCommitPlan, { readonly kind: "admission" }>;
    }
  | {
      readonly kind: "join-accepted";
      readonly identity: LinkedAdmissionAttemptIdentity;
      readonly receipt: Extract<LinkedAdmissionExpiryRead, { readonly kind: "applied" }>["receipt"];
    }
  | { readonly kind: "retire-linked-exclusion"; readonly plan: RetireAdmissionCandidatePlan }
  | { readonly kind: "not-expired" | "pending" | "unknown" | "unavailable" | "mismatch" };

export interface ProducerCompletionFacts {
  readonly start: GenerationStart;
  readonly documentBody: Uint8Array;
  readonly navigationBody: Uint8Array | null;
  readonly metadata: import("./static-authority-types.ts").ProducerMetadataBytes;
  readonly tags: import("./static-authority-types.ts").FinalizedTagFacts;
  readonly artifactKind: "resumable-document" | "server-only-document" | "terminal-response";
}

export interface PublishedArtifactWriteEvidence {
  readonly originKey: string;
  readonly uploadReceipt: ProviderReceiptRef;
  readonly uploadReceiptContent: ProviderReceipt;
  readonly readbackReceipt: ProviderReceiptRef;
  readonly readbackReceiptContent: ProviderReceipt;
}

export interface ProducerOutputBuildInput extends ProducerCompletionFacts {
  readonly documentWrite: PublishedArtifactWriteEvidence;
  readonly navigationWrite: PublishedArtifactWriteEvidence | null;
}

export type ProducerOutputBuildResult =
  | {
      readonly kind: "complete";
      readonly outputs: import("./static-authority-types.ts").SealedProducerOutputs;
      readonly associationContent: import("./static-authority-types.ts").ProducerAssociation;
      readonly finalizedTagFacts: import("./static-authority-types.ts").FinalizedTagFacts;
      readonly payloads: readonly {
        readonly ref: SealedPayloadRef<PayloadKind>;
        readonly bytes: Uint8Array;
      }[];
    }
  | { readonly kind: "mismatch"; readonly fields: readonly string[] };

export type ProducerCompletionValidation =
  | {
      readonly kind: "complete";
      readonly generatedAt: PolicyInstant;
      readonly configuredStaleAt: PolicyInstant | null;
      readonly ageStalePolicy: ResolvedAgeStalePolicy;
    }
  | { readonly kind: "mismatch"; readonly fields: readonly string[] };

export type AuthorityTransitionCommitBuildInput = {
  readonly scopeKey: ScopeKey;
  readonly expectedConditionsDigest?: ReadDigest;
  readonly exclusionReason: CommitExclusionPlan["reason"];
  readonly doAlarmEffect: DoAlarmApplyEffect | null;
} & (
  | {
      readonly plan: DeliveryDecisionPlan;
      /**
       * The durable wrapper attempt supplied by its owner, independent of delivery, envelope,
       * and decision identifiers.
       */
      readonly commitAttemptId: CommitAttemptId;
    }
  | {
      readonly plan: Exclude<AuthorityTransitionPlan, DeliveryDecisionPlan>;
      readonly commitAttemptId?: never;
    }
);

export interface AuthorityAdmissionCommitBuildInput {
  readonly scopeKey: ScopeKey;
  readonly plan: AdmissionCommitPlan;
  readonly expectedConditionsDigest?: ReadDigest;
  readonly exclusionReason: CommitExclusionPlan["reason"];
  readonly keyExpiry: KeyExpiryEffect | null;
  readonly doAlarmEffect: DoAlarmApplyEffect | null;
}

export interface AuthorityCommitPlanSealed {
  readonly ref: import("./static-authority-types.ts").AuthorityCommitPlanRef;
  readonly content: AuthorityCommitPlan;
  readonly bytes: Uint8Array;
}

export interface ExternalStepPreparationBuildInput {
  readonly scopeKey: ScopeKey;
  readonly address: ExternalStepAddress;
  readonly request: import("./static-authority-types.ts").ProviderActionRequest;
  readonly regenerationRequestAnchor: {
    readonly ref: RegenerationRequestAnchorRef;
    readonly content: RegenerationRequestAnchor;
  } | null;
  readonly acceptedOperationClock?: {
    readonly ref: AcceptedClockBindingRef;
    readonly content: AcceptedClockBinding;
  } | null;
  readonly clockObservation: ClockObservation;
  readonly expectedFence: number;
  readonly expectedRowVersion: RowVersion | null;
  readonly candidateCondition: CandidateCarrierPreparationCondition | null;
}

export type ExternalStepPreparationBuildResult =
  | {
      readonly kind: "ready";
      readonly stepId: import("./static-authority-types.ts").ExternalStepId;
      readonly requestRef: ProviderRequestRef;
      readonly requestBytes: Uint8Array;
      readonly exactTargetDigest: ReadDigest;
      readonly plan: ExternalStepPreparationInput;
    }
  | { readonly kind: "expired" | "mismatch" };

export interface WakeMembershipBuildInput {
  readonly operation: OperationRow;
  readonly attempt: AttemptRow;
  readonly acceptedClock: AcceptedClockBinding;
  readonly acceptedClockRef: AcceptedClockBindingRef;
  readonly evidence: ProviderHandoffEvidence;
  readonly dueAt: number;
  readonly continuationSequence: number;
  readonly candidate: import("./static-authority-types.ts").CandidateEnvelopeRef | null;
  readonly work: ProviderRequestRef | null;
  readonly expectedFence: number;
  readonly expectedOperationVersion: RowVersion;
  readonly context?: ActualExecutionContext;
  readonly configuration?: StaticProviderConfiguration;
  readonly vercelProfile?: import("./static-authority-types.ts").VercelWorkflowCarrierProfile;
  readonly handoffProof?: ProviderHandoffProof;
  readonly commitAttemptId?: CommitAttemptId;
}

export type WakeMembershipBuildResult =
  | {
      readonly kind: "ready";
      readonly envelopeRef: SealedPayloadRef<"wake-envelope">;
      readonly envelope: WakeEnvelope;
      readonly bytes: Uint8Array;
      readonly plan: WakeMembershipPlan;
    }
  | { readonly kind: "expired" | "mismatch" | "carrier-too-short" };

export type WakeMembershipEnvelopePayload =
  | {
      readonly kind: "candidate";
      readonly ref: import("./static-authority-types.ts").CandidateEnvelopeRef;
      readonly content: import("./static-authority-types.ts").AdmissionCandidateEnvelope;
    }
  | {
      readonly kind: "wake";
      readonly ref: import("./static-authority-types.ts").WakeEnvelopeRef;
      readonly content: WakeEnvelope;
    }
  | {
      readonly kind: "queue-delivery";
      readonly ref: import("./static-authority-types.ts").QueueDeliveryEnvelopeRef;
      readonly content: import("./static-authority-types.ts").QueueDeliveryEnvelope;
      readonly job:
        | {
            readonly kind: "candidate";
            readonly ref: import("./static-authority-types.ts").CandidateEnvelopeRef;
            readonly content: import("./static-authority-types.ts").AdmissionCandidateEnvelope;
          }
        | {
            readonly kind: "accepted-wake";
            readonly ref: import("./static-authority-types.ts").WakeEnvelopeRef;
            readonly content: WakeEnvelope;
          };
    };
export interface WakeScheduleSnapshotPage {
  readonly query: Extract<
    import("./static-authority-types.ts").AuthorityQuery,
    { readonly kind: "wake-memberships" }
  >;
  readonly page: import("./static-authority-types.ts").WakeMembershipPage;
  readonly envelopePayloads: readonly WakeMembershipEnvelopePayload[];
}
export type { WakeMembershipResolution } from "./static-authority-types.ts";
export interface WakeScheduleReadObservation {
  readonly row: WakeScheduleRow;
  readonly fence: number;
  readonly consistency: "single-region-strong";
}
export interface WakeScheduleDecisionBuildInput {
  readonly scopeKey: ScopeKey;
  readonly expectedFence: number;
  readonly scheduleBefore: WakeScheduleReadObservation;
  readonly pages: readonly WakeScheduleSnapshotPage[];
  readonly scheduleAfter: WakeScheduleReadObservation;
  readonly resolutions: readonly WakeMembershipResolution[];
}
export type WakeScheduleDecisionBuildResult =
  | {
      readonly kind: "ready";
      readonly effect: DoAlarmApplyEffect;
      readonly snapshotDigest: ReadDigest;
      readonly plan: RefreshWakeSchedulePlan | null;
    }
  | { readonly kind: "mismatch" };
export interface TimeoutAttemptBuildInput {
  readonly operation: OperationRow;
  readonly attempt: AttemptRow;
  readonly outcomesRef: FrozenOutcomeSetRef;
  readonly outcomes: FrozenOutcomeSet;
  readonly observedAt: PolicyInstant;
  readonly commitAttemptId?: CommitAttemptId;
}

export type TimeoutAttemptBuildResult =
  | { readonly kind: "ready"; readonly plan: OperationTransitionPlan }
  | { readonly kind: "not-expired" | "mismatch" };

export interface RetentionPlanBuildInput {
  readonly operation: OperationRow;
  readonly originalClockRef: AcceptedClockBindingRef;
  readonly originalClock: AcceptedClockBinding;
  readonly now: PolicyInstant;
  readonly commitAttemptId?: CommitAttemptId;
}

export type RetentionPlanBuildResult =
  | { readonly kind: "ready"; readonly plan: RetentionTransitionPlan }
  | { readonly kind: "not-expired" | "active" | "mismatch" };

export interface TakeoverPlanBuildInput {
  readonly context: ActualExecutionContext;
  readonly operation: OperationRow;
  readonly attempt: AttemptRow;
  readonly delivery: ReceivedDelivery;
  readonly queueProfile: QueueDurabilityProfile;
  readonly deliveryEvidence: ProviderHandoffEvidence;
  readonly now: PolicyInstant;
  readonly commitAttemptId?: CommitAttemptId;
}

export type TakeoverPlanBuildResult =
  | { readonly kind: "ready"; readonly plan: OperationTransitionPlan }
  | { readonly kind: "visibility-open" | "expired" | "mismatch" };

export interface DeliveryDecisionBuildInput {
  readonly context: ActualExecutionContext;
  readonly delivery: ReceivedDelivery;
  readonly terminalReceipt:
    | import("./static-authority-types.ts").TransitionReceipt
    | CandidateTerminalReceipt
    | null;
  readonly successorWakeEvidence: ProviderHandoffEvidence | null;
}

export type DeliveryDecisionBuildResult =
  | { readonly kind: "ready"; readonly plan: DeliveryDecisionPlan }
  | { readonly kind: "mismatch" };

export interface PublicationRetryBuildInput {
  readonly operation: OperationRow;
  readonly attempt: AttemptRow;
  readonly retryState: import("./static-authority-types.ts").RegenerationRetryStateRow;
  readonly attemptIndex: number;
  readonly failedAt: PolicyInstant;
  readonly reusableOutput: import("./static-authority-types.ts").ProducerAssociationRef;
  readonly failureObservation: ProviderObservationRef;
  readonly expectedFence: number;
  readonly commitAttemptId?: CommitAttemptId;
}

export type PublicationRetryBuildResult =
  | { readonly kind: "ready"; readonly plan: OperationTransitionPlan }
  | { readonly kind: "expired" | "exhausted" | "mismatch" };

export interface FrozenOutcomeBuildInput {
  readonly operationId: string;
  readonly attemptKind: AttemptKind;
  readonly attemptId: string;
  readonly settledAt: PolicyInstant;
  readonly steps: readonly import("./static-authority-types.ts").ExternalStepOutcome[];
  readonly expectedStepIds: readonly string[];
}

export type FrozenOutcomeBuildResult =
  | {
      readonly kind: "ready";
      readonly ref: FrozenOutcomeSetRef;
      readonly content: FrozenOutcomeSet;
      readonly bytes: Uint8Array;
    }
  | { readonly kind: "mismatch" };

export interface AttemptSettlementBuildInput {
  readonly operation: OperationRow;
  readonly attempt: AttemptRow;
  readonly outcomesRef: FrozenOutcomeSetRef;
  readonly outcomes: FrozenOutcomeSet;
  readonly settledAt: PolicyInstant;
  readonly commitAttemptId?: CommitAttemptId;
}

export type AttemptSettlementBuildResult =
  | { readonly kind: "ready"; readonly plan: OperationTransitionPlan }
  | { readonly kind: "mismatch" | "timeout-required" };

export interface InvalidationPurgePreparationBuildInput {
  readonly operation: OperationRow;
  readonly attempt: AttemptRow;
  readonly canonicalIntentRef: SealedPayloadRef<"canonical-intent">;
  readonly canonicalIntent: import("./static-authority-types.ts").CanonicalIntent;
  readonly acceptedAdmissionPlanRef: SealedPayloadRef<"authority-commit-plan">;
  readonly acceptedAdmissionPlan: AuthorityCommitPlan;
  readonly acceptedAdmissionReceipt: import("./static-authority-types.ts").TransitionReceipt;
  readonly acceptedOperationClock: {
    readonly ref: AcceptedClockBindingRef;
    readonly content: AcceptedClockBinding;
  };
  readonly finalizedTagFacts:
    | readonly {
        readonly ref: import("./static-authority-types.ts").RawTagFactsRef;
        readonly content: import("./static-authority-types.ts").FinalizedTagFacts;
      }[]
    | null;
  readonly configuration: StaticProviderConfiguration;
  readonly clockObservation: ClockObservation;
  readonly expectedFence: number;
}
export type InvalidationPurgeExpectedEffectsProjectionInput = Omit<
  InvalidationPurgePreparationBuildInput,
  "clockObservation" | "expectedFence"
>;
export interface InvalidationPurgeExpectedEffect {
  readonly provider: "aws" | "cloudflare" | "vercel";
  readonly address: ExternalStepAddress;
  readonly exactTargets: readonly string[];
  readonly batchDigest: ReadDigest;
  readonly stepId: import("./static-authority-types.ts").ExternalStepId;
  readonly preparationTransitionId: TransitionId;
  readonly firstPreparationCommitAttemptId: CommitAttemptId;
  readonly callerReference: string | null;
  readonly request: ProviderActionRequest;
  readonly requestRef: ProviderRequestRef;
  readonly requestBytes: Uint8Array;
  readonly exactTargetDigest: ReadDigest;
  readonly fixedDeadline: PolicyInstant;
}
export type InvalidationPurgeExpectedEffectsProjectionResult =
  | {
      readonly kind: "complete";
      readonly scopeKey: ScopeKey;
      readonly operationId: string;
      readonly attemptId: string;
      readonly phase: AttemptKind;
      readonly acceptedAdmissionPlanRef: SealedPayloadRef<"authority-commit-plan">;
      readonly captureDigest: ReadDigest;
      readonly captureScopeFence: number;
      readonly completedPageCount: number;
      readonly scannedPointerCount: number;
      readonly enumerationDigest: ReadDigest;
      readonly targets: readonly string[];
      readonly effects: readonly InvalidationPurgeExpectedEffect[];
    }
  | { readonly kind: "mismatch" };
export interface InvalidationPurgePreparation {
  readonly provider: "aws" | "cloudflare" | "vercel";
  readonly exactTargets: readonly string[];
  readonly batchDigest: ReadDigest;
  readonly stepId: import("./static-authority-types.ts").ExternalStepId;
  readonly callerReference: string | null;
  readonly requestRef: ProviderRequestRef;
  readonly requestBytes: Uint8Array;
  readonly exactTargetDigest: ReadDigest;
  readonly plan: import("./static-authority-types.ts").ExternalStepPreparationInput;
}
export type InvalidationPurgePreparationBuildResult =
  | {
      readonly kind: "ready";
      readonly targets: readonly string[];
      readonly preparations: readonly InvalidationPurgePreparation[];
    }
  | { readonly kind: "expired" | "mismatch" };
export interface InvalidationPurgeStrongRead {
  readonly query: import("./static-authority-types.ts").AuthorityQuery;
  readonly page: import("./static-authority-types.ts").StrongAuthorityReadPage;
}
export interface InvalidationPurgeStepSettlementRead {
  readonly externalStepRead: InvalidationPurgeStrongRead;
  readonly preparationMarkerRead: InvalidationPurgeStrongRead;
  readonly preparationPlan: AuthorityCommitPlan | null;
  readonly requestRead: {
    readonly ref: ProviderRequestRef;
    readonly content: ProviderActionRequest;
    readonly bytes: Uint8Array;
  } | null;
  readonly receiptRead: {
    readonly ref: ProviderReceiptRef;
    readonly content: import("./static-authority-types.ts").ProviderReceipt;
  } | null;
  readonly observationRead: {
    readonly ref: ProviderObservationRef;
    readonly content: import("./static-authority-types.ts").ProviderObservation;
  } | null;
}
export interface InvalidationPurgeRequiredSettlementEvidence {
  readonly projectionInput: InvalidationPurgeExpectedEffectsProjectionInput;
  readonly settlementClockObservation: ClockObservation;
  readonly currentScopeRead: InvalidationPurgeStrongRead;
  readonly currentJoinRead: InvalidationPurgeStrongRead;
  readonly stepReads: readonly InvalidationPurgeStepSettlementRead[];
}
export interface RequiredPurgeInvalidationSettlementBuildInput extends InvalidationPurgeRequiredSettlementEvidence {
  readonly activationPlan: AuthorityCommitPlan;
  readonly activationReceipt: import("./static-authority-types.ts").TransitionReceipt;
  readonly settledAt: PolicyInstant;
  readonly commitAttemptId?: CommitAttemptId;
}
export type RequiredPurgeInvalidationSettlementBuildResult =
  | {
      readonly kind: "ready";
      readonly expectedEffects: InvalidationPurgeExpectedEffectsProjectionResult & {
        readonly kind: "complete";
      };
      readonly outcomesRef: FrozenOutcomeSetRef;
      readonly outcomes: FrozenOutcomeSet;
      readonly outcomesBytes: Uint8Array;
      readonly plan: OperationTransitionPlan;
      readonly sealedPlanRef: SealedPayloadRef<"authority-commit-plan">;
      readonly sealedPlan: AuthorityCommitPlan;
      readonly sealedPlanBytes: Uint8Array;
    }
  | { readonly kind: "incomplete" | "mismatch" };
export interface RequiredPurgeInvalidationSettlementReconciliationInput extends Omit<
  RequiredPurgeInvalidationSettlementBuildInput,
  "settlementClockObservation"
> {
  readonly storedOutcomesRef: FrozenOutcomeSetRef;
  readonly storedOutcomesBytes: Uint8Array;
  readonly storedPlanRef: SealedPayloadRef<"authority-commit-plan">;
  readonly storedPlanBytes: Uint8Array;
  readonly doAlarmEffect?: DoAlarmApplyEffect | null;
}
export type RequiredPurgeInvalidationSettlementReconciliationResult =
  | { readonly kind: "matched" }
  | { readonly kind: "incomplete" | "mismatch" };
export interface StoredInvalidationPurgePreparationMatchInput {
  readonly projectionInput: InvalidationPurgeExpectedEffectsProjectionInput;
  readonly currentScopeRead: InvalidationPurgeStrongRead;
  readonly markerRead: InvalidationPurgeStrongRead;
  readonly plan: AuthorityCommitPlan | null;
}
export type StoredInvalidationPurgePreparationMatchResult =
  | { readonly kind: "absent" }
  | {
      readonly kind: "matched";
      readonly effect: InvalidationPurgeExpectedEffect;
      readonly marker: import("./static-authority-types.ts").CommitAttemptRow;
      readonly plan: AuthorityCommitPlan;
    }
  | { readonly kind: "mismatch" };
export interface NoPurgeInvalidationSettlementBuildInput {
  readonly operation: OperationRow;
  readonly attempt: AttemptRow;
  readonly canonicalIntentRef: SealedPayloadRef<"canonical-intent">;
  readonly canonicalIntent: import("./static-authority-types.ts").CanonicalIntent;
  readonly activationPlan: AuthorityCommitPlan;
  readonly activationReceipt: import("./static-authority-types.ts").TransitionReceipt;
  readonly requiredPurgeEvidence?: InvalidationPurgeRequiredSettlementEvidence;
  readonly settledAt: PolicyInstant;
  readonly commitAttemptId?: CommitAttemptId;
}
export type NoPurgeInvalidationSettlementBuildResult =
  | {
      readonly kind: "ready";
      readonly outcomesRef: FrozenOutcomeSetRef;
      readonly outcomes: FrozenOutcomeSet;
      readonly plan: OperationTransitionPlan;
      readonly outcomesBytes?: Uint8Array;
      readonly sealedPlanRef?: SealedPayloadRef<"authority-commit-plan">;
      readonly sealedPlan?: AuthorityCommitPlan;
      readonly sealedPlanBytes?: Uint8Array;
    }
  | { readonly kind: "incomplete" | "mismatch" };

export interface ExternalStepStateBuildInput {
  readonly scopeKey: ScopeKey;
  readonly operationId: string;
  readonly row: ExternalStepRow;
  readonly nextState: ExternalStepRow["state"];
  readonly observedAt: PolicyInstant;
  readonly receipt: ProviderReceiptRef | null;
  readonly observation: ProviderObservationRef | null;
  readonly expectedFence: number;
  readonly commitAttemptId?: CommitAttemptId;
}

export interface RecoveryAdmissionBuildInput {
  readonly scopeKey: ScopeKey;
  readonly operation: OperationRow;
  readonly originalClock: AcceptedClockBinding;
  readonly originalClockRef: AcceptedClockBindingRef;
  readonly acceptedAt: PolicyInstant;
  readonly acceptedClockObservation: ClockObservation;
  readonly wake: AdmissionWake;
  readonly expectedFence: number;
  readonly context?: ActualExecutionContext;
  readonly configuration?: StaticProviderConfiguration;
  readonly vercelProfile?: import("./static-authority-types.ts").VercelWorkflowCarrierProfile;
  readonly handoffProof?: ProviderHandoffProof;
  readonly commitAttemptId?: CommitAttemptId;
}

export type RecoveryAdmissionBuildResult =
  | {
      readonly kind: "ready";
      readonly attemptId: string;
      readonly acceptedClock: AcceptedClockBinding;
      readonly plan: OperationTransitionPlan;
    }
  | { readonly kind: "active-attempt"; readonly attemptId: string }
  | { readonly kind: "expired" | "mismatch" | "carrier-too-short" };

export interface GenerationStartBuildInput {
  readonly scopeKey: ScopeKey;
  readonly operation: OperationRow;
  readonly attempt: AttemptRow;
  readonly acceptedClock: AcceptedClockBinding;
  readonly acceptedClockRef: AcceptedClockBindingRef;
  readonly publicationRevision: string;
  readonly revisionAuthorityVersion: RowVersion;
  readonly expectedFence: number;
  readonly expectedVariantGeneration: VariantGenerationRow | null;
  readonly variantId: string;
  readonly generationId: string;
  readonly passId: string;
  readonly startedAt: PolicyInstant;
  readonly ageStalePolicy: ResolvedAgeStalePolicy;
  readonly oldOutputFreshness: import("./static-authority-types.ts").FreshnessChoice;
  readonly pageId: string;
  readonly routeId: string;
  readonly routeNodeId: string;
  readonly routeAncestorIds: readonly string[];
  readonly routeTreeIdentity: string;
  readonly buildIdentity: string;
  readonly selection?: SelectedGenerationStartSelectionV1;
  readonly commitAttemptId?: CommitAttemptId;
}

export interface SelectedGenerationStartSelectionV1 {
  readonly candidate: AdmissionCandidateRow;
  readonly candidateEnvelope: Extract<
    import("./static-authority-types.ts").PayloadContentReadResult,
    { readonly phase: "read"; readonly kind: "admission-candidate" }
  >;
  readonly initialization: Extract<
    import("./static-authority-types.ts").PayloadContentReadResult,
    { readonly phase: "read"; readonly kind: "candidate-initialization" }
  >;
  readonly canonicalIntent: import("./static-authority-types.ts").CanonicalIntent;
  readonly regenerationRequestAnchor: {
    readonly ref: RegenerationRequestAnchorRef;
    readonly content: RegenerationRequestAnchor;
  };
  readonly selectedRow: {
    readonly ref: SealedPayloadRef<"static-selected-row">;
    readonly content: StaticSelectedRowPayloadV1;
  };
  /** Actual read observations used to prepare the conditional selected begin plan. */
  readonly pending?: {
    readonly row: import("./static-authority-types.ts").SelectedPendingRow;
    readonly electionMarker: import("./static-authority-types.ts").CommitAttemptRow;
    readonly electionReceipt: import("./static-authority-types.ts").SelectedPendingReceipt;
    readonly electionPlan: {
      readonly ref: AuthorityCommitPlanRef;
      readonly content: AuthorityCommitPlan;
    };
    readonly condition: import("./static-authority-types.ts").SelectedStartCondition;
  };
}

export type GenerationStartBuildResult =
  | {
      readonly kind: "ready";
      readonly start: GenerationStart;
      readonly ref: SealedPayloadRef<"generation-start">;
      readonly bytes: Uint8Array;
      readonly plan: OperationTransitionPlan;
    }
  | { readonly kind: "expired" | "mismatch" };

export type MatchedSelectorEntry =
  | { readonly row: SelectorIndexRow; readonly selector: SemanticSelector }
  | {
      readonly row: null;
      readonly selector: SemanticSelector;
      readonly selectorRef: SealedPayloadRef<"selector-entry">;
      readonly manifest: SelectorManifest;
    };

export interface MatchedIntentSelectors {
  readonly intent: EffectiveIntentRow;
  readonly entries: readonly MatchedSelectorEntry[];
}

export interface PayloadWriteHandoffCheckInput {
  readonly scopeKey: ScopeKey;
  readonly kind: PayloadKind;
  readonly targetDigest: ReadDigest;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly deadline: PolicyInstant | null;
}

export interface FreshHandoffCheckInput {
  readonly stepId: import("./static-authority-types.ts").ExternalStepId;
  readonly exactTargetDigest: ReadDigest;
  readonly expectedStepVersion: RowVersion;
  readonly expectedFence: number;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly deadline: PolicyInstant | null;
}

export type FreshHandoffCheckResult =
  | { readonly kind: "allowed"; readonly observation: FreshHandoffObservation }
  | {
      readonly kind: "expired";
      readonly observedAt: PolicyInstant;
      readonly deadline: PolicyInstant;
    };

export interface InitialSelectorProjectionBuildInput {
  readonly scopeKey: ScopeKey;
  readonly admissionPlanRef: import("./static-authority-types.ts").AuthorityCommitPlanRef;
  readonly admission: Extract<AuthorityCommitPlan, { readonly kind: "admission" }>;
  readonly canonicalIntent: import("./static-authority-types.ts").CanonicalIntent;
  readonly manifest: SelectorManifest;
}

export type InitialSelectorProjectionBuildResult =
  | {
      readonly kind: "ready";
      readonly effectiveIntent: EffectiveIntentRow;
      readonly progress: import("./static-authority-types.ts").SelectorMaterializationProgressRow;
    }
  | { readonly kind: "mismatch" };

export interface SelectorMaterializationIdentityInput {
  readonly scopeKey: ScopeKey;
  readonly intent: EffectiveIntentRow;
  readonly manifestRef: SelectorManifestRef;
  readonly manifest: SelectorManifest;
  readonly currentProgress: import("./static-authority-types.ts").SelectorMaterializationProgressRow;
}

export interface SelectorMaterializationIdentity {
  readonly transitionId: TransitionId;
  readonly physicalAttemptSequence: 1;
  readonly commitAttemptId: CommitAttemptId;
}

export type SelectorMaterializationAttemptResolution =
  | { readonly kind: "first" }
  | {
      readonly kind: "after-exclusion";
      readonly predecessorPlan: AuthorityCommitPlan;
      readonly predecessorMarker: import("./static-authority-types.ts").CommitAttemptRow;
    };

export interface SelectorMaterializationBuildInput extends SelectorMaterializationIdentityInput {
  readonly entries: readonly {
    readonly ref: import("./static-authority-types.ts").SelectorEntryRef;
    readonly content: SemanticSelector;
  }[];
  readonly currentProgress: import("./static-authority-types.ts").SelectorMaterializationProgressRow;
  readonly nextCursor: import("./static-authority-types.ts").ReadCursor;
  readonly currentScopeFence: number;
  readonly attemptResolution: SelectorMaterializationAttemptResolution;
}

export type SelectorMaterializationBuildResult =
  | {
      readonly kind: "ready";
      readonly plan: MaterializeSelectorPlan;
      readonly transactionInput: MaterializeSelectorInput;
      readonly rangeRef: SelectorRangeRef;
      readonly rangeBytes: Uint8Array;
    }
  | { readonly kind: "mismatch" };

export interface SelectorMaterializationRangeEvidence {
  readonly association: import("./static-authority-types.ts").AppliedSelectorRangeAssociationRow;
  readonly marker: import("./static-authority-types.ts").CommitAttemptRow;
  readonly plan: AuthorityCommitPlan;
  readonly rangeContent: SelectorIndexRange;
  readonly entries: readonly {
    readonly ref: import("./static-authority-types.ts").SelectorEntryRef;
    readonly content: SemanticSelector;
  }[];
}

export interface SelectorCoverageFold {
  readonly localBrand: never;
}

export interface SelectorCoverageVerification {
  readonly localBrand: never;
}

export interface SelectorCoverageFoldStartInput {
  readonly scopeKey: ScopeKey;
  readonly plan: import("./static-authority-types.ts").VerifySelectorIndexPlan;
  readonly intent: EffectiveIntentRow;
  readonly manifestRef: SelectorManifestRef;
  readonly manifest: SelectorManifest;
}

export interface SelectorCoverageFoldFinishInput {
  readonly fold: SelectorCoverageFold;
  readonly currentProgress: import("./static-authority-types.ts").SelectorMaterializationProgressRow;
  readonly finalScopeFence: number;
}

export type SelectorCoverageFoldResult =
  | { readonly kind: "advanced"; readonly fold: SelectorCoverageFold }
  | { readonly kind: "mismatch" };

export type SelectorCoverageFoldFinishResult =
  | { readonly kind: "complete"; readonly verification: SelectorCoverageVerification }
  | { readonly kind: "incomplete"; readonly nextSequence: number; readonly coveredCount: number }
  | { readonly kind: "mismatch" };

export interface SelectorVerificationBuildInput {
  readonly context: ActualExecutionContext;
  readonly scopeKey: ScopeKey;
  readonly manifestRef: SelectorManifestRef;
  readonly manifest: SelectorManifest;
  readonly verification: SelectorCoverageVerification;
}

export interface SelectorActivationBuildInput {
  readonly context: ActualExecutionContext;
  readonly scopeKey: ScopeKey;
  readonly receipt: SelectorIndexVerificationReceipt;
  readonly operationId: string;
  readonly manifestRef: SelectorManifestRef;
  readonly manifest: SelectorManifest;
  readonly expectedProgress: number;
  readonly expectedFence: number;
  readonly commitAttemptId?: CommitAttemptId;
}

export interface PublicationAuthoritySnapshot {
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: string;
  readonly revisionAuthorityVersion: RowVersion;
  readonly fence: number;
  readonly variantGeneration: VariantGenerationRow;
  readonly pointer: VariantPointerRow | null;
  readonly matchingIntents: readonly MatchedIntentSelectors[];
}

export interface CompleteAuthorityReadBuildInput {
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: string;
  readonly revisionAuthorityVersion: RowVersion;
  readonly fence: number;
  readonly generationStartRef: SealedPayloadRef<"generation-start">;
  readonly outputs: import("./static-authority-types.ts").SealedProducerOutputs;
  readonly associationContent: import("./static-authority-types.ts").ProducerAssociation;
  readonly finalizedTagFacts: import("./static-authority-types.ts").FinalizedTagFacts;
  readonly variantGeneration: VariantGenerationRow;
  readonly pointer: VariantPointerRow | null;
  readonly matchingIntents: readonly MatchedIntentSelectors[];
}

export interface PublicationPlanBuildInput {
  readonly context: ActualExecutionContext;
  readonly readToken: CompleteAuthorityReadToken;
  readonly snapshot: PublicationAuthoritySnapshot;
  readonly request: PublicationReadRequest;
  readonly associationContent: import("./static-authority-types.ts").ProducerAssociation;
  readonly finalizedTagFacts: import("./static-authority-types.ts").FinalizedTagFacts;
  readonly operationId: string;
  readonly retryState: import("./static-authority-types.ts").RegenerationRetryStateRow;
  readonly attemptIndex: number;
  readonly fixedOverallDeadline: PolicyInstant;
  readonly now: PolicyInstant;
  readonly commitAttemptId?: CommitAttemptId;
}

export type PublicationPlanBuildResult =
  | {
      readonly kind: "ready";
      readonly plan: PublicationPlan;
      readonly eligibility: PublicationEligibility;
    }
  | {
      readonly kind:
        | "already-current"
        | "cutoff"
        | "expired"
        | "mismatch"
        | "not-current"
        | "unknown";
    };

export interface ServingDecisionInput {
  readonly context: ActualExecutionContext;
  readonly readToken: ServingAuthorityReadToken;
  readonly scopeKey: ScopeKey;
  readonly generationStart: GenerationStart;
  readonly generationStartRef: SealedPayloadRef<"generation-start">;
  readonly artifactSet: CompleteArtifactSet;
  readonly finalizedTags: import("./static-authority-types.ts").FinalizedTagFacts;
  readonly view: ServingAuthorityView;
  readonly matchingIntents: readonly MatchedIntentSelectors[];
  readonly previouslyEstablishedDeadline: PolicyInstant | null;
  readonly now: PolicyInstant;
}

export type ServingDecision =
  | {
      readonly kind: "serve";
      readonly staleEligibleUntil: PolicyInstant | null;
      readonly cacheKey: string;
    }
  | {
      readonly kind: "ineligible";
      readonly reason: "cutoff" | "not-current" | "stale-expired" | "mismatch" | "unknown";
    };

export type PublicationEligibility =
  | { readonly kind: "eligible"; readonly staleEligibleUntil: PolicyInstant | null }
  | { readonly kind: "cutoff" | "not-current" | "mismatch" | "unknown" };

export type AdmissionPlanRetryResolution =
  | { readonly kind: "marker-and-plan-absent" }
  | { readonly kind: "positively-excluded"; readonly receipt: CommitExclusionReceipt };

export interface InitialAdmissionPlanInput {
  readonly candidate: AdmissionCandidateRow;
  readonly canonicalIntent: import("./static-authority-types.ts").CanonicalIntent;
  readonly canonicalIntentRef: import("./static-authority-types.ts").CanonicalIntentRef;
  readonly selectorManifest: SelectorManifestRef;
  readonly preparation: import("./static-authority-types.ts").AdmissionPreparationPlanRef;
  readonly anchor: RegenerationRequestAnchor | null;
  readonly lifecycleBudgets: ResolvedInvalidationBudgets;
  readonly wake: AdmissionWake;
  readonly invalidationPurgeCapture:
    | import("./static-authority-types.ts").InvalidationPurgeCapture
    | null;
  readonly currentScopeFence: number;
  readonly expectedRevisionRowVersion: RowVersion;
  readonly expectedKeyEpoch: string | null;
  readonly expectedKeyRowVersion: RowVersion | null;
  readonly replacementOf: string | null;
  readonly replacement: FullExpiryCondition | null;
  readonly commitAttemptId: CommitAttemptId;
  readonly supersedesCommitAttemptId: CommitAttemptId | null;
  readonly linkedAttempt: LinkedAdmissionAttemptIdentity;
  readonly admissionResolution: AdmissionPlanRetryResolution;
  readonly context?: ActualExecutionContext;
  readonly configuration?: StaticProviderConfiguration;
  readonly vercelProfile?: import("./static-authority-types.ts").VercelWorkflowCarrierProfile;
  readonly handoffProof?: ProviderHandoffProof;
}

export interface PreparedInitialAdmission {
  readonly localBrand: never;
}

export type InitialAdmissionPreparationInput = InitialAdmissionPlanInput & {
  readonly preparationContent: AdmissionPreparationPlan;
  readonly anchorRef: RegenerationRequestAnchorRef | null;
};

export type InitialAdmissionPreparationResult =
  | { readonly kind: "ready"; readonly prepared: PreparedInitialAdmission }
  | { readonly kind: "mismatch" };

export interface InitialAdmissionClockInput {
  readonly acceptedAt: PolicyInstant;
  readonly acceptedClockObservation: ClockObservation;
}

export interface AdmissionPreparationBuildInput {
  readonly candidate: AdmissionCandidateRow;
  readonly mutationIdentity: CandidateMutationIdentity;
  readonly expectedCarrier: ProviderHandoffEvidence;
  readonly currentScopeFence: number;
  readonly revisionAuthorityVersion: RowVersion;
  readonly expectedKeyEpoch: string | null;
  readonly expectedKeyRowVersion: RowVersion | null;
  readonly requestAnchor: {
    readonly ref: RegenerationRequestAnchorRef;
    readonly content: RegenerationRequestAnchor;
  } | null;
  readonly replacementOf: string | null;
  readonly replacementLookupUntil: PolicyInstant | null;
  readonly atomicWake: WakeMembership | null;
  readonly context?: ActualExecutionContext;
  readonly configuration?: StaticProviderConfiguration;
  readonly vercelProfile?: import("./static-authority-types.ts").VercelWorkflowCarrierProfile;
  readonly handoffProof?: ProviderHandoffProof;
}

export type AdmissionPreparationBuildResult =
  | {
      readonly kind: "ready";
      readonly ref: AdmissionPreparationPlanRef;
      readonly content: AdmissionPreparationPlan;
      readonly bytes: Uint8Array;
      readonly linkPlan: LinkAdmissionPreparationPlan;
    }
  | { readonly kind: "mismatch" };

export type InitialAdmissionPlanResult =
  | { readonly kind: "ready"; readonly plan: AdmissionCommitPlan }
  | { readonly kind: "expired" | "mismatch" | "carrier-too-short" };

const payloadWriteHandoffs = new WeakMap<PayloadWriteHandoff, PayloadWriteHandoffRecord>();
const payloadResolutionSources = new WeakMap<
  PayloadWriteHandoff,
  {
    readonly context: ActualExecutionContext;
    readonly scopeKey: ScopeKey;
    readonly kind: PayloadKind;
    readonly targetDigest: ReadDigest;
    readonly source: CandidateResolutionPayloadPlan;
  }
>();
const queueDurabilityProfiles = new WeakMap<QueueDurabilityProfile, QueueDurabilityProfileRecord>();
const freshHandoffObservations = new WeakMap<
  FreshHandoffObservation,
  FreshHandoffObservationRecord
>();
const receivedDeliveryRecords = new WeakMap<ReceivedDelivery, ReceivedDeliveryRecord>();

export interface VercelCallbackSuccessorOriginal {
  readonly original: Promise<unknown>;
  readonly proof: ProviderHandoffProof;
}
export interface VercelCallbackWindowRegistrationInput {
  readonly originalCoreCallback: Promise<unknown>;
  readonly checkpointOriginals: readonly Promise<unknown>[];
  readonly successorSendOriginals: readonly VercelCallbackSuccessorOriginal[];
}
export interface VercelDeliveryDecisionBuildInput {
  readonly context: ActualExecutionContext;
  readonly configuration: StaticProviderConfiguration;
  readonly delivery: import("./static-authority-types.ts").VercelNativeDelivery;
  readonly completion: import("./static-authority-types.ts").VercelCallbackCompletion;
  readonly terminalReceipt: TransitionReceipt | CandidateTerminalReceipt | null;
  readonly terminalPlan: AuthorityCommitPlan | null;
  readonly successorProof: ProviderHandoffProof | null;
  readonly membership:
    | import("./static-authority-types.ts").WakeEnvelopeRef
    | import("./static-authority-types.ts").CandidateEnvelopeRef
    | null;
  readonly membershipEnvelopeId: string | null;
  readonly membershipOperationId: string | null;
  readonly membershipAttemptId: string | null;
  readonly membershipVersion: RowVersion | null;
}
export type VercelDeliveryDecisionBuildResult =
  | {
      readonly kind: "ready";
      readonly plan: import("./static-authority-types.ts").VercelDeliveryDecisionPlan;
    }
  | { readonly kind: "mismatch" };

interface VercelCallbackWindowRecord {
  readonly context: ActualExecutionContext;
  readonly configuration: StaticProviderConfiguration;
  readonly delivery: import("./static-authority-types.ts").VercelNativeDelivery;
  readonly originalCoreCallback: Promise<unknown>;
  readonly checkpointOriginals: readonly Promise<unknown>[];
  readonly successorSendOriginals: readonly VercelCallbackSuccessorOriginal[];
}
interface VercelCallbackCompletionRecord {
  readonly context: ActualExecutionContext;
  readonly configuration: StaticProviderConfiguration;
  readonly delivery: import("./static-authority-types.ts").VercelNativeDelivery;
  readonly window: import("./static-authority-types.ts").VercelCallbackWindow;
  readonly evidence: import("./static-authority-types.ts").VercelCallbackCompletionEvidence;
}

const vercelWorkflowProfiles = new WeakMap<
  import("./static-authority-types.ts").VercelWorkflowCarrierProfile,
  import("./static-authority-types.ts").VercelWorkflowCarrierProfileRecord
>();
const vercelNativeDeliveryRecords = new WeakMap<
  import("./static-authority-types.ts").VercelNativeDelivery,
  import("./static-authority-types.ts").VercelNativeDeliveryRecord
>();
const vercelCallbackWindowRecords = new WeakMap<
  import("./static-authority-types.ts").VercelCallbackWindow,
  VercelCallbackWindowRecord
>();
const vercelCallbackCompletionRecords = new WeakMap<
  import("./static-authority-types.ts").VercelCallbackCompletion,
  VercelCallbackCompletionRecord
>();
const vercelCallbackWindowCompletions = new WeakMap<
  import("./static-authority-types.ts").VercelCallbackWindow,
  import("./static-authority-types.ts").VercelCallbackCompletion
>();
const vercelCallbackCompletionJoins = new WeakMap<
  import("./static-authority-types.ts").VercelCallbackWindow,
  Promise<import("./static-authority-types.ts").VercelCallbackCompletion | null>
>();

interface VercelDeliveryDecisionPlanRecord {
  readonly context: ActualExecutionContext;
  readonly configuration: StaticProviderConfiguration;
  readonly delivery: import("./static-authority-types.ts").VercelNativeDelivery;
  readonly completion: import("./static-authority-types.ts").VercelCallbackCompletion;
  readonly terminalPlan: AuthorityCommitPlan | null;
  readonly successorProof: ProviderHandoffProof | null;
  readonly plan: import("./static-authority-types.ts").VercelDeliveryDecisionPlan;
}
const vercelDeliveryDecisionPlanRecords = new WeakMap<
  import("./static-authority-types.ts").VercelDeliveryDecisionPlan,
  VercelDeliveryDecisionPlanRecord
>();

export interface InvalidationPurgeSelectorEntryRead {
  readonly ref: import("./static-authority-types.ts").SelectorEntryRef;
  readonly selector: import("./static-authority-types.ts").SemanticSelector;
}
export interface InvalidationPurgeGenerationRead {
  readonly pointer: VariantPointerRow;
  readonly generationStart: GenerationStart;
  readonly association: import("./static-authority-types.ts").ProducerAssociation;
  readonly rawTagFacts: import("./static-authority-types.ts").FinalizedTagFacts;
}
export interface InvalidationPurgeCaptureBeginInput {
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: import("./static-authority-types.ts").PublicationActivationId;
  readonly revisionAuthorityVersion: RowVersion;
  readonly scopeFence: number;
  readonly candidate: AdmissionCandidateRow;
  readonly linkedPreparationRef: AdmissionPreparationPlanRef;
  readonly linkedPreparation: AdmissionPreparationPlan;
  readonly selectorManifestRef: SelectorManifestRef;
  readonly selectorManifest: SelectorManifest;
  readonly selectorEntries: readonly InvalidationPurgeSelectorEntryRead[];
}
export interface InvalidationPurgeCapturePageInput {
  readonly cursor: import("./static-authority-types.ts").ReadCursor;
  readonly page: import("./static-authority-types.ts").StrongAuthorityReadPage;
  readonly generations: readonly InvalidationPurgeGenerationRead[];
}
export interface InvalidationPurgeCaptureFinalRead {
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: import("./static-authority-types.ts").PublicationActivationId;
  readonly revisionAuthorityVersion: RowVersion;
  readonly scopeFence: number;
  readonly candidate: AdmissionCandidateRow;
  readonly linkedPreparationRef: AdmissionPreparationPlanRef;
  readonly linkedPreparation: AdmissionPreparationPlan;
  readonly selectorManifestRef: SelectorManifestRef;
}
export type InvalidationPurgeCaptureBeginResult =
  | {
      readonly kind: "ready";
      readonly fold: import("./static-authority-types.ts").InvalidationPurgeCaptureFold;
    }
  | { readonly kind: "mismatch" };
export type InvalidationPurgeCapturePageResult =
  | { readonly kind: "more" | "complete" }
  | { readonly kind: "mismatch" | "unknown" };
export type InvalidationPurgeCaptureCompleteResult =
  | {
      readonly kind: "ready";
      readonly capture: import("./static-authority-types.ts").InvalidationPurgeCapture;
    }
  | { readonly kind: "mismatch" };
interface InvalidationPurgeCaptureFoldState {
  readonly basis: InvalidationPurgeCaptureBeginInput;
  readonly manifestDigest: ReadDigest;
  expectedCursor: import("./static-authority-types.ts").ReadCursor;
  pageCount: number;
  complete: boolean;
  previousVariantId: string | null;
  readonly cursors: string[];
  readonly pageFacts: Array<{
    readonly cursor: string | null;
    readonly nextCursor: string | null;
    readonly fence: number;
    readonly rowCount: number;
    readonly consistency: "single-region-strong";
  }>;
  readonly enumerationRows: Array<{
    readonly pageCursor: string | null;
    readonly nextCursor: string | null;
    readonly pointer: VariantPointerRow;
    readonly variantId: string;
    readonly rowVersion: number;
    readonly generationStart: GenerationStartRef;
    readonly generationId: string;
    readonly generationOrdinal: number;
    readonly variantVersion: number;
  }>;
  readonly generations: import("./static-authority-types.ts").CapturedPurgeGeneration[];
}
const invalidationPurgeCaptureFolds = new WeakMap<
  import("./static-authority-types.ts").InvalidationPurgeCaptureFold,
  InvalidationPurgeCaptureFoldState
>();
const invalidationPurgeCaptureRecords = new WeakMap<
  import("./static-authority-types.ts").InvalidationPurgeCapture,
  {
    readonly fold: import("./static-authority-types.ts").InvalidationPurgeCaptureFold;
    readonly scopeKey: ScopeKey;
  }
>();

interface InvalidationPurgeRequestRecord {
  readonly scopeKey: ScopeKey;
  readonly operationId: string;
  readonly attemptId: string;
  readonly phase: AttemptKind;
  readonly provider: "aws" | "cloudflare" | "vercel";
  readonly exactTargets: readonly string[];
  readonly batchDigest: ReadDigest;
  readonly stepId: string;
  readonly callerReference: string | null;
}
const invalidationPurgeRequestRecords = new WeakMap<
  ProviderActionRequest,
  InvalidationPurgeRequestRecord
>();

async function beginInvalidationPurgeCaptureFold(
  input: InvalidationPurgeCaptureBeginInput,
): Promise<InvalidationPurgeCaptureBeginResult> {
  const candidate = input.candidate;
  const manifest = input.selectorManifest;
  const manifestRef = input.selectorManifestRef;

  if (
    !input.scopeKey ||
    candidate.key.scopeKey !== input.scopeKey ||
    candidate.key.revision !== input.publicationRevision ||
    candidate.state !== "admission-plan-ready" ||
    candidate.admissionPlan === null ||
    !sameRef(candidate.admissionPlan, input.linkedPreparationRef) ||
    candidate.selectorManifest.kind !== "selector-manifest" ||
    !sameRef(candidate.selectorManifest, manifestRef) ||
    manifestRef.kind !== "selector-manifest" ||
    manifest.selectorSetId.length === 0 ||
    manifest.count !== manifest.entries.length ||
    input.selectorEntries.length !== manifest.entries.length ||
    input.linkedPreparationRef.kind !== "admission-plan" ||
    input.linkedPreparation.candidateId !== candidate.candidateId ||
    input.linkedPreparation.operationId !== candidate.operationId ||
    input.linkedPreparation.attemptId !== candidate.initialAttemptId ||
    input.linkedPreparation.transitionId !== candidate.admissionTransitionId ||
    input.linkedPreparation.commitAttemptId !== candidate.admissionCommitAttemptId ||
    input.linkedPreparation.publicationRevision !== input.publicationRevision ||
    !Number.isSafeInteger(candidate.rowVersion) ||
    candidate.rowVersion < 1 ||
    !Number.isSafeInteger(input.scopeFence) ||
    input.scopeFence < 1 ||
    !Number.isSafeInteger(input.revisionAuthorityVersion) ||
    input.revisionAuthorityVersion < 1
  )
    return { kind: "mismatch" };

  const manifestSeal = await staticAuthorityPayloadCodec.encode("selector-manifest", manifest);
  const manifestDigest = await canonicalSelectorManifestDigest(manifest);

  if (
    manifestSeal.digest !== manifestRef.digest ||
    manifestSeal.bytes.byteLength !== manifestRef.byteLength ||
    manifestRef.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        input.scopeKey,
        "selector-manifest",
        manifestSeal.digest,
      ) ||
    manifest.canonicalDigest !== manifestDigest
  )
    return { kind: "mismatch" };

  const preparationSeal = await staticAuthorityPayloadCodec.encode(
    "admission-plan",
    input.linkedPreparation,
  );

  if (
    preparationSeal.digest !== input.linkedPreparationRef.digest ||
    preparationSeal.bytes.byteLength !== input.linkedPreparationRef.byteLength ||
    input.linkedPreparationRef.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        input.scopeKey,
        "admission-plan",
        preparationSeal.digest,
      )
  )
    return { kind: "mismatch" };

  for (let index = 0; index < input.selectorEntries.length; index++) {
    const entry = input.selectorEntries[index]!;
    const expected = manifest.entries[index]!;

    if (!sameRef(entry.ref, expected) || entry.ref.kind !== "selector-entry")
      return { kind: "mismatch" };

    const entrySeal = await staticAuthorityPayloadCodec.encode("selector-entry", entry.selector);

    if (
      entrySeal.digest !== entry.ref.digest ||
      entrySeal.bytes.byteLength !== entry.ref.byteLength ||
      entry.ref.objectKey !==
        staticAuthorityPayloadCodec.deriveObjectKey(
          input.scopeKey,
          "selector-entry",
          entrySeal.digest,
        )
    )
      return { kind: "mismatch" };
  }

  const fold = Object.freeze(
    {},
  ) as unknown as import("./static-authority-types.ts").InvalidationPurgeCaptureFold;

  invalidationPurgeCaptureFolds.set(fold, {
    basis: Object.freeze({ ...input, selectorEntries: Object.freeze([...input.selectorEntries]) }),
    manifestDigest,
    expectedCursor: null,
    pageCount: 0,
    complete: false,
    previousVariantId: null,
    cursors: [],
    pageFacts: [],
    enumerationRows: [],
    generations: [],
  });
  return { kind: "ready", fold };
}

function invalidationCaptureReadMatches(
  input: InvalidationPurgeGenerationRead,
  scopeKey: ScopeKey,
): boolean {
  const pointer = input.pointer;
  const start = input.generationStart;
  const association = input.association;

  if (
    pointer.scopeKey !== scopeKey ||
    pointer.rowVersion < 1 ||
    pointer.variantVersion < 1 ||
    pointer.generationStart.kind !== "generation-start" ||
    pointer.artifacts.association.kind !== "producer-association" ||
    association.rawTags.kind !== "raw-finalized-tags" ||
    pointer.finalizedTags.variantId !== pointer.variantId ||
    pointer.finalizedTags.pageId !== pointer.pageId ||
    pointer.finalizedTags.generationId !== pointer.generationId ||
    pointer.finalizedTags.generationOrdinal !== pointer.generationOrdinal ||
    pointer.finalizedTags.variantVersion !== pointer.variantVersion ||
    start.scopeKey !== scopeKey ||
    start.variantId !== pointer.variantId ||
    start.pageId !== pointer.pageId ||
    start.generationId !== pointer.generationId ||
    start.generationOrdinal !== pointer.generationOrdinal ||
    start.variantVersion !== pointer.variantVersion ||
    !sameGenerationStart(association.start, start) ||
    !sameRef(pointer.finalizedTags.association, pointer.artifacts.association) ||
    !sameRef(pointer.finalizedTags.rawTags, association.rawTags) ||
    !sameRef(pointer.artifacts.tags.association, pointer.finalizedTags.association) ||
    !sameBoundTags(pointer.artifacts.tags, pointer.finalizedTags) ||
    input.rawTagFacts.variantId !== start.variantId ||
    input.rawTagFacts.pageId !== start.pageId ||
    new Set(input.rawTagFacts.tags).size !== input.rawTagFacts.tags.length ||
    input.rawTagFacts.tags.some(
      (tag, index) => index > 0 && input.rawTagFacts.tags[index - 1]! > tag,
    )
  )
    return false;

  const expectedTags: BoundFinalizedTagSet = {
    association: pointer.artifacts.association,
    rawTags: association.rawTags,
    publicationRevision: start.publicationRevision,
    variantId: start.variantId,
    pageId: start.pageId,
    generationId: start.generationId,
    generationOrdinal: start.generationOrdinal,
    passId: start.passId,
    attemptId: start.attemptId,
    variantVersion: start.variantVersion,
    scopeFenceAtStart: start.scopeFenceAtStart,
  };

  if (!sameBoundTags(pointer.finalizedTags, expectedTags)) return false;
  const expectedArtifacts =
    association.artifactKind === "resumable-document"
      ? association.publishedNavigation === null || association.navigationBody === null
        ? null
        : {
            kind: "resumable-document" as const,
            document: association.publishedDocument,
            navigation: association.publishedNavigation,
            metadata: association.metadata,
            association: pointer.artifacts.association,
            tags: pointer.finalizedTags,
            generatedAt: association.generatedAt,
            oldOutputFreshness: association.oldOutputFreshness,
            configuredStaleAt: association.configuredStaleAt,
            physicalDeletionEligibleAt: null,
            ageStalePolicy: association.ageStalePolicy,
          }
      : association.artifactKind === "server-only-document"
        ? association.publishedNavigation !== null || association.navigationBody !== null
          ? null
          : {
              kind: "server-only-document" as const,
              document: association.publishedDocument,
              navigation: { kind: "not-applicable" as const },
              metadata: association.metadata,
              association: pointer.artifacts.association,
              tags: pointer.finalizedTags,
              generatedAt: association.generatedAt,
              oldOutputFreshness: association.oldOutputFreshness,
              configuredStaleAt: association.configuredStaleAt,
              physicalDeletionEligibleAt: null,
              ageStalePolicy: association.ageStalePolicy,
            }
        : association.publishedNavigation !== null || association.navigationBody !== null
          ? null
          : {
              kind: "terminal-response" as const,
              responseBody: association.publishedDocument,
              metadata: association.metadata,
              association: pointer.artifacts.association,
              tags: pointer.finalizedTags,
              generatedAt: association.generatedAt,
              oldOutputFreshness: association.oldOutputFreshness,
              configuredStaleAt: association.configuredStaleAt,
              physicalDeletionEligibleAt: null,
              ageStalePolicy: association.ageStalePolicy,
            };

  return expectedArtifacts !== null && sameData(pointer.artifacts, expectedArtifacts);
}

async function foldInvalidationPurgeCapturePage(
  fold: import("./static-authority-types.ts").InvalidationPurgeCaptureFold,
  input: InvalidationPurgeCapturePageInput,
): Promise<InvalidationPurgeCapturePageResult> {
  const state = invalidationPurgeCaptureFolds.get(fold);

  if (
    !state ||
    state.complete ||
    input.cursor !== state.expectedCursor ||
    input.page.consistency !== "single-region-strong" ||
    input.page.fence !== state.basis.scopeFence ||
    input.page.rows.length !== input.generations.length ||
    input.page.rows.some((row, index) => row !== input.generations[index]?.pointer) ||
    (input.page.nextCursor !== null &&
      (!input.page.nextCursor ||
        input.page.nextCursor === input.cursor ||
        state.cursors.includes(input.page.nextCursor)))
  )
    return { kind: "mismatch" };

  if (state.basis.selectorEntries.some((entry) => entry.selector.kind === "selected-regeneration"))
    return { kind: "unknown" };

  const pageCursor = input.cursor;

  if (pageCursor !== null) {
    if (state.cursors.includes(pageCursor)) return { kind: "mismatch" };
    state.cursors.push(pageCursor);
  }

  let previous = state.previousVariantId;

  for (const read of input.generations) {
    const pointer = read.pointer;

    if (
      (previous !== null && previous.localeCompare(pointer.variantId) >= 0) ||
      !invalidationCaptureReadMatches(read, state.basis.scopeKey)
    )
      return { kind: "mismatch" };

    previous = pointer.variantId;
    const startSeal = await staticAuthorityPayloadCodec.encode(
      "generation-start",
      read.generationStart,
    );
    const associationSeal = await staticAuthorityPayloadCodec.encode(
      "producer-association",
      read.association,
    );
    const rawTagSeal = await staticAuthorityPayloadCodec.encode(
      "raw-finalized-tags",
      read.rawTagFacts,
    );

    if (
      startSeal.digest !== pointer.generationStart.digest ||
      startSeal.bytes.byteLength !== pointer.generationStart.byteLength ||
      pointer.generationStart.objectKey !==
        staticAuthorityPayloadCodec.deriveObjectKey(
          state.basis.scopeKey,
          "generation-start",
          startSeal.digest,
        ) ||
      associationSeal.digest !== pointer.artifacts.association.digest ||
      associationSeal.bytes.byteLength !== pointer.artifacts.association.byteLength ||
      pointer.artifacts.association.objectKey !==
        staticAuthorityPayloadCodec.deriveObjectKey(
          state.basis.scopeKey,
          "producer-association",
          associationSeal.digest,
        ) ||
      rawTagSeal.digest !== pointer.finalizedTags.rawTags.digest ||
      rawTagSeal.bytes.byteLength !== pointer.finalizedTags.rawTags.byteLength ||
      pointer.finalizedTags.rawTags.objectKey !==
        staticAuthorityPayloadCodec.deriveObjectKey(
          state.basis.scopeKey,
          "raw-finalized-tags",
          rawTagSeal.digest,
        )
    )
      return { kind: "mismatch" };

    const matches = state.basis.selectorEntries.filter(
      (entry) =>
        selectorMatchesGeneration(entry.selector, read.generationStart, read.rawTagFacts) === true,
    );

    if (matches.length > 0)
      state.generations.push({
        variantId: pointer.variantId,
        pointerRowVersion: pointer.rowVersion,
        generationId: pointer.generationId,
        generationOrdinal: pointer.generationOrdinal,
        variantVersion: pointer.variantVersion,
        generationStart: pointer.generationStart,
        finalizedTags: pointer.finalizedTags,
        rawTagFacts: pointer.finalizedTags.rawTags,
        artifacts: pointer.artifacts,
        matchingSelectorDigests: matches.map((entry) => entry.ref.digest),
      });

    state.enumerationRows.push({
      pageCursor,
      nextCursor: input.page.nextCursor,
      pointer,
      variantId: pointer.variantId,
      rowVersion: pointer.rowVersion,
      generationStart: pointer.generationStart,
      generationId: pointer.generationId,
      generationOrdinal: pointer.generationOrdinal,
      variantVersion: pointer.variantVersion,
    });
  }

  state.previousVariantId = previous;
  state.pageCount += 1;
  state.pageFacts.push({
    cursor: pageCursor,
    nextCursor: input.page.nextCursor,
    fence: input.page.fence,
    rowCount: input.page.rows.length,
    consistency: input.page.consistency,
  });
  state.expectedCursor = input.page.nextCursor;
  state.complete = input.page.nextCursor === null;
  return { kind: state.complete ? "complete" : "more" };
}

function freezeCapturedValue<T>(value: T): T {
  if (Array.isArray(value))
    return Object.freeze(value.map((item) => freezeCapturedValue(item))) as T;

  if (typeof value === "object" && value !== null) {
    const source = value as Record<string, unknown>;
    const copy: Record<string, unknown> = {};

    for (const key of Object.keys(source)) copy[key] = freezeCapturedValue(source[key]);
    return Object.freeze(copy) as T;
  }

  return value;
}
async function completeInvalidationPurgeCaptureFold(
  fold: import("./static-authority-types.ts").InvalidationPurgeCaptureFold,
  finalRead: InvalidationPurgeCaptureFinalRead,
): Promise<InvalidationPurgeCaptureCompleteResult> {
  const state = invalidationPurgeCaptureFolds.get(fold);

  if (!state || !state.complete || state.expectedCursor !== null || state.pageCount < 1)
    return { kind: "mismatch" };

  const basis = state.basis;

  if (
    finalRead.scopeKey !== basis.scopeKey ||
    finalRead.publicationRevision !== basis.publicationRevision ||
    finalRead.revisionAuthorityVersion !== basis.revisionAuthorityVersion ||
    finalRead.scopeFence !== basis.scopeFence ||
    !sameData(finalRead.candidate, basis.candidate) ||
    !sameRef(finalRead.linkedPreparationRef, basis.linkedPreparationRef) ||
    !sameData(finalRead.linkedPreparation, basis.linkedPreparation) ||
    !sameRef(finalRead.selectorManifestRef, basis.selectorManifestRef)
  )
    return { kind: "mismatch" };

  const enumerationDigest = await staticAuthorityPayloadCodec.digestValue({
    domain: "hesperia-static-authority/invalidation-purge-enumeration",
    version: 1,
    scopeKey: basis.scopeKey,
    publicationRevision: basis.publicationRevision,
    revisionAuthorityVersion: basis.revisionAuthorityVersion,
    scopeFence: basis.scopeFence,
    pages: state.pageFacts,
    rows: state.enumerationRows,
  });
  const content = {
    scopeKey: basis.scopeKey,
    publicationRevision: basis.publicationRevision,
    revisionAuthorityVersion: basis.revisionAuthorityVersion,
    scopeFence: basis.scopeFence,
    candidateId: basis.candidate.candidateId,
    expectedCandidateVersion: basis.candidate.rowVersion,
    linkedPreparation: basis.linkedPreparationRef,
    selectorManifest: basis.selectorManifestRef,
    manifestDigest: state.manifestDigest,
    scannedPointerCount: state.enumerationRows.length,
    completedPageCount: state.pageCount,
    enumerationDigest,
    generations: state.generations,
  };
  const captureDigest = await staticAuthorityPayloadCodec.digestValue({
    domain: "hesperia-static-authority/invalidation-purge-capture",
    version: 1,
    capture: content,
  });
  const capture = freezeCapturedValue({
    ...content,
    generations: state.generations,
    captureDigest,
  }) as import("./static-authority-types.ts").InvalidationPurgeCapture;

  invalidationPurgeCaptureRecords.set(capture, Object.freeze({ fold, scopeKey: basis.scopeKey }));
  return { kind: "ready", capture };
}
function captureMatchesAdmission(input: {
  readonly capture: import("./static-authority-types.ts").InvalidationPurgeCapture;
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: import("./static-authority-types.ts").PublicationActivationId;
  readonly revisionAuthorityVersion: RowVersion;
  readonly scopeFence: number;
  readonly candidate: AdmissionCandidateRow;
  readonly linkedPreparationRef: AdmissionPreparationPlanRef;
  readonly selectorManifestRef: SelectorManifestRef;
}): boolean {
  const capture = input.capture;
  const source = invalidationPurgeCaptureRecords.get(capture);

  return (
    source !== undefined &&
    source.scopeKey === input.scopeKey &&
    capture.scopeKey === input.scopeKey &&
    capture.publicationRevision === input.publicationRevision &&
    capture.revisionAuthorityVersion === input.revisionAuthorityVersion &&
    capture.scopeFence === input.scopeFence &&
    capture.candidateId === input.candidate.candidateId &&
    capture.expectedCandidateVersion === input.candidate.rowVersion &&
    sameRef(capture.linkedPreparation, input.linkedPreparationRef) &&
    sameRef(capture.selectorManifest, input.selectorManifestRef)
  );
}

async function validateInvalidationPurgeCapture(input: {
  readonly capture: import("./static-authority-types.ts").InvalidationPurgeCapture;
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: import("./static-authority-types.ts").PublicationActivationId;
  readonly revisionAuthorityVersion: RowVersion;
  readonly scopeFence: number;
  readonly candidate: AdmissionCandidateRow;
  readonly linkedPreparationRef: AdmissionPreparationPlanRef;
  readonly selectorManifestRef: SelectorManifestRef;
}): Promise<boolean> {
  if (!captureMatchesAdmission(input)) return false;
  const capture = input.capture;
  const { captureDigest, ...content } = capture;
  const expected = await staticAuthorityPayloadCodec.digestValue({
    domain: "hesperia-static-authority/invalidation-purge-capture",
    version: 1,
    capture: content,
  });

  return (
    expected === captureDigest &&
    capture.scannedPointerCount >= 0 &&
    capture.completedPageCount >= 1 &&
    Number.isSafeInteger(capture.scannedPointerCount) &&
    Number.isSafeInteger(capture.completedPageCount) &&
    capture.generations.every((generation) => generation.matchingSelectorDigests.length > 0)
  );
}
function deriveConfiguredScopeKey(
  configuration: Pick<
    StaticProviderConfiguration,
    "schemaVersion" | "applicationId" | "publicationId" | "partitionId" | "resources"
  >,
): ScopeKey {
  if (
    configuration.schemaVersion !== 1 ||
    !configuration.applicationId ||
    !configuration.publicationId ||
    !configuration.partitionId
  )
    throw new TypeError("Static provider scope configuration is invalid");

  const resources = configuration.resources;
  const resourceIdentity =
    resources.provider === "aws"
      ? [
          "aws",
          resources.authorityRegion,
          resources.dynamodbTableName,
          resources.sqsQueueUrl,
          resources.artifactBucketName,
          resources.cloudFrontDistributionId,
        ]
      : resources.provider === "cloudflare"
        ? [
            "cloudflare",
            resources.accountId,
            resources.workerName,
            resources.durableObjectClassName,
            resources.durableObjectNamespaceId,
            resources.r2BucketName,
          ]
        : [
            "vercel",
            resources.projectId,
            resources.environment,
            resources.deploymentId,
            resources.authorityDatabaseId,
            resources.authorityDatabaseHost,
            resources.blobStoreId,
            resources.workflowNamespace,
            resources.workflowDefinitionId,
            resources.workflowRegion,
            resources.workflowVersion,
            resources.worldVersion,
            resources.queueVersion,
          ];

  if (resourceIdentity.some((value) => value.length === 0))
    throw new TypeError("Static provider resource identity is incomplete");

  const stableResources =
    resources.provider === "vercel"
      ? [
          "vercel",
          resources.projectId,
          resources.environment,
          resources.authorityDatabaseId,
          resources.authorityDatabaseHost,
          resources.blobStoreId,
          resources.workflowNamespace,
          resources.workflowRegion,
        ]
      : resources.provider === "aws"
        ? [
            "aws",
            resources.authorityRegion,
            resources.dynamodbTableName,
            resources.sqsQueueUrl,
            resources.artifactBucketName,
            resources.cloudFrontDistributionId,
          ]
        : [
            "cloudflare",
            resources.accountId,
            resources.workerName,
            resources.durableObjectClassName,
            resources.durableObjectNamespaceId,
            resources.r2BucketName,
          ];

  return (
    "hesperia/static-scope/" +
    lengthPrefixed([
      configuration.applicationId,
      configuration.publicationId,
      configuration.partitionId,
      ...stableResources,
    ])
  );
}
function sameVercelResources(
  left: import("./static-authority-types.ts").VercelStaticResources,
  right: import("./static-authority-types.ts").VercelStaticResources,
): boolean {
  return (
    left.provider === right.provider &&
    left.projectId === right.projectId &&
    left.environment === right.environment &&
    left.deploymentId === right.deploymentId &&
    left.authorityDatabaseId === right.authorityDatabaseId &&
    left.authorityDatabaseHost === right.authorityDatabaseHost &&
    left.blobStoreId === right.blobStoreId &&
    left.workflowNamespace === right.workflowNamespace &&
    left.workflowDefinitionId === right.workflowDefinitionId &&
    left.workflowRegion === right.workflowRegion &&
    left.workflowVersion === right.workflowVersion &&
    left.worldVersion === right.worldVersion &&
    left.queueVersion === right.queueVersion
  );
}
function deriveAuthorityCommitPlanKey(
  scopeKey: ScopeKey,
  commitAttemptId: CommitAttemptId,
): ProviderObjectKey {
  if (!scopeKey || !commitAttemptId) throw new TypeError("Authority commit identity is incomplete");
  return "hesperia/authority-plan/" + lengthPrefixed([scopeKey, commitAttemptId]);
}

function deriveArtifactOriginKey(
  scopeKey: ScopeKey,
  body:
    | import("./static-authority-types.ts").DocumentBodyRef
    | import("./static-authority-types.ts").NavigationBodyRef,
  metadata: import("./static-authority-types.ts").ProducerMetadataRef,
): ProviderObjectKey {
  if (
    !scopeKey ||
    (body.kind !== "document-body" && body.kind !== "navigation-body") ||
    metadata.kind !== "producer-metadata" ||
    !body.digest ||
    !metadata.digest
  )
    throw new TypeError("Artifact origin identity is invalid");

  return (
    "hesperia/artifact-origin/" +
    lengthPrefixed([scopeKey, body.kind, body.digest, metadata.digest])
  );
}

function artifactCachePath(originKey: ProviderObjectKey): string {
  if (originKey.length === 0) throw new TypeError("Artifact origin key is empty");
  return (
    "/" +
    originKey
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/")
  );
}

function issueQueueDurabilityProfile(
  context: ActualExecutionContext,
  observation: QueueDurabilityObservation,
): QueueDurabilityProfile {
  if (
    !observation.queueUrl ||
    !Number.isSafeInteger(observation.retentionMs) ||
    observation.retentionMs < 1 ||
    !Number.isSafeInteger(observation.visibilityTimeoutMs) ||
    observation.visibilityTimeoutMs < 1 ||
    !Number.isSafeInteger(observation.profileVersion) ||
    observation.profileVersion < 1 ||
    (observation.redriveMode !== "none" &&
      observation.redriveMode !== "same-protocol-replay" &&
      observation.redriveMode !== "unsupported")
  )
    throw new TypeError("Queue durability observation is not bound to this execution");

  const record: QueueDurabilityProfileRecord = Object.freeze({
    execution: context,
    ...observation,
  });
  const token = Object.freeze({}) as unknown as QueueDurabilityProfile;

  queueDurabilityProfiles.set(token, record);
  return token;
}

function mintPayloadWriteHandoff(
  context: ActualExecutionContext,
  input: PayloadWriteHandoffCheckInput,
  purpose: AuthorityDispatchPurpose,
  now: ClockObservation,
): PayloadWriteGateResult {
  if (
    !input.scopeKey ||
    !input.targetDigest ||
    now.clockId !== "trusted-local-policy-clock" ||
    !Number.isSafeInteger(now.observedAt)
  )
    throw new TypeError("Payload write handoff facts are incomplete");

  const checkedAt: PolicyInstant = {
    epochMs: now.observedAt,
    observationId: "payload-write-clock/" + String(now.observedAt),
  };

  if (purpose === "new-work" && input.deadline !== null && timeIsExpired(checkedAt, input.deadline))
    return { kind: "expired" };

  const handoff = Object.freeze({}) as unknown as PayloadWriteHandoff;

  payloadWriteHandoffs.set(
    handoff,
    Object.freeze({
      context,
      scopeKey: input.scopeKey,
      kind: input.kind,
      targetDigest: input.targetDigest,
      purpose,
      regenerationRequestAnchor: input.regenerationRequestAnchor,
      deadline: input.deadline,
      checkedAt,
    }),
  );
  return { kind: "allowed", handoff };
}

function checkPayloadWriteAtCallsite(
  context: ActualExecutionContext,
  scopeKey: ScopeKey,
  kind: PayloadKind,
  targetDigest: ReadDigest,
  regenerationRequestAnchor: RegenerationRequestAnchorRef | null,
  deadline: PolicyInstant | null,
  now: ClockObservation,
): PayloadWriteGateResult {
  return mintPayloadWriteHandoff(
    context,
    {
      scopeKey,
      kind,
      targetDigest,
      regenerationRequestAnchor,
      deadline,
    },
    "new-work",
    now,
  );
}

function checkResolutionPayloadWriteAtCallsite(
  context: ActualExecutionContext,
  scopeKey: ScopeKey,
  plan: CandidateResolutionPayloadPlan,
  now: ClockObservation,
): PayloadWriteGateResult {
  let anchor: RegenerationRequestAnchorRef | null = null;

  if (plan.kind === "candidate-initialization") {
    if (
      plan.initialization !== null ||
      plan.content.basis.scopeKey !== scopeKey ||
      plan.originalAttempt === null
    )
      return { kind: "expired" };
  } else if (plan.kind === "admission-candidate") {
    if (
      plan.initialization.kind !== "candidate-initialization" ||
      !sameRef(plan.content.initialization, plan.initialization) ||
      plan.content.key.scopeKey !== scopeKey
    )
      return { kind: "expired" };

    anchor = plan.content.regenerationRequestAnchor;
  } else if (plan.kind === "regeneration-request-anchor") {
    if (
      plan.initialization.kind !== "candidate-initialization" ||
      plan.content.operationId.length === 0
    )
      return { kind: "expired" };
  } else {
    if (
      plan.initialization.kind !== "candidate-initialization" ||
      plan.content.kind !== "transition" ||
      plan.content.scopeKey !== scopeKey
    )
      return { kind: "expired" };

    const transition = plan.content.plan;

    if (
      transition.kind === "close-candidate-initialization" ||
      transition.kind === "expire-unaccepted-candidate"
    ) {
      if (!sameRef(transition.initialization, plan.initialization)) return { kind: "expired" };
    } else if (transition.kind === "retire-admission-candidate") {
      const expiry = transition.expiry;
      const identity = transition.admissionIdentity;

      if (
        expiry === null ||
        !sameRef(expiry.initialization, plan.initialization) ||
        transition.key.scopeKey !== scopeKey ||
        identity.candidateId !== transition.candidateId ||
        !sameRef(identity.linkedPreparation, transition.expectedPreparation) ||
        identity.assignedAdmissionTransitionId !== transition.excludedAttempt.transitionId ||
        identity.assignedAdmissionCommitAttemptId !== transition.expectedAdmissionCommitAttemptId ||
        identity.currentAdmissionCommitAttemptId !== transition.excludedAttempt.commitAttemptId
      )
        return { kind: "expired" };
    } else {
      return { kind: "expired" };
    }
  }

  const result = mintPayloadWriteHandoff(
    context,
    {
      scopeKey,
      kind: plan.kind,
      targetDigest: plan.targetDigest,
      regenerationRequestAnchor: anchor,
      deadline: null,
    },
    "durable-resolution",
    now,
  );

  if (result.kind === "allowed")
    payloadResolutionSources.set(result.handoff, {
      context,
      scopeKey,
      kind: plan.kind,
      targetDigest: plan.targetDigest,
      source: plan,
    });

  return result;
}

function validatePayloadWriteHandoff(
  context: ActualExecutionContext,
  plan: PayloadWritePlan,
  now: ClockObservation,
): boolean {
  const record = payloadWriteHandoffs.get(plan.handoff);

  if (
    !record ||
    record.context !== context ||
    record.scopeKey !== plan.scopeKey ||
    record.kind !== plan.kind ||
    record.targetDigest !== plan.expectedDigest ||
    plan.createOnly !== true ||
    now.clockId !== "trusted-local-policy-clock" ||
    !Number.isSafeInteger(now.observedAt) ||
    now.observedAt < record.checkedAt.epochMs ||
    (record.purpose === "new-work" &&
      record.deadline !== null &&
      now.observedAt >= record.deadline.epochMs)
  )
    return false;

  const expectedObjectKey =
    plan.kind === "candidate-initialization"
      ? deriveCandidateInitializationKey(plan.content.basis)
      : plan.kind === "authority-commit-plan"
        ? deriveAuthorityCommitPlanKey(plan.scopeKey, plan.content.commitAttemptId)
        : staticAuthorityPayloadCodec.deriveObjectKey(
            plan.scopeKey,
            plan.kind,
            plan.expectedDigest,
          );

  return plan.objectKey === expectedObjectKey;
}

function readResolutionPayloadSource(
  context: ActualExecutionContext,
  plan: PayloadWritePlan,
): Readonly<CandidateResolutionPayloadPlan> | undefined {
  const record = payloadResolutionSources.get(plan.handoff);

  if (
    !record ||
    record.context !== context ||
    record.scopeKey !== plan.scopeKey ||
    record.kind !== plan.kind ||
    record.targetDigest !== plan.expectedDigest ||
    plan.content !== record.source.content
  )
    return undefined;

  const expectedObjectKey =
    plan.kind === "candidate-initialization"
      ? deriveCandidateInitializationKey(plan.content.basis)
      : plan.kind === "authority-commit-plan"
        ? deriveAuthorityCommitPlanKey(plan.scopeKey, plan.content.commitAttemptId)
        : staticAuthorityPayloadCodec.deriveObjectKey(
            plan.scopeKey,
            plan.kind,
            plan.expectedDigest,
          );

  return plan.objectKey === expectedObjectKey ? record.source : undefined;
}

function checkHandoffAtCallsite(
  context: ActualExecutionContext,
  input: FreshHandoffCheckInput,
  now: ClockObservation,
): FreshHandoffCheckResult {
  if (
    !input.stepId ||
    !input.exactTargetDigest ||
    !Number.isSafeInteger(input.expectedStepVersion) ||
    input.expectedStepVersion < 1 ||
    !Number.isSafeInteger(input.expectedFence) ||
    input.expectedFence < 1 ||
    now.clockId !== "trusted-local-policy-clock" ||
    !Number.isSafeInteger(now.observedAt)
  )
    throw new TypeError("Fresh handoff inputs are incomplete");

  if (input.deadline !== null && now.observedAt >= input.deadline.epochMs) {
    return {
      kind: "expired",
      observedAt: {
        epochMs: now.observedAt,
        observationId: "handoff-clock/" + String(now.observedAt),
      },
      deadline: input.deadline,
    };
  }

  const checkedAt = frozenInstant({
    epochMs: now.observedAt,
    observationId: "handoff-clock/" + String(now.observedAt),
  });
  const deadline = input.deadline === null ? null : frozenInstant(input.deadline);
  const regenerationRequestAnchor =
    input.regenerationRequestAnchor === null ? null : frozenRef(input.regenerationRequestAnchor);
  const record: FreshHandoffObservationRecord = Object.freeze({
    execution: context,
    stepId: input.stepId,
    exactTargetDigest: input.exactTargetDigest,
    expectedStepVersion: input.expectedStepVersion,
    expectedFence: input.expectedFence,
    checkedAt,
    deadline,
    regenerationRequestAnchor,
    remainingMs: deadline === null ? null : deadline.epochMs - now.observedAt,
  });
  const observation = Object.freeze({}) as unknown as FreshHandoffObservation;

  freshHandoffObservations.set(observation, record);
  return { kind: "allowed", observation };
}

function validateFreshHandoffAtCallsite(
  context: ActualExecutionContext,
  input: FreshHandoffCheckInput,
  observation: FreshHandoffObservation,
): boolean {
  const record = freshHandoffObservations.get(observation);

  if (!record) return false;
  const sameDeadline =
    record.deadline === null
      ? input.deadline === null
      : input.deadline !== null && sameInstant(record.deadline, input.deadline);
  const sameAnchor =
    record.regenerationRequestAnchor === null
      ? input.regenerationRequestAnchor === null
      : input.regenerationRequestAnchor !== null &&
        sameRef(record.regenerationRequestAnchor, input.regenerationRequestAnchor);

  return (
    record.execution === context &&
    record.stepId === input.stepId &&
    record.exactTargetDigest === input.exactTargetDigest &&
    record.expectedStepVersion === input.expectedStepVersion &&
    record.expectedFence === input.expectedFence &&
    sameDeadline &&
    sameAnchor
  );
}

function readFreshHandoffObservation(
  context: ActualExecutionContext,
  observation: FreshHandoffObservation,
): Readonly<FreshHandoffObservationRecord> | undefined {
  const record = freshHandoffObservations.get(observation);

  return record?.execution === context ? record : undefined;
}

function readQueueDurabilityProfile(
  context: ActualExecutionContext,
  profile: QueueDurabilityProfile,
): Readonly<QueueDurabilityProfileRecord> | undefined {
  const record = queueDurabilityProfiles.get(profile);

  return record?.execution === context ? record : undefined;
}

function issueReceivedDelivery(
  context: ActualExecutionContext,
  input: ReceivedDeliveryRecord,
): ReceivedDelivery {
  if (
    input.execution !== context ||
    !input.scopeKey ||
    !input.queueUrl ||
    !input.envelopeId ||
    !input.queueStepId ||
    !input.operationId ||
    !input.attemptId ||
    !input.messageId ||
    !input.receiptHandle ||
    input.receiptHandle.length === 0 ||
    input.receivedAt.epochMs < input.sentAt.epochMs ||
    input.visibilityUntil.epochMs < input.receivedAt.epochMs ||
    !Number.isSafeInteger(input.queueProfileVersion) ||
    input.queueProfileVersion < 1
  )
    throw new TypeError("Received delivery is incomplete or belongs to another execution");

  const record: ReceivedDeliveryRecord = Object.freeze({
    ...input,
    sentAt: Object.freeze({ ...input.sentAt }),
    receivedAt: Object.freeze({ ...input.receivedAt }),
    visibilityUntil: Object.freeze({ ...input.visibilityUntil }),
    candidateEnvelope:
      input.candidateEnvelope === null ? null : Object.freeze({ ...input.candidateEnvelope }),
    regenerationRequestAnchor:
      input.regenerationRequestAnchor === null
        ? null
        : Object.freeze({ ...input.regenerationRequestAnchor }),
    fixedDeadline: input.fixedDeadline === null ? null : Object.freeze({ ...input.fixedDeadline }),
  });
  const token = Object.freeze({}) as unknown as ReceivedDelivery;

  receivedDeliveryRecords.set(token, record);
  return token;
}

function readReceivedDelivery(
  context: ActualExecutionContext,
  delivery: ReceivedDelivery,
): Readonly<ReceivedDeliveryRecord> | undefined {
  const record = receivedDeliveryRecords.get(delivery);

  return record?.execution === context ? record : undefined;
}

const preparedInitialAdmissions = new WeakMap<
  PreparedInitialAdmission,
  InitialAdmissionPreparationInput
>();
const preparedDispatchIds = new WeakMap<PreparedAuthorityDispatch, string>();
const authorityDispatchGateRecords = new WeakMap<
  AuthorityDispatchGate,
  AuthorityDispatchGateRecord
>();
const authorityDispatchGateFacts = new WeakMap<
  AuthorityDispatchGate,
  PreparedAuthorityDispatchFacts
>();

function issueVercelWorkflowCarrierProfile(
  context: ActualExecutionContext,
  configuration: StaticProviderConfiguration,
  observation: import("./static-authority-types.ts").VercelWorkflowProfileObservation,
): import("./static-authority-types.ts").VercelWorkflowCarrierProfile {
  const resources = configuration.resources;

  if (
    resources.provider !== "vercel" ||
    !sameVercelResources(resources, observation.resources) ||
    !Number.isSafeInteger(observation.profileVersion) ||
    observation.profileVersion < 1 ||
    observation.messageRetentionMs !== 86400000 ||
    observation.maximumSleepHopMs !== 82800000 ||
    observation.delivery !== "at-least-once"
  )
    throw new TypeError("Vercel Workflow profile does not match this configuration");

  const profile = Object.freeze(
    {},
  ) as unknown as import("./static-authority-types.ts").VercelWorkflowCarrierProfile;

  vercelWorkflowProfiles.set(
    profile,
    Object.freeze({
      execution: context,
      configuration,
      observation: Object.freeze({
        ...observation,
        resources: Object.freeze({ ...observation.resources }),
      }),
    }),
  );
  return profile;
}

function readVercelWorkflowCarrierProfile(
  context: ActualExecutionContext,
  configuration: StaticProviderConfiguration,
  profile: import("./static-authority-types.ts").VercelWorkflowCarrierProfile,
): Readonly<import("./static-authority-types.ts").VercelWorkflowCarrierProfileRecord> | undefined {
  const record = vercelWorkflowProfiles.get(profile);

  return record !== undefined &&
    record.execution === context &&
    record.configuration === configuration
    ? record
    : undefined;
}

function sameVercelDeliveryFacts(
  left: import("./static-authority-types.ts").VercelDeliveryFacts,
  right: import("./static-authority-types.ts").VercelDeliveryFacts,
): boolean {
  return (
    left.provider === right.provider &&
    left.scopeKey === right.scopeKey &&
    left.deploymentId === right.deploymentId &&
    left.workflowDefinitionId === right.workflowDefinitionId &&
    left.workflowRunId === right.workflowRunId &&
    left.workflowStepId === right.workflowStepId &&
    left.queueName === right.queueName &&
    left.messageId === right.messageId &&
    left.deliveryCount === right.deliveryCount &&
    left.requestId === right.requestId &&
    left.envelopeId === right.envelopeId &&
    sameRef(left.envelope, right.envelope) &&
    left.queueStepId === right.queueStepId &&
    left.operationId === right.operationId &&
    left.attemptId === right.attemptId &&
    left.candidateId === right.candidateId &&
    left.candidateSequence === right.candidateSequence &&
    left.carrierSequence === right.carrierSequence &&
    ((left.regenerationRequestAnchor === null && right.regenerationRequestAnchor === null) ||
      (left.regenerationRequestAnchor !== null &&
        right.regenerationRequestAnchor !== null &&
        sameRef(left.regenerationRequestAnchor, right.regenerationRequestAnchor))) &&
    ((left.fixedDeadline === null && right.fixedDeadline === null) ||
      (left.fixedDeadline !== null &&
        right.fixedDeadline !== null &&
        sameInstant(left.fixedDeadline, right.fixedDeadline)))
  );
}

function readVercelSuccessorEvidence(
  context: ActualExecutionContext,
  configuration: StaticProviderConfiguration,
  delivery: import("./static-authority-types.ts").VercelNativeDelivery,
  proof: ProviderHandoffProof,
): import("./static-authority-types.ts").VercelHandoffEvidence | undefined {
  const native = readVercelNativeDelivery(context, configuration, delivery);
  const record = readProviderHandoffProof(context, proof);

  if (
    !native ||
    !record ||
    record.provider !== "vercel" ||
    record.source !== "vercel-successor-send-response" ||
    record.scopeKey !== native.facts.scopeKey ||
    record.operationId !== native.facts.operationId ||
    record.attemptId !== native.facts.attemptId ||
    record.evidence.provider !== "vercel" ||
    record.evidence.source !== "successor-send-response" ||
    record.evidence.scopeKey !== native.facts.scopeKey ||
    record.evidence.deploymentId !== native.facts.deploymentId ||
    record.evidence.workflowDefinitionId !== native.facts.workflowDefinitionId ||
    record.evidence.workflowRunId !== native.facts.workflowRunId ||
    record.evidence.operationId !== native.facts.operationId ||
    record.evidence.attemptId !== native.facts.attemptId ||
    record.evidence.carrierSequence <= native.facts.carrierSequence ||
    !["returned", "unobserved"].includes(record.evidence.nativeMessageOutcome.kind)
  )
    return undefined;

  return record.evidence;
}

export interface VercelNativeDeliveryIssueInput {
  readonly configuration: StaticProviderConfiguration;
  readonly profile: import("./static-authority-types.ts").VercelWorkflowCarrierProfile;
  readonly facts: import("./static-authority-types.ts").VercelDeliveryFacts;
  readonly sourceProof: ProviderHandoffProof;
}
function vercelQueueRouteMatches(
  resources: import("./static-authority-types.ts").VercelStaticResources,
  facts: import("./static-authority-types.ts").VercelDeliveryFacts,
): boolean {
  if (
    !/^[a-z0-9]+$/.test(resources.workflowNamespace) ||
    !resources.workflowDefinitionId ||
    facts.workflowStepId !== null
  )
    return false;

  return (
    facts.queueName ===
    "__" + resources.workflowNamespace + "_wkf_workflow_" + resources.workflowDefinitionId
  );
}
function issueVercelNativeDelivery(
  context: ActualExecutionContext,
  input: VercelNativeDeliveryIssueInput,
): import("./static-authority-types.ts").VercelNativeDelivery {
  const resources = input.configuration.resources;
  const profile = readVercelWorkflowCarrierProfile(context, input.configuration, input.profile);
  const source = readProviderHandoffProof(context, input.sourceProof);
  const facts = input.facts;

  if (
    !profile ||
    resources.provider !== "vercel" ||
    !source ||
    source.provider !== "vercel" ||
    (source.source !== "vercel-start-response" &&
      source.source !== "vercel-successor-send-response" &&
      source.source !== "actual-workflow-callback") ||
    source.evidence.provider !== "vercel" ||
    source.scopeKey !== facts.scopeKey ||
    source.operationId !== facts.operationId ||
    source.attemptId !== facts.attemptId ||
    source.evidence.envelopeId !== facts.envelopeId ||
    source.evidence.operationId !== facts.operationId ||
    source.evidence.attemptId !== facts.attemptId ||
    source.evidence.workflowRunId !== facts.workflowRunId ||
    source.evidence.deploymentId !== facts.deploymentId ||
    source.evidence.workflowDefinitionId !== facts.workflowDefinitionId ||
    source.evidence.queueStepId !== facts.queueStepId ||
    source.evidence.carrierSequence !== facts.carrierSequence ||
    facts.provider !== "vercel" ||
    facts.scopeKey !== deriveConfiguredScopeKey(input.configuration) ||
    facts.deploymentId !== resources.deploymentId ||
    facts.workflowDefinitionId !== resources.workflowDefinitionId ||
    !vercelQueueRouteMatches(resources, facts) ||
    !facts.workflowRunId ||
    !facts.messageId ||
    !Number.isSafeInteger(facts.deliveryCount) ||
    facts.deliveryCount < 1 ||
    !facts.envelopeId ||
    facts.envelope.kind !== "queue-delivery-envelope" ||
    !facts.queueStepId ||
    !facts.operationId ||
    !facts.attemptId ||
    !Number.isSafeInteger(facts.carrierSequence) ||
    facts.carrierSequence < 1 ||
    (facts.candidateId === null) !== (facts.candidateSequence === null) ||
    (facts.candidateSequence !== null &&
      (!Number.isSafeInteger(facts.candidateSequence) || facts.candidateSequence < 1)) ||
    (facts.regenerationRequestAnchor !== null &&
      facts.regenerationRequestAnchor.kind !== "regeneration-request-anchor") ||
    (facts.fixedDeadline !== null && !Number.isSafeInteger(facts.fixedDeadline.epochMs)) ||
    (source.evidence.originalFixedDeadline === null && facts.fixedDeadline !== null) ||
    (source.evidence.originalFixedDeadline !== null &&
      (facts.fixedDeadline === null ||
        !sameInstant(source.evidence.originalFixedDeadline, facts.fixedDeadline)))
  )
    throw new TypeError("Vercel callback delivery does not match a positive configured handoff");

  const copy = Object.freeze({
    ...facts,
    envelope: frozenRef(facts.envelope),
    regenerationRequestAnchor:
      facts.regenerationRequestAnchor === null ? null : frozenRef(facts.regenerationRequestAnchor),
    fixedDeadline: facts.fixedDeadline === null ? null : frozenInstant(facts.fixedDeadline),
  });
  const delivery = Object.freeze(
    {},
  ) as unknown as import("./static-authority-types.ts").VercelNativeDelivery;

  vercelNativeDeliveryRecords.set(
    delivery,
    Object.freeze({
      execution: context,
      configuration: input.configuration,
      facts: copy,
      sourceProof: input.sourceProof,
    }),
  );
  return delivery;
}

function readVercelNativeDelivery(
  context: ActualExecutionContext,
  configuration: StaticProviderConfiguration,
  delivery: import("./static-authority-types.ts").VercelNativeDelivery,
): Readonly<import("./static-authority-types.ts").VercelNativeDeliveryRecord> | undefined {
  const record = vercelNativeDeliveryRecords.get(delivery);

  return record !== undefined &&
    record.execution === context &&
    record.configuration === configuration
    ? record
    : undefined;
}

function isNativePromiseOriginal(value: unknown): value is Promise<unknown> {
  try {
    return (
      typeof value === "object" &&
      value !== null &&
      typeof (value as Promise<unknown>).then === "function"
    );
  } catch {
    return false;
  }
}

function callbackWindowSendProofIsExact(
  context: ActualExecutionContext,
  configuration: StaticProviderConfiguration,
  delivery: import("./static-authority-types.ts").VercelNativeDelivery,
  proof: ProviderHandoffProof,
): boolean {
  const evidence = readVercelSuccessorEvidence(context, configuration, delivery, proof);

  return evidence !== undefined;
}

function registerVercelCallbackWindow(
  context: ActualExecutionContext,
  configuration: StaticProviderConfiguration,
  delivery: import("./static-authority-types.ts").VercelNativeDelivery,
  input: VercelCallbackWindowRegistrationInput,
): import("./static-authority-types.ts").VercelCallbackWindow {
  if (
    !readVercelNativeDelivery(context, configuration, delivery) ||
    !isNativePromiseOriginal(input.originalCoreCallback) ||
    !Array.isArray(input.checkpointOriginals) ||
    Object.keys(input.checkpointOriginals).length !== input.checkpointOriginals.length ||
    !input.checkpointOriginals.every(isNativePromiseOriginal) ||
    !Array.isArray(input.successorSendOriginals) ||
    Object.keys(input.successorSendOriginals).length !== input.successorSendOriginals.length ||
    !input.successorSendOriginals.every(
      (item: VercelCallbackSuccessorOriginal) =>
        isRecord(item) &&
        isNativePromiseOriginal(item.original) &&
        callbackWindowSendProofIsExact(context, configuration, delivery, item.proof),
    )
  )
    throw new TypeError(
      "Vercel callback window must retain the actual callback, checkpoints, and positive native sends",
    );

  const originals: Promise<unknown>[] = [
    input.originalCoreCallback,
    ...input.checkpointOriginals,
    ...input.successorSendOriginals.map((item) => item.original),
  ];

  if (new Set(originals).size !== originals.length)
    throw new TypeError("Vercel callback work must retain distinct original promises");

  const window = Object.freeze(
    {},
  ) as unknown as import("./static-authority-types.ts").VercelCallbackWindow;

  vercelCallbackWindowRecords.set(
    window,
    Object.freeze({
      context,
      configuration,
      delivery,
      originalCoreCallback: input.originalCoreCallback,
      checkpointOriginals: Object.freeze([...input.checkpointOriginals]),
      successorSendOriginals: Object.freeze(
        input.successorSendOriginals.map((item) => Object.freeze({ ...item })),
      ),
    }),
  );
  return window;
}

function issueVercelCallbackCompletion(
  window: import("./static-authority-types.ts").VercelCallbackWindow,
): Promise<import("./static-authority-types.ts").VercelCallbackCompletion | null> {
  const existing = vercelCallbackWindowCompletions.get(window);

  if (existing) return vercelCallbackCompletionJoins.get(window) ?? (async () => existing)();
  const priorJoin = vercelCallbackCompletionJoins.get(window);

  if (priorJoin) return priorJoin;
  const record = vercelCallbackWindowRecords.get(window);

  if (!record) return (async () => null)();
  const originals = [
    record.originalCoreCallback,
    ...record.checkpointOriginals,
    ...record.successorSendOriginals.map((item) => item.original),
  ];
  const join = (async () => {
    const settled = await Promise.allSettled(originals);

    if (settled.length !== originals.length || settled.some((item) => item.status !== "fulfilled"))
      return null;

    const successorEvidence: import("./static-authority-types.ts").VercelHandoffEvidence[] = [];

    for (const send of record.successorSendOriginals) {
      const evidence = readVercelSuccessorEvidence(
        record.context,
        record.configuration,
        record.delivery,
        send.proof,
      );

      if (!evidence) return null;
      successorEvidence.push(evidence);
    }

    const delivery = readVercelNativeDelivery(
      record.context,
      record.configuration,
      record.delivery,
    );

    if (!delivery) return null;
    const completion = Object.freeze(
      {},
    ) as unknown as import("./static-authority-types.ts").VercelCallbackCompletion;
    const evidence: import("./static-authority-types.ts").VercelCallbackCompletionEvidence =
      Object.freeze({
        facts: delivery.facts,
        checkpointCount: record.checkpointOriginals.length,
        successorEvidence: Object.freeze(successorEvidence),
      });

    vercelCallbackCompletionRecords.set(
      completion,
      Object.freeze({
        context: record.context,
        configuration: record.configuration,
        delivery: record.delivery,
        window,
        evidence,
      }),
    );
    vercelCallbackWindowCompletions.set(window, completion);
    return completion;
  })();

  vercelCallbackCompletionJoins.set(window, join);
  return join;
}

function readVercelCallbackCompletion(
  context: ActualExecutionContext,
  configuration: StaticProviderConfiguration,
  delivery: import("./static-authority-types.ts").VercelNativeDelivery,
  completion: import("./static-authority-types.ts").VercelCallbackCompletion,
): Readonly<import("./static-authority-types.ts").VercelCallbackCompletionEvidence> | undefined {
  const record = vercelCallbackCompletionRecords.get(completion);
  const native = readVercelNativeDelivery(context, configuration, delivery);

  if (
    !record ||
    !native ||
    record.context !== context ||
    record.configuration !== configuration ||
    record.delivery !== delivery ||
    vercelCallbackWindowCompletions.get(record.window) !== completion
  )
    return undefined;

  return record.evidence;
}
function bindPreparedDispatchIdentity(
  dispatch: PreparedAuthorityDispatch,
  dispatchId: string,
): void {
  if (
    (typeof dispatch !== "object" && typeof dispatch !== "function") ||
    dispatch === null ||
    dispatchId.length === 0
  )
    throw new TypeError("Prepared dispatch identity is invalid");

  const existing = preparedDispatchIds.get(dispatch);

  if (existing !== undefined && existing !== dispatchId)
    throw new TypeError("Prepared dispatch identity cannot be rebound");

  if (existing === undefined) preparedDispatchIds.set(dispatch, dispatchId);
}

function sameDispatchFacts(
  left: PreparedAuthorityDispatchFacts,
  right: PreparedAuthorityDispatchFacts,
): boolean {
  return (
    left.dispatch === right.dispatch &&
    left.action === right.action &&
    left.commitAttemptId === right.commitAttemptId &&
    left.transitionId === right.transitionId &&
    left.plan === right.plan &&
    left.exactPlanDigest === right.exactPlanDigest &&
    left.markerVersion === right.markerVersion &&
    ((left.executionDeadline === null && right.executionDeadline === null) ||
      (left.executionDeadline !== null &&
        right.executionDeadline !== null &&
        sameInstant(left.executionDeadline, right.executionDeadline))) &&
    ((left.regenerationRequestAnchor === null && right.regenerationRequestAnchor === null) ||
      (left.regenerationRequestAnchor !== null &&
        right.regenerationRequestAnchor !== null &&
        sameRef(left.regenerationRequestAnchor, right.regenerationRequestAnchor)))
  );
}

function classifyAuthorityDispatch(
  action: "apply" | "exclude",
  plan: AuthorityCommitPlan,
): AuthorityDispatchPurpose {
  if (action === "exclude") return "durable-resolution";
  if (plan.kind === "admission") return "new-work";

  switch (plan.plan.kind) {
    case "close-candidate-initialization":
    case "close-selected-pre-candidate":
    case "terminalize-selected-pending":
    case "fence-selected-no-publication":
    case "create-admission-candidate":
    case "link-admission-preparation":
    case "expire-unaccepted-candidate":
    case "retire-admission-candidate":
    case "retire-admission-candidate-wake":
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
      return "durable-resolution";
    case "external-step-state":
      return plan.plan.nextState === "observed" ||
        plan.plan.nextState === "unknown" ||
        plan.plan.nextState === "excluded"
        ? "durable-resolution"
        : "new-work";
    case "advance-admission-candidate":
      return plan.plan.mutation.phase === "send-confirmed" ||
        plan.plan.mutation.phase === "send-unknown" ||
        plan.plan.mutation.phase === "delivery-confirmed" ||
        plan.plan.mutation.phase === "alarm-confirmed"
        ? "durable-resolution"
        : "new-work";
    case "takeover":
    case "admit-recovery":
    case "begin-generation":
    case "schedule-publication-retry":
    case "prepare-external-step":
    case "publish-generation":
    case "wake-membership":
      return "new-work";
    default:
      return "new-work";
  }
}

function checkPreparedDispatchAtCallsite(
  context: ActualExecutionContext,
  facts: PreparedAuthorityDispatchFacts,
  now: ClockObservation,
): AuthorityDispatchGateResult {
  const preparedDispatchId = preparedDispatchIds.get(facts.dispatch);

  if (
    preparedDispatchId === undefined ||
    facts.commitAttemptId !== facts.plan.commitAttemptId ||
    facts.transitionId !== facts.plan.transitionId ||
    !Number.isSafeInteger(facts.markerVersion) ||
    facts.markerVersion < 1 ||
    now.clockId !== "trusted-local-policy-clock" ||
    !Number.isSafeInteger(now.observedAt)
  )
    throw new TypeError("Prepared dispatch facts do not match an issued command");

  const observedAt: PolicyInstant = {
    epochMs: now.observedAt,
    observationId: "authority-dispatch-clock/" + String(now.observedAt),
  };
  const purpose = classifyAuthorityDispatch(facts.action, facts.plan);
  const deadline = facts.executionDeadline;

  if (purpose === "new-work" && deadline !== null && timeIsExpired(observedAt, deadline))
    return { kind: "expired", observedAt, deadline };

  const gate = Object.freeze({}) as unknown as AuthorityDispatchGate;
  const record: AuthorityDispatchGateRecord = Object.freeze({
    context,
    preparedDispatchId,
    action: facts.action,
    commitAttemptId: facts.commitAttemptId,
    exactPlanDigest: facts.exactPlanDigest,
    observedAt,
    deadline,
    regenerationRequestAnchor: facts.regenerationRequestAnchor,
    purpose,
  });

  authorityDispatchGateRecords.set(gate, record);
  authorityDispatchGateFacts.set(gate, Object.freeze({ ...facts }));
  return { kind: "allowed", gate };
}

function validatePreparedDispatchGate(
  context: ActualExecutionContext,
  facts: PreparedAuthorityDispatchFacts,
  gate: AuthorityDispatchGate,
): boolean {
  const record = authorityDispatchGateRecords.get(gate);
  const issuedFacts = authorityDispatchGateFacts.get(gate);
  const preparedDispatchId = preparedDispatchIds.get(facts.dispatch);

  if (!record || !issuedFacts || preparedDispatchId === undefined) return false;
  const sameDeadline =
    record.deadline === null
      ? facts.executionDeadline === null
      : facts.executionDeadline !== null && sameInstant(record.deadline, facts.executionDeadline);
  const sameAnchor =
    record.regenerationRequestAnchor === null
      ? facts.regenerationRequestAnchor === null
      : facts.regenerationRequestAnchor !== null &&
        sameRef(record.regenerationRequestAnchor, facts.regenerationRequestAnchor);

  return (
    record.context === context &&
    record.preparedDispatchId === preparedDispatchId &&
    sameDispatchFacts(issuedFacts, facts) &&
    record.action === facts.action &&
    record.commitAttemptId === facts.commitAttemptId &&
    record.exactPlanDigest === facts.exactPlanDigest &&
    sameDeadline &&
    sameAnchor
  );
}

function utf8Length(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function lengthPrefixed(values: readonly string[]): string {
  return values.map((value) => utf8Length(value) + ":" + value).join("");
}

function stableId(namespace: string, values: readonly string[]): string {
  return namespace + "/" + lengthPrefixed(values);
}

/** Derive an address only; callers still verify the selected row and compatibility bytes. */
function deriveSelectedPendingKey(
  address: import("./static-authority-types.ts").SelectedPendingAddress,
): string {
  const row = address.selectedRow;

  if (
    !address.scopeKey ||
    !address.revision ||
    !address.compatibilityDigest ||
    row.kind !== "static-selected-row" ||
    !row.objectKey ||
    !row.digest ||
    !Number.isSafeInteger(row.byteLength) ||
    row.byteLength < 0
  )
    throw new TypeError("Selected pending address is incomplete");

  return stableId("static-authority/selected-pending/v1", [
    address.scopeKey,
    address.revision,
    row.kind,
    row.objectKey,
    row.digest,
    String(row.byteLength),
    address.compatibilityDigest,
  ]);
}

/** Derive the private proposal identity without a timestamp or a locally chosen sequence. */
function deriveSelectedProposalId(basis: CandidateIdentityBasis): string {
  if (
    basis.key.scopeKey !== basis.scopeKey ||
    basis.key.revision !== basis.publicationRevision ||
    !basis.scopeKey ||
    !basis.publicationRevision ||
    !basis.key.keyDigest ||
    !Number.isSafeInteger(basis.candidateSequence) ||
    basis.candidateSequence < 1
  )
    throw new TypeError("Selected proposal basis is invalid");

  return stableId("static-authority/selected-proposal/v1", [
    basis.scopeKey,
    basis.publicationRevision,
    basis.key.keyDigest,
    String(basis.candidateSequence),
  ]);
}

function deriveSelectedProposalObjectKey(basis: CandidateIdentityBasis): ProviderObjectKey {
  return stableId("hesperia/selected-election-proposal/v1", [deriveSelectedProposalId(basis)]);
}

function deriveAuthorityCommitAttemptId(
  scopeKey: ScopeKey,
  logicalTransitionId: TransitionId,
  physicalAttemptSequence = 1,
): CommitAttemptId {
  if (
    !scopeKey ||
    !logicalTransitionId ||
    !Number.isSafeInteger(physicalAttemptSequence) ||
    physicalAttemptSequence < 1
  )
    throw new TypeError("Authority commit-attempt identity is incomplete");

  return stableId("static-authority/commit-attempt/v1", [
    scopeKey,
    logicalTransitionId,
    String(physicalAttemptSequence),
  ]);
}

function deriveStaticRevisionPolicyTransitionId(
  scopeKey: ScopeKey,
  revision: string,
): TransitionId {
  if (!scopeKey || !revision) throw new TypeError("Static revision policy identity is incomplete");
  return stableId("static-authority/static-revision-policy/v1", [scopeKey, revision]);
}

// A caller may confirm the Core first slot but cannot choose another physical attempt.
function resolveFirstAuthorityCommitAttemptId(
  scopeKey: ScopeKey,
  transitionId: TransitionId,
  supplied: CommitAttemptId | undefined,
): CommitAttemptId | null {
  const first = deriveAuthorityCommitAttemptId(scopeKey, transitionId, 1);

  return supplied === undefined || supplied === first ? first : null;
}

function deriveAdmissionKeyEpoch(key: KeyAddress, logicalTransitionId: TransitionId): KeyEpoch {
  if (
    !key.scopeKey ||
    !key.revision ||
    !key.keyDigest ||
    key.keyBytes.kind !== "idempotency-key" ||
    !key.keyBytes.digest ||
    !logicalTransitionId
  )
    throw new TypeError("Admission key epoch identity is incomplete");

  return stableId("static-authority/key-epoch/v1", [
    key.scopeKey,
    key.revision,
    key.keyDigest,
    key.keyBytes.digest,
    logicalTransitionId,
  ]);
}

function validateAdmissionKeyAssociation(
  plan: AdmissionCommitPlan,
  row: KeyAssociationRow,
): boolean {
  return (
    sameKeyAddress(row.key, plan.key) &&
    row.keyEpoch === plan.nextKeyEpoch &&
    row.operationId === plan.operationId &&
    row.canonicalIntentDigest === plan.canonicalIntent.digest
  );
}

function validateCommitExclusionReceipt(
  verifiedPlan: AuthorityCommitPlan,
  planRef: AuthorityCommitPlanRef,
  exactPlanDigest: ReadDigest,
  receipt: CommitExclusionReceipt,
  observedCurrentScopeFence?: number,
): boolean {
  const keyExpiry = verifiedPlan.kind === "admission" ? verifiedPlan.exclusion.keyExpiry : null;
  const observedPurgeFenceMatches =
    observedCurrentScopeFence === undefined ||
    (verifiedPlan.kind === "transition" &&
      verifiedPlan.plan.kind === "prepare-external-step" &&
      verifiedPlan.plan.address.action === "cdn-purge" &&
      verifiedPlan.plan.address.phase === "initial" &&
      verifiedPlan.transitionId ===
        deriveExternalStepPreparationIdentity({
          scopeKey: verifiedPlan.scopeKey,
          stepId: verifiedPlan.plan.stepId,
        }).transitionId &&
      verifiedPlan.plan.transitionId === verifiedPlan.transitionId &&
      verifiedPlan.plan.commitAttemptId ===
        deriveExternalStepPreparationIdentity({
          scopeKey: verifiedPlan.scopeKey,
          stepId: verifiedPlan.plan.stepId,
        }).commitAttemptId &&
      receipt.operationId === null &&
      Number.isSafeInteger(observedCurrentScopeFence) &&
      Number.isSafeInteger(verifiedPlan.plan.expectedFence) &&
      Number.isSafeInteger(receipt.resultingFence) &&
      verifiedPlan.plan.expectedFence <= receipt.resultingFence &&
      receipt.resultingFence <= observedCurrentScopeFence);

  return (
    observedPurgeFenceMatches &&
    receipt.status === "excluded" &&
    receipt.reason === "conditional-resolution" &&
    receipt.transitionId === verifiedPlan.transitionId &&
    receipt.commitAttemptId === verifiedPlan.commitAttemptId &&
    sameRef(receipt.plan, planRef) &&
    receipt.exactPlanDigest === exactPlanDigest &&
    receipt.resultingKeyEpoch === (keyExpiry?.nextKeyEpoch ?? null)
  );
}

function sameRef(
  left: SealedPayloadRef<PayloadKind>,
  right: SealedPayloadRef<PayloadKind>,
): boolean {
  return (
    left.kind === right.kind &&
    left.objectKey === right.objectKey &&
    left.digest === right.digest &&
    left.byteLength === right.byteLength
  );
}

function sameInstant(left: PolicyInstant, right: PolicyInstant): boolean {
  return left.epochMs === right.epochMs && left.observationId === right.observationId;
}

function addDuration(anchor: PolicyInstant, durationMs: number): PolicyInstant {
  if (
    !Number.isSafeInteger(durationMs) ||
    durationMs < 0 ||
    !Number.isSafeInteger(anchor.epochMs + durationMs)
  )
    throw new RangeError("Policy deadline exceeds the supported time range");

  return { epochMs: anchor.epochMs + durationMs, observationId: anchor.observationId };
}

function timeIsExpired(now: PolicyInstant, deadline: PolicyInstant): boolean {
  return now.epochMs >= deadline.epochMs;
}

function sameGenerationStart(left: GenerationStart, right: GenerationStart): boolean {
  return (
    left.scopeKey === right.scopeKey &&
    left.publicationRevision === right.publicationRevision &&
    left.generationId === right.generationId &&
    left.generationOrdinal === right.generationOrdinal &&
    left.passId === right.passId &&
    left.attemptId === right.attemptId &&
    left.variantId === right.variantId &&
    left.variantVersion === right.variantVersion &&
    left.scopeFenceAtStart === right.scopeFenceAtStart &&
    left.pageId === right.pageId &&
    left.routeId === right.routeId &&
    left.routeNodeId === right.routeNodeId &&
    left.routeTreeIdentity === right.routeTreeIdentity &&
    left.buildIdentity === right.buildIdentity &&
    sameInstant(left.startedAt, right.startedAt) &&
    left.routeAncestorIds.length === right.routeAncestorIds.length &&
    left.routeAncestorIds.every((value, index) => value === right.routeAncestorIds[index])
  );
}

function sameFreshness(
  left: import("./static-authority-types.ts").FreshnessChoice,
  right: import("./static-authority-types.ts").FreshnessChoice,
): boolean {
  return (
    left.mode === right.mode &&
    (left.mode === "revoke" ||
      (right.mode === "retain-old" && left.finiteStaleWindowMs === right.finiteStaleWindowMs))
  );
}

function sameAgePolicy(left: ResolvedAgeStalePolicy, right: ResolvedAgeStalePolicy): boolean {
  return (
    left.mode === right.mode &&
    (left.mode === "disabled" ||
      (right.mode === "finite" &&
        left.intervalMs === right.intervalMs &&
        left.source === right.source))
  );
}

function deriveCandidateInitializationKey(basis: CandidateIdentityBasis): string {
  if (
    basis.key.scopeKey !== basis.scopeKey ||
    basis.key.revision !== basis.publicationRevision ||
    basis.candidateSequence < 1
  )
    throw new TypeError("Candidate initialization basis is inconsistent");

  return (
    "hesperia/candidate-initialization/" +
    lengthPrefixed([
      basis.scopeKey,
      basis.publicationRevision,
      basis.key.keyDigest,
      String(basis.candidateSequence),
    ])
  );
}

function deriveInitializationClosureIdentity(
  basis: CandidateIdentityBasis,
  resolutionSequence: number,
): InitializationClosureIdentity {
  if (!Number.isSafeInteger(resolutionSequence) || resolutionSequence < 1)
    throw new RangeError("Initialization closure sequence must be positive");

  const base = [
    basis.scopeKey,
    basis.publicationRevision,
    basis.key.keyDigest,
    String(basis.candidateSequence),
  ];

  return {
    transitionId: stableId("candidate-initialization-closure", base),
    commitAttemptId: stableId("candidate-initialization-closure-attempt", [
      ...base,
      String(resolutionSequence),
    ]),
  };
}

function candidateIdForBasis(basis: CandidateIdentityBasis): string {
  return stableId("candidate", [
    basis.scopeKey,
    basis.publicationRevision,
    basis.key.keyDigest,
    String(basis.candidateSequence),
  ]);
}

function deriveCandidateCreateAttemptIdentity(
  basis: CandidateIdentityBasis,
  physicalSequence: number,
): CandidateCreateAttemptIdentity {
  if (!Number.isSafeInteger(physicalSequence) || physicalSequence < 1)
    throw new RangeError("Candidate create physical sequence must be positive");

  const candidateId = candidateIdForBasis(basis);
  const transitionId = stableId("candidate-create-transition", [
    basis.scopeKey,
    basis.publicationRevision,
    candidateId,
  ]);

  return {
    physicalSequence,
    transitionId,
    commitAttemptId: stableId("candidate-create-commit", [
      basis.scopeKey,
      basis.publicationRevision,
      candidateId,
      String(physicalSequence),
    ]),
  };
}

function deriveAdmissionAttemptIdentity(
  basis: AdmissionAttemptIdentityBasis,
): AdmissionAttemptIdentity {
  if (!Number.isSafeInteger(basis.admissionAttemptSequence) || basis.admissionAttemptSequence < 1)
    throw new RangeError("Admission attempt sequence must be positive");

  const parts = [
    basis.scopeKey,
    basis.publicationRevision,
    basis.candidateId,
    String(basis.candidateSequence),
    String(basis.admissionAttemptSequence),
  ];
  const transitionId = stableId("admission-transition", parts);

  return {
    admissionTransitionId: transitionId,
    admissionCommitAttemptId: stableId("admission-commit", parts),
  };
}

function deriveAdmissionRetryCommitAttemptId(basis: AdmissionRetryIdentityBasis): CommitAttemptId {
  if (!Number.isSafeInteger(basis.mutationSequence) || basis.mutationSequence < 1)
    throw new RangeError("Admission retry history sequence must be positive");

  return stableId("admission-retry-commit", [
    basis.scopeKey,
    basis.publicationRevision,
    basis.candidateId,
    basis.logicalTransitionId,
    String(basis.expectedCandidateVersion),
    String(basis.mutationSequence),
  ]);
}

function deriveCandidateIdentity(basis: CandidateIdentityBasis): CandidateIdentity {
  if (
    basis.key.scopeKey !== basis.scopeKey ||
    basis.key.revision !== basis.publicationRevision ||
    !Number.isSafeInteger(basis.candidateSequence) ||
    basis.candidateSequence < 1
  )
    throw new TypeError("Candidate identity basis is inconsistent");

  const candidateId = candidateIdForBasis(basis);
  const operationId = stableId("operation", [candidateId]);
  const initialAttemptId = stableId("initial-attempt", [operationId]);
  const create = deriveCandidateCreateAttemptIdentity(basis, 1);
  const admission = deriveAdmissionAttemptIdentity({
    scopeKey: basis.scopeKey,
    publicationRevision: basis.publicationRevision,
    candidateId,
    candidateSequence: basis.candidateSequence,
    admissionAttemptSequence: 1,
  });

  return {
    candidateId,
    operationId,
    initialAttemptId,
    candidateSequence: basis.candidateSequence,
    candidateCreateTransitionId: create.transitionId,
    candidateCreateCommitAttemptId: create.commitAttemptId,
    admissionAttemptSequence: 1,
    admissionTransitionId: admission.admissionTransitionId,
    admissionCommitAttemptId: admission.admissionCommitAttemptId,
    candidateEnvelopeId: stableId("candidate-envelope", [candidateId]),
  };
}

function deriveCandidateMutationIdentity(
  basis: CandidateMutationIdentityBasis,
): CandidateMutationIdentity {
  if (!Number.isSafeInteger(basis.mutationSequence) || basis.mutationSequence < 1)
    throw new RangeError("Candidate mutation sequence must be positive");

  const transitionId = stableId("candidate-mutation-transition", [
    basis.scopeKey,
    basis.publicationRevision,
    basis.candidateId,
    String(basis.mutationSequence),
  ]);

  return {
    transitionId,
    commitAttemptId: stableId("candidate-mutation-commit", [
      basis.scopeKey,
      basis.publicationRevision,
      basis.candidateId,
      String(basis.expectedCandidateVersion),
      String(basis.mutationSequence),
    ]),
    mutationSequence: basis.mutationSequence,
  };
}

function deriveExternalStepPreparationIdentity(
  basis: ExternalStepPreparationIdentityBasis,
): ExternalStepPreparationIdentity {
  const transitionId = stableId("external-step-preparation-transition", [
    basis.scopeKey,
    basis.stepId,
  ]);

  return {
    transitionId,
    commitAttemptId: stableId("external-step-preparation-commit", [basis.scopeKey, basis.stepId]),
  };
}

function createRegenerationRequestAnchor(input: {
  readonly operationId: string;
  readonly acceptedRequestAt: PolicyInstant;
  readonly resolvedBudget: ResolvedGenerationBudget;
  readonly publicationRetryBudget: ResolvedPublicationRetryBudget;
}): RegenerationRequestAnchor {
  if (
    !input.operationId ||
    !Number.isSafeInteger(input.resolvedBudget.durationMs) ||
    input.resolvedBudget.durationMs < 1 ||
    !Number.isSafeInteger(input.publicationRetryBudget.additionalAttempts) ||
    input.publicationRetryBudget.additionalAttempts < 0
  )
    throw new TypeError("Regeneration anchor inputs are invalid");

  return {
    operationId: input.operationId,
    acceptedRequestAt: input.acceptedRequestAt,
    resolvedBudget: input.resolvedBudget,
    publicationRetryBudget: input.publicationRetryBudget,
    fixedDeadline: addDuration(input.acceptedRequestAt, input.resolvedBudget.durationMs),
  };
}

function createCandidateInitializationRecord(
  input: CandidateInitializationBuildInput,
): CandidateInitializationBuildResult {
  if (
    input.basis.key.scopeKey !== input.basis.scopeKey ||
    input.basis.key.revision !== input.basis.publicationRevision
  )
    return { kind: "mismatch", reason: "basis" };

  const identity = deriveCandidateIdentity(input.basis);
  const intent = input.canonicalIntent;

  if (
    intent.operationKind === "regenerate" &&
    "kind" in intent.regenerationTarget &&
    intent.regenerationTarget.kind === "selected-regeneration"
  )
    return { kind: "mismatch", reason: "intent" };

  if (
    intent.publicationRevision !== input.basis.publicationRevision ||
    !sameRef(intent.idempotencyKey, input.basis.key.keyBytes) ||
    !sameRef(intent.selectorManifest, input.selectorManifest)
  )
    return { kind: "mismatch", reason: "intent" };

  if (
    (intent.operationKind === "invalidate" && input.requestAnchor !== null) ||
    (intent.operationKind === "regenerate" &&
      (input.requestAnchor === null ||
        input.requestAnchor.operationId !== identity.operationId ||
        input.requestAnchor.resolvedBudget.durationMs !== intent.generationBudget.durationMs ||
        input.requestAnchor.publicationRetryBudget.additionalAttempts !==
          intent.publicationRetryBudget.additionalAttempts))
  )
    return { kind: "mismatch", reason: "anchor" };

  if (
    !Number.isSafeInteger(input.expectedFence) ||
    input.expectedFence < 1 ||
    !Number.isSafeInteger(input.revisionAuthorityVersion) ||
    input.revisionAuthorityVersion < 1
  )
    return { kind: "mismatch", reason: "basis" };

  const request =
    input.requestAnchor === null
      ? { kind: "invalidation" as const, anchor: null }
      : { kind: "regeneration" as const, anchor: input.requestAnchor };

  const record: CandidateInitializationRecord = {
    identity,
    basis: input.basis,
    canonicalIntent: input.canonicalIntentRef,
    selectorManifest: input.selectorManifest,
    replacement: input.replacement,
    priorInitializationClosure: input.priorInitializationClosure,
    expectedFence: input.expectedFence,
    revisionAuthorityVersion: input.revisionAuthorityVersion,
    request,
  };

  return {
    kind: "complete",
    identity,
    record,
    objectKey: deriveCandidateInitializationKey(input.basis),
  };
}

function bindCandidateCarrierRequestBudget(
  input: CandidateCarrierRequestBudgetInput,
): CandidateCarrierRequestBudgetResult {
  const candidate = input.candidate;
  const envelope = input.candidateEnvelope;
  const intent = input.canonicalIntent;

  if (
    candidate.candidateId !== envelope.content.candidateId ||
    candidate.operationId !== envelope.content.operationId ||
    candidate.initialAttemptId !== envelope.content.initialAttemptId ||
    candidate.candidateSequence !== envelope.content.candidateSequence ||
    !sameRef(candidate.envelope, envelope.ref) ||
    !sameRef(candidate.canonicalIntent, intent.ref) ||
    !sameRef(candidate.canonicalIntent, envelope.content.canonicalIntent) ||
    !sameRef(candidate.key.keyBytes, intent.content.idempotencyKey) ||
    candidate.key.keyDigest !== intent.content.idempotencyKey.digest
  )
    return { kind: "mismatch", reason: "candidate" };

  if (intent.content.operationKind === "invalidate") {
    if (
      input.requestAnchor !== null ||
      candidate.regenerationRequestAnchor !== null ||
      envelope.content.regenerationRequestAnchor !== null
    )
      return { kind: "mismatch", reason: "request-anchor" };

    return {
      kind: "bound",
      budget: { kind: "invalidation", requestAnchor: null, fixedDeadline: null },
    };
  }

  const anchor = input.requestAnchor?.content;
  const target = intent.content.regenerationTarget;

  if ("kind" in target && target.kind === "selected-regeneration")
    return { kind: "mismatch", reason: "candidate" };

  if (
    !input.requestAnchor ||
    !anchor ||
    !candidate.regenerationRequestAnchor ||
    !envelope.content.regenerationRequestAnchor ||
    !sameRef(candidate.regenerationRequestAnchor, input.requestAnchor.ref) ||
    !sameRef(envelope.content.regenerationRequestAnchor, input.requestAnchor.ref) ||
    anchor.operationId !== candidate.operationId ||
    anchor.operationId !== envelope.content.operationId ||
    anchor.resolvedBudget.durationMs !== intent.content.generationBudget.durationMs ||
    anchor.publicationRetryBudget.additionalAttempts !==
      intent.content.publicationRetryBudget.additionalAttempts ||
    !target ||
    !target.variantId ||
    target.variantId.length === 0 ||
    target.pageId.length === 0 ||
    target.routeId.length === 0
  )
    return { kind: "mismatch", reason: "request-anchor" };

  const expectedDeadline = addDuration(anchor.acceptedRequestAt, anchor.resolvedBudget.durationMs);

  if (!sameInstant(expectedDeadline, anchor.fixedDeadline))
    return { kind: "mismatch", reason: "deadline" };

  return {
    kind: "bound",
    budget: {
      kind: "regeneration",
      requestAnchor: input.requestAnchor.ref,
      fixedDeadline: anchor.fixedDeadline,
    },
  };
}

function deriveCandidateCarrierStepDraft(
  scopeKey: ScopeKey,
  candidate: AdmissionCandidateRow,
  attemptKind: AttemptKind,
  carrierSequence: number,
  requestBudget: CandidateCarrierRequestBudget,
  currentScopeFence: number,
): CandidateCarrierStepDraft {
  if (
    !scopeKey ||
    scopeKey !== candidate.key.scopeKey ||
    !Number.isSafeInteger(currentScopeFence) ||
    currentScopeFence < candidate.fence ||
    !Number.isSafeInteger(carrierSequence) ||
    carrierSequence !== candidate.queueSendSequence + 1
  )
    throw new TypeError("Candidate carrier draft is not the next exact step");

  if (
    (requestBudget.kind === "invalidation" &&
      (requestBudget.requestAnchor !== null ||
        requestBudget.fixedDeadline !== null ||
        candidate.regenerationRequestAnchor !== null)) ||
    (requestBudget.kind === "regeneration" &&
      (!requestBudget.requestAnchor ||
        !requestBudget.fixedDeadline ||
        !candidate.regenerationRequestAnchor ||
        !sameRef(requestBudget.requestAnchor, candidate.regenerationRequestAnchor)))
  )
    throw new TypeError("Candidate carrier budget does not match its initialized request");

  const slot = "candidate-carrier-" + carrierSequence;
  const address: ExternalStepAddress = {
    operationId: candidate.operationId,
    attemptId: attemptKind === "initial" ? candidate.initialAttemptId : candidate.initialAttemptId,
    phase: attemptKind,
    action: "queue-send",
    slot,
  };
  const stepId = stableId("external-step", [
    scopeKey,
    address.operationId,
    address.attemptId,
    address.phase,
    address.action,
    address.slot,
  ]);
  const deliveryEnvelope = {
    deliveryEnvelopeId: stableId("delivery-envelope", [stepId]),
    stepId,
    carrierSequence,
    job: { kind: "candidate" as const, candidate: candidate.envelope },
  };

  return {
    candidate: {
      initialization: candidate.initialization,
      expectedInitializationClosureVersion: null,
      candidateId: candidate.candidateId,
      candidateSequence: candidate.candidateSequence,
      candidateEnvelope: candidate.envelope,
      expectedCandidateVersion: candidate.rowVersion,
      expectedLastMutation: candidate.lastMutation,
      carrierSequence,
      requestBudget,
    },
    stepId,
    address,
    deliveryEnvelope,
    expectedFence: currentScopeFence,
    requestBudget,
  };
}

function deriveCandidateCarrierRequest(
  draft: CandidateCarrierStepDraft,
  envelope: import("./static-authority-types.ts").QueueDeliveryEnvelopeRef,
): ProviderActionRequest {
  if (
    draft.deliveryEnvelope.stepId !== draft.stepId ||
    draft.deliveryEnvelope.deliveryEnvelopeId.length === 0 ||
    draft.deliveryEnvelope.carrierSequence !== draft.candidate.carrierSequence ||
    draft.deliveryEnvelope.job.kind !== "candidate" ||
    !sameRef(draft.deliveryEnvelope.job.candidate, draft.candidate.candidateEnvelope) ||
    !envelope.objectKey ||
    envelope.kind !== "queue-delivery-envelope"
  )
    throw new TypeError("Queue request does not match its persisted candidate envelope");

  const deadline = draft.requestBudget.fixedDeadline;

  return {
    kind: "queue-send",
    stepId: draft.stepId,
    delivery: envelope,
    carrierSequence: draft.candidate.carrierSequence,
    regenerationRequestAnchor: draft.requestBudget.requestAnchor,
    fixedDeadline: deadline,
    requiredDurableUntil: deadline,
  };
}

function makeInitialAcceptedClockBinding(input: {
  readonly operationId: string;
  readonly attemptId: string;
  readonly acceptedAt: PolicyInstant;
  readonly clockObservation: ClockObservation;
  readonly lifecycleBudgets: ResolvedInvalidationBudgets;
  readonly intent: import("./static-authority-types.ts").CanonicalIntent;
  readonly anchor: RegenerationRequestAnchor | null;
}): AcceptedClockBinding | null {
  if (
    !input.operationId ||
    !input.attemptId ||
    input.clockObservation.clockId !== "trusted-local-policy-clock" ||
    input.clockObservation.observedAt !== input.acceptedAt.epochMs
  )
    return null;

  const budgets = input.lifecycleBudgets;

  if (
    !Number.isSafeInteger(budgets.initialDeadlineMs) ||
    budgets.initialDeadlineMs < 1 ||
    !Number.isSafeInteger(budgets.recoveryAttemptMs) ||
    budgets.recoveryAttemptMs < 1 ||
    !Number.isSafeInteger(budgets.recoveryAdmissionRetentionMs) ||
    budgets.recoveryAdmissionRetentionMs < 1 ||
    !Number.isSafeInteger(budgets.latestLookupGraceMs) ||
    budgets.latestLookupGraceMs < 0
  )
    return null;

  let fixedDeadline: PolicyInstant;
  let resolvedBudgetMs: number;

  if (input.intent.operationKind === "invalidate") {
    if (
      input.anchor !== null ||
      input.intent.invalidationBudgets.initialDeadlineMs !== budgets.initialDeadlineMs ||
      input.intent.invalidationBudgets.recoveryAttemptMs !== budgets.recoveryAttemptMs ||
      input.intent.invalidationBudgets.recoveryAdmissionRetentionMs !==
        budgets.recoveryAdmissionRetentionMs ||
      input.intent.invalidationBudgets.latestLookupGraceMs !== budgets.latestLookupGraceMs
    )
      return null;

    fixedDeadline = addDuration(input.acceptedAt, budgets.initialDeadlineMs);
    resolvedBudgetMs = budgets.initialDeadlineMs;
  } else {
    if (
      !input.anchor ||
      input.anchor.operationId !== input.operationId ||
      input.anchor.resolvedBudget.durationMs !== input.intent.generationBudget.durationMs ||
      input.anchor.publicationRetryBudget.additionalAttempts !==
        input.intent.publicationRetryBudget.additionalAttempts ||
      !sameInstant(
        input.anchor.fixedDeadline,
        addDuration(input.anchor.acceptedRequestAt, input.anchor.resolvedBudget.durationMs),
      )
    )
      return null;

    fixedDeadline = input.anchor.fixedDeadline;
    resolvedBudgetMs = input.anchor.resolvedBudget.durationMs;
  }

  return {
    operationId: input.operationId,
    attemptId: input.attemptId,
    acceptedAt: input.acceptedAt,
    fixedDeadline,
    initialRetentionEndsAt: addDuration(input.acceptedAt, budgets.recoveryAdmissionRetentionMs),
    recoveryAdmissionEndsAt: addDuration(input.acceptedAt, budgets.recoveryAdmissionRetentionMs),
    latestLookupGraceMs: budgets.latestLookupGraceMs,
    resolvedBudgetMs,
    invalidationBudgets: budgets,
    source: "initial-admission",
  };
}

function makeRecoveryAcceptedClockBinding(input: {
  readonly original: AcceptedClockBinding;
  readonly operationId: string;
  readonly attemptId: string;
  readonly acceptedAt: PolicyInstant;
}): AcceptedClockBinding | null {
  if (
    input.original.source !== "initial-admission" ||
    input.original.operationId !== input.operationId ||
    !Number.isSafeInteger(input.acceptedAt.epochMs) ||
    input.acceptedAt.observationId.length === 0 ||
    input.acceptedAt.epochMs >= input.original.recoveryAdmissionEndsAt.epochMs
  )
    return null;

  const budget = input.original.invalidationBudgets.recoveryAttemptMs;

  return {
    operationId: input.operationId,
    attemptId: input.attemptId,
    acceptedAt: input.acceptedAt,
    fixedDeadline: addDuration(input.acceptedAt, budget),
    initialRetentionEndsAt: input.original.initialRetentionEndsAt,
    recoveryAdmissionEndsAt: input.original.recoveryAdmissionEndsAt,
    latestLookupGraceMs: input.original.latestLookupGraceMs,
    resolvedBudgetMs: budget,
    invalidationBudgets: input.original.invalidationBudgets,
    source: "recovery-admission",
  };
}

function createCandidateExpiryEvidence(input: {
  readonly initialization: CandidateInitializationRef;
  readonly anchorRef: RegenerationRequestAnchorRef;
  readonly anchor: RegenerationRequestAnchor;
  readonly observedAt: PolicyInstant;
}): CandidateExpiryEvidence | null {
  if (
    !sameInstant(
      input.anchor.fixedDeadline,
      addDuration(input.anchor.acceptedRequestAt, input.anchor.resolvedBudget.durationMs),
    ) ||
    input.observedAt.epochMs < input.anchor.fixedDeadline.epochMs
  )
    return null;

  return {
    initialization: input.initialization,
    requestAnchor: input.anchorRef,
    operationId: input.anchor.operationId,
    fixedDeadline: input.anchor.fixedDeadline,
    observedAt: input.observedAt,
    outcome: "timed-out-before-admission",
  };
}

function transitionPlanIdentity(
  plan: AuthorityTransitionPlan,
  outerCommitAttemptId?: CommitAttemptId,
): {
  readonly transitionId: string;
  readonly commitAttemptId: CommitAttemptId | undefined;
} {
  if (plan.kind === "materialize-selector-range")
    return {
      transitionId: plan.plan.transitionId,
      commitAttemptId: plan.plan.commitAttemptId,
    };

  if (plan.kind === "finish-delivery")
    return {
      transitionId: plan.transitionId,
      commitAttemptId: outerCommitAttemptId,
    };

  return { transitionId: plan.transitionId, commitAttemptId: plan.commitAttemptId };
}

function authorityCommitConditions(plan: AuthorityCommitPlan): AuthorityCommitConditions {
  if (plan.kind === "admission") {
    return {
      domain: "hesperia-static-authority-conditions",
      version: 1,
      kind: "admission",
      scopeKey: plan.scopeKey,
      commitAttemptId: plan.commitAttemptId,
      transitionId: plan.transitionId,
      plan: plan.plan,
      exclusion: plan.exclusion,
      doAlarmEffect: plan.doAlarmEffect,
    };
  }

  return {
    domain: "hesperia-static-authority-conditions",
    version: 1,
    kind: "transition",
    scopeKey: plan.scopeKey,
    commitAttemptId: plan.commitAttemptId,
    transitionId: plan.transitionId,
    plan: plan.plan,
    exclusion: plan.exclusion,
    doAlarmEffect: plan.doAlarmEffect,
  };
}

async function deriveAuthorityExpectedConditionsDigest(
  plan: AuthorityCommitPlan,
): Promise<import("./static-authority-types.ts").ReadDigest> {
  const validationPlan = {
    ...plan,
    expectedConditionsDigest: "sha256:" + "0".repeat(64),
  } as AuthorityCommitPlan;

  await staticAuthorityPayloadCodec.encode("authority-commit-plan", validationPlan);

  // The conditions digest excludes its own field; the encoded ref digest covers the full wire plan.
  return staticAuthorityPayloadCodec.digestValue(authorityCommitConditions(plan));
}

async function sealAuthorityTransitionCommitPlan(
  input: AuthorityTransitionCommitBuildInput,
): Promise<AuthorityCommitPlanSealed> {
  const identity =
    input.plan.kind === "finish-delivery"
      ? transitionPlanIdentity(input.plan, input.commitAttemptId)
      : transitionPlanIdentity(input.plan);
  const commitAttemptId = identity.commitAttemptId;

  if (
    !input.scopeKey ||
    !identity.transitionId ||
    typeof commitAttemptId !== "string" ||
    commitAttemptId.length === 0 ||
    (input.plan.kind === "materialize-selector-range" && input.plan.plan.operationId.length === 0)
  )
    throw new TypeError("Authority transition commit identity is incomplete");

  const draft: AuthorityCommitPlan = {
    kind: "transition",
    scopeKey: input.scopeKey,
    commitAttemptId,
    transitionId: identity.transitionId,
    expectedConditionsDigest: "sha256:" + "0".repeat(64),
    plan: input.plan,
    exclusion: { reason: input.exclusionReason, keyExpiry: null },
    doAlarmEffect: input.doAlarmEffect,
  };
  const expectedConditionsDigest = await deriveAuthorityExpectedConditionsDigest(draft);

  if (
    input.expectedConditionsDigest !== undefined &&
    input.expectedConditionsDigest !== expectedConditionsDigest
  )
    throw new TypeError("Caller conditions digest does not match the canonical Core digest");

  const content: AuthorityCommitPlan = { ...draft, expectedConditionsDigest };
  const sealed = await sealPayload(
    input.scopeKey,
    "authority-commit-plan",
    content,
    deriveAuthorityCommitPlanKey(input.scopeKey, commitAttemptId),
  );

  return { ref: sealed.ref, content, bytes: sealed.bytes };
}

async function sealAuthorityAdmissionCommitPlan(
  input: AuthorityAdmissionCommitBuildInput,
): Promise<AuthorityCommitPlanSealed> {
  const plan = input.plan;
  const selected = plan.selectedPending !== undefined || plan.selectedReservation !== undefined;

  if (
    !input.scopeKey ||
    !plan.transitionId ||
    !plan.commitAttemptId ||
    plan.key.scopeKey !== input.scopeKey ||
    plan.nextKeyEpoch !== deriveAdmissionKeyEpoch(plan.key, plan.transitionId) ||
    (selected
      ? !plan.selectedPending ||
        !plan.selectedReservation ||
        !staticAuthorityPayloadCodec.isSelectedPendingCondition(plan.selectedPending) ||
        !staticAuthorityPayloadCodec.isSelectedReservationCondition(plan.selectedReservation) ||
        !sameData(plan.selectedPending.binding, plan.selectedReservation.binding) ||
        !sameKeyAddress(plan.key, plan.selectedReservation.key) ||
        plan.expectedKeyEpoch !== plan.selectedReservation.expectedReservationEpoch ||
        plan.nextKeyEpoch !== plan.selectedReservation.expectedReservationEpoch ||
        plan.expectedKeyRowVersion !== plan.selectedReservation.expectedReservationVersion ||
        plan.replacement !== null ||
        plan.replacementOf !== null ||
        input.keyExpiry !== null ||
        plan.regenerationRequestAnchor === null ||
        plan.regenerationFixedDeadline === null
      : (plan.replacement === null) !== (plan.replacementOf === null) ||
        (plan.replacement === null
          ? input.keyExpiry !== null ||
            plan.expectedKeyEpoch !== null ||
            plan.expectedKeyRowVersion !== null
          : input.keyExpiry === null ||
            !sameFullExpiryCondition(input.keyExpiry.condition, plan.replacement) ||
            plan.expectedKeyEpoch !== plan.replacement.expectedKeyEpoch ||
            plan.expectedKeyRowVersion !== plan.replacement.expectedKeyRowVersion ||
            plan.replacementOf !== plan.replacement.previousOperationId))
  )
    throw new TypeError("Authority admission commit identity is incomplete");

  const draft: AuthorityCommitPlan = {
    kind: "admission",
    scopeKey: input.scopeKey,
    commitAttemptId: plan.commitAttemptId,
    transitionId: plan.transitionId,
    expectedConditionsDigest: "sha256:" + "0".repeat(64),
    plan,
    exclusion: { reason: input.exclusionReason, keyExpiry: input.keyExpiry },
    doAlarmEffect: input.doAlarmEffect,
  };
  const expectedConditionsDigest = await deriveAuthorityExpectedConditionsDigest(draft);

  if (
    input.expectedConditionsDigest !== undefined &&
    input.expectedConditionsDigest !== expectedConditionsDigest
  )
    throw new TypeError("Caller conditions digest does not match the canonical Core digest");

  const content: AuthorityCommitPlan = { ...draft, expectedConditionsDigest };
  const sealed = await sealPayload(
    input.scopeKey,
    "authority-commit-plan",
    content,
    deriveAuthorityCommitPlanKey(input.scopeKey, plan.commitAttemptId),
  );

  return { ref: sealed.ref, content, bytes: sealed.bytes };
}

async function prepareExternalStep(
  input: ExternalStepPreparationBuildInput,
): Promise<ExternalStepPreparationBuildResult> {
  const address = input.address;

  if (
    !input.scopeKey ||
    address.operationId.length === 0 ||
    address.attemptId.length === 0 ||
    address.phase.length === 0 ||
    address.action.length === 0 ||
    address.slot.length === 0 ||
    input.clockObservation.clockId !== "trusted-local-policy-clock" ||
    !Number.isSafeInteger(input.clockObservation.observedAt) ||
    !Number.isSafeInteger(input.expectedFence) ||
    input.expectedFence < 1 ||
    (input.expectedRowVersion !== null &&
      (!Number.isSafeInteger(input.expectedRowVersion) || input.expectedRowVersion < 1))
  )
    return { kind: "mismatch" };

  const stepId = stableId("external-step", [
    input.scopeKey,
    address.operationId,
    address.attemptId,
    address.phase,
    address.action,
    address.slot,
  ]);
  const preparedAt: PolicyInstant = {
    epochMs: input.clockObservation.observedAt,
    observationId: "external-step-prepared/" + stepId,
  };

  if (
    input.candidateCondition !== null &&
    (input.candidateCondition.candidateId.length === 0 ||
      input.candidateCondition.initialization.kind !== "candidate-initialization")
  )
    return { kind: "mismatch" };

  const anchor = input.regenerationRequestAnchor;
  const acceptedClock = input.acceptedOperationClock ?? null;
  const carrierRequest =
    input.request.kind === "queue-send" || input.request.kind === "workflow-start"
      ? input.request
      : null;
  const isPurgeRequest =
    input.request.kind === "cdn-purge-aws" ||
    input.request.kind === "cdn-purge-cloudflare" ||
    input.request.kind === "cdn-purge-vercel";

  if (isPurgeRequest) {
    const issued = invalidationPurgeRequestRecords.get(input.request);

    if (
      !issued ||
      issued.scopeKey !== input.scopeKey ||
      issued.operationId !== address.operationId ||
      issued.attemptId !== address.attemptId ||
      issued.phase !== address.phase ||
      address.action !== "cdn-purge" ||
      issued.stepId !== stepId ||
      issued.batchDigest !==
        (input.request as Extract<ProviderActionRequest, { readonly kind: "cdn-purge-aws" }>)
          .batchDigest
    )
      return { kind: "mismatch" };

    const providerRequest = input.request;

    if (
      providerRequest.kind === "cdn-purge-aws" &&
      (issued.provider !== "aws" ||
        issued.callerReference !== providerRequest.callerReference ||
        issued.exactTargets.length !== providerRequest.exactTargets.length ||
        issued.exactTargets.some((target, index) => target !== providerRequest.exactTargets[index]))
    )
      return { kind: "mismatch" };

    if (
      providerRequest.kind === "cdn-purge-cloudflare" &&
      (issued.provider !== "cloudflare" ||
        issued.callerReference !== null ||
        providerRequest.stepId !== issued.stepId ||
        issued.exactTargets.length !== providerRequest.exactTargets.length ||
        issued.exactTargets.some((target, index) => target !== providerRequest.exactTargets[index]))
    )
      return { kind: "mismatch" };

    if (
      providerRequest.kind === "cdn-purge-vercel" &&
      (issued.provider !== "vercel" ||
        issued.callerReference !== null ||
        providerRequest.stepId !== issued.stepId ||
        issued.exactTargets.length !== providerRequest.exactTargets.length ||
        issued.exactTargets.some((target, index) => target !== providerRequest.exactTargets[index]))
    )
      return { kind: "mismatch" };
  }

  let deadline: PolicyInstant | null = null;

  if (anchor !== null) {
    if (
      acceptedClock !== null ||
      anchor.content.operationId !== address.operationId ||
      !sameInstant(
        anchor.content.fixedDeadline,
        addDuration(anchor.content.acceptedRequestAt, anchor.content.resolvedBudget.durationMs),
      )
    )
      return { kind: "mismatch" };

    deadline = anchor.content.fixedDeadline;

    if (
      carrierRequest &&
      (carrierRequest.regenerationRequestAnchor === null ||
        carrierRequest.fixedDeadline === null ||
        !sameRef(carrierRequest.regenerationRequestAnchor, anchor.ref) ||
        !sameInstant(carrierRequest.fixedDeadline, deadline))
    )
      return { kind: "mismatch" };
  } else if (carrierRequest && carrierRequest.regenerationRequestAnchor !== null) {
    return { kind: "mismatch" };
  }

  if (acceptedClock !== null) {
    const { ref, content } = acceptedClock;
    const expectedSource = address.phase === "initial" ? "initial-admission" : "recovery-admission";

    if (
      !isPurgeRequest ||
      anchor !== null ||
      content.operationId !== address.operationId ||
      content.attemptId !== address.attemptId ||
      content.source !== expectedSource ||
      ref.operationId !== content.operationId ||
      ref.attemptId !== content.attemptId ||
      !sameInstant(ref.acceptedAt, content.acceptedAt) ||
      !sameInstant(ref.fixedDeadline, content.fixedDeadline) ||
      !Number.isSafeInteger(ref.durableRowVersion) ||
      ref.durableRowVersion < 1
    )
      return { kind: "mismatch" };

    deadline = content.fixedDeadline;
  } else if (isPurgeRequest && anchor === null) {
    return { kind: "mismatch" };
  }

  if (
    carrierRequest &&
    carrierRequest.fixedDeadline !== null &&
    deadline !== null &&
    !sameInstant(carrierRequest.fixedDeadline, deadline)
  )
    return { kind: "mismatch" };

  if (deadline !== null && input.clockObservation.observedAt >= deadline.epochMs)
    return { kind: "expired" };

  const requestSeal = await staticAuthorityPayloadCodec.encode("provider-request", input.request);
  const requestRef: ProviderRequestRef = {
    kind: "provider-request",
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      input.scopeKey,
      "provider-request",
      requestSeal.digest,
    ),
    digest: requestSeal.digest,
    byteLength: requestSeal.bytes.byteLength,
  };
  const exactTargetDigest = await staticAuthorityPayloadCodec.digestValue(input.request);
  const identity = deriveExternalStepPreparationIdentity({ scopeKey: input.scopeKey, stepId });
  const plan: ExternalStepPreparationInput = {
    kind: "prepare-external-step",
    stepId,
    transitionId: identity.transitionId,
    address,
    exactRequest: requestRef,
    exactTargetDigest,
    regenerationRequestAnchor: anchor?.ref ?? null,
    fixedDeadline: deadline ?? carrierRequest?.fixedDeadline ?? null,
    preparedAt,
    expectedFence: input.expectedFence,
    expectedRowVersion: input.expectedRowVersion,
    candidateCondition: input.candidateCondition,
    commitAttemptId: identity.commitAttemptId,
  };

  return {
    kind: "ready",
    stepId,
    requestRef,
    requestBytes: requestSeal.bytes.slice(),
    exactTargetDigest,
    plan,
  };
}

async function buildWakeMembership(
  scopeKey: ScopeKey,
  input: WakeMembershipBuildInput,
): Promise<WakeMembershipBuildResult> {
  const { operation, attempt, acceptedClock, evidence } = input;

  if (
    operation.scopeKey !== scopeKey ||
    attempt.operationId !== operation.operationId ||
    acceptedClock.operationId !== operation.operationId ||
    acceptedClock.attemptId !== attempt.attemptId ||
    !sameAcceptedClockRef(attempt.clock, input.acceptedClockRef) ||
    !sameAcceptedClockRef(input.acceptedClockRef, {
      operationId: acceptedClock.operationId,
      attemptId: acceptedClock.attemptId,
      acceptedAt: acceptedClock.acceptedAt,
      fixedDeadline: acceptedClock.fixedDeadline,
      durableRowVersion: input.acceptedClockRef.durableRowVersion,
    }) ||
    !Number.isSafeInteger(input.dueAt) ||
    !Number.isSafeInteger(input.continuationSequence) ||
    input.continuationSequence < 1 ||
    !Number.isSafeInteger(input.expectedFence) ||
    input.expectedFence < 1 ||
    input.expectedOperationVersion !== operation.rowVersion
  )
    return { kind: "mismatch" };

  if (
    timeIsExpired({ epochMs: input.dueAt, observationId: "wake-due" }, acceptedClock.fixedDeadline)
  )
    return { kind: "expired" };

  const envelope: WakeEnvelope = {
    envelopeId: stableId("wake-envelope", [
      scopeKey,
      operation.operationId,
      attempt.attemptId,
      String(input.continuationSequence),
    ]),
    operationId: operation.operationId,
    attemptId: attempt.attemptId,
    attemptKind: attempt.kind,
    acceptedClockBinding: input.acceptedClockRef,
    dueAt: input.dueAt,
    continuationSequence: input.continuationSequence,
    candidate: input.candidate,
    work: input.work,
  };
  const sealed = await sealPayload(scopeKey, "wake-envelope", envelope);

  if (
    evidence.operationId !== operation.operationId ||
    evidence.attemptId !== attempt.attemptId ||
    evidence.envelopeId !== envelope.envelopeId ||
    (evidence.provider === "aws" &&
      (evidence.queueStepId === null ||
        evidence.queueRetainsUntil === null ||
        evidence.queueRetainsUntil.epochMs < acceptedClock.fixedDeadline.epochMs)) ||
    (evidence.provider === "cloudflare" &&
      (evidence.queueStepId !== null || evidence.scheduleVersion === null)) ||
    (evidence.provider === "vercel" &&
      (!input.context ||
        !input.configuration ||
        !input.vercelProfile ||
        !input.handoffProof ||
        !validateVercelHandoffRoute({
          context: input.context,
          configuration: input.configuration,
          profile: input.vercelProfile,
          proof: input.handoffProof,
          evidence,
          scopeKey,
          operationId: operation.operationId,
          attemptId: attempt.attemptId,
          envelopeId: envelope.envelopeId,
          fixedDeadline: acceptedClock.fixedDeadline,
        })))
  )
    return evidence.provider === "aws" ? { kind: "carrier-too-short" } : { kind: "mismatch" };

  const transitionId = stableId("wake-membership", [
    scopeKey,
    operation.operationId,
    attempt.attemptId,
    String(input.continuationSequence),
  ]);
  const commitAttemptId = resolveFirstAuthorityCommitAttemptId(
    scopeKey,
    transitionId,
    input.commitAttemptId,
  );

  if (commitAttemptId === null) return { kind: "mismatch" };

  const plan: WakeMembershipPlan = {
    kind: "wake-membership",
    transitionId,
    operationId: operation.operationId,
    attemptId: attempt.attemptId,
    envelope: sealed.ref,
    evidence,
    expectedFence: input.expectedFence,
    expectedOperationVersion: input.expectedOperationVersion,
    commitAttemptId,
  };

  return { kind: "ready", envelopeRef: sealed.ref, envelope, bytes: sealed.bytes, plan };
}

function buildRetentionTransitionPlan(input: RetentionPlanBuildInput): RetentionPlanBuildResult {
  const operation = input.operation;

  if (operation.activeRecoveryAttempt !== null) return { kind: "active" };

  if (
    operation.scopeKey.length === 0 ||
    operation.initialSettlement === null ||
    !sameAcceptedClockRef(operation.acceptedClockBinding, input.originalClockRef) ||
    input.originalClock.operationId !== operation.operationId ||
    !sameInstant(input.originalClock.acceptedAt, input.originalClockRef.acceptedAt) ||
    !sameInstant(input.originalClock.fixedDeadline, input.originalClockRef.fixedDeadline)
  )
    return { kind: "mismatch" };

  const originalExpiry = input.originalClock.recoveryAdmissionEndsAt;
  const latestExpiry =
    operation.latestOutcome === null
      ? originalExpiry
      : addDuration(operation.latestOutcome.settledAt, input.originalClock.latestLookupGraceMs);
  const lookupUntil = latestExpiry.epochMs > originalExpiry.epochMs ? latestExpiry : originalExpiry;

  if (!timeIsExpired(input.now, lookupUntil)) return { kind: "not-expired" };
  const transitionId = stableId("expire-operation-retention", [
    operation.scopeKey,
    operation.operationId,
    String(operation.rowVersion),
  ]);
  const commitAttemptId = resolveFirstAuthorityCommitAttemptId(
    operation.scopeKey,
    transitionId,
    input.commitAttemptId,
  );

  if (commitAttemptId === null) return { kind: "mismatch" };

  return {
    kind: "ready",
    plan: {
      kind: "retention",
      transitionId,
      operationId: operation.operationId,
      expectedOperationVersion: operation.rowVersion,
      lookupUntil,
      commitAttemptId,
    },
  };
}

function buildTakeoverPlan(input: TakeoverPlanBuildInput): TakeoverPlanBuildResult {
  const delivery = readReceivedDelivery(input.context, input.delivery);
  const profile = readQueueDurabilityProfile(input.context, input.queueProfile);
  const { operation, attempt } = input;
  const evidence = input.deliveryEvidence;
  const unsupportedRedrive = profile?.redriveMode === "unsupported";

  if (
    !delivery ||
    !profile ||
    delivery.operationId !== operation.operationId ||
    delivery.attemptId !== attempt.attemptId ||
    delivery.scopeKey !== operation.scopeKey ||
    operation.activeRecoveryAttempt !== (attempt.kind === "recovery" ? attempt.attemptId : null) ||
    operation.phase === "terminal" ||
    operation.phase === "revoked" ||
    attempt.operationId !== operation.operationId ||
    evidence.provider !== "aws" ||
    evidence.envelopeId !== delivery.envelopeId ||
    evidence.operationId !== delivery.operationId ||
    evidence.attemptId !== delivery.attemptId ||
    evidence.queueStepId !== delivery.queueStepId ||
    evidence.queueUrl !== delivery.queueUrl ||
    evidence.messageId !== delivery.messageId ||
    evidence.queueProfileVersion !== delivery.queueProfileVersion ||
    evidence.redriveMode !== profile.redriveMode ||
    evidence.visibilityUntil === null ||
    !sameInstant(evidence.visibilityUntil, delivery.visibilityUntil) ||
    profile.queueUrl !== delivery.queueUrl ||
    profile.profileVersion !== delivery.queueProfileVersion ||
    unsupportedRedrive ||
    !Number.isSafeInteger(attempt.ownerEpoch) ||
    attempt.ownerEpoch < 1 ||
    attempt.ownerEpoch >= Number.MAX_SAFE_INTEGER
  )
    return { kind: "mismatch" };

  if (input.now.epochMs < delivery.visibilityUntil.epochMs) return { kind: "visibility-open" };
  if (timeIsExpired(input.now, attempt.clock.fixedDeadline)) return { kind: "expired" };
  const transitionId = stableId("takeover", [
    operation.scopeKey,
    operation.operationId,
    attempt.attemptId,
    String(attempt.ownerEpoch),
  ]);
  const commitAttemptId = resolveFirstAuthorityCommitAttemptId(
    operation.scopeKey,
    transitionId,
    input.commitAttemptId,
  );

  if (commitAttemptId === null) return { kind: "mismatch" };

  return {
    kind: "ready",
    plan: {
      kind: "takeover",
      transitionId,
      operationId: operation.operationId,
      attemptId: attempt.attemptId,
      priorOwnerEpoch: attempt.ownerEpoch,
      nextOwnerEpoch: attempt.ownerEpoch + 1,
      deliveryEvidence: input.deliveryEvidence,
      expectedAttemptVersion: attempt.rowVersion,
      commitAttemptId,
    },
  };
}

function buildDeliveryDecisionPlan(input: DeliveryDecisionBuildInput): DeliveryDecisionBuildResult {
  const delivery = readReceivedDelivery(input.context, input.delivery);

  if (!delivery) return { kind: "mismatch" };

  const hasTerminal = input.terminalReceipt !== null;
  const hasSuccessor = input.successorWakeEvidence !== null;

  if (hasTerminal === hasSuccessor) return { kind: "mismatch" };
  let decision: DeliveryDecisionPlan["decision"];

  if (input.terminalReceipt !== null) {
    const receipt = input.terminalReceipt;

    if ("closure" in receipt) {
      if (
        delivery.candidateId === null ||
        receipt.expiryMutation.candidateId !== delivery.candidateId ||
        receipt.terminalCandidate.candidateId !== delivery.candidateId ||
        !sameRef(receipt.initialization, receipt.closure.row.initialization)
      )
        return { kind: "mismatch" };
    } else if (receipt.status !== "applied" || receipt.operationId !== delivery.operationId)
      return { kind: "mismatch" };

    decision = "ack-after-terminal";
  } else {
    const successor = input.successorWakeEvidence!;

    if (
      successor.operationId !== delivery.operationId ||
      successor.envelopeId.length === 0 ||
      (successor.provider === "aws" && successor.queueRetainsUntil === null)
    )
      return { kind: "mismatch" };

    decision = "ack-after-successor-wake";
  }

  const deliveryId = stableId("received-delivery", [
    delivery.scopeKey,
    delivery.queueUrl,
    delivery.messageId,
    delivery.envelopeId,
  ]);

  return {
    kind: "ready",
    plan: {
      kind: "finish-delivery",
      transitionId: stableId("finish-delivery", [deliveryId, decision]),
      deliveryId,
      envelopeId: delivery.envelopeId,
      decision,
      terminalReceipt: input.terminalReceipt,
      successorWakeEvidence: input.successorWakeEvidence,
    },
  };
}

export interface VercelWorkflowStartRequestBuildInput {
  readonly context: ActualExecutionContext;
  readonly configuration: StaticProviderConfiguration;
  readonly request: Extract<
    import("./static-authority-types.ts").QueueSendInput,
    { readonly phase: "initial-workflow-candidate" }
  >;
}
export type VercelWorkflowStartRequestBuildResult =
  | {
      readonly kind: "ready";
      readonly request: Extract<ProviderActionRequest, { readonly kind: "workflow-start" }>;
      readonly exactTargetDigest: ReadDigest;
    }
  | { readonly kind: "mismatch" };

async function buildVercelWorkflowStartRequest(
  input: VercelWorkflowStartRequestBuildInput,
): Promise<VercelWorkflowStartRequestBuildResult> {
  const resources = input.configuration.resources;
  const requestInput = input.request;
  const profile = readVercelWorkflowCarrierProfile(
    input.context,
    input.configuration,
    requestInput.profile,
  );
  const handoff = readFreshHandoffObservation(input.context, requestInput.handoffCheck);

  if (
    !profile ||
    resources.provider !== "vercel" ||
    !sameVercelResources(profile.observation.resources, resources) ||
    requestInput.scopeKey !== deriveConfiguredScopeKey(input.configuration) ||
    !requestInput.envelope ||
    requestInput.envelope.kind !== "queue-delivery-envelope" ||
    !requestInput.deliveryContent ||
    requestInput.deliveryContent.deliveryEnvelopeId.length === 0 ||
    requestInput.deliveryContent.stepId !== requestInput.stepId ||
    requestInput.deliveryContent.carrierSequence < 1 ||
    requestInput.stepId.length === 0 ||
    (requestInput.regenerationRequestAnchor !== null && requestInput.operationDeadline === null) ||
    !handoff ||
    handoff.stepId !== requestInput.stepId ||
    !sameNullableInstant(handoff.deadline, requestInput.operationDeadline) ||
    !sameNullableRef(handoff.regenerationRequestAnchor, requestInput.regenerationRequestAnchor)
  )
    return { kind: "mismatch" };

  const request: Extract<ProviderActionRequest, { readonly kind: "workflow-start" }> =
    Object.freeze({
      kind: "workflow-start",
      stepId: requestInput.stepId,
      envelope: frozenRef(requestInput.envelope),
      deploymentId: resources.deploymentId,
      workflowDefinitionId: resources.workflowDefinitionId,
      carrierSequence: requestInput.deliveryContent.carrierSequence,
      regenerationRequestAnchor:
        requestInput.regenerationRequestAnchor === null
          ? null
          : frozenRef(requestInput.regenerationRequestAnchor),
      fixedDeadline:
        requestInput.operationDeadline === null
          ? null
          : frozenInstant(requestInput.operationDeadline),
    });
  const exactTargetDigest = await staticAuthorityPayloadCodec.digestValue(request);

  if (handoff.exactTargetDigest !== exactTargetDigest) return { kind: "mismatch" };
  const encodedEnvelope = await staticAuthorityPayloadCodec.encode(
    "queue-delivery-envelope",
    requestInput.deliveryContent,
  );

  if (
    encodedEnvelope.digest !== requestInput.envelope.digest ||
    encodedEnvelope.bytes.byteLength !== requestInput.envelope.byteLength ||
    requestInput.envelope.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        requestInput.scopeKey,
        "queue-delivery-envelope",
        encodedEnvelope.digest,
      )
  )
    return { kind: "mismatch" };

  return { kind: "ready", request, exactTargetDigest };
}

function sameNullableInstant(left: PolicyInstant | null, right: PolicyInstant | null): boolean {
  return (
    (left === null && right === null) ||
    (left !== null && right !== null && sameInstant(left, right))
  );
}
function sameNullableRef(
  left: SealedPayloadRef<PayloadKind> | null,
  right: SealedPayloadRef<PayloadKind> | null,
): boolean {
  return (
    (left === null && right === null) || (left !== null && right !== null && sameRef(left, right))
  );
}

async function buildVercelDeliveryDecisionPlan(
  input: VercelDeliveryDecisionBuildInput,
): Promise<VercelDeliveryDecisionBuildResult> {
  const native = readVercelNativeDelivery(input.context, input.configuration, input.delivery);
  const completion = readVercelCallbackCompletion(
    input.context,
    input.configuration,
    input.delivery,
    input.completion,
  );

  if (!native || !completion || !sameVercelDeliveryFacts(completion.facts, native.facts))
    return { kind: "mismatch" };

  const facts = native.facts;
  const hasTerminal = input.terminalReceipt !== null;
  const hasSuccessor = input.successorProof !== null;

  if (hasTerminal === hasSuccessor) return { kind: "mismatch" };
  const deliveryId = stableId("vercel-workflow-delivery", [
    facts.scopeKey,
    facts.deploymentId,
    facts.workflowDefinitionId,
    facts.workflowRunId,
    facts.workflowStepId ?? "",
    facts.queueName,
    facts.messageId,
    facts.envelopeId,
  ]);

  if (input.terminalReceipt !== null) {
    const receipt = input.terminalReceipt;

    if (
      input.membership !== null ||
      input.membershipEnvelopeId !== null ||
      input.membershipOperationId !== null ||
      input.membershipAttemptId !== null ||
      input.membershipVersion !== null ||
      ("closure" in receipt &&
        (facts.candidateId === null ||
          receipt.expiryMutation.candidateId !== facts.candidateId ||
          receipt.terminalCandidate.candidateId !== facts.candidateId ||
          !sameRef(receipt.initialization, receipt.closure.row.initialization) ||
          input.terminalPlan !== null)) ||
      (!("closure" in receipt) &&
        (receipt.status !== "applied" ||
          receipt.operationId !== facts.operationId ||
          input.terminalPlan === null ||
          input.terminalPlan.kind !== "transition" ||
          input.terminalPlan.scopeKey !== facts.scopeKey ||
          input.terminalPlan.commitAttemptId !== receipt.commitAttemptId ||
          input.terminalPlan.transitionId !== receipt.transitionId ||
          !("operationId" in input.terminalPlan.plan) ||
          input.terminalPlan.plan.operationId !== facts.operationId ||
          !["settle-initial", "settle-recovery", "timeout-attempt", "revoke-operation"].includes(
            input.terminalPlan.plan.kind,
          ) ||
          !("attemptId" in input.terminalPlan.plan) ||
          input.terminalPlan.plan.attemptId !== facts.attemptId))
    )
      return { kind: "mismatch" };

    if (!("closure" in receipt)) {
      const encoded = await staticAuthorityPayloadCodec.encode(
        "authority-commit-plan",
        input.terminalPlan!,
      );

      if (
        encoded.digest !== receipt.plan.digest ||
        encoded.digest !== receipt.exactPlanDigest ||
        encoded.bytes.byteLength !== receipt.plan.byteLength ||
        receipt.plan.kind !== "authority-commit-plan" ||
        receipt.plan.objectKey !==
          deriveAuthorityCommitPlanKey(facts.scopeKey, receipt.commitAttemptId)
      )
        return { kind: "mismatch" };
    }

    const plan: import("./static-authority-types.ts").VercelDeliveryDecisionPlan = Object.freeze({
      kind: "finish-workflow-delivery",
      deliveryId,
      envelopeId: facts.envelopeId,
      operationId: facts.operationId,
      attemptId: facts.attemptId,
      decision: "return-after-terminal",
      terminalReceipt: receipt,
      successor: null,
      membership: null,
      membershipVersion: null,
    });

    vercelDeliveryDecisionPlanRecords.set(
      plan,
      Object.freeze({
        context: input.context,
        configuration: input.configuration,
        delivery: input.delivery,
        completion: input.completion,
        terminalPlan: input.terminalPlan,
        successorProof: null,
        plan,
      }),
    );
    return { kind: "ready", plan };
  }

  const evidence = readVercelSuccessorEvidence(
    input.context,
    input.configuration,
    input.delivery,
    input.successorProof!,
  );

  if (
    !evidence ||
    !completion.successorEvidence.some((item) => sameVercelHandoffEvidence(item, evidence)) ||
    input.membership === null ||
    input.membershipEnvelopeId !== evidence.envelopeId ||
    input.membershipOperationId !== facts.operationId ||
    input.membershipAttemptId !== facts.attemptId ||
    evidence.operationId !== facts.operationId ||
    evidence.attemptId !== facts.attemptId ||
    !Number.isSafeInteger(input.membershipVersion) ||
    input.membershipVersion! < 1 ||
    input.terminalPlan !== null
  )
    return { kind: "mismatch" };

  const plan: import("./static-authority-types.ts").VercelDeliveryDecisionPlan = Object.freeze({
    kind: "finish-workflow-delivery",
    deliveryId,
    envelopeId: facts.envelopeId,
    operationId: facts.operationId,
    attemptId: facts.attemptId,
    decision: "return-after-successor",
    terminalReceipt: null,
    successor: evidence,
    membership: input.membership,
    membershipVersion: input.membershipVersion,
  });

  vercelDeliveryDecisionPlanRecords.set(
    plan,
    Object.freeze({
      context: input.context,
      configuration: input.configuration,
      delivery: input.delivery,
      completion: input.completion,
      terminalPlan: null,
      successorProof: input.successorProof,
      plan,
    }),
  );
  return { kind: "ready", plan };
}

function validateVercelDeliveryFinishInput(
  context: ActualExecutionContext,
  input: Extract<
    import("./static-authority-types.ts").DeliveryFinishInput,
    { readonly provider: "vercel" }
  >,
): boolean {
  const record = vercelDeliveryDecisionPlanRecords.get(input.plan);
  const native = readVercelNativeDelivery(context, input.configuration, input.delivery);
  const completion = readVercelCallbackCompletion(
    context,
    input.configuration,
    input.delivery,
    input.completion,
  );

  if (
    !record ||
    !native ||
    !completion ||
    record.context !== context ||
    record.configuration !== input.configuration ||
    record.delivery !== input.delivery ||
    record.completion !== input.completion ||
    record.plan !== input.plan ||
    !sameVercelDeliveryFacts(completion.facts, native.facts)
  )
    return false;

  const facts = native.facts;
  const plan = input.plan;

  if (
    plan.kind !== "finish-workflow-delivery" ||
    plan.envelopeId !== facts.envelopeId ||
    plan.operationId !== facts.operationId ||
    plan.attemptId !== facts.attemptId ||
    plan.deliveryId !==
      stableId("vercel-workflow-delivery", [
        facts.scopeKey,
        facts.deploymentId,
        facts.workflowDefinitionId,
        facts.workflowRunId,
        facts.workflowStepId ?? "",
        facts.queueName,
        facts.messageId,
        facts.envelopeId,
      ])
  )
    return false;

  if (plan.decision === "return-after-terminal") {
    const receipt = plan.terminalReceipt;

    if (
      !receipt ||
      record.successorProof !== null ||
      plan.successor !== null ||
      plan.membership !== null ||
      plan.membershipVersion !== null
    )
      return false;

    if ("closure" in receipt)
      return (
        record.terminalPlan === null &&
        facts.candidateId !== null &&
        receipt.expiryMutation.candidateId === facts.candidateId &&
        receipt.terminalCandidate.candidateId === facts.candidateId &&
        sameRef(receipt.initialization, receipt.closure.row.initialization)
      );

    return (
      record.terminalPlan !== null &&
      receipt.status === "applied" &&
      receipt.operationId === facts.operationId &&
      record.terminalPlan.commitAttemptId === receipt.commitAttemptId &&
      record.terminalPlan.transitionId === receipt.transitionId
    );
  }

  if (
    plan.decision !== "return-after-successor" ||
    record.terminalPlan !== null ||
    record.successorProof === null ||
    plan.terminalReceipt !== null ||
    plan.successor === null ||
    plan.membership === null ||
    plan.membershipVersion === null ||
    !Number.isSafeInteger(plan.membershipVersion) ||
    plan.membershipVersion < 1 ||
    plan.successor.operationId !== facts.operationId ||
    plan.successor.attemptId !== facts.attemptId
  )
    return false;

  const exactSuccessor = readVercelSuccessorEvidence(
    context,
    input.configuration,
    input.delivery,
    record.successorProof,
  );

  return (
    exactSuccessor !== undefined &&
    sameVercelHandoffEvidence(exactSuccessor, plan.successor) &&
    completion.successorEvidence.some((item) => sameVercelHandoffEvidence(item, exactSuccessor))
  );
}
function retryJitterMs(
  operationId: string,
  attemptId: string,
  completedAdditionalAttempts: number,
): number {
  const seed = lengthPrefixed([operationId, attemptId, String(completedAdditionalAttempts)]);
  let hash = 2166136261;

  for (let index = 0; index < seed.length; index++) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return (hash >>> 0) % 251;
}

function buildPublicationRetryPlan(input: PublicationRetryBuildInput): PublicationRetryBuildResult {
  const { operation, attempt, retryState } = input;

  if (
    operation.operationKind !== "regenerate" ||
    operation.operationId !== retryState.operationId ||
    operation.scopeKey !== retryState.scopeKey ||
    attempt.operationId !== operation.operationId ||
    (attempt.kind === "initial"
      ? operation.initialAttemptId !== attempt.attemptId
      : operation.activeRecoveryAttempt !== attempt.attemptId) ||
    retryState.originalDeadline.epochMs !== attempt.clock.fixedDeadline.epochMs ||
    retryState.originalDeadline.observationId !== attempt.clock.fixedDeadline.observationId ||
    retryState.nextAttemptIndex !== input.attemptIndex ||
    retryState.remainingAdditionalAttempts < 0 ||
    retryState.configuredAdditionalAttempts < retryState.remainingAdditionalAttempts ||
    retryState.remainingAdditionalAttempts !==
      retryState.configuredAdditionalAttempts - input.attemptIndex ||
    input.attemptIndex < 0 ||
    input.attemptIndex > retryState.configuredAdditionalAttempts ||
    !Number.isSafeInteger(input.expectedFence) ||
    input.expectedFence < 1 ||
    !Number.isSafeInteger(retryState.rowVersion) ||
    retryState.rowVersion < 1 ||
    input.reusableOutput.kind !== "producer-association" ||
    input.failureObservation.kind !== "provider-observation"
  )
    return { kind: "mismatch" };

  if (retryState.remainingAdditionalAttempts === 0) return { kind: "exhausted" };
  if (timeIsExpired(input.failedAt, retryState.originalDeadline)) return { kind: "expired" };

  const completedAdditionalAttempts = input.attemptIndex + 1;
  const nominalDelayMs = Math.min(1000 * 2 ** Math.min(input.attemptIndex, 3), 8000);
  const delayMs =
    nominalDelayMs +
    retryJitterMs(operation.operationId, attempt.attemptId, completedAdditionalAttempts);
  const nextRetryAt = input.failedAt.epochMs + delayMs;

  if (!Number.isSafeInteger(nextRetryAt) || nextRetryAt >= retryState.originalDeadline.epochMs)
    return { kind: "expired" };

  const remainingAdditionalAttempts = retryState.remainingAdditionalAttempts - 1;
  const transitionId = stableId("schedule-publication-retry", [
    operation.scopeKey,
    operation.operationId,
    attempt.attemptId,
    String(completedAdditionalAttempts),
    String(retryState.rowVersion),
  ]);
  const commitAttemptId = resolveFirstAuthorityCommitAttemptId(
    operation.scopeKey,
    transitionId,
    input.commitAttemptId,
  );

  if (commitAttemptId === null) return { kind: "mismatch" };

  return {
    kind: "ready",
    plan: {
      kind: "schedule-publication-retry",
      transitionId,
      operationId: operation.operationId,
      attemptId: attempt.attemptId,
      expectedRetryRowVersion: retryState.rowVersion,
      expectedOperationVersion: operation.rowVersion,
      expectedFence: input.expectedFence,
      remainingAdditionalAttempts,
      completedAdditionalAttempts,
      nextRetryAt,
      fixedDeadline: retryState.originalDeadline,
      reusableOutput: input.reusableOutput,
      failureObservation: input.failureObservation,
      commitAttemptId,
    },
  };
}

function summarizeOutcome(
  rows: readonly import("./static-authority-types.ts").ExternalStepOutcome[],
): FrozenOutcome["state"] {
  if (rows.some((row) => row.state === "unknown")) return "unknown";
  if (rows.some((row) => row.state === "timed-out")) return "timed-out";
  if (rows.some((row) => row.state === "confirmed-failure")) return "confirmed-failure";
  return "confirmed-success";
}

const noPurgeFrozenOutcomeInputCapabilities = new WeakSet<object>();
const requiredPurgeFrozenOutcomeCapabilities = new WeakMap<
  object,
  {
    readonly scopeKey: ScopeKey;
    readonly operationId: string;
    readonly attemptId: string;
    readonly expectedStepIds: readonly string[];
    readonly outcomesDigest: ReadDigest;
  }
>();

async function buildFrozenOutcomeSet(
  scopeKey: ScopeKey,
  input: FrozenOutcomeBuildInput,
): Promise<FrozenOutcomeBuildResult> {
  const expected = [...input.expectedStepIds].sort();
  const rows = [...input.steps].sort((left, right) => left.stepId.localeCompare(right.stepId));

  if (
    (expected.length === 0 && !noPurgeFrozenOutcomeInputCapabilities.has(input)) ||
    !scopeKey ||
    !input.operationId ||
    !input.attemptId ||
    !Number.isSafeInteger(input.settledAt.epochMs) ||
    input.settledAt.observationId.length === 0 ||
    new Set(expected).size !== expected.length ||
    new Set(rows.map((row) => row.stepId)).size !== rows.length ||
    expected.length !== rows.length ||
    !expected.every((stepId, index) => stepId === rows[index]?.stepId) ||
    rows.some(
      (row) =>
        (row.state === "confirmed-success" &&
          (row.exactReceipt === null || row.exactObservation !== null)) ||
        (row.state === "confirmed-failure" &&
          row.exactReceipt === null &&
          row.exactObservation === null) ||
        (row.state === "unknown" && row.exactObservation === null) ||
        (row.state === "timed-out" && row.exactReceipt !== null),
    )
  )
    return { kind: "mismatch" };

  const content: FrozenOutcomeSet = {
    operationId: input.operationId,
    attemptId: input.attemptId,
    outcome: {
      phase: input.attemptKind,
      attemptId: input.attemptId,
      settledAt: input.settledAt,
      state: summarizeOutcome(rows),
      exactSteps: expected,
    },
    rows,
  };
  const sealed = await sealPayload(scopeKey, "frozen-outcomes", content);

  return { kind: "ready", ref: sealed.ref, content, bytes: sealed.bytes };
}

function settlementOwnershipMatches(operation: OperationRow, attempt: AttemptRow): boolean {
  const initialPhases = [
    "accepted-initial",
    "initial-working",
    "waiting-external",
    "waiting-wake",
    "index-pending",
  ];
  const recoveryPhases = ["recovery-working", "waiting-external", "waiting-wake", "index-pending"];

  if (
    attempt.operationId !== operation.operationId ||
    attempt.clock.operationId !== operation.operationId ||
    attempt.clock.attemptId !== attempt.attemptId ||
    (operation.phase !== "revoked" &&
      ![...initialPhases, ...recoveryPhases].includes(operation.phase)) ||
    (attempt.phase !== "revoked" && ![...initialPhases, ...recoveryPhases].includes(attempt.phase))
  )
    return false;

  if (attempt.kind === "initial")
    return (
      operation.initialAttemptId === attempt.attemptId &&
      operation.activeRecoveryAttempt === null &&
      operation.initialSettlement === null &&
      sameAcceptedClockRef(operation.acceptedClockBinding, attempt.clock) &&
      (operation.phase === "revoked" || initialPhases.includes(operation.phase)) &&
      (attempt.phase === "revoked" || initialPhases.includes(attempt.phase))
    );

  return (
    operation.activeRecoveryAttempt === attempt.attemptId &&
    operation.initialSettlement !== null &&
    (operation.phase === "revoked" || recoveryPhases.includes(operation.phase)) &&
    (attempt.phase === "revoked" || recoveryPhases.includes(attempt.phase))
  );
}

function makeSettlementProjection(
  operation: OperationRow,
  attempt: AttemptRow,
  outcomesRef: FrozenOutcomeSetRef,
  settledAt: PolicyInstant,
  timedOut: boolean,
): OperationSettlementProjection | null {
  if (
    !Number.isSafeInteger(operation.rowVersion) ||
    operation.rowVersion < 1 ||
    operation.rowVersion >= Number.MAX_SAFE_INTEGER ||
    !Number.isSafeInteger(attempt.rowVersion) ||
    attempt.rowVersion < 1 ||
    attempt.rowVersion >= Number.MAX_SAFE_INTEGER ||
    !Number.isSafeInteger(operation.nextRecoverySequence) ||
    operation.nextRecoverySequence < 1 ||
    (operation.latestOutcome !== null &&
      (!Number.isSafeInteger(operation.latestOutcome.rowVersion) ||
        operation.latestOutcome.rowVersion < 1 ||
        operation.latestOutcome.rowVersion >= Number.MAX_SAFE_INTEGER))
  )
    return null;

  const nextLatestOutcome: LatestOutcomeRow = {
    source: attempt.kind,
    attemptId: attempt.attemptId,
    result: outcomesRef,
    settledAt,
    rowVersion: operation.latestOutcome === null ? 1 : operation.latestOutcome.rowVersion + 1,
  };

  return {
    operation: {
      nextPhase: operation.phase === "revoked" ? "revoked" : "initial-settled",
      nextActiveRecoveryAttempt:
        attempt.kind === "recovery" ? null : operation.activeRecoveryAttempt,
      nextRecoverySequence: operation.nextRecoverySequence,
      nextInitialSettlement: attempt.kind === "initial" ? outcomesRef : operation.initialSettlement,
      nextLatestOutcome,
      nextRowVersion: operation.rowVersion + 1,
    },
    attempt: {
      nextPhase: attempt.phase === "revoked" ? "revoked" : timedOut ? "timed-out" : "terminal",
      nextRowVersion: attempt.rowVersion + 1,
    },
  };
}

async function buildAttemptSettlementPlan(
  input: AttemptSettlementBuildInput,
): Promise<AttemptSettlementBuildResult> {
  const { operation, attempt, outcomes } = input;

  if (operation.operationKind === "invalidate" && operation.requiredPurge === "required") {
    const proof = requiredPurgeFrozenOutcomeCapabilities.get(outcomes);

    if (
      !proof ||
      proof.scopeKey !== operation.scopeKey ||
      proof.operationId !== operation.operationId ||
      proof.attemptId !== attempt.attemptId ||
      proof.outcomesDigest !== input.outcomesRef.digest ||
      !sameData(proof.expectedStepIds, outcomes.outcome.exactSteps)
    )
      return { kind: "mismatch" };
  }

  const outcomeSeal = await staticAuthorityPayloadCodec.encode("frozen-outcomes", outcomes);

  if (
    outcomeSeal.digest !== input.outcomesRef.digest ||
    outcomeSeal.bytes.byteLength !== input.outcomesRef.byteLength ||
    input.outcomesRef.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        operation.scopeKey,
        "frozen-outcomes",
        outcomeSeal.digest,
      ) ||
    input.outcomesRef.kind !== "frozen-outcomes" ||
    outcomes.operationId !== operation.operationId ||
    outcomes.attemptId !== attempt.attemptId ||
    !sameInstant(outcomes.outcome.settledAt, input.settledAt) ||
    outcomes.outcome.phase !== attempt.kind ||
    outcomes.outcome.attemptId !== attempt.attemptId ||
    outcomes.outcome.state !== summarizeOutcome(outcomes.rows) ||
    !settlementOwnershipMatches(operation, attempt)
  )
    return { kind: "mismatch" };

  if (input.settledAt.epochMs >= attempt.clock.fixedDeadline.epochMs)
    return { kind: "timeout-required" };

  const projection = makeSettlementProjection(
    operation,
    attempt,
    input.outcomesRef,
    input.settledAt,
    false,
  );

  if (projection === null) return { kind: "mismatch" };
  const kind =
    attempt.kind === "initial" ? ("settle-initial" as const) : ("settle-recovery" as const);
  const transitionId = stableId(kind, [
    operation.scopeKey,
    operation.operationId,
    attempt.attemptId,
  ]);
  const commitAttemptId = resolveFirstAuthorityCommitAttemptId(
    operation.scopeKey,
    transitionId,
    input.commitAttemptId,
  );

  if (commitAttemptId === null) return { kind: "mismatch" };

  return {
    kind: "ready",
    plan: {
      kind,
      transitionId,
      operationId: operation.operationId,
      attemptId: attempt.attemptId,
      outcomes: input.outcomesRef,
      settledAt: input.settledAt,
      expectedOperationVersion: operation.rowVersion,
      expectedAttemptVersion: attempt.rowVersion,
      projection,
      selectorActivationReceipt: null,
      commitAttemptId,
    },
  };
}

async function buildTimeoutAttemptPlan(
  input: TimeoutAttemptBuildInput,
): Promise<TimeoutAttemptBuildResult> {
  const { operation, attempt, outcomes } = input;

  if (operation.operationKind === "invalidate" && operation.requiredPurge === "required") {
    const proof = requiredPurgeFrozenOutcomeCapabilities.get(outcomes);

    if (
      !proof ||
      proof.scopeKey !== operation.scopeKey ||
      proof.operationId !== operation.operationId ||
      proof.attemptId !== attempt.attemptId ||
      proof.outcomesDigest !== input.outcomesRef.digest ||
      !sameData(proof.expectedStepIds, outcomes.outcome.exactSteps)
    )
      return { kind: "mismatch" };
  }

  if (
    !settlementOwnershipMatches(operation, attempt) ||
    outcomes.operationId !== operation.operationId ||
    outcomes.attemptId !== attempt.attemptId ||
    outcomes.outcome.phase !== attempt.kind ||
    outcomes.outcome.attemptId !== attempt.attemptId ||
    !sameInstant(outcomes.outcome.settledAt, input.observedAt) ||
    outcomes.outcome.state !== summarizeOutcome(outcomes.rows) ||
    input.outcomesRef.kind !== "frozen-outcomes"
  )
    return { kind: "mismatch" };

  if (input.observedAt.epochMs < attempt.clock.fixedDeadline.epochMs)
    return { kind: "not-expired" };

  const encoded = await staticAuthorityPayloadCodec.encode("frozen-outcomes", outcomes);

  if (
    encoded.digest !== input.outcomesRef.digest ||
    encoded.bytes.byteLength !== input.outcomesRef.byteLength ||
    input.outcomesRef.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        operation.scopeKey,
        "frozen-outcomes",
        encoded.digest,
      )
  )
    return { kind: "mismatch" };

  const projection = makeSettlementProjection(
    operation,
    attempt,
    input.outcomesRef,
    input.observedAt,
    true,
  );

  if (projection === null) return { kind: "mismatch" };
  const transitionId = stableId("timeout-attempt", [
    operation.scopeKey,
    operation.operationId,
    attempt.attemptId,
  ]);
  const commitAttemptId = resolveFirstAuthorityCommitAttemptId(
    operation.scopeKey,
    transitionId,
    input.commitAttemptId,
  );

  if (commitAttemptId === null) return { kind: "mismatch" };
  return {
    kind: "ready",
    plan: {
      kind: "timeout-attempt",
      transitionId,
      operationId: operation.operationId,
      attemptId: attempt.attemptId,
      attemptKind: attempt.kind,
      outcomes: input.outcomesRef,
      observedAt: input.observedAt,
      expectedOperationVersion: operation.rowVersion,
      expectedAttemptVersion: attempt.rowVersion,
      projection,
      selectorActivationReceipt: null,
      commitAttemptId,
    },
  };
}
async function deriveInvalidationPurgeExpectedEffects(
  input: InvalidationPurgeExpectedEffectsProjectionInput,
): Promise<InvalidationPurgeExpectedEffectsProjectionResult> {
  const {
    operation,
    attempt,
    canonicalIntent,
    acceptedAdmissionPlanRef,
    acceptedAdmissionPlan,
    acceptedAdmissionReceipt,
    acceptedOperationClock,
  } = input;
  const resources = input.configuration.resources;

  if (
    deriveConfiguredScopeKey(input.configuration) !== operation.scopeKey ||
    attempt.operationId !== operation.operationId ||
    operation.operationKind !== "invalidate" ||
    operation.requiredPurge !== "required" ||
    canonicalIntent.operationKind !== "invalidate" ||
    canonicalIntent.requiredPurge !== "required" ||
    canonicalIntent.applicationId !== input.configuration.applicationId ||
    canonicalIntent.publicationId !== input.configuration.publicationId ||
    canonicalIntent.partitionId !== input.configuration.partitionId ||
    !sameFreshness(operation.freshness, canonicalIntent.freshness) ||
    !sameRef(operation.canonicalIntent, input.canonicalIntentRef) ||
    !sameRef(operation.selectorManifest, canonicalIntent.selectorManifest) ||
    !sameAcceptedClockRef(attempt.clock, acceptedOperationClock.ref) ||
    acceptedOperationClock.content.operationId !== operation.operationId ||
    acceptedOperationClock.content.attemptId !== attempt.attemptId ||
    acceptedOperationClock.content.source !==
      (attempt.kind === "initial" ? "initial-admission" : "recovery-admission") ||
    !sameInstant(
      acceptedOperationClock.ref.acceptedAt,
      acceptedOperationClock.content.acceptedAt,
    ) ||
    !sameInstant(
      acceptedOperationClock.ref.fixedDeadline,
      acceptedOperationClock.content.fixedDeadline,
    ) ||
    !Number.isSafeInteger(acceptedOperationClock.ref.durableRowVersion) ||
    acceptedOperationClock.ref.durableRowVersion < 1 ||
    !Number.isSafeInteger(acceptedOperationClock.content.acceptedAt.epochMs) ||
    !Number.isSafeInteger(acceptedOperationClock.content.fixedDeadline.epochMs) ||
    acceptedOperationClock.content.fixedDeadline.epochMs <=
      acceptedOperationClock.content.acceptedAt.epochMs ||
    (attempt.kind === "initial"
      ? operation.initialAttemptId !== attempt.attemptId ||
        !sameAcceptedClockRef(operation.acceptedClockBinding, attempt.clock)
      : operation.initialSettlement === null)
  )
    return { kind: "mismatch" };

  if (
    acceptedAdmissionPlanRef.kind !== "authority-commit-plan" ||
    operation.invalidationPurgePlan === null ||
    !sameRef(operation.invalidationPurgePlan, acceptedAdmissionPlanRef) ||
    acceptedAdmissionPlan.kind !== "admission" ||
    acceptedAdmissionPlan.scopeKey !== operation.scopeKey ||
    acceptedAdmissionPlan.plan.operationId !== operation.operationId ||
    acceptedAdmissionPlan.plan.initialAttemptId !== operation.initialAttemptId ||
    acceptedAdmissionPlan.plan.publicationRevision !== canonicalIntent.publicationRevision ||
    !sameKeyAddress(operation.key, acceptedAdmissionPlan.plan.key) ||
    !sameRef(operation.key.keyBytes, canonicalIntent.idempotencyKey) ||
    acceptedAdmissionPlan.plan.invalidationPurgeCapture === null ||
    acceptedAdmissionPlan.plan.replacement !== null ||
    acceptedAdmissionPlan.plan.initialNextRecoverySequence !== 1 ||
    !sameRef(acceptedAdmissionPlan.plan.canonicalIntent, input.canonicalIntentRef) ||
    !sameRef(acceptedAdmissionPlan.plan.selectorManifest, operation.selectorManifest) ||
    acceptedAdmissionReceipt.status !== "applied" ||
    acceptedAdmissionReceipt.operationId !== operation.operationId ||
    acceptedAdmissionReceipt.commitAttemptId !== acceptedAdmissionPlan.commitAttemptId ||
    acceptedAdmissionReceipt.transitionId !== acceptedAdmissionPlan.transitionId ||
    acceptedAdmissionReceipt.candidateMutation === null ||
    !sameRef(acceptedAdmissionReceipt.plan, acceptedAdmissionPlanRef)
  )
    return { kind: "mismatch" };

  const admissionMutation = acceptedAdmissionReceipt.candidateMutation;

  if (
    !admissionMutation ||
    admissionMutation.mutationKind !== "admit-candidate" ||
    admissionMutation.transitionId !== acceptedAdmissionPlan.transitionId ||
    admissionMutation.commitAttemptId !== acceptedAdmissionPlan.commitAttemptId ||
    !sameRef(admissionMutation.plan, acceptedAdmissionPlanRef) ||
    admissionMutation.exactPlanDigest !== acceptedAdmissionReceipt.exactPlanDigest ||
    admissionMutation.candidateId !== acceptedAdmissionPlan.plan.candidateId ||
    admissionMutation.candidateState !== "accepted" ||
    admissionMutation.resultingFence !== acceptedAdmissionReceipt.resultingFence ||
    acceptedAdmissionReceipt.resultingFence !== acceptedAdmissionPlan.plan.expectedFence + 1 ||
    !Number.isSafeInteger(acceptedAdmissionReceipt.rowVersion) ||
    acceptedAdmissionReceipt.rowVersion < 1 ||
    !Number.isSafeInteger(admissionMutation.candidateRowVersion) ||
    admissionMutation.candidateRowVersion < 1
  )
    return { kind: "mismatch" };

  const intentSeal = await staticAuthorityPayloadCodec.encode("canonical-intent", canonicalIntent);

  if (
    intentSeal.digest !== input.canonicalIntentRef.digest ||
    intentSeal.bytes.byteLength !== input.canonicalIntentRef.byteLength ||
    input.canonicalIntentRef.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        operation.scopeKey,
        "canonical-intent",
        intentSeal.digest,
      )
  )
    return { kind: "mismatch" };

  const acceptedPlanSeal = await staticAuthorityPayloadCodec.encode(
    "authority-commit-plan",
    acceptedAdmissionPlan,
  );

  if (
    acceptedPlanSeal.digest !== acceptedAdmissionReceipt.exactPlanDigest ||
    acceptedPlanSeal.digest !== acceptedAdmissionPlanRef.digest ||
    acceptedPlanSeal.bytes.byteLength !== acceptedAdmissionPlanRef.byteLength ||
    acceptedAdmissionPlanRef.objectKey !==
      deriveAuthorityCommitPlanKey(operation.scopeKey, acceptedAdmissionPlan.commitAttemptId)
  )
    return { kind: "mismatch" };

  const capture = acceptedAdmissionPlan.plan.invalidationPurgeCapture;
  const { captureDigest, ...captureContent } = capture;
  const expectedCaptureDigest = await staticAuthorityPayloadCodec.digestValue({
    domain: "hesperia-static-authority/invalidation-purge-capture",
    version: 1,
    capture: captureContent,
  });

  if (
    captureDigest !== expectedCaptureDigest ||
    capture.scopeKey !== operation.scopeKey ||
    capture.publicationRevision !== acceptedAdmissionPlan.plan.publicationRevision ||
    capture.revisionAuthorityVersion !== acceptedAdmissionPlan.plan.revisionAuthorityVersion ||
    capture.scopeFence !== acceptedAdmissionPlan.plan.expectedFence ||
    capture.candidateId !== acceptedAdmissionPlan.plan.candidateId ||
    capture.expectedCandidateVersion !==
      acceptedAdmissionPlan.plan.candidateEffect.expectedCandidateVersion ||
    !sameRef(capture.linkedPreparation, acceptedAdmissionPlan.plan.admissionPreparation) ||
    !sameRef(capture.selectorManifest, operation.selectorManifest) ||
    capture.completedPageCount < 1 ||
    !Number.isSafeInteger(capture.completedPageCount) ||
    !Number.isSafeInteger(capture.scannedPointerCount) ||
    capture.scannedPointerCount < 0 ||
    capture.enumerationDigest.length === 0
  )
    return { kind: "mismatch" };

  if (
    (resources.provider === "vercel") !== (input.finalizedTagFacts !== null) ||
    (input.finalizedTagFacts !== null &&
      input.finalizedTagFacts.length !== capture.generations.length)
  )
    return { kind: "mismatch" };

  const targetSet = new Set<string>();

  for (let generationIndex = 0; generationIndex < capture.generations.length; generationIndex++) {
    const generation = capture.generations[generationIndex]!;
    const artifacts = generation.artifacts;

    if (
      !sameData(artifacts.tags, generation.finalizedTags) ||
      generation.matchingSelectorDigests.length === 0 ||
      new Set(generation.matchingSelectorDigests).size !== generation.matchingSelectorDigests.length
    )
      return { kind: "mismatch" };

    if (resources.provider === "vercel") {
      const capturedFacts = input.finalizedTagFacts![generationIndex]!;

      if (
        !sameRef(capturedFacts.ref, generation.rawTagFacts) ||
        !sameRef(generation.finalizedTags.rawTags, generation.rawTagFacts) ||
        capturedFacts.content.variantId !== generation.variantId ||
        capturedFacts.content.pageId !== generation.finalizedTags.pageId
      )
        return { kind: "mismatch" };

      const tagSeal = await staticAuthorityPayloadCodec.encode(
        "raw-finalized-tags",
        capturedFacts.content,
      );

      if (
        tagSeal.digest !== generation.rawTagFacts.digest ||
        tagSeal.bytes.byteLength !== generation.rawTagFacts.byteLength ||
        generation.rawTagFacts.objectKey !==
          staticAuthorityPayloadCodec.deriveObjectKey(
            operation.scopeKey,
            "raw-finalized-tags",
            tagSeal.digest,
          )
      )
        return { kind: "mismatch" };

      const tags = capturedFacts.content.tags;

      if (
        new Set(tags).size !== tags.length ||
        tags.some((tag, index) => {
          const previous = index > 0 ? tags[index - 1] : undefined;

          return !tag || (index > 0 && (previous === undefined || previous >= tag));
        })
      )
        return { kind: "mismatch" };

      for (const tag of tags) targetSet.add(tag);
      continue;
    }

    const published =
      artifacts.kind === "resumable-document"
        ? [artifacts.document, artifacts.navigation]
        : artifacts.kind === "server-only-document"
          ? [artifacts.document]
          : [artifacts.responseBody];

    for (const body of published) {
      const expectedOrigin = deriveArtifactOriginKey(
        operation.scopeKey,
        body.source,
        artifacts.metadata,
      );

      if (body.originKey !== expectedOrigin) return { kind: "mismatch" };
      targetSet.add(artifactCachePath(body.originKey));
    }
  }

  const targets = [...targetSet].sort();

  if (
    targets.some((target, index) => {
      const previous = index > 0 ? targets[index - 1] : undefined;

      return !target || (index > 0 && (previous === undefined || previous >= target));
    })
  )
    return { kind: "mismatch" };

  const effects: InvalidationPurgeExpectedEffect[] = [];

  for (let index = 0; index < targets.length; index += 100) {
    const exactTargets = Object.freeze(targets.slice(index, index + 100));
    const batchDigest = await staticAuthorityPayloadCodec.digestValue({
      domain: "hesperia-static-authority/invalidation-purge-batch",
      version: 1,
      provider: resources.provider,
      scopeKey: operation.scopeKey,
      operationId: operation.operationId,
      attemptId: attempt.attemptId,
      phase: attempt.kind,
      exactTargets,
    });
    const slot = stableId("invalidation-purge-batch-slot", [
      operation.scopeKey,
      operation.operationId,
      attempt.attemptId,
      attempt.kind,
      String(index / 100),
      batchDigest,
    ]);
    const address: ExternalStepAddress = {
      operationId: operation.operationId,
      attemptId: attempt.attemptId,
      phase: attempt.kind,
      action: "cdn-purge",
      slot,
    };
    const stepId = stableId("external-step", [
      operation.scopeKey,
      address.operationId,
      address.attemptId,
      address.phase,
      address.action,
      address.slot,
    ]);
    const callerReference =
      resources.provider === "aws"
        ? stableId("aws-invalidation-caller-reference", [
            operation.scopeKey,
            operation.operationId,
            attempt.attemptId,
            attempt.kind,
            batchDigest,
          ])
        : null;
    const request: ProviderActionRequest = Object.freeze(
      resources.provider === "aws"
        ? {
            kind: "cdn-purge-aws" as const,
            exactTargets,
            callerReference: callerReference!,
            batchDigest,
          }
        : resources.provider === "cloudflare"
          ? { kind: "cdn-purge-cloudflare" as const, exactTargets, stepId, batchDigest }
          : { kind: "cdn-purge-vercel" as const, exactTargets, stepId, batchDigest },
    );
    const requestSeal = await staticAuthorityPayloadCodec.encode("provider-request", request);
    const requestRef: ProviderRequestRef = {
      kind: "provider-request",
      objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
        operation.scopeKey,
        "provider-request",
        requestSeal.digest,
      ),
      digest: requestSeal.digest,
      byteLength: requestSeal.bytes.byteLength,
    };
    const exactTargetDigest = await staticAuthorityPayloadCodec.digestValue(request);
    const identity = deriveExternalStepPreparationIdentity({
      scopeKey: operation.scopeKey,
      stepId,
    });

    effects.push(
      Object.freeze({
        provider: resources.provider,
        address,
        exactTargets,
        batchDigest,
        stepId,
        preparationTransitionId: identity.transitionId,
        firstPreparationCommitAttemptId: identity.commitAttemptId,
        callerReference,
        request,
        requestRef,
        requestBytes: requestSeal.bytes.slice(),
        exactTargetDigest,
        fixedDeadline: acceptedOperationClock.content.fixedDeadline,
      }),
    );
  }

  return {
    kind: "complete",
    scopeKey: operation.scopeKey,
    operationId: operation.operationId,
    attemptId: attempt.attemptId,
    phase: attempt.kind,
    acceptedAdmissionPlanRef,
    captureDigest,
    captureScopeFence: capture.scopeFence,
    completedPageCount: capture.completedPageCount,
    scannedPointerCount: capture.scannedPointerCount,
    enumerationDigest: capture.enumerationDigest,
    targets: Object.freeze(targets),
    effects: Object.freeze(effects),
  };
}
async function projectInvalidationPurgeExpectedEffects(
  input: InvalidationPurgeExpectedEffectsProjectionInput,
): Promise<InvalidationPurgeExpectedEffectsProjectionResult> {
  return deriveInvalidationPurgeExpectedEffects(input);
}
function sameByteSequence(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;

  for (let index = 0; index < left.byteLength; index++)
    if (left[index] !== right[index]) return false;

  return true;
}
function sameStrongReadFence(read: InvalidationPurgeStrongRead, fence: number): boolean {
  return (
    read.page.consistency === "single-region-strong" &&
    Number.isSafeInteger(read.page.fence) &&
    read.page.fence === fence
  );
}
function scopeFenceFromStrongRead(
  read: InvalidationPurgeStrongRead,
  scopeKey: ScopeKey,
): number | null {
  if (
    read.query.kind !== "scope-fence" ||
    read.query.scopeKey !== scopeKey ||
    read.page.consistency !== "single-region-strong" ||
    !Number.isSafeInteger(read.page.fence) ||
    read.page.nextCursor !== null ||
    read.page.rows.length !== 1
  )
    return null;

  const row = read.page.rows[0]!;

  if (!("fence" in row) || "scheduleVersion" in row) return null;
  const fenceRow = row as import("./static-authority-types.ts").ScopeFenceRow;

  if (
    fenceRow.scopeKey !== scopeKey ||
    fenceRow.fence !== read.page.fence ||
    !Number.isSafeInteger(fenceRow.fence) ||
    fenceRow.fence < 1 ||
    !Number.isSafeInteger(fenceRow.rowVersion) ||
    fenceRow.rowVersion < 1 ||
    !sameData(row, { scopeKey, fence: fenceRow.fence, rowVersion: fenceRow.rowVersion })
  )
    return null;

  return fenceRow.fence;
}
async function storedPurgePreparationMatches(input: {
  readonly effect: InvalidationPurgeExpectedEffect;
  readonly scopeKey: ScopeKey;
  readonly operationId: string;
  readonly captureScopeFence: number;
  readonly acceptedClock: AcceptedClockBinding;
  readonly currentFence: number;
  readonly marker: import("./static-authority-types.ts").CommitAttemptRow;
  readonly plan: AuthorityCommitPlan;
}): Promise<boolean> {
  const {
    effect,
    scopeKey,
    operationId,
    captureScopeFence,
    acceptedClock,
    currentFence,
    marker,
    plan,
  } = input;

  if (
    plan.kind !== "transition" ||
    plan.scopeKey !== scopeKey ||
    plan.commitAttemptId !== effect.firstPreparationCommitAttemptId ||
    plan.transitionId !== effect.preparationTransitionId ||
    plan.exclusion.reason !== "conditional-resolution" ||
    plan.doAlarmEffect !== null ||
    plan.plan.kind !== "prepare-external-step" ||
    plan.plan.stepId !== effect.stepId ||
    !sameData(plan.plan.address, effect.address) ||
    !sameRef(plan.plan.exactRequest, effect.requestRef) ||
    plan.plan.exactTargetDigest !== effect.exactTargetDigest ||
    plan.plan.regenerationRequestAnchor !== null ||
    plan.plan.fixedDeadline === null ||
    !sameInstant(plan.plan.fixedDeadline, effect.fixedDeadline) ||
    plan.plan.expectedRowVersion !== null ||
    plan.plan.candidateCondition !== null ||
    plan.plan.commitAttemptId !== effect.firstPreparationCommitAttemptId ||
    plan.plan.transitionId !== effect.preparationTransitionId ||
    plan.plan.preparedAt.epochMs < acceptedClock.acceptedAt.epochMs ||
    plan.plan.preparedAt.epochMs >= acceptedClock.fixedDeadline.epochMs ||
    plan.plan.preparedAt.observationId !== "external-step-prepared/" + effect.stepId ||
    !Number.isSafeInteger(plan.plan.expectedFence) ||
    plan.plan.expectedFence < captureScopeFence ||
    plan.plan.expectedFence > currentFence ||
    marker.scopeKey !== scopeKey ||
    marker.commitAttemptId !== effect.firstPreparationCommitAttemptId ||
    marker.transitionId !== effect.preparationTransitionId ||
    marker.expectedFence !== plan.plan.expectedFence ||
    !sameRef(marker.plan, {
      kind: "authority-commit-plan",
      objectKey: deriveAuthorityCommitPlanKey(scopeKey, plan.commitAttemptId),
      digest: marker.plan.digest,
      byteLength: marker.plan.byteLength,
    }) ||
    marker.exactPlanDigest !== marker.plan.digest ||
    !Number.isSafeInteger(marker.rowVersion) ||
    marker.rowVersion < 1 ||
    marker.expectedConditionsDigest !== plan.expectedConditionsDigest
  )
    return false;

  const encoded = await staticAuthorityPayloadCodec.encode("authority-commit-plan", plan);

  if (
    encoded.digest !== marker.exactPlanDigest ||
    encoded.bytes.byteLength !== marker.plan.byteLength ||
    marker.plan.objectKey !== deriveAuthorityCommitPlanKey(scopeKey, plan.commitAttemptId) ||
    (await deriveAuthorityExpectedConditionsDigest(plan)) !== marker.expectedConditionsDigest
  )
    return false;

  if (marker.status === "prepared")
    return (
      marker.rowVersion === 1 && marker.positiveReceipt === null && marker.negativeReceipt === null
    );

  if (marker.status === "excluded")
    return (
      marker.rowVersion === 2 &&
      marker.positiveReceipt === null &&
      marker.negativeReceipt !== null &&
      marker.negativeReceipt.rowVersion === marker.rowVersion &&
      validateCommitExclusionReceipt(
        plan,
        marker.plan,
        marker.exactPlanDigest,
        marker.negativeReceipt,
        marker.negativeReceipt.resultingFence === marker.expectedFence ? undefined : currentFence,
      )
    );

  const receipt = marker.positiveReceipt;

  return (
    marker.status === "applied" &&
    marker.rowVersion === 2 &&
    marker.negativeReceipt === null &&
    receipt !== null &&
    "status" in receipt &&
    "candidateMutation" in receipt &&
    receipt.status === "applied" &&
    receipt.operationId === operationId &&
    receipt.commitAttemptId === marker.commitAttemptId &&
    receipt.transitionId === marker.transitionId &&
    receipt.candidateMutation === null &&
    sameRef(receipt.plan, marker.plan) &&
    receipt.exactPlanDigest === marker.exactPlanDigest &&
    receipt.rowVersion === marker.rowVersion &&
    receipt.resultingFence === marker.expectedFence
  );
}
async function matchStoredInvalidationPurgePreparation(
  input: StoredInvalidationPurgePreparationMatchInput,
): Promise<StoredInvalidationPurgePreparationMatchResult> {
  const projected = await projectInvalidationPurgeExpectedEffects(input.projectionInput);

  if (projected.kind !== "complete") return { kind: "mismatch" };
  const currentFence = scopeFenceFromStrongRead(input.currentScopeRead, projected.scopeKey);
  const markerQuery = input.markerRead.query;

  if (
    currentFence === null ||
    markerQuery.kind !== "commit-attempt" ||
    markerQuery.scopeKey !== projected.scopeKey ||
    !sameStrongReadFence(input.markerRead, currentFence) ||
    input.markerRead.page.nextCursor !== null ||
    input.markerRead.page.rows.length > 1
  )
    return { kind: "mismatch" };

  const effect = projected.effects.find(
    (item) => item.firstPreparationCommitAttemptId === markerQuery.commitAttemptId,
  );

  if (!effect) return { kind: "mismatch" };

  if (input.markerRead.page.rows.length === 0)
    return input.plan === null ? { kind: "absent" } : { kind: "mismatch" };

  const marker = input.markerRead.page.rows[0]!;

  if (
    !staticAuthorityPayloadCodec.isCommitAttemptRow(marker) ||
    input.plan === null ||
    !(await storedPurgePreparationMatches({
      effect,
      scopeKey: projected.scopeKey,
      operationId: projected.operationId,
      captureScopeFence: projected.captureScopeFence,
      acceptedClock: input.projectionInput.acceptedOperationClock.content,
      currentFence,
      marker,
      plan: input.plan,
    }))
  )
    return { kind: "mismatch" };

  return { kind: "matched", effect, marker, plan: input.plan };
}
async function purgeReceiptContentMatches(
  scopeKey: ScopeKey,
  effect: InvalidationPurgeExpectedEffect,
  configuration: StaticProviderConfiguration,
  read: InvalidationPurgeStepSettlementRead["receiptRead"],
): Promise<boolean> {
  if (read === null) return false;
  if (read.ref.kind !== "provider-receipt") return false;
  const encoded = await staticAuthorityPayloadCodec.encode("provider-receipt", read.content);

  if (
    encoded.digest !== read.ref.digest ||
    encoded.bytes.byteLength !== read.ref.byteLength ||
    read.ref.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(scopeKey, "provider-receipt", encoded.digest)
  )
    return false;

  const receipt = read.content;

  if (receipt.kind === "provider-failure") return receipt.code.length > 0;

  if (effect.provider === "aws")
    return (
      configuration.resources.provider === "aws" &&
      ((receipt.kind === "cdn-invalidation-accepted" &&
        receipt.distributionId === configuration.resources.cloudFrontDistributionId &&
        receipt.callerReference === effect.callerReference &&
        receipt.batchDigest === effect.batchDigest) ||
        (receipt.kind === "cdn-invalidation-completed" &&
          receipt.distributionId === configuration.resources.cloudFrontDistributionId &&
          receipt.callerReference === effect.callerReference))
    );

  if (effect.provider === "cloudflare")
    return (
      configuration.resources.provider === "cloudflare" &&
      receipt.kind === "cloudflare-purge-confirmed" &&
      receipt.accountId === configuration.resources.accountId &&
      receipt.stepId === effect.stepId &&
      receipt.batchDigest === effect.batchDigest
    );

  return (
    configuration.resources.provider === "vercel" &&
    receipt.kind === "vercel-purge-accepted" &&
    receipt.deploymentId === configuration.resources.deploymentId &&
    receipt.stepId === effect.stepId &&
    receipt.batchDigest === effect.batchDigest
  );
}
async function purgeObservationContentMatches(
  scopeKey: ScopeKey,
  effect: InvalidationPurgeExpectedEffect,
  read: InvalidationPurgeStepSettlementRead["observationRead"],
): Promise<boolean> {
  if (read === null || read.ref.kind !== "provider-observation") return false;
  const encoded = await staticAuthorityPayloadCodec.encode("provider-observation", read.content);

  return (
    encoded.digest === read.ref.digest &&
    encoded.bytes.byteLength === read.ref.byteLength &&
    read.ref.objectKey ===
      staticAuthorityPayloadCodec.deriveObjectKey(
        scopeKey,
        "provider-observation",
        encoded.digest,
      ) &&
    read.content.stepId === effect.stepId
  );
}
async function resolveInvalidationPurgeStepOutcome(input: {
  readonly effect: InvalidationPurgeExpectedEffect;
  readonly read: InvalidationPurgeStepSettlementRead;
  readonly projection: Extract<
    InvalidationPurgeExpectedEffectsProjectionResult,
    { readonly kind: "complete" }
  >;
  readonly configuration: StaticProviderConfiguration;
  readonly acceptedClock: AcceptedClockBinding;
  readonly settledAt: PolicyInstant;
  readonly currentFence: number;
}): Promise<
  | {
      readonly kind: "complete";
      readonly outcome: import("./static-authority-types.ts").ExternalStepOutcome;
    }
  | { readonly kind: "incomplete" | "mismatch" }
> {
  const { effect, read, projection, configuration, acceptedClock, settledAt, currentFence } = input;

  if (
    read.externalStepRead.query.kind !== "external-step" ||
    read.externalStepRead.query.scopeKey !== projection.scopeKey ||
    read.externalStepRead.query.stepId !== effect.stepId ||
    !sameStrongReadFence(read.externalStepRead, currentFence) ||
    read.externalStepRead.page.nextCursor !== null ||
    read.externalStepRead.page.rows.length > 1 ||
    read.preparationMarkerRead.query.kind !== "commit-attempt" ||
    read.preparationMarkerRead.query.scopeKey !== projection.scopeKey ||
    read.preparationMarkerRead.query.commitAttemptId !== effect.firstPreparationCommitAttemptId ||
    !sameStrongReadFence(read.preparationMarkerRead, currentFence) ||
    read.preparationMarkerRead.page.nextCursor !== null ||
    read.preparationMarkerRead.page.rows.length > 1
  )
    return { kind: "mismatch" };

  const externalValue = read.externalStepRead.page.rows[0] ?? null;
  const external =
    externalValue !== null && "stepId" in externalValue ? (externalValue as ExternalStepRow) : null;

  if (externalValue !== null && external === null) return { kind: "mismatch" };
  const markerValue = read.preparationMarkerRead.page.rows[0] ?? null;
  const marker =
    markerValue !== null && staticAuthorityPayloadCodec.isCommitAttemptRow(markerValue)
      ? markerValue
      : null;

  if (markerValue !== null && marker === null) return { kind: "mismatch" };
  if ((marker === null) !== (read.preparationPlan === null)) return { kind: "mismatch" };
  let markerStatus: "absent" | "prepared" | "applied" | "excluded" = "absent";

  if (marker !== null) {
    if (
      !(await storedPurgePreparationMatches({
        effect,
        scopeKey: projection.scopeKey,
        operationId: projection.operationId,
        captureScopeFence: projection.captureScopeFence,
        acceptedClock,
        currentFence,
        marker,
        plan: read.preparationPlan!,
      }))
    )
      return { kind: "mismatch" };

    markerStatus = marker.status;

    if (read.requestRead !== null) {
      const requestSeal = await staticAuthorityPayloadCodec.encode(
        "provider-request",
        read.requestRead.content,
      );

      if (
        !sameRef(read.requestRead.ref, effect.requestRef) ||
        !sameData(read.requestRead.content, effect.request) ||
        requestSeal.digest !== effect.requestRef.digest ||
        requestSeal.bytes.byteLength !== effect.requestRef.byteLength ||
        read.requestRead.ref.objectKey !== effect.requestRef.objectKey ||
        !sameByteSequence(requestSeal.bytes, read.requestRead.bytes)
      )
        return { kind: "mismatch" };
    }
  } else if (
    read.requestRead !== null ||
    read.receiptRead !== null ||
    read.observationRead !== null
  ) {
    return { kind: "mismatch" };
  }

  if (external === null) {
    if (markerStatus === "applied") return { kind: "mismatch" };
    if (markerStatus === "prepared") return { kind: "incomplete" };
    if (settledAt.epochMs < effect.fixedDeadline.epochMs) return { kind: "incomplete" };

    if (
      read.receiptRead !== null ||
      read.observationRead !== null ||
      (markerStatus === "absent" && read.requestRead !== null)
    )
      return { kind: "mismatch" };

    return {
      kind: "complete",
      outcome: {
        stepId: effect.stepId,
        state: "timed-out",
        exactReceipt: null,
        exactObservation: null,
      },
    };
  }

  const preparationPlan = read.preparationPlan?.plan;

  if (
    (markerStatus !== "applied" && markerStatus !== "excluded") ||
    !preparationPlan ||
    !("kind" in preparationPlan) ||
    preparationPlan.kind !== "prepare-external-step" ||
    !sameData(external.address, effect.address) ||
    external.stepId !== effect.stepId ||
    !sameRef(external.exactRequest, effect.requestRef) ||
    external.exactTargetDigest !== effect.exactTargetDigest ||
    external.fixedDeadline === null ||
    !sameInstant(external.fixedDeadline, effect.fixedDeadline) ||
    external.preparation.transitionId !== effect.preparationTransitionId ||
    external.preparation.commitAttemptId !== effect.firstPreparationCommitAttemptId ||
    !sameRef(external.preparation.plan, marker!.plan) ||
    external.preparation.exactPlanDigest !== marker!.exactPlanDigest ||
    external.preparation.preparationRowVersion !== 1 ||
    !sameInstant(external.preparedAt, preparationPlan.preparedAt)
  )
    return { kind: "mismatch" };

  if (read.requestRead !== null) {
    const requestSeal = await staticAuthorityPayloadCodec.encode(
      "provider-request",
      read.requestRead.content,
    );

    if (
      !sameRef(read.requestRead.ref, effect.requestRef) ||
      !sameData(read.requestRead.content, effect.request) ||
      requestSeal.digest !== effect.requestRef.digest ||
      requestSeal.bytes.byteLength !== effect.requestRef.byteLength ||
      read.requestRead.ref.objectKey !== effect.requestRef.objectKey ||
      !sameByteSequence(requestSeal.bytes, read.requestRead.bytes)
    )
      return { kind: "mismatch" };
  }

  if (markerStatus === "excluded") {
    if (
      external.state !== "excluded" ||
      external.receipt !== null ||
      external.observation !== null ||
      read.receiptRead !== null ||
      read.observationRead !== null
    )
      return { kind: "mismatch" };

    return settledAt.epochMs >= effect.fixedDeadline.epochMs
      ? {
          kind: "complete",
          outcome: {
            stepId: effect.stepId,
            state: "timed-out",
            exactReceipt: null,
            exactObservation: null,
          },
        }
      : { kind: "incomplete" };
  }

  if (external.receipt !== null) {
    if (
      read.receiptRead === null ||
      !sameRef(external.receipt, read.receiptRead.ref) ||
      !(await purgeReceiptContentMatches(
        projection.scopeKey,
        effect,
        configuration,
        read.receiptRead,
      ))
    )
      return { kind: "mismatch" };
  } else if (read.receiptRead !== null) return { kind: "mismatch" };

  if (external.observation !== null) {
    if (
      read.observationRead === null ||
      !sameRef(external.observation, read.observationRead.ref) ||
      !(await purgeObservationContentMatches(projection.scopeKey, effect, read.observationRead))
    )
      return { kind: "mismatch" };
  } else if (read.observationRead !== null) return { kind: "mismatch" };

  const receipt = read.receiptRead?.content ?? null;
  const observation = read.observationRead?.content ?? null;

  if (
    receipt?.kind === "cdn-invalidation-completed" &&
    receipt.completedAt.epochMs > settledAt.epochMs
  )
    return { kind: "mismatch" };

  if (
    observation !== null &&
    (observation.observedAt.epochMs > settledAt.epochMs ||
      external.state === "prepared" ||
      external.state === "excluded")
  )
    return { kind: "mismatch" };

  if (receipt !== null) {
    if (external.state !== "observed") return { kind: "mismatch" };

    if (receipt.kind === "provider-failure" && receipt.observedAt.epochMs > settledAt.epochMs)
      return { kind: "mismatch" };

    return {
      kind: "complete",
      outcome: {
        stepId: effect.stepId,
        state: receipt.kind === "provider-failure" ? "confirmed-failure" : "confirmed-success",
        exactReceipt: read.receiptRead!.ref,
        exactObservation: null,
      },
    };
  }

  if (observation !== null) {
    if (observation.kind === "deadline-expired-before-handoff") {
      if (
        !sameInstant(observation.deadline, effect.fixedDeadline) ||
        observation.observedAt.epochMs > settledAt.epochMs ||
        settledAt.epochMs < effect.fixedDeadline.epochMs ||
        observation.regenerationRequestAnchor !== null ||
        external.state === "prepared" ||
        external.state === "excluded"
      )
        return { kind: "mismatch" };

      return {
        kind: "complete",
        outcome: {
          stepId: effect.stepId,
          state: "timed-out",
          exactReceipt: null,
          exactObservation: read.observationRead!.ref,
        },
      };
    }

    return {
      kind: "complete",
      outcome: {
        stepId: effect.stepId,
        state: "unknown",
        exactReceipt: null,
        exactObservation: read.observationRead!.ref,
      },
    };
  }

  if (external.state === "prepared") {
    if (settledAt.epochMs >= effect.fixedDeadline.epochMs)
      return {
        kind: "complete",
        outcome: {
          stepId: effect.stepId,
          state: "timed-out",
          exactReceipt: null,
          exactObservation: null,
        },
      };

    return { kind: "incomplete" };
  }

  return { kind: "incomplete" };
}
async function deriveRequiredPurgeInvalidationSettlement(
  input: Omit<RequiredPurgeInvalidationSettlementBuildInput, "settlementClockObservation">,
  settlementClockObservation: ClockObservation | null,
): Promise<RequiredPurgeInvalidationSettlementBuildResult> {
  const projectionInput = input.projectionInput;
  const projected = await projectInvalidationPurgeExpectedEffects(projectionInput);

  if (projected.kind !== "complete") return { kind: "mismatch" };
  const { operation, attempt, canonicalIntent, canonicalIntentRef, acceptedOperationClock } =
    projectionInput;
  const currentFence = scopeFenceFromStrongRead(input.currentScopeRead, projected.scopeKey);

  if (
    currentFence === null ||
    input.currentJoinRead.query.kind !== "join-live" ||
    input.currentJoinRead.query.scopeKey !== projected.scopeKey ||
    input.currentJoinRead.query.operationId !== projected.operationId ||
    input.currentJoinRead.query.attemptId !== projected.attemptId ||
    !sameStrongReadFence(input.currentJoinRead, currentFence) ||
    input.currentJoinRead.page.nextCursor !== null ||
    input.currentJoinRead.page.rows.length !== 2 ||
    input.currentJoinRead.page.rows.filter((row) => sameData(row, operation)).length !== 1 ||
    input.currentJoinRead.page.rows.filter((row) => sameData(row, attempt)).length !== 1 ||
    !settlementOwnershipMatches(operation, attempt) ||
    projected.captureScopeFence > currentFence ||
    input.activationPlan.kind !== "transition" ||
    input.activationPlan.scopeKey !== operation.scopeKey ||
    input.activationPlan.plan.kind !== "activate-selector" ||
    input.activationPlan.plan.operationId !== operation.operationId ||
    !sameRef(input.activationPlan.plan.selectorSet, operation.selectorManifest) ||
    !Number.isSafeInteger(input.activationPlan.plan.expectedFence) ||
    input.activationPlan.plan.expectedFence < projected.captureScopeFence ||
    input.activationPlan.plan.verification.fence !== input.activationPlan.plan.expectedFence ||
    input.activationReceipt.status !== "applied" ||
    input.activationReceipt.operationId !== operation.operationId ||
    input.activationReceipt.commitAttemptId !== input.activationPlan.commitAttemptId ||
    input.activationReceipt.transitionId !== input.activationPlan.transitionId ||
    input.activationReceipt.candidateMutation !== null ||
    !Number.isSafeInteger(input.activationReceipt.resultingFence) ||
    input.activationReceipt.resultingFence !== input.activationPlan.plan.expectedFence + 1 ||
    input.activationReceipt.resultingFence > currentFence ||
    (settlementClockObservation !== null &&
      (settlementClockObservation.clockId !== "trusted-local-policy-clock" ||
        !Number.isSafeInteger(settlementClockObservation.observedAt) ||
        settlementClockObservation.observedAt !== input.settledAt.epochMs)) ||
    !Number.isSafeInteger(input.settledAt.epochMs) ||
    input.settledAt.epochMs < acceptedOperationClock.content.acceptedAt.epochMs ||
    input.settledAt.observationId.length === 0 ||
    (projected.targets.length === 0) !== (projected.effects.length === 0) ||
    input.stepReads.length !== projected.effects.length
  )
    return { kind: "mismatch" };

  const intentSeal = await staticAuthorityPayloadCodec.encode("canonical-intent", canonicalIntent);

  if (
    intentSeal.digest !== canonicalIntentRef.digest ||
    intentSeal.bytes.byteLength !== canonicalIntentRef.byteLength ||
    canonicalIntentRef.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        operation.scopeKey,
        "canonical-intent",
        intentSeal.digest,
      )
  )
    return { kind: "mismatch" };

  const activationSeal = await staticAuthorityPayloadCodec.encode(
    "authority-commit-plan",
    input.activationPlan,
  );

  if (
    activationSeal.digest !== input.activationReceipt.exactPlanDigest ||
    activationSeal.digest !== input.activationReceipt.plan.digest ||
    activationSeal.bytes.byteLength !== input.activationReceipt.plan.byteLength ||
    input.activationReceipt.plan.kind !== "authority-commit-plan" ||
    input.activationReceipt.plan.objectKey !==
      deriveAuthorityCommitPlanKey(operation.scopeKey, input.activationReceipt.commitAttemptId)
  )
    return { kind: "mismatch" };

  const sourceFence = input.currentScopeRead.page.fence;
  const outcomeRows: import("./static-authority-types.ts").ExternalStepOutcome[] = [];

  for (let index = 0; index < projected.effects.length; index++) {
    const resolved = await resolveInvalidationPurgeStepOutcome({
      effect: projected.effects[index]!,
      read: input.stepReads[index]!,
      projection: projected,
      configuration: projectionInput.configuration,
      acceptedClock: acceptedOperationClock.content,
      settledAt: input.settledAt,
      currentFence: sourceFence,
    });

    if (resolved.kind !== "complete") return { kind: resolved.kind };
    outcomeRows.push(resolved.outcome);
  }

  if (
    projected.effects.length === 0 &&
    (operation.phase === "revoked" || attempt.phase === "revoked") &&
    input.settledAt.epochMs < acceptedOperationClock.content.fixedDeadline.epochMs
  )
    return { kind: "mismatch" };

  const frozenInput: FrozenOutcomeBuildInput = {
    operationId: operation.operationId,
    attemptId: attempt.attemptId,
    attemptKind: attempt.kind,
    settledAt: input.settledAt,
    expectedStepIds: projected.effects.map((effect) => effect.stepId),
    steps: outcomeRows,
  };

  if (projected.effects.length === 0) noPurgeFrozenOutcomeInputCapabilities.add(frozenInput);
  const frozen = await buildFrozenOutcomeSet(operation.scopeKey, frozenInput);

  if (frozen.kind !== "ready") return { kind: "mismatch" };
  requiredPurgeFrozenOutcomeCapabilities.set(frozen.content, {
    scopeKey: operation.scopeKey,
    operationId: operation.operationId,
    attemptId: attempt.attemptId,
    expectedStepIds: Object.freeze(projected.effects.map((effect) => effect.stepId).sort()),
    outcomesDigest: frozen.ref.digest,
  });
  const settlement = await buildAttemptSettlementPlan({
    operation,
    attempt,
    outcomesRef: frozen.ref,
    outcomes: frozen.content,
    settledAt: input.settledAt,
    commitAttemptId: input.commitAttemptId,
  });
  let plan: OperationTransitionPlan;

  if (
    settlement.kind === "ready" &&
    (settlement.plan.kind === "settle-initial" || settlement.plan.kind === "settle-recovery")
  ) {
    plan = { ...settlement.plan, selectorActivationReceipt: input.activationReceipt };
  } else if (settlement.kind === "timeout-required") {
    const timeout = await buildTimeoutAttemptPlan({
      operation,
      attempt,
      outcomesRef: frozen.ref,
      outcomes: frozen.content,
      observedAt: input.settledAt,
      commitAttemptId: input.commitAttemptId,
    });

    if (timeout.kind !== "ready" || timeout.plan.kind !== "timeout-attempt")
      return { kind: "mismatch" };

    plan = { ...timeout.plan, selectorActivationReceipt: input.activationReceipt };
  } else return { kind: "mismatch" };

  const sealed = await sealAuthorityTransitionCommitPlan({
    scopeKey: operation.scopeKey,
    plan,
    exclusionReason: "conditional-resolution",
    doAlarmEffect: null,
  });

  return {
    kind: "ready",
    expectedEffects: projected,
    outcomesRef: frozen.ref,
    outcomes: frozen.content,
    outcomesBytes: frozen.bytes,
    plan,
    sealedPlanRef: sealed.ref,
    sealedPlan: sealed.content,
    sealedPlanBytes: sealed.bytes,
  };
}
async function buildInvalidationPurgePreparations(
  input: InvalidationPurgePreparationBuildInput,
): Promise<InvalidationPurgePreparationBuildResult> {
  const { clockObservation, expectedFence, operation, attempt, acceptedOperationClock } = input;
  const projected = await projectInvalidationPurgeExpectedEffects({
    operation,
    attempt,
    canonicalIntentRef: input.canonicalIntentRef,
    canonicalIntent: input.canonicalIntent,
    acceptedAdmissionPlanRef: input.acceptedAdmissionPlanRef,
    acceptedAdmissionPlan: input.acceptedAdmissionPlan,
    acceptedAdmissionReceipt: input.acceptedAdmissionReceipt,
    acceptedOperationClock,
    finalizedTagFacts: input.finalizedTagFacts,
    configuration: input.configuration,
  });

  if (projected.kind !== "complete") return { kind: "mismatch" };
  const operationPhases =
    attempt.kind === "initial"
      ? ["accepted-initial", "initial-working", "waiting-external", "waiting-wake", "index-pending"]
      : ["recovery-working", "waiting-external", "waiting-wake", "index-pending"];
  const attemptPhases =
    attempt.kind === "initial"
      ? ["accepted-initial", "initial-working", "waiting-external", "waiting-wake", "index-pending"]
      : ["recovery-working", "waiting-external", "waiting-wake", "index-pending"];

  if (
    !operationPhases.includes(operation.phase) ||
    !attemptPhases.includes(attempt.phase) ||
    (attempt.kind === "initial"
      ? operation.activeRecoveryAttempt !== null
      : operation.activeRecoveryAttempt !== attempt.attemptId) ||
    operation.phase === "candidate" ||
    operation.phase === "terminal" ||
    operation.phase === "timed-out" ||
    operation.phase === "revoked" ||
    attempt.phase === "terminal" ||
    attempt.phase === "timed-out" ||
    attempt.phase === "revoked" ||
    clockObservation.clockId !== "trusted-local-policy-clock" ||
    !Number.isSafeInteger(clockObservation.observedAt) ||
    clockObservation.observedAt < acceptedOperationClock.content.acceptedAt.epochMs ||
    !Number.isSafeInteger(expectedFence) ||
    expectedFence < projected.captureScopeFence
  )
    return { kind: "mismatch" };

  if (clockObservation.observedAt >= acceptedOperationClock.content.fixedDeadline.epochMs)
    return { kind: "expired" };

  const preparations: InvalidationPurgePreparation[] = [];

  for (const effect of projected.effects) {
    const request = effect.request;

    invalidationPurgeRequestRecords.set(
      request,
      Object.freeze({
        scopeKey: projected.scopeKey,
        operationId: projected.operationId,
        attemptId: projected.attemptId,
        phase: projected.phase,
        provider: effect.provider,
        exactTargets: effect.exactTargets,
        batchDigest: effect.batchDigest,
        stepId: effect.stepId,
        callerReference: effect.callerReference,
      }),
    );
    const prepared = await prepareExternalStep({
      scopeKey: projected.scopeKey,
      address: effect.address,
      request,
      regenerationRequestAnchor: null,
      acceptedOperationClock,
      clockObservation,
      expectedFence,
      expectedRowVersion: null,
      candidateCondition: null,
    });

    if (prepared.kind !== "ready")
      return { kind: prepared.kind === "expired" ? "expired" : "mismatch" };

    if (
      prepared.stepId !== effect.stepId ||
      prepared.requestRef.digest !== effect.requestRef.digest ||
      prepared.requestRef.byteLength !== effect.requestRef.byteLength ||
      prepared.requestRef.objectKey !== effect.requestRef.objectKey ||
      prepared.exactTargetDigest !== effect.exactTargetDigest ||
      prepared.plan.transitionId !== effect.preparationTransitionId ||
      prepared.plan.commitAttemptId !== effect.firstPreparationCommitAttemptId
    )
      return { kind: "mismatch" };

    preparations.push({
      provider: effect.provider,
      exactTargets: effect.exactTargets,
      batchDigest: effect.batchDigest,
      stepId: effect.stepId,
      callerReference: effect.callerReference,
      requestRef: prepared.requestRef,
      requestBytes: prepared.requestBytes,
      exactTargetDigest: prepared.exactTargetDigest,
      plan: prepared.plan,
    });
  }

  return { kind: "ready", targets: projected.targets, preparations };
}
async function buildWakeSettlementEffect(
  input: Omit<WakeScheduleDecisionBuildInput, "resolutions"> & {
    readonly context: ActualExecutionContext;
    readonly handoff: ProviderHandoffProof;
    readonly membership: WakeMembership;
    readonly settlement: OperationTransitionPlan;
  },
): Promise<
  { readonly kind: "ready"; readonly effect: DoAlarmApplyEffect } | { readonly kind: "mismatch" }
> {
  const proof = readProviderHandoffProof(input.context, input.handoff);
  const settlement = input.settlement;

  if (
    !proof ||
    proof.provider !== "cloudflare" ||
    proof.source !== "persisted-wake" ||
    proof.scopeKey !== input.scopeKey ||
    proof.candidateId !== null ||
    proof.evidence.provider !== "cloudflare" ||
    proof.evidence.scheduleVersion !== input.scheduleBefore.row.scheduleVersion ||
    proof.operationId !== input.membership.operationId ||
    proof.attemptId !== input.membership.attemptId ||
    (settlement.kind !== "settle-initial" &&
      settlement.kind !== "settle-recovery" &&
      settlement.kind !== "timeout-attempt") ||
    settlement.operationId !== input.membership.operationId ||
    settlement.attemptId !== input.membership.attemptId
  )
    return { kind: "mismatch" };

  const baseline = await buildWakeScheduleDecisionPlan({
    scopeKey: input.scopeKey,
    expectedFence: input.expectedFence,
    scheduleBefore: input.scheduleBefore,
    pages: input.pages,
    scheduleAfter: input.scheduleAfter,
    resolutions: [],
  });

  if (baseline.kind !== "ready") return { kind: "mismatch" };
  let matched = false;
  let nextAlarmAt: number | null = null;

  for (const entry of input.pages) {
    for (let index = 0; index < entry.page.rows.length; index++) {
      const membership = entry.page.rows[index]!;
      const payload = entry.envelopePayloads[index]!;

      if (sameData(membership, input.membership)) {
        if (
          matched ||
          payload.kind !== "wake" ||
          payload.content.envelopeId !== proof.envelopeId ||
          !sameRef(payload.ref, membership.envelope)
        )
          return { kind: "mismatch" };

        matched = true;
      } else if (nextAlarmAt === null || membership.dueAt < nextAlarmAt) {
        nextAlarmAt = membership.dueAt;
      }
    }
  }

  if (!matched) return { kind: "mismatch" };
  return {
    kind: "ready",
    effect: {
      expectedScheduleVersion: input.scheduleBefore.row.scheduleVersion,
      add: [],
      remove: [proof.envelopeId],
      nextAlarmAt,
    },
  };
}

async function buildCloudflareCandidateWakeEffect(
  input: Omit<WakeScheduleDecisionBuildInput, "resolutions"> & {
    readonly prepared: CandidateCreatePrepared;
  },
): Promise<
  { readonly kind: "ready"; readonly effect: DoAlarmApplyEffect } | { readonly kind: "mismatch" }
> {
  const { prepared } = input;
  const { plan, envelope } = prepared;
  const wake = plan.initialAlarmWake;

  if (
    !wake ||
    plan.scopeKey !== input.scopeKey ||
    plan.expectedFence !== input.expectedFence ||
    !sameWakeMembership(plan.candidate.initialAlarmWake, wake) ||
    !sameRef(wake.envelope, envelope.ref) ||
    !sameRef(plan.candidate.envelope, envelope.ref) ||
    wake.operationId !== plan.candidate.operationId ||
    wake.attemptId !== plan.candidate.initialAttemptId ||
    wake.sequence !== plan.candidate.candidateSequence ||
    wake.rowVersion !== 1 ||
    envelope.content.candidateId !== plan.candidate.candidateId ||
    envelope.content.operationId !== wake.operationId ||
    envelope.content.initialAttemptId !== wake.attemptId ||
    envelope.content.candidateSequence !== wake.sequence ||
    envelope.content.key.scopeKey !== input.scopeKey ||
    !Number.isSafeInteger(wake.dueAt)
  )
    return { kind: "mismatch" };

  const encoded = await staticAuthorityPayloadCodec.encode("admission-candidate", envelope.content);

  if (
    encoded.digest !== envelope.ref.digest ||
    encoded.bytes.byteLength !== envelope.ref.byteLength ||
    envelope.ref.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        input.scopeKey,
        "admission-candidate",
        encoded.digest,
      )
  )
    return { kind: "mismatch" };

  const baseline = await buildWakeScheduleDecisionPlan({ ...input, resolutions: [] });

  if (baseline.kind !== "ready") return { kind: "mismatch" };

  for (const entry of input.pages) {
    for (const payload of entry.envelopePayloads) {
      const id =
        payload.kind === "candidate"
          ? payload.content.candidateEnvelopeId
          : payload.kind === "wake"
            ? payload.content.envelopeId
            : payload.content.deliveryEnvelopeId;

      if (id === envelope.content.candidateEnvelopeId) return { kind: "mismatch" };
    }
  }

  const earliest = baseline.effect.nextAlarmAt;

  return {
    kind: "ready",
    effect: {
      expectedScheduleVersion: input.scheduleBefore.row.scheduleVersion,
      add: [wake],
      remove: [],
      nextAlarmAt: earliest === null ? wake.dueAt : Math.min(earliest, wake.dueAt),
    },
  };
}

async function buildCloudflareAdmissionWakeEffect(
  input: Omit<WakeScheduleDecisionBuildInput, "resolutions"> & {
    readonly context: ActualExecutionContext;
    readonly handoff: ProviderHandoffProof;
    readonly candidate: AdmissionCandidateRow;
    readonly membership: WakeMembership;
    readonly acceptedWake: Awaited<ReturnType<typeof prepareInitialCloudflareWake>> & {
      readonly kind: "ready";
    };
  },
): Promise<
  { readonly kind: "ready"; readonly effect: DoAlarmApplyEffect } | { readonly kind: "mismatch" }
> {
  const proof = readProviderHandoffProof(input.context, input.handoff);
  const { candidate, membership, acceptedWake } = input;

  if (
    !proof ||
    proof.provider !== "cloudflare" ||
    proof.source !== "persisted-wake" ||
    proof.scopeKey !== input.scopeKey ||
    proof.candidateId !== candidate.candidateId ||
    proof.candidateSequence !== candidate.candidateSequence ||
    proof.evidence.provider !== "cloudflare" ||
    proof.evidence.scheduleVersion !== input.scheduleBefore.row.scheduleVersion ||
    !candidate.initialAlarmWake ||
    !sameWakeMembership(candidate.initialAlarmWake, membership) ||
    !proof.candidateEnvelope ||
    !sameRef(proof.candidateEnvelope, membership.envelope) ||
    proof.operationId !== candidate.operationId ||
    proof.attemptId !== candidate.initialAttemptId ||
    candidate.key.scopeKey !== input.scopeKey ||
    candidate.state !== "admission-plan-ready" ||
    candidate.expiry !== null ||
    !candidate.handoffEvidence ||
    candidate.handoffEvidence.provider !== "cloudflare" ||
    candidate.handoffEvidence.envelopeId !== proof.envelopeId ||
    candidate.handoffEvidence.operationId !== candidate.operationId ||
    candidate.handoffEvidence.attemptId !== candidate.initialAttemptId ||
    acceptedWake.membership.operationId !== candidate.operationId ||
    acceptedWake.membership.attemptId !== candidate.initialAttemptId ||
    acceptedWake.envelope.envelopeId === proof.envelopeId
  )
    return { kind: "mismatch" };

  const encodedWake = await staticAuthorityPayloadCodec.encode(
    "wake-envelope",
    acceptedWake.envelope,
  );

  if (
    !sameRef(acceptedWake.envelopeRef, acceptedWake.membership.envelope) ||
    acceptedWake.envelopeRef.digest !== encodedWake.digest ||
    acceptedWake.envelopeRef.byteLength !== encodedWake.bytes.byteLength ||
    acceptedWake.envelopeRef.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        input.scopeKey,
        "wake-envelope",
        encodedWake.digest,
      ) ||
    acceptedWake.envelope.operationId !== candidate.operationId ||
    acceptedWake.envelope.attemptId !== candidate.initialAttemptId ||
    acceptedWake.binding.operationId !== candidate.operationId ||
    acceptedWake.binding.attemptId !== candidate.initialAttemptId ||
    acceptedWake.binding.source !== "initial-admission" ||
    acceptedWake.envelope.envelopeId !==
      stableId("wake-envelope", [
        input.scopeKey,
        candidate.operationId,
        candidate.initialAttemptId,
        "1",
      ]) ||
    acceptedWake.envelope.attemptKind !== "initial" ||
    acceptedWake.envelope.candidate !== null ||
    acceptedWake.envelope.work !== null ||
    acceptedWake.membership.rowVersion !== 1 ||
    acceptedWake.membership.sequence !== 1 ||
    acceptedWake.envelope.dueAt !== acceptedWake.membership.dueAt ||
    acceptedWake.envelope.dueAt !== acceptedWake.binding.acceptedAt.epochMs ||
    acceptedWake.envelope.continuationSequence !== acceptedWake.membership.sequence ||
    !sameAcceptedClockRef(acceptedWake.envelope.acceptedClockBinding, {
      operationId: acceptedWake.binding.operationId,
      attemptId: acceptedWake.binding.attemptId,
      acceptedAt: acceptedWake.binding.acceptedAt,
      fixedDeadline: acceptedWake.binding.fixedDeadline,
      durableRowVersion: 1,
    })
  )
    return { kind: "mismatch" };

  const baseline = await buildWakeScheduleDecisionPlan({ ...input, resolutions: [] });

  if (baseline.kind !== "ready") return { kind: "mismatch" };
  let matched = false;
  let nextAlarmAt = acceptedWake.membership.dueAt;

  for (const entry of input.pages) {
    for (let index = 0; index < entry.page.rows.length; index++) {
      const current = entry.page.rows[index]!;
      const payload = entry.envelopePayloads[index]!;
      const envelopeId =
        payload.kind === "candidate"
          ? payload.content.candidateEnvelopeId
          : payload.kind === "wake"
            ? payload.content.envelopeId
            : payload.content.deliveryEnvelopeId;

      if (sameWakeMembership(current, membership)) {
        if (
          matched ||
          payload.kind !== "candidate" ||
          envelopeId !== proof.envelopeId ||
          !sameRef(payload.ref, candidate.envelope)
        )
          return { kind: "mismatch" };

        matched = true;
      } else {
        if (envelopeId === acceptedWake.envelope.envelopeId) return { kind: "mismatch" };
        if (current.dueAt < nextAlarmAt) nextAlarmAt = current.dueAt;
      }
    }
  }

  if (!matched) return { kind: "mismatch" };
  return {
    kind: "ready",
    effect: {
      expectedScheduleVersion: input.scheduleBefore.row.scheduleVersion,
      add: [acceptedWake.membership],
      remove: [proof.envelopeId],
      nextAlarmAt,
    },
  };
}

async function buildWakeScheduleDecisionPlan(
  input: WakeScheduleDecisionBuildInput,
): Promise<WakeScheduleDecisionBuildResult> {
  const before = input.scheduleBefore.row;
  const after = input.scheduleAfter.row;
  const { scopeKey } = input;

  if (
    !scopeKey ||
    before.scopeKey !== scopeKey ||
    after.scopeKey !== scopeKey ||
    input.scheduleBefore.consistency !== "single-region-strong" ||
    input.scheduleAfter.consistency !== "single-region-strong" ||
    input.scheduleBefore.fence !== input.expectedFence ||
    input.scheduleAfter.fence !== input.expectedFence ||
    !Number.isSafeInteger(before.scheduleVersion) ||
    before.scheduleVersion < 1 ||
    !Number.isSafeInteger(before.rowVersion) ||
    before.rowVersion < 1 ||
    after.scheduleVersion !== before.scheduleVersion ||
    after.rowVersion !== before.rowVersion ||
    after.earliestDueAt !== before.earliestDueAt ||
    !Number.isSafeInteger(input.expectedFence) ||
    input.expectedFence < 1
  )
    return { kind: "mismatch" };

  const all: Array<{
    readonly membership: WakeMembership;
    readonly envelopeId: string;
    readonly operationId: string;
    readonly attemptId: string;
    readonly sequence: number;
    readonly candidateId: string | null;
  }> = [];
  const cursors = new Set<string>();
  let expectedCursor: string | null = null;
  let prior: WakeMembership | null = null;

  for (let pageIndex = 0; pageIndex < input.pages.length; pageIndex++) {
    const entry = input.pages[pageIndex]!;
    const { query, page, envelopePayloads } = entry;

    if (
      query.kind !== "wake-memberships" ||
      query.scopeKey !== scopeKey ||
      query.dueBefore !== Number.MAX_SAFE_INTEGER ||
      query.cursor !== expectedCursor ||
      page.requestCursor !== query.cursor ||
      page.scheduleVersion !== before.scheduleVersion ||
      page.fence !== input.expectedFence ||
      page.consistency !== "single-region-strong" ||
      envelopePayloads.length !== page.rows.length ||
      (page.nextCursor === null && pageIndex !== input.pages.length - 1) ||
      (page.nextCursor !== null &&
        (!page.nextCursor || page.nextCursor === query.cursor || cursors.has(page.nextCursor)))
    )
      return { kind: "mismatch" };

    if (page.nextCursor !== null) cursors.add(page.nextCursor);

    for (let rowIndex = 0; rowIndex < page.rows.length; rowIndex++) {
      const membership = page.rows[rowIndex]!;
      const payload = envelopePayloads[rowIndex]!;

      if (
        !membership.operationId ||
        !membership.attemptId ||
        !Number.isSafeInteger(membership.sequence) ||
        membership.sequence < 1 ||
        !Number.isSafeInteger(membership.rowVersion) ||
        membership.rowVersion < 1 ||
        !Number.isSafeInteger(membership.dueAt) ||
        !membership.envelope ||
        !membership.envelope.objectKey ||
        (prior !== null && compareWakeMembership(prior, membership) > 0)
      )
        return { kind: "mismatch" };

      let facts: {
        readonly envelopeId: string;
        readonly operationId: string;
        readonly attemptId: string;
        readonly sequence: number;
        readonly candidateId: string | null;
      };

      if (payload.kind === "candidate") {
        if (
          membership.envelope.kind !== "admission-candidate" ||
          !sameRef(payload.ref, membership.envelope) ||
          payload.content.operationId !== membership.operationId ||
          payload.content.initialAttemptId !== membership.attemptId ||
          payload.content.candidateSequence !== membership.sequence
        )
          return { kind: "mismatch" };

        const encoded = await staticAuthorityPayloadCodec.encode(
          "admission-candidate",
          payload.content,
        );

        if (
          encoded.digest !== payload.ref.digest ||
          encoded.bytes.byteLength !== payload.ref.byteLength ||
          payload.ref.objectKey !==
            staticAuthorityPayloadCodec.deriveObjectKey(
              scopeKey,
              "admission-candidate",
              encoded.digest,
            )
        )
          return { kind: "mismatch" };

        facts = {
          envelopeId: payload.content.candidateEnvelopeId,
          operationId: payload.content.operationId,
          attemptId: payload.content.initialAttemptId,
          sequence: payload.content.candidateSequence,
          candidateId: payload.content.candidateId,
        };
      } else if (payload.kind === "wake") {
        if (
          membership.envelope.kind !== "wake-envelope" ||
          !sameRef(payload.ref, membership.envelope) ||
          payload.content.operationId !== membership.operationId ||
          payload.content.attemptId !== membership.attemptId ||
          payload.content.continuationSequence !== membership.sequence ||
          payload.content.dueAt !== membership.dueAt
        )
          return { kind: "mismatch" };

        const encoded = await staticAuthorityPayloadCodec.encode("wake-envelope", payload.content);

        if (
          encoded.digest !== payload.ref.digest ||
          encoded.bytes.byteLength !== payload.ref.byteLength ||
          payload.ref.objectKey !==
            staticAuthorityPayloadCodec.deriveObjectKey(scopeKey, "wake-envelope", encoded.digest)
        )
          return { kind: "mismatch" };

        facts = {
          envelopeId: payload.content.envelopeId,
          operationId: payload.content.operationId,
          attemptId: payload.content.attemptId,
          sequence: payload.content.continuationSequence,
          candidateId: null,
        };
      } else {
        if (
          membership.envelope.kind !== "queue-delivery-envelope" ||
          !sameRef(payload.ref, membership.envelope) ||
          payload.content.carrierSequence !== membership.sequence ||
          payload.content.job.kind !== payload.job.kind
        )
          return { kind: "mismatch" };

        const encoded = await staticAuthorityPayloadCodec.encode(
          "queue-delivery-envelope",
          payload.content,
        );

        if (
          encoded.digest !== payload.ref.digest ||
          encoded.bytes.byteLength !== payload.ref.byteLength ||
          payload.ref.objectKey !==
            staticAuthorityPayloadCodec.deriveObjectKey(
              scopeKey,
              "queue-delivery-envelope",
              encoded.digest,
            )
        )
          return { kind: "mismatch" };

        if (payload.job.kind === "candidate") {
          if (
            payload.content.job.kind !== "candidate" ||
            !sameRef(payload.content.job.candidate, payload.job.ref) ||
            payload.job.content.operationId !== membership.operationId ||
            payload.job.content.initialAttemptId !== membership.attemptId
          )
            return { kind: "mismatch" };

          const jobSeal = await staticAuthorityPayloadCodec.encode(
            "admission-candidate",
            payload.job.content,
          );

          if (
            jobSeal.digest !== payload.job.ref.digest ||
            jobSeal.bytes.byteLength !== payload.job.ref.byteLength ||
            payload.job.ref.objectKey !==
              staticAuthorityPayloadCodec.deriveObjectKey(
                scopeKey,
                "admission-candidate",
                jobSeal.digest,
              )
          )
            return { kind: "mismatch" };

          facts = {
            envelopeId: payload.content.deliveryEnvelopeId,
            operationId: payload.job.content.operationId,
            attemptId: payload.job.content.initialAttemptId,
            sequence: payload.content.carrierSequence,
            candidateId: payload.job.content.candidateId,
          };
        } else {
          if (
            payload.content.job.kind !== "accepted-wake" ||
            !sameRef(payload.content.job.wake, payload.job.ref) ||
            payload.job.content.operationId !== membership.operationId ||
            payload.job.content.attemptId !== membership.attemptId
          )
            return { kind: "mismatch" };

          const jobSeal = await staticAuthorityPayloadCodec.encode(
            "wake-envelope",
            payload.job.content,
          );

          if (
            jobSeal.digest !== payload.job.ref.digest ||
            jobSeal.bytes.byteLength !== payload.job.ref.byteLength ||
            payload.job.ref.objectKey !==
              staticAuthorityPayloadCodec.deriveObjectKey(scopeKey, "wake-envelope", jobSeal.digest)
          )
            return { kind: "mismatch" };

          facts = {
            envelopeId: payload.content.deliveryEnvelopeId,
            operationId: payload.job.content.operationId,
            attemptId: payload.job.content.attemptId,
            sequence: payload.content.carrierSequence,
            candidateId: null,
          };
        }
      }

      if (
        !facts.envelopeId ||
        facts.operationId !== membership.operationId ||
        facts.attemptId !== membership.attemptId ||
        all.some((item) => item.envelopeId === facts.envelopeId)
      )
        return { kind: "mismatch" };

      all.push({ membership, ...facts });
      prior = membership;
    }

    expectedCursor = page.nextCursor;
  }

  if (input.pages.length === 0 || expectedCursor !== null) return { kind: "mismatch" };
  const originalEarliest =
    all.length === 0 ? null : Math.min(...all.map((item) => item.membership.dueAt));

  if (before.earliestDueAt !== originalEarliest) return { kind: "mismatch" };
  const removed = new Set<string>();

  for (const resolution of input.resolutions) {
    const current = all.find((item) => sameData(item.membership, resolution.membership));

    if (!current || removed.has(current.envelopeId)) return { kind: "mismatch" };

    if (resolution.kind === "candidate-terminal") {
      if (
        current.candidateId === null ||
        resolution.receipt.terminalCandidate.candidateId !== current.candidateId ||
        resolution.receipt.expiryMutation.candidateId !== current.candidateId ||
        (resolution.receipt.expiryMutation.mutationKind !== "expire-candidate" &&
          resolution.receipt.expiryMutation.mutationKind !== "retire-candidate") ||
        resolution.receipt.closure.row.disposition !== "candidate-expired" ||
        !sameRef(
          resolution.receipt.initialization,
          resolution.receipt.closure.row.initialization,
        ) ||
        resolution.receipt.closure.row.candidateHistory.candidateId !== current.candidateId
      )
        return { kind: "mismatch" };
    } else {
      const plan = resolution.plan;
      const receipt = resolution.receipt;

      if (
        plan.kind !== "transition" ||
        plan.scopeKey !== scopeKey ||
        receipt.status !== "applied" ||
        receipt.commitAttemptId !== plan.commitAttemptId ||
        receipt.transitionId !== plan.transitionId ||
        receipt.operationId !== resolution.membership.operationId ||
        receipt.plan.kind !== "authority-commit-plan" ||
        !sameRef(receipt.plan, {
          kind: "authority-commit-plan",
          objectKey: deriveAuthorityCommitPlanKey(scopeKey, receipt.commitAttemptId),
          digest: receipt.plan.digest,
          byteLength: receipt.plan.byteLength,
        })
      )
        return { kind: "mismatch" };

      const planSeal = await staticAuthorityPayloadCodec.encode("authority-commit-plan", plan);

      if (
        planSeal.digest !== receipt.plan.digest ||
        planSeal.digest !== receipt.exactPlanDigest ||
        planSeal.bytes.byteLength !== receipt.plan.byteLength ||
        receipt.plan.objectKey !==
          deriveAuthorityCommitPlanKey(scopeKey, receipt.commitAttemptId) ||
        !Number.isSafeInteger(receipt.resultingFence) ||
        receipt.resultingFence < 1 ||
        receipt.resultingFence > input.expectedFence
      )
        return { kind: "mismatch" };

      if (resolution.kind === "terminal") {
        if (
          !(
            plan.plan.kind === "settle-initial" ||
            plan.plan.kind === "settle-recovery" ||
            plan.plan.kind === "timeout-attempt" ||
            plan.plan.kind === "revoke-operation"
          ) ||
          plan.plan.operationId !== current.operationId ||
          plan.plan.attemptId !== current.attemptId
        )
          return { kind: "mismatch" };
      } else {
        if (
          plan.plan.kind !== "wake-membership" ||
          plan.plan.operationId !== current.operationId ||
          !sameRef(plan.plan.envelope, resolution.successorMembership.envelope)
        )
          return { kind: "mismatch" };

        const successor = all.find((item) =>
          sameData(item.membership, resolution.successorMembership),
        );

        if (
          !successor ||
          successor.operationId !== current.operationId ||
          successor.envelopeId === current.envelopeId ||
          plan.plan.attemptId !== successor.attemptId ||
          plan.plan.evidence.envelopeId !== successor.envelopeId ||
          plan.plan.evidence.operationId !== successor.operationId ||
          plan.plan.evidence.attemptId !== successor.attemptId ||
          (successor.attemptId === current.attemptId && successor.sequence <= current.sequence)
        )
          return { kind: "mismatch" };
      }
    }

    removed.add(current.envelopeId);
  }

  const retained = all.filter((item) => !removed.has(item.envelopeId));
  const nextAlarmAt =
    retained.length === 0 ? null : Math.min(...retained.map((item) => item.membership.dueAt));
  const effect: DoAlarmApplyEffect = {
    expectedScheduleVersion: before.scheduleVersion,
    add: [],
    remove: [...removed].sort(),
    nextAlarmAt,
  };
  const snapshotDigest = await staticAuthorityPayloadCodec.digestValue({
    domain: "hesperia-static-authority/wake-schedule-snapshot",
    version: 1,
    scopeKey,
    expectedFence: input.expectedFence,
    schedule: before,
    scheduleAfter: after,
    pages: input.pages,
    resolutions: input.resolutions,
    effect,
  });

  if (input.resolutions.some((resolution) => resolution.kind === "candidate-terminal"))
    return { kind: "ready", effect, snapshotDigest, plan: null };

  const transitionId = stableId("refresh-wake-schedule", [
    scopeKey,
    String(before.scheduleVersion),
    String(before.rowVersion),
    snapshotDigest,
  ]);
  const commitAttemptId = resolveFirstAuthorityCommitAttemptId(scopeKey, transitionId, undefined);

  if (commitAttemptId === null) return { kind: "mismatch" };
  const plan: RefreshWakeSchedulePlan = {
    kind: "refresh-wake-schedule",
    transitionId,
    scopeKey,
    expectedScheduleVersion: before.scheduleVersion,
    expectedScheduleRowVersion: before.rowVersion,
    snapshotDigest,
    expectedFence: input.expectedFence,
    effect,
    ...(input.resolutions.length === 0 ? {} : { resolutions: input.resolutions }),
    commitAttemptId,
  };

  return { kind: "ready", effect, snapshotDigest, plan };
}

function compareWakeMembership(left: WakeMembership, right: WakeMembership): number {
  if (left.dueAt !== right.dueAt) return left.dueAt - right.dueAt;
  if (left.operationId !== right.operationId) return left.operationId < right.operationId ? -1 : 1;
  if (left.attemptId !== right.attemptId) return left.attemptId < right.attemptId ? -1 : 1;
  if (left.sequence !== right.sequence) return left.sequence - right.sequence;
  const leftKey = left.envelope.objectKey;
  const rightKey = right.envelope.objectKey;

  return leftKey === rightKey ? 0 : leftKey < rightKey ? -1 : 1;
}
async function buildRequiredPurgeInvalidationSettlement(
  input: RequiredPurgeInvalidationSettlementBuildInput,
): Promise<RequiredPurgeInvalidationSettlementBuildResult> {
  const { settlementClockObservation, ...settlementInput } = input;

  return deriveRequiredPurgeInvalidationSettlement(settlementInput, settlementClockObservation);
}
async function reconcileRequiredPurgeInvalidationSettlement(
  input: RequiredPurgeInvalidationSettlementReconciliationInput,
): Promise<RequiredPurgeInvalidationSettlementReconciliationResult> {
  const rebuilt = await deriveRequiredPurgeInvalidationSettlement(input, null);

  if (rebuilt.kind === "incomplete") return { kind: "incomplete" };
  if (rebuilt.kind !== "ready") return { kind: "mismatch" };
  const sealed =
    input.doAlarmEffect == null
      ? null
      : await sealAuthorityTransitionCommitPlan({
          scopeKey: input.projectionInput.operation.scopeKey,
          plan: rebuilt.plan,
          exclusionReason: "conditional-resolution",
          doAlarmEffect: input.doAlarmEffect,
        });

  if (
    !sameRef(input.storedOutcomesRef, rebuilt.outcomesRef) ||
    !sameByteSequence(input.storedOutcomesBytes, rebuilt.outcomesBytes) ||
    !sameRef(input.storedPlanRef, sealed?.ref ?? rebuilt.sealedPlanRef) ||
    !sameByteSequence(input.storedPlanBytes, sealed?.bytes ?? rebuilt.sealedPlanBytes)
  )
    return { kind: "mismatch" };

  return { kind: "matched" };
}
async function buildNoPurgeInvalidationSettlement(
  input: NoPurgeInvalidationSettlementBuildInput,
): Promise<NoPurgeInvalidationSettlementBuildResult> {
  const { operation, attempt, canonicalIntent, activationPlan, activationReceipt } = input;

  if (operation.requiredPurge === "required") {
    const evidence = input.requiredPurgeEvidence;

    if (
      !evidence ||
      !sameData(evidence.projectionInput.operation, operation) ||
      !sameData(evidence.projectionInput.attempt, attempt) ||
      !sameRef(evidence.projectionInput.canonicalIntentRef, input.canonicalIntentRef) ||
      !sameData(evidence.projectionInput.canonicalIntent, canonicalIntent)
    )
      return { kind: "mismatch" };

    const rebuilt = await buildRequiredPurgeInvalidationSettlement({
      ...evidence,
      activationPlan,
      activationReceipt,
      settledAt: input.settledAt,
      commitAttemptId: input.commitAttemptId,
    });

    if (rebuilt.kind === "incomplete") return { kind: "incomplete" };

    if (
      rebuilt.kind !== "ready" ||
      rebuilt.expectedEffects.targets.length !== 0 ||
      rebuilt.expectedEffects.effects.length !== 0
    )
      return { kind: "mismatch" };

    return {
      kind: "ready",
      outcomesRef: rebuilt.outcomesRef,
      outcomes: rebuilt.outcomes,
      outcomesBytes: rebuilt.outcomesBytes,
      plan: rebuilt.plan,
      sealedPlanRef: rebuilt.sealedPlanRef,
      sealedPlan: rebuilt.sealedPlan,
      sealedPlanBytes: rebuilt.sealedPlanBytes,
    };
  }

  if (
    operation.operationKind !== "invalidate" ||
    operation.requiredPurge !== "not-required" ||
    input.requiredPurgeEvidence !== undefined ||
    canonicalIntent.operationKind !== "invalidate" ||
    canonicalIntent.requiredPurge !== "not-required" ||
    !sameFreshness(operation.freshness, canonicalIntent.freshness) ||
    !sameRef(operation.canonicalIntent, input.canonicalIntentRef) ||
    !sameRef(operation.selectorManifest, canonicalIntent.selectorManifest) ||
    activationPlan.kind !== "transition" ||
    activationPlan.scopeKey !== operation.scopeKey ||
    activationPlan.plan.kind !== "activate-selector" ||
    activationPlan.plan.operationId !== operation.operationId ||
    !sameRef(activationPlan.plan.selectorSet, operation.selectorManifest) ||
    activationReceipt.status !== "applied" ||
    activationReceipt.operationId !== operation.operationId ||
    activationReceipt.commitAttemptId !== activationPlan.commitAttemptId ||
    activationReceipt.transitionId !== activationPlan.transitionId ||
    activationReceipt.candidateMutation !== null
  )
    return { kind: "mismatch" };

  const intentSeal = await staticAuthorityPayloadCodec.encode("canonical-intent", canonicalIntent);

  if (
    intentSeal.digest !== input.canonicalIntentRef.digest ||
    intentSeal.bytes.byteLength !== input.canonicalIntentRef.byteLength ||
    input.canonicalIntentRef.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        operation.scopeKey,
        "canonical-intent",
        intentSeal.digest,
      )
  )
    return { kind: "mismatch" };

  const planSeal = await staticAuthorityPayloadCodec.encode(
    "authority-commit-plan",
    activationPlan,
  );

  if (
    planSeal.digest !== activationReceipt.exactPlanDigest ||
    planSeal.digest !== activationReceipt.plan.digest ||
    planSeal.bytes.byteLength !== activationReceipt.plan.byteLength ||
    activationReceipt.plan.kind !== "authority-commit-plan" ||
    activationReceipt.plan.objectKey !==
      deriveAuthorityCommitPlanKey(operation.scopeKey, activationReceipt.commitAttemptId)
  )
    return { kind: "mismatch" };

  const frozenInput: FrozenOutcomeBuildInput = {
    operationId: operation.operationId,
    attemptId: attempt.attemptId,
    attemptKind: attempt.kind,
    settledAt: input.settledAt,
    expectedStepIds: [],
    steps: [],
  };

  noPurgeFrozenOutcomeInputCapabilities.add(frozenInput);
  const frozen = await buildFrozenOutcomeSet(operation.scopeKey, frozenInput);

  if (frozen.kind !== "ready") return { kind: "mismatch" };
  const settlement = await buildAttemptSettlementPlan({
    operation,
    attempt,
    outcomesRef: frozen.ref,
    outcomes: frozen.content,
    settledAt: input.settledAt,
    commitAttemptId: input.commitAttemptId,
  });

  if (settlement.kind === "ready") {
    const plan = settlement.plan;

    if (plan.kind !== "settle-initial" && plan.kind !== "settle-recovery")
      return { kind: "mismatch" };

    return {
      kind: "ready",
      outcomesRef: frozen.ref,
      outcomes: frozen.content,
      plan: { ...plan, selectorActivationReceipt: activationReceipt },
    };
  }

  if (settlement.kind !== "timeout-required") return { kind: "mismatch" };
  const timeout = await buildTimeoutAttemptPlan({
    operation,
    attempt,
    outcomesRef: frozen.ref,
    outcomes: frozen.content,
    observedAt: input.settledAt,
    commitAttemptId: input.commitAttemptId,
  });

  if (timeout.kind !== "ready" || timeout.plan.kind !== "timeout-attempt")
    return { kind: "mismatch" };

  return {
    kind: "ready",
    outcomesRef: frozen.ref,
    outcomes: frozen.content,
    plan: { ...timeout.plan, selectorActivationReceipt: activationReceipt },
  };
}
function buildExternalStepStatePlan(
  input: ExternalStepStateBuildInput,
): ExternalStepStatePlan | null {
  const row = input.row;
  const valid: Record<ExternalStepRow["state"], readonly ExternalStepRow["state"][]> = {
    prepared: ["armed"],
    armed: ["handoff-observed", "unknown", "observed"],
    "handoff-observed": ["observed", "unknown"],
    unknown: ["observed"],
    observed: [],
    excluded: [],
  };
  const stepId = stableId("external-step", [
    input.scopeKey,
    row.address.operationId,
    row.address.attemptId,
    row.address.phase,
    row.address.action,
    row.address.slot,
  ]);

  if (
    input.operationId !== row.address.operationId ||
    stepId !== row.stepId ||
    !valid[row.state].includes(input.nextState) ||
    !Number.isSafeInteger(row.rowVersion) ||
    row.rowVersion < 1 ||
    !Number.isSafeInteger(input.expectedFence) ||
    input.expectedFence < 1 ||
    (input.nextState === "armed" && input.observedAt.epochMs < row.preparedAt.epochMs) ||
    (input.nextState === "observed" && input.receipt === null && input.observation === null) ||
    ((input.nextState === "unknown" || input.nextState === "handoff-observed") &&
      input.observation === null &&
      input.receipt === null)
  )
    return null;

  const transitionId = stableId("external-step-state", [
    input.scopeKey,
    row.stepId,
    String(row.rowVersion),
    input.nextState,
  ]);
  const commitAttemptId = resolveFirstAuthorityCommitAttemptId(
    input.scopeKey,
    transitionId,
    input.commitAttemptId,
  );

  if (commitAttemptId === null) return null;

  return {
    kind: "external-step-state",
    transitionId,
    stepId: row.stepId,
    expectedRowVersion: row.rowVersion,
    expectedFence: input.expectedFence,
    nextState: input.nextState,
    armedAt: input.nextState === "armed" ? input.observedAt : row.armedAt,
    handoffObservedAt:
      input.nextState === "handoff-observed" ? input.observedAt : row.handoffObservedAt,
    receipt: input.receipt,
    observation: input.observation,
    commitAttemptId,
  };
}

function deriveRecoveryAttemptIdentity(
  scopeKey: ScopeKey,
  operation: OperationRow,
): { readonly sequence: number; readonly attemptId: string } | null {
  if (
    operation.scopeKey !== scopeKey ||
    operation.activeRecoveryAttempt !== null ||
    operation.initialSettlement === null ||
    operation.phase === "revoked" ||
    operation.phase === "candidate" ||
    !Number.isSafeInteger(operation.rowVersion) ||
    operation.rowVersion < 1 ||
    !Number.isSafeInteger(operation.nextRecoverySequence) ||
    operation.nextRecoverySequence < 1 ||
    operation.nextRecoverySequence >= Number.MAX_SAFE_INTEGER
  )
    return null;

  const sequence = operation.nextRecoverySequence;

  return {
    sequence,
    attemptId: stableId("recovery-attempt", [scopeKey, operation.operationId, String(sequence)]),
  };
}
function makeRecoveryAdmissionPlan(
  input: RecoveryAdmissionBuildInput,
): RecoveryAdmissionBuildResult {
  const operation = input.operation;

  if (operation.scopeKey !== input.scopeKey) return { kind: "mismatch" };

  if (operation.activeRecoveryAttempt !== null) {
    if (
      operation.initialSettlement === null ||
      operation.phase === "candidate" ||
      operation.phase === "revoked" ||
      operation.phase === "terminal" ||
      operation.phase === "timed-out"
    )
      return { kind: "mismatch" };

    return { kind: "active-attempt", attemptId: operation.activeRecoveryAttempt };
  }

  if (
    operation.initialSettlement === null ||
    operation.phase === "revoked" ||
    operation.phase === "candidate" ||
    !sameAcceptedClockRef(operation.acceptedClockBinding, input.originalClockRef) ||
    operation.operationId !== input.originalClock.operationId ||
    input.originalClock.attemptId !== operation.initialAttemptId ||
    !sameAcceptedClockRef(input.originalClockRef, {
      operationId: input.originalClock.operationId,
      attemptId: input.originalClock.attemptId,
      acceptedAt: input.originalClock.acceptedAt,
      fixedDeadline: input.originalClock.fixedDeadline,
      durableRowVersion: input.originalClockRef.durableRowVersion,
    }) ||
    input.originalClock.source !== "initial-admission" ||
    !Number.isSafeInteger(operation.nextRecoverySequence) ||
    operation.nextRecoverySequence < 1 ||
    operation.nextRecoverySequence >= Number.MAX_SAFE_INTEGER ||
    !Number.isSafeInteger(input.expectedFence) ||
    input.expectedFence < 1 ||
    input.acceptedClockObservation.clockId !== "trusted-local-policy-clock" ||
    input.acceptedClockObservation.observedAt !== input.acceptedAt.epochMs
  )
    return { kind: "mismatch" };

  const identity = deriveRecoveryAttemptIdentity(input.scopeKey, operation);

  if (identity === null) return { kind: "mismatch" };
  const { sequence: recoverySequence, attemptId } = identity;
  const binding = makeRecoveryAcceptedClockBinding({
    original: input.originalClock,
    operationId: operation.operationId,
    attemptId,
    acceptedAt: input.acceptedAt,
  });

  if (!binding) return { kind: "expired" };
  const wake = input.wake;

  if (
    wake.evidence.operationId !== operation.operationId ||
    wake.evidence.attemptId !== attemptId ||
    (wake.provider === "aws" &&
      (wake.evidence.provider !== "aws" ||
        wake.atomicWake !== null ||
        wake.evidence.queueRetainsUntil === null ||
        wake.evidence.queueRetainsUntil.epochMs < binding.fixedDeadline.epochMs)) ||
    (wake.provider === "cloudflare" &&
      (wake.evidence.provider !== "cloudflare" ||
        wake.atomicWake === null ||
        wake.atomicWake.operationId !== operation.operationId ||
        wake.atomicWake.attemptId !== attemptId)) ||
    (wake.provider === "vercel" &&
      (wake.evidence.provider !== "vercel" ||
        wake.atomicWake !== null ||
        !input.context ||
        !input.configuration ||
        !input.vercelProfile ||
        !input.handoffProof ||
        !validateVercelHandoffRoute({
          context: input.context,
          configuration: input.configuration,
          profile: input.vercelProfile,
          proof: input.handoffProof,
          evidence: wake.evidence,
          scopeKey: input.scopeKey,
          operationId: operation.operationId,
          attemptId,
          envelopeId: wake.evidence.envelopeId,
          fixedDeadline: binding.fixedDeadline,
        })))
  )
    return wake.provider === "aws" ? { kind: "carrier-too-short" } : { kind: "mismatch" };

  const transitionId = stableId("admit-recovery", [
    input.scopeKey,
    operation.operationId,
    attemptId,
  ]);
  const commitAttemptId = resolveFirstAuthorityCommitAttemptId(
    input.scopeKey,
    transitionId,
    input.commitAttemptId,
  );

  if (commitAttemptId === null) return { kind: "mismatch" };

  return {
    kind: "ready",
    attemptId,
    acceptedClock: binding,
    plan: {
      kind: "admit-recovery",
      transitionId,
      operationId: operation.operationId,
      attemptId,
      recoverySequence,
      expectedNextRecoverySequence: operation.nextRecoverySequence,
      nextRecoverySequence: recoverySequence + 1,
      acceptedClock: binding,
      wake,
      expectedFence: input.expectedFence,
      expectedOperationVersion: operation.rowVersion,
      commitAttemptId,
    },
  };
}

async function prepareGenerationStart(
  input: GenerationStartBuildInput,
): Promise<GenerationStartBuildResult> {
  const operation = input.operation;
  const attempt = input.attempt;
  const current = input.expectedVariantGeneration;
  const selection = input.selection;

  if (
    operation.scopeKey !== input.scopeKey ||
    operation.operationKind !== "regenerate" ||
    operation.phase === "terminal" ||
    operation.phase === "revoked" ||
    operation.phase === "timed-out" ||
    (attempt.kind === "initial"
      ? operation.initialAttemptId !== attempt.attemptId || operation.activeRecoveryAttempt !== null
      : operation.activeRecoveryAttempt !== attempt.attemptId) ||
    attempt.operationId !== operation.operationId ||
    (attempt.phase !== "accepted-initial" &&
      attempt.phase !== "initial-working" &&
      attempt.phase !== "recovery-working" &&
      attempt.phase !== "waiting-external" &&
      attempt.phase !== "waiting-wake") ||
    !sameAcceptedClockRef(attempt.clock, input.acceptedClockRef) ||
    !sameAcceptedClockRef(input.acceptedClockRef, {
      operationId: input.acceptedClock.operationId,
      attemptId: input.acceptedClock.attemptId,
      acceptedAt: input.acceptedClock.acceptedAt,
      fixedDeadline: input.acceptedClock.fixedDeadline,
      durableRowVersion: input.acceptedClockRef.durableRowVersion,
    }) ||
    input.acceptedClock.operationId !== operation.operationId ||
    input.acceptedClock.attemptId !== attempt.attemptId ||
    input.acceptedClock.source !==
      (attempt.kind === "initial" ? "initial-admission" : "recovery-admission") ||
    input.publicationRevision.length === 0 ||
    input.publicationRevision !== operation.key.revision ||
    operation.freshness.mode !== input.oldOutputFreshness.mode ||
    !sameFreshness(operation.freshness, input.oldOutputFreshness) ||
    !input.variantId ||
    input.revisionAuthorityVersion < 1 ||
    !Number.isSafeInteger(input.expectedFence) ||
    input.expectedFence < 1 ||
    !Number.isSafeInteger(attempt.rowVersion) ||
    attempt.rowVersion < 1 ||
    !input.generationId ||
    !input.passId ||
    (selection !== undefined && !selectedGenerationStartMatches(input, selection)) ||
    (current !== null &&
      (current.scopeKey !== input.scopeKey ||
        current.variantId !== input.variantId ||
        current.pageId !== input.pageId))
  )
    return { kind: "mismatch" };

  if (selection?.pending && !(await selectedPendingStartMatches(input, selection)))
    return { kind: "mismatch" };

  const fixedDeadline =
    selection?.regenerationRequestAnchor.content.fixedDeadline ?? input.acceptedClock.fixedDeadline;

  if (timeIsExpired(input.startedAt, fixedDeadline)) return { kind: "expired" };
  const variantId = input.variantId;
  const generationOrdinal = current === null ? 1 : current.currentGenerationOrdinal + 1;
  const variantVersion = current === null ? 1 : current.rowVersion + 1;
  const legacyStart = {
    scopeKey: input.scopeKey,
    publicationRevision: input.publicationRevision,
    generationId: input.generationId,
    generationOrdinal,
    passId: input.passId,
    attemptId: attempt.attemptId,
    variantId,
    variantVersion,
    scopeFenceAtStart: input.expectedFence,
    ageStalePolicy: input.ageStalePolicy,
    oldOutputFreshness: input.oldOutputFreshness,
    pageId: input.pageId,
    routeId: input.routeId,
    routeNodeId: input.routeNodeId,
    routeAncestorIds: [...input.routeAncestorIds],
    routeTreeIdentity: input.routeTreeIdentity,
    buildIdentity: input.buildIdentity,
    startedAt: input.startedAt,
  };
  const start: GenerationStart =
    selection === undefined
      ? legacyStart
      : {
          ...legacyStart,
          operationId: operation.operationId,
          fixedDeadline,
          selectedRow: selection.selectedRow.ref,
          regenerationRequestAnchor: selection.regenerationRequestAnchor.ref,
        };
  const transitionId = stableId("begin-generation", [
    input.scopeKey,
    operation.operationId,
    attempt.attemptId,
    variantId,
    start.generationId,
  ]);
  const commitAttemptId = resolveFirstAuthorityCommitAttemptId(
    input.scopeKey,
    transitionId,
    input.commitAttemptId,
  );

  if (commitAttemptId === null) return { kind: "mismatch" };
  const sealed = await sealPayload(input.scopeKey, "generation-start", start);
  const plan: OperationTransitionPlan = {
    kind: "begin-generation",
    transitionId,
    operationId: operation.operationId,
    attemptId: attempt.attemptId,
    variantId,
    start: sealed.ref,
    expectedFence: input.expectedFence,
    expectedVariantGenerationVersion: current?.rowVersion ?? null,
    nextGenerationOrdinal: generationOrdinal,
    expectedAttemptVersion: attempt.rowVersion,
    ...(selection?.pending ? { selectedPending: selection.pending.condition } : {}),
    commitAttemptId,
  };

  return { kind: "ready", start, ref: sealed.ref, bytes: sealed.bytes, plan };
}

function selectedGenerationStartMatches(
  input: GenerationStartBuildInput,
  selection: SelectedGenerationStartSelectionV1,
): boolean {
  const { candidate, candidateEnvelope, initialization, canonicalIntent } = selection;
  const anchor = selection.regenerationRequestAnchor;
  const row = selection.selectedRow;
  const anchorContent = anchor.content;
  const rowContent = row.content;

  if (
    canonicalIntent.operationKind !== "regenerate" ||
    !("selectedRow" in canonicalIntent.regenerationTarget) ||
    !("version" in anchorContent) ||
    anchorContent.version !== 2
  )
    return false;

  const selectedTarget = canonicalIntent.regenerationTarget;

  const unversioned = "kind" in selectedTarget && selectedTarget.kind === "selected-regeneration";

  if (unversioned ? !selection.pending : selection.pending !== undefined) return false;

  return (
    candidate.state === "accepted" &&
    candidate.key.scopeKey === input.scopeKey &&
    candidate.key.revision === input.publicationRevision &&
    sameData(candidate.key, input.operation.key) &&
    candidate.operationId === input.operation.operationId &&
    candidate.initialAttemptId === input.operation.initialAttemptId &&
    candidate.initialAttemptId === anchorContent.attemptId &&
    candidate.candidateId === anchorContent.candidateId &&
    candidate.regenerationRequestAnchor !== null &&
    sameRef(candidate.regenerationRequestAnchor, anchor.ref) &&
    input.operation.regenerationRequestAnchor !== null &&
    sameRef(input.operation.regenerationRequestAnchor, anchor.ref) &&
    sameRef(candidate.canonicalIntent, input.operation.canonicalIntent) &&
    sameRef(candidate.canonicalIntent, initialization.content.canonicalIntent) &&
    sameRef(candidate.selectorManifest, initialization.content.selectorManifest) &&
    sameRef(candidate.initialization, initialization.ref) &&
    sameRef(candidate.envelope, candidateEnvelope.ref) &&
    candidateEnvelope.content.candidateId === candidate.candidateId &&
    candidateEnvelope.content.operationId === candidate.operationId &&
    candidateEnvelope.content.initialAttemptId === candidate.initialAttemptId &&
    candidateEnvelope.content.candidateSequence === candidate.candidateSequence &&
    candidateEnvelope.content.candidateCreateTransitionId ===
      candidate.candidateCreateTransitionId &&
    candidateEnvelope.content.candidateCreateCommitAttemptId ===
      candidate.candidateCreateCommitAttemptId &&
    candidateEnvelope.content.admissionAttemptSequence === candidate.admissionAttemptSequence &&
    candidateEnvelope.content.admissionTransitionId === candidate.admissionTransitionId &&
    candidateEnvelope.content.admissionCommitAttemptId === candidate.admissionCommitAttemptId &&
    sameData(candidateEnvelope.content.key, candidate.key) &&
    sameRef(candidateEnvelope.content.initialization, candidate.initialization) &&
    sameRef(candidateEnvelope.content.canonicalIntent, candidate.canonicalIntent) &&
    sameRef(candidateEnvelope.content.selectorManifest, candidate.selectorManifest) &&
    candidateEnvelope.content.regenerationRequestAnchor !== null &&
    sameRef(candidateEnvelope.content.regenerationRequestAnchor, anchor.ref) &&
    initialization.content.basis.scopeKey === input.scopeKey &&
    initialization.content.basis.publicationRevision === input.publicationRevision &&
    initialization.content.basis.candidateSequence === candidate.candidateSequence &&
    sameData(initialization.content.basis.key, candidate.key) &&
    initialization.content.identity.candidateId === candidate.candidateId &&
    initialization.content.identity.operationId === candidate.operationId &&
    initialization.content.identity.initialAttemptId === candidate.initialAttemptId &&
    initialization.content.identity.candidateSequence === candidate.candidateSequence &&
    initialization.content.identity.candidateCreateTransitionId ===
      candidate.candidateCreateTransitionId &&
    initialization.content.identity.candidateCreateCommitAttemptId ===
      candidate.candidateCreateCommitAttemptId &&
    initialization.content.identity.admissionAttemptSequence ===
      candidate.admissionAttemptSequence &&
    initialization.content.identity.admissionTransitionId === candidate.admissionTransitionId &&
    initialization.content.identity.admissionCommitAttemptId ===
      candidate.admissionCommitAttemptId &&
    initialization.content.request.kind === "regeneration" &&
    sameData(initialization.content.request.anchor, anchorContent) &&
    anchorContent.operationId === candidate.operationId &&
    anchorContent.scopeKey === input.scopeKey &&
    anchorContent.publicationRevision === input.publicationRevision &&
    anchorContent.expectedFence === initialization.content.expectedFence &&
    anchorContent.expectedFence <= candidate.fence &&
    anchorContent.resolvedBudget.durationMs === canonicalIntent.generationBudget.durationMs &&
    anchorContent.resolvedBudget.source === canonicalIntent.generationBudget.source &&
    anchorContent.publicationRetryBudget.additionalAttempts ===
      canonicalIntent.publicationRetryBudget.additionalAttempts &&
    anchorContent.publicationRetryBudget.source === canonicalIntent.publicationRetryBudget.source &&
    sameInstant(
      anchorContent.fixedDeadline,
      addDuration(anchorContent.acceptedRequestAt, anchorContent.resolvedBudget.durationMs),
    ) &&
    candidate.fence <= input.expectedFence &&
    sameRef(anchorContent.selectedRow, row.ref) &&
    sameRef(selectedTarget.selectedRow, row.ref) &&
    selectedTarget.variantId === input.variantId &&
    selectedTarget.pageId === input.pageId &&
    selectedTarget.routeId === input.routeId &&
    canonicalIntent.publicationRevision === input.publicationRevision &&
    rowContent.scopeKey === input.scopeKey &&
    rowContent.applicationId === canonicalIntent.applicationId &&
    rowContent.publicationId === canonicalIntent.publicationId &&
    rowContent.partitionId === canonicalIntent.partitionId &&
    rowContent.publicationRevision === input.publicationRevision &&
    rowContent.variantId === selectedTarget.variantId &&
    rowContent.routeId === input.routeId &&
    rowContent.routeNodeId === input.routeNodeId &&
    sameStringArray(rowContent.routeAncestorIds, input.routeAncestorIds) &&
    rowContent.routeTreeIdentity === input.routeTreeIdentity &&
    rowContent.buildIdentity === input.buildIdentity
  );
}

async function selectedPendingStartMatches(
  input: GenerationStartBuildInput,
  selection: SelectedGenerationStartSelectionV1,
): Promise<boolean> {
  const pending = selection.pending;

  if (!pending) return false;
  const { row, electionMarker, electionReceipt, electionPlan, condition } = pending;

  if (
    !staticAuthorityPayloadCodec.isSelectedPendingRow(row) ||
    !staticAuthorityPayloadCodec.isSelectedPendingReceipt(electionReceipt) ||
    !staticAuthorityPayloadCodec.isSelectedStartCondition(condition) ||
    !staticAuthorityPayloadCodec.isCommitAttemptRow(electionMarker) ||
    electionReceipt.kind !== "selected-elect" ||
    electionMarker.status !== "applied" ||
    !sameData(electionMarker.positiveReceipt, electionReceipt) ||
    electionMarker.commitAttemptId !== row.binding.electionCommitAttemptId ||
    electionMarker.transitionId !== electionReceipt.receipt.transitionId ||
    electionMarker.exactPlanDigest !== electionReceipt.receipt.exactPlanDigest ||
    !sameRef(electionMarker.plan, electionReceipt.receipt.plan) ||
    !sameRef(electionPlan.ref, electionMarker.plan) ||
    electionMarker.exactPlanDigest !== electionPlan.ref.digest ||
    electionMarker.expectedConditionsDigest !== electionPlan.content.expectedConditionsDigest ||
    electionPlan.content.kind !== "transition" ||
    electionPlan.content.plan.kind !== "elect-selected-pending" ||
    !sameData(electionPlan.content.plan.binding, row.binding) ||
    electionPlan.content.commitAttemptId !== electionMarker.commitAttemptId ||
    electionPlan.content.transitionId !== electionMarker.transitionId ||
    !sameData(electionReceipt.binding, row.binding) ||
    !sameData(condition.binding, row.binding) ||
    condition.expectedRowVersion !== row.rowVersion ||
    condition.expectedState !== "pending" ||
    row.state.kind !== "pending" ||
    row.binding.winnerOperationId !== input.operation.operationId ||
    row.winnerCandidateId !== selection.candidate.candidateId ||
    row.winnerAttemptId !== input.operation.initialAttemptId ||
    !sameData(selection.candidate.selectedDecision, row.binding) ||
    !sameData(selection.candidateEnvelope.content.selectedDecision, row.binding) ||
    !sameData(selection.initialization.content.selectedDecision, row.binding) ||
    !staticAuthorityPayloadCodec.isSelectedReservationCondition(
      selection.initialization.content.replacement,
    ) ||
    selection.initialization.content.replacement.kind !== "selected-reservation" ||
    !sameData(selection.initialization.content.replacement.binding, row.binding) ||
    !sameData(selection.initialization.content.replacement.electionReceipt, electionReceipt) ||
    row.anchorRef === null ||
    !sameRef(row.anchorRef, selection.regenerationRequestAnchor.ref) ||
    !sameData(row.anchor, selection.regenerationRequestAnchor.content) ||
    !sameRef(row.address.selectedRow, selection.selectedRow.ref) ||
    row.address.scopeKey !== input.scopeKey ||
    row.address.revision !== input.publicationRevision
  )
    return false;

  const plan = await sealPayload(
    input.scopeKey,
    "authority-commit-plan",
    electionPlan.content,
    deriveAuthorityCommitPlanKey(input.scopeKey, electionMarker.commitAttemptId),
  );
  const selectedRow = await sealPayload(
    input.scopeKey,
    "static-selected-row",
    selection.selectedRow.content,
  );
  const anchor = await sealPayload(
    input.scopeKey,
    "regeneration-request-anchor",
    selection.regenerationRequestAnchor.content,
  );

  if (
    !sameRef(plan.ref, electionPlan.ref) ||
    !sameRef(selectedRow.ref, selection.selectedRow.ref) ||
    !sameRef(anchor.ref, selection.regenerationRequestAnchor.ref) ||
    (await deriveAuthorityExpectedConditionsDigest(electionPlan.content)) !==
      electionPlan.content.expectedConditionsDigest
  )
    return false;

  const predecessor = row.predecessor;
  const release = condition.release;
  const current = input.expectedVariantGeneration;

  if (predecessor.kind === "no-generation")
    return current === null && release.kind === "no-predecessor";

  if (
    current === null ||
    current.rowVersion !== predecessor.generationVersion ||
    !sameRef(current.currentGenerationStart, predecessor.start)
  )
    return false;

  if (release.kind === "no-predecessor") return false;

  if (release.kind === "no-publication-fenced")
    return (
      sameRef(release.proof.predecessorStart, predecessor.start) &&
      release.proof.operationId === predecessor.operationId &&
      release.proof.attemptId === predecessor.attemptId &&
      release.proof.publicationStepId === predecessor.publicationStepId &&
      release.proof.predecessorGenerationVersion === predecessor.generationVersion &&
      release.proof.resultingFence === input.expectedFence
    );

  return (
    sameRef(release.predecessorStart, predecessor.start) &&
    release.stepId === predecessor.publicationStepId
  );
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameProducerMetadataStart(
  metadata: import("./static-authority-types.ts").ProducerMetadataBytes,
  start: GenerationStart,
): boolean {
  return (
    metadata.generationId === start.generationId &&
    metadata.generationOrdinal === start.generationOrdinal &&
    metadata.passId === start.passId &&
    metadata.attemptId === start.attemptId &&
    metadata.variantId === start.variantId &&
    metadata.variantVersion === start.variantVersion &&
    metadata.scopeFenceAtStart === start.scopeFenceAtStart &&
    metadata.pageId === start.pageId &&
    metadata.routeId === start.routeId &&
    metadata.routeNodeId === start.routeNodeId &&
    sameStringArray(metadata.routeAncestorIds, start.routeAncestorIds) &&
    metadata.routeTreeIdentity === start.routeTreeIdentity &&
    metadata.buildIdentity === start.buildIdentity &&
    metadata.publicationRevision === start.publicationRevision &&
    sameFreshness(metadata.oldOutputFreshness, start.oldOutputFreshness) &&
    sameAgePolicy(metadata.ageStalePolicy, start.ageStalePolicy)
  );
}

function expectedConfiguredStaleAt(
  generatedAt: PolicyInstant,
  policy: ResolvedAgeStalePolicy,
): PolicyInstant | null {
  return policy.mode === "disabled" ? null : addDuration(generatedAt, policy.intervalMs);
}

function validateProducerCompletion(facts: ProducerCompletionFacts): ProducerCompletionValidation {
  const fields: string[] = [];
  const metadata = facts.metadata;
  const tags = facts.tags;
  const start = facts.start;

  if (!staticAuthorityPayloadCodec.isProducerMetadata(metadata))
    return { kind: "mismatch", fields: ["metadata"] };

  const configured = expectedConfiguredStaleAt(metadata.generatedAt, start.ageStalePolicy);

  if (
    !(facts.documentBody instanceof Uint8Array) ||
    (facts.artifactKind !== "terminal-response" && facts.documentBody.byteLength === 0) ||
    (facts.artifactKind === "terminal-response" &&
      metadata.terminalResponse?.body === "null" &&
      facts.documentBody.byteLength !== 0)
  )
    fields.push("documentBody");

  if (metadata.artifactKind !== facts.artifactKind) fields.push("artifactKind");

  if (
    facts.artifactKind === "resumable-document" &&
    (!(facts.navigationBody instanceof Uint8Array) || facts.navigationBody.byteLength === 0)
  )
    fields.push("navigationBody");

  if (facts.artifactKind !== "resumable-document" && facts.navigationBody !== null)
    fields.push("navigationBody");

  if (
    !sameInstant(metadata.generatedAt, metadata.bodyCompletedAt) ||
    metadata.generatedAt.epochMs < start.startedAt.epochMs
  )
    fields.push("completionTime");

  if (!sameProducerMetadataStart(metadata, start)) fields.push("metadataStart");

  if (!sameInstantNullable(metadata.configuredStaleAt, configured))
    fields.push("configuredStaleAt");

  if (
    metadata.responseStatus < 100 ||
    metadata.responseStatus > 599 ||
    !Number.isSafeInteger(metadata.responseStatus)
  )
    fields.push("responseStatus");

  if (metadata.bytes.byteLength === 0) fields.push("metadataBytes");

  if (
    tags.variantId !== start.variantId ||
    tags.pageId !== start.pageId ||
    new Set(tags.tags).size !== tags.tags.length ||
    tags.tags.some((tag, index) => {
      const previous = index > 0 ? tags.tags[index - 1] : undefined;

      return index > 0 && (previous === undefined || previous > tag);
    })
  )
    fields.push("finalizedTags");

  if (
    facts.artifactKind !== "resumable-document" &&
    facts.artifactKind !== "server-only-document" &&
    facts.artifactKind !== "terminal-response"
  )
    fields.push("artifactKind");

  if (fields.length > 0) return { kind: "mismatch", fields };
  return {
    kind: "complete",
    generatedAt: metadata.generatedAt,
    configuredStaleAt: configured,
    ageStalePolicy: start.ageStalePolicy,
  };
}

function sameInstantNullable(left: PolicyInstant | null, right: PolicyInstant | null): boolean {
  return left === null ? right === null : right !== null && sameInstant(left, right);
}

async function validatePublishedArtifactWrite(
  configuration: StaticProviderConfiguration,
  body:
    | import("./static-authority-types.ts").DocumentBodyRef
    | import("./static-authority-types.ts").NavigationBodyRef,
  originKey: string,
  evidence: PublishedArtifactWriteEvidence,
): Promise<boolean> {
  if (
    evidence.originKey !== originKey ||
    evidence.uploadReceipt.kind !== "provider-receipt" ||
    evidence.readbackReceipt.kind !== "provider-receipt"
  )
    return false;

  try {
    const putSeal = await staticAuthorityPayloadCodec.encode(
      "provider-receipt",
      evidence.uploadReceiptContent,
    );
    const readSeal = await staticAuthorityPayloadCodec.encode(
      "provider-receipt",
      evidence.readbackReceiptContent,
    );

    if (
      putSeal.digest !== evidence.uploadReceipt.digest ||
      putSeal.bytes.byteLength !== evidence.uploadReceipt.byteLength ||
      readSeal.digest !== evidence.readbackReceipt.digest ||
      readSeal.bytes.byteLength !== evidence.readbackReceipt.byteLength ||
      evidence.uploadReceipt.objectKey !==
        staticAuthorityPayloadCodec.deriveObjectKey(
          deriveConfiguredScopeKey(configuration),
          "provider-receipt",
          putSeal.digest,
        ) ||
      evidence.readbackReceipt.objectKey !==
        staticAuthorityPayloadCodec.deriveObjectKey(
          deriveConfiguredScopeKey(configuration),
          "provider-receipt",
          readSeal.digest,
        )
    )
      return false;

    const uploaded = evidence.uploadReceiptContent;
    const verified = evidence.readbackReceiptContent;

    if (configuration.resources.provider === "aws") {
      if (
        verified.kind !== "s3-read-verified" ||
        verified.bucket !== configuration.resources.artifactBucketName ||
        verified.objectKey !== originKey ||
        verified.digest !== body.digest ||
        verified.byteLength !== body.byteLength
      )
        return false;

      if (uploaded.kind === "s3-put-confirmed")
        return (
          uploaded.bucket === verified.bucket &&
          uploaded.objectKey === originKey &&
          uploaded.digest === body.digest &&
          uploaded.etag.length > 0
        );

      return (
        uploaded.kind === "s3-read-verified" &&
        uploaded.bucket === verified.bucket &&
        uploaded.objectKey === originKey &&
        uploaded.digest === body.digest &&
        uploaded.byteLength === body.byteLength
      );
    }

    if (configuration.resources.provider === "vercel") {
      if (
        verified.kind !== "blob-read-verified" ||
        verified.storeId !== configuration.resources.blobStoreId ||
        verified.pathname !== originKey ||
        verified.digest !== body.digest ||
        verified.byteLength !== body.byteLength
      )
        return false;

      if (uploaded.kind === "blob-put-confirmed")
        return (
          uploaded.storeId === configuration.resources.blobStoreId &&
          uploaded.pathname === originKey &&
          uploaded.digest === body.digest &&
          uploaded.byteLength === body.byteLength &&
          uploaded.url.length > 0 &&
          uploaded.etag.length > 0
        );

      return (
        uploaded.kind === "blob-read-verified" &&
        uploaded.storeId === configuration.resources.blobStoreId &&
        uploaded.pathname === originKey &&
        uploaded.digest === body.digest &&
        uploaded.byteLength === body.byteLength
      );
    }

    if (configuration.resources.provider !== "cloudflare") return false;

    if (
      verified.kind !== "r2-read-verified" ||
      verified.bucket !== configuration.resources.r2BucketName ||
      verified.objectKey !== originKey ||
      verified.digest !== body.digest ||
      verified.byteLength !== body.byteLength
    )
      return false;

    if (uploaded.kind === "r2-put-confirmed")
      return (
        uploaded.bucket === verified.bucket &&
        uploaded.objectKey === originKey &&
        uploaded.digest === body.digest &&
        uploaded.byteLength === body.byteLength &&
        uploaded.etag.length > 0 &&
        uploaded.version.length > 0
      );

    return (
      uploaded.kind === "r2-read-verified" &&
      uploaded.bucket === verified.bucket &&
      uploaded.objectKey === originKey &&
      uploaded.digest === body.digest &&
      uploaded.byteLength === body.byteLength
    );
  } catch {
    return false;
  }
}

async function prepareProducerOutputs(
  configuration: StaticProviderConfiguration,
  input: ProducerOutputBuildInput,
): Promise<ProducerOutputBuildResult> {
  const scopeKey = deriveConfiguredScopeKey(configuration);
  const validation = validateProducerCompletion(input);

  if (validation.kind !== "complete") return validation;

  if (
    scopeKey !== input.start.scopeKey ||
    input.documentWrite.uploadReceipt.kind !== "provider-receipt" ||
    input.documentWrite.readbackReceipt.kind !== "provider-receipt" ||
    input.documentWrite.originKey.length === 0 ||
    (input.artifactKind === "resumable-document") !== (input.navigationWrite !== null) ||
    (input.navigationWrite !== null &&
      (input.navigationWrite.originKey.length === 0 ||
        input.navigationWrite.uploadReceipt.kind !== "provider-receipt" ||
        input.navigationWrite.readbackReceipt.kind !== "provider-receipt"))
  )
    return { kind: "mismatch", fields: ["uploadEvidence"] };

  const documentBody = await sealPayload(scopeKey, "document-body", input.documentBody);
  const navigationBody =
    input.navigationBody === null
      ? null
      : await sealPayload(scopeKey, "navigation-body", input.navigationBody);
  const metadata = await sealPayload(scopeKey, "producer-metadata", {
    ...input.metadata,
    bytes: input.metadata.bytes.slice(),
  });
  const rawTags = await sealPayload(scopeKey, "raw-finalized-tags", {
    ...input.tags,
    tags: [...input.tags.tags],
  });

  const expectedDocumentOriginKey = deriveArtifactOriginKey(
    scopeKey,
    documentBody.ref,
    metadata.ref,
  );
  const expectedNavigationOriginKey =
    navigationBody === null
      ? null
      : deriveArtifactOriginKey(scopeKey, navigationBody.ref, metadata.ref);

  if (
    input.documentWrite.originKey !== expectedDocumentOriginKey ||
    !(await validatePublishedArtifactWrite(
      configuration,
      documentBody.ref,
      expectedDocumentOriginKey,
      input.documentWrite,
    )) ||
    (navigationBody !== null &&
      input.navigationWrite !== null &&
      (input.navigationWrite.originKey !== expectedNavigationOriginKey ||
        !(await validatePublishedArtifactWrite(
          configuration,
          navigationBody.ref,
          expectedNavigationOriginKey!,
          input.navigationWrite,
        ))))
  )
    return { kind: "mismatch", fields: ["originKey", "providerReceipt"] };

  const publishedDocument: import("./static-authority-types.ts").PublishedDocumentRef = {
    source: documentBody.ref,
    originKey: expectedDocumentOriginKey,
    digest: documentBody.ref.digest,
    byteLength: documentBody.ref.byteLength,
    uploadReceipt: input.documentWrite.uploadReceipt,
    readbackReceipt: input.documentWrite.readbackReceipt,
  };
  const publishedNavigation: import("./static-authority-types.ts").PublishedNavigationRef | null =
    navigationBody === null || input.navigationWrite === null
      ? null
      : {
          source: navigationBody.ref,
          originKey: expectedNavigationOriginKey!,
          digest: navigationBody.ref.digest,
          byteLength: navigationBody.ref.byteLength,
          uploadReceipt: input.navigationWrite.uploadReceipt,
          readbackReceipt: input.navigationWrite.readbackReceipt,
        };
  const associationContent: import("./static-authority-types.ts").ProducerAssociation = {
    start: input.start,
    documentBody: documentBody.ref,
    navigationBody: navigationBody?.ref ?? null,
    publishedDocument,
    publishedNavigation,
    metadata: metadata.ref,
    rawTags: rawTags.ref,
    artifactKind: input.artifactKind,
    generatedAt: validation.generatedAt,
    oldOutputFreshness: input.start.oldOutputFreshness,
    configuredStaleAt: validation.configuredStaleAt,
    physicalDeletionEligibleAt: null,
    ageStalePolicy: validation.ageStalePolicy,
  };
  const association = await sealPayload(scopeKey, "producer-association", associationContent);
  const finalizedTags: BoundFinalizedTagSet = {
    association: association.ref,
    rawTags: rawTags.ref,
    publicationRevision: input.start.publicationRevision,
    variantId: input.start.variantId,
    pageId: input.start.pageId,
    generationId: input.start.generationId,
    generationOrdinal: input.start.generationOrdinal,
    passId: input.start.passId,
    attemptId: input.start.attemptId,
    variantVersion: input.start.variantVersion,
    scopeFenceAtStart: input.start.scopeFenceAtStart,
  };
  const common = {
    metadata: metadata.ref,
    association: association.ref,
    tags: finalizedTags,
    generatedAt: validation.generatedAt,
    oldOutputFreshness: input.start.oldOutputFreshness,
    configuredStaleAt: validation.configuredStaleAt,
    physicalDeletionEligibleAt: null as null,
    ageStalePolicy: validation.ageStalePolicy,
  };
  const artifactSet: CompleteArtifactSet =
    input.artifactKind === "resumable-document"
      ? {
          kind: "resumable-document",
          document: publishedDocument,
          navigation: publishedNavigation!,
          ...common,
        }
      : input.artifactKind === "server-only-document"
        ? {
            kind: "server-only-document",
            document: publishedDocument,
            navigation: { kind: "not-applicable" },
            ...common,
          }
        : {
            kind: "terminal-response",
            responseBody: publishedDocument,
            ...common,
          };

  return {
    kind: "complete",
    outputs: {
      association: association.ref,
      finalizedTags,
      artifactSet,
      expectedStart: input.start,
    },
    associationContent,
    finalizedTagFacts: {
      ...input.tags,
      tags: [...input.tags.tags],
    },
    payloads: [
      { ref: documentBody.ref, bytes: documentBody.bytes },
      ...(navigationBody === null
        ? []
        : [{ ref: navigationBody.ref, bytes: navigationBody.bytes }]),
      { ref: metadata.ref, bytes: metadata.bytes },
      { ref: rawTags.ref, bytes: rawTags.bytes },
      { ref: association.ref, bytes: association.bytes },
    ],
  };
}

const completeAuthorityReadRecords = new WeakMap<
  CompleteAuthorityReadToken,
  CompleteAuthorityReadRecord
>();
const selectorVerificationRecords = new WeakMap<
  SelectorIndexVerificationReceipt,
  {
    readonly context: ActualExecutionContext;
    readonly record: SelectorIndexVerificationRecord;
    readonly manifestRef: SelectorManifestRef;
  }
>();

interface SelectorCoverageFoldState {
  readonly scopeKey: ScopeKey;
  readonly intent: EffectiveIntentRow;
  readonly manifestRef: SelectorManifestRef;
  readonly manifest: SelectorManifest;
  readonly manifestDigest: import("./static-authority-types.ts").ReadDigest;
  readonly expectedCount: number;
  readonly expectedProgress: number;
  readonly expectedFence: number;
  readonly nextSequence: number;
  readonly nextCursor: string | null;
  readonly coveredCount: number;
  readonly coverageDigest: import("./static-authority-types.ts").ReadDigest;
  readonly progressVersion: number;
  readonly fence: number;
  readonly rowVersion: number;
}

interface SelectorCoverageVerificationState {
  readonly scopeKey: ScopeKey;
  readonly intent: EffectiveIntentRow;
  readonly manifestRef: SelectorManifestRef;
  readonly manifest: SelectorManifest;
  readonly manifestDigest: import("./static-authority-types.ts").ReadDigest;
  readonly coverageDigest: import("./static-authority-types.ts").ReadDigest;
  readonly expectedCount: number;
  readonly progressVersion: number;
  readonly finalScopeFence: number;
  readonly rowVersion: number;
}

const selectorCoverageFolds = new WeakMap<SelectorCoverageFold, SelectorCoverageFoldState>();
const selectorCoverageVerifications = new WeakMap<
  SelectorCoverageVerification,
  SelectorCoverageVerificationState
>();

const providerHandoffProofRecords = new WeakMap<ProviderHandoffProof, ProviderHandoffProofRecord>();
const fullExpiryProofRecords = new WeakMap<
  FullExpiryProof,
  { readonly context: ActualExecutionContext; readonly record: FullExpiryProofRecord }
>();
const fullExpiryConditionRecords = new WeakMap<
  FullExpiryCondition,
  { readonly context: ActualExecutionContext; readonly proof: FullExpiryProof }
>();
const sharedLiveActivationProofRecords = new WeakMap<
  SharedLiveActivationProof,
  {
    readonly record: SharedLiveActivationProofRecord;
    readonly content: import("./static-authority-types.ts").SharedLiveActivationEvidence;
  }
>();
const completeAuthorityReadTagFacts = new WeakMap<
  CompleteAuthorityReadToken,
  import("./static-authority-types.ts").FinalizedTagFacts
>();
const completeAuthorityReadMatchDigests = new WeakMap<CompleteAuthorityReadToken, ReadDigest>();
const servingAuthorityReadRecords = new WeakMap<
  ServingAuthorityReadToken,
  ServingAuthorityReadRecord
>();
const servingAuthorityReadDetails = new WeakMap<
  ServingAuthorityReadToken,
  { readonly viewDigest: ReadDigest; readonly matchingIntentsDigest: ReadDigest }
>();

function frozenInstant(value: PolicyInstant): PolicyInstant {
  if (!Number.isSafeInteger(value.epochMs) || !value.observationId)
    throw new TypeError("Policy instant is invalid");

  return Object.freeze({ epochMs: value.epochMs, observationId: value.observationId });
}

function frozenRef<K extends PayloadKind>(value: SealedPayloadRef<K>): SealedPayloadRef<K> {
  return Object.freeze({
    kind: value.kind,
    objectKey: value.objectKey,
    digest: value.digest,
    byteLength: value.byteLength,
  });
}

export interface VercelProviderHandoffProofInput {
  readonly record: ProviderHandoffProofRecord;
  readonly receipt: ProviderReceipt;
  readonly receiptRef: ProviderReceiptRef;
}

function sameVercelWorkflowReceipt(
  evidence: import("./static-authority-types.ts").VercelHandoffEvidence,
  receipt: ProviderReceipt,
): boolean {
  if (receipt.kind === "workflow-start-confirmed") {
    const fields = receipt.workflow;

    return (
      evidence.source === "start-response" &&
      evidence.workflowStepId === null &&
      fields.nativeMessageId === null &&
      fields.nativeMessageOutcome.kind === "unobserved" &&
      fields.deploymentId === evidence.deploymentId &&
      fields.workflowDefinitionId === evidence.workflowDefinitionId &&
      fields.workflowRunId === evidence.workflowRunId &&
      fields.envelopeId === evidence.envelopeId &&
      fields.operationId === evidence.operationId &&
      fields.attemptId === evidence.attemptId &&
      fields.queueStepId === evidence.queueStepId &&
      fields.carrierSequence === evidence.carrierSequence &&
      fields.nativeMessageId === evidence.nativeMessageId &&
      sameVercelNativeMessageOutcome(fields.nativeMessageOutcome, evidence.nativeMessageOutcome) &&
      fields.profileVersion === evidence.profileVersion &&
      ((fields.fixedDeadline === null && evidence.originalFixedDeadline === null) ||
        (fields.fixedDeadline !== null &&
          evidence.originalFixedDeadline !== null &&
          sameInstant(fields.fixedDeadline, evidence.originalFixedDeadline)))
    );
  }

  if (receipt.kind === "workflow-successor-confirmed") {
    const fields = receipt.workflow;

    return (
      evidence.source === "successor-send-response" &&
      evidence.workflowStepId === fields.workflowStepId &&
      fields.deploymentId === evidence.deploymentId &&
      fields.workflowDefinitionId === evidence.workflowDefinitionId &&
      fields.workflowRunId === evidence.workflowRunId &&
      fields.envelopeId === evidence.envelopeId &&
      fields.operationId === evidence.operationId &&
      fields.attemptId === evidence.attemptId &&
      fields.queueStepId === evidence.queueStepId &&
      fields.carrierSequence === evidence.carrierSequence &&
      fields.nativeMessageId === evidence.nativeMessageId &&
      sameVercelNativeMessageOutcome(fields.nativeMessageOutcome, evidence.nativeMessageOutcome) &&
      fields.profileVersion === evidence.profileVersion &&
      ((fields.fixedDeadline === null && evidence.originalFixedDeadline === null) ||
        (fields.fixedDeadline !== null &&
          evidence.originalFixedDeadline !== null &&
          sameInstant(fields.fixedDeadline, evidence.originalFixedDeadline))) &&
      fields.nativeMessageOutcome.kind !== "duplicate-original-id-unavailable" &&
      fields.nativeMessageOutcome.kind !== "native-null-message-id"
    );
  }

  if (receipt.kind !== "workflow-delivery-confirmed") return false;
  const facts = receipt.workflow.facts;

  return (
    evidence.source === "actual-callback" &&
    evidence.workflowStepId === facts.workflowStepId &&
    facts.scopeKey === evidence.scopeKey &&
    facts.deploymentId === evidence.deploymentId &&
    facts.workflowDefinitionId === evidence.workflowDefinitionId &&
    facts.workflowRunId === evidence.workflowRunId &&
    facts.envelopeId === evidence.envelopeId &&
    facts.operationId === evidence.operationId &&
    facts.attemptId === evidence.attemptId &&
    facts.queueStepId === evidence.queueStepId &&
    facts.carrierSequence === evidence.carrierSequence &&
    receipt.workflow.profileVersion === evidence.profileVersion &&
    evidence.nativeMessageId === null &&
    evidence.nativeMessageOutcome.kind === "unobserved" &&
    ((facts.fixedDeadline === null && evidence.originalFixedDeadline === null) ||
      (facts.fixedDeadline !== null &&
        evidence.originalFixedDeadline !== null &&
        sameInstant(facts.fixedDeadline, evidence.originalFixedDeadline)))
  );
}
function sameVercelNativeMessageOutcome(
  left: import("./static-authority-types.ts").VercelNativeMessageOutcome,
  right: import("./static-authority-types.ts").VercelNativeMessageOutcome,
): boolean {
  return (
    left.kind === right.kind &&
    (left.kind !== "returned" || (right.kind === "returned" && left.messageId === right.messageId))
  );
}

async function issueVercelProviderHandoffProof(
  context: ActualExecutionContext,
  input: VercelProviderHandoffProofInput,
): Promise<ProviderHandoffProof> {
  const record = input.record;

  if (
    record.provider !== "vercel" ||
    record.evidence.provider !== "vercel" ||
    (record.source !== "vercel-start-response" &&
      record.source !== "actual-workflow-callback" &&
      record.source !== "vercel-successor-send-response") ||
    (input.receipt.kind !== "workflow-start-confirmed" &&
      input.receipt.kind !== "workflow-delivery-confirmed" &&
      input.receipt.kind !== "workflow-successor-confirmed") ||
    !sameRef(record.evidence.providerReceipt, input.receiptRef) ||
    !sameVercelWorkflowReceipt(record.evidence, input.receipt)
  )
    throw new TypeError("Vercel handoff receipt does not match its native source");

  const fields =
    input.receipt.kind === "workflow-delivery-confirmed"
      ? input.receipt.workflow.facts
      : input.receipt.workflow;
  const profileVersion = input.receipt.workflow.profileVersion;

  if (
    fields.envelopeId !== record.envelopeId ||
    fields.operationId !== record.operationId ||
    fields.attemptId !== record.attemptId ||
    fields.queueStepId !== record.evidence.queueStepId ||
    fields.carrierSequence !== record.carrierSequence ||
    fields.candidateId !== record.candidateId ||
    fields.candidateSequence !== record.candidateSequence ||
    profileVersion !== record.evidence.profileVersion ||
    !sameNullableRef(fields.regenerationRequestAnchor, record.regenerationRequestAnchor) ||
    !sameNullableInstant(fields.fixedDeadline, record.fixedDeadline)
  )
    throw new TypeError("Vercel receipt fields do not match the actual handoff identity");

  const encoded = await staticAuthorityPayloadCodec.encode("provider-receipt", input.receipt);

  if (
    input.receiptRef.kind !== "provider-receipt" ||
    input.receiptRef.digest !== encoded.digest ||
    input.receiptRef.byteLength !== encoded.bytes.byteLength ||
    input.receiptRef.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        record.scopeKey,
        "provider-receipt",
        encoded.digest,
      )
  )
    throw new TypeError("Vercel handoff receipt reference is not the exact sealed receipt");

  return storeProviderHandoffProof(context, record);
}
function issueProviderHandoffProof(
  context: ActualExecutionContext,
  input: ProviderHandoffProofRecord,
): ProviderHandoffProof {
  if (input.provider === "vercel")
    throw new TypeError("Vercel handoff proofs require the exact receipt content");

  return storeProviderHandoffProof(context, input);
}

function storeProviderHandoffProof(
  context: ActualExecutionContext,
  input: ProviderHandoffProofRecord,
): ProviderHandoffProof {
  if (
    input.execution !== context ||
    !input.scopeKey ||
    !input.envelopeId ||
    !input.operationId ||
    !input.attemptId ||
    input.evidence.provider !== input.provider ||
    input.evidence.envelopeId !== input.envelopeId ||
    input.evidence.operationId !== input.operationId ||
    input.evidence.attemptId !== input.attemptId ||
    (input.candidateId === null) !== (input.candidateSequence === null) ||
    (input.candidateId === null) !== (input.candidateEnvelope === null) ||
    (input.candidateSequence !== null &&
      (!Number.isSafeInteger(input.candidateSequence) || input.candidateSequence < 1))
  )
    throw new TypeError("Handoff proof does not match its authenticated provider event");

  if (input.evidence.provider === "vercel") {
    const evidence = input.evidence;
    const sourceMatches =
      (input.source === "vercel-start-response" && evidence.source === "start-response") ||
      (input.source === "actual-workflow-callback" && evidence.source === "actual-callback") ||
      (input.source === "vercel-successor-send-response" &&
        evidence.source === "successor-send-response");

    if (
      input.provider !== "vercel" ||
      !sourceMatches ||
      input.deliveryEnvelopeId !== null ||
      input.receivedAt !== null ||
      evidence.scopeKey !== input.scopeKey ||
      input.carrierSequence !== evidence.carrierSequence ||
      (input.regenerationRequestAnchor !== null && input.fixedDeadline === null) ||
      !sameNullableInstant(input.fixedDeadline, evidence.originalFixedDeadline) ||
      (input.source === "vercel-successor-send-response" &&
        !["returned", "unobserved"].includes(evidence.nativeMessageOutcome.kind))
    )
      throw new TypeError("Vercel handoff proof does not match its exact native receipt");
  } else {
    if (
      input.provider === "vercel" ||
      (input.source === "actual-sqs-delivery"
        ? input.provider !== "aws" ||
          input.deliveryEnvelopeId !== input.envelopeId ||
          input.receivedAt === null
        : input.deliveryEnvelopeId !== null || input.receivedAt !== null) ||
      (input.source === "alarm-transaction" && input.provider !== "cloudflare") ||
      (input.source !== "send-response" &&
        input.source !== "persisted-wake" &&
        input.source !== "alarm-transaction" &&
        input.source !== "actual-sqs-delivery")
    )
      throw new TypeError("Handoff proof does not match its authenticated provider event");
  }

  let evidence: ProviderHandoffEvidence;

  if (input.evidence.provider === "vercel") {
    evidence = Object.freeze({
      ...input.evidence,
      providerReceipt: frozenRef(input.evidence.providerReceipt),
      originalFixedDeadline:
        input.evidence.originalFixedDeadline === null
          ? null
          : frozenInstant(input.evidence.originalFixedDeadline),
    });
  } else {
    evidence = Object.freeze({
      ...input.evidence,
      providerReceipt:
        input.evidence.providerReceipt === null ? null : frozenRef(input.evidence.providerReceipt),
      queueRetainsUntil:
        input.evidence.queueRetainsUntil === null
          ? null
          : frozenInstant(input.evidence.queueRetainsUntil),
      visibilityUntil:
        input.evidence.visibilityUntil === null
          ? null
          : frozenInstant(input.evidence.visibilityUntil),
    });
  }

  const record: ProviderHandoffProofRecord = Object.freeze({
    ...input,
    evidence,
    candidateEnvelope: input.candidateEnvelope === null ? null : frozenRef(input.candidateEnvelope),
    regenerationRequestAnchor:
      input.regenerationRequestAnchor === null ? null : frozenRef(input.regenerationRequestAnchor),
    fixedDeadline: input.fixedDeadline === null ? null : frozenInstant(input.fixedDeadline),
    receivedAt: input.receivedAt === null ? null : frozenInstant(input.receivedAt),
  });
  const proof = Object.freeze({}) as unknown as ProviderHandoffProof;

  providerHandoffProofRecords.set(proof, record);
  return proof;
}
function readProviderHandoffProof(
  context: ActualExecutionContext,
  proof: ProviderHandoffProof,
): Readonly<ProviderHandoffProofRecord> | undefined {
  const record = providerHandoffProofRecords.get(proof);

  return record?.execution === context ? record : undefined;
}

interface VercelHandoffRouteCheckInput {
  readonly context: ActualExecutionContext;
  readonly configuration: StaticProviderConfiguration;
  readonly profile: import("./static-authority-types.ts").VercelWorkflowCarrierProfile;
  readonly proof: ProviderHandoffProof;
  readonly evidence: import("./static-authority-types.ts").VercelHandoffEvidence;
  readonly scopeKey: ScopeKey;
  readonly operationId: string;
  readonly attemptId: string;
  readonly envelopeId: string;
  readonly fixedDeadline: PolicyInstant | null;
  readonly carrierSequence?: number;
  readonly candidate?: AdmissionCandidateRow;
}
function validateVercelHandoffRoute(input: VercelHandoffRouteCheckInput): boolean {
  const resources = input.configuration.resources;
  const profile = readVercelWorkflowCarrierProfile(
    input.context,
    input.configuration,
    input.profile,
  );
  const proof = readProviderHandoffProof(input.context, input.proof);
  const evidence = input.evidence;

  if (
    !profile ||
    resources.provider !== "vercel" ||
    !sameVercelResources(resources, profile.observation.resources) ||
    !proof ||
    proof.provider !== "vercel" ||
    proof.evidence.provider !== "vercel" ||
    !sameVercelHandoffEvidence(proof.evidence, evidence) ||
    proof.scopeKey !== input.scopeKey ||
    evidence.scopeKey !== input.scopeKey ||
    proof.operationId !== input.operationId ||
    proof.attemptId !== input.attemptId ||
    evidence.operationId !== input.operationId ||
    evidence.attemptId !== input.attemptId ||
    evidence.envelopeId !== input.envelopeId ||
    evidence.deploymentId !== resources.deploymentId ||
    evidence.workflowDefinitionId !== resources.workflowDefinitionId ||
    evidence.profileVersion !== profile.observation.profileVersion ||
    !sameNullableInstant(evidence.originalFixedDeadline, input.fixedDeadline) ||
    !sameNullableInstant(proof.fixedDeadline, input.fixedDeadline) ||
    (input.carrierSequence !== undefined && evidence.carrierSequence !== input.carrierSequence)
  )
    return false;

  if (
    input.candidate &&
    (proof.candidateId !== input.candidate.candidateId ||
      proof.candidateSequence !== input.candidate.candidateSequence ||
      proof.candidateEnvelope === null ||
      !sameRef(proof.candidateEnvelope, input.candidate.envelope) ||
      proof.carrierSequence !== input.candidate.queueSendSequence ||
      input.candidate.currentQueueStepId !== evidence.queueStepId ||
      evidence.envelopeId !== stableId("delivery-envelope", [evidence.queueStepId]) ||
      !sameNullableRef(proof.regenerationRequestAnchor, input.candidate.regenerationRequestAnchor))
  )
    return false;

  return true;
}
function validateVercelAdmissionWake(input: {
  readonly context?: ActualExecutionContext;
  readonly configuration?: StaticProviderConfiguration;
  readonly profile?: import("./static-authority-types.ts").VercelWorkflowCarrierProfile;
  readonly proof?: ProviderHandoffProof;
  readonly wake: AdmissionWake;
  readonly candidate: AdmissionCandidateRow;
  readonly deadline: PolicyInstant | null;
}): boolean {
  const wake = input.wake;
  const stepId = input.candidate.currentQueueStepId;

  return (
    wake.provider === "vercel" &&
    wake.atomicWake === null &&
    wake.evidence.provider === "vercel" &&
    stepId !== null &&
    input.candidate.queueSendSequence > 0 &&
    !!input.context &&
    !!input.configuration &&
    !!input.profile &&
    !!input.proof &&
    validateVercelHandoffRoute({
      context: input.context,
      configuration: input.configuration,
      profile: input.profile,
      proof: input.proof,
      evidence: wake.evidence,
      scopeKey: input.candidate.key.scopeKey,
      operationId: input.candidate.operationId,
      attemptId: input.candidate.initialAttemptId,
      envelopeId: stableId("delivery-envelope", [stepId]),
      fixedDeadline: input.deadline,
      carrierSequence: input.candidate.queueSendSequence,
      candidate: input.candidate,
    })
  );
}
function issueFullExpiryProof(
  context: ActualExecutionContext,
  input: FullExpiryProofRecord,
): FullExpiryProof {
  if (
    !input.key.scopeKey ||
    !input.key.revision ||
    input.key.keyBytes.kind !== "idempotency-key" ||
    !input.key.keyDigest ||
    !input.previousOperationId ||
    !input.keyEpoch ||
    !Number.isSafeInteger(input.keyRowVersion) ||
    input.keyRowVersion < 1 ||
    !timeIsExpired(input.observedAt, input.lookupUntil)
  )
    throw new TypeError("Full-expiry proof is incomplete or not yet authoritative");

  const record: FullExpiryProofRecord = Object.freeze({
    key: Object.freeze({ ...input.key, keyBytes: frozenRef(input.key.keyBytes) }),
    previousOperationId: input.previousOperationId,
    keyEpoch: input.keyEpoch,
    keyRowVersion: input.keyRowVersion,
    observedAt: frozenInstant(input.observedAt),
    lookupUntil: frozenInstant(input.lookupUntil),
  });
  const proof = Object.freeze({}) as unknown as FullExpiryProof;

  fullExpiryProofRecords.set(proof, { context, record });
  return proof;
}

function readFullExpiryProof(
  context: ActualExecutionContext,
  proof: FullExpiryProof,
): Readonly<FullExpiryProofRecord> | undefined {
  const value = fullExpiryProofRecords.get(proof);

  return value !== undefined && value.context === context ? value.record : undefined;
}

function conditionFromFullExpiryProof(
  context: ActualExecutionContext,
  proof: FullExpiryProof,
  expectedFence: number,
): FullExpiryCondition | null {
  const record = readFullExpiryProof(context, proof);

  if (
    !record ||
    !Number.isSafeInteger(expectedFence) ||
    expectedFence < 1 ||
    !timeIsExpired(record.observedAt, record.lookupUntil)
  )
    return null;

  const condition: FullExpiryCondition = Object.freeze({
    key: record.key,
    previousOperationId: record.previousOperationId,
    expectedKeyEpoch: record.keyEpoch,
    expectedKeyRowVersion: record.keyRowVersion,
    expectedFence,
    authoritativeLookupUntil: record.lookupUntil,
  });

  fullExpiryConditionRecords.set(condition, { context, proof });
  return condition;
}

function isIssuedFullExpiryCondition(condition: FullExpiryCondition): boolean {
  return fullExpiryConditionRecords.has(condition);
}

async function issueSharedLiveActivationProof(
  context: ActualExecutionContext,
  originEntry: object,
  evidenceRef: SharedLiveActivationEvidenceRef,
  content: import("./static-authority-types.ts").SharedLiveActivationEvidence,
): Promise<SharedLiveActivationProof | null> {
  if (
    originEntry === null ||
    typeof originEntry !== "object" ||
    evidenceRef.kind !== "shared-live-activation" ||
    !content.scopeKey ||
    !content.activatedIdentity ||
    !content.sourceEvidenceDigest ||
    !Number.isSafeInteger(content.sharedAuthorityVersion) ||
    content.sharedAuthorityVersion < 1
  )
    return null;

  const encoded = await staticAuthorityPayloadCodec.encode("shared-live-activation", content);

  if (
    encoded.digest !== evidenceRef.digest ||
    encoded.bytes.byteLength !== evidenceRef.byteLength ||
    evidenceRef.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        content.scopeKey,
        "shared-live-activation",
        encoded.digest,
      )
  )
    return null;

  const record: SharedLiveActivationProofRecord = Object.freeze({
    context,
    originEntry,
    evidence: frozenRef(evidenceRef),
  });
  const proof = Object.freeze({}) as unknown as SharedLiveActivationProof;

  sharedLiveActivationProofRecords.set(proof, {
    record,
    content: Object.freeze({ ...content }),
  });
  return proof;
}

function readSharedLiveActivationProof(
  context: ActualExecutionContext,
  proof: SharedLiveActivationProof,
): Readonly<SharedLiveActivationProofRecord> | undefined {
  const value = sharedLiveActivationProofRecords.get(proof);

  return value !== undefined && value.record.context === context ? value.record : undefined;
}

function readSelectorIndexVerificationReceipt(
  context: ActualExecutionContext,
  receipt: SelectorIndexVerificationReceipt,
):
  | Readonly<{
      readonly context: ActualExecutionContext;
      readonly record: SelectorIndexVerificationRecord;
      readonly manifestRef: SelectorManifestRef;
      readonly receipt: SelectorIndexVerificationReceipt;
    }>
  | undefined {
  const value = selectorVerificationRecords.get(receipt);

  if (!value || value.context !== context) return undefined;
  return Object.freeze({ ...value, receipt });
}

function readCompleteAuthorityReadToken(
  context: ActualExecutionContext,
  token: CompleteAuthorityReadToken,
): Readonly<CompleteAuthorityReadRecord> | undefined {
  const record = completeAuthorityReadRecords.get(token);

  return record?.context === context ? record : undefined;
}

async function issueServingAuthorityReadToken(
  context: ActualExecutionContext,
  view: ServingAuthorityView,
  artifactSet: CompleteArtifactSet,
  finalizedTags: import("./static-authority-types.ts").FinalizedTagFacts,
  matchingIntents: readonly MatchedIntentSelectors[],
): Promise<ServingAuthorityReadToken | null> {
  const pointer = view.pointer;
  const knownRows = matchingIntents.flatMap((matched) =>
    matched.entries.flatMap((entry) => (entry.row === null ? [] : [entry.row])),
  );
  const expectedIntents = matchingIntents.map((matched) => matched.intent);

  if (
    !view.scopeKey ||
    !view.publicationRevision ||
    !Number.isSafeInteger(view.revisionAuthorityVersion) ||
    view.revisionAuthorityVersion < 1 ||
    !Number.isSafeInteger(view.fence) ||
    view.fence < 1 ||
    pointer.scopeKey !== view.scopeKey ||
    pointer.variantId !== artifactSet.tags.variantId ||
    pointer.pageId !== artifactSet.tags.pageId ||
    !sameBoundTags(pointer.finalizedTags, artifactSet.tags) ||
    !sameRef(pointer.artifacts.association, artifactSet.association) ||
    expectedIntents.length !== view.matchingEffectiveIntents.length ||
    !expectedIntents.every((intent) =>
      view.matchingEffectiveIntents.some((row) => sameIntentRow(intent, row)),
    ) ||
    view.matchingSelectorCutoffs.some(
      (row) => !knownRows.some((known) => sameSelectorRow(known, row)),
    ) ||
    finalizedTags.variantId !== pointer.variantId ||
    finalizedTags.pageId !== pointer.pageId
  )
    return null;

  const tagSeal = await staticAuthorityPayloadCodec.encode("raw-finalized-tags", finalizedTags);

  if (
    !sameRef(artifactSet.tags.rawTags, pointer.finalizedTags.rawTags) ||
    tagSeal.digest !== artifactSet.tags.rawTags.digest ||
    tagSeal.bytes.byteLength !== artifactSet.tags.rawTags.byteLength ||
    artifactSet.tags.rawTags.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        view.scopeKey,
        "raw-finalized-tags",
        tagSeal.digest,
      )
  )
    return null;

  const artifactSetDigest = await staticAuthorityPayloadCodec.digestValue(artifactSet);
  const pointerArtifactDigest = await staticAuthorityPayloadCodec.digestValue(pointer.artifacts);

  if (artifactSetDigest !== pointerArtifactDigest) return null;
  const finalizedTagDigest = await staticAuthorityPayloadCodec.digestValue(finalizedTags);
  const viewDigest = await staticAuthorityPayloadCodec.digestValue(view);
  const matchingIntentsDigest = await staticAuthorityPayloadCodec.digestValue(matchingIntents);
  const record: ServingAuthorityReadRecord = Object.freeze({
    context,
    scopeKey: view.scopeKey,
    publicationRevision: view.publicationRevision,
    revisionAuthorityVersion: view.revisionAuthorityVersion,
    fence: view.fence,
    variantId: pointer.variantId,
    pointerRowVersion: pointer.rowVersion,
    artifactSetDigest,
    finalizedTagDigest,
    staleEligibleUntil:
      view.staleEligibleUntil === null ? null : frozenInstant(view.staleEligibleUntil),
  });
  const token = Object.freeze({}) as unknown as ServingAuthorityReadToken;

  servingAuthorityReadRecords.set(token, record);
  servingAuthorityReadDetails.set(token, { viewDigest, matchingIntentsDigest });
  return token;
}

function readServingAuthorityReadToken(
  context: ActualExecutionContext,
  token: ServingAuthorityReadToken,
): Readonly<ServingAuthorityReadRecord> | undefined {
  const record = servingAuthorityReadRecords.get(token);

  return record?.context === context ? record : undefined;
}

async function canonicalSelectorManifestDigest(
  manifest: SelectorManifest,
): Promise<import("./static-authority-types.ts").ReadDigest> {
  return staticAuthorityPayloadCodec.digestValue({
    selectorSetId: manifest.selectorSetId,
    entries: manifest.entries,
    count: manifest.count,
  });
}

async function deriveSelectorMaterializationIdentity(
  input: SelectorMaterializationIdentityInput,
): Promise<SelectorMaterializationIdentity | null> {
  const { intent, manifest, currentProgress: progress } = input;
  const manifestDigest = await canonicalSelectorManifestDigest(manifest);

  if (
    !input.scopeKey ||
    !staticAuthorityPayloadCodec.isEffectiveIntentRow(intent) ||
    intent.indexState !== "pending" ||
    !staticAuthorityPayloadCodec.isSelectorMaterializationProgressRow(progress) ||
    progress.operationId !== intent.operationId ||
    progress.selectorSetId !== manifest.selectorSetId ||
    progress.manifestDigest !== manifestDigest ||
    progress.coveredCount !== progress.nextSequence - 1 ||
    progress.nextSequence < 1 ||
    progress.nextSequence > manifest.count ||
    progress.progressVersion < 0 ||
    progress.coverageDigest.length === 0 ||
    manifest.count !== manifest.entries.length ||
    manifestDigest !== manifest.canonicalDigest
  )
    return null;

  // Fence changes and proposed chunk width do not create a new logical step.
  const transitionId = stableId("static-authority/selector-materialization/v1", [
    input.scopeKey,
    intent.operationId,
    manifest.selectorSetId,
    manifestDigest,
    String(progress.nextSequence),
    progress.nextCursor === null ? "cursor:none" : "cursor:some:" + progress.nextCursor,
    String(progress.coveredCount),
    String(progress.progressVersion),
    progress.coverageDigest,
  ]);

  return Object.freeze({
    transitionId,
    physicalAttemptSequence: 1,
    commitAttemptId: deriveAuthorityCommitAttemptId(input.scopeKey, transitionId, 1),
  });
}

interface ResolvedSelectorMaterializationAttempt {
  readonly physicalAttemptSequence: number;
  readonly supersedesCommitAttemptId: CommitAttemptId | null;
  readonly supersededExclusion: CommitExclusionReceipt | null;
  readonly commitAttemptId: CommitAttemptId;
}

async function resolveSelectorMaterializationAttempt(input: {
  readonly build: SelectorMaterializationBuildInput;
  readonly identity: SelectorMaterializationIdentity;
  readonly manifestDigest: import("./static-authority-types.ts").ReadDigest;
}): Promise<ResolvedSelectorMaterializationAttempt | null> {
  const resolution = input.build.attemptResolution;

  if (resolution.kind === "first") {
    return Object.freeze({
      physicalAttemptSequence: 1,
      supersedesCommitAttemptId: null,
      supersededExclusion: null,
      commitAttemptId: input.identity.commitAttemptId,
    });
  }

  if (resolution.kind !== "after-exclusion") return null;

  const priorCommit = resolution.predecessorPlan;
  const marker = resolution.predecessorMarker;
  let encoded: {
    readonly digest: import("./static-authority-types.ts").ReadDigest;
    readonly bytes: Uint8Array;
  };
  let canonicalConditionsDigest: import("./static-authority-types.ts").ReadDigest;

  try {
    encoded = await staticAuthorityPayloadCodec.encode("authority-commit-plan", priorCommit);
    canonicalConditionsDigest = await deriveAuthorityExpectedConditionsDigest(priorCommit);
  } catch {
    return null;
  }

  if (
    priorCommit.kind !== "transition" ||
    priorCommit.scopeKey !== input.build.scopeKey ||
    priorCommit.transitionId !== input.identity.transitionId ||
    priorCommit.plan.kind !== "materialize-selector-range" ||
    priorCommit.plan.plan.transitionId !== input.identity.transitionId ||
    priorCommit.commitAttemptId !== priorCommit.plan.plan.commitAttemptId
  )
    return null;

  const prior = priorCommit.plan.plan;
  const priorSequence = prior.physicalAttemptSequence;
  const planRef: import("./static-authority-types.ts").AuthorityCommitPlanRef = {
    kind: "authority-commit-plan",
    objectKey: deriveAuthorityCommitPlanKey(input.build.scopeKey, priorCommit.commitAttemptId),
    digest: encoded.digest,
    byteLength: encoded.bytes.byteLength,
  };
  const exclusion = marker.negativeReceipt;

  if (
    !Number.isSafeInteger(priorSequence) ||
    priorSequence < 1 ||
    prior.commitAttemptId !==
      deriveAuthorityCommitAttemptId(
        input.build.scopeKey,
        input.identity.transitionId,
        priorSequence,
      ) ||
    prior.operationId !== input.build.intent.operationId ||
    !sameRef(prior.selectorSet, input.build.manifestRef) ||
    prior.manifestDigest !== input.manifestDigest ||
    prior.fromSequence !== input.build.currentProgress.nextSequence ||
    prior.sourceCursor !== input.build.currentProgress.nextCursor ||
    prior.expectedProgress !== input.build.currentProgress.progressVersion ||
    prior.expectedCoverageDigest !== input.build.currentProgress.coverageDigest ||
    !staticAuthorityPayloadCodec.isCommitAttemptRow(marker) ||
    marker.scopeKey !== input.build.scopeKey ||
    marker.commitAttemptId !== prior.commitAttemptId ||
    marker.transitionId !== input.identity.transitionId ||
    marker.status !== "excluded" ||
    marker.positiveReceipt !== null ||
    marker.expectedConditionsDigest !== priorCommit.expectedConditionsDigest ||
    marker.expectedConditionsDigest !== canonicalConditionsDigest ||
    marker.expectedFence !== prior.expectedFence ||
    !sameRef(marker.plan, planRef) ||
    marker.exactPlanDigest !== encoded.digest ||
    !exclusion ||
    exclusion.operationId !== input.build.intent.operationId ||
    !Number.isSafeInteger(exclusion.resultingFence) ||
    exclusion.resultingFence <= prior.expectedFence ||
    !validateCommitExclusionReceipt(priorCommit, planRef, encoded.digest, exclusion)
  )
    return null;

  if (
    (priorSequence === 1 &&
      (prior.supersedesCommitAttemptId !== null || prior.supersededExclusion !== null)) ||
    (priorSequence > 1 &&
      (!prior.supersedesCommitAttemptId ||
        !prior.supersededExclusion ||
        prior.supersededExclusion.transitionId !== input.identity.transitionId ||
        prior.supersededExclusion.commitAttemptId !== prior.supersedesCommitAttemptId ||
        prior.supersededExclusion.operationId !== input.build.intent.operationId ||
        prior.supersedesCommitAttemptId !==
          deriveAuthorityCommitAttemptId(
            input.build.scopeKey,
            input.identity.transitionId,
            priorSequence - 1,
          )))
  )
    return null;

  const sequence = priorSequence + 1;

  return Object.freeze({
    physicalAttemptSequence: sequence,
    supersedesCommitAttemptId: prior.commitAttemptId,
    supersededExclusion: exclusion,
    commitAttemptId: deriveAuthorityCommitAttemptId(
      input.build.scopeKey,
      input.identity.transitionId,
      sequence,
    ),
  });
}

// The canonical seed is also the complete coverage value for a zero-entry manifest.
async function selectorCoverageSeed(input: {
  readonly scopeKey: ScopeKey;
  readonly operationId: string;
  readonly selectorSetId: string;
  readonly manifestDigest: import("./static-authority-types.ts").ReadDigest;
  readonly expectedCount: number;
}): Promise<import("./static-authority-types.ts").ReadDigest> {
  return staticAuthorityPayloadCodec.digestValue({
    protocol: "hesperia-static-selector-coverage",
    version: 1,
    phase: "seed",
    scopeKey: input.scopeKey,
    operationId: input.operationId,
    selectorSetId: input.selectorSetId,
    manifestDigest: input.manifestDigest,
    expectedCount: input.expectedCount,
  });
}

async function selectorCoverageStep(input: {
  readonly previousDigest: import("./static-authority-types.ts").ReadDigest;
  readonly scopeKey: ScopeKey;
  readonly operationId: string;
  readonly selectorSetId: string;
  readonly manifestDigest: import("./static-authority-types.ts").ReadDigest;
  readonly fromSequence: number;
  readonly throughSequenceExclusive: number;
  readonly sourceCursor: import("./static-authority-types.ts").ReadCursor;
  readonly nextCursor: import("./static-authority-types.ts").ReadCursor;
  readonly rangeDigest: import("./static-authority-types.ts").ReadDigest;
}): Promise<import("./static-authority-types.ts").ReadDigest> {
  return staticAuthorityPayloadCodec.digestValue({
    protocol: "hesperia-static-selector-coverage",
    version: 1,
    phase: "range",
    previousDigest: input.previousDigest,
    scopeKey: input.scopeKey,
    operationId: input.operationId,
    selectorSetId: input.selectorSetId,
    manifestDigest: input.manifestDigest,
    fromSequence: input.fromSequence,
    throughSequenceExclusive: input.throughSequenceExclusive,
    sourceCursor: input.sourceCursor,
    nextCursor: input.nextCursor,
    rangeDigest: input.rangeDigest,
  });
}

function cloneSelectorManifest(manifest: SelectorManifest): SelectorManifest {
  return Object.freeze({
    selectorSetId: manifest.selectorSetId,
    entries: Object.freeze(manifest.entries.map((ref) => frozenRef(ref))),
    count: manifest.count,
    canonicalDigest: manifest.canonicalDigest,
  });
}

function cloneEffectiveIntent(intent: EffectiveIntentRow): EffectiveIntentRow {
  return Object.freeze({
    ...intent,
    freshness: Object.freeze({ ...intent.freshness }),
    manifest: frozenRef(intent.manifest),
    acceptedAt: frozenInstant(intent.acceptedAt),
    effectiveAt: frozenInstant(intent.effectiveAt),
  });
}

async function buildInitialSelectorProjection(
  input: InitialSelectorProjectionBuildInput,
): Promise<InitialSelectorProjectionBuildResult> {
  const authorityPlanBytes = await staticAuthorityPayloadCodec.encode(
    "authority-commit-plan",
    input.admission,
  );
  const admission = input.admission.plan;
  const canonicalIntent = input.canonicalIntent;
  const manifest = input.manifest;
  const canonicalIntentBytes = await staticAuthorityPayloadCodec.encode(
    "canonical-intent",
    canonicalIntent,
  );
  const manifestBytes = await staticAuthorityPayloadCodec.encode("selector-manifest", manifest);
  const manifestDigest = await canonicalSelectorManifestDigest(manifest);
  const acceptedAt = admission.acceptedClockBinding.acceptedAt;
  const nextFence = admission.expectedFence + 1;

  if (
    !input.scopeKey ||
    input.admission.scopeKey !== input.scopeKey ||
    input.admission.commitAttemptId !== admission.commitAttemptId ||
    input.admission.transitionId !== admission.transitionId ||
    authorityPlanBytes.digest !== input.admissionPlanRef.digest ||
    authorityPlanBytes.bytes.byteLength !== input.admissionPlanRef.byteLength ||
    input.admissionPlanRef.kind !== "authority-commit-plan" ||
    input.admissionPlanRef.objectKey !==
      deriveAuthorityCommitPlanKey(input.scopeKey, input.admission.commitAttemptId) ||
    admission.key.scopeKey !== input.scopeKey ||
    admission.key.revision !== admission.publicationRevision ||
    canonicalIntent.publicationRevision !== admission.publicationRevision ||
    canonicalIntent.operationKind !==
      (admission.initialRetryState === null ? "invalidate" : "regenerate") ||
    admission.candidateEffect.nextState !== "accepted" ||
    admission.candidateEffect.expectedState !== "admission-plan-ready" ||
    !sameRef(admission.canonicalIntent, {
      kind: "canonical-intent",
      objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
        input.scopeKey,
        "canonical-intent",
        canonicalIntentBytes.digest,
      ),
      digest: canonicalIntentBytes.digest,
      byteLength: canonicalIntentBytes.bytes.byteLength,
    }) ||
    !sameRef(admission.selectorManifest, {
      kind: "selector-manifest",
      objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
        input.scopeKey,
        "selector-manifest",
        manifestBytes.digest,
      ),
      digest: manifestBytes.digest,
      byteLength: manifestBytes.bytes.byteLength,
    }) ||
    !sameRef(canonicalIntent.selectorManifest, admission.selectorManifest) ||
    !sameRef(canonicalIntent.idempotencyKey, admission.key.keyBytes) ||
    canonicalIntent.idempotencyKey.digest !== admission.key.keyDigest ||
    admission.acceptedClockBinding.operationId !== admission.operationId ||
    admission.acceptedClockBinding.attemptId !== admission.initialAttemptId ||
    admission.acceptedClockBinding.source !== "initial-admission" ||
    admission.acceptedClockObservation.clockId !== "trusted-local-policy-clock" ||
    admission.acceptedClockObservation.observedAt !== acceptedAt.epochMs ||
    !Number.isSafeInteger(acceptedAt.epochMs) ||
    acceptedAt.observationId.length === 0 ||
    !Number.isSafeInteger(admission.expectedFence) ||
    admission.expectedFence < 1 ||
    !Number.isSafeInteger(nextFence) ||
    !Number.isSafeInteger(manifest.count) ||
    manifest.count < 0 ||
    manifest.count !== manifest.entries.length ||
    manifestDigest !== manifest.canonicalDigest ||
    manifestBytes.digest !== admission.selectorManifest.digest ||
    manifestBytes.bytes.byteLength !== admission.selectorManifest.byteLength ||
    admission.selectorManifest.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        input.scopeKey,
        "selector-manifest",
        manifestBytes.digest,
      )
  )
    return { kind: "mismatch" };

  const effectiveIntent: EffectiveIntentRow = Object.freeze({
    operationId: admission.operationId,
    operationKind: canonicalIntent.operationKind,
    freshness: Object.freeze({ ...canonicalIntent.freshness }),
    requiredPurge: canonicalIntent.requiredPurge,
    manifest: frozenRef(admission.selectorManifest),
    acceptedAt: frozenInstant(acceptedAt),
    effectiveAt: frozenInstant(acceptedAt),
    cutoffFence: nextFence,
    indexState: "pending",
    rowVersion: 1,
  });
  const progress: import("./static-authority-types.ts").SelectorMaterializationProgressRow =
    Object.freeze({
      operationId: admission.operationId,
      selectorSetId: manifest.selectorSetId,
      manifestDigest,
      nextSequence: 1,
      nextCursor: null,
      coveredCount: 0,
      coverageDigest: await selectorCoverageSeed({
        scopeKey: input.scopeKey,
        operationId: admission.operationId,
        selectorSetId: manifest.selectorSetId,
        manifestDigest,
        expectedCount: manifest.count,
      }),
      progressVersion: 0,
      fence: nextFence,
      rowVersion: 1,
    });

  return { kind: "ready", effectiveIntent, progress };
}

async function buildSelectorMaterialization(
  input: SelectorMaterializationBuildInput,
): Promise<SelectorMaterializationBuildResult> {
  const intent = input.intent;
  const progress = input.currentProgress;
  const manifest = input.manifest;
  const manifestDigest = await canonicalSelectorManifestDigest(manifest);
  const manifestBytes = await staticAuthorityPayloadCodec.encode("selector-manifest", manifest);

  if (
    !input.scopeKey ||
    !staticAuthorityPayloadCodec.isEffectiveIntentRow(intent) ||
    intent.indexState !== "pending" ||
    intent.operationId.length === 0 ||
    !sameRef(intent.manifest, input.manifestRef) ||
    !staticAuthorityPayloadCodec.isSelectorMaterializationProgressRow(progress) ||
    progress.operationId !== intent.operationId ||
    progress.selectorSetId !== manifest.selectorSetId ||
    progress.manifestDigest !== manifestDigest ||
    progress.coveredCount !== progress.nextSequence - 1 ||
    progress.nextSequence < 1 ||
    progress.nextSequence > manifest.count ||
    input.entries.length < 1 ||
    input.entries.length > manifest.count - progress.coveredCount ||
    !Number.isSafeInteger(input.currentScopeFence) ||
    input.currentScopeFence < progress.fence ||
    !Number.isSafeInteger(progress.progressVersion) ||
    !Number.isSafeInteger(progress.rowVersion) ||
    manifest.count !== manifest.entries.length ||
    manifestDigest !== manifest.canonicalDigest ||
    manifestBytes.digest !== input.manifestRef.digest ||
    manifestBytes.bytes.byteLength !== input.manifestRef.byteLength ||
    input.manifestRef.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        input.scopeKey,
        "selector-manifest",
        manifestBytes.digest,
      )
  )
    return { kind: "mismatch" };

  const fromSequence = progress.nextSequence;
  const throughSequenceExclusive = fromSequence + input.entries.length;
  const rows: SelectorIndexRow[] = [];

  for (let index = 0; index < input.entries.length; index++) {
    const entry = input.entries[index];
    const manifestEntry = manifest.entries[fromSequence - 1 + index];

    if (
      !entry ||
      !manifestEntry ||
      !sameRef(entry.ref, manifestEntry) ||
      entry.ref.kind !== "selector-entry"
    )
      return { kind: "mismatch" };

    const encoded = await staticAuthorityPayloadCodec.encode("selector-entry", entry.content);

    if (encoded.digest !== entry.ref.digest || encoded.bytes.byteLength !== entry.ref.byteLength)
      return { kind: "mismatch" };

    const selectorDigest = await staticAuthorityPayloadCodec.digestValue(entry.content);

    rows.push({
      sequence: fromSequence + index,
      selectorKind: entry.content.kind,
      selectorDigest,
      selectorEntry: frozenRef(entry.ref),
      operationId: intent.operationId,
      operationKind: intent.operationKind,
      freshness: intent.freshness,
      requiredPurge: intent.requiredPurge,
      selectorSetId: manifest.selectorSetId,
      manifest: frozenRef(input.manifestRef),
      acceptedAt: intent.acceptedAt,
      effectiveAt: intent.effectiveAt,
      cutoffFence: intent.cutoffFence,
      rowVersion: 1,
    });
  }

  const rangeWithoutDigest = {
    operationId: intent.operationId,
    selectorSetId: manifest.selectorSetId,
    fromSequence,
    throughSequenceExclusive,
    rows,
  };
  const rangeDigest = await staticAuthorityPayloadCodec.digestValue(rangeWithoutDigest);
  const rangeContent: SelectorIndexRange = Object.freeze({
    ...rangeWithoutDigest,
    rows: Object.freeze(rows),
    rangeDigest,
  });
  const rangeSeal = await sealPayload(input.scopeKey, "selector-range", rangeContent);
  const nextProgress = progress.progressVersion + 1;
  const nextCoverageDigest = await selectorCoverageStep({
    previousDigest: progress.coverageDigest,
    scopeKey: input.scopeKey,
    operationId: intent.operationId,
    selectorSetId: manifest.selectorSetId,
    manifestDigest,
    fromSequence,
    throughSequenceExclusive,
    sourceCursor: progress.nextCursor,
    nextCursor: input.nextCursor,
    rangeDigest,
  });
  const identity = await deriveSelectorMaterializationIdentity(input);

  if (!identity) return { kind: "mismatch" };
  const attempt = await resolveSelectorMaterializationAttempt({
    build: input,
    identity,
    manifestDigest,
  });

  if (!attempt) return { kind: "mismatch" };
  const transitionId = identity.transitionId;
  const plan: MaterializeSelectorPlan = {
    transitionId,
    operationId: intent.operationId,
    selectorSet: frozenRef(input.manifestRef),
    manifestDigest,
    fromSequence,
    throughSequenceExclusive,
    sourceCursor: progress.nextCursor,
    nextCursor: input.nextCursor,
    range: rangeSeal.ref,
    rangeDigest,
    expectedProgress: progress.progressVersion,
    expectedProgressRowVersion: progress.rowVersion,
    expectedCoverageDigest: progress.coverageDigest,
    nextProgress,
    nextCoverageDigest,
    expectedFence: input.currentScopeFence,
    physicalAttemptSequence: attempt.physicalAttemptSequence,
    supersedesCommitAttemptId: attempt.supersedesCommitAttemptId,
    supersededExclusion: attempt.supersededExclusion,
    commitAttemptId: attempt.commitAttemptId,
  };

  return {
    kind: "ready",
    plan,
    transactionInput: { kind: "materialize-selector-range", plan, rangeContent },
    rangeRef: rangeSeal.ref,
    rangeBytes: rangeSeal.bytes,
  };
}

function buildAppliedSelectorRangeAssociation(input: {
  readonly scopeKey: ScopeKey;
  readonly planRef: import("./static-authority-types.ts").AuthorityCommitPlanRef;
  readonly exactPlanDigest: import("./static-authority-types.ts").ReadDigest;
  readonly plan: AuthorityCommitPlan;
}): Promise<import("./static-authority-types.ts").AppliedSelectorRangeAssociationRow | null> {
  return buildAppliedSelectorRangeAssociationAsync(input);
}

// Persist this index row only in the same successful apply transaction as its marker and progress.
async function buildAppliedSelectorRangeAssociationAsync(input: {
  readonly scopeKey: ScopeKey;
  readonly planRef: import("./static-authority-types.ts").AuthorityCommitPlanRef;
  readonly exactPlanDigest: import("./static-authority-types.ts").ReadDigest;
  readonly plan: AuthorityCommitPlan;
}): Promise<import("./static-authority-types.ts").AppliedSelectorRangeAssociationRow | null> {
  const encoded = await staticAuthorityPayloadCodec.encode("authority-commit-plan", input.plan);

  if (
    input.plan.kind !== "transition" ||
    input.plan.scopeKey !== input.scopeKey ||
    input.plan.plan.kind !== "materialize-selector-range" ||
    input.plan.commitAttemptId !== input.plan.plan.plan.commitAttemptId ||
    input.plan.transitionId !== input.plan.plan.plan.transitionId ||
    !sameRef(input.planRef, {
      kind: "authority-commit-plan",
      objectKey: deriveAuthorityCommitPlanKey(input.scopeKey, input.plan.commitAttemptId),
      digest: encoded.digest,
      byteLength: encoded.bytes.byteLength,
    }) ||
    input.exactPlanDigest !== encoded.digest ||
    input.plan.expectedConditionsDigest !==
      (await deriveAuthorityExpectedConditionsDigest(input.plan))
  )
    return null;

  const inner = input.plan.plan.plan;
  const range = input.plan.plan.rangeContent;
  const rangeWithoutDigest = {
    operationId: range.operationId,
    selectorSetId: range.selectorSetId,
    fromSequence: range.fromSequence,
    throughSequenceExclusive: range.throughSequenceExclusive,
    rows: range.rows,
  };
  const rangeDigest = await staticAuthorityPayloadCodec.digestValue(rangeWithoutDigest);
  const encodedRange = await staticAuthorityPayloadCodec.encode("selector-range", range);

  if (
    inner.rangeDigest !== range.rangeDigest ||
    rangeDigest !== range.rangeDigest ||
    inner.fromSequence !== range.fromSequence ||
    inner.throughSequenceExclusive !== range.throughSequenceExclusive ||
    inner.operationId !== range.operationId ||
    input.plan.plan.rangeContent.selectorSetId !== range.selectorSetId ||
    encodedRange.digest !== inner.range.digest ||
    encodedRange.bytes.byteLength !== inner.range.byteLength ||
    inner.range.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        input.scopeKey,
        "selector-range",
        encodedRange.digest,
      ) ||
    range.rows.some((row) => !sameRef(row.manifest, inner.selectorSet))
  )
    return null;

  const association: import("./static-authority-types.ts").AppliedSelectorRangeAssociationRow =
    Object.freeze({
      scopeKey: input.scopeKey,
      operationId: inner.operationId,
      selectorSetId: range.selectorSetId,
      manifestDigest: inner.manifestDigest,
      fromSequence: inner.fromSequence,
      throughSequenceExclusive: inner.throughSequenceExclusive,
      commitAttemptId: input.plan.commitAttemptId,
      transitionId: input.plan.transitionId,
      planRef: frozenRef(input.planRef),
      exactPlanDigest: input.exactPlanDigest,
      rangeRef: frozenRef(inner.range),
      rangeDigest: inner.rangeDigest,
    });

  return staticAuthorityPayloadCodec.isAppliedSelectorRangeAssociationRow(association)
    ? association
    : null;
}

function beginSelectorCoverageFold(
  input: SelectorCoverageFoldStartInput,
): Promise<SelectorCoverageFold | null> {
  return beginSelectorCoverageFoldAsync(input);
}

async function beginSelectorCoverageFoldAsync(
  input: SelectorCoverageFoldStartInput,
): Promise<SelectorCoverageFold | null> {
  const intent = input.intent;
  const manifest = input.manifest;
  const manifestDigest = await canonicalSelectorManifestDigest(manifest);
  const manifestBytes = await staticAuthorityPayloadCodec.encode("selector-manifest", manifest);

  if (
    !input.scopeKey ||
    !staticAuthorityPayloadCodec.isEffectiveIntentRow(intent) ||
    intent.indexState !== "pending" ||
    !intent.operationId ||
    input.plan.operationId !== intent.operationId ||
    input.plan.selectorSetId !== manifest.selectorSetId ||
    input.plan.expectedCount !== manifest.count ||
    input.plan.expectedManifestDigest !== manifestDigest ||
    !Number.isSafeInteger(input.plan.expectedProgress) ||
    input.plan.expectedProgress < 0 ||
    !Number.isSafeInteger(input.plan.expectedFence) ||
    input.plan.expectedFence < intent.cutoffFence ||
    !sameRef(input.plan.manifest, input.manifestRef) ||
    !sameRef(intent.manifest, input.manifestRef) ||
    !sameRef(input.manifestRef, {
      kind: "selector-manifest",
      objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
        input.scopeKey,
        "selector-manifest",
        manifestBytes.digest,
      ),
      digest: manifestBytes.digest,
      byteLength: manifestBytes.bytes.byteLength,
    }) ||
    manifestDigest !== manifest.canonicalDigest ||
    manifest.count !== manifest.entries.length ||
    manifest.count < 0 ||
    !Number.isSafeInteger(intent.cutoffFence) ||
    intent.cutoffFence < 1 ||
    !Number.isSafeInteger(intent.rowVersion) ||
    intent.rowVersion < 1
  )
    return null;

  const fold = Object.freeze({}) as unknown as SelectorCoverageFold;

  selectorCoverageFolds.set(fold, {
    scopeKey: input.scopeKey,
    intent: cloneEffectiveIntent(intent),
    manifestRef: frozenRef(input.manifestRef),
    manifest: cloneSelectorManifest(manifest),
    manifestDigest,
    expectedCount: manifest.count,
    expectedProgress: input.plan.expectedProgress,
    expectedFence: input.plan.expectedFence,
    nextSequence: 1,
    nextCursor: null,
    coveredCount: 0,
    coverageDigest: await selectorCoverageSeed({
      scopeKey: input.scopeKey,
      operationId: intent.operationId,
      selectorSetId: manifest.selectorSetId,
      manifestDigest,
      expectedCount: manifest.count,
    }),
    progressVersion: 0,
    fence: intent.cutoffFence,
    rowVersion: 1,
  });
  return fold;
}

async function foldSelectorCoverageRange(
  fold: SelectorCoverageFold,
  evidence: SelectorMaterializationRangeEvidence,
): Promise<SelectorCoverageFoldResult> {
  const state = selectorCoverageFolds.get(fold);
  const association = evidence.association;
  const marker = evidence.marker;
  const commit = evidence.plan;

  if (
    !state ||
    !staticAuthorityPayloadCodec.isAppliedSelectorRangeAssociationRow(association) ||
    !staticAuthorityPayloadCodec.isCommitAttemptRow(marker) ||
    commit.kind !== "transition" ||
    commit.plan.kind !== "materialize-selector-range"
  )
    return { kind: "mismatch" };

  const materialization = commit.plan.plan;
  const receipt = marker.positiveReceipt;

  if (
    !receipt ||
    !("status" in receipt) ||
    !("candidateMutation" in receipt) ||
    marker.status !== "applied" ||
    marker.negativeReceipt !== null ||
    marker.scopeKey !== state.scopeKey ||
    marker.commitAttemptId !== association.commitAttemptId ||
    marker.transitionId !== association.transitionId ||
    !sameRef(marker.plan, association.planRef) ||
    marker.exactPlanDigest !== association.exactPlanDigest ||
    marker.expectedFence !== materialization.expectedFence ||
    receipt.status !== "applied" ||
    receipt.operationId !== state.intent.operationId ||
    receipt.commitAttemptId !== marker.commitAttemptId ||
    receipt.transitionId !== marker.transitionId ||
    !sameRef(receipt.plan, marker.plan) ||
    receipt.exactPlanDigest !== marker.exactPlanDigest ||
    receipt.candidateMutation !== null ||
    receipt.resultingFence !== materialization.expectedFence + 1 ||
    association.scopeKey !== state.scopeKey ||
    association.operationId !== state.intent.operationId ||
    association.selectorSetId !== state.manifest.selectorSetId ||
    association.manifestDigest !== state.manifestDigest ||
    association.fromSequence !== state.nextSequence ||
    association.throughSequenceExclusive <= association.fromSequence ||
    association.commitAttemptId !== materialization.commitAttemptId ||
    association.transitionId !== materialization.transitionId ||
    !sameRef(association.rangeRef, materialization.range) ||
    association.rangeDigest !== materialization.rangeDigest ||
    commit.scopeKey !== state.scopeKey ||
    commit.commitAttemptId !== materialization.commitAttemptId ||
    materialization.commitAttemptId !==
      deriveAuthorityCommitAttemptId(
        state.scopeKey,
        materialization.transitionId,
        materialization.physicalAttemptSequence,
      ) ||
    commit.transitionId !== materialization.transitionId ||
    materialization.operationId !== state.intent.operationId ||
    !sameRef(materialization.selectorSet, state.manifestRef) ||
    materialization.manifestDigest !== state.manifestDigest ||
    materialization.fromSequence !== state.nextSequence ||
    materialization.sourceCursor !== state.nextCursor ||
    materialization.expectedProgress !== state.progressVersion ||
    materialization.expectedProgressRowVersion !== state.rowVersion ||
    materialization.expectedCoverageDigest !== state.coverageDigest ||
    materialization.expectedFence < state.fence ||
    !Number.isSafeInteger(materialization.expectedFence) ||
    materialization.nextProgress !== state.progressVersion + 1 ||
    materialization.throughSequenceExclusive !== association.throughSequenceExclusive ||
    materialization.throughSequenceExclusive > state.expectedCount + 1 ||
    marker.expectedConditionsDigest !== commit.expectedConditionsDigest
  )
    return { kind: "mismatch" };

  const encodedPlan = await staticAuthorityPayloadCodec.encode("authority-commit-plan", commit);

  if (
    commit.expectedConditionsDigest !== (await deriveAuthorityExpectedConditionsDigest(commit)) ||
    encodedPlan.digest !== association.exactPlanDigest ||
    association.planRef.digest !== encodedPlan.digest ||
    association.planRef.byteLength !== encodedPlan.bytes.byteLength ||
    association.planRef.objectKey !==
      deriveAuthorityCommitPlanKey(state.scopeKey, commit.commitAttemptId)
  )
    return { kind: "mismatch" };

  const range = evidence.rangeContent;
  const rangeWithoutDigest = {
    operationId: range.operationId,
    selectorSetId: range.selectorSetId,
    fromSequence: range.fromSequence,
    throughSequenceExclusive: range.throughSequenceExclusive,
    rows: range.rows,
  };
  const computedRangeDigest = await staticAuthorityPayloadCodec.digestValue(rangeWithoutDigest);
  const encodedRange = await staticAuthorityPayloadCodec.encode("selector-range", range);
  const planRangeDigest = await staticAuthorityPayloadCodec.digestValue(commit.plan.rangeContent);

  if (
    encodedRange.digest !== materialization.range.digest ||
    encodedRange.bytes.byteLength !== materialization.range.byteLength ||
    materialization.range.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        state.scopeKey,
        "selector-range",
        encodedRange.digest,
      ) ||
    range.operationId !== state.intent.operationId ||
    range.selectorSetId !== state.manifest.selectorSetId ||
    range.fromSequence !== state.nextSequence ||
    range.throughSequenceExclusive !== materialization.throughSequenceExclusive ||
    range.rows.length !== range.throughSequenceExclusive - range.fromSequence ||
    computedRangeDigest !== range.rangeDigest ||
    range.rangeDigest !== materialization.rangeDigest ||
    planRangeDigest !== (await staticAuthorityPayloadCodec.digestValue(range))
  )
    return { kind: "mismatch" };

  if (evidence.entries.length !== range.rows.length) return { kind: "mismatch" };

  for (let index = 0; index < range.rows.length; index++) {
    const row = range.rows[index];
    const entry = evidence.entries[index];

    if (!row || !entry) return { kind: "mismatch" };
    const expectedRef = state.manifest.entries[row.sequence - 1];

    if (
      !expectedRef ||
      row.sequence !== state.nextSequence + index ||
      !sameRef(entry.ref, expectedRef) ||
      !sameRef(row.selectorEntry, entry.ref) ||
      row.selectorKind !== entry.content.kind ||
      row.operationId !== state.intent.operationId ||
      row.operationKind !== state.intent.operationKind ||
      !sameFreshness(row.freshness, state.intent.freshness) ||
      row.requiredPurge !== state.intent.requiredPurge ||
      row.selectorSetId !== state.manifest.selectorSetId ||
      !sameRef(row.manifest, state.manifestRef) ||
      !sameInstant(row.acceptedAt, state.intent.acceptedAt) ||
      !sameInstant(row.effectiveAt, state.intent.effectiveAt) ||
      row.cutoffFence !== state.intent.cutoffFence ||
      !Number.isSafeInteger(row.rowVersion) ||
      row.rowVersion < 1
    )
      return { kind: "mismatch" };

    const encodedEntry = await staticAuthorityPayloadCodec.encode("selector-entry", entry.content);
    const semanticDigest = await staticAuthorityPayloadCodec.digestValue(entry.content);

    if (
      encodedEntry.digest !== entry.ref.digest ||
      encodedEntry.bytes.byteLength !== entry.ref.byteLength ||
      entry.ref.objectKey !==
        staticAuthorityPayloadCodec.deriveObjectKey(
          state.scopeKey,
          "selector-entry",
          encodedEntry.digest,
        ) ||
      row.selectorDigest !== semanticDigest
    )
      return { kind: "mismatch" };
  }

  const nextCoverageDigest = await selectorCoverageStep({
    previousDigest: state.coverageDigest,
    scopeKey: state.scopeKey,
    operationId: state.intent.operationId,
    selectorSetId: state.manifest.selectorSetId,
    manifestDigest: state.manifestDigest,
    fromSequence: materialization.fromSequence,
    throughSequenceExclusive: materialization.throughSequenceExclusive,
    sourceCursor: materialization.sourceCursor,
    nextCursor: materialization.nextCursor,
    rangeDigest: materialization.rangeDigest,
  });

  if (nextCoverageDigest !== materialization.nextCoverageDigest) return { kind: "mismatch" };
  selectorCoverageFolds.set(fold, {
    ...state,
    nextSequence: materialization.throughSequenceExclusive,
    nextCursor: materialization.nextCursor,
    coveredCount: state.coveredCount + range.rows.length,
    coverageDigest: nextCoverageDigest,
    progressVersion: materialization.nextProgress,
    fence: receipt.resultingFence,
    rowVersion: materialization.expectedProgressRowVersion + 1,
  });
  return { kind: "advanced", fold };
}

function completeSelectorCoverageFold(
  input: SelectorCoverageFoldFinishInput,
): SelectorCoverageFoldFinishResult {
  const state = selectorCoverageFolds.get(input.fold);
  const progress = input.currentProgress;

  if (
    !state ||
    !staticAuthorityPayloadCodec.isSelectorMaterializationProgressRow(progress) ||
    !Number.isSafeInteger(input.finalScopeFence) ||
    input.finalScopeFence !== state.expectedFence ||
    input.finalScopeFence < state.fence ||
    progress.progressVersion !== state.expectedProgress ||
    progress.operationId !== state.intent.operationId ||
    progress.selectorSetId !== state.manifest.selectorSetId ||
    progress.manifestDigest !== state.manifestDigest ||
    progress.nextSequence !== state.nextSequence ||
    progress.nextCursor !== state.nextCursor ||
    progress.coveredCount !== state.coveredCount ||
    progress.coverageDigest !== state.coverageDigest ||
    progress.progressVersion !== state.progressVersion ||
    progress.fence !== state.fence ||
    progress.rowVersion !== state.rowVersion
  )
    return { kind: "mismatch" };

  if (state.coveredCount !== state.expectedCount || state.nextSequence !== state.expectedCount + 1)
    return {
      kind: "incomplete",
      nextSequence: state.nextSequence,
      coveredCount: state.coveredCount,
    };

  const verification = Object.freeze({}) as unknown as SelectorCoverageVerification;

  selectorCoverageVerifications.set(verification, {
    scopeKey: state.scopeKey,
    intent: state.intent,
    manifestRef: state.manifestRef,
    manifest: state.manifest,
    manifestDigest: state.manifestDigest,
    coverageDigest: state.coverageDigest,
    expectedCount: state.expectedCount,
    progressVersion: state.progressVersion,
    finalScopeFence: input.finalScopeFence,
    rowVersion: state.rowVersion,
  });
  selectorCoverageFolds.delete(input.fold);
  return { kind: "complete", verification };
}

async function issueSelectorVerificationReceipt(
  input: SelectorVerificationBuildInput,
): Promise<SelectorIndexVerificationReceipt | null> {
  const verified = selectorCoverageVerifications.get(input.verification);

  if (
    !verified ||
    verified.scopeKey !== input.scopeKey ||
    input.manifestRef.kind !== "selector-manifest" ||
    !sameRef(verified.manifestRef, input.manifestRef) ||
    input.manifest.selectorSetId !== verified.manifest.selectorSetId ||
    input.manifest.count !== verified.expectedCount ||
    !sameRef(verified.intent.manifest, input.manifestRef)
  )
    return null;

  const canonicalManifestDigest = await canonicalSelectorManifestDigest(input.manifest);
  const encodedManifest = await staticAuthorityPayloadCodec.encode(
    "selector-manifest",
    input.manifest,
  );

  if (
    canonicalManifestDigest !== verified.manifestDigest ||
    canonicalManifestDigest !== input.manifest.canonicalDigest ||
    encodedManifest.digest !== input.manifestRef.digest ||
    encodedManifest.bytes.byteLength !== input.manifestRef.byteLength ||
    input.manifestRef.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        input.scopeKey,
        "selector-manifest",
        encodedManifest.digest,
      )
  )
    return null;

  const record: SelectorIndexVerificationRecord = Object.freeze({
    context: input.context,
    operationId: verified.intent.operationId,
    selectorSetId: input.manifest.selectorSetId,
    manifestDigest: verified.manifestDigest,
    coveredPagesDigest: verified.coverageDigest,
    progressVersion: verified.progressVersion,
    fence: verified.finalScopeFence,
    rowVersion: verified.rowVersion,
  });
  const receipt = Object.freeze({
    verificationId: stableId("selector-verification", [
      record.operationId,
      input.manifest.selectorSetId,
      String(record.progressVersion),
      String(record.fence),
      String(record.rowVersion),
      verified.coverageDigest,
    ]),
    operationId: record.operationId,
    selectorSetId: input.manifest.selectorSetId,
    manifestDigest: verified.manifestDigest,
    expectedCount: verified.expectedCount,
    observedCount: verified.expectedCount,
    nextSequence: verified.expectedCount + 1,
    coverageDigest: verified.coverageDigest,
    indexDigest: verified.coverageDigest,
    progressVersion: record.progressVersion,
    fence: record.fence,
    rowVersion: record.rowVersion,
  }) as unknown as SelectorIndexVerificationReceipt;

  selectorVerificationRecords.set(receipt, {
    context: input.context,
    record,
    manifestRef: frozenRef(input.manifestRef),
  });
  return receipt;
}

async function buildSelectorActivationPlan(
  input: SelectorActivationBuildInput,
): Promise<ActivateSelectorPlan | null> {
  const stored = selectorVerificationRecords.get(input.receipt);
  const canonicalDigest = await staticAuthorityPayloadCodec.digestValue({
    selectorSetId: input.manifest.selectorSetId,
    entries: input.manifest.entries,
    count: input.manifest.count,
  });
  const encodedManifest = await staticAuthorityPayloadCodec.encode(
    "selector-manifest",
    input.manifest,
  );

  if (
    !stored ||
    stored.context !== input.context ||
    stored.record.operationId !== input.operationId ||
    stored.record.selectorSetId !== input.manifest.selectorSetId ||
    stored.record.manifestDigest !== canonicalDigest ||
    stored.record.coveredPagesDigest !== input.receipt.coverageDigest ||
    input.receipt.indexDigest !== input.receipt.coverageDigest ||
    stored.record.progressVersion !== input.expectedProgress ||
    stored.record.rowVersion !== input.receipt.rowVersion ||
    stored.record.fence !== input.expectedFence ||
    input.receipt.operationId !== input.operationId ||
    input.receipt.selectorSetId !== input.manifest.selectorSetId ||
    input.receipt.manifestDigest !== canonicalDigest ||
    input.receipt.expectedCount !== input.manifest.count ||
    input.receipt.observedCount !== input.manifest.count ||
    input.receipt.nextSequence !== input.manifest.count + 1 ||
    input.receipt.progressVersion !== input.expectedProgress ||
    input.receipt.fence !== input.expectedFence ||
    input.manifestRef.kind !== "selector-manifest" ||
    canonicalDigest !== input.manifest.canonicalDigest ||
    encodedManifest.digest !== input.manifestRef.digest ||
    encodedManifest.bytes.byteLength !== input.manifestRef.byteLength ||
    input.manifestRef.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        input.scopeKey,
        "selector-manifest",
        encodedManifest.digest,
      )
  )
    return null;

  const verification: SelectorVerificationCondition = {
    verificationId: input.receipt.verificationId,
    operationId: input.operationId,
    selectorSetId: input.manifest.selectorSetId,
    manifestDigest: input.receipt.manifestDigest,
    expectedCount: input.receipt.expectedCount,
    observedCount: input.receipt.observedCount,
    nextSequence: input.receipt.nextSequence,
    coverageDigest: input.receipt.coverageDigest,
    indexDigest: input.receipt.indexDigest,
    progressVersion: input.receipt.progressVersion,
    fence: input.receipt.fence,
    rowVersion: input.receipt.rowVersion,
  };
  const transitionId = stableId("activate-selector", [
    input.operationId,
    input.manifest.selectorSetId,
    String(input.expectedProgress),
  ]);
  const commitAttemptId = resolveFirstAuthorityCommitAttemptId(
    input.scopeKey,
    transitionId,
    input.commitAttemptId,
  );

  if (commitAttemptId === null) return null;

  return {
    kind: "activate-selector",
    transitionId,
    operationId: input.operationId,
    selectorSet: input.manifestRef,
    verification,
    expectedProgress: input.expectedProgress,
    expectedFence: input.expectedFence,
    commitAttemptId,
  };
}

async function digestPublicationAuthoritySnapshot(
  snapshot: PublicationAuthoritySnapshot,
): Promise<ReadDigest> {
  return staticAuthorityPayloadCodec.digestValue({
    scopeKey: snapshot.scopeKey,
    publicationRevision: snapshot.publicationRevision,
    revisionAuthorityVersion: snapshot.revisionAuthorityVersion,
    fence: snapshot.fence,
    variantGeneration: snapshot.variantGeneration,
    pointer: snapshot.pointer,
    matchingIntents: snapshot.matchingIntents.map((matched) => ({
      intent: matched.intent,
      entries: matched.entries,
    })),
  });
}

async function digestCompleteReadPublicationMatches(
  start: GenerationStart,
  tags: import("./static-authority-types.ts").FinalizedTagFacts,
  matchingIntents: readonly MatchedIntentSelectors[],
): Promise<ReadDigest> {
  const matchedRows: SelectorIndexRow[] = [];
  const matchedIntents: EffectiveIntentRow[] = [];

  for (const matched of matchingIntents) {
    let matchedAny = false;

    for (const entry of matched.entries) {
      if (!(await matchedSelectorEntryMatches(start.scopeKey, entry, matched.intent)))
        throw new TypeError("Complete read contains a mismatched selector entry");

      const match = selectorMatchesGeneration(entry.selector, start, tags);

      if (match === "unknown") throw new SelectedAssociationUnavailable();

      if (match) {
        if (entry.row !== null) matchedRows.push(entry.row);
        matchedAny = true;
      }
    }

    if (matchedAny) matchedIntents.push(matched.intent);
  }

  return staticAuthorityPayloadCodec.digestValue({
    matchedIntentRows: matchedIntents,
    matchedSelectorRows: matchedRows,
  });
}

async function issueCompleteAuthorityReadToken(
  context: ActualExecutionContext,
  input: CompleteAuthorityReadBuildInput,
): Promise<CompleteAuthorityReadToken> {
  const start = input.outputs.expectedStart;
  const generation = input.variantGeneration;
  const tags = input.finalizedTagFacts;
  const snapshot: PublicationAuthoritySnapshot = {
    scopeKey: input.scopeKey,
    publicationRevision: input.publicationRevision,
    revisionAuthorityVersion: input.revisionAuthorityVersion,
    fence: input.fence,
    variantGeneration: generation,
    pointer: input.pointer,
    matchingIntents: input.matchingIntents,
  };

  if (
    start.scopeKey !== input.scopeKey ||
    start.publicationRevision !== input.publicationRevision ||
    generation.scopeKey !== input.scopeKey ||
    generation.variantId !== start.variantId ||
    generation.pageId !== start.pageId ||
    generation.currentGenerationId !== start.generationId ||
    generation.currentGenerationOrdinal !== start.generationOrdinal ||
    generation.currentPassId !== start.passId ||
    generation.currentAttemptId !== start.attemptId ||
    !sameRef(generation.currentGenerationStart, input.generationStartRef) ||
    generation.rowVersion !== start.variantVersion ||
    (input.pointer !== null &&
      (input.pointer.scopeKey !== input.scopeKey ||
        input.pointer.variantId !== start.variantId ||
        input.pointer.pageId !== start.pageId))
  )
    throw new TypeError("Complete publication read does not name the candidate generation");

  if (
    tags.variantId !== start.variantId ||
    tags.pageId !== start.pageId ||
    new Set(tags.tags).size !== tags.tags.length ||
    tags.tags.some((tag, index) => {
      const previous = index > 0 ? tags.tags[index - 1] : undefined;

      return index > 0 && (previous === undefined || previous > tag);
    })
  )
    throw new TypeError("Candidate finalized tags do not match the generation");

  const startSeal = await staticAuthorityPayloadCodec.encode("generation-start", start);
  const associationSeal = await staticAuthorityPayloadCodec.encode(
    "producer-association",
    input.associationContent,
  );
  const tagSeal = await staticAuthorityPayloadCodec.encode("raw-finalized-tags", tags);

  if (
    startSeal.digest !== input.generationStartRef.digest ||
    startSeal.bytes.byteLength !== input.generationStartRef.byteLength ||
    input.generationStartRef.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        input.scopeKey,
        "generation-start",
        startSeal.digest,
      ) ||
    associationSeal.digest !== input.outputs.association.digest ||
    associationSeal.bytes.byteLength !== input.outputs.association.byteLength ||
    input.outputs.association.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        input.scopeKey,
        "producer-association",
        associationSeal.digest,
      ) ||
    tagSeal.digest !== input.outputs.finalizedTags.rawTags.digest ||
    tagSeal.bytes.byteLength !== input.outputs.finalizedTags.rawTags.byteLength ||
    input.outputs.finalizedTags.rawTags.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        input.scopeKey,
        "raw-finalized-tags",
        tagSeal.digest,
      )
  )
    throw new TypeError("Publication output refs do not match their complete payloads");

  if (
    !sameGenerationStart(input.associationContent.start, start) ||
    !sameRef(input.associationContent.metadata, input.outputs.artifactSet.metadata) ||
    !sameRef(input.associationContent.rawTags, input.outputs.finalizedTags.rawTags) ||
    !sameRef(input.outputs.finalizedTags.association, input.outputs.association) ||
    !sameRef(input.outputs.artifactSet.association, input.outputs.association) ||
    input.outputs.finalizedTags.variantId !== start.variantId ||
    input.outputs.finalizedTags.pageId !== start.pageId ||
    input.outputs.finalizedTags.generationId !== start.generationId ||
    input.outputs.finalizedTags.generationOrdinal !== start.generationOrdinal ||
    input.outputs.finalizedTags.passId !== start.passId ||
    input.outputs.finalizedTags.attemptId !== start.attemptId ||
    input.outputs.finalizedTags.variantVersion !== start.variantVersion ||
    input.outputs.finalizedTags.scopeFenceAtStart !== start.scopeFenceAtStart
  )
    throw new TypeError("Producer association and finalized tags are not bound to this start");

  const viewDigest = await digestPublicationAuthoritySnapshot(snapshot);
  const candidateOutputDigest = await staticAuthorityPayloadCodec.digestValue(input.outputs);
  const candidateTagDigest = await staticAuthorityPayloadCodec.digestValue(tags);
  const matchedRowsDigest = await digestCompleteReadPublicationMatches(
    start,
    tags,
    input.matchingIntents,
  );
  const record: CompleteAuthorityReadRecord = Object.freeze({
    context,
    scopeKey: input.scopeKey,
    publicationRevision: input.publicationRevision,
    revisionAuthorityVersion: input.revisionAuthorityVersion,
    fence: input.fence,
    candidateStartRef: input.generationStartRef,
    candidateOutputDigest,
    candidateTagDigest,
    targetGenerationRowVersion: generation.rowVersion,
    currentPointerRowVersion: input.pointer?.rowVersion ?? null,
    viewDigest,
  });

  if (input.revisionAuthorityVersion < 1 || input.fence < start.scopeFenceAtStart)
    throw new TypeError("Complete publication read lacks a valid authority view");

  const token = Object.freeze({}) as unknown as CompleteAuthorityReadToken;

  completeAuthorityReadRecords.set(token, record);
  completeAuthorityReadTagFacts.set(
    token,
    Object.freeze({
      variantId: tags.variantId,
      pageId: tags.pageId,
      tags: Object.freeze([...tags.tags]),
    }),
  );
  completeAuthorityReadMatchDigests.set(token, matchedRowsDigest);
  return token;
}

function samePublishedBody(
  left:
    | import("./static-authority-types.ts").PublishedDocumentRef
    | import("./static-authority-types.ts").PublishedNavigationRef,
  right:
    | import("./static-authority-types.ts").PublishedDocumentRef
    | import("./static-authority-types.ts").PublishedNavigationRef,
): boolean {
  return (
    sameRef(left.source, right.source) &&
    left.originKey === right.originKey &&
    left.digest === right.digest &&
    left.byteLength === right.byteLength &&
    sameRef(left.uploadReceipt, right.uploadReceipt) &&
    sameRef(left.readbackReceipt, right.readbackReceipt)
  );
}

function sameBoundTags(left: BoundFinalizedTagSet, right: BoundFinalizedTagSet): boolean {
  return (
    sameRef(left.association, right.association) &&
    sameRef(left.rawTags, right.rawTags) &&
    left.publicationRevision === right.publicationRevision &&
    left.variantId === right.variantId &&
    left.pageId === right.pageId &&
    left.generationId === right.generationId &&
    left.generationOrdinal === right.generationOrdinal &&
    left.passId === right.passId &&
    left.attemptId === right.attemptId &&
    left.variantVersion === right.variantVersion &&
    left.scopeFenceAtStart === right.scopeFenceAtStart
  );
}

async function validateAuthorityCommitCapabilities(
  context: ActualExecutionContext,
  verifiedPlan: AuthorityCommitPlan,
  capabilities: AuthorityCommitCapabilities,
  action: "apply" | "exclude",
): Promise<boolean> {
  if (verifiedPlan.kind === "admission")
    return (
      capabilities.kind === "none" &&
      verifiedPlan.plan.nextKeyEpoch ===
        deriveAdmissionKeyEpoch(verifiedPlan.plan.key, verifiedPlan.plan.transitionId)
    );

  const plan = verifiedPlan.plan;
  const identity = transitionPlanIdentity(plan, verifiedPlan.commitAttemptId);

  if (
    identity.transitionId !== verifiedPlan.transitionId ||
    identity.commitAttemptId !== verifiedPlan.commitAttemptId ||
    verifiedPlan.scopeKey.length === 0
  )
    return false;

  if (plan.kind === "advance-admission-candidate" && plan.mutation.phase === "alarm-confirmed") {
    if (action === "exclude" && capabilities.kind === "none") return true;
    if (capabilities.kind !== "candidate-alarm") return false;
    const proof = readProviderHandoffProof(context, capabilities.deliveryProof);

    return (
      proof !== undefined &&
      proof.provider === "cloudflare" &&
      proof.source === "persisted-wake" &&
      proof.scopeKey === verifiedPlan.scopeKey &&
      proof.candidateId === plan.candidateId &&
      proof.evidence.provider === "cloudflare" &&
      sameProviderEvidence(proof.evidence, plan.mutation.evidence)
    );
  }

  if (plan.kind === "takeover") {
    if (capabilities.kind !== "takeover") return false;
    const proof = readProviderHandoffProof(context, capabilities.deliveryProof);

    return (
      proof !== undefined &&
      proof.scopeKey === verifiedPlan.scopeKey &&
      proof.operationId === plan.operationId &&
      proof.attemptId === plan.attemptId &&
      sameProviderEvidence(proof.evidence, plan.deliveryEvidence)
    );
  }

  if (plan.kind === "publish-generation") {
    if (capabilities.kind !== "publication") return false;
    const token = capabilities.readToken;
    const read = readCompleteAuthorityReadToken(context, token);
    const tags = completeAuthorityReadTagFacts.get(token);
    const issuedMatchDigest = completeAuthorityReadMatchDigests.get(token);

    if (
      !read ||
      !tags ||
      !issuedMatchDigest ||
      read.scopeKey !== verifiedPlan.scopeKey ||
      read.publicationRevision !== plan.readBasis.publicationRevision ||
      read.revisionAuthorityVersion !== plan.readBasis.revisionAuthorityVersion ||
      read.fence !== plan.readBasis.expectedFence ||
      !sameRef(read.candidateStartRef, plan.readBasis.generationStart) ||
      read.targetGenerationRowVersion !== plan.readBasis.expectedVariantGenerationVersion ||
      read.currentPointerRowVersion !== plan.readBasis.expectedPointerRowVersion ||
      plan.readBasis.variantId !== plan.generationStart.variantId ||
      !sameGenerationStart(plan.generationStart, plan.outputs.expectedStart) ||
      !sameRef(plan.readBasis.candidateAssociation, plan.outputs.association) ||
      !sameBoundTags(plan.readBasis.candidateFinalizedTags, plan.outputs.finalizedTags) ||
      tags.variantId !== plan.generationStart.variantId ||
      tags.pageId !== plan.generationStart.pageId ||
      plan.outputs.finalizedTags.variantId !== tags.variantId ||
      plan.outputs.finalizedTags.pageId !== tags.pageId
    )
      return false;

    const outputDigest = await staticAuthorityPayloadCodec.digestValue(plan.outputs);
    const tagDigest = await staticAuthorityPayloadCodec.digestValue(tags);
    const artifactDigest = await staticAuthorityPayloadCodec.digestValue(plan.outputs.artifactSet);
    const basisArtifactDigest = await staticAuthorityPayloadCodec.digestValue(
      plan.readBasis.candidateArtifactSet,
    );
    const matchedDigest = await staticAuthorityPayloadCodec.digestValue({
      matchedIntentRows: plan.readBasis.matchedIntentRows,
      matchedSelectorRows: plan.readBasis.matchedSelectorRows,
    });
    const tagSeal = await staticAuthorityPayloadCodec.encode("raw-finalized-tags", tags);
    const candidateReadDigest = await staticAuthorityPayloadCodec.digestValue({
      viewDigest: read.viewDigest,
      scopeKey: verifiedPlan.scopeKey,
      publicationRevision: plan.readBasis.publicationRevision,
      revisionAuthorityVersion: plan.readBasis.revisionAuthorityVersion,
      fence: plan.readBasis.expectedFence,
      generationStart: plan.readBasis.generationStart,
      candidateAssociation: plan.readBasis.candidateAssociation,
      candidateFinalizedTags: plan.readBasis.candidateFinalizedTags,
      candidateTagFacts: tags,
      candidateArtifactSet: plan.readBasis.candidateArtifactSet,
      expectedVariantGenerationVersion: plan.readBasis.expectedVariantGenerationVersion,
      expectedPointerRowVersion: plan.readBasis.expectedPointerRowVersion,
      matchedIntentRows: plan.readBasis.matchedIntentRows,
      matchedSelectorRows: plan.readBasis.matchedSelectorRows,
    });

    return (
      outputDigest === read.candidateOutputDigest &&
      tagDigest === read.candidateTagDigest &&
      matchedDigest === issuedMatchDigest &&
      candidateReadDigest === plan.readBasis.candidateReadDigest &&
      artifactDigest === basisArtifactDigest &&
      tagSeal.digest === plan.outputs.finalizedTags.rawTags.digest &&
      tagSeal.bytes.byteLength === plan.outputs.finalizedTags.rawTags.byteLength &&
      sameRef(plan.outputs.finalizedTags.association, plan.outputs.association) &&
      sameRef(plan.outputs.artifactSet.association, plan.outputs.association)
    );
  }

  if (plan.kind === "record-shared-live-activation") {
    if (capabilities.kind !== "live-activation") return false;
    const issued = sharedLiveActivationProofRecords.get(capabilities.proof);

    if (
      !issued ||
      issued.record.context !== context ||
      !sameRef(issued.record.evidence, plan.activationEvidence)
    )
      return false;

    return (
      issued.content.scopeKey === verifiedPlan.scopeKey &&
      issued.content.activatedIdentity === plan.activatedIdentity &&
      issued.content.previousActivation === plan.supersededActivation &&
      issued.content.sharedAuthorityVersion === plan.sharedAuthorityVersion
    );
  }

  if (plan.kind === "activate-selector") {
    if (capabilities.kind !== "selector-activation") return false;
    const issued = readSelectorIndexVerificationReceipt(context, capabilities.verification);

    if (!issued || !sameRef(issued.manifestRef, plan.selectorSet)) return false;
    const row = issued.record;
    const receipt = issued.receipt;
    const condition = plan.verification;

    return (
      row.operationId === plan.operationId &&
      row.selectorSetId === receipt.selectorSetId &&
      row.manifestDigest === receipt.manifestDigest &&
      row.progressVersion === condition.progressVersion &&
      row.fence === condition.fence &&
      row.rowVersion === condition.rowVersion &&
      condition.verificationId === receipt.verificationId &&
      condition.operationId === receipt.operationId &&
      condition.selectorSetId === receipt.selectorSetId &&
      condition.manifestDigest === receipt.manifestDigest &&
      condition.expectedCount === receipt.expectedCount &&
      condition.observedCount === receipt.observedCount &&
      condition.nextSequence === receipt.nextSequence &&
      condition.coverageDigest === receipt.coverageDigest &&
      condition.indexDigest === receipt.indexDigest &&
      condition.progressVersion === receipt.progressVersion &&
      condition.fence === receipt.fence &&
      condition.rowVersion === receipt.rowVersion &&
      plan.expectedProgress === receipt.progressVersion &&
      plan.expectedFence === receipt.fence
    );
  }

  return capabilities.kind === "none";
}

async function candidatePublicationCutoff(
  start: GenerationStart,
  tags: import("./static-authority-types.ts").FinalizedTagFacts,
  intents: readonly MatchedIntentSelectors[],
): Promise<boolean | "unknown" | null> {
  for (const matched of intents) {
    for (const entry of matched.entries) {
      if (!(await matchedSelectorEntryMatches(start.scopeKey, entry, matched.intent))) return null;
      const match = selectorMatchesGeneration(entry.selector, start, tags);

      if (match === "unknown") return "unknown";

      if (
        match &&
        (start.scopeFenceAtStart < matched.intent.cutoffFence ||
          start.startedAt.epochMs <= matched.intent.effectiveAt.epochMs)
      )
        return true;
    }
  }

  return false;
}

async function buildPublicationPlan(
  input: PublicationPlanBuildInput,
): Promise<PublicationPlanBuildResult> {
  const { request, snapshot, retryState } = input;
  const start = request.generationStart;
  const outputs = request.outputs;
  const read = completeAuthorityReadRecords.get(input.readToken);

  if (
    !read ||
    read.context !== input.context ||
    read.scopeKey !== request.scopeKey ||
    read.scopeKey !== snapshot.scopeKey ||
    read.publicationRevision !== snapshot.publicationRevision ||
    read.revisionAuthorityVersion !== snapshot.revisionAuthorityVersion ||
    read.fence !== snapshot.fence ||
    read.fence < start.scopeFenceAtStart ||
    !sameRef(read.candidateStartRef, request.generationStartRef) ||
    read.targetGenerationRowVersion !== snapshot.variantGeneration.rowVersion ||
    read.currentPointerRowVersion !== (snapshot.pointer?.rowVersion ?? null) ||
    start.scopeKey !== request.scopeKey ||
    start.publicationRevision !== snapshot.publicationRevision ||
    !sameGenerationStart(outputs.expectedStart, start) ||
    !sameGenerationStart(input.associationContent.start, start) ||
    !sameRef(outputs.association, outputs.artifactSet.association) ||
    !sameRef(outputs.association, outputs.finalizedTags.association) ||
    !sameRef(outputs.artifactSet.tags.association, outputs.association) ||
    !sameRef(input.associationContent.metadata, outputs.artifactSet.metadata) ||
    !sameRef(input.associationContent.rawTags, outputs.finalizedTags.rawTags) ||
    !sameRef(
      input.associationContent.documentBody,
      input.associationContent.publishedDocument.source,
    ) ||
    !sameRef(
      input.associationContent.publishedDocument.source,
      outputs.artifactSet.kind === "terminal-response"
        ? outputs.artifactSet.responseBody.source
        : outputs.artifactSet.document.source,
    ) ||
    !samePublishedBody(
      input.associationContent.publishedDocument,
      outputs.artifactSet.kind === "terminal-response"
        ? outputs.artifactSet.responseBody
        : outputs.artifactSet.document,
    ) ||
    (outputs.artifactSet.kind === "resumable-document"
      ? input.associationContent.artifactKind !== "resumable-document" ||
        input.associationContent.publishedNavigation === null ||
        !samePublishedBody(
          input.associationContent.publishedNavigation,
          outputs.artifactSet.navigation,
        ) ||
        input.associationContent.navigationBody === null ||
        !sameRef(input.associationContent.navigationBody, outputs.artifactSet.navigation.source)
      : outputs.artifactSet.kind === "server-only-document"
        ? input.associationContent.artifactKind !== "server-only-document" ||
          input.associationContent.publishedNavigation !== null ||
          input.associationContent.navigationBody !== null
        : input.associationContent.artifactKind !== "terminal-response" ||
          input.associationContent.publishedNavigation !== null ||
          input.associationContent.navigationBody !== null) ||
    !sameRef(outputs.finalizedTags.rawTags, input.associationContent.rawTags) ||
    input.finalizedTagFacts.variantId !== start.variantId ||
    input.finalizedTagFacts.pageId !== start.pageId ||
    new Set(input.finalizedTagFacts.tags).size !== input.finalizedTagFacts.tags.length ||
    input.finalizedTagFacts.tags.some((tag, index) => {
      const previous = index > 0 ? input.finalizedTagFacts.tags[index - 1] : undefined;

      return index > 0 && (previous === undefined || previous > tag);
    }) ||
    outputs.finalizedTags.variantId !== start.variantId ||
    outputs.finalizedTags.pageId !== start.pageId ||
    outputs.finalizedTags.publicationRevision !== start.publicationRevision ||
    outputs.finalizedTags.generationId !== start.generationId ||
    outputs.finalizedTags.generationOrdinal !== start.generationOrdinal ||
    outputs.finalizedTags.passId !== start.passId ||
    outputs.finalizedTags.attemptId !== start.attemptId ||
    outputs.finalizedTags.variantVersion !== start.variantVersion ||
    outputs.finalizedTags.scopeFenceAtStart !== start.scopeFenceAtStart ||
    input.finalizedTagFacts.variantId !== outputs.finalizedTags.variantId ||
    input.finalizedTagFacts.pageId !== outputs.finalizedTags.pageId ||
    snapshot.variantGeneration.scopeKey !== request.scopeKey ||
    snapshot.variantGeneration.variantId !== start.variantId ||
    snapshot.variantGeneration.pageId !== start.pageId ||
    snapshot.variantGeneration.currentGenerationId !== start.generationId ||
    snapshot.variantGeneration.currentGenerationOrdinal !== start.generationOrdinal ||
    snapshot.variantGeneration.currentPassId !== start.passId ||
    snapshot.variantGeneration.currentAttemptId !== start.attemptId ||
    !sameRef(snapshot.variantGeneration.currentGenerationStart, request.generationStartRef) ||
    snapshot.variantGeneration.rowVersion !== start.variantVersion
  )
    return { kind: "not-current" };

  const actualViewDigest = await digestPublicationAuthoritySnapshot(snapshot);

  if (read.viewDigest !== actualViewDigest) return { kind: "mismatch" };
  const startSeal = await staticAuthorityPayloadCodec.encode("generation-start", start);
  const associationSeal = await staticAuthorityPayloadCodec.encode(
    "producer-association",
    input.associationContent,
  );
  const tagSeal = await staticAuthorityPayloadCodec.encode(
    "raw-finalized-tags",
    input.finalizedTagFacts,
  );

  if (
    startSeal.digest !== request.generationStartRef.digest ||
    startSeal.bytes.byteLength !== request.generationStartRef.byteLength ||
    associationSeal.digest !== outputs.association.digest ||
    associationSeal.bytes.byteLength !== outputs.association.byteLength ||
    tagSeal.digest !== outputs.finalizedTags.rawTags.digest ||
    tagSeal.bytes.byteLength !== outputs.finalizedTags.rawTags.byteLength
  )
    return { kind: "mismatch" };

  const candidateOutputDigest = await staticAuthorityPayloadCodec.digestValue(outputs);
  const candidateTagDigest = await staticAuthorityPayloadCodec.digestValue(input.finalizedTagFacts);

  if (
    read.candidateOutputDigest !== candidateOutputDigest ||
    read.candidateTagDigest !== candidateTagDigest
  )
    return { kind: "mismatch" };

  if (
    snapshot.pointer !== null &&
    snapshot.pointer.generationId === start.generationId &&
    snapshot.pointer.generationOrdinal === start.generationOrdinal &&
    sameRef(snapshot.pointer.artifacts.association, outputs.association) &&
    sameBoundTags(snapshot.pointer.finalizedTags, outputs.finalizedTags)
  )
    return { kind: "already-current" };

  if (
    snapshot.pointer !== null &&
    (snapshot.pointer.variantId !== start.variantId ||
      snapshot.pointer.pageId !== start.pageId ||
      snapshot.pointer.generationOrdinal >= start.generationOrdinal)
  )
    return { kind: "not-current" };

  if (timeIsExpired(input.now, input.fixedOverallDeadline)) return { kind: "expired" };

  if (
    retryState.scopeKey !== request.scopeKey ||
    retryState.operationId !== input.operationId ||
    retryState.originalDeadline.epochMs !== input.fixedOverallDeadline.epochMs ||
    retryState.originalDeadline.observationId !== input.fixedOverallDeadline.observationId ||
    retryState.nextAttemptIndex !== input.attemptIndex ||
    retryState.configuredAdditionalAttempts < retryState.remainingAdditionalAttempts ||
    retryState.remainingAdditionalAttempts < 0 ||
    retryState.remainingAdditionalAttempts !==
      retryState.configuredAdditionalAttempts - input.attemptIndex ||
    input.attemptIndex < 0 ||
    input.attemptIndex > retryState.configuredAdditionalAttempts
  )
    return { kind: "mismatch" };

  const cutoff = await candidatePublicationCutoff(
    start,
    input.finalizedTagFacts,
    snapshot.matchingIntents,
  );

  if (cutoff === null) return { kind: "mismatch" };
  if (cutoff === "unknown") return { kind: "unknown" };
  if (cutoff) return { kind: "cutoff" };

  const matchedRows: SelectorIndexRow[] = [];
  const matchedIntents: EffectiveIntentRow[] = [];

  for (const matched of snapshot.matchingIntents) {
    let matchedAny = false;

    for (const entry of matched.entries) {
      const match = selectorMatchesGeneration(entry.selector, start, input.finalizedTagFacts);

      if (match === "unknown") return { kind: "unknown" };

      if (match) {
        if (entry.row !== null) matchedRows.push(entry.row);
        matchedAny = true;
      }
    }

    if (matchedAny) matchedIntents.push(matched.intent);
  }

  const candidateReadDigest = await staticAuthorityPayloadCodec.digestValue({
    viewDigest: read.viewDigest,
    scopeKey: request.scopeKey,
    publicationRevision: snapshot.publicationRevision,
    revisionAuthorityVersion: snapshot.revisionAuthorityVersion,
    fence: snapshot.fence,
    generationStart: request.generationStartRef,
    candidateAssociation: outputs.association,
    candidateFinalizedTags: outputs.finalizedTags,
    candidateTagFacts: input.finalizedTagFacts,
    candidateArtifactSet: outputs.artifactSet,
    expectedVariantGenerationVersion: snapshot.variantGeneration.rowVersion,
    expectedPointerRowVersion: snapshot.pointer?.rowVersion ?? null,
    matchedIntentRows: matchedIntents,
    matchedSelectorRows: matchedRows,
  });
  const basis: PublicationReadBasis = {
    publicationRevision: snapshot.publicationRevision,
    revisionAuthorityVersion: snapshot.revisionAuthorityVersion,
    expectedFence: snapshot.fence,
    variantId: start.variantId,
    generationStart: request.generationStartRef,
    candidateAssociation: outputs.association,
    candidateFinalizedTags: outputs.finalizedTags,
    candidateArtifactSet: outputs.artifactSet,
    expectedVariantGenerationVersion: snapshot.variantGeneration.rowVersion,
    expectedPointerRowVersion: snapshot.pointer?.rowVersion ?? null,
    matchedIntentRows: matchedIntents,
    matchedSelectorRows: matchedRows,
    candidateReadDigest,
  };
  const transitionId = stableId("publish-generation", [
    request.scopeKey,
    start.generationId,
    start.passId,
    start.attemptId,
    String(input.attemptIndex),
  ]);
  const commitAttemptId = resolveFirstAuthorityCommitAttemptId(
    request.scopeKey,
    transitionId,
    input.commitAttemptId,
  );

  if (commitAttemptId === null) return { kind: "mismatch" };

  return {
    kind: "ready",
    eligibility: { kind: "eligible", staleEligibleUntil: null },
    plan: {
      kind: "publish-generation",
      transitionId,
      scopeKey: request.scopeKey,
      operationId: input.operationId,
      generationStart: start,
      outputs,
      readBasis: basis,
      expectedVariantVersion: start.variantVersion,
      expectedRetryStateVersion: retryState.rowVersion,
      attemptIndex: input.attemptIndex,
      fixedOverallDeadline: input.fixedOverallDeadline,
      commitAttemptId,
    },
  };
}

function sameIntentRow(left: EffectiveIntentRow, right: EffectiveIntentRow): boolean {
  return (
    left.operationId === right.operationId &&
    left.operationKind === right.operationKind &&
    sameFreshness(left.freshness, right.freshness) &&
    left.requiredPurge === right.requiredPurge &&
    sameRef(left.manifest, right.manifest) &&
    sameInstant(left.acceptedAt, right.acceptedAt) &&
    sameInstant(left.effectiveAt, right.effectiveAt) &&
    left.cutoffFence === right.cutoffFence &&
    left.indexState === right.indexState &&
    left.rowVersion === right.rowVersion
  );
}

/** A selected association cannot be proved by identity or digest alone. */
class SelectedAssociationUnavailable extends Error {
  readonly kind = "unknown";

  constructor() {
    super("The selected generation association is unavailable");
    this.name = "SelectedAssociationUnavailable";
  }
}

function selectorMatchesGeneration(
  selector: SemanticSelector,
  start: GenerationStart,
  tags: import("./static-authority-types.ts").FinalizedTagFacts,
): boolean | "unknown" {
  switch (selector.kind) {
    case "tag":
      return tags.tags.includes(selector.tagId);
    case "page":
      return selector.pageId === start.pageId;
    case "variant":
      return (
        selector.variantId === start.variantId &&
        selector.pageId === start.pageId &&
        selector.variantVersion === start.variantVersion
      );
    case "selected-regeneration":
      return "unknown";
    case "route-branch":
      return (
        selector.routeTreeIdentity === start.routeTreeIdentity &&
        (selector.branchRouteNodeId === start.routeNodeId ||
          start.routeAncestorIds.includes(selector.branchRouteNodeId))
      );
  }
}

function selectorRowMatchesIntent(
  row: SelectorIndexRow,
  selector: SemanticSelector,
  intent: EffectiveIntentRow,
): boolean {
  return (
    row.selectorKind === selector.kind &&
    row.operationId === intent.operationId &&
    row.operationKind === intent.operationKind &&
    sameFreshness(row.freshness, intent.freshness) &&
    row.requiredPurge === intent.requiredPurge &&
    sameRef(row.manifest, intent.manifest) &&
    sameInstant(row.acceptedAt, intent.acceptedAt) &&
    sameInstant(row.effectiveAt, intent.effectiveAt) &&
    row.cutoffFence === intent.cutoffFence &&
    row.selectorEntry.kind === "selector-entry" &&
    Number.isSafeInteger(row.sequence) &&
    row.sequence >= 1 &&
    Number.isSafeInteger(row.rowVersion) &&
    row.rowVersion >= 1
  );
}

async function matchedSelectorEntryMatches(
  scopeKey: ScopeKey,
  entry: MatchedSelectorEntry,
  intent: EffectiveIntentRow,
): Promise<boolean> {
  if (entry.row !== null)
    return (
      selectorRowMatchesIntent(entry.row, entry.selector, intent) &&
      entry.row.selectorDigest === (await staticAuthorityPayloadCodec.digestValue(entry.selector))
    );

  if (
    intent.indexState !== "pending" ||
    entry.manifest.count !== entry.manifest.entries.length ||
    !entry.manifest.entries.some((ref) => sameRef(ref, entry.selectorRef))
  )
    return false;

  try {
    const manifest = await staticAuthorityPayloadCodec.encode("selector-manifest", entry.manifest);
    const selector = await staticAuthorityPayloadCodec.encode("selector-entry", entry.selector);

    return (
      intent.manifest.digest === manifest.digest &&
      intent.manifest.byteLength === manifest.bytes.byteLength &&
      intent.manifest.objectKey ===
        staticAuthorityPayloadCodec.deriveObjectKey(
          scopeKey,
          "selector-manifest",
          manifest.digest,
        ) &&
      entry.selectorRef.digest === selector.digest &&
      entry.selectorRef.byteLength === selector.bytes.byteLength &&
      entry.selectorRef.objectKey ===
        staticAuthorityPayloadCodec.deriveObjectKey(scopeKey, "selector-entry", selector.digest) &&
      entry.manifest.canonicalDigest ===
        (await staticAuthorityPayloadCodec.digestValue({
          selectorSetId: entry.manifest.selectorSetId,
          entries: entry.manifest.entries,
          count: entry.manifest.count,
        }))
    );
  } catch {
    return false;
  }
}

async function evaluatePublicationEligibility(input: {
  readonly generationStart: GenerationStart;
  readonly finalizedTags: import("./static-authority-types.ts").FinalizedTagFacts;
  readonly configuredStaleAt: PolicyInstant | null;
  readonly matchingIntents: readonly MatchedIntentSelectors[];
  readonly previouslyEstablishedDeadline: PolicyInstant | null;
  readonly now: PolicyInstant;
}): Promise<PublicationEligibility> {
  let staleEligibleUntil = input.previouslyEstablishedDeadline;

  if (input.configuredStaleAt !== null) {
    const ageDeadline =
      input.generationStart.oldOutputFreshness.mode === "revoke"
        ? input.configuredStaleAt
        : addDuration(
            input.configuredStaleAt,
            input.generationStart.oldOutputFreshness.finiteStaleWindowMs,
          );

    if (staleEligibleUntil === null || ageDeadline.epochMs < staleEligibleUntil.epochMs)
      staleEligibleUntil = ageDeadline;
  }

  for (const matched of input.matchingIntents) {
    for (const entry of matched.entries) {
      if (
        !(await matchedSelectorEntryMatches(input.generationStart.scopeKey, entry, matched.intent))
      )
        return { kind: "mismatch" };

      const match = selectorMatchesGeneration(
        entry.selector,
        input.generationStart,
        input.finalizedTags,
      );

      if (match === "unknown") return { kind: "unknown" };
      if (!match) continue;
      const affectsCurrentPass =
        input.generationStart.scopeFenceAtStart < matched.intent.cutoffFence ||
        input.generationStart.startedAt.epochMs <= matched.intent.effectiveAt.epochMs;

      if (!affectsCurrentPass) continue;
      if (matched.intent.freshness.mode === "revoke") return { kind: "cutoff" };
      const configuredAnchor = input.configuredStaleAt;
      const anchor =
        configuredAnchor === null || matched.intent.acceptedAt.epochMs < configuredAnchor.epochMs
          ? matched.intent.acceptedAt
          : configuredAnchor;
      const deadline = addDuration(anchor, matched.intent.freshness.finiteStaleWindowMs);

      staleEligibleUntil =
        staleEligibleUntil === null || deadline.epochMs < staleEligibleUntil.epochMs
          ? deadline
          : staleEligibleUntil;
    }
  }

  if (staleEligibleUntil !== null && timeIsExpired(input.now, staleEligibleUntil))
    return { kind: "cutoff" };

  return { kind: "eligible", staleEligibleUntil };
}

function sameSelectorRow(left: SelectorIndexRow, right: SelectorIndexRow): boolean {
  return (
    left.sequence === right.sequence &&
    left.selectorKind === right.selectorKind &&
    left.selectorDigest === right.selectorDigest &&
    sameRef(left.selectorEntry, right.selectorEntry) &&
    left.operationId === right.operationId &&
    left.operationKind === right.operationKind &&
    sameFreshness(left.freshness, right.freshness) &&
    left.requiredPurge === right.requiredPurge &&
    left.selectorSetId === right.selectorSetId &&
    sameRef(left.manifest, right.manifest) &&
    sameInstant(left.acceptedAt, right.acceptedAt) &&
    sameInstant(left.effectiveAt, right.effectiveAt) &&
    left.cutoffFence === right.cutoffFence &&
    left.rowVersion === right.rowVersion
  );
}

async function decideServing(input: ServingDecisionInput): Promise<ServingDecision> {
  if (!actualExecutionBuildMatches(input.context, input.generationStart.buildIdentity))
    return { kind: "ineligible", reason: "mismatch" };

  const read = readServingAuthorityReadToken(input.context, input.readToken);
  const details = servingAuthorityReadDetails.get(input.readToken);

  if (!read || !details) return { kind: "ineligible", reason: "mismatch" };
  const scopeKey = input.scopeKey;
  const startRef: GenerationStartRef = {
    kind: input.generationStartRef.kind,
    objectKey: input.generationStartRef.objectKey,
    digest: input.generationStartRef.digest,
    byteLength: input.generationStartRef.byteLength,
  };
  const encodedStart = await staticAuthorityPayloadCodec.encode(
    "generation-start",
    input.generationStart,
  );

  if (
    startRef.kind !== "generation-start" ||
    startRef.digest !== encodedStart.digest ||
    startRef.byteLength !== encodedStart.bytes.byteLength ||
    startRef.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(scopeKey, "generation-start", encodedStart.digest)
  )
    return { kind: "ineligible", reason: "mismatch" };

  const start = await staticAuthorityPayloadCodec.decode(
    "generation-start",
    startRef,
    encodedStart.bytes,
  );

  if (
    start.scopeKey !== scopeKey ||
    !actualExecutionBuildMatches(input.context, start.buildIdentity)
  )
    return { kind: "ineligible", reason: "mismatch" };

  if (
    read.scopeKey !== scopeKey ||
    read.scopeKey !== input.view.scopeKey ||
    read.publicationRevision !== input.view.publicationRevision ||
    read.revisionAuthorityVersion !== input.view.revisionAuthorityVersion ||
    read.fence !== input.view.fence ||
    read.variantId !== input.view.pointer.variantId ||
    read.pointerRowVersion !== input.view.pointer.rowVersion ||
    !sameInstantNullable(read.staleEligibleUntil, input.view.staleEligibleUntil) ||
    details.viewDigest !== (await staticAuthorityPayloadCodec.digestValue(input.view)) ||
    details.matchingIntentsDigest !==
      (await staticAuthorityPayloadCodec.digestValue(input.matchingIntents)) ||
    read.artifactSetDigest !== (await staticAuthorityPayloadCodec.digestValue(input.artifactSet)) ||
    read.finalizedTagDigest !== (await staticAuthorityPayloadCodec.digestValue(input.finalizedTags))
  )
    return { kind: "ineligible", reason: "mismatch" };

  const view = input.view;
  const artifacts = input.artifactSet;
  const tags = input.finalizedTags;
  const pointer = view.pointer;
  const rows = input.matchingIntents
    .flatMap((matched) =>
      matched.entries.flatMap((entry) => (entry.row === null ? [] : [entry.row])),
    )
    .filter(
      (row, index, all) =>
        all.findIndex(
          (candidate) =>
            candidate.operationId === row.operationId && candidate.sequence === row.sequence,
        ) === index,
    );

  if (
    input.matchingIntents.some((matched) =>
      matched.entries.some((entry) => entry.selector.kind === "selected-regeneration"),
    )
  )
    return { kind: "ineligible", reason: "unknown" };

  const currentRows = rows.filter((row) =>
    input.matchingIntents.some((matched) =>
      matched.entries.some(
        (entry) =>
          entry.row === row && selectorMatchesGeneration(entry.selector, start, tags) === true,
      ),
    ),
  );
  const sameIntents =
    input.matchingIntents.length === view.matchingEffectiveIntents.length &&
    input.matchingIntents.every((matched) =>
      view.matchingEffectiveIntents.some((intent) => sameIntentRow(intent, matched.intent)),
    );
  const sameRows =
    currentRows.length === view.matchingSelectorCutoffs.length &&
    currentRows.every((row) =>
      view.matchingSelectorCutoffs.some((item) => sameSelectorRow(item, row)),
    );
  const tagSeal = await staticAuthorityPayloadCodec.encode("raw-finalized-tags", tags);
  const tagRef = artifacts.tags.rawTags;
  const isCurrent =
    view.scopeKey === scopeKey &&
    view.publicationRevision === start.publicationRevision &&
    view.revisionAuthorityVersion >= 1 &&
    view.fence >= start.scopeFenceAtStart &&
    pointer.scopeKey === scopeKey &&
    pointer.variantId === start.variantId &&
    pointer.pageId === start.pageId &&
    pointer.generationId === start.generationId &&
    pointer.generationOrdinal === start.generationOrdinal &&
    pointer.variantVersion === start.variantVersion &&
    sameRef(pointer.generationStart, startRef) &&
    sameRef(pointer.artifacts.association, artifacts.association) &&
    sameRef(pointer.artifacts.metadata, artifacts.metadata) &&
    sameBoundTags(pointer.finalizedTags, artifacts.tags) &&
    sameRef(artifacts.tags.association, artifacts.association) &&
    sameRef(artifacts.tags.rawTags, tagRef) &&
    tagRef.kind === "raw-finalized-tags" &&
    tagSeal.digest === tagRef.digest &&
    tagSeal.bytes.byteLength === tagRef.byteLength &&
    tagRef.objectKey ===
      staticAuthorityPayloadCodec.deriveObjectKey(scopeKey, "raw-finalized-tags", tagSeal.digest) &&
    artifacts.tags.generationId === start.generationId &&
    artifacts.tags.generationOrdinal === start.generationOrdinal &&
    artifacts.tags.passId === start.passId &&
    artifacts.tags.attemptId === start.attemptId &&
    artifacts.tags.variantId === start.variantId &&
    artifacts.tags.pageId === start.pageId &&
    artifacts.tags.variantVersion === start.variantVersion &&
    artifacts.tags.scopeFenceAtStart === start.scopeFenceAtStart &&
    tags.variantId === start.variantId &&
    tags.pageId === start.pageId &&
    artifacts.generatedAt.epochMs >= start.startedAt.epochMs &&
    sameFreshness(artifacts.oldOutputFreshness, start.oldOutputFreshness) &&
    sameAgePolicy(artifacts.ageStalePolicy, start.ageStalePolicy) &&
    sameInstantNullable(artifacts.configuredStaleAt, view.configuredStaleAt) &&
    sameInstantNullable(input.previouslyEstablishedDeadline, view.staleEligibleUntil) &&
    sameIntents &&
    sameRows;

  if (!isCurrent) return { kind: "ineligible", reason: "not-current" };
  const eligibility = await evaluatePublicationEligibility({
    generationStart: start,
    finalizedTags: tags,
    configuredStaleAt: artifacts.configuredStaleAt,
    matchingIntents: input.matchingIntents,
    previouslyEstablishedDeadline: view.staleEligibleUntil,
    now: input.now,
  });

  if (eligibility.kind === "cutoff") return { kind: "ineligible", reason: "cutoff" };
  if (eligibility.kind === "unknown") return { kind: "ineligible", reason: "unknown" };
  if (eligibility.kind !== "eligible") return { kind: "ineligible", reason: "mismatch" };

  if (!sameInstantNullable(view.staleEligibleUntil, eligibility.staleEligibleUntil))
    return { kind: "ineligible", reason: "mismatch" };

  const body = artifacts.kind === "terminal-response" ? artifacts.responseBody : artifacts.document;
  const originKey = deriveArtifactOriginKey(scopeKey, body.source, artifacts.metadata);

  if (body.originKey !== originKey) return { kind: "ineligible", reason: "mismatch" };
  return {
    kind: "serve",
    staleEligibleUntil: eligibility.staleEligibleUntil,
    cacheKey: artifactCachePath(originKey),
  };
}

function candidateMutationMatches(
  candidate: AdmissionCandidateRow,
  mutation: CandidateMutationIdentity,
): boolean {
  const expectedSequence = candidate.lastMutation.mutationSequence + 1;

  if (mutation.mutationSequence !== expectedSequence) return false;

  const derived = deriveCandidateMutationIdentity({
    scopeKey: candidate.key.scopeKey,
    publicationRevision: candidate.key.revision,
    candidateId: candidate.candidateId,
    expectedCandidateVersion: candidate.rowVersion,
    mutationSequence: expectedSequence,
  });

  return (
    mutation.transitionId === derived.transitionId &&
    mutation.commitAttemptId === derived.commitAttemptId
  );
}

function linkedIdentityMatches(
  candidate: AdmissionCandidateRow,
  identity: LinkedAdmissionAttemptIdentity,
): boolean {
  return (
    candidate.admissionPlan !== null &&
    identity.candidateId === candidate.candidateId &&
    sameRef(identity.linkedPreparation, candidate.admissionPlan) &&
    identity.assignedAdmissionTransitionId === candidate.admissionTransitionId &&
    identity.assignedAdmissionCommitAttemptId === candidate.admissionCommitAttemptId &&
    identity.historySequence >= 1 &&
    identity.currentAdmissionCommitAttemptId.length > 0
  );
}

function sameRequestAnchor(
  left: RegenerationRequestAnchor,
  right: RegenerationRequestAnchor,
): boolean {
  return (
    left.operationId === right.operationId &&
    sameInstant(left.acceptedRequestAt, right.acceptedRequestAt) &&
    left.resolvedBudget.durationMs === right.resolvedBudget.durationMs &&
    left.resolvedBudget.source === right.resolvedBudget.source &&
    left.publicationRetryBudget.additionalAttempts ===
      right.publicationRetryBudget.additionalAttempts &&
    left.publicationRetryBudget.source === right.publicationRetryBudget.source &&
    sameInstant(left.fixedDeadline, right.fixedDeadline)
  );
}

function linkedAdmissionPlanMatches(
  candidate: AdmissionCandidateRow,
  identity: LinkedAdmissionAttemptIdentity,
  plan: Extract<AuthorityCommitPlan, { readonly kind: "admission" }>,
): boolean {
  return (
    linkedIdentityMatches(candidate, identity) &&
    plan.commitAttemptId === identity.currentAdmissionCommitAttemptId &&
    plan.transitionId === identity.assignedAdmissionTransitionId &&
    plan.plan.candidateId === candidate.candidateId &&
    plan.plan.operationId === candidate.operationId &&
    plan.plan.initialAttemptId === candidate.initialAttemptId &&
    sameRef(plan.plan.admissionPreparation, candidate.admissionPlan!) &&
    plan.plan.candidateEffect.candidateId === candidate.candidateId &&
    plan.plan.candidateEffect.expectedCandidateVersion === candidate.rowVersion &&
    plan.plan.candidateEffect.expectedAdmissionCommitAttemptId ===
      candidate.admissionCommitAttemptId
  );
}

function makeExpiryBase(
  candidate: AdmissionCandidateRow,
  mutation: CandidateMutationIdentity,
  currentScopeFence: number,
) {
  return {
    initialization: candidate.initialization,
    transitionId: mutation.transitionId,
    commitAttemptId: mutation.commitAttemptId,
    mutationSequence: mutation.mutationSequence,
    candidateId: candidate.candidateId,
    key: candidate.key,
    expectedCandidateVersion: candidate.rowVersion,
    regenerationRequestAnchor: candidate.regenerationRequestAnchor,
    fixedDeadline: candidate.expiry?.fixedDeadline ?? null,
    expectedFence: currentScopeFence,
  };
}

function planUnacceptedCandidateExpiry(
  input: CandidateExpiryPlanInput,
): CandidateExpiryPlanDecision {
  const { candidate, initialization, anchor, expiry, mutation } = input;

  if (!Number.isSafeInteger(input.currentScopeFence) || input.currentScopeFence < candidate.fence)
    return { kind: "mismatch" };

  if (
    candidate.expiry !== null ||
    !sameRef(candidate.initialization, expiry.initialization) ||
    initialization.identity.candidateId !== candidate.candidateId ||
    initialization.basis.scopeKey !== candidate.key.scopeKey ||
    initialization.basis.publicationRevision !== candidate.key.revision ||
    initialization.basis.candidateSequence !== candidate.candidateSequence ||
    !sameKeyAddress(initialization.basis.key, candidate.key) ||
    initialization.identity.operationId !== candidate.operationId ||
    initialization.request.kind !== "regeneration" ||
    !sameRequestAnchor(initialization.request.anchor, anchor) ||
    !candidate.regenerationRequestAnchor ||
    !sameRef(candidate.regenerationRequestAnchor, expiry.requestAnchor) ||
    expiry.operationId !== candidate.operationId ||
    expiry.outcome !== "timed-out-before-admission" ||
    !sameInstant(expiry.fixedDeadline, anchor.fixedDeadline) ||
    !sameInstant(expiry.fixedDeadline, initialization.request.anchor.fixedDeadline) ||
    !sameInstant(
      anchor.fixedDeadline,
      addDuration(anchor.acceptedRequestAt, anchor.resolvedBudget.durationMs),
    ) ||
    !candidateMutationMatches(candidate, mutation)
  )
    return { kind: "mismatch" };

  if (expiry.observedAt.epochMs < expiry.fixedDeadline.epochMs) return { kind: "not-expired" };

  if (
    candidate.state === "prepared" ||
    candidate.state === "carrier-armed" ||
    candidate.state === "carrier-unknown" ||
    candidate.state === "carrier-confirmed"
  ) {
    if (candidate.admissionPlan !== null || input.linkedAdmission !== null)
      return { kind: "mismatch" };

    const plan: ExpireUnacceptedCandidatePlan = {
      ...makeExpiryBase(candidate, mutation, input.currentScopeFence),
      fixedDeadline: expiry.fixedDeadline,
      kind: "expire-unaccepted-candidate",
      expectedLastMutation: candidate.lastMutation,
      expectedClosureVersion: null,
      expiry,
      preserveAlarmWake: true,
      expectedState: candidate.state,
      expectedAdmissionPlan: null,
      priorRetirement: null,
      admissionFence: null,
    };

    return { kind: "expire", plan };
  }

  if (candidate.state === "excluded") {
    if (
      !input.priorRetirement ||
      input.priorRetirement.candidateId !== candidate.candidateId ||
      input.priorRetirement.candidateState !== "excluded" ||
      input.priorRetirement.candidateRowVersion !== candidate.rowVersion ||
      input.priorRetirement.mutationKind !== candidate.lastMutation.mutationKind ||
      input.priorRetirement.mutationSequence !== candidate.lastMutation.mutationSequence ||
      input.priorRetirement.transitionId !== candidate.lastMutation.transitionId ||
      input.priorRetirement.commitAttemptId !== candidate.lastMutation.commitAttemptId
    )
      return { kind: "mismatch" };

    const plan: ExpireUnacceptedCandidatePlan = {
      ...makeExpiryBase(candidate, mutation, input.currentScopeFence),
      fixedDeadline: expiry.fixedDeadline,
      kind: "expire-unaccepted-candidate",
      expectedLastMutation: candidate.lastMutation,
      expectedClosureVersion: null,
      expiry,
      preserveAlarmWake: true,
      expectedState: "excluded",
      expectedAdmissionPlan: candidate.admissionPlan,
      priorRetirement: input.priorRetirement,
      admissionFence: null,
    };

    return { kind: "expire", plan };
  }

  if (
    candidate.state !== "admission-plan-ready" ||
    !candidate.admissionPlan ||
    !input.linkedAdmission
  )
    return { kind: "mismatch" };

  const linked = input.linkedAdmission;

  if (linked.kind === "unknown") return { kind: "unknown" };
  if (linked.kind === "unavailable") return { kind: "unavailable" };
  if (linked.kind === "mismatch") return { kind: "mismatch" };

  if (!("identity" in linked) || !linkedIdentityMatches(candidate, linked.identity))
    return { kind: "mismatch" };

  if (linked.kind === "absent") {
    if (linked.planInspection.kind !== "absent") return { kind: "mismatch" };
    const plan: ExpireUnacceptedCandidatePlan = {
      ...makeExpiryBase(candidate, mutation, input.currentScopeFence),
      fixedDeadline: expiry.fixedDeadline,
      kind: "expire-unaccepted-candidate",
      expectedLastMutation: candidate.lastMutation,
      expectedClosureVersion: null,
      expiry,
      preserveAlarmWake: true,
      expectedState: "admission-plan-ready",
      expectedAdmissionPlan: candidate.admissionPlan,
      priorRetirement: null,
      admissionFence: {
        kind: "admission-marker-absent",
        admission: linked.identity,
        expectedAdmissionMarkerVersion: null,
      },
    };

    return { kind: "expire", plan };
  }

  if (linked.kind === "plan-only") {
    if (
      !linkedAdmissionPlanMatches(candidate, linked.identity, linked.plan) ||
      linked.ref.kind !== "authority-commit-plan"
    )
      return { kind: "mismatch" };

    return {
      kind: "prepare-linked-marker",
      identity: linked.identity,
      planRef: linked.ref,
      plan: linked.plan,
    };
  }

  if (linked.kind === "prepared") {
    if (
      !linkedAdmissionPlanMatches(candidate, linked.identity, linked.plan) ||
      linked.marker.status !== "prepared" ||
      linked.marker.commitAttemptId !== linked.identity.currentAdmissionCommitAttemptId ||
      linked.marker.transitionId !== linked.identity.assignedAdmissionTransitionId ||
      linked.marker.plan.kind !== "authority-commit-plan"
    )
      return { kind: "mismatch" };

    return {
      kind: "exclude-linked-marker",
      identity: linked.identity,
      marker: linked.marker,
      plan: linked.plan,
    };
  }

  if (linked.kind === "applied") {
    if (
      linked.receipt.commitAttemptId !== linked.identity.currentAdmissionCommitAttemptId ||
      linked.receipt.operationId !== candidate.operationId
    )
      return { kind: "mismatch" };

    return { kind: "join-accepted", identity: linked.identity, receipt: linked.receipt };
  }

  if (linked.kind === "excluded") {
    if (
      linked.receipt.commitAttemptId !== linked.identity.currentAdmissionCommitAttemptId ||
      linked.plan.commitAttemptId !== linked.identity.currentAdmissionCommitAttemptId ||
      linked.plan.plan.candidateId !== candidate.candidateId ||
      !sameRef(linked.plan.plan.admissionPreparation, candidate.admissionPlan)
    )
      return { kind: "mismatch" };

    const plan: RetireAdmissionCandidatePlan = {
      admissionIdentity: linked.identity,
      expectedLastMutation: candidate.lastMutation,
      expiry,
      expectedClosureVersion: null,
      kind: "retire-admission-candidate",
      transitionId: mutation.transitionId,
      commitAttemptId: mutation.commitAttemptId,
      mutationSequence: mutation.mutationSequence,
      candidateId: candidate.candidateId,
      key: candidate.key,
      expectedCandidateVersion: candidate.rowVersion,
      expectedState: "admission-plan-ready",
      expectedPreparation: candidate.admissionPlan,
      expectedAdmissionCommitAttemptId: candidate.admissionCommitAttemptId,
      excludedAttempt: linked.receipt,
      expectedFence: input.currentScopeFence,
      preserveAlarmWake: true,
    };

    return { kind: "retire-linked-exclusion", plan };
  }

  return { kind: "pending" };
}

function makeCandidateEnvelope(input: {
  readonly initialization: SealedPayloadRef<"candidate-initialization">;
  readonly identity: CandidateIdentity;
  readonly key: KeyAddress;
  readonly canonicalIntent: import("./static-authority-types.ts").CanonicalIntentRef;
  readonly selectorManifest: SelectorManifestRef;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly selectedDecision?: import("./static-authority-types.ts").SelectedElectionBinding;
}): AdmissionCandidateEnvelope {
  return {
    ...(input.selectedDecision ? { selectedDecision: input.selectedDecision } : {}),
    initialization: input.initialization,
    candidateId: input.identity.candidateId,
    operationId: input.identity.operationId,
    initialAttemptId: input.identity.initialAttemptId,
    candidateSequence: input.identity.candidateSequence,
    candidateCreateTransitionId: input.identity.candidateCreateTransitionId,
    candidateCreateCommitAttemptId: input.identity.candidateCreateCommitAttemptId,
    admissionAttemptSequence: input.identity.admissionAttemptSequence,
    admissionTransitionId: input.identity.admissionTransitionId,
    admissionCommitAttemptId: input.identity.admissionCommitAttemptId,
    key: input.key,
    canonicalIntent: input.canonicalIntent,
    selectorManifest: input.selectorManifest,
    candidateEnvelopeId: input.identity.candidateEnvelopeId,
    regenerationRequestAnchor: input.regenerationRequestAnchor,
    acceptedClock: null,
    acceptedDeadline: null,
  };
}

function sameFullExpiryCondition(left: FullExpiryCondition, right: FullExpiryCondition): boolean {
  return (
    sameKeyAddress(left.key, right.key) &&
    left.previousOperationId === right.previousOperationId &&
    left.expectedKeyEpoch === right.expectedKeyEpoch &&
    left.expectedKeyRowVersion === right.expectedKeyRowVersion &&
    left.expectedFence === right.expectedFence &&
    sameInstant(left.authoritativeLookupUntil, right.authoritativeLookupUntil)
  );
}

function sameKeyAddress(left: KeyAddress, right: KeyAddress): boolean {
  return (
    left.scopeKey === right.scopeKey &&
    left.revision === right.revision &&
    left.keyDigest === right.keyDigest &&
    sameRef(left.keyBytes, right.keyBytes)
  );
}

function sameCandidateIdentity(left: CandidateIdentity, right: CandidateIdentity): boolean {
  return (
    left.candidateId === right.candidateId &&
    left.operationId === right.operationId &&
    left.initialAttemptId === right.initialAttemptId &&
    left.candidateSequence === right.candidateSequence &&
    left.candidateCreateTransitionId === right.candidateCreateTransitionId &&
    left.candidateCreateCommitAttemptId === right.candidateCreateCommitAttemptId &&
    left.admissionAttemptSequence === right.admissionAttemptSequence &&
    left.admissionTransitionId === right.admissionTransitionId &&
    left.admissionCommitAttemptId === right.admissionCommitAttemptId &&
    left.candidateEnvelopeId === right.candidateEnvelopeId
  );
}

function sameCandidateEnvelope(
  left: AdmissionCandidateEnvelope,
  right: AdmissionCandidateEnvelope,
): boolean {
  return (
    sameData(left.selectedDecision ?? null, right.selectedDecision ?? null) &&
    sameRef(left.initialization, right.initialization) &&
    left.candidateId === right.candidateId &&
    left.operationId === right.operationId &&
    left.initialAttemptId === right.initialAttemptId &&
    left.candidateSequence === right.candidateSequence &&
    left.candidateCreateTransitionId === right.candidateCreateTransitionId &&
    left.candidateCreateCommitAttemptId === right.candidateCreateCommitAttemptId &&
    left.admissionAttemptSequence === right.admissionAttemptSequence &&
    left.admissionTransitionId === right.admissionTransitionId &&
    left.admissionCommitAttemptId === right.admissionCommitAttemptId &&
    sameKeyAddress(left.key, right.key) &&
    sameRef(left.canonicalIntent, right.canonicalIntent) &&
    sameRef(left.selectorManifest, right.selectorManifest) &&
    left.candidateEnvelopeId === right.candidateEnvelopeId &&
    ((left.regenerationRequestAnchor === null && right.regenerationRequestAnchor === null) ||
      (left.regenerationRequestAnchor !== null &&
        right.regenerationRequestAnchor !== null &&
        sameRef(left.regenerationRequestAnchor, right.regenerationRequestAnchor))) &&
    left.acceptedClock === null &&
    right.acceptedClock === null &&
    left.acceptedDeadline === null &&
    right.acceptedDeadline === null
  );
}

function sameWakeMembership(left: WakeMembership | null, right: WakeMembership | null): boolean {
  return left === null
    ? right === null
    : right !== null &&
        sameRef(left.envelope, right.envelope) &&
        left.dueAt === right.dueAt &&
        left.operationId === right.operationId &&
        left.attemptId === right.attemptId &&
        left.sequence === right.sequence &&
        left.rowVersion === right.rowVersion;
}

function sameAcceptedClockRef(
  left: AcceptedClockBindingRef,
  right: AcceptedClockBindingRef,
): boolean {
  return (
    left.operationId === right.operationId &&
    left.attemptId === right.attemptId &&
    sameInstant(left.acceptedAt, right.acceptedAt) &&
    sameInstant(left.fixedDeadline, right.fixedDeadline) &&
    left.durableRowVersion === right.durableRowVersion
  );
}

function sameVercelHandoffEvidence(
  left: import("./static-authority-types.ts").VercelHandoffEvidence,
  right: import("./static-authority-types.ts").VercelHandoffEvidence,
): boolean {
  return (
    left.provider === right.provider &&
    left.source === right.source &&
    left.scopeKey === right.scopeKey &&
    left.deploymentId === right.deploymentId &&
    left.workflowDefinitionId === right.workflowDefinitionId &&
    left.workflowRunId === right.workflowRunId &&
    left.workflowStepId === right.workflowStepId &&
    left.envelopeId === right.envelopeId &&
    left.operationId === right.operationId &&
    left.attemptId === right.attemptId &&
    left.queueStepId === right.queueStepId &&
    left.carrierSequence === right.carrierSequence &&
    left.nativeMessageId === right.nativeMessageId &&
    sameVercelNativeMessageOutcome(left.nativeMessageOutcome, right.nativeMessageOutcome) &&
    sameRef(left.providerReceipt, right.providerReceipt) &&
    left.profileVersion === right.profileVersion &&
    ((left.originalFixedDeadline === null && right.originalFixedDeadline === null) ||
      (left.originalFixedDeadline !== null &&
        right.originalFixedDeadline !== null &&
        sameInstant(left.originalFixedDeadline, right.originalFixedDeadline)))
  );
}

function sameProviderEvidence(
  left: ProviderHandoffEvidence,
  right: ProviderHandoffEvidence,
): boolean {
  if (left.provider !== right.provider) return false;

  if (left.provider === "vercel" && right.provider === "vercel")
    return sameVercelHandoffEvidence(left, right);

  if (left.provider === "vercel" || right.provider === "vercel") return false;
  return (
    left.envelopeId === right.envelopeId &&
    left.operationId === right.operationId &&
    left.attemptId === right.attemptId &&
    left.queueStepId === right.queueStepId &&
    left.queueUrl === right.queueUrl &&
    left.messageId === right.messageId &&
    ((left.providerReceipt === null && right.providerReceipt === null) ||
      (left.providerReceipt !== null &&
        right.providerReceipt !== null &&
        sameRef(left.providerReceipt, right.providerReceipt))) &&
    ((left.queueRetainsUntil === null && right.queueRetainsUntil === null) ||
      (left.queueRetainsUntil !== null &&
        right.queueRetainsUntil !== null &&
        sameInstant(left.queueRetainsUntil, right.queueRetainsUntil))) &&
    ((left.visibilityUntil === null && right.visibilityUntil === null) ||
      (left.visibilityUntil !== null &&
        right.visibilityUntil !== null &&
        sameInstant(left.visibilityUntil, right.visibilityUntil))) &&
    left.redriveMode === right.redriveMode &&
    left.queueProfileVersion === right.queueProfileVersion &&
    left.scheduleVersion === right.scheduleVersion
  );
}
function sameCarrierBudget(
  left: CandidateCarrierRequestBudget,
  right: CandidateCarrierRequestBudget,
): boolean {
  return (
    left.kind === right.kind &&
    (left.kind === "invalidation" ||
      (right.kind === "regeneration" &&
        sameRef(left.requestAnchor, right.requestAnchor) &&
        sameInstant(left.fixedDeadline, right.fixedDeadline)))
  );
}

function sameCarrierCondition(
  left: CandidateCarrierPreparationCondition | null,
  candidate: AdmissionCandidateRow,
  sequence: number,
  budget: CandidateCarrierRequestBudget,
): boolean {
  return (
    left !== null &&
    sameRef(left.initialization, candidate.initialization) &&
    left.expectedInitializationClosureVersion === null &&
    left.candidateId === candidate.candidateId &&
    left.candidateSequence === candidate.candidateSequence &&
    sameRef(left.candidateEnvelope, candidate.envelope) &&
    left.expectedCandidateVersion === candidate.rowVersion &&
    left.expectedLastMutation.mutationSequence === candidate.lastMutation.mutationSequence &&
    left.expectedLastMutation.transitionId === candidate.lastMutation.transitionId &&
    left.expectedLastMutation.commitAttemptId === candidate.lastMutation.commitAttemptId &&
    left.carrierSequence === sequence &&
    sameCarrierBudget(left.requestBudget, budget)
  );
}

async function sealPayload<K extends PayloadKind>(
  scopeKey: ScopeKey,
  kind: K,
  content: PayloadContentMap[K],
  objectKey?: string,
): Promise<{ readonly ref: SealedPayloadRef<K>; readonly bytes: Uint8Array }> {
  const encoded = await staticAuthorityPayloadCodec.encode(kind, content);
  const ownedBytes = encoded.bytes.slice();

  return {
    ref: {
      kind,
      objectKey:
        objectKey ?? staticAuthorityPayloadCodec.deriveObjectKey(scopeKey, kind, encoded.digest),
      digest: encoded.digest,
      byteLength: ownedBytes.byteLength,
    },
    bytes: ownedBytes,
  };
}

/**
 * Prepare the elected winner's initializer and create plan from the same execution's actual reads.
 * The returned plan is not an applied candidate; provider CAS and deadline gates remain mandatory.
 */
async function prepareSelectedCandidateCreation(
  input: SelectedCandidateCreateBuildInput,
): Promise<SelectedCandidateCreateBuildResult> {
  const payloadReads = [
    input.proposalRead,
    input.electionPlanRead,
    input.selectedRowRead,
    input.compatibilityRead,
    input.intentRead,
    input.manifestRead,
    input.selectorRead,
    input.keyBytesRead,
  ];
  const authorityReads = [
    input.markerRead,
    input.pendingRead,
    input.reservationRead,
    input.closureRead,
    input.revisionRead,
    input.candidateRead,
    input.initializationClosureRead,
  ];
  const stillActual = (): boolean =>
    payloadReads.every((read) =>
      actualProviderInvocationMatches(
        input.context,
        "payloadRead",
        read.input,
        read.invocation,
        read.result,
      ),
    ) &&
    authorityReads.every((read) =>
      actualProviderInvocationMatches(
        input.context,
        "authorityRead",
        read.input,
        read.invocation,
        read.result,
      ),
    );

  if (!stillActual()) return { kind: "unknown" };

  function readPayload<K extends PayloadKind>(
    read: SelectedCandidateRead<"payloadRead">,
    kind: K,
  ):
    | Extract<import("./static-authority-types.ts").PayloadContentReadResult, { readonly kind: K }>
    | undefined {
    const plan = read.input.plan;
    const result = read.result.result;

    if (
      plan.phase !== "read-sealed" ||
      plan.kind !== kind ||
      !("phase" in result) ||
      result.phase !== "read" ||
      result.kind !== kind ||
      !sameRef(plan.ref, result.ref)
    )
      return undefined;

    return result as Extract<
      import("./static-authority-types.ts").PayloadContentReadResult,
      { readonly kind: K }
    >;
  }

  const original = {
    proposal: readPayload(input.proposalRead, "selected-election-proposal"),
    electionPlan: readPayload(input.electionPlanRead, "authority-commit-plan"),
    selectedRow: readPayload(input.selectedRowRead, "static-selected-row"),
    compatibility: readPayload(input.compatibilityRead, "selected-compatibility"),
    intent: readPayload(input.intentRead, "canonical-intent"),
    manifest: readPayload(input.manifestRead, "selector-manifest"),
    selector: readPayload(input.selectorRead, "selector-entry"),
    keyBytes: readPayload(input.keyBytesRead, "idempotency-key"),
  };

  if (
    !original.proposal ||
    !original.electionPlan ||
    !original.selectedRow ||
    !original.compatibility ||
    !original.intent ||
    !original.manifest ||
    !original.selector ||
    !original.keyBytes
  )
    return { kind: "unavailable" };

  let captured: typeof original;

  try {
    captured = structuredClone(original);
  } catch {
    return { kind: "unknown" };
  }

  const {
    proposal,
    electionPlan,
    selectedRow,
    compatibility,
    intent,
    manifest,
    selector,
    keyBytes,
  } = captured;

  if (
    !proposal ||
    !electionPlan ||
    !selectedRow ||
    !compatibility ||
    !intent ||
    !manifest ||
    !selector ||
    !keyBytes
  )
    return { kind: "unknown" };

  const payloadsUnchanged = (): boolean => sameData(original, captured);

  const decodedPages = await Promise.all(
    authorityReads.map((read) =>
      staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(read.result, read.input.plan),
    ),
  );

  if (!stillActual() || !payloadsUnchanged()) return { kind: "unknown" };

  if (decodedPages.some((read) => !read || read.result.kind !== "page"))
    return { kind: "unavailable" };

  const pages = decodedPages.map((read) => {
    if (!read || read.result.kind !== "page")
      throw new TypeError("Selected authority read is unavailable");

    return read.result.page;
  });
  const [
    markerPage,
    pendingPage,
    reservationPage,
    closurePage,
    revisionPage,
    candidatePage,
    initializationClosurePage,
  ] = pages;
  const authorityPagesUnchanged = (): boolean =>
    authorityReads.every(
      (read, index) =>
        read.result.result.kind === "page" && sameData(read.result.result.page, pages[index]),
    );

  if (
    !markerPage ||
    !pendingPage ||
    !reservationPage ||
    !closurePage ||
    !revisionPage ||
    !candidatePage ||
    !initializationClosurePage ||
    pages.some((page) => page.fence !== input.expectedFence || page.nextCursor !== null) ||
    markerPage.rows.length !== 1 ||
    pendingPage.rows.length !== 1 ||
    reservationPage.rows.length !== 1 ||
    closurePage.rows.length !== 0 ||
    initializationClosurePage.rows.length !== 0 ||
    candidatePage.rows.length > 1 ||
    revisionPage.rows.length !== 1
  )
    return { kind: "unknown" };

  const marker = markerPage.rows[0];
  const pending = pendingPage.rows[0];
  const reservation = reservationPage.rows[0];
  const revision = revisionPage.rows[0];
  const markerQuery = input.markerRead.input.plan.query;
  const pendingQuery = input.pendingRead.input.plan.query;
  const reservationQuery = input.reservationRead.input.plan.query;
  const closureQuery = input.closureRead.input.plan.query;
  const revisionQuery = input.revisionRead.input.plan.query;
  const candidateQuery = input.candidateRead.input.plan.query;
  const initializationClosureQuery = input.initializationClosureRead.input.plan.query;

  if (
    !marker ||
    !pending ||
    !reservation ||
    !revision ||
    !staticAuthorityPayloadCodec.isCommitAttemptRow(marker) ||
    !staticAuthorityPayloadCodec.isPublicationRevisionRow(revision) ||
    !staticAuthorityPayloadCodec.isSelectedPendingRow(pending) ||
    !staticAuthorityPayloadCodec.isSelectedKeyAssociationRow(reservation) ||
    !("kind" in reservation) ||
    reservation.kind !== "selected-reserved" ||
    markerQuery.kind !== "commit-attempt" ||
    pendingQuery.kind !== "selected-pending" ||
    reservationQuery.kind !== "key" ||
    closureQuery.kind !== "selected-pre-candidate-closure" ||
    revisionQuery.kind !== "publication-revision" ||
    candidateQuery.kind !== "candidate-by-key" ||
    initializationClosureQuery.kind !== "initialization-closure"
  )
    return { kind: "mismatch", reason: "basis" };

  const reserved =
    reservation as import("./static-authority-types.ts").SelectedReservedKeyAssociationRow;
  const receipt = marker.positiveReceipt;

  if (
    !receipt ||
    !("kind" in receipt) ||
    receipt.kind !== "selected-elect" ||
    !staticAuthorityPayloadCodec.isSelectedPendingReceipt(receipt) ||
    marker.status !== "applied" ||
    electionPlan.content.kind !== "transition" ||
    electionPlan.content.plan.kind !== "elect-selected-pending"
  )
    return { kind: "unknown" };

  const elected = electionPlan.content.plan;
  const body = proposal.content;
  const basis = body.initializerTemplate.basis;
  const target =
    intent.content.operationKind === "regenerate" ? intent.content.regenerationTarget : null;

  if (
    !target ||
    !("kind" in target) ||
    target.kind !== "selected-regeneration" ||
    selector.content.kind !== "selected-regeneration" ||
    !sameData(target, selector.content) ||
    !sameRef(target.selectedRow, selectedRow.ref) ||
    !sameRef(body.address.selectedRow, selectedRow.ref) ||
    !sameRef(body.compatibility, compatibility.ref) ||
    !sameRef(compatibility.content.selectedRow, selectedRow.ref) ||
    compatibility.content.selectedPlanDigest !== selectedRow.content.planDigest ||
    compatibility.content.pageId !== target.pageId ||
    target.variantId !== selectedRow.content.variantId ||
    target.routeId !== selectedRow.content.routeId ||
    selectedRow.content.scopeKey !== body.address.scopeKey ||
    selectedRow.content.publicationRevision !== body.address.revision ||
    selectedRow.content.applicationId !== intent.content.applicationId ||
    selectedRow.content.publicationId !== intent.content.publicationId ||
    selectedRow.content.partitionId !== intent.content.partitionId ||
    selectedRow.content.publicationRevision !== intent.content.publicationRevision ||
    !actualProviderJobBuildMatches(input.context, selectedRow.content.buildIdentity) ||
    !sameRef(body.intent, intent.ref) ||
    !sameRef(body.manifest, manifest.ref) ||
    !sameRef(intent.content.idempotencyKey, keyBytes.ref) ||
    !sameRef(intent.content.selectorManifest, manifest.ref) ||
    manifest.content.count !== 1 ||
    manifest.content.entries.length !== 1 ||
    !sameRef(manifest.content.entries[0]!, selector.ref) ||
    !sameData(compatibility.content.freshness, intent.content.freshness) ||
    compatibility.content.requiredPurge !== intent.content.requiredPurge ||
    !sameData(compatibility.content.generationBudget, intent.content.generationBudget) ||
    !sameData(compatibility.content.retryBudget, intent.content.publicationRetryBudget) ||
    !sameData(pending.address, body.address) ||
    !sameData(pending.binding, elected.binding) ||
    pending.state.kind !== "pending" ||
    !sameData(pending.anchor, body.anchor) ||
    pending.rowVersion < receipt.pendingRowVersion ||
    receipt.pendingRowVersion !== elected.conditions.nextPendingVersion ||
    pending.winnerCandidateId !== body.initializerTemplate.identity.candidateId ||
    pending.winnerAttemptId !== body.initializerTemplate.identity.initialAttemptId ||
    !sameData(pending.predecessor, elected.conditions.predecessor) ||
    !sameData(pending.previousSlot, elected.conditions.previousSlot) ||
    !sameData(reserved.binding, elected.binding) ||
    !sameData(receipt.binding, elected.binding) ||
    !sameRef(body.compatibility, pending.compatibility) ||
    !sameRef(proposal.ref, elected.binding.proposal) ||
    !sameData(elected.conditions.address, body.address) ||
    !sameRef(elected.conditions.compatibility, compatibility.ref) ||
    !sameRef(elected.conditions.proposal, proposal.ref) ||
    !sameData(elected.conditions.originalKeyBasis, body.originalReplacement) ||
    !sameData(reserved.key, body.key) ||
    !sameData(receipt.key, body.key) ||
    reserved.keyEpoch !== receipt.keyEpoch ||
    reserved.rowVersion !== receipt.keyRowVersion ||
    !sameData(reserved.submissionObservation, body.proposedAt) ||
    !sameRef(reserved.canonicalIntent, intent.ref) ||
    reserved.canonicalIntentDigest !== intent.ref.digest ||
    !sameRef(marker.plan, electionPlan.ref) ||
    marker.commitAttemptId !== receipt.receipt.commitAttemptId ||
    !sameData(marker.positiveReceipt, receipt) ||
    marker.exactPlanDigest !== electionPlan.ref.digest ||
    marker.expectedConditionsDigest !== electionPlan.content.expectedConditionsDigest ||
    marker.transitionId !== electionPlan.content.transitionId ||
    marker.commitAttemptId !== electionPlan.content.commitAttemptId ||
    !sameData(elected.initializerTemplate, body.initializerTemplate) ||
    !sameData(elected.originalReplacement, body.originalReplacement) ||
    !sameData(elected.anchor, body.anchor) ||
    markerQuery.scopeKey !== body.address.scopeKey ||
    markerQuery.commitAttemptId !== marker.commitAttemptId ||
    !sameData(pendingQuery.address, body.address) ||
    !sameData(reservationQuery.key, body.key) ||
    closureQuery.scopeKey !== body.address.scopeKey ||
    closureQuery.proposalId !== body.proposalId ||
    candidateQuery.scopeKey !== body.address.scopeKey ||
    !sameData(candidateQuery.key, body.key) ||
    initializationClosureQuery.scopeKey !== body.address.scopeKey ||
    initializationClosureQuery.candidateId !== body.initializerTemplate.identity.candidateId ||
    body.proposalId !== deriveSelectedProposalId(basis) ||
    proposal.ref.objectKey !== deriveSelectedProposalObjectKey(basis) ||
    !Number.isSafeInteger(input.expectedFence) ||
    input.expectedFence < body.initializerTemplate.expectedFence ||
    revisionQuery.scopeKey !== body.address.scopeKey ||
    revision.scopeKey !== body.address.scopeKey ||
    revision.currentRevision !== body.address.revision ||
    revision.authorityVersion !== input.revisionAuthorityVersion ||
    revision.rowVersion !== body.expectedRevisionVersion ||
    revision.rowVersion !== elected.conditions.expectedRevisionVersion ||
    !revision.staticPolicy ||
    !sameData(revision.staticPolicy, elected.conditions.expectedStaticPolicy) ||
    input.revisionAuthorityVersion !== body.initializerTemplate.revisionAuthorityVersion ||
    reserved.keyEpoch !==
      deriveAdmissionKeyEpoch(reserved.key, body.initializerTemplate.identity.admissionTransitionId)
  )
    return { kind: "mismatch", reason: "basis" };

  const currentCandidate = candidatePage.rows[0];
  const expectedCandidate = elected.conditions.expectedCandidate;

  if (
    expectedCandidate === null
      ? currentCandidate !== undefined
      : !currentCandidate ||
        !staticAuthorityPayloadCodec.isAdmissionCandidateRow(currentCandidate) ||
        currentCandidate.candidateId !== expectedCandidate.candidateId ||
        currentCandidate.candidateSequence !== expectedCandidate.candidateSequence ||
        currentCandidate.rowVersion !== expectedCandidate.candidateRowVersion ||
        currentCandidate.candidateCreateCommitAttemptId !==
          expectedCandidate.candidateCreateCommitAttemptId ||
        !sameData(currentCandidate.lastMutation, expectedCandidate.lastMutation)
  )
    return { kind: "unknown" };

  if (input.physicalSequence !== 1 || input.previousCreateExclusion !== null)
    return { kind: "unknown" };

  const expectedDigest = await staticAuthorityPayloadCodec.digestValue({
    selectorSetId: manifest.content.selectorSetId,
    entries: manifest.content.entries,
    count: manifest.content.count,
  });

  if (
    expectedDigest !== manifest.content.canonicalDigest ||
    (await deriveAuthorityExpectedConditionsDigest(electionPlan.content)) !==
      electionPlan.content.expectedConditionsDigest
  )
    return { kind: "mismatch", reason: "intent" };

  const checkedPayloads = [
    proposal,
    electionPlan,
    selectedRow,
    compatibility,
    intent,
    manifest,
    selector,
    keyBytes,
  ];

  for (const checked of checkedPayloads) {
    const encoded = await staticAuthorityPayloadCodec.encode(
      checked.kind,
      checked.content as never,
    );
    const objectKey =
      checked.kind === "selected-election-proposal"
        ? deriveSelectedProposalObjectKey(basis)
        : checked.kind === "authority-commit-plan"
          ? deriveAuthorityCommitPlanKey(basis.scopeKey, marker.commitAttemptId)
          : staticAuthorityPayloadCodec.deriveObjectKey(
              basis.scopeKey,
              checked.kind,
              encoded.digest,
            );

    if (
      encoded.digest !== checked.ref.digest ||
      encoded.bytes.byteLength !== checked.ref.byteLength ||
      checked.ref.objectKey !== objectKey
    )
      return { kind: "mismatch", reason: "basis" };
  }

  if (!stillActual() || !payloadsUnchanged() || !authorityPagesUnchanged())
    return { kind: "unknown" };

  const condition: import("./static-authority-types.ts").SelectedPendingCondition = {
    binding: pending.binding,
    expectedRowVersion: pending.rowVersion,
    expectedState: "pending",
    expectedPreCandidateClosureVersion: null,
  };
  const replacement: import("./static-authority-types.ts").SelectedReservationCondition = {
    kind: "selected-reservation",
    binding: pending.binding,
    electionReceipt: receipt,
    key: reserved.key,
    expectedReservationVersion: reserved.rowVersion,
    expectedReservationEpoch: reserved.keyEpoch,
    originalBase: body.originalReplacement,
    priorInitializationClosure: body.initializerTemplate.priorInitializationClosure,
  };
  const initialization: CandidateInitializationRecord = {
    ...body.initializerTemplate,
    selectedDecision: pending.binding,
    replacement,
  };
  const initializationSealed = await sealPayload(
    basis.scopeKey,
    "candidate-initialization",
    initialization,
    deriveCandidateInitializationKey(basis),
  );
  const anchorSealed = await sealPayload(
    basis.scopeKey,
    "regeneration-request-anchor",
    body.anchor,
  );

  if (pending.anchorRef !== null && !sameRef(pending.anchorRef, anchorSealed.ref))
    return { kind: "mismatch", reason: "anchor" };

  const envelopeContent = makeCandidateEnvelope({
    initialization: initializationSealed.ref,
    identity: initialization.identity,
    key: basis.key,
    canonicalIntent: body.intent,
    selectorManifest: body.manifest,
    regenerationRequestAnchor: anchorSealed.ref,
    selectedDecision: pending.binding,
  });
  const envelopeSealed = await sealPayload(basis.scopeKey, "admission-candidate", envelopeContent);

  if (!stillActual() || !payloadsUnchanged() || !authorityPagesUnchanged())
    return { kind: "unknown" };

  const plan = makeCreateAdmissionCandidatePlan({
    initialization: initializationSealed.ref,
    initializationContent: initialization,
    identity: initialization.identity,
    basis,
    physicalSequence: input.physicalSequence,
    previousCreateExclusion: input.previousCreateExclusion,
    canonicalIntent: body.intent,
    selectorManifest: body.manifest,
    candidateEnvelope: envelopeSealed.ref,
    candidateEnvelopeContent: envelopeContent,
    regenerationRequestAnchor: anchorSealed.ref,
    expectedFence: input.expectedFence,
    publicationRevision: basis.publicationRevision,
    revisionAuthorityVersion: input.revisionAuthorityVersion,
    replacement,
    initialAlarmWake: input.initialAlarmWake,
    selectedPending: condition,
  });

  return {
    kind: "ready",
    prepared: {
      initialization: { ...initializationSealed, content: initialization },
      requestAnchor: { ...anchorSealed, content: body.anchor },
      envelope: { ...envelopeSealed, content: envelopeContent },
      plan,
    },
  };
}

async function prepareCandidateCreation(
  input: CandidateCreateBuildInput,
): Promise<CandidateCreatePreparationResult> {
  const existing = input.existingInitialization;

  if (existing?.content.replacement.kind === "selected-reservation")
    return { kind: "mismatch", reason: "basis" };

  if (existing) {
    const original = existing.content;

    if (original.replacement.kind === "selected-reservation")
      return { kind: "mismatch", reason: "basis" };

    const normalizeReplacement = (value: ExistingCandidateReplacementCondition) =>
      value.kind === "full-expiry"
        ? { ...value, fullExpiry: { ...value.fullExpiry, expectedFence: 0 } }
        : value;

    if (
      (await staticAuthorityPayloadCodec.digestValue(
        normalizeReplacement(original.replacement),
      )) !==
        (await staticAuthorityPayloadCodec.digestValue(normalizeReplacement(input.replacement))) ||
      (await staticAuthorityPayloadCodec.digestValue(original.priorInitializationClosure)) !==
        (await staticAuthorityPayloadCodec.digestValue(input.priorInitializationClosure))
    )
      return { kind: "mismatch", reason: "basis" };
  }

  const built = createCandidateInitializationRecord(
    existing
      ? {
          ...input,
          replacement: existing.content.replacement,
          priorInitializationClosure: existing.content.priorInitializationClosure,
          expectedFence: existing.content.expectedFence,
          revisionAuthorityVersion: existing.content.revisionAuthorityVersion,
        }
      : input,
  );

  if (built.kind !== "complete") return built;
  const sealedInitialization = await sealPayload(
    input.basis.scopeKey,
    "candidate-initialization",
    built.record,
    built.objectKey,
  );

  if (existing) {
    const captured = await sealPayload(
      input.basis.scopeKey,
      "candidate-initialization",
      existing.content,
      deriveCandidateInitializationKey(input.basis),
    );

    if (!sameRef(existing.ref, captured.ref) || !sameRef(captured.ref, sealedInitialization.ref))
      return { kind: "mismatch", reason: "basis" };
  }

  const sealedAnchor =
    input.requestAnchor === null
      ? null
      : await sealPayload(input.basis.scopeKey, "regeneration-request-anchor", input.requestAnchor);
  const envelopeContent = makeCandidateEnvelope({
    initialization: sealedInitialization.ref,
    identity: built.identity,
    key: input.basis.key,
    canonicalIntent: input.canonicalIntentRef,
    selectorManifest: input.selectorManifest,
    regenerationRequestAnchor: sealedAnchor?.ref ?? null,
  });
  const sealedEnvelope = await sealPayload(
    input.basis.scopeKey,
    "admission-candidate",
    envelopeContent,
  );
  const replacement: CandidateReplacementCondition =
    input.priorInitializationClosure === null
      ? input.replacement
      : {
          kind: "expired-initialization",
          priorInitialization: input.priorInitializationClosure,
          base: input.replacement,
        };
  const plan = makeCreateAdmissionCandidatePlan({
    initialization: sealedInitialization.ref,
    initializationContent: built.record,
    identity: built.identity,
    basis: input.basis,
    physicalSequence: input.physicalSequence,
    previousCreateExclusion: input.previousCreateExclusion,
    canonicalIntent: input.canonicalIntentRef,
    selectorManifest: input.selectorManifest,
    candidateEnvelope: sealedEnvelope.ref,
    candidateEnvelopeContent: envelopeContent,
    regenerationRequestAnchor: sealedAnchor?.ref ?? null,
    expectedFence: input.expectedFence,
    publicationRevision: input.basis.publicationRevision,
    revisionAuthorityVersion: input.revisionAuthorityVersion,
    replacement,
    initialAlarmWake: input.initialAlarmWake,
  });

  return {
    kind: "ready",
    prepared: {
      initialization: {
        ref: sealedInitialization.ref,
        content: built.record,
        bytes: sealedInitialization.bytes,
      },
      requestAnchor:
        sealedAnchor === null
          ? null
          : { ref: sealedAnchor.ref, content: input.requestAnchor!, bytes: sealedAnchor.bytes },
      envelope: { ref: sealedEnvelope.ref, content: envelopeContent, bytes: sealedEnvelope.bytes },
      plan,
    },
  };
}

function makeCreateAdmissionCandidatePlan(input: {
  readonly initialization: SealedPayloadRef<"candidate-initialization">;
  readonly identity: CandidateIdentity;
  readonly basis: CandidateIdentityBasis;
  readonly physicalSequence: number;
  readonly previousCreateExclusion: CommitExclusionReceipt | null;
  readonly canonicalIntent: import("./static-authority-types.ts").CanonicalIntentRef;
  readonly selectorManifest: SelectorManifestRef;
  readonly candidateEnvelope: SealedPayloadRef<"admission-candidate">;
  readonly candidateEnvelopeContent: AdmissionCandidateEnvelope;
  readonly initializationContent: CandidateInitializationRecord;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly expectedFence: number;
  readonly publicationRevision: string;
  readonly revisionAuthorityVersion: RowVersion;
  readonly replacement: CandidateReplacementCondition;
  readonly initialAlarmWake: WakeMembership | null;
  readonly selectedPending?: import("./static-authority-types.ts").SelectedPendingCondition;
}): CreateAdmissionCandidatePlan {
  if (
    input.basis.key.scopeKey !== input.basis.scopeKey ||
    input.basis.publicationRevision !== input.publicationRevision ||
    input.basis.key.revision !== input.publicationRevision ||
    input.identity.candidateId !== candidateIdForBasis(input.basis) ||
    input.identity.candidateSequence !== input.basis.candidateSequence ||
    !Number.isSafeInteger(input.expectedFence) ||
    input.expectedFence < 1 ||
    !Number.isSafeInteger(input.revisionAuthorityVersion) ||
    input.revisionAuthorityVersion < 1 ||
    (input.selectedPending === undefined &&
      (input.replacement.kind === "selected-reservation" ||
        input.initializationContent.selectedDecision !== undefined)) ||
    (input.selectedPending !== undefined &&
      (input.replacement.kind !== "selected-reservation" ||
        !sameData(input.selectedPending.binding, input.replacement.binding) ||
        !sameData(input.selectedPending.binding, input.initializationContent.selectedDecision))) ||
    (input.initialAlarmWake !== null &&
      (input.initialAlarmWake.operationId !== input.identity.operationId ||
        input.initialAlarmWake.attemptId !== input.identity.initialAttemptId))
  )
    throw new TypeError("Candidate create inputs do not share one identity");

  const physical = deriveCandidateCreateAttemptIdentity(input.basis, input.physicalSequence);
  const first = deriveCandidateCreateAttemptIdentity(input.basis, 1);

  if (
    input.identity.candidateCreateTransitionId !== first.transitionId ||
    input.identity.candidateCreateCommitAttemptId !== first.commitAttemptId
  )
    throw new TypeError("The initialization must retain its original first create identity");

  if (input.physicalSequence === 1) {
    if (input.previousCreateExclusion !== null)
      throw new TypeError("The first candidate create cannot supersede another attempt");
  } else {
    const previous = deriveCandidateCreateAttemptIdentity(input.basis, input.physicalSequence - 1);

    if (
      !input.previousCreateExclusion ||
      input.previousCreateExclusion.commitAttemptId !== previous.commitAttemptId ||
      input.previousCreateExclusion.transitionId !== previous.transitionId
    )
      throw new TypeError("A later candidate create requires the exact positive prior exclusion");
  }

  const expectedEnvelope = makeCandidateEnvelope({
    initialization: input.initialization,
    identity: input.identity,
    key: input.basis.key,
    canonicalIntent: input.canonicalIntent,
    selectorManifest: input.selectorManifest,
    regenerationRequestAnchor: input.regenerationRequestAnchor,
    ...(input.selectedPending ? { selectedDecision: input.selectedPending.binding } : {}),
  });

  if (
    !sameCandidateEnvelope(expectedEnvelope, input.candidateEnvelopeContent) ||
    !sameCandidateIdentity(input.initializationContent.identity, input.identity) ||
    !sameCandidateIdentity(deriveCandidateIdentity(input.basis), input.identity) ||
    input.initializationContent.basis.scopeKey !== input.basis.scopeKey ||
    input.initializationContent.basis.publicationRevision !== input.publicationRevision ||
    input.initializationContent.basis.candidateSequence !== input.identity.candidateSequence ||
    !sameRef(input.initializationContent.canonicalIntent, input.canonicalIntent) ||
    !sameRef(input.initializationContent.selectorManifest, input.selectorManifest)
  )
    throw new TypeError("Candidate create refs do not name the sealed initialization and envelope");

  const candidate: import("./static-authority-types.ts").NewAdmissionCandidateRow = {
    ...(input.selectedPending ? { selectedDecision: input.selectedPending.binding } : {}),
    candidateCreateAttemptSequence: input.physicalSequence,
    initialization: input.initialization,
    expiry: null,
    candidateId: input.identity.candidateId,
    candidateSequence: input.identity.candidateSequence,
    key: input.basis.key,
    operationId: input.identity.operationId,
    initialAttemptId: input.identity.initialAttemptId,
    candidateCreateTransitionId: physical.transitionId,
    candidateCreateCommitAttemptId: physical.commitAttemptId,
    admissionAttemptSequence: input.identity.admissionAttemptSequence,
    admissionTransitionId: input.identity.admissionTransitionId,
    admissionCommitAttemptId: input.identity.admissionCommitAttemptId,
    regenerationRequestAnchor: input.regenerationRequestAnchor,
    canonicalIntent: input.canonicalIntent,
    selectorManifest: input.selectorManifest,
    envelope: input.candidateEnvelope,
    initialAlarmWake: input.initialAlarmWake,
    wakeRetired: input.initialAlarmWake === null,
    queueSendSequence: 0,
    currentQueueStepId: null,
    admissionPlan: null,
    state: "prepared",
    handoffEvidence: null,
    rowVersion: 1,
    fence: input.expectedFence + 1,
    lastMutation: {
      mutationKind: "create-candidate",
      mutationSequence: 0,
      priorCandidateVersion: null,
      candidateRowVersion: 1,
      transitionId: physical.transitionId,
      commitAttemptId: physical.commitAttemptId,
    },
  };

  return {
    ...(input.selectedPending ? { selectedPending: input.selectedPending } : {}),
    physicalAttempt: physical,
    supersedesCreateCommitAttemptId: input.previousCreateExclusion?.commitAttemptId ?? null,
    initialization: input.initialization,
    expectedInitializationClosureVersion: null,
    kind: "create-admission-candidate",
    transitionId: physical.transitionId,
    commitAttemptId: physical.commitAttemptId,
    scopeKey: input.basis.scopeKey,
    publicationRevision: input.publicationRevision,
    revisionAuthorityVersion: input.revisionAuthorityVersion,
    expectedFence: input.expectedFence,
    key: input.basis.key,
    candidate,
    replacement: input.replacement,
    initialAlarmWake: input.initialAlarmWake,
  };
}

function makeCandidateMutationBase(
  candidate: AdmissionCandidateRow,
  mutation: CandidateMutationIdentity,
  anchor: {
    readonly ref: RegenerationRequestAnchorRef;
    readonly content: RegenerationRequestAnchor;
  } | null,
  currentScopeFence: number,
): import("./static-authority-types.ts").AdmissionCandidateTransitionBase {
  if (
    !candidateMutationMatches(candidate, mutation) ||
    !Number.isSafeInteger(currentScopeFence) ||
    currentScopeFence < candidate.fence
  )
    throw new TypeError("Candidate mutation identity does not match the next history slot");

  let fixedDeadline: PolicyInstant | null = null;

  if (candidate.regenerationRequestAnchor === null) {
    if (anchor !== null)
      throw new TypeError("Invalidation candidate mutation received a regeneration anchor");
  } else {
    if (
      !anchor ||
      !sameRef(candidate.regenerationRequestAnchor, anchor.ref) ||
      anchor.content.operationId !== candidate.operationId ||
      !sameInstant(
        anchor.content.fixedDeadline,
        addDuration(anchor.content.acceptedRequestAt, anchor.content.resolvedBudget.durationMs),
      )
    )
      throw new TypeError("Regeneration candidate mutation lost its original anchor");

    fixedDeadline = anchor.content.fixedDeadline;
  }

  return {
    initialization: candidate.initialization,
    transitionId: mutation.transitionId,
    commitAttemptId: mutation.commitAttemptId,
    mutationSequence: mutation.mutationSequence,
    candidateId: candidate.candidateId,
    key: candidate.key,
    expectedCandidateVersion: candidate.rowVersion,
    regenerationRequestAnchor: candidate.regenerationRequestAnchor,
    fixedDeadline,
    expectedFence: currentScopeFence,
  };
}

function vercelCandidateHandoffProofMatches(input: {
  readonly context?: ActualExecutionContext;
  readonly handoffProof?: ProviderHandoffProof;
  readonly candidate: AdmissionCandidateRow;
  readonly anchor: {
    readonly ref: RegenerationRequestAnchorRef;
    readonly content: RegenerationRequestAnchor;
  } | null;
  readonly sequence: number;
  readonly stepId: ExternalStepId;
  readonly evidence: import("./static-authority-types.ts").VercelHandoffEvidence;
  readonly allowedSources: readonly ProviderHandoffProofRecord["source"][];
}): boolean {
  if (!input.context || !input.handoffProof) return false;
  const proof = readProviderHandoffProof(input.context, input.handoffProof);
  const expectedDeadline = input.anchor?.content.fixedDeadline ?? null;

  return (
    proof !== undefined &&
    proof.provider === "vercel" &&
    input.allowedSources.includes(proof.source) &&
    proof.source ===
      (input.evidence.source === "actual-callback"
        ? "actual-workflow-callback"
        : input.evidence.source === "start-response"
          ? "vercel-start-response"
          : "vercel-successor-send-response") &&
    proof.scopeKey === input.candidate.key.scopeKey &&
    proof.operationId === input.candidate.operationId &&
    proof.attemptId === input.candidate.initialAttemptId &&
    proof.candidateId === input.candidate.candidateId &&
    proof.candidateSequence === input.candidate.candidateSequence &&
    proof.candidateEnvelope !== null &&
    sameRef(proof.candidateEnvelope, input.candidate.envelope) &&
    proof.carrierSequence === input.sequence &&
    proof.deliveryEnvelopeId === null &&
    proof.receivedAt === null &&
    ((proof.regenerationRequestAnchor === null &&
      input.candidate.regenerationRequestAnchor === null) ||
      (proof.regenerationRequestAnchor !== null &&
        input.candidate.regenerationRequestAnchor !== null &&
        sameRef(proof.regenerationRequestAnchor, input.candidate.regenerationRequestAnchor))) &&
    sameNullableInstant(proof.fixedDeadline, expectedDeadline) &&
    input.evidence.scopeKey === input.candidate.key.scopeKey &&
    input.evidence.envelopeId === stableId("delivery-envelope", [input.stepId]) &&
    input.evidence.operationId === input.candidate.operationId &&
    input.evidence.attemptId === input.candidate.initialAttemptId &&
    input.evidence.queueStepId === input.stepId &&
    input.evidence.carrierSequence === input.sequence &&
    sameNullableInstant(input.evidence.originalFixedDeadline, expectedDeadline) &&
    sameVercelHandoffEvidence(
      proof.evidence as import("./static-authority-types.ts").VercelHandoffEvidence,
      input.evidence,
    )
  );
}

function makeAdvanceAdmissionCandidatePlan(input: {
  readonly candidate: AdmissionCandidateRow;
  readonly mutationIdentity: CandidateMutationIdentity;
  readonly mutation: CandidateCarrierMutation;
  readonly anchor: {
    readonly ref: RegenerationRequestAnchorRef;
    readonly content: RegenerationRequestAnchor;
  } | null;
  readonly currentScopeFence: number;
  readonly context?: ActualExecutionContext;
  readonly handoffProof?: ProviderHandoffProof;
}): import("./static-authority-types.ts").AdvanceAdmissionCandidatePlan | null {
  const { candidate, mutationIdentity, mutation } = input;

  if (!candidateMutationMatches(candidate, mutationIdentity)) return null;
  const base = makeCandidateMutationBase(
    candidate,
    mutationIdentity,
    input.anchor,
    input.currentScopeFence,
  );
  const planBase = { ...base, kind: "advance-admission-candidate" as const };
  const budget: CandidateCarrierRequestBudget =
    candidate.regenerationRequestAnchor === null
      ? { kind: "invalidation", requestAnchor: null, fixedDeadline: null }
      : input.anchor !== null
        ? {
            kind: "regeneration",
            requestAnchor: input.anchor.ref,
            fixedDeadline: input.anchor.content.fixedDeadline,
          }
        : { kind: "invalidation", requestAnchor: null, fixedDeadline: null };

  switch (mutation.phase) {
    case "arm": {
      const sequence = candidate.queueSendSequence + 1;
      const expectedState = candidate.state;

      if (
        !["aws", "vercel"].includes(mutation.provider) ||
        (expectedState !== "prepared" &&
          expectedState !== "carrier-unknown" &&
          expectedState !== "carrier-confirmed") ||
        candidate.admissionPlan !== null ||
        mutation.nextSequence !== sequence ||
        !sameCarrierCondition(mutation.preparation.candidateCondition, candidate, sequence, budget)
      )
        return null;

      return { ...planBase, mutation, expectedState };
    }
    case "arm-after-preparation": {
      const sequence = candidate.queueSendSequence + 1;
      const reset = mutation.resetAuthority;
      const resetMatches =
        reset.kind === "no-prepared-marker"
          ? reset.admissionCommitAttemptId === candidate.admissionCommitAttemptId &&
            reset.expectedMarkerVersion === null
          : reset.receipt.status === "excluded" &&
            reset.receipt.commitAttemptId === candidate.admissionCommitAttemptId;

      if (
        !["aws", "vercel"].includes(mutation.provider) ||
        candidate.state !== "admission-plan-ready" ||
        !candidate.admissionPlan ||
        !sameRef(candidate.admissionPlan, mutation.supersedesPreparation) ||
        mutation.nextSequence !== sequence ||
        !sameCarrierCondition(
          mutation.preparation.candidateCondition,
          candidate,
          sequence,
          budget,
        ) ||
        !resetMatches
      )
        return null;

      return { ...planBase, mutation, expectedState: "admission-plan-ready" };
    }
    case "send-confirmed": {
      if (
        candidate.state !== "carrier-armed" ||
        candidate.queueSendSequence !== mutation.sequence ||
        candidate.currentQueueStepId !== mutation.stepId
      )
        return null;

      if (mutation.provider === "aws") {
        if (
          mutation.evidence.provider !== "aws" ||
          mutation.evidence.operationId !== candidate.operationId ||
          mutation.evidence.attemptId !== candidate.initialAttemptId ||
          mutation.evidence.queueStepId !== mutation.stepId
        )
          return null;
      } else if (
        mutation.evidence.provider !== "vercel" ||
        !vercelCandidateHandoffProofMatches({
          context: input.context,
          handoffProof: input.handoffProof,
          candidate,
          anchor: input.anchor,
          sequence: mutation.sequence,
          stepId: mutation.stepId,
          evidence: mutation.evidence,
          allowedSources: ["vercel-start-response", "vercel-successor-send-response"],
        })
      )
        return null;

      return { ...planBase, mutation, expectedState: "carrier-armed" };
    }
    case "send-unknown":
      if (
        candidate.state !== "carrier-armed" ||
        candidate.queueSendSequence !== mutation.sequence ||
        candidate.currentQueueStepId !== mutation.stepId ||
        mutation.observation.kind !== "provider-observation" ||
        mutation.observation.objectKey.length === 0
      )
        return null;

      return { ...planBase, mutation, expectedState: "carrier-armed" };
    case "delivery-confirmed": {
      const expectedAnchor = candidate.regenerationRequestAnchor;

      if (
        (candidate.state !== "carrier-armed" && candidate.state !== "carrier-unknown") ||
        candidate.queueSendSequence !== mutation.sequence ||
        candidate.currentQueueStepId !== mutation.stepId
      )
        return null;

      if (mutation.provider === "vercel") {
        if (
          mutation.evidence.provider !== "vercel" ||
          mutation.evidence.source !== "actual-callback" ||
          !vercelCandidateHandoffProofMatches({
            context: input.context,
            handoffProof: input.handoffProof,
            candidate,
            anchor: input.anchor,
            sequence: mutation.sequence,
            stepId: mutation.stepId,
            evidence: mutation.evidence,
            allowedSources: ["actual-workflow-callback"],
          })
        )
          return null;

        return { ...planBase, mutation, expectedState: candidate.state };
      }

      const confirmation = mutation.confirmation;

      if (confirmation.evidence.provider !== "aws") return null;

      if (
        confirmation.source !== "authenticated-sqs-delivery" ||
        confirmation.expectedCandidateVersion !== candidate.rowVersion ||
        confirmation.candidateId !== candidate.candidateId ||
        confirmation.candidateSequence !== candidate.candidateSequence ||
        confirmation.carrierSequence !== mutation.sequence ||
        confirmation.stepId !== mutation.stepId ||
        confirmation.deliveryEnvelopeId !== stableId("delivery-envelope", [mutation.stepId]) ||
        !sameRef(confirmation.candidateEnvelope, candidate.envelope) ||
        confirmation.operationId !== candidate.operationId ||
        confirmation.attemptId !== candidate.initialAttemptId ||
        (expectedAnchor === null) !== (confirmation.regenerationRequestAnchor === null) ||
        (expectedAnchor !== null &&
          confirmation.regenerationRequestAnchor !== null &&
          !sameRef(expectedAnchor, confirmation.regenerationRequestAnchor)) ||
        !sameProviderEvidence(confirmation.evidence, {
          ...confirmation.evidence,
          provider: "aws",
          envelopeId: confirmation.deliveryEnvelopeId,
          operationId: candidate.operationId,
          attemptId: candidate.initialAttemptId,
          queueStepId: mutation.stepId,
        })
      )
        return null;

      return { ...planBase, mutation, expectedState: candidate.state };
    }
    case "alarm-confirmed":
      if (
        mutation.provider !== "cloudflare" ||
        (candidate.state !== "prepared" && candidate.state !== "carrier-unknown") ||
        candidate.initialAlarmWake === null ||
        mutation.evidence.provider !== "cloudflare" ||
        mutation.evidence.operationId !== candidate.operationId ||
        mutation.evidence.attemptId !== candidate.initialAttemptId ||
        mutation.evidence.envelopeId.length === 0 ||
        mutation.evidence.queueStepId !== null ||
        mutation.evidence.scheduleVersion === null
      )
        return null;

      return { ...planBase, mutation, expectedState: candidate.state };
  }
}
function makeRetireExpiredCandidateWakePlan(input: {
  readonly candidate: AdmissionCandidateRow;
  readonly terminal: CandidateTerminalReceipt;
  readonly wake: WakeMembership;
  readonly expectedFence: number;
  readonly expectedScheduleVersion: number;
}): RetireAdmissionCandidateWakePlan | null {
  const { candidate, terminal, wake } = input;
  const history = terminal.terminalCandidate;

  if (
    candidate.state !== "excluded" ||
    candidate.wakeRetired ||
    candidate.expiry === null ||
    candidate.initialAlarmWake === null ||
    !sameData(candidate.initialAlarmWake, wake) ||
    !sameRef(candidate.initialization, terminal.initialization) ||
    !sameRef(terminal.initialization, terminal.closure.row.initialization) ||
    terminal.closure.row.disposition !== "candidate-expired" ||
    !sameData(terminal.closure.row.candidateHistory, history) ||
    !sameData(terminal.closure.receipt, terminal.expiryMutation) ||
    terminal.wakeRetirement !== null ||
    (terminal.expiryMutation.mutationKind !== "expire-candidate" &&
      terminal.expiryMutation.mutationKind !== "retire-candidate") ||
    terminal.expiryMutation.candidateId !== candidate.candidateId ||
    terminal.expiryMutation.candidateRowVersion !== candidate.rowVersion ||
    terminal.expiryMutation.commitAttemptId !== candidate.lastMutation.commitAttemptId ||
    terminal.closure.row.terminalCommitAttemptId !== candidate.lastMutation.commitAttemptId ||
    history.candidateId !== candidate.candidateId ||
    history.candidateSequence !== candidate.candidateSequence ||
    history.candidateRowVersion !== candidate.rowVersion ||
    !sameData(history.lastMutation, candidate.lastMutation) ||
    !sameData(candidate.expiry, terminal.closure.row.expiry) ||
    !sameData(candidate.expiry, terminal.expiryMutation.expiry) ||
    wake.operationId !== candidate.operationId ||
    wake.attemptId !== candidate.initialAttemptId ||
    !Number.isSafeInteger(input.expectedFence) ||
    input.expectedFence < candidate.fence ||
    !Number.isSafeInteger(input.expectedScheduleVersion) ||
    input.expectedScheduleVersion < 1 ||
    candidate.rowVersion >= Number.MAX_SAFE_INTEGER ||
    candidate.lastMutation.mutationSequence >= Number.MAX_SAFE_INTEGER
  )
    return null;

  const identity = deriveCandidateMutationIdentity({
    scopeKey: candidate.key.scopeKey,
    publicationRevision: candidate.key.revision,
    candidateId: candidate.candidateId,
    expectedCandidateVersion: candidate.rowVersion,
    mutationSequence: candidate.lastMutation.mutationSequence + 1,
  });

  return {
    kind: "retire-admission-candidate-wake",
    transitionId: identity.transitionId,
    commitAttemptId: identity.commitAttemptId,
    mutationSequence: identity.mutationSequence,
    candidateId: candidate.candidateId,
    key: candidate.key,
    expectedCandidateVersion: candidate.rowVersion,
    expectedState: "excluded",
    expectedWakeRetired: false,
    expectedFence: input.expectedFence,
    expectedScheduleVersion: input.expectedScheduleVersion,
    wake,
  };
}

function makeLinkAdmissionPreparationPlan(input: {
  readonly candidate: AdmissionCandidateRow;
  readonly mutationIdentity: CandidateMutationIdentity;
  readonly expectedCarrier: ProviderHandoffEvidence;
  readonly preparation: import("./static-authority-types.ts").AdmissionPreparationPlanRef;
  readonly currentScopeFence: number;
}): LinkAdmissionPreparationPlan | null {
  const candidate = input.candidate;

  if (
    !candidateMutationMatches(candidate, input.mutationIdentity) ||
    candidate.state !== "carrier-confirmed" ||
    candidate.admissionPlan !== null ||
    !candidate.handoffEvidence ||
    !sameProviderEvidence(candidate.handoffEvidence, input.expectedCarrier) ||
    !Number.isSafeInteger(input.currentScopeFence) ||
    input.currentScopeFence < candidate.fence
  )
    return null;

  const admission = deriveAdmissionAttemptIdentity({
    scopeKey: candidate.key.scopeKey,
    publicationRevision: candidate.key.revision,
    candidateId: candidate.candidateId,
    candidateSequence: candidate.candidateSequence,
    admissionAttemptSequence: candidate.admissionAttemptSequence,
  });

  if (
    candidate.admissionTransitionId !== admission.admissionTransitionId ||
    candidate.admissionCommitAttemptId !== admission.admissionCommitAttemptId
  )
    return null;

  return {
    initialization: candidate.initialization,
    expectedInitializationClosureVersion: null,
    kind: "link-admission-preparation",
    transitionId: input.mutationIdentity.transitionId,
    commitAttemptId: input.mutationIdentity.commitAttemptId,
    mutationSequence: input.mutationIdentity.mutationSequence,
    candidateId: candidate.candidateId,
    key: candidate.key,
    expectedCandidateVersion: candidate.rowVersion,
    expectedState: "carrier-confirmed",
    expectedFence: input.currentScopeFence,
    expectedCarrier: input.expectedCarrier,
    expectedAdmissionAttemptSequence: candidate.admissionAttemptSequence,
    nextAdmissionAttemptSequence: candidate.admissionAttemptSequence,
    admissionTransitionId: admission.admissionTransitionId,
    admissionCommitAttemptId: admission.admissionCommitAttemptId,
    preparation: input.preparation,
  };
}

async function prepareAdmissionPreparation(
  scopeKey: ScopeKey,
  input: AdmissionPreparationBuildInput,
): Promise<AdmissionPreparationBuildResult> {
  const candidate = input.candidate;

  if (
    candidate.key.scopeKey !== scopeKey ||
    candidate.state !== "carrier-confirmed" ||
    candidate.admissionPlan !== null ||
    !candidate.handoffEvidence ||
    !sameProviderEvidence(candidate.handoffEvidence, input.expectedCarrier) ||
    !Number.isSafeInteger(input.currentScopeFence) ||
    input.currentScopeFence < candidate.fence ||
    !Number.isSafeInteger(input.revisionAuthorityVersion) ||
    input.revisionAuthorityVersion < 1 ||
    (input.expectedKeyRowVersion !== null &&
      (!Number.isSafeInteger(input.expectedKeyRowVersion) || input.expectedKeyRowVersion < 1)) ||
    (candidate.regenerationRequestAnchor === null) !== (input.requestAnchor === null) ||
    (input.requestAnchor !== null &&
      (!sameRef(candidate.regenerationRequestAnchor!, input.requestAnchor.ref) ||
        input.requestAnchor.content.operationId !== candidate.operationId ||
        !sameInstant(
          input.requestAnchor.content.fixedDeadline,
          addDuration(
            input.requestAnchor.content.acceptedRequestAt,
            input.requestAnchor.content.resolvedBudget.durationMs,
          ),
        ))) ||
    (input.expectedCarrier.provider === "aws" && input.atomicWake !== null) ||
    (input.expectedCarrier.provider === "cloudflare" &&
      (candidate.regenerationRequestAnchor === null
        ? input.atomicWake !== null
        : input.atomicWake === null ||
          input.atomicWake.operationId !== candidate.operationId ||
          input.atomicWake.attemptId !== candidate.initialAttemptId)) ||
    (input.expectedCarrier.provider === "vercel" &&
      (input.atomicWake !== null ||
        !input.context ||
        !input.configuration ||
        !input.vercelProfile ||
        !input.handoffProof ||
        !validateVercelHandoffRoute({
          context: input.context,
          configuration: input.configuration,
          profile: input.vercelProfile,
          proof: input.handoffProof,
          evidence: input.expectedCarrier,
          scopeKey,
          operationId: candidate.operationId,
          attemptId: candidate.initialAttemptId,
          envelopeId: stableId("delivery-envelope", [input.expectedCarrier.queueStepId]),
          fixedDeadline: input.requestAnchor?.content.fixedDeadline ?? null,
          carrierSequence: candidate.queueSendSequence,
          candidate,
        })))
  )
    return { kind: "mismatch" };

  const admission = deriveAdmissionAttemptIdentity({
    scopeKey,
    publicationRevision: candidate.key.revision,
    candidateId: candidate.candidateId,
    candidateSequence: candidate.candidateSequence,
    admissionAttemptSequence: candidate.admissionAttemptSequence,
  });

  if (
    candidate.admissionTransitionId !== admission.admissionTransitionId ||
    candidate.admissionCommitAttemptId !== admission.admissionCommitAttemptId
  )
    return { kind: "mismatch" };

  const content: AdmissionPreparationPlan = {
    candidateId: candidate.candidateId,
    operationId: candidate.operationId,
    attemptId: candidate.initialAttemptId,
    transitionId: admission.admissionTransitionId,
    commitAttemptId: admission.admissionCommitAttemptId,
    publicationRevision: candidate.key.revision,
    revisionAuthorityVersion: input.revisionAuthorityVersion,
    handoffEvidence: input.expectedCarrier,
    atomicWake: input.atomicWake,
    expectedCandidateVersion: candidate.rowVersion,
    expectedFence: input.currentScopeFence,
    expectedKeyEpoch: input.expectedKeyEpoch,
    expectedKeyRowVersion: input.expectedKeyRowVersion,
    replacementOf: input.replacementOf,
    replacementLookupUntil: input.replacementLookupUntil,
    regenerationRequestAnchor: input.requestAnchor?.ref ?? null,
    fixedDeadline: input.requestAnchor?.content.fixedDeadline ?? null,
  };
  const sealed = await sealPayload(scopeKey, "admission-plan", content);
  const mutationIdentity = input.mutationIdentity;
  const linkPlan = makeLinkAdmissionPreparationPlan({
    candidate,
    mutationIdentity,
    expectedCarrier: input.expectedCarrier,
    preparation: sealed.ref,
    currentScopeFence: input.currentScopeFence,
  });

  if (!linkPlan) return { kind: "mismatch" };
  return { kind: "ready", ref: sealed.ref, content, bytes: sealed.bytes, linkPlan };
}

async function prepareInitialAdmissionPlan(
  input: InitialAdmissionPreparationInput,
): Promise<InitialAdmissionPreparationResult> {
  const { candidate, canonicalIntent, preparationContent } = input;

  if (
    input.wake.provider === "vercel" &&
    !validateVercelAdmissionWake({
      context: input.context,
      configuration: input.configuration,
      profile: input.vercelProfile,
      proof: input.handoffProof,
      wake: input.wake,
      candidate,
      deadline: input.anchor?.fixedDeadline ?? null,
    })
  )
    return { kind: "mismatch" };

  const intentSeal = await staticAuthorityPayloadCodec.encode("canonical-intent", canonicalIntent);
  const preparationSeal = await staticAuthorityPayloadCodec.encode(
    "admission-plan",
    preparationContent,
  );
  const anchorSeal =
    input.anchor === null
      ? null
      : await staticAuthorityPayloadCodec.encode("regeneration-request-anchor", input.anchor);

  if (
    intentSeal.digest !== input.canonicalIntentRef.digest ||
    intentSeal.bytes.byteLength !== input.canonicalIntentRef.byteLength ||
    input.canonicalIntentRef.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        candidate.key.scopeKey,
        "canonical-intent",
        intentSeal.digest,
      ) ||
    preparationSeal.digest !== input.preparation.digest ||
    preparationSeal.bytes.byteLength !== input.preparation.byteLength ||
    input.preparation.objectKey !==
      staticAuthorityPayloadCodec.deriveObjectKey(
        candidate.key.scopeKey,
        "admission-plan",
        preparationSeal.digest,
      ) ||
    (input.anchorRef !== null &&
      (anchorSeal === null ||
        anchorSeal.digest !== input.anchorRef.digest ||
        anchorSeal.bytes.byteLength !== input.anchorRef.byteLength ||
        input.anchorRef.objectKey !==
          staticAuthorityPayloadCodec.deriveObjectKey(
            candidate.key.scopeKey,
            "regeneration-request-anchor",
            anchorSeal.digest,
          )))
  )
    return { kind: "mismatch" };

  const captureRequired =
    canonicalIntent.operationKind === "invalidate" && canonicalIntent.requiredPurge === "required";

  if (
    captureRequired !== (input.invalidationPurgeCapture !== null) ||
    (input.invalidationPurgeCapture !== null &&
      !(await validateInvalidationPurgeCapture({
        capture: input.invalidationPurgeCapture,
        scopeKey: candidate.key.scopeKey,
        publicationRevision: candidate.key.revision,
        revisionAuthorityVersion: input.expectedRevisionRowVersion,
        scopeFence: input.currentScopeFence,
        candidate,
        linkedPreparationRef: input.preparation,
        selectorManifestRef: input.selectorManifest,
      })))
  )
    return { kind: "mismatch" };

  const excluded = input.linkedAttempt.excludedHistory;
  const lastExclusion = excluded[excluded.length - 1];
  const resolutionReceipt =
    input.admissionResolution.kind === "positively-excluded"
      ? input.admissionResolution.receipt
      : null;
  const retryReplacementMatches =
    input.replacement !== null &&
    resolutionReceipt !== null &&
    lastExclusion !== undefined &&
    excluded.length === input.linkedAttempt.historySequence &&
    excluded.length > 0 &&
    new Set(excluded.map((receipt) => receipt.commitAttemptId)).size === excluded.length &&
    excluded.every(
      (receipt) =>
        receipt.status === "excluded" &&
        receipt.transitionId === candidate.admissionTransitionId &&
        receipt.resultingKeyEpoch !== null,
    ) &&
    lastExclusion.commitAttemptId === resolutionReceipt.commitAttemptId &&
    lastExclusion.exactPlanDigest === resolutionReceipt.exactPlanDigest &&
    sameRef(lastExclusion.plan, resolutionReceipt.plan) &&
    lastExclusion.resultingKeyEpoch === resolutionReceipt.resultingKeyEpoch &&
    lastExclusion.resultingFence === resolutionReceipt.resultingFence &&
    lastExclusion.rowVersion === resolutionReceipt.rowVersion &&
    lastExclusion.operationId === resolutionReceipt.operationId &&
    preparationContent.expectedKeyEpoch !== null &&
    lastExclusion.resultingKeyEpoch === input.expectedKeyEpoch &&
    lastExclusion.resultingFence <= input.currentScopeFence &&
    preparationContent.expectedKeyRowVersion !== null &&
    Number.isSafeInteger(preparationContent.expectedKeyRowVersion + excluded.length) &&
    input.expectedKeyRowVersion === preparationContent.expectedKeyRowVersion + excluded.length;

  if (
    candidate.state !== "admission-plan-ready" ||
    !candidate.admissionPlan ||
    !sameRef(candidate.admissionPlan, input.preparation) ||
    preparationContent.candidateId !== candidate.candidateId ||
    preparationContent.operationId !== candidate.operationId ||
    preparationContent.attemptId !== candidate.initialAttemptId ||
    preparationContent.transitionId !== candidate.admissionTransitionId ||
    preparationContent.commitAttemptId !== candidate.admissionCommitAttemptId ||
    (input.wake.provider === "cloudflare" && canonicalIntent.operationKind === "invalidate"
      ? preparationContent.expectedCandidateVersion >= Number.MAX_SAFE_INTEGER ||
        preparationContent.expectedFence >= Number.MAX_SAFE_INTEGER ||
        preparationContent.expectedCandidateVersion + 1 !== candidate.rowVersion ||
        preparationContent.expectedFence + 1 !== candidate.fence ||
        candidate.lastMutation.mutationKind !== "link-preparation" ||
        candidate.lastMutation.priorCandidateVersion !==
          preparationContent.expectedCandidateVersion ||
        candidate.lastMutation.candidateRowVersion !== candidate.rowVersion
      : preparationContent.expectedCandidateVersion !== candidate.rowVersion ||
        preparationContent.expectedFence !== candidate.fence) ||
    preparationContent.publicationRevision !== candidate.key.revision ||
    preparationContent.revisionAuthorityVersion !== input.expectedRevisionRowVersion ||
    ((preparationContent.expectedKeyEpoch !== input.expectedKeyEpoch ||
      preparationContent.expectedKeyRowVersion !== input.expectedKeyRowVersion) &&
      !retryReplacementMatches) ||
    preparationContent.replacementOf !== input.replacementOf ||
    !sameRef(candidate.canonicalIntent, input.canonicalIntentRef) ||
    !sameRef(candidate.selectorManifest, input.selectorManifest) ||
    !sameRef(canonicalIntent.selectorManifest, input.selectorManifest) ||
    !sameRef(candidate.key.keyBytes, canonicalIntent.idempotencyKey) ||
    candidate.key.keyDigest !== canonicalIntent.idempotencyKey.digest ||
    !candidate.handoffEvidence ||
    preparationContent.handoffEvidence === null ||
    !sameProviderEvidence(candidate.handoffEvidence, preparationContent.handoffEvidence) ||
    (input.replacement !== null &&
      (input.replacement.expectedFence !== input.currentScopeFence ||
        input.replacement.previousOperationId !== input.replacementOf ||
        !sameKeyAddress(input.replacement.key, candidate.key) ||
        input.expectedKeyEpoch !== input.replacement.expectedKeyEpoch ||
        input.expectedKeyRowVersion !== input.replacement.expectedKeyRowVersion ||
        !isIssuedFullExpiryCondition(input.replacement))) ||
    (input.replacement === null
      ? input.expectedKeyEpoch !== null || input.expectedKeyRowVersion !== null
      : false) ||
    (input.replacement === null) !== (input.replacementOf === null) ||
    !Number.isSafeInteger(input.currentScopeFence) ||
    input.currentScopeFence < candidate.fence ||
    input.expectedRevisionRowVersion < 1
  )
    return { kind: "mismatch" };

  const anchorRef = input.anchorRef;

  if (
    (canonicalIntent.operationKind === "invalidate" &&
      (input.anchor !== null ||
        anchorRef !== null ||
        candidate.regenerationRequestAnchor !== null ||
        preparationContent.regenerationRequestAnchor !== null ||
        preparationContent.fixedDeadline !== null)) ||
    (canonicalIntent.operationKind === "regenerate" &&
      (!input.anchor ||
        !anchorRef ||
        !candidate.regenerationRequestAnchor ||
        !sameRef(candidate.regenerationRequestAnchor, anchorRef) ||
        !sameRef(preparationContent.regenerationRequestAnchor!, anchorRef) ||
        !sameInstant(preparationContent.fixedDeadline!, input.anchor.fixedDeadline) ||
        input.anchor.operationId !== candidate.operationId ||
        input.anchor.resolvedBudget.durationMs !== canonicalIntent.generationBudget.durationMs ||
        input.anchor.resolvedBudget.source !== canonicalIntent.generationBudget.source ||
        input.anchor.publicationRetryBudget.additionalAttempts !==
          canonicalIntent.publicationRetryBudget.additionalAttempts ||
        input.anchor.publicationRetryBudget.source !==
          canonicalIntent.publicationRetryBudget.source))
  )
    return { kind: "mismatch" };

  const expectedLookup = input.replacement?.authoritativeLookupUntil ?? null;

  if (
    preparationContent.replacementLookupUntil === null
      ? expectedLookup !== null
      : expectedLookup === null ||
        !sameInstant(preparationContent.replacementLookupUntil, expectedLookup)
  )
    return { kind: "mismatch" };

  const wake = input.wake;

  if (
    wake.evidence.operationId !== candidate.operationId ||
    wake.evidence.attemptId !== candidate.initialAttemptId ||
    !candidate.handoffEvidence ||
    !sameProviderEvidence(wake.evidence, candidate.handoffEvidence) ||
    (wake.provider === "aws" && (wake.atomicWake !== null || wake.evidence.provider !== "aws")) ||
    (wake.provider === "cloudflare" &&
      (wake.evidence.provider !== "cloudflare" ||
        wake.atomicWake === null ||
        wake.atomicWake.operationId !== candidate.operationId ||
        wake.atomicWake.attemptId !== candidate.initialAttemptId)) ||
    preparationContent.handoffEvidence === null ||
    !sameProviderEvidence(preparationContent.handoffEvidence, wake.evidence) ||
    (wake.provider === "cloudflare" &&
      canonicalIntent.operationKind === "invalidate" &&
      preparationContent.atomicWake !== null) ||
    (!(
      wake.provider === "cloudflare" &&
      preparationContent.atomicWake === null &&
      canonicalIntent.operationKind === "invalidate"
    ) &&
      !sameWakeMembership(preparationContent.atomicWake, wake.atomicWake)) ||
    preparationContent.publicationRevision !== candidate.key.revision ||
    preparationContent.revisionAuthorityVersion !== input.expectedRevisionRowVersion ||
    (preparationContent.regenerationRequestAnchor === null) !== (anchorRef === null) ||
    (preparationContent.regenerationRequestAnchor !== null &&
      anchorRef !== null &&
      !sameRef(preparationContent.regenerationRequestAnchor, anchorRef)) ||
    !sameInstantNullable(preparationContent.fixedDeadline, input.anchor?.fixedDeadline ?? null)
  )
    return { kind: "mismatch" };

  const linked = input.linkedAttempt;

  if (
    !linkedIdentityMatches(candidate, linked) ||
    linked.assignedAdmissionTransitionId !== candidate.admissionTransitionId ||
    linked.assignedAdmissionCommitAttemptId !== candidate.admissionCommitAttemptId ||
    linked.historySequence < 1 ||
    linked.excludedHistory.some(
      (receipt) =>
        receipt.status !== "excluded" || receipt.transitionId !== candidate.admissionTransitionId,
    )
  )
    return { kind: "mismatch" };

  if (input.supersedesCommitAttemptId === null) {
    if (
      input.admissionResolution.kind !== "marker-and-plan-absent" ||
      linked.excludedHistory.length !== 0 ||
      linked.currentAdmissionCommitAttemptId !== candidate.admissionCommitAttemptId ||
      input.commitAttemptId !== candidate.admissionCommitAttemptId
    )
      return { kind: "mismatch" };
  } else {
    if (input.admissionResolution.kind !== "positively-excluded") return { kind: "mismatch" };
    const predecessor = linked.excludedHistory[linked.excludedHistory.length - 1];

    if (
      !predecessor ||
      predecessor.commitAttemptId !== input.admissionResolution.receipt.commitAttemptId ||
      predecessor.exactPlanDigest !== input.admissionResolution.receipt.exactPlanDigest ||
      predecessor.transitionId !== input.admissionResolution.receipt.transitionId
    )
      return { kind: "mismatch" };

    const retryCommitAttemptId = deriveAdmissionRetryCommitAttemptId({
      scopeKey: candidate.key.scopeKey,
      publicationRevision: candidate.key.revision,
      candidateId: candidate.candidateId,
      logicalTransitionId: candidate.admissionTransitionId,
      expectedCandidateVersion: candidate.rowVersion,
      mutationSequence: linked.historySequence + 1,
    });

    if (
      predecessor.commitAttemptId !== input.supersedesCommitAttemptId ||
      linked.currentAdmissionCommitAttemptId !== predecessor.commitAttemptId ||
      input.commitAttemptId !== retryCommitAttemptId
    )
      return { kind: "mismatch" };
  }

  const prepared = Object.freeze({}) as unknown as PreparedInitialAdmission;

  preparedInitialAdmissions.set(prepared, input);
  return { kind: "ready", prepared };
}

async function prepareInitialCloudflareWake(input: {
  readonly candidate: AdmissionCandidateRow;
  readonly canonicalIntent: import("./static-authority-types.ts").CanonicalIntent;
  readonly lifecycleBudgets: ResolvedInvalidationBudgets;
  readonly acceptedAt: PolicyInstant;
  readonly acceptedClockObservation: ClockObservation;
}): Promise<
  | {
      readonly kind: "ready";
      readonly binding: AcceptedClockBinding;
      readonly envelope: WakeEnvelope;
      readonly envelopeRef: SealedPayloadRef<"wake-envelope">;
      readonly bytes: Uint8Array;
      readonly membership: WakeMembership;
    }
  | { readonly kind: "mismatch" }
> {
  const { candidate, acceptedAt, acceptedClockObservation } = input;

  if (
    candidate.state !== "admission-plan-ready" ||
    candidate.expiry !== null ||
    candidate.admissionPlan === null ||
    candidate.regenerationRequestAnchor !== null ||
    candidate.handoffEvidence?.provider !== "cloudflare" ||
    input.canonicalIntent.operationKind !== "invalidate" ||
    input.canonicalIntent.publicationRevision !== candidate.key.revision ||
    !sameRef(input.canonicalIntent.idempotencyKey, candidate.key.keyBytes) ||
    candidate.key.keyDigest !== input.canonicalIntent.idempotencyKey.digest ||
    !sameRef(input.canonicalIntent.selectorManifest, candidate.selectorManifest) ||
    !Number.isSafeInteger(acceptedAt.epochMs) ||
    acceptedAt.epochMs < 0 ||
    !acceptedAt.observationId
  )
    return { kind: "mismatch" };

  const binding = makeInitialAcceptedClockBinding({
    operationId: candidate.operationId,
    attemptId: candidate.initialAttemptId,
    acceptedAt,
    clockObservation: acceptedClockObservation,
    lifecycleBudgets: input.lifecycleBudgets,
    intent: input.canonicalIntent,
    anchor: null,
  });

  if (!binding) return { kind: "mismatch" };
  const sequence = 1;
  const envelope: WakeEnvelope = {
    envelopeId: stableId("wake-envelope", [
      candidate.key.scopeKey,
      candidate.operationId,
      candidate.initialAttemptId,
      String(sequence),
    ]),
    operationId: candidate.operationId,
    attemptId: candidate.initialAttemptId,
    attemptKind: "initial",
    acceptedClockBinding: {
      operationId: candidate.operationId,
      attemptId: candidate.initialAttemptId,
      acceptedAt: binding.acceptedAt,
      fixedDeadline: binding.fixedDeadline,
      durableRowVersion: 1,
    },
    dueAt: acceptedAt.epochMs,
    continuationSequence: sequence,
    candidate: null,
    work: null,
  };
  const sealed = await sealPayload(candidate.key.scopeKey, "wake-envelope", envelope);

  return {
    kind: "ready",
    binding,
    envelope,
    envelopeRef: sealed.ref,
    bytes: sealed.bytes,
    membership: {
      envelope: sealed.ref,
      dueAt: envelope.dueAt,
      operationId: envelope.operationId,
      attemptId: envelope.attemptId,
      sequence,
      rowVersion: 1,
    },
  };
}

function makeInitialAdmissionPlan(
  prepared: PreparedInitialAdmission,
  clock: InitialAdmissionClockInput,
): InitialAdmissionPlanResult {
  const input = preparedInitialAdmissions.get(prepared);

  if (!input) return { kind: "mismatch" };
  const { candidate, canonicalIntent } = input;
  const captureRequired =
    canonicalIntent.operationKind === "invalidate" && canonicalIntent.requiredPurge === "required";

  if (
    captureRequired !== (input.invalidationPurgeCapture !== null) ||
    (input.invalidationPurgeCapture !== null &&
      !captureMatchesAdmission({
        capture: input.invalidationPurgeCapture,
        scopeKey: candidate.key.scopeKey,
        publicationRevision: candidate.key.revision,
        revisionAuthorityVersion: input.expectedRevisionRowVersion,
        scopeFence: input.currentScopeFence,
        candidate,
        linkedPreparationRef: input.preparation,
        selectorManifestRef: input.selectorManifest,
      }))
  )
    return { kind: "mismatch" };

  const acceptedAt = clock.acceptedAt;
  const observation = clock.acceptedClockObservation;

  if (
    observation.clockId !== "trusted-local-policy-clock" ||
    observation.observedAt !== acceptedAt.epochMs ||
    !Number.isSafeInteger(acceptedAt.epochMs) ||
    acceptedAt.observationId.length === 0
  )
    return { kind: "mismatch" };

  if (input.anchor && timeIsExpired(acceptedAt, input.anchor.fixedDeadline))
    return { kind: "expired" };

  const binding = makeInitialAcceptedClockBinding({
    operationId: candidate.operationId,
    attemptId: candidate.initialAttemptId,
    acceptedAt,
    clockObservation: observation,
    lifecycleBudgets: input.lifecycleBudgets,
    intent: canonicalIntent,
    anchor: input.anchor,
  });

  if (!binding) return { kind: "mismatch" };

  const wake = input.wake;

  if (
    wake.provider === "vercel" &&
    !validateVercelAdmissionWake({
      context: input.context,
      configuration: input.configuration,
      profile: input.vercelProfile,
      proof: input.handoffProof,
      wake,
      candidate,
      deadline: input.anchor?.fixedDeadline ?? null,
    })
  )
    return { kind: "mismatch" };

  if (
    wake.provider === "aws" &&
    (wake.evidence.queueRetainsUntil === null ||
      wake.evidence.queueRetainsUntil.epochMs < binding.fixedDeadline.epochMs)
  )
    return { kind: "carrier-too-short" };

  const candidateEffect: AdmissionCandidateAcceptanceEffect = {
    initialization: candidate.initialization,
    expectedInitializationClosureVersion: null,
    candidateId: candidate.candidateId,
    expectedCandidateVersion: candidate.rowVersion,
    expectedLastMutation: candidate.lastMutation,
    mutationSequence: candidate.lastMutation.mutationSequence + 1,
    expectedAdmissionTransitionId: candidate.admissionTransitionId,
    expectedAdmissionCommitAttemptId: candidate.admissionCommitAttemptId,
    nextAdmissionCommitAttemptId: input.commitAttemptId,
    expectedState: "admission-plan-ready",
    expectedPreparation: candidate.admissionPlan!,
    expectedInitialAlarmWake: candidate.initialAlarmWake,
    nextState: "accepted",
    nextWakeRetired: true,
  };
  const retry =
    canonicalIntent.operationKind === "regenerate"
      ? {
          scopeKey: candidate.key.scopeKey,
          operationId: candidate.operationId,
          configuredAdditionalAttempts: canonicalIntent.publicationRetryBudget.additionalAttempts,
          remainingAdditionalAttempts: canonicalIntent.publicationRetryBudget.additionalAttempts,
          nextAttemptIndex: 0,
          nextRetryAt: null,
          originalDeadline: input.anchor!.fixedDeadline,
          reusableOutput: null,
          rowVersion: 1,
        }
      : null;

  return {
    kind: "ready",
    plan: {
      candidateId: candidate.candidateId,
      candidateEffect,
      operationId: candidate.operationId,
      initialAttemptId: candidate.initialAttemptId,
      initialNextRecoverySequence: 1,
      transitionId: candidate.admissionTransitionId,
      key: candidate.key,
      publicationRevision: candidate.key.revision,
      revisionAuthorityVersion: input.expectedRevisionRowVersion,
      canonicalIntent: input.canonicalIntentRef,
      selectorManifest: candidate.selectorManifest,
      invalidationPurgeCapture: input.invalidationPurgeCapture,
      admissionPreparation: candidate.admissionPlan!,
      regenerationRequestAnchor: input.anchorRef,
      regenerationFixedDeadline: input.anchor?.fixedDeadline ?? null,
      initialRetryState: retry,
      wake,
      acceptedClockObservation: observation,
      acceptedClockBinding: binding,
      expectedFence: input.currentScopeFence,
      expectedRevisionRowVersion: input.expectedRevisionRowVersion,
      expectedKeyEpoch: input.expectedKeyEpoch,
      nextKeyEpoch: deriveAdmissionKeyEpoch(candidate.key, candidate.admissionTransitionId),
      expectedKeyRowVersion: input.expectedKeyRowVersion,
      replacementOf: input.replacementOf,
      replacement: input.replacement,
      supersedesCommitAttemptId: input.supersedesCommitAttemptId,
      commitAttemptId: input.commitAttemptId,
    },
  };
}

function makeCloseCandidateInitializationPlan(input: {
  readonly basis: CandidateIdentityBasis;
  readonly initialization: SealedPayloadRef<"candidate-initialization">;
  readonly record: CandidateInitializationRecord;
  readonly expiry: CandidateExpiryEvidence;
  readonly resolutionSequence: number;
  readonly createAttemptSequence: number;
  readonly anchor: RegenerationRequestAnchor;
  readonly anchorRef: RegenerationRequestAnchorRef;
  readonly excludedCreatePrefix: readonly CommitExclusionReceipt[];
  readonly createAttempt: CloseCandidateInitializationPlan["createAttempt"];
  readonly expectedCurrentCandidate: CandidateHistoryLink | null;
  readonly expectedKeyRowVersion: RowVersion | null;
  readonly expectedFence: number;
}): CloseCandidateInitializationPlan | null {
  if (
    input.record.basis.scopeKey !== input.basis.scopeKey ||
    input.record.basis.publicationRevision !== input.basis.publicationRevision ||
    input.record.basis.candidateSequence !== input.basis.candidateSequence ||
    !sameCandidateIdentity(input.record.identity, deriveCandidateIdentity(input.basis)) ||
    input.initialization.objectKey !== deriveCandidateInitializationKey(input.basis) ||
    !sameRef(input.expiry.requestAnchor, input.anchorRef) ||
    !sameRef(input.record.basis.key.keyBytes, input.basis.key.keyBytes) ||
    !sameRef(input.initialization, input.expiry.initialization) ||
    !sameRef(input.record.basis.key.keyBytes, input.basis.key.keyBytes) ||
    !sameRef(input.initialization, input.expiry.initialization) ||
    input.record.request.kind !== "regeneration" ||
    input.record.request.anchor.operationId !== input.expiry.operationId ||
    !sameRequestAnchor(input.record.request.anchor, input.anchor) ||
    !sameInstant(input.anchor.fixedDeadline, input.expiry.fixedDeadline) ||
    input.expiry.observedAt.epochMs < input.expiry.fixedDeadline.epochMs ||
    !Number.isSafeInteger(input.resolutionSequence) ||
    input.resolutionSequence < 1 ||
    !Number.isSafeInteger(input.createAttemptSequence) ||
    input.createAttemptSequence < 1 ||
    input.excludedCreatePrefix.length !== input.createAttemptSequence - 1 ||
    !Number.isSafeInteger(input.expectedFence) ||
    input.expectedFence < 1
  )
    return null;

  for (let index = 0; index < input.excludedCreatePrefix.length; index++) {
    const expected = deriveCandidateCreateAttemptIdentity(input.basis, index + 1);
    const receipt = input.excludedCreatePrefix[index];

    if (!receipt) return null;

    if (
      receipt.commitAttemptId !== expected.commitAttemptId ||
      receipt.transitionId !== expected.transitionId
    )
      return null;
  }

  const currentPhysical = deriveCandidateCreateAttemptIdentity(
    input.basis,
    input.createAttemptSequence,
  );
  const currentAttemptId =
    input.createAttempt.kind === "excluded"
      ? input.createAttempt.receipt.commitAttemptId
      : input.createAttempt.commitAttemptId;

  if (
    currentAttemptId !== currentPhysical.commitAttemptId ||
    input.expectedCurrentCandidate?.candidateId === input.record.identity.candidateId
  )
    return null;

  const identity = deriveInitializationClosureIdentity(input.basis, input.resolutionSequence);

  return {
    kind: "close-candidate-initialization",
    resolutionSequence: input.resolutionSequence,
    transitionId: identity.transitionId,
    commitAttemptId: identity.commitAttemptId,
    initialization: input.initialization,
    expiry: input.expiry,
    expectedClosureVersion: null,
    createAttemptSequence: input.createAttemptSequence,
    excludedCreatePrefix: input.excludedCreatePrefix,
    createAttempt: input.createAttempt,
    expectedCurrentCandidate: input.expectedCurrentCandidate,
    expectedKeyRowVersion: input.expectedKeyRowVersion,
    expectedFence: input.expectedFence,
  };
}

/** @internal Match a history read to its actual Runtime-owned invocation. */
function candidateHistoryReadInvocationMatches(
  context: ActualExecutionContext,
  command: "authorityRead" | "payloadRead",
  input: unknown,
  invocation: unknown,
  result: unknown,
): boolean {
  return actualProviderInvocationMatches(context, command, input, invocation, result);
}

export const staticAuthorityPolicy = Object.freeze({
  /** @internal Checks invocation custody, not provider authority or retirement success. */
  candidateHistoryReadInvocationMatches,
  deriveCandidateInitializationKey,
  deriveInitializationClosureIdentity,
  deriveCandidateCreateAttemptIdentity,
  deriveAdmissionAttemptIdentity,
  deriveAdmissionRetryCommitAttemptId,
  deriveAdmissionKeyEpoch,
  deriveSelectedPendingKey,
  deriveSelectedProposalId,
  deriveSelectedProposalObjectKey,
  validateAdmissionKeyAssociation,
  validateCommitExclusionReceipt,
  sameProviderEvidence,
  deriveCandidateIdentity,
  deriveCandidateMutationIdentity,
  deriveExternalStepPreparationIdentity,
  prepareExternalStep,
  createRegenerationRequestAnchor,
  createCandidateInitializationRecord,
  prepareSelectedCandidateCreation,
  bindCandidateCarrierRequestBudget,
  deriveCandidateCarrierStepDraft,
  deriveCandidateCarrierRequest,
  deriveConfiguredScopeKey,
  deriveAuthorityCommitPlanKey,
  deriveAuthorityExpectedConditionsDigest,
  deriveAuthorityCommitAttemptId,
  deriveStaticRevisionPolicyTransitionId,
  sealAuthorityTransitionCommitPlan,
  sealAuthorityAdmissionCommitPlan,
  deriveArtifactOriginKey,
  artifactCachePath,
  checkPayloadWriteAtCallsite,
  checkResolutionPayloadWriteAtCallsite,
  validatePayloadWriteHandoff,
  readResolutionPayloadSource,
  issueQueueDurabilityProfile,
  checkHandoffAtCallsite,
  validateFreshHandoffAtCallsite,
  readFreshHandoffObservation,
  readQueueDurabilityProfile,
  issueReceivedDelivery,
  readReceivedDelivery,
  issueProviderHandoffProof,
  issueVercelProviderHandoffProof,
  readProviderHandoffProof,
  issueVercelWorkflowCarrierProfile,
  readVercelWorkflowCarrierProfile,
  issueVercelNativeDelivery,
  readVercelNativeDelivery,
  registerVercelCallbackWindow,
  issueVercelCallbackCompletion,
  readVercelCallbackCompletion,
  buildVercelWorkflowStartRequest,
  buildVercelDeliveryDecisionPlan,
  validateVercelDeliveryFinishInput,
  issueFullExpiryProof,
  readFullExpiryProof,
  conditionFromFullExpiryProof,
  issueSharedLiveActivationProof,
  readSharedLiveActivationProof,
  readSelectorIndexVerificationReceipt,
  validateAuthorityCommitCapabilities,
  bindPreparedDispatchIdentity,
  checkPreparedDispatchAtCallsite,
  validatePreparedDispatchGate,
  makeInitialAcceptedClockBinding,
  prepareInitialCloudflareWake,
  deriveRecoveryAttemptIdentity,
  makeRecoveryAdmissionPlan,
  buildDeliveryDecisionPlan,
  buildTimeoutAttemptPlan,
  buildRetentionTransitionPlan,
  buildTakeoverPlan,
  buildWakeMembership,
  buildPublicationRetryPlan,
  buildFrozenOutcomeSet,
  buildAttemptSettlementPlan,
  buildNoPurgeInvalidationSettlement,
  projectInvalidationPurgeExpectedEffects,
  matchStoredInvalidationPurgePreparation,
  buildRequiredPurgeInvalidationSettlement,
  reconcileRequiredPurgeInvalidationSettlement,
  buildInvalidationPurgePreparations,
  beginInvalidationPurgeCaptureFold,
  foldInvalidationPurgeCapturePage,
  completeInvalidationPurgeCaptureFold,
  buildWakeScheduleDecisionPlan,
  buildWakeSettlementEffect,
  buildCloudflareAdmissionWakeEffect,
  buildCloudflareCandidateWakeEffect,
  buildExternalStepStatePlan,
  prepareAdmissionPreparation,
  prepareGenerationStart,
  buildInitialSelectorProjection,
  deriveSelectorMaterializationIdentity,
  buildSelectorMaterialization,
  buildAppliedSelectorRangeAssociation,
  beginSelectorCoverageFold,
  foldSelectorCoverageRange,
  completeSelectorCoverageFold,
  issueSelectorVerificationReceipt,
  buildSelectorActivationPlan,
  issueCompleteAuthorityReadToken,
  readCompleteAuthorityReadToken,
  buildPublicationPlan,
  decideServing,
  evaluatePublicationEligibility,
  issueServingAuthorityReadToken,
  readServingAuthorityReadToken,
  validateProducerCompletion,
  prepareProducerOutputs,
  prepareInitialAdmissionPlan,
  makeInitialAdmissionPlan,
  makeRecoveryAcceptedClockBinding,
  createCandidateExpiryEvidence,
  planUnacceptedCandidateExpiry,
  prepareCandidateCreation,
  makeAdvanceAdmissionCandidatePlan,
  makeRetireExpiredCandidateWakePlan,
  makeCloseCandidateInitializationPlan,
});
