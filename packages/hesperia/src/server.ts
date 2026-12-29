import { runWithServerScope, type BoundServerExecution } from "./runtime/native-owner.ts";
import { runSelectedServerScope } from "./runtime/server-scope.ts";

/**
 * Run a callback in the scope of a configured server execution.
 *
 * Use this only with the genuine execution handle supplied by a Hesperia native
 * server integration. This function does not create or configure an execution.
 *
 * The call is synchronous and returns the callback result unchanged. If the
 * callback returns a promise or thenable, this function returns that same value.
 * Async continuations created by the callback retain the selected scope across
 * awaits.
 *
 * @typeParam T - The callback return type.
 * @param execution - The genuine configured execution supplied by the host.
 * @param callback - The operation to run in that execution scope.
 * @returns The exact value returned by `callback`.
 * @throws If the runtime rejects `execution` before invoking `callback`, or if
 * `callback` throws synchronously. The value thrown by the callback escapes unchanged.
 */
export function withScope<T>(execution: BoundServerExecution, callback: () => T): T {
  return runWithServerScope(
    execution,
    typeof callback === "function" ? () => runSelectedServerScope(execution, callback) : callback,
  );
}

export { InvalidationError } from "./runtime/invalidation-outcome.ts";
export type { InvalidationOutcome, InvalidationStatus } from "./runtime/invalidation-outcome.ts";
