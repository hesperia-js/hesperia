import type { ResolvedProgressivePolicyV1 } from "hesperia/runtime";

export type { ResolvedProgressivePolicyV1 } from "hesperia/runtime";

/**
 * @internal Initial Node/Bun engineering defaults, captured with the resolved delivery plan.
 * These values are not measured workload limits or a bound on peak rendering/encoder memory.
 * They supply no renderer, transport, profile-availability, or retirement capability.
 * Ordinary demand backpressure does not select an overflow or a late delivery-mode fallback.
 */
export const nativeProgressivePolicyV1: ResolvedProgressivePolicyV1 = Object.freeze({
  version: 1,
  identity: "hesperia.progressive/native/1",
  revision: 1,
  maxBoundaryCount: 64,
  maxBoundaryBytes: 262_144,
  maxQueuedBytes: 1_048_576,
  maxQueuedEvents: 128,
  maxFrameBytes: 1_048_576,
  maxRegionNodes: 4_096,
  maxRegionTextBytes: 131_072,
});

const limitFields = [
  "maxBoundaryCount",
  "maxBoundaryBytes",
  "maxQueuedBytes",
  "maxQueuedEvents",
  "maxFrameBytes",
  "maxRegionNodes",
  "maxRegionTextBytes",
] as const;
const policyFields = ["version", "identity", "revision", ...limitFields] as const;

/**
 * Snapshot the complete captured policy using own data fields, with no missing-value defaults.
 * @param value - Captured policy data, before asynchronous inventory verification.
 * @returns A fresh frozen policy matching the selected immutable native profile revision.
 * @throws {TypeError} For accessors, unexpected or missing fields, invalid positive safe integers,
 * unsupported policy identity/version, or values that differ from the selected revision.
 * @internal
 */
export function snapshotProgressivePolicy(value: unknown): ResolvedProgressivePolicyV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("progressivePolicy must be an own-data record");

  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);

  if (
    keys.length !== policyFields.length ||
    keys.some((key) => !policyFields.some((field) => field === key)) ||
    policyFields.some((key) => !descriptors[key] || !("value" in descriptors[key]!))
  )
    throw new TypeError("progressivePolicy must contain exactly its own data fields");

  if (
    descriptors.version!.value !== nativeProgressivePolicyV1.version ||
    descriptors.identity!.value !== nativeProgressivePolicyV1.identity ||
    descriptors.revision!.value !== nativeProgressivePolicyV1.revision
  )
    throw new TypeError("progressivePolicy has an unsupported version, identity or revision");

  const limit = (key: (typeof limitFields)[number]): number => {
    const scalar: unknown = descriptors[key]!.value;

    if (typeof scalar !== "number" || !Number.isSafeInteger(scalar) || scalar <= 0)
      throw new TypeError(`progressivePolicy.${key} must be a positive safe integer`);

    return scalar;
  };
  const policy: ResolvedProgressivePolicyV1 = Object.freeze({
    version: nativeProgressivePolicyV1.version,
    identity: nativeProgressivePolicyV1.identity,
    revision: nativeProgressivePolicyV1.revision,
    maxBoundaryCount: limit("maxBoundaryCount"),
    maxBoundaryBytes: limit("maxBoundaryBytes"),
    maxQueuedBytes: limit("maxQueuedBytes"),
    maxQueuedEvents: limit("maxQueuedEvents"),
    maxFrameBytes: limit("maxFrameBytes"),
    maxRegionNodes: limit("maxRegionNodes"),
    maxRegionTextBytes: limit("maxRegionTextBytes"),
  });

  assertProgressivePolicyMatchesProfile(policy, nativeProgressivePolicyV1);

  return policy;
}

/**
 * Compare all captured policy fields with the actual selected deployment-profile authority.
 * @param policy - Fully snapshotted captured policy.
 * @param profile - Actual immutable policy of the selected implemented profile.
 * @throws {TypeError} If any policy field differs; comparison does not authorize availability.
 * @internal
 */
export function assertProgressivePolicyMatchesProfile(
  policy: ResolvedProgressivePolicyV1,
  profile: ResolvedProgressivePolicyV1,
): void {
  if (policyFields.some((key) => policy[key] !== profile[key]))
    throw new TypeError("progressivePolicy does not match the selected deployment profile");
}
