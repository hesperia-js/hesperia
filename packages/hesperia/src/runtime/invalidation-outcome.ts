import type { FrozenOutcome, FrozenOutcomeSet } from "./static-authority-types.ts";

export type InvalidationStatus = "success" | "failure" | "unknown" | "timed-out";

export interface InvalidationOutcome {
  readonly attemptId: string;
  readonly status: InvalidationStatus;
  /** Settlement time in Unix epoch milliseconds. */
  readonly settledAt: number;
  readonly steps: readonly {
    readonly stepId: string;
    readonly status: InvalidationStatus;
  }[];
}

export class InvalidationError extends Error {
  readonly outcome: InvalidationOutcome;

  constructor(outcome: InvalidationOutcome, cause?: unknown) {
    super("Invalidation did not complete successfully", { cause });
    this.name = "InvalidationError";
    this.outcome = outcome;
  }
}

function publicStatus(state: FrozenOutcome["state"]): InvalidationStatus {
  switch (state) {
    case "confirmed-success":
      return "success";
    case "confirmed-failure":
      return "failure";
    case "unknown":
      return "unknown";
    case "timed-out":
      return "timed-out";
  }
}

/** @internal Project a verified retained outcome without exposing provider references. */
export function projectInvalidationOutcome(value: FrozenOutcomeSet): InvalidationOutcome {
  return {
    attemptId: value.outcome.attemptId,
    status: publicStatus(value.outcome.state),
    settledAt: value.outcome.settledAt.epochMs,
    steps: value.rows.map((row) => ({ stepId: row.stepId, status: publicStatus(row.state) })),
  };
}
