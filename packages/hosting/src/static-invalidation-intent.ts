import {
  captureUnkeyedStaticSubmissionIdentity,
  staticAuthorityPayloadCodec,
  staticAuthorityPolicy,
} from "hesperia/runtime";
import type * as RuntimeApi from "hesperia/runtime";

type Configuration = Parameters<
  RuntimeApi.NativeModuleRuntimeV1["issueConfiguredProviderInstallation"]
>[2];
type InvalidationIntent = Extract<
  RuntimeApi.PayloadContentMap["canonical-intent"],
  { readonly operationKind: "invalidate" }
>;
type PayloadKind = RuntimeApi.PayloadKind;
type PreparedPayload<K extends PayloadKind> = {
  readonly ref: RuntimeApi.SealedPayloadRef<K>;
  readonly content: RuntimeApi.PayloadContentMap[K];
  readonly bytes: Uint8Array;
};

async function preparePayload<K extends PayloadKind>(
  scopeKey: string,
  kind: K,
  content: RuntimeApi.PayloadContentMap[K],
): Promise<PreparedPayload<K>> {
  const encoded = await staticAuthorityPayloadCodec.encode(kind, content);

  return {
    ref: {
      kind,
      objectKey: staticAuthorityPayloadCodec.deriveObjectKey(scopeKey, kind, encoded.digest),
      digest: encoded.digest,
      byteLength: encoded.bytes.byteLength,
    },
    content,
    bytes: encoded.bytes,
  };
}

/** @internal Capture exact authored key bytes or one fresh unkeyed submission identity. */
export function captureInvalidationKey(idempotencyKey?: string): {
  readonly kind: "keyed" | "unkeyed";
  readonly bytes: Uint8Array;
} {
  if (idempotencyKey === undefined)
    return { kind: "unkeyed", bytes: captureUnkeyedStaticSubmissionIdentity() };

  if (typeof idempotencyKey !== "string" || idempotencyKey.length === 0)
    throw new TypeError("An invalidation idempotency key must be a nonempty well-formed string");

  for (let index = 0; index < idempotencyKey.length; index++) {
    const unit = idempotencyKey.charCodeAt(index);

    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = idempotencyKey.charCodeAt(index + 1);

      if (!(next >= 0xdc00 && next <= 0xdfff))
        throw new TypeError(
          "An invalidation idempotency key must be a nonempty well-formed string",
        );

      index++;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      throw new TypeError("An invalidation idempotency key must be a nonempty well-formed string");
    }
  }

  return { kind: "keyed", bytes: new TextEncoder().encode(idempotencyKey) };
}

/** @internal Canonicalize one fixed producer's captured request before any provider side effect. */
export async function prepareInvalidationIntent(input: {
  readonly configuration: Configuration;
  readonly tags: readonly string[];
  readonly idempotencyKeyBytes: Uint8Array;
  readonly freshness: InvalidationIntent["freshness"];
  readonly requiredPurge: InvalidationIntent["requiredPurge"];
  readonly invalidationBudgets: InvalidationIntent["invalidationBudgets"];
}): Promise<{
  readonly key: RuntimeApi.KeyAddress;
  readonly keyPayload: PreparedPayload<"idempotency-key">;
  readonly selectors: readonly PreparedPayload<"selector-entry">[];
  readonly manifest: PreparedPayload<"selector-manifest">;
  readonly intent: PreparedPayload<"canonical-intent">;
}> {
  if (
    !Array.isArray(input.tags) ||
    !(input.idempotencyKeyBytes instanceof Uint8Array) ||
    input.tags.some((tag) => typeof tag !== "string" || tag.length === 0)
  )
    throw new TypeError("Invalid fixed invalidation request");

  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(input.configuration);
  const { applicationId, publicationId, partitionId, publicationRevision } = input.configuration;
  const keyBytes = new Uint8Array(input.idempotencyKeyBytes);
  const tags = Array.from(new Set(input.tags)).sort();
  const freshness = { ...input.freshness };
  const budgets = { ...input.invalidationBudgets };
  const requiredPurge = input.requiredPurge;
  const keyPayload = await preparePayload(scopeKey, "idempotency-key", keyBytes);
  const key: RuntimeApi.KeyAddress = {
    scopeKey,
    revision: publicationRevision,
    keyBytes: keyPayload.ref,
    keyDigest: keyPayload.ref.digest,
  };
  const selectors: PreparedPayload<"selector-entry">[] = [];

  for (const tagId of tags)
    selectors.push(await preparePayload(scopeKey, "selector-entry", { kind: "tag", tagId }));

  const entries = selectors.map((selector) => selector.ref);
  const selectorSetId =
    "selector-set/" +
    (await staticAuthorityPayloadCodec.digestValue({
      scopeKey,
      publicationRevision,
      tags,
    }));
  const manifestContent: RuntimeApi.PayloadContentMap["selector-manifest"] = {
    selectorSetId,
    entries,
    count: entries.length,
    canonicalDigest: await staticAuthorityPayloadCodec.digestValue({
      selectorSetId,
      entries,
      count: entries.length,
    }),
  };
  const manifest = await preparePayload(scopeKey, "selector-manifest", manifestContent);
  const intentContent: InvalidationIntent = {
    applicationId,
    publicationId,
    partitionId,
    publicationRevision,
    idempotencyKey: keyPayload.ref,
    selectorManifest: manifest.ref,
    freshness,
    requiredPurge,
    operationKind: "invalidate",
    regenerationTarget: null,
    invalidationBudgets: budgets,
    generationBudget: null,
    publicationRetryBudget: null,
  };
  const intent = await preparePayload(scopeKey, "canonical-intent", intentContent);

  return { key, keyPayload, selectors, manifest, intent };
}

function samePreparedRef(
  left: RuntimeApi.SealedPayloadRef<PayloadKind>,
  right: RuntimeApi.SealedPayloadRef<PayloadKind>,
): boolean {
  return (
    left.kind === right.kind &&
    left.objectKey === right.objectKey &&
    left.digest === right.digest &&
    left.byteLength === right.byteLength
  );
}
function samePreparedBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);
}

/** @internal Prepare the existing candidate plan from a selected strong-read basis. */
export async function prepareInvalidationCandidate(
  prepared: Awaited<ReturnType<typeof prepareInvalidationIntent>>,
  selection: Omit<
    Parameters<typeof staticAuthorityPolicy.prepareCandidateCreation>[0],
    "canonicalIntent" | "canonicalIntentRef" | "selectorManifest" | "idempotencyKeyBytes"
  >,
): ReturnType<typeof staticAuthorityPolicy.prepareCandidateCreation> {
  try {
    const captured = structuredClone(prepared);
    const key = selection.basis.key;

    if (
      key.scopeKey !== captured.key.scopeKey ||
      key.revision !== captured.key.revision ||
      key.keyDigest !== captured.key.keyDigest ||
      !samePreparedRef(key.keyBytes, captured.key.keyBytes) ||
      !samePreparedRef(key.keyBytes, captured.keyPayload.ref) ||
      !samePreparedRef(captured.intent.content.idempotencyKey, captured.keyPayload.ref) ||
      !samePreparedRef(captured.intent.content.selectorManifest, captured.manifest.ref) ||
      captured.intent.content.publicationRevision !== captured.key.revision ||
      captured.manifest.content.count !== captured.selectors.length ||
      captured.manifest.content.entries.length !== captured.selectors.length
    )
      return { kind: "mismatch", reason: "basis" };

    const keyPayload = await preparePayload(
      key.scopeKey,
      "idempotency-key",
      captured.keyPayload.content,
    );
    const manifest = await preparePayload(
      key.scopeKey,
      "selector-manifest",
      captured.manifest.content,
    );
    const intent = await preparePayload(key.scopeKey, "canonical-intent", captured.intent.content);

    if (
      !samePreparedRef(keyPayload.ref, captured.keyPayload.ref) ||
      !samePreparedBytes(keyPayload.bytes, captured.keyPayload.bytes) ||
      !samePreparedRef(manifest.ref, captured.manifest.ref) ||
      !samePreparedBytes(manifest.bytes, captured.manifest.bytes) ||
      !samePreparedRef(intent.ref, captured.intent.ref) ||
      !samePreparedBytes(intent.bytes, captured.intent.bytes) ||
      captured.manifest.content.canonicalDigest !==
        (await staticAuthorityPayloadCodec.digestValue({
          selectorSetId: captured.manifest.content.selectorSetId,
          entries: captured.manifest.content.entries,
          count: captured.manifest.content.count,
        }))
    )
      return { kind: "mismatch", reason: "intent" };

    for (let index = 0; index < captured.selectors.length; index++) {
      const selector = captured.selectors[index]!;
      const encoded = await preparePayload(key.scopeKey, "selector-entry", selector.content);

      if (
        !samePreparedRef(selector.ref, captured.manifest.content.entries[index]!) ||
        !samePreparedRef(selector.ref, encoded.ref) ||
        !samePreparedBytes(selector.bytes, encoded.bytes)
      )
        return { kind: "mismatch", reason: "intent" };
    }

    return await staticAuthorityPolicy.prepareCandidateCreation({
      ...selection,
      canonicalIntent: captured.intent.content,
      canonicalIntentRef: captured.intent.ref,
      selectorManifest: captured.manifest.ref,
    });
  } catch {
    return { kind: "mismatch", reason: "intent" };
  }
}

/** @internal Bind an immediate Cloudflare candidate wake to the actual sealed envelope. */
export async function prepareCloudflareInvalidationCandidate(
  prepared: Awaited<ReturnType<typeof prepareInvalidationIntent>>,
  selection: Omit<Parameters<typeof prepareInvalidationCandidate>[1], "initialAlarmWake">,
  dueAt: number,
): ReturnType<typeof prepareInvalidationCandidate> {
  if (!Number.isSafeInteger(dueAt) || dueAt < 0) return { kind: "mismatch", reason: "basis" };

  const withoutWake = await prepareInvalidationCandidate(prepared, {
    ...selection,
    initialAlarmWake: null,
  });

  if (withoutWake.kind !== "ready") return withoutWake;

  const candidate = withoutWake.prepared.plan.candidate;
  const wake: RuntimeApi.WakeMembership = {
    envelope: withoutWake.prepared.envelope.ref,
    dueAt,
    operationId: candidate.operationId,
    attemptId: candidate.initialAttemptId,
    sequence: candidate.candidateSequence,
    rowVersion: 1,
  };
  const withWake = await prepareInvalidationCandidate(prepared, {
    ...selection,
    initialAlarmWake: wake,
  });

  if (withWake.kind !== "ready") return withWake;

  if (!samePreparedRef(withWake.prepared.envelope.ref, wake.envelope))
    return { kind: "mismatch", reason: "basis" };

  return withWake;
}

/** @internal Compare decoded winner data without granting authority to the caller. */
export async function compareInvalidationReplay(input: {
  readonly submittedKey: ReturnType<typeof captureInvalidationKey>;
  readonly proposed: Awaited<ReturnType<typeof prepareInvalidationIntent>>;
  readonly storedKey: PreparedPayload<"idempotency-key">;
  readonly storedIntent: PreparedPayload<"canonical-intent">;
  readonly storedManifest: PreparedPayload<"selector-manifest">;
  readonly storedSelectors: readonly PreparedPayload<"selector-entry">[];
}): Promise<
  | { readonly kind: "equivalent"; readonly intent: InvalidationIntent }
  | { readonly kind: "conflict" | "unkeyed-existing" | "mismatch" }
> {
  if (input.submittedKey.kind === "unkeyed") return { kind: "unkeyed-existing" };

  try {
    const value = structuredClone(input);
    const scopeKey = value.proposed.key.scopeKey;
    const storedKey = await preparePayload(scopeKey, "idempotency-key", value.storedKey.content);
    const storedIntent = await preparePayload(
      scopeKey,
      "canonical-intent",
      value.storedIntent.content,
    );
    const proposedIntent = await preparePayload(
      scopeKey,
      "canonical-intent",
      value.proposed.intent.content,
    );
    const storedManifest = await preparePayload(
      scopeKey,
      "selector-manifest",
      value.storedManifest.content,
    );
    const proposedManifest = await preparePayload(
      scopeKey,
      "selector-manifest",
      value.proposed.manifest.content,
    );

    if (
      !samePreparedRef(storedKey.ref, value.storedKey.ref) ||
      !samePreparedBytes(storedKey.bytes, value.storedKey.bytes) ||
      !samePreparedRef(storedIntent.ref, value.storedIntent.ref) ||
      !samePreparedBytes(storedIntent.bytes, value.storedIntent.bytes) ||
      !samePreparedRef(proposedIntent.ref, value.proposed.intent.ref) ||
      !samePreparedBytes(proposedIntent.bytes, value.proposed.intent.bytes) ||
      !samePreparedRef(storedManifest.ref, value.storedManifest.ref) ||
      !samePreparedBytes(storedManifest.bytes, value.storedManifest.bytes) ||
      !samePreparedRef(proposedManifest.ref, value.proposed.manifest.ref) ||
      !samePreparedBytes(proposedManifest.bytes, value.proposed.manifest.bytes) ||
      !samePreparedRef(value.storedIntent.content.selectorManifest, value.storedManifest.ref) ||
      !samePreparedRef(
        value.proposed.intent.content.selectorManifest,
        value.proposed.manifest.ref,
      ) ||
      !samePreparedRef(value.storedIntent.content.idempotencyKey, value.storedKey.ref) ||
      !samePreparedRef(
        value.proposed.intent.content.idempotencyKey,
        value.proposed.keyPayload.ref,
      ) ||
      !samePreparedRef(value.proposed.key.keyBytes, value.proposed.keyPayload.ref)
    )
      return { kind: "mismatch" };

    if (
      !samePreparedBytes(value.submittedKey.bytes, value.storedKey.content) ||
      !samePreparedBytes(value.submittedKey.bytes, value.proposed.keyPayload.content) ||
      !samePreparedRef(value.storedKey.ref, value.proposed.keyPayload.ref)
    )
      return { kind: "conflict" };

    const prior = value.storedIntent.content;
    const next = value.proposed.intent.content;

    if (
      prior.operationKind !== "invalidate" ||
      next.operationKind !== "invalidate" ||
      prior.applicationId !== next.applicationId ||
      prior.publicationId !== next.publicationId ||
      prior.partitionId !== next.partitionId ||
      prior.publicationRevision !== next.publicationRevision ||
      prior.requiredPurge !== next.requiredPurge ||
      (await staticAuthorityPayloadCodec.digestValue(prior.freshness)) !==
        (await staticAuthorityPayloadCodec.digestValue(next.freshness))
    )
      return { kind: "conflict" };

    const readTags = async (
      manifest: PreparedPayload<"selector-manifest">,
      selectors: readonly PreparedPayload<"selector-entry">[],
    ): Promise<string[] | null> => {
      if (
        manifest.content.count !== selectors.length ||
        manifest.content.entries.length !== selectors.length ||
        manifest.content.canonicalDigest !==
          (await staticAuthorityPayloadCodec.digestValue({
            selectorSetId: manifest.content.selectorSetId,
            entries: manifest.content.entries,
            count: manifest.content.count,
          }))
      )
        return null;

      const tags: string[] = [];

      for (let index = 0; index < selectors.length; index++) {
        const selector = selectors[index]!;
        const encoded = await preparePayload(scopeKey, "selector-entry", selector.content);

        if (
          !samePreparedRef(selector.ref, manifest.content.entries[index]!) ||
          !samePreparedRef(selector.ref, encoded.ref) ||
          !samePreparedBytes(selector.bytes, encoded.bytes)
        )
          return null;

        if (selector.content.kind !== "tag") return null;
        tags.push(selector.content.tagId);
      }

      return Array.from(new Set(tags)).sort();
    };
    const oldTags = await readTags(value.storedManifest, value.storedSelectors);
    const newTags = await readTags(value.proposed.manifest, value.proposed.selectors);

    if (!oldTags || !newTags) return { kind: "mismatch" };

    if (oldTags.length !== newTags.length || oldTags.some((tag, index) => tag !== newTags[index]))
      return { kind: "conflict" };

    return { kind: "equivalent", intent: prior };
  } catch {
    return { kind: "mismatch" };
  }
}
