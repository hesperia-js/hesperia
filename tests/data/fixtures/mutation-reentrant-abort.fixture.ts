import assert from "node:assert/strict";
import { createGraph, createMutation, defineContract } from "aeolia";
import { createContractApi } from "../../../packages/hesperia/src/data/contract.ts";
import { Owner, type RuntimeContext } from "../../../packages/hesperia/src/runtime/owner.ts";

const caller = new AbortController();
const cancellation = new DOMException("Caller cancelled during dispatch.", "AbortError");
const lateFailure = new Error("The mutation operation rejected after cancellation.");
const reported: unknown[] = [];
const onUnhandled = (reason: unknown): void => {
  reported.push(reason);
};
let dispatches = 0;
const mutate = createMutation({
  name: "adapter.reentrant-caller-abort",
  run: () => {
    dispatches++;
    caller.abort(cancellation);
    const response = Promise.reject(lateFailure);

    // oxlint-disable-next-line unicorn/no-thenable -- Exercise SDK adoption of a native Promise with its own then.
    Object.defineProperty(response, "then", { value: response.then.bind(response) });

    return response;
  },
  affects: [],
});
const contract = defineContract({
  namespace: "adapter-reentrant-caller-abort",
  operations: { mutate },
});
const graph = createGraph({ contract });
const context = {
  document: {} as Document,
  container: {} as Element,
  onError: (error: unknown) => {
    throw error;
  },
  warn: () => undefined,
  nextGeneration: 0,
  scheduler: undefined,
} as unknown as RuntimeContext;
const owner = new Owner(context, null, "adapter-test");

process.on("unhandledRejection", onUnhandled);

try {
  owner.commit();

  const task = createContractApi(owner, graph, contract).mutate();
  const run = task.run(undefined, { abortSignal: caller.signal });

  await assert.rejects(Promise.resolve(run), (reason: unknown) => reason === cancellation);
  await Bun.sleep(25);

  assert.equal(dispatches, 1);
  assert.equal(task.status(), "cancelled");
  assert.equal(task.error(), undefined);
  assert.deepEqual(reported, []);
} finally {
  process.off("unhandledRejection", onUnhandled);
  await owner.dispose();
  graph.dispose();
}

console.log("Observed cancellation and checked for unhandled rejection.");
