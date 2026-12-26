import { describe, expect, test } from "bun:test";
import {
  decodePayload,
  derivePayloadObjectKey,
  encodePayload,
  staticAuthorityPayloadCodec,
} from "../../packages/hesperia/src/runtime/static-authority-codec.ts";
import type {
  AuthorityCommitPlan,
  StaticRevisionPolicyV1,
} from "../../packages/hesperia/src/runtime/static-authority-types.ts";

async function policy(): Promise<StaticRevisionPolicyV1> {
  const identity = {
    buildIdentity: "build",
    renderIdentity: "render",
    routeTreeIdentity: "tree",
    routes: [
      {
        routeId: "a",
        passiveSelectionBytes: new Uint8Array([1, 2]),
        freshness: "retain" as const,
        staleRetentionMs: 500,
        pageOverride: { kind: "present" as const, durationMs: 100 },
        resolved: { source: "page" as const, durationMs: 100 },
        pageRetryOverride: { kind: "present" as const, additionalAttempts: 0 },
        resolvedRetry: { source: "page" as const, additionalAttempts: 0 },
      },
      {
        routeId: "b",
        passiveSelectionBytes: new Uint8Array([3]),
        freshness: "revoke" as const,
        staleRetentionMs: 500,
        pageOverride: { kind: "absent" as const },
        resolved: { source: "project" as const, durationMs: 1_000 },
        pageRetryOverride: { kind: "absent" as const },
        resolvedRetry: { source: "project" as const, additionalAttempts: 2 },
      },
    ],
  };
  const rosterDigest = await staticAuthorityPayloadCodec.digestValue({
    domain: "hesperia-static-revision-roster/v1",
    version: 1,
    buildIdentity: identity.buildIdentity,
    renderIdentity: identity.renderIdentity,
    routeTreeIdentity: identity.routeTreeIdentity,
    routes: identity.routes.map(({ routeId, passiveSelectionBytes }) => ({
      routeId,
      passiveSelectionBytes,
    })),
  });

  return {
    version: 1,
    scopeKey: "scope",
    applicationId: "app",
    publicationId: "publication",
    partitionId: "partition",
    revision: "revision",
    ...identity,
    rosterDigest,
    projectFreshness: "retain",
    projectStaleRetentionMs: 500,
    invalidationBudgets: {
      initialDeadlineMs: 1,
      recoveryAttemptMs: 2,
      recoveryAdmissionRetentionMs: 3,
      latestLookupGraceMs: 0,
    },
    invalidationFreshness: { mode: "retain-old", finiteStaleWindowMs: 500 },
    projectGenerationOverride: { kind: "present", durationMs: 1_000 },
    projectRetryOverride: { kind: "present", additionalAttempts: 2 },
  };
}

describe("static revision policy codec", () => {
  test("retains legacy unbound rows and validates an exact policy binding", () => {
    const activationEvidence = {
      kind: "shared-live-activation" as const,
      objectKey: "activation-key",
      digest: "activation-digest",
      byteLength: 1,
    };
    const row = {
      scopeKey: "scope",
      currentRevision: "revision",
      authorityVersion: 1,
      activationEvidence,
      rowVersion: 1,
    };
    const staticPolicy = {
      version: 1 as const,
      policy: {
        kind: "static-revision-policy" as const,
        objectKey: "policy-key",
        digest: "policy-digest",
        byteLength: 1,
      },
      commitAttemptId: "commit",
    };

    expect(staticAuthorityPayloadCodec.isPublicationRevisionRow(row)).toBe(true);
    expect(staticAuthorityPayloadCodec.isPublicationRevisionRow({ ...row, staticPolicy })).toBe(
      true,
    );
    expect(
      staticAuthorityPayloadCodec.isPublicationRevisionRow({
        ...row,
        staticPolicy: { ...staticPolicy, version: 2 },
      }),
    ).toBe(false);
    expect(
      staticAuthorityPayloadCodec.isPublicationRevisionRow({ ...row, staticPolicy: undefined }),
    ).toBe(false);
  });

  test("encodes a closed same-revision bind plan with no alarm effect", async () => {
    const plan: AuthorityCommitPlan = {
      kind: "transition",
      scopeKey: "scope",
      commitAttemptId: "commit",
      transitionId: "transition",
      expectedConditionsDigest: "conditions",
      plan: {
        kind: "bind-static-revision-policy",
        transitionId: "transition",
        scopeKey: "scope",
        revision: "revision",
        activationEvidence: {
          kind: "shared-live-activation",
          objectKey: "activation-key",
          digest: "activation-digest",
          byteLength: 1,
        },
        expectedAuthorityVersion: 1,
        expectedRevisionRowVersion: 1,
        expectedFence: 1,
        policy: {
          kind: "static-revision-policy",
          objectKey: "policy-key",
          digest: "policy-digest",
          byteLength: 1,
        },
        commitAttemptId: "commit",
      },
      exclusion: { reason: "conditional-resolution", keyExpiry: null },
      doAlarmEffect: null,
    };

    if (plan.kind !== "transition" || plan.plan.kind !== "bind-static-revision-policy")
      throw new Error("Expected a revision policy bind plan");

    const encoded = await encodePayload("authority-commit-plan", plan);

    expect(encoded.bytes.length).toBeGreaterThan(0);
    await expect(
      encodePayload("authority-commit-plan", {
        ...plan,
        doAlarmEffect: { expectedScheduleVersion: 0, add: [], remove: [], nextAlarmAt: null },
      }),
    ).rejects.toThrow();
    await expect(
      encodePayload("authority-commit-plan", {
        ...plan,
        plan: { ...plan.plan, expectedRevisionRowVersion: 0 },
      }),
    ).rejects.toThrow();
  });

  test("round-trips independent deadline and retry sources including zero", async () => {
    const value = await policy();
    const encoded = await encodePayload("static-revision-policy", value);
    const ref = {
      kind: "static-revision-policy" as const,
      objectKey: derivePayloadObjectKey(value.scopeKey, "static-revision-policy", encoded.digest),
      digest: encoded.digest,
      byteLength: encoded.bytes.length,
    };

    expect(await decodePayload("static-revision-policy", ref, encoded.bytes)).toEqual(value);
  });

  test("requires retry precedence, retention consistency and exact roster bytes", async () => {
    const value = await policy();
    const first = value.routes[0]!;

    await expect(
      encodePayload("static-revision-policy", {
        ...value,
        routes: [{ ...first, resolvedRetry: { source: "project", additionalAttempts: 2 } }],
      }),
    ).rejects.toThrow();
    await expect(
      encodePayload("static-revision-policy", {
        ...value,
        projectRetryOverride: { kind: "present", additionalAttempts: -1 },
      }),
    ).rejects.toThrow();
    await expect(
      encodePayload("static-revision-policy", {
        ...value,
        invalidationFreshness: { mode: "revoke" },
      }),
    ).rejects.toThrow();
    await expect(
      encodePayload("static-revision-policy", { ...value, rosterDigest: "wrong" }),
    ).rejects.toThrow("roster digest");
  });

  test("uses framework defaults only after both route and project fields are absent", async () => {
    const value = await policy();
    const second = value.routes[1]!;
    const fallback: StaticRevisionPolicyV1 = {
      ...value,
      projectGenerationOverride: { kind: "absent" },
      projectRetryOverride: { kind: "absent" },
      routes: [
        value.routes[0]!,
        {
          ...second,
          resolved: { source: "framework", durationMs: 60_000 },
          resolvedRetry: { source: "framework", additionalAttempts: 3 },
        },
      ],
    };

    expect((await encodePayload("static-revision-policy", fallback)).bytes.length).toBeGreaterThan(
      0,
    );
    await expect(
      encodePayload("static-revision-policy", {
        ...fallback,
        routes: [
          fallback.routes[0]!,
          { ...fallback.routes[1]!, resolvedRetry: { source: "project", additionalAttempts: 3 } },
        ],
      }),
    ).rejects.toThrow();
  });

  test("retains page and project age precedence without inferring legacy absence", async () => {
    const legacy = await policy();
    const agePolicy: StaticRevisionPolicyV1 = {
      ...legacy,
      projectAgeSetting: { mode: "finite", intervalMs: 5_000 },
      routes: [
        {
          ...legacy.routes[0]!,
          pageAgeSetting: { mode: "disabled" },
          resolvedAgePolicy: { mode: "disabled" },
        },
        {
          ...legacy.routes[1]!,
          pageAgeSetting: { mode: "inherit" },
          resolvedAgePolicy: { mode: "finite", intervalMs: 5_000, source: "project" },
        },
      ],
    };
    const encoded = await encodePayload("static-revision-policy", agePolicy);
    const ref = {
      kind: "static-revision-policy" as const,
      objectKey: derivePayloadObjectKey(
        agePolicy.scopeKey,
        "static-revision-policy",
        encoded.digest,
      ),
      digest: encoded.digest,
      byteLength: encoded.bytes.length,
    };

    expect(await decodePayload("static-revision-policy", ref, encoded.bytes)).toEqual(agePolicy);

    const pageOverride: StaticRevisionPolicyV1 = {
      ...agePolicy,
      routes: [
        {
          ...agePolicy.routes[0]!,
          pageAgeSetting: { mode: "finite", intervalMs: 200 },
          resolvedAgePolicy: { mode: "finite", intervalMs: 200, source: "page" },
        },
        agePolicy.routes[1]!,
      ],
    };

    expect((await encodePayload("static-revision-policy", pageOverride)).digest).not.toBe(
      encoded.digest,
    );
    const omitted: StaticRevisionPolicyV1 = {
      ...legacy,
      projectAgeSetting: { mode: "inherit" },
      routes: legacy.routes.map((route) => ({
        ...route,
        pageAgeSetting: { mode: "inherit" as const },
        resolvedAgePolicy: { mode: "disabled" as const },
      })),
    };

    expect((await encodePayload("static-revision-policy", omitted)).digest).not.toBe(
      encoded.digest,
    );

    const legacyBytes = await encodePayload("static-revision-policy", legacy);
    const legacyRef = {
      kind: "static-revision-policy" as const,
      objectKey: derivePayloadObjectKey(
        legacy.scopeKey,
        "static-revision-policy",
        legacyBytes.digest,
      ),
      digest: legacyBytes.digest,
      byteLength: legacyBytes.bytes.length,
    };

    expect(await decodePayload("static-revision-policy", legacyRef, legacyBytes.bytes)).toEqual(
      legacy,
    );

    await expect(
      encodePayload("static-revision-policy", {
        ...agePolicy,
        routes: [
          agePolicy.routes[0]!,
          { ...agePolicy.routes[1]!, resolvedAgePolicy: { mode: "disabled" } },
        ],
      }),
    ).rejects.toThrow();
    await expect(
      encodePayload("static-revision-policy", {
        ...agePolicy,
        routes: [agePolicy.routes[0]!, legacy.routes[1]!],
      }),
    ).rejects.toThrow();
    await expect(
      encodePayload("static-revision-policy", {
        ...agePolicy,
        projectAgeSetting: { mode: "finite", intervalMs: 0 },
      }),
    ).rejects.toThrow();
  });

  test("snapshots passive bytes before asynchronous encoding", async () => {
    const value = await policy();
    const pending = encodePayload("static-revision-policy", value);

    value.routes[0]!.passiveSelectionBytes[0] = 9;
    const encoded = await pending;
    const ref = {
      kind: "static-revision-policy" as const,
      objectKey: derivePayloadObjectKey(value.scopeKey, "static-revision-policy", encoded.digest),
      digest: encoded.digest,
      byteLength: encoded.bytes.length,
    };
    const decoded = await decodePayload("static-revision-policy", ref, encoded.bytes);

    expect(decoded.routes[0]!.passiveSelectionBytes).toEqual(new Uint8Array([1, 2]));
  });
});
