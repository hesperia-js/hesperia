import type { StandardSchemaV1 } from "@standard-schema/spec";

class OperationValidationError extends Error {
  readonly issues: StandardSchemaV1.FailureResult["issues"];

  constructor(issues: StandardSchemaV1.FailureResult["issues"]) {
    super("Operation value did not satisfy its schema");

    this.name = "OperationValidationError";
    this.issues = issues;
  }
}

/**
 * Require the transformed value from a completed Standard Schema result.
 *
 * Schema execution and async settlement remain the caller's responsibility;
 * this helper only converts the settled result to the operation value. On
 * failure, the provider's original readonly issues and paths remain attached
 * to an ordinary internal Error. No raw input is retained.
 *
 * @param result - The settled Standard Schema result for one operation value.
 * @param assertCurrent - Optional authority check before and after reading the result.
 * @returns The provider's transformed value, unchanged.
 * @throws An ordinary Error carrying the exact readonly issue array when the
 * result contains validation issues.
 */
export function requireOperationValue<Output>(
  result: StandardSchemaV1.Result<Output>,
  assertCurrent?: () => void,
): Output {
  assertCurrent?.();
  const issues = result.issues;

  assertCurrent?.();

  if (issues !== undefined) throw new OperationValidationError(issues);

  const value = result.value;

  assertCurrent?.();

  return value;
}
