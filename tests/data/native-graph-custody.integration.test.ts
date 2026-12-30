import { expect, test } from "bun:test";
import { createGraph, createQuery, createStream, defineContract } from "aeolia";
import { createStreamScope } from "aeolia/contract";
import {
  createAdmittedAeoliaGraph,
  readActualGraphConstruction,
  readRecordedAeoliaGraphConstruction,
} from "../../packages/hesperia/src/data/api.ts";
import {
  acquirePhysicalBindingContext,
  acquirePhysicalNativeModuleLifetime,
  acquirePhysicalRequestGraphConstruction,
  bindPhysicalBindingContextRetirement,
  bindPhysicalGraphConstructionUse,
  completePhysicalBindingContext,
  readPhysicalGraphConstructionUse,
} from "../../packages/hesperia/src/runtime/retirement.ts";

test("an admitted graph retains its exact physical ticket and checked use", async () => {
  const module = acquirePhysicalNativeModuleLifetime();
  const ticket = module.acquireGraphConstruction();
  const use = Object.freeze({ id: "native-graph", kind: "graph" as const });
  const otherUse = Object.freeze({ id: "native-graph", kind: "graph" as const });
  const contract = defineContract({ namespace: "native-graph-custody", operations: {} });
  const options = { contract };
  let calls = 0;
  let received: unknown;
  const create = (input: typeof options) => {
    calls++;
    received = input;

    return createGraph(input);
  };

  bindPhysicalGraphConstructionUse(ticket, use);
  expect(() => createAdmittedAeoliaGraph(ticket, create, options, otherUse)).toThrow();
  expect(calls).toBe(0);

  const graph = createAdmittedAeoliaGraph(ticket, create, options, use);
  const receipt = readActualGraphConstruction(graph);

  expect(calls).toBe(1);
  expect(received).toBe(options);
  expect(receipt?.graph).toBe(graph);
  expect(receipt?.contract).toBe(contract);
  expect(receipt?.options).toBe(options);
  expect(receipt?.checkedUse).toBe(use);
  expect(receipt?.construction).toBe(ticket);
  expect(readRecordedAeoliaGraphConstruction(use)).toBe(receipt);
  expect(readRecordedAeoliaGraphConstruction(otherUse)).toBeUndefined();
  expect(readPhysicalGraphConstructionUse(graph)).toBe(use);
  expect(() => createAdmittedAeoliaGraph(ticket, create, options, use)).toThrow();
  expect(calls).toBe(1);

  module.beginClose();
  module.finishAdmission();
  await module.retired;
});

test("an admitted constructor failure remains the module retirement failure", async () => {
  const module = acquirePhysicalNativeModuleLifetime();
  const ticket = module.acquireGraphConstruction();
  const use = Object.freeze({ id: "native-graph-failure", kind: "graph" as const });
  const contract = defineContract({ namespace: "native-graph-failure", operations: {} });
  const failure = new Error("original graph constructor failure");
  let caught: unknown;

  bindPhysicalGraphConstructionUse(ticket, use);

  try {
    createAdmittedAeoliaGraph(
      ticket,
      () => {
        throw failure;
      },
      { contract },
      use,
    );
  } catch (reason) {
    caught = reason;
  }

  expect(caught).toBe(failure);
  expect(readRecordedAeoliaGraphConstruction(use)).toBeUndefined();

  module.beginClose();
  module.finishAdmission();
  await expect(module.retired).rejects.toBe(failure);
});

test("a module Graph joins a scoped iterator return while a sibling request remains live", async () => {
  const module = acquirePhysicalNativeModuleLifetime();
  const ticket = module.acquireGraphConstruction();
  const use = Object.freeze({ id: "native-graph-scoped-stream", kind: "graph" as const });
  const originalReturn = Promise.withResolvers<IteratorResult<number>>();
  const siblingStarted = Promise.withResolvers<void>();
  const siblingValue = Promise.withResolvers<string>();
  let retireChild!: () => void;
  let returnCalls = 0;
  let pulls = 0;
  let returnedToIterator = false;

  const iterator: AsyncIterator<number> = {
    next() {
      pulls++;

      return Promise.resolve({ done: true, value: undefined });
    },
    return() {
      returnCalls++;
      returnedToIterator = this === iterator;

      return originalReturn.promise;
    },
  };
  const stream = createStream({
    name: "module-child-stream",
    key: () => "child",
    open(_input: void): AsyncIterable<number> {
      module.beginClose();
      retireChild();

      return { [Symbol.asyncIterator]: () => iterator };
    },
  });
  const query = createQuery({
    name: "module-sibling-query",
    key: () => "sibling",
    fetch(_input: void) {
      siblingStarted.resolve();

      return siblingValue.promise;
    },
  });
  const contract = defineContract({
    namespace: "native-graph-scoped-stream",
    operations: { stream, query },
  });

  bindPhysicalGraphConstructionUse(ticket, use);

  const graph = createAdmittedAeoliaGraph(ticket, createGraph, { contract }, use);
  const request = module.acquireRequestLifetime();

  request.bind();

  try {
    const childTicket = acquirePhysicalBindingContext(graph);

    if (!childTicket) throw new Error("The module Graph did not issue a scoped lifetime");

    const scope = createStreamScope(graph);

    completePhysicalBindingContext(childTicket, scope);

    const child = bindPhysicalBindingContextRetirement(childTicket, scope);

    expect(child.tracked).toBe(true);

    retireChild = () => child.retire();

    let childRetired = false;
    const childCompletion = child.completion.then(() => {
      childRetired = true;
    });

    void childCompletion.catch(() => undefined);

    const session = scope.bind(stream, graph.api.stream).prepare(undefined);
    const sibling = graph.api.query(undefined);

    await siblingStarted.promise;

    session.activate();

    // The iterator arrives after the scope closes inside open().
    expect(pulls).toBe(0);
    expect(returnCalls).toBe(1);
    expect(returnedToIterator).toBe(true);

    siblingValue.resolve("still live");
    await expect(sibling.ready).resolves.toBe("still live");

    expect(sibling.graph).toBe(graph.id);
    expect(childRetired).toBe(false);

    originalReturn.resolve({ done: true, value: undefined });
    await session.retired;
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(childRetired).toBe(true);
    expect(returnCalls).toBe(1);
    expect(graph.active).toBe(true);
  } finally {
    originalReturn.resolve({ done: true, value: undefined });
    siblingValue.resolve("still live");
    request.beginClose();
    request.finishAdmission();
    module.beginClose();
    module.finishAdmission();
    await module.retired;
  }

  expect(graph.active).toBe(false);
});

test("a request admitted before shutdown joins its late Graph's original read and failed return", async () => {
  const module = acquirePhysicalNativeModuleLifetime();
  const request = module.acquireRequestLifetime();
  const sibling = module.acquireRequestLifetime();
  const abandoned = module.acquireRequestLifetime();
  const originalRead = Promise.withResolvers<IteratorResult<number>>();
  const originalReturn = Promise.withResolvers<IteratorResult<number>>();
  const failure = new Error("original request Graph stream return");
  const moduleOutcomes: unknown[] = [];
  const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
  let reads = 0;
  let returns = 0;
  const returnReceivers: unknown[] = [];
  const iterator: AsyncIterator<number> = {
    next() {
      reads++;

      return originalRead.promise;
    },
    return() {
      returns++;
      returnReceivers.push(this);

      return originalReturn.promise;
    },
  };
  const stream = createStream({
    name: "late-request-graph-stream",
    key: () => "late-stream",
    open(_input: void): AsyncIterable<number> {
      return { [Symbol.asyncIterator]: () => iterator };
    },
  });
  const query = createQuery({
    name: "late-request-graph-sibling",
    key: () => "sibling",
    fetch(_input: void) {
      return Promise.resolve("sibling still live");
    },
  });
  const contract = defineContract({
    namespace: "late-request-graph",
    operations: { stream, query },
  });
  const sharedGraph = createAdmittedAeoliaGraph(module.acquireGraphConstruction(), createGraph, {
    contract,
  });
  let lateGraph: typeof sharedGraph | undefined;

  void module.retired.then(
    () => moduleOutcomes.push(undefined),
    (reason: unknown) => moduleOutcomes.push(reason),
  );
  sibling.bind();

  try {
    module.beginClose();
    expect(() => module.acquireRequestLifetime()).toThrow(
      "The native resource lifetime is closing",
    );
    abandoned.releaseUnbound();
    expect(() => abandoned.bind()).toThrow(
      "A native request reservation binds one actual server lifetime",
    );

    request.bind();

    const ticket = module.acquireGraphConstruction(request);
    const use = Object.freeze({ id: "request-graph-after-close", kind: "graph" as const });

    bindPhysicalGraphConstructionUse(ticket, use);
    lateGraph = createAdmittedAeoliaGraph(ticket, createGraph, { contract }, use);

    expect(lateGraph.active).toBe(true);
    expect(lateGraph.api.stream(undefined).graph).toBe(lateGraph.id);
    expect(reads).toBe(1);
    expect(returns).toBe(0);

    module.finishAdmission();
    expect(() => module.acquireGraphConstruction(request)).toThrow(
      "The native module's original construction horizon has ended",
    );
    expect(lateGraph.active).toBe(true);

    request.beginClose();
    request.finishAdmission();

    expect(lateGraph.active).toBe(false);
    expect(returns).toBe(1);
    expect(returnReceivers[0]).toBe(iterator);
    await expect(sharedGraph.api.query(undefined).ready).resolves.toBe("sibling still live");

    sibling.beginClose();
    sibling.finishAdmission();
    originalReturn.reject(failure);
    await nextTurn();

    expect(sharedGraph.active).toBe(false);
    expect(moduleOutcomes).toHaveLength(0);

    originalRead.resolve({ done: true, value: undefined });
    await nextTurn();

    expect(moduleOutcomes).toHaveLength(1);
    expect(moduleOutcomes[0]).toBe(failure);
    expect(returns).toBe(1);
  } finally {
    originalRead.resolve({ done: true, value: undefined });
    originalReturn.resolve({ done: true, value: undefined });
    abandoned.releaseUnbound();
    request.beginClose();
    request.finishAdmission();
    sibling.beginClose();
    sibling.finishAdmission();
    module.beginClose();
    module.finishAdmission();

    if (lateGraph?.active) lateGraph.dispose();

    if (sharedGraph.active) sharedGraph.dispose();

    await nextTurn();
  }
});

test("independent request Graphs retain both original stream cleanup failures", async () => {
  const module = acquirePhysicalNativeModuleLifetime();
  const left = module.acquireRequestLifetime();
  const right = module.acquireRequestLifetime();
  const leftFailure = new Error("left request stream return");
  const rightFailure = new Error("right request stream return");
  const leftOutcomes: unknown[] = [];
  const rightOutcomes: unknown[] = [];
  const moduleOutcomes: unknown[] = [];
  const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
  const observe = (original: Promise<void>, outcomes: unknown[]) => {
    void original.then(
      () => outcomes.push(undefined),
      (reason: unknown) => outcomes.push(reason),
    );
  };

  const createWork = () => {
    const read = Promise.withResolvers<IteratorResult<number>>();
    const returned = Promise.withResolvers<IteratorResult<number>>();
    const calls = { reads: 0, returns: 0 };
    const iterator: AsyncIterator<number> = {
      next() {
        calls.reads++;

        return read.promise;
      },
      return() {
        calls.returns++;

        return returned.promise;
      },
    };

    return { read, returned, calls, iterator };
  };

  const work = { left: createWork(), right: createWork() };
  const stream = createStream({
    name: "independent-request-stream",
    key: (side: "left" | "right") => side,
    open(side: "left" | "right"): AsyncIterable<number> {
      return { [Symbol.asyncIterator]: () => work[side].iterator };
    },
  });
  const query = createQuery({
    name: "independent-request-query",
    key: () => "query",
    fetch(_input: void) {
      return Promise.resolve("right remains live");
    },
  });
  const contract = defineContract({
    namespace: "independent-request-graphs",
    operations: { stream, query },
  });
  const sourceGraph = createAdmittedAeoliaGraph(module.acquireGraphConstruction(), createGraph, {
    contract,
  });
  const createRequestGraph = (request: typeof left) =>
    createAdmittedAeoliaGraph(
      acquirePhysicalRequestGraphConstruction(request, sourceGraph),
      createGraph,
      {
        contract,
      },
    );
  let leftGraph: ReturnType<typeof createRequestGraph> | undefined;
  let rightGraph: ReturnType<typeof createRequestGraph> | undefined;

  observe(left.retired, leftOutcomes);
  observe(right.retired, rightOutcomes);
  observe(module.retired, moduleOutcomes);
  left.bind();
  right.bind();

  try {
    module.beginClose();

    leftGraph = createRequestGraph(left);
    rightGraph = createRequestGraph(right);

    expect(leftGraph.api.stream("left").graph).toBe(leftGraph.id);
    expect(rightGraph.api.stream("right").graph).toBe(rightGraph.id);
    expect(work.left.calls).toEqual({ reads: 1, returns: 0 });
    expect(work.right.calls).toEqual({ reads: 1, returns: 0 });

    module.finishAdmission();
    left.beginClose();
    left.finishAdmission();

    expect(work.left.calls.returns).toBe(1);
    expect(work.right.calls.returns).toBe(0);
    expect(rightGraph.active).toBe(true);

    // Observe both query outcomes immediately while the other request is retiring.
    const queryOutcomes: (
      | { kind: "fulfilled"; value: unknown }
      | { kind: "rejected"; reason: unknown }
    )[] = [];

    void rightGraph.api.query(undefined).ready.then(
      (value: unknown) => queryOutcomes.push({ kind: "fulfilled", value }),
      (reason: unknown) => queryOutcomes.push({ kind: "rejected", reason }),
    );

    // A rejected return cannot finish the left request while its read is held.
    work.left.returned.reject(leftFailure);
    await nextTurn();

    expect(queryOutcomes).toEqual([{ kind: "fulfilled", value: "right remains live" }]);
    expect(leftOutcomes).toHaveLength(0);
    expect(rightOutcomes).toHaveLength(0);
    expect(moduleOutcomes).toHaveLength(0);
    expect(rightGraph.active).toBe(true);

    work.left.read.resolve({ done: true, value: undefined });
    await nextTurn();

    expect(leftOutcomes).toHaveLength(1);
    expect(leftOutcomes[0]).toBe(leftFailure);
    expect(rightOutcomes).toHaveLength(0);
    expect(moduleOutcomes).toHaveLength(0);
    expect(rightGraph.active).toBe(true);

    right.beginClose();
    right.finishAdmission();

    expect(work.right.calls.returns).toBe(1);

    // The opposite order still waits for the original return.
    work.right.read.resolve({ done: true, value: undefined });
    await nextTurn();

    expect(rightOutcomes).toHaveLength(0);
    expect(moduleOutcomes).toHaveLength(0);

    work.right.returned.reject(rightFailure);
    await nextTurn();

    expect(rightOutcomes).toHaveLength(1);
    expect(rightOutcomes[0]).toBe(rightFailure);
    expect(moduleOutcomes).toHaveLength(1);

    const failure = moduleOutcomes[0];

    expect(failure).toBeInstanceOf(AggregateError);

    if (!(failure instanceof AggregateError)) throw new Error("Expected both request failures");

    expect(failure.errors).toHaveLength(2);
    expect(failure.errors[0]).toBe(leftFailure);
    expect(failure.errors[1]).toBe(rightFailure);
    expect(work.left.calls).toEqual({ reads: 1, returns: 1 });
    expect(work.right.calls).toEqual({ reads: 1, returns: 1 });
  } finally {
    for (const item of Object.values(work)) {
      item.read.resolve({ done: true, value: undefined });
      item.returned.resolve({ done: true, value: undefined });
    }

    left.beginClose();
    left.finishAdmission();
    right.beginClose();
    right.finishAdmission();
    module.beginClose();
    module.finishAdmission();

    if (leftGraph?.active) leftGraph.dispose();
    if (rightGraph?.active) rightGraph.dispose();
    if (sourceGraph.active) sourceGraph.dispose();

    await nextTurn();
  }
});

test("request retirement waits for the original Query after readiness rejects on close", async () => {
  async function within<T>(work: Promise<T>, phase: string): Promise<T> {
    const deadline = Promise.withResolvers<never>();
    const timer = setTimeout(() => deadline.reject(new Error("Query stalled at " + phase)), 1_000);

    try {
      return await Promise.race([work, deadline.promise]);
    } finally {
      clearTimeout(timer);
    }
  }

  const provider = Promise.withResolvers<string>();
  const started = Promise.withResolvers<"started">();
  const signals: AbortSignal[] = [];
  const query = createQuery({
    name: "held-request-query",
    key: () => "held",
    fetch(_input: void, { abortSignal }) {
      signals.push(abortSignal);
      started.resolve("started");
      return provider.promise;
    },
  });
  const contract = defineContract({ namespace: "held-request-graph", operations: { query } });
  const module = acquirePhysicalNativeModuleLifetime();
  const request = module.acquireRequestLifetime();
  const retired: string[] = [];
  const failures: unknown[] = [];
  const retain = (reason: unknown) => {
    if (!failures.some((previous) => Object.is(previous, reason))) failures.push(reason);
  };
  const observe = (name: string, original: Promise<void>) =>
    original.then(
      () => retired.push(name),
      (reason: unknown) => {
        retired.push(name);
        retain(reason);
      },
    );
  const joined = Promise.all([
    observe("request", request.retired),
    observe("module", module.retired),
  ]);

  try {
    const source = createAdmittedAeoliaGraph(module.acquireGraphConstruction(), createGraph, {
      contract,
    });

    expect(() => acquirePhysicalRequestGraphConstruction(request, source)).toThrow(
      "Native request resources require the actual live bound session",
    );
    request.bind();
    const graph = createAdmittedAeoliaGraph(
      acquirePhysicalRequestGraphConstruction(request, source),
      createGraph,
      { contract },
    );

    expect(() => acquirePhysicalRequestGraphConstruction(request, graph)).toThrow(
      "A native request Graph requires its same-parent recorded source Graph",
    );
    const readiness = graph.api.query(undefined).ready.then(
      (value) => ({ value }),
      (reason: unknown) => ({ reason }),
    );
    const early = await within(Promise.race([started.promise, readiness]), "provider start");

    if (early !== "started") {
      if ("reason" in early) throw early.reason;
      throw new Error("Query readiness fulfilled before the provider started");
    }

    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(false);
    module.beginClose();
    expect(graph.active).toBe(true);
    expect(signals[0]!.aborted).toBe(false);
    request.beginClose();
    expect(() => module.acquireGraphConstruction(request)).toThrow(
      "A module Graph continuation requires its original live request reservation",
    );
    request.finishAdmission();
    module.finishAdmission();

    expect(await within(readiness, "readiness")).toMatchObject({ reason: { kind: "disposed" } });
    expect(signals[0]!.aborted).toBe(true);
    expect(graph.active).toBe(false);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(retired).toEqual([]);
    expect(source.active).toBe(true);

    // The provider can finish after cancellation. Only cleanup failures reject retirement.
    provider.reject(new Error("late request provider rejection"));
    await within(joined, "retirement");
    expect(retired).toEqual(["request", "module"]);
    expect(source.active).toBe(false);
    expect(signals).toHaveLength(1);
  } catch (reason) {
    const repeated = failures.findIndex((failure) => Object.is(failure, reason));

    if (repeated !== -1) failures.splice(repeated, 1);
    failures.unshift(reason);
    provider.resolve("release");

    for (const close of [
      () => request.beginClose(),
      () => request.finishAdmission(),
      () => module.beginClose(),
      () => module.finishAdmission(),
    ]) {
      try {
        close();
      } catch (cleanup) {
        retain(cleanup);
      }
    }

    await within(joined, "cleanup").catch(retain);
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Request Query retirement failed", { cause: failures[0] });
});
