import type { FreshnessChoice, ResolvedInvalidationBudgets } from "hesperia/runtime";

export type CloudflareGeneratedInvalidationPolicy = Readonly<{
  freshness?: "revoke" | "retain";
  invalidationFreshness?: FreshnessChoice;
  invalidationBudgets: ResolvedInvalidationBudgets;
  staleRetentionMs?: number;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function captureCloudflareGeneratedInvalidationPolicy(
  value: CloudflareGeneratedInvalidationPolicy,
): CloudflareGeneratedInvalidationPolicy {
  const frozenFields = (input: unknown, fields: readonly string[]): boolean =>
    isRecord(input) &&
    Object.isFrozen(input) &&
    Reflect.ownKeys(input).length === fields.length &&
    fields.every((field) => {
      const descriptor = Object.getOwnPropertyDescriptor(input, field);

      return descriptor !== undefined && "value" in descriptor;
    });

  if (
    !isRecord(value) ||
    !frozenFields(value, [
      "invalidationBudgets",
      ...(Object.hasOwn(value, "freshness") ? ["freshness"] : []),
      ...(Object.hasOwn(value, "invalidationFreshness") ? ["invalidationFreshness"] : []),
      ...(Object.hasOwn(value, "staleRetentionMs") ? ["staleRetentionMs"] : []),
    ])
  )
    throw new TypeError("Cloudflare generated invalidation policy is unavailable");

  const choiceDescriptor = Object.getOwnPropertyDescriptor(value, "freshness");
  const choice: unknown =
    choiceDescriptor && "value" in choiceDescriptor ? choiceDescriptor.value : undefined;
  const freshnessDescriptor = Object.getOwnPropertyDescriptor(value, "invalidationFreshness");
  const freshness: unknown =
    freshnessDescriptor && "value" in freshnessDescriptor ? freshnessDescriptor.value : undefined;
  const retentionDescriptor = Object.getOwnPropertyDescriptor(value, "staleRetentionMs");
  const staleRetentionMs: unknown =
    retentionDescriptor && "value" in retentionDescriptor ? retentionDescriptor.value : undefined;
  const modeDescriptor = isRecord(freshness)
    ? Object.getOwnPropertyDescriptor(freshness, "mode")
    : undefined;
  const mode = modeDescriptor && "value" in modeDescriptor ? modeDescriptor.value : undefined;

  if (
    !frozenFields(value.invalidationBudgets, [
      "initialDeadlineMs",
      "recoveryAttemptMs",
      "recoveryAdmissionRetentionMs",
      "latestLookupGraceMs",
    ]) ||
    (choiceDescriptor !== undefined && choice === undefined) ||
    (retentionDescriptor !== undefined && staleRetentionMs === undefined) ||
    (choice !== undefined && choice !== "revoke" && choice !== "retain") ||
    (staleRetentionMs !== undefined &&
      (typeof staleRetentionMs !== "number" ||
        !Number.isSafeInteger(staleRetentionMs) ||
        staleRetentionMs < 1)) ||
    (choice === "retain" && staleRetentionMs === undefined
      ? freshnessDescriptor !== undefined
      : !frozenFields(
          freshness,
          choice === "retain" ? ["mode", "finiteStaleWindowMs"] : ["mode"],
        ) ||
        mode !== (choice === "retain" ? "retain-old" : "revoke") ||
        (choice === "retain" &&
          (!isRecord(freshness) || freshness.finiteStaleWindowMs !== staleRetentionMs)))
  )
    throw new TypeError("Cloudflare generated invalidation policy is unavailable");

  const budgets = value.invalidationBudgets;

  if (
    !Number.isSafeInteger(budgets.initialDeadlineMs) ||
    budgets.initialDeadlineMs < 1 ||
    !Number.isSafeInteger(budgets.recoveryAttemptMs) ||
    budgets.recoveryAttemptMs < 1 ||
    !Number.isSafeInteger(budgets.recoveryAdmissionRetentionMs) ||
    budgets.recoveryAdmissionRetentionMs < 1 ||
    !Number.isSafeInteger(budgets.latestLookupGraceMs) ||
    budgets.latestLookupGraceMs < 0
  )
    throw new TypeError("Cloudflare generated invalidation budgets are invalid");

  return Object.freeze({
    ...(choice === undefined ? {} : { freshness: choice as "revoke" | "retain" }),
    ...(freshness === undefined
      ? {}
      : { invalidationFreshness: Object.freeze({ ...(freshness as FreshnessChoice) }) }),
    ...(staleRetentionMs === undefined ? {} : { staleRetentionMs: staleRetentionMs as number }),
    invalidationBudgets: Object.freeze({
      initialDeadlineMs: budgets.initialDeadlineMs,
      recoveryAttemptMs: budgets.recoveryAttemptMs,
      recoveryAdmissionRetentionMs: budgets.recoveryAdmissionRetentionMs,
      latestLookupGraceMs: budgets.latestLookupGraceMs,
    }),
  });
}
