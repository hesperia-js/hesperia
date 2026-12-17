import { WorkerEntrypoint } from "cloudflare:workers";
import {
  configuredStaticScopeFor,
  staticAuthorityPayloadCodec,
  staticAuthorityPolicy,
} from "hesperia/runtime";
import type * as RuntimeApi from "hesperia/runtime";
import type { NativeModuleRuntimeV1 } from "hesperia/runtime";
import type {
  StaticGenerationAdmissionOperationV1,
  StaticGenerationAdmissionRequestV1,
  StaticGenerationAdmissionResultV1,
  StaticSelectedRowPayloadV1,
  StaticServingOperationV1,
  StaticServingResultV1,
} from "hesperia/runtime";
import {
  StaticDurableAuthorityPort,
  captureFilesystemRequestRevisionPolicy,
  isCurrentFilesystemCheckedVisitorRow,
  captureStaticProjectPolicy,
  snapshotRegenerationBuildObservation,
} from "@hesperia/hosting/internal/provider-runtime";
import type { StaticAuthorityDurableObject } from "./durable-object.ts";
import {
  captureCloudflareGeneratedInvalidationPolicy,
  type CloudflareGeneratedInvalidationPolicy,
} from "./startup-policy.ts";
import { readCloudflarePayload } from "./static-authority.ts";

type Runtime = NativeModuleRuntimeV1;
type Configuration = Parameters<Runtime["issueConfiguredProviderInstallation"]>[2];
type Driver = Parameters<Runtime["issueConfiguredProviderInstallation"]>[3];
type WorkerReadDriver = Parameters<Runtime["issueCloudflareWorkerReadProviderInstallation"]>[3];
type ProviderCommand = Exclude<keyof Driver, "configuration">;
type ProviderMethod<K extends ProviderCommand> = Extract<Driver[K], (...args: never[]) => unknown>;
type ProviderUse<K extends ProviderCommand> = Parameters<ProviderMethod<K>>[1];
type ProviderInput<K extends ProviderCommand> = Parameters<ProviderMethod<K>>[0];
type ProviderValue<K extends ProviderCommand> = Awaited<ReturnType<ProviderMethod<K>>>;
type RuntimeContext = ReturnType<Runtime["actualExecutionContextFor"]>;
type RequestOwner = Parameters<Runtime["captureRequestStaticCacheAssociation"]>[1];
type ServingInput = Parameters<typeof staticAuthorityPolicy.decideServing>[0];
type ArtifactSet = ServingInput["artifactSet"];
type ServingDecision = Awaited<ReturnType<typeof staticAuthorityPolicy.decideServing>>;
type PayloadReadResult = Awaited<ReturnType<ProviderMethod<"payloadRead">>>;
type ProducerMetadata = Extract<
  PayloadReadResult["result"],
  { readonly phase: "read"; readonly kind: "producer-metadata" }
>["content"];
type ProviderReceipt = Extract<
  PayloadReadResult["result"],
  { readonly phase: "read"; readonly kind: "provider-receipt" }
>["content"];
type R2PutReceipt = Extract<ProviderReceipt, { readonly kind: "r2-put-confirmed" }>;
type R2ReadReceipt = Extract<ProviderReceipt, { readonly kind: "r2-read-verified" }>;
type ArtifactUploadReceipt = R2PutReceipt | R2ReadReceipt;

/** Bind strong authority reads to the real namespace for one configured scope. */
export function createCloudflareRemoteAuthorityReader(
  configuration: Configuration,
  namespace: DurableObjectNamespace<StaticAuthorityDurableObject>,
): Pick<Driver, "authorityRead"> {
  if (
    configuration.resources.provider !== "cloudflare" ||
    !Object.isFrozen(configuration) ||
    !Object.isFrozen(configuration.resources)
  )
    throw new TypeError("Cloudflare remote authority requires its fixed configuration");

  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);

  return Object.freeze({
    async authorityRead(
      input: ProviderInput<"authorityRead">,
      use: ProviderUse<"authorityRead">,
    ): Promise<ProviderValue<"authorityRead">> {
      const query = input.plan.query;
      const requestedScope =
        query.kind === "key"
          ? query.key.scopeKey
          : query.kind === "selected-pending"
            ? query.address.scopeKey
            : query.scopeKey;

      if (
        requestedScope !== scopeKey ||
        use.context === null ||
        typeof use.context !== "object" ||
        use.commandUse.command !== "authorityRead"
      )
        return { result: { kind: "unavailable" } };

      let requestPlan: ProviderInput<"authorityRead">["plan"];

      try {
        requestPlan = structuredClone(input.plan);
      } catch (snapshotFailure) {
        await staticAuthorityPayloadCodec.digestValue(input.plan);
        throw snapshotFailure;
      }

      const requestBody = JSON.stringify(requestPlan);
      const serializedRequestPlan: unknown = JSON.parse(requestBody);
      const originalPlanDigest = await staticAuthorityPayloadCodec.digestValue(input.plan);
      const serializedPlanDigest =
        await staticAuthorityPayloadCodec.digestValue(serializedRequestPlan);
      const requestSnapshotDigest = await staticAuthorityPayloadCodec.digestValue(requestPlan);

      if (
        originalPlanDigest !== serializedPlanDigest ||
        requestSnapshotDigest !== serializedPlanDigest
      )
        throw new TypeError("Cloudflare authority request is not losslessly representable");

      const stub = namespace.getByName(scopeKey);
      const transportOriginal = stub.fetch("https://hesperia.internal/__hesperia/authority-read", {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/json" },
        body: requestBody,
      });
      const response = await transportOriginal;
      const responseLengthText = response.headers.get("content-length");
      const responseLength =
        responseLengthText !== null && /^(0|[1-9][0-9]*)$/.test(responseLengthText)
          ? Number(responseLengthText)
          : NaN;

      if (!response.body) throw new TypeError("Cloudflare authority response has no body");
      const body = response.body;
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
            "Cloudflare authority body acquisition and cancellation failed",
          );
        }

        throw reason;
      }

      let token: ReturnType<ProviderUse<"authorityRead">["ownResource"]>;

      try {
        token = use.ownResource({ kind: "provider-response-body-stream", reader });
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
        throw new AggregateError(
          failures,
          "Cloudflare authority body ownership and cleanup failed",
        );
      }

      let ownedReader: ReturnType<ProviderUse<"authorityRead">["startResource"]>;

      try {
        ownedReader = use.startResource(token);
      } catch (cause) {
        try {
          const cleanupOriginal = use.commandUse.cleanupResource(token, cause);

          if (cleanupOriginal) await cleanupOriginal;
        } catch (failure) {
          throw new AggregateError(
            [cause, failure],
            "Cloudflare authority resource start and cleanup failed",
          );
        }

        throw cause;
      }

      const chunks: Uint8Array[] = [];
      let total = 0;
      let consumerOriginal: Promise<
        Parameters<ProviderUse<"authorityRead">["handoffResource"]>[1] extends Promise<infer T>
          ? T
          : never
      >;

      try {
        consumerOriginal = (async () => {
          try {
            if (!Number.isSafeInteger(responseLength) || responseLength < 1)
              throw new TypeError("Cloudflare authority response has no fixed length");

            for (;;) {
              const readOriginal = ownedReader.read();
              const part = await readOriginal;

              if (part.done) {
                if (use.resourceCancellationRequested(token)) return { kind: "cancelled" } as const;

                if (total !== responseLength)
                  throw new TypeError(
                    "Cloudflare authority response ended before its fixed length",
                  );

                return { kind: "eof" } as const;
              }

              if (
                !(part.value instanceof Uint8Array) ||
                !Number.isSafeInteger(total + part.value.byteLength) ||
                total + part.value.byteLength > responseLength
              )
                throw new TypeError("Cloudflare authority response has invalid bytes");

              chunks.push(part.value.slice());
              total += part.value.byteLength;
            }
          } catch (reason) {
            try {
              const cancelOriginal = use.commandUse.cleanupResource(token, reason);

              if (cancelOriginal) await cancelOriginal;
            } catch (failure) {
              throw new AggregateError(
                [reason, failure],
                "Cloudflare authority response body and cancellation failed",
              );
            }

            throw reason;
          }
        })();
      } catch (cause) {
        use.failResourceHandoff(token, cause);
        throw cause;
      }

      try {
        use.handoffResource(token, consumerOriginal);
      } catch (cause) {
        const failures: unknown[] = [cause];

        try {
          if (use.resourceHandoffPending(token)) use.failResourceHandoff(token, cause);
          const cleanupOriginal = use.commandUse.cleanupResource(token, cause);

          if (cleanupOriginal) await cleanupOriginal;
        } catch (failure) {
          failures.push(failure);
        }

        try {
          await consumerOriginal;
        } catch (failure) {
          if (!Object.is(failure, cause)) failures.push(failure);
        }

        if (failures.length === 1) throw cause;
        throw new AggregateError(failures, "Cloudflare authority handoff and cleanup failed");
      }

      const outcome = await consumerOriginal;

      if (outcome.kind !== "eof" || !response.ok)
        throw new TypeError("Cloudflare authority read failed");

      const bytes = new Uint8Array(total);
      let offset = 0;

      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }

      const decoded: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes),
      );
      const validated = await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(
        decoded,
        requestPlan,
      );

      if (validated === null) throw new TypeError("Cloudflare authority response is malformed");
      return validated;
    },
  });
}

async function readFixedStartupBody(
  body: ReadableStream<Uint8Array>,
  expectedLength: number,
): Promise<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array>;

  try {
    reader = body.getReader();
  } catch (reason) {
    try {
      await body.cancel(reason);
    } catch (failure) {
      throw new AggregateError(
        [reason, failure],
        "Cloudflare startup body acquisition and cancellation failed",
      );
    }

    throw reason;
  }

  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    for (;;) {
      const readOriginal = reader.read();
      const part = await readOriginal;

      if (part.done) break;

      if (
        !(part.value instanceof Uint8Array) ||
        !Number.isSafeInteger(size + part.value.byteLength) ||
        size + part.value.byteLength > expectedLength
      )
        throw new TypeError("Cloudflare startup body has invalid length");

      chunks.push(part.value.slice());
      size += part.value.byteLength;
    }

    if (size !== expectedLength)
      throw new TypeError("Cloudflare startup body ended before its fixed length");
  } catch (reason) {
    const failures: unknown[] = [reason];

    try {
      await reader.cancel(reason);
    } catch (failure) {
      failures.push(failure);
    }

    try {
      reader.releaseLock();
    } catch (failure) {
      failures.push(failure);
    }

    if (failures.length === 1) throw reason;
    throw new AggregateError(failures, "Cloudflare startup body and cleanup failed");
  }

  reader.releaseLock();
  const bytes = new Uint8Array(size);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

function sameCloudflareVersionIdentity(left: string, right: string): boolean {
  if (left === right) return true;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  return uuid.test(left) && uuid.test(right) && left.toLowerCase() === right.toLowerCase();
}

/** Resolve only a deployment already observed and recorded by the scope Durable Object. */
export async function resolveCloudflareWorkerConfiguration(
  stable: Omit<Configuration, "publicationRevision">,
  namespace: DurableObjectNamespace<StaticAuthorityDurableObject>,
  bucket: R2Bucket,
  versionMetadata: { readonly id: string },
): Promise<Configuration | null> {
  if (
    stable.resources.provider !== "cloudflare" ||
    !Object.isFrozen(stable) ||
    !Object.isFrozen(stable.resources) ||
    typeof versionMetadata.id !== "string" ||
    !versionMetadata.id
  )
    throw new TypeError(
      "Cloudflare Worker startup requires its actual frozen build and version bindings",
    );

  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(stable);
  const stub = namespace.getByName(scopeKey);
  const original = stub.fetch("https://hesperia.internal/__hesperia/authority-read", {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      query: { kind: "publication-revision", scopeKey },
      cursor: null,
      limit: 1,
      consistentRead: true,
    }),
  });
  const response = await original;
  const lengthText = response.headers.get("content-length");
  const length =
    lengthText !== null && /^(0|[1-9][0-9]*)$/.test(lengthText) ? Number(lengthText) : NaN;

  if (!response.body) throw new TypeError("Cloudflare startup authority response has no body");

  if (!Number.isSafeInteger(length) || length < 1) {
    const reason = new TypeError("Cloudflare startup authority response has no fixed length");

    try {
      await response.body.cancel(reason);
    } catch (failure) {
      throw new AggregateError(
        [reason, failure],
        "Cloudflare startup authority response cleanup failed",
      );
    }

    throw reason;
  }

  const bytes = await readFixedStartupBody(response.body, length);

  if (!response.ok) throw new TypeError("Cloudflare startup authority read failed");
  const decoded: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes),
  );

  if (
    !isRecord(decoded) ||
    !isRecord(decoded.result) ||
    decoded.result.kind !== "page" ||
    !isRecord(decoded.result.page) ||
    decoded.result.page.consistency !== "single-region-strong" ||
    decoded.result.page.nextCursor !== null ||
    !Array.isArray(decoded.result.page.rows) ||
    !Number.isSafeInteger(decoded.result.page.fence)
  )
    throw new TypeError("Cloudflare startup authority response is malformed");

  const rows = decoded.result.page.rows;

  if (rows.length === 0) return null;

  if (rows.length !== 1 || !isRecord(rows[0]))
    throw new TypeError("Cloudflare startup revision is ambiguous");

  const row = rows[0];
  const value = row.activationEvidence;

  if (
    row.scopeKey !== scopeKey ||
    typeof row.currentRevision !== "string" ||
    !row.currentRevision ||
    !Number.isSafeInteger(row.authorityVersion) ||
    !Number.isSafeInteger(row.rowVersion) ||
    !isRecord(value) ||
    value.kind !== "shared-live-activation" ||
    typeof value.objectKey !== "string" ||
    typeof value.digest !== "string" ||
    !Number.isSafeInteger(value.byteLength) ||
    (value.byteLength as number) < 1
  )
    throw new TypeError("Cloudflare startup revision has invalid evidence");

  const ref = {
    kind: "shared-live-activation" as const,
    objectKey: value.objectKey,
    digest: value.digest,
    byteLength: value.byteLength as number,
  };

  if (ref.objectKey !== staticAuthorityPayloadCodec.deriveObjectKey(scopeKey, ref.kind, ref.digest))
    throw new TypeError("Cloudflare startup activation evidence has a foreign key");

  const objectOriginal = bucket.get(ref.objectKey);
  const object = await objectOriginal;

  if (!object) return null;

  if (object.size !== ref.byteLength) {
    const reason = new TypeError("Cloudflare startup activation evidence has an invalid length");

    try {
      await object.body.cancel(reason);
    } catch (failure) {
      throw new AggregateError(
        [reason, failure],
        "Cloudflare startup activation evidence cleanup failed",
      );
    }

    throw reason;
  }

  const evidenceBytes = await readFixedStartupBody(object.body, ref.byteLength);
  const evidence = await staticAuthorityPayloadCodec.decode(
    "shared-live-activation",
    ref,
    evidenceBytes,
  );

  if (
    evidence.scopeKey !== scopeKey ||
    evidence.activatedIdentity !== row.currentRevision ||
    evidence.sharedAuthorityVersion !== row.authorityVersion
  )
    throw new TypeError("Cloudflare startup activation evidence does not match its authority row");

  if (
    evidence.cloudflareVersionIds
      ? !evidence.cloudflareVersionIds.some((id) =>
          sameCloudflareVersionIdentity(id, versionMetadata.id),
        )
      : !evidence.cloudflareVersionId ||
        !sameCloudflareVersionIdentity(evidence.cloudflareVersionId, versionMetadata.id)
  )
    return null;

  const recheckOriginal = namespace
    .getByName(scopeKey)
    .fetch("https://hesperia.internal/__hesperia/authority-read", {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: { kind: "publication-revision", scopeKey },
        cursor: null,
        limit: 1,
        consistentRead: true,
      }),
    });
  const recheck = await recheckOriginal;
  const recheckLengthText = recheck.headers.get("content-length");
  const recheckLength =
    recheckLengthText !== null && /^(0|[1-9][0-9]*)$/.test(recheckLengthText)
      ? Number(recheckLengthText)
      : NaN;

  if (!recheck.body) throw new TypeError("Cloudflare startup revision recheck has no body");

  if (!Number.isSafeInteger(recheckLength) || recheckLength < 1) {
    const reason = new TypeError("Cloudflare startup revision recheck has no fixed length");

    try {
      await recheck.body.cancel(reason);
    } catch (failure) {
      throw new AggregateError(
        [reason, failure],
        "Cloudflare startup revision recheck cleanup failed",
      );
    }

    throw reason;
  }

  const recheckBytes = await readFixedStartupBody(recheck.body, recheckLength);

  if (!recheck.ok) throw new TypeError("Cloudflare startup revision recheck failed");
  const rechecked: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(recheckBytes),
  );

  if (
    !isRecord(rechecked) ||
    !isRecord(rechecked.result) ||
    rechecked.result.kind !== "page" ||
    !isRecord(rechecked.result.page) ||
    (await staticAuthorityPayloadCodec.digestValue(rechecked.result.page)) !==
      (await staticAuthorityPayloadCodec.digestValue(decoded.result.page))
  )
    return null;

  return Object.freeze({ ...stable, publicationRevision: row.currentRevision });
}

type CloudflareWorkerReadProviderBinding = Readonly<{
  driver: Parameters<Runtime["issueCloudflareWorkerReadProviderInstallation"]>[3];
  installation: ReturnType<Runtime["issueCloudflareWorkerReadProviderInstallation"]>;
  binding: ReturnType<Runtime["bindConfiguredProvider"]>;
}>;

const MAX_STATIC_ADMISSION_REQUEST_BYTES = 1_048_576;
const MAX_STATIC_ADMISSION_RESPONSE_BYTES = 65_536;

function requestStaticAdmissionForWorker(
  runtime: Runtime,
  configuration: Configuration,
  resourcesForRequest: () => CloudflareWorkerRequestResources,
  resources: CloudflareWorkerRequestResources,
  authority: StaticDurableAuthorityPort,
  entry: object,
  binding: CloudflareWorkerReadProviderBinding["binding"],
  context: RuntimeContext,
  dispatch: Parameters<NonNullable<WorkerReadDriver["staticGenerationAdmission"]>>[1],
): StaticGenerationAdmissionOperationV1 {
  if (
    configuration.resources.provider !== "cloudflare" ||
    !Object.isFrozen(configuration) ||
    !Object.isFrozen(configuration.resources)
  )
    throw new TypeError("Static generation requires the frozen Cloudflare Worker installation");

  const source = runtime.readCloudflareVisitorDispatch(context, dispatch);

  if (!source) throw new TypeError("Static visitor dispatch is unavailable");
  const { owner, request } = source;
  const selectedRow = staticAuthorityPayloadCodec.readStaticGenerationAdmissionRequestV1(request);

  if (!selectedRow || selectedRow.buildIdentity !== runtime.buildIdentity)
    throw new TypeError("Static generation request differs from this installed Worker build");

  const comparison = authority.readCloudflareRequestRevisionPolicyComparison(
    context,
    owner,
    binding,
    request,
    source.comparison,
  );
  const route = comparison?.policy.routes.find((item) => item.routeId === selectedRow.routeId);
  const policyBinding = comparison?.revision.staticPolicy;

  if (
    !comparison ||
    !route ||
    !policyBinding ||
    comparison.policy.buildIdentity !== selectedRow.buildIdentity ||
    comparison.policy.renderIdentity !== selectedRow.renderIdentity ||
    comparison.policy.routeTreeIdentity !== selectedRow.routeTreeIdentity ||
    !isCurrentFilesystemCheckedVisitorRow(entry, runtime, context, owner, request) ||
    (route.freshness === "retain" && route.staleRetentionMs === null)
  )
    throw new TypeError("Static visitor admission lacks the compared route policy");

  const deadline = source.originalObservation.epochMs + route.resolved.durationMs;

  if (!Number.isSafeInteger(deadline)) throw new TypeError("Static visitor deadline is invalid");

  const assertCurrent = (): void => {
    owner.assertActive();
    runtime.assertCurrentRequestStaticCacheAssociation(context, owner);
    const configured = configuredStaticScopeFor(context);

    if (
      !configured ||
      configured.configuration !== configuration ||
      context.binding !== binding ||
      resourcesForRequest() !== resources ||
      !runtime.readCloudflareVisitorDispatch(context, dispatch) ||
      !authority.readCloudflareRequestRevisionPolicyComparison(
        context,
        owner,
        binding,
        request,
        source.comparison,
      ) ||
      !isCurrentFilesystemCheckedVisitorRow(entry, runtime, context, owner, request)
    )
      throw new TypeError("Static generation lost its exact installed Worker configuration");
  };

  assertCurrent();
  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);
  const freshness =
    route.freshness === "revoke"
      ? { mode: "revoke" as const }
      : { mode: "retain-old" as const, finiteStaleWindowMs: route.staleRetentionMs! };
  const rpcRequest: NonNullable<
    ReturnType<typeof staticAuthorityPayloadCodec.readCloudflareStaticAdmissionRequestV3>
  > = {
    version: 3,
    scopeKey,
    applicationId: configuration.applicationId,
    publicationId: configuration.publicationId,
    partitionId: configuration.partitionId,
    publicationRevision: configuration.publicationRevision,
    selectedRow: {
      version: 1,
      row: selectedRow,
      request: {
        kind: "visitor",
        rawKeyBytes: Array.from(source.rawKeyBytes),
        freshness,
        requiredPurge: "not-required",
      },
      routePolicy: {
        routeId: route.routeId,
        policy: policyBinding.policy,
        bindingCommitAttemptId: policyBinding.commitAttemptId,
        budget: route.resolved,
      },
    },
    originalObservation: source.originalObservation,
  };

  if (!staticAuthorityPayloadCodec.readCloudflareStaticAdmissionRequestV3(rpcRequest))
    throw new TypeError("Static visitor admission is not a valid V3 request");

  const requestText = JSON.stringify(rpcRequest);
  const requestBytes = new TextEncoder().encode(requestText);

  if (requestBytes.byteLength < 1 || requestBytes.byteLength > MAX_STATIC_ADMISSION_REQUEST_BYTES)
    throw new RangeError("Static generation admission request exceeds its fixed bound");

  const stub = resources.namespace.getByName(scopeKey);

  const result = (async (): Promise<StaticGenerationAdmissionResultV1> => {
    const requestDigest = await staticAuthorityPayloadCodec.digestValue(rpcRequest);

    assertCurrent();
    const serializedRequest: unknown = JSON.parse(requestText);

    if (requestDigest !== (await staticAuthorityPayloadCodec.digestValue(serializedRequest)))
      throw new TypeError("Static generation admission request is not losslessly representable");

    assertCurrent();
    const checkedAt = Date.now();

    if (!Number.isSafeInteger(checkedAt) || checkedAt < 0 || checkedAt >= deadline)
      return { kind: "unavailable" };

    const original = stub.fetch(
      "https://hesperia.internal/__hesperia/static-generation-admission",
      {
        method: "POST",
        redirect: "manual",
        headers: {
          "content-type": "application/json; charset=utf-8",
          "content-length": String(requestBytes.byteLength),
        },
        body: requestBytes,
        signal: owner.signal,
      },
    );
    let response: Response;

    try {
      response = await original;
    } catch {
      return { kind: "unknown" };
    }

    try {
      assertCurrent();
    } catch (reason) {
      if (response.body !== null) {
        try {
          await response.body.cancel(reason);
        } catch (failure) {
          throw new AggregateError([reason, failure], "Static admission response cleanup failed");
        }
      }

      return { kind: "unknown" };
    }

    if (response.body === null) return { kind: "unknown" };
    const responseLengthText = response.headers.get("content-length");
    const responseLength =
      responseLengthText !== null && /^(0|[1-9][0-9]*)$/.test(responseLengthText)
        ? Number(responseLengthText)
        : NaN;

    if (
      !Number.isSafeInteger(responseLength) ||
      responseLength < 1 ||
      responseLength > MAX_STATIC_ADMISSION_RESPONSE_BYTES
    ) {
      const reason = new TypeError("Static admission response has no bounded fixed length");

      try {
        await response.body.cancel(reason);
      } catch (failure) {
        throw new AggregateError(
          [reason, failure],
          "Static admission response length and cancellation failed",
        );
      }

      assertCurrent();
      return { kind: "unknown" };
    }

    const bytes = await readStaticResponseBody(
      response.body,
      responseLength,
      assertCurrent,
      owner.signal,
      "admission",
    );

    assertCurrent();
    if (!response.ok) return { kind: "unknown" };

    let decoded: unknown;

    try {
      decoded = JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes),
      );
    } catch {
      return { kind: "unknown" };
    }

    if (
      !isRecord(decoded) ||
      Reflect.ownKeys(decoded).length !== 3 ||
      decoded.version !== 3 ||
      decoded.trigger !== "visitor" ||
      !("result" in decoded)
    )
      return { kind: "unknown" };

    const admission = staticAuthorityPayloadCodec.readStaticGenerationAdmissionResultV1(
      decoded.result,
    );

    if (!admission) return { kind: "unknown" };

    if (
      admission.kind === "admitted" &&
      (admission.scopeKey !== scopeKey ||
        admission.publicationRevision !== configuration.publicationRevision ||
        admission.variantId !== selectedRow.variantId)
    )
      return { kind: "unknown" };

    return admission;
  })();
  const settled = result.then(
    () => undefined,
    (reason) => Promise.reject(reason),
  );

  void settled.catch(() => undefined);
  return Object.freeze({ result, settled, retired: settled });
}

async function readStaticResponseBody(
  body: ReadableStream<Uint8Array>,
  expectedLength: number,
  assertCurrent: () => void,
  signal: AbortSignal,
  kind: "admission" | "artifact cache",
): Promise<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array>;

  try {
    reader = body.getReader();
  } catch (reason) {
    try {
      await body.cancel(reason);
    } catch (failure) {
      throw new AggregateError(
        [reason, failure],
        `Static ${kind} response reader and cleanup failed`,
      );
    }

    throw reason;
  }

  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      signal.throwIfAborted();
      const readOriginal = reader.read();
      const part = await readOriginal;

      assertCurrent();
      signal.throwIfAborted();

      if (part.done) {
        if (total !== expectedLength)
          throw new TypeError(`Static ${kind} response ended before its fixed length`);

        break;
      }

      if (
        !(part.value instanceof Uint8Array) ||
        !Number.isSafeInteger(total + part.value.byteLength) ||
        total + part.value.byteLength > expectedLength
      )
        throw new TypeError(`Static ${kind} response contains invalid bytes`);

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
    throw new AggregateError(failures, `Static ${kind} response read and cleanup failed`);
  }

  reader.releaseLock();
  const bytes = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

function serveCloudflareStaticRequest(
  runtime: Runtime,
  authority: StaticDurableAuthorityPort,
  entry: object,
  configuration: Configuration,
  resourcesForRequest: () => CloudflareWorkerRequestResources,
  context: RuntimeContext,
  owner: RequestOwner,
  method: "GET" | "HEAD",
  request: StaticGenerationAdmissionRequestV1,
  invocation: Parameters<NonNullable<WorkerReadDriver["staticServing"]>>[4],
  startupPolicy: () =>
    | Promise<Awaited<ReturnType<typeof captureFilesystemRequestRevisionPolicy>>>
    | undefined,
  bindingForEntry: () => CloudflareWorkerReadProviderBinding["binding"],
): StaticServingOperationV1 {
  let visitorAdmission: StaticGenerationAdmissionOperationV1 | undefined;
  const result = (async (): Promise<StaticServingResultV1> => {
    const assertCurrent = (): void => {
      owner.assertActive();
      runtime.assertCurrentRequestStaticCacheAssociation(context, owner);
      const configured = configuredStaticScopeFor(context);

      if (!configured || configured.configuration !== configuration)
        throw new TypeError("Static serving lost its exact installed Worker configuration");
    };

    assertCurrent();
    const row = staticAuthorityPayloadCodec.readStaticGenerationAdmissionRequestV1(request);

    if (!row || row.buildIdentity !== runtime.buildIdentity)
      throw new TypeError("Static serving requires this Worker entry's selected row");

    const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);
    const servingView = await authority.readServingView(context, scopeKey, row.variantId);

    assertCurrent();

    if (servingView.kind === "no-current-artifact") {
      const candidate = startupPolicy();

      if (candidate) {
        if (!isCurrentFilesystemCheckedVisitorRow(entry, runtime, context, owner, request))
          return { kind: "unavailable" };

        const selected = runtime.bindVisitorSelectedServing(context, owner, request, invocation);

        if (!selected) return { kind: "unavailable" };
        const selectedIsCurrent = (): boolean =>
          runtime.bindVisitorSelectedServing(context, owner, request, invocation) === selected;
        const local = await candidate;

        assertCurrent();
        if (!selectedIsCurrent()) return { kind: "unavailable" };

        if (context.binding !== bindingForEntry())
          throw new TypeError("Static serving lost its request policy binding");

        if (local.kind !== "captured") return { kind: "unavailable" };
        const policy = await staticAuthorityPayloadCodec.decode(
          "static-revision-policy",
          {
            kind: "static-revision-policy",
            objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
              scopeKey,
              "static-revision-policy",
              local.digest,
            ),
            digest: local.digest,
            byteLength: local.bytes.byteLength,
          },
          local.bytes,
        );

        assertCurrent();
        if (!selectedIsCurrent()) return { kind: "unavailable" };

        if (
          context.binding !== bindingForEntry() ||
          policy.scopeKey !== scopeKey ||
          policy.applicationId !== configuration.applicationId ||
          policy.publicationId !== configuration.publicationId ||
          policy.partitionId !== configuration.partitionId ||
          policy.revision !== configuration.publicationRevision ||
          policy.buildIdentity !== row.buildIdentity ||
          policy.renderIdentity !== row.renderIdentity ||
          policy.routeTreeIdentity !== row.routeTreeIdentity ||
          !policy.routes.some((route) => route.routeId === row.routeId)
        )
          return { kind: "unavailable" };

        const comparison = await authority.compareCloudflareRequestRevisionPolicy(
          context,
          owner,
          bindingForEntry(),
          local,
          request,
        );

        assertCurrent();
        if (!selectedIsCurrent()) return { kind: "unavailable" };
        if (comparison.kind !== "match" || !comparison.comparison) return { kind: "unavailable" };
        visitorAdmission = runtime.invokeCloudflareVisitorAdmission(
          context,
          owner,
          request,
          invocation,
          selected,
          comparison.comparison,
        );
        await visitorAdmission.result;
        return { kind: "unavailable" };
      }

      return { kind: "unavailable" };
    }

    if (servingView.kind !== "complete") return { kind: "unavailable" };

    const decision = await authority.decideServing(context, servingView.view, servingView.token);

    assertCurrent();

    if (decision.kind !== "serve")
      return decision.kind === "deny" ? { kind: "unavailable" } : { kind: "unavailable" };

    const servingInput = decision.decisionInput;

    if (!("selectedRow" in servingInput.generationStart)) return { kind: "unavailable" };
    const selectedRowRef = servingInput.generationStart.selectedRow;
    const selectedRow = await readWorkerPayload(
      runtime,
      authority,
      context,
      owner,
      assertCurrent,
      configuration,
      "static-selected-row",
      selectedRowRef,
    );

    if (!selectedRow) return { kind: "unavailable" };

    const body = bodyCandidates(decision.artifactSet).find(
      (candidate) =>
        staticAuthorityPolicy.artifactCachePath(candidate.originKey) === decision.cacheKey,
    );

    if (!body) return { kind: "unavailable" };

    const metadata = await readWorkerPayload(
      runtime,
      authority,
      context,
      owner,
      assertCurrent,
      configuration,
      "producer-metadata",
      decision.artifactSet.metadata,
    );

    if (!metadata)
      throw new TypeError(
        "Static producer metadata could not be authenticated; check artifact storage and the current static format",
      );

    const uploadReceipt = await readWorkerPayload(
      runtime,
      authority,
      context,
      owner,
      assertCurrent,
      configuration,
      "provider-receipt",
      body.uploadReceipt,
    );

    if (
      !uploadReceipt ||
      (uploadReceipt.kind !== "r2-put-confirmed" && uploadReceipt.kind !== "r2-read-verified")
    )
      return { kind: "unavailable" };

    const readbackReceipt = await readWorkerPayload(
      runtime,
      authority,
      context,
      owner,
      assertCurrent,
      configuration,
      "provider-receipt",
      body.readbackReceipt,
    );

    if (!readbackReceipt || readbackReceipt.kind !== "r2-read-verified")
      return { kind: "unavailable" };

    const authorized = await prepareStaticRouteArtifact(
      context,
      method,
      row,
      selectedRow,
      configuration,
      servingInput,
      metadata,
      uploadReceipt,
      readbackReceipt,
      assertCurrent,
    );

    assertCurrent();

    let readDirectly = metadata.responseHeaders.some(([name, value]) => {
      const lowerName = name.toLowerCase();
      const lowerValue = value.toLowerCase();

      return (
        (lowerName === "connection" || lowerName === "proxy-connection") &&
        (lowerValue.includes(INTERNAL_ARTIFACT_DIGEST_HEADER) || lowerValue.includes("cache-tag"))
      );
    });

    try {
      artifactCacheTagForTarget(authorized.cacheKey);
    } catch (reason) {
      if (!(reason instanceof RangeError)) throw reason;
      readDirectly = true;
    }

    let bodyBytes: Uint8Array | undefined;

    if (readDirectly) {
      bodyBytes = await readWorkerPayload(
        runtime,
        authority,
        context,
        owner,
        assertCurrent,
        configuration,
        authorized.body.source.kind,
        authorized.body.source,
      );
      assertCurrent();
      if (!(bodyBytes instanceof Uint8Array)) return { kind: "unavailable" };
    }

    if (bodyBytes === undefined) {
      const cache = resourcesForRequest().artifactCache;

      assertCurrent();
      bodyBytes = await readAuthorizedCacheBody(
        cache,
        authorized,
        metadata,
        assertCurrent,
        owner.signal,
      );
      assertCurrent();
    }

    if (!(bodyBytes instanceof Uint8Array)) return { kind: "unavailable" };

    const response = await finishAuthorizedArtifactResponse(
      method,
      undefined,
      metadata,
      authorized,
      bodyBytes,
      assertCurrent,
    );

    assertCurrent();
    return { kind: "served", response };
  })();
  const settled = result.then(
    () => undefined,
    (reason) => Promise.reject(reason),
  );

  void settled.catch(() => undefined);
  const retired = (async (): Promise<void> => {
    const failures: unknown[] = [];

    try {
      await settled;
    } catch (failure) {
      failures.push(failure);
    }

    if (visitorAdmission) {
      try {
        await visitorAdmission.settled;
      } catch (failure) {
        if (!failures.includes(failure)) failures.push(failure);
      }

      if (visitorAdmission.retired !== visitorAdmission.settled) {
        try {
          await visitorAdmission.retired;
        } catch (failure) {
          if (!failures.includes(failure)) failures.push(failure);
        }
      }
    }

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Static serving and visitor admission retirement failed");
  })();

  void retired.catch(() => undefined);
  return Object.freeze({ result, settled, retired });
}

function readWorkerPayload<K extends RuntimeApi.PayloadKind>(
  _runtime: Runtime,
  authority: StaticDurableAuthorityPort,
  context: RuntimeContext,
  owner: RequestOwner,
  assertCurrent: () => void,
  configuration: Configuration,
  kind: K,
  ref: RuntimeApi.SealedPayloadRef<K>,
): Promise<RuntimeApi.PayloadContentMap[K] | undefined>;
async function readWorkerPayload(
  _runtime: Runtime,
  authority: StaticDurableAuthorityPort,
  context: RuntimeContext,
  owner: RequestOwner,
  assertCurrent: () => void,
  configuration: Configuration,
  kind: RuntimeApi.PayloadKind,
  ref: RuntimeApi.SealedPayloadRef<RuntimeApi.PayloadKind>,
): Promise<RuntimeApi.PayloadContentMap[RuntimeApi.PayloadKind] | undefined> {
  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);

  if (authority.scopeKey !== scopeKey)
    throw new TypeError("Payload read scope does not match the fixed provider configuration");

  const invocation = authority.inspectPayload(context, kind, ref);
  let response: PayloadReadResult;

  try {
    response = await invocation.result;
  } catch (reason) {
    try {
      await invocation.retired;
    } catch (retirementFailure) {
      throw new AggregateError(
        [reason, retirementFailure],
        "Static payload read and provider retirement failed",
      );
    }

    throw reason;
  }

  owner.assertActive();
  assertCurrent();
  await invocation.retired;
  owner.assertActive();
  assertCurrent();
  const result = response.result;

  if (
    !isRecord(result) ||
    !("phase" in result) ||
    result.phase !== "read" ||
    result.kind !== kind ||
    !sameRef(result.ref, ref)
  )
    return undefined;

  return result.content;
}

interface CloudflareWorkerRequestResources {
  readonly namespace: DurableObjectNamespace<StaticAuthorityDurableObject>;
  readonly bucket: R2Bucket;
  readonly artifactCache: Pick<Fetcher, "fetch">;
  readonly platformContext?: Pick<ExecutionContext, "waitUntil">;
}

interface CloudflareWorkerPolicyStartup {
  readonly invalidationPolicy: CloudflareGeneratedInvalidationPolicy;
  readonly regenerationBuildObservation: unknown;
  readonly deployedOverrides:
    | { readonly kind: "absent" }
    | { readonly kind: "present"; readonly value: unknown };
}

/** Install the Worker's real read commands for one same-build Runtime entry. */
export function bindCloudflareWorkerReadProvider(
  runtime: Runtime,
  entry: object,
  moduleCustody: object,
  configuration: Configuration,
  resourcesForRequest: () => CloudflareWorkerRequestResources | undefined,
  policyStartup?: CloudflareWorkerPolicyStartup,
): CloudflareWorkerReadProviderBinding {
  if (typeof resourcesForRequest !== "function")
    throw new TypeError("Cloudflare Worker reads require the current resource resolver");

  const currentResources = (): CloudflareWorkerRequestResources => {
    const resources = resourcesForRequest();

    if (
      !resources ||
      !resources.namespace ||
      typeof resources.namespace.getByName !== "function" ||
      !resources.bucket ||
      typeof resources.bucket.get !== "function" ||
      !resources.artifactCache ||
      typeof resources.artifactCache.fetch !== "function"
    )
      throw new TypeError("Cloudflare Worker reads require the current invocation's bindings");

    return resources;
  };
  const selectedInvocationResources = (): CloudflareWorkerRequestResources => {
    const resources = currentResources();

    if (
      !Object.isFrozen(resources) ||
      !resources.platformContext ||
      typeof resources.platformContext.waitUntil !== "function"
    )
      throw new TypeError("Selected admission requires the actual platform invocation");

    return resources;
  };
  const startupInputs = policyStartup
    ? (() => {
        const policy = captureCloudflareGeneratedInvalidationPolicy(
          policyStartup.invalidationPolicy,
        );
        const build = snapshotRegenerationBuildObservation(
          policyStartup.regenerationBuildObservation,
        );

        return {
          project: captureStaticProjectPolicy(policy, build, policyStartup.deployedOverrides),
          invalidationBudgets: policy.invalidationBudgets,
        };
      })()
    : undefined;
  let candidateOriginal:
    | Promise<Awaited<ReturnType<typeof captureFilesystemRequestRevisionPolicy>>>
    | undefined;
  let bound: CloudflareWorkerReadProviderBinding["binding"] | undefined;
  const bindingForEntry = (): CloudflareWorkerReadProviderBinding["binding"] => {
    if (!bound) throw new TypeError("Static serving has no installed Worker binding");
    return bound;
  };
  const authority = new StaticDurableAuthorityPort(runtime, entry, configuration);
  const driver: WorkerReadDriver = Object.freeze({
    configuration,
    selectedInvocationResources,
    authorityRead: (input, use) =>
      createCloudflareRemoteAuthorityReader(
        configuration,
        currentResources().namespace,
      ).authorityRead(input, use),
    payloadRead: (input, use) => {
      if (
        use.context === null ||
        typeof use.context !== "object" ||
        use.commandUse.command !== "payloadRead"
      )
        return Promise.resolve({
          result: { kind: "unavailable" },
        } as ProviderValue<"payloadRead">);

      return readCloudflarePayload(configuration, currentResources().bucket, input, use);
    },
    staticGenerationAdmission: (context, dispatch) =>
      requestStaticAdmissionForWorker(
        runtime,
        configuration,
        currentResources,
        currentResources(),
        authority,
        entry,
        bindingForEntry(),
        context,
        dispatch,
      ),
    staticServing: (context, owner, method, request, invocation) =>
      serveCloudflareStaticRequest(
        runtime,
        authority,
        entry,
        configuration,
        currentResources,
        context,
        owner,
        method,
        request,
        invocation,
        () => candidateOriginal,
        bindingForEntry,
      ),
  });
  const installation = runtime.issueCloudflareWorkerReadProviderInstallation(
    entry,
    moduleCustody,
    configuration,
    driver,
  );
  const binding = runtime.bindConfiguredProvider(entry, moduleCustody, installation);

  bound = binding;

  if (startupInputs) {
    const resources = selectedInvocationResources();
    let launch!: () => void;
    const ready = new Promise<void>((resolve) => {
      launch = resolve;
    });

    candidateOriginal = ready.then(() =>
      captureFilesystemRequestRevisionPolicy({
        entry,
        companion: runtime.ownerForEntry(entry),
        nativeRuntime: runtime,
        moduleCustody,
        configuration,
        project: startupInputs.project,
        invalidationBudgets: startupInputs.invalidationBudgets,
      }),
    );
    const retirement = candidateOriginal.then(() => undefined);

    void candidateOriginal.catch(() => undefined);
    void retirement.catch(() => undefined);
    resources.platformContext!.waitUntil(retirement);
    launch();
  }

  return Object.freeze({ driver, installation, binding });
}

interface ArtifactCacheBindings {
  readonly STATIC_ARTIFACTS: R2Bucket;
}

type PublishedBody =
  | Extract<ArtifactSet, { readonly kind: "resumable-document" }>["document"]
  | Extract<ArtifactSet, { readonly kind: "resumable-document" }>["navigation"]
  | Extract<ArtifactSet, { readonly kind: "server-only-document" }>["document"]
  | Extract<ArtifactSet, { readonly kind: "terminal-response" }>["responseBody"];
type PublishedBodyKind = PublishedBody["source"]["kind"];

export interface ArtifactCacheIdentityV1 {
  readonly schemaVersion: 1;
  readonly applicationId: string;
  readonly publicationId: string;
  readonly partitionId: string;
  readonly publicationRevision: string;
  readonly scopeKey: string;
  readonly artifactKind: PublishedBodyKind;
  readonly originKey: string;
  readonly digest: string;
  readonly byteLength: number;
}

export async function authorizeArtifactCacheRequest(
  context: RuntimeContext,
  configuration: Configuration,
  servingInput: ServingInput,
): Promise<ServingDecision> {
  if (
    context === null ||
    typeof context !== "object" ||
    configuration.resources.provider !== "cloudflare" ||
    servingInput.context !== context ||
    servingInput.scopeKey !== staticAuthorityPolicy.deriveConfiguredScopeKey(configuration)
  )
    return { kind: "ineligible", reason: "mismatch" };

  return staticAuthorityPolicy.decideServing(servingInput);
}

export async function artifactCacheIdentity(
  context: RuntimeContext,
  configuration: Configuration,
  servingInput: ServingInput,
  body: PublishedBody,
): Promise<ArtifactCacheIdentityV1> {
  if (configuration.resources.provider !== "cloudflare")
    throw new TypeError("Artifact cache identity requires Cloudflare configuration");

  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);
  const artifactSet = servingInput.artifactSet;
  const decision = await authorizeArtifactCacheRequest(context, configuration, servingInput);

  if (
    decision.kind !== "serve" ||
    decision.cacheKey !== staticAuthorityPolicy.artifactCachePath(body.originKey) ||
    servingInput.generationStart.scopeKey !== scopeKey ||
    !bodyCandidates(artifactSet).some((candidate) => samePublishedBody(candidate, body))
  )
    throw new TypeError("Artifact cache identity is outside the current authorized serving set");

  return Object.freeze({
    schemaVersion: 1 as const,
    applicationId: configuration.applicationId,
    publicationId: configuration.publicationId,
    partitionId: configuration.partitionId,
    publicationRevision: configuration.publicationRevision,
    scopeKey,
    artifactKind: body.source.kind,
    originKey: body.originKey,
    digest: body.digest,
    byteLength: body.byteLength,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameRef(left: unknown, right: unknown): boolean {
  if (!isRecord(left) || !isRecord(right)) return false;

  return (
    left.kind === right.kind &&
    left.objectKey === right.objectKey &&
    left.digest === right.digest &&
    left.byteLength === right.byteLength
  );
}

function samePublishedBody(left: PublishedBody, right: PublishedBody): boolean {
  return (
    sameRef(left.source, right.source) &&
    left.originKey === right.originKey &&
    left.digest === right.digest &&
    left.byteLength === right.byteLength &&
    sameRef(left.uploadReceipt, right.uploadReceipt) &&
    sameRef(left.readbackReceipt, right.readbackReceipt)
  );
}

function sameFreshness(
  left: ProducerMetadata["oldOutputFreshness"],
  right: ArtifactSet["oldOutputFreshness"],
): boolean {
  return (
    left.mode === right.mode &&
    (left.mode === "revoke" ||
      (right.mode === "retain-old" && left.finiteStaleWindowMs === right.finiteStaleWindowMs))
  );
}

function sameAgePolicy(
  left: ProducerMetadata["ageStalePolicy"],
  right: ArtifactSet["ageStalePolicy"],
): boolean {
  return (
    left.mode === right.mode &&
    (left.mode === "disabled" ||
      (right.mode === "finite" &&
        left.intervalMs === right.intervalMs &&
        left.source === right.source))
  );
}

function bodyCandidates(artifactSet: ArtifactSet): readonly PublishedBody[] {
  if (artifactSet.kind === "resumable-document")
    return [artifactSet.document, artifactSet.navigation];

  if (artifactSet.kind === "server-only-document") return [artifactSet.document];

  return [artifactSet.responseBody];
}

function metadataMatchesArtifact(
  scopeKey: string,
  generationStart: ServingInput["generationStart"],
  artifactSet: ArtifactSet,
  metadata: ProducerMetadata,
): boolean {
  const start = generationStart;
  const tags = artifactSet.tags;

  return (
    start.scopeKey === scopeKey &&
    staticAuthorityPayloadCodec.isProducerMetadata(metadata) &&
    metadata.artifactKind === artifactSet.kind &&
    metadata.publicationRevision === start.publicationRevision &&
    metadata.generationId === start.generationId &&
    metadata.generationOrdinal === start.generationOrdinal &&
    metadata.passId === start.passId &&
    metadata.attemptId === start.attemptId &&
    metadata.variantId === start.variantId &&
    metadata.variantVersion === start.variantVersion &&
    metadata.pageId === start.pageId &&
    metadata.routeId === start.routeId &&
    metadata.routeNodeId === start.routeNodeId &&
    metadata.routeTreeIdentity === start.routeTreeIdentity &&
    metadata.buildIdentity === start.buildIdentity &&
    metadata.scopeFenceAtStart === start.scopeFenceAtStart &&
    metadata.bodyCompletedAt.epochMs === metadata.generatedAt.epochMs &&
    metadata.bodyCompletedAt.observationId === metadata.generatedAt.observationId &&
    Number.isSafeInteger(metadata.responseStatus) &&
    metadata.responseStatus >= 100 &&
    metadata.responseStatus <= 599 &&
    sameRef(tags.association, artifactSet.association) &&
    sameFreshness(metadata.oldOutputFreshness, artifactSet.oldOutputFreshness) &&
    sameAgePolicy(metadata.ageStalePolicy, artifactSet.ageStalePolicy) &&
    metadata.generatedAt.epochMs === artifactSet.generatedAt.epochMs &&
    metadata.generatedAt.observationId === artifactSet.generatedAt.observationId &&
    (metadata.configuredStaleAt === null
      ? artifactSet.configuredStaleAt === null
      : artifactSet.configuredStaleAt !== null &&
        metadata.configuredStaleAt.epochMs === artifactSet.configuredStaleAt.epochMs &&
        metadata.configuredStaleAt.observationId === artifactSet.configuredStaleAt.observationId)
  );
}

/** Map one exact canonical artifact path to a bounded, case-insensitive-safe Cache-Tag. */
export function artifactCacheTagForTarget(target: string): string {
  if (
    !target.startsWith("/") ||
    target.startsWith("//") ||
    target.includes("?") ||
    target.includes("#") ||
    target.split("").some((character) => {
      const codeUnit = character.charCodeAt(0);

      return codeUnit <= 0x20 || codeUnit === 0x7f;
    })
  )
    throw new TypeError("Artifact cache targets must be canonical paths without queries");

  let decodedPath: string;

  try {
    decodedPath = target
      .slice(1)
      .split("/")
      .map((part) => decodeURIComponent(part))
      .join("/");
  } catch {
    throw new TypeError("Artifact cache target has invalid path encoding");
  }

  if (!decodedPath || staticAuthorityPolicy.artifactCachePath(decodedPath) !== target)
    throw new TypeError("Artifact cache target is not canonically encoded");

  const bytes = new TextEncoder().encode(target);
  const prefix = "hesperia-";
  const encodedLength = Math.ceil((bytes.byteLength * 8) / 5);

  if (prefix.length + encodedLength > 1024)
    throw new RangeError("Artifact cache target exceeds Cloudflare's Cache-Tag limit");

  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let output = "";
  let value = 0;
  let bits = 0;

  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;

    while (bits >= 5) {
      bits -= 5;
      output += alphabet[(value >>> bits) & 31];
    }
  }

  if (bits > 0) output += alphabet[(value << (5 - bits)) & 31];

  return prefix + output;
}

async function readArtifactBytes(bucket: R2Bucket, key: string): Promise<Uint8Array | null> {
  let object: R2ObjectBody | R2Object | null;

  try {
    object = await bucket.get(key);
  } catch {
    return null;
  }

  if (object === null) return null;

  if (
    object.key !== key ||
    !Number.isSafeInteger(object.size) ||
    object.size < 0 ||
    !("body" in object) ||
    !object.body
  ) {
    if ("body" in object && object.body) await object.body.cancel();

    return null;
  }

  try {
    const bytes = new Uint8Array(await object.arrayBuffer());

    return bytes.byteLength === object.size ? bytes : null;
  } catch {
    await object.body.cancel();

    return null;
  }
}

function parseArtifactOriginPath(pathname: string): string {
  if (
    !pathname.startsWith("/hesperia/artifact-origin/") ||
    pathname.includes("?") ||
    pathname.includes("#")
  )
    throw new TypeError("Artifact cache path is not canonical");

  const decoded = pathname
    .slice(1)
    .split("/")
    .map((part) => decodeURIComponent(part))
    .join("/");

  if (staticAuthorityPolicy.artifactCachePath(decoded) !== pathname)
    throw new TypeError("Artifact cache path has noncanonical encoding");

  return decoded;
}

function parseArtifactOriginKey(
  originKey: string,
): readonly [string, "document-body" | "navigation-body", string, string] {
  const prefix = "hesperia/artifact-origin/";

  if (!originKey.startsWith(prefix))
    throw new TypeError("Artifact origin key has an invalid prefix");

  const bytes = new TextEncoder().encode(originKey.slice(prefix.length));
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let offset = 0;
  const fields: string[] = [];

  for (let field = 0; field < 4; field++) {
    const colon = bytes.indexOf(58, offset);

    if (colon < offset) throw new TypeError("Artifact origin key field length is missing");

    const lengthText = decoder.decode(bytes.slice(offset, colon));

    if (!/^(0|[1-9][0-9]*)$/.test(lengthText))
      throw new TypeError("Artifact origin key field length is invalid");

    const length = Number(lengthText);

    if (!Number.isSafeInteger(length) || length < 0)
      throw new TypeError("Artifact origin key field length is unsafe");

    const begin = colon + 1;
    const finish = begin + length;

    if (finish > bytes.byteLength) throw new TypeError("Artifact origin key field is truncated");

    fields.push(decoder.decode(bytes.slice(begin, finish)));
    offset = finish;
  }

  const scopeKey = fields[0];
  const bodyKind = fields[1];
  const bodyDigest = fields[2];
  const metadataDigest = fields[3];

  if (
    offset !== bytes.byteLength ||
    !scopeKey ||
    !bodyKind ||
    !bodyDigest ||
    !metadataDigest ||
    (bodyKind !== "document-body" && bodyKind !== "navigation-body")
  )
    throw new TypeError("Artifact origin key has trailing, empty, or invalid fields");

  return [scopeKey, bodyKind, bodyDigest, metadataDigest];
}

// Cache hits bypass the entrypoint; this separates its success responses from HTTP errors.
const INTERNAL_ARTIFACT_DIGEST_HEADER = "x-hesperia-internal-artifact-digest";

function createArtifactResponse(
  method: "GET" | "HEAD",
  cacheFill: { readonly path: string; readonly digest: string } | undefined,
  metadata: ProducerMetadata,
  bodyBytes: Uint8Array,
): Response {
  if (!staticAuthorityPayloadCodec.isProducerMetadata(metadata))
    throw new TypeError(
      "Producer metadata is invalid or incompatible; use an artifact from the current static format",
    );

  const terminal = metadata.terminalResponse;

  if (terminal?.body === "null" && bodyBytes.byteLength !== 0)
    throw new TypeError("A null terminal response body cannot contain artifact bytes");

  const headers = new Headers();

  for (const [name, value] of metadata.responseHeaders) headers.append(name, value);

  if (cacheFill !== undefined) {
    headers.append("Cache-Tag", artifactCacheTagForTarget(cacheFill.path));
    headers.set(INTERNAL_ARTIFACT_DIGEST_HEADER, cacheFill.digest);
  }

  const responseBody =
    method === "HEAD" ||
    terminal?.body === "null" ||
    metadata.responseStatus === 204 ||
    metadata.responseStatus === 205 ||
    metadata.responseStatus === 304
      ? null
      : bodyBytes;

  const response = new Response(responseBody, {
    status: metadata.responseStatus,
    ...(terminal === null ? {} : { statusText: terminal.statusText }),
    headers,
  });

  if (terminal !== null) {
    const expectedCookies = metadata.responseHeaders
      .filter(([name]) => name.toLowerCase() === "set-cookie")
      .map(([, value]) => value);

    if (expectedCookies.length > 0) {
      if (typeof response.headers.getSetCookie !== "function")
        throw new TypeError("The native response cannot preserve terminal Set-Cookie values");

      const actualCookies = response.headers.getSetCookie();

      if (
        actualCookies.length !== expectedCookies.length ||
        actualCookies.some((value, index) => value !== expectedCookies[index])
      )
        throw new TypeError("The native response changed terminal Set-Cookie values");
    }
  }

  return response;
}

/**
 * Build a cacheable response from the actual Runtime payload reads.
 *
 * The caller owns the authority read, current serving decision, producer-metadata payload read,
 * document payload read, and outer HTTP response retirement. This helper binds the bytes and
 * headers to those sealed refs; it does not authorize a cache hit.
 */
export async function createArtifactCacheResponse(
  context: RuntimeContext,
  request: Request,
  configuration: Configuration,
  servingInput: ServingInput,
  metadata: ProducerMetadata,
  uploadReceipt: ArtifactUploadReceipt,
  readbackReceipt: R2ReadReceipt,
  bodyBytes: Uint8Array,
): Promise<Response> {
  if (
    context === null ||
    typeof context !== "object" ||
    configuration.resources.provider !== "cloudflare" ||
    servingInput.context !== context ||
    (request.method !== "GET" && request.method !== "HEAD")
  )
    throw new TypeError(
      "Artifact cache work requires its actual Cloudflare execution and serving token",
    );

  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);

  if (servingInput.scopeKey !== scopeKey)
    throw new TypeError("Serving request is outside the configured Cloudflare scope");

  const url = new URL(request.url);

  if (url.search !== "" || url.hash !== "")
    throw new TypeError("Cached artifact URLs must not contain a query or fragment");

  return createAuthorizedArtifactResponse(
    context,
    request.method,
    url.pathname,
    url.pathname,
    configuration,
    servingInput,
    metadata,
    uploadReceipt,
    readbackReceipt,
    bodyBytes,
  );
}

/** @internal Serve a visitor route from its separately authorized artifact origin. */
export async function createStaticRouteArtifactResponse(
  runtime: Runtime,
  context: RuntimeContext,
  owner: RequestOwner,
  method: "GET" | "HEAD",
  request: StaticGenerationAdmissionRequestV1,
  selectedRow: StaticSelectedRowPayloadV1,
  configuration: Configuration,
  servingInput: ServingInput,
  metadata: ProducerMetadata,
  uploadReceipt: ArtifactUploadReceipt,
  readbackReceipt: R2ReadReceipt,
  bodyBytes: Uint8Array,
): Promise<Response> {
  if (method !== "GET" && method !== "HEAD")
    throw new TypeError("Static response requires an actual GET or HEAD method");

  const assertCurrent = (): void => {
    owner.assertActive();
    runtime.assertCurrentRequestStaticCacheAssociation(context, owner);
    const configured = configuredStaticScopeFor(context);

    if (!configured || configured.configuration !== configuration)
      throw new TypeError("Static response lost its exact installed Worker configuration");
  };
  const authorized = await prepareStaticRouteArtifact(
    context,
    method,
    request,
    selectedRow,
    configuration,
    servingInput,
    metadata,
    uploadReceipt,
    readbackReceipt,
    assertCurrent,
  );

  assertCurrent();
  return finishAuthorizedArtifactResponse(
    method,
    undefined,
    metadata,
    authorized,
    bodyBytes,
    assertCurrent,
  );
}

async function prepareStaticRouteArtifact(
  context: RuntimeContext,
  method: "GET" | "HEAD",
  request: StaticGenerationAdmissionRequestV1,
  selectedRow: StaticSelectedRowPayloadV1,
  configuration: Configuration,
  servingInput: ServingInput,
  metadata: ProducerMetadata,
  uploadReceipt: ArtifactUploadReceipt,
  readbackReceipt: R2ReadReceipt,
  assertCurrent: () => void,
): Promise<AuthorizedArtifact> {
  if (method !== "GET" && method !== "HEAD")
    throw new TypeError("Static response requires an actual GET or HEAD method");

  assertCurrent();

  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);
  const start = servingInput.generationStart;

  if (
    configuration.resources.provider !== "cloudflare" ||
    !(await sameSelectedRowRequest(request, selectedRow, assertCurrent)) ||
    selectedRow.scopeKey !== scopeKey ||
    selectedRow.applicationId !== configuration.applicationId ||
    selectedRow.publicationId !== configuration.publicationId ||
    selectedRow.partitionId !== configuration.partitionId ||
    selectedRow.publicationRevision !== configuration.publicationRevision ||
    !("selectedRow" in start) ||
    !("operationId" in start) ||
    !("fixedDeadline" in start) ||
    !("regenerationRequestAnchor" in start) ||
    start.scopeKey !== scopeKey ||
    start.publicationRevision !== configuration.publicationRevision ||
    start.buildIdentity !== selectedRow.buildIdentity ||
    start.routeTreeIdentity !== selectedRow.routeTreeIdentity ||
    start.routeId !== selectedRow.routeId ||
    start.routeNodeId !== selectedRow.routeNodeId ||
    start.variantId !== selectedRow.variantId ||
    start.routeAncestorIds.length !== selectedRow.routeAncestorIds.length ||
    start.routeAncestorIds.some((id, index) => id !== selectedRow.routeAncestorIds[index])
  )
    throw new TypeError("Current serving generation does not match this selected static row");

  assertCurrent();

  const selectedRowSeal = await staticAuthorityPayloadCodec.encode(
    "static-selected-row",
    selectedRow,
  );

  assertCurrent();
  const selectedRowObjectKey = staticAuthorityPayloadCodec.deriveObjectKey(
    scopeKey,
    "static-selected-row",
    selectedRowSeal.digest,
  );

  if (
    start.selectedRow.kind !== "static-selected-row" ||
    start.selectedRow.objectKey !== selectedRowObjectKey ||
    start.selectedRow.digest !== selectedRowSeal.digest ||
    start.selectedRow.byteLength !== selectedRowSeal.bytes.byteLength
  )
    throw new TypeError("Serving generation does not retain this exact sealed static row");

  return prepareAuthorizedArtifact(
    context,
    undefined,
    configuration,
    servingInput,
    metadata,
    uploadReceipt,
    readbackReceipt,
    assertCurrent,
  );
}

async function sameSelectedRowRequest(
  request: StaticGenerationAdmissionRequestV1,
  selectedRow: StaticSelectedRowPayloadV1,
  assertCurrent: () => void,
): Promise<boolean> {
  let requestRowDigest: string;

  try {
    requestRowDigest = await staticAuthorityPayloadCodec.digestValue(request.rowGraph);
  } catch {
    return false;
  }

  assertCurrent();

  let selectedRowDigest: string;

  try {
    selectedRowDigest = await staticAuthorityPayloadCodec.digestValue(selectedRow.rowGraph);
  } catch {
    return false;
  }

  assertCurrent();

  return (
    request.version === selectedRow.version &&
    request.buildIdentity === selectedRow.buildIdentity &&
    request.renderIdentity === selectedRow.renderIdentity &&
    request.routeTreeIdentity === selectedRow.routeTreeIdentity &&
    request.routeId === selectedRow.routeId &&
    request.routeNodeId === selectedRow.routeNodeId &&
    request.canonicalPathname === selectedRow.canonicalPathname &&
    request.variantId === selectedRow.variantId &&
    request.routeAncestorIds.length === selectedRow.routeAncestorIds.length &&
    request.routeAncestorIds.every((id, index) => id === selectedRow.routeAncestorIds[index]) &&
    requestRowDigest === selectedRowDigest
  );
}

async function createAuthorizedArtifactResponse(
  context: RuntimeContext,
  method: "GET" | "HEAD",
  responsePath: string | undefined,
  expectedArtifactPath: string | undefined,
  configuration: Configuration,
  servingInput: ServingInput,
  metadata: ProducerMetadata,
  uploadReceipt: ArtifactUploadReceipt,
  readbackReceipt: R2ReadReceipt,
  bodyBytes: Uint8Array,
  assertCurrent?: () => void,
): Promise<Response> {
  const authorized = await prepareAuthorizedArtifact(
    context,
    expectedArtifactPath,
    configuration,
    servingInput,
    metadata,
    uploadReceipt,
    readbackReceipt,
    assertCurrent,
  );

  assertCurrent?.();
  return finishAuthorizedArtifactResponse(
    method,
    responsePath,
    metadata,
    authorized,
    bodyBytes,
    assertCurrent,
  );
}

interface AuthorizedArtifact {
  readonly body: PublishedBody;
  readonly cacheKey: string;
}

function bypassArtifactCache(metadata: ProducerMetadata): boolean {
  let tagCount = 1;

  for (const [name, value] of metadata.responseHeaders) {
    const lowerName = name.toLowerCase();

    if (
      (lowerName === "cache-control" ||
        lowerName === "cdn-cache-control" ||
        lowerName === "cloudflare-cdn-cache-control") &&
      (value.toLowerCase().includes(INTERNAL_ARTIFACT_DIGEST_HEADER) ||
        value.toLowerCase().includes("cache-tag"))
    )
      return true;

    if (lowerName !== "cache-tag") continue;

    for (const tag of value.split(",")) {
      if (tag.length === 0 || tag.length > 1024 || !/^[\x21-\x7e]+$/.test(tag)) return true;
      tagCount++;
      if (tagCount > 1000) return true;
    }
  }

  return false;
}

async function readAuthorizedCacheBody(
  cache: Pick<Fetcher, "fetch">,
  authorized: AuthorizedArtifact,
  metadata: ProducerMetadata,
  assertCurrent: () => void,
  signal: AbortSignal,
): Promise<Uint8Array> {
  signal.throwIfAborted();
  const original = cache.fetch(`https://hesperia.internal${authorized.cacheKey}`, {
    method: "GET",
    redirect: "manual",
    signal,
    ...(bypassArtifactCache(metadata) ? { cache: "no-store" as const } : {}),
  });
  const response = await original;
  let readerOwnsBody = false;

  try {
    assertCurrent();
    signal.throwIfAborted();

    if (response.headers.get(INTERNAL_ARTIFACT_DIGEST_HEADER) !== authorized.body.digest)
      throw new TypeError("Artifact cache did not return its expected success discriminator");

    if (response.body === null) {
      if (authorized.body.byteLength !== 0)
        throw new TypeError("Artifact cache returned no body for a nonempty artifact");

      return new Uint8Array();
    }

    readerOwnsBody = true;
    return await readStaticResponseBody(
      response.body,
      authorized.body.byteLength,
      assertCurrent,
      signal,
      "artifact cache",
    );
  } catch (reason) {
    if (!readerOwnsBody && response.body !== null) {
      try {
        await response.body.cancel(reason);
      } catch (failure) {
        throw new AggregateError([reason, failure], "Artifact cache response and cleanup failed");
      }
    }

    throw reason;
  }
}

async function prepareAuthorizedArtifact(
  context: RuntimeContext,
  expectedArtifactPath: string | undefined,
  configuration: Configuration,
  servingInput: ServingInput,
  metadata: ProducerMetadata,
  uploadReceipt: ArtifactUploadReceipt,
  readbackReceipt: R2ReadReceipt,
  assertCurrent?: () => void,
): Promise<AuthorizedArtifact> {
  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);
  const decision = await authorizeArtifactCacheRequest(context, configuration, servingInput);

  assertCurrent?.();

  if (
    decision.kind !== "serve" ||
    (expectedArtifactPath !== undefined && decision.cacheKey !== expectedArtifactPath)
  )
    throw new TypeError("Current authority policy does not allow this static artifact");

  const artifactSet = servingInput.artifactSet;
  const servingView = servingInput.view;
  const encodedMetadata = await staticAuthorityPayloadCodec.encode("producer-metadata", metadata);

  assertCurrent?.();

  if (
    servingView.scopeKey !== scopeKey ||
    !metadataMatchesArtifact(scopeKey, servingInput.generationStart, artifactSet, metadata) ||
    encodedMetadata.digest !== artifactSet.metadata.digest ||
    encodedMetadata.bytes.byteLength !== artifactSet.metadata.byteLength
  )
    throw new TypeError("Producer metadata does not belong to the current artifact set");

  const body = bodyCandidates(artifactSet).find(
    (candidate) =>
      staticAuthorityPolicy.artifactCachePath(candidate.originKey) === decision.cacheKey,
  );

  if (
    !body ||
    body.originKey !==
      staticAuthorityPolicy.deriveArtifactOriginKey(scopeKey, body.source, artifactSet.metadata)
  )
    throw new TypeError("Serving decision does not identify a canonical artifact in this set");

  const resources = configuration.resources;

  if (
    resources.provider !== "cloudflare" ||
    uploadReceipt.bucket !== resources.r2BucketName ||
    uploadReceipt.objectKey !== body.originKey ||
    (uploadReceipt.kind === "r2-put-confirmed" &&
      (uploadReceipt.version.length === 0 || uploadReceipt.etag.length === 0)) ||
    uploadReceipt.digest !== body.digest ||
    uploadReceipt.byteLength !== body.byteLength ||
    readbackReceipt.bucket !== resources.r2BucketName ||
    readbackReceipt.objectKey !== body.originKey ||
    readbackReceipt.digest !== body.digest ||
    readbackReceipt.byteLength !== body.byteLength ||
    body.source.digest !== body.digest ||
    body.source.byteLength !== body.byteLength
  )
    throw new TypeError("Read body and R2 receipts do not match the immutable artifact reference");

  return { body, cacheKey: decision.cacheKey };
}

async function finishAuthorizedArtifactResponse(
  method: "GET" | "HEAD",
  responsePath: string | undefined,
  metadata: ProducerMetadata,
  authorized: AuthorizedArtifact,
  bodyBytes: Uint8Array,
  assertCurrent?: () => void,
): Promise<Response> {
  const encodedBody = await staticAuthorityPayloadCodec.encode(
    authorized.body.source.kind,
    bodyBytes,
  );

  assertCurrent?.();

  if (
    encodedBody.digest !== authorized.body.digest ||
    encodedBody.bytes.byteLength !== authorized.body.byteLength
  )
    throw new TypeError("Read body and R2 receipts do not match the immutable artifact reference");

  return createArtifactResponse(
    method,
    responsePath === undefined ? undefined : { path: responsePath, digest: authorized.body.digest },
    metadata,
    bodyBytes,
  );
}

/**
 * Purges tags only in this named WorkerEntrypoint cache namespace.
 *
 * The outer provider must authenticate the target identities before calling this method. The
 * returned Promise is the original native purge Promise.
 */
type ArtifactCachePurgeRequestV1 = {
  readonly schemaVersion: 1;
  readonly targets: readonly string[];
};

export class ArtifactCache extends WorkerEntrypoint<ArtifactCacheBindings> {
  /**
   * Reads immutable artifact bytes and producer metadata for GET and HEAD cache fills.
   * Malformed paths and missing, incomplete, or invalid R2 objects return uncacheable errors.
   * The address identifies data only; an uncached caller must still check current authority.
   */
  async fetch(request: Request): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD")
      return new Response(null, {
        status: 405,
        headers: { Allow: "GET, HEAD", "Cache-Control": "no-store" },
      });

    try {
      const url = new URL(request.url);

      if (url.search !== "" || url.hash !== "")
        throw new TypeError("Artifact cache requests cannot have a query or fragment");

      const originKey = parseArtifactOriginPath(url.pathname);
      const parts = parseArtifactOriginKey(originKey);
      const metadataKey = staticAuthorityPayloadCodec.deriveObjectKey(
        parts[0],
        "producer-metadata",
        parts[3],
      );
      const metadataBytes = await readArtifactBytes(this.env.STATIC_ARTIFACTS, metadataKey);

      if (metadataBytes === null)
        return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

      const metadataRef: ArtifactSet["metadata"] = {
        kind: "producer-metadata",
        objectKey: metadataKey,
        digest: parts[3],
        byteLength: metadataBytes.byteLength,
      };
      let metadata: ProducerMetadata;

      try {
        metadata = await staticAuthorityPayloadCodec.decode(
          "producer-metadata",
          metadataRef,
          metadataBytes,
        );
      } catch {
        return new Response(
          request.method === "HEAD"
            ? null
            : "Static artifact metadata is invalid or incompatible; use an artifact from the current static format.",
          { status: 502, headers: { "Cache-Control": "no-store" } },
        );
      }

      const bodyKind = parts[1];

      if (bodyKind === "navigation-body" && metadata.artifactKind !== "resumable-document")
        throw new TypeError("The artifact metadata does not permit a navigation body");

      const bodyKey = staticAuthorityPayloadCodec.deriveObjectKey(parts[0], bodyKind, parts[2]);
      const bodyBytes = await readArtifactBytes(this.env.STATIC_ARTIFACTS, originKey);

      if (bodyBytes === null)
        return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });

      if (bodyKind === "document-body") {
        const bodyRef: PublishedBody["source"] = {
          kind: "document-body",
          objectKey: bodyKey,
          digest: parts[2],
          byteLength: bodyBytes.byteLength,
        };

        if (
          staticAuthorityPolicy.deriveArtifactOriginKey(parts[0], bodyRef, metadataRef) !==
          originKey
        )
          throw new TypeError(
            "Artifact origin key does not match its complete immutable references",
          );

        await staticAuthorityPayloadCodec.decode("document-body", bodyRef, bodyBytes);
      } else {
        const bodyRef: PublishedBody["source"] = {
          kind: "navigation-body",
          objectKey: bodyKey,
          digest: parts[2],
          byteLength: bodyBytes.byteLength,
        };

        if (
          staticAuthorityPolicy.deriveArtifactOriginKey(parts[0], bodyRef, metadataRef) !==
          originKey
        )
          throw new TypeError(
            "Artifact origin key does not match its complete immutable references",
          );

        await staticAuthorityPayloadCodec.decode("navigation-body", bodyRef, bodyBytes);
      }

      return createArtifactResponse(
        request.method as "GET" | "HEAD",
        { path: url.pathname, digest: parts[2] },
        metadata,
        bodyBytes,
      );
    } catch {
      return new Response(null, { status: 502, headers: { "Cache-Control": "no-store" } });
    }
  }

  purgeTargets(input: ArtifactCachePurgeRequestV1) {
    if (
      !input ||
      input.schemaVersion !== 1 ||
      !Array.isArray(input.targets) ||
      input.targets.length === 0 ||
      input.targets.length > 100 ||
      input.targets.some((target) => {
        try {
          return (
            !target.startsWith("/hesperia/artifact-origin/") ||
            artifactCacheTagForTarget(target) === ""
          );
        } catch {
          return true;
        }
      })
    )
      throw new TypeError("ArtifactCache accepts one bounded set of canonical artifact paths");

    const tags = input.targets.map(artifactCacheTagForTarget);

    const cache = this.ctx.cache;

    if (!cache) throw new TypeError("Cloudflare Cache API is unavailable for artifact purge");

    return cache.purge({ tags });
  }
}
