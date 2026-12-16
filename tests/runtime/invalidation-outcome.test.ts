import { expect, test } from "bun:test";
import { InvalidationError } from "../../packages/hesperia/src/server.ts";
import { projectInvalidationOutcome } from "../../packages/hesperia/src/runtime/invalidation-outcome.ts";
import type { FrozenOutcomeSet } from "../../packages/hesperia/src/runtime/static-authority-types.ts";

test("projects retained step states without exposing provider evidence", () => {
  const retained: FrozenOutcomeSet = {
    operationId: "operation",
    attemptId: "attempt",
    outcome: {
      phase: "initial",
      attemptId: "attempt",
      settledAt: { epochMs: 1234, observationId: "private-clock" },
      state: "confirmed-failure",
      exactSteps: ["confirmed", "pending"],
    },
    rows: [
      {
        stepId: "confirmed",
        state: "confirmed-success",
        exactReceipt: {
          kind: "provider-receipt",
          objectKey: "private",
          digest: "digest",
          byteLength: 1,
        },
        exactObservation: null,
      },
      { stepId: "pending", state: "unknown", exactReceipt: null, exactObservation: null },
    ],
  };
  const outcome = projectInvalidationOutcome(retained);

  expect(outcome).toEqual({
    attemptId: "attempt",
    status: "failure",
    settledAt: 1234,
    steps: [
      { stepId: "confirmed", status: "success" },
      { stepId: "pending", status: "unknown" },
    ],
  });
  const originalCause = new Error("original provider failure");
  const failure = new InvalidationError(outcome, originalCause);

  expect(failure.outcome).toBe(outcome);
  expect(failure.cause).toBe(originalCause);
});
