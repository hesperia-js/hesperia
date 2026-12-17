import { staticAuthorityPayloadCodec, staticAuthorityPolicy } from "hesperia/runtime";
import type { NativeModuleRuntimeV1, SealedPayloadRef } from "hesperia/runtime";
import type { ArtifactCache } from "./worker.ts";

type Runtime = NativeModuleRuntimeV1;
type Configuration = Parameters<Runtime["issueConfiguredProviderInstallation"]>[2];
type Driver = Parameters<Runtime["issueConfiguredProviderInstallation"]>[3];
type ProviderCommand = Exclude<keyof Driver, "configuration">;
type ProviderMethod<K extends ProviderCommand> = Extract<Driver[K], (...args: never[]) => unknown>;
type ProviderInput<K extends ProviderCommand> = Parameters<ProviderMethod<K>>[0];
type ProviderUse<K extends ProviderCommand> = Parameters<ProviderMethod<K>>[1];
type ProviderValue<K extends ProviderCommand> = Awaited<ReturnType<ProviderMethod<K>>>;
type ProviderBodyReader = ReturnType<ProviderUse<"payloadRead">["startResource"]>;
type ProviderBodyOutcome = Awaited<Parameters<ProviderUse<"payloadRead">["handoffResource"]>[1]>;
type PayloadWritePlan = ProviderInput<"payloadWrite">["plan"];
type PayloadWriteValue = ProviderValue<"payloadWrite">;
type PayloadReadValue = ProviderValue<"payloadRead">;
type PayloadWriteResult = PayloadWriteValue["result"];
type PayloadReadResult = PayloadReadValue["result"];
type AuthorityCommitPlan = Parameters<
  typeof staticAuthorityPolicy.validateAuthorityCommitCapabilities
>[1];
type AuthorityReadResult = ProviderValue<"authorityRead">["result"];
type AuthorityPage = Extract<AuthorityReadResult, { readonly kind: "page" }>["page"];
type WakeMembership = Extract<
  AuthorityPage["rows"][number],
  { readonly envelope: unknown; readonly dueAt: number }
>;
type ReceiptContent = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "provider-receipt" }
>["content"];
type R2PutReceipt = Extract<ReceiptContent, { readonly kind: "r2-put-confirmed" }>;
type R2ReadReceipt = Extract<ReceiptContent, { readonly kind: "r2-read-verified" }>;
type InitializationWriteRetry = Extract<
  PayloadWriteResult,
  { readonly kind: "initialization-write-unknown" }
>["retry"];
type CandidateInitializationContent = Extract<
  PayloadReadResult,
  { readonly phase: "read"; readonly kind: "candidate-initialization" }
>["content"];
type CloudflarePurgeReceipt = Extract<
  ReceiptContent,
  { readonly kind: "cloudflare-purge-confirmed" }
>;
type ProviderActionDeadline = ProviderInput<"providerPurge">["deadline"];
type FreshHandoffCheck = Parameters<typeof staticAuthorityPolicy.readFreshHandoffObservation>[1];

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

interface InitializationWriteRetryRecord {
  readonly context: ReturnType<Runtime["actualExecutionContextFor"]>;
  readonly proposal: CandidateInitializationContent;
  readonly objectKey: string;
  readonly exactDigest: string;
  readonly exactByteLength: number;
  readonly originalHandoff: PayloadWritePlan["handoff"];
}

type R2ObjectRead =
  | { readonly kind: "complete"; readonly object: R2ObjectBody; readonly bytes: Uint8Array }
  | { readonly kind: "absent" }
  | { readonly kind: "unavailable" };

const initializationWriteRetryRecords = new WeakMap<object, InitializationWriteRetryRecord>();

type Installation = ReturnType<Runtime["issueConfiguredProviderInstallation"]>;
type Binding = ReturnType<Runtime["bindConfiguredProvider"]>;

/**
 * Install the actual fixed driver only after the Runtime has associated this exact entry.
 * The caller must run this after completeEntryConstruction and before the entry escapes.
 */
export function bindCloudflareConfiguredProvider(
  runtime: Runtime,
  entry: object,
  moduleCustody: object,
  configuration: Configuration,
  driver: Driver,
): { readonly installation: Installation; readonly binding: Binding } {
  if (driver.configuration !== configuration || runtime.ownerForEntry(entry) === undefined)
    throw new TypeError("Cloudflare installation requires the exact associated entry and driver");

  const installation = runtime.issueConfiguredProviderInstallation(
    entry,
    moduleCustody,
    configuration,
    driver,
  );
  const binding = runtime.bindConfiguredProvider(entry, moduleCustody, installation);

  return Object.freeze({ installation, binding });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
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

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;

  for (let index = 0; index < left.byteLength; index++)
    if (left[index] !== right[index]) return false;

  return true;
}

async function digestBytes(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let hex = "";

  for (const value of digest) hex += value.toString(16).padStart(2, "0");

  return "sha256:" + hex;
}

function bytesForDigest(digest: string): ArrayBuffer | undefined {
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) return undefined;

  const bytes = new Uint8Array(32);

  for (let index = 0; index < bytes.length; index++)
    bytes[index] = Number.parseInt(digest.slice(7 + index * 2, 9 + index * 2), 16);

  return bytes.buffer;
}

function checksumMatches(object: R2Object, expected: ArrayBuffer): boolean {
  const actual = object.checksums.sha256;

  if (!actual) return false;

  const actualBytes = new Uint8Array(actual);
  const expectedBytes = new Uint8Array(expected);

  return sameBytes(actualBytes, expectedBytes);
}

async function consumeProviderBody<K extends ProviderCommand>(
  use: ProviderUse<K>,
  body: ReadableStream<Uint8Array>,
  expectedByteLength: number,
): Promise<Uint8Array> {
  const reader = body.getReader();
  const token = use.ownResource({
    kind: "provider-response-body-stream",
    reader,
  });
  let ownedReader: ProviderBodyReader;

  try {
    ownedReader = use.startResource(token);
  } catch (cause) {
    use.failResourceHandoff(token, cause);

    throw cause;
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let consumerOriginal: Promise<ProviderBodyOutcome>;

  try {
    consumerOriginal = (async (): Promise<ProviderBodyOutcome> => {
      for (;;) {
        const result = await ownedReader.read();

        if (result.done) return { kind: "eof" };

        if (!(result.value instanceof Uint8Array))
          throw new TypeError("R2 returned a non-byte response chunk");

        const nextLength = totalBytes + result.value.byteLength;

        if (!Number.isSafeInteger(nextLength) || nextLength > expectedByteLength)
          throw new TypeError("R2 response body exceeds its immutable reference");

        const chunk = result.value.slice();

        chunks.push(chunk);
        totalBytes = nextLength;
      }
    })();
  } catch (cause) {
    use.failResourceHandoff(token, cause);

    throw cause;
  }

  try {
    use.handoffResource(token, consumerOriginal);
  } catch (cause) {
    use.failResourceHandoff(token, cause);

    throw cause;
  }

  const outcome = await consumerOriginal;

  if (outcome.kind !== "eof" || totalBytes !== expectedByteLength)
    throw new TypeError("R2 response body did not match its immutable byte length");

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

async function readR2Bytes<K extends ProviderCommand>(
  bucket: R2Bucket,
  objectKey: string,
  expectedByteLength: number | null,
  use: ProviderUse<K>,
): Promise<R2ObjectRead> {
  let object: R2ObjectBody | R2Object | null;

  try {
    object = await bucket.get(objectKey);
  } catch {
    return { kind: "unavailable" };
  }

  if (object === null) return { kind: "absent" };

  if (
    object.key !== objectKey ||
    !Number.isSafeInteger(object.size) ||
    object.size < 0 ||
    (expectedByteLength !== null && object.size !== expectedByteLength) ||
    !("body" in object) ||
    !object.body
  )
    return { kind: "unavailable" };

  try {
    return {
      kind: "complete",
      object,
      bytes: await consumeProviderBody(use, object.body, object.size),
    };
  } catch {
    return { kind: "unavailable" };
  }
}

function configuredScope(configuration: Configuration): string {
  return staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);
}

function expectedPayloadKey(
  configuration: Configuration,
  plan: PayloadWritePlan,
  digest: string,
): string {
  const scopeKey = configuredScope(configuration);

  if (plan.scopeKey !== scopeKey)
    throw new TypeError("Payload scope does not match its configured Runtime");

  if (plan.kind === "candidate-initialization")
    return staticAuthorityPolicy.deriveCandidateInitializationKey(plan.content.basis);

  if (plan.kind === "authority-commit-plan")
    return staticAuthorityPolicy.deriveAuthorityCommitPlanKey(
      scopeKey,
      plan.content.commitAttemptId,
    );

  return staticAuthorityPayloadCodec.deriveObjectKey(scopeKey, plan.kind, digest);
}

function payloadRef<K extends PayloadWritePlan["kind"]>(
  kind: K,
  objectKey: string,
  digest: string,
  byteLength: number,
): SealedPayloadRef<K> {
  return { kind, objectKey, digest, byteLength };
}

function readReceipt(
  configuration: Configuration,
  objectKey: string,
  bytes: Uint8Array,
  digest: string,
): R2ReadReceipt {
  const resources = configuration.resources;

  if (resources.provider !== "cloudflare")
    throw new TypeError("R2 receipt requires the configured Cloudflare provider");

  return {
    kind: "r2-read-verified",
    bucket: resources.r2BucketName,
    objectKey,
    byteLength: bytes.byteLength,
    digest,
  } as R2ReadReceipt;
}

function putReceipt(
  configuration: Configuration,
  object: R2Object,
  objectKey: string,
  digest: string,
  byteLength: number,
  checksum: ArrayBuffer,
): R2PutReceipt | undefined {
  const resources = configuration.resources;

  if (
    resources.provider !== "cloudflare" ||
    object.key !== objectKey ||
    object.size !== byteLength ||
    !nonempty(object.etag) ||
    !nonempty(object.version) ||
    !checksumMatches(object, checksum)
  )
    return undefined;

  return {
    kind: "r2-put-confirmed",
    bucket: resources.r2BucketName,
    objectKey,
    etag: object.etag,
    version: object.version,
    byteLength,
    digest,
  } as R2PutReceipt;
}

function initializationConflict(
  objectKey: string,
  bytes: Uint8Array,
  digest: string,
): Promise<Extract<PayloadWriteResult, { readonly kind: "initialization-conflict" }>["winner"]> {
  return (async () => {
    const ref = payloadRef("candidate-initialization", objectKey, digest, bytes.byteLength);

    try {
      const content = (await staticAuthorityPayloadCodec.decode(
        "candidate-initialization",
        ref,
        bytes,
      )) as CandidateInitializationContent;

      if (staticAuthorityPolicy.deriveCandidateInitializationKey(content.basis) !== objectKey)
        return { kind: "mismatch" };

      return { kind: "complete", ref, content } as Extract<
        PayloadWriteResult,
        { readonly kind: "initialization-conflict" }
      >["winner"];
    } catch {
      return { kind: "mismatch" };
    }
  })();
}

function issueInitializationWriteRetry(
  use: ProviderUse<"payloadWrite">,
  plan: Extract<PayloadWritePlan, { readonly kind: "candidate-initialization" }>,
  objectKey: string,
  digest: string,
  byteLength: number,
): InitializationWriteRetry {
  const token = Object.freeze({}) as unknown as InitializationWriteRetry;

  initializationWriteRetryRecords.set(
    token,
    Object.freeze({
      context: use.context,
      proposal: plan.content,
      objectKey,
      exactDigest: digest,
      exactByteLength: byteLength,
      originalHandoff: plan.handoff,
    }),
  );

  return token;
}

async function verifyLinkedResolutionSource(
  configuration: Configuration,
  bucket: R2Bucket,
  plan: PayloadWritePlan,
  encoded: Awaited<ReturnType<typeof staticAuthorityPayloadCodec.encode>>,
  source: NonNullable<ReturnType<typeof staticAuthorityPolicy.readResolutionPayloadSource>>,
  use: ProviderUse<"payloadWrite">,
): Promise<boolean> {
  if (
    source.kind !== plan.kind ||
    source.targetDigest !== plan.expectedDigest ||
    source.content !== plan.content
  )
    return false;

  if (source.kind === "candidate-initialization") {
    const record = initializationWriteRetryRecords.get(source.originalAttempt);

    return (
      !!record &&
      record.context === use.context &&
      record.proposal === source.content &&
      record.objectKey === plan.objectKey &&
      record.exactDigest === encoded.digest &&
      record.exactByteLength === encoded.bytes.byteLength &&
      record.originalHandoff === plan.handoff
    );
  }

  const scopeKey = configuredScope(configuration);
  const stored = await readR2Bytes(
    bucket,
    source.initialization.objectKey,
    source.initialization.byteLength,
    use,
  );

  if (stored.kind !== "complete") return false;

  try {
    const initializer = (await staticAuthorityPayloadCodec.decode(
      "candidate-initialization",
      source.initialization,
      stored.bytes,
    )) as CandidateInitializationContent;

    if (
      initializer.basis.scopeKey !== scopeKey ||
      staticAuthorityPolicy.deriveCandidateInitializationKey(initializer.basis) !==
        source.initialization.objectKey
    )
      return false;

    if (source.kind === "regeneration-request-anchor") {
      if (initializer.request.kind !== "regeneration") return false;

      const expected = await staticAuthorityPayloadCodec.encode(
        "regeneration-request-anchor",
        initializer.request.anchor,
      );
      const actual = await staticAuthorityPayloadCodec.encode(
        "regeneration-request-anchor",
        source.content,
      );

      return (
        expected.digest === actual.digest && expected.bytes.byteLength === actual.bytes.byteLength
      );
    }

    if (source.kind === "admission-candidate") {
      const encodedAnchor =
        initializer.request.kind === "regeneration"
          ? await staticAuthorityPayloadCodec.encode(
              "regeneration-request-anchor",
              initializer.request.anchor,
            )
          : null;
      const anchorRef =
        encodedAnchor === null
          ? null
          : {
              kind: "regeneration-request-anchor" as const,
              objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
                scopeKey,
                "regeneration-request-anchor",
                encodedAnchor.digest,
              ),
              digest: encodedAnchor.digest,
              byteLength: encodedAnchor.bytes.byteLength,
            };

      return (
        sameRef(source.content.initialization, source.initialization) &&
        source.content.candidateId === initializer.identity.candidateId &&
        source.content.operationId === initializer.identity.operationId &&
        source.content.initialAttemptId === initializer.identity.initialAttemptId &&
        source.content.candidateSequence === initializer.identity.candidateSequence &&
        source.content.admissionTransitionId === initializer.identity.admissionTransitionId &&
        source.content.admissionCommitAttemptId === initializer.identity.admissionCommitAttemptId &&
        source.content.key.scopeKey === initializer.basis.key.scopeKey &&
        source.content.key.revision === initializer.basis.key.revision &&
        source.content.key.keyDigest === initializer.basis.key.keyDigest &&
        sameRef(source.content.key.keyBytes, initializer.basis.key.keyBytes) &&
        sameRef(source.content.canonicalIntent, initializer.canonicalIntent) &&
        sameRef(source.content.selectorManifest, initializer.selectorManifest) &&
        (anchorRef === null
          ? source.content.regenerationRequestAnchor === null
          : source.content.regenerationRequestAnchor !== null &&
            sameRef(source.content.regenerationRequestAnchor, anchorRef))
      );
    }

    if (source.content.kind !== "transition" || source.content.scopeKey !== scopeKey) return false;

    const transition = source.content.plan;

    if (
      transition.kind === "close-candidate-initialization" ||
      transition.kind === "expire-unaccepted-candidate"
    )
      return sameRef(transition.initialization, source.initialization);

    if (transition.kind === "retire-admission-candidate")
      return (
        transition.expiry !== null &&
        sameRef(transition.expiry.initialization, source.initialization)
      );

    return false;
  } catch {
    return false;
  }
}

/** Execute the actual R2 payload write through the Runtime-owned provider use. */
export async function writeCloudflarePayload(
  configuration: Configuration,
  bucket: R2Bucket,
  input: ProviderInput<"payloadWrite">,
  use: ProviderUse<"payloadWrite">,
): Promise<ProviderValue<"payloadWrite">> {
  const plan = input.plan;

  if (
    plan.kind === "authority-commit-plan" &&
    !(await authorityConditionsDigestMatches(plan.content))
  )
    return { result: { kind: "unavailable" } } as ProviderValue<"payloadWrite">;

  let encoded: Awaited<ReturnType<typeof staticAuthorityPayloadCodec.encode>>;
  let objectKey: string;
  let checksum: ArrayBuffer | undefined;

  try {
    encoded = await staticAuthorityPayloadCodec.encode(plan.kind, plan.content);
    objectKey = expectedPayloadKey(configuration, plan, encoded.digest);
    checksum = bytesForDigest(encoded.digest);
  } catch {
    return { result: { kind: "unavailable" } } as ProviderValue<"payloadWrite">;
  }

  if (
    plan.objectKey !== objectKey ||
    encoded.digest !== plan.expectedDigest ||
    checksum === undefined
  )
    return { result: { kind: "unavailable" } } as ProviderValue<"payloadWrite">;

  const resolution = staticAuthorityPolicy.readResolutionPayloadSource(use.context, plan);

  if (
    resolution !== undefined &&
    !(await verifyLinkedResolutionSource(configuration, bucket, plan, encoded, resolution, use))
  )
    return { result: { kind: "unavailable" } } as ProviderValue<"payloadWrite">;

  const options: R2PutOptions = {
    onlyIf: new Headers({ "If-None-Match": "*" }),
    sha256: checksum,
  };

  if (
    !staticAuthorityPolicy.validatePayloadWriteHandoff(use.context, plan, {
      clockId: "trusted-local-policy-clock",
      observedAt: Date.now(),
    })
  )
    return { result: { kind: "unavailable" } } as ProviderValue<"payloadWrite">;

  const putPromise = bucket.put(objectKey, encoded.bytes, options);

  let created: R2Object | null;

  try {
    created = await putPromise;
  } catch {
    if (plan.kind === "candidate-initialization") {
      const retry = issueInitializationWriteRetry(
        use,
        plan,
        objectKey,
        encoded.digest,
        encoded.bytes.byteLength,
      );

      return {
        result: { kind: "initialization-write-unknown", retry },
      } as ProviderValue<"payloadWrite">;
    }

    created = null;
  }

  const putProof =
    created === null
      ? undefined
      : putReceipt(
          configuration,
          created,
          objectKey,
          encoded.digest,
          encoded.bytes.byteLength,
          checksum,
        );

  if (putProof) {
    return {
      result: {
        kind: plan.kind,
        ref: payloadRef(plan.kind, objectKey, encoded.digest, encoded.bytes.byteLength),
        immutableWriteReceipt: putProof,
      },
    } as ProviderValue<"payloadWrite">;
  }

  const existing = await readR2Bytes(bucket, objectKey, null, use);

  if (existing.kind === "complete") {
    const actualDigest = await digestBytes(existing.bytes);
    const sameContent =
      actualDigest === plan.expectedDigest && sameBytes(existing.bytes, encoded.bytes);

    if (!sameContent && plan.kind === "candidate-initialization") {
      return {
        result: {
          kind: "initialization-conflict",
          winner: await initializationConflict(objectKey, existing.bytes, actualDigest),
        },
      } as ProviderValue<"payloadWrite">;
    }

    if (sameContent) {
      try {
        await staticAuthorityPayloadCodec.decode(
          plan.kind,
          payloadRef(plan.kind, objectKey, actualDigest, existing.bytes.byteLength),
          existing.bytes,
        );

        return {
          result: {
            kind: plan.kind,
            ref: payloadRef(plan.kind, objectKey, actualDigest, existing.bytes.byteLength),
            immutableWriteReceipt: readReceipt(
              configuration,
              objectKey,
              existing.bytes,
              actualDigest,
            ),
          },
        } as ProviderValue<"payloadWrite">;
      } catch {
        return { result: { kind: "unavailable" } } as ProviderValue<"payloadWrite">;
      }
    }
  }

  return { result: { kind: "unavailable" } } as ProviderValue<"payloadWrite">;
}

/** Read and validate immutable R2 payloads through the original Runtime body-use owner. */
export async function readCloudflarePayload<K extends ProviderCommand>(
  configuration: Configuration,
  bucket: R2Bucket,
  input: ProviderInput<"payloadRead">,
  use: ProviderUse<K>,
): Promise<ProviderValue<"payloadRead">> {
  const plan = input.plan;
  const scopeKey = configuredScope(configuration);

  if (plan.scopeKey !== scopeKey)
    return { result: { kind: "unavailable" } } as ProviderValue<"payloadRead">;

  if (plan.phase === "inspect-candidate-initialization") {
    let objectKey: string;

    try {
      objectKey = staticAuthorityPolicy.deriveCandidateInitializationKey(plan.basis);
    } catch {
      return { result: { kind: "unavailable" } } as ProviderValue<"payloadRead">;
    }

    const stored = await readR2Bytes(bucket, objectKey, null, use);

    if (stored.kind === "absent")
      return {
        result: { kind: "absent" },
      } as ProviderValue<"payloadRead">;

    if (stored.kind !== "complete")
      return { result: { kind: "unavailable" } } as ProviderValue<"payloadRead">;

    const actualDigest = await digestBytes(stored.bytes);
    const ref = payloadRef(
      "candidate-initialization",
      objectKey,
      actualDigest,
      stored.bytes.byteLength,
    );

    try {
      const content = (await staticAuthorityPayloadCodec.decode(
        "candidate-initialization",
        ref,
        stored.bytes,
      )) as CandidateInitializationContent;

      const expectedKey = staticAuthorityPolicy.deriveCandidateInitializationKey(content.basis);

      if (
        expectedKey !== objectKey ||
        content.basis.scopeKey !== scopeKey ||
        content.basis.scopeKey !== plan.basis.scopeKey ||
        content.basis.publicationRevision !== plan.basis.publicationRevision ||
        content.basis.candidateSequence !== plan.basis.candidateSequence ||
        !sameRef(content.basis.key.keyBytes, plan.basis.key.keyBytes) ||
        content.basis.key.scopeKey !== plan.basis.key.scopeKey ||
        content.basis.key.revision !== plan.basis.key.revision ||
        content.basis.key.keyDigest !== plan.basis.key.keyDigest
      )
        return {
          result: { kind: "mismatch" },
        } as ProviderValue<"payloadRead">;

      return {
        result: { kind: "complete", ref, content },
      } as ProviderValue<"payloadRead">;
    } catch {
      return {
        result: { kind: "mismatch" },
      } as ProviderValue<"payloadRead">;
    }
  }

  if (plan.phase === "inspect-commit-plan") {
    const objectKey = staticAuthorityPolicy.deriveAuthorityCommitPlanKey(
      scopeKey,
      plan.commitAttemptId,
    );
    const stored = await readR2Bytes(bucket, objectKey, null, use);

    if (stored.kind === "absent")
      return { result: { kind: "absent" } } as ProviderValue<"payloadRead">;

    if (stored.kind !== "complete")
      return { result: { kind: "unavailable" } } as ProviderValue<"payloadRead">;

    const actualDigest = await digestBytes(stored.bytes);
    const ref = payloadRef(
      "authority-commit-plan",
      objectKey,
      actualDigest,
      stored.bytes.byteLength,
    );

    try {
      const content = await staticAuthorityPayloadCodec.decode(
        "authority-commit-plan",
        ref,
        stored.bytes,
      );

      if (
        content.scopeKey !== scopeKey ||
        content.commitAttemptId !== plan.commitAttemptId ||
        !(await authorityConditionsDigestMatches(content))
      )
        return { result: { kind: "mismatch" } } as ProviderValue<"payloadRead">;

      return {
        result: { kind: "complete", ref, content },
      } as ProviderValue<"payloadRead">;
    } catch {
      return { result: { kind: "mismatch" } } as ProviderValue<"payloadRead">;
    }
  }

  if (plan.phase === "inspect-pending") {
    const expectedKey =
      plan.kind === "authority-commit-plan"
        ? undefined
        : plan.kind === "candidate-initialization"
          ? undefined
          : staticAuthorityPayloadCodec.deriveObjectKey(scopeKey, plan.kind, plan.expectedDigest);

    if (expectedKey !== undefined && expectedKey !== plan.objectKey)
      return {
        result: { phase: "inspection", kind: "mismatch", actualDigest: null },
      } as ProviderValue<"payloadRead">;

    const stored = await readR2Bytes(bucket, plan.objectKey, plan.expectedByteLength, use);

    if (stored.kind === "absent")
      return {
        result: { phase: "inspection", kind: "absent" },
      } as ProviderValue<"payloadRead">;

    if (stored.kind !== "complete")
      return {
        result: { phase: "inspection", kind: "unavailable" },
      } as ProviderValue<"payloadRead">;

    const actualDigest = await digestBytes(stored.bytes);

    if (actualDigest !== plan.expectedDigest || stored.bytes.byteLength !== plan.expectedByteLength)
      return {
        result: { phase: "inspection", kind: "mismatch", actualDigest },
      } as ProviderValue<"payloadRead">;

    const ref = payloadRef(plan.kind, plan.objectKey, actualDigest, stored.bytes.byteLength);

    try {
      const content = await staticAuthorityPayloadCodec.decode(plan.kind, ref, stored.bytes);

      if (
        plan.kind === "authority-commit-plan" &&
        !(await authorityConditionsDigestMatches(content as AuthorityCommitPlan))
      )
        return {
          result: { phase: "inspection", kind: "mismatch", actualDigest },
        } as ProviderValue<"payloadRead">;

      const expectedKey =
        plan.kind === "candidate-initialization"
          ? staticAuthorityPolicy.deriveCandidateInitializationKey(
              (content as CandidateInitializationContent).basis,
            )
          : plan.kind === "authority-commit-plan"
            ? staticAuthorityPolicy.deriveAuthorityCommitPlanKey(
                scopeKey,
                (content as { readonly commitAttemptId: string }).commitAttemptId,
              )
            : staticAuthorityPayloadCodec.deriveObjectKey(scopeKey, plan.kind, actualDigest);

      if (
        expectedKey !== plan.objectKey ||
        (plan.kind === "candidate-initialization" &&
          (content as CandidateInitializationContent).basis.scopeKey !== scopeKey) ||
        (plan.kind === "authority-commit-plan" &&
          (content as { readonly scopeKey: string }).scopeKey !== scopeKey)
      )
        return {
          result: { phase: "inspection", kind: "mismatch", actualDigest },
        } as ProviderValue<"payloadRead">;

      return {
        result: {
          phase: "inspection",
          kind: "complete",
          contentKind: plan.kind,
          ref,
        },
      } as ProviderValue<"payloadRead">;
    } catch {
      return {
        result: { phase: "inspection", kind: "mismatch", actualDigest },
      } as ProviderValue<"payloadRead">;
    }
  }

  const stored = await readR2Bytes(bucket, plan.ref.objectKey, plan.ref.byteLength, use);

  if (stored.kind !== "complete")
    return { result: { kind: "unavailable" } } as ProviderValue<"payloadRead">;

  try {
    const content = await staticAuthorityPayloadCodec.decode(plan.kind, plan.ref, stored.bytes);

    if (
      plan.kind === "authority-commit-plan" &&
      !(await authorityConditionsDigestMatches(content as AuthorityCommitPlan))
    )
      return { result: { kind: "unavailable" } } as ProviderValue<"payloadRead">;

    const expectedKey =
      plan.kind === "candidate-initialization"
        ? staticAuthorityPolicy.deriveCandidateInitializationKey(
            (content as CandidateInitializationContent).basis,
          )
        : plan.kind === "authority-commit-plan"
          ? staticAuthorityPolicy.deriveAuthorityCommitPlanKey(
              scopeKey,
              (content as { readonly commitAttemptId: string }).commitAttemptId,
            )
          : staticAuthorityPayloadCodec.deriveObjectKey(scopeKey, plan.kind, plan.ref.digest);

    if (expectedKey !== plan.ref.objectKey)
      return { result: { kind: "unavailable" } } as ProviderValue<"payloadRead">;

    return {
      result: {
        phase: "read",
        kind: plan.kind,
        ref: plan.ref,
        content,
      },
    } as ProviderValue<"payloadRead">;
  } catch {
    return { result: { kind: "unavailable" } } as ProviderValue<"payloadRead">;
  }
}

export async function resolveCloudflareWakeMemberships<K extends ProviderCommand>(
  configuration: Configuration,
  bucket: R2Bucket,
  memberships: readonly WakeMembership[],
  use: ProviderUse<K>,
): Promise<
  readonly { readonly membership: WakeMembership; readonly envelopeId: string }[] | undefined
> {
  if (configuration.resources.provider !== "cloudflare") return undefined;

  const scopeKey = configuredScope(configuration);
  const resolved: { readonly membership: WakeMembership; readonly envelopeId: string }[] = [];
  const seen = new Set<string>();

  for (const membership of memberships) {
    const stored = await readR2Bytes(
      bucket,
      membership.envelope.objectKey,
      membership.envelope.byteLength,
      use,
    );

    if (stored.kind !== "complete") return undefined;

    let envelope: unknown;

    try {
      envelope = await staticAuthorityPayloadCodec.decode(
        membership.envelope.kind,
        membership.envelope,
        stored.bytes,
      );
    } catch {
      return undefined;
    }

    if (!isRecord(envelope)) return undefined;

    const envelopeId =
      membership.envelope.kind === "admission-candidate"
        ? envelope.candidateEnvelopeId
        : membership.envelope.kind === "wake-envelope"
          ? envelope.envelopeId
          : envelope.deliveryEnvelopeId;

    if (!nonempty(envelopeId) || seen.has(envelopeId)) return undefined;

    if (membership.envelope.kind === "admission-candidate") {
      const key = isRecord(envelope.key) ? envelope.key : undefined;

      if (
        envelope.operationId !== membership.operationId ||
        envelope.initialAttemptId !== membership.attemptId ||
        envelope.candidateSequence !== membership.sequence ||
        key?.scopeKey !== scopeKey
      )
        return undefined;
    }

    if (membership.envelope.kind === "wake-envelope") {
      const acceptedClock = isRecord(envelope.acceptedClockBinding)
        ? envelope.acceptedClockBinding
        : undefined;

      if (
        envelope.operationId !== membership.operationId ||
        envelope.attemptId !== membership.attemptId ||
        envelope.dueAt !== membership.dueAt ||
        envelope.continuationSequence !== membership.sequence ||
        acceptedClock?.operationId !== membership.operationId ||
        acceptedClock?.attemptId !== membership.attemptId
      )
        return undefined;
    }

    if (membership.envelope.kind === "queue-delivery-envelope") {
      const job = isRecord(envelope.job) ? envelope.job : undefined;

      if (
        !job ||
        (job.kind === "accepted-wake"
          ? !isRecord(job.wake) || job.wake.kind !== "wake-envelope"
          : job.kind !== "candidate")
      )
        return undefined;
    }

    seen.add(envelopeId);
    resolved.push(Object.freeze({ membership, envelopeId }));
  }

  return Object.freeze(resolved);
}
type ArtifactUploadResult = ProviderValue<"artifactUpload">;
type ProviderReceiptReference = Extract<
  ArtifactUploadResult,
  { readonly kind: "confirmed" }
>["receipt"];

async function storeProviderReceiptPayload<K extends "artifactUpload" | "providerPurge">(
  configuration: Configuration,
  bucket: R2Bucket,
  receipt: ReceiptContent,
  use: ProviderUse<K>,
): Promise<ProviderReceiptReference | undefined> {
  const scopeKey = configuredScope(configuration);
  const resources = configuration.resources;

  if (resources.provider !== "cloudflare") return undefined;

  let encoded: Awaited<ReturnType<typeof staticAuthorityPayloadCodec.encode>>;

  try {
    encoded = await staticAuthorityPayloadCodec.encode("provider-receipt", receipt);
  } catch {
    return undefined;
  }

  const checksum = bytesForDigest(encoded.digest);

  if (!checksum) return undefined;

  const objectKey = staticAuthorityPayloadCodec.deriveObjectKey(
    scopeKey,
    "provider-receipt",
    encoded.digest,
  );
  const ref = payloadRef("provider-receipt", objectKey, encoded.digest, encoded.bytes.byteLength);
  const options: R2PutOptions = {
    onlyIf: new Headers({ "If-None-Match": "*" }),
    sha256: checksum,
  };

  const putPromise = bucket.put(objectKey, encoded.bytes, options);

  try {
    const created = await putPromise;

    if (
      created !== null &&
      created.key === objectKey &&
      created.size === encoded.bytes.byteLength &&
      checksumMatches(created, checksum)
    )
      return ref as ProviderReceiptReference;
  } catch {
    // The create-only result may have been lost after the object was written.
  }

  const existing = await readR2Bytes(bucket, objectKey, encoded.bytes.byteLength, use);

  if (existing.kind !== "complete" || !sameBytes(existing.bytes, encoded.bytes)) return undefined;

  try {
    await staticAuthorityPayloadCodec.decode("provider-receipt", ref, existing.bytes);

    return ref as ProviderReceiptReference;
  } catch {
    return undefined;
  }
}

function providerActionHandoffMatches(
  context: ReturnType<Runtime["actualExecutionContextFor"]>,
  stepId: string,
  exactTargetDigest: string,
  deadline: ProviderActionDeadline,
  check: FreshHandoffCheck,
): boolean {
  let handoff: ReturnType<typeof staticAuthorityPolicy.readFreshHandoffObservation>;

  try {
    handoff = staticAuthorityPolicy.readFreshHandoffObservation(context, check);
  } catch {
    return false;
  }

  const sameDeadline =
    handoff?.deadline === null
      ? deadline === null
      : handoff?.deadline !== undefined &&
        deadline !== null &&
        handoff.deadline.epochMs === deadline.epochMs &&
        handoff.deadline.observationId === deadline.observationId;

  return (
    handoff !== undefined &&
    handoff !== null &&
    handoff.execution === context &&
    handoff.stepId === stepId &&
    handoff.exactTargetDigest === exactTargetDigest &&
    sameDeadline
  );
}

/** Upload or verify one exact immutable artifact through its active provider use. */
export async function uploadCloudflareArtifact(
  configuration: Configuration,
  bucket: R2Bucket,
  input: ProviderInput<"artifactUpload">,
  use: ProviderUse<"artifactUpload">,
): Promise<ProviderValue<"artifactUpload">> {
  const resources = configuration.resources;

  if (resources.provider !== "cloudflare")
    throw new TypeError("Cloudflare artifact upload requires its fixed configuration");

  if (input.phase === "write-origin-object") {
    const body = input.bodyBytes;
    const checksum = bytesForDigest(input.body.digest);

    if (
      !(body instanceof Uint8Array) ||
      body.byteLength !== input.body.byteLength ||
      !nonempty(input.originKey) ||
      !input.originKey.startsWith("hesperia/artifact-origin/") ||
      input.ifNoneMatch !== "*" ||
      checksum === undefined ||
      use.context === null ||
      typeof use.context !== "object" ||
      use.commandUse.command !== "artifactUpload" ||
      input.exactRequest.kind !== "provider-request" ||
      !providerActionHandoffMatches(
        use.context,
        input.stepId,
        input.exactTargetDigest,
        input.deadline,
        input.handoffCheck,
      )
    )
      return { kind: "unavailable" };

    const options: R2PutOptions = {
      onlyIf: new Headers({ "If-None-Match": "*" }),
      sha256: checksum,
    };

    const putPromise = bucket.put(input.originKey, body, options);

    let created: R2Object | null = null;
    let responseUnknown = false;

    try {
      created = await putPromise;
    } catch {
      responseUnknown = true;
    }

    if (created !== null) {
      const receipt = putReceipt(
        configuration,
        created,
        input.originKey,
        input.body.digest,
        input.body.byteLength,
        checksum,
      );

      if (receipt) {
        const ref = await storeProviderReceiptPayload(configuration, bucket, receipt, use);

        if (ref) return { kind: "confirmed", receipt: ref };

        return { kind: "unknown", objectKey: input.originKey };
      }
    }

    const existing = await readR2Bytes(bucket, input.originKey, input.body.byteLength, use);

    if (existing.kind === "complete") {
      const digest = await digestBytes(existing.bytes);

      if (digest === input.body.digest && sameBytes(existing.bytes, body)) {
        const receipt = readReceipt(configuration, input.originKey, existing.bytes, digest);
        const ref = await storeProviderReceiptPayload(configuration, bucket, receipt, use);

        if (ref) return { kind: "verified", receipt: ref };

        return { kind: "unknown", objectKey: input.originKey };
      }
    }

    return responseUnknown
      ? { kind: "unknown", objectKey: input.originKey }
      : { kind: "unavailable" };
  }

  const existing = await readR2Bytes(bucket, input.originKey, input.expectedByteLength, use);

  if (existing.kind !== "complete")
    return existing.kind === "absent"
      ? { kind: "unavailable" }
      : { kind: "unknown", objectKey: input.originKey };

  const digest = await digestBytes(existing.bytes);

  if (
    digest !== input.expectedDigest ||
    digest !== input.body.digest ||
    existing.bytes.byteLength !== input.body.byteLength ||
    input.expectedByteLength !== input.body.byteLength
  )
    return { kind: "unavailable" };

  const verified = readReceipt(configuration, input.originKey, existing.bytes, digest);
  const verifiedRef = await storeProviderReceiptPayload(configuration, bucket, verified, use);

  return verifiedRef
    ? { kind: "verified", receipt: verifiedRef }
    : { kind: "unknown", objectKey: input.originKey };
}

/** Map one exact Cloudflare purge request through its named cache entrypoint. */
export async function purgeCloudflareArtifacts(
  configuration: Configuration,
  bucket: R2Bucket,
  cache: Pick<ArtifactCache, "purgeTargets">,
  input: ProviderInput<"providerPurge">,
  use: ProviderUse<"providerPurge">,
): Promise<ProviderValue<"providerPurge">> {
  if (
    configuration.resources.provider !== "cloudflare" ||
    !("provider" in input) ||
    input.provider !== "cloudflare" ||
    use.context === null ||
    typeof use.context !== "object" ||
    use.commandUse.command !== "providerPurge" ||
    input.exactRequest.kind !== "provider-request" ||
    !nonempty(input.stepId) ||
    !nonempty(input.exactTargetDigest) ||
    !nonempty(input.batchDigest) ||
    !Array.isArray(input.exactTargets) ||
    input.exactTargets.length === 0 ||
    input.exactTargets.length > 100
  )
    return { kind: "unavailable" };

  if (
    !providerActionHandoffMatches(
      use.context,
      input.stepId,
      input.exactTargetDigest,
      input.deadline,
      input.handoffCheck,
    )
  )
    return { kind: "unavailable" };

  let purgeOriginal: ReturnType<ArtifactCache["purgeTargets"]>;

  try {
    purgeOriginal = cache.purgeTargets({
      schemaVersion: 1,
      targets: input.exactTargets,
    });
  } catch {
    return { kind: "unavailable" };
  }

  let purgeResult: Awaited<typeof purgeOriginal>;

  try {
    purgeResult = await purgeOriginal;
  } catch {
    return { kind: "unknown", stepId: input.stepId };
  }

  if (!isRecord(purgeResult) || (purgeResult.success !== true && purgeResult.success !== false))
    return { kind: "unknown", stepId: input.stepId };

  if (purgeResult.success === false) return { kind: "unavailable" };

  const receipt: CloudflarePurgeReceipt = {
    kind: "cloudflare-purge-confirmed",
    accountId: configuration.resources.accountId,
    stepId: input.stepId,
    batchDigest: input.batchDigest,
  };
  let ref: ProviderReceiptReference | undefined;

  try {
    ref = await storeProviderReceiptPayload(configuration, bucket, receipt, use);
  } catch {
    return { kind: "unknown", stepId: input.stepId };
  }

  return ref ? { kind: "accepted", receipt: ref } : { kind: "unknown", stepId: input.stepId };
}
