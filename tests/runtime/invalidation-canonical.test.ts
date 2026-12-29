import { expect, test } from "bun:test";
import {
  captureInvalidationKey,
  compareInvalidationReplay,
  prepareCloudflareInvalidationCandidate,
  prepareInvalidationCandidate,
  prepareInvalidationIntent,
} from "../../packages/hosting/src/static-invalidation-intent.ts";

const configuration = {
  schemaVersion: 1 as const,
  applicationId: "app",
  publicationId: "site",
  partitionId: "main",
  publicationRevision: "revision-a",
  resources: {
    provider: "aws" as const,
    authorityRegion: "us-east-1",
    dynamodbTableName: "authority",
    sqsQueueUrl: "https://sqs.example/queue",
    artifactBucketName: "artifacts",
    cloudFrontDistributionId: "distribution",
    lambdaAtEdgeFunctionVersionArn: "edge",
    regionalWorkerFunctionArn: "worker",
  },
};
const settings = {
  freshness: { mode: "revoke" as const },
  requiredPurge: "required" as const,
  invalidationBudgets: {
    initialDeadlineMs: 30_000,
    recoveryAttemptMs: 30_000,
    recoveryAdmissionRetentionMs: 86_400_000,
    latestLookupGraceMs: 3_600_000,
  },
};

test("invalidation preparation canonicalizes tag unions and preserves resolved settings", async () => {
  const key = new TextEncoder().encode("request-key");
  const first = await prepareInvalidationIntent({
    configuration,
    tags: ["z", "a", "z"],
    idempotencyKeyBytes: key,
    ...settings,
  });
  const repeated = await prepareInvalidationIntent({
    configuration,
    tags: ["a", "z"],
    idempotencyKeyBytes: key,
    ...settings,
  });

  expect(first.selectors.map((selector) => selector.content)).toEqual([
    { kind: "tag", tagId: "a" },
    { kind: "tag", tagId: "z" },
  ]);
  expect(first.manifest.ref).toEqual(repeated.manifest.ref);
  expect(first.intent.ref).toEqual(repeated.intent.ref);
  expect(first.intent.content.invalidationBudgets).toEqual(settings.invalidationBudgets);
  const changed = await prepareInvalidationIntent({
    configuration,
    tags: ["a", "z"],
    idempotencyKeyBytes: key,
    ...settings,
    invalidationBudgets: { ...settings.invalidationBudgets, initialDeadlineMs: 42_000 },
  });

  expect(changed.intent.ref.digest).not.toBe(first.intent.ref.digest);
  const replay = await compareInvalidationReplay({
    submittedKey: captureInvalidationKey("request-key"),
    proposed: changed,
    storedKey: first.keyPayload,
    storedIntent: first.intent,
    storedManifest: first.manifest,
    storedSelectors: first.selectors,
  });

  expect(replay.kind).toBe("equivalent");

  if (replay.kind === "equivalent")
    expect(replay.intent.invalidationBudgets).toEqual(settings.invalidationBudgets);

  const differentKey = await compareInvalidationReplay({
    submittedKey: captureInvalidationKey("different"),
    proposed: changed,
    storedKey: first.keyPayload,
    storedIntent: first.intent,
    storedManifest: first.manifest,
    storedSelectors: first.selectors,
  });

  expect(differentKey.kind).toBe("conflict");
  const alteredSelectors = structuredClone(first.selectors);

  alteredSelectors[0]!.bytes[0] = alteredSelectors[0]!.bytes[0]! ^ 1;
  const altered = await compareInvalidationReplay({
    submittedKey: captureInvalidationKey("request-key"),
    proposed: changed,
    storedKey: first.keyPayload,
    storedIntent: first.intent,
    storedManifest: first.manifest,
    storedSelectors: alteredSelectors,
  });

  expect(altered.kind).toBe("mismatch");

  const selection = {
    basis: {
      scopeKey: first.key.scopeKey,
      publicationRevision: configuration.publicationRevision,
      key: first.key,
      candidateSequence: 1,
    },
    replacement: {
      kind: "empty-key" as const,
      expectedCandidateVersion: null,
      expectedKeyAssociationVersion: null,
      expectedKeyEpoch: null,
      priorCandidate: null,
    },
    priorInitializationClosure: null,
    expectedFence: 1,
    revisionAuthorityVersion: 1,
    requestAnchor: null,
    physicalSequence: 1,
    previousCreateExclusion: null,
    initialAlarmWake: null,
  };
  const candidate = await prepareInvalidationCandidate(first, selection);

  expect(candidate.kind).toBe("ready");
  const cloudflareCandidate = await prepareCloudflareInvalidationCandidate(first, selection, 1234);

  expect(cloudflareCandidate.kind).toBe("ready");

  if (cloudflareCandidate.kind === "ready") {
    const wake = cloudflareCandidate.prepared.plan.initialAlarmWake;

    expect(wake).not.toBeNull();
    expect(wake?.envelope).toEqual(cloudflareCandidate.prepared.envelope.ref);
    expect(wake?.operationId).toBe(cloudflareCandidate.prepared.plan.candidate.operationId);
    expect(wake?.attemptId).toBe(cloudflareCandidate.prepared.plan.candidate.initialAttemptId);
    expect(wake?.dueAt).toBe(1234);
  }

  expect((await prepareCloudflareInvalidationCandidate(first, selection, -1)).kind).toBe(
    "mismatch",
  );
  const changedBytes = structuredClone(first);

  changedBytes.intent.bytes[0] = changedBytes.intent.bytes[0]! ^ 1;
  expect((await prepareInvalidationCandidate(changedBytes, selection)).kind).toBe("mismatch");
});

test("idempotency input keeps exact UTF-8 and separates unkeyed identities", () => {
  const value = " e\u0301 ";

  expect(captureInvalidationKey(value).bytes).toEqual(new TextEncoder().encode(value));
  expect(captureInvalidationKey(value).kind).toBe("keyed");
  expect(() => captureInvalidationKey("")).toThrow();
  expect(() => captureInvalidationKey("\ud800")).toThrow();
  expect(() => captureInvalidationKey("\udc00")).toThrow();
  const unkeyed = captureInvalidationKey();

  expect(unkeyed.kind).toBe("unkeyed");
  expect(unkeyed.bytes.byteLength).toBe(33);
  expect(unkeyed.bytes[0]).toBe(255);
});
