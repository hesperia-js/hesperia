import { AsyncLocalStorage } from "node:async_hooks";
import {
  invokeScopedInvalidation,
  type BoundServerExecution,
  type ScopedInvalidationInput,
  type ServerProducerOperation,
} from "./native-owner.ts";

const selectedExecution = new AsyncLocalStorage<BoundServerExecution>();

/** @internal Select the validated execution for this server-only callback. */
export function runSelectedServerScope<Result>(
  execution: BoundServerExecution,
  callback: () => Result,
): Result {
  return selectedExecution.run(execution, callback);
}

/** @internal Preserve the fixed producer operation for the server entry to map. */
export function invalidateSelectedServerScope(
  input: ScopedInvalidationInput,
): ServerProducerOperation {
  const execution = selectedExecution.getStore();

  if (execution === undefined)
    throw new TypeError("A scoped invalidation requires an active server scope");

  return invokeScopedInvalidation(execution, input);
}
