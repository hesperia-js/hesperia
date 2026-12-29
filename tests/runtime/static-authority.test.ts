import { expect, test } from "bun:test";
import {
  decodePayload,
  encodePayload,
  staticAuthorityPayloadCodec,
} from "../../packages/hesperia/src/runtime/static-authority-codec.ts";
import { staticAuthorityPolicy } from "../../packages/hesperia/src/runtime/static-authority.ts";
import type { SelectorMaterializationAttemptResolution } from "../../packages/hesperia/src/runtime/static-authority.ts";
import type {
  AdmissionCommitPlan,
  AttemptRow,
  CanonicalIntent,
  CommitAttemptRow,
  ExternalStepRow,
  OperationRow,
  ProviderReceipt,
  SemanticSelector,
  SelectorEntryRef,
  SelectorManifest,
  SelectorMaterializationProgressRow,
  TransitionReceipt,
  StrongAuthorityReadPlan,
  AuthorityReadProviderResult,
  WakeMembership,
} from "../../packages/hesperia/src/runtime/static-authority-types.ts";

const minute = 60_000;
const day = Date.UTC(2026, 9, 29);

test("selected selectors retain their checked row without inventing a generation version", async () => {
  const selectedRow = {
    kind: "static-selected-row" as const,
    objectKey: "row-key",
    digest: "row-digest",
    byteLength: 12,
  };
  const selector = {
    kind: "selected-regeneration" as const,
    version: 1 as const,
    selectedRow,
    variantId: "variant",
    pageId: "page",
    routeId: "/products",
  };
  const encoded = await encodePayload("selector-entry", selector);
  const ref = {
    kind: "selector-entry" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      "scope",
      "selector-entry",
      encoded.digest,
    ),
    digest: encoded.digest,
    byteLength: encoded.bytes.byteLength,
  };

  await expect(decodePayload("selector-entry", ref, encoded.bytes)).resolves.toStrictEqual(
    selector,
  );
  await expect(
    encodePayload("selector-entry", { ...selector, variantVersion: 1 } as never),
  ).rejects.toThrow();

  const base = {
    scopeKey: "scope",
    revision: "revision",
    selectedRow,
    compatibilityDigest: "compat",
  };
  const first = staticAuthorityPolicy.deriveSelectedPendingKey(base);

  expect(first).not.toBe(
    staticAuthorityPolicy.deriveSelectedPendingKey({ ...base, revision: "other" }),
  );
  expect(first).not.toBe(
    staticAuthorityPolicy.deriveSelectedPendingKey({
      ...base,
      selectedRow: { ...selectedRow, objectKey: "other" },
    }),
  );
  expect(first).not.toBe(
    staticAuthorityPolicy.deriveSelectedPendingKey({ ...base, compatibilityDigest: "other" }),
  );
});

test("authority read decoder checks the requested row and wake page", async () => {
  const fencePlan = {
    query: { kind: "scope-fence", scopeKey: "scope" },
    cursor: null,
    limit: 1,
    consistentRead: true,
  } satisfies StrongAuthorityReadPlan;
  const empty = {
    result: {
      kind: "page",
      page: { rows: [], nextCursor: null, fence: 0, consistency: "single-region-strong" },
    },
  } satisfies AuthorityReadProviderResult;

  expect(
    await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(empty, fencePlan),
  ).toEqual(empty);

  const fence = {
    result: {
      kind: "page",
      page: {
        rows: [{ scopeKey: "scope", fence: 4, rowVersion: 2 }],
        nextCursor: null,
        fence: 4,
        consistency: "single-region-strong",
      },
    },
  } satisfies AuthorityReadProviderResult;

  expect(
    await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(fence, fencePlan),
  ).toEqual(fence);
  expect(
    await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(
      {
        result: {
          ...fence.result,
          page: { ...fence.result.page, rows: [{ scopeKey: "other", fence: 4, rowVersion: 2 }] },
        },
      },
      fencePlan,
    ),
  ).toBeNull();
  expect(
    await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(
      {
        result: {
          ...fence.result,
          page: { ...fence.result.page, rows: [{ scopeKey: "scope", fence: 4 }] },
        },
      },
      fencePlan,
    ),
  ).toBeNull();

  const wakePlan = {
    query: { kind: "wake-memberships", scopeKey: "scope", dueBefore: 20, cursor: null },
    cursor: null,
    limit: 2,
    consistentRead: true,
  } satisfies StrongAuthorityReadPlan;
  const membership = {
    envelope: { kind: "wake-envelope", objectKey: "object", digest: "digest", byteLength: 4 },
    dueAt: 19,
    operationId: "operation",
    attemptId: "attempt",
    sequence: 1,
    rowVersion: 1,
  } satisfies WakeMembership;
  const wake = {
    result: {
      kind: "wake-membership-page",
      page: {
        requestCursor: null,
        rows: [membership],
        nextCursor: null,
        scheduleVersion: 0,
        fence: 0,
        consistency: "single-region-strong",
      },
    },
  } satisfies AuthorityReadProviderResult;

  expect(
    await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(wake, wakePlan),
  ).toEqual(wake);
  expect(
    await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(
      {
        result: {
          ...wake.result,
          page: { ...wake.result.page, rows: [{ ...membership, dueAt: 20 }] },
        },
      },
      wakePlan,
    ),
  ).toBeNull();
  expect(
    await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(wake, fencePlan),
  ).toBeNull();
  expect(
    await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(wake, {
      ...wakePlan,
      query: { ...wakePlan.query, cursor: "different" },
    }),
  ).toBeNull();

  for (const nextCursor of ["", "current"]) {
    const currentPlan = {
      ...wakePlan,
      query: { ...wakePlan.query, cursor: "current" },
      cursor: "current",
    };
    const currentPage = {
      result: {
        ...wake.result,
        page: { ...wake.result.page, requestCursor: "current", nextCursor },
      },
    };

    expect(
      await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(currentPage, currentPlan),
    ).toBeNull();
  }

  expect(
    await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(
      {
        result: {
          ...wake.result,
          page: { ...wake.result.page, rows: [membership, { ...membership, dueAt: 18 }] },
        },
      },
      wakePlan,
    ),
  ).toBeNull();
  expect(
    await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(
      {
        result: { ...wake.result, page: { ...wake.result.page, rows: [membership, membership] } },
      },
      wakePlan,
    ),
  ).not.toBeNull();
  expect(
    await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(
      { result: { kind: "unavailable" } },
      fencePlan,
    ),
  ).toEqual({ result: { kind: "unavailable" } });
});

test("authority read decoder isolates asynchronous reads and checks scan progress", async () => {
  const plan = {
    query: { kind: "selector", scopeKey: "scope", selector: { kind: "tag", tagId: "original" } },
    cursor: "current",
    limit: 2,
    consistentRead: true,
  } satisfies StrongAuthorityReadPlan;
  const response = {
    result: {
      kind: "page",
      page: { rows: [], nextCursor: "next", fence: 1, consistency: "single-region-strong" },
    },
  };
  const pending = staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(response, plan);

  response.result.page.fence = 9;
  plan.query.selector.tagId = "changed";
  const decoded = await pending;

  expect(decoded?.result.kind).toBe("page");
  if (decoded?.result.kind === "page") expect(decoded.result.page.fence).toBe(1);

  for (const nextCursor of ["", "current"]) {
    expect(
      await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(
        {
          result: { ...response.result, page: { ...response.result.page, nextCursor } },
        },
        plan,
      ),
    ).toBeNull();
  }

  const rangePlan = {
    query: {
      kind: "applied-selector-ranges",
      scopeKey: "scope",
      operationId: "op",
      selectorSetId: "set",
    },
    cursor: null,
    limit: 2,
    consistentRead: true,
  } satisfies StrongAuthorityReadPlan;
  const ref = (kind: string) => ({ kind, objectKey: "object", digest: "digest", byteLength: 1 });
  const range = {
    scopeKey: "scope",
    operationId: "op",
    selectorSetId: "set",
    manifestDigest: "digest",
    fromSequence: 1,
    throughSequenceExclusive: 2,
    commitAttemptId: "commit",
    transitionId: "transition",
    planRef: ref("authority-commit-plan"),
    exactPlanDigest: "digest",
    rangeRef: ref("selector-range"),
    rangeDigest: "digest",
  };
  const pageWithRows = (rows: unknown[]) => ({
    result: {
      kind: "page",
      page: { rows, nextCursor: null, fence: 0, consistency: "single-region-strong" },
    },
  });
  const second = { ...range, fromSequence: 2, throughSequenceExclusive: 3 };

  expect(
    await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(
      pageWithRows([range, second]),
      rangePlan,
    ),
  ).not.toBeNull();
  expect(
    await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(
      pageWithRows([second, range]),
      rangePlan,
    ),
  ).toBeNull();
  expect(
    await staticAuthorityPayloadCodec.decodeAuthorityReadProviderResult(
      pageWithRows([range, range]),
      rangePlan,
    ),
  ).toBeNull();
});

function policyInstant(epochMs: number, observationId: string) {
  return { epochMs, observationId };
}

test("Vercel scope follows stable infrastructure across deployment and workflow code upgrades", () => {
  const resourcesA = {
    provider: "vercel" as const,
    projectId: "project-a",
    environment: "production" as const,
    deploymentId: "deployment-a",
    authorityDatabaseId: "database-a",
    authorityDatabaseHost: "db-a.example",
    blobStoreId: "blob-a",
    workflowNamespace: "hesperia",
    workflowDefinitionId: "workflow-a",
    workflowRegion: "iad1" as const,
    workflowVersion: "4.8.8" as const,
    worldVersion: "4.7.4" as const,
    queueVersion: "0.3.1" as const,
  };
  const configA = {
    schemaVersion: 1 as const,
    applicationId: "app",
    publicationId: "site",
    partitionId: "main",
    publicationRevision: "revision-a",
    resources: resourcesA,
  };
  const resourcesB = {
    ...resourcesA,
    deploymentId: "deployment-b",
    workflowDefinitionId: "workflow-b",
    workflowVersion: "4.9.0" as never,
    worldVersion: "4.8.0" as never,
    queueVersion: "0.4.0" as never,
  };
  const configB = { ...configA, resources: resourcesB };
  const configAAgain = { ...configA, resources: { ...resourcesA } };
  const scopeA = staticAuthorityPolicy.deriveConfiguredScopeKey(configA);

  expect(staticAuthorityPolicy.deriveConfiguredScopeKey(configB)).toBe(scopeA);
  expect(staticAuthorityPolicy.deriveConfiguredScopeKey(configAAgain)).toBe(scopeA);

  const stableVariants = [
    { ...resourcesA, projectId: "project-b" },
    { ...resourcesA, environment: "preview" as never },
    { ...resourcesA, authorityDatabaseId: "database-b" },
    { ...resourcesA, authorityDatabaseHost: "db-b.example" },
    { ...resourcesA, blobStoreId: "blob-b" },
    { ...resourcesA, workflowNamespace: "hesperia-b" },
    { ...resourcesA, workflowRegion: "sfo1" as never },
  ];

  for (const resources of stableVariants)
    expect(staticAuthorityPolicy.deriveConfiguredScopeKey({ ...configA, resources })).not.toBe(
      scopeA,
    );

  expect(() =>
    staticAuthorityPolicy.issueVercelWorkflowCarrierProfile({} as never, configA, {
      resources: resourcesB,
      profileVersion: 1,
      messageRetentionMs: 86_400_000,
      maximumSleepHopMs: 82_800_000,
      delivery: "at-least-once",
    }),
  ).toThrow();
});

test("Cloudflare activation evidence preserves canonical deployment membership", async () => {
  const base = {
    scopeKey: "app/site/main",
    activatedIdentity: "deployment-a",
    previousActivation: null,
    sharedAuthorityVersion: 1,
    sourceEvidenceDigest: "sha256:" + "0".repeat(64),
    cloudflareVersionId: "version-b",
  };
  const evidence = { ...base, cloudflareVersionIds: ["version-a", "version-b"] };

  for (const content of [base, evidence]) {
    const encoded = await encodePayload("shared-live-activation", content);
    const ref = {
      kind: "shared-live-activation" as const,
      objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
        base.scopeKey,
        "shared-live-activation",
        encoded.digest,
      ),
      digest: encoded.digest,
      byteLength: encoded.bytes.byteLength,
    };

    await expect(
      decodePayload("shared-live-activation", ref, encoded.bytes),
    ).resolves.toStrictEqual(content);
  }

  for (const cloudflareVersionIds of [
    [],
    ["version-b", "version-a"],
    ["version-b", "version-b"],
    ["version-a"],
  ])
    await expect(
      encodePayload("shared-live-activation", { ...base, cloudflareVersionIds }),
    ).rejects.toThrow();

  await expect(
    encodePayload("shared-live-activation", {
      scopeKey: base.scopeKey,
      activatedIdentity: base.activatedIdentity,
      previousActivation: base.previousActivation,
      sharedAuthorityVersion: base.sharedAuthorityVersion,
      sourceEvidenceDigest: base.sourceEvidenceDigest,
      cloudflareVersionIds: ["version-a", "version-b"],
    }),
  ).rejects.toThrow();
  const upperUuid = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
  const lowerUuid = upperUuid.toLowerCase();

  await expect(
    encodePayload("shared-live-activation", {
      ...base,
      cloudflareVersionId: upperUuid,
      cloudflareVersionIds: [lowerUuid],
    }),
  ).resolves.toBeDefined();
  await expect(
    encodePayload("shared-live-activation", {
      ...base,
      cloudflareVersionId: upperUuid,
      cloudflareVersionIds: [upperUuid, lowerUuid],
    }),
  ).rejects.toThrow();
});

test("structured payloads round-trip using the codec's canonical envelope and reject changed bytes", async () => {
  const selector = { kind: "tag" as const, tagId: "hero" };
  const selectorPayload = await encodePayload("selector-entry", selector);
  const selectorRef = {
    kind: "selector-entry" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      "app/site/main",
      "selector-entry",
      selectorPayload.digest,
    ),
    digest: selectorPayload.digest,
    byteLength: selectorPayload.bytes.byteLength,
  };
  const manifest = {
    selectorSetId: "selector-set-1",
    entries: [selectorRef],
    count: 1,
    canonicalDigest: "sha256:" + "0".repeat(64),
  };

  const encoded = await encodePayload("selector-manifest", manifest);
  const envelope: unknown = JSON.parse(new TextDecoder().decode(encoded.bytes));

  if (!Array.isArray(envelope) || envelope[0] !== "object" || !Array.isArray(envelope[1]))
    throw new Error("The encoded selector manifest has no object envelope");

  expect(
    envelope[1].map((entry: unknown) => (Array.isArray(entry) ? entry[0] : null)),
  ).toStrictEqual(["content", "format", "kind", "version"]);

  const ref = {
    kind: "selector-manifest" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      "app/site/main",
      "selector-manifest",
      encoded.digest,
    ),
    digest: encoded.digest,
    byteLength: encoded.bytes.byteLength,
  };

  await expect(decodePayload("selector-manifest", ref, encoded.bytes)).resolves.toStrictEqual(
    manifest,
  );

  const changed = encoded.bytes.slice();
  const finalByte = changed.at(-1);

  if (finalByte === undefined) throw new Error("The encoded selector manifest is empty");

  changed[changed.length - 1] = finalByte ^ 1;
  await expect(decodePayload("selector-manifest", ref, changed)).rejects.toThrow();
});

test("the codec rejects a partial transition plan instead of accepting its discriminant", async () => {
  const malformed = {
    kind: "transition",
    scopeKey: "app/site/main",
    commitAttemptId: "commit-1",
    transitionId: "transition-1",
    expectedConditionsDigest: "sha256:" + "1".repeat(64),
    plan: {
      kind: "begin-generation",
      transitionId: "transition-1",
      commitAttemptId: "commit-1",
    },
    exclusion: { reason: "conditional-resolution", keyExpiry: null },
    doAlarmEffect: null,
  };

  await expect(encodePayload("authority-commit-plan", malformed as never)).rejects.toThrow(
    "Payload content does not match its closed kind",
  );
});

test("regeneration and recovery keep distinct clocks under the original retention window", () => {
  const requestAt = policyInstant(day + 11 * 60 * minute + 55 * minute, "request");
  const anchor = staticAuthorityPolicy.createRegenerationRequestAnchor({
    operationId: "operation-1",
    acceptedRequestAt: requestAt,
    resolvedBudget: { source: "project", durationMs: 5 * minute },
    publicationRetryBudget: { source: "project", additionalAttempts: 3 },
  });

  expect(anchor.fixedDeadline).toStrictEqual(
    policyInstant(requestAt.epochMs + 5 * minute, "request"),
  );

  const initialAcceptedAt = policyInstant(day + 11 * 60 * minute + 56 * minute, "initial-accepted");
  const originalRetentionEndsAt = policyInstant(
    initialAcceptedAt.epochMs + 24 * 60 * minute,
    "initial-retention",
  );
  const original = {
    operationId: "operation-1",
    attemptId: "initial-1",
    acceptedAt: initialAcceptedAt,
    fixedDeadline: anchor.fixedDeadline,
    initialRetentionEndsAt: originalRetentionEndsAt,
    recoveryAdmissionEndsAt: originalRetentionEndsAt,
    latestLookupGraceMs: 60 * minute,
    resolvedBudgetMs: 5 * minute,
    invalidationBudgets: {
      initialDeadlineMs: 30_000,
      recoveryAttemptMs: 30_000,
      recoveryAdmissionRetentionMs: 24 * 60 * minute,
      latestLookupGraceMs: 60 * minute,
    },
    source: "initial-admission" as const,
  };
  const recoveryAt = policyInstant(
    initialAcceptedAt.epochMs + 23 * 60 * minute,
    "recovery-accepted",
  );
  const recovery = staticAuthorityPolicy.makeRecoveryAcceptedClockBinding({
    original,
    operationId: "operation-1",
    attemptId: "recovery-1",
    acceptedAt: recoveryAt,
  });

  expect(recovery?.fixedDeadline).toStrictEqual(
    policyInstant(recoveryAt.epochMs + 30_000, "recovery-accepted"),
  );
  expect(recovery?.initialRetentionEndsAt).toStrictEqual(original.initialRetentionEndsAt);
  expect(
    staticAuthorityPolicy.makeRecoveryAcceptedClockBinding({
      original,
      operationId: "operation-1",
      attemptId: "recovery-after-retention",
      acceptedAt: original.recoveryAdmissionEndsAt,
    }),
  ).toBeNull();
});

test("retain-old eligibility uses the earlier stale anchor plus its finite window", async () => {
  const generationStartedAt = policyInstant(day + 11 * 60 * minute, "generation-start");
  const configuredStaleAt = policyInstant(day + 12 * 60 * minute, "configured-stale");
  const acceptedAt = policyInstant(day + 11 * 60 * minute + 55 * minute, "invalidation-accepted");
  const selector = { kind: "tag" as const, tagId: "hero" };
  const selectorPayload = await encodePayload("selector-entry", selector);
  const selectorRef = {
    kind: "selector-entry" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      "app/site/main",
      "selector-entry",
      selectorPayload.digest,
    ),
    digest: selectorPayload.digest,
    byteLength: selectorPayload.bytes.byteLength,
  };
  const manifest = {
    kind: "selector-manifest" as const,
    objectKey: "manifest/1",
    digest: "sha256:" + "2".repeat(64),
    byteLength: 10,
  };
  const intent = {
    operationId: "invalidate-1",
    operationKind: "invalidate" as const,
    freshness: { mode: "retain-old" as const, finiteStaleWindowMs: 10 * minute },
    requiredPurge: "required" as const,
    manifest,
    acceptedAt,
    effectiveAt: acceptedAt,
    cutoffFence: 2,
    indexState: "pending" as const,
    rowVersion: 1,
  };
  const row = {
    sequence: 1,
    selectorKind: "tag" as const,
    selectorDigest: await staticAuthorityPayloadCodec.digestValue(selector),
    selectorEntry: selectorRef,
    operationId: intent.operationId,
    operationKind: intent.operationKind,
    freshness: intent.freshness,
    requiredPurge: intent.requiredPurge,
    selectorSetId: "set-1",
    manifest,
    acceptedAt,
    effectiveAt: acceptedAt,
    cutoffFence: 2,
    rowVersion: 1,
  };
  const start = {
    scopeKey: "app/site/main",
    publicationRevision: "activation-A",
    generationId: "generation-1",
    generationOrdinal: 1,
    passId: "pass-1",
    attemptId: "attempt-1",
    variantId: "variant-1",
    variantVersion: 1,
    scopeFenceAtStart: 1,
    ageStalePolicy: {
      mode: "finite" as const,
      intervalMs: 60 * minute,
      source: "project" as const,
    },
    oldOutputFreshness: { mode: "retain-old" as const, finiteStaleWindowMs: 10 * minute },
    pageId: "page-1",
    routeId: "route-1",
    routeNodeId: "node-1",
    routeAncestorIds: [],
    routeTreeIdentity: "tree-1",
    buildIdentity: "build-1",
    startedAt: generationStartedAt,
  };
  const tags = { variantId: "variant-1", pageId: "page-1", tags: ["hero"] };
  const matchedIntents = [
    {
      intent,
      entries: [{ row, selector }],
    },
  ];

  const beforeExpiry = await staticAuthorityPolicy.evaluatePublicationEligibility({
    generationStart: start,
    finalizedTags: tags,
    configuredStaleAt,
    matchingIntents: matchedIntents,
    previouslyEstablishedDeadline: null,
    now: policyInstant(day + 12 * 60 * minute + 4 * minute, "serve-before-expiry"),
  });

  expect(beforeExpiry).toStrictEqual({
    kind: "eligible",
    staleEligibleUntil: policyInstant(day + 12 * 60 * minute + 5 * minute, "invalidation-accepted"),
  });

  const atExpiry = await staticAuthorityPolicy.evaluatePublicationEligibility({
    generationStart: start,
    finalizedTags: tags,
    configuredStaleAt,
    matchingIntents: matchedIntents,
    previouslyEstablishedDeadline: null,
    now: policyInstant(day + 12 * 60 * minute + 5 * minute, "serve-at-expiry"),
  });

  expect(atExpiry).toStrictEqual({ kind: "cutoff" });

  const manifestBody = { selectorSetId: "pending-set", entries: [selectorRef], count: 1 };
  const pendingManifest = {
    ...manifestBody,
    canonicalDigest: await staticAuthorityPayloadCodec.digestValue(manifestBody),
  };
  const pendingEncoded = await encodePayload("selector-manifest", pendingManifest);
  const pendingManifestRef = {
    kind: "selector-manifest" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      start.scopeKey,
      "selector-manifest",
      pendingEncoded.digest,
    ),
    digest: pendingEncoded.digest,
    byteLength: pendingEncoded.bytes.byteLength,
  };
  const pendingMatch = [
    {
      intent: { ...intent, manifest: pendingManifestRef },
      entries: [{ row: null, selector, selectorRef, manifest: pendingManifest }],
    },
  ];

  expect(
    await staticAuthorityPolicy.evaluatePublicationEligibility({
      generationStart: start,
      finalizedTags: tags,
      configuredStaleAt,
      matchingIntents: pendingMatch,
      previouslyEstablishedDeadline: null,
      now: policyInstant(day + 12 * 60 * minute + 4 * minute, "pending-before"),
    }),
  ).toStrictEqual({
    kind: "eligible",
    staleEligibleUntil: policyInstant(day + 12 * 60 * minute + 5 * minute, "invalidation-accepted"),
  });
  expect(
    await staticAuthorityPolicy.evaluatePublicationEligibility({
      generationStart: start,
      finalizedTags: tags,
      configuredStaleAt,
      matchingIntents: [
        {
          ...pendingMatch[0]!,
          entries: [
            {
              ...pendingMatch[0]!.entries[0]!,
              selector: { kind: "tag", tagId: "different" },
            },
          ],
        },
      ],
      previouslyEstablishedDeadline: null,
      now: policyInstant(day + 12 * 60 * minute, "pending-mismatch"),
    }),
  ).toStrictEqual({ kind: "mismatch" });

  const ageOnly = {
    generationStart: start,
    finalizedTags: tags,
    configuredStaleAt,
    matchingIntents: [],
    previouslyEstablishedDeadline: null,
  };

  expect(
    await staticAuthorityPolicy.evaluatePublicationEligibility({
      ...ageOnly,
      now: policyInstant(day + 12 * 60 * minute + 9 * minute, "age-before"),
    }),
  ).toStrictEqual({
    kind: "eligible",
    staleEligibleUntil: policyInstant(day + 12 * 60 * minute + 10 * minute, "configured-stale"),
  });
  expect(
    await staticAuthorityPolicy.evaluatePublicationEligibility({
      ...ageOnly,
      now: policyInstant(day + 12 * 60 * minute + 10 * minute, "age-at"),
    }),
  ).toStrictEqual({ kind: "cutoff" });
  expect(
    await staticAuthorityPolicy.evaluatePublicationEligibility({
      ...ageOnly,
      generationStart: { ...start, oldOutputFreshness: { mode: "revoke" } },
      now: policyInstant(day + 12 * 60 * minute, "fresh-only-at"),
    }),
  ).toStrictEqual({ kind: "cutoff" });
});

test("Cloudflare R2 receipts retain their provider kind and returned evidence", async () => {
  const digest = "sha256:" + "3".repeat(64);
  const receipts = [
    {
      kind: "r2-put-confirmed" as const,
      bucket: "configured-static-bucket",
      objectKey: "immutable/body",
      etag: "opaque-etag",
      version: "version-1",
      byteLength: 42,
      digest,
    },
    {
      kind: "r2-read-verified" as const,
      bucket: "configured-static-bucket",
      objectKey: "immutable/body",
      byteLength: 42,
      digest,
    },
  ];

  for (const receipt of receipts) {
    const encoded = await encodePayload("provider-receipt", receipt);
    const ref = {
      kind: "provider-receipt" as const,
      objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
        "app/site/main",
        "provider-receipt",
        encoded.digest,
      ),
      digest: encoded.digest,
      byteLength: encoded.bytes.byteLength,
    };

    await expect(decodePayload("provider-receipt", ref, encoded.bytes)).resolves.toStrictEqual(
      receipt,
    );
  }

  await expect(
    encodePayload("provider-receipt", {
      kind: "r2-put-confirmed",
      bucket: "configured-static-bucket",
      objectKey: "immutable/body",
      etag: "opaque-etag",
      byteLength: 42,
      digest,
    } as never),
  ).rejects.toThrow("Payload content does not match its closed kind");
});

test("producer metadata preserves terminal response shape and Vercel receipts bind to the artifact", async () => {
  const fixture = await createInvalidationPurgeFixture({ provider: "vercel" });
  const configuration = fixture.configuration;

  if (configuration.resources.provider !== "vercel") throw new Error("Vercel config missing");

  const scopeKey = fixture.scopeKey;
  const startedAt = policyInstant(day + 1_000, "artifact-started");
  const generatedAt = policyInstant(day + 2_000, "artifact-generated");
  const start = {
    scopeKey,
    publicationRevision: configuration.publicationRevision,
    generationId: "generation-artifact",
    generationOrdinal: 1,
    passId: "pass-artifact",
    attemptId: "attempt-artifact",
    variantId: "variant-artifact",
    variantVersion: 1,
    scopeFenceAtStart: 4,
    ageStalePolicy: { mode: "disabled" as const },
    oldOutputFreshness: { mode: "revoke" as const },
    pageId: "page-artifact",
    routeId: "route-artifact",
    routeNodeId: "route-node-artifact",
    routeAncestorIds: [],
    routeTreeIdentity: "tree-artifact",
    buildIdentity: "build-artifact",
    startedAt,
  };
  const metadata = {
    version: 1 as const,
    bytes: new TextEncoder().encode("producer-metadata"),
    generatedAt,
    bodyCompletedAt: generatedAt,
    artifactKind: "server-only-document" as const,
    responseStatus: 200,
    responseHeaders: [],
    terminalResponse: null,
    ageStalePolicy: start.ageStalePolicy,
    oldOutputFreshness: start.oldOutputFreshness,
    configuredStaleAt: null,
    generationId: start.generationId,
    generationOrdinal: start.generationOrdinal,
    passId: start.passId,
    attemptId: start.attemptId,
    variantId: start.variantId,
    variantVersion: start.variantVersion,
    scopeFenceAtStart: start.scopeFenceAtStart,
    pageId: start.pageId,
    routeId: start.routeId,
    routeNodeId: start.routeNodeId,
    routeAncestorIds: start.routeAncestorIds,
    routeTreeIdentity: start.routeTreeIdentity,
    buildIdentity: start.buildIdentity,
    publicationRevision: start.publicationRevision,
  };
  const documentBody = new TextEncoder().encode("<main>published</main>");
  const facts = {
    start,
    documentBody,
    navigationBody: null,
    metadata,
    tags: { variantId: start.variantId, pageId: start.pageId, tags: [] },
    artifactKind: "server-only-document" as const,
  };
  const terminalMetadata = {
    ...metadata,
    artifactKind: "terminal-response" as const,
    responseStatus: 201,
    responseHeaders: [
      ["set-cookie", "a=1; Path=/"],
      ["set-cookie", "b=2; Path=/"],
      ["x-result", "terminal"],
    ] as const,
    terminalResponse: { statusText: "Created by loader", body: "present" as const },
  };
  const emptyTerminal = {
    ...facts,
    artifactKind: "terminal-response" as const,
    documentBody: new Uint8Array(),
    metadata: terminalMetadata,
  };

  expect(staticAuthorityPolicy.validateProducerCompletion(emptyTerminal).kind).toBe("complete");
  expect(
    staticAuthorityPolicy.validateProducerCompletion({
      ...emptyTerminal,
      metadata: {
        ...terminalMetadata,
        terminalResponse: { ...terminalMetadata.terminalResponse, body: "null" },
      },
    }).kind,
  ).toBe("complete");
  expect(
    staticAuthorityPolicy.validateProducerCompletion({
      ...emptyTerminal,
      documentBody: new Uint8Array([1]),
      metadata: {
        ...terminalMetadata,
        terminalResponse: { ...terminalMetadata.terminalResponse, body: "null" },
      },
    }).kind,
  ).toBe("mismatch");
  expect(
    staticAuthorityPolicy.validateProducerCompletion({ ...facts, documentBody: new Uint8Array() })
      .kind,
  ).toBe("mismatch");
  expect(
    staticAuthorityPolicy.validateProducerCompletion({
      ...emptyTerminal,
      metadata: { ...terminalMetadata, responseStatus: 204 },
    }).kind,
  ).toBe("mismatch");
  expect(
    staticAuthorityPolicy.validateProducerCompletion({
      ...emptyTerminal,
      metadata: {
        ...terminalMetadata,
        responseStatus: 204,
        terminalResponse: { statusText: "No Content", body: "null" },
      },
    }).kind,
  ).toBe("complete");
  const emptyBodyPayload = await encodePayload("document-body", emptyTerminal.documentBody);
  const emptyBodyRef = {
    kind: "document-body" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      scopeKey,
      "document-body",
      emptyBodyPayload.digest,
    ),
    digest: emptyBodyPayload.digest,
    byteLength: 0,
  };

  await expect(
    decodePayload("document-body", emptyBodyRef, emptyBodyPayload.bytes),
  ).resolves.toEqual(new Uint8Array());
  const encodedTerminal = await encodePayload("producer-metadata", terminalMetadata);
  const terminalRef = {
    kind: "producer-metadata" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      scopeKey,
      "producer-metadata",
      encodedTerminal.digest,
    ),
    digest: encodedTerminal.digest,
    byteLength: encodedTerminal.bytes.byteLength,
  };

  await expect(
    decodePayload("producer-metadata", terminalRef, encodedTerminal.bytes),
  ).resolves.toEqual(terminalMetadata);
  const nullTerminalMetadata = {
    ...terminalMetadata,
    terminalResponse: { ...terminalMetadata.terminalResponse, body: "null" as const },
  };
  const encodedNullTerminal = await encodePayload("producer-metadata", nullTerminalMetadata);

  expect(encodedNullTerminal.digest).not.toBe(encodedTerminal.digest);
  const nullTerminalRef = {
    ...terminalRef,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      scopeKey,
      "producer-metadata",
      encodedNullTerminal.digest,
    ),
    digest: encodedNullTerminal.digest,
    byteLength: encodedNullTerminal.bytes.byteLength,
  };

  await expect(
    decodePayload("producer-metadata", nullTerminalRef, encodedNullTerminal.bytes),
  ).resolves.toEqual(nullTerminalMetadata);
  const legacyEnvelope = JSON.parse(new TextDecoder().decode(encodedTerminal.bytes)) as [
    string,
    [string, unknown][],
  ];
  const contentEntry = legacyEnvelope[1].find(([key]) => key === "content");

  if (!contentEntry || !Array.isArray(contentEntry[1])) throw new Error("Missing payload content");

  const contentNode = contentEntry[1] as [string, [string, unknown][]];

  contentNode[1] = contentNode[1].filter(
    ([key]) => key !== "version" && key !== "artifactKind" && key !== "terminalResponse",
  );
  const legacyBytes = new TextEncoder().encode(JSON.stringify(legacyEnvelope));
  const legacyHash = new Uint8Array(await crypto.subtle.digest("SHA-256", legacyBytes));
  const legacyDigest =
    "sha256:" + Array.from(legacyHash, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const legacyRef = {
    kind: "producer-metadata" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      scopeKey,
      "producer-metadata",
      legacyDigest,
    ),
    digest: legacyDigest,
    byteLength: legacyBytes.byteLength,
  };

  await expect(decodePayload("producer-metadata", legacyRef, legacyBytes)).rejects.toThrow(
    "invalid or incompatible",
  );
  const oldMetadata = Object.fromEntries(
    Object.entries(metadata).filter(
      ([key]) => key !== "version" && key !== "artifactKind" && key !== "terminalResponse",
    ),
  );

  await expect(encodePayload("producer-metadata", oldMetadata as never)).rejects.toThrow(
    "invalid or incompatible",
  );
  const bodyPayload = await encodePayload("document-body", documentBody);
  const metadataPayload = await encodePayload("producer-metadata", metadata);
  const bodyRef = {
    kind: "document-body" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      scopeKey,
      "document-body",
      bodyPayload.digest,
    ),
    digest: bodyPayload.digest,
    byteLength: bodyPayload.bytes.byteLength,
  };
  const metadataRef = {
    kind: "producer-metadata" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      scopeKey,
      "producer-metadata",
      metadataPayload.digest,
    ),
    digest: metadataPayload.digest,
    byteLength: metadataPayload.bytes.byteLength,
  };
  const originKey = staticAuthorityPolicy.deriveArtifactOriginKey(scopeKey, bodyRef, metadataRef);
  const pathname = originKey;
  const uploadReceipt: ProviderReceipt = {
    kind: "blob-put-confirmed",
    storeId: configuration.resources.blobStoreId,
    pathname,
    digest: bodyRef.digest,
    byteLength: bodyRef.byteLength,
    url: "https://blob.example/" + pathname,
    etag: "blob-etag",
  };
  const readbackReceipt: ProviderReceipt = {
    kind: "blob-read-verified",
    storeId: configuration.resources.blobStoreId,
    pathname,
    digest: bodyRef.digest,
    byteLength: bodyRef.byteLength,
  };
  const makeWrite = async (uploaded: ProviderReceipt, verified: ProviderReceipt) => {
    const upload = await encodePayload("provider-receipt", uploaded);
    const readback = await encodePayload("provider-receipt", verified);

    return {
      originKey,
      uploadReceipt: {
        kind: "provider-receipt" as const,
        objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
          scopeKey,
          "provider-receipt",
          upload.digest,
        ),
        digest: upload.digest,
        byteLength: upload.bytes.byteLength,
      },
      uploadReceiptContent: uploaded,
      readbackReceipt: {
        kind: "provider-receipt" as const,
        objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
          scopeKey,
          "provider-receipt",
          readback.digest,
        ),
        digest: readback.digest,
        byteLength: readback.bytes.byteLength,
      },
      readbackReceiptContent: verified,
    };
  };
  const prepare = async (uploaded: ProviderReceipt, verified: ProviderReceipt) =>
    staticAuthorityPolicy.prepareProducerOutputs(configuration, {
      ...facts,
      documentWrite: await makeWrite(uploaded, verified),
      navigationWrite: null,
    });

  expect((await prepare(uploadReceipt, readbackReceipt)).kind).toBe("complete");
  expect((await prepare(readbackReceipt, readbackReceipt)).kind).toBe("complete");

  const rejectedWrites: readonly {
    readonly uploaded: ProviderReceipt;
    readonly verified: ProviderReceipt;
  }[] = [
    { uploaded: { ...uploadReceipt, storeId: "other-blob-store" }, verified: readbackReceipt },
    { uploaded: { ...uploadReceipt, pathname: pathname + "/other" }, verified: readbackReceipt },
    {
      uploaded: { ...uploadReceipt, pathname: staticAuthorityPolicy.artifactCachePath(originKey) },
      verified: readbackReceipt,
    },
    {
      uploaded: { ...uploadReceipt, digest: "sha256:" + "0".repeat(64) },
      verified: readbackReceipt,
    },
    { uploaded: uploadReceipt, verified: { ...readbackReceipt, pathname: pathname + "/other" } },
  ];

  for (const write of rejectedWrites)
    expect((await prepare(write.uploaded, write.verified)).kind).toBe("mismatch");
});

test("same-key epoch stays fixed across physical retries and changes for a new logical admission", () => {
  const key = {
    scopeKey: "app/site/main",
    revision: "activation-A",
    keyDigest: "key-digest-1",
    keyBytes: {
      kind: "idempotency-key" as const,
      objectKey: "key/immutable",
      digest: "sha256:" + "4".repeat(64),
      byteLength: 24,
    },
  };
  const originalLogicalAdmission = "admission-transition/candidate-1";
  const firstPhysicalCommit = staticAuthorityPolicy.deriveAdmissionKeyEpoch(
    key,
    originalLogicalAdmission,
  );
  const retryPhysicalCommit = staticAuthorityPolicy.deriveAdmissionKeyEpoch(
    key,
    originalLogicalAdmission,
  );
  const laterLogicalAdmission = staticAuthorityPolicy.deriveAdmissionKeyEpoch(
    key,
    "admission-transition/candidate-2",
  );

  expect(retryPhysicalCommit).toBe(firstPhysicalCommit);
  expect(laterLogicalAdmission).not.toBe(firstPhysicalCommit);
  expect(
    staticAuthorityPolicy.deriveAdmissionKeyEpoch(
      { ...key, scopeKey: "app/site/other" },
      originalLogicalAdmission,
    ),
  ).not.toBe(firstPhysicalCommit);
});

test("external-step preparation seals the trusted first observation once", async () => {
  const observation = {
    observedAt: day + 15 * minute,
    clockId: "trusted-local-policy-clock" as const,
  };
  const result = await staticAuthorityPolicy.prepareExternalStep({
    scopeKey: "app/site/main",
    address: {
      operationId: "operation-prepared",
      attemptId: "initial-prepared",
      phase: "initial",
      action: "render",
      slot: "render",
    },
    request: {
      kind: "render",
      generationStart: {
        kind: "generation-start",
        objectKey: "generation-start/immutable",
        digest: "sha256:" + "5".repeat(64),
        byteLength: 48,
      },
      requestDigest: "sha256:" + "6".repeat(64),
    },
    regenerationRequestAnchor: null,
    clockObservation: observation,
    expectedFence: 1,
    expectedRowVersion: null,
    candidateCondition: null,
  });

  expect(result.kind).toBe("ready");
  if (result.kind !== "ready") return;
  expect(result.plan.preparedAt).toStrictEqual({
    epochMs: observation.observedAt,
    observationId: "external-step-prepared/" + result.stepId,
  });
});

function closedRef<K extends string>(kind: K, objectKey: string) {
  return { kind, objectKey, digest: "sha256:" + "7".repeat(64), byteLength: 1 };
}

test("admission preparation is a closed payload without the committed key epoch", async () => {
  const preparation = {
    candidateId: "candidate-1",
    operationId: "operation-1",
    attemptId: "initial-1",
    transitionId: "admission-transition-1",
    commitAttemptId: "admission-commit-1",
    publicationRevision: "activation-A",
    revisionAuthorityVersion: 1,
    handoffEvidence: {
      provider: "aws" as const,
      envelopeId: "envelope-1",
      operationId: "operation-1",
      attemptId: "initial-1",
      queueStepId: null,
      queueUrl: null,
      messageId: null,
      providerReceipt: null,
      queueRetainsUntil: null,
      visibilityUntil: null,
      redriveMode: null,
      queueProfileVersion: null,
      scheduleVersion: null,
    },
    atomicWake: null,
    expectedCandidateVersion: 4,
    expectedFence: 2,
    expectedKeyEpoch: null,
    expectedKeyRowVersion: null,
    replacementOf: null,
    replacementLookupUntil: null,
    regenerationRequestAnchor: closedRef("regeneration-request-anchor", "anchor/1"),
    fixedDeadline: policyInstant(day + 60_000, "request"),
  };
  const encoded = await encodePayload("admission-plan", preparation);
  const ref = {
    kind: "admission-plan" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      "app/site/main",
      "admission-plan",
      encoded.digest,
    ),
    digest: encoded.digest,
    byteLength: encoded.bytes.byteLength,
  };

  await expect(decodePayload("admission-plan", ref, encoded.bytes)).resolves.toStrictEqual(
    preparation,
  );
  await expect(
    encodePayload("admission-plan", { ...preparation, nextKeyEpoch: "wrong-layer" } as never),
  ).rejects.toThrow("Payload content does not match its closed kind");
});

test("initial regeneration admission round-trips with the original zero-based retry state", async () => {
  const scopeKey = "app/site/main";
  const operationId = "operation-regenerate";
  const attemptId = "initial-regenerate";
  const transitionId = "logical-admission-transition";
  const commitAttemptId = "physical-commit-attempt-1";
  const acceptedAt = policyInstant(day + 10 * minute, "accepted");
  const fixedDeadline = policyInstant(acceptedAt.epochMs + 60_000, "accepted");
  const keyBytes = closedRef("idempotency-key", "keys/immutable");
  const key = { scopeKey, revision: "activation-A", keyDigest: "logical-key-digest", keyBytes };
  const evidence = {
    provider: "aws" as const,
    envelopeId: "wake-envelope-1",
    operationId,
    attemptId,
    queueStepId: null,
    queueUrl: null,
    messageId: null,
    providerReceipt: null,
    queueRetainsUntil: fixedDeadline,
    visibilityUntil: null,
    redriveMode: null,
    queueProfileVersion: null,
    scheduleVersion: null,
  };
  const candidateEffect = {
    initialization: closedRef("candidate-initialization", "candidate/init"),
    expectedInitializationClosureVersion: null,
    candidateId: "candidate-1",
    expectedCandidateVersion: 4,
    expectedLastMutation: {
      mutationKind: "link-preparation" as const,
      mutationSequence: 4,
      priorCandidateVersion: 3,
      candidateRowVersion: 4,
      transitionId: "candidate-mutation-4",
      commitAttemptId: "candidate-commit-4",
    },
    mutationSequence: 5,
    expectedAdmissionTransitionId: transitionId,
    expectedAdmissionCommitAttemptId: "admission-attempt-1",
    nextAdmissionCommitAttemptId: commitAttemptId,
    expectedState: "admission-plan-ready" as const,
    expectedPreparation: closedRef("admission-plan", "admission/preparation"),
    expectedInitialAlarmWake: null,
    nextState: "accepted" as const,
    nextWakeRetired: true as const,
  };
  const plan: AdmissionCommitPlan = {
    candidateId: "candidate-1",
    candidateEffect,
    operationId,
    initialAttemptId: attemptId,
    initialNextRecoverySequence: 1,
    transitionId,
    key,
    publicationRevision: "activation-A",
    revisionAuthorityVersion: 1,
    canonicalIntent: closedRef("canonical-intent", "intent/1"),
    selectorManifest: closedRef("selector-manifest", "selector/1"),
    invalidationPurgeCapture: null,
    admissionPreparation: closedRef("admission-plan", "admission/preparation"),
    regenerationRequestAnchor: closedRef("regeneration-request-anchor", "anchor/1"),
    regenerationFixedDeadline: fixedDeadline,
    initialRetryState: {
      scopeKey,
      operationId,
      configuredAdditionalAttempts: 3,
      remainingAdditionalAttempts: 3,
      nextAttemptIndex: 0,
      nextRetryAt: null,
      originalDeadline: fixedDeadline,
      reusableOutput: null,
      rowVersion: 1,
    },
    wake: { provider: "aws" as const, evidence, atomicWake: null },
    acceptedClockObservation: {
      observedAt: acceptedAt.epochMs,
      clockId: "trusted-local-policy-clock" as const,
    },
    acceptedClockBinding: {
      operationId,
      attemptId,
      acceptedAt,
      fixedDeadline,
      initialRetentionEndsAt: policyInstant(acceptedAt.epochMs + 86_400_000, "accepted"),
      recoveryAdmissionEndsAt: policyInstant(acceptedAt.epochMs + 86_400_000, "accepted"),
      latestLookupGraceMs: 3_600_000,
      resolvedBudgetMs: 60_000,
      invalidationBudgets: {
        initialDeadlineMs: 30_000,
        recoveryAttemptMs: 30_000,
        recoveryAdmissionRetentionMs: 86_400_000,
        latestLookupGraceMs: 3_600_000,
      },
      source: "initial-admission" as const,
    },
    expectedFence: 2,
    expectedRevisionRowVersion: 1,
    expectedKeyEpoch: null,
    nextKeyEpoch: staticAuthorityPolicy.deriveAdmissionKeyEpoch(key, transitionId),
    expectedKeyRowVersion: null,
    replacementOf: null,
    replacement: null,
    supersedesCommitAttemptId: null,
    commitAttemptId,
  };
  const sealedAdmission = await staticAuthorityPolicy.sealAuthorityAdmissionCommitPlan({
    scopeKey,
    plan,
    exclusionReason: "conditional-resolution",
    keyExpiry: null,
    doAlarmEffect: null,
  });
  const decoded = await decodePayload(
    "authority-commit-plan",
    sealedAdmission.ref,
    sealedAdmission.bytes,
  );

  expect(decoded).toStrictEqual(sealedAdmission.content);
  if (decoded.kind !== "admission") throw new Error("expected admission plan");
  expect(decoded.plan.initialRetryState?.nextAttemptIndex).toBe(0);
  expect(decoded.plan.initialRetryState?.remainingAdditionalAttempts).toBe(3);
});

async function createSelectorProjectionFixture(selectors: readonly SemanticSelector[]) {
  const scopeKey = "app/site/main";
  const operationId = "operation-projection";
  const attemptId = "initial-projection";
  const keyBytes = closedRef("idempotency-key", "keys/projection");
  const selectorSetId = "selector-set-projection";
  const entries: { readonly ref: SelectorEntryRef; readonly content: SemanticSelector }[] = [];

  for (const selector of selectors) {
    const encoded = await encodePayload("selector-entry", selector);

    entries.push({
      ref: {
        kind: "selector-entry" as const,
        objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
          scopeKey,
          "selector-entry",
          encoded.digest,
        ),
        digest: encoded.digest,
        byteLength: encoded.bytes.byteLength,
      },
      content: selector,
    });
  }

  const manifestEntries = entries.map((entry) => entry.ref);
  const manifest: SelectorManifest = {
    selectorSetId,
    entries: manifestEntries,
    count: manifestEntries.length,
    canonicalDigest: await staticAuthorityPayloadCodec.digestValue({
      selectorSetId,
      entries: manifestEntries,
      count: manifestEntries.length,
    }),
  };
  const encodedManifest = await encodePayload("selector-manifest", manifest);
  const manifestRef = {
    kind: "selector-manifest" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      scopeKey,
      "selector-manifest",
      encodedManifest.digest,
    ),
    digest: encodedManifest.digest,
    byteLength: encodedManifest.bytes.byteLength,
  };
  const canonicalIntent: CanonicalIntent = {
    applicationId: "app",
    publicationId: "site",
    partitionId: "main",
    publicationRevision: "activation-A",
    idempotencyKey: keyBytes,
    selectorManifest: manifestRef,
    freshness: { mode: "revoke" },
    requiredPurge: "required",
    operationKind: "invalidate",
    regenerationTarget: null,
    invalidationBudgets: {
      initialDeadlineMs: 30_000,
      recoveryAttemptMs: 30_000,
      recoveryAdmissionRetentionMs: 86_400_000,
      latestLookupGraceMs: 3_600_000,
    },
    generationBudget: null,
    publicationRetryBudget: null,
  };
  const encodedIntent = await encodePayload("canonical-intent", canonicalIntent);
  const canonicalIntentRef = {
    kind: "canonical-intent" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      scopeKey,
      "canonical-intent",
      encodedIntent.digest,
    ),
    digest: encodedIntent.digest,
    byteLength: encodedIntent.bytes.byteLength,
  };
  const acceptedAt = policyInstant(day + 10 * minute, "accepted-projection");
  const fixedDeadline = policyInstant(acceptedAt.epochMs + 30_000, "accepted-projection");
  const retention = policyInstant(acceptedAt.epochMs + 86_400_000, "accepted-projection");
  const budgets = canonicalIntent.invalidationBudgets!;
  const candidateId = "candidate-projection";
  const candidateEffect = {
    initialization: closedRef("candidate-initialization", "candidate/init"),
    expectedInitializationClosureVersion: null,
    candidateId,
    expectedCandidateVersion: 4,
    expectedLastMutation: {
      mutationKind: "link-preparation" as const,
      mutationSequence: 4,
      priorCandidateVersion: 3,
      candidateRowVersion: 4,
      transitionId: "mutation-4",
      commitAttemptId: "candidate-commit-4",
    },
    mutationSequence: 5,
    expectedAdmissionTransitionId: "admission-transition-projection",
    expectedAdmissionCommitAttemptId: "admission-commit-projection",
    nextAdmissionCommitAttemptId: "admission-commit-projection",
    expectedState: "admission-plan-ready" as const,
    expectedPreparation: closedRef("admission-plan", "admission/preparation"),
    expectedInitialAlarmWake: null,
    nextState: "accepted" as const,
    nextWakeRetired: true as const,
  };
  const admission: AdmissionCommitPlan = {
    candidateId,
    candidateEffect,
    operationId,
    initialAttemptId: attemptId,
    initialNextRecoverySequence: 1,
    transitionId: "admission-transition-projection",
    key: {
      scopeKey,
      revision: "activation-A",
      keyDigest: keyBytes.digest,
      keyBytes,
    },
    publicationRevision: "activation-A",
    revisionAuthorityVersion: 1,
    canonicalIntent: canonicalIntentRef,
    selectorManifest: manifestRef,
    invalidationPurgeCapture: null,
    admissionPreparation: closedRef("admission-plan", "admission/preparation"),
    regenerationRequestAnchor: null,
    regenerationFixedDeadline: null,
    initialRetryState: null,
    wake: {
      provider: "aws",
      evidence: {
        provider: "aws",
        envelopeId: "wake-projection",
        operationId,
        attemptId,
        queueStepId: null,
        queueUrl: null,
        messageId: null,
        providerReceipt: null,
        queueRetainsUntil: fixedDeadline,
        visibilityUntil: null,
        redriveMode: null,
        queueProfileVersion: null,
        scheduleVersion: null,
      },
      atomicWake: null,
    },
    acceptedClockObservation: {
      observedAt: acceptedAt.epochMs,
      clockId: "trusted-local-policy-clock",
    },
    acceptedClockBinding: {
      operationId,
      attemptId,
      acceptedAt,
      fixedDeadline,
      initialRetentionEndsAt: retention,
      recoveryAdmissionEndsAt: retention,
      latestLookupGraceMs: budgets.latestLookupGraceMs,
      resolvedBudgetMs: budgets.initialDeadlineMs,
      invalidationBudgets: budgets,
      source: "initial-admission",
    },
    expectedFence: 10,
    expectedRevisionRowVersion: 1,
    expectedKeyEpoch: null,
    nextKeyEpoch: staticAuthorityPolicy.deriveAdmissionKeyEpoch(
      { scopeKey, revision: "activation-A", keyDigest: keyBytes.digest, keyBytes },
      "admission-transition-projection",
    ),
    expectedKeyRowVersion: null,
    replacementOf: null,
    replacement: null,
    supersedesCommitAttemptId: null,
    commitAttemptId: "admission-commit-projection",
  };
  const sealedAdmission = await staticAuthorityPolicy.sealAuthorityAdmissionCommitPlan({
    scopeKey,
    plan: admission,
    exclusionReason: "conditional-resolution",
    keyExpiry: null,
    doAlarmEffect: null,
  });

  if (sealedAdmission.content.kind !== "admission")
    throw new Error("The admission plan was not sealed as an admission");

  const authorityAdmission = sealedAdmission.content;
  const admissionPlanRef = sealedAdmission.ref;
  const projection = await staticAuthorityPolicy.buildInitialSelectorProjection({
    scopeKey,
    admissionPlanRef,
    admission: authorityAdmission,
    canonicalIntent,
    manifest,
  });

  if (projection.kind !== "ready") throw new Error("initial selector projection was rejected");
  return {
    scopeKey,
    operationId,
    attemptId,
    entries,
    manifest,
    manifestRef,
    canonicalIntent,
    canonicalIntentRef,
    admission: authorityAdmission,
    admissionPlanRef,
    acceptedAt,
    projection,
  };
}

async function materializeAppliedRange(
  fixture: Awaited<ReturnType<typeof createSelectorProjectionFixture>>,
  currentProgress: SelectorMaterializationProgressRow,
  entries: readonly {
    readonly ref: import("../../packages/hesperia/src/runtime/static-authority-types.ts").SelectorEntryRef;
    readonly content: SemanticSelector;
  }[],
  currentScopeFence: number,
  nextCursor: string | null,
  attemptResolution: SelectorMaterializationAttemptResolution = { kind: "first" },
) {
  const built = await staticAuthorityPolicy.buildSelectorMaterialization({
    scopeKey: fixture.scopeKey,
    intent: fixture.projection.effectiveIntent,
    manifestRef: fixture.manifestRef,
    manifest: fixture.manifest,
    entries,
    currentProgress,
    nextCursor,
    currentScopeFence,
    attemptResolution,
  });

  if (built.kind !== "ready") throw new Error("selector range was rejected");
  const sealedPlan = await staticAuthorityPolicy.sealAuthorityTransitionCommitPlan({
    scopeKey: fixture.scopeKey,
    plan: built.transactionInput,
    exclusionReason: "conditional-resolution",
    doAlarmEffect: null,
  });
  const commitPlan = sealedPlan.content;
  const planRef = sealedPlan.ref;
  const appliedReceipt: TransitionReceipt = {
    transitionId: commitPlan.transitionId,
    commitAttemptId: built.plan.commitAttemptId,
    plan: planRef,
    exactPlanDigest: sealedPlan.ref.digest,
    status: "applied",
    resultingFence: built.plan.expectedFence + 1,
    rowVersion: 1,
    operationId: fixture.operationId,
    candidateMutation: null,
  };
  const marker = {
    scopeKey: fixture.scopeKey,
    commitAttemptId: built.plan.commitAttemptId,
    transitionId: commitPlan.transitionId,
    plan: planRef,
    exactPlanDigest: sealedPlan.ref.digest,
    expectedConditionsDigest: sealedPlan.content.expectedConditionsDigest,
    expectedFence: built.plan.expectedFence,
    status: "applied" as const,
    positiveReceipt: appliedReceipt,
    negativeReceipt: null,
    rowVersion: 1,
  };
  const association = await staticAuthorityPolicy.buildAppliedSelectorRangeAssociation({
    scopeKey: fixture.scopeKey,
    planRef,
    exactPlanDigest: sealedPlan.ref.digest,
    plan: commitPlan,
  });

  if (!association) throw new Error("applied selector range association was rejected");
  const evidence = {
    association,
    marker,
    plan: commitPlan,
    rangeContent: built.transactionInput.rangeContent,
    entries,
  };
  const progress: SelectorMaterializationProgressRow = {
    operationId: fixture.operationId,
    selectorSetId: fixture.manifest.selectorSetId,
    manifestDigest: fixture.manifest.canonicalDigest,
    nextSequence: built.plan.throughSequenceExclusive,
    nextCursor,
    coveredCount: currentProgress.coveredCount + entries.length,
    coverageDigest: built.plan.nextCoverageDigest,
    progressVersion: built.plan.nextProgress,
    fence: appliedReceipt.resultingFence,
    rowVersion: currentProgress.rowVersion + 1,
  };

  return { built, evidence, progress, appliedReceipt };
}

test("Core derives closed condition digests and stable selector physical attempts", async () => {
  const empty = await createSelectorProjectionFixture([]);
  const admissionPlan = empty.admission;

  if (admissionPlan.kind !== "admission")
    throw new Error("admission fixture has the wrong plan kind");

  const admissionPlanDigest =
    await staticAuthorityPolicy.deriveAuthorityExpectedConditionsDigest(admissionPlan);

  expect(admissionPlan.expectedConditionsDigest).toBe(admissionPlanDigest);
  expect(admissionPlan.expectedConditionsDigest).not.toBe(empty.admissionPlanRef.digest);
  expect(await staticAuthorityPolicy.deriveAuthorityExpectedConditionsDigest(admissionPlan)).toBe(
    admissionPlanDigest,
  );
  const resealedAdmission = await staticAuthorityPolicy.sealAuthorityAdmissionCommitPlan({
    scopeKey: empty.scopeKey,
    plan: admissionPlan.plan,
    expectedConditionsDigest: admissionPlanDigest,
    exclusionReason: "conditional-resolution",
    keyExpiry: null,
    doAlarmEffect: null,
  });

  expect(resealedAdmission.ref).toStrictEqual(empty.admissionPlanRef);
  await expect(
    staticAuthorityPolicy.sealAuthorityAdmissionCommitPlan({
      scopeKey: empty.scopeKey,
      plan: admissionPlan.plan,
      expectedConditionsDigest: "sha256:" + "f".repeat(64),
      exclusionReason: "conditional-resolution",
      keyExpiry: null,
      doAlarmEffect: null,
    }),
  ).rejects.toThrow("Caller conditions digest does not match the canonical Core digest");

  const fixture = await createSelectorProjectionFixture([
    { kind: "tag", tagId: "hero" },
    { kind: "page", pageId: "page-2" },
  ]);
  const build = (entries: typeof fixture.entries, fence: number, nextCursor: string | null) =>
    staticAuthorityPolicy.buildSelectorMaterialization({
      scopeKey: fixture.scopeKey,
      intent: fixture.projection.effectiveIntent,
      manifestRef: fixture.manifestRef,
      manifest: fixture.manifest,
      entries,
      currentProgress: fixture.projection.progress,
      nextCursor,
      currentScopeFence: fence,
      attemptResolution: { kind: "first" },
    });

  const first = await build(
    [fixture.entries[0]!],
    fixture.projection.progress.fence,
    "cursor-after-one",
  );
  const sameUnknownAttempt = await build(
    [fixture.entries[0]!],
    fixture.projection.progress.fence,
    "cursor-after-one",
  );
  const differentWidthAndFence = await build(
    fixture.entries,
    fixture.projection.progress.fence + 4,
    null,
  );

  expect(first.kind).toBe("ready");
  expect(sameUnknownAttempt.kind).toBe("ready");
  expect(differentWidthAndFence.kind).toBe("ready");

  if (
    first.kind !== "ready" ||
    sameUnknownAttempt.kind !== "ready" ||
    differentWidthAndFence.kind !== "ready"
  )
    throw new Error("selector attempt identity fixture was rejected");

  expect(sameUnknownAttempt.plan).toStrictEqual(first.plan);
  expect(differentWidthAndFence.plan.transitionId).toBe(first.plan.transitionId);
  expect(differentWidthAndFence.plan.commitAttemptId).toBe(first.plan.commitAttemptId);
  expect(differentWidthAndFence.plan.throughSequenceExclusive).not.toBe(
    first.plan.throughSequenceExclusive,
  );

  const firstSealed = await staticAuthorityPolicy.sealAuthorityTransitionCommitPlan({
    scopeKey: fixture.scopeKey,
    plan: first.transactionInput,
    exclusionReason: "conditional-resolution",
    doAlarmEffect: null,
  });
  const excludedReceipt = {
    transitionId: first.plan.transitionId,
    commitAttemptId: first.plan.commitAttemptId,
    plan: firstSealed.ref,
    exactPlanDigest: firstSealed.ref.digest,
    status: "excluded" as const,
    reason: "conditional-resolution" as const,
    resultingFence: first.plan.expectedFence + 1,
    rowVersion: 2,
    operationId: fixture.operationId,
    resultingKeyEpoch: null,
  };
  const excludedMarker: CommitAttemptRow = {
    scopeKey: fixture.scopeKey,
    commitAttemptId: first.plan.commitAttemptId,
    transitionId: first.plan.transitionId,
    plan: firstSealed.ref,
    exactPlanDigest: firstSealed.ref.digest,
    expectedConditionsDigest: firstSealed.content.expectedConditionsDigest,
    expectedFence: first.plan.expectedFence,
    status: "excluded",
    positiveReceipt: null,
    negativeReceipt: excludedReceipt,
    rowVersion: 2,
  };
  const successor = await staticAuthorityPolicy.buildSelectorMaterialization({
    scopeKey: fixture.scopeKey,
    intent: fixture.projection.effectiveIntent,
    manifestRef: fixture.manifestRef,
    manifest: fixture.manifest,
    entries: fixture.entries,
    currentProgress: fixture.projection.progress,
    nextCursor: null,
    currentScopeFence: excludedReceipt.resultingFence,
    attemptResolution: {
      kind: "after-exclusion",
      predecessorPlan: firstSealed.content,
      predecessorMarker: excludedMarker,
    },
  });

  expect(successor.kind).toBe("ready");
  if (successor.kind !== "ready") throw new Error("excluded attempt did not release its successor");
  expect(successor.plan.transitionId).toBe(first.plan.transitionId);
  expect(successor.plan.physicalAttemptSequence).toBe(2);
  expect(successor.plan.supersedesCommitAttemptId).toBe(first.plan.commitAttemptId);
  expect(successor.plan.supersededExclusion).toStrictEqual(excludedReceipt);
  expect(successor.plan.commitAttemptId).toBe(
    staticAuthorityPolicy.deriveAuthorityCommitAttemptId(
      fixture.scopeKey,
      first.plan.transitionId,
      2,
    ),
  );
});

test("Core assigns and seals the first physical ID for an existing authority builder", async () => {
  const scopeKey = "app/site/identity";
  const address = {
    operationId: "operation-identity",
    attemptId: "attempt-identity",
    phase: "initial" as const,
    action: "render" as const,
    slot: "render-main",
  };
  const prepared = await staticAuthorityPolicy.prepareExternalStep({
    scopeKey,
    address,
    request: {
      kind: "render",
      generationStart: closedRef("generation-start", "start/identity"),
      requestDigest: "sha256:" + "a".repeat(64),
    },
    regenerationRequestAnchor: null,
    clockObservation: { observedAt: day, clockId: "trusted-local-policy-clock" },
    expectedFence: 3,
    expectedRowVersion: null,
    candidateCondition: null,
  });

  expect(prepared.kind).toBe("ready");
  if (prepared.kind !== "ready") throw new Error("external step preparation was rejected");

  const row: ExternalStepRow = {
    stepId: prepared.stepId,
    address,
    exactRequest: prepared.requestRef,
    exactTargetDigest: prepared.exactTargetDigest,
    fixedDeadline: prepared.plan.fixedDeadline,
    state: "prepared",
    preparation: {
      transitionId: prepared.plan.transitionId,
      commitAttemptId: prepared.plan.commitAttemptId,
      plan: closedRef("authority-commit-plan", "plan/identity"),
      exactPlanDigest: "sha256:" + "b".repeat(64),
      preparationRowVersion: 1,
      candidateCondition: null,
    },
    preparedAt: prepared.plan.preparedAt,
    armedAt: null,
    handoffObservedAt: null,
    receipt: null,
    observation: null,
    rowVersion: 1,
  };
  const buildInput = {
    scopeKey,
    operationId: address.operationId,
    row,
    nextState: "armed" as const,
    observedAt: prepared.plan.preparedAt,
    receipt: null,
    observation: null,
    expectedFence: 3,
  };
  const plan = staticAuthorityPolicy.buildExternalStepStatePlan(buildInput);

  expect(plan).not.toBeNull();
  if (!plan) throw new Error("external step state plan was rejected");
  expect(plan.commitAttemptId).toBe(
    staticAuthorityPolicy.deriveAuthorityCommitAttemptId(scopeKey, plan.transitionId, 1),
  );

  const sealed = await staticAuthorityPolicy.sealAuthorityTransitionCommitPlan({
    scopeKey,
    plan,
    exclusionReason: "conditional-resolution",
    doAlarmEffect: null,
  });

  expect(sealed.ref.objectKey).toBe(
    staticAuthorityPolicy.deriveAuthorityCommitPlanKey(scopeKey, plan.commitAttemptId),
  );
  expect(sealed.content.expectedConditionsDigest).toBe(
    await staticAuthorityPolicy.deriveAuthorityExpectedConditionsDigest(sealed.content),
  );
  expect(sealed.ref.digest).not.toBe(sealed.content.expectedConditionsDigest);

  expect(
    staticAuthorityPolicy.buildExternalStepStatePlan({
      ...buildInput,
      commitAttemptId: "caller-placeholder",
    }),
  ).toBeNull();
});

test("initial projection uses the sealed accepted clock and seeds an empty manifest", async () => {
  const fixture = await createSelectorProjectionFixture([]);
  const { effectiveIntent, progress } = fixture.projection;

  expect(effectiveIntent.acceptedAt).toStrictEqual(fixture.acceptedAt);
  expect(effectiveIntent.effectiveAt).toStrictEqual(fixture.acceptedAt);
  expect(effectiveIntent.indexState).toBe("pending");
  expect(effectiveIntent.cutoffFence).toBe(fixture.admission.plan.expectedFence + 1);
  expect(staticAuthorityPayloadCodec.isEffectiveIntentRow(effectiveIntent)).toBe(true);
  expect(staticAuthorityPayloadCodec.isSelectorMaterializationProgressRow(progress)).toBe(true);
  expect(
    staticAuthorityPayloadCodec.isSelectorMaterializationAuthorityQuery({
      kind: "selector-materialization-progress",
      scopeKey: fixture.scopeKey,
      operationId: fixture.operationId,
      selectorSetId: fixture.manifest.selectorSetId,
    }),
  ).toBe(true);
  expect(progress).toMatchObject({
    operationId: fixture.operationId,
    selectorSetId: fixture.manifest.selectorSetId,
    manifestDigest: fixture.manifest.canonicalDigest,
    nextSequence: 1,
    nextCursor: null,
    coveredCount: 0,
    progressVersion: 0,
    fence: effectiveIntent.cutoffFence,
    rowVersion: 1,
  });

  const fold = await staticAuthorityPolicy.beginSelectorCoverageFold({
    scopeKey: fixture.scopeKey,
    plan: {
      operationId: fixture.operationId,
      selectorSetId: fixture.manifest.selectorSetId,
      manifest: fixture.manifestRef,
      expectedCount: fixture.manifest.count,
      expectedManifestDigest: fixture.manifest.canonicalDigest,
      expectedProgress: progress.progressVersion,
      expectedFence: progress.fence,
    },
    intent: effectiveIntent,
    manifestRef: fixture.manifestRef,
    manifest: fixture.manifest,
  });

  expect(fold).not.toBeNull();
  if (!fold) throw new Error("empty selector fold did not start");
  expect(
    staticAuthorityPolicy.completeSelectorCoverageFold({
      fold,
      currentProgress: progress,
      finalScopeFence: progress.fence,
    }).kind,
  ).toBe("complete");
});

test("applied selector ranges fold in order and reject missing, duplicate, overlapping, and foreign evidence", async () => {
  const selectors: SemanticSelector[] = [
    { kind: "tag", tagId: "hero" },
    { kind: "page", pageId: "page-2" },
  ];
  const fixture = await createSelectorProjectionFixture(selectors);
  const missingFold = await staticAuthorityPolicy.beginSelectorCoverageFold({
    scopeKey: fixture.scopeKey,
    plan: {
      operationId: fixture.operationId,
      selectorSetId: fixture.manifest.selectorSetId,
      manifest: fixture.manifestRef,
      expectedCount: fixture.manifest.count,
      expectedManifestDigest: fixture.manifest.canonicalDigest,
      expectedProgress: 0,
      expectedFence: fixture.projection.progress.fence,
    },
    intent: fixture.projection.effectiveIntent,
    manifestRef: fixture.manifestRef,
    manifest: fixture.manifest,
  });

  if (!missingFold) throw new Error("missing-range fold did not start");
  const missing = staticAuthorityPolicy.completeSelectorCoverageFold({
    fold: missingFold,
    currentProgress: fixture.projection.progress,
    finalScopeFence: fixture.projection.progress.fence,
  });
  const start = await staticAuthorityPolicy.beginSelectorCoverageFold({
    scopeKey: fixture.scopeKey,
    plan: {
      operationId: fixture.operationId,
      selectorSetId: fixture.manifest.selectorSetId,
      manifest: fixture.manifestRef,
      expectedCount: fixture.manifest.count,
      expectedManifestDigest: fixture.manifest.canonicalDigest,
      expectedProgress: 2,
      expectedFence: fixture.projection.progress.fence + 3,
    },
    intent: fixture.projection.effectiveIntent,
    manifestRef: fixture.manifestRef,
    manifest: fixture.manifest,
  });

  if (!start) throw new Error("selector fold did not start");
  expect(missing).toStrictEqual({
    kind: "incomplete",
    nextSequence: 1,
    coveredCount: 0,
  });

  const first = await materializeAppliedRange(
    fixture,
    fixture.projection.progress,
    [fixture.entries[0]!],
    fixture.projection.progress.fence,
    "cursor-after-first",
  );
  const foreignReceipt = await staticAuthorityPolicy.foldSelectorCoverageRange(start, {
    ...first.evidence,
    marker: {
      ...first.evidence.marker,
      positiveReceipt: {
        ...first.evidence.marker.positiveReceipt,
        operationId: "foreign-operation",
      },
    },
  });

  expect(foreignReceipt).toStrictEqual({ kind: "mismatch" });
  const advanced = await staticAuthorityPolicy.foldSelectorCoverageRange(start, first.evidence);

  expect(advanced.kind).toBe("advanced");
  if (advanced.kind !== "advanced") throw new Error("first range did not advance");

  const materializedRow = first.built.transactionInput.rangeContent.rows[0];

  if (!materializedRow) throw new Error("materialized row is missing");
  expect(materializedRow.selectorDigest).toBe(
    await staticAuthorityPayloadCodec.digestValue(fixture.entries[0]!.content),
  );
  expect(materializedRow.selectorDigest).not.toBe(fixture.entries[0]!.ref.digest);
  expect(first.built.plan.expectedCoverageDigest).toBe(fixture.projection.progress.coverageDigest);
  expect(first.built.plan.nextCoverageDigest).not.toBe(first.built.plan.expectedCoverageDigest);
  expect(
    staticAuthorityPayloadCodec.isAppliedSelectorRangeAssociationRow(first.evidence.association),
  ).toBe(true);
  expect(staticAuthorityPayloadCodec.isCommitAttemptRow(first.evidence.marker)).toBe(true);
  expect(
    staticAuthorityPayloadCodec.isAppliedSelectorRangeAssociationRow({
      ...first.evidence.association,
      unrelated: true,
    }),
  ).toBe(false);
  expect(
    staticAuthorityPayloadCodec.isSelectorMaterializationAuthorityQuery({
      kind: "applied-selector-ranges",
      scopeKey: fixture.scopeKey,
      operationId: fixture.operationId,
      selectorSetId: fixture.manifest.selectorSetId,
    }),
  ).toBe(true);
  expect(
    staticAuthorityPayloadCodec.isSelectorMaterializationAuthorityQuery({
      kind: "applied-selector-ranges",
      scopeKey: fixture.scopeKey,
      operationId: fixture.operationId,
      selectorSetId: fixture.manifest.selectorSetId,
      cursor: "duplicate-cursor-source",
    }),
  ).toBe(false);

  const eligibility = await staticAuthorityPolicy.evaluatePublicationEligibility({
    generationStart: {
      scopeKey: fixture.scopeKey,
      publicationRevision: "activation-A",
      generationId: "generation-before-cutoff",
      generationOrdinal: 1,
      passId: "pass-1",
      attemptId: "attempt-1",
      variantId: "variant-1",
      variantVersion: 1,
      scopeFenceAtStart: fixture.projection.effectiveIntent.cutoffFence - 1,
      ageStalePolicy: { mode: "disabled" as const },
      oldOutputFreshness: { mode: "revoke" as const },
      pageId: "page-1",
      routeId: "route-1",
      routeNodeId: "node-1",
      routeAncestorIds: [],
      routeTreeIdentity: "tree-1",
      buildIdentity: "build-1",
      startedAt: policyInstant(fixture.acceptedAt.epochMs - 1, "generation-start"),
    },
    finalizedTags: { variantId: "variant-1", pageId: "page-1", tags: ["hero"] },
    configuredStaleAt: null,
    matchingIntents: [
      {
        intent: fixture.projection.effectiveIntent,
        entries: [{ row: materializedRow, selector: fixture.entries[0]!.content }],
      },
    ],
    previouslyEstablishedDeadline: null,
    now: fixture.acceptedAt,
  });

  expect(eligibility).toStrictEqual({ kind: "cutoff" });
  const duplicate = await staticAuthorityPolicy.foldSelectorCoverageRange(
    advanced.fold,
    first.evidence,
  );

  expect(duplicate).toStrictEqual({ kind: "mismatch" });
  const unresolved = await staticAuthorityPolicy.foldSelectorCoverageRange(start, {
    ...first.evidence,
    marker: {
      ...first.evidence.marker,
      status: "prepared" as const,
      positiveReceipt: null,
    },
  });

  expect(unresolved).toStrictEqual({ kind: "mismatch" });

  const overlap = await staticAuthorityPolicy.foldSelectorCoverageRange(advanced.fold, {
    ...first.evidence,
    association: { ...first.evidence.association, throughSequenceExclusive: 3 },
  });

  expect(overlap).toStrictEqual({ kind: "mismatch" });
  const foreign = await staticAuthorityPolicy.foldSelectorCoverageRange(advanced.fold, {
    ...first.evidence,
    association: { ...first.evidence.association, scopeKey: "app/site/other" },
  });

  expect(foreign).toStrictEqual({ kind: "mismatch" });

  const secondFirst = await staticAuthorityPolicy.foldSelectorCoverageRange(start, {
    ...first.evidence,
    association: { ...first.evidence.association, fromSequence: 2, throughSequenceExclusive: 3 },
  });

  expect(secondFirst).toStrictEqual({ kind: "mismatch" });

  const second = await materializeAppliedRange(
    fixture,
    first.progress,
    [fixture.entries[1]!],
    first.progress.fence + 1,
    null,
  );
  const finalFold = await staticAuthorityPolicy.foldSelectorCoverageRange(
    advanced.fold,
    second.evidence,
  );

  expect(finalFold.kind).toBe("advanced");
  if (finalFold.kind !== "advanced") throw new Error("second range did not advance");
  expect(
    staticAuthorityPolicy.completeSelectorCoverageFold({
      fold: finalFold.fold,
      currentProgress: second.progress,
      finalScopeFence: fixture.projection.progress.fence + 3,
    }).kind,
  ).toBe("complete");
});

function candidateForScopeFence(
  candidateId: string,
  scopeKey: string,
  fence: number,
  anchor:
    | import("../../packages/hesperia/src/runtime/static-authority-types.ts").RegenerationRequestAnchorRef
    | null,
) {
  const keyBytes = closedRef("idempotency-key", "keys/" + candidateId);

  return {
    candidateCreateAttemptSequence: 1,
    initialization: closedRef("candidate-initialization", "candidate/" + candidateId + "/init"),
    expiry: null,
    candidateId,
    candidateSequence: 1,
    key: { scopeKey, revision: "activation-A", keyDigest: keyBytes.digest, keyBytes },
    operationId: "operation-" + candidateId,
    initialAttemptId: "initial-" + candidateId,
    candidateCreateTransitionId: "create-transition-" + candidateId,
    candidateCreateCommitAttemptId: "create-commit-" + candidateId,
    admissionAttemptSequence: 1,
    admissionTransitionId: "admission-transition-" + candidateId,
    admissionCommitAttemptId: "admission-commit-" + candidateId,
    regenerationRequestAnchor: anchor,
    canonicalIntent: closedRef("canonical-intent", "intent/" + candidateId),
    selectorManifest: closedRef("selector-manifest", "manifest/" + candidateId),
    envelope: closedRef("admission-candidate", "candidate/" + candidateId + "/envelope"),
    initialAlarmWake: null,
    wakeRetired: true,
    queueSendSequence: 0,
    currentQueueStepId: null,
    admissionPlan: null,
    state: "prepared" as const,
    handoffEvidence: null,
    rowVersion: 1,
    fence,
    lastMutation: {
      mutationKind: "create-candidate" as const,
      mutationSequence: 0,
      priorCandidateVersion: null,
      candidateRowVersion: 1,
      transitionId: "create-transition-" + candidateId,
      commitAttemptId: "create-commit-" + candidateId,
    },
  } satisfies import("../../packages/hesperia/src/runtime/static-authority-types.ts").AdmissionCandidateRow;
}

function makeCandidateArmPlan(
  candidate: ReturnType<typeof candidateForScopeFence>,
  currentScopeFence: number,
  anchor:
    | import("../../packages/hesperia/src/runtime/static-authority-types.ts").RegenerationRequestAnchor
    | null,
) {
  const mutationIdentity = staticAuthorityPolicy.deriveCandidateMutationIdentity({
    scopeKey: candidate.key.scopeKey,
    publicationRevision: candidate.key.revision,
    candidateId: candidate.candidateId,
    expectedCandidateVersion: candidate.rowVersion,
    mutationSequence: candidate.lastMutation.mutationSequence + 1,
  });
  const requestBudget =
    candidate.regenerationRequestAnchor === null
      ? { kind: "invalidation" as const, requestAnchor: null, fixedDeadline: null }
      : {
          kind: "regeneration" as const,
          requestAnchor: candidate.regenerationRequestAnchor,
          fixedDeadline: anchor!.fixedDeadline,
        };
  const candidateCondition = {
    initialization: candidate.initialization,
    expectedInitializationClosureVersion: null,
    candidateId: candidate.candidateId,
    candidateSequence: candidate.candidateSequence,
    candidateEnvelope: candidate.envelope,
    expectedCandidateVersion: candidate.rowVersion,
    expectedLastMutation: candidate.lastMutation,
    carrierSequence: candidate.queueSendSequence + 1,
    requestBudget,
  };

  return staticAuthorityPolicy.makeAdvanceAdmissionCandidatePlan({
    candidate,
    mutationIdentity,
    mutation: {
      phase: "arm",
      provider: "aws",
      nextSequence: candidate.queueSendSequence + 1,
      stepId: "queue-step-" + candidate.candidateId,
      envelope: closedRef("queue-delivery-envelope", "queue/" + candidate.candidateId),
      exactRequest: closedRef("provider-request", "request/" + candidate.candidateId),
      preparation: {
        transitionId: "prepare-transition-" + candidate.candidateId,
        commitAttemptId: "prepare-commit-" + candidate.candidateId,
        plan: closedRef("authority-commit-plan", "prepare/" + candidate.candidateId),
        exactPlanDigest: "sha256:" + "8".repeat(64),
        preparationRowVersion: 1,
        candidateCondition,
      },
      supersedesPreparation: null,
    },
    anchor: anchor === null ? null : { ref: candidate.regenerationRequestAnchor!, content: anchor },
    currentScopeFence,
  });
}

test("candidate transition plans round-trip while rejecting extra fields", async () => {
  const scopeKey = "app/site/main";
  const candidate = candidateForScopeFence("codec", scopeKey, 5, null);
  const plan = makeCandidateArmPlan(candidate, 5, null);

  if (!plan) throw new Error("Expected Core to build the candidate arm plan");

  const sealed = await staticAuthorityPolicy.sealAuthorityTransitionCommitPlan({
    scopeKey,
    plan,
    exclusionReason: "conditional-resolution",
    doAlarmEffect: null,
  });

  await expect(
    decodePayload("authority-commit-plan", sealed.ref, sealed.bytes),
  ).resolves.toStrictEqual(sealed.content);
  await expect(
    encodePayload("authority-commit-plan", {
      ...sealed.content,
      plan: { ...plan, unexpected: true },
    } as never),
  ).rejects.toThrow("Payload content does not match its closed kind");
});

test("independent candidate progress uses a fresh scope fence and keeps the request deadline", async () => {
  const scopeKey = "app/site/main";
  const candidateB = candidateForScopeFence("B", scopeKey, 5, null);
  const anchorContent = {
    operationId: "operation-A",
    acceptedRequestAt: policyInstant(day + 40 * minute, "request-A"),
    resolvedBudget: { source: "project" as const, durationMs: 5 * minute },
    publicationRetryBudget: { source: "project" as const, additionalAttempts: 3 },
    fixedDeadline: policyInstant(day + 45 * minute, "request-A"),
  };
  const anchorBytes = await encodePayload("regeneration-request-anchor", anchorContent);
  const anchorRef = {
    kind: "regeneration-request-anchor" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      scopeKey,
      "regeneration-request-anchor",
      anchorBytes.digest,
    ),
    digest: anchorBytes.digest,
    byteLength: anchorBytes.bytes.byteLength,
  };
  const candidateA = candidateForScopeFence("A", scopeKey, 5, anchorRef);
  const invalidationBudget = {
    kind: "invalidation" as const,
    requestAnchor: null,
    fixedDeadline: null,
  };
  const regenerationDeadline = anchorContent.fixedDeadline;
  const regenerationBudget = {
    kind: "regeneration" as const,
    requestAnchor: candidateA.regenerationRequestAnchor!,
    fixedDeadline: regenerationDeadline,
  };
  const bDraft = staticAuthorityPolicy.deriveCandidateCarrierStepDraft(
    scopeKey,
    candidateB,
    "initial",
    1,
    invalidationBudget,
    5,
  );
  const oldAPlan = staticAuthorityPolicy.deriveCandidateCarrierStepDraft(
    scopeKey,
    candidateA,
    "initial",
    1,
    regenerationBudget,
    5,
  );
  const aAfterB = staticAuthorityPolicy.deriveCandidateCarrierStepDraft(
    scopeKey,
    candidateA,
    "initial",
    1,
    regenerationBudget,
    6,
  );

  expect(bDraft.expectedFence).toBe(5);
  expect(oldAPlan.expectedFence).toBe(5);
  expect(aAfterB.expectedFence).toBe(6);
  expect(aAfterB.candidate.expectedCandidateVersion).toBe(candidateA.rowVersion);
  expect(candidateA.fence).toBe(5);
  expect(oldAPlan.stepId).toBe(aAfterB.stepId);
  expect(oldAPlan.requestBudget).toStrictEqual(regenerationBudget);
  expect(aAfterB.requestBudget).toStrictEqual(regenerationBudget);
  const bPlan = makeCandidateArmPlan(candidateB, 5, null);
  const aPlanAfterB = makeCandidateArmPlan(candidateA, 6, anchorContent);

  expect(bPlan?.expectedFence).toBe(5);
  expect(aPlanAfterB?.expectedFence).toBe(6);
  expect(aPlanAfterB?.expectedCandidateVersion).toBe(candidateA.rowVersion);
  expect(aPlanAfterB?.fixedDeadline).toStrictEqual(regenerationDeadline);
  expect(candidateA.fence).toBe(5);
  expect(() =>
    staticAuthorityPolicy.deriveCandidateCarrierStepDraft(
      scopeKey,
      candidateA,
      "initial",
      1,
      regenerationBudget,
      4,
    ),
  ).toThrow("Candidate carrier draft is not the next exact step");
});

test("Vercel workflow plans and native outcomes use closed sealed provider payloads", async () => {
  const envelope = {
    kind: "queue-delivery-envelope" as const,
    objectKey: "vercel/envelope/one",
    digest: "sha256:" + "a".repeat(64),
    byteLength: 1,
  };
  const workflowStart = {
    kind: "workflow-start" as const,
    stepId: "step-vercel-1",
    envelope,
    deploymentId: "deployment-1",
    workflowDefinitionId: "definition-1",
    carrierSequence: 1,
    regenerationRequestAnchor: null,
    fixedDeadline: null,
  };
  const encodedRequest = await encodePayload("provider-request", workflowStart);
  const requestRef = {
    kind: "provider-request" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      "app/site/main",
      "provider-request",
      encodedRequest.digest,
    ),
    digest: encodedRequest.digest,
    byteLength: encodedRequest.bytes.byteLength,
  };

  await expect(
    decodePayload("provider-request", requestRef, encodedRequest.bytes),
  ).resolves.toStrictEqual(workflowStart);
  await expect(
    // @ts-expect-error The closed provider-request contract excludes runtime callback functions.
    encodePayload("provider-request", { ...workflowStart, callback: () => undefined }),
  ).rejects.toThrow();

  const workflowReceipt = {
    kind: "workflow-successor-confirmed" as const,
    workflow: {
      deploymentId: "deployment-1",
      workflowDefinitionId: "definition-1",
      workflowRunId: "run-1",
      workflowStepId: "step-1",
      envelope: {
        kind: "queue-delivery-envelope" as const,
        objectKey: "vercel/envelope/successor",
        digest: "sha256:" + "b".repeat(64),
        byteLength: 1,
      },
      envelopeId: "envelope-1",
      queueStepId: "step-vercel-1",
      operationId: "operation-1",
      attemptId: "attempt-1",
      candidateId: null,
      candidateSequence: null,
      carrierSequence: 2,
      regenerationRequestAnchor: null,
      fixedDeadline: null,
      profileVersion: 1,
      nativeMessageId: "native-message-1",
      nativeMessageOutcome: { kind: "returned" as const, messageId: "native-message-1" },
    },
  };
  const encodedReceipt = await encodePayload("provider-receipt", workflowReceipt);
  const receiptRef = {
    kind: "provider-receipt" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      "app/site/main",
      "provider-receipt",
      encodedReceipt.digest,
    ),
    digest: encodedReceipt.digest,
    byteLength: encodedReceipt.bytes.byteLength,
  };

  await expect(
    decodePayload("provider-receipt", receiptRef, encodedReceipt.bytes),
  ).resolves.toStrictEqual(workflowReceipt);
  await expect(
    encodePayload("provider-receipt", {
      ...workflowReceipt,
      workflow: {
        ...workflowReceipt.workflow,
        nativeMessageId: null,
        nativeMessageOutcome: { kind: "duplicate-original-id-unavailable" as const },
      },
    }),
  ).rejects.toThrow();
});

test("Vercel start receipts leave the native message outcome unobserved", async () => {
  const workflow = {
    deploymentId: "deployment-1",
    workflowDefinitionId: "definition-1",
    workflowRunId: "run-2",
    envelope: {
      kind: "queue-delivery-envelope" as const,
      objectKey: "vercel/envelope/start",
      digest: "sha256:" + "c".repeat(64),
      byteLength: 1,
    },
    envelopeId: "envelope-2",
    queueStepId: "step-vercel-2",
    operationId: "operation-2",
    attemptId: "attempt-2",
    candidateId: null,
    candidateSequence: null,
    carrierSequence: 1,
    regenerationRequestAnchor: null,
    fixedDeadline: null,
    profileVersion: 1,
    nativeMessageId: null,
    nativeMessageOutcome: { kind: "unobserved" as const },
  };
  const startReceipt = { kind: "workflow-start-confirmed" as const, workflow };
  const encoded = await encodePayload("provider-receipt", startReceipt);
  const ref = {
    kind: "provider-receipt" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      "app/site/main",
      "provider-receipt",
      encoded.digest,
    ),
    digest: encoded.digest,
    byteLength: encoded.bytes.byteLength,
  };

  await expect(decodePayload("provider-receipt", ref, encoded.bytes)).resolves.toStrictEqual(
    startReceipt,
  );
  const invalidStartReceipt = {
    ...startReceipt,
    workflow: { ...workflow, nativeMessageOutcome: { kind: "native-null-message-id" as const } },
  };

  await expect(
    // @ts-expect-error The closed start-receipt contract excludes this provider outcome variant.
    encodePayload("provider-receipt", invalidStartReceipt),
  ).rejects.toThrow();
});

async function createNoPurgeSettlementFixture() {
  const scopeKey = "app/site/main";
  const operationId = "operation-no-purge";
  const attemptId = "initial-no-purge";
  const selectorManifest = closedRef("selector-manifest", "manifest/no-purge");
  const canonicalIntent: CanonicalIntent = {
    applicationId: "app",
    publicationId: "site",
    partitionId: "main",
    publicationRevision: "activation-A",
    idempotencyKey: closedRef("idempotency-key", "key/no-purge"),
    selectorManifest,
    freshness: { mode: "revoke" },
    requiredPurge: "not-required",
    operationKind: "invalidate",
    regenerationTarget: null,
    invalidationBudgets: {
      initialDeadlineMs: 30_000,
      recoveryAttemptMs: 30_000,
      recoveryAdmissionRetentionMs: 86_400_000,
      latestLookupGraceMs: 3_600_000,
    },
    generationBudget: null,
    publicationRetryBudget: null,
  };
  const encodedIntent = await encodePayload("canonical-intent", canonicalIntent);
  const canonicalIntentRef = {
    kind: "canonical-intent" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      scopeKey,
      "canonical-intent",
      encodedIntent.digest,
    ),
    digest: encodedIntent.digest,
    byteLength: encodedIntent.bytes.byteLength,
  };
  const acceptedAt = policyInstant(day + 10 * minute, "initial-accepted");
  const fixedDeadline = policyInstant(acceptedAt.epochMs + 30_000, "initial-accepted");
  const clock = { operationId, attemptId, acceptedAt, fixedDeadline, durableRowVersion: 1 };
  const operation: OperationRow = {
    scopeKey,
    operationId,
    key: {
      scopeKey,
      revision: "activation-A",
      keyDigest: "key-digest",
      keyBytes: canonicalIntent.idempotencyKey,
    },
    regenerationRequestAnchor: null,
    canonicalIntent: canonicalIntentRef,
    selectorManifest,
    operationKind: "invalidate",
    freshness: canonicalIntent.freshness,
    requiredPurge: "not-required",
    invalidationPurgePlan: null,
    acceptedClockBinding: clock,
    phase: "initial-working",
    initialAttemptId: attemptId,
    activeRecoveryAttempt: null,
    nextRecoverySequence: 1,
    initialSettlement: null,
    latestOutcome: null,
    rowVersion: 4,
  };
  const attempt: AttemptRow = {
    operationId,
    attemptId,
    kind: "initial",
    clock,
    phase: "initial-working",
    ownerEpoch: 1,
    progressVersion: 1,
    rowVersion: 5,
  };
  const activationPlan = {
    kind: "activate-selector" as const,
    transitionId: "activate-no-purge",
    operationId,
    selectorSet: selectorManifest,
    verification: {
      verificationId: "verification-no-purge",
      operationId,
      selectorSetId: "selector-set-no-purge",
      manifestDigest: selectorManifest.digest,
      expectedCount: 0,
      observedCount: 0,
      nextSequence: 1,
      coverageDigest: "sha256:" + "a".repeat(64),
      indexDigest: "sha256:" + "a".repeat(64),
      progressVersion: 1,
      fence: 4,
      rowVersion: 3,
    },
    expectedProgress: 1,
    expectedFence: 4,
    commitAttemptId: "activate-no-purge-commit",
  };
  const sealedActivation = await staticAuthorityPolicy.sealAuthorityTransitionCommitPlan({
    scopeKey,
    plan: activationPlan,
    exclusionReason: "conditional-resolution",
    doAlarmEffect: null,
  });
  const activationReceipt = {
    transitionId: sealedActivation.content.transitionId,
    commitAttemptId: sealedActivation.content.commitAttemptId,
    plan: sealedActivation.ref,
    exactPlanDigest: sealedActivation.ref.digest,
    status: "applied" as const,
    resultingFence: 5,
    rowVersion: 6,
    operationId,
    candidateMutation: null,
  };

  return {
    scopeKey,
    operationId,
    attemptId,
    fixedDeadline,
    operation,
    attempt,
    canonicalIntent,
    canonicalIntentRef,
    selectorManifest,
    activationPlan: sealedActivation.content,
    activationReceipt,
  };
}

test("no-purge invalidation settlement derives an empty effect inventory from the sealed intent and exact activation receipt", async () => {
  const fixture = await createNoPurgeSettlementFixture();

  await expect(
    staticAuthorityPolicy.buildFrozenOutcomeSet(fixture.scopeKey, {
      operationId: fixture.operationId,
      attemptId: fixture.attemptId,
      attemptKind: "initial",
      settledAt: policyInstant(fixture.fixedDeadline.epochMs - 1, "untrusted-empty"),
      expectedStepIds: [],
      steps: [],
    }),
  ).resolves.toStrictEqual({ kind: "mismatch" });
  const settledAt = policyInstant(fixture.fixedDeadline.epochMs - 1, "settled-before-deadline");
  const result = await staticAuthorityPolicy.buildNoPurgeInvalidationSettlement({
    ...fixture,
    settledAt,
  });

  expect(result.kind).toBe("ready");
  if (result.kind !== "ready") return;
  expect(result.outcomes.outcome.exactSteps).toStrictEqual([]);
  expect(result.plan.kind).toBe("settle-initial");
  if (result.plan.kind !== "settle-initial") return;
  expect(result.plan.expectedOperationVersion).toBe(4);
  expect(result.plan.expectedAttemptVersion).toBe(5);
  expect(result.plan.projection.operation.nextInitialSettlement).toStrictEqual(result.outcomesRef);
  expect(result.plan.projection.operation.nextLatestOutcome.result).toStrictEqual(
    result.outcomesRef,
  );
  expect(result.plan.projection.operation.nextRecoverySequence).toBe(1);
  expect(result.plan.selectorActivationReceipt).toStrictEqual(fixture.activationReceipt);
  expect(result.plan.projection.attempt.nextRowVersion).toBe(6);
  const sealed = await staticAuthorityPolicy.sealAuthorityTransitionCommitPlan({
    scopeKey: fixture.scopeKey,
    plan: result.plan,
    exclusionReason: "conditional-resolution",
    doAlarmEffect: null,
  });

  await expect(
    decodePayload("authority-commit-plan", sealed.ref, sealed.bytes),
  ).resolves.toStrictEqual(sealed.content);
  const wrongReceipt = {
    ...fixture.activationReceipt,
    exactPlanDigest: "sha256:" + "f".repeat(64),
  };

  await expect(
    staticAuthorityPolicy.buildNoPurgeInvalidationSettlement({
      ...fixture,
      activationReceipt: wrongReceipt,
      settledAt,
    }),
  ).resolves.toStrictEqual({ kind: "mismatch" });
});

test("initial invalidation settlement at its fixed deadline uses the timeout projection and keeps revocation sticky", async () => {
  const fixture = await createNoPurgeSettlementFixture();
  const operation: OperationRow = { ...fixture.operation, phase: "revoked" };
  const attempt: AttemptRow = { ...fixture.attempt, phase: "revoked" };
  const result = await staticAuthorityPolicy.buildNoPurgeInvalidationSettlement({
    ...fixture,
    operation,
    attempt,
    settledAt: fixture.fixedDeadline,
  });

  expect(result.kind).toBe("ready");
  if (result.kind !== "ready") return;

  if (result.plan.kind !== "timeout-attempt")
    throw new Error("The deadline settlement did not produce a timeout plan");

  expect(result.plan.kind).toBe("timeout-attempt");
  expect(result.plan.projection.operation.nextPhase).toBe("revoked");
  expect(result.plan.selectorActivationReceipt).toStrictEqual(fixture.activationReceipt);
  expect(result.plan.projection.operation.nextInitialSettlement).toStrictEqual(result.outcomesRef);
  expect(result.plan.projection.attempt.nextPhase).toBe("revoked");
});

test("recovery identity follows the durable counter across row-version changes and refuses exhaustion", () => {
  const operation = {
    scopeKey: "app/site/main",
    operationId: "operation-recovery-sequence",
    activeRecoveryAttempt: null,
    initialSettlement: closedRef("frozen-outcomes", "outcomes/initial"),
    phase: "initial-settled",
    rowVersion: 4,
    nextRecoverySequence: 9,
  };
  const first = staticAuthorityPolicy.deriveRecoveryAttemptIdentity(
    operation.scopeKey,
    operation as never,
  );
  const afterUnrelatedWrite = staticAuthorityPolicy.deriveRecoveryAttemptIdentity(
    operation.scopeKey,
    { ...operation, rowVersion: 10 } as never,
  );
  const next = staticAuthorityPolicy.deriveRecoveryAttemptIdentity(operation.scopeKey, {
    ...operation,
    nextRecoverySequence: 10,
  } as never);
  const exhausted = staticAuthorityPolicy.deriveRecoveryAttemptIdentity(operation.scopeKey, {
    ...operation,
    nextRecoverySequence: Number.MAX_SAFE_INTEGER,
  } as never);

  expect(first?.sequence).toBe(9);
  expect(afterUnrelatedWrite).toStrictEqual(first);
  expect(next?.attemptId).not.toBe(first?.attemptId);
  expect(exhausted).toBeNull();
  expect(
    staticAuthorityPolicy.deriveRecoveryAttemptIdentity(operation.scopeKey, {
      ...operation,
      activeRecoveryAttempt: "recovery-9",
    } as never),
  ).toBeNull();
});

async function createWakeScheduleMembership(
  scopeKey: string,
  operationId: string,
  attemptId: string,
  sequence: number,
  dueAt: number,
  rowVersion: number,
) {
  const acceptedAt = policyInstant(day, "wake-schedule-clock");
  const fixedDeadline = policyInstant(day + 86_400_000, "wake-schedule-clock");
  const content = {
    envelopeId: "wake-envelope-" + String(sequence),
    operationId,
    attemptId,
    attemptKind: "initial" as const,
    acceptedClockBinding: {
      operationId,
      attemptId,
      acceptedAt,
      fixedDeadline,
      durableRowVersion: 1,
    },
    dueAt,
    continuationSequence: sequence,
    candidate: null,
    work: null,
  };
  const encoded = await encodePayload("wake-envelope", content);
  const ref = {
    kind: "wake-envelope" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      scopeKey,
      "wake-envelope",
      encoded.digest,
    ),
    digest: encoded.digest,
    byteLength: encoded.bytes.byteLength,
  };
  const membership = { envelope: ref, dueAt, operationId, attemptId, sequence, rowVersion };

  return { membership, payload: { kind: "wake" as const, ref, content } };
}

test("wake schedule catch rearm retains unresolved due and future memberships and seals one alarm refresh plan", async () => {
  const scopeKey = "app/site/main";
  const operationId = "operation-alarm";
  const attemptId = "attempt-alarm";
  const dueAt = day + minute;
  const futureAt = day + 2 * minute;
  const due = await createWakeScheduleMembership(scopeKey, operationId, attemptId, 1, dueAt, 1);
  const future = await createWakeScheduleMembership(
    scopeKey,
    operationId,
    attemptId,
    2,
    futureAt,
    1,
  );
  const schedule = { scopeKey, earliestDueAt: dueAt, scheduleVersion: 3, rowVersion: 7 };
  const result = await staticAuthorityPolicy.buildWakeScheduleDecisionPlan({
    scopeKey,
    expectedFence: 5,
    scheduleBefore: { row: schedule, fence: 5, consistency: "single-region-strong" },
    pages: [
      {
        query: {
          kind: "wake-memberships",
          scopeKey,
          dueBefore: Number.MAX_SAFE_INTEGER,
          cursor: null,
        },
        page: {
          requestCursor: null,
          rows: [due.membership, future.membership],
          nextCursor: null,
          scheduleVersion: 3,
          fence: 5,
          consistency: "single-region-strong",
        },
        envelopePayloads: [due.payload, future.payload],
      },
    ],
    scheduleAfter: { row: schedule, fence: 5, consistency: "single-region-strong" },
    resolutions: [],
  });

  expect(result.kind).toBe("ready");
  if (result.kind !== "ready" || result.plan === null) return;
  expect(result.effect).toStrictEqual({
    expectedScheduleVersion: 3,
    add: [],
    remove: [],
    nextAlarmAt: dueAt,
  });
  expect(result.plan.kind).toBe("refresh-wake-schedule");
  const sealed = await staticAuthorityPolicy.sealAuthorityTransitionCommitPlan({
    scopeKey,
    plan: result.plan,
    exclusionReason: "conditional-resolution",
    doAlarmEffect: result.effect,
  });

  await expect(
    decodePayload("authority-commit-plan", sealed.ref, sealed.bytes),
  ).resolves.toStrictEqual(sealed.content);
});

test("wake schedule removes only a membership with an exact positive terminal receipt and rearms the retained minimum", async () => {
  const scopeKey = "app/site/main";
  const operationId = "operation-alarm-terminal";
  const attemptId = "attempt-alarm-terminal";
  const dueAt = day + minute;
  const futureAt = day + 3 * minute;
  const due = await createWakeScheduleMembership(scopeKey, operationId, attemptId, 1, dueAt, 1);
  const future = await createWakeScheduleMembership(
    scopeKey,
    operationId,
    attemptId,
    2,
    futureAt,
    1,
  );
  const terminal = await staticAuthorityPolicy.sealAuthorityTransitionCommitPlan({
    scopeKey,
    plan: {
      kind: "revoke-operation",
      transitionId: "revoke-alarm-op",
      operationId,
      attemptId,
      reason: "policy",
      expectedOperationVersion: 4,
      commitAttemptId: "revoke-alarm-commit",
    },
    exclusionReason: "conditional-resolution",
    doAlarmEffect: null,
  });
  const receipt = {
    transitionId: terminal.content.transitionId,
    commitAttemptId: terminal.content.commitAttemptId,
    plan: terminal.ref,
    exactPlanDigest: terminal.ref.digest,
    status: "applied" as const,
    resultingFence: 5,
    rowVersion: 8,
    operationId,
    candidateMutation: null,
  };
  const schedule = { scopeKey, earliestDueAt: dueAt, scheduleVersion: 4, rowVersion: 9 };
  const result = await staticAuthorityPolicy.buildWakeScheduleDecisionPlan({
    scopeKey,
    expectedFence: 5,
    scheduleBefore: { row: schedule, fence: 5, consistency: "single-region-strong" },
    pages: [
      {
        query: {
          kind: "wake-memberships",
          scopeKey,
          dueBefore: Number.MAX_SAFE_INTEGER,
          cursor: null,
        },
        page: {
          requestCursor: null,
          rows: [due.membership, future.membership],
          nextCursor: null,
          scheduleVersion: 4,
          fence: 5,
          consistency: "single-region-strong",
        },
        envelopePayloads: [due.payload, future.payload],
      },
    ],
    scheduleAfter: { row: schedule, fence: 5, consistency: "single-region-strong" },
    resolutions: [
      { kind: "terminal", membership: due.membership, plan: terminal.content, receipt },
    ],
  });

  expect(result.kind).toBe("ready");
  if (result.kind !== "ready") return;
  expect(result.plan).not.toBeNull();
  if (result.plan === null) throw new Error("The terminal wake refresh has no plan");
  expect(result.effect).toStrictEqual({
    expectedScheduleVersion: 4,
    add: [],
    remove: [due.payload.content.envelopeId],
    nextAlarmAt: futureAt,
  });
  expect(result.plan.kind).toBe("refresh-wake-schedule");
  expect(result.plan.effect).toStrictEqual(result.effect);
  expect(result.plan.resolutions).toStrictEqual([
    { kind: "terminal", membership: due.membership, plan: terminal.content, receipt },
  ]);
});

async function createInvalidationPurgeFixture(
  options: { readonly provider?: "aws" | "vercel"; readonly tags?: readonly string[] } = {},
) {
  const provider = options.provider ?? "aws";
  const configuration = {
    schemaVersion: 1 as const,
    applicationId: "app",
    publicationId: "site",
    partitionId: "main",
    publicationRevision: "revision-A",
    resources:
      provider === "aws"
        ? {
            provider: "aws" as const,
            authorityRegion: "us-east-1",
            dynamodbTableName: "authority",
            sqsQueueUrl: "https://queue",
            artifactBucketName: "artifacts",
            cloudFrontDistributionId: "distribution",
            lambdaAtEdgeFunctionVersionArn: "arn:edge",
            regionalWorkerFunctionArn: "arn:worker",
          }
        : {
            provider: "vercel" as const,
            projectId: "project-purge",
            environment: "production" as const,
            deploymentId: "deployment-purge",
            authorityDatabaseId: "database-purge",
            authorityDatabaseHost: "db-purge.example",
            blobStoreId: "blob-purge",
            workflowNamespace: "hesperia-purge",
            workflowDefinitionId: "workflow-purge",
            workflowRegion: "iad1" as const,
            workflowVersion: "4.8.8" as const,
            worldVersion: "4.7.4" as const,
            queueVersion: "0.3.1" as const,
          },
  };
  const scopeKey = staticAuthorityPolicy.deriveConfiguredScopeKey(configuration);
  const operationId = "operation-purge";
  const attemptId = "attempt-purge";
  const idempotencyKey = closedRef("idempotency-key", "keys/purge");
  const selectorManifest = closedRef("selector-manifest", "manifest/purge");
  const canonicalIntent: CanonicalIntent = {
    applicationId: "app",
    publicationId: "site",
    partitionId: "main",
    publicationRevision: "revision-A",
    idempotencyKey,
    selectorManifest,
    freshness: { mode: "revoke" },
    requiredPurge: "required",
    operationKind: "invalidate",
    regenerationTarget: null,
    invalidationBudgets: {
      initialDeadlineMs: 60_000,
      recoveryAttemptMs: 60_000,
      recoveryAdmissionRetentionMs: 86_400_000,
      latestLookupGraceMs: 3_600_000,
    },
    generationBudget: null,
    publicationRetryBudget: null,
  };
  const encodedIntent = await encodePayload("canonical-intent", canonicalIntent);
  const canonicalIntentRef = {
    kind: "canonical-intent" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      scopeKey,
      "canonical-intent",
      encodedIntent.digest,
    ),
    digest: encodedIntent.digest,
    byteLength: encodedIntent.bytes.byteLength,
  };
  const acceptedAt = policyInstant(day, "purge-accepted");
  const fixedDeadline = policyInstant(day + 60_000, "purge-accepted");
  const clockRef = { operationId, attemptId, acceptedAt, fixedDeadline, durableRowVersion: 1 };
  const acceptedClock = {
    operationId,
    attemptId,
    acceptedAt,
    fixedDeadline,
    initialRetentionEndsAt: policyInstant(day + 86_400_000, "purge-accepted"),
    recoveryAdmissionEndsAt: policyInstant(day + 86_400_000, "purge-accepted"),
    latestLookupGraceMs: 3_600_000,
    resolvedBudgetMs: 60_000,
    invalidationBudgets: canonicalIntent.invalidationBudgets,
    source: "initial-admission" as const,
  };
  const association = closedRef("producer-association", "association/purge");
  const rawTagContent =
    provider === "vercel"
      ? { variantId: "variant-A", pageId: "page-A", tags: [...(options.tags ?? [])] }
      : null;
  const rawTagPayload =
    rawTagContent === null ? null : await encodePayload("raw-finalized-tags", rawTagContent);
  const rawTags =
    rawTagPayload === null
      ? closedRef("raw-finalized-tags", "raw-tags/purge")
      : {
          kind: "raw-finalized-tags" as const,
          objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
            scopeKey,
            "raw-finalized-tags",
            rawTagPayload.digest,
          ),
          digest: rawTagPayload.digest,
          byteLength: rawTagPayload.bytes.byteLength,
        };
  const generationStart = closedRef("generation-start", "generation/purge");
  const finalizedTags = {
    association,
    rawTags,
    publicationRevision: "revision-A",
    variantId: "variant-A",
    pageId: "page-A",
    generationId: "generation-A",
    generationOrdinal: 1,
    passId: "pass-A",
    attemptId: "initial-A",
    variantVersion: 4,
    scopeFenceAtStart: 4,
  };
  const bodySource = closedRef("document-body", "body/purge");
  const metadata = closedRef("producer-metadata", "metadata/purge");
  const originKey = staticAuthorityPolicy.deriveArtifactOriginKey(scopeKey, bodySource, metadata);
  const responseBody = {
    source: bodySource,
    originKey,
    digest: bodySource.digest,
    byteLength: 20,
    uploadReceipt: closedRef("provider-receipt", "upload/purge"),
    readbackReceipt: closedRef("provider-receipt", "readback/purge"),
  };
  const artifacts = {
    kind: "terminal-response" as const,
    responseBody,
    metadata,
    association,
    tags: finalizedTags,
    generatedAt: acceptedAt,
    oldOutputFreshness: { mode: "revoke" } as const,
    configuredStaleAt: null,
    physicalDeletionEligibleAt: null,
    ageStalePolicy: { mode: "disabled" } as const,
  };
  const generation = {
    variantId: "variant-A",
    pointerRowVersion: 2,
    generationId: "generation-A",
    generationOrdinal: 1,
    variantVersion: 4,
    generationStart,
    finalizedTags,
    rawTagFacts: rawTags,
    artifacts,
    matchingSelectorDigests: ["sha256:" + "c".repeat(64)],
  };
  const captureContent = {
    scopeKey,
    publicationRevision: "revision-A",
    revisionAuthorityVersion: 1,
    scopeFence: 4,
    candidateId: "candidate-purge",
    expectedCandidateVersion: 2,
    linkedPreparation: closedRef("admission-plan", "preparation/purge"),
    selectorManifest,
    manifestDigest: selectorManifest.digest,
    scannedPointerCount: 1,
    completedPageCount: 1,
    enumerationDigest: "sha256:" + "d".repeat(64),
    generations: [generation],
  };
  const captureDigest = await staticAuthorityPayloadCodec.digestValue({
    domain: "hesperia-static-authority/invalidation-purge-capture",
    version: 1,
    capture: captureContent,
  });
  const capture = { ...captureContent, captureDigest };
  const key = {
    scopeKey,
    revision: "revision-A",
    keyDigest: idempotencyKey.digest,
    keyBytes: idempotencyKey,
  };
  const candidateEffect = {
    initialization: closedRef("candidate-initialization", "initialization/purge"),
    expectedInitializationClosureVersion: null,
    candidateId: "candidate-purge",
    expectedCandidateVersion: 2,
    expectedLastMutation: {
      mutationKind: "link-preparation" as const,
      mutationSequence: 2,
      priorCandidateVersion: 1,
      candidateRowVersion: 2,
      transitionId: "link-purge",
      commitAttemptId: "link-purge-commit",
    },
    mutationSequence: 3,
    expectedAdmissionTransitionId: "admit-purge",
    expectedAdmissionCommitAttemptId: "admit-purge-commit",
    nextAdmissionCommitAttemptId: "admit-purge-commit",
    expectedState: "admission-plan-ready" as const,
    expectedPreparation: captureContent.linkedPreparation,
    expectedInitialAlarmWake: null,
    nextState: "accepted" as const,
    nextWakeRetired: true as const,
  };
  const admissionPlan: AdmissionCommitPlan = {
    candidateId: "candidate-purge",
    candidateEffect,
    operationId,
    initialAttemptId: attemptId,
    initialNextRecoverySequence: 1,
    transitionId: "admit-purge",
    key,
    publicationRevision: "revision-A",
    revisionAuthorityVersion: 1,
    canonicalIntent: canonicalIntentRef,
    selectorManifest,
    invalidationPurgeCapture: capture,
    admissionPreparation: captureContent.linkedPreparation,
    regenerationRequestAnchor: null,
    regenerationFixedDeadline: null,
    initialRetryState: null,
    wake:
      provider === "aws"
        ? {
            provider: "aws",
            atomicWake: null,
            evidence: {
              provider: "aws",
              envelopeId: "admission-envelope",
              operationId,
              attemptId,
              queueStepId: null,
              queueUrl: null,
              messageId: null,
              providerReceipt: null,
              queueRetainsUntil: fixedDeadline,
              visibilityUntil: null,
              redriveMode: null,
              queueProfileVersion: null,
              scheduleVersion: null,
            },
          }
        : {
            provider: "vercel",
            atomicWake: null,
            evidence: {
              provider: "vercel",
              source: "start-response",
              scopeKey,
              deploymentId: "deployment-purge",
              workflowDefinitionId: "workflow-purge",
              workflowRunId: "run-purge",
              workflowStepId: null,
              envelopeId: "admission-envelope",
              operationId,
              attemptId,
              queueStepId: "queue-step-purge",
              carrierSequence: 1,
              nativeMessageId: null,
              nativeMessageOutcome: { kind: "unobserved" as const },
              providerReceipt: closedRef("provider-receipt", "receipt/vercel-admission"),
              profileVersion: 1,
              originalFixedDeadline: fixedDeadline,
            },
          },
    acceptedClockObservation: {
      observedAt: acceptedAt.epochMs,
      clockId: "trusted-local-policy-clock",
    },
    acceptedClockBinding: acceptedClock,
    expectedFence: 4,
    expectedRevisionRowVersion: 1,
    expectedKeyEpoch: null,
    nextKeyEpoch: staticAuthorityPolicy.deriveAdmissionKeyEpoch(key, "admit-purge"),
    expectedKeyRowVersion: null,
    replacementOf: null,
    replacement: null,
    supersedesCommitAttemptId: null,
    commitAttemptId: "admit-purge-commit",
  };
  const sealedAdmission = await staticAuthorityPolicy.sealAuthorityAdmissionCommitPlan({
    scopeKey,
    plan: admissionPlan,
    exclusionReason: "conditional-resolution",
    keyExpiry: null,
    doAlarmEffect: null,
  });
  const admissionReceipt = {
    transitionId: sealedAdmission.content.transitionId,
    commitAttemptId: sealedAdmission.content.commitAttemptId,
    plan: sealedAdmission.ref,
    exactPlanDigest: sealedAdmission.ref.digest,
    status: "applied" as const,
    resultingFence: 5,
    rowVersion: 2,
    operationId,
    candidateMutation: {
      expiry: null,
      transitionId: sealedAdmission.content.transitionId,
      commitAttemptId: sealedAdmission.content.commitAttemptId,
      mutationKind: "admit-candidate" as const,
      mutationSequence: 3,
      plan: sealedAdmission.ref,
      exactPlanDigest: sealedAdmission.ref.digest,
      candidateId: "candidate-purge",
      candidateRowVersion: 3,
      candidateState: "accepted" as const,
      resultingFence: 5,
    },
  };
  const operation = {
    scopeKey,
    operationId,
    key,
    regenerationRequestAnchor: null,
    canonicalIntent: canonicalIntentRef,
    selectorManifest,
    operationKind: "invalidate" as const,
    freshness: { mode: "revoke" } as const,
    requiredPurge: "required" as const,
    invalidationPurgePlan: sealedAdmission.ref,
    acceptedClockBinding: clockRef,
    phase: "initial-working" as const,
    initialAttemptId: attemptId,
    activeRecoveryAttempt: null,
    nextRecoverySequence: 1,
    initialSettlement: null,
    latestOutcome: null,
    rowVersion: 5,
  };
  const attempt = {
    operationId,
    attemptId,
    kind: "initial" as const,
    clock: clockRef,
    phase: "initial-working" as const,
    ownerEpoch: 1,
    progressVersion: 1,
    rowVersion: 3,
  };

  return {
    scopeKey,
    configuration,
    operation,
    attempt,
    canonicalIntentRef,
    canonicalIntent,
    acceptedAdmissionPlanRef: sealedAdmission.ref,
    acceptedAdmissionPlan: sealedAdmission.content,
    acceptedAdmissionReceipt: admissionReceipt,
    acceptedOperationClock: { ref: clockRef, content: acceptedClock },
    finalizedTagFacts: rawTagContent === null ? null : [{ ref: rawTags, content: rawTagContent }],
  };
}

test("scope-fence and operation row predicates validate identity and shape", async () => {
  const fixture = await createInvalidationPurgeFixture();
  const fence = { scopeKey: fixture.scopeKey, fence: 1, rowVersion: 1 };

  expect(staticAuthorityPayloadCodec.isScopeFenceRow(fence)).toBe(true);
  expect(staticAuthorityPayloadCodec.isScopeFenceRow({ ...fence, fence: 0 })).toBe(false);
  expect(staticAuthorityPayloadCodec.isScopeFenceRow({ ...fence, rowVersion: 0 })).toBe(false);
  expect(staticAuthorityPayloadCodec.isScopeFenceRow({ ...fence, extra: true })).toBe(false);

  const operation = fixture.operation;

  expect(staticAuthorityPayloadCodec.isOperationRow(operation)).toBe(true);
  expect(
    staticAuthorityPayloadCodec.isOperationRow({
      ...operation,
      key: { ...operation.key, scopeKey: "other" },
    }),
  ).toBe(false);
  expect(
    staticAuthorityPayloadCodec.isOperationRow({
      ...operation,
      acceptedClockBinding: { ...operation.acceptedClockBinding, operationId: "other" },
    }),
  ).toBe(false);
  expect(
    staticAuthorityPayloadCodec.isOperationRow({
      ...operation,
      acceptedClockBinding: { ...operation.acceptedClockBinding, attemptId: "other" },
    }),
  ).toBe(false);
  expect(staticAuthorityPayloadCodec.isOperationRow({ ...operation, rowVersion: 0 })).toBe(false);
  expect(staticAuthorityPayloadCodec.isOperationRow({ ...operation, phase: "unknown" })).toBe(
    false,
  );
  expect(staticAuthorityPayloadCodec.isOperationRow({ ...operation, extra: true })).toBe(false);
});

test("provider handoff comparison preserves provider-specific evidence", async () => {
  const awsPlan = (await createInvalidationPurgeFixture()).acceptedAdmissionPlan;
  const vercelPlan = (await createInvalidationPurgeFixture({ provider: "vercel" }))
    .acceptedAdmissionPlan;

  if (
    awsPlan.kind !== "admission" ||
    vercelPlan.kind !== "admission" ||
    awsPlan.plan.wake.provider !== "aws" ||
    vercelPlan.plan.wake.provider !== "vercel"
  )
    throw new Error("expected provider admission fixtures");

  const aws = awsPlan.plan.wake.evidence;
  const vercel = vercelPlan.plan.wake.evidence;

  expect(staticAuthorityPolicy.sameProviderEvidence(aws, structuredClone(aws))).toBe(true);
  expect(staticAuthorityPolicy.sameProviderEvidence(aws, { ...aws, queueUrl: "other" })).toBe(
    false,
  );
  expect(staticAuthorityPolicy.sameProviderEvidence(aws, { ...aws, provider: "cloudflare" })).toBe(
    false,
  );
  expect(staticAuthorityPolicy.sameProviderEvidence(vercel, structuredClone(vercel))).toBe(true);
  expect(
    staticAuthorityPolicy.sameProviderEvidence(vercel, { ...vercel, deploymentId: "other" }),
  ).toBe(false);
  const callback = { ...vercel, source: "actual-callback" as const };

  expect(
    staticAuthorityPolicy.sameProviderEvidence(callback, {
      ...callback,
      nativeMessageOutcome: { kind: "native-null-message-id" },
    }),
  ).toBe(false);
  expect(staticAuthorityPolicy.sameProviderEvidence(aws, vercel)).toBe(false);
});

test("provider codec checks wake, selector range, and purge capture shapes", async () => {
  const wake = await createWakeScheduleMembership("scope", "operation", "attempt", 1, day, 1);

  expect(staticAuthorityPayloadCodec.isWakeMembership(wake.membership)).toBe(true);
  expect(staticAuthorityPayloadCodec.isWakeMembership({ ...wake.membership, dueAt: -1 })).toBe(
    false,
  );
  expect(
    staticAuthorityPayloadCodec.isWakeMembership({
      envelope: wake.membership.envelope,
      rowVersion: 1,
    }),
  ).toBe(false);

  const selector = await createSelectorProjectionFixture([{ kind: "tag", tagId: "hero" }]);
  const applied = await materializeAppliedRange(
    selector,
    selector.projection.progress,
    [selector.entries[0]!],
    selector.projection.progress.fence,
    null,
  );
  const range = applied.built.transactionInput.rangeContent;

  expect(staticAuthorityPayloadCodec.isSelectorRange(range)).toBe(true);
  expect(
    staticAuthorityPayloadCodec.isSelectorRange({
      ...range,
      throughSequenceExclusive: range.throughSequenceExclusive + 1,
    }),
  ).toBe(false);

  const plan = (await createInvalidationPurgeFixture()).acceptedAdmissionPlan;

  if (plan.kind !== "admission" || plan.plan.invalidationPurgeCapture === null)
    throw new Error("expected captured admission fixture");

  const capture = plan.plan.invalidationPurgeCapture;

  expect(staticAuthorityPayloadCodec.isInvalidationPurgeCapture(capture)).toBe(true);
  expect(
    staticAuthorityPayloadCodec.isInvalidationPurgeCapture({ ...capture, completedPageCount: 0 }),
  ).toBe(false);
});

async function createEmptyRequiredPurgeFixture() {
  const fixture = await createInvalidationPurgeFixture();

  if (fixture.acceptedAdmissionPlan.kind !== "admission")
    throw new Error("accepted admission plan missing");

  const capture = fixture.acceptedAdmissionPlan.plan.invalidationPurgeCapture;

  if (capture === null) throw new Error("accepted purge capture missing");
  const { captureDigest: _captureDigest, ...captureWithoutDigest } = capture;

  void _captureDigest;
  const captureContent = {
    ...captureWithoutDigest,
    scannedPointerCount: 0,
    enumerationDigest: "sha256:" + "e".repeat(64),
    generations: [],
  };
  const emptyCapture = {
    ...captureContent,
    captureDigest: await staticAuthorityPayloadCodec.digestValue({
      domain: "hesperia-static-authority/invalidation-purge-capture",
      version: 1,
      capture: captureContent,
    }),
  };
  const admissionPlan: AdmissionCommitPlan = {
    ...fixture.acceptedAdmissionPlan.plan,
    invalidationPurgeCapture: emptyCapture,
  };
  const sealedAdmission = await staticAuthorityPolicy.sealAuthorityAdmissionCommitPlan({
    scopeKey: fixture.scopeKey,
    plan: admissionPlan,
    exclusionReason: "conditional-resolution",
    keyExpiry: null,
    doAlarmEffect: null,
  });
  const priorMutation = fixture.acceptedAdmissionReceipt.candidateMutation;

  if (priorMutation === null) throw new Error("applied admission mutation missing");
  const acceptedAdmissionReceipt = {
    ...fixture.acceptedAdmissionReceipt,
    transitionId: sealedAdmission.content.transitionId,
    commitAttemptId: sealedAdmission.content.commitAttemptId,
    plan: sealedAdmission.ref,
    exactPlanDigest: sealedAdmission.ref.digest,
    candidateMutation: {
      ...priorMutation,
      transitionId: sealedAdmission.content.transitionId,
      commitAttemptId: sealedAdmission.content.commitAttemptId,
      plan: sealedAdmission.ref,
      exactPlanDigest: sealedAdmission.ref.digest,
    },
  };
  const operation = { ...fixture.operation, invalidationPurgePlan: sealedAdmission.ref };

  return {
    ...fixture,
    operation,
    acceptedAdmissionPlanRef: sealedAdmission.ref,
    acceptedAdmissionPlan: sealedAdmission.content,
    acceptedAdmissionReceipt,
  };
}
async function createPurgeSelectorActivation(
  fixture: { readonly scopeKey: string; readonly operation: OperationRow },
  expectedFence = 6,
) {
  const operationId = fixture.operation.operationId;
  const plan = {
    kind: "activate-selector" as const,
    transitionId: "activate-" + operationId,
    operationId,
    selectorSet: fixture.operation.selectorManifest,
    verification: {
      verificationId: "verify-" + operationId,
      operationId,
      selectorSetId: "selector-set-" + operationId,
      manifestDigest: fixture.operation.selectorManifest.digest,
      expectedCount: 0,
      observedCount: 0,
      nextSequence: 1,
      coverageDigest: "sha256:" + "a".repeat(64),
      indexDigest: "sha256:" + "a".repeat(64),
      progressVersion: 1,
      fence: expectedFence,
      rowVersion: 1,
    },
    expectedProgress: 1,
    expectedFence,
    commitAttemptId: "activate-commit-" + operationId,
  };
  const sealed = await staticAuthorityPolicy.sealAuthorityTransitionCommitPlan({
    scopeKey: fixture.scopeKey,
    plan,
    exclusionReason: "conditional-resolution",
    doAlarmEffect: null,
  });

  return {
    plan: sealed.content,
    receipt: {
      transitionId: sealed.content.transitionId,
      commitAttemptId: sealed.content.commitAttemptId,
      plan: sealed.ref,
      exactPlanDigest: sealed.ref.digest,
      status: "applied" as const,
      resultingFence: expectedFence + 1,
      rowVersion: 8,
      operationId,
      candidateMutation: null,
    },
  };
}
function makePurgeStrongReadEvidence(
  projectionInput: Parameters<
    typeof staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects
  >[0],
  stepReads: Parameters<
    typeof staticAuthorityPolicy.buildRequiredPurgeInvalidationSettlement
  >[0]["stepReads"],
  fence = 20,
) {
  const { operation, attempt } = projectionInput;

  return {
    projectionInput,
    settlementClockObservation: {
      observedAt: day + 10_000,
      clockId: "trusted-local-policy-clock" as const,
    },
    currentScopeRead: {
      query: { kind: "scope-fence" as const, scopeKey: operation.scopeKey },
      page: {
        rows: [{ scopeKey: operation.scopeKey, fence, rowVersion: 12 }],
        nextCursor: null,
        fence,
        consistency: "single-region-strong" as const,
      },
    },
    currentJoinRead: {
      query: {
        kind: "join-live" as const,
        scopeKey: operation.scopeKey,
        operationId: operation.operationId,
        attemptId: attempt.attemptId,
      },
      page: {
        rows: [operation, attempt],
        nextCursor: null,
        fence,
        consistency: "single-region-strong" as const,
      },
    },
    stepReads,
  };
}
function makeAbsentPurgeStepReads(
  projected: Extract<
    Awaited<ReturnType<typeof staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects>>,
    { readonly kind: "complete" }
  >,
  fence = 20,
) {
  return projected.effects.map((effect) => ({
    externalStepRead: {
      query: {
        kind: "external-step" as const,
        scopeKey: projected.scopeKey,
        stepId: effect.stepId,
      },
      page: { rows: [], nextCursor: null, fence, consistency: "single-region-strong" as const },
    },
    preparationMarkerRead: {
      query: {
        kind: "commit-attempt" as const,
        scopeKey: projected.scopeKey,
        commitAttemptId: effect.firstPreparationCommitAttemptId,
      },
      page: { rows: [], nextCursor: null, fence, consistency: "single-region-strong" as const },
    },
    preparationPlan: null,
    requestRead: null,
    receiptRead: null,
    observationRead: null,
  }));
}
function makePurgeRequestRead(
  effect: Extract<
    Awaited<ReturnType<typeof staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects>>,
    { readonly kind: "complete" }
  >["effects"][number],
) {
  return { ref: effect.requestRef, content: effect.request, bytes: effect.requestBytes };
}

test("invalidation purge Core batches use the accepted capture and keep first slot and caller identity across clock and fence changes", async () => {
  const fixture = await createInvalidationPurgeFixture();
  const first = await staticAuthorityPolicy.buildInvalidationPurgePreparations({
    ...fixture,
    finalizedTagFacts: null,
    clockObservation: { observedAt: day + 5_000, clockId: "trusted-local-policy-clock" },
    expectedFence: 7,
  });
  const later = await staticAuthorityPolicy.buildInvalidationPurgePreparations({
    ...fixture,
    finalizedTagFacts: null,
    clockObservation: { observedAt: day + 6_000, clockId: "trusted-local-policy-clock" },
    expectedFence: 8,
  });

  expect(first.kind).toBe("ready");
  expect(later.kind).toBe("ready");
  if (first.kind !== "ready" || later.kind !== "ready") return;
  expect(first.targets).toStrictEqual([
    staticAuthorityPolicy.artifactCachePath(
      staticAuthorityPolicy.deriveArtifactOriginKey(
        fixture.scopeKey,
        closedRef("document-body", "body/purge"),
        closedRef("producer-metadata", "metadata/purge"),
      ),
    ),
  ]);
  expect(first.preparations).toHaveLength(1);
  expect(later.preparations).toHaveLength(1);
  expect(later.preparations[0]!.stepId).toBe(first.preparations[0]!.stepId);
  expect(later.preparations[0]!.plan.commitAttemptId).toBe(
    first.preparations[0]!.plan.commitAttemptId,
  );
  expect(later.preparations[0]!.callerReference).toBe(first.preparations[0]!.callerReference);
  expect(later.preparations[0]!.requestRef).toStrictEqual(first.preparations[0]!.requestRef);
  expect(later.preparations[0]!.plan.fixedDeadline).toStrictEqual(
    first.preparations[0]!.plan.fixedDeadline,
  );
  expect(later.preparations[0]!.plan.expectedFence).toBe(8);
  expect(later.preparations[0]!.plan.preparedAt.epochMs).toBe(day + 6_000);
  const callerSuppliedPurge = await staticAuthorityPolicy.prepareExternalStep({
    scopeKey: fixture.scopeKey,
    address: {
      operationId: fixture.operation.operationId,
      attemptId: fixture.attempt.attemptId,
      phase: "initial",
      action: "cdn-purge",
      slot: "caller-slot",
    },
    request: {
      kind: "cdn-purge-aws",
      exactTargets: first.targets,
      callerReference: "caller-picked",
      batchDigest: first.preparations[0]!.batchDigest,
    },
    regenerationRequestAnchor: null,
    acceptedOperationClock: fixture.acceptedOperationClock,
    clockObservation: { observedAt: day + 7_000, clockId: "trusted-local-policy-clock" },
    expectedFence: 9,
    expectedRowVersion: null,
    candidateCondition: null,
  });

  expect(callerSuppliedPurge).toStrictEqual({ kind: "mismatch" });
  const resealed = await staticAuthorityPolicy.sealAuthorityTransitionCommitPlan({
    scopeKey: fixture.scopeKey,
    plan: later.preparations[0]!.plan,
    exclusionReason: "conditional-resolution",
    doAlarmEffect: null,
  });

  await expect(
    decodePayload("authority-commit-plan", resealed.ref, resealed.bytes),
  ).resolves.toStrictEqual(resealed.content);
});

test("Vercel captured empty tags produce a complete empty purge inventory", async () => {
  const emptyFixture = await createInvalidationPurgeFixture({ provider: "vercel", tags: [] });
  const empty = await staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects({
    ...emptyFixture,
    finalizedTagFacts: emptyFixture.finalizedTagFacts,
  });

  expect(empty.kind).toBe("complete");
  if (empty.kind !== "complete") return;
  expect(emptyFixture.acceptedAdmissionPlan.kind).toBe("admission");
  if (emptyFixture.acceptedAdmissionPlan.kind !== "admission") return;
  expect(
    emptyFixture.acceptedAdmissionPlan.plan.invalidationPurgeCapture?.generations,
  ).toHaveLength(1);
  expect(empty.targets).toStrictEqual([]);
  expect(empty.effects).toStrictEqual([]);

  const taggedFixture = await createInvalidationPurgeFixture({
    provider: "vercel",
    tags: ["cache:home"],
  });
  const tagged = await staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects({
    ...taggedFixture,
    finalizedTagFacts: taggedFixture.finalizedTagFacts,
  });

  expect(tagged.kind).toBe("complete");
  if (tagged.kind !== "complete") return;
  expect(tagged.targets).toStrictEqual(["cache:home"]);
  expect(tagged.effects).toHaveLength(1);

  if (taggedFixture.configuration.resources.provider !== "vercel")
    throw new Error("Vercel config missing");

  const resourcesA = taggedFixture.configuration.resources;
  const configurationB = {
    ...taggedFixture.configuration,
    resources: {
      ...resourcesA,
      deploymentId: "deployment-b",
      workflowDefinitionId: "workflow-b",
      workflowVersion: "4.9.0" as never,
      worldVersion: "4.8.0" as never,
      queueVersion: "0.4.0" as never,
    },
  };
  const projectedB = await staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects({
    ...taggedFixture,
    configuration: configurationB,
    finalizedTagFacts: taggedFixture.finalizedTagFacts,
  });

  expect(projectedB).toStrictEqual(tagged);
  const configurationAAgain = { ...taggedFixture.configuration, resources: { ...resourcesA } };
  const projectedAAgain = await staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects({
    ...taggedFixture,
    configuration: configurationAAgain,
    finalizedTagFacts: taggedFixture.finalizedTagFacts,
  });

  expect(projectedAAgain).toStrictEqual(tagged);
});
test("required-purge projection remains complete after expiry while preparation stays deadline-gated", async () => {
  const fixture = await createInvalidationPurgeFixture();
  const projectionInput = { ...fixture, finalizedTagFacts: null };
  const projected =
    await staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects(projectionInput);

  expect(projected.kind).toBe("complete");
  if (projected.kind !== "complete") return;

  const freshPreparation = await staticAuthorityPolicy.buildInvalidationPurgePreparations({
    ...projectionInput,
    clockObservation: { observedAt: day + 5_000, clockId: "trusted-local-policy-clock" },
    expectedFence: 7,
  });

  expect(freshPreparation.kind).toBe("ready");
  if (freshPreparation.kind !== "ready") return;
  expect(projected.effects).toHaveLength(1);
  expect(projected.effects[0]!.stepId).toBe(freshPreparation.preparations[0]!.stepId);
  expect(projected.effects[0]!.firstPreparationCommitAttemptId).toBe(
    freshPreparation.preparations[0]!.plan.commitAttemptId,
  );
  expect(projected.effects[0]!.requestRef).toStrictEqual(
    freshPreparation.preparations[0]!.requestRef,
  );

  const expiredPreparation = await staticAuthorityPolicy.buildInvalidationPurgePreparations({
    ...projectionInput,
    clockObservation: {
      observedAt: fixture.acceptedOperationClock.content.fixedDeadline.epochMs,
      clockId: "trusted-local-policy-clock",
    },
    expectedFence: 8,
  });

  expect(expiredPreparation).toStrictEqual({ kind: "expired" });

  const afterExpiry =
    await staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects(projectionInput);

  expect(afterExpiry).toStrictEqual(projected);

  const revokedInput = {
    ...projectionInput,
    operation: { ...fixture.operation, phase: "revoked" as const },
    attempt: { ...fixture.attempt, phase: "revoked" as const },
  };
  const historical =
    await staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects(revokedInput);

  expect(historical.kind).toBe("complete");
  if (historical.kind !== "complete") return;
  expect(historical.effects).toStrictEqual(projected.effects);
  await expect(
    staticAuthorityPolicy.buildInvalidationPurgePreparations({
      ...revokedInput,
      clockObservation: { observedAt: day + 5_000, clockId: "trusted-local-policy-clock" },
      expectedFence: 9,
    }),
  ).resolves.toStrictEqual({ kind: "mismatch" });
});

test("required-purge empty settlement rederives a complete captured inventory across later scope fences", async () => {
  const fixture = await createEmptyRequiredPurgeFixture();
  const projectionInput = { ...fixture, finalizedTagFacts: null };
  const projected =
    await staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects(projectionInput);

  expect(projected.kind).toBe("complete");
  if (projected.kind !== "complete") return;
  expect(projected.targets).toStrictEqual([]);
  expect(projected.effects).toStrictEqual([]);
  await expect(
    staticAuthorityPolicy.buildFrozenOutcomeSet(fixture.scopeKey, {
      operationId: fixture.operation.operationId,
      attemptId: fixture.attempt.attemptId,
      attemptKind: fixture.attempt.kind,
      settledAt: policyInstant(day + 10_000, "untrusted-empty"),
      expectedStepIds: [],
      steps: [],
    }),
  ).resolves.toStrictEqual({ kind: "mismatch" });

  const activation = await createPurgeSelectorActivation(fixture);
  const settledAt = policyInstant(day + 10_000, "required-empty-settlement");
  const evidence = makePurgeStrongReadEvidence(projectionInput, []);
  const result = await staticAuthorityPolicy.buildNoPurgeInvalidationSettlement({
    ...fixture,
    activationPlan: activation.plan,
    activationReceipt: activation.receipt,
    requiredPurgeEvidence: evidence,
    settledAt,
  });

  expect(result.kind).toBe("ready");

  if (
    result.kind !== "ready" ||
    result.sealedPlanRef === undefined ||
    result.sealedPlanBytes === undefined ||
    result.outcomesBytes === undefined
  )
    return;

  if (result.sealedPlan === undefined)
    throw new Error("The ready settlement did not retain its sealed plan");

  expect(evidence.currentScopeRead.page.fence).not.toBe(activation.receipt.resultingFence);
  expect(result.outcomes.outcome.exactSteps).toStrictEqual([]);
  expect(result.outcomes.rows).toStrictEqual([]);

  if (result.plan.kind !== "settle-initial")
    throw new Error("The required-purge settlement did not produce an initial plan");

  expect(result.plan.kind).toBe("settle-initial");
  expect(result.plan.selectorActivationReceipt).toStrictEqual(activation.receipt);
  await expect(
    decodePayload("frozen-outcomes", result.outcomesRef, result.outcomesBytes),
  ).resolves.toStrictEqual(result.outcomes);
  await expect(
    decodePayload("authority-commit-plan", result.sealedPlanRef, result.sealedPlanBytes),
  ).resolves.toStrictEqual(result.sealedPlan);

  const rebuilt = await staticAuthorityPolicy.buildRequiredPurgeInvalidationSettlement({
    ...evidence,
    activationPlan: activation.plan,
    activationReceipt: activation.receipt,
    settledAt,
  });

  expect(rebuilt.kind).toBe("ready");
  if (rebuilt.kind !== "ready") return;
  expect(rebuilt.outcomesBytes).toStrictEqual(result.outcomesBytes);
  expect(rebuilt.sealedPlanBytes).toStrictEqual(result.sealedPlanBytes);

  const wrongClock = {
    ...evidence,
    settlementClockObservation: {
      observedAt: settledAt.epochMs + 1,
      clockId: "trusted-local-policy-clock" as const,
    },
  };

  await expect(
    staticAuthorityPolicy.buildRequiredPurgeInvalidationSettlement({
      ...wrongClock,
      activationPlan: activation.plan,
      activationReceipt: activation.receipt,
      settledAt,
    }),
  ).resolves.toStrictEqual({ kind: "mismatch" });
  const revokedFixture = {
    ...fixture,
    operation: { ...fixture.operation, phase: "revoked" as const },
    attempt: { ...fixture.attempt, phase: "revoked" as const },
  };
  const revokedInput = { ...revokedFixture, finalizedTagFacts: null };
  const revokedActivation = await createPurgeSelectorActivation(revokedFixture);

  await expect(
    staticAuthorityPolicy.buildRequiredPurgeInvalidationSettlement({
      ...makePurgeStrongReadEvidence(revokedInput, []),
      activationPlan: revokedActivation.plan,
      activationReceipt: revokedActivation.receipt,
      settledAt,
    }),
  ).resolves.toStrictEqual({ kind: "mismatch" });
});
test("required-purge timeout keeps every derived step ID and waits for positive exclusion of an orphaned prepared marker", async () => {
  const fixture = await createInvalidationPurgeFixture();
  const projectionInput = { ...fixture, finalizedTagFacts: null };
  const projected =
    await staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects(projectionInput);

  expect(projected.kind).toBe("complete");
  if (projected.kind !== "complete") return;
  expect(projected.effects).toHaveLength(1);
  const activation = await createPurgeSelectorActivation(fixture);
  const settledAt = fixture.acceptedOperationClock.content.fixedDeadline;
  const clock = { observedAt: settledAt.epochMs, clockId: "trusted-local-policy-clock" as const };

  const absentEvidence = {
    ...makePurgeStrongReadEvidence(projectionInput, makeAbsentPurgeStepReads(projected), 20),
    settlementClockObservation: clock,
  };
  const absentTimeout = await staticAuthorityPolicy.buildRequiredPurgeInvalidationSettlement({
    ...absentEvidence,
    activationPlan: activation.plan,
    activationReceipt: activation.receipt,
    settledAt,
  });

  expect(absentTimeout.kind).toBe("ready");
  if (absentTimeout.kind !== "ready") return;
  expect(absentTimeout.outcomes.outcome.exactSteps).toStrictEqual([projected.effects[0]!.stepId]);
  expect(absentTimeout.outcomes.rows).toStrictEqual([
    {
      stepId: projected.effects[0]!.stepId,
      state: "timed-out",
      exactReceipt: null,
      exactObservation: null,
    },
  ]);
  expect(absentTimeout.plan.kind).toBe("timeout-attempt");

  const preparationResult = await staticAuthorityPolicy.buildInvalidationPurgePreparations({
    ...projectionInput,
    clockObservation: { observedAt: day + 5_000, clockId: "trusted-local-policy-clock" },
    expectedFence: 7,
  });

  expect(preparationResult.kind).toBe("ready");
  if (preparationResult.kind !== "ready") return;
  const preparation = preparationResult.preparations[0]!;
  const sealedPreparation = await staticAuthorityPolicy.sealAuthorityTransitionCommitPlan({
    scopeKey: fixture.scopeKey,
    plan: preparation.plan,
    exclusionReason: "conditional-resolution",
    doAlarmEffect: null,
  });
  const preparedMarker: CommitAttemptRow = {
    scopeKey: fixture.scopeKey,
    commitAttemptId: sealedPreparation.content.commitAttemptId,
    transitionId: sealedPreparation.content.transitionId,
    plan: sealedPreparation.ref,
    exactPlanDigest: sealedPreparation.ref.digest,
    expectedConditionsDigest: sealedPreparation.content.expectedConditionsDigest,
    expectedFence: preparation.plan.expectedFence,
    status: "prepared",
    positiveReceipt: null,
    negativeReceipt: null,
    rowVersion: 1,
  };
  const orphanRead = {
    externalStepRead: {
      query: {
        kind: "external-step" as const,
        scopeKey: fixture.scopeKey,
        stepId: preparation.stepId,
      },
      page: { rows: [], nextCursor: null, fence: 20, consistency: "single-region-strong" as const },
    },
    preparationMarkerRead: {
      query: {
        kind: "commit-attempt" as const,
        scopeKey: fixture.scopeKey,
        commitAttemptId: preparation.plan.commitAttemptId,
      },
      page: {
        rows: [preparedMarker],
        nextCursor: null,
        fence: 20,
        consistency: "single-region-strong" as const,
      },
    },
    preparationPlan: sealedPreparation.content,
    requestRead: makePurgeRequestRead(projected.effects[0]!),
    receiptRead: null,
    observationRead: null,
  };
  const strongEvidence = {
    ...makePurgeStrongReadEvidence(projectionInput, [orphanRead], 20),
    settlementClockObservation: clock,
  };
  const matched = await staticAuthorityPolicy.matchStoredInvalidationPurgePreparation({
    projectionInput,
    currentScopeRead: strongEvidence.currentScopeRead,
    markerRead: orphanRead.preparationMarkerRead,
    plan: sealedPreparation.content,
  });

  expect(matched.kind).toBe("matched");
  if (matched.kind !== "matched") return;
  expect(matched.effect.stepId).toBe(preparation.stepId);
  expect(matched.marker.status).toBe("prepared");

  const unresolved = await staticAuthorityPolicy.buildRequiredPurgeInvalidationSettlement({
    ...strongEvidence,
    activationPlan: activation.plan,
    activationReceipt: activation.receipt,
    settledAt,
  });

  expect(unresolved).toStrictEqual({ kind: "incomplete" });

  const exclusion = {
    transitionId: sealedPreparation.content.transitionId,
    commitAttemptId: sealedPreparation.content.commitAttemptId,
    plan: sealedPreparation.ref,
    exactPlanDigest: sealedPreparation.ref.digest,
    status: "excluded" as const,
    reason: "conditional-resolution" as const,
    resultingFence: 20,
    rowVersion: 2,
    operationId: null,
    resultingKeyEpoch: null,
  };
  const excludedMarker: CommitAttemptRow = {
    ...preparedMarker,
    status: "excluded",
    positiveReceipt: null,
    negativeReceipt: exclusion,
    rowVersion: 2,
  };
  const excludedRead = {
    ...orphanRead,
    preparationMarkerRead: {
      ...orphanRead.preparationMarkerRead,
      page: { ...orphanRead.preparationMarkerRead.page, rows: [excludedMarker] },
    },
  };
  const excludedEvidence = {
    ...makePurgeStrongReadEvidence(projectionInput, [excludedRead], 20),
    settlementClockObservation: clock,
  };

  expect(
    staticAuthorityPolicy.validateCommitExclusionReceipt(
      sealedPreparation.content,
      sealedPreparation.ref,
      sealedPreparation.ref.digest,
      exclusion,
    ),
  ).toBe(true);
  expect(
    staticAuthorityPolicy.validateCommitExclusionReceipt(
      sealedPreparation.content,
      sealedPreparation.ref,
      sealedPreparation.ref.digest,
      exclusion,
      20,
    ),
  ).toBe(true);
  expect(
    staticAuthorityPolicy.validateCommitExclusionReceipt(
      sealedPreparation.content,
      sealedPreparation.ref,
      sealedPreparation.ref.digest,
      exclusion,
      19,
    ),
  ).toBe(false);
  expect(
    staticAuthorityPolicy.validateCommitExclusionReceipt(
      sealedPreparation.content,
      sealedPreparation.ref,
      sealedPreparation.ref.digest,
      { ...exclusion, resultingFence: preparation.plan.expectedFence - 1 },
      20,
    ),
  ).toBe(false);

  const matchedAtFence20 = await staticAuthorityPolicy.matchStoredInvalidationPurgePreparation({
    projectionInput,
    currentScopeRead: excludedEvidence.currentScopeRead,
    markerRead: excludedRead.preparationMarkerRead,
    plan: sealedPreparation.content,
  });

  expect(matchedAtFence20.kind).toBe("matched");

  const laterRead = {
    ...excludedRead,
    externalStepRead: {
      ...excludedRead.externalStepRead,
      page: { ...excludedRead.externalStepRead.page, fence: 21 },
    },
    preparationMarkerRead: {
      ...excludedRead.preparationMarkerRead,
      page: { ...excludedRead.preparationMarkerRead.page, fence: 21 },
    },
  };
  const laterEvidence = makePurgeStrongReadEvidence(projectionInput, [laterRead], 21);
  const matchedAtFence21 = await staticAuthorityPolicy.matchStoredInvalidationPurgePreparation({
    projectionInput,
    currentScopeRead: laterEvidence.currentScopeRead,
    markerRead: laterRead.preparationMarkerRead,
    plan: sealedPreparation.content,
  });

  expect(matchedAtFence21.kind).toBe("matched");

  for (const resultingFence of [preparation.plan.expectedFence - 1, 21]) {
    const invalidMarker: CommitAttemptRow = {
      ...excludedMarker,
      negativeReceipt: { ...exclusion, resultingFence },
    };
    const invalidRead = {
      ...excludedRead,
      preparationMarkerRead: {
        ...excludedRead.preparationMarkerRead,
        page: { ...excludedRead.preparationMarkerRead.page, rows: [invalidMarker] },
      },
    };
    const invalid = await staticAuthorityPolicy.matchStoredInvalidationPurgePreparation({
      projectionInput,
      currentScopeRead: excludedEvidence.currentScopeRead,
      markerRead: invalidRead.preparationMarkerRead,
      plan: sealedPreparation.content,
    });

    expect(invalid).toStrictEqual({ kind: "mismatch" });
  }

  const excludedTimeout = await staticAuthorityPolicy.buildRequiredPurgeInvalidationSettlement({
    ...excludedEvidence,
    activationPlan: activation.plan,
    activationReceipt: activation.receipt,
    settledAt,
  });

  expect(excludedTimeout.kind).toBe("ready");
  if (excludedTimeout.kind !== "ready") return;
  expect(excludedTimeout.outcomes.outcome.exactSteps).toStrictEqual([preparation.stepId]);
  expect(excludedTimeout.outcomes.rows[0]).toStrictEqual({
    stepId: preparation.stepId,
    state: "timed-out",
    exactReceipt: null,
    exactObservation: null,
  });
  expect(excludedTimeout.plan.kind).toBe("timeout-attempt");
});
test("required Vercel purge settlement rejects a receipt from a different deployment", async () => {
  const fixture = await createInvalidationPurgeFixture({
    provider: "vercel",
    tags: ["cache:home"],
  });
  const projectionInput = { ...fixture, finalizedTagFacts: fixture.finalizedTagFacts };
  const projected =
    await staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects(projectionInput);

  expect(projected.kind).toBe("complete");
  if (projected.kind !== "complete") return;
  const effect = projected.effects[0]!;
  const activation = await createPurgeSelectorActivation(fixture);
  const preparationResult = await staticAuthorityPolicy.buildInvalidationPurgePreparations({
    ...projectionInput,
    clockObservation: { observedAt: day + 5_000, clockId: "trusted-local-policy-clock" },
    expectedFence: 7,
  });

  expect(preparationResult.kind).toBe("ready");
  if (preparationResult.kind !== "ready") return;
  const preparation = preparationResult.preparations[0]!;
  const sealedPreparation = await staticAuthorityPolicy.sealAuthorityTransitionCommitPlan({
    scopeKey: fixture.scopeKey,
    plan: preparation.plan,
    exclusionReason: "conditional-resolution",
    doAlarmEffect: null,
  });
  const preparationReceipt: TransitionReceipt = {
    transitionId: sealedPreparation.content.transitionId,
    commitAttemptId: sealedPreparation.content.commitAttemptId,
    plan: sealedPreparation.ref,
    exactPlanDigest: sealedPreparation.ref.digest,
    status: "applied",
    resultingFence: preparation.plan.expectedFence,
    rowVersion: 2,
    operationId: fixture.operation.operationId,
    candidateMutation: null,
  };
  const marker: CommitAttemptRow = {
    scopeKey: fixture.scopeKey,
    commitAttemptId: sealedPreparation.content.commitAttemptId,
    transitionId: sealedPreparation.content.transitionId,
    plan: sealedPreparation.ref,
    exactPlanDigest: sealedPreparation.ref.digest,
    expectedConditionsDigest: sealedPreparation.content.expectedConditionsDigest,
    expectedFence: preparation.plan.expectedFence,
    status: "applied",
    positiveReceipt: preparationReceipt,
    negativeReceipt: null,
    rowVersion: 2,
  };
  const receiptContent = {
    kind: "vercel-purge-accepted" as const,
    deploymentId: "deployment-other",
    stepId: effect.stepId,
    batchDigest: effect.batchDigest,
  };
  const receiptPayload = await encodePayload("provider-receipt", receiptContent);
  const receiptRef = {
    kind: "provider-receipt" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      fixture.scopeKey,
      "provider-receipt",
      receiptPayload.digest,
    ),
    digest: receiptPayload.digest,
    byteLength: receiptPayload.bytes.byteLength,
  };
  const external: ExternalStepRow = {
    stepId: effect.stepId,
    address: effect.address,
    exactRequest: effect.requestRef,
    exactTargetDigest: effect.exactTargetDigest,
    fixedDeadline: effect.fixedDeadline,
    state: "observed",
    preparation: {
      transitionId: preparation.plan.transitionId,
      commitAttemptId: preparation.plan.commitAttemptId,
      plan: sealedPreparation.ref,
      exactPlanDigest: sealedPreparation.ref.digest,
      preparationRowVersion: 1,
      candidateCondition: null,
    },
    preparedAt: preparation.plan.preparedAt,
    armedAt: policyInstant(day + 5_500, "purge-armed"),
    handoffObservedAt: null,
    receipt: receiptRef,
    observation: null,
    rowVersion: 3,
  };
  const stepRead = {
    externalStepRead: {
      query: { kind: "external-step" as const, scopeKey: fixture.scopeKey, stepId: effect.stepId },
      page: {
        rows: [external],
        nextCursor: null,
        fence: 20,
        consistency: "single-region-strong" as const,
      },
    },
    preparationMarkerRead: {
      query: {
        kind: "commit-attempt" as const,
        scopeKey: fixture.scopeKey,
        commitAttemptId: preparation.plan.commitAttemptId,
      },
      page: {
        rows: [marker],
        nextCursor: null,
        fence: 20,
        consistency: "single-region-strong" as const,
      },
    },
    preparationPlan: sealedPreparation.content,
    requestRead: makePurgeRequestRead(effect),
    receiptRead: { ref: receiptRef, content: receiptContent },
    observationRead: null,
  };
  const evidence = makePurgeStrongReadEvidence(projectionInput, [stepRead], 20);

  await expect(
    staticAuthorityPolicy.buildRequiredPurgeInvalidationSettlement({
      ...evidence,
      activationPlan: activation.plan,
      activationReceipt: activation.receipt,
      settledAt: policyInstant(day + 10_000, "wrong-vercel-deployment"),
    }),
  ).resolves.toStrictEqual({ kind: "mismatch" });
});
test("required-purge settlement joins the complete actual row and receipt, then rebuilds sealed bytes without a decoded capability", async () => {
  const fixture = await createInvalidationPurgeFixture();
  const projectionInput = { ...fixture, finalizedTagFacts: null };
  const projected =
    await staticAuthorityPolicy.projectInvalidationPurgeExpectedEffects(projectionInput);

  expect(projected.kind).toBe("complete");
  if (projected.kind !== "complete") return;
  const effect = projected.effects[0]!;
  const activation = await createPurgeSelectorActivation(fixture);
  const preparationResult = await staticAuthorityPolicy.buildInvalidationPurgePreparations({
    ...projectionInput,
    clockObservation: { observedAt: day + 5_000, clockId: "trusted-local-policy-clock" },
    expectedFence: 7,
  });

  expect(preparationResult.kind).toBe("ready");
  if (preparationResult.kind !== "ready") return;
  const preparation = preparationResult.preparations[0]!;
  const sealedPreparation = await staticAuthorityPolicy.sealAuthorityTransitionCommitPlan({
    scopeKey: fixture.scopeKey,
    plan: preparation.plan,
    exclusionReason: "conditional-resolution",
    doAlarmEffect: null,
  });
  const preparationReceipt: TransitionReceipt = {
    transitionId: sealedPreparation.content.transitionId,
    commitAttemptId: sealedPreparation.content.commitAttemptId,
    plan: sealedPreparation.ref,
    exactPlanDigest: sealedPreparation.ref.digest,
    status: "applied",
    resultingFence: preparation.plan.expectedFence,
    rowVersion: 2,
    operationId: fixture.operation.operationId,
    candidateMutation: null,
  };
  const marker: CommitAttemptRow = {
    scopeKey: fixture.scopeKey,
    commitAttemptId: sealedPreparation.content.commitAttemptId,
    transitionId: sealedPreparation.content.transitionId,
    plan: sealedPreparation.ref,
    exactPlanDigest: sealedPreparation.ref.digest,
    expectedConditionsDigest: sealedPreparation.content.expectedConditionsDigest,
    expectedFence: preparation.plan.expectedFence,
    status: "applied",
    positiveReceipt: preparationReceipt,
    negativeReceipt: null,
    rowVersion: 2,
  };
  const receiptContent = {
    kind: "cdn-invalidation-accepted" as const,
    distributionId: "distribution",
    callerReference: effect.callerReference!,
    batchDigest: effect.batchDigest,
  };
  const receiptPayload = await encodePayload("provider-receipt", receiptContent);
  const receiptRef = {
    kind: "provider-receipt" as const,
    objectKey: staticAuthorityPayloadCodec.deriveObjectKey(
      fixture.scopeKey,
      "provider-receipt",
      receiptPayload.digest,
    ),
    digest: receiptPayload.digest,
    byteLength: receiptPayload.bytes.byteLength,
  };
  const external: ExternalStepRow = {
    stepId: effect.stepId,
    address: effect.address,
    exactRequest: effect.requestRef,
    exactTargetDigest: effect.exactTargetDigest,
    fixedDeadline: effect.fixedDeadline,
    state: "observed",
    preparation: {
      transitionId: preparation.plan.transitionId,
      commitAttemptId: preparation.plan.commitAttemptId,
      plan: sealedPreparation.ref,
      exactPlanDigest: sealedPreparation.ref.digest,
      preparationRowVersion: 1,
      candidateCondition: null,
    },
    preparedAt: preparation.plan.preparedAt,
    armedAt: policyInstant(day + 5_500, "purge-armed"),
    handoffObservedAt: null,
    receipt: receiptRef,
    observation: null,
    rowVersion: 3,
  };
  const stepRead = {
    externalStepRead: {
      query: { kind: "external-step" as const, scopeKey: fixture.scopeKey, stepId: effect.stepId },
      page: {
        rows: [external],
        nextCursor: null,
        fence: 20,
        consistency: "single-region-strong" as const,
      },
    },
    preparationMarkerRead: {
      query: {
        kind: "commit-attempt" as const,
        scopeKey: fixture.scopeKey,
        commitAttemptId: preparation.plan.commitAttemptId,
      },
      page: {
        rows: [marker],
        nextCursor: null,
        fence: 20,
        consistency: "single-region-strong" as const,
      },
    },
    preparationPlan: sealedPreparation.content,
    requestRead: makePurgeRequestRead(effect),
    receiptRead: { ref: receiptRef, content: receiptContent },
    observationRead: null,
  };
  const evidence = makePurgeStrongReadEvidence(projectionInput, [stepRead], 20);
  const settledAt = policyInstant(day + 10_000, "purge-settled");
  const result = await staticAuthorityPolicy.buildRequiredPurgeInvalidationSettlement({
    ...evidence,
    activationPlan: activation.plan,
    activationReceipt: activation.receipt,
    settledAt,
  });

  expect(result.kind).toBe("ready");
  if (result.kind !== "ready") return;
  expect(result.outcomes.outcome.exactSteps).toStrictEqual([effect.stepId]);
  expect(result.outcomes.rows).toStrictEqual([
    {
      stepId: effect.stepId,
      state: "confirmed-success",
      exactReceipt: receiptRef,
      exactObservation: null,
    },
  ]);
  expect(result.plan.kind).toBe("settle-initial");
  const storedSettlement = {
    ...evidence,
    activationPlan: activation.plan,
    activationReceipt: activation.receipt,
    settledAt,
    storedOutcomesRef: result.outcomesRef,
    storedOutcomesBytes: result.outcomesBytes,
    storedPlanRef: result.sealedPlanRef,
    storedPlanBytes: result.sealedPlanBytes,
  };
  const reconciled =
    await staticAuthorityPolicy.reconcileRequiredPurgeInvalidationSettlement(storedSettlement);

  expect(reconciled.kind).toBe("matched");
  const changedOutcomesBytes = result.outcomesBytes.slice();
  const finalOutcomesByte = changedOutcomesBytes.at(-1);

  if (finalOutcomesByte === undefined) throw new Error("The encoded frozen outcomes are empty");

  changedOutcomesBytes[changedOutcomesBytes.length - 1] = finalOutcomesByte ^ 1;
  await expect(
    staticAuthorityPolicy.reconcileRequiredPurgeInvalidationSettlement({
      ...storedSettlement,
      storedOutcomesBytes: changedOutcomesBytes,
    }),
  ).resolves.toStrictEqual({ kind: "mismatch" });
  await expect(
    decodePayload("frozen-outcomes", result.outcomesRef, result.outcomesBytes),
  ).resolves.toStrictEqual(result.outcomes);
  await expect(
    decodePayload("authority-commit-plan", result.sealedPlanRef, result.sealedPlanBytes),
  ).resolves.toStrictEqual(result.sealedPlan);

  const decodedOutcomes = await decodePayload(
    "frozen-outcomes",
    result.outcomesRef,
    result.outcomesBytes,
  );

  await expect(
    staticAuthorityPolicy.buildAttemptSettlementPlan({
      operation: fixture.operation,
      attempt: fixture.attempt,
      outcomesRef: result.outcomesRef,
      outcomes: decodedOutcomes,
      settledAt,
    }),
  ).resolves.toStrictEqual({ kind: "mismatch" });
  const decodedTimeout = await staticAuthorityPolicy.buildTimeoutAttemptPlan({
    operation: fixture.operation,
    attempt: fixture.attempt,
    outcomesRef: result.outcomesRef,
    outcomes: decodedOutcomes,
    observedAt: settledAt,
  });

  expect(decodedTimeout).toStrictEqual({ kind: "mismatch" });

  const rebuilt = await staticAuthorityPolicy.buildRequiredPurgeInvalidationSettlement({
    ...evidence,
    activationPlan: activation.plan,
    activationReceipt: activation.receipt,
    settledAt,
  });

  expect(rebuilt.kind).toBe("ready");
  if (rebuilt.kind !== "ready") return;
  expect(rebuilt.outcomesBytes).toStrictEqual(result.outcomesBytes);
  expect(rebuilt.sealedPlanBytes).toStrictEqual(result.sealedPlanBytes);
  const callerInventory = await staticAuthorityPolicy.buildFrozenOutcomeSet(fixture.scopeKey, {
    operationId: fixture.operation.operationId,
    attemptId: fixture.attempt.attemptId,
    attemptKind: fixture.attempt.kind,
    settledAt,
    expectedStepIds: ["caller-invented-step"],
    steps: [
      {
        stepId: "caller-invented-step",
        state: "confirmed-success",
        exactReceipt: closedRef("provider-receipt", "caller-invented-receipt"),
        exactObservation: null,
      },
    ],
  });

  expect(callerInventory.kind).toBe("ready");
  if (callerInventory.kind !== "ready") return;
  await expect(
    staticAuthorityPolicy.buildAttemptSettlementPlan({
      operation: fixture.operation,
      attempt: fixture.attempt,
      outcomesRef: callerInventory.ref,
      outcomes: callerInventory.content,
      settledAt,
    }),
  ).resolves.toStrictEqual({ kind: "mismatch" });
});

test("recovery admission consumes only the stored sequence and joins an already active attempt", async () => {
  const fixture = await createNoPurgeSettlementFixture();
  const scopeKey = fixture.scopeKey;
  const operationId = fixture.operationId;
  const initialAt = policyInstant(day + 1_000, "initial-outcome");
  const initialOutcome = await staticAuthorityPolicy.buildNoPurgeInvalidationSettlement({
    ...fixture,
    settledAt: initialAt,
  });

  if (initialOutcome.kind !== "ready") throw new Error("initial no-purge settlement seal failed");
  const operation = {
    ...fixture.operation,
    phase: "initial-settled" as const,
    activeRecoveryAttempt: null,
    nextRecoverySequence: 9,
    initialSettlement: initialOutcome.outcomesRef,
    latestOutcome: {
      source: "initial" as const,
      attemptId: fixture.attemptId,
      result: initialOutcome.outcomesRef,
      settledAt: initialAt,
      rowVersion: 1,
    },
  };
  const acceptedAt = policyInstant(fixture.fixedDeadline.epochMs + 1_000, "recovery-accepted");
  const retention = policyInstant(day + 86_400_000, "initial-retention");
  const originalClock = {
    operationId,
    attemptId: fixture.attemptId,
    acceptedAt: fixture.operation.acceptedClockBinding.acceptedAt,
    fixedDeadline: fixture.operation.acceptedClockBinding.fixedDeadline,
    initialRetentionEndsAt: retention,
    recoveryAdmissionEndsAt: retention,
    latestLookupGraceMs: 3_600_000,
    resolvedBudgetMs: 60_000,
    invalidationBudgets: {
      initialDeadlineMs: 60_000,
      recoveryAttemptMs: 60_000,
      recoveryAdmissionRetentionMs: 86_400_000,
      latestLookupGraceMs: 3_600_000,
    },
    source: "initial-admission" as const,
  };
  const identity = staticAuthorityPolicy.deriveRecoveryAttemptIdentity(
    scopeKey,
    operation as never,
  );

  if (identity === null) throw new Error("stored recovery sequence was refused");
  const wake = {
    provider: "aws" as const,
    atomicWake: null,
    evidence: {
      provider: "aws" as const,
      envelopeId: "recovery-envelope-9",
      operationId,
      attemptId: identity.attemptId,
      queueStepId: null,
      queueUrl: null,
      messageId: null,
      providerReceipt: null,
      queueRetainsUntil: policyInstant(acceptedAt.epochMs + 120_000, "queue-retention"),
      visibilityUntil: null,
      redriveMode: null,
      queueProfileVersion: null,
      scheduleVersion: null,
    },
  };
  const result = staticAuthorityPolicy.makeRecoveryAdmissionPlan({
    scopeKey,
    operation: operation as never,
    originalClock,
    originalClockRef: fixture.operation.acceptedClockBinding,
    acceptedAt,
    acceptedClockObservation: {
      observedAt: acceptedAt.epochMs,
      clockId: "trusted-local-policy-clock",
    },
    wake,
    expectedFence: 5,
  });

  expect(result.kind).toBe("ready");
  if (result.kind !== "ready" || result.plan.kind !== "admit-recovery") return;
  expect(result.attemptId).toBe(identity.attemptId);
  expect(result.plan.recoverySequence).toBe(9);
  expect(result.plan.expectedNextRecoverySequence).toBe(9);
  expect(result.plan.nextRecoverySequence).toBe(10);
  expect(result.plan.expectedOperationVersion).toBe(operation.rowVersion);
  const joined = staticAuthorityPolicy.makeRecoveryAdmissionPlan({
    scopeKey,
    operation: { ...operation, activeRecoveryAttempt: "recovery-already-active" } as never,
    originalClock,
    originalClockRef: fixture.operation.acceptedClockBinding,
    acceptedAt,
    acceptedClockObservation: {
      observedAt: acceptedAt.epochMs,
      clockId: "trusted-local-policy-clock",
    },
    wake,
    expectedFence: 5,
  });

  expect(joined).toStrictEqual({ kind: "active-attempt", attemptId: "recovery-already-active" });
  const exhausted = staticAuthorityPolicy.makeRecoveryAdmissionPlan({
    scopeKey,
    operation: { ...operation, nextRecoverySequence: Number.MAX_SAFE_INTEGER } as never,
    originalClock,
    originalClockRef: fixture.operation.acceptedClockBinding,
    acceptedAt,
    acceptedClockObservation: {
      observedAt: acceptedAt.epochMs,
      clockId: "trusted-local-policy-clock",
    },
    wake,
    expectedFence: 5,
  });

  expect(exhausted.kind).toBe("mismatch");
});

test("recovery settlement preserves the frozen initial outcome, advances latest once, and clears only its active attempt", async () => {
  const fixture = await createNoPurgeSettlementFixture();
  const initialAt = policyInstant(day + 1_000, "initial-frozen");
  const recoveryAt = policyInstant(day + 20_000, "recovery-settled");
  const initial = await staticAuthorityPolicy.buildNoPurgeInvalidationSettlement({
    ...fixture,
    settledAt: initialAt,
  });

  if (initial.kind !== "ready" || initial.plan.kind !== "settle-initial")
    throw new Error("initial no-purge settlement seal failed");

  const recoveryId = "recovery-attempt-2";
  const recoveryClock = {
    operationId: fixture.operationId,
    attemptId: recoveryId,
    acceptedAt: policyInstant(day + 10_000, "recovery-accepted"),
    fixedDeadline: policyInstant(day + 30_000, "recovery-accepted"),
    durableRowVersion: 2,
  };
  const operation: OperationRow = {
    ...fixture.operation,
    phase: "recovery-working",
    activeRecoveryAttempt: recoveryId,
    nextRecoverySequence: 3,
    initialSettlement: initial.outcomesRef,
    latestOutcome: {
      source: "initial",
      attemptId: fixture.attemptId,
      result: initial.outcomesRef,
      settledAt: initialAt,
      rowVersion: 1,
    },
    rowVersion: 5,
  };
  const attempt: AttemptRow = {
    ...fixture.attempt,
    attemptId: recoveryId,
    kind: "recovery",
    clock: recoveryClock,
    phase: "recovery-working",
    rowVersion: 8,
  };
  const recovered = await staticAuthorityPolicy.buildNoPurgeInvalidationSettlement({
    ...fixture,
    operation,
    attempt,
    settledAt: recoveryAt,
  });

  expect(recovered.kind).toBe("ready");
  if (recovered.kind !== "ready" || recovered.plan.kind !== "settle-recovery") return;
  expect(recovered.plan.expectedOperationVersion).toBe(5);
  expect(recovered.plan.expectedAttemptVersion).toBe(8);
  expect(recovered.plan.projection.operation.nextInitialSettlement).toStrictEqual(
    initial.outcomesRef,
  );
  expect(recovered.plan.projection.operation.nextLatestOutcome.result).toStrictEqual(
    recovered.outcomesRef,
  );
  expect(recovered.plan.projection.operation.nextLatestOutcome.rowVersion).toBe(2);
  expect(recovered.plan.projection.operation.nextActiveRecoveryAttempt).toBeNull();
  expect(recovered.plan.projection.operation.nextRecoverySequence).toBe(3);
  expect(recovered.plan.selectorActivationReceipt).toStrictEqual(fixture.activationReceipt);
  expect(recovered.plan.projection.attempt.nextPhase).toBe("terminal");
  const appliedOperation: OperationRow = {
    ...operation,
    phase: recovered.plan.projection.operation.nextPhase,
    activeRecoveryAttempt: recovered.plan.projection.operation.nextActiveRecoveryAttempt,
    nextRecoverySequence: recovered.plan.projection.operation.nextRecoverySequence,
    initialSettlement: recovered.plan.projection.operation.nextInitialSettlement,
    latestOutcome: recovered.plan.projection.operation.nextLatestOutcome,
    rowVersion: recovered.plan.projection.operation.nextRowVersion,
  };
  const appliedAttempt: AttemptRow = {
    ...attempt,
    phase: recovered.plan.projection.attempt.nextPhase,
    rowVersion: recovered.plan.projection.attempt.nextRowVersion,
  };

  await expect(
    staticAuthorityPolicy.buildAttemptSettlementPlan({
      operation: appliedOperation,
      attempt: appliedAttempt,
      outcomesRef: recovered.outcomesRef,
      outcomes: recovered.outcomes,
      settledAt: recoveryAt,
    }),
  ).resolves.toStrictEqual({ kind: "mismatch" });
});

test("wake schedule requires complete pagination and an unchanged strong schedule read", async () => {
  const scopeKey = "app/site/main";
  const membership = await createWakeScheduleMembership(
    scopeKey,
    "operation-page",
    "attempt-page",
    1,
    day + minute,
    1,
  );
  const schedule = { scopeKey, earliestDueAt: day + minute, scheduleVersion: 2, rowVersion: 6 };
  const base = {
    scopeKey,
    expectedFence: 5,
    scheduleBefore: { row: schedule, fence: 5, consistency: "single-region-strong" as const },
    pages: [
      {
        query: {
          kind: "wake-memberships" as const,
          scopeKey,
          dueBefore: Number.MAX_SAFE_INTEGER,
          cursor: null,
        },
        page: {
          requestCursor: null,
          rows: [membership.membership],
          nextCursor: null,
          scheduleVersion: 2,
          fence: 5,
          consistency: "single-region-strong" as const,
        },
        envelopePayloads: [membership.payload],
      },
    ],
    scheduleAfter: { row: schedule, fence: 5, consistency: "single-region-strong" as const },
    resolutions: [],
  };
  const partial = await staticAuthorityPolicy.buildWakeScheduleDecisionPlan({
    ...base,
    pages: [{ ...base.pages[0]!, page: { ...base.pages[0]!.page, nextCursor: "page-2" } }],
  });

  expect(partial).toStrictEqual({ kind: "mismatch" });
  const stale = await staticAuthorityPolicy.buildWakeScheduleDecisionPlan({
    ...base,
    scheduleAfter: {
      row: { ...schedule, scheduleVersion: 3, rowVersion: 7 },
      fence: 5,
      consistency: "single-region-strong",
    },
  });

  expect(stale).toStrictEqual({ kind: "mismatch" });
});
