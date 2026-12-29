import { staticAuthorityPayloadCodec, staticAuthorityPolicy } from "hesperia/runtime";
import type * as RuntimeApi from "hesperia/runtime";
import type { NativeModuleRuntimeV1 } from "hesperia/runtime";
import {
  StaticDurableAuthorityPort,
  type NativeQueueMessageBody,
  type NativeSqsRecord,
  type VerifiedDeliveryPayload,
} from "./static-authority.ts";
import {
  captureInvalidationKey,
  compareInvalidationReplay,
  prepareCloudflareInvalidationCandidate,
  prepareInvalidationIntent,
} from "./static-invalidation-intent.ts";
import {
  filesystemStaticProviderPlanBytes,
  prepareFilesystemStaticProviderSelectedRow,
  type FilesystemStaticProviderServerEntryV1,
} from "./server-request.ts";

const MAX_CLOUDFLARE_STATIC_ADMISSION_BYTES = 1_048_576;
const cloudflareRevisionPolicyNewWorkReady: boolean = false;

type Runtime = NativeModuleRuntimeV1;
type Configuration = Parameters<Runtime["issueConfiguredProviderInstallation"]>[2];
type AuthorityPageInvocation = ReturnType<StaticDurableAuthorityPort["readPage"]>;
type AuthorityPageResponse = Awaited<AuthorityPageInvocation["result"]>;
type BoundServerExecution = Parameters<Runtime["actualExecutionContextFor"]>[0];
type ActualContext = ReturnType<Runtime["actualExecutionContextFor"]>;
type ProducerCallback = Parameters<Runtime["runServerExecution"]>[1];
type ServerExecutionContext = Parameters<ProducerCallback>[0];
type PayloadKind = RuntimeApi.PayloadKind;
type PayloadRef<K extends PayloadKind> = RuntimeApi.SealedPayloadRef<K>;
type PayloadContent<K extends PayloadKind> = RuntimeApi.PayloadContentMap[K];
type CloudflareStaticAdmissionRequestV3 = NonNullable<
  ReturnType<typeof staticAuthorityPayloadCodec.readCloudflareStaticAdmissionRequestV3>
>;
type CloudflareAdmissionRevisionSnapshot = Pick<
  RuntimeApi.PublicationRevisionRow,
  | "scopeKey"
  | "currentRevision"
  | "rowVersion"
  | "authorityVersion"
  | "activationEvidence"
  | "staticPolicy"
> & { readonly fence: number };
type CloudflareAdmittedPolicySnapshot = CloudflareAdmissionRevisionSnapshot & {
  readonly activationEvidence: RuntimeApi.PublicationRevisionRow["activationEvidence"];
  readonly fence: number;
  readonly staticPolicy: NonNullable<RuntimeApi.PublicationRevisionRow["staticPolicy"]>;
};

type CloudflareAdmissionBodyRead = ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>;

type CapturedCloudflareAdmission = {
  readonly request: CloudflareStaticAdmissionRequestV3;
  readonly originalBytes: readonly number[];
  readonly bodyReads: readonly CloudflareAdmissionBodyRead[];
  readonly revision: CloudflareAdmissionRevisionSnapshot;
};

type CheckedCloudflareAdmission = {
  readonly entry: object;
  readonly binding: Parameters<Runtime["beginProviderJobExecution"]>[1];
  readonly execution: BoundServerExecution;
  readonly originalRequest: Request;
  readonly selectedEntry: FilesystemStaticProviderServerEntryV1;
  readonly capture: CapturedCloudflareAdmission;
  readonly selectedRow: RuntimeApi.StaticSelectedRowPayloadV1;
  readonly admittedPolicy: CloudflareAdmittedPolicySnapshot;
  readonly policyBytes: readonly number[];
  readonly route: Omit<
    PayloadContent<"static-revision-policy">["routes"][number],
    "passiveSelectionBytes"
  > & {
    readonly passiveSelectionBytes: readonly number[];
  };
};

type LocalStaticRevisionPolicyCandidate = {
  readonly entry: object;
  readonly binding: Parameters<Runtime["beginProviderJobExecution"]>[1];
  readonly candidate:
    | { readonly kind: "unavailable" }
    | { readonly kind: "captured"; readonly bytes: Uint8Array; readonly digest: string };
};

class StaticAdmissionCurrentnessRefusal extends Error {}
type PayloadRead<K extends PayloadKind> = {
  readonly [P in K]: {
    readonly phase: "read";
    readonly kind: P;
    readonly ref: PayloadRef<P>;
    readonly content: PayloadContent<P>;
  };
}[K];
/** @internal Authenticated links retained from one accepted selected-row generation. */
export interface StaticProviderGenerationAdmissionV1 {
  readonly candidate: RuntimeApi.AdmissionCandidateRow;
  readonly candidateEnvelope: PayloadRead<"admission-candidate">;
  readonly initialization: PayloadRead<"candidate-initialization">;
  readonly regenerationRequestAnchor: PayloadRead<"regeneration-request-anchor">;
  readonly admissionReceipt: RuntimeApi.AdmissionTransitionReceipt;
  readonly membership: RuntimeApi.WakeMembership;
  readonly alarmProof: RuntimeApi.ProviderHandoffProof;
  readonly selectedRow: PayloadRead<"static-selected-row">;
  readonly generationStart: PayloadRead<"generation-start">;
  readonly beginGenerationReceipt: RuntimeApi.TransitionReceipt;
}
type PreparedPayload<K extends PayloadKind> = {
  readonly ref: PayloadRef<K>;
  readonly content: PayloadContent<K>;
  readonly bytes: Uint8Array;
};
type PreparedInvalidationIntent = Awaited<ReturnType<typeof prepareInvalidationIntent>>;
type InvalidationIntent = Extract<
  PayloadContent<"canonical-intent">,
  { readonly operationKind: "invalidate" }
>;
type CandidateIdentityBasis = Parameters<
  typeof staticAuthorityPolicy.prepareCandidateCreation
>[0]["basis"];
type StoredInvalidationReplay = {
  readonly storedKey: PreparedPayload<"idempotency-key">;
  readonly storedIntent: PreparedPayload<"canonical-intent">;
  readonly storedManifest: PreparedPayload<"selector-manifest">;
  readonly storedSelectors: readonly PreparedPayload<"selector-entry">[];
};
type VercelHandoffEvidence = Extract<
  RuntimeApi.ProviderHandoffEvidence,
  { readonly provider: "vercel" }
>;
type VercelNativeMessageOutcome = VercelHandoffEvidence["nativeMessageOutcome"];
type CandidateJobPayload = Pick<
  Extract<VerifiedDeliveryPayload, { readonly kind: "candidate" }>,
  "target" | "initialization" | "regenerationRequestAnchor"
>;

/** @internal Policy resolved for one exact Runtime configuration by its trusted owner. */
export interface FixedInvalidationPolicyInput {
  readonly configuration: Configuration;
  readonly freshness: InvalidationIntent["freshness"];
  readonly requiredPurge: InvalidationIntent["requiredPurge"];
  readonly invalidationBudgets: RuntimeApi.ResolvedInvalidationBudgets;
}

export type ProviderJobResult =
  | { readonly kind: "ack-sqs"; readonly deliveryId: RuntimeApi.DeliveryId }
  | { readonly kind: "retry-sqs"; readonly reason: "pending" | "unknown" | "unavailable" }
  | { readonly kind: "retry-invalidation"; readonly reason: "pending" | "unknown" | "unavailable" }
  | {
      readonly kind: "retry-static-generation";
      readonly reason: "pending" | "unknown" | "unavailable";
    }
  | {
      readonly kind: "static-admission-input";
      readonly request: CloudflareStaticAdmissionRequestV3;
    }
  | { readonly kind: "invalidation-conflict" }
  | {
      readonly kind: "invalidation-candidate";
      readonly candidateId: RuntimeApi.CandidateId;
      readonly operationId: RuntimeApi.OperationId;
      readonly attemptId: RuntimeApi.AttemptId;
      readonly state: RuntimeApi.AdmissionCandidateRow["state"];
    }
  | { readonly kind: "alarm-rearmed"; readonly scheduleVersion: RuntimeApi.RowVersion }
  | { readonly kind: "retry-alarm"; readonly reason: "pending" | "unknown" | "unavailable" };

type AlarmWakeSettlement = {
  readonly kind: "wake-settled";
  readonly receipt: RuntimeApi.TransitionReceipt;
  readonly effect: RuntimeApi.DoAlarmApplyEffect;
};

export type AuthorityJobSettlement =
  | {
      readonly kind: "static-admission-input";
      readonly result: Extract<ProviderJobResult, { readonly kind: "static-admission-input" }>;
    }
  | {
      readonly kind: "alarm-settled";
      readonly result: Extract<ProviderJobResult, { readonly kind: "alarm-rearmed" }>;
    }
  | {
      readonly kind: "candidate-observed";
      readonly candidateId: RuntimeApi.CandidateId;
      readonly operationId: RuntimeApi.OperationId;
      readonly attemptId: RuntimeApi.AttemptId;
      readonly state: RuntimeApi.AdmissionCandidateRow["state"];
      readonly result: Extract<ProviderJobResult, { readonly kind: "invalidation-candidate" }>;
    }
  | {
      readonly kind: "candidate-conflict";
      readonly result: Extract<ProviderJobResult, { readonly kind: "invalidation-conflict" }>;
    }
  | {
      readonly kind: "settled";
      readonly operationId: RuntimeApi.OperationId;
      readonly attemptId: RuntimeApi.AttemptId;
      readonly initial: RuntimeApi.FrozenOutcomeSetRef | null;
      readonly latest: RuntimeApi.LatestOutcomeRow | null;
      readonly result: ProviderJobResult;
    }
  | {
      readonly kind: "unresolved";
      readonly operationId: RuntimeApi.OperationId | null;
      readonly attemptId: RuntimeApi.AttemptId | null;
      readonly reason: "pending" | "unknown" | "unavailable";
      readonly result: ProviderJobResult;
    };

export interface AuthorityJobChannels {
  readonly result: Promise<ProviderJobResult>;
  readonly settled: Promise<AuthorityJobSettlement>;
  readonly retired: Promise<void>;
}

type ServerProducerOperation = ReturnType<ProducerCallback>;

export class OwnedAuthorityJobOperation implements ServerProducerOperation {
  readonly result: Promise<ProviderJobResult>;
  readonly settled: Promise<AuthorityJobSettlement>;
  readonly retired: Promise<void>;

  constructor(channels: AuthorityJobChannels) {
    this.result = channels.result;
    this.settled = channels.settled;
    this.retired = channels.retired;
  }
}

export type ProviderJobStartResult =
  | {
      readonly kind: "started";
      readonly execution: BoundServerExecution;
      readonly operation: OwnedAuthorityJobOperation;
      readonly executionRetired: Promise<void>;
    }
  | {
      readonly kind: "producer-threw";
      readonly execution: BoundServerExecution;
      readonly cause: unknown;
      readonly executionRetired: Promise<void>;
    };

type ProviderJobTrigger =
  | {
      readonly kind: "sqs";
      readonly event: NativeSqsRecord;
      readonly body: NativeQueueMessageBody;
      readonly receivedAt: RuntimeApi.PolicyInstant;
    }
  | {
      readonly kind: "cloudflare-invalidation";
      readonly submittedAt: RuntimeApi.PolicyInstant;
      readonly tags: readonly string[];
      readonly submittedKey: ReturnType<typeof captureInvalidationKey>;
      readonly policy: FixedInvalidationPolicyInput;
    }
  | {
      readonly kind: "do-alarm";
      readonly invocation: NativeDoAlarmInvocation;
    }
  | {
      readonly kind: "cloudflare-selected-generation";
      readonly selectedRow: RuntimeApi.StaticGenerationAdmissionRequestV1;
      readonly submittedAt: RuntimeApi.PolicyInstant;
    }
  | {
      readonly kind: "cloudflare-static-admission";
      readonly request: Request;
      readonly signal: AbortSignal;
    };

interface NativeDoAlarmInvocation {
  readonly invocationId: symbol;
}

interface ProviderJobReceiverFrameRecord {
  readonly entry: object;
  readonly binding: Parameters<Runtime["beginProviderJobExecution"]>[1];
  readonly execution: BoundServerExecution;
  readonly trigger: ProviderJobTrigger;
  readonly ingressLifetime?: ReturnType<Runtime["beginCloudflareStaticAdmissionJob"]>["lifetime"];
  ingressOwner?: ReturnType<
    ReturnType<Runtime["beginCloudflareStaticAdmissionJob"]>["lifetime"]["create"]
  >["owner"];
  checkedCloudflareAdmission?: CheckedCloudflareAdmission;
}

interface ProviderJobDeliveryRecord {
  readonly context: ActualContext;
  readonly delivery: RuntimeApi.ReceivedDelivery;
  readonly event: NativeSqsRecord;
  readonly body: NativeQueueMessageBody;
  readonly payload: VerifiedDeliveryPayload;
}

/** Own the fixed provider-job callback and its separate result, settlement, and retirement channels. */
export class ConfiguredProviderJobReceiver {
  private readonly frameByExecution = new WeakMap<
    BoundServerExecution,
    ProviderJobReceiverFrameRecord
  >();

  private readonly fixedAuthorityProducer: (
    context: ServerExecutionContext,
  ) => OwnedAuthorityJobOperation;

  /**
   * Bind the receiver to the actual Runtime, authority port, and one configured provider identity.
   * The receiver never constructs a Request or accepts a producer callback from its caller.
   */
  constructor(
    private readonly runtime: Runtime,
    private readonly authority: StaticDurableAuthorityPort,
    private readonly configuration: Configuration,
    private readonly staticRevisionCandidate?: LocalStaticRevisionPolicyCandidate,
  ) {
    if (authority.scopeKey.length === 0 || !authority.usesConfiguration(configuration))
      throw new TypeError(
        "Provider job receiver requires its Runtime's exact configuration object",
      );

    this.fixedAuthorityProducer = (context) => {
      const frame = this.frameFor(context);

      if (frame.trigger.kind === "cloudflare-static-admission") {
        if (!frame.ingressLifetime)
          throw new TypeError("Static admission has no local Owner lifetime");

        const session = frame.ingressLifetime.create(this.runtime.buildIdentity, {
          executionContext: context.policyContext,
        });

        frame.ingressOwner = session.owner;
      }

      return this.issueOperation(context, frame);
    };
  }

  /** Start one actual AWS SQS record under its associated entry and backend binding. */
  startAwsSqsRecord(
    entry: object,
    binding: Parameters<Runtime["beginProviderJobExecution"]>[1],
    event: NativeSqsRecord,
    receivedAt: RuntimeApi.PolicyInstant,
  ): ProviderJobStartResult {
    if (this.configuration.resources.provider !== "aws")
      throw new TypeError("SQS records require the configured AWS provider");

    const capturedEvent = snapshotSqsRecord(event);

    if (capturedEvent.eventSourceArn !== awsQueueArn(this.configuration))
      throw new TypeError("SQS event source does not match the fixed queue");

    const body = decodeQueueMessageBody(capturedEvent.body);

    if (!isPolicyInstant(receivedAt))
      throw new TypeError("SQS delivery requires a valid received instant");

    return this.start(entry, binding, {
      kind: "sqs",
      event: capturedEvent,
      body,
      receivedAt,
    });
  }

  /** Start one real Durable Object alarm callback without inventing a Request or payload. */
  startCloudflareAlarm(
    entry: object,
    binding: Parameters<Runtime["beginProviderJobExecution"]>[1],
  ): ProviderJobStartResult {
    if (this.configuration.resources.provider !== "cloudflare")
      throw new TypeError("Durable Object alarms require the configured Cloudflare provider");

    return this.start(entry, binding, {
      kind: "do-alarm",
      invocation: Object.freeze({ invocationId: Symbol("hesperia-do-alarm") }),
    });
  }

  /** Start the selected-row submission carried by the actual Durable Object ingress. */
  startCloudflareSelectedGeneration(
    entry: object,
    binding: Parameters<Runtime["beginProviderJobExecution"]>[1],
    selectedRow: RuntimeApi.StaticGenerationAdmissionRequestV1,
    submittedAt: RuntimeApi.PolicyInstant,
  ): ProviderJobStartResult {
    if (this.configuration.resources.provider !== "cloudflare")
      throw new TypeError("Selected generation requires the configured Cloudflare provider");

    const captured =
      staticAuthorityPayloadCodec.readStaticGenerationAdmissionRequestV1(selectedRow);

    if (!captured || !isPolicyInstant(submittedAt))
      throw new TypeError("Selected generation requires its captured row and arrival observation");

    return this.start(entry, binding, {
      kind: "cloudflare-selected-generation",
      selectedRow: captured,
      submittedAt: Object.freeze({ ...submittedAt }),
    });
  }

  /** Start one fixed Cloudflare ingress read under its actual provider-job execution. */
  startCloudflareStaticAdmission(
    entry: object,
    binding: Parameters<Runtime["beginProviderJobExecution"]>[1],
    request: Request,
  ): ProviderJobStartResult {
    if (this.configuration.resources.provider !== "cloudflare")
      throw new TypeError("Static admission requires the configured Cloudflare provider");

    if (!(request instanceof Request))
      throw new TypeError("Static admission requires its actual Durable Object Request");

    const url = new URL(request.url);

    if (
      request.method !== "POST" ||
      url.pathname !== "/__hesperia/static-generation-admission" ||
      url.search !== ""
    )
      throw new TypeError("Static admission Request does not match its fixed Durable Object route");

    return this.start(entry, binding, {
      kind: "cloudflare-static-admission",
      request,
      signal: request.signal,
    });
  }

  /** @internal Start one fixed invalidation candidate submission under its actual Cloudflare Runtime binding. */
  startCloudflareInvalidationCandidate(
    entry: object,
    binding: Parameters<Runtime["beginProviderJobExecution"]>[1],
    request: { readonly tags: readonly string[]; readonly idempotencyKey?: string },
    policy: FixedInvalidationPolicyInput,
  ): ProviderJobStartResult {
    if (this.configuration.resources.provider !== "cloudflare")
      throw new TypeError("Invalidation candidates require the configured Cloudflare provider");

    if (!isFixedInvalidationPolicy(policy) || policy.configuration !== this.configuration)
      throw new TypeError(
        "Invalidation policy must be resolved for this exact Runtime configuration",
      );

    if (!Array.isArray(request.tags)) throw new TypeError("Invalidation tags must be an array");

    for (let index = 0; index < request.tags.length; index++) {
      if (typeof request.tags[index] !== "string" || request.tags[index].length === 0)
        throw new TypeError("Invalidation tags must be nonempty strings");
    }

    const submittedAt: RuntimeApi.PolicyInstant = Object.freeze({
      epochMs: clockObservation().observedAt,
      observationId: "invalidation-submission/" + globalThis.crypto.randomUUID(),
    });
    const submittedKey = captureInvalidationKey(request.idempotencyKey);
    const capturedPolicy: FixedInvalidationPolicyInput = Object.freeze({
      configuration: this.configuration,
      freshness: Object.freeze({ ...policy.freshness }),
      requiredPurge: policy.requiredPurge,
      invalidationBudgets: Object.freeze({ ...policy.invalidationBudgets }),
    });

    return this.start(entry, binding, {
      kind: "cloudflare-invalidation",
      submittedAt,
      tags: Object.freeze(Array.from(request.tags)),
      submittedKey: Object.freeze({
        kind: submittedKey.kind,
        bytes: new Uint8Array(submittedKey.bytes),
      }),
      policy: capturedPolicy,
    });
  }

  private start(
    entry: object,
    binding: Parameters<Runtime["beginProviderJobExecution"]>[1],
    trigger: ProviderJobTrigger,
  ): ProviderJobStartResult {
    const ingress =
      trigger.kind === "cloudflare-static-admission"
        ? this.runtime.beginCloudflareStaticAdmissionJob(entry, binding, trigger.request)
        : undefined;
    const execution = ingress?.execution ?? this.runtime.beginProviderJobExecution(entry, binding);
    const frame: ProviderJobReceiverFrameRecord = {
      entry,
      binding,
      execution,
      trigger,
      ...(ingress ? { ingressLifetime: ingress.lifetime } : {}),
    };

    this.frameByExecution.set(execution, frame);

    let operation: OwnedAuthorityJobOperation;

    try {
      operation = this.runtime.runServerExecution(execution, this.fixedAuthorityProducer);
    } catch (cause) {
      if (!ingress)
        return {
          kind: "producer-threw",
          execution,
          cause,
          executionRetired: this.closeExecutionImmediately(execution),
        };

      let executionRetired: Promise<void>;

      try {
        executionRetired = this.closeExecutionImmediately(execution);
      } catch (failure) {
        executionRetired = Promise.reject(failure);
      }

      let ownerRetired: Promise<void>;

      try {
        ownerRetired = ingress.lifetime.retire(cause);
      } catch (failure) {
        ownerRetired = Promise.reject(failure);
      }

      executionRetired = joinIngressRetirements([executionRetired, ownerRetired]);
      void executionRetired.catch(() => undefined);
      return { kind: "producer-threw", execution, cause, executionRetired };
    }

    return {
      kind: "started",
      execution,
      operation,
      executionRetired: this.closeExecutionAfterSettlement(execution, operation.settled),
    };
  }

  private frameFor(context: ServerExecutionContext): ProviderJobReceiverFrameRecord {
    const frame = this.frameByExecution.get(context.execution);
    const actual = context.actual;

    if (
      !frame ||
      frame.execution !== context.execution ||
      actual.execution !== frame.execution ||
      actual.binding !== frame.binding
    )
      throw new TypeError("Provider job callback does not match its original Runtime frame");

    return frame;
  }

  private issueOperation(
    context: ServerExecutionContext,
    frame: ProviderJobReceiverFrameRecord,
  ): OwnedAuthorityJobOperation {
    const commandRetirements: Promise<void>[] = [];
    const ingress =
      frame.trigger.kind === "cloudflare-static-admission" ? frame.trigger : undefined;
    const lifetime = frame.ingressLifetime;
    let onAbort: (() => void) | undefined;

    if (ingress) {
      if (!lifetime || !frame.ingressOwner)
        throw new TypeError("Static admission requires its genuine local Owner");

      onAbort = () => {
        try {
          lifetime.dispose(ingress.signal.reason);
        } catch (cause) {
          retainRejectedRetirement(commandRetirements, cause);
        }
      };
      ingress.signal.addEventListener("abort", onAbort, { once: true });
      if (ingress.signal.aborted) onAbort();
    }

    const settled = this.runAuthorityJob(context, frame, commandRetirements);
    const result = settled.then((value) => value.result);
    const joinRetirements = (): Promise<void> =>
      Promise.allSettled(commandRetirements).then((outcomes) => {
        const failures = outcomes.flatMap((outcome) =>
          outcome.status === "rejected" ? [outcome.reason] : [],
        );

        if (failures.length === 1) throw failures[0];

        if (failures.length > 1)
          throw new AggregateError(failures, "Provider command retirement failed");
      });
    const retire = async (): Promise<void> => {
      if (ingress && onAbort) {
        try {
          ingress.signal.removeEventListener("abort", onAbort);
        } catch (cause) {
          retainRejectedRetirement(commandRetirements, cause);
        }
      }

      let ownerRetired: Promise<void> | undefined;

      if (lifetime) {
        try {
          ownerRetired = lifetime.retire(
            ingress?.signal.aborted ? ingress.signal.reason : undefined,
          );
        } catch (cause) {
          retainRejectedRetirement(commandRetirements, cause);
        }
      }

      const commands = joinRetirements();

      await joinIngressRetirements(ownerRetired ? [commands, ownerRetired] : [commands]);
    };
    const retired = ingress
      ? settled.then(retire, retire)
      : settled.then(joinRetirements, joinRetirements);

    return new OwnedAuthorityJobOperation({
      result,
      settled,
      retired,
    });
  }

  private async runAuthorityJob(
    context: ServerExecutionContext,
    frame: ProviderJobReceiverFrameRecord,
    commandRetirements: Promise<void>[],
  ): Promise<AuthorityJobSettlement> {
    if (frame.trigger.kind === "sqs")
      return this.runAwsSqsRecord(context, frame.trigger, commandRetirements);

    if (frame.trigger.kind === "do-alarm")
      return this.runCloudflareAlarm(context, frame.trigger, commandRetirements);

    if (frame.trigger.kind === "cloudflare-selected-generation") {
      try {
        await prepareFilesystemStaticProviderSelectedRow(
          frame.entry,
          context.actual,
          frame.trigger.selectedRow,
          this.configuration,
        );
      } catch (cause) {
        retainRejectedRetirement(commandRetirements, cause);
        return this.unresolved("static-generation", "unknown", null, null);
      }

      return this.unresolved("static-generation", "unavailable", null, null);
    }

    if (frame.trigger.kind === "cloudflare-static-admission")
      return this.runCloudflareStaticAdmission(context, frame, frame.trigger, commandRetirements);

    return this.runCloudflareInvalidationSubmission(
      context,
      frame,
      frame.trigger,
      commandRetirements,
    );
  }

  private async runCloudflareStaticAdmission(
    context: ServerExecutionContext,
    frame: ProviderJobReceiverFrameRecord,
    trigger: Extract<ProviderJobTrigger, { readonly kind: "cloudflare-static-admission" }>,
    commandRetirements: Promise<void>[],
  ): Promise<AuthorityJobSettlement> {
    await Promise.resolve();
    const firstRetirement = commandRetirements.length;
    let checked: CheckedCloudflareAdmission | undefined;

    try {
      const capture = await this.readCloudflareStaticAdmissionRequest(
        context,
        frame,
        trigger,
        commandRetirements,
      );

      this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);
      const selected = capture
        ? await prepareFilesystemStaticProviderSelectedRow(
            frame.entry,
            context.actual,
            capture.request.selectedRow.row,
            this.configuration,
          )
        : undefined;

      this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);

      if (capture && selected) {
        const selectedRow = selected.row;
        const admittedPolicy = await this.ensureCloudflareStaticRevisionPolicy(
          context.actual,
          frame,
          commandRetirements,
          false,
        );

        this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);
        const local = this.staticRevisionCandidate;

        if (
          admittedPolicy &&
          sameCloudflareAdmissionRevision(capture.revision, admittedPolicy) &&
          local?.entry === frame.entry &&
          local.binding === frame.binding &&
          local.candidate.kind === "captured"
        ) {
          const policyBytes = local.candidate.bytes.slice();
          const policy = await staticAuthorityPayloadCodec.decode(
            "static-revision-policy",
            admittedPolicy.staticPolicy.policy,
            policyBytes,
          );

          this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);
          const selectedPolicy = capture.request.selectedRow.routePolicy;
          const requested = capture.request.selectedRow.request;
          const routes = policy.routes.filter((route) => route.routeId === selectedRow.routeId);
          const route = routes[0];

          if (
            routes.length === 1 &&
            route &&
            policy.scopeKey === selectedRow.scopeKey &&
            policy.applicationId === selectedRow.applicationId &&
            policy.publicationId === selectedRow.publicationId &&
            policy.partitionId === selectedRow.partitionId &&
            policy.revision === selectedRow.publicationRevision &&
            policy.buildIdentity === selectedRow.buildIdentity &&
            policy.renderIdentity === selectedRow.renderIdentity &&
            policy.routeTreeIdentity === selectedRow.routeTreeIdentity &&
            selectedPolicy.routeId === route.routeId &&
            sameRef(selectedPolicy.policy, admittedPolicy.staticPolicy.policy) &&
            selectedPolicy.bindingCommitAttemptId === admittedPolicy.staticPolicy.commitAttemptId &&
            selectedPolicy.budget.source === route.resolved.source &&
            selectedPolicy.budget.durationMs === route.resolved.durationMs &&
            (requested.kind !== "visitor" ||
              (requested.requiredPurge === "not-required" &&
                (route.freshness === "revoke"
                  ? requested.freshness.mode === "revoke"
                  : route.staleRetentionMs !== null &&
                    requested.freshness.mode === "retain-old" &&
                    requested.freshness.finiteStaleWindowMs === route.staleRetentionMs))) &&
            sameBytes(
              route.passiveSelectionBytes,
              filesystemStaticProviderPlanBytes(selected.entry, selectedRow.routeId),
            )
          ) {
            checked = Object.freeze({
              entry: frame.entry,
              binding: frame.binding,
              execution: frame.execution,
              originalRequest: trigger.request,
              selectedEntry: selected.entry,
              capture,
              selectedRow,
              admittedPolicy,
              policyBytes: Object.freeze(Array.from(policyBytes)),
              route: Object.freeze({
                ...route,
                passiveSelectionBytes: Object.freeze(Array.from(route.passiveSelectionBytes)),
                pageOverride: Object.freeze({ ...route.pageOverride }),
                resolved: Object.freeze({ ...route.resolved }),
                pageRetryOverride: Object.freeze({ ...route.pageRetryOverride }),
                resolvedRetry: Object.freeze({ ...route.resolvedRetry }),
              }),
            });
          }
        }
      }
    } catch (cause) {
      if (!(cause instanceof StaticAdmissionCurrentnessRefusal))
        retainRejectedRetirement(commandRetirements, cause);

      checked = undefined;
    }

    const retired = await Promise.allSettled(commandRetirements.slice(firstRetirement));

    if (retired.some((outcome) => outcome.status === "rejected")) checked = undefined;

    try {
      this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);
    } catch (cause) {
      if (!(cause instanceof StaticAdmissionCurrentnessRefusal))
        retainRejectedRetirement(commandRetirements, cause);

      checked = undefined;
    }

    if (checked) {
      try {
        const finalRevision = await this.confirmCloudflareStaticAdmissionRevision(
          context,
          frame,
          trigger,
          commandRetirements,
          checked.capture.revision,
        );

        this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);
        const deadline =
          checked.capture.request.originalObservation.epochMs + checked.route.resolved.durationMs;
        const now = Date.now();

        if (
          finalRevision &&
          Number.isSafeInteger(deadline) &&
          Number.isSafeInteger(now) &&
          now >= 0 &&
          now < deadline
        ) {
          frame.checkedCloudflareAdmission = checked;
          return this.staticAdmissionInput(checked.capture.request);
        }
      } catch (cause) {
        if (!(cause instanceof StaticAdmissionCurrentnessRefusal))
          retainRejectedRetirement(commandRetirements, cause);
      }
    }

    return this.unresolved("static-generation", "unavailable", null, null);
  }

  private async readCloudflareStaticAdmissionRequest(
    context: ServerExecutionContext,
    frame: ProviderJobReceiverFrameRecord,
    trigger: Extract<ProviderJobTrigger, { readonly kind: "cloudflare-static-admission" }>,
    commandRetirements: Promise<void>[],
  ): Promise<CapturedCloudflareAdmission | null> {
    let body: ReadableStream<Uint8Array> | null;

    try {
      body = trigger.request.body;
    } catch (cause) {
      retainRejectedRetirement(commandRetirements, cause);
      return null;
    }

    if (!body) return null;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const chunks: Uint8Array[] = [];
    const readRetirements: Promise<void>[] = [];
    const bodyReads: CloudflareAdmissionBodyRead[] = [];
    let total = 0;
    let reachedEnd = false;
    let readFailure = false;
    let listenerInstalled = false;
    let readerAcquiring = false;
    let abortObserved = false;
    let cancellationStarted = false;
    let cancelOriginal: Promise<void> | undefined;
    let captured: CapturedCloudflareAdmission | null = null;
    const cancelBodyOrReader = (reason: unknown): Promise<void> | undefined => {
      if (cancellationStarted) return cancelOriginal;
      cancellationStarted = true;

      try {
        cancelOriginal = reader ? reader.cancel(reason) : body.cancel(reason);
      } catch (cause) {
        cancelOriginal = Promise.reject<void>(cause);
      }

      commandRetirements.push(cancelOriginal);
      void cancelOriginal.catch(() => undefined);
      return cancelOriginal;
    };
    const cancelOnAbort = (): void => {
      abortObserved = true;
      if (readerAcquiring) return;
      const cancellation = cancelBodyOrReader(trigger.signal.reason);

      if (cancellation) void cancellation.catch(() => undefined);
    };

    try {
      trigger.signal.addEventListener("abort", cancelOnAbort, { once: true });
      listenerInstalled = true;
      if (trigger.signal.aborted) cancelOnAbort();
      this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);

      const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(this.configuration);

      if (scopeKey !== this.authority.scopeKey) readFailure = true;
      const contentLength = cloudflareAdmissionContentLength(trigger.request);
      const expectedLength = contentLength ?? 0;

      if (contentLength === null) readFailure = true;

      const initialRevision = readFailure
        ? null
        : await this.confirmCloudflareStaticAdmissionRevision(
            context,
            frame,
            trigger,
            commandRetirements,
          );

      if (!initialRevision) readFailure = true;
      this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);

      if (!readFailure && !trigger.signal.aborted && !abortObserved && !cancellationStarted) {
        readerAcquiring = true;

        try {
          reader = body.getReader();
        } catch (cause) {
          retainRejectedRetirement(commandRetirements, cause);
          readFailure = true;
        } finally {
          readerAcquiring = false;
        }
      } else {
        readFailure = true;
      }

      if (trigger.signal.aborted || abortObserved) cancelOnAbort();
      this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);

      const bodyReader = reader;

      if (bodyReader && !readFailure) {
        for (;;) {
          this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);
          let original: ReturnType<typeof bodyReader.read>;

          try {
            original = bodyReader.read();
          } catch (cause) {
            original = Promise.reject(cause);
          }

          bodyReads.push(original);
          const retirement = original.then(() => undefined);

          commandRetirements.push(retirement);
          readRetirements.push(retirement);
          void retirement.catch(() => undefined);

          let part: Awaited<ReturnType<typeof bodyReader.read>>;

          try {
            part = await original;
          } catch {
            readFailure = true;
            break;
          }

          this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);
          const currentRevision = initialRevision
            ? await this.confirmCloudflareStaticAdmissionRevision(
                context,
                frame,
                trigger,
                commandRetirements,
                initialRevision,
              )
            : null;

          if (!currentRevision) readFailure = true;
          this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);
          if (readFailure) break;

          if (part.done) {
            reachedEnd = true;
            break;
          }

          if (
            !(part.value instanceof Uint8Array) ||
            !Number.isSafeInteger(part.value.byteLength) ||
            part.value.byteLength > MAX_CLOUDFLARE_STATIC_ADMISSION_BYTES - total
          ) {
            readFailure = true;
            break;
          }

          const copied = part.value.slice();

          total += copied.byteLength;

          if (total > expectedLength) {
            readFailure = true;
            break;
          }

          chunks.push(copied);
        }

        if (total !== expectedLength || total < 1) readFailure = true;
      }

      if (!readFailure && reachedEnd && reader) {
        const bytes = new Uint8Array(total);
        let offset = 0;

        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }

        let parsed: unknown;

        try {
          parsed = JSON.parse(
            new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes),
          );
        } catch {
          readFailure = true;
        }

        const request = readFailure
          ? undefined
          : staticAuthorityPayloadCodec.readCloudflareStaticAdmissionRequestV3(parsed);

        if (!request) readFailure = true;

        if (!readFailure && request) {
          this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);

          if (
            request.scopeKey !== scopeKey ||
            request.applicationId !== this.configuration.applicationId ||
            request.publicationId !== this.configuration.publicationId ||
            request.partitionId !== this.configuration.partitionId ||
            request.publicationRevision !== this.configuration.publicationRevision
          )
            readFailure = true;

          const finalRevision =
            readFailure || !initialRevision
              ? null
              : await this.confirmCloudflareStaticAdmissionRevision(
                  context,
                  frame,
                  trigger,
                  commandRetirements,
                  initialRevision,
                );

          if (!finalRevision) readFailure = true;
          this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);

          if (!readFailure && finalRevision)
            captured = Object.freeze({
              request,
              originalBytes: Object.freeze(Array.from(bytes)),
              bodyReads: Object.freeze([...bodyReads]),
              revision: finalRevision,
            });
        }
      }
    } catch (cause) {
      if (!(cause instanceof StaticAdmissionCurrentnessRefusal))
        retainRejectedRetirement(commandRetirements, cause);

      readFailure = true;
    } finally {
      if (listenerInstalled) {
        try {
          trigger.signal.removeEventListener("abort", cancelOnAbort);
        } catch (cause) {
          retainRejectedRetirement(commandRetirements, cause);
          readFailure = true;
        }
      }

      if (!reachedEnd || readFailure || trigger.signal.aborted) {
        try {
          const cancellation = cancelBodyOrReader(trigger.signal.reason);

          if (cancellation) await cancellation;
        } catch {
          readFailure = true;
        }

        try {
          this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);
        } catch (cause) {
          if (!(cause instanceof StaticAdmissionCurrentnessRefusal))
            retainRejectedRetirement(commandRetirements, cause);

          readFailure = true;
        }
      }

      await Promise.allSettled(readRetirements);

      try {
        this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);
      } catch (cause) {
        if (!(cause instanceof StaticAdmissionCurrentnessRefusal))
          retainRejectedRetirement(commandRetirements, cause);

        readFailure = true;
      }

      if (reader) {
        try {
          reader.releaseLock();
        } catch (cause) {
          retainRejectedRetirement(commandRetirements, cause);
          readFailure = true;
        }
      }
    }

    return readFailure ? null : captured;
  }

  private async confirmCloudflareStaticAdmissionRevision(
    context: ServerExecutionContext,
    frame: ProviderJobReceiverFrameRecord,
    trigger: Extract<ProviderJobTrigger, { readonly kind: "cloudflare-static-admission" }>,
    commandRetirements: Promise<void>[],
    expected?: CloudflareAdmissionRevisionSnapshot,
  ): Promise<CloudflareAdmissionRevisionSnapshot | null> {
    this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);
    const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(this.configuration);

    if (scopeKey !== this.authority.scopeKey) return null;
    const plan: RuntimeApi.StrongAuthorityReadPlan = {
      query: { kind: "publication-revision", scopeKey },
      cursor: null,
      limit: 1,
      consistentRead: true,
    };
    const invocation = this.authority.readPage(context.actual, plan);
    const resultRetirement = invocation.result.then(() => undefined);

    commandRetirements.push(resultRetirement);
    void resultRetirement.catch(() => undefined);
    commandRetirements.push(invocation.retired);
    void invocation.retired.catch(() => undefined);
    this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);

    let response: AuthorityPageResponse | undefined;
    let failure = false;

    try {
      response = await invocation.result;
    } catch {
      failure = true;
    }

    try {
      this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);
    } catch (cause) {
      if (!(cause instanceof StaticAdmissionCurrentnessRefusal))
        retainRejectedRetirement(commandRetirements, cause);

      failure = true;
    }

    let captured: RuntimeApi.StrongAuthorityReadPage | null = null;

    if (!failure && response?.result.kind === "page") {
      let captureOriginal:
        | ReturnType<StaticDurableAuthorityPort["captureCandidateHistoryPage"]>
        | undefined;

      try {
        captureOriginal = this.authority.captureCandidateHistoryPage(
          context.actual,
          plan,
          response.result.page,
        );
      } catch (cause) {
        retainRejectedRetirement(commandRetirements, cause);
        failure = true;
      }

      if (captureOriginal) {
        const captureRetirement = captureOriginal.then(() => undefined);

        commandRetirements.push(captureRetirement);
        void captureRetirement.catch(() => undefined);

        try {
          captured = await captureOriginal;
        } catch {
          failure = true;
        }
      }

      try {
        this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);
      } catch (cause) {
        if (!(cause instanceof StaticAdmissionCurrentnessRefusal))
          retainRejectedRetirement(commandRetirements, cause);

        failure = true;
      }
    } else {
      failure = true;
    }

    try {
      await invocation.retired;
    } catch {
      failure = true;
    }

    try {
      this.assertCloudflareStaticAdmissionCurrent(context, frame, trigger);
    } catch (cause) {
      if (!(cause instanceof StaticAdmissionCurrentnessRefusal))
        retainRejectedRetirement(commandRetirements, cause);

      failure = true;
    }

    const row = captured?.rows[0];
    const observation =
      !failure &&
      !!captured &&
      captured.consistency === "single-region-strong" &&
      captured.nextCursor === null &&
      captured.rows.length === 1 &&
      !!row &&
      isPublicationRevisionRow(row) &&
      row.scopeKey === scopeKey &&
      row.currentRevision === this.configuration.publicationRevision &&
      Number.isSafeInteger(row.rowVersion) &&
      row.rowVersion > 0 &&
      Number.isSafeInteger(row.authorityVersion) &&
      row.authorityVersion > 0
        ? Object.freeze({
            scopeKey: row.scopeKey,
            currentRevision: row.currentRevision,
            rowVersion: row.rowVersion,
            authorityVersion: row.authorityVersion,
            activationEvidence: Object.freeze({ ...row.activationEvidence }),
            ...(row.staticPolicy
              ? {
                  staticPolicy: Object.freeze({
                    version: row.staticPolicy.version,
                    policy: Object.freeze({ ...row.staticPolicy.policy }),
                    commitAttemptId: row.staticPolicy.commitAttemptId,
                  }),
                }
              : {}),
            fence: captured.fence,
          })
        : null;

    return observation && (!expected || sameCloudflareAdmissionRevision(observation, expected))
      ? observation
      : null;
  }

  private assertCloudflareStaticAdmissionCurrent(
    context: ServerExecutionContext,
    frame: ProviderJobReceiverFrameRecord,
    trigger: Extract<ProviderJobTrigger, { readonly kind: "cloudflare-static-admission" }>,
  ): void {
    if (trigger.signal.aborted) throw new StaticAdmissionCurrentnessRefusal();

    if (
      frame.trigger !== trigger ||
      frame.execution !== context.execution ||
      frame.binding !== context.actual.binding ||
      trigger.request.signal !== trigger.signal
    )
      throw new TypeError("Static admission lost its original provider-job frame");

    this.frameFor(context);
    if (!frame.ingressOwner) throw new TypeError("Static admission lost its original local Owner");
    this.runtime.assertCurrentProviderJobExecution(
      context.actual,
      frame.entry,
      this.configuration,
      frame.ingressOwner,
    );
  }

  private staticAdmissionInput(
    request: CloudflareStaticAdmissionRequestV3,
  ): AuthorityJobSettlement {
    const result: Extract<ProviderJobResult, { readonly kind: "static-admission-input" }> = {
      kind: "static-admission-input",
      request,
    };

    return { kind: "static-admission-input", result };
  }

  private async runAwsSqsRecord(
    context: ServerExecutionContext,
    trigger: Extract<ProviderJobTrigger, { readonly kind: "sqs" }>,
    commandRetirements: Promise<void>[],
  ): Promise<AuthorityJobSettlement> {
    const actual = context.actual;
    const envelopeId = trigger.body.envelopeId;

    let operationId: RuntimeApi.OperationId | null = null;
    let attemptId: RuntimeApi.AttemptId | null = null;

    const profileInvocation = this.authority.inspectQueueProfile(actual, {
      phase: "inspect-profile",
      scopeKey: this.authority.scopeKey,
      envelopeId,
      regenerationRequestAnchor: null,
      operationDeadline: null,
      requiredDurableUntil: null,
    });

    commandRetirements.push(profileInvocation.retired);

    const profileResponse = await profileInvocation.result;
    const profileResult = profileResponse;

    if (profileResult.kind !== "profile")
      return this.unresolved("sqs", "unavailable", operationId, attemptId);

    const profile = this.authority.issueQueueProfile(actual, profileResult.observation);
    const visibilityUntil = addPolicyDuration(
      trigger.receivedAt,
      profileResult.observation.visibilityTimeoutMs,
    );

    if (!visibilityUntil) return this.unresolved("sqs", "unavailable", operationId, attemptId);

    const envelopeRead = await this.readPayload(
      actual,
      trigger.body.envelopeRef,
      commandRetirements,
    );

    if (
      !envelopeRead ||
      envelopeRead.content.deliveryEnvelopeId !== trigger.body.envelopeId ||
      envelopeRead.content.stepId !== trigger.body.stepId ||
      envelopeRead.content.carrierSequence !== trigger.body.carrierSequence
    )
      return this.unresolved("sqs", "unknown", operationId, attemptId);

    let payload: VerifiedDeliveryPayload;

    if (envelopeRead.content.job.kind === "candidate") {
      const target = await this.readPayload(
        actual,
        envelopeRead.content.job.candidate,
        commandRetirements,
      );

      if (!target) return this.unresolved("sqs", "unavailable", operationId, attemptId);

      operationId = target.content.operationId;
      attemptId = target.content.initialAttemptId;

      const initialization = await this.readPayload(
        actual,
        target.content.initialization,
        commandRetirements,
      );

      if (!initialization) return this.unresolved("sqs", "unavailable", operationId, attemptId);

      const anchor =
        target.content.regenerationRequestAnchor === null
          ? null
          : await this.readPayload(
              actual,
              target.content.regenerationRequestAnchor,
              commandRetirements,
            );

      if (target.content.regenerationRequestAnchor !== null && !anchor)
        return this.unresolved("sqs", "unavailable", operationId, attemptId);

      payload = {
        kind: "candidate",
        initialization,
        envelope: envelopeRead,
        target,
        regenerationRequestAnchor: anchor,
      };
    } else {
      const target = await this.readPayload(
        actual,
        envelopeRead.content.job.wake,
        commandRetirements,
      );

      if (!target) return this.unresolved("sqs", "unavailable", operationId, attemptId);

      operationId = target.content.operationId;
      attemptId = target.content.attemptId;
      payload = {
        kind: "accepted-wake",
        envelope: envelopeRead,
        target,
      };
    }

    const deliveryResult = this.authority.mintReceivedDelivery(actual, {
      event: trigger.event,
      body: trigger.body,
      payload,
      profile,
      receivedAt: trigger.receivedAt,
      visibilityUntil,
    });

    if (deliveryResult.kind !== "issued")
      return this.unresolved("sqs", "unknown", operationId, attemptId);

    const delivery = deliveryResult.delivery;

    if (this.frameFor(context).trigger !== trigger)
      return this.unresolved("sqs", "unknown", operationId, attemptId);

    const deliveryRecord: ProviderJobDeliveryRecord = {
      context: actual,
      delivery,
      event: trigger.event,
      body: trigger.body,
      payload,
    };

    const wakeEnvelope = deliveryRecord.payload.envelope.content;
    let deliveryProof: RuntimeApi.ProviderHandoffProof;

    try {
      deliveryProof = this.authority.issueDeliveryProof(
        actual,
        deliveryRecord.delivery,
        wakeEnvelope,
      );
    } catch {
      return this.unresolved("sqs", "unknown", operationId, attemptId);
    }

    const deliveryProofRecord = staticAuthorityPolicy.readProviderHandoffProof(
      actual,
      deliveryProof,
    );
    const receivedDeliveryRecord = staticAuthorityPolicy.readReceivedDelivery(
      actual,
      deliveryRecord.delivery,
    );

    if (
      !deliveryProofRecord ||
      !receivedDeliveryRecord ||
      deliveryProofRecord.source !== "actual-sqs-delivery" ||
      deliveryProofRecord.provider !== "aws" ||
      deliveryProofRecord.scopeKey !== this.authority.scopeKey ||
      deliveryProofRecord.envelopeId !== deliveryRecord.body.envelopeId ||
      deliveryProofRecord.deliveryEnvelopeId !== deliveryRecord.body.envelopeId ||
      deliveryProofRecord.evidence.provider !== "aws" ||
      deliveryProofRecord.evidence.envelopeId !== deliveryRecord.body.envelopeId ||
      deliveryProofRecord.operationId !== receivedDeliveryRecord.operationId ||
      deliveryProofRecord.attemptId !== receivedDeliveryRecord.attemptId ||
      receivedDeliveryRecord.scopeKey !== this.authority.scopeKey ||
      receivedDeliveryRecord.messageId !== trigger.event.messageId ||
      receivedDeliveryRecord.receiptHandle !== trigger.event.receiptHandle ||
      receivedDeliveryRecord.queueStepId !== trigger.body.stepId ||
      receivedDeliveryRecord.envelopeId !== trigger.body.envelopeId
    )
      return this.unresolved("sqs", "unknown", operationId, attemptId);

    if (deliveryRecord.payload.kind === "candidate") {
      const candidate = deliveryRecord.payload.target.content;

      if (
        receivedDeliveryRecord.candidateId !== candidate.candidateId ||
        receivedDeliveryRecord.candidateSequence !== candidate.candidateSequence ||
        !sameRef(receivedDeliveryRecord.candidateEnvelope, deliveryRecord.payload.target.ref) ||
        receivedDeliveryRecord.carrierSequence !== trigger.body.carrierSequence ||
        !sameOptionalRef(
          receivedDeliveryRecord.regenerationRequestAnchor,
          candidate.regenerationRequestAnchor,
        )
      )
        return this.unresolved("sqs", "unknown", operationId, attemptId);

      const terminal = await this.readCompletedCandidateExpiry(
        actual,
        deliveryRecord.payload,
        commandRetirements,
      );

      if (terminal.kind === "complete")
        return this.finishSqsDeliveryAfterTerminal(
          actual,
          deliveryRecord.delivery,
          terminal.receipt,
          operationId,
          attemptId,
          commandRetirements,
        );

      if (terminal.kind === "pending")
        return this.unresolved("sqs", "pending", operationId, attemptId);

      if (terminal.kind === "unavailable")
        return this.unresolved("sqs", "unavailable", operationId, attemptId);

      if (terminal.kind === "unknown")
        return this.unresolved("sqs", "unknown", operationId, attemptId);

      if (
        terminal.kind === "absent" &&
        deliveryRecord.payload.initialization.content.request.kind === "invalidation"
      ) {
        const admission = await this.admitInvalidationSqsCandidate(
          actual,
          deliveryRecord,
          receivedDeliveryRecord,
          deliveryProofRecord,
          commandRetirements,
        );

        if (admission.kind !== "accepted")
          return this.unresolved(
            "sqs",
            admission.kind,
            deliveryRecord.payload.target.content.operationId,
            deliveryRecord.payload.target.content.initialAttemptId,
          );

        return this.verifyInvalidationCoverage(
          actual,
          deliveryRecord.delivery,
          admission.operation,
          admission.operation.initialAttemptId,
          commandRetirements,
        );
      }

      if (
        terminal.kind === "absent" &&
        deliveryRecord.payload.initialization.content.request.kind === "regeneration"
      )
        return this.unresolved(
          "sqs",
          "pending",
          deliveryRecord.payload.target.content.operationId,
          deliveryRecord.payload.target.content.initialAttemptId,
        );

      return this.unresolved("sqs", "unavailable", operationId, attemptId);
    }

    if (
      deliveryRecord.payload.kind !== "accepted-wake" ||
      receivedDeliveryRecord.candidateId !== null ||
      deliveryRecord.payload.target.content.operationId !== operationId ||
      deliveryRecord.payload.target.content.attemptId !== attemptId
    )
      return this.unresolved("sqs", "unknown", operationId, attemptId);

    if (
      operationId === null ||
      operationId.length === 0 ||
      attemptId === null ||
      attemptId.length === 0
    )
      return this.unresolved("sqs", "unknown", operationId, attemptId);

    const acceptedOperationId = operationId;
    const acceptedAttemptId = attemptId;
    const operationState = await this.readOperationState(
      actual,
      acceptedOperationId,
      commandRetirements,
    );

    if (operationState.kind === "unavailable")
      return this.unresolved("sqs", "unavailable", operationId, attemptId);

    if (operationState.kind !== "operation")
      return this.unresolved("sqs", "unknown", operationId, attemptId);

    if (
      operationState.operation.operationId !== acceptedOperationId ||
      (acceptedAttemptId !== operationState.operation.initialAttemptId &&
        acceptedAttemptId !== operationState.operation.activeRecoveryAttempt)
    )
      return this.unresolved("sqs", "unknown", operationId, attemptId);

    if (operationState.operation.operationKind === "invalidate")
      return this.verifyInvalidationCoverage(
        actual,
        deliveryRecord.delivery,
        operationState.operation,
        acceptedAttemptId,
        commandRetirements,
      );

    return this.unresolved("sqs", "unavailable", operationId, attemptId);
  }

  private async captureRequiredInvalidationPurge(
    context: ActualContext,
    candidateInput: RuntimeApi.AdmissionCandidateRow,
    preparationRef: RuntimeApi.AdmissionPreparationPlanRef,
    commandRetirements: Promise<void>[],
  ): Promise<
    | {
        readonly kind: "ready";
        readonly capture: RuntimeApi.InvalidationPurgeCapture;
        readonly candidate: RuntimeApi.AdmissionCandidateRow;
        readonly preparationContent: RuntimeApi.AdmissionPreparationPlan;
        readonly scopeFence: RuntimeApi.FenceVersion;
        readonly revisionAuthorityVersion: RuntimeApi.RowVersion;
      }
    | { readonly kind: "pending" | "unknown" | "unavailable" }
  > {
    const initialFence = await this.readAuthorityRows(
      context,
      { kind: "scope-fence", scopeKey: this.authority.scopeKey },
      commandRetirements,
    );

    if (!initialFence) return { kind: "unavailable" };
    const initialFenceRow = initialFence.rows[0];

    if (initialFence.rows.length !== 1 || !initialFenceRow || !isScopeFenceRow(initialFenceRow))
      return { kind: "unknown" };

    const scopeFence = initialFenceRow.fence;

    if (initialFenceRow.scopeKey !== this.authority.scopeKey || initialFence.fence !== scopeFence)
      return { kind: "pending" };

    const revisionRead = await this.readAuthorityRows(
      context,
      {
        kind: "publication-revision",
        scopeKey: this.authority.scopeKey,
      },
      commandRetirements,
    );

    if (!revisionRead) return { kind: "unavailable" };
    const revisions = revisionRead.rows.filter((row): row is RuntimeApi.PublicationRevisionRow =>
      isPublicationRevisionRow(row),
    );
    const revision = revisions[0];

    if (revisions.length !== 1 || revisionRead.rows.length !== 1 || !revision)
      return { kind: "unknown" };

    if (
      revisionRead.fence !== scopeFence ||
      revision.scopeKey !== this.authority.scopeKey ||
      revision.currentRevision !== this.configuration.publicationRevision
    )
      return { kind: "pending" };

    const candidateRead = await this.readAuthorityRows(
      context,
      {
        kind: "candidate-by-key",
        scopeKey: this.authority.scopeKey,
        key: candidateInput.key,
      },
      commandRetirements,
    );

    if (!candidateRead) return { kind: "unavailable" };
    const candidate = findCandidateInHistory(
      candidateRead.rows,
      candidateInput.key,
      candidateInput.candidateId,
      candidateInput.candidateSequence,
    );

    if (!candidate) return { kind: "unknown" };

    if (
      candidateRead.fence !== scopeFence ||
      candidate.fence > scopeFence ||
      candidate.state !== "admission-plan-ready" ||
      candidate.candidateId !== candidateInput.candidateId ||
      candidate.rowVersion !== candidateInput.rowVersion ||
      candidate.operationId !== candidateInput.operationId ||
      candidate.initialAttemptId !== candidateInput.initialAttemptId ||
      !sameRef(candidate.initialization, candidateInput.initialization) ||
      !sameRef(candidate.canonicalIntent, candidateInput.canonicalIntent) ||
      !sameRef(candidate.selectorManifest, candidateInput.selectorManifest) ||
      !sameRef(candidate.admissionPlan, preparationRef) ||
      candidate.key.scopeKey !== this.authority.scopeKey ||
      candidate.key.revision !== this.configuration.publicationRevision
    )
      return { kind: "pending" };

    const preparationRead = await this.readPayload(context, preparationRef, commandRetirements);
    const manifestRead = await this.readPayload(
      context,
      candidate.selectorManifest,
      commandRetirements,
    );

    if (!preparationRead || !manifestRead) return { kind: "unavailable" };

    if (
      preparationRead.kind !== "admission-plan" ||
      manifestRead.kind !== "selector-manifest" ||
      !sameRef(candidate.admissionPlan, preparationRead.ref)
    )
      return { kind: "unknown" };

    const selectorEntries: Array<{
      readonly ref: RuntimeApi.SelectorEntryRef;
      readonly selector: RuntimeApi.SemanticSelector;
    }> = [];

    for (const ref of manifestRead.content.entries) {
      if (ref.kind !== "selector-entry") return { kind: "unknown" };
      const entry = await this.readPayload(context, ref, commandRetirements);

      if (!entry) return { kind: "unavailable" };
      if (entry.kind !== "selector-entry" || !sameRef(entry.ref, ref)) return { kind: "unknown" };
      selectorEntries.push({ ref, selector: entry.content });
    }

    const beginInput: Parameters<
      typeof staticAuthorityPolicy.beginInvalidationPurgeCaptureFold
    >[0] = {
      scopeKey: this.authority.scopeKey,
      publicationRevision: revision.currentRevision,
      revisionAuthorityVersion: revision.authorityVersion,
      scopeFence,
      candidate,
      linkedPreparationRef: preparationRef,
      linkedPreparation: preparationRead.content,
      selectorManifestRef: candidate.selectorManifest,
      selectorManifest: manifestRead.content,
      selectorEntries,
    };
    const begun = await staticAuthorityPolicy.beginInvalidationPurgeCaptureFold(beginInput);

    if (begun.kind !== "ready") return { kind: "unknown" };

    let cursor: RuntimeApi.ReadCursor = null;
    const seenCursors = new Set<string>();

    for (;;) {
      const query: RuntimeApi.AuthorityQuery = {
        kind: "variant-pointers",
        scopeKey: this.authority.scopeKey,
      };
      const pagePlan: RuntimeApi.StrongAuthorityReadPlan = {
        query,
        cursor,
        limit: 100,
        consistentRead: true,
      };
      const invocation = this.authority.readPage(context, pagePlan);

      commandRetirements.push(invocation.retired);
      let response: Awaited<typeof invocation.result>;

      try {
        response = await invocation.result;
        await invocation.retired;
      } catch {
        return { kind: "unavailable" };
      }

      if (response.result.kind !== "page") return { kind: "unavailable" };
      const page = response.result.page;

      if (page.consistency !== "single-region-strong" || page.fence !== scopeFence)
        return { kind: "pending" };

      const generations: Array<{
        readonly pointer: RuntimeApi.VariantPointerRow;
        readonly generationStart: RuntimeApi.GenerationStart;
        readonly association: RuntimeApi.ProducerAssociation;
        readonly rawTagFacts: RuntimeApi.FinalizedTagFacts;
      }> = [];

      for (const row of page.rows) {
        if (!isVariantPointerRow(row)) return { kind: "unknown" };
        const startRead = await this.readPayload(context, row.generationStart, commandRetirements);
        const associationRead = await this.readPayload(
          context,
          row.artifacts.association,
          commandRetirements,
        );
        const rawTagsRead = await this.readPayload(
          context,
          row.finalizedTags.rawTags,
          commandRetirements,
        );

        if (!startRead || !associationRead || !rawTagsRead) return { kind: "unavailable" };

        if (
          startRead.kind !== "generation-start" ||
          associationRead.kind !== "producer-association" ||
          rawTagsRead.kind !== "raw-finalized-tags"
        )
          return { kind: "unknown" };

        generations.push({
          pointer: row,
          generationStart: startRead.content,
          association: associationRead.content,
          rawTagFacts: rawTagsRead.content,
        });
      }

      const folded = await staticAuthorityPolicy.foldInvalidationPurgeCapturePage(begun.fold, {
        cursor,
        page,
        generations,
      });

      if (folded.kind === "mismatch") return { kind: "unknown" };

      if (page.nextCursor === null) {
        if (folded.kind !== "complete") return { kind: "unknown" };
        break;
      }

      if (folded.kind !== "more" || seenCursors.has(page.nextCursor) || page.nextCursor === cursor)
        return { kind: "unknown" };

      seenCursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }

    const finalFence = await this.readAuthorityRows(
      context,
      { kind: "scope-fence", scopeKey: this.authority.scopeKey },
      commandRetirements,
    );
    const finalRevisionRead = await this.readAuthorityRows(
      context,
      {
        kind: "publication-revision",
        scopeKey: this.authority.scopeKey,
      },
      commandRetirements,
    );
    const finalCandidateRead = await this.readAuthorityRows(
      context,
      {
        kind: "candidate-by-key",
        scopeKey: this.authority.scopeKey,
        key: candidate.key,
      },
      commandRetirements,
    );

    if (!finalFence || !finalRevisionRead || !finalCandidateRead) return { kind: "unavailable" };
    const finalFenceRow = finalFence.rows[0];
    const finalCandidateRow = findCandidateInHistory(
      finalCandidateRead.rows,
      candidate.key,
      candidate.candidateId,
      candidate.candidateSequence,
    );

    if (
      finalFence.rows.length !== 1 ||
      !finalFenceRow ||
      !isScopeFenceRow(finalFenceRow) ||
      finalRevisionRead.rows.length !== 1 ||
      !finalCandidateRow
    )
      return { kind: "unknown" };

    const finalRevisionRows = finalRevisionRead.rows.filter(
      (row): row is RuntimeApi.PublicationRevisionRow => isPublicationRevisionRow(row),
    );
    const finalRevision = finalRevisionRows[0];

    if (finalRevisionRows.length !== 1 || !finalRevision) return { kind: "unknown" };
    const finalCandidate = finalCandidateRow;
    const finalPreparation = await this.readPayload(context, preparationRef, commandRetirements);

    if (!finalPreparation) return { kind: "unavailable" };

    if (
      finalPreparation.kind !== "admission-plan" ||
      !sameRef(finalCandidate.admissionPlan, preparationRef) ||
      finalFenceRow.scopeKey !== this.authority.scopeKey ||
      finalFenceRow.fence !== scopeFence ||
      finalFence.fence !== scopeFence ||
      finalRevisionRead.fence !== scopeFence ||
      finalCandidateRead.fence !== scopeFence ||
      finalRevision.scopeKey !== this.authority.scopeKey ||
      finalRevision.currentRevision !== revision.currentRevision ||
      finalRevision.authorityVersion !== revision.authorityVersion ||
      finalCandidate.candidateId !== candidate.candidateId ||
      finalCandidate.rowVersion !== candidate.rowVersion ||
      finalCandidate.state !== "admission-plan-ready" ||
      finalCandidate.fence > scopeFence
    )
      return { kind: "pending" };

    const finalRead: Parameters<
      typeof staticAuthorityPolicy.completeInvalidationPurgeCaptureFold
    >[1] = {
      scopeKey: this.authority.scopeKey,
      publicationRevision: finalRevision.currentRevision,
      revisionAuthorityVersion: finalRevision.authorityVersion,
      scopeFence: finalFenceRow.fence,
      candidate: finalCandidate,
      linkedPreparationRef: preparationRef,
      linkedPreparation: finalPreparation.content,
      selectorManifestRef: candidate.selectorManifest,
    };
    const completed = await staticAuthorityPolicy.completeInvalidationPurgeCaptureFold(
      begun.fold,
      finalRead,
    );

    if (completed.kind !== "ready") return { kind: "unknown" };
    return {
      kind: "ready",
      capture: completed.capture,
      candidate: finalCandidate,
      preparationContent: finalPreparation.content,
      scopeFence: finalFenceRow.fence,
      revisionAuthorityVersion: finalRevision.authorityVersion,
    };
  }

  private async admitInvalidationSqsCandidate(
    context: ActualContext,
    deliveryRecord: ProviderJobDeliveryRecord,
    received: NonNullable<ReturnType<typeof staticAuthorityPolicy.readReceivedDelivery>>,
    proof: NonNullable<ReturnType<typeof staticAuthorityPolicy.readProviderHandoffProof>>,
    commandRetirements: Promise<void>[],
  ): Promise<
    | { readonly kind: "accepted"; readonly operation: RuntimeApi.OperationRow }
    | { readonly kind: "pending" | "unknown" | "unavailable" }
  > {
    if (
      deliveryRecord.context !== context ||
      deliveryRecord.payload.kind !== "candidate" ||
      deliveryRecord.payload.initialization.content.request.kind !== "invalidation" ||
      this.configuration.resources.provider !== "aws" ||
      proof.execution !== context ||
      proof.scopeKey !== this.authority.scopeKey ||
      proof.source !== "actual-sqs-delivery" ||
      proof.provider !== "aws" ||
      !proof.candidateId ||
      !proof.candidateEnvelope ||
      received.execution !== context ||
      received.scopeKey !== this.authority.scopeKey
    )
      return { kind: "unknown" };

    const carrier = deliveryRecord.payload.target.content;

    if (
      carrier.operationId !== proof.operationId ||
      carrier.initialAttemptId !== proof.attemptId ||
      carrier.candidateId !== proof.candidateId ||
      carrier.candidateSequence !== proof.candidateSequence ||
      !sameRef(deliveryRecord.payload.target.ref, proof.candidateEnvelope) ||
      !sameRef(received.candidateEnvelope, deliveryRecord.payload.target.ref) ||
      received.candidateId !== carrier.candidateId ||
      received.candidateSequence !== carrier.candidateSequence ||
      received.carrierSequence !== deliveryRecord.body.carrierSequence ||
      received.queueStepId !== deliveryRecord.body.stepId ||
      received.envelopeId !== deliveryRecord.body.envelopeId ||
      received.messageId !== deliveryRecord.event.messageId ||
      received.receiptHandle !== deliveryRecord.event.receiptHandle ||
      proof.carrierSequence !== deliveryRecord.body.carrierSequence ||
      proof.deliveryEnvelopeId !== deliveryRecord.body.envelopeId ||
      proof.regenerationRequestAnchor !== null ||
      proof.fixedDeadline !== null ||
      received.regenerationRequestAnchor !== null ||
      received.fixedDeadline !== null ||
      proof.evidence.provider !== "aws" ||
      proof.evidence.envelopeId !== deliveryRecord.body.envelopeId ||
      proof.evidence.operationId !== carrier.operationId ||
      proof.evidence.attemptId !== carrier.initialAttemptId ||
      proof.evidence.queueStepId !== deliveryRecord.body.stepId ||
      proof.evidence.messageId !== deliveryRecord.event.messageId
    )
      return { kind: "unknown" };

    const existingOperation = await this.readOperationState(
      context,
      carrier.operationId,
      commandRetirements,
    );

    if (existingOperation.kind === "operation") {
      if (
        existingOperation.operation.operationKind !== "invalidate" ||
        existingOperation.operation.initialAttemptId !== carrier.initialAttemptId ||
        existingOperation.operation.scopeKey !== this.authority.scopeKey ||
        existingOperation.operation.key.scopeKey !== carrier.key.scopeKey ||
        existingOperation.operation.key.revision !== carrier.key.revision ||
        existingOperation.operation.key.keyDigest !== carrier.key.keyDigest ||
        !sameRef(existingOperation.operation.key.keyBytes, carrier.key.keyBytes) ||
        !sameRef(existingOperation.operation.canonicalIntent, carrier.canonicalIntent) ||
        !sameRef(existingOperation.operation.selectorManifest, carrier.selectorManifest)
      )
        return { kind: "unknown" };

      if (
        (existingOperation.operation.requiredPurge === "required") !==
        (existingOperation.operation.invalidationPurgePlan !== null)
      )
        return { kind: "unknown" };

      return { kind: "accepted", operation: existingOperation.operation };
    }

    if (existingOperation.kind !== "absent") return { kind: existingOperation.kind };

    const candidateRead = await this.readAuthorityRows(
      context,
      {
        kind: "candidate-by-key",
        scopeKey: this.authority.scopeKey,
        key: carrier.key,
      },
      commandRetirements,
    );

    if (!candidateRead) return { kind: "unavailable" };
    const selectedCandidate = findCandidateInHistory(
      candidateRead.rows,
      carrier.key,
      carrier.candidateId,
      carrier.candidateSequence,
    );

    if (!selectedCandidate) return { kind: selectedCandidate === null ? "pending" : "unknown" };
    let candidate = selectedCandidate;
    const initialization = deliveryRecord.payload.initialization.content;

    if (
      candidate.candidateId !== carrier.candidateId ||
      candidate.candidateSequence !== carrier.candidateSequence ||
      candidate.operationId !== carrier.operationId ||
      candidate.initialAttemptId !== carrier.initialAttemptId ||
      !sameRef(candidate.initialization, carrier.initialization) ||
      !sameRef(candidate.initialization, deliveryRecord.payload.initialization.ref) ||
      !sameRef(candidate.canonicalIntent, initialization.canonicalIntent) ||
      !sameRef(candidate.selectorManifest, initialization.selectorManifest) ||
      !sameRef(candidate.envelope, deliveryRecord.payload.target.ref) ||
      candidate.regenerationRequestAnchor !== null ||
      candidate.expiry !== null ||
      candidate.fence > candidateRead.fence ||
      candidate.key.scopeKey !== this.authority.scopeKey ||
      candidate.key.revision !== this.configuration.publicationRevision ||
      initialization.identity.candidateId !== carrier.candidateId ||
      initialization.identity.operationId !== carrier.operationId ||
      initialization.identity.initialAttemptId !== carrier.initialAttemptId ||
      initialization.identity.candidateSequence !== carrier.candidateSequence ||
      initialization.basis.scopeKey !== this.authority.scopeKey ||
      initialization.basis.publicationRevision !== carrier.key.revision ||
      initialization.basis.key.scopeKey !== carrier.key.scopeKey ||
      initialization.basis.key.revision !== carrier.key.revision ||
      initialization.basis.key.keyDigest !== carrier.key.keyDigest ||
      !sameRef(initialization.basis.key.keyBytes, carrier.key.keyBytes)
    )
      return { kind: "unknown" };

    const currentFenceRead = await this.readAuthorityRows(
      context,
      { kind: "scope-fence", scopeKey: this.authority.scopeKey },
      commandRetirements,
    );

    if (!currentFenceRead) return { kind: "unavailable" };
    const currentFenceRow = currentFenceRead.rows[0];

    if (currentFenceRead.rows.length !== 1 || !currentFenceRow || !isScopeFenceRow(currentFenceRow))
      return { kind: "unknown" };

    if (
      currentFenceRow.scopeKey !== this.authority.scopeKey ||
      currentFenceRow.fence !== currentFenceRead.fence ||
      candidateRead.fence !== currentFenceRead.fence
    )
      return { kind: "pending" };

    const deliveryAlreadyRecorded =
      candidate.state === "carrier-confirmed" &&
      candidate.lastMutation.mutationKind === "confirm-delivered-sqs-carrier" &&
      candidate.handoffEvidence !== null &&
      sameProviderEvidence(candidate.handoffEvidence, proof.evidence);

    if (!deliveryAlreadyRecorded) {
      if (
        (candidate.state !== "carrier-armed" && candidate.state !== "carrier-unknown") ||
        candidate.queueSendSequence !== deliveryRecord.body.carrierSequence ||
        candidate.currentQueueStepId !== deliveryRecord.body.stepId ||
        candidate.admissionPlan !== null
      )
        return { kind: "pending" };

      const confirmation: RuntimeApi.CandidateDeliveryConfirmation = {
        source: "authenticated-sqs-delivery",
        candidateId: candidate.candidateId,
        candidateSequence: candidate.candidateSequence,
        expectedCandidateVersion: candidate.rowVersion,
        carrierSequence: deliveryRecord.body.carrierSequence,
        stepId: deliveryRecord.body.stepId,
        deliveryEnvelopeId: deliveryRecord.body.envelopeId,
        candidateEnvelope: candidate.envelope,
        operationId: candidate.operationId,
        attemptId: candidate.initialAttemptId,
        regenerationRequestAnchor: null,
        fixedDeadline: null,
        receivedAt: received.receivedAt,
        evidence: proof.evidence,
      };
      const mutationIdentity = staticAuthorityPolicy.deriveCandidateMutationIdentity({
        scopeKey: candidate.key.scopeKey,
        publicationRevision: candidate.key.revision,
        candidateId: candidate.candidateId,
        expectedCandidateVersion: candidate.rowVersion,
        mutationSequence: candidate.lastMutation.mutationSequence + 1,
      });
      const plan = staticAuthorityPolicy.makeAdvanceAdmissionCandidatePlan({
        candidate,
        mutationIdentity,
        mutation: {
          phase: "delivery-confirmed",
          provider: "aws",
          sequence: deliveryRecord.body.carrierSequence,
          stepId: deliveryRecord.body.stepId,
          confirmation,
        },
        anchor: null,
        currentScopeFence: currentFenceRow.fence,
      });

      if (!plan) return { kind: "unknown" };

      const committed = await this.executeAuthorityTransition(
        context,
        plan,
        { kind: "none" },
        null,
        null,
        commandRetirements,
      );

      if (committed.kind !== "applied") {
        if (committed.kind === "unavailable") return { kind: "unavailable" };
        return {
          kind:
            committed.kind === "mismatch" || committed.kind === "unknown" ? "unknown" : "pending",
        };
      }

      if (
        !("mutationKind" in committed.receipt) ||
        committed.receipt.mutationKind !== "confirm-delivered-sqs-carrier" ||
        committed.receipt.candidateId !== candidate.candidateId ||
        committed.receipt.mutationSequence !== mutationIdentity.mutationSequence
      )
        return { kind: "unknown" };

      const refreshed = await this.readAuthorityRows(
        context,
        {
          kind: "candidate-by-key",
          scopeKey: this.authority.scopeKey,
          key: candidate.key,
        },
        commandRetirements,
      );

      if (!refreshed) return { kind: "unavailable" };
      const refreshedCandidate = findCandidateInHistory(
        refreshed.rows,
        candidate.key,
        candidate.candidateId,
        candidate.candidateSequence,
      );

      if (!refreshedCandidate) return { kind: "unknown" };
      candidate = refreshedCandidate;

      if (
        candidate.state !== "carrier-confirmed" ||
        candidate.lastMutation.mutationKind !== "confirm-delivered-sqs-carrier" ||
        candidate.lastMutation.commitAttemptId !== committed.receipt.commitAttemptId ||
        !candidate.handoffEvidence ||
        !sameProviderEvidence(candidate.handoffEvidence, proof.evidence)
      )
        return { kind: "pending" };
    }

    const intentRead = await this.readPayload(
      context,
      candidate.canonicalIntent,
      commandRetirements,
    );
    const manifestRead = await this.readPayload(
      context,
      candidate.selectorManifest,
      commandRetirements,
    );

    if (!intentRead || !manifestRead) return { kind: "unavailable" };

    if (
      intentRead.kind !== "canonical-intent" ||
      intentRead.content.operationKind !== "invalidate" ||
      intentRead.content.invalidationBudgets === null ||
      intentRead.content.publicationRevision !== candidate.key.revision ||
      !sameRef(intentRead.content.idempotencyKey, candidate.key.keyBytes) ||
      !sameRef(intentRead.content.selectorManifest, candidate.selectorManifest) ||
      !sameRef(
        candidate.canonicalIntent,
        deliveryRecord.payload.initialization.content.canonicalIntent,
      ) ||
      !sameRef(
        candidate.selectorManifest,
        deliveryRecord.payload.initialization.content.selectorManifest,
      ) ||
      manifestRead.kind !== "selector-manifest"
    )
      return { kind: "unknown" };

    const currentRevision = await this.authority.currentPublicationRevision(context);

    if (currentRevision.kind === "unavailable") return { kind: "unavailable" };

    if (
      currentRevision.kind !== "active" ||
      candidate.key.revision !== this.configuration.publicationRevision
    )
      return { kind: "pending" };

    const revisionRead = await this.readAuthorityRows(
      context,
      {
        kind: "publication-revision",
        scopeKey: this.authority.scopeKey,
      },
      commandRetirements,
    );

    if (!revisionRead) return { kind: "unavailable" };
    const revisionRows = revisionRead.rows.filter((row): row is RuntimeApi.PublicationRevisionRow =>
      isPublicationRevisionRow(row),
    );
    const revision = revisionRows[0];

    if (
      revisionRows.length !== 1 ||
      revisionRead.rows.length !== 1 ||
      !revision ||
      revision.scopeKey !== this.authority.scopeKey ||
      revision.currentRevision !== candidate.key.revision
    )
      return { kind: "pending" };

    const keyRead = await this.readAuthorityRows(
      context,
      {
        kind: "key",
        key: candidate.key,
      },
      commandRetirements,
    );

    if (!keyRead) return { kind: "unavailable" };
    if (keyRead.rows.length !== 0) return { kind: "pending" };

    const fenceBeforePreparation = await this.readAuthorityRows(
      context,
      { kind: "scope-fence", scopeKey: this.authority.scopeKey },
      commandRetirements,
    );

    if (!fenceBeforePreparation) return { kind: "unavailable" };
    const fenceBeforePreparationRow = fenceBeforePreparation.rows[0];

    if (
      fenceBeforePreparation.rows.length !== 1 ||
      !fenceBeforePreparationRow ||
      !isScopeFenceRow(fenceBeforePreparationRow)
    )
      return { kind: "unknown" };

    const candidateBeforePreparation = await this.readAuthorityRows(
      context,
      {
        kind: "candidate-by-key",
        scopeKey: this.authority.scopeKey,
        key: candidate.key,
      },
      commandRetirements,
    );

    if (!candidateBeforePreparation) return { kind: "unavailable" };
    const candidateBefore = findCandidateInHistory(
      candidateBeforePreparation.rows,
      candidate.key,
      candidate.candidateId,
      candidate.candidateSequence,
    );

    if (!candidateBefore) return { kind: "pending" };

    if (
      fenceBeforePreparationRow.scopeKey !== this.authority.scopeKey ||
      fenceBeforePreparationRow.fence !== fenceBeforePreparation.fence ||
      candidateBeforePreparation.fence !== fenceBeforePreparation.fence ||
      candidateBefore.fence > candidateBeforePreparation.fence ||
      !(await sameAuthorityData(candidateBefore, candidate)) ||
      revisionRead.fence !== fenceBeforePreparation.fence ||
      keyRead.fence !== fenceBeforePreparation.fence
    )
      return { kind: "pending" };

    let preparationRef = candidate.admissionPlan;
    let preparationContent: PayloadContent<"admission-plan">;

    if (candidate.state === "carrier-confirmed" && preparationRef === null) {
      const mutationIdentity = staticAuthorityPolicy.deriveCandidateMutationIdentity({
        scopeKey: candidate.key.scopeKey,
        publicationRevision: candidate.key.revision,
        candidateId: candidate.candidateId,
        expectedCandidateVersion: candidate.rowVersion,
        mutationSequence: candidate.lastMutation.mutationSequence + 1,
      });
      const built = await staticAuthorityPolicy.prepareAdmissionPreparation(
        this.authority.scopeKey,
        {
          candidate,
          mutationIdentity,
          expectedCarrier: proof.evidence,
          currentScopeFence: fenceBeforePreparationRow.fence,
          revisionAuthorityVersion: revision.rowVersion,
          expectedKeyEpoch: null,
          expectedKeyRowVersion: null,
          requestAnchor: null,
          replacementOf: null,
          replacementLookupUntil: null,
          atomicWake: null,
        },
      );

      if (built.kind !== "ready") return { kind: "unknown" };

      const persisted = await this.persistExactPayload(
        context,
        "admission-plan",
        built.ref,
        built.content,
        built.bytes,
        null,
        commandRetirements,
      );

      if (persisted !== "ready")
        return { kind: persisted === "unavailable" ? "unavailable" : "pending" };

      const linked = await this.executeAuthorityTransition(
        context,
        built.linkPlan,
        { kind: "none" },
        null,
        null,
        commandRetirements,
      );

      if (linked.kind !== "applied")
        return {
          kind:
            linked.kind === "unavailable"
              ? "unavailable"
              : linked.kind === "pending" || linked.kind === "expired"
                ? "pending"
                : "unknown",
        };

      preparationRef = built.ref;
    }

    if (
      !preparationRef ||
      (candidate.state !== "admission-plan-ready" && candidate.state !== "carrier-confirmed")
    )
      return { kind: "pending" };

    if (candidate.state === "carrier-confirmed" && preparationRef !== null) {
      const refreshed = await this.readAuthorityRows(
        context,
        {
          kind: "candidate-by-key",
          scopeKey: this.authority.scopeKey,
          key: candidate.key,
        },
        commandRetirements,
      );

      if (!refreshed) return { kind: "unavailable" };
      const refreshedCandidate = findCandidateInHistory(
        refreshed.rows,
        candidate.key,
        candidate.candidateId,
        candidate.candidateSequence,
      );

      if (!refreshedCandidate) return { kind: "unknown" };
      candidate = refreshedCandidate;
    }

    const admissionPreparationRef = candidate.admissionPlan;

    if (
      candidate.state !== "admission-plan-ready" ||
      admissionPreparationRef === null ||
      !sameRef(admissionPreparationRef, preparationRef)
    )
      return { kind: "pending" };

    const actualPreparation = await this.readPayload(
      context,
      admissionPreparationRef,
      commandRetirements,
    );

    if (!actualPreparation || actualPreparation.kind !== "admission-plan")
      return { kind: "unavailable" };

    preparationContent = actualPreparation.content;

    const priorAdmissionPlan = await this.readStoredAuthorityCommitPlan(
      context,
      candidate.admissionCommitAttemptId,
      commandRetirements,
    );

    if (priorAdmissionPlan.kind === "unavailable" || priorAdmissionPlan.kind === "mismatch")
      return { kind: priorAdmissionPlan.kind === "unavailable" ? "unavailable" : "unknown" };

    if (priorAdmissionPlan.kind === "complete") {
      if (priorAdmissionPlan.content.kind !== "admission") return { kind: "unknown" };
      const resumed = await this.executeAdmissionCommit(
        context,
        priorAdmissionPlan.content,
        candidate.candidateId,
        candidate.operationId,
        candidate.initialAttemptId,
        commandRetirements,
      );

      if (resumed.kind === "accepted") return resumed;
      if (resumed.kind === "pending") return { kind: "pending" };
      if (resumed.kind === "unavailable") return { kind: "unavailable" };
      return { kind: "unknown" };
    }

    const priorMarker = await this.readAuthorityRows(
      context,
      {
        kind: "commit-attempt",
        scopeKey: this.authority.scopeKey,
        commitAttemptId: candidate.admissionCommitAttemptId,
      },
      commandRetirements,
    );

    if (!priorMarker) return { kind: "unavailable" };
    if (priorMarker.rows.length !== 0) return { kind: "pending" };

    let invalidationPurgeCapture: RuntimeApi.InvalidationPurgeCapture | null = null;
    let admissionFence = fenceBeforePreparationRow.fence;
    let admissionRevisionAuthorityVersion = revision.rowVersion;

    if (intentRead.content.requiredPurge === "required") {
      const capture = await this.captureRequiredInvalidationPurge(
        context,
        candidate,
        admissionPreparationRef,
        commandRetirements,
      );

      if (capture.kind !== "ready") return { kind: capture.kind };
      invalidationPurgeCapture = capture.capture;
      candidate = capture.candidate;
      preparationContent = capture.preparationContent;
      admissionFence = capture.scopeFence;
      admissionRevisionAuthorityVersion = capture.revisionAuthorityVersion;
    }

    const admissionIdentity = staticAuthorityPolicy.deriveAdmissionAttemptIdentity({
      scopeKey: candidate.key.scopeKey,
      publicationRevision: candidate.key.revision,
      candidateId: candidate.candidateId,
      candidateSequence: candidate.candidateSequence,
      admissionAttemptSequence: candidate.admissionAttemptSequence,
    });

    if (
      admissionIdentity.admissionTransitionId !== candidate.admissionTransitionId ||
      admissionIdentity.admissionCommitAttemptId !== candidate.admissionCommitAttemptId
    )
      return { kind: "unknown" };

    const preparedInitial = await staticAuthorityPolicy.prepareInitialAdmissionPlan({
      candidate,
      canonicalIntent: intentRead.content,
      canonicalIntentRef: candidate.canonicalIntent,
      selectorManifest: candidate.selectorManifest,
      preparation: admissionPreparationRef,
      preparationContent,
      anchor: null,
      anchorRef: null,
      lifecycleBudgets: intentRead.content.invalidationBudgets,
      wake: { provider: "aws", evidence: proof.evidence, atomicWake: null },
      currentScopeFence: admissionFence,
      expectedRevisionRowVersion: admissionRevisionAuthorityVersion,
      invalidationPurgeCapture,
      expectedKeyEpoch: null,
      expectedKeyRowVersion: null,
      replacementOf: null,
      replacement: null,
      commitAttemptId: candidate.admissionCommitAttemptId,
      supersedesCommitAttemptId: null,
      linkedAttempt: {
        candidateId: candidate.candidateId,
        linkedPreparation: admissionPreparationRef,
        assignedAdmissionTransitionId: candidate.admissionTransitionId,
        assignedAdmissionCommitAttemptId: candidate.admissionCommitAttemptId,
        currentAdmissionCommitAttemptId: candidate.admissionCommitAttemptId,
        historySequence: 1,
        excludedHistory: [],
      },
      admissionResolution: { kind: "marker-and-plan-absent" },
    });

    if (preparedInitial.kind !== "ready")
      return { kind: preparedInitial.kind === "mismatch" ? "unknown" : "pending" };

    const acceptedClockObservation = clockObservation();
    const acceptedAt: RuntimeApi.PolicyInstant = {
      epochMs: acceptedClockObservation.observedAt,
      observationId:
        "initial-invalidation-admission/" +
        String(acceptedClockObservation.observedAt) +
        "/" +
        globalThis.crypto.randomUUID(),
    };
    const admissionBuild = staticAuthorityPolicy.makeInitialAdmissionPlan(
      preparedInitial.prepared,
      { acceptedAt, acceptedClockObservation },
    );

    if (admissionBuild.kind !== "ready")
      return {
        kind:
          admissionBuild.kind === "expired" || admissionBuild.kind === "carrier-too-short"
            ? "pending"
            : "unknown",
      };

    let sealedAdmission: Awaited<
      ReturnType<typeof staticAuthorityPolicy.sealAuthorityAdmissionCommitPlan>
    >;

    try {
      sealedAdmission = await staticAuthorityPolicy.sealAuthorityAdmissionCommitPlan({
        scopeKey: this.authority.scopeKey,
        plan: admissionBuild.plan,
        exclusionReason: "conditional-resolution",
        keyExpiry: null,
        doAlarmEffect: null,
      });
    } catch {
      return { kind: "unknown" };
    }

    const admission = await this.executeAdmissionCommit(
      context,
      sealedAdmission.content,
      candidate.candidateId,
      candidate.operationId,
      candidate.initialAttemptId,
      commandRetirements,
    );

    if (admission.kind === "accepted") return admission;
    if (admission.kind === "pending") return { kind: "pending" };
    if (admission.kind === "unavailable") return { kind: "unavailable" };
    return { kind: "unknown" };
  }

  private async runCloudflareInvalidationSubmission(
    context: ServerExecutionContext,
    frame: ProviderJobReceiverFrameRecord,
    trigger: Extract<ProviderJobTrigger, { readonly kind: "cloudflare-invalidation" }>,
    commandRetirements: Promise<void>[],
    allowInitializationRetry = true,
  ): Promise<AuthorityJobSettlement> {
    const actual = context.actual;

    if (
      this.configuration.resources.provider !== "cloudflare" ||
      trigger.policy.configuration !== this.configuration ||
      !isFixedInvalidationPolicy(trigger.policy)
    )
      return this.unresolved("invalidation", "unknown", null, null);

    const activation = await this.ensureCloudflareLiveActivation(actual, commandRetirements);

    if (activation !== "ready")
      return this.unresolved(
        "invalidation",
        activation === "unavailable"
          ? "unavailable"
          : activation === "unknown"
            ? "unknown"
            : "pending",
        null,
        null,
      );

    let proposed: PreparedInvalidationIntent;

    try {
      proposed = await prepareInvalidationIntent({
        configuration: this.configuration,
        tags: trigger.tags,
        idempotencyKeyBytes: trigger.submittedKey.bytes,
        freshness: trigger.policy.freshness,
        requiredPurge: trigger.policy.requiredPurge,
        invalidationBudgets: trigger.policy.invalidationBudgets,
      });
    } catch {
      return this.unresolved("invalidation", "unknown", null, null);
    }

    const scopeKey = this.authority.scopeKey;
    const candidateRead = await this.readAuthorityRows(
      actual,
      {
        kind: "candidate-by-key",
        scopeKey,
        key: proposed.key,
      },
      commandRetirements,
    );
    const keyRead = await this.readAuthorityRows(
      actual,
      {
        kind: "key",
        key: proposed.key,
      },
      commandRetirements,
    );
    const revisionRead = await this.readAuthorityRows(
      actual,
      {
        kind: "publication-revision",
        scopeKey,
      },
      commandRetirements,
    );
    const fenceRead = await this.readAuthorityRows(
      actual,
      {
        kind: "scope-fence",
        scopeKey,
      },
      commandRetirements,
    );

    if (!candidateRead || !keyRead || !revisionRead || !fenceRead)
      return this.unresolved("invalidation", "unavailable", null, null);

    const fenceRow = fenceRead.rows[0];

    if (
      keyRead.rows.length > 1 ||
      candidateRead.fence !== keyRead.fence ||
      candidateRead.fence !== revisionRead.fence ||
      candidateRead.fence !== fenceRead.fence ||
      revisionRead.rows.length !== 1 ||
      fenceRead.rows.length !== 1 ||
      !fenceRow ||
      !isScopeFenceRow(fenceRow)
    )
      return this.unresolved("invalidation", "unknown", null, null);

    const revisionRows = revisionRead.rows.filter((row): row is RuntimeApi.PublicationRevisionRow =>
      isPublicationRevisionRow(row),
    );
    const revision = revisionRows[0];

    if (revisionRows.length !== 1 || !revision)
      return this.unresolved("invalidation", "unknown", null, null);

    const scopeFence = fenceRow.fence;

    if (
      fenceRow.scopeKey !== scopeKey ||
      fenceRow.fence !== fenceRead.fence ||
      revision.scopeKey !== scopeKey ||
      revision.currentRevision !== this.configuration.publicationRevision
    )
      return this.unresolved("invalidation", "pending", null, null);

    const verifyInvalidationPolicy = async (allowBinding: boolean): Promise<boolean> => {
      const admittedPolicy = await this.ensureCloudflareStaticRevisionPolicy(
        actual,
        frame,
        commandRetirements,
        allowBinding,
      );
      const localPolicy = this.staticRevisionCandidate?.candidate;

      if (
        !admittedPolicy ||
        admittedPolicy.fence !== scopeFence ||
        admittedPolicy.rowVersion !== revision.rowVersion ||
        admittedPolicy.authorityVersion !== revision.authorityVersion ||
        !sameRef(admittedPolicy.activationEvidence, revision.activationEvidence) ||
        !localPolicy ||
        localPolicy.kind !== "captured"
      )
        return false;

      try {
        const policy = await staticAuthorityPayloadCodec.decode(
          "static-revision-policy",
          admittedPolicy.staticPolicy.policy,
          localPolicy.bytes,
        );

        return (
          policy.invalidationFreshness !== null &&
          sameBytes(
            staticAuthorityPayloadCodec.canonicalBytes(policy.invalidationFreshness),
            staticAuthorityPayloadCodec.canonicalBytes(trigger.policy.freshness),
          ) &&
          sameBytes(
            staticAuthorityPayloadCodec.canonicalBytes(policy.invalidationBudgets),
            staticAuthorityPayloadCodec.canonicalBytes(trigger.policy.invalidationBudgets),
          )
        );
      } catch {
        return false;
      }
    };

    let successorReplacement:
      | Parameters<typeof staticAuthorityPolicy.prepareCandidateCreation>[0]["replacement"]
      | null = null;
    let successorSequence = 1;
    const latestCandidate = latestCandidateInHistory(candidateRead.rows, proposed.key);

    if (latestCandidate === undefined)
      return this.unresolved("invalidation", "unknown", null, null);

    const lookupObservedAt = trigger.submittedAt.epochMs;

    if (latestCandidate !== null) {
      const candidate = latestCandidate;
      const basis: CandidateIdentityBasis = {
        scopeKey: candidate.key.scopeKey,
        publicationRevision: candidate.key.revision,
        key: candidate.key,
        candidateSequence: candidate.candidateSequence,
      };
      const initializer = await this.inspectCandidateInitialization(
        actual,
        basis,
        commandRetirements,
      );

      if (initializer.kind === "unavailable")
        return this.unresolved(
          "invalidation",
          "unavailable",
          candidate.operationId,
          candidate.initialAttemptId,
        );

      if (initializer.kind !== "complete")
        return this.unresolved(
          "invalidation",
          initializer.kind === "absent" ? "pending" : "unknown",
          candidate.operationId,
          candidate.initialAttemptId,
        );

      if (!(await this.candidateInitializationMatches(basis, initializer.ref, initializer.content)))
        return this.unresolved(
          "invalidation",
          "unknown",
          candidate.operationId,
          candidate.initialAttemptId,
        );

      const stored = await this.readStoredInvalidationReplay(
        actual,
        initializer.content,
        commandRetirements,
      );

      if (stored.kind !== "ready")
        return this.unresolved(
          "invalidation",
          stored.kind === "unavailable" ? "unavailable" : "unknown",
          candidate.operationId,
          candidate.initialAttemptId,
        );

      if (
        !(await verifyInvalidationPolicy(false)) ||
        (candidate.state !== "accepted" &&
          !sameBytes(
            staticAuthorityPayloadCodec.canonicalBytes(
              stored.replay.storedIntent.content.invalidationBudgets,
            ),
            staticAuthorityPayloadCodec.canonicalBytes(trigger.policy.invalidationBudgets),
          ))
      )
        return this.unresolved(
          "invalidation",
          "unavailable",
          candidate.operationId,
          candidate.initialAttemptId,
        );

      const comparison = await compareInvalidationReplay({
        submittedKey: trigger.submittedKey,
        proposed,
        storedKey: stored.replay.storedKey,
        storedIntent: stored.replay.storedIntent,
        storedManifest: stored.replay.storedManifest,
        storedSelectors: stored.replay.storedSelectors,
      });

      if (comparison.kind === "mismatch" || comparison.kind === "unkeyed-existing")
        return this.unresolved(
          "invalidation",
          "unknown",
          candidate.operationId,
          candidate.initialAttemptId,
        );

      if (
        candidate.key.scopeKey !== scopeKey ||
        candidate.key.revision !== this.configuration.publicationRevision ||
        candidate.fence > candidateRead.fence ||
        !sameRef(candidate.initialization, initializer.ref) ||
        !sameRef(candidate.key.keyBytes, stored.replay.storedKey.ref) ||
        !sameRef(candidate.canonicalIntent, stored.replay.storedIntent.ref) ||
        !sameRef(candidate.selectorManifest, stored.replay.storedManifest.ref) ||
        candidate.candidateId !== initializer.content.identity.candidateId ||
        candidate.operationId !== initializer.content.identity.operationId ||
        candidate.initialAttemptId !== initializer.content.identity.initialAttemptId ||
        candidate.candidateSequence !== initializer.content.identity.candidateSequence
      )
        return this.unresolved(
          "invalidation",
          "unknown",
          candidate.operationId,
          candidate.initialAttemptId,
        );

      if (candidate.state === "accepted") {
        const operation = await this.readOperationState(
          actual,
          candidate.operationId,
          commandRetirements,
        );

        if (operation.kind === "unavailable")
          return this.unresolved(
            "invalidation",
            "unavailable",
            candidate.operationId,
            candidate.initialAttemptId,
          );

        if (
          operation.kind !== "operation" ||
          operation.operation.operationKind !== "invalidate" ||
          operation.operation.initialAttemptId !== candidate.initialAttemptId ||
          !sameRef(operation.operation.key.keyBytes, candidate.key.keyBytes) ||
          !sameRef(operation.operation.canonicalIntent, candidate.canonicalIntent) ||
          !sameRef(operation.operation.selectorManifest, candidate.selectorManifest)
        )
          return this.unresolved(
            "invalidation",
            "unknown",
            candidate.operationId,
            candidate.initialAttemptId,
          );

        const keyRow = keyRead.rows[0];

        if (
          keyRead.rows.length !== 1 ||
          !keyRow ||
          !("keyEpoch" in keyRow) ||
          !("lookupUntil" in keyRow) ||
          (!("kind" in keyRow) && keyRow.operationId !== candidate.operationId) ||
          keyRow.key.scopeKey !== candidate.key.scopeKey ||
          keyRow.key.revision !== candidate.key.revision ||
          keyRow.key.keyDigest !== candidate.key.keyDigest ||
          !sameRef(keyRow.key.keyBytes, candidate.key.keyBytes)
        )
          return this.unresolved(
            "invalidation",
            "unknown",
            candidate.operationId,
            candidate.initialAttemptId,
          );

        if ("kind" in keyRow && keyRow.kind === "selected-join")
          return this.unresolved(
            "invalidation",
            "pending",
            candidate.operationId,
            candidate.initialAttemptId,
          );

        const observedAt = lookupObservedAt;

        if (keyRow.lookupUntil !== null && observedAt >= keyRow.lookupUntil.epochMs) {
          if (
            !candidate.wakeRetired ||
            candidate.lastMutation.mutationKind !== "admit-candidate" ||
            !["initial-settled", "terminal", "revoked", "timed-out"].includes(
              operation.operation.phase,
            ) ||
            !Number.isSafeInteger(candidate.candidateSequence + 1)
          )
            return this.unresolved(
              "invalidation",
              "pending",
              candidate.operationId,
              candidate.initialAttemptId,
            );

          const history = await this.verifyCandidateCreationHistory(
            actual,
            candidate,
            initializer.content,
            scopeFence,
            commandRetirements,
          );

          if (history !== "ready")
            return this.unresolved(
              "invalidation",
              history === "unavailable" ? "unavailable" : "unknown",
              candidate.operationId,
              candidate.initialAttemptId,
            );

          const admission = await this.readStoredAuthorityCommitPlan(
            actual,
            candidate.lastMutation.commitAttemptId,
            commandRetirements,
            true,
          );

          if (admission.kind !== "complete" || admission.content.kind !== "admission")
            return this.unresolved(
              "invalidation",
              admission.kind === "unavailable" ? "unavailable" : "unknown",
              candidate.operationId,
              candidate.initialAttemptId,
            );

          const resolution = await this.readAuthorityCommitMarker(
            actual,
            admission.content,
            admission.ref,
            commandRetirements,
            scopeFence,
          );

          if (
            resolution.kind !== "applied" ||
            !("candidateMutation" in resolution.receipt) ||
            resolution.receipt.candidateMutation === null ||
            resolution.receipt.operationId !== candidate.operationId ||
            resolution.receipt.candidateMutation.candidateId !== candidate.candidateId ||
            resolution.receipt.candidateMutation.mutationKind !== "admit-candidate" ||
            resolution.receipt.candidateMutation.mutationSequence !==
              candidate.lastMutation.mutationSequence ||
            resolution.receipt.candidateMutation.candidateRowVersion !== candidate.rowVersion ||
            resolution.receipt.commitAttemptId !== candidate.lastMutation.commitAttemptId ||
            resolution.receipt.transitionId !== candidate.lastMutation.transitionId
          )
            return this.unresolved(
              "invalidation",
              "unknown",
              candidate.operationId,
              candidate.initialAttemptId,
            );

          const proof = await this.authority.inspectFullExpiry(
            actual,
            candidate.key,
            trigger.submittedAt,
          );
          const facts = proof
            ? staticAuthorityPolicy.readFullExpiryProof(actual, proof)
            : undefined;
          const condition = proof
            ? staticAuthorityPolicy.conditionFromFullExpiryProof(actual, proof, scopeFence)
            : null;

          if (
            !facts ||
            !condition ||
            facts.previousOperationId !== candidate.operationId ||
            facts.keyEpoch !== keyRow.keyEpoch ||
            facts.keyRowVersion !== keyRow.rowVersion ||
            !sameInstant(facts.lookupUntil, keyRow.lookupUntil) ||
            !(await sameAuthorityData(facts.key, candidate.key))
          )
            return this.unresolved(
              "invalidation",
              "unknown",
              candidate.operationId,
              candidate.initialAttemptId,
            );

          successorSequence = candidate.candidateSequence + 1;
          successorReplacement = {
            kind: "full-expiry",
            expectedCandidateVersion: candidate.rowVersion,
            expectedState: "accepted",
            fullExpiry: condition,
            wakeRetired: true,
            priorCandidate: {
              candidateId: candidate.candidateId,
              candidateSequence: candidate.candidateSequence,
              candidateRowVersion: candidate.rowVersion,
              candidateCreateCommitAttemptId: candidate.candidateCreateCommitAttemptId,
              lastMutation: { ...candidate.lastMutation, mutationKind: "admit-candidate" },
            },
          };
        }
      }

      if (successorReplacement === null) {
        if (comparison.kind === "conflict") return this.invalidationConflict();

        if (comparison.kind !== "equivalent")
          return this.unresolved(
            "invalidation",
            "unknown",
            candidate.operationId,
            candidate.initialAttemptId,
          );

        return this.invalidationCandidateObserved(candidate);
      }
    }

    if (keyRead.rows.length !== 0 && successorReplacement === null)
      return this.unresolved("invalidation", "unknown", null, null);

    const basis: CandidateIdentityBasis = {
      scopeKey,
      publicationRevision: proposed.key.revision,
      key: proposed.key,
      candidateSequence: successorSequence,
    };
    const identity = staticAuthorityPolicy.deriveCandidateIdentity(basis);
    const closureRead = await this.readAuthorityRows(
      actual,
      {
        kind: "initialization-closure",
        scopeKey,
        candidateId: identity.candidateId,
      },
      commandRetirements,
    );

    if (!closureRead)
      return this.unresolved(
        "invalidation",
        "unavailable",
        identity.operationId,
        identity.initialAttemptId,
      );

    if (closureRead.rows.length !== 0 || closureRead.fence !== scopeFence)
      return this.unresolved(
        "invalidation",
        "unknown",
        identity.operationId,
        identity.initialAttemptId,
      );

    const initializerBeforeWrite = await this.inspectCandidateInitialization(
      actual,
      basis,
      commandRetirements,
    );

    if (initializerBeforeWrite.kind === "unavailable")
      return this.unresolved(
        "invalidation",
        "unavailable",
        identity.operationId,
        identity.initialAttemptId,
      );

    if (initializerBeforeWrite.kind === "mismatch")
      return this.unresolved(
        "invalidation",
        "unknown",
        identity.operationId,
        identity.initialAttemptId,
      );

    let existingInitialization:
      | {
          readonly ref: RuntimeApi.SealedPayloadRef<"candidate-initialization">;
          readonly content: RuntimeApi.CandidateInitializationRecord;
        }
      | undefined;

    if (initializerBeforeWrite.kind === "complete") {
      if (
        !(await this.candidateInitializationMatches(
          basis,
          initializerBeforeWrite.ref,
          initializerBeforeWrite.content,
        ))
      )
        return this.unresolved(
          "invalidation",
          "unknown",
          identity.operationId,
          identity.initialAttemptId,
        );

      const stored = await this.readStoredInvalidationReplay(
        actual,
        initializerBeforeWrite.content,
        commandRetirements,
      );

      if (stored.kind !== "ready")
        return this.unresolved(
          "invalidation",
          stored.kind === "unavailable" ? "unavailable" : "unknown",
          identity.operationId,
          identity.initialAttemptId,
        );

      if (
        !(await verifyInvalidationPolicy(false)) ||
        !sameBytes(
          staticAuthorityPayloadCodec.canonicalBytes(
            stored.replay.storedIntent.content.invalidationBudgets,
          ),
          staticAuthorityPayloadCodec.canonicalBytes(trigger.policy.invalidationBudgets),
        )
      )
        return this.unresolved(
          "invalidation",
          "unavailable",
          identity.operationId,
          identity.initialAttemptId,
        );

      const comparison = await compareInvalidationReplay({
        submittedKey: trigger.submittedKey,
        proposed,
        storedKey: stored.replay.storedKey,
        storedIntent: stored.replay.storedIntent,
        storedManifest: stored.replay.storedManifest,
        storedSelectors: stored.replay.storedSelectors,
      });

      if (comparison.kind === "conflict") return this.invalidationConflict();

      if (comparison.kind !== "equivalent")
        return this.unresolved(
          "invalidation",
          "unknown",
          identity.operationId,
          identity.initialAttemptId,
        );

      proposed = {
        key: basis.key,
        keyPayload: stored.replay.storedKey,
        selectors: stored.replay.storedSelectors,
        manifest: stored.replay.storedManifest,
        intent: stored.replay.storedIntent,
      };
      existingInitialization = {
        ref: initializerBeforeWrite.ref,
        content: initializerBeforeWrite.content,
      };
    }

    let physicalSequence = 1;
    let previousCreateExclusion: RuntimeApi.CommitExclusionReceipt | null = null;

    if (existingInitialization) {
      for (;;) {
        const physical = staticAuthorityPolicy.deriveCandidateCreateAttemptIdentity(
          basis,
          physicalSequence,
        );
        const prior = await this.readStoredAuthorityCommitPlan(
          actual,
          physical.commitAttemptId,
          commandRetirements,
          true,
        );

        if (prior.kind === "absent") break;

        if (prior.kind !== "complete")
          return this.unresolved(
            "invalidation",
            prior.kind === "unavailable" ? "unavailable" : "unknown",
            identity.operationId,
            identity.initialAttemptId,
          );

        if (
          prior.content.kind !== "transition" ||
          prior.content.plan.kind !== "create-admission-candidate" ||
          prior.content.plan.initialAlarmWake === null ||
          prior.content.doAlarmEffect === null ||
          prior.content.doAlarmEffect.add.length !== 1 ||
          prior.content.doAlarmEffect.remove.length !== 0 ||
          !sameWakeMembership(
            prior.content.doAlarmEffect.add[0]!,
            prior.content.plan.initialAlarmWake,
          )
        )
          return this.unresolved(
            "invalidation",
            "unknown",
            identity.operationId,
            identity.initialAttemptId,
          );

        const priorPlan = prior.content.plan;
        const priorWake = priorPlan.initialAlarmWake;

        if (priorWake === null)
          return this.unresolved(
            "invalidation",
            "unknown",
            identity.operationId,
            identity.initialAttemptId,
          );

        const priorReplacement =
          priorPlan.replacement.kind === "expired-initialization"
            ? priorPlan.replacement.base
            : priorPlan.replacement;

        if (priorReplacement.kind === "selected-reservation")
          return this.unresolved(
            "invalidation",
            "pending",
            identity.operationId,
            identity.initialAttemptId,
          );

        const rebuilt = await prepareCloudflareInvalidationCandidate(
          proposed,
          {
            basis,
            replacement: priorReplacement,
            priorInitializationClosure: existingInitialization.content.priorInitializationClosure,
            existingInitialization,
            expectedFence: priorPlan.expectedFence,
            revisionAuthorityVersion: priorPlan.revisionAuthorityVersion,
            requestAnchor: null,
            physicalSequence,
            previousCreateExclusion,
          },
          priorWake.dueAt,
        );

        if (
          rebuilt.kind !== "ready" ||
          !(await sameAuthorityData(rebuilt.prepared.plan, priorPlan)) ||
          !sameRef(rebuilt.prepared.initialization.ref, existingInitialization.ref)
        )
          return this.unresolved(
            "invalidation",
            "unknown",
            identity.operationId,
            identity.initialAttemptId,
          );

        const resolution = await this.readAuthorityCommitMarker(
          actual,
          prior.content,
          prior.ref,
          commandRetirements,
        );

        if (resolution.kind !== "excluded") {
          if (
            resolution.kind === "unknown" ||
            resolution.kind === "mismatch" ||
            resolution.kind === "unavailable"
          )
            return this.unresolved(
              "invalidation",
              resolution.kind === "unavailable" ? "unavailable" : "unknown",
              identity.operationId,
              identity.initialAttemptId,
            );

          break;
        }

        if (
          resolution.receipt.commitAttemptId !== physical.commitAttemptId ||
          resolution.receipt.transitionId !== physical.transitionId ||
          resolution.receipt.resultingFence > scopeFence ||
          !Number.isSafeInteger(physicalSequence + 1)
        )
          return this.unresolved(
            "invalidation",
            "unknown",
            identity.operationId,
            identity.initialAttemptId,
          );

        previousCreateExclusion = resolution.receipt;
        physicalSequence += 1;
      }
    }

    const wakeSnapshot = await this.readCloudflareWakeSnapshot(actual, commandRetirements);

    if (wakeSnapshot.kind !== "ready")
      return this.unresolved(
        "invalidation",
        wakeSnapshot.settlement.kind === "unresolved" ? wakeSnapshot.settlement.reason : "unknown",
        identity.operationId,
        identity.initialAttemptId,
      );

    if (
      wakeSnapshot.scheduleBefore.fence !== scopeFence ||
      wakeSnapshot.scheduleAfter.fence !== scopeFence ||
      wakeSnapshot.scheduleBefore.row.scheduleVersion !==
        wakeSnapshot.scheduleAfter.row.scheduleVersion ||
      wakeSnapshot.scheduleBefore.row.rowVersion !== wakeSnapshot.scheduleAfter.row.rowVersion ||
      wakeSnapshot.scheduleBefore.row.earliestDueAt !== wakeSnapshot.scheduleAfter.row.earliestDueAt
    )
      return this.unresolved(
        "invalidation",
        "pending",
        identity.operationId,
        identity.initialAttemptId,
      );

    const replacement = successorReplacement ??
      existingInitialization?.content.replacement ?? {
        kind: "empty-key" as const,
        expectedCandidateVersion: null,
        expectedKeyAssociationVersion: null,
        expectedKeyEpoch: null,
        priorCandidate: null,
      };

    if (replacement.kind === "selected-reservation")
      return this.unresolved(
        "invalidation",
        "pending",
        identity.operationId,
        identity.initialAttemptId,
      );

    const selection = {
      basis,
      replacement,
      priorInitializationClosure:
        existingInitialization?.content.priorInitializationClosure ?? null,
      existingInitialization,
      expectedFence: scopeFence,
      revisionAuthorityVersion: revision.authorityVersion,
      requestAnchor: null,
      physicalSequence,
      previousCreateExclusion,
    };
    const dueAt = clockObservation().observedAt;
    const candidateBuild = await prepareCloudflareInvalidationCandidate(proposed, selection, dueAt);

    if (candidateBuild.kind !== "ready")
      return this.unresolved(
        "invalidation",
        "unknown",
        identity.operationId,
        identity.initialAttemptId,
      );

    const storedPlan = await this.readStoredAuthorityCommitPlan(
      actual,
      candidateBuild.prepared.plan.commitAttemptId,
      commandRetirements,
    );
    const markerRead = await this.readAuthorityRows(
      actual,
      {
        kind: "commit-attempt",
        scopeKey,
        commitAttemptId: candidateBuild.prepared.plan.commitAttemptId,
      },
      commandRetirements,
    );

    if (!markerRead || storedPlan.kind === "unavailable")
      return this.unresolved(
        "invalidation",
        "unavailable",
        identity.operationId,
        identity.initialAttemptId,
      );

    if (storedPlan.kind === "complete") {
      const persisted = storedPlan.content;

      if (
        !existingInitialization ||
        persisted.kind !== "transition" ||
        persisted.plan.kind !== "create-admission-candidate" ||
        persisted.doAlarmEffect === null ||
        persisted.plan.initialAlarmWake === null ||
        persisted.doAlarmEffect.add.length !== 1 ||
        persisted.doAlarmEffect.remove.length !== 0 ||
        !sameWakeMembership(persisted.doAlarmEffect.add[0]!, persisted.plan.initialAlarmWake)
      )
        return this.unresolved(
          "invalidation",
          "unknown",
          identity.operationId,
          identity.initialAttemptId,
        );

      const saved = persisted.plan;
      const savedWake = saved.initialAlarmWake;

      if (savedWake === null)
        return this.unresolved(
          "invalidation",
          "unknown",
          identity.operationId,
          identity.initialAttemptId,
        );

      const replacement =
        saved.replacement.kind === "expired-initialization"
          ? saved.replacement.base
          : saved.replacement;

      if (replacement.kind === "selected-reservation")
        return this.unresolved(
          "invalidation",
          "pending",
          identity.operationId,
          identity.initialAttemptId,
        );

      const recovered = await prepareCloudflareInvalidationCandidate(
        proposed,
        {
          ...selection,
          replacement,
          expectedFence: saved.expectedFence,
          revisionAuthorityVersion: saved.revisionAuthorityVersion,
        },
        savedWake.dueAt,
      );

      if (
        recovered.kind !== "ready" ||
        !(await sameAuthorityData(recovered.prepared.plan, saved)) ||
        !sameRef(recovered.prepared.initialization.ref, existingInitialization.ref)
      )
        return this.unresolved(
          "invalidation",
          "unknown",
          identity.operationId,
          identity.initialAttemptId,
        );

      if (!cloudflareRevisionPolicyNewWorkReady)
        return this.unresolved(
          "invalidation",
          "pending",
          identity.operationId,
          identity.initialAttemptId,
        );

      const envelope = recovered.prepared.envelope;
      const payload = await this.persistExactPayload(
        actual,
        "admission-candidate",
        envelope.ref,
        envelope.content,
        envelope.bytes,
        null,
        commandRetirements,
      );

      if (payload !== "ready")
        return this.unresolved(
          "invalidation",
          payload === "unavailable" ? "unavailable" : "pending",
          identity.operationId,
          identity.initialAttemptId,
        );

      const resumed = await this.executeAuthorityTransition(
        actual,
        saved,
        { kind: "none" },
        null,
        null,
        commandRetirements,
        undefined,
        persisted.doAlarmEffect,
      );

      if (resumed.kind !== "applied")
        return this.unresolved(
          "invalidation",
          resumed.kind === "unavailable"
            ? "unavailable"
            : resumed.kind === "unknown" || resumed.kind === "mismatch"
              ? "unknown"
              : "pending",
          identity.operationId,
          identity.initialAttemptId,
        );

      if (
        !("mutationKind" in resumed.receipt) ||
        resumed.receipt.mutationKind !== "create-candidate" ||
        resumed.receipt.candidateId !== identity.candidateId ||
        resumed.receipt.transitionId !== saved.transitionId ||
        resumed.receipt.commitAttemptId !== saved.commitAttemptId ||
        resumed.receipt.candidateRowVersion !== 1 ||
        resumed.receipt.candidateState !== "prepared"
      )
        return this.unresolved(
          "invalidation",
          "unknown",
          identity.operationId,
          identity.initialAttemptId,
        );

      const rows = await this.readAuthorityRows(
        actual,
        { kind: "candidate-by-key", scopeKey, key: proposed.key },
        commandRetirements,
      );

      if (!rows)
        return this.unresolved(
          "invalidation",
          "unavailable",
          identity.operationId,
          identity.initialAttemptId,
        );

      const candidate = findCandidateInHistory(
        rows.rows,
        proposed.key,
        identity.candidateId,
        identity.candidateSequence,
      );

      if (
        !candidate ||
        rows.fence !== resumed.receipt.resultingFence ||
        candidate.fence !== resumed.receipt.resultingFence ||
        candidate.rowVersion !== resumed.receipt.candidateRowVersion ||
        candidate.state !== resumed.receipt.candidateState ||
        candidate.key.scopeKey !== proposed.key.scopeKey ||
        candidate.key.revision !== proposed.key.revision ||
        candidate.key.keyDigest !== proposed.key.keyDigest ||
        !sameRef(candidate.key.keyBytes, proposed.key.keyBytes) ||
        candidate.operationId !== identity.operationId ||
        candidate.initialAttemptId !== identity.initialAttemptId ||
        candidate.candidateCreateCommitAttemptId !== saved.commitAttemptId ||
        !sameRef(candidate.initialization, existingInitialization.ref) ||
        !sameRef(candidate.envelope, envelope.ref) ||
        !sameRef(candidate.canonicalIntent, proposed.intent.ref) ||
        !sameRef(candidate.selectorManifest, proposed.manifest.ref)
      )
        return this.unresolved(
          "invalidation",
          "unknown",
          identity.operationId,
          identity.initialAttemptId,
        );

      return this.invalidationCandidateObserved(candidate);
    }

    if (storedPlan.kind !== "absent" || markerRead.rows.length !== 0)
      return this.unresolved(
        "invalidation",
        storedPlan.kind === "mismatch" ? "unknown" : "pending",
        identity.operationId,
        identity.initialAttemptId,
      );

    if (!cloudflareRevisionPolicyNewWorkReady)
      return this.unresolved(
        "invalidation",
        "pending",
        identity.operationId,
        identity.initialAttemptId,
      );

    if (!(await verifyInvalidationPolicy(true)))
      return this.unresolved(
        "invalidation",
        "unavailable",
        identity.operationId,
        identity.initialAttemptId,
      );

    for (const selector of proposed.selectors) {
      const persisted = await this.persistExactPayload(
        actual,
        "selector-entry",
        selector.ref,
        selector.content,
        selector.bytes,
        null,
        commandRetirements,
      );

      if (persisted !== "ready")
        return this.unresolved(
          "invalidation",
          persisted === "unavailable" ? "unavailable" : "pending",
          identity.operationId,
          identity.initialAttemptId,
        );
    }

    for (const payload of [proposed.keyPayload, proposed.manifest, proposed.intent]) {
      const persisted = await this.persistExactPayload(
        actual,
        payload.ref.kind,
        payload.ref,
        payload.content,
        payload.bytes,
        null,
        commandRetirements,
      );

      if (persisted !== "ready")
        return this.unresolved(
          "invalidation",
          persisted === "unavailable" ? "unavailable" : "pending",
          identity.operationId,
          identity.initialAttemptId,
        );
    }

    const initialization = candidateBuild.prepared.initialization;

    if (!existingInitialization) {
      const initializationGate = this.authority.checkPayloadWriteAtCallsite(
        actual,
        scopeKey,
        "candidate-initialization",
        initialization.ref.digest,
        null,
        null,
        clockObservation(),
      );

      if (initializationGate.kind !== "allowed")
        return this.unresolved(
          "invalidation",
          "pending",
          identity.operationId,
          identity.initialAttemptId,
        );

      const initializationWrite = this.authority.writePayload(actual, {
        kind: "candidate-initialization",
        scopeKey,
        objectKey: initialization.ref.objectKey,
        content: initialization.content,
        expectedDigest: initialization.ref.digest,
        createOnly: true,
        handoff: initializationGate.handoff,
      });

      commandRetirements.push(initializationWrite.retired);
      let initializationWriteResult: Awaited<typeof initializationWrite.result>["result"];

      try {
        const response = await initializationWrite.result;

        initializationWriteResult = response.result;
        await initializationWrite.retired;
      } catch {
        return this.unresolved(
          "invalidation",
          "unknown",
          identity.operationId,
          identity.initialAttemptId,
        );
      }

      if (initializationWriteResult.kind === "initialization-write-unknown")
        return this.unresolved(
          "invalidation",
          "unknown",
          identity.operationId,
          identity.initialAttemptId,
        );

      if (initializationWriteResult.kind === "unavailable")
        return this.unresolved(
          "invalidation",
          "unavailable",
          identity.operationId,
          identity.initialAttemptId,
        );

      if (initializationWriteResult.kind === "initialization-conflict") {
        const winner = await this.inspectCandidateInitialization(actual, basis, commandRetirements);

        if (winner.kind === "unavailable")
          return this.unresolved(
            "invalidation",
            "unavailable",
            identity.operationId,
            identity.initialAttemptId,
          );

        if (
          winner.kind !== "complete" ||
          !(await this.candidateInitializationMatches(basis, winner.ref, winner.content))
        )
          return this.unresolved(
            "invalidation",
            "unknown",
            identity.operationId,
            identity.initialAttemptId,
          );

        const stored = await this.readStoredInvalidationReplay(
          actual,
          winner.content,
          commandRetirements,
        );

        if (stored.kind !== "ready")
          return this.unresolved(
            "invalidation",
            stored.kind === "unavailable" ? "unavailable" : "unknown",
            identity.operationId,
            identity.initialAttemptId,
          );

        const comparison = await compareInvalidationReplay({
          submittedKey: trigger.submittedKey,
          proposed,
          storedKey: stored.replay.storedKey,
          storedIntent: stored.replay.storedIntent,
          storedManifest: stored.replay.storedManifest,
          storedSelectors: stored.replay.storedSelectors,
        });

        if (comparison.kind === "conflict") return this.invalidationConflict();

        if (comparison.kind === "equivalent" && allowInitializationRetry)
          return this.runCloudflareInvalidationSubmission(
            context,
            frame,
            trigger,
            commandRetirements,
            false,
          );

        return this.unresolved(
          "invalidation",
          comparison.kind === "equivalent" ? "pending" : "unknown",
          identity.operationId,
          identity.initialAttemptId,
        );
      }

      if (
        initializationWriteResult.kind !== "candidate-initialization" ||
        !sameRef(initializationWriteResult.ref, initialization.ref)
      )
        return this.unresolved(
          "invalidation",
          "unknown",
          identity.operationId,
          identity.initialAttemptId,
        );
    }

    const initializerAfterWrite = await this.inspectCandidateInitialization(
      actual,
      basis,
      commandRetirements,
    );

    if (initializerAfterWrite.kind === "unavailable")
      return this.unresolved(
        "invalidation",
        "unavailable",
        identity.operationId,
        identity.initialAttemptId,
      );

    if (
      initializerAfterWrite.kind !== "complete" ||
      !sameRef(initializerAfterWrite.ref, initialization.ref) ||
      !(await this.candidateInitializationMatches(
        basis,
        initializerAfterWrite.ref,
        initializerAfterWrite.content,
      )) ||
      !(await sameAuthorityData(initializerAfterWrite.content, initialization.content))
    )
      return this.unresolved(
        "invalidation",
        "unknown",
        identity.operationId,
        identity.initialAttemptId,
      );

    const envelope = candidateBuild.prepared.envelope;
    const persistedEnvelope = await this.persistExactPayload(
      actual,
      "admission-candidate",
      envelope.ref,
      envelope.content,
      envelope.bytes,
      null,
      commandRetirements,
    );

    if (persistedEnvelope !== "ready")
      return this.unresolved(
        "invalidation",
        persistedEnvelope === "unavailable" ? "unavailable" : "pending",
        identity.operationId,
        identity.initialAttemptId,
      );

    const wakeEffect = await staticAuthorityPolicy.buildCloudflareCandidateWakeEffect({
      scopeKey,
      expectedFence: candidateBuild.prepared.plan.expectedFence,
      scheduleBefore: wakeSnapshot.scheduleBefore,
      pages: wakeSnapshot.pages,
      scheduleAfter: wakeSnapshot.scheduleAfter,
      prepared: candidateBuild.prepared,
    });

    if (wakeEffect.kind !== "ready")
      return this.unresolved(
        "invalidation",
        "pending",
        identity.operationId,
        identity.initialAttemptId,
      );

    const committed = await this.executeAuthorityTransition(
      actual,
      candidateBuild.prepared.plan,
      { kind: "none" },
      null,
      null,
      commandRetirements,
      undefined,
      wakeEffect.effect,
    );

    if (committed.kind !== "applied")
      return this.unresolved(
        "invalidation",
        committed.kind === "unavailable"
          ? "unavailable"
          : committed.kind === "pending" || committed.kind === "expired"
            ? "pending"
            : "unknown",
        identity.operationId,
        identity.initialAttemptId,
      );

    if (
      committed.plan.kind !== "transition" ||
      committed.plan.plan.kind !== "create-admission-candidate" ||
      !(await sameAuthorityData(committed.plan.plan, candidateBuild.prepared.plan)) ||
      committed.plan.doAlarmEffect === null ||
      (await staticAuthorityPayloadCodec.digestValue(committed.plan.doAlarmEffect)) !==
        (await staticAuthorityPayloadCodec.digestValue(wakeEffect.effect))
    )
      return this.unresolved(
        "invalidation",
        "unknown",
        identity.operationId,
        identity.initialAttemptId,
      );

    const preparedWake = candidateBuild.prepared.plan.initialAlarmWake;

    if (preparedWake === null)
      return this.unresolved(
        "invalidation",
        "unknown",
        identity.operationId,
        identity.initialAttemptId,
      );

    const mutationReceipt =
      "candidateId" in committed.receipt ? committed.receipt : committed.receipt.candidateMutation;

    if (
      !mutationReceipt ||
      mutationReceipt.mutationKind !== "create-candidate" ||
      mutationReceipt.commitAttemptId !== candidateBuild.prepared.plan.commitAttemptId ||
      mutationReceipt.transitionId !== candidateBuild.prepared.plan.transitionId ||
      mutationReceipt.candidateId !== identity.candidateId ||
      mutationReceipt.candidateRowVersion !== 1 ||
      mutationReceipt.candidateState !== "prepared"
    )
      return this.unresolved(
        "invalidation",
        "unknown",
        identity.operationId,
        identity.initialAttemptId,
      );

    const createdRead = await this.readAuthorityRows(
      actual,
      {
        kind: "candidate-by-key",
        scopeKey,
        key: proposed.key,
      },
      commandRetirements,
    );
    const scheduleAfter = await this.readCloudflareWakeSchedule(actual, commandRetirements);

    if (!createdRead || !scheduleAfter)
      return this.unresolved(
        "invalidation",
        "unavailable",
        identity.operationId,
        identity.initialAttemptId,
      );

    const createdCandidate = findCandidateInHistory(
      createdRead.rows,
      proposed.key,
      identity.candidateId,
      identity.candidateSequence,
    );

    if (!createdCandidate)
      return this.unresolved(
        "invalidation",
        "unknown",
        identity.operationId,
        identity.initialAttemptId,
      );

    const created = createdCandidate;
    const createdWake = created.initialAlarmWake;

    if (createdWake === null)
      return this.unresolved(
        "invalidation",
        "unknown",
        identity.operationId,
        identity.initialAttemptId,
      );

    if (
      createdRead.fence !== mutationReceipt.resultingFence ||
      created.state !== "prepared" ||
      created.rowVersion !== mutationReceipt.candidateRowVersion ||
      created.fence !== mutationReceipt.resultingFence ||
      created.candidateId !== identity.candidateId ||
      created.operationId !== identity.operationId ||
      created.initialAttemptId !== identity.initialAttemptId ||
      created.candidateSequence !== identity.candidateSequence ||
      !sameRef(created.initialization, initializerAfterWrite.ref) ||
      !sameRef(created.envelope, candidateBuild.prepared.envelope.ref) ||
      !sameRef(created.canonicalIntent, proposed.intent.ref) ||
      !sameRef(created.selectorManifest, proposed.manifest.ref) ||
      !sameWakeMembership(createdWake, preparedWake) ||
      scheduleAfter.row.earliestDueAt !== wakeEffect.effect.nextAlarmAt ||
      scheduleAfter.row.scheduleVersion <= wakeSnapshot.scheduleBefore.row.scheduleVersion ||
      scheduleAfter.fence !== mutationReceipt.resultingFence
    )
      return this.unresolved(
        "invalidation",
        "pending",
        identity.operationId,
        identity.initialAttemptId,
      );

    return this.invalidationCandidateObserved(created);
  }

  private async inspectCandidateInitialization(
    context: ActualContext,
    basis: CandidateIdentityBasis,
    commandRetirements: Promise<void>[],
  ): Promise<
    | {
        readonly kind: "complete";
        readonly ref: RuntimeApi.SealedPayloadRef<"candidate-initialization">;
        readonly content: RuntimeApi.PayloadContentMap["candidate-initialization"];
      }
    | { readonly kind: "absent" | "mismatch" | "unavailable" }
  > {
    const invocation = this.authority.readPayload(context, {
      phase: "inspect-candidate-initialization",
      scopeKey: this.authority.scopeKey,
      basis,
    });

    commandRetirements.push(invocation.retired);

    try {
      const response = await invocation.result;

      await invocation.retired;
      const result = response.result;

      if (isCandidateInitializationInspection(result)) return result;

      if (
        isObject(result) &&
        !("phase" in result) &&
        (result.kind === "absent" || result.kind === "mismatch" || result.kind === "unavailable")
      )
        return { kind: result.kind };

      if (
        isObject(result) &&
        "phase" in result &&
        (result.kind === "absent" || result.kind === "mismatch" || result.kind === "unavailable")
      )
        return {
          kind:
            result.kind === "absent"
              ? "absent"
              : result.kind === "mismatch"
                ? "mismatch"
                : "unavailable",
        };

      return { kind: "unavailable" };
    } catch {
      return { kind: "unavailable" };
    }
  }

  private async candidateInitializationMatches(
    basis: CandidateIdentityBasis,
    ref: RuntimeApi.SealedPayloadRef<"candidate-initialization">,
    content: RuntimeApi.PayloadContentMap["candidate-initialization"],
  ): Promise<boolean> {
    let encoded: Awaited<
      ReturnType<typeof staticAuthorityPayloadCodec.encode<"candidate-initialization">>
    >;

    try {
      encoded = await staticAuthorityPayloadCodec.encode("candidate-initialization", content);
    } catch {
      return false;
    }

    return (
      ref.objectKey === staticAuthorityPolicy.deriveCandidateInitializationKey(basis) &&
      ref.digest === encoded.digest &&
      ref.byteLength === encoded.bytes.byteLength &&
      content.request.kind === "invalidation" &&
      content.request.anchor === null &&
      Number.isSafeInteger(content.expectedFence) &&
      content.expectedFence >= 1 &&
      Number.isSafeInteger(content.revisionAuthorityVersion) &&
      content.revisionAuthorityVersion >= 1 &&
      (await sameAuthorityData(content.basis, basis)) &&
      (await sameAuthorityData(
        content.identity,
        staticAuthorityPolicy.deriveCandidateIdentity(basis),
      ))
    );
  }

  private async readStoredInvalidationReplay(
    context: ActualContext,
    initialization: RuntimeApi.PayloadContentMap["candidate-initialization"],
    commandRetirements: Promise<void>[],
  ): Promise<
    | { readonly kind: "ready"; readonly replay: StoredInvalidationReplay }
    | { readonly kind: "unknown" | "unavailable" }
  > {
    const { basis } = initialization;
    const keyRead = await this.readPayload(context, basis.key.keyBytes, commandRetirements);
    const intentRead = await this.readPayload(
      context,
      initialization.canonicalIntent,
      commandRetirements,
    );
    const manifestRead = await this.readPayload(
      context,
      initialization.selectorManifest,
      commandRetirements,
    );

    if (!keyRead || !intentRead || !manifestRead) return { kind: "unavailable" };

    if (
      keyRead.kind !== "idempotency-key" ||
      intentRead.kind !== "canonical-intent" ||
      manifestRead.kind !== "selector-manifest" ||
      intentRead.content.operationKind !== "invalidate" ||
      intentRead.content.invalidationBudgets === null ||
      intentRead.content.publicationRevision !== basis.publicationRevision ||
      !sameRef(intentRead.content.idempotencyKey, basis.key.keyBytes) ||
      !sameRef(intentRead.content.selectorManifest, initialization.selectorManifest) ||
      !sameRef(manifestRead.ref, initialization.selectorManifest)
    )
      return { kind: "unknown" };

    const storedSelectors: PreparedPayload<"selector-entry">[] = [];

    for (const ref of manifestRead.content.entries) {
      if (ref.kind !== "selector-entry") return { kind: "unknown" };
      const selectorRead = await this.readPayload(context, ref, commandRetirements);

      if (!selectorRead) return { kind: "unavailable" };

      if (selectorRead.kind !== "selector-entry" || !sameRef(selectorRead.ref, ref))
        return { kind: "unknown" };

      const encoded = await staticAuthorityPayloadCodec.encode(
        "selector-entry",
        selectorRead.content,
      );

      if (encoded.digest !== ref.digest || encoded.bytes.byteLength !== ref.byteLength)
        return { kind: "unknown" };

      storedSelectors.push({ ref, content: selectorRead.content, bytes: encoded.bytes });
    }

    const keyBytes = await staticAuthorityPayloadCodec.encode("idempotency-key", keyRead.content);
    const intentBytes = await staticAuthorityPayloadCodec.encode(
      "canonical-intent",
      intentRead.content,
    );
    const manifestBytes = await staticAuthorityPayloadCodec.encode(
      "selector-manifest",
      manifestRead.content,
    );

    if (
      keyBytes.digest !== keyRead.ref.digest ||
      keyBytes.bytes.byteLength !== keyRead.ref.byteLength ||
      intentBytes.digest !== intentRead.ref.digest ||
      intentBytes.bytes.byteLength !== intentRead.ref.byteLength ||
      manifestBytes.digest !== manifestRead.ref.digest ||
      manifestBytes.bytes.byteLength !== manifestRead.ref.byteLength
    )
      return { kind: "unknown" };

    return {
      kind: "ready",
      replay: {
        storedKey: { ref: keyRead.ref, content: keyRead.content, bytes: keyBytes.bytes },
        storedIntent: {
          ref: intentRead.ref,
          content: intentRead.content,
          bytes: intentBytes.bytes,
        },
        storedManifest: {
          ref: manifestRead.ref,
          content: manifestRead.content,
          bytes: manifestBytes.bytes,
        },
        storedSelectors,
      },
    };
  }

  private invalidationCandidateObserved(
    candidate: RuntimeApi.AdmissionCandidateRow,
  ): AuthorityJobSettlement {
    const result: Extract<ProviderJobResult, { readonly kind: "invalidation-candidate" }> = {
      kind: "invalidation-candidate",
      candidateId: candidate.candidateId,
      operationId: candidate.operationId,
      attemptId: candidate.initialAttemptId,
      state: candidate.state,
    };

    return {
      kind: "candidate-observed",
      candidateId: candidate.candidateId,
      operationId: candidate.operationId,
      attemptId: candidate.initialAttemptId,
      state: candidate.state,
      result,
    };
  }

  private invalidationConflict(): AuthorityJobSettlement {
    return {
      kind: "candidate-conflict",
      result: { kind: "invalidation-conflict" },
    };
  }

  private async admitCloudflareInvalidationCandidate(
    context: ActualContext,
    payload: CandidateJobPayload,
    membership: RuntimeApi.WakeMembership,
    handoff: RuntimeApi.ProviderHandoffProof,
    proof: NonNullable<ReturnType<typeof staticAuthorityPolicy.readProviderHandoffProof>>,
    commandRetirements: Promise<void>[],
  ): Promise<
    | { readonly kind: "accepted"; readonly operation: RuntimeApi.OperationRow }
    | { readonly kind: "pending" | "unknown" | "unavailable" }
  > {
    if (
      this.configuration.resources.provider !== "cloudflare" ||
      payload.initialization.content.request.kind !== "invalidation" ||
      payload.regenerationRequestAnchor !== null ||
      proof.execution !== context ||
      proof.scopeKey !== this.authority.scopeKey ||
      proof.provider !== "cloudflare" ||
      proof.source !== "persisted-wake" ||
      proof.candidateId !== payload.target.content.candidateId ||
      proof.candidateSequence !== payload.target.content.candidateSequence ||
      !proof.candidateEnvelope ||
      !sameRef(proof.candidateEnvelope, payload.target.ref) ||
      !sameRef(membership.envelope, payload.target.ref) ||
      membership.operationId !== payload.target.content.operationId ||
      membership.attemptId !== payload.target.content.initialAttemptId ||
      membership.sequence !== payload.target.content.candidateSequence
    )
      return { kind: "unknown" };

    const carrier = payload.target.content;
    const existingOperation = await this.readOperationState(
      context,
      carrier.operationId,
      commandRetirements,
    );

    if (existingOperation.kind === "operation") {
      if (
        existingOperation.operation.operationKind !== "invalidate" ||
        existingOperation.operation.initialAttemptId !== carrier.initialAttemptId ||
        existingOperation.operation.scopeKey !== this.authority.scopeKey ||
        existingOperation.operation.key.scopeKey !== carrier.key.scopeKey ||
        existingOperation.operation.key.revision !== carrier.key.revision ||
        existingOperation.operation.key.keyDigest !== carrier.key.keyDigest ||
        !sameRef(existingOperation.operation.key.keyBytes, carrier.key.keyBytes) ||
        !sameRef(existingOperation.operation.canonicalIntent, carrier.canonicalIntent) ||
        !sameRef(existingOperation.operation.selectorManifest, carrier.selectorManifest)
      )
        return { kind: "unknown" };

      if (
        (existingOperation.operation.requiredPurge === "required") !==
        (existingOperation.operation.invalidationPurgePlan !== null)
      )
        return { kind: "unknown" };

      return { kind: "accepted", operation: existingOperation.operation };
    }

    if (existingOperation.kind !== "absent") return { kind: existingOperation.kind };

    const candidateRead = await this.readAuthorityRows(
      context,
      {
        kind: "candidate-by-key",
        scopeKey: this.authority.scopeKey,
        key: carrier.key,
      },
      commandRetirements,
    );

    if (!candidateRead) return { kind: "unavailable" };
    const selectedCandidate = findCandidateInHistory(
      candidateRead.rows,
      carrier.key,
      carrier.candidateId,
      carrier.candidateSequence,
    );

    if (!selectedCandidate) return { kind: selectedCandidate === null ? "pending" : "unknown" };
    let candidate = selectedCandidate;
    const initialization = payload.initialization.content;

    if (
      candidate.candidateId !== carrier.candidateId ||
      candidate.candidateSequence !== carrier.candidateSequence ||
      candidate.operationId !== carrier.operationId ||
      candidate.initialAttemptId !== carrier.initialAttemptId ||
      !sameRef(candidate.initialization, carrier.initialization) ||
      !sameRef(candidate.initialization, payload.initialization.ref) ||
      !sameRef(candidate.canonicalIntent, initialization.canonicalIntent) ||
      !sameRef(candidate.selectorManifest, initialization.selectorManifest) ||
      !sameRef(candidate.envelope, payload.target.ref) ||
      candidate.regenerationRequestAnchor !== null ||
      candidate.expiry !== null ||
      candidate.fence > candidateRead.fence ||
      candidate.key.scopeKey !== this.authority.scopeKey ||
      candidate.key.revision !== this.configuration.publicationRevision ||
      initialization.identity.candidateId !== carrier.candidateId ||
      initialization.identity.operationId !== carrier.operationId ||
      initialization.identity.initialAttemptId !== carrier.initialAttemptId ||
      initialization.identity.candidateSequence !== carrier.candidateSequence ||
      initialization.basis.scopeKey !== this.authority.scopeKey ||
      initialization.basis.publicationRevision !== carrier.key.revision ||
      initialization.basis.key.scopeKey !== carrier.key.scopeKey ||
      initialization.basis.key.revision !== carrier.key.revision ||
      initialization.basis.key.keyDigest !== carrier.key.keyDigest ||
      !sameRef(initialization.basis.key.keyBytes, carrier.key.keyBytes)
    )
      return { kind: "unknown" };

    if (
      (candidate.state !== "carrier-confirmed" && candidate.state !== "admission-plan-ready") ||
      !candidate.initialAlarmWake ||
      !sameWakeMembership(candidate.initialAlarmWake, membership) ||
      !candidate.handoffEvidence ||
      candidate.handoffEvidence.provider !== "cloudflare" ||
      candidate.handoffEvidence.envelopeId !== proof.envelopeId ||
      candidate.handoffEvidence.operationId !== candidate.operationId ||
      candidate.handoffEvidence.attemptId !== candidate.initialAttemptId
    )
      return { kind: "pending" };

    const recordedEvidence = candidate.handoffEvidence;

    const intentRead = await this.readPayload(
      context,
      candidate.canonicalIntent,
      commandRetirements,
    );
    const manifestRead = await this.readPayload(
      context,
      candidate.selectorManifest,
      commandRetirements,
    );

    if (!intentRead || !manifestRead) return { kind: "unavailable" };

    if (
      intentRead.kind !== "canonical-intent" ||
      intentRead.content.operationKind !== "invalidate" ||
      intentRead.content.invalidationBudgets === null ||
      intentRead.content.publicationRevision !== candidate.key.revision ||
      !sameRef(intentRead.content.idempotencyKey, candidate.key.keyBytes) ||
      !sameRef(intentRead.content.selectorManifest, candidate.selectorManifest) ||
      !sameRef(candidate.canonicalIntent, payload.initialization.content.canonicalIntent) ||
      !sameRef(candidate.selectorManifest, payload.initialization.content.selectorManifest) ||
      manifestRead.kind !== "selector-manifest"
    )
      return { kind: "unknown" };

    const currentRevision = await this.authority.currentPublicationRevision(context);

    if (currentRevision.kind === "unavailable") return { kind: "unavailable" };

    if (
      currentRevision.kind !== "active" ||
      candidate.key.revision !== this.configuration.publicationRevision
    )
      return { kind: "pending" };

    const revisionRead = await this.readAuthorityRows(
      context,
      {
        kind: "publication-revision",
        scopeKey: this.authority.scopeKey,
      },
      commandRetirements,
    );

    if (!revisionRead) return { kind: "unavailable" };
    const revisionRows = revisionRead.rows.filter((row): row is RuntimeApi.PublicationRevisionRow =>
      isPublicationRevisionRow(row),
    );
    const revision = revisionRows[0];

    if (
      revisionRows.length !== 1 ||
      revisionRead.rows.length !== 1 ||
      !revision ||
      revision.scopeKey !== this.authority.scopeKey ||
      revision.currentRevision !== candidate.key.revision
    )
      return { kind: "pending" };

    const keyRead = await this.readAuthorityRows(
      context,
      {
        kind: "key",
        key: candidate.key,
      },
      commandRetirements,
    );

    if (!keyRead) return { kind: "unavailable" };
    const initializationReplacement = initialization.replacement;
    const initialExpiry =
      initializationReplacement.kind === "full-expiry"
        ? initializationReplacement.fullExpiry
        : null;
    let replacementKey: RuntimeApi.KeyAssociationRow | null = null;

    if (initialExpiry === null) {
      if (keyRead.rows.length !== 0) return { kind: "pending" };
    } else {
      const row = keyRead.rows[0];

      if (
        keyRead.rows.length !== 1 ||
        !row ||
        !("keyEpoch" in row) ||
        !("lookupUntil" in row) ||
        row.lookupUntil === null ||
        (!("kind" in row) && row.operationId !== initialExpiry.previousOperationId) ||
        !(await sameAuthorityData(row.key, initialExpiry.key)) ||
        !sameInstant(row.lookupUntil, initialExpiry.authoritativeLookupUntil)
      )
        return { kind: "unknown" };

      if ("kind" in row && row.kind === "selected-join") return { kind: "pending" };

      if (
        candidate.state === "carrier-confirmed" &&
        (row.keyEpoch !== initialExpiry.expectedKeyEpoch ||
          row.rowVersion !== initialExpiry.expectedKeyRowVersion)
      )
        return { kind: "pending" };

      replacementKey = row;
    }

    const fenceBeforePreparation = await this.readAuthorityRows(
      context,
      { kind: "scope-fence", scopeKey: this.authority.scopeKey },
      commandRetirements,
    );

    if (!fenceBeforePreparation) return { kind: "unavailable" };
    const fenceBeforePreparationRow = fenceBeforePreparation.rows[0];

    if (
      fenceBeforePreparation.rows.length !== 1 ||
      !fenceBeforePreparationRow ||
      !isScopeFenceRow(fenceBeforePreparationRow)
    )
      return { kind: "unknown" };

    if (
      fenceBeforePreparationRow.scopeKey !== this.authority.scopeKey ||
      fenceBeforePreparationRow.fence !== fenceBeforePreparation.fence ||
      candidate.fence > fenceBeforePreparation.fence ||
      revisionRead.fence !== fenceBeforePreparation.fence ||
      keyRead.fence !== fenceBeforePreparation.fence
    )
      return { kind: "pending" };

    let preparationRef = candidate.admissionPlan;
    let preparationContent: PayloadContent<"admission-plan">;

    if (candidate.state === "carrier-confirmed" && preparationRef === null) {
      const mutationIdentity = staticAuthorityPolicy.deriveCandidateMutationIdentity({
        scopeKey: candidate.key.scopeKey,
        publicationRevision: candidate.key.revision,
        candidateId: candidate.candidateId,
        expectedCandidateVersion: candidate.rowVersion,
        mutationSequence: candidate.lastMutation.mutationSequence + 1,
      });
      const built = await staticAuthorityPolicy.prepareAdmissionPreparation(
        this.authority.scopeKey,
        {
          candidate,
          mutationIdentity,
          expectedCarrier: recordedEvidence,
          currentScopeFence: fenceBeforePreparationRow.fence,
          revisionAuthorityVersion: revision.rowVersion,
          expectedKeyEpoch: replacementKey?.keyEpoch ?? null,
          expectedKeyRowVersion: replacementKey?.rowVersion ?? null,
          requestAnchor: null,
          replacementOf: replacementKey?.operationId ?? null,
          replacementLookupUntil: replacementKey?.lookupUntil ?? null,
          atomicWake: null,
        },
      );

      if (built.kind !== "ready") return { kind: "unknown" };

      const persisted = await this.persistExactPayload(
        context,
        "admission-plan",
        built.ref,
        built.content,
        built.bytes,
        null,
        commandRetirements,
      );

      if (persisted !== "ready")
        return { kind: persisted === "unavailable" ? "unavailable" : "pending" };

      const linked = await this.executeAuthorityTransition(
        context,
        built.linkPlan,
        { kind: "none" },
        null,
        null,
        commandRetirements,
      );

      if (linked.kind !== "applied")
        return {
          kind:
            linked.kind === "unavailable"
              ? "unavailable"
              : linked.kind === "pending" || linked.kind === "expired"
                ? "pending"
                : "unknown",
        };

      preparationRef = built.ref;
    }

    if (
      !preparationRef ||
      (candidate.state !== "admission-plan-ready" && candidate.state !== "carrier-confirmed")
    )
      return { kind: "pending" };

    if (candidate.state === "carrier-confirmed" && preparationRef !== null) {
      const refreshed = await this.readAuthorityRows(
        context,
        {
          kind: "candidate-by-key",
          scopeKey: this.authority.scopeKey,
          key: candidate.key,
        },
        commandRetirements,
      );

      if (!refreshed) return { kind: "unavailable" };
      const refreshedCandidate = findCandidateInHistory(
        refreshed.rows,
        carrier.key,
        carrier.candidateId,
        carrier.candidateSequence,
      );

      if (!refreshedCandidate) return { kind: "unknown" };
      candidate = refreshedCandidate;
    }

    const admissionPreparationRef = candidate.admissionPlan;

    if (
      candidate.state !== "admission-plan-ready" ||
      admissionPreparationRef === null ||
      !sameRef(admissionPreparationRef, preparationRef)
    )
      return { kind: "pending" };

    const actualPreparation = await this.readPayload(
      context,
      admissionPreparationRef,
      commandRetirements,
    );

    if (!actualPreparation || actualPreparation.kind !== "admission-plan")
      return { kind: "unavailable" };

    preparationContent = actualPreparation.content;

    const historyFence = await this.readAuthorityRows(
      context,
      {
        kind: "scope-fence",
        scopeKey: this.authority.scopeKey,
      },
      commandRetirements,
    );

    if (!historyFence) return { kind: "unavailable" };
    const historyFenceRow = historyFence.rows[0];

    if (
      historyFence.rows.length !== 1 ||
      !historyFenceRow ||
      !isScopeFenceRow(historyFenceRow) ||
      historyFenceRow.scopeKey !== this.authority.scopeKey ||
      historyFenceRow.fence !== historyFence.fence
    )
      return { kind: "unknown" };

    const history = await this.readLinkedAdmissionExpiry(
      context,
      candidate,
      initialization,
      historyFence.fence,
      commandRetirements,
    );

    if (history.kind === "unavailable") return { kind: "unavailable" };
    if (history.kind === "unknown" || history.kind === "mismatch") return { kind: "unknown" };
    if (history.kind === "pending") return { kind: "pending" };

    if (history.kind === "applied")
      return this.readAcceptedOperation(
        context,
        candidate.operationId,
        candidate.initialAttemptId,
        commandRetirements,
      );

    if (history.kind === "plan-only" || history.kind === "prepared") {
      const resumed = await this.executeAdmissionCommit(
        context,
        history.plan,
        candidate.candidateId,
        candidate.operationId,
        candidate.initialAttemptId,
        commandRetirements,
      );

      if (resumed.kind === "accepted") return resumed;
      if (resumed.kind === "pending") return { kind: "pending" };
      if (resumed.kind === "unavailable") return { kind: "unavailable" };
      return { kind: "unknown" };
    }

    if (history.kind !== "absent" && history.kind !== "excluded") return { kind: "unknown" };

    if (history.kind === "excluded" && initialExpiry !== null) {
      const priorVersion = history.plan.plan.expectedKeyRowVersion;
      const effect = history.plan.exclusion.keyExpiry;

      if (
        !replacementKey ||
        priorVersion === null ||
        !Number.isSafeInteger(priorVersion + 1) ||
        effect === null ||
        history.receipt.resultingKeyEpoch !== effect.nextKeyEpoch ||
        history.receipt.resultingFence !== effect.nextFence ||
        history.receipt.resultingFence > historyFence.fence ||
        replacementKey.keyEpoch !== effect.nextKeyEpoch ||
        replacementKey.rowVersion !== priorVersion + 1
      )
        return { kind: "pending" };
    }

    let invalidationPurgeCapture: RuntimeApi.InvalidationPurgeCapture | null = null;
    const admissionFenceRead = await this.readAuthorityRows(
      context,
      {
        kind: "scope-fence",
        scopeKey: this.authority.scopeKey,
      },
      commandRetirements,
    );
    const admissionRevisionRead = await this.readAuthorityRows(
      context,
      {
        kind: "publication-revision",
        scopeKey: this.authority.scopeKey,
      },
      commandRetirements,
    );

    if (!admissionFenceRead || !admissionRevisionRead) return { kind: "unavailable" };
    const admissionFenceRow = admissionFenceRead.rows[0];
    const admissionRevision = admissionRevisionRead.rows[0];

    if (
      admissionFenceRead.rows.length !== 1 ||
      !admissionFenceRow ||
      !isScopeFenceRow(admissionFenceRow) ||
      admissionRevisionRead.rows.length !== 1 ||
      !admissionRevision ||
      !isPublicationRevisionRow(admissionRevision) ||
      admissionFenceRow.scopeKey !== this.authority.scopeKey ||
      admissionFenceRow.fence !== admissionFenceRead.fence ||
      admissionFenceRead.fence !== historyFence.fence ||
      admissionRevisionRead.fence !== admissionFenceRead.fence ||
      admissionRevision.currentRevision !== candidate.key.revision ||
      candidate.fence > admissionFenceRead.fence
    )
      return { kind: "pending" };

    let admissionFence = admissionFenceRead.fence;
    let admissionRevisionAuthorityVersion = admissionRevision.rowVersion;

    if (intentRead.content.requiredPurge === "required") {
      const capture = await this.captureRequiredInvalidationPurge(
        context,
        candidate,
        admissionPreparationRef,
        commandRetirements,
      );

      if (capture.kind !== "ready") return { kind: capture.kind };
      if (capture.scopeFence !== historyFence.fence) return { kind: "pending" };
      invalidationPurgeCapture = capture.capture;
      candidate = capture.candidate;
      preparationContent = capture.preparationContent;
      admissionFence = capture.scopeFence;
      admissionRevisionAuthorityVersion = capture.revisionAuthorityVersion;
    }

    const admissionIdentity = staticAuthorityPolicy.deriveAdmissionAttemptIdentity({
      scopeKey: candidate.key.scopeKey,
      publicationRevision: candidate.key.revision,
      candidateId: candidate.candidateId,
      candidateSequence: candidate.candidateSequence,
      admissionAttemptSequence: candidate.admissionAttemptSequence,
    });

    if (
      admissionIdentity.admissionTransitionId !== candidate.admissionTransitionId ||
      admissionIdentity.admissionCommitAttemptId !== candidate.admissionCommitAttemptId
    )
      return { kind: "unknown" };

    const acceptedClockObservation =
      history.kind === "excluded" ? history.plan.plan.acceptedClockObservation : clockObservation();
    const acceptedAt: RuntimeApi.PolicyInstant =
      history.kind === "excluded"
        ? history.plan.plan.acceptedClockBinding.acceptedAt
        : {
            epochMs: acceptedClockObservation.observedAt,
            observationId:
              "initial-invalidation-admission/" +
              String(acceptedClockObservation.observedAt) +
              "/" +
              globalThis.crypto.randomUUID(),
          };
    const acceptedWake = await staticAuthorityPolicy.prepareInitialCloudflareWake({
      candidate,
      canonicalIntent: intentRead.content,
      lifecycleBudgets: intentRead.content.invalidationBudgets,
      acceptedAt,
      acceptedClockObservation,
    });

    if (acceptedWake.kind !== "ready") return { kind: "unknown" };

    if (
      history.kind === "excluded" &&
      (history.plan.plan.wake.provider !== "cloudflare" ||
        history.plan.plan.wake.atomicWake === null ||
        !sameWakeMembership(history.plan.plan.wake.atomicWake, acceptedWake.membership) ||
        !(await sameAuthorityData(history.plan.plan.acceptedClockBinding, acceptedWake.binding)))
    )
      return { kind: "unknown" };

    const wakeStored = await this.persistExactPayload(
      context,
      "wake-envelope",
      acceptedWake.envelopeRef,
      acceptedWake.envelope,
      acceptedWake.bytes,
      acceptedWake.binding.fixedDeadline,
      commandRetirements,
    );

    if (wakeStored !== "ready")
      return { kind: wakeStored === "unavailable" ? "unavailable" : "pending" };

    const wakeSnapshot = await this.readCloudflareWakeSnapshot(context, commandRetirements);

    if (wakeSnapshot.kind !== "ready") return { kind: "unavailable" };
    const wakeEffect = await staticAuthorityPolicy.buildCloudflareAdmissionWakeEffect({
      scopeKey: this.authority.scopeKey,
      expectedFence: admissionFence,
      scheduleBefore: wakeSnapshot.scheduleBefore,
      pages: wakeSnapshot.pages,
      scheduleAfter: wakeSnapshot.scheduleAfter,
      context,
      handoff,
      candidate,
      membership,
      acceptedWake,
    });

    if (wakeEffect.kind !== "ready") return { kind: "pending" };

    let replacementCondition: Extract<
      RuntimeApi.AuthorityCommitPlan,
      { readonly kind: "admission" }
    >["plan"]["replacement"] = null;

    if (initialExpiry !== null) {
      if (!replacementKey) return { kind: "unknown" };
      const observedAt = clockObservation().observedAt;
      const proof = await this.authority.inspectFullExpiry(context, candidate.key, {
        epochMs: observedAt,
        observationId: "full-expiry-admission/" + globalThis.crypto.randomUUID(),
      });
      const facts = proof ? staticAuthorityPolicy.readFullExpiryProof(context, proof) : undefined;
      const condition = proof
        ? staticAuthorityPolicy.conditionFromFullExpiryProof(context, proof, admissionFence)
        : null;

      if (
        !facts ||
        !condition ||
        facts.previousOperationId !== replacementKey.operationId ||
        facts.keyEpoch !== replacementKey.keyEpoch ||
        facts.keyRowVersion !== replacementKey.rowVersion ||
        replacementKey.lookupUntil === null ||
        !sameInstant(facts.lookupUntil, replacementKey.lookupUntil) ||
        !sameInstant(facts.lookupUntil, initialExpiry.authoritativeLookupUntil) ||
        !(await sameAuthorityData(facts.key, initialExpiry.key))
      )
        return { kind: "pending" };

      replacementCondition = condition;
    }

    const preparedInitial = await staticAuthorityPolicy.prepareInitialAdmissionPlan({
      candidate,
      canonicalIntent: intentRead.content,
      canonicalIntentRef: candidate.canonicalIntent,
      selectorManifest: candidate.selectorManifest,
      preparation: admissionPreparationRef,
      preparationContent,
      anchor: null,
      anchorRef: null,
      lifecycleBudgets: intentRead.content.invalidationBudgets,
      wake: {
        provider: "cloudflare",
        evidence: recordedEvidence,
        atomicWake: acceptedWake.membership,
      },
      currentScopeFence: admissionFence,
      expectedRevisionRowVersion: admissionRevisionAuthorityVersion,
      invalidationPurgeCapture,
      expectedKeyEpoch: replacementKey?.keyEpoch ?? null,
      expectedKeyRowVersion: replacementKey?.rowVersion ?? null,
      replacementOf: replacementKey?.operationId ?? null,
      replacement: replacementCondition,
      commitAttemptId:
        history.kind === "excluded"
          ? staticAuthorityPolicy.deriveAdmissionRetryCommitAttemptId({
              scopeKey: candidate.key.scopeKey,
              publicationRevision: candidate.key.revision,
              candidateId: candidate.candidateId,
              logicalTransitionId: candidate.admissionTransitionId,
              expectedCandidateVersion: candidate.rowVersion,
              mutationSequence: history.identity.historySequence + 1,
            })
          : candidate.admissionCommitAttemptId,
      supersedesCommitAttemptId:
        history.kind === "excluded" ? history.receipt.commitAttemptId : null,
      linkedAttempt:
        history.kind === "excluded"
          ? {
              ...history.identity,
              excludedHistory: [...history.identity.excludedHistory, history.receipt],
            }
          : history.identity,
      admissionResolution:
        history.kind === "excluded"
          ? { kind: "positively-excluded", receipt: history.receipt }
          : { kind: "marker-and-plan-absent" },
    });

    if (preparedInitial.kind !== "ready")
      return { kind: preparedInitial.kind === "mismatch" ? "unknown" : "pending" };

    const admissionBuild = staticAuthorityPolicy.makeInitialAdmissionPlan(
      preparedInitial.prepared,
      { acceptedAt, acceptedClockObservation },
    );

    if (admissionBuild.kind !== "ready")
      return {
        kind:
          admissionBuild.kind === "expired" || admissionBuild.kind === "carrier-too-short"
            ? "pending"
            : "unknown",
      };

    let sealedAdmission: Awaited<
      ReturnType<typeof staticAuthorityPolicy.sealAuthorityAdmissionCommitPlan>
    >;

    try {
      sealedAdmission = await staticAuthorityPolicy.sealAuthorityAdmissionCommitPlan({
        scopeKey: this.authority.scopeKey,
        plan: admissionBuild.plan,
        exclusionReason: "conditional-resolution",
        keyExpiry:
          replacementCondition === null
            ? null
            : {
                condition: replacementCondition,
                nextKeyEpoch: admissionBuild.plan.nextKeyEpoch,
                nextFence: admissionBuild.plan.expectedFence + 1,
              },
        doAlarmEffect: wakeEffect.effect,
      });
    } catch {
      return { kind: "unknown" };
    }

    const admitted = await this.executeAdmissionCommit(
      context,
      sealedAdmission.content,
      candidate.candidateId,
      candidate.operationId,
      candidate.initialAttemptId,
      commandRetirements,
    );

    if (admitted.kind === "accepted") return admitted;
    if (admitted.kind === "pending") return { kind: "pending" };
    if (admitted.kind === "unavailable") return { kind: "unavailable" };
    return { kind: "unknown" };
  }

  private async verifyCandidateCreationHistory(
    context: ActualContext,
    candidateInput: RuntimeApi.AdmissionCandidateRow,
    initializationInput: RuntimeApi.CandidateInitializationRecord,
    expectedFence: RuntimeApi.FenceVersion,
    commandRetirements: Promise<void>[],
  ): Promise<"ready" | "unknown" | "unavailable"> {
    let candidate: RuntimeApi.AdmissionCandidateRow;
    let initialization: RuntimeApi.CandidateInitializationRecord;

    try {
      candidate = structuredClone(candidateInput);
      initialization = structuredClone(initializationInput);
      const encoded = await staticAuthorityPayloadCodec.encode(
        "candidate-initialization",
        initialization,
      );

      if (
        encoded.digest !== candidate.initialization.digest ||
        encoded.bytes.byteLength !== candidate.initialization.byteLength ||
        candidate.initialization.objectKey !==
          staticAuthorityPolicy.deriveCandidateInitializationKey(initialization.basis)
      )
        return "unknown";
    } catch {
      return "unknown";
    }

    if (
      candidate.key.scopeKey !== this.authority.scopeKey ||
      initialization.basis.scopeKey !== candidate.key.scopeKey ||
      initialization.basis.publicationRevision !== candidate.key.revision ||
      initialization.basis.candidateSequence !== candidate.candidateSequence ||
      initialization.basis.key.scopeKey !== candidate.key.scopeKey ||
      initialization.basis.key.revision !== candidate.key.revision ||
      initialization.basis.key.keyDigest !== candidate.key.keyDigest ||
      !sameRef(initialization.basis.key.keyBytes, candidate.key.keyBytes) ||
      initialization.identity.candidateId !== candidate.candidateId ||
      initialization.identity.operationId !== candidate.operationId ||
      initialization.identity.initialAttemptId !== candidate.initialAttemptId ||
      initialization.identity.candidateSequence !== candidate.candidateSequence ||
      !Number.isSafeInteger(candidate.candidateCreateAttemptSequence) ||
      candidate.candidateCreateAttemptSequence < 1
    )
      return "unknown";

    const readCandidate = async (): Promise<"ready" | "unknown" | "unavailable"> => {
      const page = await this.readAuthorityRows(
        context,
        { kind: "candidate-by-key", scopeKey: candidate.key.scopeKey, key: candidate.key },
        commandRetirements,
        true,
      );

      if (!page) return "unavailable";
      const candidates = page.rows.filter(staticAuthorityPayloadCodec.isAdmissionCandidateRow);
      const matching = candidates.filter((row) => row.candidateId === candidate.candidateId);
      const row = matching[0];

      if (
        page.fence !== expectedFence ||
        candidates.length !== page.rows.length ||
        new Set(candidates.map((item) => item.candidateId)).size !== candidates.length ||
        new Set(candidates.map((item) => item.candidateSequence)).size !== candidates.length ||
        candidates.some(
          (item) =>
            item.key.scopeKey !== candidate.key.scopeKey ||
            item.key.revision !== candidate.key.revision ||
            item.key.keyDigest !== candidate.key.keyDigest ||
            !sameRef(item.key.keyBytes, candidate.key.keyBytes),
        ) ||
        matching.length !== 1 ||
        !row ||
        !(await sameAuthorityData(row, candidate))
      )
        return "unknown";

      return "ready";
    };

    const before = await readCandidate();

    if (before !== "ready") return before;

    let predecessor: RuntimeApi.CommitAttemptId | null = null;
    let predecessorFence: RuntimeApi.FenceVersion | null = null;

    for (let sequence = 1; sequence <= candidate.candidateCreateAttemptSequence; sequence++) {
      let identity: ReturnType<typeof staticAuthorityPolicy.deriveCandidateCreateAttemptIdentity>;

      try {
        identity = staticAuthorityPolicy.deriveCandidateCreateAttemptIdentity(
          initialization.basis,
          sequence,
        );
      } catch {
        return "unknown";
      }

      const stored = await this.readStoredAuthorityCommitPlan(
        context,
        identity.commitAttemptId,
        commandRetirements,
        true,
      );

      if (stored.kind === "unavailable") return "unavailable";
      if (stored.kind !== "complete") return "unknown";
      const plan = stored.content;

      if (
        plan.kind !== "transition" ||
        plan.plan.kind !== "create-admission-candidate" ||
        plan.transitionId !== identity.transitionId ||
        plan.commitAttemptId !== identity.commitAttemptId ||
        plan.plan.physicalAttempt.physicalSequence !== sequence ||
        plan.plan.physicalAttempt.transitionId !== identity.transitionId ||
        plan.plan.physicalAttempt.commitAttemptId !== identity.commitAttemptId ||
        plan.plan.supersedesCreateCommitAttemptId !== predecessor ||
        plan.plan.expectedFence > expectedFence ||
        (predecessorFence !== null && plan.plan.expectedFence < predecessorFence) ||
        plan.plan.scopeKey !== candidate.key.scopeKey ||
        plan.plan.publicationRevision !== candidate.key.revision ||
        plan.plan.candidate.candidateId !== candidate.candidateId ||
        plan.plan.candidate.candidateSequence !== candidate.candidateSequence ||
        plan.plan.candidate.operationId !== candidate.operationId ||
        plan.plan.candidate.initialAttemptId !== candidate.initialAttemptId ||
        plan.plan.candidate.candidateCreateAttemptSequence !== sequence ||
        plan.plan.candidate.candidateCreateTransitionId !== identity.transitionId ||
        plan.plan.candidate.candidateCreateCommitAttemptId !== identity.commitAttemptId ||
        plan.plan.candidate.rowVersion !== 1 ||
        plan.plan.candidate.fence !== plan.plan.expectedFence + 1 ||
        plan.plan.candidate.lastMutation.mutationKind !== "create-candidate" ||
        plan.plan.candidate.lastMutation.mutationSequence !== 0 ||
        plan.plan.candidate.lastMutation.priorCandidateVersion !== null ||
        plan.plan.candidate.lastMutation.candidateRowVersion !== 1 ||
        plan.plan.candidate.lastMutation.transitionId !== identity.transitionId ||
        plan.plan.candidate.lastMutation.commitAttemptId !== identity.commitAttemptId ||
        !sameRef(plan.plan.initialization, candidate.initialization) ||
        !sameRef(plan.plan.candidate.initialization, candidate.initialization) ||
        !sameRef(plan.plan.candidate.canonicalIntent, candidate.canonicalIntent) ||
        !sameRef(plan.plan.candidate.selectorManifest, candidate.selectorManifest) ||
        !sameOptionalRef(
          plan.plan.candidate.regenerationRequestAnchor,
          candidate.regenerationRequestAnchor,
        ) ||
        !sameRef(plan.plan.candidate.envelope, candidate.envelope) ||
        plan.plan.candidate.key.scopeKey !== candidate.key.scopeKey ||
        plan.plan.candidate.key.revision !== candidate.key.revision ||
        plan.plan.candidate.key.keyDigest !== candidate.key.keyDigest ||
        !sameRef(plan.plan.candidate.key.keyBytes, candidate.key.keyBytes) ||
        plan.plan.key.scopeKey !== candidate.key.scopeKey ||
        plan.plan.key.revision !== candidate.key.revision ||
        plan.plan.key.keyDigest !== candidate.key.keyDigest ||
        !sameRef(plan.plan.key.keyBytes, candidate.key.keyBytes)
      )
        return "unknown";

      const marker = await this.readAuthorityCommitMarker(
        context,
        plan,
        stored.ref,
        commandRetirements,
        expectedFence,
      );

      if (marker.kind === "unavailable") return "unavailable";

      if (sequence < candidate.candidateCreateAttemptSequence) {
        if (
          marker.kind !== "excluded" ||
          marker.receipt.resultingFence < plan.plan.expectedFence ||
          marker.receipt.resultingFence > expectedFence
        )
          return "unknown";

        predecessor = marker.receipt.commitAttemptId;
        predecessorFence = marker.receipt.resultingFence;
        continue;
      }

      if (
        marker.kind !== "applied" ||
        !("candidateId" in marker.receipt) ||
        marker.receipt.mutationKind !== "create-candidate" ||
        marker.receipt.mutationSequence !== 0 ||
        marker.receipt.candidateId !== candidate.candidateId ||
        marker.receipt.candidateRowVersion !== 1 ||
        marker.receipt.candidateState !== "prepared" ||
        marker.receipt.expiry !== null ||
        marker.receipt.resultingFence !== plan.plan.candidate.fence ||
        marker.receipt.resultingFence > expectedFence ||
        candidate.candidateCreateTransitionId !== identity.transitionId ||
        candidate.candidateCreateCommitAttemptId !== identity.commitAttemptId
      )
        return "unknown";
    }

    return readCandidate();
  }

  private async readLinkedAdmissionExpiry(
    context: ActualContext,
    candidate: RuntimeApi.AdmissionCandidateRow,
    initialization: RuntimeApi.CandidateInitializationRecord,
    expectedFence: RuntimeApi.FenceVersion,
    commandRetirements: Promise<void>[],
  ): Promise<RuntimeApi.LinkedAdmissionExpiryRead | { readonly kind: "pending" }> {
    const admissionPreparationRef = candidate.admissionPlan;

    if (
      candidate.state !== "admission-plan-ready" ||
      admissionPreparationRef === null ||
      !Number.isSafeInteger(candidate.admissionAttemptSequence) ||
      candidate.admissionAttemptSequence < 1
    )
      return { kind: "mismatch" };

    const assigned = staticAuthorityPolicy.deriveAdmissionAttemptIdentity({
      scopeKey: candidate.key.scopeKey,
      publicationRevision: candidate.key.revision,
      candidateId: candidate.candidateId,
      candidateSequence: candidate.candidateSequence,
      admissionAttemptSequence: candidate.admissionAttemptSequence,
    });

    if (
      assigned.admissionTransitionId !== candidate.admissionTransitionId ||
      assigned.admissionCommitAttemptId !== candidate.admissionCommitAttemptId ||
      initialization.identity.candidateId !== candidate.candidateId ||
      initialization.identity.operationId !== candidate.operationId ||
      initialization.identity.initialAttemptId !== candidate.initialAttemptId ||
      initialization.identity.admissionTransitionId !== assigned.admissionTransitionId ||
      initialization.identity.admissionCommitAttemptId !== assigned.admissionCommitAttemptId
    )
      return { kind: "mismatch" };

    const creationHistory = await this.verifyCandidateCreationHistory(
      context,
      candidate,
      initialization,
      expectedFence,
      commandRetirements,
    );

    if (creationHistory !== "ready") return { kind: creationHistory };

    const initialExpiry =
      initialization.replacement.kind === "full-expiry"
        ? initialization.replacement.fullExpiry
        : null;
    let expectedKeyEpoch = initialExpiry?.expectedKeyEpoch ?? null;
    let expectedKeyRowVersion = initialExpiry?.expectedKeyRowVersion ?? null;
    let previousExcludedFence: RuntimeApi.FenceVersion | null = null;
    let historySequence = 1;
    let currentCommitAttemptId = assigned.admissionCommitAttemptId;
    const excludedHistory: RuntimeApi.CommitExclusionReceipt[] = [];
    const seenCommitAttemptIds = new Set<string>();
    let originalAdmission: Extract<
      RuntimeApi.AuthorityCommitPlan,
      { readonly kind: "admission" }
    > | null = null;
    let latestExcluded: {
      readonly identity: RuntimeApi.LinkedAdmissionAttemptIdentity;
      readonly receipt: RuntimeApi.CommitExclusionReceipt;
      readonly plan: Extract<RuntimeApi.AuthorityCommitPlan, { readonly kind: "admission" }>;
    } | null = null;

    while (Number.isSafeInteger(historySequence) && historySequence >= 1) {
      if (seenCommitAttemptIds.has(currentCommitAttemptId)) return { kind: "unknown" };
      seenCommitAttemptIds.add(currentCommitAttemptId);
      const identity: RuntimeApi.LinkedAdmissionAttemptIdentity = {
        candidateId: candidate.candidateId,
        linkedPreparation: admissionPreparationRef,
        assignedAdmissionTransitionId: assigned.admissionTransitionId,
        assignedAdmissionCommitAttemptId: assigned.admissionCommitAttemptId,
        currentAdmissionCommitAttemptId: currentCommitAttemptId,
        historySequence,
        excludedHistory: [...excludedHistory],
      };

      const stored = await this.readStoredAuthorityCommitPlan(
        context,
        currentCommitAttemptId,
        commandRetirements,
        true,
      );

      if (stored.kind === "absent") {
        const markerRead = await this.readAuthorityRows(
          context,
          {
            kind: "commit-attempt",
            scopeKey: this.authority.scopeKey,
            commitAttemptId: currentCommitAttemptId,
          },
          commandRetirements,
          true,
        );

        if (!markerRead) return { kind: "unavailable" };
        if (markerRead.fence !== expectedFence) return { kind: "pending" };
        if (markerRead.rows.length !== 0) return { kind: "unknown" };

        if (latestExcluded)
          return {
            kind: "excluded",
            identity: latestExcluded.identity,
            receipt: latestExcluded.receipt,
            plan: latestExcluded.plan,
          };

        return { kind: "absent", identity, planInspection: stored.inspection };
      }

      if (stored.kind !== "complete")
        return { kind: stored.kind === "unavailable" ? "unavailable" : "unknown" };

      const plan = stored.content;
      const admissionPlan = plan.kind === "admission" ? plan : null;
      const admission = admissionPlan?.plan ?? null;

      if (
        !admissionPlan ||
        !admission ||
        plan.commitAttemptId !== currentCommitAttemptId ||
        plan.transitionId !== assigned.admissionTransitionId ||
        admission.commitAttemptId !== currentCommitAttemptId ||
        admission.transitionId !== assigned.admissionTransitionId ||
        admission.candidateId !== candidate.candidateId ||
        admission.operationId !== candidate.operationId ||
        admission.initialAttemptId !== candidate.initialAttemptId ||
        admission.key.scopeKey !== candidate.key.scopeKey ||
        admission.key.revision !== candidate.key.revision ||
        admission.key.keyDigest !== candidate.key.keyDigest ||
        !sameRef(admission.key.keyBytes, candidate.key.keyBytes) ||
        admission.publicationRevision !== candidate.key.revision ||
        (previousExcludedFence !== null && admission.expectedFence < previousExcludedFence) ||
        !sameRef(admission.canonicalIntent, candidate.canonicalIntent) ||
        !sameRef(admission.selectorManifest, candidate.selectorManifest) ||
        !sameRef(admission.admissionPreparation, admissionPreparationRef) ||
        !sameOptionalRef(
          admission.regenerationRequestAnchor,
          candidate.regenerationRequestAnchor,
        ) ||
        (initialization.request.kind === "regeneration"
          ? admission.regenerationFixedDeadline === null ||
            !sameInstant(
              admission.regenerationFixedDeadline,
              initialization.request.anchor.fixedDeadline,
            )
          : admission.regenerationFixedDeadline !== null) ||
        admission.supersedesCommitAttemptId !==
          (excludedHistory.length === 0
            ? null
            : excludedHistory[excludedHistory.length - 1]!.commitAttemptId)
      )
        return { kind: "mismatch" };

      if (initialExpiry === null) {
        if (
          admission.replacement !== null ||
          admission.expectedKeyEpoch !== null ||
          admission.expectedKeyRowVersion !== null ||
          admissionPlan.exclusion.keyExpiry !== null
        )
          return { kind: "mismatch" };
      } else {
        const condition = admission.replacement;
        const effect = admissionPlan.exclusion.keyExpiry;

        if (
          condition === null ||
          effect === null ||
          expectedKeyEpoch === null ||
          expectedKeyRowVersion === null ||
          condition.previousOperationId !== initialExpiry.previousOperationId ||
          condition.expectedKeyEpoch !== expectedKeyEpoch ||
          condition.expectedKeyRowVersion !== expectedKeyRowVersion ||
          condition.expectedFence !== admission.expectedFence ||
          admission.expectedKeyEpoch !== expectedKeyEpoch ||
          admission.expectedKeyRowVersion !== expectedKeyRowVersion ||
          admission.replacementOf !== initialExpiry.previousOperationId ||
          !sameInstant(
            condition.authoritativeLookupUntil,
            initialExpiry.authoritativeLookupUntil,
          ) ||
          !(await sameAuthorityData(condition.key, initialExpiry.key)) ||
          !(await sameAuthorityData(effect.condition, condition)) ||
          effect.nextKeyEpoch !== admission.nextKeyEpoch ||
          effect.nextFence !== admission.expectedFence + 1
        )
          return { kind: "mismatch" };
      }

      if (initialization.request.kind === "invalidation") {
        if (admission.wake.provider !== "cloudflare" || admission.wake.atomicWake === null)
          return { kind: "mismatch" };

        if (
          originalAdmission !== null &&
          (!(await sameAuthorityData(
            admission.acceptedClockObservation,
            originalAdmission.plan.acceptedClockObservation,
          )) ||
            !(await sameAuthorityData(
              admission.acceptedClockBinding,
              originalAdmission.plan.acceptedClockBinding,
            )) ||
            !(await sameAuthorityData(admission.wake, originalAdmission.plan.wake)))
        )
          return { kind: "mismatch" };

        originalAdmission ??= admissionPlan;
      }

      const effect = admission.candidateEffect;

      if (
        effect.candidateId !== candidate.candidateId ||
        !sameRef(effect.initialization, candidate.initialization) ||
        effect.expectedCandidateVersion !== candidate.rowVersion ||
        effect.expectedLastMutation.mutationKind !== candidate.lastMutation.mutationKind ||
        effect.expectedLastMutation.mutationSequence !== candidate.lastMutation.mutationSequence ||
        effect.expectedLastMutation.priorCandidateVersion !==
          candidate.lastMutation.priorCandidateVersion ||
        effect.expectedLastMutation.candidateRowVersion !==
          candidate.lastMutation.candidateRowVersion ||
        effect.expectedLastMutation.transitionId !== candidate.lastMutation.transitionId ||
        effect.expectedLastMutation.commitAttemptId !== candidate.lastMutation.commitAttemptId ||
        effect.mutationSequence !== candidate.lastMutation.mutationSequence + 1 ||
        effect.expectedAdmissionTransitionId !== candidate.admissionTransitionId ||
        effect.expectedAdmissionCommitAttemptId !== candidate.admissionCommitAttemptId ||
        effect.nextAdmissionCommitAttemptId !== currentCommitAttemptId ||
        effect.expectedState !== "admission-plan-ready" ||
        !sameRef(effect.expectedPreparation, admissionPreparationRef)
      )
        return { kind: "mismatch" };

      const markerPage = await this.readAuthorityRows(
        context,
        {
          kind: "commit-attempt",
          scopeKey: this.authority.scopeKey,
          commitAttemptId: currentCommitAttemptId,
        },
        commandRetirements,
        true,
      );

      if (!markerPage) return { kind: "unavailable" };
      if (markerPage.fence !== expectedFence) return { kind: "pending" };
      if (markerPage.rows.length > 1) return { kind: "unknown" };
      const markerPageRow = markerPage.rows[0];

      if (
        markerPage.rows.length === 1 &&
        (!markerPageRow || !staticAuthorityPayloadCodec.isCommitAttemptRow(markerPageRow))
      )
        return { kind: "unknown" };

      const resolution = await this.readAuthorityCommitMarker(
        context,
        plan,
        stored.ref,
        commandRetirements,
        expectedFence,
      );

      if (
        resolution.kind === "unavailable" ||
        resolution.kind === "unknown" ||
        resolution.kind === "mismatch"
      )
        return { kind: resolution.kind };

      if (resolution.kind === "absent") {
        if (markerPage.rows.length !== 0) return { kind: "pending" };
        return { kind: "plan-only", identity, plan: admissionPlan, ref: stored.ref };
      }

      if (
        resolution.kind !== "prepared" &&
        resolution.kind !== "applied" &&
        resolution.kind !== "excluded"
      )
        return { kind: "unknown" };

      if (
        markerPage.rows.length !== 1 ||
        !markerPageRow ||
        !staticAuthorityPayloadCodec.isCommitAttemptRow(markerPageRow) ||
        markerPageRow.rowVersion !== resolution.marker.rowVersion
      )
        return { kind: "pending" };

      if (resolution.kind === "prepared") {
        if (!isPreparedCommitAttemptRow(resolution.marker)) return { kind: "unknown" };
        return { kind: "prepared", identity, marker: resolution.marker, plan: admissionPlan };
      }

      if (resolution.kind === "applied") {
        const receipt = resolution.receipt;

        if (
          !isAdmissionTransitionReceipt(receipt) ||
          receipt.operationId !== candidate.operationId ||
          receipt.candidateMutation.mutationKind !== "admit-candidate" ||
          receipt.candidateMutation.candidateId !== candidate.candidateId ||
          receipt.candidateMutation.commitAttemptId !== currentCommitAttemptId
        )
          return { kind: "unknown" };

        return {
          kind: "applied",
          identity,
          receipt,
        };
      }

      if (resolution.kind !== "excluded") return { kind: "unknown" };

      if (
        resolution.marker.status !== "excluded" ||
        resolution.receipt.commitAttemptId !== currentCommitAttemptId ||
        resolution.receipt.transitionId !== assigned.admissionTransitionId
      )
        return { kind: "unknown" };

      const keyEffect = admissionPlan.exclusion.keyExpiry;

      if (keyEffect === null) {
        if (resolution.receipt.resultingKeyEpoch !== null) return { kind: "unknown" };
      } else {
        if (
          expectedKeyRowVersion === null ||
          !Number.isSafeInteger(expectedKeyRowVersion + 1) ||
          resolution.receipt.resultingKeyEpoch !== keyEffect.nextKeyEpoch ||
          resolution.receipt.resultingFence !== keyEffect.nextFence
        )
          return { kind: "unknown" };

        expectedKeyEpoch = keyEffect.nextKeyEpoch;
        expectedKeyRowVersion += 1;
      }

      previousExcludedFence = resolution.receipt.resultingFence;
      latestExcluded = { identity, receipt: resolution.receipt, plan: admissionPlan };
      excludedHistory.push(resolution.receipt);
      historySequence += 1;
      if (!Number.isSafeInteger(historySequence)) return { kind: "unknown" };
      currentCommitAttemptId = staticAuthorityPolicy.deriveAdmissionRetryCommitAttemptId({
        scopeKey: candidate.key.scopeKey,
        publicationRevision: candidate.key.revision,
        candidateId: candidate.candidateId,
        logicalTransitionId: assigned.admissionTransitionId,
        expectedCandidateVersion: candidate.rowVersion,
        mutationSequence: historySequence,
      });
    }

    return { kind: "unknown" };
  }

  private async readCandidateRetirementReceipt(
    context: ActualContext,
    candidate: RuntimeApi.AdmissionCandidateRow,
    expectedFence: RuntimeApi.FenceVersion,
    commandRetirements: Promise<void>[],
  ): Promise<
    | { readonly kind: "ready"; readonly receipt: RuntimeApi.CandidateMutationReceipt }
    | { readonly kind: "pending" | "unknown" | "unavailable" }
  > {
    if (
      candidate.state !== "excluded" ||
      (candidate.lastMutation.mutationKind !== "retire-candidate" &&
        candidate.lastMutation.mutationKind !== "retire-candidate-wake")
    )
      return { kind: "unknown" };

    const stored = await this.readStoredAuthorityCommitPlan(
      context,
      candidate.lastMutation.commitAttemptId,
      commandRetirements,
    );

    if (stored.kind === "unavailable") return { kind: "unavailable" };
    if (stored.kind === "mismatch") return { kind: "unknown" };
    if (stored.kind === "absent") return { kind: "pending" };
    if (stored.kind !== "complete") return { kind: "unknown" };

    if (
      stored.content.kind !== "transition" ||
      (stored.content.plan.kind !== "retire-admission-candidate" &&
        stored.content.plan.kind !== "retire-admission-candidate-wake") ||
      stored.content.plan.candidateId !== candidate.candidateId ||
      stored.content.plan.mutationSequence !== candidate.lastMutation.mutationSequence ||
      stored.content.commitAttemptId !== candidate.lastMutation.commitAttemptId ||
      stored.content.transitionId !== candidate.lastMutation.transitionId
    )
      return { kind: "unknown" };

    const markerPage = await this.readAuthorityRows(
      context,
      {
        kind: "commit-attempt",
        scopeKey: this.authority.scopeKey,
        commitAttemptId: candidate.lastMutation.commitAttemptId,
      },
      commandRetirements,
    );

    if (!markerPage) return { kind: "unavailable" };
    if (markerPage.fence !== expectedFence) return { kind: "pending" };
    const markerPageRow = markerPage.rows[0];

    if (
      markerPage.rows.length !== 1 ||
      !markerPageRow ||
      !staticAuthorityPayloadCodec.isCommitAttemptRow(markerPageRow)
    )
      return markerPage.rows.length === 0 ? { kind: "pending" } : { kind: "unknown" };

    const marker = await this.readAuthorityCommitMarker(
      context,
      stored.content,
      stored.ref,
      commandRetirements,
    );

    if (marker.kind === "unavailable") return { kind: "unavailable" };
    if (marker.kind === "unknown" || marker.kind === "mismatch") return { kind: "unknown" };

    if (
      marker.kind !== "applied" ||
      marker.marker.status !== "applied" ||
      marker.marker.rowVersion !== markerPageRow.rowVersion ||
      !("mutationKind" in marker.receipt) ||
      marker.receipt.candidateId !== candidate.candidateId ||
      marker.receipt.candidateRowVersion !== candidate.rowVersion ||
      marker.receipt.candidateState !== "excluded" ||
      marker.receipt.mutationKind !== candidate.lastMutation.mutationKind ||
      marker.receipt.mutationSequence !== candidate.lastMutation.mutationSequence ||
      marker.receipt.transitionId !== candidate.lastMutation.transitionId ||
      marker.receipt.commitAttemptId !== candidate.lastMutation.commitAttemptId
    )
      return { kind: "pending" };

    return { kind: "ready", receipt: marker.receipt };
  }

  private async attemptCandidateExpiry(
    context: ActualContext,
    payload: CandidateJobPayload,
    closureFence: RuntimeApi.FenceVersion,
    commandRetirements: Promise<void>[],
  ): Promise<{ readonly kind: "pending" | "unknown" | "unavailable" | "absent" | "applied" }> {
    const candidatePayload = payload.target.content;
    const initialization = payload.initialization.content;
    const anchorRead = payload.regenerationRequestAnchor;

    if (!anchorRead || initialization.request.kind !== "regeneration") return { kind: "absent" };

    const fenceRead = await this.readAuthorityRows(
      context,
      { kind: "scope-fence", scopeKey: this.authority.scopeKey },
      commandRetirements,
    );

    if (!fenceRead) return { kind: "unavailable" };
    const fenceRow = fenceRead.rows[0];

    if (fenceRead.rows.length !== 1 || !fenceRow || !isScopeFenceRow(fenceRow))
      return { kind: "unknown" };

    if (fenceRow.scopeKey !== this.authority.scopeKey) return { kind: "unknown" };

    if (fenceRow.fence !== fenceRead.fence || fenceRead.fence !== closureFence)
      return { kind: "pending" };

    const candidateRead = await this.readAuthorityRows(
      context,
      {
        kind: "candidate-by-key",
        scopeKey: this.authority.scopeKey,
        key: candidatePayload.key,
      },
      commandRetirements,
    );

    if (!candidateRead) return { kind: "unavailable" };
    const candidate = findCandidateInHistory(
      candidateRead.rows,
      candidatePayload.key,
      candidatePayload.candidateId,
      candidatePayload.candidateSequence,
    );

    if (!candidate) return candidate === null ? { kind: "absent" } : { kind: "unknown" };

    if (
      candidateRead.fence !== closureFence ||
      candidate.fence > candidateRead.fence ||
      candidate.key.scopeKey !== this.authority.scopeKey ||
      candidate.key.revision !== this.configuration.publicationRevision ||
      candidate.candidateId !== candidatePayload.candidateId ||
      candidate.candidateSequence !== candidatePayload.candidateSequence ||
      candidate.operationId !== candidatePayload.operationId ||
      candidate.initialAttemptId !== candidatePayload.initialAttemptId ||
      !sameRef(candidate.initialization, payload.initialization.ref) ||
      !sameRef(candidate.regenerationRequestAnchor, anchorRead.ref) ||
      candidate.expiry !== null
    )
      return { kind: "pending" };

    let linkedAdmission: RuntimeApi.LinkedAdmissionExpiryRead | null = null;
    let priorRetirement: RuntimeApi.CandidateMutationReceipt | null = null;

    if (candidate.state === "admission-plan-ready") {
      const linked = await this.readLinkedAdmissionExpiry(
        context,
        candidate,
        initialization,
        candidateRead.fence,
        commandRetirements,
      );

      if (linked.kind === "unavailable") return { kind: "unavailable" };
      if (linked.kind === "pending") return { kind: "pending" };
      if (linked.kind === "unknown" || linked.kind === "mismatch") return { kind: "unknown" };
      linkedAdmission = linked;
    } else if (candidate.state === "excluded") {
      const retirement = await this.readCandidateRetirementReceipt(
        context,
        candidate,
        candidateRead.fence,
        commandRetirements,
      );

      if (retirement.kind === "unavailable") return { kind: "unavailable" };
      if (retirement.kind !== "ready") return { kind: retirement.kind };
      priorRetirement = retirement.receipt;
    } else if (
      candidate.admissionPlan !== null ||
      (candidate.state !== "prepared" &&
        candidate.state !== "carrier-armed" &&
        candidate.state !== "carrier-unknown" &&
        candidate.state !== "carrier-confirmed")
    ) {
      return { kind: "pending" };
    }

    const expiry = staticAuthorityPolicy.createCandidateExpiryEvidence({
      initialization: candidate.initialization,
      anchorRef: anchorRead.ref,
      anchor: anchorRead.content,
      observedAt: observedPolicyInstant(),
    });

    if (!expiry) return { kind: "absent" };

    const mutation = staticAuthorityPolicy.deriveCandidateMutationIdentity({
      scopeKey: candidate.key.scopeKey,
      publicationRevision: candidate.key.revision,
      candidateId: candidate.candidateId,
      expectedCandidateVersion: candidate.rowVersion,
      mutationSequence: candidate.lastMutation.mutationSequence + 1,
    });
    const decision = staticAuthorityPolicy.planUnacceptedCandidateExpiry({
      candidate,
      currentScopeFence: fenceRow.fence,
      initialization,
      anchor: anchorRead.content,
      expiry,
      mutation,
      linkedAdmission,
      priorRetirement,
    });

    if (decision.kind === "prepare-linked-marker") {
      const prepare = this.authority.transition(context, {
        kind: "prepare-commit",
        commitAttemptId: decision.plan.commitAttemptId,
        plan: decision.planRef,
        exactPlanDigest: decision.planRef.digest,
        expectedMarkerVersion: null,
      });

      commandRetirements.push(prepare.retired);
      let preparedResponse: Awaited<typeof prepare.result>;

      try {
        preparedResponse = await prepare.result;
        await prepare.retired;
      } catch {
        return { kind: "unknown" };
      }

      const prepared = preparedResponse.result;

      if (!isObject(prepared)) return { kind: "unknown" };
      if (prepared.kind === "unavailable") return { kind: "unavailable" };
      if (prepared.kind === "unknown") return { kind: "pending" };

      if (
        !isPreparedAuthorityCommitResult(prepared) ||
        prepared.commitAttemptId !== decision.plan.commitAttemptId ||
        !sameRef(prepared.plan, decision.planRef) ||
        prepared.exactPlanDigest !== decision.planRef.digest
      )
        return { kind: "unknown" };

      const reconciled = await this.readAuthorityCommitMarker(
        context,
        decision.plan,
        decision.planRef,
        commandRetirements,
      );

      if (reconciled.kind === "prepared" || reconciled.kind === "excluded")
        return { kind: "applied" };

      if (reconciled.kind === "unavailable") return { kind: "unavailable" };
      if (reconciled.kind === "applied") return { kind: "pending" };
      return { kind: "unknown" };
    }

    if (decision.kind === "exclude-linked-marker") {
      const stored = await this.readStoredAuthorityCommitPlan(
        context,
        decision.identity.currentAdmissionCommitAttemptId,
        commandRetirements,
      );

      if (stored.kind === "unavailable") return { kind: "unavailable" };

      if (
        stored.kind !== "complete" ||
        stored.content.kind !== "admission" ||
        stored.content.transitionId !== decision.plan.transitionId ||
        stored.ref.digest !== decision.marker.exactPlanDigest ||
        stored.ref.byteLength !== decision.marker.plan.byteLength ||
        !sameRef(stored.ref, decision.marker.plan)
      )
        return { kind: "unknown" };

      const preparedMarker = await this.readAuthorityCommitMarker(
        context,
        stored.content,
        stored.ref,
        commandRetirements,
      );

      if (preparedMarker.kind === "unavailable") return { kind: "unavailable" };

      if (
        preparedMarker.kind !== "prepared" ||
        preparedMarker.marker.rowVersion !== decision.marker.rowVersion
      )
        return {
          kind:
            preparedMarker.kind === "unknown" || preparedMarker.kind === "mismatch"
              ? "unknown"
              : "pending",
        };

      const excluded = await this.dispatchAdmissionOperation(
        context,
        stored.content,
        stored.ref,
        preparedMarker.marker,
        "exclude",
        { kind: "none" },
        commandRetirements,
      );

      if (excluded.kind === "unavailable") return { kind: "unavailable" };
      if (excluded.kind === "mismatch") return { kind: "unknown" };
      const reconciled = await this.readAuthorityCommitMarker(
        context,
        stored.content,
        stored.ref,
        commandRetirements,
      );

      if (
        reconciled.kind === "excluded" &&
        reconciled.receipt.commitAttemptId === decision.identity.currentAdmissionCommitAttemptId &&
        reconciled.receipt.transitionId === decision.identity.assignedAdmissionTransitionId
      )
        return { kind: "applied" };

      if (reconciled.kind === "unavailable") return { kind: "unavailable" };

      if (reconciled.kind === "unknown" || reconciled.kind === "mismatch")
        return { kind: "unknown" };

      return { kind: "pending" };
    }

    if (decision.kind === "retire-linked-exclusion") {
      const retired = await this.executeAuthorityTransition(
        context,
        decision.plan,
        { kind: "none" },
        null,
        null,
        commandRetirements,
      );

      if (retired.kind === "applied") {
        if (
          !("mutationKind" in retired.receipt) ||
          retired.receipt.mutationKind !== "retire-candidate" ||
          retired.receipt.candidateId !== candidate.candidateId ||
          retired.receipt.candidateState !== "excluded" ||
          retired.receipt.mutationSequence !== decision.plan.mutationSequence ||
          !retired.receipt.expiry ||
          !sameRef(retired.receipt.expiry.initialization, expiry.initialization) ||
          !sameInstant(retired.receipt.expiry.fixedDeadline, expiry.fixedDeadline)
        )
          return { kind: "unknown" };

        return { kind: "applied" };
      }

      if (retired.kind === "unavailable") return { kind: "unavailable" };
      if (retired.kind === "mismatch" || retired.kind === "unknown") return { kind: "unknown" };
      return { kind: "pending" };
    }

    if (decision.kind === "join-accepted") return { kind: "pending" };
    if (decision.kind === "unavailable") return { kind: "unavailable" };
    if (decision.kind === "unknown" || decision.kind === "mismatch") return { kind: "unknown" };
    if (decision.kind === "pending") return { kind: "pending" };
    if (decision.kind === "not-expired") return { kind: "absent" };
    if (decision.kind !== "expire") return { kind: "unknown" };

    const result = await this.executeAuthorityTransition(
      context,
      decision.plan,
      { kind: "none" },
      null,
      null,
      commandRetirements,
    );

    if (result.kind === "applied") {
      if (
        !("mutationKind" in result.receipt) ||
        result.receipt.mutationKind !== "expire-candidate" ||
        result.receipt.candidateId !== candidate.candidateId ||
        result.receipt.mutationSequence !== decision.plan.mutationSequence ||
        !result.receipt.expiry ||
        !sameRef(result.receipt.expiry.initialization, expiry.initialization) ||
        !sameInstant(result.receipt.expiry.fixedDeadline, expiry.fixedDeadline)
      )
        return { kind: "unknown" };

      return { kind: "applied" };
    }

    if (result.kind === "unavailable") return { kind: "unavailable" };
    if (result.kind === "mismatch" || result.kind === "unknown") return { kind: "unknown" };
    return { kind: "pending" };
  }

  private async readCompletedCandidateExpiry(
    context: ActualContext,
    payload: CandidateJobPayload,
    commandRetirements: Promise<void>[],
  ): Promise<
    | { readonly kind: "complete"; readonly receipt: RuntimeApi.CandidateTerminalReceipt }
    | { readonly kind: "absent" | "pending" | "unknown" | "unavailable" }
  > {
    const candidate = payload.target.content;
    const initialization = payload.initialization.content;
    const anchorRead = payload.regenerationRequestAnchor;

    if (anchorRead === null)
      return candidate.regenerationRequestAnchor === null &&
        initialization.request.kind === "invalidation"
        ? { kind: "absent" }
        : { kind: "unknown" };

    if (
      initialization.request.kind !== "regeneration" ||
      initialization.identity.candidateId !== candidate.candidateId ||
      initialization.identity.operationId !== candidate.operationId ||
      initialization.identity.initialAttemptId !== candidate.initialAttemptId ||
      !candidate.regenerationRequestAnchor ||
      !sameRef(candidate.regenerationRequestAnchor, anchorRead.ref) ||
      anchorRead.content.operationId !== candidate.operationId ||
      initialization.request.anchor.operationId !== anchorRead.content.operationId ||
      !sameInstant(initialization.request.anchor.fixedDeadline, anchorRead.content.fixedDeadline) ||
      !Number.isSafeInteger(anchorRead.content.resolvedBudget.durationMs) ||
      anchorRead.content.fixedDeadline.epochMs - anchorRead.content.acceptedRequestAt.epochMs !==
        anchorRead.content.resolvedBudget.durationMs
    )
      return { kind: "unknown" };

    const closureRead = await this.readAuthorityRows(
      context,
      {
        kind: "initialization-closure",
        scopeKey: this.authority.scopeKey,
        candidateId: candidate.candidateId,
      },
      commandRetirements,
    );

    if (!closureRead) return { kind: "unavailable" };

    if (closureRead.rows.length === 0) {
      const expiryAttempt = await this.attemptCandidateExpiry(
        context,
        payload,
        closureRead.fence,
        commandRetirements,
      );

      switch (expiryAttempt.kind) {
        case "applied":
          return this.readCompletedCandidateExpiry(context, payload, commandRetirements);
        case "absent":
          return { kind: "absent" };
        case "unavailable":
          return { kind: "unavailable" };
        case "pending":
          return { kind: "pending" };
        case "unknown":
          return { kind: "unknown" };
      }
    }

    const closureRowValue = closureRead.rows[0];

    if (
      closureRead.rows.length !== 1 ||
      !closureRowValue ||
      !isCandidateInitializationClosureRow(closureRowValue) ||
      closureRead.fence < 1
    )
      return { kind: "unknown" };

    const closureRow = closureRowValue;

    if (
      closureRow.disposition !== "candidate-expired" ||
      !closureRow.candidateHistory ||
      !sameRef(closureRow.initialization, candidate.initialization) ||
      closureRow.candidateId !== candidate.candidateId ||
      closureRow.key.scopeKey !== candidate.key.scopeKey ||
      closureRow.key.revision !== candidate.key.revision ||
      closureRow.key.keyDigest !== candidate.key.keyDigest ||
      !sameRef(closureRow.key.keyBytes, candidate.key.keyBytes) ||
      !sameRef(closureRow.expiry.initialization, candidate.initialization) ||
      closureRow.expiry.operationId !== candidate.operationId ||
      closureRow.expiry.outcome !== "timed-out-before-admission" ||
      !payload.regenerationRequestAnchor ||
      !sameRef(closureRow.expiry.requestAnchor, payload.regenerationRequestAnchor.ref) ||
      !candidate.regenerationRequestAnchor ||
      !sameRef(candidate.regenerationRequestAnchor, payload.regenerationRequestAnchor.ref) ||
      !sameInstant(
        closureRow.expiry.fixedDeadline,
        payload.regenerationRequestAnchor.content.fixedDeadline,
      ) ||
      closureRow.expiry.observedAt.epochMs < closureRow.expiry.fixedDeadline.epochMs
    )
      return { kind: "unknown" };

    const closureMarkerRows = await this.readAuthorityRows(
      context,
      {
        kind: "commit-attempt",
        scopeKey: this.authority.scopeKey,
        commitAttemptId: closureRow.terminalCommitAttemptId,
      },
      commandRetirements,
    );

    if (!closureMarkerRows) return { kind: "unavailable" };
    if (closureMarkerRows.rows.length === 0) return { kind: "pending" };
    const closureMarkerValue = closureMarkerRows.rows[0];

    if (
      closureMarkerRows.rows.length !== 1 ||
      !closureMarkerValue ||
      !staticAuthorityPayloadCodec.isCommitAttemptRow(closureMarkerValue)
    )
      return { kind: "unknown" };

    const closureMarker = closureMarkerValue;
    const history = closureRow.candidateHistory;

    if (
      closureMarkerRows.fence !== closureRead.fence ||
      closureMarker.scopeKey !== this.authority.scopeKey ||
      closureMarker.commitAttemptId !== closureRow.terminalCommitAttemptId
    )
      return { kind: "pending" };

    if (closureRow.terminalCommitAttemptId !== history.lastMutation.commitAttemptId)
      return { kind: "unknown" };

    if (closureMarker.status === "prepared") return { kind: "pending" };

    const closurePlanRead = await this.readStoredAuthorityCommitPlan(
      context,
      closureRow.terminalCommitAttemptId,
      commandRetirements,
    );

    if (closurePlanRead.kind === "unavailable") return { kind: "unavailable" };
    if (closurePlanRead.kind === "mismatch") return { kind: "unknown" };
    if (closurePlanRead.kind !== "complete") return { kind: "pending" };

    if (
      closurePlanRead.content.kind === "transition" &&
      closurePlanRead.content.plan.kind === "retire-admission-candidate"
    ) {
      const retirement = closurePlanRead.content.plan;

      if (
        history.lastMutation.mutationKind !== "retire-candidate" ||
        history.candidateId !== candidate.candidateId ||
        history.candidateSequence !== candidate.candidateSequence ||
        history.candidateCreateCommitAttemptId !== candidate.candidateCreateCommitAttemptId ||
        retirement.expiry === null ||
        retirement.candidateId !== candidate.candidateId ||
        retirement.commitAttemptId !== closureRow.terminalCommitAttemptId ||
        retirement.transitionId !== closureMarker.transitionId ||
        retirement.mutationSequence !== history.lastMutation.mutationSequence ||
        retirement.expectedCandidateVersion !== history.lastMutation.priorCandidateVersion ||
        retirement.key.scopeKey !== candidate.key.scopeKey ||
        retirement.key.revision !== candidate.key.revision ||
        retirement.key.keyDigest !== candidate.key.keyDigest ||
        !sameRef(retirement.key.keyBytes, candidate.key.keyBytes) ||
        !sameRef(closurePlanRead.ref, closureMarker.plan) ||
        !sameRef(retirement.expiry.initialization, closureRow.expiry.initialization) ||
        !sameRef(retirement.expiry.requestAnchor, payload.regenerationRequestAnchor.ref) ||
        retirement.expiry.operationId !== closureRow.expiry.operationId ||
        !sameInstant(retirement.expiry.fixedDeadline, closureRow.expiry.fixedDeadline) ||
        !sameInstant(retirement.expiry.observedAt, closureRow.expiry.observedAt) ||
        retirement.excludedAttempt.commitAttemptId !== retirement.expectedAdmissionCommitAttemptId
      )
        return { kind: "unknown" };

      const closureResolution = await this.readAuthorityCommitMarker(
        context,
        closurePlanRead.content,
        closurePlanRead.ref,
        commandRetirements,
      );

      if (closureResolution.kind === "unavailable") return { kind: "unavailable" };

      if (
        closureResolution.kind !== "applied" ||
        closureResolution.marker.rowVersion !== closureMarker.rowVersion
      )
        return {
          kind:
            closureResolution.kind === "mismatch" || closureResolution.kind === "unknown"
              ? "unknown"
              : "pending",
        };

      const receipt = closureResolution.receipt;

      if (
        !("mutationKind" in receipt) ||
        receipt.mutationKind !== "retire-candidate" ||
        receipt.candidateId !== history.candidateId ||
        receipt.candidateRowVersion !== history.candidateRowVersion ||
        receipt.mutationSequence !== history.lastMutation.mutationSequence ||
        receipt.commitAttemptId !== history.lastMutation.commitAttemptId ||
        receipt.transitionId !== history.lastMutation.transitionId ||
        !receipt.expiry ||
        (await staticAuthorityPayloadCodec.digestValue(receipt.expiry)) !==
          (await staticAuthorityPayloadCodec.digestValue(closureRow.expiry))
      )
        return { kind: "unknown" };

      const excludedPlan = await this.readStoredAuthorityCommitPlan(
        context,
        retirement.expectedAdmissionCommitAttemptId,
        commandRetirements,
      );

      if (excludedPlan.kind === "unavailable") return { kind: "unavailable" };
      if (excludedPlan.kind === "mismatch") return { kind: "unknown" };
      if (excludedPlan.kind !== "complete") return { kind: "pending" };

      if (
        excludedPlan.content.kind !== "admission" ||
        excludedPlan.content.plan.candidateId !== candidate.candidateId ||
        excludedPlan.content.plan.operationId !== candidate.operationId ||
        excludedPlan.content.plan.initialAttemptId !== candidate.initialAttemptId ||
        excludedPlan.content.commitAttemptId !== retirement.expectedAdmissionCommitAttemptId ||
        !sameRef(excludedPlan.ref, retirement.excludedAttempt.plan)
      )
        return { kind: "unknown" };

      const excluded = await this.readAuthorityCommitMarker(
        context,
        excludedPlan.content,
        excludedPlan.ref,
        commandRetirements,
      );

      if (excluded.kind === "unavailable") return { kind: "unavailable" };

      if (
        excluded.kind !== "excluded" ||
        (await staticAuthorityPayloadCodec.digestValue(excluded.receipt)) !==
          (await staticAuthorityPayloadCodec.digestValue(retirement.excludedAttempt))
      )
        return {
          kind: excluded.kind === "mismatch" || excluded.kind === "unknown" ? "unknown" : "pending",
        };

      const fence = await this.readAuthorityRows(
        context,
        {
          kind: "scope-fence",
          scopeKey: this.authority.scopeKey,
        },
        commandRetirements,
      );

      if (!fence) return { kind: "unavailable" };
      if (fence.fence !== closureRead.fence) return { kind: "pending" };
      return {
        kind: "complete",
        receipt: {
          initialization: closureRow.initialization,
          closure: {
            row: { ...closureRow, disposition: "candidate-expired", candidateHistory: history },
            receipt,
          },
          expiryMutation: receipt,
          wakeRetirement: null,
          terminalCandidate: history,
        },
      };
    }

    if (
      closurePlanRead.content.kind !== "transition" ||
      closurePlanRead.content.plan.kind !== "expire-unaccepted-candidate" ||
      closurePlanRead.content.transitionId !== closureMarker.transitionId ||
      !sameRef(closurePlanRead.ref, closureMarker.plan) ||
      closurePlanRead.content.plan.candidateId !== candidate.candidateId ||
      closurePlanRead.content.plan.commitAttemptId !== closureRow.terminalCommitAttemptId ||
      closurePlanRead.content.plan.mutationSequence !== history.lastMutation.mutationSequence ||
      closurePlanRead.content.plan.expectedCandidateVersion !==
        history.lastMutation.priorCandidateVersion ||
      !sameRef(closurePlanRead.content.plan.initialization, closureRow.initialization) ||
      !sameRef(
        closurePlanRead.content.plan.regenerationRequestAnchor,
        payload.regenerationRequestAnchor.ref,
      ) ||
      closurePlanRead.content.plan.fixedDeadline === null ||
      !sameInstant(closurePlanRead.content.plan.fixedDeadline, closureRow.expiry.fixedDeadline) ||
      !sameRef(
        closurePlanRead.content.plan.expiry.initialization,
        closureRow.expiry.initialization,
      ) ||
      closurePlanRead.content.plan.expiry.operationId !== closureRow.expiry.operationId ||
      !sameInstant(
        closurePlanRead.content.plan.expiry.fixedDeadline,
        closureRow.expiry.fixedDeadline,
      ) ||
      !sameInstant(closurePlanRead.content.plan.expiry.observedAt, closureRow.expiry.observedAt)
    )
      return { kind: "unknown" };

    const closureResolution = await this.readAuthorityCommitMarker(
      context,
      closurePlanRead.content,
      closurePlanRead.ref,
      commandRetirements,
    );

    if (closureResolution.kind === "unavailable") return { kind: "unavailable" };

    if (
      closureResolution.kind !== "applied" ||
      closureResolution.marker.rowVersion !== closureMarker.rowVersion
    )
      return {
        kind:
          closureResolution.kind === "unknown" || closureResolution.kind === "mismatch"
            ? "unknown"
            : "pending",
      };

    const closureReceipt = closureResolution.receipt;

    if (
      !("mutationKind" in closureReceipt) ||
      closureReceipt.commitAttemptId !== closureRow.terminalCommitAttemptId ||
      closureReceipt.transitionId !== closureMarker.transitionId ||
      !sameRef(closureReceipt.plan, closureMarker.plan) ||
      closureReceipt.exactPlanDigest !== closureMarker.exactPlanDigest ||
      closureReceipt.candidateId !== history.candidateId ||
      closureReceipt.candidateRowVersion !== history.candidateRowVersion ||
      closureReceipt.mutationKind !== history.lastMutation.mutationKind ||
      closureReceipt.mutationSequence !== history.lastMutation.mutationSequence ||
      closureReceipt.transitionId !== history.lastMutation.transitionId ||
      closureReceipt.commitAttemptId !== history.lastMutation.commitAttemptId ||
      !closureReceipt.expiry ||
      !sameRef(closureReceipt.expiry.initialization, closureRow.expiry.initialization) ||
      closureReceipt.expiry.operationId !== closureRow.expiry.operationId ||
      closureReceipt.expiry.fixedDeadline.epochMs !== closureRow.expiry.fixedDeadline.epochMs ||
      closureReceipt.expiry.fixedDeadline.observationId !==
        closureRow.expiry.fixedDeadline.observationId ||
      closureReceipt.expiry.observedAt.epochMs !== closureRow.expiry.observedAt.epochMs ||
      closureReceipt.expiry.observedAt.observationId !==
        closureRow.expiry.observedAt.observationId ||
      history.candidateId !== candidate.candidateId ||
      history.candidateSequence !== candidate.candidateSequence ||
      history.candidateCreateCommitAttemptId !== candidate.candidateCreateCommitAttemptId ||
      history.lastMutation.mutationKind !== "expire-candidate"
    )
      return { kind: "unknown" };

    const expiryMarkerRows = await this.readAuthorityRows(
      context,
      {
        kind: "commit-attempt",
        scopeKey: this.authority.scopeKey,
        commitAttemptId: history.lastMutation.commitAttemptId,
      },
      commandRetirements,
    );

    if (!expiryMarkerRows) return { kind: "unavailable" };
    if (expiryMarkerRows.rows.length === 0) return { kind: "pending" };
    const expiryMarkerValue = expiryMarkerRows.rows[0];

    if (
      expiryMarkerRows.rows.length !== 1 ||
      !expiryMarkerValue ||
      !staticAuthorityPayloadCodec.isCommitAttemptRow(expiryMarkerValue)
    )
      return { kind: "unknown" };

    const expiryMarker = expiryMarkerValue;

    if (
      expiryMarkerRows.fence !== closureRead.fence ||
      expiryMarker.scopeKey !== this.authority.scopeKey ||
      expiryMarker.commitAttemptId !== history.lastMutation.commitAttemptId
    )
      return { kind: "pending" };

    if (expiryMarker.status === "prepared") return { kind: "pending" };
    const expiryPlanRead = await this.readStoredAuthorityCommitPlan(
      context,
      history.lastMutation.commitAttemptId,
      commandRetirements,
    );

    if (expiryPlanRead.kind === "unavailable") return { kind: "unavailable" };
    if (expiryPlanRead.kind === "mismatch") return { kind: "unknown" };
    if (expiryPlanRead.kind !== "complete") return { kind: "pending" };

    if (
      expiryPlanRead.content.kind !== "transition" ||
      expiryPlanRead.content.plan.kind !== "expire-unaccepted-candidate" ||
      expiryPlanRead.content.transitionId !== expiryMarker.transitionId ||
      !sameRef(expiryPlanRead.ref, expiryMarker.plan) ||
      expiryPlanRead.content.plan.candidateId !== candidate.candidateId ||
      expiryPlanRead.content.plan.commitAttemptId !== history.lastMutation.commitAttemptId ||
      expiryPlanRead.content.plan.mutationSequence !== history.lastMutation.mutationSequence ||
      expiryPlanRead.content.plan.expectedCandidateVersion !==
        history.lastMutation.priorCandidateVersion ||
      !sameRef(expiryPlanRead.content.plan.initialization, closureRow.initialization) ||
      !sameRef(
        expiryPlanRead.content.plan.regenerationRequestAnchor,
        payload.regenerationRequestAnchor.ref,
      ) ||
      expiryPlanRead.content.plan.fixedDeadline === null ||
      !sameInstant(expiryPlanRead.content.plan.fixedDeadline, closureRow.expiry.fixedDeadline) ||
      !sameInstant(expiryPlanRead.content.plan.expiry.observedAt, closureRow.expiry.observedAt)
    )
      return { kind: "unknown" };

    const expiryResolution = await this.readAuthorityCommitMarker(
      context,
      expiryPlanRead.content,
      expiryPlanRead.ref,
      commandRetirements,
    );

    if (expiryResolution.kind === "unavailable") return { kind: "unavailable" };

    if (
      expiryResolution.kind !== "applied" ||
      expiryResolution.marker.rowVersion !== expiryMarker.rowVersion
    )
      return {
        kind:
          expiryResolution.kind === "unknown" || expiryResolution.kind === "mismatch"
            ? "unknown"
            : "pending",
      };

    const expiryMutation = expiryResolution.receipt;

    if (
      !("mutationKind" in expiryMutation) ||
      expiryMutation.mutationKind !== "expire-candidate" ||
      expiryMutation.candidateId !== candidate.candidateId ||
      expiryMutation.mutationSequence !== history.lastMutation.mutationSequence ||
      expiryMarker.transitionId !== history.lastMutation.transitionId ||
      expiryMutation.candidateRowVersion !== history.candidateRowVersion ||
      expiryMutation.commitAttemptId !== history.lastMutation.commitAttemptId ||
      expiryMutation.transitionId !== history.lastMutation.transitionId ||
      !sameRef(expiryMutation.plan, expiryMarker.plan) ||
      expiryMutation.exactPlanDigest !== expiryMarker.exactPlanDigest ||
      !expiryMutation.expiry ||
      !sameRef(expiryMutation.expiry.initialization, closureRow.expiry.initialization) ||
      expiryMutation.expiry.operationId !== closureRow.expiry.operationId ||
      expiryMutation.expiry.fixedDeadline.epochMs !== closureRow.expiry.fixedDeadline.epochMs ||
      expiryMutation.expiry.fixedDeadline.observationId !==
        closureRow.expiry.fixedDeadline.observationId ||
      expiryMutation.expiry.observedAt.epochMs !== closureRow.expiry.observedAt.epochMs ||
      expiryMutation.expiry.observedAt.observationId !== closureRow.expiry.observedAt.observationId
    )
      return { kind: "unknown" };

    const terminalClosureRow: RuntimeApi.CandidateInitializationClosureRow & {
      readonly disposition: "candidate-expired";
      readonly candidateHistory: RuntimeApi.CandidateHistoryLink;
    } = {
      ...closureRow,
      disposition: "candidate-expired",
      candidateHistory: history,
    };
    const closure: RuntimeApi.ExpiredCandidateInitializationClosureReceipt = {
      row: terminalClosureRow,
      receipt: closureReceipt,
    };

    return {
      kind: "complete",
      receipt: {
        initialization: closureRow.initialization,
        closure,
        expiryMutation,
        wakeRetirement: null,
        terminalCandidate: history,
      },
    };
  }

  private async finishSqsDeliveryAfterTerminal(
    context: ActualContext,
    delivery: RuntimeApi.ReceivedDelivery,
    terminalReceipt: RuntimeApi.CandidateTerminalReceipt,
    operationId: RuntimeApi.OperationId | null,
    attemptId: RuntimeApi.AttemptId | null,
    commandRetirements: Promise<void>[],
  ): Promise<AuthorityJobSettlement> {
    const expiry = terminalReceipt.expiryMutation.expiry;

    if (!expiry || (operationId !== null && operationId !== expiry.operationId))
      return this.unresolved("sqs", "unknown", operationId, attemptId);

    const built = staticAuthorityPolicy.buildDeliveryDecisionPlan({
      context,
      delivery,
      terminalReceipt,
      successorWakeEvidence: null,
    });

    if (built.kind !== "ready") return this.unresolved("sqs", "unknown", operationId, attemptId);

    const invocation = this.authority.finishDelivery(context, { delivery, plan: built.plan });

    commandRetirements.push(invocation.retired);
    const response = await invocation.result;
    const result = response;

    if (
      result.kind === "finished" &&
      result.deliveryId === built.plan.deliveryId &&
      attemptId !== null
    ) {
      const settled: ProviderJobResult = { kind: "ack-sqs", deliveryId: built.plan.deliveryId };

      return {
        kind: "settled",
        operationId: expiry.operationId,
        attemptId,
        initial: null,
        latest: null,
        result: settled,
      };
    }

    if (result.kind === "retained-for-retry")
      return this.unresolved("sqs", "pending", operationId, attemptId);

    return this.unresolved("sqs", "unknown", operationId, attemptId);
  }

  private async readOperationState(
    context: ActualContext,
    operationId: RuntimeApi.OperationId,
    commandRetirements: Promise<void>[],
  ): Promise<
    | { readonly kind: "operation"; readonly operation: RuntimeApi.OperationRow }
    | { readonly kind: "absent" | "unknown" | "unavailable" }
  > {
    const read = await this.readAuthorityRows(
      context,
      { kind: "operation", scopeKey: this.authority.scopeKey, operationId },
      commandRetirements,
    );

    if (!read) return { kind: "unavailable" };
    if (read.rows.length === 0) return { kind: "absent" };
    const operation = read.rows[0];

    if (
      read.rows.length !== 1 ||
      !operation ||
      !isOperationRow(operation, this.authority.scopeKey, operationId)
    )
      return { kind: "unknown" };

    return { kind: "operation", operation };
  }

  private async finishSqsDeliveryAfterTransition(
    context: ActualContext,
    delivery: RuntimeApi.ReceivedDelivery,
    terminalReceipt: RuntimeApi.TransitionReceipt,
    operationId: RuntimeApi.OperationId,
    attemptId: RuntimeApi.AttemptId,
    initial: RuntimeApi.FrozenOutcomeSetRef | null,
    latest: RuntimeApi.LatestOutcomeRow | null,
    commandRetirements: Promise<void>[],
  ): Promise<AuthorityJobSettlement> {
    const built = staticAuthorityPolicy.buildDeliveryDecisionPlan({
      context,
      delivery,
      terminalReceipt,
      successorWakeEvidence: null,
    });

    if (built.kind !== "ready") return this.unresolved("sqs", "unknown", operationId, attemptId);
    const invocation = this.authority.finishDelivery(context, { delivery, plan: built.plan });

    commandRetirements.push(invocation.retired);
    let response: Awaited<typeof invocation.result>;

    try {
      response = await invocation.result;
      await invocation.retired;
    } catch {
      return this.unresolved("sqs", "unavailable", operationId, attemptId);
    }

    if (response.kind === "finished" && response.deliveryId === built.plan.deliveryId)
      return {
        kind: "settled",
        operationId,
        attemptId,
        initial,
        latest,
        result: { kind: "ack-sqs", deliveryId: built.plan.deliveryId },
      };

    if (response.kind === "retained-for-retry")
      return this.unresolved("sqs", "pending", operationId, attemptId);

    return this.unresolved("sqs", "unknown", operationId, attemptId);
  }

  private async finishRequiredInvalidationPurge(
    context: ActualContext,
    delivery: RuntimeApi.ReceivedDelivery | null,
    operationId: RuntimeApi.OperationId,
    attemptId: RuntimeApi.AttemptId,
    commandRetirements: Promise<void>[],
    knownActivation?: {
      readonly plan: RuntimeApi.AuthorityCommitPlan;
      readonly receipt: RuntimeApi.TransitionReceipt;
    },
    membership?: RuntimeApi.WakeMembership,
  ): Promise<AuthorityJobSettlement | AlarmWakeSettlement> {
    const provider = delivery === null ? "alarm" : "sqs";

    if (this.configuration.resources.provider === "vercel")
      return this.unresolved(provider, "pending", operationId, attemptId);

    const currentState = await this.readOperationState(context, operationId, commandRetirements);

    if (currentState.kind !== "operation")
      return this.unresolved(
        provider,
        currentState.kind === "absent" ? "pending" : currentState.kind,
        operationId,
        attemptId,
      );

    const accepted = await this.readAcceptedAttemptDeadline(
      context,
      currentState.operation,
      attemptId,
      commandRetirements,
    );

    if (accepted.kind !== "ready")
      return this.unresolved(
        provider,
        accepted.kind === "unavailable" ? "unavailable" : "pending",
        operationId,
        attemptId,
      );

    const operation = accepted.operation;
    const attempt = accepted.attempt;

    if (
      operation.operationKind !== "invalidate" ||
      operation.requiredPurge !== "required" ||
      operation.invalidationPurgePlan === null
    )
      return this.unresolved(provider, "unknown", operationId, attemptId);

    const canonicalRead = await this.readPayload(
      context,
      operation.canonicalIntent,
      commandRetirements,
    );
    const manifestRead = await this.readPayload(
      context,
      operation.selectorManifest,
      commandRetirements,
    );

    if (!canonicalRead || !manifestRead)
      return this.unresolved(provider, "unavailable", operationId, attemptId);

    if (
      canonicalRead.kind !== "canonical-intent" ||
      manifestRead.kind !== "selector-manifest" ||
      canonicalRead.content.operationKind !== "invalidate" ||
      canonicalRead.content.requiredPurge !== "required" ||
      !sameFreshness(operation.freshness, canonicalRead.content.freshness) ||
      !sameRef(canonicalRead.content.selectorManifest, operation.selectorManifest)
    )
      return this.unresolved(provider, "unknown", operationId, attemptId);

    const pendingIntentRead = await this.readAuthorityRows(
      context,
      {
        kind: "pending-intents",
        scopeKey: this.authority.scopeKey,
      },
      commandRetirements,
    );
    const progressRead = await this.readAuthorityRows(
      context,
      {
        kind: "selector-materialization-progress",
        scopeKey: this.authority.scopeKey,
        operationId,
        selectorSetId: manifestRead.content.selectorSetId,
      },
      commandRetirements,
    );
    const fenceRead = await this.readAuthorityRows(
      context,
      {
        kind: "scope-fence",
        scopeKey: this.authority.scopeKey,
      },
      commandRetirements,
    );

    if (!pendingIntentRead || !progressRead || !fenceRead)
      return this.unresolved(provider, "unavailable", operationId, attemptId);

    const fenceRow = fenceRead.rows[0];

    if (fenceRead.rows.length !== 1 || !fenceRow || !isScopeFenceRow(fenceRow))
      return this.unresolved(provider, "unknown", operationId, attemptId);

    const activeIntents = pendingIntentRead.rows.filter(
      (row): row is RuntimeApi.EffectiveIntentRow =>
        staticAuthorityPayloadCodec.isEffectiveIntentRow(row),
    );
    const matchingIntents = activeIntents.filter(
      (row) => row.operationId === operationId && sameRef(row.manifest, operation.selectorManifest),
    );
    const progressRows = progressRead.rows.filter(
      (row): row is RuntimeApi.SelectorMaterializationProgressRow =>
        staticAuthorityPayloadCodec.isSelectorMaterializationProgressRow(row),
    );
    const matchingIntent = matchingIntents[0];
    const progress = progressRows[0];

    if (
      matchingIntents.length !== 1 ||
      !matchingIntent ||
      progressRows.length !== 1 ||
      !progress ||
      progressRead.rows.length !== 1 ||
      fenceRow.fence !== fenceRead.fence ||
      fenceRead.fence !== accepted.fence ||
      pendingIntentRead.fence !== fenceRead.fence ||
      progressRead.fence !== fenceRead.fence ||
      matchingIntent.requiredPurge !== "required" ||
      matchingIntent.indexState !== "active" ||
      progress.operationId !== operationId ||
      progress.selectorSetId !== manifestRead.content.selectorSetId ||
      progress.manifestDigest !== manifestRead.content.canonicalDigest ||
      progress.coveredCount !== manifestRead.content.count ||
      progress.nextSequence !== manifestRead.content.count + 1
    )
      return this.unresolved(provider, "pending", operationId, attemptId);

    const admissionPlanRead = await this.readPayload(
      context,
      operation.invalidationPurgePlan,
      commandRetirements,
    );

    if (!admissionPlanRead) return this.unresolved(provider, "unavailable", operationId, attemptId);

    if (
      admissionPlanRead.kind !== "authority-commit-plan" ||
      admissionPlanRead.content.kind !== "admission" ||
      !sameRef(admissionPlanRead.ref, operation.invalidationPurgePlan) ||
      admissionPlanRead.content.scopeKey !== this.authority.scopeKey ||
      admissionPlanRead.content.plan.operationId !== operationId ||
      admissionPlanRead.content.plan.invalidationPurgeCapture === null
    )
      return this.unresolved(provider, "unknown", operationId, attemptId);

    const admissionMarker = await this.readAuthorityCommitMarker(
      context,
      admissionPlanRead.content,
      admissionPlanRead.ref,
      commandRetirements,
    );

    if (admissionMarker.kind === "unavailable")
      return this.unresolved(provider, "unavailable", operationId, attemptId);

    if (admissionMarker.kind !== "applied")
      return this.unresolved(
        provider,
        admissionMarker.kind === "prepared" || admissionMarker.kind === "absent"
          ? "pending"
          : "unknown",
        operationId,
        attemptId,
      );

    if (
      admissionMarker.marker.status !== "applied" ||
      !("candidateMutation" in admissionMarker.receipt) ||
      admissionMarker.receipt.candidateMutation === null ||
      admissionMarker.receipt.operationId !== operationId ||
      !sameRef(admissionMarker.receipt.plan, admissionPlanRead.ref)
    )
      return this.unresolved(provider, "unknown", operationId, attemptId);

    const acceptedAdmissionReceipt = admissionMarker.receipt;
    const admissionPlan = admissionPlanRead.content;
    let acceptedOperationClock: {
      readonly ref: RuntimeApi.AcceptedClockBindingRef;
      readonly content: RuntimeApi.AcceptedClockBinding;
    };

    if (attempt.kind === "initial") {
      const binding = admissionPlan.plan.acceptedClockBinding;

      if (
        binding.operationId !== operationId ||
        binding.attemptId !== attemptId ||
        operation.acceptedClockBinding.attemptId !== attemptId ||
        attempt.clock.operationId !== operationId ||
        attempt.clock.attemptId !== attemptId ||
        !sameInstant(attempt.clock.acceptedAt, binding.acceptedAt) ||
        !sameInstant(attempt.clock.fixedDeadline, binding.fixedDeadline) ||
        attempt.clock.durableRowVersion !== operation.acceptedClockBinding.durableRowVersion ||
        !sameInstant(operation.acceptedClockBinding.acceptedAt, binding.acceptedAt) ||
        !sameInstant(operation.acceptedClockBinding.fixedDeadline, binding.fixedDeadline)
      )
        return this.unresolved(provider, "unknown", operationId, attemptId);

      acceptedOperationClock = { ref: attempt.clock, content: binding };
    } else {
      const binding = staticAuthorityPolicy.makeRecoveryAcceptedClockBinding({
        original: admissionPlan.plan.acceptedClockBinding,
        operationId,
        attemptId,
        acceptedAt: attempt.clock.acceptedAt,
      });

      if (
        !binding ||
        binding.operationId !== operationId ||
        binding.attemptId !== attemptId ||
        binding.source !== "recovery-admission" ||
        !sameInstant(binding.acceptedAt, attempt.clock.acceptedAt) ||
        !sameInstant(binding.fixedDeadline, attempt.clock.fixedDeadline) ||
        attempt.clock.operationId !== operationId ||
        attempt.clock.attemptId !== attemptId ||
        operation.activeRecoveryAttempt !== attemptId
      )
        return this.unresolved(provider, "unknown", operationId, attemptId);

      acceptedOperationClock = { ref: attempt.clock, content: binding };
    }

    const finalizedTagFacts = null;
    const projectionInput: Parameters<
      typeof staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects
    >[0] = {
      operation,
      attempt,
      canonicalIntentRef: operation.canonicalIntent,
      canonicalIntent: canonicalRead.content,
      acceptedAdmissionPlanRef: operation.invalidationPurgePlan,
      acceptedAdmissionPlan: admissionPlan,
      acceptedAdmissionReceipt,
      acceptedOperationClock,
      finalizedTagFacts,
      configuration: this.configuration,
    };
    const expectedEffects =
      await staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects(projectionInput);

    if (expectedEffects.kind !== "complete")
      return this.unresolved(provider, "unknown", operationId, attemptId);

    let activationPlan: RuntimeApi.AuthorityCommitPlan;
    let activationReceipt: RuntimeApi.TransitionReceipt;

    if (knownActivation) {
      activationPlan = knownActivation.plan;
      activationReceipt = knownActivation.receipt;
    } else {
      const recoveredActivation = await this.readInvalidationSelectorActivationEvidence(
        context,
        operationId,
        operation.selectorManifest,
        manifestRead.content,
        progress,
        fenceRow.fence,
        commandRetirements,
      );

      if (recoveredActivation.kind !== "ready")
        return this.unresolved(provider, recoveredActivation.kind, operationId, attemptId);

      activationPlan = recoveredActivation.plan;
      activationReceipt = recoveredActivation.receipt;
    }

    if (expectedEffects.effects.length === 0) {
      return this.completeRequiredInvalidationPurge(
        context,
        delivery,
        operation,
        attempt,
        projectionInput,
        activationPlan,
        activationReceipt,
        commandRetirements,
        membership,
      );
    }

    for (const expectedEffect of expectedEffects.effects) {
      const latestOperationState = await this.readOperationState(
        context,
        operationId,
        commandRetirements,
      );

      if (latestOperationState.kind !== "operation")
        return this.unresolved(
          provider,
          latestOperationState.kind === "absent" ? "pending" : latestOperationState.kind,
          operationId,
          attemptId,
        );

      const latestAttemptSource = await this.readAcceptedAttemptDeadline(
        context,
        latestOperationState.operation,
        attemptId,
        commandRetirements,
      );

      if (latestAttemptSource.kind !== "ready")
        return this.unresolved(
          provider,
          latestAttemptSource.kind === "unavailable" ? "unavailable" : "pending",
          operationId,
          attemptId,
        );

      if (
        !(await sameAuthorityData(latestAttemptSource.operation, operation)) ||
        !(await sameAuthorityData(latestAttemptSource.attempt, attempt))
      )
        return this.unresolved(provider, "pending", operationId, attemptId);

      const latestFenceRead = await this.readAuthorityStrongPage(
        context,
        {
          kind: "scope-fence",
          scopeKey: this.authority.scopeKey,
        },
        commandRetirements,
      );

      if (!latestFenceRead) return this.unresolved(provider, "unavailable", operationId, attemptId);
      const latestFenceRow = latestFenceRead.page.rows[0];

      if (
        latestFenceRead.page.rows.length !== 1 ||
        !latestFenceRow ||
        !isScopeFenceRow(latestFenceRow)
      )
        return this.unresolved(provider, "unknown", operationId, attemptId);

      if (
        latestFenceRow.fence !== latestFenceRead.page.fence ||
        latestFenceRead.page.fence !== latestAttemptSource.fence
      )
        return this.unresolved(provider, "pending", operationId, attemptId);

      const markerRead = await this.readAuthorityStrongPage(
        context,
        {
          kind: "commit-attempt",
          scopeKey: this.authority.scopeKey,
          commitAttemptId: expectedEffect.firstPreparationCommitAttemptId,
        },
        commandRetirements,
      );

      if (!markerRead) return this.unresolved(provider, "unavailable", operationId, attemptId);
      const storedPlanRead = await this.readStoredAuthorityCommitPlan(
        context,
        expectedEffect.firstPreparationCommitAttemptId,
        commandRetirements,
      );

      if (storedPlanRead.kind === "unavailable")
        return this.unresolved(provider, "unavailable", operationId, attemptId);

      if (storedPlanRead.kind === "mismatch")
        return this.unresolved(provider, "unknown", operationId, attemptId);

      const storedPlan = storedPlanRead.kind === "complete" ? storedPlanRead.content : null;
      const storedPreparationMatch =
        await staticAuthorityPolicy.matchStoredInvalidationPurgePreparation({
          projectionInput,
          currentScopeRead: latestFenceRead,
          markerRead,
          plan: storedPlan,
        });

      type Preparation = Extract<
        Awaited<ReturnType<typeof staticAuthorityPolicy.buildInvalidationPurgePreparations>>,
        { readonly kind: "ready" }
      >["preparations"][number];
      let preparation: Preparation;
      let storedPreparationStatus: "absent" | "prepared" | "applied" | "excluded" = "absent";

      if (storedPreparationMatch.kind === "matched") {
        if (
          storedPreparationMatch.plan.kind !== "transition" ||
          storedPreparationMatch.plan.plan.kind !== "prepare-external-step" ||
          storedPreparationMatch.effect.stepId !== expectedEffect.stepId ||
          !sameRef(storedPreparationMatch.effect.requestRef, expectedEffect.requestRef) ||
          storedPreparationMatch.effect.exactTargetDigest !== expectedEffect.exactTargetDigest ||
          storedPreparationMatch.effect.batchDigest !== expectedEffect.batchDigest
        )
          return this.unresolved(provider, "unknown", operationId, attemptId);

        preparation = {
          provider: storedPreparationMatch.effect.provider,
          exactTargets: storedPreparationMatch.effect.exactTargets,
          batchDigest: storedPreparationMatch.effect.batchDigest,
          stepId: storedPreparationMatch.effect.stepId,
          callerReference: storedPreparationMatch.effect.callerReference,
          requestRef: storedPreparationMatch.effect.requestRef,
          requestBytes: storedPreparationMatch.effect.requestBytes,
          exactTargetDigest: storedPreparationMatch.effect.exactTargetDigest,
          plan: storedPreparationMatch.plan.plan,
        };
        storedPreparationStatus = storedPreparationMatch.marker.status;
      } else if (storedPreparationMatch.kind === "absent") {
        const preparationClock = clockObservation();

        if (preparationClock.observedAt >= acceptedOperationClock.content.fixedDeadline.epochMs)
          continue;

        const batchBuild: Awaited<
          ReturnType<typeof staticAuthorityPolicy.buildInvalidationPurgePreparations>
        > = await staticAuthorityPolicy.buildInvalidationPurgePreparations({
          operation: latestAttemptSource.operation,
          attempt: latestAttemptSource.attempt,
          canonicalIntentRef: latestAttemptSource.operation.canonicalIntent,
          canonicalIntent: canonicalRead.content,
          acceptedAdmissionPlanRef: latestAttemptSource.operation.invalidationPurgePlan!,
          acceptedAdmissionPlan: admissionPlan,
          acceptedAdmissionReceipt,
          acceptedOperationClock,
          finalizedTagFacts,
          configuration: this.configuration,
          clockObservation: preparationClock,
          expectedFence: latestFenceRead.page.fence,
        });

        if (batchBuild.kind === "expired") continue;

        if (batchBuild.kind !== "ready")
          return this.unresolved(provider, "unknown", operationId, attemptId);

        const createdPreparation = batchBuild.preparations.find(
          (item) => item.stepId === expectedEffect.stepId,
        );

        if (
          !createdPreparation ||
          createdPreparation.provider !== expectedEffect.provider ||
          !sameRef(createdPreparation.requestRef, expectedEffect.requestRef) ||
          createdPreparation.exactTargetDigest !== expectedEffect.exactTargetDigest ||
          createdPreparation.batchDigest !== expectedEffect.batchDigest
        )
          return this.unresolved(provider, "unknown", operationId, attemptId);

        preparation = createdPreparation;
      } else {
        return this.unresolved(provider, "unknown", operationId, attemptId);
      }

      let requestContent: RuntimeApi.ProviderActionRequest;

      if (preparation.provider === "aws") {
        if (preparation.callerReference === null)
          return this.unresolved(provider, "unknown", operationId, attemptId);

        requestContent = {
          kind: "cdn-purge-aws",
          exactTargets: preparation.exactTargets,
          callerReference: preparation.callerReference,
          batchDigest: preparation.batchDigest,
        };
      } else if (preparation.provider === "cloudflare") {
        requestContent = {
          kind: "cdn-purge-cloudflare",
          exactTargets: preparation.exactTargets,
          stepId: preparation.stepId,
          batchDigest: preparation.batchDigest,
        };
      } else {
        requestContent = {
          kind: "cdn-purge-vercel",
          exactTargets: preparation.exactTargets,
          stepId: preparation.stepId,
          batchDigest: preparation.batchDigest,
        };
      }

      const existingRequest = await this.readPayload(
        context,
        preparation.requestRef,
        commandRetirements,
      );

      if (existingRequest) {
        if (existingRequest.kind !== "provider-request")
          return this.unresolved(provider, "unknown", operationId, attemptId);

        const requestWire = await staticAuthorityPayloadCodec.encode(
          "provider-request",
          existingRequest.content,
        );

        if (
          requestWire.digest !== preparation.requestRef.digest ||
          requestWire.bytes.byteLength !== preparation.requestRef.byteLength ||
          !sameBytes(requestWire.bytes, preparation.requestBytes) ||
          requestWire.digest !==
            (await staticAuthorityPayloadCodec.encode("provider-request", requestContent)).digest
        )
          return this.unresolved(provider, "unknown", operationId, attemptId);
      } else {
        const requestStored = await this.persistExactPayload(
          context,
          "provider-request",
          preparation.requestRef,
          requestContent,
          preparation.requestBytes,
          acceptedOperationClock.content.fixedDeadline,
          commandRetirements,
        );

        if (requestStored !== "ready")
          return this.unresolved(
            provider,
            requestStored === "unavailable" ? "unavailable" : "pending",
            operationId,
            attemptId,
          );
      }

      let stepSnapshot = await this.readPurgeStepSnapshot(
        context,
        preparation.stepId,
        commandRetirements,
      );

      if (
        stepSnapshot.kind === "unavailable" ||
        stepSnapshot.kind === "unknown" ||
        stepSnapshot.kind === "pending"
      )
        return this.unresolved(provider, stepSnapshot.kind, operationId, attemptId);

      let armedHere = false;

      if (stepSnapshot.kind === "absent") {
        if (storedPreparationStatus === "prepared") {
          if (
            storedPreparationMatch.kind !== "matched" ||
            storedPreparationMatch.plan.kind !== "transition" ||
            storedPreparationMatch.plan.plan.kind !== "prepare-external-step" ||
            storedPreparationMatch.marker.status !== "prepared"
          )
            return this.unresolved(provider, "unknown", operationId, attemptId);

          const currentScopeRead = await this.readAuthorityStrongPage(
            context,
            {
              kind: "scope-fence",
              scopeKey: this.authority.scopeKey,
            },
            commandRetirements,
          );

          if (!currentScopeRead)
            return this.unresolved(provider, "unavailable", operationId, attemptId);

          const currentScopeRow = currentScopeRead.page.rows[0];

          if (
            currentScopeRead.page.rows.length !== 1 ||
            !currentScopeRow ||
            !isScopeFenceRow(currentScopeRow)
          )
            return this.unresolved(provider, "unknown", operationId, attemptId);

          if (
            currentScopeRow.fence !== currentScopeRead.page.fence ||
            currentScopeRead.page.fence < storedPreparationMatch.plan.plan.expectedFence ||
            (currentScopeRead.page.fence !== storedPreparationMatch.plan.plan.expectedFence &&
              storedPreparationMatch.plan.plan.address.phase !== "initial")
          )
            return this.unresolved(provider, "pending", operationId, attemptId);

          const preparationClock = clockObservation();

          if (preparationClock.observedAt < acceptedOperationClock.content.fixedDeadline.epochMs) {
            if (currentScopeRead.page.fence !== storedPreparationMatch.plan.plan.expectedFence)
              return this.unresolved(provider, "pending", operationId, attemptId);

            const resumedPreparation = await this.executeAuthorityTransition(
              context,
              storedPreparationMatch.plan.plan,
              { kind: "none" },
              acceptedOperationClock.content.fixedDeadline,
              null,
              commandRetirements,
            );
            const preparationMarker = await this.readAuthorityCommitMarker(
              context,
              storedPreparationMatch.plan,
              storedPreparationMatch.marker.plan,
              commandRetirements,
            );

            if (preparationMarker.kind === "unavailable")
              return this.unresolved(provider, "unavailable", operationId, attemptId);

            if (preparationMarker.kind === "unknown" || preparationMarker.kind === "mismatch")
              return this.unresolved(provider, "unknown", operationId, attemptId);

            const resumedStep = await this.readPurgeStepSnapshot(
              context,
              preparation.stepId,
              commandRetirements,
            );

            if (resumedStep.kind === "unavailable")
              return this.unresolved(provider, "unavailable", operationId, attemptId);

            if (resumedStep.kind === "unknown")
              return this.unresolved(provider, "unknown", operationId, attemptId);

            if (preparationMarker.kind === "applied") {
              if (resumedStep.kind !== "ready")
                return this.unresolved(provider, "pending", operationId, attemptId);

              storedPreparationStatus = "applied";
              stepSnapshot = resumedStep;
            } else if (preparationMarker.kind === "excluded") {
              if (resumedStep.kind === "pending")
                return this.unresolved(provider, "pending", operationId, attemptId);

              if (resumedStep.kind !== "absent")
                return this.unresolved(provider, "unknown", operationId, attemptId);

              if (
                clockObservation().observedAt >=
                acceptedOperationClock.content.fixedDeadline.epochMs
              )
                continue;

              return this.unresolved(provider, "pending", operationId, attemptId);
            } else {
              return this.unresolved(
                provider,
                resumedPreparation.kind === "unavailable"
                  ? "unavailable"
                  : resumedPreparation.kind === "unknown" ||
                      resumedPreparation.kind === "mismatch" ||
                      resumedPreparation.kind === "conflict"
                    ? "unknown"
                    : "pending",
                operationId,
                attemptId,
              );
            }
          } else {
            const exclusionDispatch = await this.dispatchAuthorityTransition(
              context,
              storedPreparationMatch.plan,
              storedPreparationMatch.marker.plan,
              storedPreparationMatch.marker,
              "exclude",
              { kind: "none" },
              commandRetirements,
            );
            const exclusionMarker = await this.readAuthorityCommitMarker(
              context,
              storedPreparationMatch.plan,
              storedPreparationMatch.marker.plan,
              commandRetirements,
            );

            if (exclusionMarker.kind === "unavailable")
              return this.unresolved(provider, "unavailable", operationId, attemptId);

            if (exclusionMarker.kind === "unknown" || exclusionMarker.kind === "mismatch")
              return this.unresolved(provider, "unknown", operationId, attemptId);

            const rejoinedStep = await this.readPurgeStepSnapshot(
              context,
              preparation.stepId,
              commandRetirements,
            );

            if (rejoinedStep.kind === "unavailable")
              return this.unresolved(provider, "unavailable", operationId, attemptId);

            if (rejoinedStep.kind === "unknown")
              return this.unresolved(provider, "unknown", operationId, attemptId);

            if (exclusionMarker.kind === "excluded") {
              if (rejoinedStep.kind === "pending")
                return this.unresolved(provider, "pending", operationId, attemptId);

              if (rejoinedStep.kind !== "absent")
                return this.unresolved(provider, "unknown", operationId, attemptId);

              continue;
            }

            if (exclusionMarker.kind === "applied") {
              if (rejoinedStep.kind !== "ready")
                return this.unresolved(provider, "pending", operationId, attemptId);

              storedPreparationStatus = "applied";
              stepSnapshot = rejoinedStep;
            } else {
              return this.unresolved(
                provider,
                exclusionDispatch.kind === "unavailable"
                  ? "unavailable"
                  : exclusionDispatch.kind === "mismatch"
                    ? "unknown"
                    : "pending",
                operationId,
                attemptId,
              );
            }
          }
        }

        if (stepSnapshot.kind === "absent") {
          if (storedPreparationStatus === "excluded") {
            if (
              clockObservation().observedAt >= acceptedOperationClock.content.fixedDeadline.epochMs
            )
              continue;

            return this.unresolved(provider, "pending", operationId, attemptId);
          }

          if (storedPreparationStatus === "applied")
            return this.unresolved(provider, "unknown", operationId, attemptId);

          const prepared = await this.executeAuthorityTransition(
            context,
            preparation.plan,
            { kind: "none" },
            acceptedOperationClock.content.fixedDeadline,
            null,
            commandRetirements,
          );

          if (prepared.kind !== "applied")
            return this.unresolved(
              provider,
              prepared.kind === "unavailable"
                ? "unavailable"
                : prepared.kind === "pending" ||
                    prepared.kind === "expired" ||
                    prepared.kind === "excluded"
                  ? "pending"
                  : "unknown",
              operationId,
              attemptId,
            );

          storedPreparationStatus = "applied";
          stepSnapshot = await this.readPurgeStepSnapshot(
            context,
            preparation.stepId,
            commandRetirements,
          );

          if (stepSnapshot.kind !== "ready")
            return this.unresolved(
              provider,
              stepSnapshot.kind === "unavailable"
                ? "unavailable"
                : stepSnapshot.kind === "unknown"
                  ? "unknown"
                  : "pending",
              operationId,
              attemptId,
            );
        }
      }

      if (stepSnapshot.kind !== "ready")
        return this.unresolved(provider, "pending", operationId, attemptId);

      const step = stepSnapshot.row;

      if (storedPreparationStatus === "absent" || storedPreparationStatus === "prepared")
        return this.unresolved(provider, "pending", operationId, attemptId);

      if (step.state === "excluded") continue;

      if (
        step.stepId !== preparation.stepId ||
        step.address.operationId !== operationId ||
        step.address.attemptId !== attemptId ||
        step.address.phase !== attempt.kind ||
        step.address.action !== "cdn-purge" ||
        step.address.slot !== preparation.plan.address.slot ||
        !sameRef(step.exactRequest, preparation.requestRef) ||
        step.exactTargetDigest !== preparation.exactTargetDigest ||
        step.fixedDeadline === null ||
        !sameInstant(step.fixedDeadline, acceptedOperationClock.content.fixedDeadline)
      )
        return this.unresolved(provider, "unknown", operationId, attemptId);

      const storedPreparation = await this.readPayload(
        context,
        step.preparation.plan,
        commandRetirements,
      );

      if (!storedPreparation)
        return this.unresolved(provider, "unavailable", operationId, attemptId);

      if (
        storedPreparation.kind !== "authority-commit-plan" ||
        storedPreparation.content.kind !== "transition" ||
        storedPreparation.content.plan.kind !== "prepare-external-step" ||
        storedPreparation.content.plan.stepId !== step.stepId ||
        !sameRef(storedPreparation.content.plan.exactRequest, preparation.requestRef) ||
        storedPreparation.content.plan.exactTargetDigest !== preparation.exactTargetDigest ||
        storedPreparation.content.commitAttemptId !== step.preparation.commitAttemptId ||
        !sameRef(storedPreparation.ref, step.preparation.plan) ||
        storedPreparation.ref.digest !== step.preparation.exactPlanDigest
      )
        return this.unresolved(provider, "unknown", operationId, attemptId);

      const storedPreparationMarker = await this.readAuthorityCommitMarker(
        context,
        storedPreparation.content,
        storedPreparation.ref,
        commandRetirements,
      );

      if (storedPreparationMarker.kind === "unavailable")
        return this.unresolved(provider, "unavailable", operationId, attemptId);

      if (storedPreparationMarker.kind !== "applied")
        return this.unresolved(
          provider,
          storedPreparationMarker.kind === "prepared" || storedPreparationMarker.kind === "absent"
            ? "pending"
            : "unknown",
          operationId,
          attemptId,
        );

      if (
        storedPreparationMarker.marker.status !== "applied" ||
        !sameRef(storedPreparationMarker.receipt.plan, storedPreparation.ref)
      )
        return this.unresolved(provider, "unknown", operationId, attemptId);

      if (step.state === "prepared") {
        if (clockObservation().observedAt >= acceptedOperationClock.content.fixedDeadline.epochMs)
          continue;

        const armPlan = staticAuthorityPolicy.buildExternalStepStatePlan({
          scopeKey: this.authority.scopeKey,
          operationId,
          row: step,
          nextState: "armed",
          observedAt: observedPolicyInstant(),
          receipt: null,
          observation: null,
          expectedFence: stepSnapshot.fence,
        });

        if (!armPlan) return this.unresolved(provider, "unknown", operationId, attemptId);
        const armed = await this.executeAuthorityTransition(
          context,
          armPlan,
          { kind: "none" },
          acceptedOperationClock.content.fixedDeadline,
          null,
          commandRetirements,
        );

        if (armed.kind !== "applied")
          return this.unresolved(
            provider,
            armed.kind === "unavailable"
              ? "unavailable"
              : armed.kind === "pending" || armed.kind === "expired" || armed.kind === "excluded"
                ? "pending"
                : "unknown",
            operationId,
            attemptId,
          );

        armedHere = true;
        stepSnapshot = await this.readPurgeStepSnapshot(
          context,
          preparation.stepId,
          commandRetirements,
        );

        if (stepSnapshot.kind !== "ready" || stepSnapshot.row.state !== "armed")
          return this.unresolved(
            provider,
            stepSnapshot.kind === "unavailable"
              ? "unavailable"
              : stepSnapshot.kind === "unknown"
                ? "unknown"
                : "pending",
            operationId,
            attemptId,
          );
      }

      const recordObservation = async (
        snapshot: {
          readonly kind: "ready";
          readonly row: RuntimeApi.ExternalStepRow;
          readonly fence: RuntimeApi.FenceVersion;
        },
        observation: RuntimeApi.ProviderObservation,
      ): Promise<"ready" | "pending" | "unknown" | "unavailable"> => {
        const encoded = await staticAuthorityPayloadCodec.encode(
          "provider-observation",
          observation,
        );
        const ref: RuntimeApi.ProviderObservationRef = {
          kind: "provider-observation",
          objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
            this.authority.scopeKey,
            "provider-observation",
            encoded.digest,
          ),
          digest: encoded.digest,
          byteLength: encoded.bytes.byteLength,
        };
        const stored = await this.persistExactPayload(
          context,
          "provider-observation",
          ref,
          observation,
          encoded.bytes,
          null,
          commandRetirements,
        );

        if (stored !== "ready") return stored === "unavailable" ? "unavailable" : "pending";
        const plan = staticAuthorityPolicy.buildExternalStepStatePlan({
          scopeKey: this.authority.scopeKey,
          operationId,
          row: snapshot.row,
          nextState: "unknown",
          observedAt: observation.observedAt,
          receipt: null,
          observation: ref,
          expectedFence: snapshot.fence,
        });

        if (!plan) return "unknown";
        const committed = await this.executeAuthorityTransition(
          context,
          plan,
          { kind: "none" },
          null,
          null,
          commandRetirements,
        );

        if (committed.kind !== "applied")
          return committed.kind === "unavailable"
            ? "unavailable"
            : committed.kind === "pending" ||
                committed.kind === "expired" ||
                committed.kind === "excluded"
              ? "pending"
              : "unknown";

        const confirmed = await this.readPurgeStepSnapshot(
          context,
          preparation.stepId,
          commandRetirements,
        );

        return confirmed.kind === "ready" &&
          confirmed.row.state === "unknown" &&
          sameRef(confirmed.row.observation, ref)
          ? "ready"
          : confirmed.kind === "unavailable"
            ? "unavailable"
            : confirmed.kind === "unknown"
              ? "unknown"
              : "pending";
      };

      let outcome: RuntimeApi.ExternalStepOutcome | null = null;

      if (stepSnapshot.row.state === "observed" && stepSnapshot.row.receipt !== null) {
        outcome = await this.readPurgeStepOutcome(
          context,
          stepSnapshot.row,
          preparation,
          commandRetirements,
        );
      } else if (stepSnapshot.row.state === "unknown" && stepSnapshot.row.observation !== null) {
        outcome = await this.readPurgeStepOutcome(
          context,
          stepSnapshot.row,
          preparation,
          commandRetirements,
        );
      } else if (stepSnapshot.row.state === "armed" && armedHere) {
        const handoff = this.authority.checkHandoffAtCallsite(
          context,
          preparation.stepId,
          preparation.exactTargetDigest,
          stepSnapshot.row.rowVersion,
          stepSnapshot.fence,
          null,
          acceptedOperationClock.content.fixedDeadline,
          clockObservation(),
        );

        if (handoff.kind === "expired") {
          const recorded = await recordObservation(stepSnapshot, {
            kind: "deadline-expired-before-handoff",
            stepId: preparation.stepId,
            observedAt: handoff.checkedAt,
            deadline: handoff.deadline,
            regenerationRequestAnchor: null,
          });

          if (recorded !== "ready")
            return this.unresolved(
              provider,
              recorded === "unavailable"
                ? "unavailable"
                : recorded === "unknown"
                  ? "unknown"
                  : "pending",
              operationId,
              attemptId,
            );

          const timedOut = await this.readPurgeStepSnapshot(
            context,
            preparation.stepId,
            commandRetirements,
          );

          if (timedOut.kind !== "ready")
            return this.unresolved(
              provider,
              timedOut.kind === "unavailable"
                ? "unavailable"
                : timedOut.kind === "unknown"
                  ? "unknown"
                  : "pending",
              operationId,
              attemptId,
            );

          outcome = await this.readPurgeStepOutcome(
            context,
            timedOut.row,
            preparation,
            commandRetirements,
          );
        } else {
          const purgeInputBase = {
            stepId: preparation.stepId,
            exactRequest: preparation.requestRef,
            exactTargetDigest: preparation.exactTargetDigest,
            deadline: acceptedOperationClock.content.fixedDeadline,
            handoffCheck: handoff.check,
            exactTargets: preparation.exactTargets,
            batchDigest: preparation.batchDigest,
          };
          let purgeInvocation: ReturnType<StaticDurableAuthorityPort["purge"]>;

          if (preparation.provider === "aws") {
            if (preparation.callerReference === null)
              return this.unresolved(provider, "unknown", operationId, attemptId);

            purgeInvocation = this.authority.purge(context, {
              provider: "aws",
              ...purgeInputBase,
              callerReference: preparation.callerReference,
            });
          } else if (preparation.provider === "cloudflare") {
            purgeInvocation = this.authority.purge(context, {
              provider: "cloudflare",
              ...purgeInputBase,
            });
          } else {
            purgeInvocation = this.authority.purge(context, {
              provider: "vercel",
              ...purgeInputBase,
            });
          }

          commandRetirements.push(purgeInvocation.retired);
          let purgeResponse: Awaited<typeof purgeInvocation.result> | null = null;
          let purgeRetirementFailed = false;

          try {
            purgeResponse = await purgeInvocation.result;
          } catch {}

          try {
            await purgeInvocation.retired;
          } catch {
            purgeRetirementFailed = true;
          }

          const purgeResult = purgeResponse;

          if (purgeResult?.kind === "unknown" && purgeResult.stepId !== preparation.stepId)
            return this.unresolved(provider, "unknown", operationId, attemptId);

          if (
            purgeResult &&
            (purgeResult.kind === "accepted" || purgeResult.kind === "completed")
          ) {
            const receiptRead = await this.readPayload(
              context,
              purgeResult.receipt,
              commandRetirements,
            );

            if (
              !receiptRead ||
              receiptRead.kind !== "provider-receipt" ||
              !sameRef(receiptRead.ref, purgeResult.receipt)
            )
              return this.unresolved(provider, "unavailable", operationId, attemptId);

            const acceptedOrCompleted = await this.matchesPurgeReceipt(
              receiptRead.content,
              preparation,
            );

            if (acceptedOrCompleted === "positive") {
              const latestStep = await this.readPurgeStepSnapshot(
                context,
                preparation.stepId,
                commandRetirements,
              );

              if (latestStep.kind !== "ready")
                return this.unresolved(
                  provider,
                  latestStep.kind === "unavailable"
                    ? "unavailable"
                    : latestStep.kind === "unknown"
                      ? "unknown"
                      : "pending",
                  operationId,
                  attemptId,
                );

              if (latestStep.row.state === "armed") {
                const receiptPlan = staticAuthorityPolicy.buildExternalStepStatePlan({
                  scopeKey: this.authority.scopeKey,
                  operationId,
                  row: latestStep.row,
                  nextState: "observed",
                  observedAt: observedPolicyInstant(),
                  receipt: purgeResult.receipt,
                  observation: null,
                  expectedFence: latestStep.fence,
                });

                if (!receiptPlan)
                  return this.unresolved(provider, "unknown", operationId, attemptId);

                const recorded = await this.executeAuthorityTransition(
                  context,
                  receiptPlan,
                  { kind: "none" },
                  null,
                  null,
                  commandRetirements,
                );

                if (recorded.kind !== "applied")
                  return this.unresolved(
                    provider,
                    recorded.kind === "unavailable"
                      ? "unavailable"
                      : recorded.kind === "pending" ||
                          recorded.kind === "expired" ||
                          recorded.kind === "excluded"
                        ? "pending"
                        : "unknown",
                    operationId,
                    attemptId,
                  );
              } else {
                return this.unresolved(provider, "pending", operationId, attemptId);
              }

              const completedStep = await this.readPurgeStepSnapshot(
                context,
                preparation.stepId,
                commandRetirements,
              );

              if (completedStep.kind !== "ready")
                return this.unresolved(
                  provider,
                  completedStep.kind === "unavailable"
                    ? "unavailable"
                    : completedStep.kind === "unknown"
                      ? "unknown"
                      : "pending",
                  operationId,
                  attemptId,
                );

              outcome = await this.readPurgeStepOutcome(
                context,
                completedStep.row,
                preparation,
                commandRetirements,
              );
            } else if (acceptedOrCompleted === "failure") {
              const latestStep = await this.readPurgeStepSnapshot(
                context,
                preparation.stepId,
                commandRetirements,
              );

              if (latestStep.kind !== "ready")
                return this.unresolved(
                  provider,
                  latestStep.kind === "unavailable"
                    ? "unavailable"
                    : latestStep.kind === "unknown"
                      ? "unknown"
                      : "pending",
                  operationId,
                  attemptId,
                );

              if (latestStep.row.state !== "armed")
                return this.unresolved(provider, "pending", operationId, attemptId);

              const receiptPlan = staticAuthorityPolicy.buildExternalStepStatePlan({
                scopeKey: this.authority.scopeKey,
                operationId,
                row: latestStep.row,
                nextState: "observed",
                observedAt: observedPolicyInstant(),
                receipt: purgeResult.receipt,
                observation: null,
                expectedFence: latestStep.fence,
              });

              if (!receiptPlan) return this.unresolved(provider, "unknown", operationId, attemptId);
              const recorded = await this.executeAuthorityTransition(
                context,
                receiptPlan,
                { kind: "none" },
                null,
                null,
                commandRetirements,
              );

              if (recorded.kind !== "applied")
                return this.unresolved(
                  provider,
                  recorded.kind === "unavailable"
                    ? "unavailable"
                    : recorded.kind === "pending" ||
                        recorded.kind === "expired" ||
                        recorded.kind === "excluded"
                      ? "pending"
                      : "unknown",
                  operationId,
                  attemptId,
                );

              const failedStep = await this.readPurgeStepSnapshot(
                context,
                preparation.stepId,
                commandRetirements,
              );

              if (failedStep.kind !== "ready")
                return this.unresolved(
                  provider,
                  failedStep.kind === "unavailable"
                    ? "unavailable"
                    : failedStep.kind === "unknown"
                      ? "unknown"
                      : "pending",
                  operationId,
                  attemptId,
                );

              outcome = await this.readPurgeStepOutcome(
                context,
                failedStep.row,
                preparation,
                commandRetirements,
              );
            } else {
              const recorded = await recordObservation(stepSnapshot, {
                kind: "unknown-effect",
                stepId: preparation.stepId,
                observedAt: observedPolicyInstant(),
              });

              if (recorded !== "ready")
                return this.unresolved(
                  provider,
                  recorded === "unavailable"
                    ? "unavailable"
                    : recorded === "unknown"
                      ? "unknown"
                      : "pending",
                  operationId,
                  attemptId,
                );

              const unknownStep = await this.readPurgeStepSnapshot(
                context,
                preparation.stepId,
                commandRetirements,
              );

              if (unknownStep.kind !== "ready")
                return this.unresolved(
                  provider,
                  unknownStep.kind === "unavailable"
                    ? "unavailable"
                    : unknownStep.kind === "unknown"
                      ? "unknown"
                      : "pending",
                  operationId,
                  attemptId,
                );

              outcome = await this.readPurgeStepOutcome(
                context,
                unknownStep.row,
                preparation,
                commandRetirements,
              );
            }
          } else {
            const recorded = await recordObservation(stepSnapshot, {
              kind: "unknown-effect",
              stepId: preparation.stepId,
              observedAt: observedPolicyInstant(),
            });

            if (recorded !== "ready")
              return this.unresolved(
                provider,
                recorded === "unavailable"
                  ? "unavailable"
                  : recorded === "unknown"
                    ? "unknown"
                    : "pending",
                operationId,
                attemptId,
              );

            const unknownStep = await this.readPurgeStepSnapshot(
              context,
              preparation.stepId,
              commandRetirements,
            );

            if (unknownStep.kind !== "ready")
              return this.unresolved(
                provider,
                unknownStep.kind === "unavailable"
                  ? "unavailable"
                  : unknownStep.kind === "unknown"
                    ? "unknown"
                    : "pending",
                operationId,
                attemptId,
              );

            outcome = await this.readPurgeStepOutcome(
              context,
              unknownStep.row,
              preparation,
              commandRetirements,
            );
          }

          if (purgeRetirementFailed)
            return this.unresolved(provider, "unknown", operationId, attemptId);
        }
      } else if (
        stepSnapshot.row.state === "armed" ||
        stepSnapshot.row.state === "handoff-observed"
      ) {
        const recorded = await recordObservation(stepSnapshot, {
          kind: "unknown-effect",
          stepId: preparation.stepId,
          observedAt: observedPolicyInstant(),
        });

        if (recorded !== "ready")
          return this.unresolved(
            provider,
            recorded === "unavailable"
              ? "unavailable"
              : recorded === "unknown"
                ? "unknown"
                : "pending",
            operationId,
            attemptId,
          );

        const unknownStep = await this.readPurgeStepSnapshot(
          context,
          preparation.stepId,
          commandRetirements,
        );

        if (unknownStep.kind !== "ready")
          return this.unresolved(
            provider,
            unknownStep.kind === "unavailable"
              ? "unavailable"
              : unknownStep.kind === "unknown"
                ? "unknown"
                : "pending",
            operationId,
            attemptId,
          );

        outcome = await this.readPurgeStepOutcome(
          context,
          unknownStep.row,
          preparation,
          commandRetirements,
        );
      }

      if (!outcome) return this.unresolved(provider, "pending", operationId, attemptId);
    }

    return this.completeRequiredInvalidationPurge(
      context,
      delivery,
      operation,
      attempt,
      projectionInput,
      activationPlan,
      activationReceipt,
      commandRetirements,
      membership,
    );
  }

  private async matchesPurgeReceipt(
    receipt: RuntimeApi.ProviderReceipt,
    preparation: {
      readonly provider: "aws" | "cloudflare" | "vercel";
      readonly exactTargets: readonly string[];
      readonly batchDigest: RuntimeApi.ReadDigest;
      readonly stepId: RuntimeApi.ExternalStepId;
      readonly callerReference: string | null;
      readonly requestRef: RuntimeApi.ProviderRequestRef;
      readonly requestBytes: Uint8Array;
      readonly exactTargetDigest: RuntimeApi.ReadDigest;
      readonly plan: RuntimeApi.ExternalStepPreparationInput;
    },
  ): Promise<"positive" | "failure" | "mismatch"> {
    if (receipt.kind === "provider-failure") return "failure";
    const resources = this.configuration.resources;

    if (preparation.provider === "aws") {
      if (resources.provider !== "aws" || preparation.callerReference === null) return "mismatch";

      if (
        receipt.kind === "cdn-invalidation-accepted" &&
        receipt.distributionId === resources.cloudFrontDistributionId &&
        receipt.callerReference === preparation.callerReference &&
        receipt.batchDigest === preparation.batchDigest
      )
        return "positive";

      if (
        receipt.kind === "cdn-invalidation-completed" &&
        receipt.distributionId === resources.cloudFrontDistributionId &&
        receipt.callerReference === preparation.callerReference
      )
        return "positive";

      return "mismatch";
    }

    if (preparation.provider === "cloudflare") {
      if (resources.provider !== "cloudflare") return "mismatch";
      return receipt.kind === "cloudflare-purge-confirmed" &&
        receipt.accountId === resources.accountId &&
        receipt.stepId === preparation.stepId &&
        receipt.batchDigest === preparation.batchDigest
        ? "positive"
        : "mismatch";
    }

    if (resources.provider !== "vercel") return "mismatch";
    return receipt.kind === "vercel-purge-accepted" &&
      receipt.deploymentId === resources.deploymentId &&
      receipt.stepId === preparation.stepId &&
      receipt.batchDigest === preparation.batchDigest
      ? "positive"
      : "mismatch";
  }

  private async readPurgeStepSnapshot(
    context: ActualContext,
    stepId: RuntimeApi.ExternalStepId,
    commandRetirements: Promise<void>[],
  ): Promise<
    | {
        readonly kind: "ready";
        readonly row: RuntimeApi.ExternalStepRow;
        readonly fence: RuntimeApi.FenceVersion;
      }
    | { readonly kind: "absent" | "pending" | "unknown" | "unavailable" }
  > {
    const stepRead = await this.readAuthorityRows(
      context,
      {
        kind: "external-step",
        scopeKey: this.authority.scopeKey,
        stepId,
      },
      commandRetirements,
    );

    if (!stepRead) return { kind: "unavailable" };
    if (stepRead.rows.length > 1) return { kind: "unknown" };
    const fenceRead = await this.readAuthorityRows(
      context,
      {
        kind: "scope-fence",
        scopeKey: this.authority.scopeKey,
      },
      commandRetirements,
    );

    if (!fenceRead) return { kind: "unavailable" };
    const fenceRow = fenceRead.rows[0];

    if (fenceRead.rows.length !== 1 || !fenceRow || !isScopeFenceRow(fenceRow))
      return { kind: "unknown" };

    if (fenceRow.fence !== fenceRead.fence || stepRead.fence !== fenceRead.fence)
      return { kind: "pending" };

    if (stepRead.rows.length === 0) return { kind: "absent" };
    const stepRow = stepRead.rows[0];

    if (!stepRow || !isExternalStepRow(stepRow)) return { kind: "unknown" };
    return { kind: "ready", row: stepRow, fence: fenceRow.fence };
  }

  private async readPurgeStepOutcome(
    context: ActualContext,
    row: RuntimeApi.ExternalStepRow,
    preparation: {
      readonly provider: "aws" | "cloudflare" | "vercel";
      readonly exactTargets: readonly string[];
      readonly batchDigest: RuntimeApi.ReadDigest;
      readonly stepId: RuntimeApi.ExternalStepId;
      readonly callerReference: string | null;
      readonly requestRef: RuntimeApi.ProviderRequestRef;
      readonly requestBytes: Uint8Array;
      readonly exactTargetDigest: RuntimeApi.ReadDigest;
      readonly plan: RuntimeApi.ExternalStepPreparationInput;
    },
    commandRetirements: Promise<void>[],
  ): Promise<RuntimeApi.ExternalStepOutcome | null> {
    if (
      row.stepId !== preparation.stepId ||
      !sameRef(row.exactRequest, preparation.requestRef) ||
      row.exactTargetDigest !== preparation.exactTargetDigest
    )
      return null;

    if (row.state === "unknown" && row.observation !== null) {
      const observationRead = await this.readPayload(context, row.observation, commandRetirements);

      if (
        !observationRead ||
        observationRead.kind !== "provider-observation" ||
        !sameRef(observationRead.ref, row.observation) ||
        observationRead.content.stepId !== row.stepId
      )
        return null;

      const timedOut =
        observationRead.content.kind === "deadline-expired-before-handoff" &&
        row.fixedDeadline !== null &&
        sameInstant(observationRead.content.deadline, row.fixedDeadline);

      return {
        stepId: row.stepId,
        state: timedOut ? "timed-out" : "unknown",
        exactReceipt: null,
        exactObservation: row.observation,
      };
    }

    if (row.state !== "observed" || row.receipt === null) return null;
    const receiptRead = await this.readPayload(context, row.receipt, commandRetirements);

    if (
      !receiptRead ||
      receiptRead.kind !== "provider-receipt" ||
      !sameRef(receiptRead.ref, row.receipt)
    )
      return null;

    const classification = await this.matchesPurgeReceipt(receiptRead.content, preparation);

    if (classification === "mismatch") return null;
    return {
      stepId: row.stepId,
      state: classification === "positive" ? "confirmed-success" : "confirmed-failure",
      exactReceipt: row.receipt,
      exactObservation: null,
    };
  }

  private verifyInvalidationCoverage(
    context: ActualContext,
    delivery: RuntimeApi.ReceivedDelivery,
    operationInput: RuntimeApi.OperationRow,
    attemptId: RuntimeApi.AttemptId,
    commandRetirements: Promise<void>[],
  ): Promise<AuthorityJobSettlement>;
  private verifyInvalidationCoverage(
    context: ActualContext,
    delivery: null,
    operationInput: RuntimeApi.OperationRow,
    attemptId: RuntimeApi.AttemptId,
    commandRetirements: Promise<void>[],
    membership: RuntimeApi.WakeMembership,
  ): Promise<AuthorityJobSettlement | AlarmWakeSettlement>;
  private async verifyInvalidationCoverage(
    context: ActualContext,
    delivery: RuntimeApi.ReceivedDelivery | null,
    operationInput: RuntimeApi.OperationRow,
    attemptId: RuntimeApi.AttemptId,
    commandRetirements: Promise<void>[],
    membership?: RuntimeApi.WakeMembership,
  ): Promise<AuthorityJobSettlement | AlarmWakeSettlement> {
    const provider = delivery === null ? "alarm" : "sqs";

    for (;;) {
      if (delivery === null && !membership)
        return this.unresolved("alarm", "pending", operationInput.operationId, attemptId);

      if (operationInput.operationKind !== "invalidate")
        return this.unresolved(provider, "unknown", operationInput.operationId, attemptId);

      const attemptSource = await this.readAcceptedAttemptDeadline(
        context,
        operationInput,
        attemptId,
        commandRetirements,
      );

      if (attemptSource.kind !== "ready")
        return this.unresolved(
          provider,
          attemptSource.kind === "unavailable" ? "unavailable" : "pending",
          operationInput.operationId,
          attemptId,
        );

      const operation = attemptSource.operation;

      if (operation.operationKind !== "invalidate")
        return this.unresolved(provider, "unknown", operation.operationId, attemptId);

      const fenceBefore = await this.readAuthorityRows(
        context,
        { kind: "scope-fence", scopeKey: this.authority.scopeKey },
        commandRetirements,
      );

      if (!fenceBefore)
        return this.unresolved(provider, "unavailable", operation.operationId, attemptId);

      const fenceBeforeRow = fenceBefore.rows[0];

      if (fenceBefore.rows.length !== 1 || !fenceBeforeRow || !isScopeFenceRow(fenceBeforeRow))
        return this.unresolved(provider, "unknown", operation.operationId, attemptId);

      if (fenceBeforeRow.fence !== fenceBefore.fence)
        return this.unresolved(provider, "pending", operation.operationId, attemptId);

      const manifestRead = await this.readPayload(
        context,
        operation.selectorManifest,
        commandRetirements,
      );

      if (!manifestRead)
        return this.unresolved(provider, "unavailable", operation.operationId, attemptId);

      const manifest = manifestRead.content;

      const intentRead = await this.readAuthorityRows(
        context,
        {
          kind: "pending-intents",
          scopeKey: this.authority.scopeKey,
        },
        commandRetirements,
      );

      if (!intentRead)
        return this.unresolved(provider, "unavailable", operation.operationId, attemptId);

      const intentRows = intentRead.rows.filter((row): row is RuntimeApi.EffectiveIntentRow =>
        staticAuthorityPayloadCodec.isEffectiveIntentRow(row),
      );
      const matchingIntents = intentRows.filter(
        (intent) =>
          intent.operationId === operation.operationId &&
          sameRef(intent.manifest, operation.selectorManifest),
      );
      const intent = matchingIntents[0];

      if (matchingIntents.length !== 1 || !intent)
        return this.unresolved(provider, "pending", operation.operationId, attemptId);

      const progressRead = await this.readAuthorityRows(
        context,
        {
          kind: "selector-materialization-progress",
          scopeKey: this.authority.scopeKey,
          operationId: operation.operationId,
          selectorSetId: manifest.selectorSetId,
        },
        commandRetirements,
      );

      if (!progressRead)
        return this.unresolved(provider, "unavailable", operation.operationId, attemptId);

      const progressRows = progressRead.rows.filter(
        (row): row is RuntimeApi.SelectorMaterializationProgressRow =>
          staticAuthorityPayloadCodec.isSelectorMaterializationProgressRow(row),
      );
      const progress = progressRows[0];

      if (progressRows.length !== 1 || progressRead.rows.length !== 1 || !progress)
        return this.unresolved(provider, "pending", operation.operationId, attemptId);

      const fenceAfterReads = await this.readAuthorityRows(
        context,
        { kind: "scope-fence", scopeKey: this.authority.scopeKey },
        commandRetirements,
      );

      if (!fenceAfterReads)
        return this.unresolved(provider, "unavailable", operation.operationId, attemptId);

      const fenceAfterRow = fenceAfterReads.rows[0];

      if (fenceAfterReads.rows.length !== 1 || !fenceAfterRow || !isScopeFenceRow(fenceAfterRow))
        return this.unresolved(provider, "unknown", operation.operationId, attemptId);

      if (fenceAfterRow.fence !== fenceAfterReads.fence)
        return this.unresolved(provider, "pending", operation.operationId, attemptId);

      if (
        fenceBefore.fence !== fenceAfterReads.fence ||
        intentRead.fence !== fenceBefore.fence ||
        progressRead.fence !== fenceBefore.fence ||
        progress.operationId !== operation.operationId ||
        progress.selectorSetId !== manifest.selectorSetId
      )
        return this.unresolved(provider, "pending", operation.operationId, attemptId);

      if (intent.requiredPurge !== operation.requiredPurge)
        return this.unresolved(provider, "unknown", operation.operationId, attemptId);

      if (operation.requiredPurge === "required" && intent.indexState === "active") {
        return this.finishRequiredInvalidationPurge(
          context,
          delivery,
          operation.operationId,
          attemptId,
          commandRetirements,
          undefined,
          membership,
        );
      }

      if (intent.indexState !== "active") {
        const materialization = await this.advanceSelectorMaterialization(
          context,
          operation,
          intent,
          operation.selectorManifest,
          manifest,
          progress,
          fenceBeforeRow.fence,
          attemptSource.deadline,
          commandRetirements,
        );

        if (materialization === "applied" && delivery === null) {
          const refreshed = await this.readOperationState(
            context,
            operation.operationId,
            commandRetirements,
          );

          if (refreshed.kind !== "operation")
            return this.unresolved(
              "alarm",
              refreshed.kind === "absent" ? "pending" : refreshed.kind,
              operation.operationId,
              attemptId,
            );

          const advanced = await this.readAuthorityRows(
            context,
            {
              kind: "selector-materialization-progress",
              scopeKey: this.authority.scopeKey,
              operationId: operation.operationId,
              selectorSetId: manifest.selectorSetId,
            },
            commandRetirements,
          );

          if (!advanced)
            return this.unresolved("alarm", "unavailable", operation.operationId, attemptId);

          const rows = advanced.rows.filter(
            (row): row is RuntimeApi.SelectorMaterializationProgressRow =>
              staticAuthorityPayloadCodec.isSelectorMaterializationProgressRow(row),
          );
          const advancedProgress = rows[0];

          if (
            advanced.rows.length !== 1 ||
            rows.length !== 1 ||
            !advancedProgress ||
            advancedProgress.operationId !== operation.operationId ||
            advancedProgress.selectorSetId !== manifest.selectorSetId ||
            advancedProgress.progressVersion <= progress.progressVersion ||
            advancedProgress.coveredCount <= progress.coveredCount
          )
            return this.unresolved("alarm", "pending", operation.operationId, attemptId);

          operationInput = refreshed.operation;
          continue;
        }

        if (
          materialization === "applied" ||
          materialization === "expired" ||
          materialization === "pending"
        )
          return this.unresolved(provider, "pending", operation.operationId, attemptId);

        if (materialization === "unavailable")
          return this.unresolved(provider, "unavailable", operation.operationId, attemptId);

        if (materialization === "mismatch" || materialization === "unknown")
          return this.unresolved(provider, "unknown", operation.operationId, attemptId);
      }

      const verified = await this.authority.verifySelectors(context, {
        operationId: operation.operationId,
        selectorSetId: manifest.selectorSetId,
        manifest: operation.selectorManifest,
        expectedCount: manifest.count,
        expectedManifestDigest: progress.manifestDigest,
        expectedProgress: progress.progressVersion,
        expectedFence: fenceBeforeRow.fence,
      });

      if (verified.kind === "incomplete" || verified.kind === "conflict")
        return this.unresolved(provider, "pending", operation.operationId, attemptId);

      if (verified.kind === "unavailable")
        return this.unresolved(provider, "unavailable", operation.operationId, attemptId);

      if (verified.kind !== "verified")
        return this.unresolved(provider, "unknown", operation.operationId, attemptId);

      const activationPlan = await staticAuthorityPolicy.buildSelectorActivationPlan({
        context,
        scopeKey: this.authority.scopeKey,
        receipt: verified.receipt,
        operationId: operation.operationId,
        manifestRef: operation.selectorManifest,
        manifest,
        expectedProgress: progress.progressVersion,
        expectedFence: fenceBeforeRow.fence,
      });

      if (!activationPlan)
        return this.unresolved(provider, "unknown", operation.operationId, attemptId);

      const activation = await this.executeAuthorityTransition(
        context,
        activationPlan,
        { kind: "selector-activation", verification: verified.receipt },
        attemptSource.deadline,
        null,
        commandRetirements,
      );

      if (activation.kind === "unavailable" || activation.kind === "expired")
        return this.unresolved(provider, "unavailable", operation.operationId, attemptId);

      if (activation.kind === "mismatch" || activation.kind === "unknown")
        return this.unresolved(provider, "unknown", operation.operationId, attemptId);

      if (activation.kind !== "applied")
        return this.unresolved(provider, "pending", operation.operationId, attemptId);

      if (
        activation.plan.kind !== "transition" ||
        !("candidateMutation" in activation.receipt) ||
        activation.receipt.candidateMutation !== null
      )
        return this.unresolved(provider, "unknown", operation.operationId, attemptId);

      if (operation.requiredPurge === "required") {
        return this.finishRequiredInvalidationPurge(
          context,
          delivery,
          operation.operationId,
          attemptId,
          commandRetirements,
          { plan: activation.plan, receipt: activation.receipt },
          membership,
        );
      }

      const latestOperation = await this.readOperationState(
        context,
        operation.operationId,
        commandRetirements,
      );

      if (latestOperation.kind !== "operation")
        return this.unresolved(
          provider,
          latestOperation.kind === "absent" ? "pending" : latestOperation.kind,
          operation.operationId,
          attemptId,
        );

      const finalAttemptSource = await this.readAcceptedAttemptDeadline(
        context,
        latestOperation.operation,
        attemptId,
        commandRetirements,
      );

      if (finalAttemptSource.kind !== "ready")
        return this.unresolved(
          provider,
          finalAttemptSource.kind === "unavailable" ? "unavailable" : "pending",
          operation.operationId,
          attemptId,
        );

      const canonicalIntentRead = await this.readPayload(
        context,
        finalAttemptSource.operation.canonicalIntent,
        commandRetirements,
      );

      if (!canonicalIntentRead)
        return this.unresolved(provider, "unavailable", operation.operationId, attemptId);

      if (canonicalIntentRead.kind !== "canonical-intent")
        return this.unresolved(provider, "unknown", operation.operationId, attemptId);

      const finalIntentRead = await this.readAuthorityRows(
        context,
        {
          kind: "pending-intents",
          scopeKey: this.authority.scopeKey,
        },
        commandRetirements,
      );
      const finalProgressRead = await this.readAuthorityRows(
        context,
        {
          kind: "selector-materialization-progress",
          scopeKey: this.authority.scopeKey,
          operationId: operation.operationId,
          selectorSetId: manifest.selectorSetId,
        },
        commandRetirements,
      );
      const finalFenceRead = await this.readAuthorityRows(
        context,
        {
          kind: "scope-fence",
          scopeKey: this.authority.scopeKey,
        },
        commandRetirements,
      );

      if (!finalIntentRead || !finalProgressRead || !finalFenceRead)
        return this.unresolved(provider, "unavailable", operation.operationId, attemptId);

      const finalFenceRow = finalFenceRead.rows[0];

      if (finalFenceRead.rows.length !== 1 || !finalFenceRow || !isScopeFenceRow(finalFenceRow))
        return this.unresolved(provider, "unknown", operation.operationId, attemptId);

      const finalIntents = finalIntentRead.rows.filter(
        (row): row is RuntimeApi.EffectiveIntentRow =>
          staticAuthorityPayloadCodec.isEffectiveIntentRow(row),
      );
      const finalMatchingIntents = finalIntents.filter(
        (row) =>
          row.operationId === operation.operationId &&
          sameRef(row.manifest, operation.selectorManifest),
      );
      const finalProgressRows = finalProgressRead.rows.filter(
        (row): row is RuntimeApi.SelectorMaterializationProgressRow =>
          staticAuthorityPayloadCodec.isSelectorMaterializationProgressRow(row),
      );
      const finalMatchingIntent = finalMatchingIntents[0];
      const finalProgress = finalProgressRows[0];

      if (
        finalMatchingIntents.length !== 1 ||
        !finalMatchingIntent ||
        finalProgressRows.length !== 1 ||
        !finalProgress ||
        finalProgressRead.rows.length !== 1 ||
        finalFenceRow.fence !== finalFenceRead.fence ||
        finalFenceRead.fence !== finalAttemptSource.fence ||
        finalIntentRead.fence !== finalFenceRead.fence ||
        finalProgressRead.fence !== finalFenceRead.fence ||
        finalMatchingIntent.indexState !== "active" ||
        finalMatchingIntent.requiredPurge !== "not-required" ||
        finalProgress.operationId !== operation.operationId ||
        finalProgress.selectorSetId !== manifest.selectorSetId ||
        finalProgress.progressVersion !== progress.progressVersion ||
        finalProgress.manifestDigest !== progress.manifestDigest ||
        finalProgress.coveredCount !== manifest.count ||
        finalProgress.nextSequence !== manifest.count + 1 ||
        finalAttemptSource.operation.operationKind !== "invalidate" ||
        finalAttemptSource.operation.requiredPurge !== "not-required" ||
        finalAttemptSource.attempt.attemptId !== attemptId ||
        canonicalIntentRead.content.operationKind !== "invalidate" ||
        canonicalIntentRead.content.requiredPurge !== "not-required" ||
        !sameFreshness(
          finalAttemptSource.operation.freshness,
          canonicalIntentRead.content.freshness,
        )
      )
        return this.unresolved(provider, "pending", operation.operationId, attemptId);

      const settlement = await staticAuthorityPolicy.buildNoPurgeInvalidationSettlement({
        operation: finalAttemptSource.operation,
        attempt: finalAttemptSource.attempt,
        canonicalIntentRef: finalAttemptSource.operation.canonicalIntent,
        canonicalIntent: canonicalIntentRead.content,
        activationPlan: activation.plan,
        activationReceipt: activation.receipt,
        settledAt: observedPolicyInstant(),
      });

      if (settlement.kind !== "ready")
        return this.unresolved(provider, "unknown", operation.operationId, attemptId);

      if (
        settlement.plan.kind !== "settle-initial" &&
        settlement.plan.kind !== "settle-recovery" &&
        settlement.plan.kind !== "timeout-attempt"
      )
        return this.unresolved(provider, "unknown", operation.operationId, attemptId);

      let outcomeWire: { readonly digest: RuntimeApi.ReadDigest; readonly bytes: Uint8Array };

      try {
        outcomeWire = await staticAuthorityPayloadCodec.encode(
          "frozen-outcomes",
          settlement.outcomes,
        );
      } catch {
        return this.unresolved(provider, "unknown", operation.operationId, attemptId);
      }

      if (
        outcomeWire.digest !== settlement.outcomesRef.digest ||
        outcomeWire.bytes.byteLength !== settlement.outcomesRef.byteLength
      )
        return this.unresolved(provider, "unknown", operation.operationId, attemptId);

      const outcomesStored = await this.persistExactPayload(
        context,
        "frozen-outcomes",
        settlement.outcomesRef,
        settlement.outcomes,
        outcomeWire.bytes,
        finalAttemptSource.deadline,
        commandRetirements,
      );

      if (outcomesStored !== "ready")
        return this.unresolved(
          provider,
          outcomesStored === "unavailable" ? "unavailable" : "pending",
          operation.operationId,
          attemptId,
        );

      let alarmEffect: RuntimeApi.DoAlarmApplyEffect | null = null;

      if (delivery === null) {
        if (!membership)
          return this.unresolved("alarm", "unknown", operation.operationId, attemptId);

        const snapshot = await this.readCloudflareWakeSnapshot(context, commandRetirements);

        if (snapshot.kind === "failure") return snapshot.settlement;
        const matches = snapshot.pages
          .flatMap((entry) => entry.page.rows)
          .filter((row) => sameWakeMembership(row, membership));

        if (matches.length !== 1)
          return this.unresolved("alarm", "pending", operation.operationId, attemptId);

        const current = matches[0]!;
        const handoff = await this.authority.issuePersistedAlarmProof(
          context,
          current,
          snapshot.scheduleBefore.row,
          commandRetirements,
        );
        const built = await staticAuthorityPolicy.buildWakeSettlementEffect({
          context,
          handoff,
          membership: current,
          settlement: settlement.plan,
          scopeKey: this.authority.scopeKey,
          expectedFence: snapshot.scheduleBefore.fence,
          scheduleBefore: snapshot.scheduleBefore,
          pages: snapshot.pages,
          scheduleAfter: snapshot.scheduleAfter,
        });

        if (built.kind !== "ready")
          return this.unresolved("alarm", "pending", operation.operationId, attemptId);

        alarmEffect = built.effect;
      }

      const settled = await this.executeAuthorityTransition(
        context,
        settlement.plan,
        { kind: "none" },
        finalAttemptSource.deadline,
        null,
        commandRetirements,
        undefined,
        alarmEffect,
      );

      if (settled.kind !== "applied")
        return this.unresolved(
          provider,
          settled.kind === "unavailable"
            ? "unavailable"
            : settled.kind === "pending" ||
                settled.kind === "expired" ||
                settled.kind === "excluded"
              ? "pending"
              : "unknown",
          operation.operationId,
          attemptId,
        );

      if (!("candidateMutation" in settled.receipt) || settled.receipt.candidateMutation !== null)
        return this.unresolved(provider, "unknown", operation.operationId, attemptId);

      if (delivery === null) {
        if (
          !alarmEffect ||
          settled.plan.kind !== "transition" ||
          settled.plan.doAlarmEffect === null ||
          (await staticAuthorityPayloadCodec.digestValue(settled.plan.doAlarmEffect)) !==
            (await staticAuthorityPayloadCodec.digestValue(alarmEffect))
        )
          return this.unresolved("alarm", "unknown", operation.operationId, attemptId);

        return { kind: "wake-settled", receipt: settled.receipt, effect: alarmEffect };
      }

      return this.finishSqsDeliveryAfterTransition(
        context,
        delivery,
        settled.receipt,
        operation.operationId,
        attemptId,
        settlement.plan.projection.operation.nextInitialSettlement,
        settlement.plan.projection.operation.nextLatestOutcome,
        commandRetirements,
      );
    }
  }

  private async executeAuthorityTransition(
    context: ActualContext,
    draft: Exclude<
      Parameters<typeof staticAuthorityPolicy.sealAuthorityTransitionCommitPlan>[0]["plan"],
      { readonly kind: "finish-delivery" }
    >,
    capabilities: RuntimeApi.AuthorityCommitCapabilities,
    deadline: RuntimeApi.PolicyInstant | null,
    regenerationRequestAnchor: RuntimeApi.RegenerationRequestAnchorRef | null,
    commandRetirements: Promise<void>[],
    prepareDependency?: () => Promise<"ready" | "expired" | "unavailable">,
    doAlarmEffect?: RuntimeApi.DoAlarmApplyEffect | null,
  ): Promise<
    | {
        readonly kind: "applied";
        readonly plan: RuntimeApi.AuthorityCommitPlan;
        readonly planRef: RuntimeApi.SealedPayloadRef<"authority-commit-plan">;
        readonly receipt: RuntimeApi.TransitionReceipt | RuntimeApi.CandidateMutationReceipt;
      }
    | {
        readonly kind: "excluded";
        readonly plan: RuntimeApi.AuthorityCommitPlan;
        readonly planRef: RuntimeApi.SealedPayloadRef<"authority-commit-plan">;
        readonly marker: RuntimeApi.CommitAttemptRow;
        readonly receipt: RuntimeApi.CommitExclusionReceipt;
      }
    | { readonly kind: "pending" | "unknown" | "unavailable" | "conflict" | "mismatch" | "expired" }
  > {
    let candidate: Awaited<
      ReturnType<typeof staticAuthorityPolicy.sealAuthorityTransitionCommitPlan>
    >;

    try {
      candidate = await staticAuthorityPolicy.sealAuthorityTransitionCommitPlan({
        scopeKey: this.authority.scopeKey,
        plan: draft,
        exclusionReason: "conditional-resolution",
        doAlarmEffect: doAlarmEffect ?? null,
      });
    } catch {
      return { kind: "mismatch" };
    }

    const candidateWire = await staticAuthorityPayloadCodec.encode(
      "authority-commit-plan",
      candidate.content,
    );
    const candidateConditions = await staticAuthorityPolicy.deriveAuthorityExpectedConditionsDigest(
      candidate.content,
    );

    if (
      candidateWire.digest !== candidate.ref.digest ||
      candidateWire.bytes.byteLength !== candidate.ref.byteLength ||
      candidate.content.expectedConditionsDigest !== candidateConditions ||
      candidate.ref.objectKey !==
        staticAuthorityPolicy.deriveAuthorityCommitPlanKey(
          this.authority.scopeKey,
          candidate.content.commitAttemptId,
        )
    )
      return { kind: "mismatch" };

    let stored = await this.readStoredAuthorityCommitPlan(
      context,
      candidate.content.commitAttemptId,
      commandRetirements,
    );

    if (stored.kind === "unavailable" || stored.kind === "mismatch") return { kind: stored.kind };

    if (stored.kind === "absent") {
      const priorMarker = await this.readAuthorityCommitMarker(
        context,
        candidate.content,
        candidate.ref,
        commandRetirements,
      );

      if (priorMarker.kind !== "absent")
        return priorMarker.kind === "unavailable" ||
          priorMarker.kind === "mismatch" ||
          priorMarker.kind === "unknown"
          ? { kind: priorMarker.kind }
          : { kind: "pending" };

      if (prepareDependency) {
        const dependency = await prepareDependency();

        if (dependency !== "ready")
          return { kind: dependency === "expired" ? "expired" : "unavailable" };
      }

      const persisted = await this.writeAuthorityCommitPlanPayload(
        context,
        candidate.content,
        candidate.ref,
        deadline,
        regenerationRequestAnchor,
        commandRetirements,
      );

      stored = await this.readStoredAuthorityCommitPlan(
        context,
        candidate.content.commitAttemptId,
        commandRetirements,
      );

      if (stored.kind !== "complete")
        return persisted === "expired"
          ? { kind: "expired" }
          : { kind: stored.kind === "absent" ? "pending" : stored.kind };
    }

    if (!("content" in stored) || !("ref" in stored))
      return {
        kind:
          stored.kind === "unavailable"
            ? "unavailable"
            : stored.kind === "mismatch"
              ? "mismatch"
              : "pending",
      };

    const plan = stored.content;
    const planRef = stored.ref;
    const planWire = await staticAuthorityPayloadCodec.encode("authority-commit-plan", plan);
    const planConditions =
      await staticAuthorityPolicy.deriveAuthorityExpectedConditionsDigest(plan);

    if (
      plan.scopeKey !== this.authority.scopeKey ||
      plan.commitAttemptId !== candidate.content.commitAttemptId ||
      plan.transitionId !== candidate.content.transitionId ||
      planWire.digest !== planRef.digest ||
      planWire.bytes.byteLength !== planRef.byteLength ||
      planConditions !== plan.expectedConditionsDigest ||
      planRef.objectKey !==
        staticAuthorityPolicy.deriveAuthorityCommitPlanKey(plan.scopeKey, plan.commitAttemptId)
    )
      return { kind: "mismatch" };

    if (doAlarmEffect != null) {
      if (plan.kind !== "transition" || plan.doAlarmEffect === null) return { kind: "mismatch" };

      try {
        if (
          (await staticAuthorityPayloadCodec.digestValue(plan.doAlarmEffect)) !==
          (await staticAuthorityPayloadCodec.digestValue(doAlarmEffect))
        )
          return { kind: "mismatch" };
      } catch {
        return { kind: "mismatch" };
      }
    }

    let markerState = await this.readAuthorityCommitMarker(
      context,
      plan,
      planRef,
      commandRetirements,
    );

    if (markerState.kind === "applied")
      return { kind: "applied", plan, planRef, receipt: markerState.receipt };

    if (markerState.kind === "excluded")
      return {
        kind: "excluded",
        plan,
        planRef,
        marker: markerState.marker,
        receipt: markerState.receipt,
      };

    if (
      markerState.kind === "unavailable" ||
      markerState.kind === "mismatch" ||
      markerState.kind === "unknown"
    )
      return { kind: markerState.kind };

    if (markerState.kind === "absent") {
      const prepareCommit = this.authority.transition(context, {
        kind: "prepare-commit",
        commitAttemptId: plan.commitAttemptId,
        plan: planRef,
        exactPlanDigest: planRef.digest,
        expectedMarkerVersion: null,
      });

      commandRetirements.push(prepareCommit.retired);
      let prepareCommitResponse: Awaited<typeof prepareCommit.result>;

      try {
        prepareCommitResponse = await prepareCommit.result;
        await prepareCommit.retired;
      } catch {
        return { kind: "unknown" };
      }

      const prepareCommitResult = prepareCommitResponse.result;

      if (!isObject(prepareCommitResult)) return { kind: "unknown" };
      if (prepareCommitResult.kind === "identity-conflict") return { kind: "mismatch" };
      if (prepareCommitResult.kind === "unavailable") return { kind: "unavailable" };

      if (prepareCommitResult.kind !== "unknown") {
        if (!isPreparedAuthorityCommitResult(prepareCommitResult)) return { kind: "unknown" };

        if (
          prepareCommitResult.commitAttemptId !== plan.commitAttemptId ||
          !sameRef(prepareCommitResult.plan, planRef) ||
          prepareCommitResult.exactPlanDigest !== planRef.digest
        )
          return { kind: "mismatch" };
      }

      markerState = await this.readAuthorityCommitMarker(
        context,
        plan,
        planRef,
        commandRetirements,
      );

      if (markerState.kind === "applied")
        return { kind: "applied", plan, planRef, receipt: markerState.receipt };

      if (markerState.kind === "excluded")
        return {
          kind: "excluded",
          plan,
          planRef,
          marker: markerState.marker,
          receipt: markerState.receipt,
        };

      if (markerState.kind !== "prepared")
        return { kind: markerState.kind === "absent" ? "pending" : markerState.kind };
    }

    if (markerState.kind !== "prepared") return { kind: "pending" };

    const applyResult = await this.dispatchAuthorityTransition(
      context,
      plan,
      planRef,
      markerState.marker,
      "apply",
      capabilities,
      commandRetirements,
    );

    if (
      applyResult.kind === "dispatched" &&
      isObject(applyResult.result) &&
      applyResult.result.kind === "conflict"
    ) {
      const excludeResult = await this.dispatchAuthorityTransition(
        context,
        plan,
        planRef,
        markerState.marker,
        "exclude",
        capabilities,
        commandRetirements,
      );
      const excludedState = await this.readAuthorityCommitMarker(
        context,
        plan,
        planRef,
        commandRetirements,
      );

      if (excludedState.kind === "excluded")
        return {
          kind: "excluded",
          plan,
          planRef,
          marker: excludedState.marker,
          receipt: excludedState.receipt,
        };

      if (excludedState.kind === "applied")
        return { kind: "applied", plan, planRef, receipt: excludedState.receipt };

      if (excludedState.kind === "unknown" || excludedState.kind === "mismatch")
        return { kind: excludedState.kind };

      if (excludeResult.kind === "mismatch") return { kind: "mismatch" };
      return excludeResult.kind === "unavailable" || excludedState.kind === "unavailable"
        ? { kind: "unavailable" }
        : { kind: "pending" };
    }

    if (applyResult.kind !== "dispatched") {
      const unresolvedState = await this.readAuthorityCommitMarker(
        context,
        plan,
        planRef,
        commandRetirements,
      );

      if (unresolvedState.kind === "applied")
        return { kind: "applied", plan, planRef, receipt: unresolvedState.receipt };

      if (unresolvedState.kind === "excluded")
        return {
          kind: "excluded",
          plan,
          planRef,
          marker: unresolvedState.marker,
          receipt: unresolvedState.receipt,
        };

      if (unresolvedState.kind === "unknown" || unresolvedState.kind === "mismatch")
        return { kind: unresolvedState.kind };

      if (applyResult.kind === "mismatch" || applyResult.kind === "expired")
        return { kind: applyResult.kind };

      return applyResult.kind === "unavailable" || unresolvedState.kind === "unavailable"
        ? { kind: "unavailable" }
        : { kind: "pending" };
    }

    const settledState = await this.readAuthorityCommitMarker(
      context,
      plan,
      planRef,
      commandRetirements,
    );

    if (settledState.kind === "applied")
      return { kind: "applied", plan, planRef, receipt: settledState.receipt };

    if (settledState.kind === "excluded")
      return {
        kind: "excluded",
        plan,
        planRef,
        marker: settledState.marker,
        receipt: settledState.receipt,
      };

    if (settledState.kind === "unknown" || settledState.kind === "mismatch")
      return { kind: settledState.kind };

    return { kind: settledState.kind === "unavailable" ? "unavailable" : "pending" };
  }

  private async readStoredAuthorityCommitPlan(
    context: ActualContext,
    commitAttemptId: RuntimeApi.CommitAttemptId,
    commandRetirements: Promise<void>[],
    captureHistory = false,
  ): Promise<
    | {
        readonly kind: "complete";
        readonly ref: RuntimeApi.SealedPayloadRef<"authority-commit-plan">;
        readonly content: RuntimeApi.AuthorityCommitPlan;
      }
    | {
        readonly kind: "absent";
        readonly inspection: Extract<
          RuntimeApi.AuthorityCommitPlanInspectionResult,
          { readonly kind: "absent" }
        >;
      }
    | { readonly kind: "unavailable" | "mismatch" }
  > {
    const invocation = this.authority.inspectCommitPlan(context, commitAttemptId);

    commandRetirements.push(invocation.retired);
    let response: Awaited<typeof invocation.result>;

    try {
      response = await invocation.result;
      await invocation.retired;
    } catch {
      return { kind: "unavailable" };
    }

    let inspection = response.result;

    if (
      captureHistory &&
      (isAbsentAuthorityCommitPlanInspection(inspection) ||
        isCompleteAuthorityCommitPlanInspection(inspection))
    ) {
      const captured = await this.authority.captureCandidateHistoryPlan(
        context,
        commitAttemptId,
        inspection,
      );

      if (!captured) return { kind: "mismatch" };
      inspection = captured;
    }

    if (isAbsentAuthorityCommitPlanInspection(inspection)) return { kind: "absent", inspection };

    if (!isCompleteAuthorityCommitPlanInspection(inspection))
      return {
        kind: isObject(inspection) && inspection.kind === "mismatch" ? "mismatch" : "unavailable",
      };

    const { ref, content } = inspection;
    let encoded: Awaited<
      ReturnType<typeof staticAuthorityPayloadCodec.encode<"authority-commit-plan">>
    >;
    let conditions: RuntimeApi.ReadDigest;

    try {
      encoded = await staticAuthorityPayloadCodec.encode("authority-commit-plan", content);
      conditions = await staticAuthorityPolicy.deriveAuthorityExpectedConditionsDigest(content);
    } catch {
      return { kind: "mismatch" };
    }

    if (
      content.scopeKey !== this.authority.scopeKey ||
      content.commitAttemptId !== commitAttemptId ||
      ref.kind !== "authority-commit-plan" ||
      ref.objectKey !==
        staticAuthorityPolicy.deriveAuthorityCommitPlanKey(
          this.authority.scopeKey,
          commitAttemptId,
        ) ||
      ref.digest !== encoded.digest ||
      ref.byteLength !== encoded.bytes.byteLength ||
      content.expectedConditionsDigest !== conditions
    )
      return { kind: "mismatch" };

    return { kind: "complete", ref, content };
  }

  private async writeAuthorityCommitPlanPayload(
    context: ActualContext,
    content: RuntimeApi.AuthorityCommitPlan,
    ref: RuntimeApi.SealedPayloadRef<"authority-commit-plan">,
    deadline: RuntimeApi.PolicyInstant | null,
    regenerationRequestAnchor: RuntimeApi.RegenerationRequestAnchorRef | null,
    commandRetirements: Promise<void>[],
  ): Promise<"ready" | "expired" | "unavailable"> {
    const encoded = await staticAuthorityPayloadCodec.encode("authority-commit-plan", content);

    if (
      encoded.digest !== ref.digest ||
      encoded.bytes.byteLength !== ref.byteLength ||
      ref.objectKey !==
        staticAuthorityPolicy.deriveAuthorityCommitPlanKey(
          content.scopeKey,
          content.commitAttemptId,
        )
    )
      return "unavailable";

    const inner = content.kind === "transition" ? content.plan : null;
    const resolutionSource =
      inner &&
      (inner.kind === "close-candidate-initialization" ||
        inner.kind === "expire-unaccepted-candidate")
        ? {
            initialization: inner.initialization,
            kind: "authority-commit-plan" as const,
            content,
            targetDigest: encoded.digest,
          }
        : inner?.kind === "retire-admission-candidate" && inner.expiry !== null
          ? {
              initialization: inner.expiry.initialization,
              kind: "authority-commit-plan" as const,
              content,
              targetDigest: encoded.digest,
            }
          : null;

    const gate = resolutionSource
      ? this.authority.checkResolutionPayloadWriteAtCallsite(
          context,
          resolutionSource,
          clockObservation(),
        )
      : this.authority.checkPayloadWriteAtCallsite(
          context,
          this.authority.scopeKey,
          "authority-commit-plan",
          encoded.digest,
          regenerationRequestAnchor,
          deadline,
          clockObservation(),
        );

    if (gate.kind !== "allowed") return "expired";

    const plan: RuntimeApi.PayloadWritePlan = {
      kind: "authority-commit-plan",
      scopeKey: this.authority.scopeKey,
      objectKey: ref.objectKey,
      content,
      expectedDigest: encoded.digest,
      createOnly: true,
      handoff: gate.handoff,
    };
    const invocation = this.authority.writePayload(context, plan);

    commandRetirements.push(invocation.retired);

    try {
      const response = await invocation.result;

      await invocation.retired;
      const result = response.result;

      if (
        isObject(result) &&
        result.kind === "authority-commit-plan" &&
        isObject(result.ref) &&
        sameRef(result.ref, ref)
      )
        return "ready";

      return "unavailable";
    } catch {
      return "unavailable";
    }
  }

  private async readAuthorityCommitMarker(
    context: ActualContext,
    plan: RuntimeApi.AuthorityCommitPlan,
    planRef: RuntimeApi.SealedPayloadRef<"authority-commit-plan">,
    commandRetirements: Promise<void>[],
    expectedHistoryFence?: RuntimeApi.FenceVersion,
  ): Promise<
    | { readonly kind: "absent" }
    | { readonly kind: "prepared"; readonly marker: RuntimeApi.CommitAttemptRow }
    | {
        readonly kind: "applied";
        readonly marker: RuntimeApi.CommitAttemptRow;
        readonly receipt: RuntimeApi.TransitionReceipt | RuntimeApi.CandidateMutationReceipt;
      }
    | {
        readonly kind: "excluded";
        readonly marker: RuntimeApi.CommitAttemptRow;
        readonly receipt: RuntimeApi.CommitExclusionReceipt;
      }
    | { readonly kind: "unavailable" | "unknown" | "mismatch" }
  > {
    const read = await this.readAuthorityRows(
      context,
      {
        kind: "commit-attempt",
        scopeKey: this.authority.scopeKey,
        commitAttemptId: plan.commitAttemptId,
      },
      commandRetirements,
      expectedHistoryFence !== undefined,
    );

    if (!read) return { kind: "unavailable" };

    if (expectedHistoryFence !== undefined && read.fence !== expectedHistoryFence)
      return { kind: "unknown" };

    if (read.rows.length === 0) return { kind: "absent" };
    const marker = read.rows[0];

    if (
      read.rows.length !== 1 ||
      !marker ||
      !staticAuthorityPayloadCodec.isCommitAttemptRow(marker)
    )
      return { kind: "unknown" };

    if (
      marker.scopeKey !== this.authority.scopeKey ||
      marker.commitAttemptId !== plan.commitAttemptId ||
      marker.transitionId !== plan.transitionId ||
      !sameRef(marker.plan, planRef) ||
      marker.exactPlanDigest !== planRef.digest ||
      marker.expectedConditionsDigest !== plan.expectedConditionsDigest
    )
      return { kind: "mismatch" };

    if (marker.status === "prepared") {
      if (marker.positiveReceipt !== null || marker.negativeReceipt !== null)
        return { kind: "mismatch" };

      return { kind: "prepared", marker };
    }

    if (marker.status === "applied") {
      const receipt = marker.positiveReceipt;

      if (
        !receipt ||
        !("commitAttemptId" in receipt) ||
        receipt.commitAttemptId !== marker.commitAttemptId ||
        receipt.transitionId !== marker.transitionId ||
        !sameRef(receipt.plan, marker.plan) ||
        receipt.exactPlanDigest !== marker.exactPlanDigest ||
        ("status" in receipt && receipt.status !== "applied")
      )
        return { kind: "unknown" };

      return { kind: "applied", marker, receipt };
    }

    const receipt = marker.negativeReceipt;

    if (!receipt) return { kind: "unknown" };

    const historicalPurge =
      plan.kind === "transition" &&
      plan.plan.kind === "prepare-external-step" &&
      plan.plan.address.action === "cdn-purge" &&
      plan.plan.address.phase === "initial" &&
      receipt.resultingFence !== plan.plan.expectedFence;
    const validReceipt = historicalPurge
      ? staticAuthorityPolicy.validateCommitExclusionReceipt(
          plan,
          planRef,
          planRef.digest,
          receipt,
          read.fence,
        )
      : staticAuthorityPolicy.validateCommitExclusionReceipt(
          plan,
          planRef,
          planRef.digest,
          receipt,
        );

    if (!validReceipt) return { kind: "unknown" };

    return { kind: "excluded", marker, receipt };
  }

  private async dispatchAuthorityTransition(
    context: ActualContext,
    plan: RuntimeApi.AuthorityCommitPlan,
    planRef: RuntimeApi.SealedPayloadRef<"authority-commit-plan">,
    marker: RuntimeApi.CommitAttemptRow,
    action: "apply" | "exclude",
    capabilities: RuntimeApi.AuthorityCommitCapabilities,
    commandRetirements: Promise<void>[],
  ): Promise<
    | { readonly kind: "dispatched"; readonly result: unknown }
    | { readonly kind: "pending" | "unavailable" | "expired" | "mismatch" }
  > {
    const dispatchCapabilities: RuntimeApi.AuthorityCommitCapabilities =
      action === "exclude" &&
      plan.kind === "transition" &&
      plan.plan.kind === "advance-admission-candidate" &&
      plan.plan.mutation.phase === "alarm-confirmed"
        ? { kind: "none" }
        : capabilities;

    if (
      !(await staticAuthorityPolicy.validateAuthorityCommitCapabilities(
        context,
        plan,
        dispatchCapabilities,
        action,
      ))
    )
      return { kind: "mismatch" };

    const prepareDispatch = this.authority.transition(context, {
      kind: "prepare-dispatch",
      action,
      commitAttemptId: plan.commitAttemptId,
      plan: planRef,
      exactPlanDigest: planRef.digest,
      expectedMarkerVersion: marker.rowVersion,
      capabilities: dispatchCapabilities,
    });

    commandRetirements.push(prepareDispatch.retired);

    let preparedResponse: Awaited<typeof prepareDispatch.result>;

    try {
      preparedResponse = await prepareDispatch.result;
      await prepareDispatch.retired;
    } catch {
      return { kind: "unavailable" };
    }

    const prepared = preparedResponse.result;

    if (!isObject(prepared)) return { kind: "pending" };
    if (prepared.kind === "marker-resolved") return { kind: "dispatched", result: prepared.result };

    if (prepared.kind !== "prepared" || !("facts" in prepared) || !isObject(prepared.facts))
      return { kind: prepared.kind === "unavailable" ? "unavailable" : "pending" };

    const facts = prepared.facts;

    if (
      facts.action !== action ||
      facts.commitAttemptId !== plan.commitAttemptId ||
      facts.transitionId !== plan.transitionId ||
      facts.markerVersion !== marker.rowVersion ||
      facts.exactPlanDigest !== planRef.digest ||
      facts.plan.commitAttemptId !== plan.commitAttemptId ||
      facts.plan.transitionId !== plan.transitionId ||
      facts.plan.expectedConditionsDigest !== plan.expectedConditionsDigest
    )
      return { kind: "mismatch" };

    const gateResult = this.authority.checkPreparedDispatchAtCallsite(
      context,
      facts,
      clockObservation(),
    );

    if (gateResult.kind !== "allowed") return { kind: "expired" };

    const dispatch = this.authority.transition(context, {
      kind: "dispatch-prepared",
      facts,
      gate: gateResult.gate,
    });

    commandRetirements.push(dispatch.retired);

    try {
      const response = await dispatch.result;

      await dispatch.retired;
      return { kind: "dispatched", result: response.result };
    } catch {
      return { kind: "unavailable" };
    }
  }

  private async persistExactPayload<K extends PayloadKind>(
    context: ActualContext,
    kind: K,
    ref: PayloadRef<K>,
    content: PayloadContent<K>,
    expectedBytes: Uint8Array,
    deadline: RuntimeApi.PolicyInstant | null,
    commandRetirements: Promise<void>[],
  ): Promise<"ready" | "expired" | "unavailable"> {
    let encoded: Awaited<ReturnType<typeof staticAuthorityPayloadCodec.encode<K>>>;

    try {
      encoded = await staticAuthorityPayloadCodec.encode<K>(kind, content);
    } catch {
      return "unavailable";
    }

    if (
      encoded.digest !== ref.digest ||
      encoded.bytes.byteLength !== ref.byteLength ||
      !sameBytes(encoded.bytes, expectedBytes) ||
      ref.objectKey !==
        staticAuthorityPayloadCodec.deriveObjectKey(this.authority.scopeKey, kind, encoded.digest)
    )
      return "unavailable";

    const gate = this.authority.checkPayloadWriteAtCallsite(
      context,
      this.authority.scopeKey,
      kind,
      encoded.digest,
      null,
      deadline,
      clockObservation(),
    );

    if (gate.kind !== "allowed") return "expired";

    const plan = {
      kind,
      scopeKey: this.authority.scopeKey,
      objectKey: ref.objectKey,
      content,
      expectedDigest: encoded.digest,
      createOnly: true,
      handoff: gate.handoff,
    } as RuntimeApi.PayloadWritePlan;
    const invocation = this.authority.writePayload(context, plan);

    commandRetirements.push(invocation.retired);

    try {
      await invocation.result;
    } catch {}

    try {
      await invocation.retired;
    } catch {}

    const read = await this.readPayload(context, ref, commandRetirements);

    if (!read) return "unavailable";

    try {
      const actual = await staticAuthorityPayloadCodec.encode<K>(read.kind, read.content);

      return actual.digest === ref.digest &&
        actual.bytes.byteLength === ref.byteLength &&
        sameBytes(actual.bytes, expectedBytes)
        ? "ready"
        : "unavailable";
    } catch {
      return "unavailable";
    }
  }

  private async executeAdmissionCommit(
    context: ActualContext,
    proposed: RuntimeApi.AuthorityCommitPlan,
    expectedCandidateId: RuntimeApi.CandidateId,
    expectedOperationId: RuntimeApi.OperationId,
    expectedAttemptId: RuntimeApi.AttemptId,
    commandRetirements: Promise<void>[],
  ): Promise<
    | { readonly kind: "accepted"; readonly operation: RuntimeApi.OperationRow }
    | { readonly kind: "pending" | "unknown" | "unavailable" | "mismatch" }
  > {
    if (
      proposed.kind !== "admission" ||
      proposed.plan.candidateId !== expectedCandidateId ||
      proposed.plan.operationId !== expectedOperationId ||
      proposed.plan.initialAttemptId !== expectedAttemptId
    )
      return { kind: "mismatch" };

    const proposedWire = await staticAuthorityPayloadCodec.encode(
      "authority-commit-plan",
      proposed,
    );
    const proposedConditions =
      await staticAuthorityPolicy.deriveAuthorityExpectedConditionsDigest(proposed);

    if (
      proposed.expectedConditionsDigest !== proposedConditions ||
      proposedWire.digest.length === 0 ||
      proposed.commitAttemptId !== proposed.plan.commitAttemptId ||
      proposed.transitionId !== proposed.plan.transitionId
    )
      return { kind: "mismatch" };

    let stored = await this.readStoredAuthorityCommitPlan(
      context,
      proposed.commitAttemptId,
      commandRetirements,
    );

    if (stored.kind === "unavailable" || stored.kind === "mismatch") return { kind: stored.kind };

    if (stored.kind === "absent") {
      const markerRead = await this.readAuthorityRows(
        context,
        {
          kind: "commit-attempt",
          scopeKey: this.authority.scopeKey,
          commitAttemptId: proposed.commitAttemptId,
        },
        commandRetirements,
      );

      if (!markerRead) return { kind: "unavailable" };
      if (markerRead.rows.length !== 0) return { kind: "pending" };

      await this.writeAuthorityCommitPlanPayload(
        context,
        proposed,
        {
          kind: "authority-commit-plan",
          objectKey: staticAuthorityPolicy.deriveAuthorityCommitPlanKey(
            this.authority.scopeKey,
            proposed.commitAttemptId,
          ),
          digest: proposedWire.digest,
          byteLength: proposedWire.bytes.byteLength,
        },
        proposed.plan.acceptedClockBinding.fixedDeadline,
        null,
        commandRetirements,
      );
      stored = await this.readStoredAuthorityCommitPlan(
        context,
        proposed.commitAttemptId,
        commandRetirements,
      );

      if (stored.kind !== "complete")
        return { kind: stored.kind === "absent" ? "pending" : stored.kind };
    }

    if (!("content" in stored) || !("ref" in stored)) {
      if (stored.kind === "unavailable") return { kind: "unavailable" };
      if (stored.kind === "absent") return { kind: "pending" };
      return { kind: "mismatch" };
    }

    const plan = stored.content;
    const planRef = stored.ref;

    if (
      plan.kind !== "admission" ||
      plan.commitAttemptId !== proposed.commitAttemptId ||
      plan.transitionId !== proposed.transitionId ||
      plan.plan.candidateId !== expectedCandidateId ||
      plan.plan.operationId !== expectedOperationId ||
      plan.plan.initialAttemptId !== expectedAttemptId
    )
      return { kind: "mismatch" };

    let marker = await this.readAuthorityCommitMarker(context, plan, planRef, commandRetirements);

    if (marker.kind === "applied")
      return this.readAcceptedOperation(
        context,
        expectedOperationId,
        expectedAttemptId,
        commandRetirements,
      );

    if (marker.kind === "excluded") return { kind: "pending" };

    if (marker.kind === "unavailable" || marker.kind === "unknown" || marker.kind === "mismatch")
      return { kind: marker.kind };

    if (marker.kind === "absent") {
      const prepareCommit = this.authority.transition(context, {
        kind: "prepare-commit",
        commitAttemptId: plan.commitAttemptId,
        plan: planRef,
        exactPlanDigest: planRef.digest,
        expectedMarkerVersion: null,
      });

      commandRetirements.push(prepareCommit.retired);

      try {
        const response = await prepareCommit.result;

        await prepareCommit.retired;
        const result = response.result;

        if (
          !isObject(result) ||
          (result.kind !== "prepared" &&
            result.kind !== "existing-same" &&
            result.kind !== "unknown")
        )
          return {
            kind:
              result && isObject(result) && result.kind === "unavailable"
                ? "unavailable"
                : "pending",
          };

        if (result.kind !== "unknown") {
          if (!isPreparedAuthorityCommitResult(result)) return { kind: "unknown" };

          if (
            result.commitAttemptId !== plan.commitAttemptId ||
            !sameRef(result.plan, planRef) ||
            result.exactPlanDigest !== planRef.digest
          )
            return { kind: "mismatch" };
        }
      } catch {
        return { kind: "unknown" };
      }

      marker = await this.readAuthorityCommitMarker(context, plan, planRef, commandRetirements);

      if (marker.kind === "applied")
        return this.readAcceptedOperation(
          context,
          expectedOperationId,
          expectedAttemptId,
          commandRetirements,
        );

      if (marker.kind === "excluded") return { kind: "pending" };

      if (marker.kind !== "prepared")
        return { kind: marker.kind === "absent" ? "pending" : marker.kind };
    }

    if (marker.kind !== "prepared") return { kind: "pending" };

    const apply = await this.dispatchAdmissionOperation(
      context,
      plan,
      planRef,
      marker.marker,
      "apply",
      { kind: "none" },
      commandRetirements,
    );

    if (apply.kind === "dispatched" && isObject(apply.result) && apply.result.kind === "conflict") {
      await this.dispatchAdmissionOperation(
        context,
        plan,
        planRef,
        marker.marker,
        "exclude",
        { kind: "none" },
        commandRetirements,
      );
      const excluded = await this.readAuthorityCommitMarker(
        context,
        plan,
        planRef,
        commandRetirements,
      );

      if (excluded.kind === "applied")
        return this.readAcceptedOperation(
          context,
          expectedOperationId,
          expectedAttemptId,
          commandRetirements,
        );

      if (
        excluded.kind === "unavailable" ||
        excluded.kind === "unknown" ||
        excluded.kind === "mismatch"
      )
        return { kind: excluded.kind };

      return { kind: "pending" };
    }

    const settled = await this.readAuthorityCommitMarker(
      context,
      plan,
      planRef,
      commandRetirements,
    );

    if (settled.kind === "applied")
      return this.readAcceptedOperation(
        context,
        expectedOperationId,
        expectedAttemptId,
        commandRetirements,
      );

    if (settled.kind === "excluded") return { kind: "pending" };
    if (settled.kind === "unavailable") return { kind: "unavailable" };
    if (settled.kind === "unknown" || settled.kind === "mismatch") return { kind: settled.kind };
    if (apply.kind === "unavailable") return { kind: "unavailable" };
    if (apply.kind === "mismatch") return { kind: "mismatch" };
    return { kind: "pending" };
  }

  private async dispatchAdmissionOperation(
    context: ActualContext,
    plan: RuntimeApi.AuthorityCommitPlan,
    planRef: RuntimeApi.SealedPayloadRef<"authority-commit-plan">,
    marker: RuntimeApi.CommitAttemptRow,
    action: "apply" | "exclude",
    capabilities: RuntimeApi.AuthorityCommitCapabilities,
    commandRetirements: Promise<void>[],
  ): Promise<
    | { readonly kind: "dispatched"; readonly result: unknown }
    | { readonly kind: "pending" | "unavailable" | "expired" | "mismatch" }
  > {
    if (
      plan.kind !== "admission" ||
      (this.configuration.resources.provider !== "aws" &&
        this.configuration.resources.provider !== "cloudflare") ||
      !(await staticAuthorityPolicy.validateAuthorityCommitCapabilities(
        context,
        plan,
        capabilities,
        action,
      ))
    )
      return { kind: "mismatch" };

    const preflight = this.authority.admit(context, {
      phase: "prepare-dispatch",
      action,
      plan: planRef,
      exactPlanDigest: planRef.digest,
      expectedPreparedMarkerVersion: marker.rowVersion,
      capabilities,
    });

    commandRetirements.push(preflight.invocation.retired);
    if (preflight.provider !== this.configuration.resources.provider) return { kind: "mismatch" };

    let preparedResponse: Awaited<typeof preflight.invocation.result>;

    try {
      preparedResponse = await preflight.invocation.result;
      await preflight.invocation.retired;
    } catch {
      return { kind: "unavailable" };
    }

    const prepared = preparedResponse;

    if (!isObject(prepared)) return { kind: "pending" };
    if (prepared.kind === "marker-resolved") return { kind: "dispatched", result: prepared.result };

    if (prepared.kind !== "prepared" || !("facts" in prepared) || !isObject(prepared.facts))
      return { kind: prepared.kind === "unavailable" ? "unavailable" : "pending" };

    const facts = prepared.facts;

    if (
      facts.action !== action ||
      facts.commitAttemptId !== plan.commitAttemptId ||
      facts.transitionId !== plan.transitionId ||
      facts.markerVersion !== marker.rowVersion ||
      facts.exactPlanDigest !== planRef.digest ||
      facts.plan.commitAttemptId !== plan.commitAttemptId ||
      facts.plan.transitionId !== plan.transitionId ||
      facts.plan.expectedConditionsDigest !== plan.expectedConditionsDigest
    )
      return { kind: "mismatch" };

    const gateResult = this.authority.checkPreparedDispatchAtCallsite(
      context,
      facts,
      clockObservation(),
    );

    if (gateResult.kind !== "allowed") return { kind: "expired" };

    const dispatch = this.authority.admit(context, {
      phase: "dispatch-prepared",
      facts,
      gate: gateResult.gate,
    });

    commandRetirements.push(dispatch.invocation.retired);
    if (dispatch.provider !== this.configuration.resources.provider) return { kind: "mismatch" };

    try {
      const response = await dispatch.invocation.result;

      await dispatch.invocation.retired;
      return { kind: "dispatched", result: response };
    } catch {
      return { kind: "unavailable" };
    }
  }

  private async readAcceptedOperation(
    context: ActualContext,
    operationId: RuntimeApi.OperationId,
    attemptId: RuntimeApi.AttemptId,
    commandRetirements: Promise<void>[],
  ): Promise<
    | { readonly kind: "accepted"; readonly operation: RuntimeApi.OperationRow }
    | { readonly kind: "pending" | "unavailable" | "unknown" }
  > {
    const state = await this.readOperationState(context, operationId, commandRetirements);

    if (state.kind === "unavailable") return { kind: "unavailable" };

    if (state.kind !== "operation")
      return { kind: state.kind === "unknown" ? "unknown" : "pending" };

    if (
      state.operation.operationKind !== "invalidate" ||
      state.operation.initialAttemptId !== attemptId ||
      (state.operation.activeRecoveryAttempt !== null &&
        state.operation.activeRecoveryAttempt !== attemptId)
    )
      return { kind: "unknown" };

    return { kind: "accepted", operation: state.operation };
  }

  private async readAcceptedAttemptDeadline(
    context: ActualContext,
    operation: RuntimeApi.OperationRow,
    attemptId: RuntimeApi.AttemptId,
    commandRetirements: Promise<void>[],
  ): Promise<
    | {
        readonly kind: "ready";
        readonly operation: RuntimeApi.OperationRow;
        readonly attempt: RuntimeApi.AttemptRow;
        readonly deadline: RuntimeApi.PolicyInstant;
        readonly fence: RuntimeApi.FenceVersion;
      }
    | { readonly kind: "unavailable" | "mismatch" }
  > {
    const read = await this.readAuthorityRows(
      context,
      {
        kind: "join-live",
        scopeKey: this.authority.scopeKey,
        operationId: operation.operationId,
        attemptId,
      },
      commandRetirements,
    );

    if (!read) return { kind: "unavailable" };

    const attempts = read.rows.filter((row): row is RuntimeApi.AttemptRow => isAttemptRow(row));
    const operations = read.rows.filter((row): row is RuntimeApi.OperationRow =>
      isOperationRow(row, this.authority.scopeKey, operation.operationId),
    );
    const selectedAttempt = attempts[0];
    const selectedOperation = operations[0];

    if (
      attempts.length !== 1 ||
      operations.length !== 1 ||
      !selectedAttempt ||
      !selectedOperation ||
      selectedOperation.rowVersion !== operation.rowVersion ||
      selectedAttempt.operationId !== operation.operationId ||
      selectedAttempt.attemptId !== attemptId ||
      selectedAttempt.clock.operationId !== operation.operationId ||
      selectedAttempt.clock.attemptId !== attemptId ||
      !isPolicyInstant(selectedAttempt.clock.acceptedAt) ||
      !isPolicyInstant(selectedAttempt.clock.fixedDeadline) ||
      (selectedAttempt.kind === "initial"
        ? selectedOperation.initialAttemptId !== attemptId ||
          selectedOperation.acceptedClockBinding.attemptId !== attemptId ||
          !sameInstant(
            selectedAttempt.clock.acceptedAt,
            selectedOperation.acceptedClockBinding.acceptedAt,
          ) ||
          !sameInstant(
            selectedAttempt.clock.fixedDeadline,
            selectedOperation.acceptedClockBinding.fixedDeadline,
          ) ||
          selectedAttempt.clock.durableRowVersion !==
            selectedOperation.acceptedClockBinding.durableRowVersion
        : selectedOperation.activeRecoveryAttempt !== attemptId)
    )
      return { kind: "mismatch" };

    return {
      kind: "ready",
      operation: selectedOperation,
      attempt: selectedAttempt,
      deadline: selectedAttempt.clock.fixedDeadline,
      fence: read.fence,
    };
  }

  private async advanceSelectorMaterialization(
    context: ActualContext,
    operation: RuntimeApi.OperationRow,
    intent: RuntimeApi.EffectiveIntentRow,
    manifestRef: PayloadRef<"selector-manifest">,
    manifest: PayloadContent<"selector-manifest">,
    currentProgress: RuntimeApi.SelectorMaterializationProgressRow,
    currentScopeFence: RuntimeApi.FenceVersion,
    deadline: RuntimeApi.PolicyInstant,
    commandRetirements: Promise<void>[],
  ): Promise<
    "applied" | "complete" | "pending" | "unknown" | "unavailable" | "expired" | "mismatch"
  > {
    if (currentProgress.coveredCount >= manifest.count) return "complete";

    const entryCount = Math.min(64, manifest.count - currentProgress.coveredCount);

    if (entryCount < 1) return "mismatch";

    const entries: Array<{
      readonly ref: RuntimeApi.SelectorEntryRef;
      readonly content: RuntimeApi.SemanticSelector;
    }> = [];

    for (let index = 0; index < entryCount; index++) {
      const ref = manifest.entries[currentProgress.nextSequence - 1 + index];

      if (!ref || ref.kind !== "selector-entry") return "mismatch";
      const read = await this.readPayload(context, ref, commandRetirements);

      if (!read || read.kind !== "selector-entry" || !sameRef(read.ref, ref)) return "unavailable";
      entries.push({ ref, content: read.content });
    }

    let attemptResolution: Parameters<
      typeof staticAuthorityPolicy.buildSelectorMaterialization
    >[0]["attemptResolution"] = {
      kind: "first",
    };

    for (;;) {
      let built: Awaited<ReturnType<typeof staticAuthorityPolicy.buildSelectorMaterialization>>;

      try {
        built = await staticAuthorityPolicy.buildSelectorMaterialization({
          scopeKey: this.authority.scopeKey,
          intent,
          manifestRef,
          manifest,
          entries,
          currentProgress,
          nextCursor: currentProgress.nextCursor,
          currentScopeFence,
          attemptResolution,
        });
      } catch {
        return "mismatch";
      }

      if (built.kind !== "ready") return "mismatch";

      const committed = await this.executeAuthorityTransition(
        context,
        built.transactionInput,
        { kind: "none" },
        deadline,
        null,
        commandRetirements,
        () =>
          this.persistExactPayload(
            context,
            "selector-range",
            built.rangeRef,
            built.transactionInput.rangeContent,
            built.rangeBytes,
            deadline,
            commandRetirements,
          ),
      );

      if (committed.kind === "applied") return "applied";

      if (committed.kind === "excluded") {
        attemptResolution = {
          kind: "after-exclusion",
          predecessorPlan: committed.plan,
          predecessorMarker: committed.marker,
        };
        continue;
      }

      if (
        committed.kind === "unavailable" ||
        committed.kind === "expired" ||
        committed.kind === "mismatch" ||
        committed.kind === "unknown"
      )
        return committed.kind;

      return "pending";
    }
  }

  private async readAuthorityStrongPage(
    context: ActualContext,
    query: RuntimeApi.AuthorityQuery,
    commandRetirements: Promise<void>[],
  ): Promise<{
    readonly query: RuntimeApi.AuthorityQuery;
    readonly page: RuntimeApi.StrongAuthorityReadPage;
  } | null> {
    const pagePlan: RuntimeApi.StrongAuthorityReadPlan = {
      query,
      cursor: null,
      limit: 100,
      consistentRead: true,
    };
    const invocation: AuthorityPageInvocation = this.authority.readPage(context, pagePlan);

    commandRetirements.push(invocation.retired);
    let response: AuthorityPageResponse;

    try {
      response = await invocation.result;
      await invocation.retired;
    } catch {
      return null;
    }

    if (response.result.kind !== "page") return null;
    const page = response.result.page;

    if (page.consistency !== "single-region-strong" || page.nextCursor !== null) return null;
    return { query, page };
  }

  private async inspectPayloadEvidence<K extends PayloadKind>(
    context: ActualContext,
    ref: PayloadRef<K>,
    commandRetirements: Promise<void>[],
  ): Promise<
    | {
        readonly kind: "read";
        readonly ref: PayloadRef<K>;
        readonly content: PayloadContent<K>;
        readonly bytes: Uint8Array;
      }
    | { readonly kind: "absent" | "mismatch" | "unavailable" }
  > {
    const invocation = this.authority.inspectPayload<K>(context, ref.kind, ref);

    commandRetirements.push(invocation.retired);
    let response: Awaited<typeof invocation.result>;

    try {
      response = await invocation.result;
      await invocation.retired;
    } catch {
      return { kind: "unavailable" };
    }

    const result: unknown = response.result;

    if (!isObject(result)) return { kind: "unavailable" };

    if (!("phase" in result))
      return result.kind === "unavailable" ? { kind: "unavailable" } : { kind: "mismatch" };

    if (result.phase === "inspection") {
      if (result.kind === "absent") return { kind: "absent" };
      return result.kind === "unavailable" ? { kind: "unavailable" } : { kind: "mismatch" };
    }

    if (!isPayloadEvidenceRead(result, ref.kind, ref)) return { kind: "mismatch" };
    const readRef = result.ref;

    if (!isSealedPayloadRef<K>(readRef, ref.kind) || !sameRef(readRef, ref))
      return { kind: "mismatch" };

    const encoded = await staticAuthorityPayloadCodec.encode(result.kind, result.content);

    if (
      encoded.digest !== ref.digest ||
      encoded.bytes.byteLength !== ref.byteLength ||
      ref.objectKey !==
        staticAuthorityPayloadCodec.deriveObjectKey(
          this.authority.scopeKey,
          ref.kind,
          encoded.digest,
        )
    )
      return { kind: "mismatch" };

    return { kind: "read", ref: readRef, content: result.content, bytes: encoded.bytes };
  }

  private async readInvalidationSelectorActivationEvidence(
    context: ActualContext,
    operationId: RuntimeApi.OperationId,
    manifestRef: RuntimeApi.SelectorManifestRef,
    manifest: PayloadRead<"selector-manifest">["content"],
    progress: RuntimeApi.SelectorMaterializationProgressRow,
    expectedFence: RuntimeApi.FenceVersion,
    commandRetirements: Promise<void>[],
  ): Promise<
    | {
        readonly kind: "ready";
        readonly plan: RuntimeApi.AuthorityCommitPlan;
        readonly receipt: RuntimeApi.TransitionReceipt;
      }
    | { readonly kind: "pending" | "unknown" | "unavailable" }
  > {
    const verified = await this.authority.verifySelectors(context, {
      operationId,
      selectorSetId: manifest.selectorSetId,
      manifest: manifestRef,
      expectedCount: manifest.count,
      expectedManifestDigest: progress.manifestDigest,
      expectedProgress: progress.progressVersion,
      expectedFence,
    });

    if (verified.kind === "unavailable") return { kind: "unavailable" };

    if (verified.kind !== "verified")
      return {
        kind:
          verified.kind === "incomplete" || verified.kind === "conflict" ? "pending" : "unknown",
      };

    const draft = await staticAuthorityPolicy.buildSelectorActivationPlan({
      context,
      scopeKey: this.authority.scopeKey,
      receipt: verified.receipt,
      operationId,
      manifestRef,
      manifest,
      expectedProgress: progress.progressVersion,
      expectedFence,
    });

    if (!draft) return { kind: "unknown" };
    const stored = await this.readStoredAuthorityCommitPlan(
      context,
      draft.commitAttemptId,
      commandRetirements,
    );

    if (stored.kind === "unavailable") return { kind: "unavailable" };

    if (stored.kind !== "complete")
      return { kind: stored.kind === "absent" ? "pending" : "unknown" };

    if (
      stored.content.kind !== "transition" ||
      stored.content.transitionId !== draft.transitionId ||
      stored.content.commitAttemptId !== draft.commitAttemptId ||
      stored.content.plan.kind !== "activate-selector" ||
      stored.content.plan.operationId !== operationId ||
      !sameRef(stored.content.plan.selectorSet, manifestRef) ||
      stored.content.plan.expectedProgress !== progress.progressVersion ||
      stored.content.plan.verification.progressVersion !== progress.progressVersion ||
      stored.content.plan.verification.fence !== stored.content.plan.expectedFence
    )
      return { kind: "unknown" };

    const marker = await this.readAuthorityCommitMarker(
      context,
      stored.content,
      stored.ref,
      commandRetirements,
    );

    if (marker.kind === "unavailable") return { kind: "unavailable" };

    if (
      marker.kind !== "applied" ||
      !("candidateMutation" in marker.receipt) ||
      marker.receipt.candidateMutation !== null
    )
      return {
        kind: marker.kind === "prepared" || marker.kind === "absent" ? "pending" : "unknown",
      };

    return { kind: "ready", plan: stored.content, receipt: marker.receipt };
  }

  private async completeRequiredInvalidationPurge(
    context: ActualContext,
    delivery: RuntimeApi.ReceivedDelivery | null,
    operation: RuntimeApi.OperationRow,
    attempt: RuntimeApi.AttemptRow,
    projectionInput: Parameters<
      typeof staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects
    >[0],
    activationPlan: RuntimeApi.AuthorityCommitPlan,
    activationReceipt: RuntimeApi.TransitionReceipt,
    commandRetirements: Promise<void>[],
    membership?: RuntimeApi.WakeMembership,
  ): Promise<AuthorityJobSettlement | AlarmWakeSettlement> {
    const provider = delivery === null ? "alarm" : "sqs";

    type SettlementInput = Parameters<
      typeof staticAuthorityPolicy.buildRequiredPurgeInvalidationSettlement
    >[0];
    const currentJoinRead = await this.readAuthorityStrongPage(
      context,
      {
        kind: "join-live",
        scopeKey: this.authority.scopeKey,
        operationId: operation.operationId,
        attemptId: attempt.attemptId,
      },
      commandRetirements,
    );

    if (!currentJoinRead)
      return this.unresolved(provider, "unavailable", operation.operationId, attempt.attemptId);

    const storedMatchScopeRead = await this.readAuthorityStrongPage(
      context,
      {
        kind: "scope-fence",
        scopeKey: this.authority.scopeKey,
      },
      commandRetirements,
    );

    if (!storedMatchScopeRead)
      return this.unresolved(provider, "unavailable", operation.operationId, attempt.attemptId);

    const stepReads: SettlementInput["stepReads"][number][] = [];
    const projected =
      await staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects(projectionInput);

    if (projected.kind !== "complete")
      return this.unresolved(provider, "unknown", operation.operationId, attempt.attemptId);

    for (const effect of projected.effects) {
      const externalStepRead = await this.readAuthorityStrongPage(
        context,
        {
          kind: "external-step",
          scopeKey: this.authority.scopeKey,
          stepId: effect.stepId,
        },
        commandRetirements,
      );
      const preparationMarkerRead = await this.readAuthorityStrongPage(
        context,
        {
          kind: "commit-attempt",
          scopeKey: this.authority.scopeKey,
          commitAttemptId: effect.firstPreparationCommitAttemptId,
        },
        commandRetirements,
      );

      if (!externalStepRead || !preparationMarkerRead)
        return this.unresolved(provider, "unavailable", operation.operationId, attempt.attemptId);

      if (externalStepRead.page.rows.length > 1 || preparationMarkerRead.page.rows.length > 1)
        return this.unresolved(provider, "unknown", operation.operationId, attempt.attemptId);

      const preparationPlanRead = await this.readStoredAuthorityCommitPlan(
        context,
        effect.firstPreparationCommitAttemptId,
        commandRetirements,
      );

      if (preparationPlanRead.kind === "unavailable")
        return this.unresolved(provider, "unavailable", operation.operationId, attempt.attemptId);

      if (preparationPlanRead.kind === "mismatch")
        return this.unresolved(provider, "unknown", operation.operationId, attempt.attemptId);

      const preparationPlan =
        preparationPlanRead.kind === "complete" ? preparationPlanRead.content : null;
      const storedPreparation = await staticAuthorityPolicy.matchStoredInvalidationPurgePreparation(
        {
          projectionInput,
          currentScopeRead: storedMatchScopeRead,
          markerRead: preparationMarkerRead,
          plan: preparationPlan,
        },
      );

      if (storedPreparation.kind === "mismatch")
        return this.unresolved(provider, "unknown", operation.operationId, attempt.attemptId);

      const requestEvidence = await this.inspectPayloadEvidence(
        context,
        effect.requestRef,
        commandRetirements,
      );

      if (requestEvidence.kind === "unavailable")
        return this.unresolved(provider, "unavailable", operation.operationId, attempt.attemptId);

      if (requestEvidence.kind === "mismatch")
        return this.unresolved(provider, "unknown", operation.operationId, attempt.attemptId);

      const requestRead =
        requestEvidence.kind === "read"
          ? {
              ref: requestEvidence.ref,
              content: requestEvidence.content as RuntimeApi.ProviderActionRequest,
              bytes: requestEvidence.bytes,
            }
          : null;

      if (preparationMarkerRead.page.rows.length === 1 && requestRead === null)
        return this.unresolved(provider, "pending", operation.operationId, attempt.attemptId);

      const externalRowValue = externalStepRead.page.rows[0] ?? null;

      if (externalRowValue !== null && !isExternalStepRow(externalRowValue))
        return this.unresolved(provider, "unknown", operation.operationId, attempt.attemptId);

      const externalRow =
        externalRowValue !== null && isExternalStepRow(externalRowValue) ? externalRowValue : null;
      let receiptRead: SettlementInput["stepReads"][number]["receiptRead"] = null;
      let observationRead: SettlementInput["stepReads"][number]["observationRead"] = null;

      if (externalRow?.receipt !== null && externalRow?.receipt !== undefined) {
        const evidence = await this.inspectPayloadEvidence(
          context,
          externalRow.receipt,
          commandRetirements,
        );

        if (evidence.kind === "unavailable")
          return this.unresolved(provider, "unavailable", operation.operationId, attempt.attemptId);

        if (evidence.kind === "mismatch")
          return this.unresolved(provider, "unknown", operation.operationId, attempt.attemptId);

        if (evidence.kind !== "read")
          return this.unresolved(provider, "pending", operation.operationId, attempt.attemptId);

        receiptRead = {
          ref: evidence.ref,
          content: evidence.content as RuntimeApi.ProviderReceipt,
        };
      }

      if (externalRow?.observation !== null && externalRow?.observation !== undefined) {
        const evidence = await this.inspectPayloadEvidence(
          context,
          externalRow.observation,
          commandRetirements,
        );

        if (evidence.kind === "unavailable")
          return this.unresolved(provider, "unavailable", operation.operationId, attempt.attemptId);

        if (evidence.kind === "mismatch")
          return this.unresolved(provider, "unknown", operation.operationId, attempt.attemptId);

        if (evidence.kind !== "read")
          return this.unresolved(provider, "pending", operation.operationId, attempt.attemptId);

        observationRead = {
          ref: evidence.ref,
          content: evidence.content as RuntimeApi.ProviderObservation,
        };
      }

      stepReads.push({
        externalStepRead,
        preparationMarkerRead,
        preparationPlan,
        requestRead,
        receiptRead,
        observationRead,
      });
    }

    const currentScopeRead = await this.readAuthorityStrongPage(
      context,
      {
        kind: "scope-fence",
        scopeKey: this.authority.scopeKey,
      },
      commandRetirements,
    );

    if (!currentScopeRead)
      return this.unresolved(provider, "unavailable", operation.operationId, attempt.attemptId);

    const settlementClockObservation = clockObservation();
    const settledAt: RuntimeApi.PolicyInstant = {
      epochMs: settlementClockObservation.observedAt,
      observationId:
        "candidate-expiry-clock/" +
        String(settlementClockObservation.observedAt) +
        "/" +
        globalThis.crypto.randomUUID(),
    };
    const settlementInput: SettlementInput = {
      projectionInput,
      settlementClockObservation,
      currentScopeRead,
      currentJoinRead,
      stepReads,
      activationPlan,
      activationReceipt,
      settledAt,
    };
    const built =
      await staticAuthorityPolicy.buildRequiredPurgeInvalidationSettlement(settlementInput);

    if (built.kind !== "ready")
      return this.unresolved(
        provider,
        built.kind === "incomplete" ? "pending" : "unknown",
        operation.operationId,
        attempt.attemptId,
      );

    if (
      built.outcomesBytes.byteLength === 0 ||
      built.sealedPlanBytes.byteLength === 0 ||
      built.outcomesBytes.byteLength !== built.outcomesRef.byteLength ||
      built.sealedPlanBytes.byteLength !== built.sealedPlanRef.byteLength
    )
      return this.unresolved(provider, "unknown", operation.operationId, attempt.attemptId);

    let alarmEffect: RuntimeApi.DoAlarmApplyEffect | null = null;

    if (delivery === null) {
      if (!membership || built.plan.kind === "timeout-attempt")
        return this.unresolved("alarm", "pending", operation.operationId, attempt.attemptId);

      const snapshot = await this.readCloudflareWakeSnapshot(context, commandRetirements);

      if (snapshot.kind === "failure") return snapshot.settlement;
      const matches = snapshot.pages
        .flatMap((entry) => entry.page.rows)
        .filter((row) => sameWakeMembership(row, membership));

      if (matches.length !== 1)
        return this.unresolved("alarm", "pending", operation.operationId, attempt.attemptId);

      const current = matches[0]!;
      const handoff = await this.authority.issuePersistedAlarmProof(
        context,
        current,
        snapshot.scheduleBefore.row,
        commandRetirements,
      );
      const builtEffect = await staticAuthorityPolicy.buildWakeSettlementEffect({
        context,
        handoff,
        membership: current,
        settlement: built.plan,
        scopeKey: this.authority.scopeKey,
        expectedFence: snapshot.scheduleBefore.fence,
        scheduleBefore: snapshot.scheduleBefore,
        pages: snapshot.pages,
        scheduleAfter: snapshot.scheduleAfter,
      });

      if (builtEffect.kind !== "ready")
        return this.unresolved("alarm", "pending", operation.operationId, attempt.attemptId);

      alarmEffect = builtEffect.effect;
    }

    type SettlementPlan = Extract<
      typeof built.plan,
      { readonly kind: "settle-initial" | "settle-recovery" | "timeout-attempt" }
    >;
    type SettlementReconciliation =
      | { readonly kind: "matched"; readonly plan: SettlementPlan }
      | { readonly kind: "incomplete" | "mismatch" | "unavailable" };
    const reconcileSelectedPlan = async (
      planRef: RuntimeApi.SealedPayloadRef<"authority-commit-plan">,
      content: RuntimeApi.AuthorityCommitPlan,
    ): Promise<SettlementReconciliation> => {
      if (
        content.kind !== "transition" ||
        content.scopeKey !== operation.scopeKey ||
        content.commitAttemptId !== built.sealedPlan.commitAttemptId ||
        content.transitionId !== built.sealedPlan.transitionId
      )
        return { kind: "mismatch" };

      const plan = content.plan;

      if (
        plan.kind !== "settle-initial" &&
        plan.kind !== "settle-recovery" &&
        plan.kind !== "timeout-attempt"
      )
        return { kind: "mismatch" };

      if (
        plan.operationId !== operation.operationId ||
        plan.attemptId !== attempt.attemptId ||
        plan.commitAttemptId !== content.commitAttemptId ||
        plan.transitionId !== content.transitionId
      )
        return { kind: "mismatch" };

      const settledAt = plan.kind === "timeout-attempt" ? plan.observedAt : plan.settledAt;
      const storedOutcomes = await this.inspectPayloadEvidence(
        context,
        plan.outcomes,
        commandRetirements,
      );

      if (storedOutcomes.kind === "unavailable") return { kind: "unavailable" };
      if (storedOutcomes.kind === "absent") return { kind: "incomplete" };
      if (storedOutcomes.kind === "mismatch") return { kind: "mismatch" };
      if (storedOutcomes.kind !== "read") return { kind: "mismatch" };
      const storedPlanWire = await staticAuthorityPayloadCodec.encode(
        "authority-commit-plan",
        content,
      );

      if (
        storedPlanWire.bytes.byteLength === 0 ||
        storedPlanWire.digest !== planRef.digest ||
        storedPlanWire.bytes.byteLength !== planRef.byteLength ||
        planRef.objectKey !==
          staticAuthorityPolicy.deriveAuthorityCommitPlanKey(
            operation.scopeKey,
            content.commitAttemptId,
          )
      )
        return { kind: "mismatch" };

      const reconciled = await staticAuthorityPolicy.reconcileRequiredPurgeInvalidationSettlement({
        projectionInput,
        currentScopeRead,
        currentJoinRead,
        stepReads,
        activationPlan,
        activationReceipt,
        settledAt,
        storedOutcomesRef: storedOutcomes.ref,
        storedOutcomesBytes: storedOutcomes.bytes,
        storedPlanRef: planRef,
        storedPlanBytes: storedPlanWire.bytes,
        doAlarmEffect: alarmEffect,
      });

      if (reconciled.kind !== "matched") return { kind: reconciled.kind };
      return { kind: "matched", plan };
    };
    const finishSelectedPlan = async (
      planRef: RuntimeApi.SealedPayloadRef<"authority-commit-plan">,
      content: RuntimeApi.AuthorityCommitPlan,
      receipt: RuntimeApi.TransitionReceipt,
    ): Promise<AuthorityJobSettlement | AlarmWakeSettlement> => {
      const reconciled = await reconcileSelectedPlan(planRef, content);

      if (reconciled.kind !== "matched")
        return this.unresolved(
          provider,
          reconciled.kind === "unavailable"
            ? "unavailable"
            : reconciled.kind === "incomplete"
              ? "pending"
              : "unknown",
          operation.operationId,
          attempt.attemptId,
        );

      if (delivery === null) {
        if (
          !alarmEffect ||
          content.kind !== "transition" ||
          content.doAlarmEffect === null ||
          (await staticAuthorityPayloadCodec.digestValue(content.doAlarmEffect)) !==
            (await staticAuthorityPayloadCodec.digestValue(alarmEffect))
        )
          return this.unresolved("alarm", "unknown", operation.operationId, attempt.attemptId);

        return { kind: "wake-settled", receipt, effect: alarmEffect };
      }

      return this.finishSqsDeliveryAfterTransition(
        context,
        delivery,
        receipt,
        operation.operationId,
        attempt.attemptId,
        reconciled.plan.projection.operation.nextInitialSettlement,
        reconciled.plan.projection.operation.nextLatestOutcome,
        commandRetirements,
      );
    };

    const priorSettlementPlan = await this.readStoredAuthorityCommitPlan(
      context,
      built.sealedPlan.commitAttemptId,
      commandRetirements,
    );

    if (priorSettlementPlan.kind === "unavailable")
      return this.unresolved(provider, "unavailable", operation.operationId, attempt.attemptId);

    if (priorSettlementPlan.kind === "mismatch")
      return this.unresolved(provider, "unknown", operation.operationId, attempt.attemptId);

    if (priorSettlementPlan.kind === "complete") {
      const reconciled = await reconcileSelectedPlan(
        priorSettlementPlan.ref,
        priorSettlementPlan.content,
      );

      if (reconciled.kind !== "matched")
        return this.unresolved(
          provider,
          reconciled.kind === "unavailable"
            ? "unavailable"
            : reconciled.kind === "incomplete"
              ? "pending"
              : "unknown",
          operation.operationId,
          attempt.attemptId,
        );

      const adopted = await this.executeAuthorityTransition(
        context,
        reconciled.plan,
        { kind: "none" },
        delivery === null ? attempt.clock.fixedDeadline : null,
        null,
        commandRetirements,
        undefined,
        alarmEffect,
      );

      if (adopted.kind !== "applied")
        return this.unresolved(
          provider,
          adopted.kind === "unavailable"
            ? "unavailable"
            : adopted.kind === "pending" ||
                adopted.kind === "expired" ||
                adopted.kind === "excluded"
              ? "pending"
              : "unknown",
          operation.operationId,
          attempt.attemptId,
        );

      if (!("candidateMutation" in adopted.receipt) || adopted.receipt.candidateMutation !== null)
        return this.unresolved(provider, "unknown", operation.operationId, attempt.attemptId);

      if (
        !sameRef(adopted.planRef, priorSettlementPlan.ref) ||
        !(await sameAuthorityData(adopted.plan, priorSettlementPlan.content))
      )
        return this.unresolved(provider, "unknown", operation.operationId, attempt.attemptId);

      const selectedPlan = await this.readStoredAuthorityCommitPlan(
        context,
        priorSettlementPlan.content.commitAttemptId,
        commandRetirements,
      );

      if (selectedPlan.kind === "unavailable")
        return this.unresolved(provider, "unavailable", operation.operationId, attempt.attemptId);

      if (
        selectedPlan.kind !== "complete" ||
        !sameRef(selectedPlan.ref, priorSettlementPlan.ref) ||
        !(await sameAuthorityData(selectedPlan.content, priorSettlementPlan.content))
      )
        return this.unresolved(provider, "unknown", operation.operationId, attempt.attemptId);

      return finishSelectedPlan(selectedPlan.ref, selectedPlan.content, adopted.receipt);
    }

    const outcomesStored = await this.persistExactPayload(
      context,
      "frozen-outcomes",
      built.outcomesRef,
      built.outcomes,
      built.outcomesBytes,
      delivery === null ? attempt.clock.fixedDeadline : null,
      commandRetirements,
    );

    if (outcomesStored !== "ready")
      return this.unresolved(
        provider,
        outcomesStored === "unavailable" ? "unavailable" : "pending",
        operation.operationId,
        attempt.attemptId,
      );

    const storedOutcomes = await this.inspectPayloadEvidence(
      context,
      built.outcomesRef,
      commandRetirements,
    );

    if (storedOutcomes.kind === "unavailable")
      return this.unresolved(provider, "unavailable", operation.operationId, attempt.attemptId);

    if (
      storedOutcomes.kind !== "read" ||
      !sameRef(storedOutcomes.ref, built.outcomesRef) ||
      !(await sameAuthorityData(storedOutcomes.content, built.outcomes)) ||
      !sameBytes(storedOutcomes.bytes, built.outcomesBytes)
    )
      return this.unresolved(provider, "unknown", operation.operationId, attempt.attemptId);

    const settled = await this.executeAuthorityTransition(
      context,
      built.plan,
      { kind: "none" },
      delivery === null ? attempt.clock.fixedDeadline : null,
      null,
      commandRetirements,
      undefined,
      alarmEffect,
    );

    if (settled.kind !== "applied")
      return this.unresolved(
        provider,
        settled.kind === "unavailable"
          ? "unavailable"
          : settled.kind === "pending" || settled.kind === "expired" || settled.kind === "excluded"
            ? "pending"
            : "unknown",
        operation.operationId,
        attempt.attemptId,
      );

    if (!("candidateMutation" in settled.receipt) || settled.receipt.candidateMutation !== null)
      return this.unresolved(provider, "unknown", operation.operationId, attempt.attemptId);

    const selectedPlan = await this.readStoredAuthorityCommitPlan(
      context,
      settled.plan.commitAttemptId,
      commandRetirements,
    );

    if (selectedPlan.kind === "unavailable")
      return this.unresolved(provider, "unavailable", operation.operationId, attempt.attemptId);

    if (
      selectedPlan.kind !== "complete" ||
      !sameRef(selectedPlan.ref, settled.planRef) ||
      !(await sameAuthorityData(selectedPlan.content, settled.plan)) ||
      selectedPlan.content.transitionId !== built.sealedPlan.transitionId ||
      selectedPlan.content.commitAttemptId !== built.sealedPlan.commitAttemptId
    )
      return this.unresolved(provider, "unknown", operation.operationId, attempt.attemptId);

    return finishSelectedPlan(selectedPlan.ref, selectedPlan.content, settled.receipt);
  }

  private async readAuthorityRows(
    context: ActualContext,
    query: RuntimeApi.AuthorityQuery,
    commandRetirements: Promise<void>[],
    captureHistory = false,
  ): Promise<{
    readonly rows: readonly RuntimeApi.AuthorityRow[];
    readonly fence: RuntimeApi.FenceVersion;
  } | null> {
    const rows: RuntimeApi.AuthorityRow[] = [];
    const seen = new Set<string>();
    let cursor: RuntimeApi.ReadCursor = null;
    let fence: RuntimeApi.FenceVersion | null = null;

    for (;;) {
      const pagePlan: RuntimeApi.StrongAuthorityReadPlan = {
        query,
        cursor,
        limit: 100,
        consistentRead: true,
      };
      const invocation: AuthorityPageInvocation = this.authority.readPage(context, pagePlan);

      commandRetirements.push(invocation.retired);
      const response: AuthorityPageResponse = await invocation.result;

      if (response.result.kind !== "page") return null;
      const page = captureHistory
        ? await this.authority.captureCandidateHistoryPage(context, pagePlan, response.result.page)
        : response.result.page;

      if (!page) return null;

      if (page.consistency !== "single-region-strong" || (fence !== null && fence !== page.fence))
        return null;

      const pageFence = page.fence;

      fence = pageFence;
      rows.push(...page.rows);
      if (page.nextCursor === null) return { rows, fence: pageFence };
      if (seen.has(page.nextCursor)) return null;
      seen.add(page.nextCursor);
      cursor = page.nextCursor;
    }
  }

  private async readCloudflareWakeSchedule(
    actual: ActualContext,
    commandRetirements: Promise<void>[],
  ): Promise<
    | Parameters<typeof staticAuthorityPolicy.buildWakeScheduleDecisionPlan>[0]["scheduleBefore"]
    | null
  > {
    const read = await this.readAuthorityRows(
      actual,
      {
        kind: "wake-schedule",
        scopeKey: this.authority.scopeKey,
      },
      commandRetirements,
    );

    if (!read) return null;
    const row = read.rows[0];

    if (read.rows.length !== 1 || !row || !isWakeScheduleRow(row)) return null;

    if (
      row.scopeKey !== this.authority.scopeKey ||
      (row.earliestDueAt !== null && !Number.isSafeInteger(row.earliestDueAt)) ||
      !Number.isSafeInteger(row.scheduleVersion) ||
      row.scheduleVersion < 1 ||
      !Number.isSafeInteger(row.rowVersion) ||
      row.rowVersion < 1
    )
      return null;

    return { row, fence: read.fence, consistency: "single-region-strong" };
  }

  private async readCloudflareWakeSnapshot(
    actual: ActualContext,
    commandRetirements: Promise<void>[],
  ): Promise<
    | {
        readonly kind: "ready";
        readonly scheduleBefore: Parameters<
          typeof staticAuthorityPolicy.buildWakeScheduleDecisionPlan
        >[0]["scheduleBefore"];
        readonly pages: Parameters<
          typeof staticAuthorityPolicy.buildWakeScheduleDecisionPlan
        >[0]["pages"];
        readonly scheduleAfter: Parameters<
          typeof staticAuthorityPolicy.buildWakeScheduleDecisionPlan
        >[0]["scheduleAfter"];
      }
    | { readonly kind: "failure"; readonly settlement: AuthorityJobSettlement }
  > {
    type DecisionInput = Parameters<typeof staticAuthorityPolicy.buildWakeScheduleDecisionPlan>[0];
    const readSchedule = () => this.readCloudflareWakeSchedule(actual, commandRetirements);
    const scheduleBefore = await readSchedule();

    if (!scheduleBefore)
      return { kind: "failure", settlement: this.unresolved("alarm", "unavailable", null, null) };

    const pages: DecisionInput["pages"][number][] = [];
    const seenCursors = new Set<string>();
    let cursor: RuntimeApi.ReadCursor = null;

    for (;;) {
      const query: RuntimeApi.AuthorityQuery = {
        kind: "wake-memberships",
        scopeKey: this.authority.scopeKey,
        dueBefore: Number.MAX_SAFE_INTEGER,
        cursor,
      };
      const pagePlan: RuntimeApi.StrongAuthorityReadPlan = {
        query,
        cursor,
        limit: 100,
        consistentRead: true,
      };
      const invocation: AuthorityPageInvocation = this.authority.readPage(actual, pagePlan);

      commandRetirements.push(invocation.retired);
      let response: AuthorityPageResponse;

      try {
        response = await invocation.result;
        await invocation.retired;
      } catch {
        return { kind: "failure", settlement: this.unresolved("alarm", "unavailable", null, null) };
      }

      if (response.result.kind !== "wake-membership-page")
        return { kind: "failure", settlement: this.unresolved("alarm", "unavailable", null, null) };

      const page = response.result.page;

      if (
        page.requestCursor !== cursor ||
        page.consistency !== "single-region-strong" ||
        page.fence !== scheduleBefore.fence ||
        page.scheduleVersion !== scheduleBefore.row.scheduleVersion
      )
        return { kind: "failure", settlement: this.unresolved("alarm", "pending", null, null) };

      const envelopePayloads: DecisionInput["pages"][number]["envelopePayloads"][number][] = [];

      for (const membership of page.rows) {
        if (!isWakeMembershipRow(membership))
          return { kind: "failure", settlement: this.unresolved("alarm", "unknown", null, null) };

        const envelopeRead = await this.readPayload(
          actual,
          membership.envelope,
          commandRetirements,
        );

        if (!envelopeRead || !sameRef(envelopeRead.ref, membership.envelope))
          return {
            kind: "failure",
            settlement: this.unresolved(
              "alarm",
              "unavailable",
              membership.operationId,
              membership.attemptId,
            ),
          };

        if (membership.envelope.kind === "admission-candidate") {
          if (envelopeRead.kind !== "admission-candidate")
            return {
              kind: "failure",
              settlement: this.unresolved(
                "alarm",
                "unknown",
                membership.operationId,
                membership.attemptId,
              ),
            };

          envelopePayloads.push({
            kind: "candidate",
            ref: membership.envelope,
            content: envelopeRead.content,
          });
          continue;
        }

        if (membership.envelope.kind === "wake-envelope") {
          if (envelopeRead.kind !== "wake-envelope")
            return {
              kind: "failure",
              settlement: this.unresolved(
                "alarm",
                "unknown",
                membership.operationId,
                membership.attemptId,
              ),
            };

          envelopePayloads.push({
            kind: "wake",
            ref: membership.envelope,
            content: envelopeRead.content,
          });
          continue;
        }

        if (
          membership.envelope.kind !== "queue-delivery-envelope" ||
          envelopeRead.kind !== "queue-delivery-envelope"
        )
          return {
            kind: "failure",
            settlement: this.unresolved(
              "alarm",
              "unknown",
              membership.operationId,
              membership.attemptId,
            ),
          };

        if (envelopeRead.content.job.kind === "candidate") {
          const nested = await this.readPayload(
            actual,
            envelopeRead.content.job.candidate,
            commandRetirements,
          );

          if (
            !nested ||
            nested.kind !== "admission-candidate" ||
            !sameRef(nested.ref, envelopeRead.content.job.candidate)
          )
            return {
              kind: "failure",
              settlement: this.unresolved(
                "alarm",
                "unavailable",
                membership.operationId,
                membership.attemptId,
              ),
            };

          envelopePayloads.push({
            kind: "queue-delivery",
            ref: membership.envelope,
            content: envelopeRead.content,
            job: { kind: "candidate", ref: nested.ref, content: nested.content },
          });
        } else {
          const nested = await this.readPayload(
            actual,
            envelopeRead.content.job.wake,
            commandRetirements,
          );

          if (
            !nested ||
            nested.kind !== "wake-envelope" ||
            !sameRef(nested.ref, envelopeRead.content.job.wake)
          )
            return {
              kind: "failure",
              settlement: this.unresolved(
                "alarm",
                "unavailable",
                membership.operationId,
                membership.attemptId,
              ),
            };

          envelopePayloads.push({
            kind: "queue-delivery",
            ref: membership.envelope,
            content: envelopeRead.content,
            job: { kind: "accepted-wake", ref: nested.ref, content: nested.content },
          });
        }
      }

      pages.push({ query, page, envelopePayloads });
      if (page.nextCursor === null) break;

      if (!page.nextCursor || page.nextCursor === cursor || seenCursors.has(page.nextCursor))
        return { kind: "failure", settlement: this.unresolved("alarm", "unknown", null, null) };

      seenCursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }

    const scheduleAfter = await readSchedule();

    if (!scheduleAfter)
      return { kind: "failure", settlement: this.unresolved("alarm", "unavailable", null, null) };

    return { kind: "ready", scheduleBefore, pages, scheduleAfter };
  }

  private async confirmCloudflareCandidateAlarm(
    context: ActualContext,
    payload: CandidateJobPayload,
    membership: RuntimeApi.WakeMembership,
    handoff: RuntimeApi.ProviderHandoffProof,
    proof: NonNullable<ReturnType<typeof staticAuthorityPolicy.readProviderHandoffProof>>,
    commandRetirements: Promise<void>[],
  ): Promise<"confirmed" | "pending" | "unknown" | "unavailable"> {
    const target = payload.target.content;
    const initialization = payload.initialization.content;
    const candidateRead = await this.readAuthorityRows(
      context,
      {
        kind: "candidate-by-key",
        scopeKey: this.authority.scopeKey,
        key: target.key,
      },
      commandRetirements,
    );

    if (!candidateRead) return "unavailable";
    const candidate = findCandidateInHistory(
      candidateRead.rows,
      target.key,
      target.candidateId,
      target.candidateSequence,
    );

    if (!candidate) return candidate === null ? "pending" : "unknown";

    if (
      candidate.candidateId !== target.candidateId ||
      candidate.candidateSequence !== target.candidateSequence ||
      candidate.operationId !== target.operationId ||
      candidate.initialAttemptId !== target.initialAttemptId ||
      candidate.key.scopeKey !== this.authority.scopeKey ||
      candidate.key.revision !== this.configuration.publicationRevision ||
      !(await sameAuthorityData(candidate.key, target.key)) ||
      !(await sameAuthorityData(initialization.basis.key, target.key)) ||
      !sameRef(candidate.canonicalIntent, target.canonicalIntent) ||
      !sameRef(candidate.selectorManifest, target.selectorManifest) ||
      !sameRef(initialization.canonicalIntent, target.canonicalIntent) ||
      !sameRef(initialization.selectorManifest, target.selectorManifest) ||
      !sameRef(candidate.envelope, payload.target.ref) ||
      !sameRef(candidate.initialization, payload.initialization.ref) ||
      !sameOptionalRef(
        candidate.regenerationRequestAnchor,
        payload.regenerationRequestAnchor?.ref ?? null,
      ) ||
      !candidate.initialAlarmWake ||
      !sameWakeMembership(candidate.initialAlarmWake, membership) ||
      initialization.identity.candidateId !== candidate.candidateId ||
      initialization.identity.operationId !== candidate.operationId ||
      initialization.identity.initialAttemptId !== candidate.initialAttemptId ||
      initialization.identity.candidateSequence !== candidate.candidateSequence ||
      candidate.fence > candidateRead.fence ||
      candidate.expiry !== null ||
      proof.provider !== "cloudflare" ||
      proof.source !== "persisted-wake" ||
      proof.candidateId !== candidate.candidateId ||
      proof.candidateSequence !== candidate.candidateSequence ||
      !sameRef(proof.candidateEnvelope, candidate.envelope) ||
      proof.evidence.provider !== "cloudflare" ||
      proof.evidence.operationId !== candidate.operationId ||
      proof.evidence.attemptId !== candidate.initialAttemptId
    )
      return "unknown";

    if (candidate.state === "carrier-confirmed" || candidate.state === "admission-plan-ready")
      return "pending";

    if (
      (candidate.state !== "prepared" && candidate.state !== "carrier-unknown") ||
      candidate.admissionPlan !== null
    )
      return "pending";

    if (
      payload.regenerationRequestAnchor &&
      clockObservation().observedAt >=
        payload.regenerationRequestAnchor.content.fixedDeadline.epochMs
    )
      return "pending";

    const mutationIdentity = staticAuthorityPolicy.deriveCandidateMutationIdentity({
      scopeKey: candidate.key.scopeKey,
      publicationRevision: candidate.key.revision,
      candidateId: candidate.candidateId,
      expectedCandidateVersion: candidate.rowVersion,
      mutationSequence: candidate.lastMutation.mutationSequence + 1,
    });
    const plan = staticAuthorityPolicy.makeAdvanceAdmissionCandidatePlan({
      candidate,
      mutationIdentity,
      mutation: { phase: "alarm-confirmed", provider: "cloudflare", evidence: proof.evidence },
      anchor:
        payload.regenerationRequestAnchor === null
          ? null
          : {
              ref: payload.regenerationRequestAnchor.ref,
              content: payload.regenerationRequestAnchor.content,
            },
      currentScopeFence: candidateRead.fence,
    });

    if (!plan) return "unknown";
    const committed = await this.executeAuthorityTransition(
      context,
      plan,
      { kind: "candidate-alarm", deliveryProof: handoff },
      payload.regenerationRequestAnchor?.content.fixedDeadline ?? null,
      payload.regenerationRequestAnchor?.ref ?? null,
      commandRetirements,
    );

    if (committed.kind !== "applied")
      return committed.kind === "unavailable"
        ? "unavailable"
        : committed.kind === "pending" ||
            committed.kind === "expired" ||
            committed.kind === "excluded"
          ? "pending"
          : "unknown";

    if (
      !("mutationKind" in committed.receipt) ||
      committed.receipt.mutationKind !== "confirm-alarm-carrier" ||
      committed.receipt.candidateId !== candidate.candidateId ||
      committed.receipt.mutationSequence !== plan.mutationSequence ||
      committed.plan.kind !== "transition" ||
      !(await sameAuthorityData(committed.plan.plan, plan))
    )
      return "unknown";

    return "confirmed";
  }

  private async ensureCloudflareStaticRevisionPolicy(
    context: ActualContext,
    frame: ProviderJobReceiverFrameRecord,
    commandRetirements: Promise<void>[],
    allowBinding = true,
  ): Promise<CloudflareAdmittedPolicySnapshot | null> {
    const local = this.staticRevisionCandidate;

    if (
      !local ||
      local.entry !== frame.entry ||
      local.binding !== frame.binding ||
      context.binding !== frame.binding ||
      local.candidate.kind !== "captured"
    )
      return null;

    if (
      allowBinding &&
      (await this.ensureCloudflareLiveActivation(context, commandRetirements)) !== "ready"
    )
      return null;

    const bytes = local.candidate.bytes.slice();
    const scopeKey = this.authority.scopeKey;
    const policyRef = {
      kind: "static-revision-policy" as const,
      objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
        scopeKey,
        "static-revision-policy",
        local.candidate.digest,
      ),
      digest: local.candidate.digest,
      byteLength: bytes.byteLength,
    };
    let content: PayloadContent<"static-revision-policy">;

    try {
      content = await staticAuthorityPayloadCodec.decode(
        "static-revision-policy",
        policyRef,
        bytes,
      );
    } catch {
      return null;
    }

    if (
      content.scopeKey !== scopeKey ||
      content.applicationId !== this.configuration.applicationId ||
      content.publicationId !== this.configuration.publicationId ||
      content.partitionId !== this.configuration.partitionId ||
      content.revision !== this.configuration.publicationRevision
    )
      return null;

    const readCurrent = async (): Promise<{
      readonly row: RuntimeApi.PublicationRevisionRow;
      readonly fence: number;
    } | null> => {
      const active = await this.authority.currentPublicationRevision(context, commandRetirements);

      if (active.kind !== "active") return null;
      const authenticated = this.authority.readAuthenticatedPublicationRevision(
        context,
        active.revision,
      );

      if (!authenticated) return null;
      const page = await this.readAuthorityRows(
        context,
        { kind: "publication-revision", scopeKey },
        commandRetirements,
      );
      const row = page?.rows[0];

      if (
        !page ||
        page.rows.length !== 1 ||
        !row ||
        !isPublicationRevisionRow(row) ||
        row.currentRevision !== this.configuration.publicationRevision ||
        row.scopeKey !== scopeKey ||
        !sameBytes(
          staticAuthorityPayloadCodec.canonicalBytes(row),
          staticAuthorityPayloadCodec.canonicalBytes(authenticated),
        )
      )
        return null;

      return { row, fence: page.fence };
    };

    let current = await readCurrent();

    if (!current) return null;

    if (current.row.staticPolicy === undefined) {
      if (!allowBinding) return null;
      const stored = await this.persistExactPayload(
        context,
        "static-revision-policy",
        policyRef,
        content,
        bytes,
        null,
        commandRetirements,
      );

      if (stored !== "ready") return null;
      const transitionId = staticAuthorityPolicy.deriveStaticRevisionPolicyTransitionId(
        scopeKey,
        current.row.currentRevision,
      );
      const plan: Extract<
        Parameters<typeof staticAuthorityPolicy.sealAuthorityTransitionCommitPlan>[0]["plan"],
        { readonly kind: "bind-static-revision-policy" }
      > = {
        kind: "bind-static-revision-policy",
        transitionId,
        scopeKey,
        revision: current.row.currentRevision,
        activationEvidence: current.row.activationEvidence,
        expectedAuthorityVersion: current.row.authorityVersion,
        expectedRevisionRowVersion: current.row.rowVersion,
        expectedFence: current.fence,
        policy: policyRef,
        commitAttemptId: staticAuthorityPolicy.deriveAuthorityCommitAttemptId(
          scopeKey,
          transitionId,
        ),
      };
      const committed = await this.executeAuthorityTransition(
        context,
        plan,
        { kind: "none" },
        null,
        null,
        commandRetirements,
      );

      if (committed.kind !== "applied") return null;
      current = await readCurrent();
      if (!current) return null;
    }

    const binding = current.row.staticPolicy;

    if (!binding) return null;
    const transitionId = staticAuthorityPolicy.deriveStaticRevisionPolicyTransitionId(
      scopeKey,
      current.row.currentRevision,
    );

    if (
      binding.commitAttemptId !==
      staticAuthorityPolicy.deriveAuthorityCommitAttemptId(scopeKey, transitionId)
    )
      return null;

    const storedPlan = await this.readStoredAuthorityCommitPlan(
      context,
      binding.commitAttemptId,
      commandRetirements,
    );

    if (
      storedPlan.kind !== "complete" ||
      storedPlan.content.kind !== "transition" ||
      storedPlan.content.plan.kind !== "bind-static-revision-policy"
    )
      return null;

    const plan = storedPlan.content.plan;

    if (
      plan.scopeKey !== scopeKey ||
      plan.revision !== current.row.currentRevision ||
      plan.transitionId !== transitionId ||
      plan.commitAttemptId !== binding.commitAttemptId ||
      plan.expectedAuthorityVersion !== current.row.authorityVersion ||
      plan.expectedRevisionRowVersion + 1 !== current.row.rowVersion ||
      !sameRef(plan.activationEvidence, current.row.activationEvidence) ||
      !sameRef(plan.policy, binding.policy) ||
      storedPlan.content.doAlarmEffect !== null
    )
      return null;

    const marker = await this.readAuthorityCommitMarker(
      context,
      storedPlan.content,
      storedPlan.ref,
      commandRetirements,
    );

    if (
      marker.kind !== "applied" ||
      !("candidateMutation" in marker.receipt) ||
      marker.receipt.candidateMutation !== null ||
      marker.receipt.operationId !== null ||
      marker.marker.expectedFence !== plan.expectedFence ||
      marker.receipt.rowVersion !== marker.marker.rowVersion ||
      marker.receipt.resultingFence !== plan.expectedFence
    )
      return null;

    const saved = await this.readPayload(context, binding.policy, commandRetirements);

    if (!saved || saved.kind !== "static-revision-policy") return null;
    const savedBytes = await staticAuthorityPayloadCodec.encode(
      "static-revision-policy",
      saved.content,
    );

    if (
      savedBytes.digest !== binding.policy.digest ||
      savedBytes.bytes.byteLength !== binding.policy.byteLength
    )
      return null;

    const confirmed = await readCurrent();

    if (
      !confirmed ||
      confirmed.fence !== current.fence ||
      !sameBytes(
        staticAuthorityPayloadCodec.canonicalBytes(confirmed.row),
        staticAuthorityPayloadCodec.canonicalBytes(current.row),
      )
    )
      return null;

    if (!sameRef(binding.policy, policyRef) || !sameBytes(savedBytes.bytes, bytes))
      throw new TypeError("Static revision policy differs from the applied revision policy");

    return Object.freeze({
      scopeKey,
      currentRevision: confirmed.row.currentRevision,
      rowVersion: confirmed.row.rowVersion,
      authorityVersion: confirmed.row.authorityVersion,
      activationEvidence: Object.freeze({ ...confirmed.row.activationEvidence }),
      staticPolicy: Object.freeze({
        version: 1 as const,
        policy: Object.freeze({ ...binding.policy }),
        commitAttemptId: binding.commitAttemptId,
      }),
      fence: confirmed.fence,
    });
  }

  private async ensureCloudflareLiveActivation(
    context: ActualContext,
    commandRetirements: Promise<void>[],
  ): Promise<"ready" | "pending" | "unknown" | "unavailable"> {
    const invocation = this.authority.readPage(context, {
      query: { kind: "publication-revision", scopeKey: this.authority.scopeKey },
      cursor: null,
      limit: 1,
      consistentRead: true,
    });

    commandRetirements.push(invocation.retired);
    let response: Awaited<typeof invocation.result>;

    try {
      response = await invocation.result;
      await invocation.retired;
    } catch {
      return "unavailable";
    }

    if (response.result.kind !== "page") return "unavailable";
    const page = response.result.page;
    const observation = page.cloudflareDeploymentObservation;

    if (
      !observation ||
      observation.scopeKey !== this.authority.scopeKey ||
      observation.activatedIdentity !== this.configuration.publicationRevision ||
      page.fence !== observation.expectedFence
    )
      return "pending";

    const previous = observation.previousRevision;

    if (previous?.currentRevision === observation.activatedIdentity) {
      const current = await this.authority.currentPublicationRevision(context);

      return current.kind === "active"
        ? "ready"
        : current.kind === "unavailable"
          ? "unavailable"
          : "pending";
    }

    const sharedAuthorityVersion = (previous?.authorityVersion ?? 0) + 1;

    if (!Number.isSafeInteger(sharedAuthorityVersion) || sharedAuthorityVersion < 1)
      return "unknown";

    const content: Parameters<typeof staticAuthorityPolicy.issueSharedLiveActivationProof>[3] = {
      scopeKey: this.authority.scopeKey,
      activatedIdentity: observation.activatedIdentity,
      previousActivation: previous?.currentRevision ?? null,
      sharedAuthorityVersion,
      sourceEvidenceDigest: observation.sourceEvidenceDigest,
      cloudflareVersionId: observation.versionId,
      cloudflareVersionIds: observation.versionIds,
    };
    const encoded = await staticAuthorityPayloadCodec.encode("shared-live-activation", content);
    const evidenceRef = {
      kind: "shared-live-activation" as const,
      objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
        this.authority.scopeKey,
        "shared-live-activation",
        encoded.digest,
      ),
      digest: encoded.digest,
      byteLength: encoded.bytes.byteLength,
    };
    const proof = await this.authority.issueObservedCloudflareActivationProof(
      context,
      page,
      evidenceRef,
      content,
    );

    if (!proof) return "unknown";
    const persisted = await this.persistExactPayload(
      context,
      "shared-live-activation",
      evidenceRef,
      content,
      encoded.bytes,
      null,
      commandRetirements,
    );

    if (persisted !== "ready") return persisted === "unavailable" ? "unavailable" : "pending";
    const transitionId =
      "static-authority/cloudflare-live-activation/v1/" +
      (await staticAuthorityPayloadCodec.digestValue({
        scopeKey: this.authority.scopeKey,
        expectedFence: observation.expectedFence,
        previous,
        evidenceRef,
      }));
    const plan: Extract<
      Parameters<typeof staticAuthorityPolicy.sealAuthorityTransitionCommitPlan>[0]["plan"],
      { readonly kind: "record-shared-live-activation" }
    > = {
      kind: "record-shared-live-activation",
      transitionId,
      scopeKey: this.authority.scopeKey,
      activatedIdentity: observation.activatedIdentity,
      sharedAuthorityVersion,
      supersededActivation: previous?.currentRevision ?? null,
      activationEvidence: evidenceRef,
      expectedRevisionRowVersion: previous?.rowVersion ?? null,
      expectedFence: observation.expectedFence,
      commitAttemptId: staticAuthorityPolicy.deriveAuthorityCommitAttemptId(
        this.authority.scopeKey,
        transitionId,
      ),
    };
    const committed = await this.executeAuthorityTransition(
      context,
      plan,
      { kind: "live-activation", proof },
      null,
      null,
      commandRetirements,
    );

    if (committed.kind !== "applied")
      return committed.kind === "unavailable"
        ? "unavailable"
        : committed.kind === "pending" || committed.kind === "expired"
          ? "pending"
          : "unknown";

    if (
      committed.plan.kind !== "transition" ||
      !(await sameAuthorityData(committed.plan.plan, plan)) ||
      !("candidateMutation" in committed.receipt) ||
      committed.receipt.candidateMutation !== null
    )
      return "unknown";

    const current = await this.authority.currentPublicationRevision(context);

    return current.kind === "active"
      ? "ready"
      : current.kind === "unavailable"
        ? "unavailable"
        : "pending";
  }

  private async runCloudflareAlarm(
    context: ServerExecutionContext,
    trigger: Extract<ProviderJobTrigger, { readonly kind: "do-alarm" }>,
    commandRetirements: Promise<void>[],
    allowExpiryRescan = true,
  ): Promise<AuthorityJobSettlement> {
    if (typeof trigger.invocation.invocationId !== "symbol")
      return this.unresolved("alarm", "unknown", null, null);

    if (allowExpiryRescan) {
      const activation = await this.ensureCloudflareLiveActivation(
        context.actual,
        commandRetirements,
      );

      if (activation !== "ready")
        return this.unresolved(
          "alarm",
          activation === "unavailable"
            ? "unavailable"
            : activation === "unknown"
              ? "unknown"
              : "pending",
          null,
          null,
        );
    }

    const readSchedule = () => this.readCloudflareWakeSchedule(context.actual, commandRetirements);
    const snapshot = await this.readCloudflareWakeSnapshot(context.actual, commandRetirements);

    if (snapshot.kind === "failure") return snapshot.settlement;
    const { scheduleBefore, pages, scheduleAfter } = snapshot;

    if (
      scheduleAfter.fence !== scheduleBefore.fence ||
      scheduleAfter.row.scheduleVersion !== scheduleBefore.row.scheduleVersion ||
      scheduleAfter.row.rowVersion !== scheduleBefore.row.rowVersion ||
      scheduleAfter.row.earliestDueAt !== scheduleBefore.row.earliestDueAt
    )
      return this.unresolved("alarm", "pending", null, null);

    const now = clockObservation().observedAt;

    for (const entry of pages) {
      for (const membership of entry.page.rows) {
        if (membership.dueAt > now) continue;

        if (
          membership.envelope.kind !== "admission-candidate" &&
          membership.envelope.kind !== "wake-envelope"
        )
          return this.unresolved("alarm", "unknown", membership.operationId, membership.attemptId);

        const handoff = await this.authority.issuePersistedAlarmProof(
          context.actual,
          membership,
          scheduleBefore.row,
          commandRetirements,
        );
        const proof = staticAuthorityPolicy.readProviderHandoffProof(context.actual, handoff);

        if (
          !proof ||
          proof.provider !== "cloudflare" ||
          proof.source !== "persisted-wake" ||
          proof.scopeKey !== this.authority.scopeKey ||
          proof.operationId !== membership.operationId ||
          proof.attemptId !== membership.attemptId ||
          proof.evidence.provider !== "cloudflare" ||
          proof.evidence.scheduleVersion !== scheduleBefore.row.scheduleVersion
        )
          return this.unresolved("alarm", "unknown", membership.operationId, membership.attemptId);

        if (membership.envelope.kind === "wake-envelope") {
          const wake = await this.readPayload(
            context.actual,
            membership.envelope,
            commandRetirements,
          );

          if (
            !wake ||
            wake.kind !== "wake-envelope" ||
            !sameRef(wake.ref, membership.envelope) ||
            wake.content.envelopeId !== proof.envelopeId ||
            wake.content.operationId !== membership.operationId ||
            wake.content.attemptId !== membership.attemptId
          )
            return this.unresolved(
              "alarm",
              "unknown",
              membership.operationId,
              membership.attemptId,
            );

          const state = await this.readOperationState(
            context.actual,
            membership.operationId,
            commandRetirements,
          );

          if (state.kind !== "operation")
            return this.unresolved(
              "alarm",
              state.kind === "absent" ? "pending" : state.kind,
              membership.operationId,
              membership.attemptId,
            );

          if (state.operation.operationKind !== "invalidate")
            return this.unresolved(
              "alarm",
              "pending",
              membership.operationId,
              membership.attemptId,
            );

          const processed = await this.verifyInvalidationCoverage(
            context.actual,
            null,
            state.operation,
            membership.attemptId,
            commandRetirements,
            membership,
          );

          if (processed.kind !== "wake-settled") return processed;
          const committedSchedule = await readSchedule();

          if (
            !committedSchedule ||
            committedSchedule.fence !== processed.receipt.resultingFence ||
            committedSchedule.row.scheduleVersion <= processed.effect.expectedScheduleVersion ||
            committedSchedule.row.earliestDueAt !== processed.effect.nextAlarmAt
          )
            return this.unresolved(
              "alarm",
              "pending",
              membership.operationId,
              membership.attemptId,
            );

          if (
            committedSchedule.row.earliestDueAt !== null &&
            committedSchedule.row.earliestDueAt <= clockObservation().observedAt
          )
            return this.unresolved(
              "alarm",
              "pending",
              membership.operationId,
              membership.attemptId,
            );

          return {
            kind: "alarm-settled",
            result: {
              kind: "alarm-rearmed",
              scheduleVersion: committedSchedule.row.scheduleVersion,
            },
          };
        }

        const target = await this.readPayload(
          context.actual,
          membership.envelope,
          commandRetirements,
        );

        if (
          !target ||
          target.kind !== "admission-candidate" ||
          !sameRef(target.ref, membership.envelope) ||
          proof.candidateId !== target.content.candidateId ||
          proof.candidateSequence !== target.content.candidateSequence ||
          !sameRef(proof.candidateEnvelope, target.ref)
        )
          return this.unresolved("alarm", "unknown", membership.operationId, membership.attemptId);

        const initialization = await this.readPayload(
          context.actual,
          target.content.initialization,
          commandRetirements,
        );

        if (!initialization || initialization.kind !== "candidate-initialization")
          return this.unresolved(
            "alarm",
            "unavailable",
            membership.operationId,
            membership.attemptId,
          );

        const anchor =
          target.content.regenerationRequestAnchor === null
            ? null
            : await this.readPayload(
                context.actual,
                target.content.regenerationRequestAnchor,
                commandRetirements,
              );

        if (
          target.content.regenerationRequestAnchor !== null &&
          (!anchor || anchor.kind !== "regeneration-request-anchor")
        )
          return this.unresolved(
            "alarm",
            "unavailable",
            membership.operationId,
            membership.attemptId,
          );

        const terminal = await this.readCompletedCandidateExpiry(
          context.actual,
          { target, initialization, regenerationRequestAnchor: anchor },
          commandRetirements,
        );

        if (terminal.kind === "unavailable" || terminal.kind === "unknown")
          return this.unresolved(
            "alarm",
            terminal.kind,
            membership.operationId,
            membership.attemptId,
          );

        if (terminal.kind === "absent") {
          // Selected candidates require their applied election before carrier mutation.
          if (
            target.content.selectedDecision !== undefined ||
            initialization.content.selectedDecision !== undefined
          )
            return this.unresolved(
              "alarm",
              "pending",
              membership.operationId,
              membership.attemptId,
            );

          const confirmed = await this.confirmCloudflareCandidateAlarm(
            context.actual,
            { target, initialization, regenerationRequestAnchor: anchor },
            membership,
            handoff,
            proof,
            commandRetirements,
          );

          if (confirmed === "unavailable" || confirmed === "unknown")
            return this.unresolved(
              "alarm",
              confirmed,
              membership.operationId,
              membership.attemptId,
            );

          if (initialization.content.request.kind !== "invalidation" || anchor !== null)
            return this.unresolved(
              "alarm",
              "pending",
              membership.operationId,
              membership.attemptId,
            );

          const admission = await this.admitCloudflareInvalidationCandidate(
            context.actual,
            { target, initialization, regenerationRequestAnchor: null },
            membership,
            handoff,
            proof,
            commandRetirements,
          );

          if (admission.kind !== "accepted")
            return this.unresolved(
              "alarm",
              admission.kind,
              membership.operationId,
              membership.attemptId,
            );

          const afterAdmission = await this.readCloudflareWakeSnapshot(
            context.actual,
            commandRetirements,
          );

          if (afterAdmission.kind !== "ready")
            return this.unresolved(
              "alarm",
              "unavailable",
              membership.operationId,
              membership.attemptId,
            );

          if (
            afterAdmission.pages.some((page) =>
              page.page.rows.some((current) => sameWakeMembership(current, membership)),
            )
          )
            return this.unresolved(
              "alarm",
              "pending",
              membership.operationId,
              membership.attemptId,
            );

          if (
            afterAdmission.scheduleBefore.row.scheduleVersion !==
              afterAdmission.scheduleAfter.row.scheduleVersion ||
            afterAdmission.scheduleBefore.row.rowVersion !==
              afterAdmission.scheduleAfter.row.rowVersion ||
            afterAdmission.scheduleBefore.row.earliestDueAt !==
              afterAdmission.scheduleAfter.row.earliestDueAt ||
            afterAdmission.scheduleBefore.fence !== afterAdmission.scheduleAfter.fence
          )
            return this.unresolved(
              "alarm",
              "pending",
              membership.operationId,
              membership.attemptId,
            );

          return {
            kind: "alarm-settled",
            result: {
              kind: "alarm-rearmed",
              scheduleVersion: afterAdmission.scheduleAfter.row.scheduleVersion,
            },
          };
        }

        if (terminal.kind !== "complete")
          return this.unresolved("alarm", "pending", membership.operationId, membership.attemptId);

        const candidateRead = await this.readAuthorityRows(
          context.actual,
          {
            kind: "candidate-by-key",
            scopeKey: this.authority.scopeKey,
            key: target.content.key,
          },
          commandRetirements,
        );

        if (!candidateRead)
          return this.unresolved(
            "alarm",
            "unavailable",
            membership.operationId,
            membership.attemptId,
          );

        if (candidateRead.fence !== scheduleBefore.fence) {
          if (allowExpiryRescan)
            return this.runCloudflareAlarm(context, trigger, commandRetirements, false);

          return this.unresolved("alarm", "pending", membership.operationId, membership.attemptId);
        }

        const candidate = findCandidateInHistory(
          candidateRead.rows,
          target.content.key,
          target.content.candidateId,
          target.content.candidateSequence,
        );

        if (!candidate)
          return this.unresolved("alarm", "unknown", membership.operationId, membership.attemptId);

        const decision = await staticAuthorityPolicy.buildWakeScheduleDecisionPlan({
          scopeKey: this.authority.scopeKey,
          expectedFence: scheduleBefore.fence,
          scheduleBefore,
          pages,
          scheduleAfter,
          resolutions: [{ kind: "candidate-terminal", membership, receipt: terminal.receipt }],
        });

        if (
          decision.kind !== "ready" ||
          decision.effect.add.length !== 0 ||
          decision.effect.remove.length !== 1 ||
          decision.effect.remove[0] !== proof.envelopeId
        )
          return this.unresolved("alarm", "unknown", membership.operationId, membership.attemptId);

        const retirement = staticAuthorityPolicy.makeRetireExpiredCandidateWakePlan({
          candidate,
          terminal: terminal.receipt,
          wake: membership,
          expectedFence: candidateRead.fence,
          expectedScheduleVersion: scheduleBefore.row.scheduleVersion,
        });

        if (!retirement)
          return this.unresolved("alarm", "pending", membership.operationId, membership.attemptId);

        const committed = await this.executeAuthorityTransition(
          context.actual,
          retirement,
          { kind: "none" },
          null,
          null,
          commandRetirements,
          undefined,
          decision.effect,
        );

        if (committed.kind !== "applied")
          return this.unresolved(
            "alarm",
            committed.kind === "unavailable"
              ? "unavailable"
              : committed.kind === "pending" ||
                  committed.kind === "expired" ||
                  committed.kind === "excluded"
                ? "pending"
                : "unknown",
            membership.operationId,
            membership.attemptId,
          );

        if (
          !("mutationKind" in committed.receipt) ||
          committed.receipt.mutationKind !== "retire-candidate-wake" ||
          committed.receipt.candidateId !== candidate.candidateId ||
          committed.receipt.mutationSequence !== retirement.mutationSequence ||
          committed.plan.kind !== "transition" ||
          committed.plan.doAlarmEffect === null ||
          committed.plan.doAlarmEffect.nextAlarmAt !== decision.effect.nextAlarmAt
        )
          return this.unresolved("alarm", "unknown", membership.operationId, membership.attemptId);

        const committedSchedule = await readSchedule();

        if (
          !committedSchedule ||
          committedSchedule.row.earliestDueAt !== decision.effect.nextAlarmAt ||
          committedSchedule.row.scheduleVersion <= scheduleBefore.row.scheduleVersion ||
          committedSchedule.fence !== committed.receipt.resultingFence
        )
          return this.unresolved("alarm", "pending", membership.operationId, membership.attemptId);

        if (
          committedSchedule.row.earliestDueAt !== null &&
          committedSchedule.row.earliestDueAt <= clockObservation().observedAt
        )
          return this.unresolved("alarm", "pending", membership.operationId, membership.attemptId);

        return {
          kind: "alarm-settled",
          result: { kind: "alarm-rearmed", scheduleVersion: committedSchedule.row.scheduleVersion },
        };
      }
    }

    const built = await staticAuthorityPolicy.buildWakeScheduleDecisionPlan({
      scopeKey: this.authority.scopeKey,
      expectedFence: scheduleBefore.fence,
      scheduleBefore,
      pages,
      scheduleAfter,
      resolutions: [],
    });

    if (built.kind !== "ready" || !built.plan)
      return this.unresolved("alarm", "pending", null, null);

    if (
      built.effect.nextAlarmAt !== null &&
      built.effect.nextAlarmAt <= clockObservation().observedAt
    )
      return this.unresolved("alarm", "pending", null, null);

    const committed = await this.executeAuthorityTransition(
      context.actual,
      built.plan,
      { kind: "none" },
      null,
      null,
      commandRetirements,
      undefined,
      built.effect,
    );

    if (committed.kind !== "applied")
      return this.unresolved(
        "alarm",
        committed.kind === "unavailable"
          ? "unavailable"
          : committed.kind === "pending" ||
              committed.kind === "expired" ||
              committed.kind === "excluded"
            ? "pending"
            : "unknown",
        null,
        null,
      );

    if (
      committed.plan.kind !== "transition" ||
      committed.plan.plan.kind !== "refresh-wake-schedule" ||
      committed.plan.doAlarmEffect === null ||
      committed.plan.doAlarmEffect.nextAlarmAt !== built.effect.nextAlarmAt
    )
      return this.unresolved("alarm", "unknown", null, null);

    const scheduleAfterCommit = await readSchedule();

    if (!scheduleAfterCommit) return this.unresolved("alarm", "unavailable", null, null);

    if (
      scheduleAfterCommit.row.earliestDueAt !== built.effect.nextAlarmAt ||
      scheduleAfterCommit.row.scheduleVersion <= committed.plan.plan.expectedScheduleVersion ||
      scheduleAfterCommit.fence !== committed.receipt.resultingFence
    )
      return this.unresolved("alarm", "pending", null, null);

    return {
      kind: "alarm-settled",
      result: { kind: "alarm-rearmed", scheduleVersion: scheduleAfterCommit.row.scheduleVersion },
    };
  }

  private async readPayload<K extends PayloadKind>(
    context: ActualContext,
    ref: PayloadRef<K>,
    commandRetirements: Promise<void>[],
  ): Promise<PayloadRead<K> | null> {
    const invocation = this.authority.inspectPayload(context, ref.kind, ref);

    commandRetirements.push(invocation.retired);
    const response = await invocation.result;
    const result = response.result;

    if (!isPayloadContentRead(result, ref.kind, ref)) return null;

    return result;
  }

  private unresolved(
    provider: "sqs" | "alarm" | "invalidation" | "static-generation",
    reason: "pending" | "unknown" | "unavailable",
    operationId: RuntimeApi.OperationId | null,
    attemptId: RuntimeApi.AttemptId | null,
  ): AuthorityJobSettlement {
    const result: ProviderJobResult =
      provider === "sqs"
        ? { kind: "retry-sqs", reason }
        : provider === "alarm"
          ? { kind: "retry-alarm", reason }
          : provider === "invalidation"
            ? { kind: "retry-invalidation", reason }
            : { kind: "retry-static-generation", reason };

    return {
      kind: "unresolved",
      operationId,
      attemptId,
      reason,
      result,
    };
  }

  private closeExecutionAfterSettlement(
    execution: BoundServerExecution,
    settled: Promise<unknown>,
  ): Promise<void> {
    return settled
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        this.runtime.closeExecutionAdmission(execution);
        this.runtime.beginExecutionClose(execution);
        return this.runtime.finishExecutionAdmission(execution);
      });
  }

  private closeExecutionImmediately(execution: BoundServerExecution): Promise<void> {
    this.runtime.closeExecutionAdmission(execution);
    this.runtime.beginExecutionClose(execution);
    return this.runtime.finishExecutionAdmission(execution);
  }
}

function awsQueueArn(configuration: Configuration): string {
  const resources = configuration.resources;

  if (resources.provider !== "aws")
    throw new TypeError("AWS queue identity requires AWS resources");

  const url = new URL(resources.sqsQueueUrl);
  const parts = url.pathname.split("/").filter(Boolean);

  if (parts.length !== 2)
    throw new TypeError("AWS queue URL must contain its account and queue name");

  return "arn:aws:sqs:" + resources.authorityRegion + ":" + parts[0] + ":" + parts[1];
}

function cloudflareAdmissionContentLength(request: Request): number | null {
  const value = request.headers.get("content-length");

  if (value === null || !/^(0|[1-9][0-9]*)$/.test(value)) return null;
  const length = Number(value);

  return Number.isSafeInteger(length) &&
    length >= 1 &&
    length <= MAX_CLOUDFLARE_STATIC_ADMISSION_BYTES
    ? length
    : null;
}

function joinIngressRetirements(originals: readonly Promise<void>[]): Promise<void> {
  return Promise.allSettled(originals).then((outcomes) => {
    const failures: unknown[] = [];

    for (const outcome of outcomes) {
      if (
        outcome.status === "rejected" &&
        !failures.some((cause) => Object.is(cause, outcome.reason))
      )
        failures.push(outcome.reason);
    }

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Static admission retirement failed");
  });
}

function retainRejectedRetirement(commandRetirements: Promise<void>[], cause: unknown): void {
  const original = Promise.reject<void>(cause);

  commandRetirements.push(original);
  void original.catch(() => undefined);
}

function sameCloudflareAdmissionRevision(
  left: CloudflareAdmissionRevisionSnapshot,
  right: CloudflareAdmissionRevisionSnapshot,
): boolean {
  return (
    left.scopeKey === right.scopeKey &&
    left.currentRevision === right.currentRevision &&
    left.rowVersion === right.rowVersion &&
    left.authorityVersion === right.authorityVersion &&
    left.fence === right.fence &&
    sameRef(left.activationEvidence, right.activationEvidence) &&
    (left.staticPolicy === undefined
      ? right.staticPolicy === undefined
      : right.staticPolicy !== undefined &&
        left.staticPolicy.version === right.staticPolicy.version &&
        left.staticPolicy.commitAttemptId === right.staticPolicy.commitAttemptId &&
        sameRef(left.staticPolicy.policy, right.staticPolicy.policy))
  );
}

function snapshotSqsRecord(value: NativeSqsRecord): NativeSqsRecord {
  if (
    !value ||
    typeof value.eventSourceArn !== "string" ||
    typeof value.messageId !== "string" ||
    typeof value.receiptHandle !== "string" ||
    typeof value.body !== "string" ||
    !isPolicyInstant(value.sentAt)
  )
    throw new TypeError("SQS record is incomplete");

  return Object.freeze({
    eventSourceArn: value.eventSourceArn,
    messageId: value.messageId,
    receiptHandle: value.receiptHandle,
    body: value.body,
    sentAt: Object.freeze({ ...value.sentAt }),
  });
}

function decodeQueueMessageBody(body: string): NativeQueueMessageBody {
  let parsed: unknown;

  try {
    parsed = JSON.parse(body);
  } catch {
    throw new TypeError("SQS body is not valid JSON");
  }

  if (!isObject(parsed)) throw new TypeError("SQS body must be an object");

  const keys = Reflect.ownKeys(parsed);
  const expected = ["envelopeRef", "envelopeId", "stepId", "carrierSequence"];

  if (
    keys.length !== expected.length ||
    keys.some((key) => typeof key !== "string" || !expected.includes(key))
  )
    throw new TypeError("SQS body has an unexpected shape");

  const envelopeRef = parsed.envelopeRef;

  if (
    !isObject(envelopeRef) ||
    envelopeRef.kind !== "queue-delivery-envelope" ||
    typeof envelopeRef.objectKey !== "string" ||
    typeof envelopeRef.digest !== "string" ||
    typeof envelopeRef.byteLength !== "number" ||
    !Number.isSafeInteger(envelopeRef.byteLength) ||
    envelopeRef.byteLength < 0 ||
    typeof parsed.envelopeId !== "string" ||
    parsed.envelopeId.length === 0 ||
    typeof parsed.stepId !== "string" ||
    parsed.stepId.length === 0 ||
    typeof parsed.carrierSequence !== "number" ||
    !Number.isSafeInteger(parsed.carrierSequence) ||
    parsed.carrierSequence < 1
  )
    throw new TypeError("SQS body does not contain a valid queue delivery");

  return Object.freeze({
    envelopeRef: Object.freeze({
      ...envelopeRef,
    }) as unknown as RuntimeApi.QueueDeliveryEnvelopeRef,
    envelopeId: parsed.envelopeId,
    stepId: parsed.stepId,
    carrierSequence: parsed.carrierSequence,
  });
}

function addPolicyDuration(
  value: RuntimeApi.PolicyInstant,
  durationMs: number,
): RuntimeApi.PolicyInstant | null {
  const epochMs = value.epochMs + durationMs;

  if (!Number.isSafeInteger(epochMs)) return null;

  return Object.freeze({
    epochMs,
    observationId: globalThis.crypto.randomUUID(),
  });
}

function isPolicyInstant(value: unknown): value is RuntimeApi.PolicyInstant {
  return (
    isObject(value) &&
    typeof value.epochMs === "number" &&
    Number.isSafeInteger(value.epochMs) &&
    typeof value.observationId === "string" &&
    value.observationId.length > 0
  );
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

function findCandidateInHistory(
  rows: readonly RuntimeApi.AuthorityRow[],
  key: RuntimeApi.KeyAddress,
  candidateId: RuntimeApi.CandidateId,
  candidateSequence: number,
): RuntimeApi.AdmissionCandidateRow | null | undefined {
  const ids = new Set<string>();
  const sequences = new Set<number>();
  let found: RuntimeApi.AdmissionCandidateRow | null = null;

  for (const row of rows) {
    if (
      !staticAuthorityPayloadCodec.isAdmissionCandidateRow(row) ||
      row.key.scopeKey !== key.scopeKey ||
      row.key.revision !== key.revision ||
      row.key.keyDigest !== key.keyDigest ||
      !sameRef(row.key.keyBytes, key.keyBytes) ||
      ids.has(row.candidateId) ||
      sequences.has(row.candidateSequence)
    )
      return undefined;

    ids.add(row.candidateId);
    sequences.add(row.candidateSequence);

    if (row.candidateId === candidateId || row.candidateSequence === candidateSequence) {
      if (row.candidateId !== candidateId || row.candidateSequence !== candidateSequence)
        return undefined;

      found = row;
    }
  }

  return found;
}

function latestCandidateInHistory(
  rows: readonly RuntimeApi.AuthorityRow[],
  key: RuntimeApi.KeyAddress,
): RuntimeApi.AdmissionCandidateRow | null | undefined {
  let latest: RuntimeApi.AdmissionCandidateRow | null = null;

  for (const row of rows) {
    if (!staticAuthorityPayloadCodec.isAdmissionCandidateRow(row)) return undefined;
    if (latest === null || row.candidateSequence > latest.candidateSequence) latest = row;
  }

  if (latest === null) return null;
  return findCandidateInHistory(rows, key, latest.candidateId, latest.candidateSequence);
}

async function sameAuthorityData(left: unknown, right: unknown): Promise<boolean> {
  try {
    return (
      (await staticAuthorityPayloadCodec.digestValue(left)) ===
      (await staticAuthorityPayloadCodec.digestValue(right))
    );
  } catch {
    return false;
  }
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

function sameOptionalRef(left: unknown, right: unknown): boolean {
  if (left === null || right === null) return left === right;
  return sameRef(left, right);
}

function sameInstant(left: RuntimeApi.PolicyInstant, right: RuntimeApi.PolicyInstant): boolean {
  return left.epochMs === right.epochMs && left.observationId === right.observationId;
}

function isExternalStepRow(row: RuntimeApi.AuthorityRow): row is RuntimeApi.ExternalStepRow {
  return (
    isObject(row) &&
    typeof row.stepId === "string" &&
    row.stepId.length > 0 &&
    isObject(row.address) &&
    typeof row.address.operationId === "string" &&
    row.address.operationId.length > 0 &&
    typeof row.address.attemptId === "string" &&
    row.address.attemptId.length > 0 &&
    (row.address.phase === "initial" || row.address.phase === "recovery") &&
    row.address.action === "cdn-purge" &&
    typeof row.address.slot === "string" &&
    row.address.slot.length > 0 &&
    isPayloadRef(row.exactRequest, "provider-request") &&
    typeof row.exactTargetDigest === "string" &&
    (row.fixedDeadline === null || isPolicyInstant(row.fixedDeadline)) &&
    ["prepared", "armed", "handoff-observed", "unknown", "observed", "excluded"].includes(
      String(row.state),
    ) &&
    isObject(row.preparation) &&
    typeof row.preparation.transitionId === "string" &&
    typeof row.preparation.commitAttemptId === "string" &&
    isPayloadRef(row.preparation.plan, "authority-commit-plan") &&
    typeof row.preparation.exactPlanDigest === "string" &&
    typeof row.preparation.preparationRowVersion === "number" &&
    Number.isSafeInteger(row.preparation.preparationRowVersion) &&
    isPolicyInstant(row.preparedAt) &&
    (row.armedAt === null || isPolicyInstant(row.armedAt)) &&
    (row.handoffObservedAt === null || isPolicyInstant(row.handoffObservedAt)) &&
    (row.receipt === null || isPayloadRef(row.receipt, "provider-receipt")) &&
    (row.observation === null || isPayloadRef(row.observation, "provider-observation")) &&
    typeof row.rowVersion === "number" &&
    Number.isSafeInteger(row.rowVersion) &&
    row.rowVersion >= 1
  );
}

function isWakeScheduleRow(row: RuntimeApi.AuthorityRow): row is RuntimeApi.WakeScheduleRow {
  return (
    isObject(row) &&
    typeof row.scopeKey === "string" &&
    row.scopeKey.length > 0 &&
    (row.earliestDueAt === null ||
      (typeof row.earliestDueAt === "number" && Number.isSafeInteger(row.earliestDueAt))) &&
    typeof row.scheduleVersion === "number" &&
    Number.isSafeInteger(row.scheduleVersion) &&
    row.scheduleVersion >= 1 &&
    typeof row.rowVersion === "number" &&
    Number.isSafeInteger(row.rowVersion) &&
    row.rowVersion >= 1
  );
}

function isWakeMembershipRow(row: RuntimeApi.AuthorityRow): row is RuntimeApi.WakeMembership {
  return (
    isObject(row) &&
    isObject(row.envelope) &&
    typeof row.envelope.kind === "string" &&
    typeof row.envelope.objectKey === "string" &&
    typeof row.envelope.digest === "string" &&
    typeof row.envelope.byteLength === "number" &&
    typeof row.dueAt === "number" &&
    Number.isSafeInteger(row.dueAt) &&
    typeof row.operationId === "string" &&
    typeof row.attemptId === "string" &&
    typeof row.sequence === "number" &&
    Number.isSafeInteger(row.sequence) &&
    row.sequence >= 1 &&
    typeof row.rowVersion === "number" &&
    Number.isSafeInteger(row.rowVersion) &&
    row.rowVersion >= 1
  );
}

function isScopeFenceRow(row: RuntimeApi.AuthorityRow): row is RuntimeApi.ScopeFenceRow {
  return (
    isObject(row) &&
    typeof row.scopeKey === "string" &&
    typeof row.fence === "number" &&
    Number.isSafeInteger(row.fence) &&
    row.fence >= 1 &&
    typeof row.rowVersion === "number" &&
    Number.isSafeInteger(row.rowVersion) &&
    row.rowVersion >= 1
  );
}

function isCandidateHistoryLink(value: unknown): value is RuntimeApi.CandidateHistoryLink {
  if (!isObject(value) || !isObject(value.lastMutation)) return false;
  const mutation = value.lastMutation;

  return (
    typeof value.candidateId === "string" &&
    value.candidateId.length > 0 &&
    typeof value.candidateSequence === "number" &&
    Number.isSafeInteger(value.candidateSequence) &&
    value.candidateSequence >= 1 &&
    typeof value.candidateRowVersion === "number" &&
    Number.isSafeInteger(value.candidateRowVersion) &&
    value.candidateRowVersion >= 1 &&
    typeof value.candidateCreateCommitAttemptId === "string" &&
    typeof mutation.mutationKind === "string" &&
    typeof mutation.mutationSequence === "number" &&
    Number.isSafeInteger(mutation.mutationSequence) &&
    mutation.mutationSequence >= 1 &&
    (mutation.priorCandidateVersion === null ||
      (typeof mutation.priorCandidateVersion === "number" &&
        Number.isSafeInteger(mutation.priorCandidateVersion) &&
        mutation.priorCandidateVersion >= 1)) &&
    typeof mutation.candidateRowVersion === "number" &&
    Number.isSafeInteger(mutation.candidateRowVersion) &&
    mutation.candidateRowVersion >= 1 &&
    mutation.candidateRowVersion === value.candidateRowVersion &&
    typeof mutation.transitionId === "string" &&
    mutation.transitionId.length > 0 &&
    typeof mutation.commitAttemptId === "string" &&
    mutation.commitAttemptId.length > 0
  );
}

function isCandidateInitializationClosureRow(
  row: RuntimeApi.AuthorityRow,
): row is RuntimeApi.CandidateInitializationClosureRow {
  return (
    isObject(row) &&
    isPayloadRef(row.initialization, "candidate-initialization") &&
    typeof row.candidateId === "string" &&
    row.candidateId.length > 0 &&
    isObject(row.key) &&
    typeof row.key.scopeKey === "string" &&
    typeof row.key.revision === "string" &&
    isPayloadRef(row.key.keyBytes, "idempotency-key") &&
    typeof row.key.keyDigest === "string" &&
    isObject(row.expiry) &&
    isPayloadRef(row.expiry.initialization, "candidate-initialization") &&
    typeof row.expiry.operationId === "string" &&
    isPayloadRef(row.expiry.requestAnchor, "regeneration-request-anchor") &&
    isPolicyInstant(row.expiry.fixedDeadline) &&
    isPolicyInstant(row.expiry.observedAt) &&
    row.expiry.outcome === "timed-out-before-admission" &&
    (row.disposition === "not-created" || row.disposition === "candidate-expired") &&
    (row.candidateHistory === null || isCandidateHistoryLink(row.candidateHistory)) &&
    typeof row.terminalCommitAttemptId === "string" &&
    typeof row.rowVersion === "number" &&
    Number.isSafeInteger(row.rowVersion) &&
    row.rowVersion >= 1
  );
}

function isOperationRow(
  row: RuntimeApi.AuthorityRow,
  scopeKey: RuntimeApi.ScopeKey,
  operationId: RuntimeApi.OperationId,
): row is RuntimeApi.OperationRow {
  if (
    !isObject(row) ||
    !isObject(row.key) ||
    !isObject(row.freshness) ||
    !isObject(row.acceptedClockBinding)
  )
    return false;

  const key = row.key;
  const freshness = row.freshness;
  const acceptedClock = row.acceptedClockBinding;
  const latestOutcome = row.latestOutcome;
  const rowVersion = row.rowVersion;
  const validPhase =
    typeof row.phase === "string" &&
    [
      "candidate",
      "accepted-initial",
      "initial-working",
      "recovery-working",
      "waiting-external",
      "waiting-wake",
      "index-pending",
      "initial-settled",
      "terminal",
      "revoked",
      "timed-out",
    ].includes(row.phase);

  return (
    row.scopeKey === scopeKey &&
    row.operationId === operationId &&
    key.scopeKey === scopeKey &&
    typeof key.revision === "string" &&
    isPayloadRef(key.keyBytes, "idempotency-key") &&
    typeof key.keyDigest === "string" &&
    (row.regenerationRequestAnchor === null ||
      isPayloadRef(row.regenerationRequestAnchor, "regeneration-request-anchor")) &&
    (row.operationKind === "invalidate" || row.operationKind === "regenerate") &&
    (freshness.mode === "revoke" ||
      (freshness.mode === "retain-old" &&
        typeof freshness.finiteStaleWindowMs === "number" &&
        Number.isSafeInteger(freshness.finiteStaleWindowMs) &&
        freshness.finiteStaleWindowMs >= 0)) &&
    (row.requiredPurge === "required" || row.requiredPurge === "not-required") &&
    acceptedClock.operationId === operationId &&
    typeof acceptedClock.attemptId === "string" &&
    acceptedClock.attemptId === row.initialAttemptId &&
    isPolicyInstant(acceptedClock.acceptedAt) &&
    isPolicyInstant(acceptedClock.fixedDeadline) &&
    typeof acceptedClock.durableRowVersion === "number" &&
    Number.isSafeInteger(acceptedClock.durableRowVersion) &&
    typeof row.phase === "string" &&
    validPhase &&
    isPayloadRef(row.canonicalIntent, "canonical-intent") &&
    isPayloadRef(row.selectorManifest, "selector-manifest") &&
    typeof row.initialAttemptId === "string" &&
    (row.activeRecoveryAttempt === null || typeof row.activeRecoveryAttempt === "string") &&
    (row.initialSettlement === null || isPayloadRef(row.initialSettlement, "frozen-outcomes")) &&
    (latestOutcome === null ||
      (isObject(latestOutcome) &&
        (latestOutcome.source === "initial" || latestOutcome.source === "recovery") &&
        typeof latestOutcome.attemptId === "string" &&
        isPayloadRef(latestOutcome.result, "frozen-outcomes") &&
        isPolicyInstant(latestOutcome.settledAt) &&
        typeof latestOutcome.rowVersion === "number" &&
        Number.isSafeInteger(latestOutcome.rowVersion) &&
        latestOutcome.rowVersion >= 1)) &&
    typeof rowVersion === "number" &&
    Number.isSafeInteger(rowVersion) &&
    rowVersion >= 1
  );
}

function isAttemptRow(row: RuntimeApi.AuthorityRow): row is RuntimeApi.AttemptRow {
  if (!isObject(row) || !isObject(row.clock)) return false;

  const operationId = row.operationId;
  const attemptId = row.attemptId;
  const clock = row.clock;
  const ownerEpoch = row.ownerEpoch;
  const progressVersion = row.progressVersion;
  const rowVersion = row.rowVersion;

  return (
    typeof operationId === "string" &&
    operationId.length > 0 &&
    typeof attemptId === "string" &&
    attemptId.length > 0 &&
    (row.kind === "initial" || row.kind === "recovery") &&
    clock.operationId === operationId &&
    clock.attemptId === attemptId &&
    isPolicyInstant(clock.acceptedAt) &&
    isPolicyInstant(clock.fixedDeadline) &&
    typeof clock.durableRowVersion === "number" &&
    Number.isSafeInteger(clock.durableRowVersion) &&
    clock.durableRowVersion >= 1 &&
    typeof row.phase === "string" &&
    typeof ownerEpoch === "number" &&
    Number.isSafeInteger(ownerEpoch) &&
    typeof progressVersion === "number" &&
    Number.isSafeInteger(progressVersion) &&
    typeof rowVersion === "number" &&
    Number.isSafeInteger(rowVersion) &&
    ownerEpoch >= 1 &&
    progressVersion >= 0 &&
    rowVersion >= 1
  );
}

function isPayloadRef(value: unknown, kind: string): boolean {
  return (
    isObject(value) &&
    value.kind === kind &&
    typeof value.objectKey === "string" &&
    typeof value.digest === "string" &&
    typeof value.byteLength === "number" &&
    Number.isSafeInteger(value.byteLength) &&
    value.byteLength >= 0
  );
}

function observedPolicyInstant(): RuntimeApi.PolicyInstant {
  const observation = clockObservation();

  return {
    epochMs: observation.observedAt,
    observationId:
      "candidate-expiry-clock/" +
      String(observation.observedAt) +
      "/" +
      globalThis.crypto.randomUUID(),
  };
}

function clockObservation(): RuntimeApi.ClockObservation {
  const observedAt = Date.now();

  if (!Number.isSafeInteger(observedAt))
    throw new RangeError("Policy clock returned an invalid instant");

  return {
    observedAt,
    clockId: "trusted-local-policy-clock",
  };
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;

  for (let index = 0; index < left.byteLength; index++) {
    if (left[index] !== right[index]) return false;
  }

  return true;
}

function sameFreshness(
  left: RuntimeApi.OperationRow["freshness"],
  right: RuntimeApi.OperationRow["freshness"],
): boolean {
  return (
    left.mode === right.mode &&
    (left.mode === "revoke" ||
      (right.mode === "retain-old" && left.finiteStaleWindowMs === right.finiteStaleWindowMs))
  );
}

function sameProviderEvidence(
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
      ((left.originalFixedDeadline === null && right.originalFixedDeadline === null) ||
        (left.originalFixedDeadline !== null &&
          right.originalFixedDeadline !== null &&
          sameInstant(left.originalFixedDeadline, right.originalFixedDeadline)))
    );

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

function sameVercelNativeMessageOutcome(
  left: VercelNativeMessageOutcome,
  right: VercelNativeMessageOutcome,
): boolean {
  return (
    left.kind === right.kind &&
    (left.kind !== "returned" || (right.kind === "returned" && left.messageId === right.messageId))
  );
}

function isPublicationRevisionRow(
  row: RuntimeApi.AuthorityRow,
): row is RuntimeApi.PublicationRevisionRow {
  return "currentRevision" in row && "activationEvidence" in row && "authorityVersion" in row;
}

function isPreparedCommitAttemptRow(
  row: RuntimeApi.CommitAttemptRow,
): row is RuntimeApi.CommitAttemptRow & { readonly status: "prepared" } {
  return row.status === "prepared";
}

function isPreparedAuthorityCommitResult(value: unknown): value is {
  readonly kind: "prepared" | "existing-same";
  readonly commitAttemptId: string;
  readonly plan: RuntimeApi.SealedPayloadRef<"authority-commit-plan">;
  readonly markerVersion: number;
  readonly exactPlanDigest: string;
} {
  if (!isObject(value) || (value.kind !== "prepared" && value.kind !== "existing-same"))
    return false;

  const plan = value.plan;

  return (
    typeof value.commitAttemptId === "string" &&
    value.commitAttemptId.length > 0 &&
    isSealedPayloadRef(plan, "authority-commit-plan") &&
    typeof value.markerVersion === "number" &&
    Number.isSafeInteger(value.markerVersion) &&
    value.markerVersion >= 1 &&
    typeof value.exactPlanDigest === "string" &&
    value.exactPlanDigest === plan.digest
  );
}

function isAdmissionTransitionReceipt(
  value: RuntimeApi.CandidateMutationReceipt | RuntimeApi.TransitionReceipt,
): value is RuntimeApi.AdmissionTransitionReceipt {
  return "candidateMutation" in value && value.candidateMutation !== null;
}

function isVariantPointerRow(row: RuntimeApi.AuthorityRow): row is RuntimeApi.VariantPointerRow {
  return isObject(row) && "generationStart" in row && "artifacts" in row && "finalizedTags" in row;
}

function isFixedInvalidationPolicy(value: unknown): value is FixedInvalidationPolicyInput {
  if (!isObject(value) || !isObject(value.freshness) || !isObject(value.invalidationBudgets))
    return false;

  const freshness = value.freshness;
  const freshnessValid =
    freshness.mode === "revoke" ||
    (freshness.mode === "retain-old" &&
      typeof freshness.finiteStaleWindowMs === "number" &&
      Number.isSafeInteger(freshness.finiteStaleWindowMs) &&
      freshness.finiteStaleWindowMs >= 1);
  const budgets = value.invalidationBudgets;
  const initialDeadlineMs = budgets.initialDeadlineMs;
  const recoveryAttemptMs = budgets.recoveryAttemptMs;
  const recoveryAdmissionRetentionMs = budgets.recoveryAdmissionRetentionMs;
  const latestLookupGraceMs = budgets.latestLookupGraceMs;

  return (
    freshnessValid &&
    (value.requiredPurge === "required" || value.requiredPurge === "not-required") &&
    (freshness.mode !== "revoke" || value.requiredPurge === "required") &&
    typeof initialDeadlineMs === "number" &&
    Number.isSafeInteger(initialDeadlineMs) &&
    initialDeadlineMs >= 1 &&
    typeof recoveryAttemptMs === "number" &&
    Number.isSafeInteger(recoveryAttemptMs) &&
    recoveryAttemptMs >= 1 &&
    typeof recoveryAdmissionRetentionMs === "number" &&
    Number.isSafeInteger(recoveryAdmissionRetentionMs) &&
    recoveryAdmissionRetentionMs >= 1 &&
    typeof latestLookupGraceMs === "number" &&
    Number.isSafeInteger(latestLookupGraceMs) &&
    latestLookupGraceMs >= 0
  );
}

function isObject(value: unknown): value is Record<PropertyKey, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSealedPayloadRef<K extends PayloadKind>(
  value: unknown,
  kind: K,
): value is PayloadRef<K> {
  return (
    isObject(value) &&
    value.kind === kind &&
    typeof value.objectKey === "string" &&
    typeof value.digest === "string" &&
    typeof value.byteLength === "number" &&
    Number.isSafeInteger(value.byteLength) &&
    value.byteLength >= 0
  );
}

function isPayloadContentRead<K extends PayloadKind>(
  value: unknown,
  kind: K,
  ref: PayloadRef<K>,
): value is PayloadRead<K> {
  return (
    isObject(value) &&
    value.phase === "read" &&
    value.kind === kind &&
    isSealedPayloadRef(value.ref, kind) &&
    sameRef(value.ref, ref) &&
    "content" in value
  );
}

function isPayloadEvidenceRead<K extends PayloadKind>(
  value: unknown,
  kind: K,
  ref: PayloadRef<K>,
): value is {
  readonly phase: "read";
  readonly kind: K;
  readonly ref: PayloadRef<K>;
  readonly content: PayloadContent<K>;
} {
  return isPayloadContentRead(value, kind, ref);
}

function isCandidateInitializationInspection(value: unknown): value is {
  readonly kind: "complete";
  readonly ref: RuntimeApi.SealedPayloadRef<"candidate-initialization">;
  readonly content: RuntimeApi.PayloadContentMap["candidate-initialization"];
} {
  return (
    isObject(value) &&
    !("phase" in value) &&
    value.kind === "complete" &&
    isObject(value.ref) &&
    value.ref.kind === "candidate-initialization" &&
    isObject(value.content)
  );
}

function isAbsentAuthorityCommitPlanInspection(
  value: unknown,
): value is Extract<RuntimeApi.AuthorityCommitPlanInspectionResult, { readonly kind: "absent" }> {
  return isObject(value) && !("phase" in value) && value.kind === "absent";
}

function isCompleteAuthorityCommitPlanInspection(value: unknown): value is {
  readonly kind: "complete";
  readonly ref: RuntimeApi.SealedPayloadRef<"authority-commit-plan">;
  readonly content: RuntimeApi.AuthorityCommitPlan;
} {
  return (
    isObject(value) &&
    !("phase" in value) &&
    value.kind === "complete" &&
    isSealedPayloadRef(value.ref, "authority-commit-plan") &&
    isObject(value.content)
  );
}
