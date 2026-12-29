import {
  configuredStaticScopeFor,
  staticAuthorityPayloadCodec,
  staticAuthorityPolicy,
} from "hesperia/runtime";
import type * as RuntimeApi from "hesperia/runtime";
import type { NativeModuleRuntimeV1 } from "hesperia/runtime";
import { isCurrentFilesystemCheckedVisitorRow } from "./server-request.ts";

type Runtime = NativeModuleRuntimeV1;
type Configuration = Parameters<Runtime["issueConfiguredProviderInstallation"]>[2];
type Driver = Parameters<Runtime["issueConfiguredProviderInstallation"]>[3];
type ProviderCommand = Exclude<keyof Driver, "configuration">;
type ProviderInput<K extends ProviderCommand> = RuntimeApi.StaticProviderCommandMap[K]["input"];
type ProviderValue<K extends ProviderCommand> = RuntimeApi.StaticProviderCommandMap[K]["result"];
type Context = ReturnType<Runtime["actualExecutionContextFor"]>;

type ProviderInvocationUse<K extends ProviderCommand> = Omit<
  ReturnType<Runtime["invokeProviderOperation"]>["use"],
  "command"
> & { readonly command: K };
type Invocation<K extends ProviderCommand> = {
  readonly command: K;
  readonly result: Promise<ProviderValue<K>>;
  readonly retired: Promise<void>;
  readonly use: ProviderInvocationUse<K>;
};

function invokeProviderOperation<K extends ProviderCommand>(
  runtime: Runtime,
  context: Context,
  command: K,
  input: ProviderInput<K>,
): Invocation<K> {
  return runtime.invokeProviderOperation(context, command, input);
}

type ProducerOutputBuildInput = Parameters<typeof staticAuthorityPolicy.prepareProducerOutputs>[1];
type PublishedArtifactWriteEvidence = ProducerOutputBuildInput["documentWrite"];
type PayloadKind = RuntimeApi.PayloadKind;
type PayloadRef<K extends PayloadKind> = RuntimeApi.SealedPayloadRef<K>;
type PayloadContent<K extends PayloadKind> = RuntimeApi.PayloadContentMap[K];
type AuthorityRow = RuntimeApi.AuthorityRow;
type AuthorityQuery = RuntimeApi.AuthorityQuery;
type StrongReadPlan = RuntimeApi.StrongAuthorityReadPlan;
type MatchedIntents = Parameters<
  typeof staticAuthorityPolicy.issueCompleteAuthorityReadToken
>[1]["matchingIntents"];
type MatchedIntent = MatchedIntents[number];
type MatchedSelector = MatchedIntent["entries"][number];
type FreshHandoffCheck = Parameters<typeof staticAuthorityPolicy.validateFreshHandoffAtCallsite>[1];
type ServingInput = Parameters<typeof staticAuthorityPolicy.decideServing>[0];

type SelectedCandidatePolicyInput = Parameters<
  typeof staticAuthorityPolicy.prepareSelectedCandidateCreation
>[0];
type SelectedCandidateObservedRead<K extends "authorityRead" | "payloadRead"> =
  K extends "payloadRead"
    ? SelectedCandidatePolicyInput["proposalRead"]
    : SelectedCandidatePolicyInput["markerRead"];
type SelectedCandidateReadInvocations = {
  readonly proposalRead: Invocation<"payloadRead">;
  readonly electionPlanRead: Invocation<"payloadRead">;
  readonly selectedRowRead: Invocation<"payloadRead">;
  readonly compatibilityRead: Invocation<"payloadRead">;
  readonly intentRead: Invocation<"payloadRead">;
  readonly manifestRead: Invocation<"payloadRead">;
  readonly selectorRead: Invocation<"payloadRead">;
  readonly keyBytesRead: Invocation<"payloadRead">;
  readonly markerRead: Invocation<"authorityRead">;
  readonly pendingRead: Invocation<"authorityRead">;
  readonly reservationRead: Invocation<"authorityRead">;
  readonly closureRead: Invocation<"authorityRead">;
  readonly revisionRead: Invocation<"authorityRead">;
  readonly candidateRead: Invocation<"authorityRead">;
  readonly initializationClosureRead: Invocation<"authorityRead">;
};
type SelectedCandidatePreparationInput = Omit<
  SelectedCandidatePolicyInput,
  "context" | keyof SelectedCandidateReadInvocations
> &
  SelectedCandidateReadInvocations;

export interface NativeSqsRecord {
  readonly eventSourceArn: string;
  readonly messageId: string;
  readonly receiptHandle: string;
  readonly body: string;
  readonly sentAt: RuntimeApi.PolicyInstant;
}

export interface NativeQueueMessageBody {
  readonly envelopeRef: RuntimeApi.QueueDeliveryEnvelopeRef;
  readonly envelopeId: RuntimeApi.EnvelopeId;
  readonly stepId: RuntimeApi.ExternalStepId;
  readonly carrierSequence: number;
}

export interface ReceivedDeliveryMintInput {
  readonly event: NativeSqsRecord;
  readonly body: NativeQueueMessageBody;
  readonly payload: VerifiedDeliveryPayload;
  readonly profile: RuntimeApi.QueueDurabilityProfile;
  readonly receivedAt: RuntimeApi.PolicyInstant;
  readonly visibilityUntil: RuntimeApi.PolicyInstant;
}

export type VerifiedDeliveryPayload =
  | {
      readonly kind: "candidate";
      readonly initialization: Extract<
        RuntimeApi.PayloadContentReadResult,
        { readonly kind: "candidate-initialization" }
      >;
      readonly envelope: Extract<
        RuntimeApi.PayloadContentReadResult,
        { readonly kind: "queue-delivery-envelope" }
      >;
      readonly target: Extract<
        RuntimeApi.PayloadContentReadResult,
        { readonly kind: "admission-candidate" }
      >;
      readonly regenerationRequestAnchor: Extract<
        RuntimeApi.PayloadContentReadResult,
        { readonly kind: "regeneration-request-anchor" }
      > | null;
    }
  | {
      readonly kind: "accepted-wake";
      readonly envelope: Extract<
        RuntimeApi.PayloadContentReadResult,
        { readonly kind: "queue-delivery-envelope" }
      >;
      readonly target: Extract<
        RuntimeApi.PayloadContentReadResult,
        { readonly kind: "wake-envelope" }
      >;
    };

export type ReceivedDeliveryMintResult =
  | { readonly kind: "issued"; readonly delivery: RuntimeApi.ReceivedDelivery }
  | {
      readonly kind: "mismatch";
      readonly reason:
        | "wrong-context"
        | "wrong-queue"
        | "body-envelope-mismatch"
        | "payload-kind-mismatch";
    }
  | { readonly kind: "unavailable" };

export type CompleteViewResult =
  | {
      readonly kind: "complete";
      readonly view: RuntimeApi.CompleteAuthorityView;
      readonly token: RuntimeApi.CompleteAuthorityReadToken;
    }
  | {
      readonly kind: "candidate-not-current";
      readonly currentGenerationStart: RuntimeApi.GenerationStartRef;
    }
  | { readonly kind: "generation-not-started" }
  | { readonly kind: "cutoff" }
  | { readonly kind: "changed-during-read" }
  | { readonly kind: "unavailable" };

export type ServingViewResult =
  | {
      readonly kind: "complete";
      readonly view: RuntimeApi.ServingAuthorityView;
      readonly token: RuntimeApi.ServingAuthorityReadToken;
      readonly decisionInput: ServingInput;
    }
  | {
      readonly kind: "no-current-artifact";
      readonly observedAt: RuntimeApi.PolicyInstant;
      readonly fence: RuntimeApi.FenceVersion;
    }
  | {
      readonly kind: "cutoff";
      readonly observedAt: RuntimeApi.PolicyInstant;
      readonly fence: RuntimeApi.FenceVersion;
    }
  | { readonly kind: "changed-during-read" }
  | { readonly kind: "unavailable" };

export type ServingDecisionResult =
  | {
      readonly kind: "serve";
      readonly artifactSet: RuntimeApi.CompleteArtifactSet;
      readonly cacheKey: string;
      readonly staleEligibleUntil: RuntimeApi.PolicyInstant | null;
      readonly decisionInput: ServingInput;
    }
  | { readonly kind: "deny"; readonly reason: "revoked" | "cutoff" | "expired" | "no-artifact" }
  | { readonly kind: "unavailable" };

export type AdmissionInvocation =
  | { readonly provider: "aws"; readonly invocation: Invocation<"admitOperation"> }
  | { readonly provider: "cloudflare"; readonly invocation: Invocation<"doAlarmTransaction"> };

interface StaticDurableAuthorityPortContract {
  mintReceivedDelivery(
    context: Context,
    input: ReceivedDeliveryMintInput,
  ): ReceivedDeliveryMintResult;
  readExternalStep(
    context: Context,
    stepId: RuntimeApi.ExternalStepId,
  ): Invocation<"authorityRead">;
  joinLive(
    context: Context,
    operationId: RuntimeApi.OperationId,
    attemptId: RuntimeApi.AttemptId,
  ): Invocation<"authorityRead">;
  readPage(context: Context, plan: StrongReadPlan): Invocation<"authorityRead">;
  readCompleteView(
    context: Context,
    request: RuntimeApi.PublicationReadRequest,
  ): Promise<CompleteViewResult>;
  readServingView(
    context: Context,
    scopeKey: RuntimeApi.ScopeKey,
    variantId: RuntimeApi.VariantId,
  ): Promise<ServingViewResult>;
  checkResolutionPayloadWriteAtCallsite(
    context: Context,
    plan: RuntimeApi.CandidateResolutionPayloadPlan,
    now: RuntimeApi.ClockObservation,
  ): RuntimeApi.PayloadWriteGateResult;
  writePayload(context: Context, plan: RuntimeApi.PayloadWritePlan): Invocation<"payloadWrite">;
  readPayload(context: Context, plan: RuntimeApi.PayloadReadPlan): Invocation<"payloadRead">;
  inspectPendingPayload(
    context: Context,
    plan: RuntimeApi.PendingPayloadInspectionPlan,
  ): Invocation<"payloadRead">;
  checkPayloadWriteAtCallsite(
    context: Context,
    scopeKey: RuntimeApi.ScopeKey,
    kind: PayloadKind,
    targetDigest: RuntimeApi.ReadDigest,
    regenerationRequestAnchor: RuntimeApi.RegenerationRequestAnchorRef | null,
    deadline: RuntimeApi.PolicyInstant | null,
    now: RuntimeApi.ClockObservation,
  ): RuntimeApi.PayloadWriteGateResult;
  checkPreparedDispatchAtCallsite(
    context: Context,
    facts: RuntimeApi.PreparedAuthorityDispatchFacts,
    now: RuntimeApi.ClockObservation,
  ): RuntimeApi.AuthorityDispatchGateResult;
  sealProducerOutput(
    context: Context,
    plan: RuntimeApi.ArtifactSetSealPlan,
  ): Promise<RuntimeApi.ArtifactSetSealInspection>;
  inspectQueueProfile(
    context: Context,
    input: Extract<RuntimeApi.QueueSendInput, { readonly phase: "inspect-profile" }>,
  ): Invocation<"queueSend">;
  issueQueueProfile(
    context: Context,
    observation: RuntimeApi.QueueDurabilityObservation,
  ): RuntimeApi.QueueDurabilityProfile;
  sendWake(context: Context, input: RuntimeApi.QueueSendInput): Invocation<"queueSend">;
  issueSendProof(
    context: Context,
    input: Extract<
      RuntimeApi.QueueSendInput,
      { readonly phase: "initial-candidate" | "accepted-continuation" }
    >,
    result: Extract<RuntimeApi.QueueSendResult, { readonly kind: "confirmed" }>,
  ): RuntimeApi.ProviderHandoffProof;
  issuePersistedWakeProof(
    context: Context,
    evidence: RuntimeApi.ProviderHandoffEvidence,
    requiredDurableUntil: RuntimeApi.PolicyInstant,
    profile: RuntimeApi.QueueDurabilityProfile,
  ): RuntimeApi.ProviderHandoffProof;
  issueAlarmWakeProof(
    context: Context,
    result: RuntimeApi.CommittedAlarmWakeResult,
  ): RuntimeApi.ProviderHandoffProof;
  issuePersistedAlarmProof(
    context: Context,
    membership: RuntimeApi.WakeMembership,
    schedule: RuntimeApi.WakeScheduleRow,
    retirements: Promise<void>[],
  ): Promise<RuntimeApi.ProviderHandoffProof>;
  issueDeliveryProof(
    context: Context,
    delivery: RuntimeApi.ReceivedDelivery,
    envelope: RuntimeApi.QueueDeliveryEnvelope,
  ): RuntimeApi.ProviderHandoffProof;
  currentPublicationRevision(
    context: Context,
    retirements?: Promise<void>[],
  ): Promise<RuntimeApi.PublicationActivationCheck>;
  inspectKnownSupersededRevision(
    context: Context,
    revision: RuntimeApi.PublicationActivationId,
  ): Invocation<"authorityRead">;
  inspectFullExpiry(
    context: Context,
    key: RuntimeApi.KeyAddress,
    observedAt: RuntimeApi.PolicyInstant,
  ): Promise<RuntimeApi.FullExpiryProof | null>;
  admit(context: Context, input: RuntimeApi.AdmitOperationInput): AdmissionInvocation;
  transition(
    context: Context,
    input: RuntimeApi.AuthorityTransitionInput,
  ): Invocation<"authorityTransition">;
  verifySelectors(
    context: Context,
    plan: RuntimeApi.VerifySelectorIndexPlan,
  ): Promise<RuntimeApi.SelectorVerifyResult>;
  upload(context: Context, input: RuntimeApi.ArtifactUploadInput): Invocation<"artifactUpload">;
  purge(context: Context, input: RuntimeApi.ProviderPurgeInput): Invocation<"providerPurge">;
  finishDelivery(
    context: Context,
    input: RuntimeApi.DeliveryFinishInput,
  ): Invocation<"deliveryFinish">;
  transactAlarm(
    context: Context,
    input: RuntimeApi.DoAlarmTransactionInput,
  ): Invocation<"doAlarmTransaction">;
  inspectPayload<K extends PayloadKind>(
    context: Context,
    kind: K,
    ref: PayloadRef<K>,
  ): Invocation<"payloadRead">;
  inspectAdmission(context: Context, key: RuntimeApi.KeyAddress): Invocation<"authorityRead">;
  inspectCommit(
    context: Context,
    commitAttemptId: RuntimeApi.CommitAttemptId,
  ): Invocation<"authorityRead">;
  inspectCommitPlan(
    context: Context,
    commitAttemptId: RuntimeApi.CommitAttemptId,
  ): Invocation<"payloadRead">;
  checkHandoffAtCallsite(
    context: Context,
    stepId: RuntimeApi.ExternalStepId,
    targetDigest: RuntimeApi.ReadDigest,
    expectedStepVersion: RuntimeApi.RowVersion,
    expectedFence: RuntimeApi.FenceVersion,
    regenerationRequestAnchor: RuntimeApi.RegenerationRequestAnchorRef | null,
    deadline: RuntimeApi.PolicyInstant | null,
    now: RuntimeApi.ClockObservation,
  ): RuntimeApi.HandoffGateResult;
}

/** One immutable source of authority commands for one associated native entry. */
export class StaticDurableAuthorityPort implements StaticDurableAuthorityPortContract {
  readonly scopeKey: RuntimeApi.ScopeKey;
  private readonly invocationProvenance = new WeakMap<object, InvocationOrigin[]>();
  private readonly evidenceSnapshots = new WeakMap<object, RuntimeApi.ProviderHandoffEvidence>();
  private readonly evidenceParents = new WeakMap<object, object[]>();
  private readonly alarmResultSnapshots = new WeakMap<object, AlarmResultSnapshot>();
  private readonly freshHandoffInputs = new WeakMap<object, FreshHandoffOrigin>();
  private readonly profileRecords = new WeakMap<object, QueueProfileOrigin>();
  private readonly profilesByContext = new WeakMap<object, RuntimeApi.QueueDurabilityProfile>();
  private readonly payloadContentsByContext = new WeakMap<object, Map<string, PayloadOrigin>>();
  private readonly authenticatedSnapshots = new WeakMap<object, unknown>();
  private readonly authorityPageOrigins = new WeakMap<
    object,
    {
      readonly context: Context;
      readonly invocation: object;
      readonly envelope: object;
      readonly result: object;
      readonly rows: readonly unknown[];
    }
  >();

  private readonly servingReads = new WeakMap<object, ServingReadOrigin>();
  private readonly authenticatedRevisions = new WeakMap<object, AuthenticatedRevisionOrigin>();
  private readonly requestPolicyComparisons = new WeakMap<
    object,
    {
      readonly context: Context;
      readonly owner: Parameters<Runtime["assertCurrentRequestStaticCacheAssociation"]>[1];
      readonly binding: NonNullable<Context["binding"]>;
      readonly row: RuntimeApi.StaticGenerationAdmissionRequestV1;
      readonly rowBytes: Uint8Array;
      readonly policy: PayloadContent<"static-revision-policy">;
      readonly revision: RuntimeApi.PublicationRevisionRow;
      readonly fence: number;
      readonly bytes: Uint8Array;
    }
  >();

  /**
   * Bind the port to the Runtime's exact entry association and fixed configuration.
   * The Runtime still authorizes every provider call from its ActualExecutionContext.
   */
  constructor(
    private readonly runtime: Runtime,
    private readonly originEntry: object,
    private readonly configuration: Configuration,
  ) {
    runtime.ownerForEntry(originEntry);
    this.scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);
  }

  /** Compare the exact configuration object installed on the Runtime driver. */
  usesConfiguration(configuration: Configuration): boolean {
    return this.configuration === configuration;
  }

  /** @internal Compare one request entry's candidate with the real bound revision. */
  async compareCloudflareRequestRevisionPolicy(
    context: Context,
    owner: Parameters<Runtime["assertCurrentRequestStaticCacheAssociation"]>[1],
    binding: NonNullable<Context["binding"]>,
    candidate: { readonly bytes: Uint8Array; readonly digest: string },
    row?: RuntimeApi.StaticGenerationAdmissionRequestV1,
  ): Promise<
    | {
        readonly kind: "match";
        readonly revision: RuntimeApi.PublicationRevisionRow;
        readonly fence: number;
        readonly comparison?: object;
      }
    | { readonly kind: "unavailable" | "mismatch" }
  > {
    const assertCurrent = (): void => {
      owner.assertActive();
      this.runtime.assertCurrentRequestStaticCacheAssociation(context, owner);
      const configured = configuredStaticScopeFor(context);

      if (
        this.configuration.resources.provider !== "cloudflare" ||
        this.runtime.actualExecutionContextFor(context.execution) !== context ||
        context.binding !== binding ||
        !configured ||
        configured.configuration !== this.configuration
      )
        throw new TypeError("Request policy comparison lost its installed owner or binding");
    };
    const settle = async <K extends "authorityRead" | "payloadRead", T>(
      invocation: Invocation<K>,
      inspect: (result: ProviderValue<K>) => Promise<T>,
    ): Promise<T> => {
      const failures: unknown[] = [];
      let value: T | undefined;

      try {
        const result = await invocation.result;

        assertCurrent();
        value = await inspect(result);
        assertCurrent();
      } catch (failure) {
        failures.push(failure);
      }

      try {
        await invocation.retired;
      } catch (failure) {
        failures.push(failure);
      }

      if (failures.length === 1) throw failures[0];

      if (failures.length > 1)
        throw new AggregateError(failures, "Request policy read and retirement failed");

      assertCurrent();
      return value as T;
    };
    const readPage = async (query: RuntimeApi.AuthorityQuery) => {
      assertCurrent();
      const plan: StrongReadPlan = { query, cursor: null, limit: 1, consistentRead: true };
      const invocation = this.readPage(context, plan);

      return settle(invocation, async (response) => {
        if (response.result.kind !== "page") return null;
        const page = await this.captureCandidateHistoryPage(context, plan, response.result.page);

        assertCurrent();

        if (!page || page.consistency !== "single-region-strong" || page.nextCursor !== null)
          return null;

        return page;
      });
    };
    const readPayload = async <K extends "shared-live-activation" | "static-revision-policy">(
      kind: K,
      ref: PayloadRef<K>,
    ): Promise<{ readonly content: PayloadContent<K>; readonly bytes: Uint8Array } | null> => {
      assertCurrent();
      const invocation = this.inspectPayload(context, kind, ref);

      return settle(invocation, async (response) => {
        const result = response.result;

        if (
          !isPayloadRead(result) ||
          !("phase" in result) ||
          result.phase !== "read" ||
          result.kind !== kind ||
          !sameRef(result.ref, ref)
        )
          return null;

        const origin = this.findInvocationOrigin(context, result.content, "payloadRead");

        if (
          !origin ||
          origin.invocation !== invocation ||
          !staticAuthorityPolicy.candidateHistoryReadInvocationMatches(
            context,
            "payloadRead",
            origin.input,
            origin.invocation,
            origin.result,
          )
        )
          return null;

        const encoded = await staticAuthorityPayloadCodec.encode(
          kind,
          result.content as PayloadContent<K>,
        );

        assertCurrent();

        if (encoded.digest !== ref.digest || encoded.bytes.byteLength !== ref.byteLength)
          return null;

        const content = await staticAuthorityPayloadCodec.decode(kind, ref, encoded.bytes);

        assertCurrent();
        return { content, bytes: encoded.bytes };
      });
    };

    assertCurrent();
    const bytes = candidate.bytes.slice();
    const localRef: PayloadRef<"static-revision-policy"> = {
      kind: "static-revision-policy",
      objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
        this.scopeKey,
        "static-revision-policy",
        candidate.digest,
      ),
      digest: candidate.digest,
      byteLength: bytes.byteLength,
    };
    const local = await staticAuthorityPayloadCodec.decode(
      "static-revision-policy",
      localRef,
      bytes,
    );

    assertCurrent();

    if (
      local.scopeKey !== this.scopeKey ||
      local.applicationId !== this.configuration.applicationId ||
      local.publicationId !== this.configuration.publicationId ||
      local.partitionId !== this.configuration.partitionId ||
      local.revision !== this.configuration.publicationRevision
    )
      return { kind: "mismatch" };

    const revisionQuery: RuntimeApi.AuthorityQuery = {
      kind: "publication-revision",
      scopeKey: this.scopeKey,
    };
    const initial = await readPage(revisionQuery);
    const revision = initial?.rows[0];

    if (
      !initial ||
      initial.rows.length !== 1 ||
      !revision ||
      !staticAuthorityPayloadCodec.isPublicationRevisionRow(revision) ||
      revision.scopeKey !== this.scopeKey ||
      revision.currentRevision !== this.configuration.publicationRevision ||
      !revision.staticPolicy
    )
      return { kind: "unavailable" };

    const activation = await readPayload("shared-live-activation", revision.activationEvidence);

    if (
      !activation ||
      activation.content.scopeKey !== this.scopeKey ||
      activation.content.activatedIdentity !== revision.currentRevision ||
      activation.content.sharedAuthorityVersion !== revision.authorityVersion
    )
      return { kind: "unavailable" };

    const activationProof = await staticAuthorityPolicy.issueSharedLiveActivationProof(
      context,
      this.originEntry,
      revision.activationEvidence,
      activation.content,
    );

    assertCurrent();
    if (!activationProof) return { kind: "unavailable" };

    const transitionId = staticAuthorityPolicy.deriveStaticRevisionPolicyTransitionId(
      this.scopeKey,
      revision.currentRevision,
    );
    const bindingRow = revision.staticPolicy;

    if (
      bindingRow.commitAttemptId !==
      staticAuthorityPolicy.deriveAuthorityCommitAttemptId(this.scopeKey, transitionId)
    )
      return { kind: "unavailable" };

    const inspection = this.inspectCommitPlan(context, bindingRow.commitAttemptId);
    const storedPlan = await settle(inspection, async (response) => {
      const result = response.result;

      if (
        !isObject(result) ||
        result.kind !== "complete" ||
        "phase" in result ||
        !("ref" in result) ||
        !("content" in result)
      )
        return null;

      const captured = await this.captureCandidateHistoryPlan(
        context,
        bindingRow.commitAttemptId,
        result as unknown as RuntimeApi.AuthorityCommitPlanInspectionResult,
      );

      assertCurrent();
      return captured?.kind === "complete" ? captured : null;
    });

    if (!storedPlan || storedPlan.content.kind !== "transition") return { kind: "unavailable" };
    const envelope = storedPlan.content;
    const plan = envelope.plan;

    if (plan.kind !== "bind-static-revision-policy") return { kind: "unavailable" };
    const encodedPlan = await staticAuthorityPayloadCodec.encode("authority-commit-plan", envelope);

    assertCurrent();
    const conditions =
      await staticAuthorityPolicy.deriveAuthorityExpectedConditionsDigest(envelope);

    assertCurrent();

    if (
      envelope.scopeKey !== this.scopeKey ||
      envelope.commitAttemptId !== bindingRow.commitAttemptId ||
      envelope.transitionId !== transitionId ||
      envelope.expectedConditionsDigest !== conditions ||
      envelope.doAlarmEffect !== null ||
      storedPlan.ref.kind !== "authority-commit-plan" ||
      storedPlan.ref.objectKey !==
        staticAuthorityPolicy.deriveAuthorityCommitPlanKey(
          this.scopeKey,
          bindingRow.commitAttemptId,
        ) ||
      storedPlan.ref.digest !== encodedPlan.digest ||
      storedPlan.ref.byteLength !== encodedPlan.bytes.byteLength ||
      plan.scopeKey !== this.scopeKey ||
      plan.revision !== revision.currentRevision ||
      plan.transitionId !== transitionId ||
      plan.commitAttemptId !== bindingRow.commitAttemptId ||
      plan.expectedAuthorityVersion !== revision.authorityVersion ||
      plan.expectedRevisionRowVersion + 1 !== revision.rowVersion ||
      !sameRef(plan.activationEvidence, revision.activationEvidence) ||
      !sameRef(plan.policy, bindingRow.policy)
    )
      return { kind: "unavailable" };

    const markerPage = await readPage({
      kind: "commit-attempt",
      scopeKey: this.scopeKey,
      commitAttemptId: bindingRow.commitAttemptId,
    });
    const marker = markerPage?.rows[0];

    if (
      !markerPage ||
      markerPage.fence !== initial.fence ||
      markerPage.rows.length !== 1 ||
      !marker ||
      !staticAuthorityPayloadCodec.isCommitAttemptRow(marker) ||
      marker.status !== "applied" ||
      marker.scopeKey !== this.scopeKey ||
      marker.commitAttemptId !== bindingRow.commitAttemptId ||
      marker.transitionId !== transitionId ||
      !sameRef(marker.plan, storedPlan.ref) ||
      marker.exactPlanDigest !== storedPlan.ref.digest ||
      marker.expectedConditionsDigest !== envelope.expectedConditionsDigest ||
      marker.expectedFence !== plan.expectedFence ||
      !marker.positiveReceipt ||
      !("candidateMutation" in marker.positiveReceipt) ||
      marker.positiveReceipt.candidateMutation !== null ||
      marker.positiveReceipt.operationId !== null ||
      marker.positiveReceipt.status !== "applied" ||
      marker.positiveReceipt.commitAttemptId !== marker.commitAttemptId ||
      marker.positiveReceipt.transitionId !== marker.transitionId ||
      !sameRef(marker.positiveReceipt.plan, marker.plan) ||
      marker.positiveReceipt.exactPlanDigest !== marker.exactPlanDigest ||
      marker.positiveReceipt.rowVersion !== marker.rowVersion ||
      marker.positiveReceipt.resultingFence !== plan.expectedFence
    )
      return { kind: "unavailable" };

    const saved = await readPayload("static-revision-policy", bindingRow.policy);

    if (!saved) return { kind: "unavailable" };
    const confirmed = await readPage(revisionQuery);

    if (
      !confirmed ||
      confirmed.fence !== initial.fence ||
      confirmed.rows.length !== 1 ||
      !sameBytes(
        staticAuthorityPayloadCodec.canonicalBytes(confirmed.rows[0]),
        staticAuthorityPayloadCodec.canonicalBytes(revision),
      )
    )
      return { kind: "unavailable" };

    if (!sameRef(bindingRow.policy, localRef) || !sameBytes(saved.bytes, bytes))
      return { kind: "mismatch" };

    assertCurrent();
    if (row === undefined) return { kind: "match", revision, fence: confirmed.fence };

    if (!isCurrentFilesystemCheckedVisitorRow(this.originEntry, this.runtime, context, owner, row))
      return { kind: "mismatch" };

    const normalizedRow = staticAuthorityPayloadCodec.readStaticGenerationAdmissionRequestV1(row);

    if (!normalizedRow) return { kind: "mismatch" };
    const comparison = Object.freeze(Object.create(null)) as object;

    this.requestPolicyComparisons.set(comparison, {
      context,
      owner,
      binding,
      row,
      rowBytes: staticAuthorityPayloadCodec.canonicalBytes(normalizedRow),
      policy: structuredClone(local),
      revision: structuredClone(revision),
      fence: confirmed.fence,
      bytes,
    });
    return { kind: "match", revision, fence: confirmed.fence, comparison };
  }

  /** @internal Resolve only the comparison issued by this exact port and live request. */
  readCloudflareRequestRevisionPolicyComparison(
    context: Context,
    owner: Parameters<Runtime["assertCurrentRequestStaticCacheAssociation"]>[1],
    binding: NonNullable<Context["binding"]>,
    row: RuntimeApi.StaticGenerationAdmissionRequestV1,
    comparison: object,
  ):
    | {
        readonly policy: PayloadContent<"static-revision-policy">;
        readonly revision: RuntimeApi.PublicationRevisionRow;
        readonly fence: number;
        readonly bytes: Uint8Array;
      }
    | undefined {
    const record = this.requestPolicyComparisons.get(comparison);

    if (
      !record ||
      record.context !== context ||
      record.owner !== owner ||
      record.binding !== binding ||
      context.binding !== binding ||
      record.row !== row
    )
      return undefined;

    owner.assertActive();
    this.runtime.assertCurrentRequestStaticCacheAssociation(context, owner);
    const configured = configuredStaticScopeFor(context);

    if (
      !configured ||
      configured.configuration !== this.configuration ||
      this.runtime.actualExecutionContextFor(context.execution) !== context ||
      !isCurrentFilesystemCheckedVisitorRow(this.originEntry, this.runtime, context, owner, row)
    )
      return undefined;

    const current = staticAuthorityPayloadCodec.readStaticGenerationAdmissionRequestV1(row);

    if (
      !current ||
      !sameBytes(record.rowBytes, staticAuthorityPayloadCodec.canonicalBytes(current))
    )
      return undefined;

    return {
      policy: structuredClone(record.policy),
      revision: structuredClone(record.revision),
      fence: record.fence,
      bytes: record.bytes.slice(),
    };
  }

  /** Issue delivery authority only from the original event and authenticated typed payload reads. */
  /** Issue delivery authority only from the original event and authenticated typed payload reads. */
  mintReceivedDelivery(
    context: Context,
    input: ReceivedDeliveryMintInput,
  ): ReceivedDeliveryMintResult {
    if (this.configuration.resources.provider !== "aws") return { kind: "unavailable" };

    const envelopeRead = input.payload.envelope;
    const targetRead = input.payload.target;

    if (
      !this.hasAuthenticatedValue(context, envelopeRead) ||
      !this.hasAuthenticatedValue(context, envelopeRead.content) ||
      !this.hasAuthenticatedValue(context, targetRead) ||
      !this.hasAuthenticatedValue(context, targetRead.content)
    )
      return { kind: "unavailable" };

    const envelope = envelopeRead.content;

    if (
      input.event.eventSourceArn !== this.awsQueueArn() ||
      input.event.messageId.length === 0 ||
      input.event.receiptHandle.length === 0 ||
      input.receivedAt.epochMs < input.event.sentAt.epochMs ||
      input.visibilityUntil.epochMs < input.receivedAt.epochMs
    )
      return { kind: "mismatch", reason: "wrong-queue" };

    if (
      input.body.envelopeId !== envelope.deliveryEnvelopeId ||
      input.body.stepId !== envelope.stepId ||
      input.body.carrierSequence !== envelope.carrierSequence ||
      input.body.envelopeRef.kind !== "queue-delivery-envelope" ||
      !sameRef(input.body.envelopeRef, envelopeRead.ref)
    )
      return { kind: "mismatch", reason: "body-envelope-mismatch" };

    let operationId: RuntimeApi.OperationId;
    let attemptId: RuntimeApi.AttemptId;
    let candidateId: RuntimeApi.CandidateId | null = null;
    let candidateSequence: number | null = null;
    let candidateEnvelope: RuntimeApi.CandidateEnvelopeRef | null = null;
    let regenerationRequestAnchor: RuntimeApi.RegenerationRequestAnchorRef | null = null;
    let fixedDeadline: RuntimeApi.PolicyInstant | null = null;
    const sentAt = input.event.sentAt;

    if (input.payload.kind === "candidate") {
      const candidateRead = input.payload.target;
      const initializationRead = input.payload.initialization;
      const anchorRead = input.payload.regenerationRequestAnchor;

      if (
        !this.hasAuthenticatedValue(context, initializationRead) ||
        !this.hasAuthenticatedValue(context, initializationRead.content) ||
        (anchorRead !== null &&
          (!this.hasAuthenticatedValue(context, anchorRead) ||
            !this.hasAuthenticatedValue(context, anchorRead.content)))
      )
        return { kind: "unavailable" };

      const candidate = candidateRead.content;
      const initialization = initializationRead.content;

      if (
        envelope.job.kind !== "candidate" ||
        !sameRef(envelope.job.candidate, candidateRead.ref) ||
        !sameRef(candidate.initialization, initializationRead.ref) ||
        initialization.identity.candidateId !== candidate.candidateId ||
        initialization.identity.operationId !== candidate.operationId ||
        initialization.identity.initialAttemptId !== candidate.initialAttemptId ||
        !sameRef(initialization.basis.key.keyBytes, candidate.key.keyBytes) ||
        !sameRef(initialization.selectorManifest, candidate.selectorManifest) ||
        !sameRef(initialization.canonicalIntent, candidate.canonicalIntent)
      )
        return { kind: "mismatch", reason: "payload-kind-mismatch" };

      operationId = candidate.operationId;
      attemptId = candidate.initialAttemptId;
      candidateId = candidate.candidateId;
      candidateSequence = candidate.candidateSequence;
      candidateEnvelope = envelope.job.candidate;
      regenerationRequestAnchor = candidate.regenerationRequestAnchor;

      if (regenerationRequestAnchor === null) {
        if (anchorRead !== null) return { kind: "mismatch", reason: "payload-kind-mismatch" };
      } else {
        if (
          !anchorRead ||
          !sameRef(anchorRead.ref, regenerationRequestAnchor) ||
          anchorRead.content.operationId !== candidate.operationId
        )
          return { kind: "mismatch", reason: "payload-kind-mismatch" };

        fixedDeadline = anchorRead.content.fixedDeadline;
      }
    } else {
      const wakeRead = input.payload.target;
      const wake = wakeRead.content;

      if (
        envelope.job.kind !== "accepted-wake" ||
        !sameRef(envelope.job.wake, wakeRead.ref) ||
        wake.envelopeId.length === 0 ||
        wake.operationId.length === 0 ||
        wake.attemptId.length === 0
      )
        return { kind: "mismatch", reason: "payload-kind-mismatch" };

      operationId = wake.operationId;
      attemptId = wake.attemptId;
    }

    const profile = staticAuthorityPolicy.readQueueDurabilityProfile(context, input.profile);

    if (
      !profile ||
      profile.queueUrl !== this.configuration.resources.sqsQueueUrl ||
      profile.redriveMode !== "none"
    )
      return { kind: "mismatch", reason: "wrong-queue" };

    const visibilityMs = input.visibilityUntil.epochMs - input.receivedAt.epochMs;

    if (visibilityMs !== profile.visibilityTimeoutMs)
      return { kind: "mismatch", reason: "payload-kind-mismatch" };

    try {
      const delivery = staticAuthorityPolicy.issueReceivedDelivery(context, {
        execution: context,
        scopeKey: this.scopeKey,
        queueUrl: profile.queueUrl,
        envelopeId: envelope.deliveryEnvelopeId,
        queueStepId: envelope.stepId,
        operationId,
        attemptId,
        messageId: input.event.messageId,
        receiptHandle: input.event.receiptHandle,
        sentAt,
        receivedAt: input.receivedAt,
        visibilityUntil: input.visibilityUntil,
        queueProfileVersion: profile.profileVersion,
        candidateId,
        candidateSequence,
        candidateEnvelope,
        carrierSequence: input.body.carrierSequence,
        regenerationRequestAnchor,
        fixedDeadline,
      });

      return { kind: "issued", delivery };
    } catch {
      return { kind: "mismatch", reason: "payload-kind-mismatch" };
    }
  }

  /** Read one external step through the authenticated strong-read adapter. */
  readExternalStep(
    context: Context,
    stepId: RuntimeApi.ExternalStepId,
  ): Invocation<"authorityRead"> {
    return this.queryInvocation(context, {
      kind: "external-step",
      scopeKey: this.scopeKey,
      stepId,
    });
  }

  /** Join an operation and attempt using the provider's complete, strongly consistent join. */
  joinLive(
    context: Context,
    operationId: RuntimeApi.OperationId,
    attemptId: RuntimeApi.AttemptId,
  ): Invocation<"authorityRead"> {
    return this.queryInvocation(context, {
      kind: "join-live",
      scopeKey: this.scopeKey,
      operationId,
      attemptId,
    });
  }

  /** Forward an already closed strong-read plan without changing its cursor or conditions. */
  readPage(context: Context, plan: StrongReadPlan): Invocation<"authorityRead"> {
    const captured = freezeSnapshot(plan);

    if (queryScope(captured.query) !== this.scopeKey)
      throw new TypeError("Authority read scope does not match the fixed provider configuration");

    const input = Object.freeze({ plan: captured });

    return this.observe(
      context,
      "authorityRead",
      input,
      invokeProviderOperation(this.runtime, context, "authorityRead", input),
    );
  }

  /** Prepare a selected candidate from this port's original fulfilled provider reads. */
  async prepareSelectedCandidateFromReads(
    context: Context,
    input: SelectedCandidatePreparationInput,
  ): ReturnType<typeof staticAuthorityPolicy.prepareSelectedCandidateCreation> {
    const proposalRead = this.selectedCandidateRead(context, "payloadRead", input.proposalRead);
    const electionPlanRead = this.selectedCandidateRead(
      context,
      "payloadRead",
      input.electionPlanRead,
    );
    const selectedRowRead = this.selectedCandidateRead(
      context,
      "payloadRead",
      input.selectedRowRead,
    );
    const compatibilityRead = this.selectedCandidateRead(
      context,
      "payloadRead",
      input.compatibilityRead,
    );
    const intentRead = this.selectedCandidateRead(context, "payloadRead", input.intentRead);
    const manifestRead = this.selectedCandidateRead(context, "payloadRead", input.manifestRead);
    const selectorRead = this.selectedCandidateRead(context, "payloadRead", input.selectorRead);
    const keyBytesRead = this.selectedCandidateRead(context, "payloadRead", input.keyBytesRead);
    const markerRead = this.selectedCandidateRead(context, "authorityRead", input.markerRead);
    const pendingRead = this.selectedCandidateRead(context, "authorityRead", input.pendingRead);
    const reservationRead = this.selectedCandidateRead(
      context,
      "authorityRead",
      input.reservationRead,
    );
    const closureRead = this.selectedCandidateRead(context, "authorityRead", input.closureRead);
    const revisionRead = this.selectedCandidateRead(context, "authorityRead", input.revisionRead);
    const candidateRead = this.selectedCandidateRead(context, "authorityRead", input.candidateRead);
    const initializationClosureRead = this.selectedCandidateRead(
      context,
      "authorityRead",
      input.initializationClosureRead,
    );

    if (
      !proposalRead ||
      !electionPlanRead ||
      !selectedRowRead ||
      !compatibilityRead ||
      !intentRead ||
      !manifestRead ||
      !selectorRead ||
      !keyBytesRead ||
      !markerRead ||
      !pendingRead ||
      !reservationRead ||
      !closureRead ||
      !revisionRead ||
      !candidateRead ||
      !initializationClosureRead
    )
      return { kind: "unavailable" };

    const authorityReads = [
      markerRead,
      pendingRead,
      reservationRead,
      closureRead,
      revisionRead,
      candidateRead,
      initializationClosureRead,
    ];
    const checkAuthorityReads = async (): Promise<boolean> => {
      for (const read of authorityReads) {
        if (read.result.result.kind !== "page") return false;

        const captured = await this.captureCandidateHistoryPage(
          context,
          read.input.plan,
          read.result.result.page,
        );

        if (!captured) return false;
      }

      return true;
    };

    if (!(await checkAuthorityReads())) return { kind: "unavailable" };

    const prepared = await staticAuthorityPolicy.prepareSelectedCandidateCreation({
      context,
      proposalRead,
      electionPlanRead,
      selectedRowRead,
      compatibilityRead,
      intentRead,
      manifestRead,
      selectorRead,
      keyBytesRead,
      markerRead,
      pendingRead,
      reservationRead,
      closureRead,
      revisionRead,
      candidateRead,
      initializationClosureRead,
      expectedFence: input.expectedFence,
      revisionAuthorityVersion: input.revisionAuthorityVersion,
      physicalSequence: input.physicalSequence,
      previousCreateExclusion: input.previousCreateExclusion,
      initialAlarmWake: input.initialAlarmWake,
    });

    if (!(await checkAuthorityReads())) return { kind: "unknown" };

    return prepared;
  }

  private selectedCandidateRead<K extends "authorityRead" | "payloadRead">(
    context: Context,
    command: K,
    invocation: Invocation<K>,
  ): SelectedCandidateObservedRead<K> | undefined {
    const origin = this.findInvocationOrigin(context, invocation, command);

    if (!origin || origin.invocation !== invocation || origin.result === undefined)
      return undefined;

    if (
      !staticAuthorityPolicy.candidateHistoryReadInvocationMatches(
        context,
        command,
        origin.input,
        invocation,
        origin.result,
      )
    )
      return undefined;

    return {
      input: origin.input as ProviderInput<K>,
      invocation,
      result: origin.result as ProviderValue<K>,
    } as SelectedCandidateObservedRead<K>;
  }

  /**
   * @internal Capture a strong-read page from its original configured provider invocation.
   * @param context Exact execution which issued the read.
   * @param plan Original query and cursor expected by the history walk.
   * @param page Page returned by that invocation.
   * @returns An immutable, validated snapshot, or null when origin or contents do not match.
   */
  async captureCandidateHistoryPage(
    context: Context,
    plan: StrongReadPlan,
    page: RuntimeApi.StrongAuthorityReadPage,
  ): Promise<RuntimeApi.StrongAuthorityReadPage | null> {
    const origin = this.findInvocationOrigin(context, page, "authorityRead");
    const pageOrigin = this.authorityPageOrigins.get(page);
    const recorded = this.authenticatedSnapshots.get(page);

    if (
      !origin ||
      !pageOrigin ||
      !recorded ||
      !staticAuthorityPolicy.candidateHistoryReadInvocationMatches(
        context,
        "authorityRead",
        origin.input,
        origin.invocation,
        origin.result,
      ) ||
      pageOrigin.context !== context ||
      pageOrigin.invocation !== origin.invocation ||
      origin.result !== pageOrigin.envelope ||
      !isObject(origin.input) ||
      !isObject(origin.result) ||
      !isObject(origin.result.result) ||
      origin.result.result !== pageOrigin.result ||
      origin.result.result.page !== page ||
      page.rows.length !== pageOrigin.rows.length ||
      !page.rows.every((row, index) => row === pageOrigin.rows[index]) ||
      !(await sameValue(origin.input.plan, plan, staticAuthorityPayloadCodec))
    )
      return null;

    const decoded = await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(
      origin.result,
      plan,
    );

    if (
      decoded?.result.kind !== "page" ||
      !(await sameValue(decoded.result.page, recorded, staticAuthorityPayloadCodec))
    )
      return null;

    const captured = deepFreezeSnapshot(decoded.result.page);

    if (
      !staticAuthorityPolicy.candidateHistoryReadInvocationMatches(
        context,
        "authorityRead",
        origin.input,
        origin.invocation,
        origin.result,
      )
    )
      return null;

    this.remember(context, captured, origin);
    return captured;
  }

  /**
   * @internal Capture the original immutable-plan inspection for a history slot.
   * @param context Exact execution which issued the inspection.
   * @param commitAttemptId Deterministic plan identity requested from the provider.
   * @param inspection Result returned by that invocation.
   * @returns An immutable snapshot, or null when the invocation or contents differ.
   */
  async captureCandidateHistoryPlan(
    context: Context,
    commitAttemptId: RuntimeApi.CommitAttemptId,
    inspection: RuntimeApi.AuthorityCommitPlanInspectionResult,
  ): Promise<RuntimeApi.AuthorityCommitPlanInspectionResult | null> {
    const origin = this.findInvocationOrigin(context, inspection, "payloadRead");
    const recorded = this.authenticatedSnapshots.get(inspection);
    let descriptors: PropertyDescriptorMap;

    try {
      descriptors = Object.getOwnPropertyDescriptors(inspection);
    } catch {
      return null;
    }

    const kind = descriptors.kind;

    if (
      !origin ||
      !recorded ||
      !staticAuthorityPolicy.candidateHistoryReadInvocationMatches(
        context,
        "payloadRead",
        origin.input,
        origin.invocation,
        origin.result,
      ) ||
      !kind ||
      !("value" in kind) ||
      !kind.enumerable ||
      (kind.value === "absent" && Reflect.ownKeys(descriptors).length !== 1) ||
      !isObject(origin.input) ||
      !isObject(origin.result) ||
      origin.result.result !== inspection ||
      !(await sameValue(
        origin.input.plan,
        { phase: "inspect-commit-plan", scopeKey: this.scopeKey, commitAttemptId },
        staticAuthorityPayloadCodec,
      ))
    )
      return null;

    let captured: RuntimeApi.AuthorityCommitPlanInspectionResult;

    try {
      captured = freezeSnapshot(inspection);
    } catch {
      return null;
    }

    if (!(await sameValue(captured, recorded, staticAuthorityPayloadCodec))) return null;

    if (
      !staticAuthorityPolicy.candidateHistoryReadInvocationMatches(
        context,
        "payloadRead",
        origin.input,
        origin.invocation,
        origin.result,
      )
    )
      return null;

    this.remember(context, captured, origin);
    return captured;
  }

  /** Read and authenticate the complete candidate output before issuing a publication-read token. */
  async readCompleteView(
    context: Context,
    request: RuntimeApi.PublicationReadRequest,
  ): Promise<CompleteViewResult> {
    if (request.scopeKey !== this.scopeKey) return { kind: "unavailable" };

    const activation = await this.readActivationSource(context);

    if (!activation) return { kind: "unavailable" };

    if (
      activation.row.currentRevision !== request.generationStart.publicationRevision ||
      request.generationStart.publicationRevision !== this.configuration.publicationRevision
    )
      return { kind: "unavailable" };

    const initialFence = await this.readSingleton(
      context,
      { kind: "scope-fence", scopeKey: this.scopeKey },
      isScopeFenceRow,
    );

    if (!initialFence) return { kind: "unavailable" };

    const initialGeneration = await this.readSingleton(
      context,
      {
        kind: "variant-generation",
        scopeKey: this.scopeKey,
        variantId: request.generationStart.variantId,
      },
      isVariantGenerationRow,
    );

    if (initialGeneration === undefined) return { kind: "unavailable" };
    if (initialGeneration === null) return { kind: "generation-not-started" };

    if (!sameRef(initialGeneration.currentGenerationStart, request.generationStartRef))
      return {
        kind: "candidate-not-current",
        currentGenerationStart: initialGeneration.currentGenerationStart,
      };

    const startContent = await this.readContent(
      context,
      "generation-start",
      request.generationStartRef,
    );

    if (
      !startContent ||
      !(await sameValue(startContent, request.generationStart, staticAuthorityPayloadCodec))
    )
      return { kind: "unavailable" };

    const candidateSource = await this.readProducerSource(
      context,
      request.outputs,
      request.generationStartRef,
    );

    if (!candidateSource) return { kind: "unavailable" };

    const initialPointer = await this.readVariantPointer(
      context,
      request.generationStart.variantId,
    );

    if (initialPointer === undefined) return { kind: "unavailable" };

    const selectorRead = await this.readMatchingIntents(
      context,
      request.generationStart,
      candidateSource.finalizedTagFacts,
      initialFence.fence,
    );

    if (selectorRead.kind !== "complete") return selectorRead;

    const revisionAfter = await this.readActivationSource(context);
    const fenceAfter = await this.readSingleton(
      context,
      { kind: "scope-fence", scopeKey: this.scopeKey },
      isScopeFenceRow,
    );
    const generationAfter = await this.readSingleton(
      context,
      {
        kind: "variant-generation",
        scopeKey: this.scopeKey,
        variantId: request.generationStart.variantId,
      },
      isVariantGenerationRow,
    );
    const pointerAfter = await this.readVariantPointer(context, request.generationStart.variantId);
    const intentsAfter = await this.readEffectiveIntentSnapshot(context, selectorRead.fence);

    if (
      !revisionAfter ||
      !fenceAfter ||
      !generationAfter ||
      pointerAfter === undefined ||
      !intentsAfter
    )
      return { kind: "unavailable" };

    if (
      revisionAfter.row.currentRevision !== activation.row.currentRevision ||
      revisionAfter.row.rowVersion !== activation.row.rowVersion ||
      fenceAfter.rowVersion !== initialFence.rowVersion ||
      fenceAfter.fence !== selectorRead.fence ||
      intentsAfter.fence !== selectorRead.fence ||
      generationAfter.rowVersion !== initialGeneration.rowVersion ||
      !(await sameOptionalValue(pointerAfter, initialPointer, staticAuthorityPayloadCodec)) ||
      !(await sameValue(intentsAfter.rows, selectorRead.intentRows, staticAuthorityPayloadCodec))
    )
      return { kind: "changed-during-read" };

    const matchingIntents = selectorRead.matchingIntents;
    const eligibility = await staticAuthorityPolicy.evaluatePublicationEligibility({
      generationStart: startContent,
      finalizedTags: candidateSource.finalizedTagFacts,
      configuredStaleAt: candidateSource.outputs.artifactSet.configuredStaleAt,
      matchingIntents,
      previouslyEstablishedDeadline: null,
      now: policyInstant(),
    });

    if (eligibility.kind === "cutoff") return { kind: "cutoff" };
    if (eligibility.kind !== "eligible") return { kind: "changed-during-read" };

    const snapshot = {
      scopeKey: this.scopeKey,
      publicationRevision: activation.row.currentRevision,
      revisionAuthorityVersion: activation.row.authorityVersion,
      fence: fenceAfter.fence,
      variantGeneration: generationAfter,
      pointer: pointerAfter,
      matchingIntents,
    };
    const token = await staticAuthorityPolicy.issueCompleteAuthorityReadToken(context, {
      scopeKey: this.scopeKey,
      publicationRevision: activation.row.currentRevision,
      revisionAuthorityVersion: activation.row.authorityVersion,
      fence: fenceAfter.fence,
      generationStartRef: request.generationStartRef,
      outputs: candidateSource.outputs,
      associationContent: candidateSource.associationContent,
      finalizedTagFacts: candidateSource.finalizedTagFacts,
      variantGeneration: generationAfter,
      pointer: pointerAfter,
      matchingIntents,
    });
    const viewDigest = await staticAuthorityPayloadCodec.digestValue({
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
    const view: RuntimeApi.CompleteAuthorityView = Object.freeze({
      scopeKey: this.scopeKey,
      publicationRevision: activation.row.currentRevision,
      revisionAuthorityVersion: activation.row.authorityVersion,
      fence: fenceAfter.fence,
      candidateStart: startContent,
      candidateStartRef: request.generationStartRef,
      candidateOutputs: candidateSource.outputs,
      targetGenerationRow: generationAfter,
      currentPointer: pointerAfter,
      matchingEffectiveIntents: matchingIntents.map((matched) => matched.intent),
      matchingSelectorCutoffs: matchingIntents.flatMap((matched) =>
        matched.entries.flatMap((entry) => (entry.row === null ? [] : [entry.row])),
      ),
      staleEligibleUntil: eligibility.staleEligibleUntil,
      viewDigest,
    });

    return { kind: "complete", view, token };
  }

  /** Read the current pointer and every matching cutoff before returning a serving token. */
  async readServingView(
    context: Context,
    scopeKey: RuntimeApi.ScopeKey,
    variantId: RuntimeApi.VariantId,
  ): Promise<ServingViewResult> {
    const retirements: Promise<void>[] = [];
    const failures: unknown[] = [];
    let result: ServingViewResult | undefined;

    try {
      result = await this.readServingViewOwned(context, scopeKey, variantId, retirements);
    } catch (reason) {
      failures.push(reason);
    }

    for (const outcome of await Promise.allSettled(retirements))
      if (outcome.status === "rejected" && !failures.includes(outcome.reason))
        failures.push(outcome.reason);

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Static serving read and retirement failed");

    if (!result) throw new TypeError("Static serving read returned no result");
    return result;
  }

  private async readServingViewOwned(
    context: Context,
    scopeKey: RuntimeApi.ScopeKey,
    variantId: RuntimeApi.VariantId,
    retirements: Promise<void>[],
  ): Promise<ServingViewResult> {
    if (scopeKey !== this.scopeKey) return { kind: "unavailable" };

    const activation = await this.readActivationSource(context, undefined, retirements);
    const fence = await this.readSingleton(
      context,
      { kind: "scope-fence", scopeKey },
      isScopeFenceRow,
      undefined,
      retirements,
    );

    if (!activation || !fence) return { kind: "unavailable" };

    if (activation.row.currentRevision !== this.configuration.publicationRevision)
      return { kind: "changed-during-read" };

    const generation = await this.readSingleton(
      context,
      { kind: "variant-generation", scopeKey, variantId },
      isVariantGenerationRow,
      fence.fence,
      retirements,
    );
    const pointer = await this.readVariantPointer(context, variantId, fence.fence, retirements);

    if (generation === undefined || pointer === undefined) return { kind: "unavailable" };

    if (pointer === null) {
      const activationAfter = await this.readActivationSource(context, fence.fence, retirements);
      const fenceAfter = await this.readSingleton(
        context,
        { kind: "scope-fence", scopeKey },
        isScopeFenceRow,
        fence.fence,
        retirements,
      );
      const generationAfter = await this.readSingleton(
        context,
        { kind: "variant-generation", scopeKey, variantId },
        isVariantGenerationRow,
        fence.fence,
        retirements,
      );
      const pointerAfter = await this.readVariantPointer(
        context,
        variantId,
        fence.fence,
        retirements,
      );

      if (
        !activationAfter ||
        !fenceAfter ||
        generationAfter === undefined ||
        pointerAfter === undefined
      )
        return { kind: "unavailable" };

      if (
        !sameCanonicalValue(activationAfter.row, activation.row) ||
        !sameCanonicalValue(fenceAfter, fence) ||
        !sameCanonicalValue(generationAfter, generation) ||
        pointerAfter !== null
      )
        return { kind: "changed-during-read" };

      return { kind: "no-current-artifact", observedAt: policyInstant(), fence: fence.fence };
    }

    if (
      generation === null ||
      generation.currentGenerationId !== pointer.generationId ||
      generation.currentGenerationOrdinal !== pointer.generationOrdinal ||
      !sameRef(generation.currentGenerationStart, pointer.generationStart)
    )
      return { kind: "changed-during-read" };

    const start = await this.readContent(
      context,
      "generation-start",
      pointer.generationStart,
      retirements,
    );

    if (!start) return { kind: "unavailable" };
    const source = await this.readProducerSource(
      context,
      {
        association: pointer.artifacts.association,
        finalizedTags: pointer.finalizedTags,
        artifactSet: pointer.artifacts,
        expectedStart: start,
      },
      pointer.generationStart,
      retirements,
    );

    if (!source) return { kind: "unavailable" };
    const selectorRead = await this.readMatchingIntents(
      context,
      start,
      source.finalizedTagFacts,
      fence.fence,
      retirements,
    );

    if (selectorRead.kind !== "complete") return selectorRead;

    const activationAfter = await this.readActivationSource(context, fence.fence, retirements);
    const fenceAfter = await this.readSingleton(
      context,
      { kind: "scope-fence", scopeKey },
      isScopeFenceRow,
      fence.fence,
      retirements,
    );
    const generationAfter = await this.readSingleton(
      context,
      { kind: "variant-generation", scopeKey, variantId },
      isVariantGenerationRow,
      fence.fence,
      retirements,
    );
    const pointerAfter = await this.readVariantPointer(
      context,
      variantId,
      fence.fence,
      retirements,
    );
    const intentsAfter = await this.readEffectiveIntentSnapshot(
      context,
      selectorRead.fence,
      retirements,
    );

    if (
      !activationAfter ||
      !fenceAfter ||
      !generationAfter ||
      pointerAfter === undefined ||
      !intentsAfter
    )
      return { kind: "unavailable" };

    if (
      !sameCanonicalValue(activationAfter.row, activation.row) ||
      !sameCanonicalValue(fenceAfter, fence) ||
      fenceAfter.fence !== selectorRead.fence ||
      intentsAfter.fence !== selectorRead.fence ||
      !sameCanonicalValue(generationAfter, generation) ||
      !sameCanonicalValue(pointerAfter, pointer) ||
      !sameCanonicalValue(intentsAfter.rows, selectorRead.intentRows)
    )
      return { kind: "changed-during-read" };

    const observedAt = policyInstant();
    const eligibility = await staticAuthorityPolicy.evaluatePublicationEligibility({
      generationStart: start,
      finalizedTags: source.finalizedTagFacts,
      configuredStaleAt: source.outputs.artifactSet.configuredStaleAt,
      matchingIntents: selectorRead.matchingIntents,
      previouslyEstablishedDeadline: null,
      now: observedAt,
    });

    if (eligibility.kind === "cutoff") return { kind: "cutoff", observedAt, fence: fence.fence };
    if (eligibility.kind !== "eligible") return { kind: "unavailable" };

    const matchingIntents = selectorRead.matchingIntents;
    const view: RuntimeApi.ServingAuthorityView = {
      scopeKey,
      publicationRevision: activation.row.currentRevision,
      revisionAuthorityVersion: activation.row.authorityVersion,
      fence: fenceAfter.fence,
      pointer,
      matchingEffectiveIntents: matchingIntents.map((matched) => matched.intent),
      matchingSelectorCutoffs: matchingIntents.flatMap((matched) =>
        matched.entries.flatMap((entry) => (entry.row === null ? [] : [entry.row])),
      ),
      configuredStaleAt: pointer.artifacts.configuredStaleAt,
      staleEligibleUntil: eligibility.staleEligibleUntil,
      viewDigest: await staticAuthorityPayloadCodec.digestValue({
        scopeKey,
        publicationRevision: activation.row.currentRevision,
        revisionAuthorityVersion: activation.row.authorityVersion,
        fence: fenceAfter.fence,
        pointer,
        matchingIntents: matchingIntents.map((matched) => ({
          intent: matched.intent,
          entries: matched.entries,
        })),
      }),
    };
    const token = await staticAuthorityPolicy.issueServingAuthorityReadToken(
      context,
      view,
      source.outputs.artifactSet,
      source.finalizedTagFacts,
      matchingIntents,
    );

    if (token === null) return { kind: "unavailable" };

    const decisionInput: ServingInput = Object.freeze({
      context,
      readToken: token,
      scopeKey,
      generationStart: start,
      generationStartRef: pointer.generationStart,
      artifactSet: source.outputs.artifactSet,
      finalizedTags: source.finalizedTagFacts,
      view,
      matchingIntents,
      previouslyEstablishedDeadline: view.staleEligibleUntil,
      now: policyInstant(),
    });

    this.servingReads.set(token, {
      context,
      view,
      token,
      generationStart: start,
      generationStartRef: pointer.generationStart,
      artifactSet: source.outputs.artifactSet,
      finalizedTags: source.finalizedTagFacts,
      matchingIntents,
      decisionInput,
    });

    return { kind: "complete", view, token, decisionInput };
  }

  /** Apply the Core serving decision to the exact source retained for this read token. */
  async decideServing(
    context: Context,
    view: RuntimeApi.ServingAuthorityView,
    token: RuntimeApi.ServingAuthorityReadToken,
    now = policyInstant(),
  ): Promise<ServingDecisionResult> {
    const origin = this.servingReads.get(token);

    if (!origin || origin.context !== context || origin.view !== view)
      return { kind: "unavailable" };

    const decisionInput: ServingInput = Object.freeze({ ...origin.decisionInput, now });
    const decision = await staticAuthorityPolicy.decideServing(decisionInput);

    if (decision.kind === "serve")
      return {
        kind: "serve",
        artifactSet: origin.artifactSet,
        cacheKey: decision.cacheKey,
        staleEligibleUntil: decision.staleEligibleUntil,
        decisionInput,
      };

    if (decision.kind === "ineligible") {
      if (decision.reason === "cutoff") return { kind: "deny", reason: "cutoff" };
      if (decision.reason === "stale-expired") return { kind: "deny", reason: "expired" };
      if (decision.reason === "not-current") return { kind: "deny", reason: "revoked" };
      return { kind: "unavailable" };
    }

    return { kind: "unavailable" };
  }

  /** Authorize a payload write at its last synchronous source callsite. */
  checkResolutionPayloadWriteAtCallsite(
    context: Context,
    plan: RuntimeApi.CandidateResolutionPayloadPlan,
    now: RuntimeApi.ClockObservation,
  ): RuntimeApi.PayloadWriteGateResult {
    return staticAuthorityPolicy.checkResolutionPayloadWriteAtCallsite(
      context,
      this.scopeKey,
      plan,
      now,
    );
  }

  /** Dispatch one already prepared immutable payload plan. */
  writePayload(context: Context, plan: RuntimeApi.PayloadWritePlan): Invocation<"payloadWrite"> {
    return this.observe(
      context,
      "payloadWrite",
      { plan },
      invokeProviderOperation(this.runtime, context, "payloadWrite", { plan }),
    );
  }

  /** Read one immutable payload through the provider's exact source reference. */
  readPayload(context: Context, plan: RuntimeApi.PayloadReadPlan): Invocation<"payloadRead"> {
    if (plan.scopeKey !== this.scopeKey)
      throw new TypeError("Payload read scope does not match the fixed provider configuration");

    const captured = plan.phase === "inspect-commit-plan" ? freezeSnapshot(plan) : plan;
    const input =
      captured.phase === "inspect-commit-plan"
        ? Object.freeze({ plan: captured })
        : { plan: captured };

    return this.observe(
      context,
      "payloadRead",
      input,
      invokeProviderOperation(this.runtime, context, "payloadRead", input),
    );
  }

  /** Inspect an immutable write without interpreting absence as proof of nonapplication. */
  inspectPendingPayload(
    context: Context,
    plan: RuntimeApi.PendingPayloadInspectionPlan,
  ): Invocation<"payloadRead"> {
    if (plan.scopeKey !== this.scopeKey)
      throw new TypeError("Pending payload scope does not match the fixed provider configuration");

    return this.readPayload(context, plan);
  }

  /** Authorize a new payload write using the exact configured scope and Core gate. */
  checkPayloadWriteAtCallsite(
    context: Context,
    scopeKey: RuntimeApi.ScopeKey,
    kind: PayloadKind,
    targetDigest: RuntimeApi.ReadDigest,
    regenerationRequestAnchor: RuntimeApi.RegenerationRequestAnchorRef | null,
    deadline: RuntimeApi.PolicyInstant | null,
    now: RuntimeApi.ClockObservation,
  ): RuntimeApi.PayloadWriteGateResult {
    if (scopeKey !== this.scopeKey) return { kind: "expired" };

    return staticAuthorityPolicy.checkPayloadWriteAtCallsite(
      context,
      scopeKey,
      kind,
      targetDigest,
      regenerationRequestAnchor,
      deadline,
      now,
    );
  }

  /** Run the Core callsite gate for an actual prepared transaction. */
  checkPreparedDispatchAtCallsite(
    context: Context,
    facts: RuntimeApi.PreparedAuthorityDispatchFacts,
    now: RuntimeApi.ClockObservation,
  ): RuntimeApi.AuthorityDispatchGateResult {
    return staticAuthorityPolicy.checkPreparedDispatchAtCallsite(context, facts, now);
  }

  /** Validate upload and readback evidence against their original Runtime invocations and receipt reads. */
  async authenticatePublishedArtifactWriteEvidence(
    context: Context,
    evidence: PublishedArtifactWriteEvidence,
  ): Promise<boolean> {
    const uploadOrigin = this.findInvocationOrigin(
      context,
      evidence.uploadReceipt,
      "artifactUpload",
    );
    const readbackOrigin = this.findInvocationOrigin(
      context,
      evidence.readbackReceipt,
      "artifactUpload",
    );
    const uploadContent = this.recordedPayload(context, "provider-receipt", evidence.uploadReceipt);
    const readbackContent = this.recordedPayload(
      context,
      "provider-receipt",
      evidence.readbackReceipt,
    );

    if (!uploadOrigin || !readbackOrigin || !uploadContent || !readbackContent) return false;

    const uploadInput = uploadOrigin.input as RuntimeApi.ArtifactUploadInput;
    const readbackInput = readbackOrigin.input as RuntimeApi.ArtifactUploadInput;
    const uploadResult = uploadOrigin.result as ProviderValue<"artifactUpload"> | undefined;
    const readbackResult = readbackOrigin.result as ProviderValue<"artifactUpload"> | undefined;

    return (
      uploadInput.phase === "write-origin-object" &&
      readbackInput.phase === "verify-origin-object" &&
      uploadInput.originKey === evidence.originKey &&
      readbackInput.originKey === evidence.originKey &&
      uploadResult?.kind === "confirmed" &&
      readbackResult?.kind === "verified" &&
      sameRef(uploadResult.receipt, evidence.uploadReceipt) &&
      sameRef(readbackResult.receipt, evidence.readbackReceipt) &&
      (await sameValue(
        uploadContent,
        evidence.uploadReceiptContent,
        staticAuthorityPayloadCodec,
      )) &&
      (await sameValue(
        readbackContent,
        evidence.readbackReceiptContent,
        staticAuthorityPayloadCodec,
      ))
    );
  }

  /** Re-read and validate every staged payload and provider receipt before sealing outputs. */
  async sealProducerOutput(
    context: Context,
    plan: RuntimeApi.ArtifactSetSealPlan,
  ): Promise<RuntimeApi.ArtifactSetSealInspection> {
    if (
      plan.start.scopeKey !== this.scopeKey ||
      plan.currentGeneration !== plan.start.generationOrdinal
    )
      return { kind: "mismatch", fields: ["generationStart"] };

    const input = await this.readProducerInputFromSealPlan(context, plan);

    if (!input) return { kind: "unavailable" };

    const prepared = await staticAuthorityPolicy.prepareProducerOutputs(this.configuration, input);

    if (prepared.kind !== "complete") return { kind: "mismatch", fields: prepared.fields };

    const publishedDocument =
      prepared.outputs.artifactSet.kind === "terminal-response"
        ? prepared.outputs.artifactSet.responseBody
        : prepared.outputs.artifactSet.document;
    const publishedNavigation =
      prepared.outputs.artifactSet.kind === "resumable-document"
        ? prepared.outputs.artifactSet.navigation
        : null;

    if (
      !sameRef(prepared.outputs.finalizedTags.rawTags, plan.rawTags) ||
      !sameRef(prepared.outputs.artifactSet.metadata, plan.metadata) ||
      !sameRef(publishedDocument.source, plan.body) ||
      !(await sameValue(publishedDocument, plan.publishedDocument, staticAuthorityPayloadCodec)) ||
      !sameOptionalRef(publishedNavigation?.source ?? null, plan.navigation) ||
      !(await sameOptionalValue(
        publishedNavigation,
        plan.publishedNavigation,
        staticAuthorityPayloadCodec,
      )) ||
      prepared.outputs.artifactSet.kind !== plan.artifactKind ||
      !(await sameValue(
        prepared.outputs.artifactSet.ageStalePolicy,
        plan.ageStalePolicy,
        staticAuthorityPayloadCodec,
      )) ||
      !Number.isSafeInteger(plan.sealedAt.epochMs) ||
      plan.sealedAt.observationId.length === 0 ||
      plan.sealedAt.epochMs < prepared.outputs.artifactSet.generatedAt.epochMs ||
      !(await sameValue(prepared.outputs.expectedStart, plan.start, staticAuthorityPayloadCodec))
    )
      return { kind: "mismatch", fields: ["sealed-output"] };

    for (const payload of prepared.payloads) {
      const written = await this.ensurePayloadPersisted(context, payload.ref, payload.bytes);

      if (!written) return { kind: "unavailable" };
    }

    return {
      kind: "complete",
      result: {
        association: prepared.outputs.association,
        finalizedTags: prepared.outputs.finalizedTags,
        artifactSet: prepared.outputs.artifactSet,
        verifiedStart: prepared.outputs.expectedStart,
      },
    };
  }

  /** Read the configured queue's immutable durability profile through the actual adapter. */
  inspectQueueProfile(
    context: Context,
    input: Extract<RuntimeApi.QueueSendInput, { readonly phase: "inspect-profile" }>,
  ): Invocation<"queueSend"> {
    if (this.configuration.resources.provider !== "aws")
      throw new TypeError("Cloudflare wake scheduling uses the Durable Object alarm transaction");

    return this.observe(
      context,
      "queueSend",
      input,
      invokeProviderOperation(this.runtime, context, "queueSend", input),
    );
  }

  /** Convert only the original profile result into a Core-issued local profile. */
  issueQueueProfile(
    context: Context,
    observation: RuntimeApi.QueueDurabilityObservation,
  ): RuntimeApi.QueueDurabilityProfile {
    const configuredResources = this.configuration.resources;

    if (configuredResources.provider !== "aws")
      throw new TypeError("Queue profile requires configured AWS resources");

    const resources = configuredResources;
    const origin = this.profileRecords.get(observation);

    if (
      !origin ||
      origin.context !== context ||
      origin.invocation.command !== "queueSend" ||
      origin.resultKind !== "profile" ||
      observation.queueUrl !== resources.sqsQueueUrl
    )
      throw new TypeError("Queue profile must come from the configured AWS adapter");

    if (!sameQueueObservation(observation, origin.snapshot))
      throw new TypeError("Queue profile result changed after the provider read");

    const profile = staticAuthorityPolicy.issueQueueDurabilityProfile(context, origin.snapshot);

    this.profilesByContext.set(context, profile);
    return profile;
  }

  /** Send one immutable wake only through the configured AWS queue. */
  sendWake(context: Context, input: RuntimeApi.QueueSendInput): Invocation<"queueSend"> {
    if (this.configuration.resources.provider !== "aws")
      throw new TypeError("Cloudflare wake scheduling uses the Durable Object alarm transaction");

    if (
      input.phase === "inspect-workflow-profile" ||
      input.phase === "initial-workflow-candidate" ||
      input.phase === "observe-workflow-successor"
    )
      throw new TypeError("Workflow queue operations require the Vercel provider");

    if (input.scopeKey !== this.scopeKey)
      throw new TypeError("Queue send scope does not match the fixed provider configuration");

    return this.observe(
      context,
      "queueSend",
      input,
      invokeProviderOperation(this.runtime, context, "queueSend", input),
    );
  }

  /** Issue a send-response proof from the exact mapped send result and frozen callsite input. */
  issueSendProof(
    context: Context,
    input: Extract<
      RuntimeApi.QueueSendInput,
      { readonly phase: "initial-candidate" | "accepted-continuation" }
    >,
    result: Extract<RuntimeApi.QueueSendResult, { readonly kind: "confirmed" }>,
  ): RuntimeApi.ProviderHandoffProof {
    const configuredResources = this.configuration.resources;

    if (configuredResources.provider !== "aws")
      throw new TypeError("Send proof requires configured AWS resources");

    const resources = configuredResources;
    const origin = this.findInvocationOrigin(context, result, "queueSend");
    const snapshot = this.evidenceSnapshots.get(result.evidence);
    const fresh = staticAuthorityPolicy.readFreshHandoffObservation(context, input.handoffCheck);
    const freshSource = this.freshHandoffInputs.get(input.handoffCheck);

    if (
      !origin ||
      !this.hasAuthenticatedValue(context, result) ||
      result.kind !== "confirmed" ||
      origin.input !== input ||
      !snapshot ||
      snapshot.provider !== "aws" ||
      !sameEvidence(result.evidence, snapshot) ||
      !sameOptionalRef(result.receipt, snapshot.providerReceipt) ||
      !fresh ||
      !freshSource ||
      freshSource.context !== context ||
      fresh.stepId !== freshSource.input.stepId ||
      fresh.exactTargetDigest !== freshSource.input.exactTargetDigest ||
      fresh.expectedStepVersion !== freshSource.input.expectedStepVersion ||
      fresh.expectedFence !== freshSource.input.expectedFence ||
      !sameOptionalRef(
        fresh.regenerationRequestAnchor,
        freshSource.input.regenerationRequestAnchor,
      ) ||
      !sameOptionalInstant(fresh.deadline, freshSource.input.deadline) ||
      fresh.stepId !== input.stepId ||
      input.scopeKey !== this.scopeKey ||
      input.deliveryContent.deliveryEnvelopeId !== input.envelopeId ||
      input.deliveryContent.stepId !== input.stepId ||
      !Number.isSafeInteger(input.deliveryContent.carrierSequence) ||
      input.deliveryContent.carrierSequence < 1 ||
      input.deliveryContent.job.kind !==
        (input.phase === "initial-candidate" ? "candidate" : "accepted-wake") ||
      !sameOptionalRef(fresh.regenerationRequestAnchor, input.regenerationRequestAnchor) ||
      !sameOptionalInstant(fresh.deadline, input.operationDeadline) ||
      (input.requiredDurableUntil !== null &&
        (!snapshot.queueRetainsUntil ||
          snapshot.queueRetainsUntil.epochMs < input.requiredDurableUntil.epochMs)) ||
      !staticAuthorityPolicy.validateFreshHandoffAtCallsite(
        context,
        {
          stepId: fresh.stepId,
          exactTargetDigest: fresh.exactTargetDigest,
          expectedStepVersion: fresh.expectedStepVersion,
          expectedFence: fresh.expectedFence,
          regenerationRequestAnchor: fresh.regenerationRequestAnchor,
          deadline: fresh.deadline,
        },
        input.handoffCheck,
      ) ||
      snapshot.envelopeId !== input.envelopeId ||
      snapshot.operationId !== input.operationId ||
      snapshot.attemptId !== input.attemptId ||
      snapshot.queueStepId !== input.stepId ||
      snapshot.queueUrl !== resources.sqsQueueUrl
    )
      throw new TypeError("Send proof requires the exact confirmed Runtime invocation");

    const record: RuntimeApi.ProviderHandoffProofRecord = {
      execution: context,
      scopeKey: input.scopeKey,
      provider: "aws",
      envelopeId: input.envelopeId,
      candidateId: null,
      operationId: input.operationId,
      attemptId: input.attemptId,
      evidence: snapshot,
      source: "send-response",
      candidateSequence: null,
      candidateEnvelope: null,
      carrierSequence: input.deliveryContent.carrierSequence,
      regenerationRequestAnchor: input.regenerationRequestAnchor,
      fixedDeadline: input.operationDeadline,
      deliveryEnvelopeId: null,
      receivedAt: null,
    };

    return staticAuthorityPolicy.issueProviderHandoffProof(context, record);
  }

  /** Issue a proof from persisted evidence only when the exact value came from an owned provider read. */
  issuePersistedWakeProof(
    context: Context,
    evidence: RuntimeApi.ProviderHandoffEvidence,
    requiredDurableUntil: RuntimeApi.PolicyInstant,
    profile: RuntimeApi.QueueDurabilityProfile,
  ): RuntimeApi.ProviderHandoffProof {
    const configuredResources = this.configuration.resources;

    if (configuredResources.provider !== "aws")
      throw new TypeError("Persisted queue proof requires configured AWS resources");

    const resources = configuredResources;
    const profileRecord = staticAuthorityPolicy.readQueueDurabilityProfile(context, profile);
    const snapshot = this.evidenceSnapshots.get(evidence);
    const origin = this.findInvocationOrigin(context, evidence);

    if (
      !profileRecord ||
      profileRecord.queueUrl !== resources.sqsQueueUrl ||
      !snapshot ||
      !origin ||
      snapshot.provider !== "aws" ||
      snapshot.queueUrl !== profileRecord.queueUrl ||
      !snapshot.queueRetainsUntil ||
      snapshot.queueRetainsUntil.epochMs < requiredDurableUntil.epochMs
    )
      throw new TypeError(
        "Persisted wake proof requires actual matching queue and payload evidence",
      );

    const parent = this.findEvidenceParent(context, evidence);
    const candidate =
      parent && hasCandidateIdentity(parent) ? (parent as CandidateEvidenceFields) : undefined;
    const anchor = parent && hasAnchorFields(parent) ? (parent as AnchorEvidenceFields) : undefined;
    const proofRecord: RuntimeApi.ProviderHandoffProofRecord = {
      execution: context,
      scopeKey: this.scopeKey,
      provider: "aws",
      envelopeId: snapshot.envelopeId,
      candidateId: candidate?.candidateId ?? null,
      operationId: snapshot.operationId,
      attemptId: snapshot.attemptId,
      evidence: snapshot,
      source: "persisted-wake",
      candidateSequence: candidate?.candidateSequence ?? null,
      candidateEnvelope: candidate?.candidateEnvelope ?? null,
      carrierSequence: candidate?.carrierSequence ?? null,
      regenerationRequestAnchor: anchor?.regenerationRequestAnchor ?? null,
      fixedDeadline: anchor?.fixedDeadline ?? null,
      deliveryEnvelopeId: null,
      receivedAt: null,
    };

    return staticAuthorityPolicy.issueProviderHandoffProof(context, proofRecord);
  }

  /** Issue alarm evidence from the exact committed Durable Object result. */
  issueAlarmWakeProof(
    context: Context,
    result: RuntimeApi.CommittedAlarmWakeResult,
  ): RuntimeApi.ProviderHandoffProof {
    const origin = this.findInvocationOrigin(context, result, "doAlarmTransaction");
    const snapshot = this.alarmResultSnapshots.get(result);

    if (
      !origin ||
      origin.result !== result ||
      !this.hasAuthenticatedValue(context, result) ||
      !snapshot ||
      this.configuration.resources.provider !== "cloudflare" ||
      result.scheduleVersion !== snapshot.scheduleVersion ||
      result.alarmAt !== snapshot.resultAlarmAt ||
      result.wakeEffect !== snapshot.originalWakeEffect ||
      result.wakeEffect.membership !== snapshot.originalMembership ||
      result.alarmAt !== snapshot.wakeEffect.alarmAt ||
      !sameWakeMembership(result.wakeEffect.membership, snapshot.wakeEffect.membership) ||
      result.wakeEffect.scheduleVersion !== snapshot.wakeEffect.scheduleVersion ||
      result.wakeEffect.alarmAt !== snapshot.wakeEffect.alarmAt
    )
      throw new TypeError("Alarm proof requires the exact Cloudflare transaction result");

    const wake = snapshot.wakeEffect;

    if (
      !this.invocationProvenance
        .get(snapshot.originalMembership)
        ?.some(
          (item) =>
            item.context === context &&
            item.command === "doAlarmTransaction" &&
            item.invocation === origin.invocation,
        )
    )
      throw new TypeError("Alarm result does not retain its original wake membership");

    const wakeRef = wake.membership.envelope;

    if (wakeRef.kind !== "wake-envelope")
      throw new TypeError("Cloudflare alarm membership must reference its wake envelope");

    const wakeContent = this.recordedPayload(context, "wake-envelope", wakeRef);

    if (
      !wakeContent ||
      wakeContent.operationId !== wake.membership.operationId ||
      wakeContent.attemptId !== wake.membership.attemptId ||
      wakeContent.dueAt !== wake.membership.dueAt ||
      wake.scheduleVersion !== result.scheduleVersion ||
      !Number.isSafeInteger(wake.scheduleVersion) ||
      wake.scheduleVersion < 1 ||
      !Number.isSafeInteger(wake.alarmAt) ||
      !Number.isSafeInteger(wake.membership.dueAt) ||
      wake.alarmAt > wake.membership.dueAt
    )
      throw new TypeError("Alarm proof does not match the original wake payload and transaction");

    const evidence: RuntimeApi.ProviderHandoffEvidence = Object.freeze({
      provider: "cloudflare",
      envelopeId: wakeContent.envelopeId,
      operationId: wakeContent.operationId,
      attemptId: wakeContent.attemptId,
      queueStepId: null,
      queueUrl: null,
      messageId: null,
      providerReceipt: null,
      queueRetainsUntil: null,
      visibilityUntil: null,
      redriveMode: null,
      queueProfileVersion: null,
      scheduleVersion: wake.scheduleVersion,
    });
    const record: RuntimeApi.ProviderHandoffProofRecord = {
      execution: context,
      scopeKey: this.scopeKey,
      provider: "cloudflare",
      envelopeId: evidence.envelopeId,
      candidateId: null,
      operationId: evidence.operationId,
      attemptId: evidence.attemptId,
      evidence,
      source: "alarm-transaction",
      candidateSequence: null,
      candidateEnvelope: null,
      carrierSequence: null,
      regenerationRequestAnchor: null,
      fixedDeadline: null,
      deliveryEnvelopeId: null,
      receivedAt: null,
    };

    return staticAuthorityPolicy.issueProviderHandoffProof(context, record);
  }

  /** Issue persisted alarm evidence only from actual membership and schedule rows. */
  async issuePersistedAlarmProof(
    context: Context,
    membership: RuntimeApi.WakeMembership,
    schedule: RuntimeApi.WakeScheduleRow,
    retirements: Promise<void>[],
  ): Promise<RuntimeApi.ProviderHandoffProof> {
    const membershipSnapshot = this.authenticatedSnapshots.get(membership) as
      | RuntimeApi.WakeMembership
      | undefined;
    const scheduleSnapshot = this.authenticatedSnapshots.get(schedule) as
      | RuntimeApi.WakeScheduleRow
      | undefined;
    const membershipOrigin = this.findInvocationOrigin(context, membership, "authorityRead");
    const scheduleOrigin = this.findInvocationOrigin(context, schedule, "authorityRead");

    if (
      this.configuration.resources.provider !== "cloudflare" ||
      !membershipSnapshot ||
      !scheduleSnapshot ||
      !membershipOrigin ||
      !scheduleOrigin ||
      !sameWakeMembership(membership, membershipSnapshot) ||
      !sameWakeSchedule(schedule, scheduleSnapshot)
    )
      throw new TypeError("Alarm proof requires actual matching Durable Object rows");

    const membershipInput = membershipOrigin.input as ProviderInput<"authorityRead">;
    const scheduleInput = scheduleOrigin.input as ProviderInput<"authorityRead">;
    const membershipResult = membershipOrigin.result as ProviderValue<"authorityRead">;
    const scheduleResult = scheduleOrigin.result as ProviderValue<"authorityRead">;

    if (
      !membershipInput?.plan?.consistentRead ||
      !scheduleInput?.plan?.consistentRead ||
      membershipInput.plan.query.kind !== "wake-memberships" ||
      membershipInput.plan.query.scopeKey !== this.scopeKey ||
      scheduleInput.plan.query.kind !== "wake-schedule" ||
      scheduleInput.plan.query.scopeKey !== this.scopeKey ||
      membershipResult?.result.kind !== "wake-membership-page" ||
      scheduleResult?.result.kind !== "page"
    )
      throw new TypeError("Alarm proof requires original strong-read results");

    const membershipPage = membershipResult.result.page;
    const schedulePage = scheduleResult.result.page;
    const membershipPageSnapshot = this.authenticatedSnapshots.get(membershipPage) as
      | typeof membershipPage
      | undefined;
    const schedulePageSnapshot = this.authenticatedSnapshots.get(schedulePage) as
      | typeof schedulePage
      | undefined;
    const membershipPageOrigin = this.authorityPageOrigins.get(membershipPage);
    const schedulePageOrigin = this.authorityPageOrigins.get(schedulePage);
    const originalPagesMatch = (): boolean =>
      !!membershipPageOrigin &&
      !!schedulePageOrigin &&
      membershipPageOrigin.context === context &&
      schedulePageOrigin.context === context &&
      membershipPageOrigin.invocation === membershipOrigin.invocation &&
      schedulePageOrigin.invocation === scheduleOrigin.invocation &&
      membershipOrigin.result === membershipPageOrigin.envelope &&
      scheduleOrigin.result === schedulePageOrigin.envelope &&
      membershipResult.result === membershipPageOrigin.result &&
      scheduleResult.result === schedulePageOrigin.result &&
      membershipResult.result.kind === "wake-membership-page" &&
      scheduleResult.result.kind === "page" &&
      membershipResult.result.page === membershipPage &&
      scheduleResult.result.page === schedulePage &&
      membershipPage.rows.length === membershipPageOrigin.rows.length &&
      schedulePage.rows.length === schedulePageOrigin.rows.length &&
      membershipPage.rows.every((row, index) => row === membershipPageOrigin.rows[index]) &&
      schedulePage.rows.every((row, index) => row === schedulePageOrigin.rows[index]);

    if (
      !membershipPageSnapshot ||
      !schedulePageSnapshot ||
      !originalPagesMatch() ||
      !membershipPage.rows.includes(membership) ||
      schedulePage.rows.length !== 1 ||
      schedulePage.rows[0] !== schedule ||
      schedulePage.nextCursor !== null ||
      membershipPage.consistency !== "single-region-strong" ||
      schedulePage.consistency !== "single-region-strong" ||
      membershipPage.fence !== membershipPageSnapshot.fence ||
      membershipPage.scheduleVersion !== membershipPageSnapshot.scheduleVersion ||
      membershipPage.requestCursor !== membershipPageSnapshot.requestCursor ||
      membershipPage.nextCursor !== membershipPageSnapshot.nextCursor ||
      membershipPage.requestCursor !== membershipInput.plan.cursor ||
      membershipInput.plan.query.cursor !== membershipInput.plan.cursor ||
      schedulePage.nextCursor !== schedulePageSnapshot.nextCursor ||
      schedulePage.fence !== schedulePageSnapshot.fence ||
      membershipPage.fence !== schedulePage.fence ||
      membershipPage.scheduleVersion !== schedule.scheduleVersion ||
      schedule.scopeKey !== this.scopeKey ||
      !Number.isSafeInteger(schedule.scheduleVersion) ||
      schedule.scheduleVersion < 1 ||
      schedule.earliestDueAt === null ||
      !Number.isSafeInteger(schedule.earliestDueAt) ||
      !Number.isSafeInteger(membership.dueAt) ||
      schedule.earliestDueAt > membership.dueAt
    )
      throw new TypeError("Alarm proof rows are not one strong schedule observation");

    let envelopeId: string;
    let candidateId: RuntimeApi.CandidateId | null = null;
    let candidateSequence: number | null = null;
    let candidateEnvelope: RuntimeApi.CandidateEnvelopeRef | null = null;
    let regenerationRequestAnchor: RuntimeApi.RegenerationRequestAnchorRef | null = null;
    let fixedDeadline: RuntimeApi.PolicyInstant | null = null;

    if (membership.envelope.kind === "admission-candidate") {
      const candidate = await this.readContent(
        context,
        "admission-candidate",
        membership.envelope,
        retirements,
      );

      if (
        !candidate ||
        candidate.key.scopeKey !== this.scopeKey ||
        candidate.operationId !== membership.operationId ||
        candidate.initialAttemptId !== membership.attemptId ||
        candidate.candidateSequence !== membership.sequence ||
        !Number.isSafeInteger(candidate.candidateSequence) ||
        candidate.candidateSequence < 1 ||
        !candidate.candidateId ||
        !candidate.candidateEnvelopeId
      )
        throw new TypeError("Alarm proof does not match its candidate payload");

      envelopeId = candidate.candidateEnvelopeId;
      candidateId = candidate.candidateId;
      candidateSequence = candidate.candidateSequence;
      candidateEnvelope = membership.envelope;
      regenerationRequestAnchor = candidate.regenerationRequestAnchor;

      if (regenerationRequestAnchor !== null) {
        const anchor = await this.readContent(
          context,
          "regeneration-request-anchor",
          regenerationRequestAnchor,
          retirements,
        );

        if (
          !anchor ||
          anchor.operationId !== candidate.operationId ||
          !Number.isSafeInteger(anchor.fixedDeadline.epochMs) ||
          !anchor.fixedDeadline.observationId
        )
          throw new TypeError("Alarm proof does not match its candidate deadline");

        fixedDeadline = anchor.fixedDeadline;
      }
    } else if (membership.envelope.kind === "wake-envelope") {
      const wake = await this.readContent(
        context,
        "wake-envelope",
        membership.envelope,
        retirements,
      );

      if (
        !wake ||
        !wake.envelopeId ||
        wake.operationId !== membership.operationId ||
        wake.attemptId !== membership.attemptId ||
        wake.dueAt !== membership.dueAt ||
        wake.continuationSequence !== membership.sequence
      )
        throw new TypeError("Alarm proof does not match its persisted wake payload");

      envelopeId = wake.envelopeId;
    } else {
      throw new TypeError("Cloudflare alarm membership has an unsupported envelope");
    }

    const recheck = this.readPage(context, {
      query: { kind: "wake-schedule", scopeKey: this.scopeKey },
      cursor: null,
      limit: 1,
      consistentRead: true,
    });

    retirements.push(recheck.retired);
    const after = await recheck.result;

    await recheck.retired;

    if (
      after.result.kind !== "page" ||
      after.result.page.rows.length !== 1 ||
      after.result.page.nextCursor !== null ||
      after.result.page.consistency !== "single-region-strong" ||
      after.result.page.fence !== schedulePageSnapshot.fence ||
      !isWakeScheduleRow(after.result.page.rows[0]) ||
      !sameWakeSchedule(after.result.page.rows[0], scheduleSnapshot) ||
      !originalPagesMatch() ||
      membershipPage.consistency !== membershipPageSnapshot.consistency ||
      membershipPage.fence !== membershipPageSnapshot.fence ||
      membershipPage.scheduleVersion !== membershipPageSnapshot.scheduleVersion ||
      schedulePage.consistency !== schedulePageSnapshot.consistency ||
      schedulePage.fence !== schedulePageSnapshot.fence ||
      !sameWakeMembership(membership, membershipSnapshot) ||
      !sameWakeSchedule(schedule, scheduleSnapshot)
    )
      throw new TypeError("Alarm schedule changed during payload observation");

    const evidence: RuntimeApi.ProviderHandoffEvidence = Object.freeze({
      provider: "cloudflare",
      envelopeId,
      operationId: membership.operationId,
      attemptId: membership.attemptId,
      queueStepId: null,
      queueUrl: null,
      messageId: null,
      providerReceipt: null,
      queueRetainsUntil: null,
      visibilityUntil: null,
      redriveMode: null,
      queueProfileVersion: null,
      scheduleVersion: schedule.scheduleVersion,
    });

    return staticAuthorityPolicy.issueProviderHandoffProof(context, {
      execution: context,
      scopeKey: this.scopeKey,
      provider: "cloudflare",
      envelopeId,
      candidateId,
      operationId: membership.operationId,
      attemptId: membership.attemptId,
      evidence,
      source: "persisted-wake",
      candidateSequence,
      candidateEnvelope,
      carrierSequence: null,
      regenerationRequestAnchor,
      fixedDeadline,
      deliveryEnvelopeId: null,
      receivedAt: null,
    });
  }

  /** Issue an actual-delivery proof from the original SQS event and the exact envelope payload. */
  issueDeliveryProof(
    context: Context,
    delivery: RuntimeApi.ReceivedDelivery,
    envelope: RuntimeApi.QueueDeliveryEnvelope,
  ): RuntimeApi.ProviderHandoffProof {
    const record = staticAuthorityPolicy.readReceivedDelivery(context, delivery);
    const profile = this.profilesByContext.get(context);
    const profileRecord = profile
      ? staticAuthorityPolicy.readQueueDurabilityProfile(context, profile)
      : undefined;

    if (
      this.configuration.resources.provider !== "aws" ||
      !record ||
      !profileRecord ||
      !this.hasAuthenticatedValue(context, envelope) ||
      record.envelopeId !== envelope.deliveryEnvelopeId ||
      record.queueStepId !== envelope.stepId ||
      record.carrierSequence !== envelope.carrierSequence
    )
      throw new TypeError("Delivery proof requires an authenticated SQS record and envelope");

    const retentionUntil = Object.freeze({
      epochMs: record.sentAt.epochMs + profileRecord.retentionMs,
      observationId: record.sentAt.observationId,
    });
    const evidence: RuntimeApi.ProviderHandoffEvidence = Object.freeze({
      provider: "aws",
      envelopeId: record.envelopeId,
      operationId: record.operationId,
      attemptId: record.attemptId,
      queueStepId: record.queueStepId,
      queueUrl: record.queueUrl,
      messageId: record.messageId,
      providerReceipt: null,
      queueRetainsUntil: retentionUntil,
      visibilityUntil: record.visibilityUntil,
      redriveMode: profileRecord.redriveMode === "unsupported" ? null : profileRecord.redriveMode,
      queueProfileVersion: record.queueProfileVersion,
      scheduleVersion: null,
    });
    const proofRecord: RuntimeApi.ProviderHandoffProofRecord = {
      execution: context,
      scopeKey: record.scopeKey,
      provider: "aws",
      envelopeId: record.envelopeId,
      candidateId: record.candidateId,
      operationId: record.operationId,
      attemptId: record.attemptId,
      evidence,
      source: "actual-sqs-delivery",
      candidateSequence: record.candidateSequence,
      candidateEnvelope: record.candidateEnvelope,
      carrierSequence: record.carrierSequence,
      regenerationRequestAnchor: record.regenerationRequestAnchor,
      fixedDeadline: record.fixedDeadline,
      deliveryEnvelopeId: record.envelopeId,
      receivedAt: record.receivedAt,
    };

    return staticAuthorityPolicy.issueProviderHandoffProof(context, proofRecord);
  }

  /** Read the current live activation row and validate its payload through the Runtime-owned result. */
  async currentPublicationRevision(
    context: Context,
    retirements?: Promise<void>[],
  ): Promise<RuntimeApi.PublicationActivationCheck> {
    const source = await this.readActivationSource(context, undefined, retirements);

    if (!source) return { kind: "unavailable" };

    const target = this.configuration.publicationRevision;

    if (source.row.currentRevision === target) return { kind: "active", revision: source.revision };

    const superseded = await this.readSingleton(
      context,
      {
        kind: "superseded-revision",
        scopeKey: this.scopeKey,
        revision: target,
      },
      isSupersededRevisionRow,
      undefined,
      retirements,
    );

    if (superseded && superseded.supersededBy === source.row.currentRevision)
      return {
        kind: "known-superseded",
        targetActivation: target,
        currentActivation: source.row.currentRevision,
      };

    if (source.row.currentRevision.length === 0)
      return { kind: "not-live-yet", targetActivation: target };

    return {
      kind: "revision-mismatch",
      targetActivation: target,
      currentActivation: source.row.currentRevision,
    };
  }

  /** @internal Read the exact revision authenticated for this execution and port. */
  readAuthenticatedPublicationRevision(
    context: Context,
    revision: RuntimeApi.AuthenticatedPublicationRevision,
  ): RuntimeApi.PublicationRevisionRow | undefined {
    const record = this.authenticatedRevisions.get(revision);

    if (
      !record ||
      record.context !== context ||
      record.configuration !== this.configuration ||
      record.originEntry !== this.originEntry
    )
      return undefined;

    return record.current;
  }

  /** Read a known superseded activation through the strongly consistent authority table. */
  inspectKnownSupersededRevision(
    context: Context,
    revision: RuntimeApi.PublicationActivationId,
  ): Invocation<"authorityRead"> {
    return this.queryInvocation(context, {
      kind: "superseded-revision",
      scopeKey: this.scopeKey,
      revision,
    });
  }

  async issueObservedCloudflareActivationProof(
    context: Context,
    page: RuntimeApi.StrongAuthorityReadPage,
    evidenceRef: Parameters<typeof staticAuthorityPolicy.issueSharedLiveActivationProof>[2],
    content: Parameters<typeof staticAuthorityPolicy.issueSharedLiveActivationProof>[3],
  ): Promise<RuntimeApi.SharedLiveActivationProof | null> {
    const observation = page.cloudflareDeploymentObservation;
    const origin = this.findInvocationOrigin(context, page, "authorityRead");
    const pageOrigin = this.authorityPageOrigins.get(page);
    const snapshot = this.authenticatedSnapshots.get(page) as
      | RuntimeApi.StrongAuthorityReadPage
      | undefined;

    if (
      this.configuration.resources.provider !== "cloudflare" ||
      !observation ||
      !origin ||
      !pageOrigin ||
      !snapshot ||
      pageOrigin.context !== context ||
      pageOrigin.invocation !== origin.invocation ||
      origin.result !== pageOrigin.envelope ||
      page.rows.length !== pageOrigin.rows.length ||
      !page.rows.every((row, index) => row === pageOrigin.rows[index]) ||
      !(await sameValue(page, snapshot, staticAuthorityPayloadCodec))
    )
      return null;

    const input = origin.input as ProviderInput<"authorityRead">;
    const result = origin.result as ProviderValue<"authorityRead">;

    if (
      result.result.kind !== "page" ||
      result.result !== pageOrigin.result ||
      result.result.page !== page ||
      input.plan.query.kind !== "publication-revision" ||
      input.plan.query.scopeKey !== this.scopeKey ||
      input.plan.cursor !== null ||
      page.nextCursor !== null ||
      page.consistency !== "single-region-strong" ||
      page.fence !== observation.expectedFence ||
      observation.scopeKey !== this.scopeKey ||
      observation.activatedIdentity !== this.configuration.publicationRevision ||
      !(await sameValue(
        page.rows[0] ?? null,
        observation.previousRevision,
        staticAuthorityPayloadCodec,
      )) ||
      page.rows.length !== (observation.previousRevision === null ? 0 : 1) ||
      content.scopeKey !== this.scopeKey ||
      content.activatedIdentity !== observation.activatedIdentity ||
      content.previousActivation !== (observation.previousRevision?.currentRevision ?? null) ||
      content.sharedAuthorityVersion !==
        (observation.previousRevision?.authorityVersion ?? 0) + 1 ||
      content.cloudflareVersionId !== observation.versionId ||
      !(await sameValue(
        content.cloudflareVersionIds,
        observation.versionIds,
        staticAuthorityPayloadCodec,
      )) ||
      content.sourceEvidenceDigest !== observation.sourceEvidenceDigest
    )
      return null;

    return staticAuthorityPolicy.issueSharedLiveActivationProof(
      context,
      this.originEntry,
      evidenceRef,
      content,
    );
  }

  /** Issue a live-activation proof only from the current row and its exact sealed evidence. */
  async issueCurrentLiveActivationProof(
    context: Context,
  ): Promise<RuntimeApi.SharedLiveActivationProof | null> {
    const source = await this.readActivationSource(context);

    if (!source || source.row.currentRevision !== this.configuration.publicationRevision)
      return null;

    return source.proof;
  }

  /** Prove full expiry from the actual strongly read key-association row. */
  async inspectFullExpiry(
    context: Context,
    key: RuntimeApi.KeyAddress,
    observedAt: RuntimeApi.PolicyInstant,
  ): Promise<RuntimeApi.FullExpiryProof | null> {
    if (key.scopeKey !== this.scopeKey) return null;

    const rows = await this.readRows(context, { kind: "key", key });

    if (!rows) return null;

    const row = rows.find(isKeyAssociationRow);

    if (
      !row ||
      rows.length !== 1 ||
      !sameKey(row.key, key) ||
      row.lookupUntil === null ||
      observedAt.epochMs < row.lookupUntil.epochMs ||
      !this.hasAuthenticatedValue(context, row)
    )
      return null;

    try {
      return staticAuthorityPolicy.issueFullExpiryProof(context, {
        key: row.key,
        previousOperationId: row.operationId,
        keyEpoch: row.keyEpoch,
        keyRowVersion: row.rowVersion,
        observedAt,
        lookupUntil: row.lookupUntil,
      });
    } catch {
      return null;
    }
  }

  /** Dispatch admission through the provider's selected authority boundary. */
  admit(context: Context, input: RuntimeApi.AdmitOperationInput): AdmissionInvocation {
    if (
      input.phase === "prepare-dispatch" &&
      !this.isCapabilitySetAllowed(context, input.capabilities)
    )
      throw new TypeError("Admission capabilities are not issued by this execution");

    if (this.configuration.resources.provider === "aws")
      return {
        provider: "aws",
        invocation: this.observe(
          context,
          "admitOperation",
          input,
          invokeProviderOperation(this.runtime, context, "admitOperation", input),
        ),
      };

    return {
      provider: "cloudflare",
      invocation: this.observe(
        context,
        "doAlarmTransaction",
        input,
        invokeProviderOperation(this.runtime, context, "doAlarmTransaction", input),
      ),
    };
  }

  /** Dispatch one immutable authority transition without rebuilding its provider input. */
  transition(
    context: Context,
    input: RuntimeApi.AuthorityTransitionInput,
  ): Invocation<"authorityTransition"> {
    if (
      input.kind === "prepare-dispatch" &&
      !this.isCapabilitySetAllowed(context, input.capabilities)
    )
      throw new TypeError("Transition capabilities are not issued by this execution");

    return this.observe(
      context,
      "authorityTransition",
      input,
      invokeProviderOperation(this.runtime, context, "authorityTransition", input),
    );
  }

  /** Verify every actual applied range against its plan, marker, and immutable selector bytes. */
  async verifySelectors(
    context: Context,
    plan: RuntimeApi.VerifySelectorIndexPlan,
  ): Promise<RuntimeApi.SelectorVerifyResult> {
    const intentRows = await this.readRows(context, {
      kind: "pending-intents",
      scopeKey: this.scopeKey,
    });

    if (!intentRows) return { kind: "unavailable" };

    const intents = intentRows
      .filter((row): row is RuntimeApi.EffectiveIntentRow =>
        staticAuthorityPayloadCodec.isEffectiveIntentRow(row),
      )
      .filter(
        (intent) =>
          intent.operationId === plan.operationId && sameRef(intent.manifest, plan.manifest),
      );

    if (intents.length !== 1) return { kind: "mismatch", reason: "count" };

    const intent = intents[0];

    if (!intent) return { kind: "mismatch", reason: "count" };
    if (intent.indexState !== "pending") return { kind: "conflict" };

    const manifest = await this.readContent(context, "selector-manifest", plan.manifest);

    if (!manifest) return { kind: "unavailable" };

    const progressRows = await this.readRows(context, {
      kind: "selector-materialization-progress",
      scopeKey: this.scopeKey,
      operationId: plan.operationId,
      selectorSetId: plan.selectorSetId,
    });

    if (!progressRows) return { kind: "unavailable" };

    const progressMatches = progressRows.filter(
      (row): row is RuntimeApi.SelectorMaterializationProgressRow =>
        staticAuthorityPayloadCodec.isSelectorMaterializationProgressRow(row),
    );

    if (progressMatches.length !== 1) return { kind: "unavailable" };

    const initialProgress = progressMatches[0];

    if (!initialProgress) return { kind: "unavailable" };
    const initialFence = await this.readSingleton(
      context,
      { kind: "scope-fence", scopeKey: this.scopeKey },
      isScopeFenceRow,
    );

    if (!initialFence) return { kind: "unavailable" };

    if (
      initialFence.fence !== plan.expectedFence ||
      initialProgress.progressVersion !== plan.expectedProgress
    )
      return { kind: "conflict" };

    const fold = await staticAuthorityPolicy.beginSelectorCoverageFold({
      scopeKey: this.scopeKey,
      plan,
      intent,
      manifestRef: plan.manifest,
      manifest,
    });

    if (!fold) {
      if (plan.expectedCount !== manifest.count) return { kind: "mismatch", reason: "count" };
      return { kind: "mismatch", reason: "digest" };
    }

    const associationRows = await this.readRows(context, {
      kind: "applied-selector-ranges",
      scopeKey: this.scopeKey,
      operationId: plan.operationId,
      selectorSetId: plan.selectorSetId,
    });

    if (!associationRows) return { kind: "unavailable" };

    const associations: RuntimeApi.AppliedSelectorRangeAssociationRow[] = [];

    for (const row of associationRows) {
      if (!staticAuthorityPayloadCodec.isAppliedSelectorRangeAssociationRow(row))
        return { kind: "mismatch", reason: "missing-or-extra-row" };

      associations.push(row);
    }

    let currentFold = fold;

    for (const association of associations) {
      const markerRows = await this.readRows(context, {
        kind: "commit-attempt",
        scopeKey: this.scopeKey,
        commitAttemptId: association.commitAttemptId,
      });

      if (!markerRows) return { kind: "unavailable" };

      const markers = markerRows.filter((row): row is RuntimeApi.CommitAttemptRow =>
        staticAuthorityPayloadCodec.isCommitAttemptRow(row),
      );

      if (markers.length !== 1) return { kind: "unavailable" };
      const marker = markers[0];

      if (!marker) return { kind: "unavailable" };

      const authorityPlan = await this.readContent(
        context,
        "authority-commit-plan",
        association.planRef,
      );
      const rangeContent = await this.readContent(context, "selector-range", association.rangeRef);

      if (!authorityPlan || !rangeContent) return { kind: "unavailable" };

      const entries: Array<{
        readonly ref: RuntimeApi.SelectorEntryRef;
        readonly content: RuntimeApi.SemanticSelector;
      }> = [];

      for (const row of rangeContent.rows) {
        const ref = manifest.entries[row.sequence - 1];

        if (!ref || !sameRef(ref, row.selectorEntry))
          return { kind: "mismatch", reason: "missing-or-extra-row" };

        const content = await this.readContent(context, "selector-entry", ref);

        if (!content) return { kind: "unavailable" };

        entries.push({ ref, content });
      }

      const advanced = await staticAuthorityPolicy.foldSelectorCoverageRange(currentFold, {
        association,
        marker,
        plan: authorityPlan,
        rangeContent,
        entries,
      });

      if (advanced.kind !== "advanced") return { kind: "mismatch", reason: "missing-or-extra-row" };

      currentFold = advanced.fold;
    }

    const finalProgressRows = await this.readRows(context, {
      kind: "selector-materialization-progress",
      scopeKey: this.scopeKey,
      operationId: plan.operationId,
      selectorSetId: plan.selectorSetId,
    });
    const finalIntentRows = await this.readRows(context, {
      kind: "pending-intents",
      scopeKey: this.scopeKey,
    });
    const finalFence = await this.readSingleton(
      context,
      { kind: "scope-fence", scopeKey: this.scopeKey },
      isScopeFenceRow,
    );

    if (!finalProgressRows || !finalIntentRows || !finalFence) return { kind: "unavailable" };

    const finalProgressMatches = finalProgressRows.filter(
      (row): row is RuntimeApi.SelectorMaterializationProgressRow =>
        staticAuthorityPayloadCodec.isSelectorMaterializationProgressRow(row),
    );

    if (finalProgressMatches.length !== 1) return { kind: "unavailable" };
    const finalProgress = finalProgressMatches[0];

    if (!finalProgress) return { kind: "unavailable" };

    if (
      finalFence.rowVersion !== initialFence.rowVersion ||
      finalFence.fence !== initialFence.fence ||
      !(await sameValue(finalProgress, initialProgress, staticAuthorityPayloadCodec)) ||
      !(await sameValue(finalIntentRows, intentRows, staticAuthorityPayloadCodec))
    )
      return { kind: "conflict" };

    const completed = staticAuthorityPolicy.completeSelectorCoverageFold({
      fold: currentFold,
      currentProgress: finalProgress,
      finalScopeFence: finalFence.fence,
    });

    if (completed.kind === "incomplete")
      return {
        kind: "incomplete",
        nextSequence: completed.nextSequence,
        progressVersion: finalProgress.progressVersion,
      };

    if (completed.kind !== "complete") return { kind: "mismatch", reason: "missing-or-extra-row" };

    const receipt = await staticAuthorityPolicy.issueSelectorVerificationReceipt({
      context,
      scopeKey: this.scopeKey,
      manifestRef: plan.manifest,
      manifest,
      verification: completed.verification,
    });

    if (!receipt) return { kind: "mismatch", reason: "digest" };

    return { kind: "verified", receipt };
  }

  /** Upload an artifact only through the fixed provider driver. */
  upload(context: Context, input: RuntimeApi.ArtifactUploadInput): Invocation<"artifactUpload"> {
    return this.observe(
      context,
      "artifactUpload",
      input,
      invokeProviderOperation(this.runtime, context, "artifactUpload", input),
    );
  }

  /** Purge exact targets through the configured provider. */
  purge(context: Context, input: RuntimeApi.ProviderPurgeInput): Invocation<"providerPurge"> {
    if (input.provider !== this.configuration.resources.provider)
      throw new TypeError("Purge provider does not match the fixed configuration");

    return this.observe(
      context,
      "providerPurge",
      input,
      invokeProviderOperation(this.runtime, context, "providerPurge", input),
    );
  }

  /** Finish an SQS delivery only from a Core-built terminal or confirmed-successor plan. */
  finishDelivery(
    context: Context,
    input: RuntimeApi.DeliveryFinishInput,
  ): Invocation<"deliveryFinish"> {
    if (this.configuration.resources.provider !== "aws")
      throw new TypeError("Cloudflare alarm membership is settled by its atomic transaction");

    const record = staticAuthorityPolicy.readReceivedDelivery(context, input.delivery);

    if (!record || record.scopeKey !== this.scopeKey)
      throw new TypeError("Delivery finish requires the exact local received-delivery capability");

    return this.observe(
      context,
      "deliveryFinish",
      input,
      invokeProviderOperation(this.runtime, context, "deliveryFinish", input),
    );
  }

  /** Run only the configured Cloudflare alarm transaction. */
  transactAlarm(
    context: Context,
    input: RuntimeApi.DoAlarmTransactionInput,
  ): Invocation<"doAlarmTransaction"> {
    if (this.configuration.resources.provider !== "cloudflare")
      throw new TypeError("AWS wake scheduling uses SQS");

    return this.observe(
      context,
      "doAlarmTransaction",
      input,
      invokeProviderOperation(this.runtime, context, "doAlarmTransaction", input),
    );
  }

  /** Read a payload by its exact kind and immutable reference. */
  inspectPayload<K extends PayloadKind>(
    context: Context,
    kind: K,
    ref: PayloadRef<K>,
  ): Invocation<"payloadRead"> {
    if (ref.kind !== kind)
      throw new TypeError("Payload reference kind does not match the requested content");

    return this.readPayload(context, {
      phase: "read-sealed",
      kind,
      scopeKey: this.scopeKey,
      ref,
    } as RuntimeApi.PayloadReadPlan);
  }

  /** Read one key association through a strong base-table query. */
  inspectAdmission(context: Context, key: RuntimeApi.KeyAddress): Invocation<"authorityRead"> {
    if (key.scopeKey !== this.scopeKey)
      throw new TypeError("Admission key scope does not match the fixed provider configuration");

    return this.queryInvocation(context, { kind: "key", key });
  }

  /** Read one immutable commit marker without inferring absence from an unavailable response. */
  inspectCommit(
    context: Context,
    commitAttemptId: RuntimeApi.CommitAttemptId,
  ): Invocation<"authorityRead"> {
    return this.queryInvocation(context, {
      kind: "commit-attempt",
      scopeKey: this.scopeKey,
      commitAttemptId,
    });
  }

  /** Read the exact immutable commit-plan bytes by logical commit identity. */
  inspectCommitPlan(
    context: Context,
    commitAttemptId: RuntimeApi.CommitAttemptId,
  ): Invocation<"payloadRead"> {
    const plan: RuntimeApi.PayloadReadPlan = Object.freeze({
      phase: "inspect-commit-plan",
      scopeKey: this.scopeKey,
      commitAttemptId,
    });

    return this.readPayload(context, plan);
  }

  /** Recheck the immutable prepared step against a fresh local observation. */
  checkHandoffAtCallsite(
    context: Context,
    stepId: RuntimeApi.ExternalStepId,
    targetDigest: RuntimeApi.ReadDigest,
    expectedStepVersion: RuntimeApi.RowVersion,
    expectedFence: RuntimeApi.FenceVersion,
    regenerationRequestAnchor: RuntimeApi.RegenerationRequestAnchorRef | null,
    deadline: RuntimeApi.PolicyInstant | null,
    now: RuntimeApi.ClockObservation,
  ): RuntimeApi.HandoffGateResult {
    const input: FreshHandoffCheck = {
      stepId,
      exactTargetDigest: targetDigest,
      expectedStepVersion,
      expectedFence,
      regenerationRequestAnchor,
      deadline,
    };
    const result = staticAuthorityPolicy.checkHandoffAtCallsite(context, input, now);

    if (result.kind === "allowed") {
      this.freshHandoffInputs.set(result.observation, { context, input });
      return { kind: "allowed", check: result.observation };
    }

    return { kind: "expired", checkedAt: result.observedAt, deadline: result.deadline };
  }

  private queryInvocation(context: Context, query: AuthorityQuery): Invocation<"authorityRead"> {
    const plan: StrongReadPlan = {
      query,
      cursor: null,
      limit: 100,
      consistentRead: true,
    };

    return this.readPage(context, plan);
  }

  private async readRows(
    context: Context,
    query: AuthorityQuery,
    expectedFence?: RuntimeApi.FenceVersion,
    retirements?: Promise<void>[],
  ): Promise<readonly AuthorityRow[] | null> {
    const snapshot = await this.readRowsSnapshot(context, query, expectedFence, retirements);

    return snapshot?.rows ?? null;
  }

  private async readRowsSnapshot(
    context: Context,
    query: AuthorityQuery,
    expectedFence?: RuntimeApi.FenceVersion,
    retirements?: Promise<void>[],
  ): Promise<{
    readonly rows: readonly AuthorityRow[];
    readonly fence: RuntimeApi.FenceVersion;
  } | null> {
    const rows: AuthorityRow[] = [];
    const seenCursors = new Set<string>();
    let cursor: RuntimeApi.ReadCursor = null;
    let fence: RuntimeApi.FenceVersion | null = null;

    for (;;) {
      const plan: StrongReadPlan = { query, cursor, limit: 100, consistentRead: true };
      const invocation = this.readPage(context, plan);

      if (retirements) {
        retirements.push(invocation.retired);
        void invocation.retired.catch(() => undefined);
      }

      const result = await invocation.result;

      if (retirements) await invocation.retired;
      if (result.result.kind !== "page") return null;

      const page = retirements
        ? await this.captureCandidateHistoryPage(context, plan, result.result.page)
        : result.result.page;

      if (
        !page ||
        page.consistency !== "single-region-strong" ||
        (fence !== null && fence !== page.fence) ||
        (expectedFence !== undefined && expectedFence !== page.fence)
      )
        return null;

      fence = page.fence;
      rows.push(...page.rows);
      if (page.nextCursor === null) return fence === null ? null : { rows, fence };

      if (seenCursors.has(page.nextCursor)) return null;

      seenCursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }
  }

  private async readEffectiveIntentSnapshot(
    context: Context,
    expectedFence?: RuntimeApi.FenceVersion,
    retirements?: Promise<void>[],
  ): Promise<{
    readonly rows: readonly RuntimeApi.EffectiveIntentRow[];
    readonly fence: RuntimeApi.FenceVersion;
  } | null> {
    if (this.configuration.resources.provider !== "cloudflare") return null;

    const pending = await this.readRowsSnapshot(
      context,
      {
        kind: "pending-intents",
        scopeKey: this.scopeKey,
      },
      expectedFence,
      retirements,
    );

    if (!pending) return null;

    const active = await this.readRowsSnapshot(
      context,
      {
        kind: "active-intents",
        scopeKey: this.scopeKey,
      },
      pending.fence,
      retirements,
    );

    if (!active || active.fence !== pending.fence) return null;

    const rows: RuntimeApi.EffectiveIntentRow[] = [];
    const seenOperations = new Set<RuntimeApi.OperationId>();

    for (const row of pending.rows) {
      if (
        !isEffectiveIntentRow(row) ||
        row.indexState !== "pending" ||
        seenOperations.has(row.operationId)
      )
        return null;

      seenOperations.add(row.operationId);
      rows.push(row);
    }

    for (const row of active.rows) {
      if (
        !isEffectiveIntentRow(row) ||
        row.indexState !== "active" ||
        seenOperations.has(row.operationId)
      )
        return null;

      seenOperations.add(row.operationId);
      rows.push(row);
    }

    return { rows, fence: pending.fence };
  }

  private async readSingleton<T extends AuthorityRow>(
    context: Context,
    query: AuthorityQuery,
    guard: (row: AuthorityRow) => row is T,
    expectedFence?: RuntimeApi.FenceVersion,
    retirements?: Promise<void>[],
  ): Promise<T | null | undefined> {
    const snapshot = await this.readRowsSnapshot(context, query, expectedFence, retirements);

    if (!snapshot) return undefined;
    const rows = snapshot.rows;

    if (rows.length === 0) return null;
    const row = rows[0];

    if (rows.length !== 1 || !row || !guard(row)) return undefined;

    if (
      retirements &&
      query.kind === "scope-fence" &&
      (!isScopeFenceRow(row) || row.fence !== snapshot.fence)
    )
      return undefined;

    return row;
  }

  private async readVariantPointer(
    context: Context,
    variantId: RuntimeApi.VariantId,
    expectedFence?: RuntimeApi.FenceVersion,
    retirements?: Promise<void>[],
  ): Promise<RuntimeApi.VariantPointerRow | null | undefined> {
    const rows = await this.readRows(
      context,
      { kind: "variant", scopeKey: this.scopeKey, variantId },
      expectedFence,
      retirements,
    );

    if (!rows) return undefined;

    if (rows.length === 0) return null;

    const row = rows[0];

    if (rows.length !== 1 || !row || !isVariantPointerRow(row)) return undefined;

    return row;
  }

  private async readContent<K extends PayloadKind>(
    context: Context,
    kind: K,
    ref: PayloadRef<K>,
    retirements?: Promise<void>[],
  ): Promise<PayloadContent<K> | null> {
    const invocation = this.inspectPayload(context, kind, ref);

    if (retirements) {
      retirements.push(invocation.retired);
      void invocation.retired.catch(() => undefined);
    }

    const response = await invocation.result;

    if (retirements) await invocation.retired;
    const result = response.result;

    if (
      !isPayloadRead(result) ||
      !("phase" in result) ||
      result.phase !== "read" ||
      result.kind !== kind ||
      !sameRef(result.ref, ref) ||
      !this.hasAuthenticatedValue(context, result.content)
    )
      return null;

    let snapshot: PayloadContent<K>;

    try {
      snapshot = freezeSnapshot(result.content) as PayloadContent<K>;
    } catch {
      return null;
    }

    const origin = this.findInvocationOrigin(context, result.content);

    if (!origin) return null;
    this.remember(context, snapshot, origin);

    const values = this.payloadContentsByContext.get(context) ?? new Map<string, PayloadOrigin>();

    values.set(payloadAddress(kind, ref), {
      context,
      kind,
      ref,
      content: snapshot as PayloadContent<PayloadKind>,
    });
    this.payloadContentsByContext.set(context, values);
    return snapshot;
  }

  private async readProducerSource(
    context: Context,
    outputs: RuntimeApi.SealedProducerOutputs,
    startRef: RuntimeApi.GenerationStartRef,
    retirements?: Promise<void>[],
  ): Promise<ProducerSource | null> {
    const associationContent = await this.readContent(
      context,
      "producer-association",
      outputs.association,
      retirements,
    );
    const finalizedTagFacts = await this.readContent(
      context,
      "raw-finalized-tags",
      outputs.finalizedTags.rawTags,
      retirements,
    );
    const metadata = await this.readContent(
      context,
      "producer-metadata",
      outputs.artifactSet.metadata,
      retirements,
    );

    if (!associationContent || !finalizedTagFacts || !metadata) return null;

    const document =
      outputs.artifactSet.kind === "terminal-response"
        ? outputs.artifactSet.responseBody
        : outputs.artifactSet.document;
    const documentBody = await this.readContent(
      context,
      "document-body",
      document.source,
      retirements,
    );

    if (!documentBody) return null;

    const navigation =
      outputs.artifactSet.kind === "resumable-document" ? outputs.artifactSet.navigation : null;
    const navigationBody = navigation
      ? await this.readContent(context, "navigation-body", navigation.source, retirements)
      : null;

    if (navigation && !navigationBody) return null;

    const documentUpload = await this.readContent(
      context,
      "provider-receipt",
      document.uploadReceipt,
      retirements,
    );
    const documentReadback = await this.readContent(
      context,
      "provider-receipt",
      document.readbackReceipt,
      retirements,
    );

    if (!documentUpload || !documentReadback) return null;

    const navigationUpload = navigation
      ? await this.readContent(context, "provider-receipt", navigation.uploadReceipt, retirements)
      : null;
    const navigationReadback = navigation
      ? await this.readContent(context, "provider-receipt", navigation.readbackReceipt, retirements)
      : null;

    if (navigation && (!navigationUpload || !navigationReadback)) return null;

    const start = await this.readContent(context, "generation-start", startRef, retirements);

    if (!start || !(await sameValue(start, outputs.expectedStart, staticAuthorityPayloadCodec)))
      return null;

    const input: ProducerOutputBuildInput = {
      start,
      documentBody,
      navigationBody: navigation ? navigationBody : null,
      metadata,
      tags: finalizedTagFacts,
      artifactKind: outputs.artifactSet.kind,
      documentWrite: {
        originKey: document.originKey,
        uploadReceipt: document.uploadReceipt,
        uploadReceiptContent: documentUpload,
        readbackReceipt: document.readbackReceipt,
        readbackReceiptContent: documentReadback,
      },
      navigationWrite:
        navigation && navigationUpload && navigationReadback
          ? {
              originKey: navigation.originKey,
              uploadReceipt: navigation.uploadReceipt,
              uploadReceiptContent: navigationUpload,
              readbackReceipt: navigation.readbackReceipt,
              readbackReceiptContent: navigationReadback,
            }
          : null,
    };

    const prepared = await staticAuthorityPolicy.prepareProducerOutputs(this.configuration, input);

    if (
      prepared.kind !== "complete" ||
      !(await sameValue(prepared.outputs, outputs, staticAuthorityPayloadCodec)) ||
      !(await sameValue(
        prepared.associationContent,
        associationContent,
        staticAuthorityPayloadCodec,
      ))
    )
      return null;

    return {
      outputs,
      associationContent,
      finalizedTagFacts,
      input,
    };
  }

  private async readMatchingIntents(
    context: Context,
    start: RuntimeApi.GenerationStart,
    tags: RuntimeApi.FinalizedTagFacts,
    expectedFence: RuntimeApi.FenceVersion,
    retirements?: Promise<void>[],
  ): Promise<
    | {
        readonly kind: "complete";
        readonly matchingIntents: MatchedIntents;
        readonly intentRows: readonly RuntimeApi.EffectiveIntentRow[];
        readonly fence: RuntimeApi.FenceVersion;
      }
    | { readonly kind: "unavailable" }
  > {
    const intentSnapshot = await this.readEffectiveIntentSnapshot(
      context,
      expectedFence,
      retirements,
    );

    if (!intentSnapshot) return { kind: "unavailable" };

    const matching: MatchedIntent[] = [];

    for (const intent of intentSnapshot.rows) {
      const manifest = await this.readContent(
        context,
        "selector-manifest",
        intent.manifest,
        retirements,
      );

      if (!manifest || manifest.count !== manifest.entries.length) return { kind: "unavailable" };

      const matchedEntries: MatchedSelector[] = [];

      for (const [index, entryRef] of manifest.entries.entries()) {
        const selector = await this.readContent(context, "selector-entry", entryRef, retirements);

        if (!selector) return { kind: "unavailable" };
        const matchResult = selectorMatchesGeneration(selector, start, tags);

        if (matchResult === null) return { kind: "unavailable" };
        if (!matchResult) continue;

        if (intent.indexState === "pending") {
          matchedEntries.push({ row: null, selector, selectorRef: entryRef, manifest });
          continue;
        }

        const selectorSnapshot: Awaited<ReturnType<typeof this.readRowsSnapshot>> =
          await this.readRowsSnapshot(
            context,
            {
              kind: "selector",
              scopeKey: this.scopeKey,
              selector,
            },
            intentSnapshot.fence,
            retirements,
          );

        if (!selectorSnapshot || selectorSnapshot.rows.some((row) => !isSelectorIndexRow(row)))
          return { kind: "unavailable" };

        const selectorDigest = await staticAuthorityPayloadCodec.digestValue(selector);
        const entrySequence = index + 1;
        const matches = selectorSnapshot.rows
          .filter(isSelectorIndexRow)
          .filter(
            (row) =>
              row.operationId === intent.operationId &&
              row.selectorSetId === manifest.selectorSetId &&
              row.sequence === entrySequence &&
              row.selectorKind === selector.kind &&
              sameRef(row.selectorEntry, entryRef) &&
              sameRef(row.manifest, intent.manifest) &&
              row.operationKind === intent.operationKind &&
              sameFreshness(row.freshness, intent.freshness) &&
              row.requiredPurge === intent.requiredPurge &&
              sameOptionalInstant(row.acceptedAt, intent.acceptedAt) &&
              sameOptionalInstant(row.effectiveAt, intent.effectiveAt) &&
              row.cutoffFence === intent.cutoffFence &&
              row.selectorDigest === selectorDigest,
          );

        const resolved = matches;

        if (resolved.length !== 1) return { kind: "unavailable" };
        const row = resolved[0];

        if (!row) return { kind: "unavailable" };

        matchedEntries.push({ row, selector });
      }

      if (matchedEntries.length > 0) matching.push({ intent, entries: matchedEntries });
    }

    return {
      kind: "complete",
      matchingIntents: matching,
      intentRows: intentSnapshot.rows,
      fence: intentSnapshot.fence,
    };
  }

  private recordedPayload<K extends PayloadKind>(
    context: Context,
    kind: K,
    ref: PayloadRef<K>,
  ): PayloadContent<K> | null {
    const record = this.payloadContentsByContext.get(context)?.get(payloadAddress(kind, ref));

    if (!record || record.context !== context || record.kind !== kind || !sameRef(record.ref, ref))
      return null;

    return record.content as PayloadContent<K>;
  }

  private async readActivationSource(
    context: Context,
    expectedFence?: RuntimeApi.FenceVersion,
    retirements?: Promise<void>[],
  ): Promise<ActivationSource | null> {
    const rows = await this.readRows(
      context,
      {
        kind: "publication-revision",
        scopeKey: this.scopeKey,
      },
      expectedFence,
      retirements,
    );
    const row = rows?.[0];

    if (!rows || rows.length !== 1 || !row || !isPublicationRevisionRow(row)) return null;

    const content = await this.readContent(
      context,
      "shared-live-activation",
      row.activationEvidence,
      retirements,
    );

    if (
      !content ||
      content.scopeKey !== this.scopeKey ||
      content.activatedIdentity !== row.currentRevision ||
      content.sharedAuthorityVersion !== row.authorityVersion ||
      !this.hasAuthenticatedValue(context, row)
    )
      return null;

    const proof = await staticAuthorityPolicy.issueSharedLiveActivationProof(
      context,
      this.originEntry,
      row.activationEvidence,
      content,
    );

    if (!proof) return null;

    const revision = Object.freeze({}) as RuntimeApi.AuthenticatedPublicationRevision;

    this.authenticatedRevisions.set(revision, {
      context,
      configuration: this.configuration,
      current: row,
      originEntry: this.originEntry,
      proof,
    });

    return { row, content, proof, revision };
  }

  private async ensurePayloadPersisted(
    context: Context,
    ref: PayloadRef<PayloadKind>,
    bytes: Uint8Array,
  ): Promise<boolean> {
    const content = await this.readContent(context, ref.kind, ref as PayloadRef<PayloadKind>);

    if (content === null) return false;

    const encoded = await staticAuthorityPayloadCodec.encode(ref.kind, content);

    return (
      encoded.digest === ref.digest &&
      encoded.bytes.byteLength === ref.byteLength &&
      sameBytes(encoded.bytes, bytes)
    );
  }

  private observe<K extends ProviderCommand>(
    context: Context,
    command: K,
    input: ProviderInput<K>,
    invocation: Invocation<K>,
  ): Invocation<K> {
    const origin: InvocationOrigin = { context, command, input, invocation, result: undefined };

    this.invocationProvenance.set(invocation as object, [origin]);
    void invocation.result.then(
      (value) => {
        origin.result = value;
        this.remember(context, value, origin);
      },
      () => undefined,
    );
    return invocation;
  }

  private remember(
    context: Context,
    value: unknown,
    origin: InvocationOrigin,
    seen = new WeakSet<object>(),
    parent?: object,
  ): void {
    if (value === null || typeof value !== "object" || seen.has(value)) return;

    seen.add(value);
    const origins = this.invocationProvenance.get(value) ?? [];

    if (!origins.some((item) => item.invocation === origin.invocation)) origins.push(origin);
    this.invocationProvenance.set(value, origins);

    if (parent && isProviderHandoffEvidence(value)) {
      const parents = this.evidenceParents.get(value) ?? [];

      parents.push(parent);
      this.evidenceParents.set(value, parents);
      this.evidenceSnapshots.set(value, snapshotEvidence(value));
    }

    if (origin.command === "doAlarmTransaction" && isCommittedAlarmResult(value)) {
      try {
        this.alarmResultSnapshots.set(value, {
          scheduleVersion: value.scheduleVersion,
          resultAlarmAt: value.alarmAt,
          originalWakeEffect: value.wakeEffect,
          originalMembership: value.wakeEffect.membership,
          wakeEffect: freezeSnapshot(value.wakeEffect),
        });
      } catch {}
    }

    if (
      origin.command === "queueSend" &&
      isQueueResult(value) &&
      value.kind === "profile" &&
      isObject(value.observation)
    ) {
      this.profileRecords.set(value.observation, {
        context,
        invocation: origin.invocation as Invocation<"queueSend">,
        resultKind: "profile",
        snapshot: snapshotQueueObservation(value.observation),
      });
    }

    if (
      origin.command === "authorityRead" &&
      isObject(value) &&
      Array.isArray(value.rows) &&
      isObject(origin.result) &&
      isObject(origin.result.result) &&
      origin.result.result.page === value
    ) {
      this.authorityPageOrigins.set(value, {
        context,
        invocation: origin.invocation,
        envelope: origin.result,
        result: origin.result.result,
        rows: Object.freeze([...value.rows]),
      });
    }

    if (
      (origin.command === "authorityRead" &&
        isObject(value) &&
        Array.isArray(value.rows) &&
        typeof value.fence === "number" &&
        value.consistency === "single-region-strong") ||
      (origin.command === "payloadRead" &&
        isObject(origin.input) &&
        isObject(origin.input.plan) &&
        origin.input.plan.phase === "inspect-commit-plan" &&
        isObject(origin.result) &&
        origin.result.result === value) ||
      isWakeMembershipRow(value) ||
      isWakeScheduleRow(value)
    ) {
      try {
        this.authenticatedSnapshots.set(value, freezeSnapshot(value));
      } catch {}
    }

    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return;

    let descriptors: PropertyDescriptorMap;

    try {
      descriptors = Object.getOwnPropertyDescriptors(value);
    } catch {
      return;
    }

    for (const key of Reflect.ownKeys(descriptors)) {
      if (key === "__proto__" || key === "constructor") continue;
      const descriptor = descriptors[key as keyof PropertyDescriptorMap];

      if (descriptor && "value" in descriptor)
        this.remember(context, descriptor.value, origin, seen, value);
    }
  }

  private hasAuthenticatedValue(context: Context, value: unknown): boolean {
    if (!isObject(value)) return false;

    return (this.invocationProvenance.get(value) ?? []).some(
      (origin) => origin.context === context,
    );
  }

  private findInvocationOrigin(
    context: Context,
    value: unknown,
    command?: ProviderCommand,
  ): InvocationOrigin | undefined {
    if (!isObject(value)) return undefined;

    return (this.invocationProvenance.get(value) ?? []).find(
      (origin) =>
        origin.context === context && (command === undefined || origin.command === command),
    );
  }

  private findEvidenceParent(
    context: Context,
    evidence: RuntimeApi.ProviderHandoffEvidence,
  ): object | undefined {
    if (!this.hasAuthenticatedValue(context, evidence)) return undefined;
    return (this.evidenceParents.get(evidence) ?? []).find((parent) =>
      this.hasAuthenticatedValue(context, parent),
    );
  }

  private isCapabilitySetAllowed(
    context: Context,
    capabilities: RuntimeApi.AuthorityCommitCapabilities,
  ): boolean {
    if (capabilities.kind === "none") return true;

    if (capabilities.kind === "publication")
      return (
        staticAuthorityPolicy.readCompleteAuthorityReadToken(context, capabilities.readToken) !==
        undefined
      );

    if (capabilities.kind === "live-activation")
      return (
        staticAuthorityPolicy.readSharedLiveActivationProof(context, capabilities.proof) !==
        undefined
      );

    if (capabilities.kind === "selector-activation")
      return (
        staticAuthorityPolicy.readSelectorIndexVerificationReceipt(
          context,
          capabilities.verification,
        ) !== undefined
      );

    return (
      staticAuthorityPolicy.readProviderHandoffProof(context, capabilities.deliveryProof) !==
      undefined
    );
  }

  private awsQueueArn(): string {
    const resources = this.configuration.resources;

    if (resources.provider !== "aws")
      throw new TypeError("AWS queue identity requires AWS resources");

    const url = new URL(resources.sqsQueueUrl);
    const parts = url.pathname.split("/").filter(Boolean);

    if (parts.length !== 2)
      throw new TypeError("AWS queue URL must contain its account and queue name");

    return "arn:aws:sqs:" + resources.authorityRegion + ":" + parts[0] + ":" + parts[1];
  }

  private async readProducerInputFromSealPlan(
    context: Context,
    plan: RuntimeApi.ArtifactSetSealPlan,
  ): Promise<ProducerOutputBuildInput | null> {
    const start = await this.readContent(context, "generation-start", plan.startRef);
    const tags = await this.readContent(context, "raw-finalized-tags", plan.rawTags);
    const documentBody = await this.readContent(context, "document-body", plan.body);
    const metadata = await this.readContent(context, "producer-metadata", plan.metadata);
    const documentUpload = await this.readContent(
      context,
      "provider-receipt",
      plan.publishedDocument.uploadReceipt,
    );
    const documentReadback = await this.readContent(
      context,
      "provider-receipt",
      plan.publishedDocument.readbackReceipt,
    );

    if (
      !start ||
      !tags ||
      !documentBody ||
      !metadata ||
      !documentUpload ||
      !documentReadback ||
      !(await sameValue(start, plan.start, staticAuthorityPayloadCodec))
    )
      return null;

    const navigationBody = plan.navigation
      ? await this.readContent(context, "navigation-body", plan.navigation)
      : null;
    const navigationUpload = plan.publishedNavigation
      ? await this.readContent(context, "provider-receipt", plan.publishedNavigation.uploadReceipt)
      : null;
    const navigationReadback = plan.publishedNavigation
      ? await this.readContent(
          context,
          "provider-receipt",
          plan.publishedNavigation.readbackReceipt,
        )
      : null;

    if (
      (plan.navigation && !navigationBody) ||
      (plan.publishedNavigation && (!navigationUpload || !navigationReadback)) ||
      (plan.artifactKind === "resumable-document") !== (plan.navigation !== null) ||
      (plan.artifactKind === "resumable-document") !== (plan.publishedNavigation !== null)
    )
      return null;

    return {
      start,
      documentBody,
      navigationBody: plan.navigation ? navigationBody : null,
      metadata,
      tags,
      artifactKind: plan.artifactKind,
      documentWrite: {
        originKey: plan.publishedDocument.originKey,
        uploadReceipt: plan.publishedDocument.uploadReceipt,
        uploadReceiptContent: documentUpload,
        readbackReceipt: plan.publishedDocument.readbackReceipt,
        readbackReceiptContent: documentReadback,
      },
      navigationWrite:
        plan.publishedNavigation && navigationUpload && navigationReadback
          ? {
              originKey: plan.publishedNavigation.originKey,
              uploadReceipt: plan.publishedNavigation.uploadReceipt,
              uploadReceiptContent: navigationUpload,
              readbackReceipt: plan.publishedNavigation.readbackReceipt,
              readbackReceiptContent: navigationReadback,
            }
          : null,
    };
  }
}

interface AlarmResultSnapshot {
  readonly scheduleVersion: RuntimeApi.RowVersion;
  readonly resultAlarmAt: number | null;
  readonly originalWakeEffect: RuntimeApi.CommittedAlarmWake;
  readonly originalMembership: RuntimeApi.WakeMembership;
  readonly wakeEffect: RuntimeApi.CommittedAlarmWake;
}

interface FreshHandoffOrigin {
  readonly context: Context;
  readonly input: FreshHandoffCheck;
}

interface InvocationOrigin {
  readonly context: Context;
  readonly command: ProviderCommand;
  readonly input: unknown;
  readonly invocation: object;
  result: unknown;
}

interface QueueProfileOrigin {
  readonly context: Context;
  readonly invocation: Invocation<"queueSend">;
  readonly resultKind: "profile";
  readonly snapshot: RuntimeApi.QueueDurabilityObservation;
}

interface PayloadOrigin {
  readonly context: Context;
  readonly kind: PayloadKind;
  readonly ref: PayloadRef<PayloadKind>;
  readonly content: PayloadContent<PayloadKind>;
}

interface ProducerSource {
  readonly outputs: RuntimeApi.SealedProducerOutputs;
  readonly associationContent: RuntimeApi.ProducerAssociation;
  readonly finalizedTagFacts: RuntimeApi.FinalizedTagFacts;
  readonly input: ProducerOutputBuildInput;
}

interface ActivationSource {
  readonly row: RuntimeApi.PublicationRevisionRow;
  readonly content: RuntimeApi.SharedLiveActivationEvidence;
  readonly proof: RuntimeApi.SharedLiveActivationProof;
  readonly revision: RuntimeApi.AuthenticatedPublicationRevision;
}

interface ServingReadOrigin {
  readonly context: Context;
  readonly view: RuntimeApi.ServingAuthorityView;
  readonly token: RuntimeApi.ServingAuthorityReadToken;
  readonly generationStart: RuntimeApi.GenerationStart;
  readonly generationStartRef: RuntimeApi.GenerationStartRef;
  readonly artifactSet: RuntimeApi.CompleteArtifactSet;
  readonly finalizedTags: RuntimeApi.FinalizedTagFacts;
  readonly matchingIntents: MatchedIntents;
  readonly decisionInput: ServingInput;
}

interface AuthenticatedRevisionOrigin {
  readonly context: Context;
  readonly configuration: Configuration;
  readonly current: RuntimeApi.PublicationRevisionRow;
  readonly originEntry: object;
  readonly proof: RuntimeApi.SharedLiveActivationProof;
}

interface CandidateEvidenceFields {
  readonly candidateId: RuntimeApi.CandidateId;
  readonly candidateSequence: number;
  readonly candidateEnvelope: RuntimeApi.CandidateEnvelopeRef;
  readonly carrierSequence: number;
}

interface AnchorEvidenceFields {
  readonly regenerationRequestAnchor: RuntimeApi.RegenerationRequestAnchorRef | null;
  readonly fixedDeadline: RuntimeApi.PolicyInstant | null;
}

function queryScope(query: AuthorityQuery): RuntimeApi.ScopeKey {
  if (query.kind === "key") return query.key.scopeKey;
  if (query.kind === "selected-pending") return query.address.scopeKey;
  return query.scopeKey;
}

function isObject(value: unknown): value is Record<PropertyKey, unknown> {
  return typeof value === "object" && value !== null;
}

function isPolicyInstant(value: unknown): value is RuntimeApi.PolicyInstant {
  return (
    isObject(value) && typeof value.epochMs === "number" && typeof value.observationId === "string"
  );
}

function isProviderReceipt(
  value: unknown,
): value is RuntimeApi.SealedPayloadRef<"provider-receipt"> {
  return (
    isObject(value) &&
    value.kind === "provider-receipt" &&
    typeof value.objectKey === "string" &&
    typeof value.digest === "string" &&
    typeof value.byteLength === "number"
  );
}

function isVercelNativeMessageOutcome(value: unknown): boolean {
  if (!isObject(value)) return false;

  return (
    value.kind === "unobserved" ||
    value.kind === "native-null-message-id" ||
    value.kind === "duplicate-original-id-unavailable" ||
    (value.kind === "returned" && typeof value.messageId === "string")
  );
}

function isCommittedAlarmResult(value: unknown): value is RuntimeApi.CommittedAlarmWakeResult {
  return (
    isObject(value) &&
    value.kind === "applied" &&
    "scheduleVersion" in value &&
    "wakeEffect" in value
  );
}

function isQueueResult(value: unknown): value is RuntimeApi.QueueSendResult {
  return (
    isObject(value) &&
    (value.kind === "profile" ||
      value.kind === "confirmed" ||
      value.kind === "unknown" ||
      value.kind === "unavailable")
  );
}

function isPayloadRead(value: unknown): value is RuntimeApi.PayloadReadResult {
  return (
    isObject(value) &&
    (value.kind === "unavailable" ||
      value.kind === "absent" ||
      value.kind === "mismatch" ||
      value.phase === "read" ||
      value.phase === "inspection")
  );
}

function isProviderHandoffEvidence(value: unknown): value is RuntimeApi.ProviderHandoffEvidence {
  if (
    !isObject(value) ||
    typeof value.envelopeId !== "string" ||
    typeof value.operationId !== "string" ||
    typeof value.attemptId !== "string"
  )
    return false;

  if (value.provider === "vercel")
    return (
      (value.source === "start-response" ||
        value.source === "actual-callback" ||
        value.source === "successor-send-response") &&
      typeof value.scopeKey === "string" &&
      typeof value.deploymentId === "string" &&
      typeof value.workflowDefinitionId === "string" &&
      typeof value.workflowRunId === "string" &&
      (value.workflowStepId === null || typeof value.workflowStepId === "string") &&
      typeof value.queueStepId === "string" &&
      typeof value.carrierSequence === "number" &&
      (value.nativeMessageId === null || typeof value.nativeMessageId === "string") &&
      isVercelNativeMessageOutcome(value.nativeMessageOutcome) &&
      isProviderReceipt(value.providerReceipt) &&
      typeof value.profileVersion === "number" &&
      (value.originalFixedDeadline === null || isPolicyInstant(value.originalFixedDeadline))
    );

  return (
    (value.provider === "aws" || value.provider === "cloudflare") &&
    (value.queueStepId === null || typeof value.queueStepId === "string") &&
    (value.queueUrl === null || typeof value.queueUrl === "string") &&
    (value.messageId === null || typeof value.messageId === "string") &&
    (value.providerReceipt === null || isProviderReceipt(value.providerReceipt)) &&
    (value.queueRetainsUntil === null || isPolicyInstant(value.queueRetainsUntil)) &&
    (value.visibilityUntil === null || isPolicyInstant(value.visibilityUntil)) &&
    (value.redriveMode === null ||
      value.redriveMode === "none" ||
      value.redriveMode === "same-protocol-replay") &&
    (value.queueProfileVersion === null || typeof value.queueProfileVersion === "number") &&
    (value.scheduleVersion === null || typeof value.scheduleVersion === "number")
  );
}

function snapshotEvidence(
  value: RuntimeApi.ProviderHandoffEvidence,
): RuntimeApi.ProviderHandoffEvidence {
  if (value.provider === "vercel")
    return Object.freeze({
      ...value,
      nativeMessageOutcome: Object.freeze({ ...value.nativeMessageOutcome }),
      providerReceipt: Object.freeze({ ...value.providerReceipt }),
      originalFixedDeadline:
        value.originalFixedDeadline === null
          ? null
          : Object.freeze({ ...value.originalFixedDeadline }),
    });

  return Object.freeze({
    ...value,
    providerReceipt: value.providerReceipt ? Object.freeze({ ...value.providerReceipt }) : null,
    queueRetainsUntil: value.queueRetainsUntil
      ? Object.freeze({ ...value.queueRetainsUntil })
      : null,
    visibilityUntil: value.visibilityUntil ? Object.freeze({ ...value.visibilityUntil }) : null,
  });
}

function snapshotQueueObservation(
  value: RuntimeApi.QueueDurabilityObservation,
): RuntimeApi.QueueDurabilityObservation {
  return Object.freeze({ ...value });
}

function sameQueueObservation(
  left: RuntimeApi.QueueDurabilityObservation,
  right: RuntimeApi.QueueDurabilityObservation,
): boolean {
  return (
    left.queueUrl === right.queueUrl &&
    left.retentionMs === right.retentionMs &&
    left.visibilityTimeoutMs === right.visibilityTimeoutMs &&
    left.redriveMode === right.redriveMode &&
    left.profileVersion === right.profileVersion
  );
}

function payloadAddress(kind: PayloadKind, ref: PayloadRef<PayloadKind>): string {
  return JSON.stringify([kind, ref.objectKey, ref.digest, ref.byteLength]);
}

function sameOptionalInstant(
  left: RuntimeApi.PolicyInstant | null,
  right: RuntimeApi.PolicyInstant | null,
): boolean {
  return left === null
    ? right === null
    : right !== null &&
        left.epochMs === right.epochMs &&
        left.observationId === right.observationId;
}

function sameFreshness(
  left: RuntimeApi.EffectiveIntentRow["freshness"],
  right: RuntimeApi.EffectiveIntentRow["freshness"],
): boolean {
  return (
    left.mode === right.mode &&
    (left.mode === "revoke" ||
      (right.mode === "retain-old" && left.finiteStaleWindowMs === right.finiteStaleWindowMs))
  );
}

function sameEvidence(
  left: RuntimeApi.ProviderHandoffEvidence,
  right: RuntimeApi.ProviderHandoffEvidence,
): boolean {
  if (left.provider !== right.provider) return false;

  if (left.provider === "vercel" && right.provider === "vercel")
    return (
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
      sameOptionalInstant(left.originalFixedDeadline, right.originalFixedDeadline)
    );

  if (left.provider === "vercel" || right.provider === "vercel") return false;

  return (
    left.envelopeId === right.envelopeId &&
    left.operationId === right.operationId &&
    left.attemptId === right.attemptId &&
    left.queueStepId === right.queueStepId &&
    left.queueUrl === right.queueUrl &&
    left.messageId === right.messageId &&
    left.queueRetainsUntil?.epochMs === right.queueRetainsUntil?.epochMs &&
    left.queueRetainsUntil?.observationId === right.queueRetainsUntil?.observationId &&
    left.visibilityUntil?.epochMs === right.visibilityUntil?.epochMs &&
    left.visibilityUntil?.observationId === right.visibilityUntil?.observationId &&
    left.redriveMode === right.redriveMode &&
    left.queueProfileVersion === right.queueProfileVersion &&
    left.scheduleVersion === right.scheduleVersion &&
    sameOptionalRef(left.providerReceipt, right.providerReceipt)
  );
}

function sameVercelNativeMessageOutcome(left: unknown, right: unknown): boolean {
  if (!isObject(left) || !isObject(right) || left.kind !== right.kind) return false;

  if (left.kind === "returned")
    return right.kind === "returned" && left.messageId === right.messageId;

  return (
    left.kind === "unobserved" ||
    left.kind === "native-null-message-id" ||
    left.kind === "duplicate-original-id-unavailable"
  );
}

function sameOptionalRef(
  left: RuntimeApi.SealedPayloadRef<PayloadKind> | null,
  right: RuntimeApi.SealedPayloadRef<PayloadKind> | null,
): boolean {
  return left === null ? right === null : right !== null && sameRef(left, right);
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;

  for (let index = 0; index < left.byteLength; index++)
    if (left[index] !== right[index]) return false;

  return true;
}

function sameRef(left: unknown, right: unknown): boolean {
  if (!isObject(left) || !isObject(right)) return false;

  return (
    left.kind === right.kind &&
    left.objectKey === right.objectKey &&
    left.digest === right.digest &&
    left.byteLength === right.byteLength
  );
}

async function sameValue(
  left: unknown,
  right: unknown,
  codec: typeof staticAuthorityPayloadCodec,
): Promise<boolean> {
  try {
    return (await codec.digestValue(left)) === (await codec.digestValue(right));
  } catch {
    return false;
  }
}

function sameCanonicalValue(left: unknown, right: unknown): boolean {
  try {
    return sameBytes(
      staticAuthorityPayloadCodec.canonicalBytes(left),
      staticAuthorityPayloadCodec.canonicalBytes(right),
    );
  } catch {
    return false;
  }
}

function sameOptionalValue<T>(
  left: T | null,
  right: T | null,
  codec: typeof staticAuthorityPayloadCodec,
): Promise<boolean> {
  if (left === null || right === null) return Promise.resolve(left === right);

  return sameValue(left, right, codec);
}

function sameKey(left: RuntimeApi.KeyAddress, right: RuntimeApi.KeyAddress): boolean {
  return (
    left.scopeKey === right.scopeKey &&
    left.revision === right.revision &&
    left.keyDigest === right.keyDigest &&
    sameRef(left.keyBytes, right.keyBytes)
  );
}

function isScopeFenceRow(row: AuthorityRow): row is RuntimeApi.ScopeFenceRow {
  return "scopeKey" in row && "fence" in row && !("variantId" in row);
}

function isVariantGenerationRow(row: AuthorityRow): row is RuntimeApi.VariantGenerationRow {
  return "currentGenerationId" in row && "currentGenerationStart" in row;
}

function isVariantPointerRow(row: AuthorityRow): row is RuntimeApi.VariantPointerRow {
  return "generationStart" in row && "artifacts" in row && "finalizedTags" in row;
}

function isPublicationRevisionRow(row: AuthorityRow): row is RuntimeApi.PublicationRevisionRow {
  return "currentRevision" in row && "activationEvidence" in row && "authorityVersion" in row;
}

function isSupersededRevisionRow(row: AuthorityRow): row is RuntimeApi.SupersededRevisionRow {
  return "supersededBy" in row && "revision" in row && "activationEvidence" in row;
}

function isKeyAssociationRow(row: AuthorityRow): row is RuntimeApi.KeyAssociationRow {
  return "keyEpoch" in row && "key" in row && "lookupUntil" in row;
}

function isEffectiveIntentRow(row: AuthorityRow): row is RuntimeApi.EffectiveIntentRow {
  return "indexState" in row && "manifest" in row && "cutoffFence" in row;
}

function isSelectorIndexRow(row: AuthorityRow): row is RuntimeApi.SelectorIndexRow {
  return "selectorDigest" in row && "selectorEntry" in row && "selectorKind" in row;
}

function isWakeMembershipRow(value: unknown): value is RuntimeApi.WakeMembership {
  return (
    isObject(value) &&
    "envelope" in value &&
    "dueAt" in value &&
    "operationId" in value &&
    "attemptId" in value &&
    "sequence" in value &&
    "rowVersion" in value
  );
}

function isWakeScheduleRow(value: unknown): value is RuntimeApi.WakeScheduleRow {
  return (
    isObject(value) &&
    "earliestDueAt" in value &&
    "scheduleVersion" in value &&
    "rowVersion" in value
  );
}

function sameWakeMembership(
  left: RuntimeApi.WakeMembership,
  right: RuntimeApi.WakeMembership,
): boolean {
  return (
    sameRef(left.envelope, right.envelope) &&
    left.dueAt === right.dueAt &&
    left.operationId === right.operationId &&
    left.attemptId === right.attemptId &&
    left.sequence === right.sequence &&
    left.rowVersion === right.rowVersion
  );
}

function sameWakeSchedule(
  left: RuntimeApi.WakeScheduleRow,
  right: RuntimeApi.WakeScheduleRow,
): boolean {
  return (
    left.scopeKey === right.scopeKey &&
    left.earliestDueAt === right.earliestDueAt &&
    left.scheduleVersion === right.scheduleVersion &&
    left.rowVersion === right.rowVersion
  );
}

function selectorMatchesGeneration(
  selector: RuntimeApi.SemanticSelector,
  start: RuntimeApi.GenerationStart,
  tags: RuntimeApi.FinalizedTagFacts,
): boolean | null {
  switch (selector.kind) {
    case "selected-regeneration":
      return null;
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
    case "route-branch":
      return (
        selector.routeTreeIdentity === start.routeTreeIdentity &&
        (selector.branchRouteNodeId === start.routeNodeId ||
          start.routeAncestorIds.includes(selector.branchRouteNodeId))
      );
  }
}

function hasCandidateIdentity(value: object): value is CandidateEvidenceFields {
  return (
    "candidateId" in value &&
    typeof value.candidateId === "string" &&
    "candidateSequence" in value &&
    typeof value.candidateSequence === "number" &&
    "candidateEnvelope" in value &&
    isObject(value.candidateEnvelope) &&
    "carrierSequence" in value &&
    typeof value.carrierSequence === "number"
  );
}

function hasAnchorFields(value: object): value is AnchorEvidenceFields {
  return (
    "regenerationRequestAnchor" in value &&
    "fixedDeadline" in value &&
    (value.regenerationRequestAnchor === null || isObject(value.regenerationRequestAnchor)) &&
    (value.fixedDeadline === null || isObject(value.fixedDeadline))
  );
}

function freezeSnapshot<T>(value: T): T {
  const clone = structuredClone(value);

  return deepFreezeSnapshot(clone);
}

function deepFreezeSnapshot<T>(value: T): T {
  if (
    value === null ||
    typeof value !== "object" ||
    ArrayBuffer.isView(value) ||
    value instanceof ArrayBuffer
  )
    return value;

  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (descriptor && "value" in descriptor) deepFreezeSnapshot(descriptor.value);
  }

  return Object.freeze(value);
}

function policyInstant(): RuntimeApi.PolicyInstant {
  return Object.freeze({
    epochMs: Date.now(),
    observationId: globalThis.crypto.randomUUID(),
  });
}
