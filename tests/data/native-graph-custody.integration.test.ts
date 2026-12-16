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
