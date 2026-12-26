import { describe, expect, test } from "bun:test";
import {
  captureStaticProjectPolicy,
  captureStaticRouteSettings,
  snapshotRegenerationBuildObservation,
} from "../../packages/hosting/src/static-route-settings.ts";

describe("deployed static project settings", () => {
  const build = Object.freeze({
    kind: "build-observed" as const,
    configurationKind: "json" as const,
    configurationSourceDigest: "a".repeat(64),
    capture: Object.freeze({
      kind: "present" as const,
      value: Object.freeze({ deadlineMs: 42, publicationRetryLimit: 2 }),
    }),
  });

  test("overrides individual project fields and snapshots the JSON input", () => {
    const value = { freshness: "retain", regeneration: { publicationRetryLimit: 0 } };
    const result = captureStaticProjectPolicy(
      { freshness: "revoke", staleRetentionMs: 900 },
      build,
      { kind: "present", value },
    );

    value.regeneration.publicationRetryLimit = 4;

    expect(result.freshness).toBe("retain");
    expect(result.staleRetentionMs).toBe(900);
    expect(result.regeneration).toEqual({
      kind: "present",
      value: { deadlineMs: 42, publicationRetryLimit: 0 },
    });
  });

  test("captures age settings from route and deployed project data", () => {
    expect(captureStaticRouteSettings({ regeneration: { revalidateAfterMs: 2_000 } })).toEqual({
      regeneration: { revalidateAfterMs: 2_000 },
    });
    expect(captureStaticRouteSettings({ regeneration: { revalidateAfterMs: false } })).toEqual({
      regeneration: { revalidateAfterMs: false },
    });
    expect(
      captureStaticProjectPolicy({}, build, {
        kind: "present",
        value: { regeneration: { revalidateAfterMs: false } },
      }).regeneration,
    ).toEqual({
      kind: "present",
      value: { deadlineMs: 42, publicationRetryLimit: 2, revalidateAfterMs: false },
    });
  });

  test("retains the observed version and does not infer age from legacy captures", () => {
    const absent = Object.freeze({ kind: "absent" as const });
    const v2 = Object.freeze({ ...build, version: 2 as const, capture: absent });
    const observation = snapshotRegenerationBuildObservation(v2);
    const project = captureStaticProjectPolicy({}, observation, { kind: "absent" });

    expect(observation).toEqual(v2);
    expect(project.regenerationBuildVersion).toBe(2);
    expect(project.regeneration).toEqual({ kind: "absent" });
    expect(
      captureStaticProjectPolicy({}, build, { kind: "absent" }).regenerationBuildVersion,
    ).toBeNull();
    const v1 = snapshotRegenerationBuildObservation(Object.freeze({ ...build, version: 1 }));

    expect(captureStaticProjectPolicy({}, v1, { kind: "absent" }).regenerationBuildVersion).toBe(1);
  });

  test.each([false, 2_000])("retains a V2 age setting %p", (revalidateAfterMs) => {
    const capture = Object.freeze({
      kind: "present" as const,
      value: Object.freeze({ revalidateAfterMs }),
    });
    const observation = snapshotRegenerationBuildObservation(
      Object.freeze({ ...build, version: 2 as const, capture }),
    );
    const project = captureStaticProjectPolicy({}, observation, { kind: "absent" });

    expect(project.regenerationBuildVersion).toBe(2);
    expect(project.regeneration).toEqual({ kind: "present", value: { revalidateAfterMs } });
  });

  test("rejects an age field in V1 observation data", () => {
    const capture = Object.freeze({
      kind: "present" as const,
      value: Object.freeze({ revalidateAfterMs: false }),
    });

    expect(() =>
      snapshotRegenerationBuildObservation(
        Object.freeze({ ...build, version: 1 as const, capture }),
      ),
    ).toThrow("Unknown regeneration setting");
  });

  test("keeps unavailable and established absence distinct", () => {
    const absent = { kind: "absent" as const };

    expect(captureStaticProjectPolicy({}, { kind: "unavailable" }, absent).regeneration).toEqual({
      kind: "unavailable",
    });
    expect(
      captureStaticProjectPolicy({}, { ...build, capture: { kind: "absent" } }, absent)
        .regeneration,
    ).toEqual({ kind: "absent" });
    const unavailable = captureStaticProjectPolicy(
      {},
      { kind: "unavailable" },
      { kind: "present", value: { regeneration: { publicationRetryLimit: 0 } } },
    );

    expect(unavailable.regeneration).toEqual({ kind: "unavailable" });
    expect(unavailable.deploymentOverrides).toEqual({
      kind: "present",
      value: { regeneration: { publicationRetryLimit: 0 } },
    });
    expect(
      captureStaticProjectPolicy(
        {},
        { ...build, capture: { kind: "absent" } },
        {
          kind: "present",
          value: { regeneration: {} },
        },
      ).regeneration,
    ).toEqual({ kind: "present", value: {} });
  });

  test.each([
    '{"freshness":"retain"}',
    null,
    { unrelated: 1 },
    { freshness: undefined },
    { freshness: "expired" },
    { staleRetentionMs: 0 },
    { regeneration: { publicationRetryLimit: -1 } },
    { regeneration: { deadlineMs: 0 } },
    { regeneration: { revalidateAfterMs: 0 } },
    { regeneration: { revalidateAfterMs: -1 } },
    { regeneration: { revalidateAfterMs: 1.5 } },
    { regeneration: { revalidateAfterMs: Number.MAX_SAFE_INTEGER + 1 } },
    { regeneration: { revalidateAfterMs: true } },
    { regeneration: { extra: 1 } },
  ])("rejects invalid JSON override %p", (value) => {
    expect(() => captureStaticProjectPolicy({}, build, { kind: "present", value })).toThrow();
  });

  test("rejects accessor overrides without invoking the getter", () => {
    let getterCalls = 0;
    const value = {
      get freshness() {
        getterCalls += 1;
        return "retain";
      },
    };

    expect(() => captureStaticProjectPolicy({}, build, { kind: "present", value })).toThrow(
      "Static policy overrides must contain JSON data properties",
    );
    expect(getterCalls).toBe(0);
  });
});
