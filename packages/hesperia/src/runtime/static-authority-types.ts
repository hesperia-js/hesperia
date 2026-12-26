import type { ActualExecutionContext } from "./native-owner.ts";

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
} from "./native-owner.ts";

export type {
  AuthenticatedProviderConfig,
  ConfiguredProviderInstallation,
  ServerBackendBinding,
} from "./server-policy.ts";

export type EpochMs = number;
export type RowVersion = number;
export type FenceVersion = number;
export type ProgressVersion = number;
export type GenerationOrdinal = number;
export type ReadDigest = string;
export type ReadCursor = string | null;
export type ScopeKey = string;
export type OperationId = string;
export type AttemptId = string;
export type CandidateId = string;
export type CommitAttemptId = string;
export type TransitionId = string;
export type KeyIdentity = string;
export type KeyEpoch = string;
export type PublicationActivationId = string;
export type GenerationId = string;
export type PassId = string;
export type VariantId = string;
export type PageId = string;
export type TagId = string;
export type SelectorSetId = string;
export type ExternalStepId = string;
export type ExternalSlotId = string;
export type EnvelopeId = string;
export type DeliveryId = string;
export type VerificationId = string;
export type ProviderObjectKey = string;

export type OperationKind = "invalidate" | "regenerate";
export type AttemptKind = "initial" | "recovery";
export type OperationPhase =
  | "candidate"
  | "accepted-initial"
  | "initial-working"
  | "recovery-working"
  | "waiting-external"
  | "waiting-wake"
  | "index-pending"
  | "initial-settled"
  | "terminal"
  | "revoked"
  | "timed-out";
export type FreshnessChoice =
  | { readonly mode: "revoke" }
  | { readonly mode: "retain-old"; readonly finiteStaleWindowMs: number };
export type PageAgeSetting =
  | { readonly mode: "inherit" }
  | { readonly mode: "disabled" }
  | { readonly mode: "finite"; readonly intervalMs: number };
export type ResolvedAgeStalePolicy =
  | { readonly mode: "disabled" }
  | {
      readonly mode: "finite";
      readonly intervalMs: number;
      readonly source: "page" | "project" | "framework";
    };
export interface PageAgePolicyInputs {
  readonly page: PageAgeSetting;
  readonly project: PageAgeSetting;
  readonly framework: PageAgeSetting;
}
export type PurgeRequirement = "required" | "not-required";
export type PolicyInstant = { readonly epochMs: EpochMs; readonly observationId: string };
export type ClockObservation = {
  readonly observedAt: EpochMs;
  readonly clockId: "trusted-local-policy-clock";
};

export type SemanticSelector =
  | { readonly kind: "tag"; readonly tagId: TagId }
  | { readonly kind: "page"; readonly pageId: PageId }
  | {
      readonly kind: "route-branch";
      readonly branchRouteNodeId: string;
      readonly routeTreeIdentity: string;
    }
  | {
      readonly kind: "variant";
      readonly variantId: VariantId;
      readonly pageId: PageId;
      readonly variantVersion: RowVersion;
    }
  | SelectedRegenerationSelector;
export interface SelectedRegenerationSelector {
  readonly kind: "selected-regeneration";
  readonly version: 1;
  readonly selectedRow: StaticSelectedRowRef;
  readonly variantId: VariantId;
  readonly pageId: PageId;
  readonly routeId: string;
}
export interface LegacyRegenerationTarget {
  readonly variantId: VariantId;
  readonly pageId: PageId;
  readonly routeId: string;
  readonly variantVersion: RowVersion;
}
export interface SelectedRegenerationTarget extends LegacyRegenerationTarget {
  /** Exact sealed selected-row payload admitted for this regeneration. */
  readonly selectedRow: SealedPayloadRef<"static-selected-row">;
}
export type RegenerationTarget =
  | LegacyRegenerationTarget
  | SelectedRegenerationTarget
  | SelectedRegenerationSelector;

/** Passive row graph used to identify one configured static request without transport data. */
export type StaticSelectedRowGraphValueV1 =
  | readonly ["null"]
  | readonly ["undefined"]
  | readonly ["string", string]
  | readonly ["boolean", boolean]
  | readonly ["number", number | "NaN" | "Infinity" | "-Infinity" | "-0"]
  | readonly ["bigint", string]
  | readonly ["reference", number];
export type StaticSelectedRowGraphPropertyV1 = readonly [
  string,
  StaticSelectedRowGraphValueV1,
  boolean,
  boolean,
  boolean,
];
type StaticSelectedRowGraphBaseV1 = readonly [readonly StaticSelectedRowGraphPropertyV1[], boolean];
type StaticSelectedRowGraphMapEntryV1 = readonly [
  StaticSelectedRowGraphValueV1,
  StaticSelectedRowGraphValueV1,
];
export type StaticSelectedRowGraphObjectV1 =
  | readonly ["array", number, boolean, StaticSelectedRowGraphBaseV1]
  | readonly ["date", StaticSelectedRowGraphValueV1, StaticSelectedRowGraphBaseV1]
  | readonly ["map", readonly StaticSelectedRowGraphMapEntryV1[], StaticSelectedRowGraphBaseV1]
  | readonly ["set", readonly StaticSelectedRowGraphValueV1[], StaticSelectedRowGraphBaseV1]
  | readonly ["object", boolean, StaticSelectedRowGraphBaseV1];
export type StaticSelectedRowGraphV1 = readonly [
  StaticSelectedRowGraphValueV1,
  readonly StaticSelectedRowGraphObjectV1[],
];

/** Minimized, requestless data sent from a selected Worker row to its configured Durable Object. */
export interface StaticGenerationAdmissionRequestV1 {
  readonly version: 1;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly routeTreeIdentity: string;
  readonly routeId: string;
  readonly routeNodeId: string;
  readonly routeAncestorIds: readonly string[];
  /** Canonical application-relative path with no query or fragment. */
  readonly canonicalPathname: string;
  readonly variantId: VariantId;
  /** Matched params and resolved inputs, captured without flattening identity. */
  readonly rowGraph: StaticSelectedRowGraphV1;
}

/** Private transport data; its shape alone does not authorize a selected admission. */
export type SelectedAdmissionRequestV1 =
  | {
      readonly kind: "visitor";
      readonly rawKeyBytes: readonly number[];
      readonly freshness: FreshnessChoice;
      readonly requiredPurge: PurgeRequirement;
    }
  | {
      readonly kind: "explicit";
      readonly rawKeyBytes: readonly number[];
      readonly freshness: FreshnessChoice;
      readonly requiredPurge: PurgeRequirement;
    };

export interface SelectedAdmissionDataV1 {
  readonly version: 1;
  readonly row: StaticGenerationAdmissionRequestV1;
  readonly request: SelectedAdmissionRequestV1;
  readonly routePolicy: SelectedRoutePolicyDataV1;
}

/** Private transport data; the receiving entry must independently check the binding. */
export interface SelectedRoutePolicyDataV1 {
  readonly routeId: string;
  readonly policy: StaticRevisionPolicyRef;
  readonly bindingCommitAttemptId: CommitAttemptId;
  readonly budget: ResolvedGenerationBudget;
}

export interface CloudflareStaticAdmissionRequestV3 {
  readonly version: 3;
  readonly scopeKey: ScopeKey;
  readonly applicationId: string;
  readonly publicationId: string;
  readonly partitionId: string;
  readonly publicationRevision: PublicationActivationId;
  readonly selectedRow: SelectedAdmissionDataV1;
  readonly originalObservation: PolicyInstant;
}

/** Persisted selected row; scope and plan facts are copied only from the actual DO installation. */
export interface StaticSelectedRowPayloadV1 extends StaticGenerationAdmissionRequestV1 {
  /** Digest of the exact route plan retained by the authenticated STATIC entry. */
  readonly planDigest: ReadDigest;
  readonly scopeKey: ScopeKey;
  readonly applicationId: string;
  readonly publicationId: string;
  readonly partitionId: string;
  readonly publicationRevision: PublicationActivationId;
}

export type StaticGenerationAdmissionResultV1 =
  | {
      readonly kind: "admitted";
      readonly scopeKey: ScopeKey;
      readonly publicationRevision: PublicationActivationId;
      readonly variantId: VariantId;
      readonly operationId: OperationId;
      readonly candidateId: CandidateId;
      readonly attemptId: AttemptId;
      readonly candidateSequence: number;
      readonly acceptedAt: PolicyInstant;
      readonly fixedDeadline: PolicyInstant;
      readonly scopeFence: FenceVersion;
      readonly selectedRow: SealedPayloadRef<"static-selected-row">;
      readonly receipt: AdmissionTransitionReceipt;
    }
  | { readonly kind: "pending" | "unknown" | "unavailable" };

export interface CanonicalIntentBase {
  readonly applicationId: string;
  readonly publicationId: string;
  readonly partitionId: string;
  readonly publicationRevision: PublicationActivationId;
  readonly idempotencyKey: IdempotencyKeyRef;
  readonly selectorManifest: SelectorManifestRef;
  readonly freshness: FreshnessChoice;
  readonly requiredPurge: PurgeRequirement;
}
export type CanonicalIntent =
  | (CanonicalIntentBase & {
      readonly operationKind: "invalidate";
      readonly regenerationTarget: null;
      readonly invalidationBudgets: ResolvedInvalidationBudgets;
      readonly generationBudget: null;
      readonly publicationRetryBudget: null;
    })
  | (CanonicalIntentBase & {
      readonly operationKind: "regenerate";
      readonly regenerationTarget: RegenerationTarget;
      readonly invalidationBudgets: null;
      readonly generationBudget: ResolvedGenerationBudget;
      readonly publicationRetryBudget: ResolvedPublicationRetryBudget;
    });
export type ResolvedGenerationBudget = {
  readonly source: "page" | "project" | "framework";
  readonly durationMs: number;
};
export type ResolvedPublicationRetryBudget = {
  readonly source: "page" | "project" | "framework";
  readonly additionalAttempts: number;
};
export interface ResolvedInvalidationBudgets {
  readonly initialDeadlineMs: number;
  readonly recoveryAttemptMs: number;
  readonly recoveryAdmissionRetentionMs: number;
  readonly latestLookupGraceMs: number;
}

export type CapturedGenerationOverride =
  | { readonly kind: "absent" }
  | { readonly kind: "present"; readonly durationMs: number };

export type CapturedPublicationRetryOverride =
  | { readonly kind: "absent" }
  | { readonly kind: "present"; readonly additionalAttempts: number };

export interface StaticRevisionRouteBudget {
  readonly routeId: string;
  readonly passiveSelectionBytes: Uint8Array;
  readonly freshness: "revoke" | "retain";
  readonly staleRetentionMs: number | null;
  readonly pageOverride: CapturedGenerationOverride;
  readonly resolved: ResolvedGenerationBudget;
  readonly pageRetryOverride: CapturedPublicationRetryOverride;
  readonly resolvedRetry: ResolvedPublicationRetryBudget;
  readonly pageAgeSetting?: PageAgeSetting;
  readonly resolvedAgePolicy?: ResolvedAgeStalePolicy;
}

export interface StaticRevisionPolicyV1 {
  readonly version: 1;
  readonly scopeKey: ScopeKey;
  readonly applicationId: string;
  readonly publicationId: string;
  readonly partitionId: string;
  readonly revision: PublicationActivationId;
  readonly buildIdentity: string;
  readonly renderIdentity: string;
  readonly routeTreeIdentity: string;
  readonly rosterDigest: ReadDigest;
  readonly projectFreshness: "revoke" | "retain";
  readonly projectStaleRetentionMs: number | null;
  readonly invalidationBudgets: ResolvedInvalidationBudgets;
  readonly invalidationFreshness: FreshnessChoice | null;
  readonly projectGenerationOverride: CapturedGenerationOverride;
  readonly projectRetryOverride: CapturedPublicationRetryOverride;
  readonly projectAgeSetting?: PageAgeSetting;
  readonly routes: readonly StaticRevisionRouteBudget[];
}

export interface SelectorManifest {
  readonly selectorSetId: SelectorSetId;
  readonly entries: readonly SelectorEntryRef[];
  readonly count: number;
  readonly canonicalDigest: ReadDigest;
}
export interface FinalizedTagFacts {
  readonly variantId: VariantId;
  readonly pageId: PageId;
  readonly tags: readonly TagId[];
}
export interface LegacyGenerationStart {
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: PublicationActivationId;
  readonly generationId: GenerationId;
  readonly generationOrdinal: GenerationOrdinal;
  readonly passId: PassId;
  readonly attemptId: AttemptId;
  readonly variantId: VariantId;
  readonly variantVersion: RowVersion;
  readonly scopeFenceAtStart: FenceVersion;
  readonly ageStalePolicy: ResolvedAgeStalePolicy;
  readonly oldOutputFreshness: FreshnessChoice;
  readonly pageId: PageId;
  readonly routeId: string;
  readonly routeNodeId: string;
  readonly routeAncestorIds: readonly string[];
  readonly routeTreeIdentity: string;
  readonly buildIdentity: string;
  readonly startedAt: PolicyInstant;
}
export interface SelectedGenerationStart extends LegacyGenerationStart {
  readonly operationId: OperationId;
  readonly fixedDeadline: PolicyInstant;
  readonly selectedRow: SealedPayloadRef<"static-selected-row">;
  readonly regenerationRequestAnchor: SealedPayloadRef<"regeneration-request-anchor">;
}
export type GenerationStart = LegacyGenerationStart | SelectedGenerationStart;
interface ProducerMetadataBase {
  /** Identifies metadata that records the artifact kind and terminal response shape. */
  readonly version: 1;
  readonly bytes: Uint8Array;
  readonly generatedAt: PolicyInstant;
  readonly bodyCompletedAt: PolicyInstant;
  readonly responseStatus: number;
  /** Header tuples in the original native Headers iteration order. */
  readonly responseHeaders: readonly (readonly [string, string])[];
  readonly ageStalePolicy: ResolvedAgeStalePolicy;
  readonly oldOutputFreshness: FreshnessChoice;
  readonly configuredStaleAt: PolicyInstant | null;
  readonly generationId: GenerationId;
  readonly generationOrdinal: GenerationOrdinal;
  readonly passId: PassId;
  readonly attemptId: AttemptId;
  readonly variantId: VariantId;
  readonly variantVersion: RowVersion;
  readonly scopeFenceAtStart: FenceVersion;
  readonly pageId: PageId;
  readonly routeId: string;
  readonly routeNodeId: string;
  readonly routeAncestorIds: readonly string[];
  readonly routeTreeIdentity: string;
  readonly buildIdentity: string;
  readonly publicationRevision: PublicationActivationId;
}
export type ProducerMetadataBytes = ProducerMetadataBase &
  (
    | {
        readonly artifactKind: "resumable-document" | "server-only-document";
        readonly terminalResponse: null;
      }
    | {
        readonly artifactKind: "terminal-response";
        readonly terminalResponse: {
          /** The original native Response status text, including an empty string. */
          readonly statusText: string;
          /** Distinguishes a null body from a present body that can contain zero bytes. */
          readonly body: "null" | "present";
        };
      }
  );
export interface UnsealedProducerCompletion {
  readonly documentBody: Uint8Array;
  readonly navigationBody: Uint8Array | null;
  readonly metadata: ProducerMetadataBytes;
  readonly tags: FinalizedTagFacts;
  readonly artifactKind: "resumable-document" | "server-only-document" | "terminal-response";
}
export interface ProducerAssociation {
  readonly start: GenerationStart;
  readonly documentBody: DocumentBodyRef;
  readonly navigationBody: NavigationBodyRef | null;
  readonly publishedDocument: PublishedDocumentRef;
  readonly publishedNavigation: PublishedNavigationRef | null;
  readonly metadata: ProducerMetadataRef;
  readonly rawTags: RawTagFactsRef;
  readonly artifactKind: UnsealedProducerCompletion["artifactKind"];
  readonly generatedAt: PolicyInstant;
  readonly oldOutputFreshness: FreshnessChoice;
  readonly configuredStaleAt: PolicyInstant | null;
  readonly physicalDeletionEligibleAt: null;
  readonly ageStalePolicy: ResolvedAgeStalePolicy;
}
export interface BoundFinalizedTagSet {
  readonly association: ProducerAssociationRef;
  readonly rawTags: RawTagFactsRef;
  readonly publicationRevision: PublicationActivationId;
  readonly variantId: VariantId;
  readonly pageId: PageId;
  readonly generationId: GenerationId;
  readonly generationOrdinal: GenerationOrdinal;
  readonly passId: PassId;
  readonly attemptId: AttemptId;
  readonly variantVersion: RowVersion;
  readonly scopeFenceAtStart: FenceVersion;
}
export type CompleteArtifactSet =
  | {
      readonly kind: "resumable-document";
      readonly document: PublishedDocumentRef;
      readonly navigation: PublishedNavigationRef;
      readonly metadata: ProducerMetadataRef;
      readonly association: ProducerAssociationRef;
      readonly tags: BoundFinalizedTagSet;
      readonly generatedAt: PolicyInstant;
      readonly oldOutputFreshness: FreshnessChoice;
      readonly configuredStaleAt: PolicyInstant | null;
      readonly physicalDeletionEligibleAt: null;
      readonly ageStalePolicy: ResolvedAgeStalePolicy;
    }
  | {
      readonly kind: "server-only-document";
      readonly document: PublishedDocumentRef;
      readonly navigation: { readonly kind: "not-applicable" };
      readonly metadata: ProducerMetadataRef;
      readonly association: ProducerAssociationRef;
      readonly tags: BoundFinalizedTagSet;
      readonly generatedAt: PolicyInstant;
      readonly oldOutputFreshness: FreshnessChoice;
      readonly configuredStaleAt: PolicyInstant | null;
      readonly physicalDeletionEligibleAt: null;
      readonly ageStalePolicy: ResolvedAgeStalePolicy;
    }
  | {
      readonly kind: "terminal-response";
      readonly responseBody: PublishedDocumentRef;
      readonly metadata: ProducerMetadataRef;
      readonly association: ProducerAssociationRef;
      readonly tags: BoundFinalizedTagSet;
      readonly generatedAt: PolicyInstant;
      readonly oldOutputFreshness: FreshnessChoice;
      readonly configuredStaleAt: PolicyInstant | null;
      readonly physicalDeletionEligibleAt: null;
      readonly ageStalePolicy: ResolvedAgeStalePolicy;
    };

export type PayloadContentMap = {
  "canonical-intent": CanonicalIntent;
  "idempotency-key": Uint8Array;
  "static-selected-row": StaticSelectedRowPayloadV1;
  "static-revision-policy": StaticRevisionPolicyV1;
  "selected-compatibility": SelectedCompatibilityV1;
  "selected-election-proposal": SelectedElectionProposalV1;
  "selector-entry": SemanticSelector;
  "selector-manifest": SelectorManifest;
  "admission-candidate": AdmissionCandidateEnvelope;
  "queue-delivery-envelope": QueueDeliveryEnvelope;
  "admission-plan": AdmissionPreparationPlan;
  "regeneration-request-anchor": RegenerationRequestAnchor;
  "candidate-initialization": CandidateInitializationRecord;
  "wake-envelope": WakeEnvelope;
  "generation-start": GenerationStart;
  "document-body": Uint8Array;
  "navigation-body": Uint8Array;
  "producer-metadata": ProducerMetadataBytes;
  "raw-finalized-tags": FinalizedTagFacts;
  "producer-association": ProducerAssociation;
  "provider-request": ProviderActionRequest;
  "provider-receipt": ProviderReceipt;
  "provider-observation": ProviderObservation;
  "frozen-outcomes": FrozenOutcomeSet;
  "selector-range": SelectorIndexRange;
  "shared-live-activation": SharedLiveActivationEvidence;
  "authority-commit-plan": AuthorityCommitPlan;
};
export type PayloadKind = keyof PayloadContentMap;
export interface SealedPayloadRef<K extends PayloadKind> {
  readonly kind: K;
  readonly objectKey: ProviderObjectKey;
  readonly digest: ReadDigest;
  readonly byteLength: number;
}
export type CanonicalIntentRef = SealedPayloadRef<"canonical-intent">;
export type IdempotencyKeyRef = SealedPayloadRef<"idempotency-key">;
export type StaticSelectedRowRef = SealedPayloadRef<"static-selected-row">;
export type StaticRevisionPolicyRef = SealedPayloadRef<"static-revision-policy">;
export type SelectedCompatibilityRef = SealedPayloadRef<"selected-compatibility">;
export type SelectedElectionProposalRef = SealedPayloadRef<"selected-election-proposal">;
export type SelectorEntryRef = SealedPayloadRef<"selector-entry">;
export type SelectorManifestRef = SealedPayloadRef<"selector-manifest">;
export type CandidateEnvelopeRef = SealedPayloadRef<"admission-candidate">;
export type QueueDeliveryEnvelopeRef = SealedPayloadRef<"queue-delivery-envelope">;
export type AdmissionPreparationPlanRef = SealedPayloadRef<"admission-plan">;
export type RegenerationRequestAnchorRef = SealedPayloadRef<"regeneration-request-anchor">;
export type WakeEnvelopeRef = SealedPayloadRef<"wake-envelope">;
export type GenerationStartRef = SealedPayloadRef<"generation-start">;
export type DocumentBodyRef = SealedPayloadRef<"document-body">;
export type NavigationBodyRef = SealedPayloadRef<"navigation-body">;
export type ProducerMetadataRef = SealedPayloadRef<"producer-metadata">;
export type RawTagFactsRef = SealedPayloadRef<"raw-finalized-tags">;
export type ProducerAssociationRef = SealedPayloadRef<"producer-association">;
export type ProviderRequestRef = SealedPayloadRef<"provider-request">;
export type ProviderReceiptRef = SealedPayloadRef<"provider-receipt">;
export type ProviderObservationRef = SealedPayloadRef<"provider-observation">;
export type FrozenOutcomeSetRef = SealedPayloadRef<"frozen-outcomes">;
export type SelectorRangeRef = SealedPayloadRef<"selector-range">;
export type SharedLiveActivationEvidenceRef = SealedPayloadRef<"shared-live-activation">;
export type AuthorityCommitPlanRef = SealedPayloadRef<"authority-commit-plan">;
export interface PayloadWriteHandoff {
  readonly localBrand: never;
}
export interface PayloadWriteHandoffRecord {
  readonly context: ActualExecutionContext;
  readonly scopeKey: ScopeKey;
  readonly kind: PayloadKind;
  readonly targetDigest: ReadDigest;
  readonly purpose: AuthorityDispatchPurpose;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly deadline: PolicyInstant | null;
  readonly checkedAt: PolicyInstant;
}
export type PayloadWriteGateResult =
  | { readonly kind: "allowed"; readonly handoff: PayloadWriteHandoff }
  | { readonly kind: "expired" };
export type PublishedBodyRef<K extends "document-body" | "navigation-body"> = {
  readonly source: SealedPayloadRef<K>;
  readonly originKey: ProviderObjectKey;
  readonly digest: ReadDigest;
  readonly byteLength: number;
  readonly uploadReceipt: ProviderReceiptRef;
  readonly readbackReceipt: ProviderReceiptRef;
};
export type PublishedDocumentRef = PublishedBodyRef<"document-body">;
export type PublishedNavigationRef = PublishedBodyRef<"navigation-body">;
export type StaticProviderCleanupResource =
  | { readonly kind: "artifact-upload-body-stream" }
  | { readonly kind: "provider-response-body-stream" };

export type PayloadWritePlan = {
  readonly [K in PayloadKind]: {
    readonly kind: K;
    readonly scopeKey: ScopeKey;
    readonly objectKey: ProviderObjectKey;
    readonly content: PayloadContentMap[K];
    readonly expectedDigest: ReadDigest;
    readonly createOnly: true;
    readonly handoff: PayloadWriteHandoff;
  };
}[PayloadKind];
export type PayloadWriteResult = {
  readonly [K in PayloadKind]: {
    readonly kind: K;
    readonly ref: SealedPayloadRef<K>;
    readonly immutableWriteReceipt: ProviderReceipt;
  };
}[PayloadKind];
export type SealedPayloadReadPlan = {
  readonly [K in PayloadKind]: {
    readonly phase: "read-sealed";
    readonly kind: K;
    readonly scopeKey: ScopeKey;
    readonly ref: SealedPayloadRef<K>;
  };
}[PayloadKind];
export interface PendingPayloadInspectionPlan {
  readonly phase: "inspect-pending";
  readonly scopeKey: ScopeKey;
  readonly kind: PayloadKind;
  readonly objectKey: ProviderObjectKey;
  readonly expectedDigest: ReadDigest;
  readonly expectedByteLength: number;
}
export interface AuthorityCommitPlanInspectionPlan {
  readonly phase: "inspect-commit-plan";
  readonly scopeKey: ScopeKey;
  readonly commitAttemptId: CommitAttemptId;
}
export type PayloadReadPlan =
  | SealedPayloadReadPlan
  | PendingPayloadInspectionPlan
  | AuthorityCommitPlanInspectionPlan
  | CandidateInitializationInspectionPlan;
export type AuthorityCommitPlanInspectionResult =
  | {
      readonly kind: "complete";
      readonly ref: AuthorityCommitPlanRef;
      readonly content: AuthorityCommitPlan;
    }
  | { readonly kind: "absent" }
  | { readonly kind: "mismatch" }
  | { readonly kind: "unavailable" };
export type PayloadContentReadResult = {
  readonly [K in PayloadKind]: {
    readonly phase: "read";
    readonly kind: K;
    readonly ref: SealedPayloadRef<K>;
    readonly content: PayloadContentMap[K];
  };
}[PayloadKind];
export type PayloadInspectionResult =
  | {
      readonly phase: "inspection";
      readonly kind: "complete";
      readonly contentKind: PayloadKind;
      readonly ref: SealedPayloadRef<PayloadKind>;
    }
  | { readonly phase: "inspection"; readonly kind: "absent" }
  | {
      readonly phase: "inspection";
      readonly kind: "mismatch";
      readonly actualDigest: ReadDigest | null;
    }
  | { readonly phase: "inspection"; readonly kind: "unavailable" };
export type PayloadReadResult =
  | PayloadContentReadResult
  | PayloadInspectionResult
  | AuthorityCommitPlanInspectionResult
  | CandidateInitializationInspectionResult;

export interface KeyAddress {
  readonly scopeKey: ScopeKey;
  readonly revision: PublicationActivationId;
  readonly keyDigest: KeyIdentity;
  readonly keyBytes: IdempotencyKeyRef;
}
export interface CandidateInitializationRecord {
  readonly identity: CandidateIdentity;
  readonly basis: CandidateIdentityBasis;
  readonly canonicalIntent: CanonicalIntentRef;
  readonly selectorManifest: SelectorManifestRef;
  readonly replacement: ExistingCandidateReplacementCondition | SelectedReservationCondition;
  readonly selectedDecision?: SelectedElectionBinding;
  readonly priorInitializationClosure: InitializationClosureReceipt | null;
  readonly expectedFence: FenceVersion;
  readonly revisionAuthorityVersion: RowVersion;
  readonly request:
    | { readonly kind: "invalidation"; readonly anchor: null }
    | { readonly kind: "regeneration"; readonly anchor: RegenerationRequestAnchor };
}
export type CandidateInitializationRef = SealedPayloadRef<"candidate-initialization">;
export interface InitializationClosureIdentity {
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
}
export interface InitializationWriteRetry {
  readonly localBrand: never;
}
export interface InitializationWriteRetryRecord {
  readonly context: ActualExecutionContext;
  readonly proposal: CandidateInitializationRecord;
  readonly objectKey: ProviderObjectKey;
  readonly exactDigest: ReadDigest;
  readonly exactByteLength: number;
  readonly originalHandoff: PayloadWriteHandoff;
}
export type InitializationWriteRetryRecords = WeakMap<object, InitializationWriteRetryRecord>;
export interface CandidateCreateAttemptIdentity {
  readonly physicalSequence: number;
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
}
export interface CandidateInitializationInspectionPlan {
  readonly phase: "inspect-candidate-initialization";
  readonly scopeKey: ScopeKey;
  readonly basis: CandidateIdentityBasis;
}
export type CandidateInitializationInspectionResult =
  | {
      readonly kind: "complete";
      readonly ref: CandidateInitializationRef;
      readonly content: CandidateInitializationRecord;
    }
  | { readonly kind: "absent" }
  | { readonly kind: "mismatch" }
  | { readonly kind: "unavailable" };
export interface CandidateExpiryEvidence {
  readonly initialization: CandidateInitializationRef;
  readonly requestAnchor: RegenerationRequestAnchorRef;
  readonly operationId: OperationId;
  readonly fixedDeadline: PolicyInstant;
  readonly observedAt: PolicyInstant;
  readonly outcome: "timed-out-before-admission";
}
export interface CandidateInitializationClosureRow {
  readonly initialization: CandidateInitializationRef;
  readonly candidateId: CandidateId;
  readonly key: KeyAddress;
  readonly expiry: CandidateExpiryEvidence;
  readonly disposition: "not-created" | "candidate-expired";
  readonly candidateHistory: CandidateHistoryLink | null;
  readonly terminalCommitAttemptId: CommitAttemptId;
  readonly rowVersion: RowVersion;
}
export interface CloseCandidateInitializationPlan {
  readonly kind: "close-candidate-initialization";
  readonly resolutionSequence: number;
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
  readonly initialization: CandidateInitializationRef;
  readonly expiry: CandidateExpiryEvidence;
  readonly expectedClosureVersion: null;
  readonly createAttemptSequence: number;
  readonly excludedCreatePrefix: readonly CommitExclusionReceipt[];
  readonly createAttempt:
    | {
        readonly kind: "absent";
        readonly commitAttemptId: CommitAttemptId;
        readonly expectedMarkerVersion: null;
      }
    | {
        readonly kind: "prepared";
        readonly commitAttemptId: CommitAttemptId;
        readonly expectedMarkerVersion: RowVersion;
        readonly plan: AuthorityCommitPlanRef;
        readonly exactPlanDigest: ReadDigest;
      }
    | { readonly kind: "excluded"; readonly receipt: CommitExclusionReceipt };
  readonly expectedCurrentCandidate: CandidateHistoryLink | null;
  readonly expectedKeyRowVersion: RowVersion | null;
  readonly expectedFence: FenceVersion;
}
export interface UncreatedInitializationClosureReceipt {
  readonly row: CandidateInitializationClosureRow & {
    readonly disposition: "not-created";
    readonly candidateHistory: null;
  };
  readonly receipt: TransitionReceipt;
}
export interface ExpiredCandidateInitializationClosureReceipt {
  readonly row: CandidateInitializationClosureRow & {
    readonly disposition: "candidate-expired";
    readonly candidateHistory: CandidateHistoryLink;
  };
  readonly receipt: CandidateMutationReceipt;
}
export type InitializationClosureReceipt =
  | UncreatedInitializationClosureReceipt
  | ExpiredCandidateInitializationClosureReceipt;
export type CandidateReplacementCondition =
  | ExistingCandidateReplacementCondition
  | SelectedReservationCondition
  | {
      readonly kind: "expired-initialization";
      readonly priorInitialization: InitializationClosureReceipt;
      readonly base: ExistingCandidateReplacementCondition;
    };
export interface LinkedAdmissionAttemptIdentity {
  readonly candidateId: CandidateId;
  readonly linkedPreparation: AdmissionPreparationPlanRef;
  readonly assignedAdmissionTransitionId: TransitionId;
  readonly assignedAdmissionCommitAttemptId: CommitAttemptId;
  readonly currentAdmissionCommitAttemptId: CommitAttemptId;
  readonly historySequence: number;
  readonly excludedHistory: readonly CommitExclusionReceipt[];
}
export interface LinkedPreparationExpiryFence {
  readonly kind: "admission-marker-absent";
  readonly admission: LinkedAdmissionAttemptIdentity;
  readonly expectedAdmissionMarkerVersion: null;
}
export type LinkedAdmissionExpiryRead =
  | {
      readonly kind: "absent";
      readonly identity: LinkedAdmissionAttemptIdentity;
      readonly planInspection: Extract<
        AuthorityCommitPlanInspectionResult,
        { readonly kind: "absent" }
      >;
    }
  | {
      readonly kind: "plan-only";
      readonly identity: LinkedAdmissionAttemptIdentity;
      readonly plan: Extract<AuthorityCommitPlan, { readonly kind: "admission" }>;
      readonly ref: AuthorityCommitPlanRef;
    }
  | {
      readonly kind: "prepared";
      readonly identity: LinkedAdmissionAttemptIdentity;
      readonly marker: CommitAttemptRow & { readonly status: "prepared" };
      readonly plan: Extract<AuthorityCommitPlan, { readonly kind: "admission" }>;
    }
  | {
      readonly kind: "applied";
      readonly identity: LinkedAdmissionAttemptIdentity;
      readonly receipt: AdmissionTransitionReceipt;
    }
  | {
      readonly kind: "excluded";
      readonly identity: LinkedAdmissionAttemptIdentity;
      readonly receipt: CommitExclusionReceipt;
      readonly plan: Extract<AuthorityCommitPlan, { readonly kind: "admission" }>;
    }
  | { readonly kind: "unknown" | "unavailable" | "mismatch" };

export type ExpireUnacceptedCandidatePlan = AdmissionCandidateTransitionBase & {
  readonly kind: "expire-unaccepted-candidate";
  readonly expectedLastMutation: CandidateMutationLocator;
  readonly expectedClosureVersion: null;
  readonly expiry: CandidateExpiryEvidence;
  readonly preserveAlarmWake: true;
} & (
    | {
        readonly expectedState:
          | "prepared"
          | "carrier-armed"
          | "carrier-unknown"
          | "carrier-confirmed";
        readonly expectedAdmissionPlan: null;
        readonly priorRetirement: null;
        readonly admissionFence: null;
      }
    | {
        readonly expectedState: "excluded";
        readonly expectedAdmissionPlan: AdmissionPreparationPlanRef | null;
        readonly priorRetirement: CandidateMutationReceipt;
        readonly admissionFence: null;
      }
    | {
        readonly expectedState: "admission-plan-ready";
        readonly expectedAdmissionPlan: AdmissionPreparationPlanRef;
        readonly priorRetirement: null;
        readonly admissionFence: LinkedPreparationExpiryFence;
      }
  );
export interface CandidateTerminalReceipt {
  readonly initialization: CandidateInitializationRef;
  readonly closure: ExpiredCandidateInitializationClosureReceipt;
  readonly expiryMutation: CandidateMutationReceipt;
  readonly wakeRetirement: CandidateMutationReceipt | null;
  readonly terminalCandidate: CandidateHistoryLink;
}
export type PreAdmissionExpiryResult =
  | {
      readonly kind: "initialization-closed";
      readonly terminal: UncreatedInitializationClosureReceipt;
    }
  | { readonly kind: "candidate-terminal"; readonly terminal: CandidateTerminalReceipt }
  | { readonly kind: "accepted"; readonly receipt: AdmissionTransitionReceipt }
  | { readonly kind: "pending" | "unknown" | "unavailable" };
export type CandidateResolutionPayloadPlan =
  | {
      readonly [
        K in "regeneration-request-anchor" | "admission-candidate" | "authority-commit-plan"
      ]: {
        readonly initialization: CandidateInitializationRef;
        readonly kind: K;
        readonly targetDigest: ReadDigest;
        readonly content: PayloadContentMap[K];
      };
    }["regeneration-request-anchor" | "admission-candidate" | "authority-commit-plan"]
  | {
      readonly initialization: null;
      readonly kind: "candidate-initialization";
      readonly originalAttempt: InitializationWriteRetry;
      readonly content: CandidateInitializationRecord;
      readonly targetDigest: ReadDigest;
    };

export interface CandidateIdentityBasis {
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: PublicationActivationId;
  readonly key: KeyAddress;
  readonly candidateSequence: number;
}
export interface CandidateIdentity {
  readonly candidateId: CandidateId;
  readonly operationId: OperationId;
  readonly initialAttemptId: AttemptId;
  readonly candidateSequence: number;
  readonly candidateCreateTransitionId: TransitionId;
  readonly candidateCreateCommitAttemptId: CommitAttemptId;
  readonly admissionAttemptSequence: number;
  readonly admissionTransitionId: TransitionId;
  readonly admissionCommitAttemptId: CommitAttemptId;
  readonly candidateEnvelopeId: EnvelopeId;
}
export interface AdmissionAttemptIdentityBasis {
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: PublicationActivationId;
  readonly candidateId: CandidateId;
  readonly candidateSequence: number;
  readonly admissionAttemptSequence: number;
}
export interface AdmissionAttemptIdentity {
  readonly admissionTransitionId: TransitionId;
  readonly admissionCommitAttemptId: CommitAttemptId;
}
export interface AdmissionRetryIdentityBasis {
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: PublicationActivationId;
  readonly candidateId: CandidateId;
  readonly logicalTransitionId: TransitionId;
  readonly expectedCandidateVersion: RowVersion;
  readonly mutationSequence: number;
}
export type CandidateMutationKind =
  | "create-candidate"
  | "arm-carrier"
  | "reset-carrier-after-preparation"
  | "confirm-sqs-carrier"
  | "confirm-delivered-sqs-carrier"
  | "record-unknown-sqs-carrier"
  | "confirm-alarm-carrier"
  | "link-preparation"
  | "retire-candidate"
  | "retire-candidate-wake"
  | "admit-candidate"
  | "expire-candidate";
export interface CandidateMutationIdentityBasis {
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: PublicationActivationId;
  readonly candidateId: CandidateId;
  readonly expectedCandidateVersion: RowVersion;
  readonly mutationSequence: number;
}
export interface CandidateMutationIdentity {
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
  readonly mutationSequence: number;
}
export interface CandidateMutationLocator {
  readonly mutationKind: CandidateMutationKind;
  readonly mutationSequence: number;
  readonly priorCandidateVersion: RowVersion | null;
  readonly candidateRowVersion: RowVersion;
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
}

export type CandidateCarrierRequestBudget =
  | { readonly kind: "invalidation"; readonly requestAnchor: null; readonly fixedDeadline: null }
  | {
      readonly kind: "regeneration";
      readonly requestAnchor: RegenerationRequestAnchorRef;
      readonly fixedDeadline: PolicyInstant;
    };
export type CandidateCarrierRequestBudgetInput =
  | {
      readonly kind: "invalidation";
      readonly candidate: AdmissionCandidateRow;
      readonly candidateEnvelope: Extract<
        PayloadContentReadResult,
        { readonly phase: "read"; readonly kind: "admission-candidate" }
      >;
      readonly canonicalIntent: Extract<
        PayloadContentReadResult,
        { readonly phase: "read"; readonly kind: "canonical-intent" }
      >;
      readonly requestAnchor: null;
    }
  | {
      readonly kind: "regeneration";
      readonly candidate: AdmissionCandidateRow;
      readonly candidateEnvelope: Extract<
        PayloadContentReadResult,
        { readonly phase: "read"; readonly kind: "admission-candidate" }
      >;
      readonly canonicalIntent: Extract<
        PayloadContentReadResult,
        { readonly phase: "read"; readonly kind: "canonical-intent" }
      >;
      readonly requestAnchor: Extract<
        PayloadContentReadResult,
        { readonly phase: "read"; readonly kind: "regeneration-request-anchor" }
      >;
    };
export type CandidateCarrierRequestBudgetResult =
  | { readonly kind: "bound"; readonly budget: CandidateCarrierRequestBudget }
  | {
      readonly kind: "mismatch";
      readonly reason: "candidate" | "envelope" | "intent" | "request-anchor" | "deadline";
    };
export interface CandidateCarrierPreparationCondition {
  readonly selectedPending?: SelectedPendingCondition;
  readonly initialization: CandidateInitializationRef;
  readonly expectedInitializationClosureVersion: null;
  readonly candidateId: CandidateId;
  readonly candidateSequence: number;
  readonly candidateEnvelope: CandidateEnvelopeRef;
  readonly expectedCandidateVersion: RowVersion;
  readonly expectedLastMutation: CandidateMutationLocator;
  readonly carrierSequence: number;
  readonly requestBudget: CandidateCarrierRequestBudget;
}
export interface CandidateCarrierStepDraft {
  readonly candidate: CandidateCarrierPreparationCondition;
  readonly stepId: ExternalStepId;
  readonly address: ExternalStepAddress;
  readonly deliveryEnvelope: QueueDeliveryEnvelope;
  readonly expectedFence: FenceVersion;
  readonly requestBudget: CandidateCarrierRequestBudget;
}
export interface ExternalStepPreparationIdentityBasis {
  readonly scopeKey: ScopeKey;
  readonly stepId: ExternalStepId;
}
export interface ExternalStepPreparationIdentity {
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
}
export interface ExternalStepPreparationLocator {
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
  readonly plan: AuthorityCommitPlanRef;
  readonly exactPlanDigest: ReadDigest;
  readonly preparationRowVersion: RowVersion;
  readonly candidateCondition: CandidateCarrierPreparationCondition | null;
}

export interface AdmissionCandidateEnvelope {
  readonly selectedDecision?: SelectedElectionBinding;
  readonly initialization: CandidateInitializationRef;
  readonly candidateId: CandidateId;
  readonly operationId: OperationId;
  readonly initialAttemptId: AttemptId;
  readonly candidateSequence: number;
  readonly candidateCreateTransitionId: TransitionId;
  readonly candidateCreateCommitAttemptId: CommitAttemptId;
  readonly admissionAttemptSequence: number;
  readonly admissionTransitionId: TransitionId;
  readonly admissionCommitAttemptId: CommitAttemptId;
  readonly key: KeyAddress;
  readonly canonicalIntent: CanonicalIntentRef;
  readonly selectorManifest: SelectorManifestRef;
  readonly candidateEnvelopeId: EnvelopeId;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly acceptedClock: null;
  readonly acceptedDeadline: null;
}
export interface QueueDeliveryEnvelope {
  readonly deliveryEnvelopeId: EnvelopeId;
  readonly stepId: ExternalStepId;
  readonly carrierSequence: number;
  readonly job:
    | { readonly kind: "candidate"; readonly candidate: CandidateEnvelopeRef }
    | { readonly kind: "accepted-wake"; readonly wake: WakeEnvelopeRef };
}
export interface VercelStaticResources {
  readonly provider: "vercel";
  readonly projectId: string;
  readonly environment: "production";
  readonly deploymentId: string;
  readonly authorityDatabaseId: string;
  readonly authorityDatabaseHost: string;
  readonly blobStoreId: string;
  readonly workflowNamespace: string;
  readonly workflowDefinitionId: string;
  readonly workflowRegion: "iad1";
  readonly workflowVersion: "4.8.8";
  readonly worldVersion: "4.7.4";
  readonly queueVersion: "0.3.1";
}
export interface VercelWorkflowProfileObservation {
  readonly resources: VercelStaticResources;
  readonly profileVersion: RowVersion;
  readonly messageRetentionMs: 86400000;
  readonly maximumSleepHopMs: 82800000;
  readonly delivery: "at-least-once";
}
export interface VercelDeliveryFacts {
  readonly provider: "vercel";
  readonly scopeKey: ScopeKey;
  readonly deploymentId: string;
  readonly workflowDefinitionId: string;
  readonly workflowRunId: string;
  readonly workflowStepId: string | null;
  readonly queueName: string;
  readonly messageId: string;
  readonly deliveryCount: number;
  readonly requestId: string | null;
  readonly envelopeId: EnvelopeId;
  readonly envelope: QueueDeliveryEnvelopeRef;
  readonly queueStepId: ExternalStepId;
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly candidateId: CandidateId | null;
  readonly candidateSequence: number | null;
  readonly carrierSequence: number;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly fixedDeadline: PolicyInstant | null;
}
export interface VercelWorkflowSeed {
  readonly envelope: QueueDeliveryEnvelopeRef;
}
export type VercelWorkflowStepDecision =
  | {
      readonly kind: "terminal";
      readonly operationId: OperationId;
      readonly attemptId: AttemptId;
      readonly envelopeId: EnvelopeId;
      readonly terminalPlan: AuthorityCommitPlanRef;
      readonly terminalCommitAttemptId: CommitAttemptId;
      readonly fixedDeadline: PolicyInstant;
    }
  | {
      readonly kind: "continue";
      readonly operationId: OperationId;
      readonly attemptId: AttemptId;
      readonly envelopeId: EnvelopeId;
      readonly nextDelivery: QueueDeliveryEnvelopeRef;
      readonly wake: WakeEnvelopeRef;
      readonly membershipVersion: RowVersion;
      readonly dueAt: EpochMs;
      readonly fixedDeadline: PolicyInstant;
    }
  | {
      readonly kind: "retry";
      readonly operationId: OperationId | null;
      readonly attemptId: AttemptId | null;
      readonly envelopeId: EnvelopeId;
      readonly reason: "unknown" | "unavailable" | "conflict";
    };
export interface WakeEnvelope {
  readonly envelopeId: EnvelopeId;
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly attemptKind: AttemptKind;
  readonly acceptedClockBinding: AcceptedClockBindingRef;
  readonly dueAt: EpochMs;
  readonly continuationSequence: number;
  readonly candidate: CandidateEnvelopeRef | null;
  readonly work: ProviderRequestRef | null;
}
export interface AdmissionPreparationPlan {
  readonly candidateId: CandidateId;
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
  readonly publicationRevision: PublicationActivationId;
  readonly revisionAuthorityVersion: RowVersion;
  readonly handoffEvidence: ProviderHandoffEvidence | null;
  readonly atomicWake: WakeMembership | null;
  readonly expectedCandidateVersion: RowVersion;
  readonly expectedFence: FenceVersion;
  readonly expectedKeyEpoch: KeyEpoch | null;
  readonly expectedKeyRowVersion: RowVersion | null;
  readonly replacementOf: OperationId | null;
  readonly replacementLookupUntil: PolicyInstant | null;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly fixedDeadline: PolicyInstant | null;
}
export interface LegacyRegenerationRequestAnchor {
  readonly operationId: OperationId;
  readonly acceptedRequestAt: PolicyInstant;
  readonly resolvedBudget: ResolvedGenerationBudget;
  readonly publicationRetryBudget: ResolvedPublicationRetryBudget;
  readonly fixedDeadline: PolicyInstant;
}
export interface SelectedRegenerationRequestAnchor extends LegacyRegenerationRequestAnchor {
  readonly version: 2;
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: PublicationActivationId;
  readonly candidateId: CandidateId;
  readonly attemptId: AttemptId;
  readonly expectedFence: FenceVersion;
  readonly selectedRow: StaticSelectedRowRef;
}
export type RegenerationRequestAnchor =
  | LegacyRegenerationRequestAnchor
  | SelectedRegenerationRequestAnchor;
export interface AcceptedClockBinding {
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly acceptedAt: PolicyInstant;
  readonly fixedDeadline: PolicyInstant;
  readonly initialRetentionEndsAt: PolicyInstant;
  readonly recoveryAdmissionEndsAt: PolicyInstant;
  readonly latestLookupGraceMs: number;
  readonly resolvedBudgetMs: number;
  readonly invalidationBudgets: ResolvedInvalidationBudgets;
  readonly source: "initial-admission" | "recovery-admission";
}
export type AcceptedClockBindingRef = {
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly acceptedAt: PolicyInstant;
  readonly fixedDeadline: PolicyInstant;
  readonly durableRowVersion: RowVersion;
};

export interface FrozenOutcome {
  readonly phase: AttemptKind;
  readonly attemptId: AttemptId;
  readonly settledAt: PolicyInstant;
  readonly state: "confirmed-success" | "confirmed-failure" | "unknown" | "timed-out";
  readonly exactSteps: readonly ExternalStepId[];
}
export interface FrozenOutcomeSet {
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly outcome: FrozenOutcome;
  readonly rows: readonly ExternalStepOutcome[];
}
export interface LatestOutcomeRow {
  readonly source: AttemptKind;
  readonly attemptId: AttemptId;
  readonly result: FrozenOutcomeSetRef;
  readonly settledAt: PolicyInstant;
  readonly rowVersion: RowVersion;
}
export interface ExternalStepOutcome {
  readonly stepId: ExternalStepId;
  readonly state: "confirmed-success" | "confirmed-failure" | "unknown" | "timed-out";
  readonly exactReceipt: ProviderReceiptRef | null;
  readonly exactObservation: ProviderObservationRef | null;
}
export type ProviderActionRequest =
  | {
      readonly kind: "render";
      readonly generationStart: GenerationStartRef;
      readonly requestDigest: ReadDigest;
    }
  | {
      readonly kind: "queue-send";
      readonly stepId: ExternalStepId;
      readonly delivery: QueueDeliveryEnvelopeRef;
      readonly carrierSequence: number;
      readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
      readonly fixedDeadline: PolicyInstant | null;
      readonly requiredDurableUntil: PolicyInstant | null;
    }
  | {
      readonly kind: "workflow-start";
      readonly stepId: ExternalStepId;
      readonly envelope: QueueDeliveryEnvelopeRef;
      readonly deploymentId: string;
      readonly workflowDefinitionId: string;
      readonly carrierSequence: number;
      readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
      readonly fixedDeadline: PolicyInstant | null;
    }
  | {
      readonly kind: "artifact-upload";
      readonly artifact: DocumentBodyRef | NavigationBodyRef | ProducerMetadataRef;
    }
  | {
      readonly kind: "cdn-purge-aws";
      readonly exactTargets: readonly string[];
      readonly callerReference: string;
      readonly batchDigest: ReadDigest;
    }
  | {
      readonly kind: "cdn-purge-cloudflare";
      readonly exactTargets: readonly string[];
      readonly stepId: ExternalStepId;
      readonly batchDigest: ReadDigest;
    }
  | {
      readonly kind: "cdn-purge-vercel";
      readonly exactTargets: readonly string[];
      readonly stepId: ExternalStepId;
      readonly batchDigest: ReadDigest;
    }
  | {
      readonly kind: "publish-generation";
      readonly generationId: GenerationId;
      readonly artifactSet: CompleteArtifactSet;
    };
export type VercelNativeMessageOutcome =
  | { readonly kind: "unobserved" }
  | { readonly kind: "returned"; readonly messageId: string }
  | { readonly kind: "native-null-message-id" }
  | { readonly kind: "duplicate-original-id-unavailable" };
export interface VercelWorkflowDispatchReceiptFields {
  readonly deploymentId: string;
  readonly workflowDefinitionId: string;
  readonly workflowRunId: string;
  readonly workflowStepId: string | null;
  readonly envelope: QueueDeliveryEnvelopeRef;
  readonly envelopeId: EnvelopeId;
  readonly queueStepId: ExternalStepId;
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly candidateId: CandidateId | null;
  readonly candidateSequence: number | null;
  readonly carrierSequence: number;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly fixedDeadline: PolicyInstant | null;
  readonly profileVersion: RowVersion;
  readonly nativeMessageId: string | null;
  readonly nativeMessageOutcome: VercelNativeMessageOutcome;
}
export interface VercelWorkflowStartReceiptFields extends Omit<
  VercelWorkflowDispatchReceiptFields,
  "workflowStepId" | "nativeMessageId" | "nativeMessageOutcome"
> {
  readonly nativeMessageId: null;
  readonly nativeMessageOutcome: { readonly kind: "unobserved" };
}
export interface VercelWorkflowSuccessorReceiptFields extends VercelWorkflowDispatchReceiptFields {}
export interface VercelWorkflowDeliveryReceiptFields {
  readonly facts: VercelDeliveryFacts;
  readonly profileVersion: RowVersion;
}
export type ProviderReceipt =
  | {
      readonly kind: "sqs-send-confirmed";
      readonly queueUrl: string;
      readonly messageId: string;
      readonly envelopeId: EnvelopeId;
      readonly queueStepId: ExternalStepId;
    }
  | {
      readonly kind: "sqs-receive-confirmed";
      readonly queueUrl: string;
      readonly messageId: string;
      readonly envelopeId: EnvelopeId;
      readonly queueStepId: ExternalStepId;
    }
  | {
      readonly kind: "s3-put-confirmed";
      readonly bucket: string;
      readonly objectKey: ProviderObjectKey;
      readonly etag: string;
      readonly digest: ReadDigest;
    }
  | {
      readonly kind: "s3-read-verified";
      readonly bucket: string;
      readonly objectKey: ProviderObjectKey;
      readonly digest: ReadDigest;
      readonly byteLength: number;
    }
  | {
      readonly kind: "r2-put-confirmed";
      readonly bucket: string;
      readonly objectKey: ProviderObjectKey;
      readonly etag: string;
      readonly version: string;
      readonly byteLength: number;
      readonly digest: ReadDigest;
    }
  | {
      readonly kind: "r2-read-verified";
      readonly bucket: string;
      readonly objectKey: ProviderObjectKey;
      readonly byteLength: number;
      readonly digest: ReadDigest;
    }
  | {
      readonly kind: "blob-put-confirmed";
      readonly storeId: string;
      readonly pathname: string;
      readonly digest: ReadDigest;
      readonly byteLength: number;
      readonly url: string;
      readonly etag: string;
    }
  | {
      readonly kind: "blob-read-verified";
      readonly storeId: string;
      readonly pathname: string;
      readonly digest: ReadDigest;
      readonly byteLength: number;
    }
  | {
      readonly kind: "cdn-invalidation-accepted";
      readonly distributionId: string;
      readonly callerReference: string;
      readonly batchDigest: ReadDigest;
    }
  | {
      readonly kind: "cdn-invalidation-completed";
      readonly distributionId: string;
      readonly callerReference: string;
      readonly completedAt: PolicyInstant;
    }
  | {
      readonly kind: "cloudflare-purge-confirmed";
      readonly accountId: string;
      readonly stepId: ExternalStepId;
      readonly batchDigest: ReadDigest;
    }
  | {
      readonly kind: "vercel-purge-accepted";
      readonly deploymentId: string;
      readonly stepId: ExternalStepId;
      readonly batchDigest: ReadDigest;
    }
  | {
      readonly kind: "workflow-start-confirmed";
      readonly workflow: VercelWorkflowStartReceiptFields;
    }
  | {
      readonly kind: "workflow-delivery-confirmed";
      readonly workflow: VercelWorkflowDeliveryReceiptFields;
    }
  | {
      readonly kind: "workflow-successor-confirmed";
      readonly workflow: VercelWorkflowSuccessorReceiptFields;
    }
  | {
      readonly kind: "adapter-publication-confirmed";
      readonly generationId: GenerationId;
      readonly publishedAt: PolicyInstant;
    }
  | {
      readonly kind: "provider-failure";
      readonly code: string;
      readonly observedAt: PolicyInstant;
    };
export type ProviderObservation =
  | {
      readonly kind: "call-entered";
      readonly stepId: ExternalStepId;
      readonly observedAt: PolicyInstant;
    }
  | {
      readonly kind: "response-received";
      readonly stepId: ExternalStepId;
      readonly observedAt: PolicyInstant;
      readonly receipt: ProviderReceiptRef;
    }
  | {
      readonly kind: "owner-lost-after-arm";
      readonly stepId: ExternalStepId;
      readonly observedAt: PolicyInstant;
    }
  | {
      readonly kind: "unknown-effect";
      readonly stepId: ExternalStepId;
      readonly observedAt: PolicyInstant;
    }
  | {
      readonly kind: "deadline-expired-before-handoff";
      readonly stepId: ExternalStepId;
      readonly observedAt: PolicyInstant;
      readonly deadline: PolicyInstant;
      readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
    };
export interface SharedLiveActivationEvidence {
  readonly scopeKey: ScopeKey;
  readonly activatedIdentity: PublicationActivationId;
  readonly previousActivation: PublicationActivationId | null;
  readonly sharedAuthorityVersion: RowVersion;
  readonly sourceEvidenceDigest: ReadDigest;
  readonly cloudflareVersionId?: string;
  readonly cloudflareVersionIds?: readonly string[];
}

export interface ScopeFenceRow {
  readonly scopeKey: ScopeKey;
  readonly fence: FenceVersion;
  readonly rowVersion: RowVersion;
}
export interface PublicationRevisionRow {
  readonly scopeKey: ScopeKey;
  readonly currentRevision: PublicationActivationId;
  readonly authorityVersion: RowVersion;
  readonly activationEvidence: SharedLiveActivationEvidenceRef;
  readonly staticPolicy?: StaticRevisionPolicyBinding;
  readonly rowVersion: RowVersion;
}
export interface StaticRevisionPolicyBinding {
  readonly version: 1;
  readonly policy: StaticRevisionPolicyRef;
  readonly commitAttemptId: CommitAttemptId;
}
export interface SupersededRevisionRow {
  readonly scopeKey: ScopeKey;
  readonly revision: PublicationActivationId;
  readonly supersededBy: PublicationActivationId;
  readonly authorityVersion: RowVersion;
  readonly activationEvidence: SharedLiveActivationEvidenceRef;
  readonly staticPolicy?: StaticRevisionPolicyBinding;
  readonly rowVersion: RowVersion;
}
export interface AuthenticatedPublicationRevision {
  readonly localBrand: never;
}
export interface AuthenticatedPublicationRevisionRecord {
  readonly context: ActualExecutionContext;
  readonly configuration: StaticProviderConfiguration;
  readonly current: PublicationRevisionRow;
  readonly originEntry: object;
}
export type PublicationActivationCheck =
  | { readonly kind: "active"; readonly revision: AuthenticatedPublicationRevision }
  | { readonly kind: "not-live-yet"; readonly targetActivation: PublicationActivationId }
  | {
      readonly kind: "known-superseded";
      readonly targetActivation: PublicationActivationId;
      readonly currentActivation: PublicationActivationId;
    }
  | {
      readonly kind: "revision-mismatch";
      readonly targetActivation: PublicationActivationId;
      readonly currentActivation: PublicationActivationId;
    }
  | { readonly kind: "unavailable" };
export interface KeyAssociationRow {
  readonly key: KeyAddress;
  readonly keyEpoch: KeyEpoch;
  readonly canonicalIntentDigest: ReadDigest;
  readonly operationId: OperationId;
  readonly phase: OperationPhase;
  readonly acceptedClockBinding: AcceptedClockBindingRef | null;
  readonly initialSettlement: FrozenOutcomeSetRef | null;
  readonly latestOutcome: LatestOutcomeRow | null;
  readonly lookupUntil: PolicyInstant | null;
  readonly rowVersion: RowVersion;
}
export interface OperationRow {
  readonly scopeKey: ScopeKey;
  readonly operationId: OperationId;
  readonly key: KeyAddress;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly canonicalIntent: CanonicalIntentRef;
  readonly selectorManifest: SelectorManifestRef;
  readonly operationKind: OperationKind;
  readonly freshness: FreshnessChoice;
  readonly requiredPurge: PurgeRequirement;
  readonly invalidationPurgePlan: AuthorityCommitPlanRef | null;
  readonly acceptedClockBinding: AcceptedClockBindingRef;
  readonly phase: OperationPhase;
  readonly initialAttemptId: AttemptId;
  readonly activeRecoveryAttempt: AttemptId | null;
  readonly nextRecoverySequence: number;
  readonly initialSettlement: FrozenOutcomeSetRef | null;
  readonly latestOutcome: LatestOutcomeRow | null;
  readonly rowVersion: RowVersion;
}
export interface AttemptRow {
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly kind: AttemptKind;
  readonly clock: AcceptedClockBindingRef;
  readonly phase: OperationPhase;
  readonly ownerEpoch: RowVersion;
  readonly progressVersion: ProgressVersion;
  readonly rowVersion: RowVersion;
}
export interface RegenerationRetryStateRow {
  readonly scopeKey: ScopeKey;
  readonly operationId: OperationId;
  readonly configuredAdditionalAttempts: number;
  readonly remainingAdditionalAttempts: number;
  readonly nextAttemptIndex: number;
  readonly nextRetryAt: EpochMs | null;
  readonly originalDeadline: PolicyInstant;
  readonly reusableOutput: ProducerAssociationRef | null;
  readonly rowVersion: RowVersion;
}
export interface EffectiveIntentRow {
  readonly operationId: OperationId;
  readonly operationKind: OperationKind;
  readonly freshness: FreshnessChoice;
  readonly requiredPurge: PurgeRequirement;
  readonly manifest: SelectorManifestRef;
  readonly acceptedAt: PolicyInstant;
  readonly effectiveAt: PolicyInstant;
  readonly cutoffFence: FenceVersion;
  readonly indexState: "pending" | "active";
  readonly rowVersion: RowVersion;
}
export interface SelectorIndexRow {
  readonly sequence: number;
  readonly selectorKind: SemanticSelector["kind"];
  readonly selectorDigest: ReadDigest;
  readonly selectorEntry: SelectorEntryRef;
  readonly operationId: OperationId;
  readonly operationKind: OperationKind;
  readonly freshness: FreshnessChoice;
  readonly requiredPurge: PurgeRequirement;
  readonly selectorSetId: SelectorSetId;
  readonly manifest: SelectorManifestRef;
  readonly acceptedAt: PolicyInstant;
  readonly effectiveAt: PolicyInstant;
  readonly cutoffFence: FenceVersion;
  readonly rowVersion: RowVersion;
}
export interface SelectorMaterializationProgressRow {
  readonly operationId: OperationId;
  readonly selectorSetId: SelectorSetId;
  readonly manifestDigest: ReadDigest;
  readonly nextSequence: number;
  readonly nextCursor: ReadCursor;
  readonly coveredCount: number;
  readonly coverageDigest: ReadDigest;
  readonly progressVersion: ProgressVersion;
  readonly fence: FenceVersion;
  readonly rowVersion: RowVersion;
}
export interface AppliedSelectorRangeAssociationRow {
  readonly scopeKey: ScopeKey;
  readonly operationId: OperationId;
  readonly selectorSetId: SelectorSetId;
  readonly manifestDigest: ReadDigest;
  readonly fromSequence: number;
  readonly throughSequenceExclusive: number;
  readonly commitAttemptId: CommitAttemptId;
  readonly transitionId: TransitionId;
  readonly planRef: AuthorityCommitPlanRef;
  readonly exactPlanDigest: ReadDigest;
  readonly rangeRef: SelectorRangeRef;
  readonly rangeDigest: ReadDigest;
}
export interface VariantGenerationRow {
  readonly scopeKey: ScopeKey;
  readonly variantId: VariantId;
  readonly pageId: PageId;
  readonly currentGenerationId: GenerationId;
  readonly currentGenerationOrdinal: GenerationOrdinal;
  readonly currentPassId: PassId;
  readonly currentAttemptId: AttemptId;
  readonly currentGenerationStart: GenerationStartRef;
  readonly scopeFenceAtStart: FenceVersion;
  readonly rowVersion: RowVersion;
}
export interface VariantPointerRow {
  readonly scopeKey: ScopeKey;
  readonly variantId: VariantId;
  readonly pageId: PageId;
  readonly generationId: GenerationId;
  readonly generationStart: GenerationStartRef;
  readonly generationOrdinal: GenerationOrdinal;
  readonly variantVersion: RowVersion;
  readonly finalizedTags: BoundFinalizedTagSet;
  readonly artifacts: CompleteArtifactSet;
  readonly rowVersion: RowVersion;
}
export interface ExternalStepAddress {
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly phase: AttemptKind;
  readonly action: "queue-send" | "render" | "artifact-upload" | "cdn-purge" | "publication";
  readonly slot: ExternalSlotId;
}
export interface ExternalStepRow {
  readonly stepId: ExternalStepId;
  readonly address: ExternalStepAddress;
  readonly exactRequest: ProviderRequestRef;
  readonly exactTargetDigest: ReadDigest;
  readonly fixedDeadline: PolicyInstant | null;
  readonly state: "prepared" | "armed" | "handoff-observed" | "unknown" | "observed" | "excluded";
  readonly preparation: ExternalStepPreparationLocator;
  readonly preparedAt: PolicyInstant;
  readonly armedAt: PolicyInstant | null;
  readonly handoffObservedAt: PolicyInstant | null;
  readonly receipt: ProviderReceiptRef | null;
  readonly observation: ProviderObservationRef | null;
  readonly rowVersion: RowVersion;
}
export interface CommitAttemptRow {
  readonly scopeKey: ScopeKey;
  readonly commitAttemptId: CommitAttemptId;
  readonly transitionId: TransitionId;
  readonly plan: AuthorityCommitPlanRef;
  readonly exactPlanDigest: ReadDigest;
  readonly expectedConditionsDigest: ReadDigest;
  readonly expectedFence: FenceVersion | null;
  readonly status: "prepared" | "applied" | "excluded";
  readonly positiveReceipt: AppliedCommitReceipt | null;
  readonly negativeReceipt: CommitExclusionReceipt | null;
  readonly rowVersion: RowVersion;
}
export type CommitExclusionReason = "conditional-resolution";
export interface CommitExclusionReceipt {
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
  readonly plan: AuthorityCommitPlanRef;
  readonly exactPlanDigest: ReadDigest;
  readonly status: "excluded";
  readonly reason: CommitExclusionReason;
  readonly resultingFence: FenceVersion;
  readonly rowVersion: RowVersion;
  readonly operationId: OperationId | null;
  readonly resultingKeyEpoch: KeyEpoch | null;
}
export interface SelectorIndexRange {
  readonly operationId: OperationId;
  readonly selectorSetId: SelectorSetId;
  readonly fromSequence: number;
  readonly throughSequenceExclusive: number;
  readonly rows: readonly SelectorIndexRow[];
  readonly rangeDigest: ReadDigest;
}
export interface MaterializeSelectorPlan {
  readonly transitionId: TransitionId;
  readonly operationId: OperationId;
  readonly selectorSet: SelectorManifestRef;
  readonly manifestDigest: ReadDigest;
  readonly fromSequence: number;
  readonly throughSequenceExclusive: number;
  readonly sourceCursor: ReadCursor;
  readonly nextCursor: ReadCursor;
  readonly range: SelectorRangeRef;
  readonly rangeDigest: ReadDigest;
  readonly expectedProgress: ProgressVersion;
  readonly expectedProgressRowVersion: RowVersion;
  readonly expectedCoverageDigest: ReadDigest;
  readonly nextProgress: ProgressVersion;
  readonly nextCoverageDigest: ReadDigest;
  readonly expectedFence: FenceVersion;
  readonly physicalAttemptSequence: number;
  readonly supersedesCommitAttemptId: CommitAttemptId | null;
  readonly supersededExclusion: CommitExclusionReceipt | null;
  readonly commitAttemptId: CommitAttemptId;
}
export interface MaterializationReceipt {
  readonly operationId: OperationId;
  readonly selectorSetId: SelectorSetId;
  readonly manifestDigest: ReadDigest;
  readonly fromSequence: number;
  readonly throughSequenceExclusive: number;
  readonly sourceCursor: ReadCursor;
  readonly nextCursor: ReadCursor;
  readonly rangeDigest: ReadDigest;
  readonly coverageDigest: ReadDigest;
  readonly progressVersion: ProgressVersion;
  readonly fence: FenceVersion;
  readonly rowVersion: RowVersion;
}
export interface SelectorIndexVerificationReceipt {
  readonly localBrand: never;
  readonly verificationId: VerificationId;
  readonly operationId: OperationId;
  readonly selectorSetId: SelectorSetId;
  readonly manifestDigest: ReadDigest;
  readonly expectedCount: number;
  readonly observedCount: number;
  readonly nextSequence: number;
  readonly coverageDigest: ReadDigest;
  readonly indexDigest: ReadDigest;
  readonly progressVersion: ProgressVersion;
  readonly fence: FenceVersion;
  readonly rowVersion: RowVersion;
}
export interface SelectorIndexVerificationRecord {
  readonly context: ActualExecutionContext;
  readonly operationId: OperationId;
  readonly selectorSetId: SelectorSetId;
  readonly manifestDigest: ReadDigest;
  readonly coveredPagesDigest: ReadDigest;
  readonly progressVersion: ProgressVersion;
  readonly fence: FenceVersion;
  readonly rowVersion: RowVersion;
}
export interface SelectorVerificationCondition {
  readonly verificationId: VerificationId;
  readonly operationId: OperationId;
  readonly selectorSetId: SelectorSetId;
  readonly manifestDigest: ReadDigest;
  readonly expectedCount: number;
  readonly observedCount: number;
  readonly nextSequence: number;
  readonly coverageDigest: ReadDigest;
  readonly indexDigest: ReadDigest;
  readonly progressVersion: ProgressVersion;
  readonly fence: FenceVersion;
  readonly rowVersion: RowVersion;
}
export interface ActivateSelectorPlan {
  readonly kind: "activate-selector";
  readonly transitionId: TransitionId;
  readonly operationId: OperationId;
  readonly selectorSet: SelectorManifestRef;
  readonly verification: SelectorVerificationCondition;
  readonly expectedProgress: ProgressVersion;
  readonly expectedFence: FenceVersion;
  readonly commitAttemptId: CommitAttemptId;
}
export interface VerifySelectorIndexPlan {
  readonly operationId: OperationId;
  readonly selectorSetId: SelectorSetId;
  readonly manifest: SelectorManifestRef;
  readonly expectedCount: number;
  readonly expectedManifestDigest: ReadDigest;
  readonly expectedProgress: ProgressVersion;
  readonly expectedFence: FenceVersion;
}
export type SelectorVerifyResult =
  | { readonly kind: "verified"; readonly receipt: SelectorIndexVerificationReceipt }
  | {
      readonly kind: "incomplete";
      readonly nextSequence: number;
      readonly progressVersion: ProgressVersion;
    }
  | { readonly kind: "mismatch"; readonly reason: "digest" | "count" | "missing-or-extra-row" }
  | { readonly kind: "conflict" }
  | { readonly kind: "unavailable" };
export interface ArtifactSetSealPlan {
  readonly start: GenerationStart;
  readonly startRef: GenerationStartRef;
  readonly rawTags: RawTagFactsRef;
  readonly body: DocumentBodyRef;
  readonly navigation: NavigationBodyRef | null;
  readonly publishedDocument: PublishedDocumentRef;
  readonly publishedNavigation: PublishedNavigationRef | null;
  readonly metadata: ProducerMetadataRef;
  readonly artifactKind: UnsealedProducerCompletion["artifactKind"];
  readonly ageStalePolicy: ResolvedAgeStalePolicy;
  readonly currentGeneration: GenerationOrdinal;
  readonly sealedAt: PolicyInstant;
}
export interface ArtifactSetSealResult {
  readonly association: ProducerAssociationRef;
  readonly finalizedTags: BoundFinalizedTagSet;
  readonly artifactSet: CompleteArtifactSet;
  readonly verifiedStart: GenerationStart;
}
export type ArtifactSetSealInspection =
  | { readonly kind: "complete"; readonly result: ArtifactSetSealResult }
  | {
      readonly kind: "incomplete";
      readonly missing: readonly ("body" | "metadata" | "tags" | "navigation")[];
    }
  | { readonly kind: "mismatch"; readonly fields: readonly string[] }
  | { readonly kind: "unavailable" };
export interface ProviderActionInput {
  readonly stepId: ExternalStepId;
  readonly exactRequest: ProviderRequestRef;
  readonly exactTargetDigest: ReadDigest;
  readonly deadline: PolicyInstant | null;
  readonly handoffCheck: FreshHandoffObservation;
}
export interface FreshHandoffObservation {
  readonly localBrand: never;
}
export interface FreshHandoffObservationRecord {
  readonly execution: ActualExecutionContext;
  readonly stepId: ExternalStepId;
  readonly exactTargetDigest: ReadDigest;
  readonly expectedStepVersion: RowVersion;
  readonly expectedFence: FenceVersion;
  readonly checkedAt: PolicyInstant;
  readonly deadline: PolicyInstant | null;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly remainingMs: number | null;
}
export type HandoffGateResult =
  | { readonly kind: "allowed"; readonly check: FreshHandoffObservation }
  | {
      readonly kind: "expired";
      readonly checkedAt: PolicyInstant;
      readonly deadline: PolicyInstant;
    };
export interface ProviderHandoffProof {
  readonly localBrand: never;
}
export interface ProviderHandoffProofRecord {
  readonly execution: ActualExecutionContext;
  readonly scopeKey: ScopeKey;
  readonly provider: "aws" | "cloudflare" | "vercel";
  readonly envelopeId: EnvelopeId;
  readonly candidateId: CandidateId | null;
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly evidence: ProviderHandoffEvidence;
  readonly source:
    | "send-response"
    | "persisted-wake"
    | "alarm-transaction"
    | "actual-sqs-delivery"
    | "vercel-start-response"
    | "actual-workflow-callback"
    | "vercel-successor-send-response";
  readonly candidateSequence: number | null;
  readonly candidateEnvelope: CandidateEnvelopeRef | null;
  readonly carrierSequence: number | null;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly fixedDeadline: PolicyInstant | null;
  readonly deliveryEnvelopeId: EnvelopeId | null;
  readonly receivedAt: PolicyInstant | null;
}
export type ProviderHandoffProofRecords = WeakMap<object, ProviderHandoffProofRecord>;
export interface VercelWorkflowCarrierProfile {
  readonly localBrand: never;
}
export interface VercelWorkflowCarrierProfileRecord {
  readonly execution: ActualExecutionContext;
  readonly configuration: StaticProviderConfiguration;
  readonly observation: VercelWorkflowProfileObservation;
}
export interface VercelNativeDelivery {
  readonly localBrand: never;
}
export interface VercelNativeDeliveryRecord {
  readonly execution: ActualExecutionContext;
  readonly configuration: StaticProviderConfiguration;
  readonly facts: VercelDeliveryFacts;
  readonly sourceProof: ProviderHandoffProof;
}
export interface VercelCallbackWindow {
  readonly localBrand: never;
}
export interface VercelCallbackCompletion {
  readonly localBrand: never;
}
export interface VercelCallbackCompletionEvidence {
  readonly facts: VercelDeliveryFacts;
  readonly checkpointCount: number;
  readonly successorEvidence: readonly VercelHandoffEvidence[];
}
export interface QueueDurabilityProfile {
  readonly localBrand: never;
}
export interface QueueDurabilityProfileRecord {
  readonly execution: ActualExecutionContext;
  readonly queueUrl: string;
  readonly retentionMs: number;
  readonly visibilityTimeoutMs: number;
  readonly redriveMode: "none" | "same-protocol-replay" | "unsupported";
  readonly profileVersion: RowVersion;
}
export interface QueueDurabilityObservation {
  readonly queueUrl: string;
  readonly retentionMs: number;
  readonly visibilityTimeoutMs: number;
  readonly redriveMode: "none" | "same-protocol-replay" | "unsupported";
  readonly profileVersion: RowVersion;
}
export interface AwsCloudflareHandoffEvidence {
  readonly provider: "aws" | "cloudflare";
  readonly envelopeId: EnvelopeId;
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly queueStepId: ExternalStepId | null;
  readonly queueUrl: string | null;
  readonly messageId: string | null;
  readonly providerReceipt: ProviderReceiptRef | null;
  readonly queueRetainsUntil: PolicyInstant | null;
  readonly visibilityUntil: PolicyInstant | null;
  readonly redriveMode: "none" | "same-protocol-replay" | null;
  readonly queueProfileVersion: RowVersion | null;
  readonly scheduleVersion: RowVersion | null;
}
export interface VercelHandoffEvidence {
  readonly provider: "vercel";
  readonly source: "start-response" | "actual-callback" | "successor-send-response";
  readonly scopeKey: ScopeKey;
  readonly deploymentId: string;
  readonly workflowDefinitionId: string;
  readonly workflowRunId: string;
  readonly workflowStepId: string | null;
  readonly envelopeId: EnvelopeId;
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly queueStepId: ExternalStepId;
  readonly carrierSequence: number;
  readonly nativeMessageId: string | null;
  readonly nativeMessageOutcome: VercelNativeMessageOutcome;
  readonly providerReceipt: ProviderReceiptRef;
  readonly profileVersion: RowVersion;
  readonly originalFixedDeadline: PolicyInstant | null;
}
export type ProviderHandoffEvidence = AwsCloudflareHandoffEvidence | VercelHandoffEvidence;
export interface AdmissionCandidateRow {
  readonly selectedDecision?: SelectedElectionBinding;
  readonly candidateCreateAttemptSequence: number;
  readonly initialization: CandidateInitializationRef;
  readonly expiry: CandidateExpiryEvidence | null;
  readonly candidateId: CandidateId;
  readonly candidateSequence: number;
  readonly key: KeyAddress;
  readonly operationId: OperationId;
  readonly initialAttemptId: AttemptId;
  readonly candidateCreateTransitionId: TransitionId;
  readonly candidateCreateCommitAttemptId: CommitAttemptId;
  readonly admissionAttemptSequence: number;
  readonly admissionTransitionId: TransitionId;
  readonly admissionCommitAttemptId: CommitAttemptId;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly canonicalIntent: CanonicalIntentRef;
  readonly selectorManifest: SelectorManifestRef;
  readonly envelope: CandidateEnvelopeRef;
  readonly initialAlarmWake: WakeMembership | null;
  readonly wakeRetired: boolean;
  readonly queueSendSequence: number;
  readonly currentQueueStepId: ExternalStepId | null;
  readonly admissionPlan: AdmissionPreparationPlanRef | null;
  readonly state:
    | "prepared"
    | "carrier-armed"
    | "carrier-unknown"
    | "carrier-confirmed"
    | "admission-plan-ready"
    | "accepted"
    | "excluded";
  readonly handoffEvidence: ProviderHandoffEvidence | null;
  readonly rowVersion: RowVersion;
  readonly fence: FenceVersion;
  readonly lastMutation: CandidateMutationLocator;
}
export interface WakeMembership {
  readonly envelope: CandidateEnvelopeRef | WakeEnvelopeRef | QueueDeliveryEnvelopeRef;
  readonly dueAt: EpochMs;
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly sequence: number;
  readonly rowVersion: RowVersion;
}
export interface WakeScheduleRow {
  readonly scopeKey: ScopeKey;
  readonly earliestDueAt: EpochMs | null;
  readonly scheduleVersion: RowVersion;
  readonly rowVersion: RowVersion;
}
export interface WakeMembershipPage {
  readonly requestCursor: ReadCursor;
  readonly rows: readonly WakeMembership[];
  readonly nextCursor: ReadCursor;
  readonly scheduleVersion: RowVersion;
  readonly fence: FenceVersion;
  readonly consistency: "single-region-strong";
}
export interface PublicationReadRequest {
  readonly scopeKey: ScopeKey;
  readonly generationStart: GenerationStart;
  readonly generationStartRef: GenerationStartRef;
  readonly outputs: SealedProducerOutputs;
}
export interface CompleteAuthorityView {
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: PublicationActivationId;
  readonly revisionAuthorityVersion: RowVersion;
  readonly fence: FenceVersion;
  readonly candidateStart: GenerationStart;
  readonly candidateStartRef: GenerationStartRef;
  readonly candidateOutputs: SealedProducerOutputs;
  readonly targetGenerationRow: VariantGenerationRow;
  readonly currentPointer: VariantPointerRow | null;
  readonly matchingEffectiveIntents: readonly EffectiveIntentRow[];
  readonly matchingSelectorCutoffs: readonly SelectorIndexRow[];
  readonly staleEligibleUntil: PolicyInstant | null;
  readonly viewDigest: ReadDigest;
}
export interface ServingAuthorityView {
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: PublicationActivationId;
  readonly revisionAuthorityVersion: RowVersion;
  readonly fence: FenceVersion;
  readonly pointer: VariantPointerRow;
  readonly matchingEffectiveIntents: readonly EffectiveIntentRow[];
  readonly matchingSelectorCutoffs: readonly SelectorIndexRow[];
  readonly configuredStaleAt: PolicyInstant | null;
  readonly staleEligibleUntil: PolicyInstant | null;
  readonly viewDigest: ReadDigest;
}
export interface ServingAuthorityReadToken {
  readonly localBrand: never;
}
export interface ServingAuthorityReadRecord {
  readonly context: ActualExecutionContext;
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: PublicationActivationId;
  readonly revisionAuthorityVersion: RowVersion;
  readonly fence: FenceVersion;
  readonly variantId: VariantId;
  readonly pointerRowVersion: RowVersion;
  readonly artifactSetDigest: ReadDigest;
  readonly finalizedTagDigest: ReadDigest;
  readonly staleEligibleUntil: PolicyInstant | null;
}
export interface CompleteAuthorityReadToken {
  readonly localBrand: never;
}
export interface CompleteAuthorityReadRecord {
  readonly context: ActualExecutionContext;
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: PublicationActivationId;
  readonly revisionAuthorityVersion: RowVersion;
  readonly fence: FenceVersion;
  readonly candidateStartRef: GenerationStartRef;
  readonly candidateOutputDigest: ReadDigest;
  readonly candidateTagDigest: ReadDigest;
  readonly targetGenerationRowVersion: RowVersion;
  readonly currentPointerRowVersion: RowVersion | null;
  readonly viewDigest: ReadDigest;
}
export interface SealedProducerOutputs {
  readonly association: ProducerAssociationRef;
  readonly finalizedTags: BoundFinalizedTagSet;
  readonly artifactSet: CompleteArtifactSet;
  readonly expectedStart: GenerationStart;
}
export interface PublicationReadBasis {
  readonly publicationRevision: PublicationActivationId;
  readonly revisionAuthorityVersion: RowVersion;
  readonly expectedFence: FenceVersion;
  readonly variantId: VariantId;
  readonly generationStart: GenerationStartRef;
  readonly candidateAssociation: ProducerAssociationRef;
  readonly candidateFinalizedTags: BoundFinalizedTagSet;
  readonly candidateArtifactSet: CompleteArtifactSet;
  readonly expectedVariantGenerationVersion: RowVersion;
  readonly expectedPointerRowVersion: RowVersion | null;
  readonly matchedIntentRows: readonly EffectiveIntentRow[];
  readonly matchedSelectorRows: readonly SelectorIndexRow[];
  readonly candidateReadDigest: ReadDigest;
}
export interface PublicationPlan {
  readonly kind: "publish-generation";
  readonly transitionId: TransitionId;
  readonly scopeKey: ScopeKey;
  readonly operationId: OperationId;
  readonly generationStart: GenerationStart;
  readonly outputs: SealedProducerOutputs;
  readonly readBasis: PublicationReadBasis;
  readonly expectedVariantVersion: RowVersion;
  readonly expectedRetryStateVersion: RowVersion | null;
  readonly attemptIndex: number;
  readonly fixedOverallDeadline: PolicyInstant | null;
  readonly commitAttemptId: CommitAttemptId;
}
export interface CandidateHistoryLink {
  readonly candidateId: CandidateId;
  readonly candidateSequence: number;
  readonly candidateRowVersion: RowVersion;
  readonly candidateCreateCommitAttemptId: CommitAttemptId;
  readonly lastMutation: CandidateMutationLocator;
}
export interface CandidateAdmissionHistoryLink extends CandidateHistoryLink {
  readonly lastMutation: CandidateMutationLocator & { readonly mutationKind: "admit-candidate" };
}
export type ExistingCandidateReplacementCondition =
  | {
      readonly kind: "empty-key";
      readonly expectedCandidateVersion: null;
      readonly expectedKeyAssociationVersion: null;
      readonly expectedKeyEpoch: null;
      readonly priorCandidate: null;
    }
  | {
      readonly kind: "retired-candidate";
      readonly expectedCandidateVersion: RowVersion;
      readonly expectedState: "excluded";
      readonly expectedKeyAssociationVersion: null;
      readonly expectedKeyEpoch: null;
      readonly wakeRetired: true;
      readonly priorCandidate: CandidateHistoryLink;
    }
  | {
      readonly kind: "full-expiry";
      readonly expectedCandidateVersion: RowVersion;
      readonly expectedState: "accepted";
      readonly fullExpiry: FullExpiryCondition;
      readonly wakeRetired: true;
      readonly priorCandidate: CandidateAdmissionHistoryLink;
    };
export type NewAdmissionCandidateRow = Omit<
  AdmissionCandidateRow,
  | "queueSendSequence"
  | "currentQueueStepId"
  | "admissionPlan"
  | "state"
  | "handoffEvidence"
  | "expiry"
> & {
  readonly queueSendSequence: 0;
  readonly currentQueueStepId: null;
  readonly admissionPlan: null;
  readonly state: "prepared";
  readonly handoffEvidence: null;
  readonly expiry: null;
};
export interface CreateAdmissionCandidatePlan {
  readonly selectedPending?: SelectedPendingCondition;
  readonly physicalAttempt: CandidateCreateAttemptIdentity;
  readonly supersedesCreateCommitAttemptId: CommitAttemptId | null;
  readonly initialization: CandidateInitializationRef;
  readonly expectedInitializationClosureVersion: null;
  readonly kind: "create-admission-candidate";
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: PublicationActivationId;
  readonly revisionAuthorityVersion: RowVersion;
  readonly expectedFence: FenceVersion;
  readonly key: KeyAddress;
  readonly candidate: NewAdmissionCandidateRow;
  readonly replacement: CandidateReplacementCondition;
  readonly initialAlarmWake: WakeMembership | null;
}
export type AdmissionCandidateResetAuthority =
  | {
      readonly kind: "no-prepared-marker";
      readonly admissionCommitAttemptId: CommitAttemptId;
      readonly expectedMarkerVersion: null;
    }
  | { readonly kind: "excluded-marker"; readonly receipt: CommitExclusionReceipt };
export interface CandidateDeliveryConfirmation {
  readonly source: "authenticated-sqs-delivery";
  readonly candidateId: CandidateId;
  readonly candidateSequence: number;
  readonly expectedCandidateVersion: RowVersion;
  readonly carrierSequence: number;
  readonly stepId: ExternalStepId;
  readonly deliveryEnvelopeId: EnvelopeId;
  readonly candidateEnvelope: CandidateEnvelopeRef;
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly fixedDeadline: PolicyInstant | null;
  readonly receivedAt: PolicyInstant;
  readonly evidence: ProviderHandoffEvidence;
}
export type CandidateDeliveryBindResult =
  | { readonly kind: "ready"; readonly confirmation: CandidateDeliveryConfirmation }
  | { readonly kind: "already-confirmed"; readonly candidate: AdmissionCandidateRow }
  | { readonly kind: "stale-delivery"; readonly candidate: AdmissionCandidateRow }
  | { readonly kind: "mismatch" }
  | { readonly kind: "unavailable" };

export type CandidateCarrierMutation =
  | {
      readonly phase: "arm";
      readonly provider: "aws" | "vercel";
      readonly nextSequence: number;
      readonly stepId: ExternalStepId;
      readonly envelope: QueueDeliveryEnvelopeRef;
      readonly exactRequest: ProviderRequestRef;
      readonly preparation: ExternalStepPreparationLocator;
      readonly supersedesPreparation: null;
    }
  | {
      readonly phase: "arm-after-preparation";
      readonly provider: "aws" | "vercel";
      readonly nextSequence: number;
      readonly stepId: ExternalStepId;
      readonly envelope: QueueDeliveryEnvelopeRef;
      readonly exactRequest: ProviderRequestRef;
      readonly preparation: ExternalStepPreparationLocator;
      readonly supersedesPreparation: AdmissionPreparationPlanRef;
      readonly resetAuthority: AdmissionCandidateResetAuthority;
    }
  | {
      readonly phase: "send-confirmed";
      readonly provider: "aws" | "vercel";
      readonly sequence: number;
      readonly stepId: ExternalStepId;
      readonly evidence: ProviderHandoffEvidence;
    }
  | {
      readonly phase: "delivery-confirmed";
      readonly provider: "aws";
      readonly sequence: number;
      readonly stepId: ExternalStepId;
      readonly confirmation: CandidateDeliveryConfirmation;
    }
  | {
      readonly phase: "delivery-confirmed";
      readonly provider: "vercel";
      readonly sequence: number;
      readonly stepId: ExternalStepId;
      readonly evidence: VercelHandoffEvidence;
    }
  | {
      readonly phase: "send-unknown";
      readonly provider: "aws" | "vercel";
      readonly sequence: number;
      readonly stepId: ExternalStepId;
      readonly observation: ProviderObservationRef;
    }
  | {
      readonly phase: "alarm-confirmed";
      readonly provider: "cloudflare";
      readonly evidence: ProviderHandoffEvidence;
    };
export interface AdmissionCandidateTransitionBase {
  readonly selectedPending?: SelectedPendingCondition;
  readonly initialization: CandidateInitializationRef;
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
  readonly mutationSequence: number;
  readonly candidateId: CandidateId;
  readonly key: KeyAddress;
  readonly expectedCandidateVersion: RowVersion;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly fixedDeadline: PolicyInstant | null;
  readonly expectedFence: FenceVersion;
}
export type AdvanceAdmissionCandidatePlan =
  | (AdmissionCandidateTransitionBase & {
      readonly kind: "advance-admission-candidate";
      readonly expectedState: "prepared" | "carrier-unknown" | "carrier-confirmed";
      readonly mutation: Extract<CandidateCarrierMutation, { readonly phase: "arm" }>;
    })
  | (AdmissionCandidateTransitionBase & {
      readonly kind: "advance-admission-candidate";
      readonly expectedState: "admission-plan-ready";
      readonly mutation: Extract<
        CandidateCarrierMutation,
        { readonly phase: "arm-after-preparation" }
      >;
    })
  | (AdmissionCandidateTransitionBase & {
      readonly kind: "advance-admission-candidate";
      readonly expectedState: "carrier-armed";
      readonly mutation: Extract<
        CandidateCarrierMutation,
        { readonly phase: "send-confirmed" | "send-unknown" }
      >;
    })
  | (AdmissionCandidateTransitionBase & {
      readonly kind: "advance-admission-candidate";
      readonly expectedState: "carrier-armed" | "carrier-unknown";
      readonly mutation: Extract<
        CandidateCarrierMutation,
        { readonly phase: "delivery-confirmed" }
      >;
    })
  | (AdmissionCandidateTransitionBase & {
      readonly kind: "advance-admission-candidate";
      readonly expectedState: "prepared" | "carrier-unknown";
      readonly mutation: Extract<CandidateCarrierMutation, { readonly phase: "alarm-confirmed" }>;
    });
export interface RetireAdmissionCandidatePlan {
  readonly admissionIdentity: LinkedAdmissionAttemptIdentity;
  readonly expectedLastMutation: CandidateMutationLocator;
  readonly expiry: CandidateExpiryEvidence | null;
  readonly expectedClosureVersion: null;
  readonly kind: "retire-admission-candidate";
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
  readonly mutationSequence: number;
  readonly candidateId: CandidateId;
  readonly key: KeyAddress;
  readonly expectedCandidateVersion: RowVersion;
  readonly expectedState: "admission-plan-ready";
  readonly expectedPreparation: AdmissionPreparationPlanRef;
  readonly expectedAdmissionCommitAttemptId: CommitAttemptId;
  readonly excludedAttempt: CommitExclusionReceipt;
  readonly expectedFence: FenceVersion;
  readonly preserveAlarmWake: true;
}
export interface RetireAdmissionCandidateWakePlan {
  readonly kind: "retire-admission-candidate-wake";
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
  readonly mutationSequence: number;
  readonly candidateId: CandidateId;
  readonly key: KeyAddress;
  readonly expectedCandidateVersion: RowVersion;
  readonly expectedState: "excluded";
  readonly expectedWakeRetired: false;
  readonly expectedFence: FenceVersion;
  readonly expectedScheduleVersion: RowVersion;
  readonly wake: WakeMembership;
}
export interface LinkAdmissionPreparationPlan {
  readonly selectedPending?: SelectedPendingCondition;
  readonly initialization: CandidateInitializationRef;
  readonly expectedInitializationClosureVersion: null;
  readonly kind: "link-admission-preparation";
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
  readonly mutationSequence: number;
  readonly candidateId: CandidateId;
  readonly key: KeyAddress;
  readonly expectedCandidateVersion: RowVersion;
  readonly expectedState: "carrier-confirmed";
  readonly expectedFence: FenceVersion;
  readonly expectedCarrier: ProviderHandoffEvidence;
  readonly expectedAdmissionAttemptSequence: number;
  readonly nextAdmissionAttemptSequence: number;
  readonly admissionTransitionId: TransitionId;
  readonly admissionCommitAttemptId: CommitAttemptId;
  readonly preparation: AdmissionPreparationPlanRef;
}
export type AdmissionCandidateMutationPlan =
  | CreateAdmissionCandidatePlan
  | AdvanceAdmissionCandidatePlan
  | RetireAdmissionCandidatePlan
  | RetireAdmissionCandidateWakePlan
  | LinkAdmissionPreparationPlan
  | ExpireUnacceptedCandidatePlan;
export interface CandidateMutationReceipt {
  readonly expiry: CandidateExpiryEvidence | null;
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
  readonly mutationKind: CandidateMutationKind;
  readonly mutationSequence: number;
  readonly plan: AuthorityCommitPlanRef;
  readonly exactPlanDigest: ReadDigest;
  readonly candidateId: CandidateId;
  readonly candidateRowVersion: RowVersion;
  readonly candidateState: AdmissionCandidateRow["state"];
  readonly resultingFence: FenceVersion;
}

export type CandidateCreateDiscoveryResult =
  | { readonly kind: "initialization-closed"; readonly terminal: InitializationClosureReceipt }
  | { readonly kind: "existing-candidate"; readonly candidate: AdmissionCandidateRow }
  | {
      readonly kind: "ready";
      readonly identity: CandidateIdentity;
      readonly physical: CandidateCreateAttemptIdentity;
      readonly replacement: CandidateReplacementCondition;
    }
  | {
      readonly kind: "plan-present";
      readonly identity: CandidateIdentity;
      readonly plan: AuthorityCommitPlan;
      readonly planRef: AuthorityCommitPlanRef;
    }
  | {
      readonly kind: "prepared";
      readonly identity: CandidateIdentity;
      readonly marker: CommitAttemptRow;
      readonly plan: AuthorityCommitPlan;
    }
  | {
      readonly kind: "applied";
      readonly identity: CandidateIdentity;
      readonly receipt: CandidateMutationReceipt;
      readonly candidate: AdmissionCandidateRow;
    }
  | {
      readonly kind: "excluded";
      readonly identity: CandidateIdentity;
      readonly receipt: CommitExclusionReceipt;
      readonly nextPhysicalSequence: number;
    }
  | { readonly kind: "unknown"; readonly commitAttemptId: CommitAttemptId }
  | { readonly kind: "unavailable" };
export interface CandidateCreateDiscoveryInput {
  readonly initialization: CandidateInitializationRef;
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: PublicationActivationId;
  readonly key: KeyAddress;
  readonly replacement: CandidateReplacementCondition;
  readonly expectedFence: FenceVersion;
  readonly expectedRevisionAuthorityVersion: RowVersion;
}
export type CandidateMutationDiscoveryResult =
  | { readonly kind: "ready"; readonly identity: CandidateMutationIdentity }
  | {
      readonly kind: "plan-present";
      readonly identity: CandidateMutationIdentity;
      readonly planRef: AuthorityCommitPlanRef;
      readonly plan: AuthorityCommitPlan;
    }
  | {
      readonly kind: "prepared";
      readonly identity: CandidateMutationIdentity;
      readonly marker: CommitAttemptRow;
      readonly plan: AuthorityCommitPlan;
    }
  | {
      readonly kind: "applied";
      readonly receipt: CandidateMutationReceipt;
      readonly candidate: AdmissionCandidateRow;
    }
  | {
      readonly kind: "excluded";
      readonly receipt: CommitExclusionReceipt;
      readonly nextMutationSequence: number;
    }
  | { readonly kind: "candidate-changed"; readonly candidate: AdmissionCandidateRow }
  | { readonly kind: "unknown"; readonly commitAttemptId: CommitAttemptId }
  | { readonly kind: "unavailable" };
export interface CandidateMutationDiscoveryInput {
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: PublicationActivationId;
  readonly key: KeyAddress;
  readonly candidateId: CandidateId;
  readonly expectedCandidateVersion: RowVersion;
  readonly mutationKind: CandidateMutationKind;
}

export interface TransitionReceipt {
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
  readonly plan: AuthorityCommitPlanRef;
  readonly exactPlanDigest: ReadDigest;
  readonly status: "applied";
  readonly resultingFence: FenceVersion;
  readonly rowVersion: RowVersion;
  readonly operationId: OperationId | null;
  readonly candidateMutation: CandidateMutationReceipt | null;
}
export interface AdmissionTransitionReceipt extends TransitionReceipt {
  readonly candidateMutation: CandidateMutationReceipt;
}
export type AppliedCommitReceipt =
  | TransitionReceipt
  | CandidateMutationReceipt
  | SelectedPendingReceipt
  | SelectedTerminalReceipt
  | SelectedPreCandidateClosureReceipt
  | SelectedBeginReceipt;
export type CommitResult =
  | { readonly kind: "applied"; readonly receipt: TransitionReceipt }
  | { readonly kind: "candidate-mutated"; readonly receipt: CandidateMutationReceipt }
  | { readonly kind: "selected-pending-applied"; readonly receipt: SelectedPendingReceipt }
  | { readonly kind: "selected-begin-applied"; readonly receipt: SelectedBeginReceipt }
  | { readonly kind: "excluded"; readonly receipt: CommitExclusionReceipt }
  | {
      readonly kind: "conflict";
      readonly actualFence: FenceVersion;
      readonly actualVersion: RowVersion;
    }
  | {
      readonly kind: "rejected";
      readonly reason: "invalid-state" | "expired" | "superseded-revision" | "proof-mismatch";
    }
  | { readonly kind: "unavailable" }
  | { readonly kind: "unknown"; readonly commitAttemptId: CommitAttemptId };
export type AppliedCommitResult = Extract<
  CommitResult,
  {
    readonly kind:
      | "applied"
      | "candidate-mutated"
      | "selected-pending-applied"
      | "selected-begin-applied";
  }
>;
export type AdmissionWake =
  | {
      readonly provider: "aws";
      readonly evidence: AwsCloudflareHandoffEvidence;
      readonly atomicWake: null;
    }
  | {
      readonly provider: "cloudflare";
      readonly evidence: AwsCloudflareHandoffEvidence;
      readonly atomicWake: WakeMembership;
    }
  | {
      readonly provider: "vercel";
      readonly evidence: VercelHandoffEvidence;
      readonly atomicWake: null;
    };
export interface FullExpiryProof {
  readonly localBrand: never;
}
export interface FullExpiryProofRecord {
  readonly key: KeyAddress;
  readonly previousOperationId: OperationId;
  readonly keyEpoch: KeyEpoch;
  readonly keyRowVersion: RowVersion;
  readonly observedAt: PolicyInstant;
  readonly lookupUntil: PolicyInstant;
}
export interface FullExpiryCondition {
  readonly key: KeyAddress;
  readonly previousOperationId: OperationId;
  readonly expectedKeyEpoch: KeyEpoch;
  readonly expectedKeyRowVersion: RowVersion;
  readonly expectedFence: FenceVersion;
  readonly authoritativeLookupUntil: PolicyInstant;
}
export interface AdmissionCandidateAcceptanceEffect {
  readonly initialization: CandidateInitializationRef;
  readonly expectedInitializationClosureVersion: null;
  readonly candidateId: CandidateId;
  readonly expectedCandidateVersion: RowVersion;
  readonly expectedLastMutation: CandidateMutationLocator;
  readonly mutationSequence: number;
  readonly expectedAdmissionTransitionId: TransitionId;
  readonly expectedAdmissionCommitAttemptId: CommitAttemptId;
  readonly nextAdmissionCommitAttemptId: CommitAttemptId;
  readonly expectedState: "admission-plan-ready";
  readonly expectedPreparation: AdmissionPreparationPlanRef;
  readonly expectedInitialAlarmWake: WakeMembership | null;
  readonly nextState: "accepted";
  readonly nextWakeRetired: true;
}
export interface InvalidationPurgeCaptureFold {
  readonly localBrand: never;
}
export interface CapturedPurgeGeneration {
  readonly variantId: VariantId;
  readonly pointerRowVersion: RowVersion;
  readonly generationId: GenerationId;
  readonly generationOrdinal: GenerationOrdinal;
  readonly variantVersion: RowVersion;
  readonly generationStart: GenerationStartRef;
  readonly finalizedTags: BoundFinalizedTagSet;
  readonly rawTagFacts: RawTagFactsRef;
  readonly artifacts: CompleteArtifactSet;
  readonly matchingSelectorDigests: readonly ReadDigest[];
}
export interface InvalidationPurgeCapture {
  readonly scopeKey: ScopeKey;
  readonly publicationRevision: PublicationActivationId;
  readonly revisionAuthorityVersion: RowVersion;
  readonly scopeFence: FenceVersion;
  readonly candidateId: CandidateId;
  readonly expectedCandidateVersion: RowVersion;
  readonly linkedPreparation: AdmissionPreparationPlanRef;
  readonly selectorManifest: SelectorManifestRef;
  readonly manifestDigest: ReadDigest;
  readonly scannedPointerCount: number;
  readonly completedPageCount: number;
  readonly enumerationDigest: ReadDigest;
  readonly generations: readonly CapturedPurgeGeneration[];
  readonly captureDigest: ReadDigest;
}

export interface AdmissionCommitPlan {
  readonly selectedPending?: SelectedPendingCondition;
  readonly selectedReservation?: SelectedReservationCondition;
  readonly candidateId: CandidateId;
  readonly candidateEffect: AdmissionCandidateAcceptanceEffect;
  readonly operationId: OperationId;
  readonly initialAttemptId: AttemptId;
  readonly initialNextRecoverySequence: 1;
  readonly transitionId: TransitionId;
  readonly key: KeyAddress;
  readonly publicationRevision: PublicationActivationId;
  readonly revisionAuthorityVersion: RowVersion;
  readonly canonicalIntent: CanonicalIntentRef;
  readonly selectorManifest: SelectorManifestRef;
  readonly invalidationPurgeCapture: InvalidationPurgeCapture | null;
  readonly admissionPreparation: AdmissionPreparationPlanRef;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly regenerationFixedDeadline: PolicyInstant | null;
  readonly initialRetryState: RegenerationRetryStateRow | null;
  readonly wake: AdmissionWake;
  readonly acceptedClockObservation: ClockObservation;
  readonly acceptedClockBinding: AcceptedClockBinding;
  readonly expectedFence: FenceVersion;
  readonly expectedRevisionRowVersion: RowVersion;
  readonly expectedKeyEpoch: KeyEpoch | null;
  readonly nextKeyEpoch: KeyEpoch;
  readonly expectedKeyRowVersion: RowVersion | null;
  readonly replacementOf: OperationId | null;
  readonly replacement: FullExpiryCondition | null;
  readonly supersedesCommitAttemptId: CommitAttemptId | null;
  readonly commitAttemptId: CommitAttemptId;
}
export type AdmissionCommitResult =
  | {
      readonly kind: "accepted";
      readonly operation: OperationRow;
      readonly receipt: AdmissionTransitionReceipt;
    }
  | {
      readonly kind: "replay";
      readonly operation: OperationRow;
      readonly initialSettlement: FrozenOutcomeSetRef | null;
      readonly latest: LatestOutcomeRow | null;
    }
  | { readonly kind: "key-conflict" }
  | { readonly kind: "revision-mismatch" }
  | { readonly kind: "superseded-revision" }
  | { readonly kind: "candidate-excluded"; readonly receipt: CommitExclusionReceipt }
  | { readonly kind: "conflict"; readonly actualFence: FenceVersion }
  | { readonly kind: "unavailable" }
  | { readonly kind: "unknown"; readonly commitAttemptId: CommitAttemptId };
export interface KeyExpiryEffect {
  readonly condition: FullExpiryCondition;
  readonly nextKeyEpoch: KeyEpoch;
  readonly nextFence: FenceVersion;
}
export interface CommitExclusionPlan {
  readonly reason: CommitExclusionReason;
  readonly keyExpiry: KeyExpiryEffect | null;
}
export type ExternalStepPrepareResult =
  | { readonly kind: "prepared"; readonly stepId: ExternalStepId; readonly row: ExternalStepRow }
  | {
      readonly kind: "existing-same";
      readonly stepId: ExternalStepId;
      readonly row: ExternalStepRow;
    }
  | { readonly kind: "identity-conflict"; readonly stepId: ExternalStepId }
  | { readonly kind: "unavailable" }
  | { readonly kind: "unknown"; readonly stepId: ExternalStepId };

export type ExternalStepPreparationDiscoveryResult =
  | {
      readonly kind: "ready";
      readonly stepId: ExternalStepId;
      readonly identity: ExternalStepPreparationIdentity;
      readonly plan: ExternalStepPreparationInput;
    }
  | {
      readonly kind: "plan-present";
      readonly stepId: ExternalStepId;
      readonly identity: ExternalStepPreparationIdentity;
      readonly planRef: AuthorityCommitPlanRef;
      readonly plan: AuthorityCommitPlan;
    }
  | {
      readonly kind: "prepared";
      readonly stepId: ExternalStepId;
      readonly identity: ExternalStepPreparationIdentity;
      readonly marker: CommitAttemptRow;
      readonly plan: AuthorityCommitPlan;
    }
  | {
      readonly kind: "applied";
      readonly stepId: ExternalStepId;
      readonly identity: ExternalStepPreparationIdentity;
      readonly receipt: TransitionReceipt;
      readonly row: ExternalStepRow;
    }
  | {
      readonly kind: "excluded";
      readonly stepId: ExternalStepId;
      readonly receipt: CommitExclusionReceipt;
      readonly nextCarrierSequence: number;
    }
  | {
      readonly kind: "identity-conflict";
      readonly stepId: ExternalStepId;
      readonly planRef: AuthorityCommitPlanRef;
      readonly actualDigest: ReadDigest;
    }
  | { readonly kind: "candidate-changed"; readonly candidate: AdmissionCandidateRow }
  | { readonly kind: "unknown"; readonly commitAttemptId: CommitAttemptId }
  | { readonly kind: "unavailable" };
export interface ExternalStepPreparationDiscoveryInput {
  readonly scopeKey: ScopeKey;
  readonly stepId: ExternalStepId;
  readonly input: ExternalStepPreparationInput;
}
export type AuthorityReadResult =
  | {
      readonly kind: "page";
      readonly rows: readonly AuthorityRow[];
      readonly cursor: ReadCursor;
      readonly fence: FenceVersion;
    }
  | {
      readonly kind: "complete-view";
      readonly token: CompleteAuthorityReadToken;
      readonly view: CompleteAuthorityView;
    }
  | { readonly kind: "unavailable" };
export type AuthorityRow =
  | ScopeFenceRow
  | SelectedPendingRow
  | SelectedPreCandidateClosureRow
  | SelectedReservedKeyAssociationRow
  | SelectedJoinedKeyAssociationRow
  | SelectedClosedKeyAssociationRow
  | PublicationRevisionRow
  | SupersededRevisionRow
  | KeyAssociationRow
  | OperationRow
  | AttemptRow
  | RegenerationRetryStateRow
  | EffectiveIntentRow
  | SelectorIndexRow
  | SelectorMaterializationProgressRow
  | AppliedSelectorRangeAssociationRow
  | WakeScheduleRow
  | VariantGenerationRow
  | VariantPointerRow
  | ExternalStepRow
  | CommitAttemptRow
  | AdmissionCandidateRow
  | CandidateInitializationClosureRow
  | WakeMembership;
export type AuthorityQuery =
  | { readonly kind: "scope-fence"; readonly scopeKey: ScopeKey }
  | { readonly kind: "selected-pending"; readonly address: SelectedPendingAddress }
  | {
      readonly kind: "selected-pre-candidate-closure";
      readonly scopeKey: ScopeKey;
      readonly proposalId: string;
    }
  | { readonly kind: "publication-revision"; readonly scopeKey: ScopeKey }
  | {
      readonly kind: "superseded-revision";
      readonly scopeKey: ScopeKey;
      readonly revision: PublicationActivationId;
    }
  | { readonly kind: "key"; readonly key: KeyAddress }
  | { readonly kind: "operation"; readonly scopeKey: ScopeKey; readonly operationId: OperationId }
  | {
      readonly kind: "join-live";
      readonly scopeKey: ScopeKey;
      readonly operationId: OperationId;
      readonly attemptId: AttemptId;
    }
  | {
      readonly kind: "regeneration-retry-state";
      readonly scopeKey: ScopeKey;
      readonly operationId: OperationId;
    }
  | { readonly kind: "candidate-by-key"; readonly scopeKey: ScopeKey; readonly key: KeyAddress }
  | {
      readonly kind: "initialization-closure";
      readonly scopeKey: ScopeKey;
      readonly candidateId: CandidateId;
    }
  | {
      readonly kind: "wake-memberships";
      readonly scopeKey: ScopeKey;
      readonly dueBefore: EpochMs;
      readonly cursor: ReadCursor;
    }
  | { readonly kind: "variant-pointers"; readonly scopeKey: ScopeKey }
  | { readonly kind: "wake-schedule"; readonly scopeKey: ScopeKey }
  | {
      readonly kind: "commit-attempt";
      readonly scopeKey: ScopeKey;
      readonly commitAttemptId: CommitAttemptId;
    }
  | { readonly kind: "external-step"; readonly scopeKey: ScopeKey; readonly stepId: ExternalStepId }
  | { readonly kind: "pending-intents"; readonly scopeKey: ScopeKey }
  | { readonly kind: "active-intents"; readonly scopeKey: ScopeKey }
  | { readonly kind: "variant"; readonly scopeKey: ScopeKey; readonly variantId: VariantId }
  | {
      readonly kind: "variant-generation";
      readonly scopeKey: ScopeKey;
      readonly variantId: VariantId;
    }
  | { readonly kind: "selector"; readonly scopeKey: ScopeKey; readonly selector: SemanticSelector }
  | {
      readonly kind: "selector-materialization-progress";
      readonly scopeKey: ScopeKey;
      readonly operationId: OperationId;
      readonly selectorSetId: SelectorSetId;
    }
  | {
      readonly kind: "applied-selector-ranges";
      readonly scopeKey: ScopeKey;
      readonly operationId: OperationId;
      readonly selectorSetId: SelectorSetId;
    };
export interface StrongAuthorityReadPlan {
  readonly query: AuthorityQuery;
  readonly cursor: ReadCursor;
  readonly limit: number;
  readonly consistentRead: true;
}
export interface CloudflareDeploymentObservation {
  readonly scopeKey: ScopeKey;
  readonly expectedFence: FenceVersion;
  readonly previousRevision: PublicationRevisionRow | null;
  readonly activatedIdentity: PublicationActivationId;
  readonly versionId: string;
  readonly versionIds: readonly string[];
  readonly sourceEvidenceDigest: ReadDigest;
}
export interface StrongAuthorityReadPage {
  readonly cloudflareDeploymentObservation?: CloudflareDeploymentObservation;
  readonly rows: readonly AuthorityRow[];
  readonly nextCursor: ReadCursor;
  readonly fence: FenceVersion;
  readonly consistency: "single-region-strong";
}
export interface ExternalStepPreparationInput {
  readonly kind: "prepare-external-step";
  readonly stepId: ExternalStepId;
  readonly transitionId: TransitionId;
  readonly address: ExternalStepAddress;
  readonly exactRequest: ProviderRequestRef;
  readonly exactTargetDigest: ReadDigest;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly fixedDeadline: PolicyInstant | null;
  readonly preparedAt: PolicyInstant;
  readonly expectedFence: FenceVersion;
  readonly expectedRowVersion: RowVersion | null;
  readonly candidateCondition: CandidateCarrierPreparationCondition | null;
  readonly commitAttemptId: CommitAttemptId;
}
export interface MaterializeSelectorInput {
  readonly kind: "materialize-selector-range";
  readonly plan: MaterializeSelectorPlan;
  readonly rangeContent: SelectorIndexRange;
}
export type WakeMembershipResolution =
  | {
      readonly kind: "terminal";
      readonly membership: WakeMembership;
      readonly plan: AuthorityCommitPlan;
      readonly receipt: TransitionReceipt;
    }
  | {
      readonly kind: "candidate-terminal";
      readonly membership: WakeMembership;
      readonly receipt: CandidateTerminalReceipt;
    }
  | {
      readonly kind: "successor";
      readonly membership: WakeMembership;
      readonly plan: AuthorityCommitPlan;
      readonly receipt: TransitionReceipt;
      readonly successorMembership: WakeMembership;
    };
export interface RefreshWakeSchedulePlan {
  readonly kind: "refresh-wake-schedule";
  readonly transitionId: TransitionId;
  readonly scopeKey: ScopeKey;
  readonly expectedScheduleVersion: RowVersion;
  readonly expectedScheduleRowVersion: RowVersion;
  readonly snapshotDigest: ReadDigest;
  readonly expectedFence: FenceVersion;
  readonly effect: DoAlarmApplyEffect;
  readonly resolutions?: readonly WakeMembershipResolution[];
  readonly commitAttemptId: CommitAttemptId;
}

export type AuthorityTransitionPlan =
  | SelectedPendingDecisionPlan
  | SelectedTerminalPlan
  | NoPublicationFencePlan
  | CloseSelectedPreCandidatePlan
  | AdmissionCandidateMutationPlan
  | CloseCandidateInitializationPlan
  | OperationTransitionPlan
  | PublicationRevisionTransitionPlan
  | BindStaticRevisionPolicyPlan
  | ExternalStepPreparationInput
  | ExternalStepStatePlan
  | MaterializeSelectorInput
  | ActivateSelectorPlan
  | PublicationPlan
  | WakeMembershipPlan
  | DeliveryDecisionPlan
  | RetentionTransitionPlan
  | RefreshWakeSchedulePlan;
export interface DoAlarmApplyEffect {
  readonly expectedScheduleVersion: RowVersion;
  readonly add: readonly WakeMembership[];
  readonly remove: readonly EnvelopeId[];
  readonly nextAlarmAt: EpochMs | null;
}
export type AuthorityCommitPlan =
  | {
      readonly kind: "admission";
      readonly scopeKey: ScopeKey;
      readonly commitAttemptId: CommitAttemptId;
      readonly transitionId: TransitionId;
      readonly expectedConditionsDigest: ReadDigest;
      readonly plan: AdmissionCommitPlan;
      readonly exclusion: CommitExclusionPlan & { readonly keyExpiry: KeyExpiryEffect | null };
      readonly doAlarmEffect: DoAlarmApplyEffect | null;
    }
  | {
      readonly kind: "transition";
      readonly scopeKey: ScopeKey;
      readonly commitAttemptId: CommitAttemptId;
      readonly transitionId: TransitionId;
      readonly expectedConditionsDigest: ReadDigest;
      readonly plan: AuthorityTransitionPlan;
      readonly exclusion: CommitExclusionPlan & { readonly keyExpiry: null };
      readonly doAlarmEffect: DoAlarmApplyEffect | null;
    };
type AuthorityCommitConditionsFor<P extends AuthorityCommitPlan> = Omit<
  P,
  "expectedConditionsDigest"
> & {
  readonly domain: "hesperia-static-authority-conditions";
  readonly version: 1;
};
export type AuthorityCommitConditions =
  | AuthorityCommitConditionsFor<Extract<AuthorityCommitPlan, { readonly kind: "admission" }>>
  | AuthorityCommitConditionsFor<Extract<AuthorityCommitPlan, { readonly kind: "transition" }>>;
export type PreparedCommitResult =
  | {
      readonly kind: "prepared";
      readonly commitAttemptId: CommitAttemptId;
      readonly plan: AuthorityCommitPlanRef;
      readonly markerVersion: RowVersion;
      readonly exactPlanDigest: ReadDigest;
    }
  | {
      readonly kind: "existing-same";
      readonly commitAttemptId: CommitAttemptId;
      readonly plan: AuthorityCommitPlanRef;
      readonly markerVersion: RowVersion;
      readonly exactPlanDigest: ReadDigest;
    }
  | { readonly kind: "identity-conflict"; readonly commitAttemptId: CommitAttemptId }
  | { readonly kind: "unavailable" }
  | { readonly kind: "unknown"; readonly commitAttemptId: CommitAttemptId };
export type DynamoAttributeValue =
  | string
  | number
  | boolean
  | null
  | Uint8Array
  | readonly DynamoAttributeValue[]
  | { readonly [key: string]: DynamoAttributeValue };
export type DynamoAttributeMap = Readonly<Record<string, DynamoAttributeValue>>;
export interface DynamoAuthorityItem {
  readonly partitionKey: string;
  readonly sortKey: string;
  readonly row: AuthorityRow;
}
export interface DynamoConditionFields {
  readonly ConditionExpression?: string;
  readonly ExpressionAttributeNames?: Readonly<Record<string, string>>;
  readonly ExpressionAttributeValues?: DynamoAttributeMap;
}
export type DynamoTransactItem =
  | {
      readonly Put: {
        readonly TableName: string;
        readonly Item: DynamoAuthorityItem;
      } & DynamoConditionFields;
    }
  | {
      readonly Update: {
        readonly TableName: string;
        readonly Key: Readonly<Record<string, DynamoAttributeValue>>;
        readonly UpdateExpression: string;
      } & DynamoConditionFields;
    }
  | {
      readonly Delete: {
        readonly TableName: string;
        readonly Key: Readonly<Record<string, DynamoAttributeValue>>;
      } & DynamoConditionFields;
    }
  | {
      readonly ConditionCheck: {
        readonly TableName: string;
        readonly Key: Readonly<Record<string, DynamoAttributeValue>>;
      } & DynamoConditionFields;
    };
export interface NativeTransactWriteItemsCommand {
  readonly operation: "TransactWriteItems";
  readonly input: {
    readonly TableName: string;
    readonly TransactItems: readonly DynamoTransactItem[];
    readonly ClientRequestToken?: string;
  };
}
export type DurableObjectRowKey =
  | { readonly kind: "scope-fence"; readonly scopeKey: ScopeKey }
  | { readonly kind: "selected-pending"; readonly address: SelectedPendingAddress }
  | {
      readonly kind: "selected-pre-candidate-closure";
      readonly scopeKey: ScopeKey;
      readonly proposalId: string;
    }
  | { readonly kind: "publication-revision"; readonly scopeKey: ScopeKey }
  | { readonly kind: "key"; readonly key: KeyAddress }
  | { readonly kind: "operation"; readonly scopeKey: ScopeKey; readonly operationId: OperationId }
  | { readonly kind: "attempt"; readonly operationId: OperationId; readonly attemptId: AttemptId }
  | { readonly kind: "candidate"; readonly scopeKey: ScopeKey; readonly key: KeyAddress }
  | {
      readonly kind: "initialization-closure";
      readonly scopeKey: ScopeKey;
      readonly candidateId: CandidateId;
    }
  | {
      readonly kind: "commit-attempt";
      readonly scopeKey: ScopeKey;
      readonly commitAttemptId: CommitAttemptId;
    }
  | { readonly kind: "external-step"; readonly scopeKey: ScopeKey; readonly stepId: ExternalStepId }
  | {
      readonly kind: "variant-generation";
      readonly scopeKey: ScopeKey;
      readonly variantId: VariantId;
    }
  | { readonly kind: "variant-pointer"; readonly scopeKey: ScopeKey; readonly variantId: VariantId }
  | {
      readonly kind: "wake-membership";
      readonly scopeKey: ScopeKey;
      readonly envelopeId: EnvelopeId;
    }
  | { readonly kind: "wake-schedule"; readonly scopeKey: ScopeKey }
  | {
      readonly kind: "selector-progress";
      readonly scopeKey: ScopeKey;
      readonly operationId: OperationId;
    }
  | {
      readonly kind: "effective-intent";
      readonly scopeKey: ScopeKey;
      readonly operationId: OperationId;
    };
export interface NativeDurableObjectTransaction {
  get(key: DurableObjectRowKey): Promise<AuthorityRow | null>;
  put(row: AuthorityRow): Promise<void>;
  delete(key: DurableObjectRowKey): Promise<void>;
  setAlarm(at: EpochMs): Promise<void>;
  deleteAlarm(): Promise<void>;
}
export interface NativeDurableObjectStorage {
  transaction(run: NativeDurableObjectTransactionCallback): Promise<DoAlarmTransactionResult>;
}
export type NativeDurableObjectTransactionCallback = (
  transaction: NativeDurableObjectTransaction,
) => Promise<DoAlarmTransactionResult>;
export interface NativeDoTransactionProgram {
  readonly action: "apply" | "exclude";
  readonly scopeKey: ScopeKey;
  readonly commitAttemptId: CommitAttemptId;
  readonly transitionId: TransitionId;
  readonly planRef: AuthorityCommitPlanRef;
  readonly exactPlanDigest: ReadDigest;
  readonly expectedMarkerVersion: RowVersion;
  readonly plan: AuthorityCommitPlan;
  readonly doAlarmEffect: DoAlarmApplyEffect | null;
}
export type NativePreparedAuthorityCall =
  | { readonly provider: "aws"; readonly command: NativeTransactWriteItemsCommand }
  | {
      readonly provider: "cloudflare";
      readonly program: NativeDoTransactionProgram;
      readonly run: NativeDurableObjectTransactionCallback;
    };
export interface PreparedAuthorityDispatch {
  readonly localBrand: never;
}
export interface PreparedAuthorityDispatchRecord {
  readonly context: ActualExecutionContext;
  readonly configuration: StaticProviderConfiguration;
  readonly dispatchId: string;
  readonly action: "apply" | "exclude";
  readonly commitAttemptId: CommitAttemptId;
  readonly transitionId: TransitionId;
  readonly plan: AuthorityCommitPlanRef;
  readonly verifiedPlan: AuthorityCommitPlan;
  readonly exactPlanDigest: ReadDigest;
  readonly markerVersion: RowVersion;
  readonly executionDeadline: PolicyInstant | null;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly capability: AuthorityCommitCapabilities;
  readonly native: NativePreparedAuthorityCall;
}
export interface PreparedAuthorityDispatchFacts {
  readonly dispatch: PreparedAuthorityDispatch;
  readonly action: "apply" | "exclude";
  readonly commitAttemptId: CommitAttemptId;
  readonly transitionId: TransitionId;
  readonly plan: AuthorityCommitPlan;
  readonly exactPlanDigest: ReadDigest;
  readonly markerVersion: RowVersion;
  readonly executionDeadline: PolicyInstant | null;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
}
export type AuthorityDispatchPurpose = "new-work" | "durable-resolution";
export interface AuthorityDispatchGate {
  readonly localBrand: never;
}
export interface AuthorityDispatchGateRecord {
  readonly context: ActualExecutionContext;
  readonly preparedDispatchId: string;
  readonly action: "apply" | "exclude";
  readonly commitAttemptId: CommitAttemptId;
  readonly exactPlanDigest: ReadDigest;
  readonly observedAt: PolicyInstant;
  readonly deadline: PolicyInstant | null;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly purpose: AuthorityDispatchPurpose;
}
export type AuthorityDispatchGateResult =
  | { readonly kind: "allowed"; readonly gate: AuthorityDispatchGate }
  | {
      readonly kind: "expired";
      readonly observedAt: PolicyInstant;
      readonly deadline: PolicyInstant;
    };
export type PreparedAuthorityDispatchResult =
  | { readonly kind: "prepared"; readonly facts: PreparedAuthorityDispatchFacts }
  | { readonly kind: "marker-resolved"; readonly result: CommitResult }
  | { readonly kind: "condition-conflict" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "unknown"; readonly commitAttemptId: CommitAttemptId };
export type AuthorityCommitCapabilities =
  | { readonly kind: "none" }
  | { readonly kind: "takeover"; readonly deliveryProof: ProviderHandoffProof }
  | { readonly kind: "candidate-alarm"; readonly deliveryProof: ProviderHandoffProof }
  | { readonly kind: "publication"; readonly readToken: CompleteAuthorityReadToken }
  | { readonly kind: "live-activation"; readonly proof: SharedLiveActivationProof }
  | {
      readonly kind: "selector-activation";
      readonly verification: SelectorIndexVerificationReceipt;
    };
export type AuthorityTransitionInput =
  | {
      readonly kind: "prepare-commit";
      readonly commitAttemptId: CommitAttemptId;
      readonly plan: AuthorityCommitPlanRef;
      readonly exactPlanDigest: ReadDigest;
      readonly expectedMarkerVersion: null;
    }
  | {
      readonly kind: "prepare-dispatch";
      readonly action: "apply" | "exclude";
      readonly commitAttemptId: CommitAttemptId;
      readonly plan: AuthorityCommitPlanRef;
      readonly exactPlanDigest: ReadDigest;
      readonly expectedMarkerVersion: RowVersion;
      readonly capabilities: AuthorityCommitCapabilities;
    }
  | {
      readonly kind: "dispatch-prepared";
      readonly facts: PreparedAuthorityDispatchFacts;
      readonly gate: AuthorityDispatchGate;
    };
export type AuthorityTransitionProviderResult = {
  readonly result:
    | PreparedCommitResult
    | PreparedAuthorityDispatchResult
    | CommitResult
    | ExternalStepPrepareResult
    | MaterializationReceipt;
};
export interface SharedLiveActivationProof {
  readonly localBrand: never;
}
export interface SharedLiveActivationProofRecord {
  readonly context: ActualExecutionContext;
  readonly originEntry: object;
  readonly evidence: SharedLiveActivationEvidenceRef;
}
export interface PublicationRevisionTransitionPlan {
  readonly kind: "record-shared-live-activation";
  readonly transitionId: TransitionId;
  readonly scopeKey: ScopeKey;
  readonly activatedIdentity: PublicationActivationId;
  readonly sharedAuthorityVersion: RowVersion;
  readonly supersededActivation: PublicationActivationId | null;
  readonly activationEvidence: SharedLiveActivationEvidenceRef;
  readonly expectedRevisionRowVersion: RowVersion | null;
  readonly expectedFence: FenceVersion;
  readonly commitAttemptId: CommitAttemptId;
}
export interface BindStaticRevisionPolicyPlan {
  readonly kind: "bind-static-revision-policy";
  readonly transitionId: TransitionId;
  readonly scopeKey: ScopeKey;
  readonly revision: PublicationActivationId;
  readonly activationEvidence: SharedLiveActivationEvidenceRef;
  readonly expectedAuthorityVersion: RowVersion;
  readonly expectedRevisionRowVersion: RowVersion;
  readonly expectedFence: FenceVersion;
  readonly policy: StaticRevisionPolicyRef;
  readonly commitAttemptId: CommitAttemptId;
}
export interface OperationSettlementProjection {
  readonly operation: {
    readonly nextPhase: OperationPhase;
    readonly nextActiveRecoveryAttempt: AttemptId | null;
    readonly nextRecoverySequence: number;
    readonly nextInitialSettlement: FrozenOutcomeSetRef | null;
    readonly nextLatestOutcome: LatestOutcomeRow;
    readonly nextRowVersion: RowVersion;
  };
  readonly attempt: {
    readonly nextPhase: OperationPhase;
    readonly nextRowVersion: RowVersion;
  };
}
export type OperationTransitionPlan =
  | {
      readonly kind: "begin-generation";
      readonly transitionId: TransitionId;
      readonly operationId: OperationId;
      readonly attemptId: AttemptId;
      readonly variantId: VariantId;
      readonly start: GenerationStartRef;
      readonly expectedFence: FenceVersion;
      readonly expectedVariantGenerationVersion: RowVersion | null;
      readonly nextGenerationOrdinal: GenerationOrdinal;
      readonly expectedAttemptVersion: RowVersion;
      readonly selectedPending?: SelectedStartCondition;
      readonly commitAttemptId: CommitAttemptId;
    }
  | {
      readonly kind: "admit-recovery";
      readonly transitionId: TransitionId;
      readonly operationId: OperationId;
      readonly attemptId: AttemptId;
      readonly recoverySequence: number;
      readonly expectedNextRecoverySequence: number;
      readonly nextRecoverySequence: number;
      readonly acceptedClock: AcceptedClockBinding;
      readonly wake: AdmissionWake;
      readonly expectedFence: FenceVersion;
      readonly expectedOperationVersion: RowVersion;
      readonly commitAttemptId: CommitAttemptId;
    }
  | {
      readonly kind: "takeover";
      readonly transitionId: TransitionId;
      readonly operationId: OperationId;
      readonly attemptId: AttemptId;
      readonly priorOwnerEpoch: RowVersion;
      readonly nextOwnerEpoch: RowVersion;
      readonly deliveryEvidence: ProviderHandoffEvidence;
      readonly expectedAttemptVersion: RowVersion;
      readonly commitAttemptId: CommitAttemptId;
    }
  | {
      readonly kind: "revoke-operation";
      readonly transitionId: TransitionId;
      readonly operationId: OperationId;
      readonly attemptId: AttemptId;
      readonly reason: "cutoff" | "policy";
      readonly expectedOperationVersion: RowVersion;
      readonly commitAttemptId: CommitAttemptId;
    }
  | {
      readonly kind: "timeout-attempt";
      readonly transitionId: TransitionId;
      readonly operationId: OperationId;
      readonly attemptId: AttemptId;
      readonly attemptKind: AttemptKind;
      readonly outcomes: FrozenOutcomeSetRef;
      readonly observedAt: PolicyInstant;
      readonly expectedOperationVersion: RowVersion;
      readonly expectedAttemptVersion: RowVersion;
      readonly projection: OperationSettlementProjection;
      readonly selectorActivationReceipt: TransitionReceipt | null;
      readonly commitAttemptId: CommitAttemptId;
    }
  | {
      readonly kind: "settle-initial";
      readonly transitionId: TransitionId;
      readonly operationId: OperationId;
      readonly attemptId: AttemptId;
      readonly outcomes: FrozenOutcomeSetRef;
      readonly settledAt: PolicyInstant;
      readonly expectedOperationVersion: RowVersion;
      readonly expectedAttemptVersion: RowVersion;
      readonly projection: OperationSettlementProjection;
      readonly selectorActivationReceipt: TransitionReceipt | null;
      readonly commitAttemptId: CommitAttemptId;
    }
  | {
      readonly kind: "settle-recovery";
      readonly transitionId: TransitionId;
      readonly operationId: OperationId;
      readonly attemptId: AttemptId;
      readonly outcomes: FrozenOutcomeSetRef;
      readonly settledAt: PolicyInstant;
      readonly expectedOperationVersion: RowVersion;
      readonly expectedAttemptVersion: RowVersion;
      readonly projection: OperationSettlementProjection;
      readonly selectorActivationReceipt: TransitionReceipt | null;
      readonly commitAttemptId: CommitAttemptId;
    }
  | {
      readonly kind: "schedule-publication-retry";
      readonly transitionId: TransitionId;
      readonly operationId: OperationId;
      readonly attemptId: AttemptId;
      readonly expectedRetryRowVersion: RowVersion;
      readonly expectedOperationVersion: RowVersion;
      readonly expectedFence: FenceVersion;
      readonly remainingAdditionalAttempts: number;
      readonly completedAdditionalAttempts: number;
      readonly nextRetryAt: EpochMs;
      readonly fixedDeadline: PolicyInstant;
      readonly reusableOutput: ProducerAssociationRef;
      readonly failureObservation: ProviderObservationRef;
      readonly commitAttemptId: CommitAttemptId;
    };
export interface ExternalStepStatePlan {
  readonly kind: "external-step-state";
  readonly transitionId: TransitionId;
  readonly stepId: ExternalStepId;
  readonly expectedRowVersion: RowVersion;
  readonly expectedFence: FenceVersion;
  readonly nextState: ExternalStepRow["state"];
  readonly armedAt: PolicyInstant | null;
  readonly handoffObservedAt: PolicyInstant | null;
  readonly receipt: ProviderReceiptRef | null;
  readonly observation: ProviderObservationRef | null;
  readonly commitAttemptId: CommitAttemptId;
}
export interface WakeMembershipPlan {
  readonly kind: "wake-membership";
  readonly transitionId: TransitionId;
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly envelope: WakeEnvelopeRef;
  readonly evidence: ProviderHandoffEvidence;
  readonly expectedFence: FenceVersion;
  readonly expectedOperationVersion: RowVersion;
  readonly commitAttemptId: CommitAttemptId;
}
export interface DeliveryDecisionPlan {
  readonly kind: "finish-delivery";
  readonly transitionId: TransitionId;
  readonly deliveryId: DeliveryId;
  readonly envelopeId: EnvelopeId;
  readonly decision: "ack-after-terminal" | "ack-after-successor-wake";
  readonly terminalReceipt: TransitionReceipt | CandidateTerminalReceipt | null;
  readonly successorWakeEvidence: ProviderHandoffEvidence | null;
}
export interface RetentionTransitionPlan {
  readonly kind: "retention";
  readonly transitionId: TransitionId;
  readonly operationId: OperationId;
  readonly expectedOperationVersion: RowVersion;
  readonly lookupUntil: PolicyInstant;
  readonly commitAttemptId: CommitAttemptId;
}
interface AuthorityReadInput {
  readonly plan: StrongAuthorityReadPlan;
}
export interface AuthorityReadProviderResult {
  readonly result:
    | { readonly kind: "page"; readonly page: StrongAuthorityReadPage }
    | { readonly kind: "wake-membership-page"; readonly page: WakeMembershipPage }
    | { readonly kind: "unavailable" };
}
export type AdmitOperationInput =
  | {
      readonly phase: "prepare-dispatch";
      readonly action: "apply" | "exclude";
      readonly plan: AuthorityCommitPlanRef;
      readonly exactPlanDigest: ReadDigest;
      readonly expectedPreparedMarkerVersion: RowVersion;
      readonly capabilities: AuthorityCommitCapabilities;
    }
  | {
      readonly phase: "dispatch-prepared";
      readonly facts: PreparedAuthorityDispatchFacts;
      readonly gate: AuthorityDispatchGate;
    };
export type AdmissionProviderResult =
  | PreparedAuthorityDispatchResult
  | AdmissionCommitResult
  | CommitResult;
export interface PayloadWriteInput {
  readonly plan: PayloadWritePlan;
}
export interface PayloadReadInput {
  readonly plan: PayloadReadPlan;
}
export interface PayloadReadProviderResult {
  readonly result: PayloadReadResult | { readonly kind: "unavailable" };
}
export interface PayloadWriteProviderResult {
  readonly result:
    | PayloadWriteResult
    | {
        readonly kind: "initialization-conflict";
        readonly winner: CandidateInitializationInspectionResult;
      }
    | { readonly kind: "initialization-write-unknown"; readonly retry: InitializationWriteRetry }
    | { readonly kind: "unavailable" };
}
export interface ReceivedDelivery {
  readonly localBrand: never;
}
export interface ReceivedDeliveryRecord {
  readonly execution: ActualExecutionContext;
  readonly scopeKey: ScopeKey;
  readonly queueUrl: string;
  readonly envelopeId: EnvelopeId;
  readonly queueStepId: ExternalStepId;
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly messageId: string;
  readonly receiptHandle: string;
  readonly sentAt: PolicyInstant;
  readonly receivedAt: PolicyInstant;
  readonly visibilityUntil: PolicyInstant;
  readonly queueProfileVersion: RowVersion;
  readonly candidateId: CandidateId | null;
  readonly candidateSequence: number | null;
  readonly candidateEnvelope: CandidateEnvelopeRef | null;
  readonly carrierSequence: number | null;
  readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
  readonly fixedDeadline: PolicyInstant | null;
}
export interface VercelDeliveryDecisionPlan {
  readonly kind: "finish-workflow-delivery";
  readonly deliveryId: DeliveryId;
  readonly envelopeId: EnvelopeId;
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly decision: "return-after-terminal" | "return-after-successor";
  readonly terminalReceipt: TransitionReceipt | CandidateTerminalReceipt | null;
  readonly successor: VercelHandoffEvidence | null;
  readonly membership: WakeEnvelopeRef | CandidateEnvelopeRef | null;
  readonly membershipVersion: RowVersion | null;
}
export type DeliveryFinishInput =
  | { readonly delivery: ReceivedDelivery; readonly plan: DeliveryDecisionPlan }
  | {
      readonly provider: "vercel";
      readonly delivery: VercelNativeDelivery;
      readonly completion: VercelCallbackCompletion;
      readonly plan: VercelDeliveryDecisionPlan;
      readonly configuration: StaticProviderConfiguration;
    };
export type DeliveryFinishResult =
  | { readonly kind: "finished"; readonly deliveryId: DeliveryId }
  | { readonly kind: "retained-for-retry"; readonly deliveryId: DeliveryId }
  | { readonly kind: "unknown"; readonly deliveryId: DeliveryId }
  | {
      readonly kind: "return-authorized";
      readonly provider: "vercel";
      readonly deliveryId: DeliveryId;
    }
  | {
      readonly kind: "workflow-retained-for-retry";
      readonly provider: "vercel";
      readonly deliveryId: DeliveryId;
      readonly reason: "unknown" | "unavailable" | "conflict";
    };
export type QueueSendInput =
  | {
      readonly phase: "inspect-profile";
      readonly scopeKey: ScopeKey;
      readonly envelopeId: EnvelopeId;
      readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
      readonly operationDeadline: PolicyInstant | null;
      readonly requiredDurableUntil: PolicyInstant | null;
    }
  | {
      readonly phase: "initial-candidate";
      readonly scopeKey: ScopeKey;
      readonly stepId: ExternalStepId;
      readonly envelope: QueueDeliveryEnvelopeRef;
      readonly deliveryContent: QueueDeliveryEnvelope;
      readonly envelopeId: EnvelopeId;
      readonly operationId: OperationId;
      readonly attemptId: AttemptId;
      readonly profile: QueueDurabilityProfile;
      readonly handoffCheck: FreshHandoffObservation;
      readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
      readonly operationDeadline: PolicyInstant | null;
      readonly requiredDurableUntil: PolicyInstant | null;
    }
  | {
      readonly phase: "accepted-continuation";
      readonly scopeKey: ScopeKey;
      readonly stepId: ExternalStepId;
      readonly envelope: QueueDeliveryEnvelopeRef;
      readonly deliveryContent: QueueDeliveryEnvelope;
      readonly envelopeId: EnvelopeId;
      readonly operationId: OperationId;
      readonly attemptId: AttemptId;
      readonly profile: QueueDurabilityProfile;
      readonly handoffCheck: FreshHandoffObservation;
      readonly regenerationRequestAnchor: null;
      readonly operationDeadline: PolicyInstant;
      readonly requiredDurableUntil: PolicyInstant;
    }
  | { readonly phase: "inspect-workflow-profile"; readonly scopeKey: ScopeKey }
  | {
      readonly phase: "initial-workflow-candidate";
      readonly scopeKey: ScopeKey;
      readonly stepId: ExternalStepId;
      readonly envelope: QueueDeliveryEnvelopeRef;
      readonly deliveryContent: QueueDeliveryEnvelope;
      readonly profile: VercelWorkflowCarrierProfile;
      readonly handoffCheck: FreshHandoffObservation;
      readonly regenerationRequestAnchor: RegenerationRequestAnchorRef | null;
      readonly operationDeadline: PolicyInstant | null;
    }
  | {
      readonly phase: "observe-workflow-successor";
      readonly delivery: VercelNativeDelivery;
      readonly completion: VercelCallbackCompletion;
      readonly expectedEnvelope: QueueDeliveryEnvelopeRef;
      readonly expectedMembership: WakeEnvelopeRef | CandidateEnvelopeRef;
      readonly expectedMembershipVersion: RowVersion;
    };
export type QueueSendResult =
  | { readonly kind: "profile"; readonly observation: QueueDurabilityObservation }
  | {
      readonly kind: "confirmed";
      readonly receipt: ProviderReceiptRef;
      readonly evidence: ProviderHandoffEvidence;
    }
  | { readonly kind: "workflow-profile"; readonly observation: VercelWorkflowProfileObservation }
  | {
      readonly kind: "workflow-start-confirmed";
      readonly receipt: ProviderReceiptRef;
      readonly evidence: VercelHandoffEvidence;
    }
  | {
      readonly kind: "workflow-successor-confirmed";
      readonly receipt: ProviderReceiptRef;
      readonly evidence: VercelHandoffEvidence;
    }
  | { readonly kind: "unknown"; readonly envelopeId: EnvelopeId }
  | { readonly kind: "unavailable" };
export type DoAlarmTransactionInput =
  | {
      readonly phase: "prepare-dispatch";
      readonly action: "apply" | "exclude";
      readonly plan: AuthorityCommitPlanRef;
      readonly exactPlanDigest: ReadDigest;
      readonly expectedPreparedMarkerVersion: RowVersion;
      readonly capabilities: AuthorityCommitCapabilities;
    }
  | {
      readonly phase: "dispatch-prepared";
      readonly facts: PreparedAuthorityDispatchFacts;
      readonly gate: AuthorityDispatchGate;
    };
export interface CommittedAlarmWake {
  readonly membership: WakeMembership;
  readonly scheduleVersion: RowVersion;
  readonly alarmAt: EpochMs;
}
export interface DoAlarmAppliedResultRecord {
  readonly context: ActualExecutionContext;
  readonly preparedDispatchId: string;
  readonly plan: AuthorityCommitPlanRef;
  readonly exactPlanDigest: ReadDigest;
  readonly receipt: AppliedCommitReceipt;
  readonly wakeEffect: CommittedAlarmWake;
}
export type DoAlarmAppliedResultRecords = WeakMap<object, DoAlarmAppliedResultRecord>;
export type DoAlarmTransactionResult =
  | { readonly kind: "prepared"; readonly facts: PreparedAuthorityDispatchFacts }
  | {
      readonly kind: "applied";
      readonly scheduleVersion: RowVersion;
      readonly alarmAt: EpochMs | null;
      readonly admission: AdmissionCommitResult | null;
      readonly commit: AppliedCommitResult | null;
      readonly receipt: AppliedCommitReceipt;
      readonly wakeEffect: CommittedAlarmWake | null;
    }
  | {
      readonly kind: "excluded";
      readonly scheduleVersion: RowVersion;
      readonly alarmAt: EpochMs | null;
      readonly receipt: CommitExclusionReceipt;
      readonly wakeEffect: null;
    }
  | { readonly kind: "conflict"; readonly scheduleVersion: RowVersion }
  | { readonly kind: "unavailable" }
  | { readonly kind: "unknown"; readonly commitAttemptId: CommitAttemptId };
export type CommittedAlarmWakeResult = Extract<
  DoAlarmTransactionResult,
  { readonly kind: "applied" }
> & { readonly wakeEffect: CommittedAlarmWake };
export type ArtifactUploadInput =
  | (ProviderActionInput & {
      readonly phase: "write-origin-object";
      readonly body: DocumentBodyRef | NavigationBodyRef;
      readonly bodyBytes: Uint8Array;
      readonly originKey: ProviderObjectKey;
      readonly metadata: ProducerMetadataBytes;
      readonly ifNoneMatch: "*";
    })
  | {
      readonly phase: "verify-origin-object";
      readonly body: DocumentBodyRef | NavigationBodyRef;
      readonly originKey: ProviderObjectKey;
      readonly expectedDigest: ReadDigest;
      readonly expectedByteLength: number;
    };
export type ArtifactUploadResult =
  | { readonly kind: "confirmed"; readonly receipt: ProviderReceiptRef }
  | { readonly kind: "verified"; readonly receipt: ProviderReceiptRef }
  | { readonly kind: "unknown"; readonly objectKey: ProviderObjectKey }
  | { readonly kind: "unavailable" };
export type ProviderPurgeInput =
  | (ProviderActionInput & {
      readonly provider: "aws";
      readonly exactTargets: readonly string[];
      readonly callerReference: string;
      readonly batchDigest: ReadDigest;
    })
  | (ProviderActionInput & {
      readonly provider: "cloudflare";
      readonly exactTargets: readonly string[];
      readonly batchDigest: ReadDigest;
    })
  | (ProviderActionInput & {
      readonly provider: "vercel";
      readonly exactTargets: readonly string[];
      readonly batchDigest: ReadDigest;
    });
export type ProviderPurgeResult =
  | { readonly kind: "accepted"; readonly receipt: ProviderReceiptRef }
  | { readonly kind: "completed"; readonly receipt: ProviderReceiptRef }
  | { readonly kind: "unknown"; readonly stepId: ExternalStepId }
  | { readonly kind: "unavailable" };
export interface ProviderCommandResultMap {
  authorityRead: AuthorityReadProviderResult;
  authorityTransition: AuthorityTransitionProviderResult;
  admitOperation: AdmissionProviderResult;
  payloadWrite: PayloadWriteProviderResult;
  payloadRead: PayloadReadProviderResult;
  queueSend: QueueSendResult;
  deliveryFinish: DeliveryFinishResult;
  doAlarmTransaction: DoAlarmTransactionResult;
  artifactUpload: ArtifactUploadResult;
  providerPurge: ProviderPurgeResult;
}
export type StaticProviderCommandMap = {
  readonly [K in keyof ProviderCommandResultMap]: {
    readonly input: K extends "authorityRead"
      ? AuthorityReadInput
      : K extends "authorityTransition"
        ? AuthorityTransitionInput
        : K extends "admitOperation"
          ? AdmitOperationInput
          : K extends "payloadWrite"
            ? PayloadWriteInput
            : K extends "payloadRead"
              ? PayloadReadInput
              : K extends "queueSend"
                ? QueueSendInput
                : K extends "deliveryFinish"
                  ? DeliveryFinishInput
                  : K extends "doAlarmTransaction"
                    ? DoAlarmTransactionInput
                    : K extends "artifactUpload"
                      ? ArtifactUploadInput
                      : ProviderPurgeInput;
    readonly result: ProviderCommandResultMap[K];
  };
};
export type ProviderCommand = keyof StaticProviderCommandMap;
export type ProviderInput<K extends ProviderCommand> = StaticProviderCommandMap[K]["input"];
export type ProviderValue<K extends ProviderCommand> = StaticProviderCommandMap[K]["result"];

export interface StaticProviderConfiguration {
  readonly schemaVersion: 1;
  readonly applicationId: string;
  readonly publicationId: string;
  readonly partitionId: string;
  readonly publicationRevision: PublicationActivationId;
  readonly resources:
    | {
        readonly provider: "aws";
        readonly authorityRegion: string;
        readonly dynamodbTableName: string;
        readonly sqsQueueUrl: string;
        readonly artifactBucketName: string;
        readonly cloudFrontDistributionId: string;
        readonly lambdaAtEdgeFunctionVersionArn: string;
        readonly regionalWorkerFunctionArn: string;
      }
    | {
        readonly provider: "cloudflare";
        readonly accountId: string;
        readonly workerName: string;
        readonly durableObjectClassName: string;
        readonly durableObjectNamespaceId: string;
        readonly r2BucketName: string;
      }
    | VercelStaticResources;
}

/** Private selected-regeneration authority records. These types do not establish an applied decision. */
export type SelectedPendingAddress = {
  readonly scopeKey: ScopeKey;
  readonly revision: PublicationActivationId;
  readonly selectedRow: StaticSelectedRowRef;
  readonly compatibilityDigest: ReadDigest;
};
export interface SelectedCompatibilityV1 {
  readonly version: 1;
  readonly selectedRow: StaticSelectedRowRef;
  readonly pageId: PageId;
  readonly selectedPlanDigest: ReadDigest;
  readonly installedProducerCaptureDigest: ReadDigest;
  readonly installedConfigurationDigest: ReadDigest;
  readonly agePolicy: ResolvedAgeStalePolicy;
  readonly freshness: FreshnessChoice;
  readonly requiredPurge: PurgeRequirement;
  readonly generationBudget: ResolvedGenerationBudget;
  readonly retryBudget: ResolvedPublicationRetryBudget;
}
export interface SelectedElectionProposalV1 {
  readonly version: 1;
  readonly address: SelectedPendingAddress;
  readonly compatibility: SelectedCompatibilityRef;
  readonly key: KeyAddress;
  readonly intent: CanonicalIntentRef;
  readonly manifest: SelectorManifestRef;
  readonly initializerTemplate: Omit<
    CandidateInitializationRecord,
    "selectedDecision" | "replacement"
  >;
  readonly originalReplacement: SelectedOriginalKeyBasis;
  readonly anchor: RegenerationRequestAnchor;
  readonly expectedRevisionVersion: RowVersion;
  readonly proposedAt: PolicyInstant;
  readonly fixedDeadline: PolicyInstant;
  readonly proposalId: string;
  readonly electionTransitionId: TransitionId;
  readonly electionCommitAttemptId: CommitAttemptId;
}
export interface SelectedElectionBinding {
  readonly address: SelectedPendingAddress;
  readonly decisionId: string;
  readonly proposal: SelectedElectionProposalRef;
  readonly electionCommitAttemptId: CommitAttemptId;
  readonly winnerOperationId: OperationId;
}
export interface SelectedPendingCondition {
  readonly binding: SelectedElectionBinding;
  readonly expectedRowVersion: RowVersion;
  readonly expectedState: "pending";
  readonly expectedPreCandidateClosureVersion: null;
}
export type SelectedPublicationRelease =
  | { readonly kind: "no-predecessor"; readonly expectedGenerationVersion: null }
  | { readonly kind: "no-publication-fenced"; readonly proof: NoPublicationFenceReceipt }
  | {
      readonly kind: "excluded-before-arm";
      readonly predecessorStart: GenerationStartRef;
      readonly stepId: ExternalStepId;
      readonly excludedStepVersion: RowVersion;
      readonly exclusionReceipt: TransitionReceipt;
    }
  | {
      readonly kind: "observed-terminal";
      readonly predecessorStart: GenerationStartRef;
      readonly stepId: ExternalStepId;
      readonly stepVersion: RowVersion;
      readonly observation: ProviderObservationRef;
    }
  | {
      readonly kind: "provider-safe-takeover";
      readonly predecessorStart: GenerationStartRef;
      readonly stepId: ExternalStepId;
      readonly stepVersion: RowVersion;
      readonly proof: ProviderObservationRef;
    };
export interface SelectedStartCondition extends SelectedPendingCondition {
  readonly release: SelectedPublicationRelease;
}
export type SelectedPredecessor =
  | { readonly kind: "no-generation"; readonly expectedGenerationVersion: null }
  | {
      readonly kind: "generation";
      readonly start: GenerationStartRef;
      readonly generationVersion: RowVersion;
      readonly operationId: OperationId;
      readonly attemptId: AttemptId;
      readonly ownerEpoch: RowVersion;
      readonly publicationStepId: ExternalStepId;
      readonly observedStepVersion: RowVersion | null;
    };
export interface SelectedPendingRow {
  readonly address: SelectedPendingAddress;
  readonly compatibility: SelectedCompatibilityRef;
  readonly binding: SelectedElectionBinding;
  readonly winnerCandidateId: CandidateId;
  readonly winnerAttemptId: AttemptId;
  readonly anchor: RegenerationRequestAnchor;
  readonly anchorRef: RegenerationRequestAnchorRef | null;
  readonly predecessor: SelectedPredecessor;
  readonly previousSlot: SelectedSlotPrior | null;
  readonly rowVersion: RowVersion;
  readonly state:
    | { readonly kind: "pending" }
    | {
        readonly kind: "started";
        readonly start: GenerationStartRef;
        readonly beginCommitAttemptId: CommitAttemptId;
      }
    | { readonly kind: "terminal"; readonly terminal: SelectedTerminalEvidence };
}
export type SelectedTerminalEvidence =
  | {
      readonly kind: "pre-initialization-expired";
      readonly closure: SelectedPreCandidateClosureReceipt;
    }
  | { readonly kind: "candidate-expired"; readonly terminal: CandidateTerminalReceipt }
  | {
      readonly kind: "operation-terminal";
      readonly operationId: OperationId;
      readonly attemptId: AttemptId;
      readonly terminalReceipt: TransitionReceipt;
      readonly initialSettlement: FrozenOutcomeSetRef;
      readonly wakeRetired: boolean;
      readonly wakeReceipt: TransitionReceipt | CandidateMutationReceipt | null;
    };
export interface SelectedReservedKeyAssociationRow {
  readonly kind: "selected-reserved";
  readonly key: KeyAddress;
  readonly keyEpoch: KeyEpoch;
  readonly canonicalIntent: CanonicalIntentRef;
  readonly canonicalIntentDigest: ReadDigest;
  readonly binding: SelectedElectionBinding;
  readonly submissionObservation: PolicyInstant;
  readonly rowVersion: RowVersion;
}
export interface SelectedJoinedKeyAssociationRow {
  readonly kind: "selected-join";
  readonly key: KeyAddress;
  readonly keyEpoch: KeyEpoch;
  readonly canonicalIntent: CanonicalIntentRef;
  readonly canonicalIntentDigest: ReadDigest;
  readonly binding: SelectedElectionBinding;
  readonly submissionObservation: PolicyInstant;
  readonly joinCommitAttemptId: CommitAttemptId;
  readonly lookupUntil: PolicyInstant | null;
  readonly rowVersion: RowVersion;
}
export interface SelectedClosedKeyAssociationRow {
  readonly kind: "selected-closed";
  readonly key: KeyAddress;
  readonly keyEpoch: KeyEpoch;
  readonly canonicalIntent: CanonicalIntentRef;
  readonly canonicalIntentDigest: ReadDigest;
  readonly binding: SelectedElectionBinding;
  readonly submissionObservation: PolicyInstant;
  readonly terminalCommitAttemptId: CommitAttemptId;
  readonly rowVersion: RowVersion;
}
export type SelectedOriginalKeyBasis =
  | { readonly kind: "original"; readonly base: ExistingCandidateReplacementCondition }
  | {
      readonly kind: "closed-selected";
      readonly key: KeyAddress;
      readonly expectedKeyVersion: RowVersion;
      readonly expectedKeyEpoch: KeyEpoch;
      readonly previousBinding: SelectedElectionBinding;
      readonly terminal: SelectedPreCandidateClosureReceipt | SelectedTerminalReceipt;
      readonly previousCandidate: CandidateHistoryLink | null;
    };
export interface SelectedReservationCondition {
  readonly kind: "selected-reservation";
  readonly binding: SelectedElectionBinding;
  readonly electionReceipt: SelectedPendingReceipt;
  readonly key: KeyAddress;
  readonly expectedReservationVersion: RowVersion;
  readonly expectedReservationEpoch: KeyEpoch;
  readonly originalBase: SelectedOriginalKeyBasis;
  readonly priorInitializationClosure: InitializationClosureReceipt | null;
}
export type SelectedTerminalKeyEffect =
  | {
      readonly kind: "close-reservation";
      readonly key: KeyAddress;
      readonly expectedVersion: RowVersion;
      readonly nextVersion: RowVersion;
      readonly expectedEpoch: KeyEpoch;
      readonly binding: SelectedElectionBinding;
    }
  | {
      readonly kind: "accepted-key-unchanged";
      readonly key: KeyAddress;
      readonly expectedVersion: RowVersion;
      readonly expectedEpoch: KeyEpoch;
      readonly operationId: OperationId;
    };
export interface SelectedSlotPrior {
  readonly binding: SelectedElectionBinding;
  readonly decision: SelectedPendingReceipt;
  readonly disposition:
    | { readonly kind: "started"; readonly start: TransitionReceipt }
    | {
        readonly kind: "terminal";
        readonly terminal: SelectedTerminalReceipt | SelectedPreCandidateClosureReceipt;
      };
}
export type SelectedTerminalSlotEffect =
  | {
      readonly kind: "current-slot";
      readonly expectedVersion: RowVersion;
      readonly nextVersion: RowVersion;
      readonly expectedState: "pending" | "started";
    }
  | {
      readonly kind: "superseded-slot";
      readonly currentBinding: SelectedElectionBinding;
      readonly expectedCurrentVersion: RowVersion;
      readonly lineage: readonly SelectedSlotPrior[];
    };
export type SelectedTerminalCurrentness =
  | {
      readonly kind: "candidate";
      readonly expectedCandidateVersion: RowVersion;
      readonly expectedCandidateState: "excluded";
      readonly expectedClosureVersion: RowVersion;
      readonly expectedWakeRetired: true;
    }
  | {
      readonly kind: "operation";
      readonly operationId: OperationId;
      readonly attemptId: AttemptId;
      readonly expectedOperationVersion: RowVersion;
      readonly expectedAttemptVersion: RowVersion;
      readonly expectedOwnerEpoch: RowVersion;
    };
export interface SelectedTerminalPlan {
  readonly kind: "terminalize-selected-pending";
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
  readonly binding: SelectedElectionBinding;
  readonly slotEffect: SelectedTerminalSlotEffect;
  readonly currentness: SelectedTerminalCurrentness;
  readonly evidence: Exclude<
    SelectedTerminalEvidence,
    { readonly kind: "pre-initialization-expired" }
  >;
  readonly keyEffect: SelectedTerminalKeyEffect;
  readonly expectedFence: FenceVersion;
  readonly expectedRevisionVersion: RowVersion;
  readonly resolutionSequence: number;
  readonly supersedes: CommitExclusionReceipt | null;
}
export interface SelectedTerminalReceipt {
  readonly kind: "selected-terminal";
  readonly receipt: TransitionReceipt;
  readonly binding: SelectedElectionBinding;
  readonly slotResult:
    | { readonly kind: "closed-current"; readonly resultingVersion: RowVersion }
    | {
        readonly kind: "recorded-superseded";
        readonly currentBinding: SelectedElectionBinding;
        readonly currentVersion: RowVersion;
      };
  readonly key: KeyAddress;
  readonly keyRowVersion: RowVersion;
  readonly evidence: Exclude<
    SelectedTerminalEvidence,
    { readonly kind: "pre-initialization-expired" }
  >;
}
export interface PublicationFenceBinding {
  readonly predecessorStart: GenerationStartRef;
  readonly publicationStepId: ExternalStepId;
  readonly fenceCommitAttemptId: CommitAttemptId;
  readonly resultingFence: FenceVersion;
}
export type NoPublicationPriorTerminal =
  | {
      readonly kind: "settled";
      readonly receipt: TransitionReceipt;
      readonly initialSettlement: FrozenOutcomeSetRef;
    }
  | { readonly kind: "revoked"; readonly receipt: TransitionReceipt };
export type NoPublicationPreparationFence =
  | {
      readonly kind: "marker-absent";
      readonly commitAttemptId: CommitAttemptId;
      readonly expectedMarkerVersion: null;
    }
  | { readonly kind: "marker-excluded"; readonly receipt: CommitExclusionReceipt };
export interface NoPublicationFencePlan {
  readonly kind: "fence-selected-no-publication";
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
  readonly selected: SelectedPendingCondition;
  readonly predecessorStart: GenerationStartRef;
  readonly predecessorOperationId: OperationId;
  readonly predecessorAttemptId: AttemptId;
  readonly expectedOperationVersion: RowVersion;
  readonly expectedAttemptVersion: RowVersion;
  readonly expectedOwnerEpoch: RowVersion;
  readonly expectedGenerationVersion: RowVersion;
  readonly expectedRevisionVersion: RowVersion;
  readonly publicationStepId: ExternalStepId;
  readonly expectedPublicationStepVersion: null;
  readonly preparation: NoPublicationPreparationFence;
  readonly priorTerminal: NoPublicationPriorTerminal;
  readonly expectedFence: FenceVersion;
  readonly nextFence: FenceVersion;
  readonly nextAttemptVersion: RowVersion;
  readonly resolutionSequence: number;
  readonly supersedes: CommitExclusionReceipt | null;
}
export interface NoPublicationFenceReceipt {
  readonly kind: "selected-no-publication-fenced";
  readonly receipt: TransitionReceipt;
  readonly predecessorStart: GenerationStartRef;
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly publicationStepId: ExternalStepId;
  readonly preparationCommitAttemptId: CommitAttemptId;
  readonly predecessorGenerationVersion: RowVersion;
  readonly fencedAttemptVersion: RowVersion;
  readonly priorFence: FenceVersion;
  readonly resultingFence: FenceVersion;
}
export interface PublicationPreparationGuard {
  readonly operationId: OperationId;
  readonly attemptId: AttemptId;
  readonly expectedOperationVersion: RowVersion;
  readonly expectedAttemptVersion: RowVersion;
  readonly expectedOwnerEpoch: RowVersion;
  readonly expectedPublicationFence: null;
}
export interface SelectedDecisionConditions {
  readonly address: SelectedPendingAddress;
  readonly compatibility: SelectedCompatibilityRef;
  readonly proposal: SelectedElectionProposalRef;
  readonly expectedPendingVersion: RowVersion | null;
  readonly expectedRevisionVersion: RowVersion;
  readonly expectedFence: FenceVersion;
  readonly expectedStaticPolicy: StaticRevisionPolicyBinding;
  readonly originalKeyBasis: SelectedOriginalKeyBasis;
  readonly previousSlot: SelectedSlotPrior | null;
  readonly submissionObservation: PolicyInstant;
  readonly expectedCallerKeyVersion: RowVersion | null;
  readonly expectedCallerKeyEpoch: KeyEpoch | null;
  readonly nextCallerKeyVersion: RowVersion;
  readonly nextCallerKeyEpoch: KeyEpoch;
  readonly nextPendingVersion: RowVersion;
  readonly expectedCandidate: CandidateHistoryLink | null;
  readonly expectedInitializationClosureVersion: null;
  readonly expectedPreCandidateClosureVersion: null;
  readonly physicalAttempt: number;
  readonly supersedes: CommitExclusionReceipt | null;
  readonly predecessor: SelectedPredecessor;
}
export interface SelectedTerminalIdentity {
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
}
export interface NoPublicationFenceIdentity {
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
}
export type SelectedPendingDecisionPlan =
  | {
      readonly kind: "elect-selected-pending";
      readonly transitionId: TransitionId;
      readonly commitAttemptId: CommitAttemptId;
      readonly conditions: SelectedDecisionConditions;
      readonly binding: SelectedElectionBinding;
      readonly initializerTemplate: Omit<
        CandidateInitializationRecord,
        "selectedDecision" | "replacement"
      >;
      readonly originalReplacement: SelectedOriginalKeyBasis;
      readonly anchor: RegenerationRequestAnchor;
    }
  | {
      readonly kind: "join-selected-pending";
      readonly transitionId: TransitionId;
      readonly commitAttemptId: CommitAttemptId;
      readonly conditions: SelectedDecisionConditions;
      readonly winner: SelectedElectionBinding;
      readonly electionReceipt: SelectedPendingReceipt;
      readonly winnerRowVersion: RowVersion;
      readonly callerIntent: CanonicalIntentRef;
      readonly callerKey: KeyAddress;
    };
export interface SelectedPreCandidateClosureRow {
  readonly scopeKey: ScopeKey;
  readonly proposal: SelectedElectionProposalRef;
  readonly proposalId: string;
  readonly electionCommitAttemptId: CommitAttemptId;
  readonly fixedDeadline: PolicyInstant;
  readonly observedAt: PolicyInstant;
  readonly terminalCommitAttemptId: CommitAttemptId;
  readonly rowVersion: RowVersion;
}
export type SelectedElectionMarkerFence =
  | {
      readonly kind: "absent";
      readonly commitAttemptId: CommitAttemptId;
      readonly expectedMarkerVersion: null;
    }
  | { readonly kind: "excluded"; readonly receipt: CommitExclusionReceipt }
  | { readonly kind: "applied"; readonly receipt: SelectedPendingReceipt };
export type SelectedCreateMarkerFence =
  | {
      readonly kind: "absent";
      readonly commitAttemptId: CommitAttemptId;
      readonly expectedMarkerVersion: null;
    }
  | { readonly kind: "excluded"; readonly receipt: CommitExclusionReceipt };
export interface CloseSelectedPreCandidatePlan {
  readonly kind: "close-selected-pre-candidate";
  readonly transitionId: TransitionId;
  readonly commitAttemptId: CommitAttemptId;
  readonly proposal: SelectedElectionProposalRef;
  readonly observedAt: PolicyInstant;
  readonly fixedDeadline: PolicyInstant;
  readonly election: SelectedElectionMarkerFence;
  readonly resolutionSequence: number;
  readonly excludedPriorClosures: readonly CommitExclusionReceipt[];
  readonly expectedClosureVersion: null;
  readonly expectedPendingVersion: RowVersion | null;
  readonly expectedKeyVersion: RowVersion | null;
  readonly expectedCandidate: CandidateHistoryLink | null;
  readonly keyEffect:
    | { readonly kind: "no-reservation" }
    | Extract<SelectedTerminalKeyEffect, { readonly kind: "close-reservation" }>;
  readonly createMarker: SelectedCreateMarkerFence;
  readonly expectedRevisionVersion: RowVersion;
  readonly expectedFence: FenceVersion;
}
export interface SelectedPendingReceipt {
  readonly kind: "selected-elect" | "selected-join";
  readonly receipt: TransitionReceipt;
  readonly address: SelectedPendingAddress;
  readonly binding: SelectedElectionBinding;
  readonly pendingRowVersion: RowVersion;
  readonly key: KeyAddress;
  readonly keyRowVersion: RowVersion;
  readonly keyEpoch: KeyEpoch;
  readonly proposal: SelectedElectionProposalRef;
  readonly submissionObservation: PolicyInstant;
}
/** Positive selected begin transition; only an applied provider transaction issues this receipt. */
export interface SelectedBeginReceipt {
  readonly kind: "selected-begin";
  readonly receipt: TransitionReceipt;
  readonly binding: SelectedElectionBinding;
  readonly pendingRowVersion: RowVersion;
  readonly start: GenerationStartRef;
  readonly variantVersion: RowVersion;
}
export interface SelectedPreCandidateClosureReceipt {
  readonly kind: "selected-pre-candidate-closed";
  readonly row: SelectedPreCandidateClosureRow;
  readonly receipt: TransitionReceipt;
}
