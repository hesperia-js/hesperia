import type { Route } from "hesperia/routing";

/** @internal Verified build observation; it does not establish deployed settings. */
export type RegenerationBuildObservation =
  | { readonly kind: "unavailable"; readonly version?: 1 | 2 }
  | {
      readonly kind: "build-observed";
      readonly version?: 1 | 2;
      readonly configurationKind: "default" | "json" | "typescript";
      readonly configurationSourceDigest: string | null;
      readonly capture:
        | { readonly kind: "absent" }
        | { readonly kind: "present"; readonly value: Route.RegenerationSettings };
    };

/** Authored settings captured from one selected static route configuration. */
export type StaticRouteSettings = Readonly<{
  freshness?: "revoke" | "retain";
  staleRetentionMs?: number;
  regeneration?: Route.RegenerationSettings;
}>;

/** @internal Local startup capture, before revision-policy admission. */
export type StaticProjectPolicyCapture = Readonly<{
  /** Verified capture version, or null when the legacy observation did not carry one. */
  regenerationBuildVersion: 1 | 2 | null;
  freshness?: "revoke" | "retain";
  staleRetentionMs?: number;
  regeneration:
    | { readonly kind: "unavailable" }
    | { readonly kind: "absent" }
    | { readonly kind: "present"; readonly value: Route.RegenerationSettings };
  deploymentOverrides:
    | { readonly kind: "absent" }
    | { readonly kind: "present"; readonly value: StaticRouteSettings };
}>;

/** @internal Capture the own regeneration group without resolving inherited settings. */
export function captureRegenerationSettings(
  source: object,
  version: 1 | 2 = 2,
): Route.RegenerationSettings | undefined {
  const group = Object.getOwnPropertyDescriptor(source, "regeneration");

  if (!group) {
    if ("regeneration" in source) throw new TypeError("regeneration must be an own data property");
    return undefined;
  }

  if (!("value" in group)) throw new TypeError("regeneration must be an own data property");
  const value: unknown = group.value;

  if (value === undefined) return undefined;

  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("regeneration must contain an object");

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError("regeneration must contain a plain data object");

  const settings: {
    deadlineMs?: number;
    publicationRetryLimit?: number;
    revalidateAfterMs?: number | false;
  } = {};

  for (const key of Reflect.ownKeys(value)) {
    if (key !== "deadlineMs" && key !== "publicationRetryLimit" && key !== "revalidateAfterMs")
      throw new TypeError("Unknown regeneration setting: " + String(key));

    if (version === 1 && key === "revalidateAfterMs")
      throw new TypeError("Unknown regeneration setting: " + key);

    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor))
      throw new TypeError("regeneration." + key + " must be an own data property");

    const field: unknown = descriptor.value;

    if (field === undefined) continue;

    if (key === "revalidateAfterMs" && field === false) {
      settings.revalidateAfterMs = false;
      continue;
    }

    const minimum = key === "publicationRetryLimit" ? 0 : 1;

    if (typeof field !== "number" || !Number.isSafeInteger(field) || field < minimum)
      throw new TypeError("regeneration." + key + " must be a safe integer of at least " + minimum);

    settings[key] = field === 0 ? 0 : field;
  }

  const knownKeys =
    version === 1
      ? (["deadlineMs", "publicationRetryLimit"] as const)
      : (["deadlineMs", "publicationRetryLimit", "revalidateAfterMs"] as const);

  for (const key of knownKeys)
    if (!Object.hasOwn(value, key) && key in value)
      throw new TypeError("regeneration." + key + " must be an own data property");

  return Object.freeze(settings);
}

/** @internal Capture the authored group with the age-aware validator. */
export function captureRegenerationBuildSettingsV2(source: object): Readonly<{
  version: 2;
  capture:
    | { readonly kind: "absent" }
    | { readonly kind: "present"; readonly value: Route.RegenerationSettings };
}> {
  const settings = captureRegenerationSettings(source);

  return Object.freeze({
    version: 2 as const,
    capture:
      settings === undefined
        ? Object.freeze({ kind: "absent" as const })
        : Object.freeze({ kind: "present" as const, value: settings }),
  });
}

/** @internal Retain the generated build observation without treating it as deployed policy. */
export function snapshotRegenerationBuildObservation(value: unknown): RegenerationBuildObservation {
  if (value === undefined) return Object.freeze({ kind: "unavailable" });
  const read = (input: unknown, keys: readonly string[]): Record<string, unknown> => {
    if (
      input === null ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      !Object.isFrozen(input)
    )
      throw new TypeError("Regeneration build observation must be frozen data");

    const actual = Reflect.ownKeys(input);

    if (
      actual.length !== keys.length ||
      actual.some((key) => typeof key !== "string" || !keys.includes(key)) ||
      keys.some((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(input, key);

        return !descriptor || !("value" in descriptor) || !descriptor.enumerable;
      })
    )
      throw new TypeError("Regeneration build observation has an invalid shape");

    return input as Record<string, unknown>;
  };
  const kindOf = (input: unknown): unknown => {
    if (input === null || typeof input !== "object") return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(input, "kind");

    return descriptor && "value" in descriptor ? descriptor.value : undefined;
  };
  const versioned = value !== null && typeof value === "object" && Object.hasOwn(value, "version");
  const keys =
    kindOf(value) === "unavailable"
      ? ["kind"]
      : ["kind", "configurationKind", "configurationSourceDigest", "capture"];
  const record = read(value, versioned ? [...keys, "version"] : keys);

  if (versioned && record.version !== 1 && record.version !== 2)
    throw new TypeError("Regeneration build observation has an unsupported version");

  const version = record.version === 1 || record.version === 2 ? record.version : undefined;

  if (record.kind === "unavailable")
    return Object.freeze({ kind: "unavailable", ...(version === undefined ? {} : { version }) });

  if (
    record.kind !== "build-observed" ||
    (record.configurationKind !== "default" &&
      record.configurationKind !== "json" &&
      record.configurationKind !== "typescript") ||
    (record.configurationKind === "default"
      ? record.configurationSourceDigest !== null
      : typeof record.configurationSourceDigest !== "string" ||
        !/^[0-9a-f]{64}$/u.test(record.configurationSourceDigest))
  )
    throw new TypeError("Regeneration build observation has invalid source provenance");

  const configurationSourceDigest = record.configurationSourceDigest;

  if (configurationSourceDigest !== null && typeof configurationSourceDigest !== "string")
    throw new TypeError("Regeneration build observation has invalid source provenance");

  const captureKind = kindOf(record.capture);
  const captured = read(record.capture, captureKind === "present" ? ["kind", "value"] : ["kind"]);

  if (captured.kind === "absent")
    return Object.freeze({
      kind: "build-observed",
      ...(version === undefined ? {} : { version }),
      configurationKind: record.configurationKind,
      configurationSourceDigest,
      capture: Object.freeze({ kind: "absent" }),
    });

  if (captured.kind !== "present" || record.configurationKind === "default")
    throw new TypeError("Regeneration build observation has an invalid capture");

  if (!Object.isFrozen(captured.value))
    throw new TypeError("Regeneration build settings must be frozen");

  const settings = captureRegenerationSettings(
    { regeneration: captured.value },
    version === 2 ? 2 : 1,
  );

  if (!settings) throw new TypeError("Regeneration build observation has no captured settings");
  return Object.freeze({
    kind: "build-observed",
    ...(version === undefined ? {} : { version }),
    configurationKind: record.configurationKind,
    configurationSourceDigest,
    capture: Object.freeze({ kind: "present", value: settings }),
  });
}

/** Capture validated own data without invoking unrelated route configuration properties. */
export function captureStaticRouteSettings(configuration: object): StaticRouteSettings {
  const freshness = Object.getOwnPropertyDescriptor(configuration, "freshness");
  const retention = Object.getOwnPropertyDescriptor(configuration, "staleRetentionMs");
  const regeneration = captureRegenerationSettings(configuration);

  if (freshness && !("value" in freshness))
    throw new TypeError("Route freshness must be an own data property");

  if (retention && !("value" in retention))
    throw new TypeError("Route staleRetentionMs must be an own data property");

  const choice: unknown = freshness?.value;
  const window: unknown = retention?.value;

  if (choice !== undefined && choice !== "revoke" && choice !== "retain")
    throw new TypeError('Route freshness must be "revoke" or "retain"');

  if (
    window !== undefined &&
    (typeof window !== "number" || !Number.isSafeInteger(window) || window < 1)
  )
    throw new TypeError("Route staleRetentionMs must be a positive safe integer in milliseconds");

  return Object.freeze({
    ...(choice === undefined ? {} : { freshness: choice }),
    ...(window === undefined ? {} : { staleRetentionMs: window }),
    ...(regeneration === undefined ? {} : { regeneration }),
  });
}

/** @internal Merge checked build defaults and a deployed JSON override without admitting policy. */
export function captureStaticProjectPolicy(
  defaults: Pick<StaticRouteSettings, "freshness" | "staleRetentionMs">,
  build: RegenerationBuildObservation,
  deployed: { readonly kind: "absent" } | { readonly kind: "present"; readonly value: unknown },
): StaticProjectPolicyCapture {
  let overrides: StaticRouteSettings | undefined;

  if (deployed.kind === "present") {
    const checkObject = (value: unknown, keys: readonly string[]): object => {
      if (value === null || typeof value !== "object" || Array.isArray(value))
        throw new TypeError("Static policy overrides must contain JSON objects");

      const prototype = Object.getPrototypeOf(value);

      if (prototype !== Object.prototype && prototype !== null)
        throw new TypeError("Static policy overrides must contain plain JSON objects");

      for (const key of Reflect.ownKeys(value)) {
        if (typeof key !== "string" || !keys.includes(key))
          throw new TypeError("Unknown static policy override: " + String(key));

        const field = Object.getOwnPropertyDescriptor(value, key);

        if (!field || !("value" in field) || !field.enumerable || field.value === undefined)
          throw new TypeError("Static policy overrides must contain JSON data properties");
      }

      return value;
    };
    const value = checkObject(deployed.value, ["freshness", "staleRetentionMs", "regeneration"]);
    const group = Object.getOwnPropertyDescriptor(value, "regeneration");

    if (group && "value" in group)
      checkObject(group.value, ["deadlineMs", "publicationRetryLimit", "revalidateAfterMs"]);

    overrides = captureStaticRouteSettings(value);
  }

  const base = build.kind === "build-observed" ? build.capture : undefined;
  const regeneration =
    base === undefined
      ? Object.freeze({ kind: "unavailable" as const })
      : base.kind === "absent" && overrides?.regeneration === undefined
        ? Object.freeze({ kind: "absent" as const })
        : Object.freeze({
            kind: "present" as const,
            value: Object.freeze({
              ...(base.kind === "present" ? base.value : {}),
              ...overrides?.regeneration,
            }),
          });
  const freshness = overrides?.freshness ?? defaults.freshness;
  const staleRetentionMs = overrides?.staleRetentionMs ?? defaults.staleRetentionMs;

  return Object.freeze({
    regenerationBuildVersion: build.version ?? null,
    ...(freshness === undefined ? {} : { freshness }),
    ...(staleRetentionMs === undefined ? {} : { staleRetentionMs }),
    regeneration,
    deploymentOverrides:
      overrides === undefined
        ? Object.freeze({ kind: "absent" as const })
        : Object.freeze({ kind: "present" as const, value: overrides }),
  });
}
