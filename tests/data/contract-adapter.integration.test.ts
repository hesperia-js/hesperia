import { afterEach, expect, spyOn, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import {
  affects,
  computed,
  createGraph,
  createMutation,
  createQuery,
  createStore,
  createStream,
  defineContract,
  observeQueryProgress,
  subscribe,
  type OperationDefinition,
  type QueryStore,
  type StoreOptions,
} from "aeolia";
import { testBackend } from "aeolia/testing";
import { bindImported, markImportedApi } from "../../packages/hesperia/src/data/api.ts";
import { queryOptions, reset, withAeolia } from "../../packages/hesperia/src/aeolia/index.ts";
import { createContractApi } from "../../packages/hesperia/src/data/contract.ts";
import { createClient } from "../../packages/hesperia/src/client.ts";
import {
  bootstrapDataBindingRoot,
  createDataApplication,
  createDataSecurityPartition,
} from "../../packages/hesperia/src/data/environment.ts";
import {
  registerNativeQueryObservation,
  registerNativeQueryProfile,
  type NativeObservationReceiver,
} from "../../packages/hesperia/src/data/native-observation.ts";
import { createRuntimeRoot } from "../../packages/hesperia/src/runtime/dom.ts";
import type { ValidationQueryView } from "../../packages/hesperia/src/data/types.ts";
import { Owner, type RuntimeContext } from "../../packages/hesperia/src/runtime/owner.ts";
import {
  createNativeOperationPolicy,
  type NativeOperationPolicy,
} from "../../packages/hesperia/src/validation/native-operation.ts";
import type { StandardSchemaV1 } from "@standard-schema/spec";

const owners: Owner[] = [];

afterEach(() => {
  for (const owner of owners.splice(0)) owner.dispose();
});

function makeOwner(): Owner {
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

  owners.push(owner);

  return owner;
}

function validatedQuery(schema: StandardSchemaV1<unknown, string>) {
  const backend = testBackend();
  const respond = backend.respond<string, string>("adapter.validation-custody");
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const query = createQuery({
    name: "adapter.validation-custody",
    key: (input: string) => `validation-custody/${input}`,
    fetch: (input: string, options) => {
      const result = respond(input, options);

      markStarted();

      return result;
    },
  });
  const contract = defineContract({
    namespace: "adapter-validation-custody",
    operations: { query },
  });
  const graph = createGraph({ contract });
  const owner = makeOwner();
  const policy = createNativeOperationPolicy((input) => ({
    input,
    schemas: { input: schema },
    replace: (value) => value,
  }));
  const marker = markImportedApi(graph, contract, (bound) => bound, new Map([[query, policy]]));
  const api = bindImported(owner, marker) as typeof marker;

  return { api, backend, graph, owner, started };
}

test("synchronous input validation acquires the transformed query immediately", async () => {
  let calls = 0;
  const schema: StandardSchemaV1<unknown, string> = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (input) => {
        calls++;
        return { value: String(input).toUpperCase() };
      },
    },
  };
  const { api, backend, graph, owner } = validatedQuery(schema);

  try {
    const query = api.query("abc");

    expect(calls).toBe(1);
    expect(query.key).toBeDefined();
    expect(backend.calls).toHaveLength(1);
    expect(backend.calls[0]?.input).toBe("ABC");
    backend.resolve(backend.calls[0]!, "done");
    await expect(query.ready).resolves.toBe("done");
  } finally {
    await owner.dispose();
    graph.dispose();
  }
});

test("asynchronous input validation acquires only after the transformed value is ready", async () => {
  let finish!: (value: StandardSchemaV1.Result<string>) => void;
  const schema: StandardSchemaV1<unknown, string> = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    },
  };
  const { api, backend, graph, owner, started } = validatedQuery(schema);

  try {
    const query = api.query("abc");
    const ready = query.ready;

    expect(query.key).toBeUndefined();
    expect(backend.calls).toHaveLength(0);
    finish({ value: "ABC" });

    await started;
    expect(backend.calls).toHaveLength(1);
    expect(backend.calls[0]?.input).toBe("ABC");
    backend.resolve(backend.calls[0]!, "done");
    await expect(ready).resolves.toBe("done");
  } finally {
    await owner.dispose();
    graph.dispose();
  }
});

test("query cancellation joins the original asynchronous input validation", async () => {
  let finish!: (value: StandardSchemaV1.Result<string>) => void;
  const schema: StandardSchemaV1<unknown, string> = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    },
  };
  const { api, backend, graph, owner } = validatedQuery(schema);
  const reason = new Error("owner cancelled");
  const query = api.query("abc");
  const ready = query.ready;
  let retired = false;
  const retirement = owner.dispose(reason).then(() => {
    retired = true;
  });

  await expect(ready).rejects.toBe(reason);
  await Promise.resolve();
  expect(retired).toBe(false);
  expect(backend.calls).toHaveLength(0);

  finish({ value: "ABC" });
  await retirement;
  expect(backend.calls).toHaveLength(0);
  graph.dispose();
});

test("an asynchronous validator rejection preserves its cause without dispatch", async () => {
  const cause = new Error("validator rejected");
  const schema: StandardSchemaV1<unknown, string> = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: () => Promise.reject(cause),
    },
  };
  const { api, backend, graph, owner } = validatedQuery(schema);

  try {
    await expect(api.query("abc").ready).rejects.toBe(cause);
    expect(backend.calls).toHaveLength(0);
  } finally {
    await owner.dispose();
    graph.dispose();
  }
});

for (const property of ["then", "constructor"] as const) {
  test(`validation ${property} failure reports incomplete owner retirement`, async () => {
    let finish!: (value: StandardSchemaV1.Result<string>) => void;
    const original = new Promise<StandardSchemaV1.Result<string>>((resolve) => {
      finish = resolve;
    });
    const cause = new Error("validation then access failed");

    Object.defineProperty(original, property, {
      configurable: true,
      get: () => {
        throw cause;
      },
    });

    const schema: StandardSchemaV1<unknown, string> = {
      "~standard": { version: 1, vendor: "test", validate: () => original },
    };
    const { api, backend, graph, owner } = validatedQuery(schema);
    const query = api.query("abc");

    await expect(query.ready).rejects.toBe(cause);
    const retirement = await owner.dispose().then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(retirement).toBeInstanceOf(AggregateError);

    const failure = (retirement as AggregateError).errors[0] as {
      readonly cause: unknown;
      readonly incomplete: boolean;
      readonly original: unknown;
    };

    expect(failure).toMatchObject({ cause, incomplete: true, original });
    expect(backend.calls).toHaveLength(0);
    owners.splice(owners.indexOf(owner), 1);
    Reflect.deleteProperty(original, property);
    finish({ value: "ABC" });
    graph.dispose();
  });
}

test("registered query preparation snapshots native positional options", async () => {
  const window = new Window({ url: "https://query.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const resumeValidation = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const controller = new AbortController();
  const reason = new Error("caller cancelled before acquisition");
  const fetched: string[] = [];
  const input: StandardSchemaV1<unknown, string> = {
    "~standard": {
      version: 1,
      vendor: "positional-query-options",
      async validate(value: unknown) {
        await (value === "closing" ? held.promise : resumeValidation.promise);

        return typeof value === "string" ? { value } : { issues: [{ message: "expected text" }] };
      },
    },
  };
  const definition = createQuery<string, string | undefined, string>({
    name: "adapter.raw-positional-options",
    key: (value) => "raw-positional/" + value,
    revalidateAfterMs: 0,
    fetch: async (value) => {
      fetched.push(value);

      return "from provider";
    },
  });
  const query = registerNativeQueryProfile(definition, { input });
  const output: StandardSchemaV1<string, number> = {
    "~standard": {
      version: 1,
      vendor: "summary-length",
      validate(value) {
        return typeof value === "string"
          ? { value: value.length }
          : { issues: [{ message: "expected text" }] };
      },
    },
  };
  const summary = registerNativeQueryProfile(
    createQuery({
      name: "adapter.held-summary",
      key: (value: string) => "held-summary/" + value,
      fetch: async (value) => {
        fetched.push(value);

        return value;
      },
    }),
    { input, output },
  );
  const contract = defineContract({
    namespace: "raw-positional-options",
    operations: { query, summary },
  });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(runtime.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const imported = withAeolia(graph, contract);
    const api = bindImported(runtime.owner, imported) as typeof imported;
    const freshness = { revalidateAfterMs: 10_000 };
    const options: StoreOptions<string | undefined> = Object.create(freshness);

    Object.defineProperty(options, "initial", { configurable: true, value: undefined });

    const cancelledOptions: StoreOptions<string | undefined> = Object.create({
      abortSignal: controller.signal,
    });
    const seeded = api.query("seeded", options);
    const cancelled = api.query("cancelled", cancelledOptions);
    const ready = seeded.ready;
    const cancelledResult = cancelled.ready.then(
      () => ({ status: "fulfilled" as const }),
      (cause: unknown) => ({ status: "rejected" as const, cause }),
    );

    runtime.owner.commit();
    Object.defineProperty(options, "initial", { value: "changed during validation" });
    freshness.revalidateAfterMs = 0;
    controller.abort(reason);
    resumeValidation.resolve();

    await expect(ready).resolves.toBeUndefined();
    expect(Object.is(seeded.source?.value, graph.at("raw-positional/seeded").value)).toBe(true);
    expect(seeded.source?.available.get()).toBe(true);
    expect(seeded.source?.status.get()).toBe("ready");
    const stopped = await cancelledResult;

    expect(stopped.status).toBe("rejected");
    if (stopped.status === "rejected") expect(stopped.cause).toBe(reason);
    expect(fetched).toEqual([]);

    const raw = api.query("closing");
    const checked = api.summary("closing");
    const waits = [raw.ready, checked.ready];
    const results = Promise.allSettled(waits);
    const nextTurn = () =>
      new Promise<"pending">((resolve) => setImmediate(() => resolve("pending")));

    expect(raw.status()).toBe("validating");
    expect(checked.status()).toBe("validating");
    expect(await Promise.race([...waits, nextTurn()])).toBe("pending");

    const closing = runtime.owner.dispose(new Error("Closed during input validation"));

    expect(await Promise.race([results, nextTurn()])).toMatchObject([
      { status: "rejected", reason: { name: "AbortError" } },
      { status: "rejected", reason: { name: "AbortError" } },
    ]);
    expect(await Promise.race([closing.then(() => "closed"), nextTurn()])).toBe("pending");
    await expect(ready).resolves.toBeUndefined();
    held.resolve();
    await closing;
    expect(fetched).toEqual([]);
  } finally {
    held.resolve();
    resumeValidation.resolve();
    await runtime.owner.dispose();
    graph.dispose();
    window.close();
  }
});

test("a registered query settles readiness when its caller's listener removal throws", async () => {
  const window = new Window({ url: "https://query.test/" });
  const failures: unknown[] = [];
  const reported = Promise.withResolvers<void>();
  const runtime = createRuntimeRoot(window.document.body as unknown as Element, {
    onError: (error) => {
      failures.push(error);
      reported.resolve();
    },
  });
  const caller = new AbortController();
  const removalFailure = new Error("caller listener cleanup failed");
  const definition = createQuery({
    name: "adapter.ready-removal-failure",
    key: (input: string) => "ready-removal-failure/" + input,
    fetch: async (_input: string) => "Ada",
  });
  const output: StandardSchemaV1<string, number> = {
    "~standard": {
      version: 1,
      vendor: "adapter-ready-removal-test",
      validate(value: unknown) {
        return typeof value === "string"
          ? { value: value.length }
          : { issues: [{ message: "expected text" }] };
      },
    },
  };
  const query = registerNativeQueryProfile(definition, { output });
  const contract = defineContract({ namespace: "ready-removal-failure", operations: { query } });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(runtime.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });
    const imported = withAeolia(graph, contract);
    const api = bindImported(runtime.owner, imported) as typeof imported;
    const view = api.query("caller", { abortSignal: caller.signal });

    runtime.owner.commit();

    const add = caller.signal.addEventListener.bind(caller.signal);
    const remove = caller.signal.removeEventListener.bind(caller.signal);
    let waiterListener: EventListenerOrEventListenerObject | null = null;
    let watchWaiter = false;

    Object.defineProperties(caller.signal, {
      addEventListener: {
        value(
          type: string,
          listener: EventListenerOrEventListenerObject,
          options?: AddEventListenerOptions | boolean,
        ) {
          if (watchWaiter && type === "abort" && waiterListener === null) waiterListener = listener;

          add(type, listener, options);
        },
      },
      removeEventListener: {
        value(
          type: string,
          listener: EventListenerOrEventListenerObject,
          options?: EventListenerOptions | boolean,
        ) {
          remove(type, listener, options);

          if (type === "abort" && listener !== null && listener === waiterListener)
            throw removalFailure;
        },
      },
    });

    watchWaiter = true;
    const ready = view.ready;

    watchWaiter = false;

    expect(waiterListener).not.toBeNull();
    await expect(ready).resolves.toBe(3);
    await reported.promise;

    expect(failures).toStrictEqual([removalFailure]);
    expect(Object.is(view.source?.value, graph.at("ready-removal-failure/caller").value)).toBe(
      true,
    );
  } finally {
    await runtime.owner.dispose();
    graph.dispose();
    window.close();
  }
}, 5_000);

test.each(["issues", "provider throw", "provider rejection"] as const)(
  "a registered profile preserves its selected schema pair and %s output failure",
  async (failureMode) => {
    const window = new Window({ url: "https://query.test/" });
    const runtime = createRuntimeRoot(window.document.body as unknown as Element);
    const backend = testBackend();
    const originalIssues: StandardSchemaV1.FailureResult["issues"] = [
      {
        message: "original provider issue",
        path: ["response", { key: "items" }, 2, { key: "name" }] as const,
      },
    ];
    const replacementIssues: StandardSchemaV1.FailureResult["issues"] = [
      { message: "later issue read" },
    ];
    const providerFailure = new Error("provider output failure");
    let issueReads = 0;
    let validations = 0;
    const output: StandardSchemaV1<string, string> = {
      "~standard": {
        version: 1,
        vendor: "profile-result-boundary-test",
        validate(_value: unknown) {
          validations++;

          if (failureMode === "provider throw") throw providerFailure;

          if (failureMode === "provider rejection") return Promise.reject(providerFailure);

          const failure: StandardSchemaV1.FailureResult = {
            get issues() {
              issueReads++;

              return issueReads === 1 ? originalIssues : replacementIssues;
            },
          };

          return Promise.resolve(failure);
        },
      },
    };
    const replacementOutput: StandardSchemaV1<string, string> = {
      "~standard": {
        version: 1,
        vendor: "replacement-profile-test",
        validate: (value: unknown) =>
          typeof value === "string" ? { value } : { issues: [{ message: "expected text" }] },
      },
    };
    const selectedSchemas: { output?: StandardSchemaV1<string, string> } = { output };
    const definition = createQuery({
      name: "adapter.profile-result-boundary",
      key: (input: string) => `profile-result/${input}`,
      fetch: backend.respond<string, string>("adapter.profile-result-boundary"),
    });
    const query = registerNativeQueryProfile(definition, selectedSchemas);
    const contract = defineContract({ namespace: "adapter-profile-result", operations: { query } });
    const graph = createGraph({ contract });

    try {
      expect(registerNativeQueryProfile(definition, { output }) === definition).toBe(true);
      expect(() => registerNativeQueryProfile(definition, { output: replacementOutput })).toThrow(
        TypeError,
      );
      selectedSchemas.output = replacementOutput;

      bootstrapDataBindingRoot(runtime.owner, {
        application: createDataApplication(),
        security: () => ({ kind: "none" }),
      });

      const imported = withAeolia(graph, contract);
      const api = bindImported(runtime.owner, imported) as typeof imported;
      const view = api.query(failureMode);
      const ready = view.ready;

      runtime.owner.commit();

      expect(backend.calls).toHaveLength(1);
      backend.resolve(backend.calls[0]!, "native result");
      const rejection = await ready.then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(validations).toBe(1);
      expect(view.status()).toBe("failed");
      expect(view.error()).toBe(rejection);
      expect(view.value()).toBeUndefined();

      const source = view.source;
      const raw = graph.at(`profile-result/${failureMode}`);

      if (!source) throw new Error("The registered query did not expose its source Store");

      expect(source.value).toBe(raw.value);
      expect(raw.value.get()).toBe("native result");
      expect(source.status.get()).toBe("ready");
      expect(source.error.get()).toBeUndefined();
      await expect(source.ready).resolves.toBe("native result");
      expect(backend.calls).toHaveLength(1);

      if (failureMode === "issues") {
        expect(rejection).toBeInstanceOf(Error);
        expect((rejection as { issues?: unknown }).issues).toBe(originalIssues);
        expect((rejection as { issues?: unknown }).issues).toStrictEqual([
          {
            message: "original provider issue",
            path: ["response", { key: "items" }, 2, { key: "name" }],
          },
        ]);
        expect(issueReads).toBe(1);
      } else {
        expect(rejection).toBe(providerFailure);
        expect(issueReads).toBe(0);
      }
    } finally {
      await runtime.owner.dispose();
      graph.dispose();
      window.close();
    }
  },
);

test.each([
  ["the current commit without a displayed read", false],
  ["a newer commit masked by the same prediction", true],
] as const)(
  "registered query readiness validates %s with a pending prediction",
  async (_name, supersede) => {
    const window = new Window({ url: "https://query.test/" });
    const runtime = createRuntimeRoot(window.document.body as unknown as Element);
    const result = Promise.withResolvers<string>();
    const slowStarted = Promise.withResolvers<void>();
    const slowValidation = Promise.withResolvers<{ readonly value: number }>();
    const graceStarted = Promise.withResolvers<void>();
    const graceValidation = Promise.withResolvers<{ readonly value: number }>();
    let fetches = 0;
    let predictions = 0;
    const definition = createQuery({
      name: "adapter.ready-source",
      key: (input: string) => "ready-source/" + input,
      fetch: async (_input: string) => {
        fetches++;
        return "Ada";
      },
    });
    const output: StandardSchemaV1<string, number> = {
      "~standard": {
        version: 1,
        vendor: "adapter-ready-source-test",
        validate(value: unknown) {
          if (typeof value !== "string") return { issues: [{ message: "expected text" }] };

          if (supersede && value === "Ada") {
            slowStarted.resolve();

            return slowValidation.promise;
          }

          if (supersede && value === "Grace") {
            graceStarted.resolve();

            return graceValidation.promise;
          }

          return { value: value.length };
        },
      },
    };
    const query = registerNativeQueryProfile(definition, { output });
    const mutation = createMutation({
      name: "adapter.ready-prediction",
      affects: [
        affects<string, string, string>(definition, {
          select: (input: string) => input,
          on: "invalidate",
          optimistic: () => {
            predictions++;
            return "Prediction";
          },
        }),
      ],
      run: (_input: string) => result.promise,
    });
    const contract = defineContract({
      namespace: "adapter-ready-source",
      operations: { query, mutation },
    });
    const graph = createGraph({ contract });
    let pending: Promise<string> | undefined;

    try {
      bootstrapDataBindingRoot(runtime.owner, {
        application: createDataApplication(),
        security: () => ({ kind: "none" }),
      });

      const imported = withAeolia(graph, contract);
      const api = bindImported(runtime.owner, imported) as typeof imported;
      const view = api.query(
        "user",
        queryOptions({ initial: "Ada", abortSignal: AbortSignal.timeout(10_000) }),
      );

      runtime.owner.commit();

      const raw = view.source;

      if (!raw) throw new Error("The registered query did not expose its source Store");

      await expect(raw.ready).resolves.toBe("Ada");

      pending = graph.api.mutation("user");

      if (supersede) {
        expect(raw.value.get()).toBe("Prediction");
        expect(view.value()).toBe("Prediction".length);
      }

      await expect(raw.ready).resolves.toBe("Ada");

      const predictionsBeforeReady = predictions;
      const ready = view.ready;

      if (supersede) {
        await Promise.race([
          slowStarted.promise,
          ready.then(() => {
            throw new Error("Readiness settled before validating the initial committed value");
          }),
        ]);

        raw.set("Grace");

        expect(raw.value.get()).toBe("Prediction");
        expect(view.value()).toBe("Prediction".length);
        await expect(raw.ready).resolves.toBe("Grace");
        await Promise.race([
          graceStarted.promise,
          ready.then(() => {
            throw new Error("Readiness settled before validating the superseding committed value");
          }),
        ]);

        slowValidation.resolve({ value: -1 });
        await expect(
          Promise.race([
            ready.then(
              () => "settled",
              () => "settled",
            ),
            new Promise<"pending">((resolve) => setImmediate(() => resolve("pending"))),
          ]),
        ).resolves.toBe("pending");

        graceValidation.resolve({ value: "Grace".length });
      }

      await expect(ready).resolves.toBe(supersede ? "Grace".length : "Ada".length);

      expect(fetches).toBe(0);
      if (!supersede) expect(predictions).toBe(predictionsBeforeReady);
      expect(view.source).toBe(raw);
      expect(raw.value.get()).toBe("Prediction");
      expect(view.value()).toBe("Prediction".length);
    } finally {
      slowValidation.resolve({ value: -1 });
      graceValidation.resolve({ value: "Grace".length });
      result.resolve("completed");

      try {
        await pending;
      } finally {
        await runtime.owner.dispose();
        graph.dispose();
        window.close();
      }
    }
  },
  15_000,
);

test("only the final root joins a held provider in a shared Query pool", async () => {
  const window = new Window({ url: "https://query-pool-retirement.test/" });
  const firstContainer = window.document.createElement("div");
  const secondContainer = window.document.createElement("div");

  window.document.body.append(firstContainer, secondContainer);
  const first = createRuntimeRoot(firstContainer as unknown as Element);
  const second = createRuntimeRoot(secondContainer as unknown as Element);
  const application = createDataApplication();
  const original = Promise.withResolvers<string>();
  const calls: Array<{ readonly input: string; readonly signal: AbortSignal }> = [];
  const definition = createQuery({
    name: "adapter.query-pool-retirement",
    key: (input: string) => input,
    fetch(input: string, { abortSignal }) {
      calls.push({ input, signal: abortSignal });

      return input === "shared" ? original.promise : Promise.resolve(input);
    },
  });
  const query = registerNativeQueryProfile(definition, {});
  const summaryResult = Promise.withResolvers<string>();
  const summaryCalls: AbortSignal[] = [];
  const validating = Promise.withResolvers<void>();
  const finishValidation = Promise.withResolvers<{ value: number }>();
  const summaryDefinition = createQuery({
    name: "adapter.shared-summary",
    key: (input: string) => "summary/" + input,
    fetch(input: string, { abortSignal }) {
      if (input === "validating") return Promise.resolve("Grace");

      summaryCalls.push(abortSignal);

      return summaryResult.promise;
    },
  });
  const output: StandardSchemaV1<string, number> = {
    "~standard": {
      version: 1,
      vendor: "summary-length",
      validate(value) {
        if (value === "Grace") {
          validating.resolve();
          return finishValidation.promise;
        }

        if (typeof value !== "string") return { issues: [{ message: "Expected a summary" }] };
        return { value: value.length };
      },
    },
  };
  const summary = registerNativeQueryProfile(summaryDefinition, { output });
  const contract = defineContract({
    namespace: "adapter-query-pool-retirement",
    operations: { query, summary },
  });
  const graph = createGraph({ contract });
  const imported = withAeolia(graph, contract);
  const failures: unknown[] = [];
  const nextTurn = () =>
    new Promise<"pending">((resolve) => setImmediate(() => resolve("pending")));

  try {
    bootstrapDataBindingRoot(first.owner, { application, security: () => ({ kind: "none" }) });
    bootstrapDataBindingRoot(second.owner, { application, security: () => ({ kind: "none" }) });
    const firstApi = bindImported(first.owner, imported) as typeof imported;
    const secondApi = bindImported(second.owner, imported) as typeof imported;
    const left = firstApi.query("shared");
    const right = secondApi.query("shared");

    expect(left.key).toBeDefined();
    expect(right.key).toBe(left.key);
    expect(calls.map((call) => call.input)).toEqual(["shared"]);

    const firstSummary = firstApi.summary("shared");
    const secondSummary = secondApi.summary("shared");
    const firstStore = firstSummary.source;
    const secondStore = secondSummary.source;

    if (!firstStore || !secondStore) throw new Error("Missing shared summary acquisition");

    expect(firstStore.value).toBe(secondStore.value);
    expect(summaryCalls).toHaveLength(1);
    const closingWaits = Promise.allSettled([left.ready, firstStore.ready, firstSummary.ready]);
    const survivingWaits = Promise.allSettled([secondStore.ready, secondSummary.ready]);
    const remainingWait = Promise.allSettled([right.ready]);
    const reason = new Error("First Query view closed");
    const firstClose = first.owner.dispose(reason);

    expect(await Promise.race([firstClose.then(() => "closed"), nextTurn()])).toBe("closed");
    const closed = await Promise.race([closingWaits, nextTurn()]);

    if (closed === "pending") throw new Error("The closed caller left a Query wait pending");

    expect(closed[0]).toMatchObject({ status: "rejected", reason: { name: "AbortError" } });
    expect(closed[1]).toMatchObject({ status: "rejected", reason: { name: "AbortError" } });
    expect(closed[2]).toMatchObject({ status: "rejected", reason: { name: "AbortError" } });
    expect(await Promise.race([survivingWaits, nextTurn()])).toBe("pending");
    expect(summaryCalls[0]?.aborted).toBe(false);

    summaryResult.resolve("Ada");
    expect(await survivingWaits).toStrictEqual([
      { status: "fulfilled", value: "Ada" },
      { status: "fulfilled", value: 3 },
    ]);
    expect(summaryCalls).toHaveLength(1);
    expect(right.pending()).toBe(true);
    expect(calls[0]?.signal.aborted).toBe(false);

    const sibling = secondApi.query("sibling");

    await expect(sibling.ready).resolves.toBe("sibling");
    expect(calls.map((call) => call.input)).toEqual(["shared", "sibling"]);

    const pendingSummary = secondApi.summary("validating");

    if (!pendingSummary.source) throw new Error("Missing validating Query source");

    const settled = pendingSummary.source.ready;
    const validationWaits = Promise.allSettled([pendingSummary.ready, pendingSummary.ready]);

    await validating.promise;
    await expect(settled).resolves.toBe("Grace");
    expect(await Promise.race([validationWaits, nextTurn()])).toBe("pending");
    expect(await Promise.race([remainingWait, nextTurn()])).toBe("pending");
    const finalClose = second.owner.dispose(new Error("Last Query view closed"));

    expect(await Promise.race([validationWaits, nextTurn()])).toMatchObject([
      { status: "rejected", reason: { name: "AbortError" } },
      { status: "rejected", reason: { name: "AbortError" } },
    ]);
    await expect(settled).resolves.toBe("Grace");
    finishValidation.resolve({ value: 5 });

    expect(await Promise.race([remainingWait, nextTurn()])).toMatchObject([
      { status: "rejected", reason: { name: "AbortError" } },
    ]);

    expect(await Promise.race([finalClose.then(() => "closed"), nextTurn()])).toBe("pending");
    original.resolve("released");
    await finalClose;
    expect(calls.map((call) => call.input)).toEqual(["shared", "sibling"]);
  } catch (cause) {
    failures.push(cause);
  } finally {
    finishValidation.resolve({ value: 5 });
    summaryResult.resolve("cleanup");
    original.resolve("released");
    const dispositions = await Promise.allSettled([
      Promise.resolve().then(() => first.owner.dispose()),
      Promise.resolve().then(() => second.owner.dispose()),
    ]);

    for (const disposition of dispositions) {
      if (disposition.status === "rejected" && !failures.includes(disposition.reason))
        failures.push(disposition.reason);
    }

    for (const cleanup of [() => graph.dispose(), () => window.close()]) {
      try {
        cleanup();
      } catch (cause) {
        failures.push(cause);
      }
    }
  }

  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Shared Query retirement failed");
});

test("a Watch issue survives the last listener leaving and follows recovery after reset", async () => {
  const window = new Window();
  const { owner } = createRuntimeRoot(window.document.body as unknown as Element);
  const receivers: NativeObservationReceiver<string>[] = [];
  const issues = [{ message: "Invalid notification", path: ["title"] }];
  const terminal = new Error("Watch stopped");
  const failure = new Error("Refetch failed");
  let fail = false;
  let stops = 0;
  const definition = createQuery({
    name: "watch-reset",
    key: (key: string) => key,
    fetch: async () => {
      if (fail) throw failure;
      return "initial";
    },
  });
  const output: StandardSchemaV1<string, string> = {
    "~standard": {
      version: 1,
      vendor: "watch-reset",
      validate(value) {
        return typeof value === "string" && value !== "invalid" ? { value } : { issues };
      },
    },
  };
  const query = registerNativeQueryObservation(definition, {
    provider: {},
    representation: {},
    schemas: { output },
    map: (value: string) =>
      value === "incomplete" ? { kind: "incomplete" } : { kind: "complete", value },
    start(_input, receiver) {
      receivers.push(receiver);
      receiver.notify("incomplete");

      return () => {
        stops++;
      };
    },
  });
  const contract = defineContract({ namespace: "watch-reset", operations: { query } });
  const graph = createGraph({ contract });
  let stop: (() => void) | undefined;

  try {
    bootstrapDataBindingRoot(owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const imported = withAeolia(graph, contract);
    const api = bindImported(owner, imported) as typeof imported;
    const caller = new AbortController();
    const originalView = api.query("key", { abortSignal: caller.signal });

    expect(await originalView.ready).toBe("initial");
    owner.commit();
    expect(receivers).toHaveLength(1);
    const identity = originalView.source?.value;

    expect(identity).toBeDefined();
    expect(Object.is(identity, graph.at("key").value)).toBe(true);
    receivers[0]!.notify("invalid");
    const carried = originalView.observationIssue();

    expect(carried?.kind).toBe("schema");
    caller.abort();
    expect(stops).toBe(1);

    const view = api.query("key");

    expect(await view.ready).toBe("initial");
    expect(view.source?.value).toBe(identity);
    expect(receivers).toHaveLength(2);
    const first = receivers[1]!;

    expect(first).not.toBe(receivers[0]);
    expect(view.observationIssue()).toBe(carried);
    await view.revalidate();
    receivers[0]!.notify("late");
    expect(view.value()).toBe("initial");
    expect(view.observationIssue()).toBe(carried);
    first.notify("initial");
    expect(view.observationIssue()).toBeUndefined();

    const current = computed(() => view.observationIssue());
    const seen: unknown[] = [];

    stop = subscribe(current, (issue) => seen.push(issue));
    first.notify("invalid");
    const original = view.observationIssue();

    expect(original?.kind).toBe("schema");
    if (original?.kind !== "schema") throw new Error("Missing Watch issue");
    expect(original.issues).toBe(issues);
    expect(current.get()).toBe(original);
    const diagnostics = spyOn(console, "error").mockImplementation(() => {});

    try {
      first.terminate(terminal);
      first.terminate(terminal);
      first.notify("late");
      expect(diagnostics).toHaveBeenCalledTimes(1);
      expect(diagnostics.mock.calls[0]?.[0]).toBe(terminal);
    } finally {
      diagnostics.mockRestore();
    }

    expect(view.value()).toBe("initial");
    expect(view.observationIssue()).toBe(original);
    expect(view.error()).toBeUndefined();
    await graph.reset();
    expect(view.observationIssue()).toBeUndefined();
    expect(current.get()).toBeUndefined();
    expect(seen).toStrictEqual([undefined, original, undefined]);
    expect(receivers).toHaveLength(2);

    fail = true;
    await view.revalidate();
    expect(view.status()).toBe("failed");
    expect(view.error()).toBe(failure);
    fail = false;
    await expect(Promise.resolve(view)).rejects.toMatchObject({ status: "failed", error: failure });
    expect(receivers).toHaveLength(3);
    const replacement = receivers[2]!;

    expect(replacement).not.toBe(first);
    first.notify("invalid");
    expect(current.get()).toBeUndefined();
    replacement.notify("invalid");
    const next = view.observationIssue();

    expect(next?.kind).toBe("schema");
    expect(next).not.toBe(original);
    expect(current.get()).toBe(next);
    const other = api.query("other");

    expect(await other.ready).toBe("initial");
    expect(other.source?.value).toBeDefined();
    expect(other.source?.value).not.toBe(identity);
    expect(other.observationIssue()).toBeUndefined();
    expect(current.get()).toBe(next);
    replacement.notify("restored");
    expect(current.get()).toBeUndefined();
    expect(seen).toStrictEqual([undefined, original, undefined, next, undefined]);
  } finally {
    stop?.();

    try {
      await owner.dispose();
    } finally {
      graph.dispose();
      window.close();
    }
  }
});

test("raw query views share one processing issue and one Hesperia diagnostic per notification", async () => {
  const windows = [new Window(), new Window()];
  const roots = windows.map((window) =>
    createRuntimeRoot(window.document.body as unknown as Element),
  );
  const diagnostics: unknown[] = [];
  const sdkDiagnostics: unknown[] = [];
  const cause = new Error("cache mapping failed");
  const terminalCause = new Error("cache watch terminated");
  const reporterFailure = new Error("diagnostic sink failed");
  let fetches = 0;
  const application = createDataApplication();
  const originalReport = console.error;
  const receivers: NativeObservationReceiver<string>[] = [];
  let supersedeDuringEquality: (() => void) | undefined;
  let equalitySupersessions = 0;
  const definition = createQuery({
    name: "shared-diagnostic",
    key: (value: string) => "shared-diagnostic/" + value,
    fetch: async () => {
      fetches++;
      return "initial";
    },
    equals(previous: string, next: string) {
      if (next === "obsolete" && supersedeDuringEquality !== undefined) {
        const supersede = supersedeDuringEquality;

        supersedeDuringEquality = undefined;
        equalitySupersessions += 1;
        supersede();
      }

      return Object.is(previous, next);
    },
  });
  const query = registerNativeQueryObservation(definition, {
    provider: {},
    representation: {},
    map(event: string) {
      if (event === "invalid") throw cause;
      if (event === "incomplete") return { kind: "incomplete" };
      return { kind: "complete", value: event };
    },
    start(_input: string, receiver: NativeObservationReceiver<string>) {
      receivers.push(receiver);
      return () => {};
    },
  });
  const contract = defineContract({ namespace: "shared-diagnostic", operations: { query } });
  const graph = createGraph({ contract, onUnobservedFault: (fault) => sdkDiagnostics.push(fault) });

  try {
    const imported = withAeolia(graph, contract);
    const views = roots.map(({ owner }) => {
      bootstrapDataBindingRoot(owner, { application, security: () => ({ kind: "none" }) });
      return (bindImported(owner, imported) as typeof imported).query("key");
    });

    await Promise.all(views.map((view) => view.ready));
    for (const { owner } of roots) owner.commit();

    expect(receivers).toHaveLength(1);
    expect(fetches).toBe(1);
    const receiver = receivers[0]!;
    const key = views[0]?.source?.key;

    if (key === undefined) throw new Error("The watched view did not retain the raw query Store");
    const committed = graph.at(key);

    expect(committed.value.get()).toBe("initial");

    const foreignWindow = new Window();
    const foreign = createRuntimeRoot(foreignWindow.document.body as unknown as Element);
    const partition = createDataSecurityPartition();

    windows.push(foreignWindow);
    roots.push(foreign);
    bootstrapDataBindingRoot(foreign.owner, {
      application,
      security: () => ({ kind: "partition", partition }),
    });
    const foreignApi = bindImported(foreign.owner, imported) as typeof imported;

    await expect(foreignApi.query("key").ready).rejects.toThrow(
      "The raw Query Store already belongs to another application or security partition",
    );
    expect(fetches).toBe(1);
    expect(committed.value.get()).toBe("initial");
    await expect(foreignApi.query("independent-key").ready).resolves.toBe("initial");
    expect(fetches).toBe(2);
    expect(receivers).toHaveLength(1);

    const captureApplicationDiagnostic = (notify: () => void): void => {
      const reporter = spyOn(console, "error").mockImplementation((...args) => {
        if (args.length === 1 && (args[0] === cause || args[0] === terminalCause)) {
          diagnostics.push(args[0]);
          throw reporterFailure;
        }

        Reflect.apply(originalReport, console, args);
      });

      try {
        notify();
      } finally {
        reporter.mockRestore();
      }
    };

    for (let attempt = 1; attempt <= 2; attempt++) {
      captureApplicationDiagnostic(() => receiver.notify("invalid"));

      expect(diagnostics).toHaveLength(attempt);
      expect(diagnostics[attempt - 1]).toBe(cause);
      const issue = views[0]!.observationIssue();

      expect(issue?.kind).toBe("processing");
      if (issue?.kind !== "processing") throw new Error("Missing processing issue");
      expect(issue.cause).toBe(cause);
      expect(views[1]!.observationIssue()).toBe(issue);

      for (const view of views) {
        expect(view.value()).toBe("initial");
        expect(view.error()).toBeUndefined();
      }
    }

    const retainedIssue = views[0]!.observationIssue();

    supersedeDuringEquality = () => receiver.notify("incomplete");
    receiver.notify("obsolete");
    expect(equalitySupersessions).toBe(1);
    expect(committed.value.get()).toBe("initial");
    expect(views[0]!.observationIssue()).toBe(retainedIssue);
    expect(views[1]!.observationIssue()).toBe(retainedIssue);
    expect(diagnostics).toEqual([cause, cause]);

    const observations: Array<readonly [unknown, unknown]> = [];
    const issue = computed(() => views[0]!.observationIssue());
    const stopValue = subscribe(committed.value, (value) => {
      observations.push([value, issue.get()]);
    });
    const stopIssue = subscribe(issue, (current) => {
      observations.push([committed.value.get(), current]);
    });

    try {
      observations.length = 0;
      receiver.notify("recovered");
      expect(observations).toEqual([
        ["recovered", undefined],
        ["recovered", undefined],
      ]);
    } finally {
      stopValue();
      stopIssue();
    }

    expect(committed.value.get()).toBe("recovered");

    for (const view of views) {
      expect(view.value()).toBe("recovered");
      expect(view.observationIssue()).toBeUndefined();
    }

    expect(diagnostics).toHaveLength(2);
    captureApplicationDiagnostic(() => {
      receiver.terminate(terminalCause);
      receiver.terminate(terminalCause);
      receiver.notify("after termination");
    });

    expect(diagnostics).toEqual([cause, cause, terminalCause]);
    expect(sdkDiagnostics).not.toContain(cause);
    expect(sdkDiagnostics).not.toContain(terminalCause);
    expect(sdkDiagnostics).not.toContain(reporterFailure);

    for (const view of views) {
      expect(view.value()).toBe("recovered");
      expect(view.observationIssue()).toBeUndefined();
    }
  } finally {
    try {
      await Promise.all(roots.map(({ owner }) => owner.dispose()));
    } finally {
      graph.dispose();
      for (const window of windows) window.close();
    }
  }
});

test("a shared Watch commits the raw envelope and supplies the same validated result to both views", async () => {
  type Envelope = { readonly data: { readonly count: number } };

  const initial: Envelope = { data: { count: 1 } };
  const accepted: Envelope = { data: { count: 2 } };
  const obsolete: Envelope = { data: { count: 3 } };
  const invalid: Envelope = { data: { count: -1 } };
  const pending: Envelope = { data: { count: 4 } };
  const started = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<StandardSchemaV1.Result<string>>();
  const deliveries: unknown[] = [];
  let stop: (() => void) | undefined;
  const issues = [{ message: "Negative count" }];
  const held = Promise.withResolvers<StandardSchemaV1.Result<string>>();
  const validations: unknown[] = [];
  const receivers: NativeObservationReceiver<Envelope>[] = [];
  const windows = [new Window(), new Window()];
  const roots = windows.map((window) =>
    createRuntimeRoot(window.document.body as unknown as Element),
  );
  const application = createDataApplication();
  let fetches = 0;
  const output: StandardSchemaV1<Envelope, string> = {
    "~standard": {
      vendor: "raw-watch-output",
      version: 1,
      validate(value) {
        validations.push(value);
        if (value === obsolete) return held.promise;

        if (value === pending) {
          if (validations.filter((item) => item === pending).length === 1) {
            started.resolve();

            return delayed.promise;
          }

          return { value: "checked by Watch" };
        }

        if (
          typeof value !== "object" ||
          value === null ||
          !("data" in value) ||
          typeof value.data !== "object" ||
          value.data === null ||
          !("count" in value.data) ||
          typeof value.data.count !== "number" ||
          value.data.count < 0
        )
          return { issues };

        return { value: "count:" + value.data.count };
      },
    },
  };
  const definition = createQuery<string, Envelope, string>({
    name: "raw-watch-output",
    key: (input) => input,
    fetch: () => {
      fetches++;

      return Promise.resolve(initial);
    },
  });
  const query = registerNativeQueryObservation(definition, {
    schemas: { output },
    provider: {},
    representation: {},
    map: (value: Envelope) => ({ kind: "complete", value }),
    start(_input, receiver) {
      receivers.push(receiver);

      return () => {};
    },
  });
  const contract = defineContract({ namespace: "raw-watch-output", operations: { query } });
  const graph = createGraph({ contract });

  try {
    const imported = withAeolia(graph, contract);
    const views = roots.map(({ owner }) => {
      bootstrapDataBindingRoot(owner, { application, security: () => ({ kind: "none" }) });
      return (bindImported(owner, imported) as typeof imported).query("key");
    });

    expect(await Promise.all(views.map((view) => view.ready))).toEqual(["count:1", "count:1"]);
    for (const { owner } of roots) owner.commit();

    expect(receivers).toHaveLength(1);
    const receiver = receivers[0]!;
    const key = views[0]?.source?.key;

    if (key === undefined) throw new Error("Expected the original raw Query Store");
    const raw = graph.at(key);

    expect(raw.value.get()).toBe(initial);
    receiver.notify(invalid);
    const sharedIssue = views[0]!.observationIssue();

    expect(sharedIssue).toEqual({ kind: "schema", issues });
    expect(views[1]!.observationIssue()).toBe(sharedIssue);
    expect(raw.value.get()).toBe(initial);
    expect(views.map((view) => view.value())).toEqual(["count:1", "count:1"]);

    receiver.notify(obsolete);
    expect(validations).toContain(obsolete);
    expect(views[0]!.observationIssue()).toBe(sharedIssue);
    receiver.notify(accepted);
    held.resolve({ issues: [{ message: "Obsolete validation" }] });
    await held.promise;

    expect(raw.value.get()).toBe(accepted);
    expect(views.map((view) => view.value())).toEqual(["count:2", "count:2"]);
    expect(await Promise.all(views.map((view) => view.ready))).toEqual(["count:2", "count:2"]);
    expect(views.map((view) => view.observationIssue())).toEqual([undefined, undefined]);
    expect(views.map((view) => view.error())).toEqual([undefined, undefined]);
    expect(validations.filter((value) => value === accepted)).toHaveLength(1);
    expect(fetches).toBe(1);

    const first = views[0]!;
    const source = first.source;

    if (!source) throw new Error("Expected the acquired raw Query");
    stop = subscribe(source.value, (value) => deliveries.push(value));
    source.set(pending);
    const waiting = first.ready;

    void waiting.catch(() => undefined);
    const deadline = Promise.withResolvers<never>();
    const timer = setTimeout(() => {
      deadline.reject(new Error("The equal Watch update did not supersede pending validation"));
    }, 5_000);

    try {
      await Promise.race([started.promise, deadline.promise]);
      expect(first.value()).toBeUndefined();
      receiver.notify(pending);

      expect(raw.value.get()).toBe(pending);
      expect(deliveries).toStrictEqual([accepted, pending]);
      expect(validations.filter((item) => item === pending)).toHaveLength(2);
      expect(views.map((view) => view.value())).toStrictEqual([
        "checked by Watch",
        "checked by Watch",
      ]);
      expect(await Promise.race([waiting, deadline.promise])).toBe("checked by Watch");
    } finally {
      clearTimeout(timer);
    }

    delayed.resolve({ value: "obsolete result" });
    expect(await Promise.all(views.map((view) => view.ready))).toStrictEqual([
      "checked by Watch",
      "checked by Watch",
    ]);
    expect(first.value()).toBe("checked by Watch");
    expect(validations.filter((item) => item === pending)).toHaveLength(2);
    expect(receivers).toHaveLength(1);
    expect(fetches).toBe(1);
  } finally {
    delayed.resolve({ value: "released" });
    stop?.();
    held.resolve({ issues });

    try {
      await Promise.all(roots.map(({ owner }) => owner.dispose()));
    } finally {
      graph.dispose();
      for (const window of windows) window.close();
    }
  }
});

interface QueryProgressEnrollmentInput {
  readonly id: string;
  readonly initial: string;
}

async function assertPreAcquisitionQueryProgressEnrollment(
  route: "generic-policy" | "native-profile",
): Promise<void> {
  const window = new Window({ url: "https://query-progress-cohort.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const inputValidation =
    Promise.withResolvers<StandardSchemaV1.Result<QueryProgressEnrollmentInput>>();
  const inputStarted = Promise.withResolvers<void>();
  const authoredInput = { id: route, initial: "authored" };
  const validatedInput = { id: route, initial: "validated" };
  const input: StandardSchemaV1<QueryProgressEnrollmentInput, QueryProgressEnrollmentInput> = {
    "~standard": {
      version: 1,
      vendor: "query-progress-cohort-test",
      validate(value) {
        expect(value).toBe(authoredInput);
        inputStarted.resolve();

        return inputValidation.promise;
      },
    },
  };
  let fetchCalls = 0;
  let fetchedInput: QueryProgressEnrollmentInput | undefined;
  const definition = createQuery<QueryProgressEnrollmentInput, string, string, number>({
    name: `adapter.query-progress-cohort.${route}`,
    key: ({ id, initial }) => `query-progress-cohort/${id}/${initial}`,
    fetch: (queryInput, { reportProgress }) => {
      fetchCalls++;
      fetchedInput = queryInput;
      reportProgress(1);
      reportProgress(2);

      return Promise.resolve("completed");
    },
  });
  const query =
    route === "native-profile" ? registerNativeQueryProfile(definition, { input }) : definition;
  const contract = defineContract({
    namespace: `adapter-query-progress-cohort-${route}`,
    operations: { query },
  });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(runtime.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    let view: ValidationQueryView<string, number>;

    if (route === "generic-policy") {
      const policy = createNativeOperationPolicy((rawEnvelope) => ({
        input: rawEnvelope,
        schemas: { input },
        replace: (validatedEnvelope) => validatedEnvelope,
      }));

      const imported = markImportedApi(
        graph,
        contract,
        (bound) => bound,
        new Map([[definition, policy]]),
      );
      const api = bindImported(runtime.owner, imported) as typeof imported;

      view = api.query(authoredInput);
    } else {
      const imported = withAeolia(graph, contract);
      const api = bindImported(runtime.owner, imported) as typeof imported;

      view = api.query(authoredInput);
    }

    const ready = view.ready;
    const accumulated = view.project({ kind: "accumulate", max: 4 });
    const captured: { readonly reportRevision: number; readonly value: number | undefined }[] = [];
    let reducerSource: QueryStore<string, number> | undefined;
    let failedReducerSource: QueryStore<string, number> | undefined;
    const reduced = view.project({
      kind: "reduce",
      initial: [] as readonly number[],
      step: (previous, value) => {
        const source = view.source;

        if (!source)
          throw new Error(
            "The query source must be available during synchronous progress reduction",
          );

        reducerSource = source;

        const snapshot = observeQueryProgress(source).capture();

        captured.push({ reportRevision: snapshot.reportRevision, value: snapshot.value });

        return [...previous, value];
      },
    });
    const reducerFailure = new Error("The failing progress reducer stays local");
    const failedReducer = view.project({
      kind: "reduce",
      initial: [] as readonly number[],
      step: () => {
        const source = view.source;

        if (!source)
          throw new Error(
            "The query source must be available during synchronous progress reduction",
          );

        failedReducerSource = source;

        throw reducerFailure;
      },
    });
    const isolated = view.project({ kind: "accumulate", max: 1 });

    runtime.owner.commit();
    await inputStarted.promise;

    expect(fetchCalls).toBe(0);
    expect(view.source).toBeUndefined();

    inputValidation.resolve({ value: validatedInput });

    await expect(ready).resolves.toBe("completed");

    expect(fetchCalls).toBe(1);
    expect(fetchedInput).toBe(validatedInput);
    expect(accumulated.value()).toStrictEqual([1, 2]);
    expect(reduced.value()).toStrictEqual([1, 2]);
    expect(reduced.status()).toBe("complete");
    expect(captured).toStrictEqual([
      { reportRevision: 1, value: 1 },
      { reportRevision: 2, value: 2 },
    ]);
    expect(failedReducer.status()).toBe("failed");
    expect(failedReducer.error()).toBe(reducerFailure);
    expect(reducerSource).toBe(view.source);
    expect(failedReducerSource).toBe(view.source);
    expect(isolated.value()).toStrictEqual([1]);
    expect(isolated.status()).toBe("failed");
  } finally {
    inputValidation.resolve({ value: authoredInput });
    await runtime.owner.dispose();
    graph.dispose();
    window.close();
  }
}

test("generic async query preparation enrolls existing progress projections before raw fetch", async () => {
  await assertPreAcquisitionQueryProgressEnrollment("generic-policy");
});

test("native-profile query preparation enrolls existing projections before bound fetch", async () => {
  await assertPreAcquisitionQueryProgressEnrollment("native-profile");
});

test("query progress preserves reentrant reports through completion", async () => {
  let report!: (value: number) => void;
  let finish!: (value: string) => void;
  const query = createQuery<string, string, string, number>({
    name: "adapter.progress-reentrant",
    key: (input) => `adapter-progress/${input}`,
    fetch: (_input, options) => {
      report = options.reportProgress;
      return new Promise<string>((resolve) => {
        finish = resolve;
      });
    },
  });
  const contract = defineContract({ namespace: "adapter-progress", operations: { query } });
  const graph = createGraph({ contract });
  const owner = makeOwner();

  try {
    const view = createContractApi(owner, graph, contract).query("one");
    const progress = view.project({
      kind: "reduce",
      initial: [] as number[],
      step: (values, value) => {
        if (value === 1) {
          report(2);
          finish("done");
        }

        return [...values, value];
      },
    });
    const ready = view.ready;

    expect(typeof report).toBe("function");
    report(1);

    await expect(ready).resolves.toBe("done");
    expect(progress.value()).toStrictEqual([1, 2]);
    expect(progress.status()).toBe("complete");
  } finally {
    finish?.("cleanup");
    await owner.dispose();
    graph.dispose();
  }
});

test("adapted queries preserve option-shaped input and inputless options positions", async () => {
  let fetched: { readonly initial: string } | undefined;
  const lookup = createQuery({
    name: "adapter.option-input",
    key: (input: { readonly initial: string }) => input.initial,
    fetch: async (input) => {
      fetched = input;
      return "fetched " + input.initial;
    },
  });
  const inputless = (name: string) =>
    createQuery<void, string, string>({
      name,
      key: () => name,
      fetch: async () => "from provider",
    });
  const contract = defineContract({
    namespace: "adapter-options",
    operations: {
      lookup,
      branded: inputless("branded"),
      positional: inputless("positional"),
      overridden: inputless("overridden"),
    },
  });
  const graph = createGraph({ contract });
  const owner = makeOwner();

  try {
    const marker = withAeolia(graph, contract);
    const api = bindImported(owner, marker) as typeof marker;
    const input = { initial: "payload" };
    const view = api.lookup(input);
    const branded = api.branded(queryOptions({ initial: "branded seed" }));
    const positional = api.positional(undefined, { initial: "positional seed" });
    const overridden = api.overridden(queryOptions({ initial: "first seed" }), {
      initial: "second seed",
    });

    expect(branded.value()).toBe("branded seed");
    expect(positional.value()).toBe("positional seed");
    expect(overridden.value()).toBe("second seed");
    owner.commit();
    expect(await view.ready).toBe("fetched payload");
    expect(fetched).toBe(input);
  } finally {
    owner.dispose();
    graph.dispose();
  }
});

test("projected validation preserves authored query arguments and branded options", async () => {
  const fetched: unknown[] = [];
  const lookup = createQuery({
    name: "adapter.projected-validation-input",
    key: (input: { readonly initial: string }) => input.initial,
    fetch: async (input) => {
      fetched.push(input);

      return input.initial;
    },
  });
  const inputless = createQuery<void, string, string>({
    name: "adapter.projected-validation-inputless",
    key: () => "inputless",
    fetch: async () => "provider",
  });
  const contract = defineContract({
    namespace: "adapter-projected-validation",
    operations: { lookup, inputless },
  });
  const graph = createGraph({ contract });
  const owner = makeOwner();
  const seen: Array<{ readonly input: unknown; readonly options: unknown }> = [];
  const schema: StandardSchemaV1<unknown, unknown> = {
    "~standard": {
      version: 1,
      vendor: "projected-validation",
      validate: (input) => ({
        value:
          input === undefined
            ? undefined
            : { initial: (input as { initial: string }).initial.toUpperCase() },
      }),
    },
  };
  const policy = createNativeOperationPolicy((envelope) => ({
    input: (envelope as { input: unknown }).input,
    schemas: { input: schema },
    replace: (value) => value,
  }));
  const projection = {
    projectCall(input: unknown, options: unknown) {
      seen.push({ input, options });

      return { input: { input }, options };
    },
  };
  const policies = new Map<
    Extract<OperationDefinition, { readonly kind: "query" | "mutation" }>,
    NativeOperationPolicy
  >([
    [lookup, policy],
    [inputless, policy],
  ]);
  const marker = markImportedApi(
    graph,
    contract,
    (bound, bindOperation) => ({
      lookup: bindOperation("lookup", projection) as typeof bound.lookup,
      inputless: bindOperation("inputless", projection) as typeof bound.inputless,
    }),
    policies,
  );

  try {
    const api = bindImported(owner, marker) as typeof marker;
    const input = { initial: "payload" };
    const lookupView = api.lookup(input);
    const seeded = api.inputless(queryOptions({ initial: "seed" }));

    expect(seen[0]?.input).toBe(input);
    expect(seen[1]?.input).toBeUndefined();
    expect((seen[1]?.options as { initial?: unknown } | undefined)?.initial).toBe("seed");
    expect(seeded.value()).toBe("seed");
    owner.commit();
    await expect(lookupView.ready).resolves.toBe("PAYLOAD");
    expect(fetched).toStrictEqual([{ initial: "PAYLOAD" }]);
  } finally {
    await owner.dispose();
    graph.dispose();
  }
});

test("a projected validated query can recover after its graph resets", async () => {
  const requests: Array<{ resolve(value: string): void; reject(reason: unknown): void }> = [];
  const lookup = createQuery({
    name: "adapter.projected-validation-recovery",
    key: (input: string) => input,
    fetch: () => new Promise<string>((resolve, reject) => requests.push({ resolve, reject })),
  });
  const contract = defineContract({
    namespace: "adapter-projected-recovery",
    operations: { lookup },
  });
  const graph = createGraph({ contract });
  const owner = makeOwner();
  const policy = createNativeOperationPolicy((input) => ({
    input,
    schemas: {},
    replace: (value) => value,
  }));
  const marker = markImportedApi(
    graph,
    contract,
    (bound, bindOperation) => ({
      lookup: bindOperation("lookup", {
        projectCall(input, options, assertCurrent) {
          return {
            input,
            options: new Proxy(options as object, {
              get(target, property, receiver) {
                const value = Reflect.get(target, property, receiver);

                assertCurrent();
                return value;
              },
            }),
          };
        },
      }) as typeof bound.lookup,
    }),
    new Map([[lookup, policy]]),
  );

  try {
    const api = bindImported(owner, marker) as typeof marker;
    const view = api.lookup("same-key", {});

    owner.commit();
    expect(requests).toHaveLength(1);
    requests[0]!.resolve("initial");
    await expect(view.ready).resolves.toBe("initial");
    await graph.reset();

    const retry = view.revalidate();

    expect(requests).toHaveLength(2);
    const failure = new Error("post-reset failure");

    requests[1]!.reject(failure);
    await retry;
    expect(view.status()).toBe("failed");
    expect(view.error()).toBe(failure);
    await expect(Promise.resolve(view)).rejects.toStrictEqual({ status: "failed", error: failure });
    expect(requests).toHaveLength(3);
    requests[2]!.resolve("recovered");
    await expect(view.ready).resolves.toBe("recovered");
  } finally {
    for (const request of requests) request.resolve("cleanup");
    await owner.dispose();
    graph.dispose();
  }
});

test("projected query admission stops when its key disposes the owner", async () => {
  const backend = testBackend();
  const lookup = createQuery({
    name: "adapter.projected-key-disposal",
    key: (input: { readonly key: string }) => input.key,
    fetch: backend.respond<{ readonly key: string }, string>("adapter.projected-key-disposal"),
  });
  const contract = defineContract({ namespace: "adapter-projected-key", operations: { lookup } });
  const graph = createGraph({ contract });
  const owner = makeOwner();
  let disposal: Promise<void> | undefined;
  const policy = createNativeOperationPolicy((input) => ({
    input,
    schemas: {},
    replace: (value) => value,
  }));
  const marker = markImportedApi(
    graph,
    contract,
    (bound, bindOperation) => ({
      lookup: bindOperation("lookup", {
        projectCall(input, options) {
          return { input, options };
        },
      }) as typeof bound.lookup,
    }),
    new Map([[lookup, policy]]),
  );

  try {
    const api = bindImported(owner, marker) as typeof marker;

    api.lookup({
      get key() {
        disposal = owner.dispose();

        return "not dispatched";
      },
    });

    expect(backend.calls).toHaveLength(0);
    expect(disposal).toBeDefined();
    await disposal;
  } finally {
    await owner.dispose();
    graph.dispose();
  }
});

test("query projection stops reading its result when the owner is disposed", async () => {
  const backend = testBackend();
  const lookup = createQuery({
    name: "adapter.projected-disposal",
    key: (input: string) => input,
    fetch: backend.respond<string, string>("adapter.projected-disposal"),
  });
  const contract = defineContract({
    namespace: "adapter-projected-disposal",
    operations: { lookup },
  });
  const graph = createGraph({ contract });
  const owner = makeOwner();
  let inputReads = 0;
  let disposal: Promise<void> | undefined;
  const policy = createNativeOperationPolicy((input) => ({
    input,
    schemas: {},
    replace: (value) => value,
  }));
  const marker = markImportedApi(
    graph,
    contract,
    (bound, bindOperation) => ({
      lookup: bindOperation("lookup", {
        projectCall(input) {
          return {
            get options() {
              disposal = owner.dispose();

              return undefined;
            },
            get input() {
              inputReads++;

              return input;
            },
          };
        },
      }) as typeof bound.lookup,
    }),
    new Map([[lookup, policy]]),
  );

  try {
    const api = bindImported(owner, marker) as typeof marker;

    expect(() => api.lookup("not dispatched")).toThrow();
    expect(inputReads).toBe(0);
    expect(backend.calls).toHaveLength(0);
    expect(disposal).toBeDefined();
    await disposal;
  } finally {
    await owner.dispose();
    graph.dispose();
  }
});

test("projected mutation does not dispatch when reading optimistic options aborts its caller", async () => {
  const backend = testBackend();
  const mutate = createMutation({
    name: "adapter.projected-mutation-abort",
    run: backend.perform<string, string>("adapter.projected-mutation-abort"),
    affects: [],
  });
  const contract = defineContract({
    namespace: "adapter-projected-mutation",
    operations: { mutate },
  });
  const graph = createGraph({ contract });
  const owner = makeOwner();
  const controller = new AbortController();
  const reason = new Error("caller aborted while reading optimistic options");
  const policy = createNativeOperationPolicy((input) => ({
    input,
    schemas: {},
    replace: (value) => value,
  }));
  const marker = markImportedApi(
    graph,
    contract,
    (bound, bindOperation) => ({
      mutate: bindOperation("mutate", {
        projectCall(input, options) {
          return { input, options };
        },
      }) as typeof bound.mutate,
    }),
    new Map([[mutate, policy]]),
  );

  try {
    const api = bindImported(owner, marker) as typeof marker;
    const task = api.mutate();

    owner.commit();
    const run = task.run("payload", {
      abortSignal: controller.signal,
      get optimistic() {
        controller.abort(reason);

        return undefined;
      },
    });

    await expect(run).rejects.toBe(reason);
    expect(backend.calls).toHaveLength(0);
  } finally {
    await owner.dispose();
    graph.dispose();
  }
});

test("contract members become owner views and mutations stay dormant in a body", async () => {
  const backend = testBackend();
  const mutate = createMutation({
    name: "adapter.mutate",
    run: backend.perform<string, string>("adapter.mutate"),
    affects: [],
  });
  const cell = createStore({ name: "adapter.cell", initial: 1 });
  const contract = defineContract({
    namespace: "adapter",
    operations: { mutate, cell },
  });
  const graph = createGraph({ contract });
  const owner = makeOwner();
  const api = createContractApi(owner, graph, contract);

  const dormant = api.mutate();

  expect(backend.calls).toHaveLength(0);

  expect(dormant.status()).toBe("idle");

  expect(() => dormant.run("first")).toThrow("component body");

  expect(backend.calls).toHaveLength(0);

  const local = api.cell();

  expect(local()).toBe(1);

  local.set(2);

  expect(local()).toBe(2);

  owner.commit();

  const run = dormant.run("second");

  expect(backend.calls).toHaveLength(1);

  expect(backend.calls[0]?.input).toBe("second");

  backend.resolve(backend.calls[0]!, "done");

  await expect(run).resolves.toBe("done");

  owner.dispose();

  expect(() => local()).toThrow("destroyed");

  graph.dispose();
});

test("a direct imported API is cached per owner and remains isolated after one owner is disposed", () => {
  const cell = createStore({ name: "adapter.imported-cell", initial: 1 });
  const contract = defineContract({ namespace: "adapter-imported", operations: { cell } });
  const graph = createGraph({ contract });
  const imported = withAeolia(graph, contract);
  const first = makeOwner();
  const second = makeOwner();

  first.commit();

  second.commit();

  const firstApi = bindImported(first, imported) as typeof imported;
  const secondApi = bindImported(second, imported) as typeof imported;

  expect(bindImported(first, imported)).toBe(firstApi);

  expect(secondApi).not.toBe(firstApi);

  expect(firstApi.cell()()).toBe(1);

  expect(secondApi.cell()()).toBe(1);

  first.dispose();

  expect(() => bindImported(first, imported)).toThrow("no longer active");

  expect(() => firstApi.cell()).toThrow("no longer active");

  const helper = () => "ordinary import";

  expect(bindImported(first, helper)).toBe(helper);

  expect(secondApi.cell()()).toBe(1);

  graph.dispose();
});

test("namespace binding adapts frozen reexports without probing ordinary imports", () => {
  const cell = createStore({ name: "adapter.namespace-cell", initial: 3 });
  const contract = defineContract({ namespace: "adapter-namespace", operations: { cell } });
  const graph = createGraph({ contract });
  const imported = withAeolia(graph, contract);
  const owner = makeOwner();

  owner.commit();

  let reads = 0;
  const ordinary = new Proxy(
    { value: 1 },
    {
      get(target, property, receiver) {
        reads++;
        return Reflect.get(target, property, receiver);
      },
    },
  );

  expect(bindImported(owner, ordinary)).toBe(ordinary);

  expect(reads).toBe(0);

  const frozen = Object.freeze({ api: imported, ordinary });
  const namespace = bindImported(owner, frozen, "namespace") as {
    readonly api: typeof imported;
    readonly ordinary: typeof ordinary;
  };

  expect(namespace).not.toBe(frozen);

  expect(namespace.api.cell()()).toBe(3);

  expect(namespace.ordinary).toBe(ordinary);

  const ordinaryNamespace = Object.freeze({ ordinary });

  expect(bindImported(owner, ordinaryNamespace, "namespace")).toBe(ordinaryNamespace);

  const liveNamespace = { api: ordinary as unknown };

  expect(bindImported(owner, liveNamespace, "namespace")).toBe(liveNamespace);

  liveNamespace.api = imported;
  const boundLiveNamespace = bindImported(owner, liveNamespace, "namespace") as {
    readonly api: typeof imported;
  };

  expect((boundLiveNamespace.api as typeof imported).cell()()).toBe(3);

  owner.dispose();

  expect(() => bindImported(owner, frozen, "namespace")).toThrow("no longer active");

  expect(bindImported(owner, ordinaryNamespace, "namespace")).toBe(ordinaryNamespace);

  graph.dispose();
});

test("a task controller cancellation aborts the adapted Aeolia mutation run", () => {
  const backend = testBackend();
  const mutate = createMutation({
    name: "adapter.cancel",
    run: backend.perform<void, void>("adapter.cancel"),
    affects: [],
  });
  const contract = defineContract({ namespace: "adapter-cancel", operations: { mutate } });
  const graph = createGraph({ contract });
  const owner = makeOwner();

  owner.commit();

  const run = createContractApi(owner, graph, contract).mutate().run(undefined);

  expect(backend.calls).toHaveLength(1);

  run.cancel();

  expect(backend.calls[0]?.aborted).toBe(true);

  graph.dispose();
});

test("a direct adapted mutation treats option-named fields as payload", async () => {
  const payload = { optimistic: "authored value", abortSignal: AbortSignal.abort("input only") };
  let seen: typeof payload | undefined;
  const mutation = createMutation({
    name: "adapter.direct-option-input",
    run: async (input: typeof payload) => {
      seen = input;
      return input.optimistic;
    },
    affects: [],
  });
  const contract = defineContract({ namespace: "adapter-direct-input", operations: { mutation } });
  const graph = createGraph({ contract });
  const owner = makeOwner();

  try {
    const imported = withAeolia(graph, contract);
    const api = bindImported(owner, imported) as typeof imported;
    const task = api.mutation();

    owner.commit();
    expect(await task.run(payload, undefined)).toBe("authored value");
    expect(Object.is(seen, payload)).toBe(true);
    seen = undefined;
    expect(await task.run(payload)).toBe("authored value");
    expect(Object.is(seen, payload)).toBe(true);
  } finally {
    owner.dispose();
    graph.dispose();
  }
});

for (const stop of ["caller", "owner", "override"] as const) {
  test(`direct branded mutation options preserve ${stop} cancellation`, async () => {
    const backend = testBackend();
    const mutation = createMutation({
      name: "adapter.direct-branded-abort",
      run: backend.perform<void, void>("adapter.direct-branded-abort"),
      affects: [],
    });
    const contract = defineContract({
      namespace: "adapter-direct-abort",
      operations: { mutation },
    });
    const graph = createGraph({ contract });
    const owner = makeOwner();

    try {
      const imported = withAeolia(graph, contract);
      const api = bindImported(owner, imported) as typeof imported;
      const task = api.mutation();

      owner.commit();
      const caller = new AbortController();
      const first = new AbortController();
      const handle =
        stop === "override"
          ? task.run(queryOptions({ abortSignal: first.signal }), { abortSignal: caller.signal })
          : task.run(queryOptions({ abortSignal: caller.signal }));

      expect(backend.calls).toHaveLength(1);
      expect(backend.calls[0]?.input).toBeUndefined();
      const reason = new DOMException("caller stopped", "AbortError");

      if (stop === "override") {
        first.abort(new Error("overridden signal"));
        expect(backend.calls[0]?.aborted).toBe(false);
      }

      if (stop === "owner") owner.dispose();
      else caller.abort(reason);

      if (stop === "owner") {
        expect(owner.signal.reason).toMatchObject({ name: "RenderFault", kind: "cancelled" });
        await expect(handle).rejects.toBe(owner.signal.reason);
      } else await expect(handle).rejects.toBe(reason);

      expect(backend.calls[0]?.aborted).toBe(true);
      expect(caller.signal.aborted).toBe(stop !== "owner");
    } finally {
      owner.dispose();
      graph.dispose();
    }
  });
}

test("direct mutation rejects an incomplete caller signal before native dispatch", async () => {
  let calls = 0;
  let listeners = 0;
  const mutation = createMutation({
    name: "adapter.direct-incomplete-mutation-signal",
    run: async () => {
      calls++;

      return "dispatched";
    },
    affects: [],
  });
  const contract = defineContract({
    namespace: "adapter-direct-incomplete-signal",
    operations: { mutation },
  });
  const graph = createGraph({ contract });
  const owner = makeOwner();
  const abortSignal = {
    aborted: false,
    addEventListener() {
      listeners++;
    },
    removeEventListener() {},
  } as unknown as AbortSignal;

  try {
    const imported = withAeolia(graph, contract);
    const api = bindImported(owner, imported) as typeof imported;
    const task = api.mutation();

    owner.commit();

    expect(() => graph.api.mutation(undefined, { abortSignal })).toThrow(
      "Invalid mutation options.",
    );
    await expect(task.run(undefined, { abortSignal })).rejects.toThrow("Invalid mutation options.");
    expect(calls).toBe(0);
    expect(listeners).toBe(0);
  } finally {
    owner.dispose();
    graph.dispose();
  }
});

for (const registration of ["throws", "succeeds"] as const) {
  test(`mutation retires its caller listener when registration ${registration}`, async () => {
    const window = new Window({ url: "https://mutation.test/" });
    const reported = Promise.withResolvers<void>();
    const faults: Array<{ readonly cause: unknown; readonly taskSettled: boolean }> = [];
    let taskSettled = false;
    let calls = 0;
    let registrations = 0;
    let removals = 0;
    const runtime = createRuntimeRoot(window.document.body as unknown as Element, {
      onError(cause) {
        faults.push({ cause, taskSettled });
        reported.resolve();
      },
    });
    const mutation = createMutation({
      name: "adapter.mutation-listener-rollback",
      run: async () => {
        calls++;

        return "completed";
      },
      affects: [],
    });
    const contract = defineContract({
      namespace: "adapter-listener-rollback",
      operations: { mutation },
    });
    const graph = createGraph({ contract });
    const registrationFailure = new Error("Registered the caller listener and then threw");
    const removalFailure = new Error("Removed the caller listener and then threw");
    const caller = new AbortController();
    const add = caller.signal.addEventListener.bind(caller.signal);
    const remove = caller.signal.removeEventListener.bind(caller.signal);

    Object.defineProperties(caller.signal, {
      addEventListener: {
        value(
          type: string,
          listener: EventListenerOrEventListenerObject,
          options?: AddEventListenerOptions | boolean,
        ) {
          add(type, listener, options);
          registrations++;

          if (registration === "throws") throw registrationFailure;
        },
      },
      removeEventListener: {
        value(type: string, listener: EventListenerOrEventListenerObject) {
          remove(type, listener);
          removals++;

          throw removalFailure;
        },
      },
    });

    try {
      const api = createContractApi(runtime.owner, graph, contract);

      runtime.owner.commit();

      const run = api.mutation().run(undefined, { abortSignal: caller.signal });

      void run.then(
        () => {
          taskSettled = true;
        },
        () => {
          taskSettled = true;
        },
      );

      if (registration === "throws") await expect(run).rejects.toBe(registrationFailure);
      else await expect(run).resolves.toBe("completed");

      expect(calls).toBe(registration === "throws" ? 0 : 1);
      expect(registrations).toBe(1);
      expect(removals).toBe(1);
      await reported.promise;
      expect(faults).toStrictEqual([{ cause: removalFailure, taskSettled: true }]);
    } finally {
      await runtime.owner.dispose();
      graph.dispose();
      window.close();
    }
  });
}

test("a reentrant caller abort still observes the dispatched mutation rejection", async () => {
  const window = new Window({ url: "https://mutation.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const caller = new AbortController();
  const cancellation = new Error("Cancelled during the native mutation call");
  const operationFailure = new Error("The native mutation rejected after cancellation");
  let calls = 0;
  let observedRejection = false;
  const mutation = createMutation({
    name: "adapter.mutation-reentrant-abort",
    run() {
      calls++;
      caller.abort(cancellation);
      const response = Promise.reject(operationFailure);

      // A custom observer makes Aeolia return its alternate continuation.
      // oxlint-disable-next-line unicorn/no-thenable
      Object.defineProperty(response, "then", {
        value(...observers: unknown[]) {
          const continuation = Reflect.apply(
            Promise.prototype.then,
            response,
            observers,
          ) as typeof response;
          const then = continuation.then.bind(continuation);

          // oxlint-disable-next-line unicorn/no-thenable
          Object.defineProperty(continuation, "then", {
            value(onFulfilled: unknown, onRejected: unknown) {
              observedRejection = typeof onRejected === "function";

              return Reflect.apply(then, continuation, [onFulfilled, onRejected]);
            },
          });

          return continuation;
        },
      });

      return response;
    },
    affects: [],
  });
  const contract = defineContract({
    namespace: "adapter-reentrant-abort",
    operations: { mutation },
  });
  const graph = createGraph({ contract });

  try {
    const api = createContractApi(runtime.owner, graph, contract);

    runtime.owner.commit();
    const run = api.mutation().run(undefined, { abortSignal: caller.signal });

    await expect(run).rejects.toBe(cancellation);
    expect(calls).toBe(1);
    expect(observedRejection).toBe(true);
  } finally {
    await runtime.owner.dispose();
    graph.dispose();
    window.close();
  }
});

test("a caller abort cancels the adapted task without publishing a failure", async () => {
  const backend = testBackend();
  const mutate = createMutation({
    name: "adapter.caller-cancel",
    run: backend.perform<void, void>("adapter.caller-cancel"),
    affects: [],
  });
  const contract = defineContract({ namespace: "adapter-caller-cancel", operations: { mutate } });
  const graph = createGraph({ contract });
  const owner = makeOwner();

  owner.commit();

  const caller = new AbortController();
  const task = createContractApi(owner, graph, contract).mutate();
  const run = task.run(undefined, { abortSignal: caller.signal });

  caller.abort(new DOMException("caller stopped", "AbortError"));

  await expect(run).rejects.toHaveProperty("name", "AbortError");

  expect(task.status()).toBe("cancelled");

  expect(task.error()).toBeUndefined();

  expect(backend.calls[0]?.aborted).toBe(true);

  graph.dispose();
});

test("an adapted mutation observes a late operation rejection after reentrant caller cancellation", async () => {
  const fixture = fileURLToPath(
    new URL("./fixtures/mutation-reentrant-abort.fixture.ts", import.meta.url),
  );
  const child = Bun.spawn([process.execPath, fixture], {
    stdout: "pipe",
    stderr: "pipe",
    signal: AbortSignal.timeout(10_000),
  });
  const [exit, stdout, stderr] = await Promise.allSettled([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  if (exit.status === "rejected" || stdout.status === "rejected" || stderr.status === "rejected") {
    const failures = [exit, stdout, stderr].flatMap((result) =>
      result.status === "rejected" ? [result.reason as unknown] : [],
    );

    throw new AggregateError(
      failures,
      "Could not join the mutation regression process and output.",
    );
  }

  expect(exit.value, stderr.value).toBe(0);
  expect(stdout.value.trim()).toBe("Observed cancellation and checked for unhandled rejection.");
}, 15_000);

test("one adapted mutation task reuses fresh payloads and publishes only its latest result", async () => {
  const backend = testBackend();
  const mutate = createMutation({
    name: "adapter.latest",
    run: backend.perform<string, string>("adapter.latest"),
    affects: [],
  });
  const contract = defineContract({ namespace: "adapter-latest", operations: { mutate } });
  const graph = createGraph({ contract });
  const owner = makeOwner();

  owner.commit();

  const task = createContractApi(owner, graph, contract).mutate();
  const first = task.run("first");
  const second = task.run("second");

  expect(backend.calls.map((call) => call.input)).toStrictEqual(["first", "second"]);

  expect(backend.calls[0]?.aborted).toBe(true);

  await expect(first).rejects.toHaveProperty("name", "AbortError");

  const failure = new Error("latest mutation failed");

  backend.reject(backend.calls[1]!, failure);

  await expect(second).rejects.toBe(failure);

  expect(task.status()).toBe("failure");

  expect(task.error()).toBe(failure);

  expect(task.value()).toBeUndefined();

  graph.dispose();
});

test("graph reset cancels adapted mutation runs and retains only the last settled value", async () => {
  const backend = testBackend();
  const backendMutationPromises: Promise<string>[] = [];
  const backendMutate = backend.perform<string, string>("adapter.reset-mutation");
  const mutate = createMutation({
    name: "adapter.reset-mutation",
    run: (input: string, options) => {
      const promise = backendMutate(input, options);

      backendMutationPromises.push(promise);

      return promise;
    },
    affects: [],
  });
  const contract = defineContract({ namespace: "adapter-reset-mutation", operations: { mutate } });
  const graph = createGraph({ contract });
  const owner = makeOwner();

  owner.commit();

  const adapted = createContractApi(owner, graph, contract).mutate();

  const settled = adapted.run("settled");

  backend.resolve(backend.calls[0]!, "warm value");

  await expect(settled).resolves.toBe("warm value");

  expect(adapted.value()).toBe("warm value");

  let resolveGeneric!: (value: string) => void;
  let genericSignal: AbortSignal | undefined;
  const generic = createClient(owner).task<void, string>(({ signal }) => {
    genericSignal = signal;
    return () =>
      new Promise<string>((resolve) => {
        resolveGeneric = resolve;
      });
  });
  const genericRun = generic.run(undefined);
  const previousVersion = graph.resetVersion.get();
  const oldRun = adapted.run("held old run");
  const oldCall = backend.calls[1]!;

  await graph.reset();

  expect(graph.resetVersion.get()).toBe(previousVersion + 1);

  expect(oldRun.signal.aborted).toBe(true);

  expect(oldCall.aborted).toBe(true);

  await expect(oldRun).rejects.toHaveProperty("name", "AbortError");

  expect(adapted.status()).toBe("cancelled");

  expect(adapted.pending()).toBe(false);

  expect(adapted.error()).toBeUndefined();

  expect(adapted.value()).toBe("warm value");

  expect(await settled).toBe("warm value");

  expect(genericSignal?.aborted).toBe(false);

  backend.resolve(oldCall, "late old value");

  await expect(backendMutationPromises[1]).resolves.toBe("late old value");

  expect(adapted.status()).toBe("cancelled");

  expect(adapted.value()).toBe("warm value");

  const freshRun = adapted.run("fresh run");
  const freshCall = backend.calls[2]!;

  expect(freshCall.input).toBe("fresh run");

  expect(adapted.status()).toBe("pending");

  expect(adapted.pending()).toBe(true);

  expect(adapted.value()).toBeUndefined();

  backend.resolve(freshCall, "fresh value");

  await expect(freshRun).resolves.toBe("fresh value");

  expect(adapted.status()).toBe("success");

  expect(adapted.value()).toBe("fresh value");

  resolveGeneric("generic result");

  await expect(genericRun).resolves.toBe("generic result");

  expect(genericSignal?.aborted).toBe(false);

  const reentrantOldRun = adapted.run("reentrant old run");
  const reentrantOldCall = backend.calls[3]!;
  let reentrantNewRun: ReturnType<typeof adapted.run> | undefined;

  reentrantOldRun.signal.addEventListener(
    "abort",
    () => {
      reentrantNewRun = adapted.run("reentrant new run");
    },
    { once: true },
  );

  await graph.reset();

  expect(reentrantNewRun).toBeDefined();

  expect(reentrantOldRun.signal.aborted).toBe(true);

  await expect(reentrantOldRun).rejects.toHaveProperty("name", "AbortError");

  expect(backend.calls[4]?.input).toBe("reentrant new run");

  expect(reentrantNewRun?.signal.aborted).toBe(false);

  expect(adapted.status()).toBe("pending");

  expect(adapted.pending()).toBe(true);

  expect(adapted.value()).toBeUndefined();

  backend.resolve(reentrantOldCall, "late reentrant old value");

  await expect(backendMutationPromises[3]).resolves.toBe("late reentrant old value");

  expect(adapted.status()).toBe("pending");

  expect(adapted.value()).toBeUndefined();

  backend.resolve(backend.calls[4]!, "reentrant fresh value");

  await expect(reentrantNewRun!).resolves.toBe("reentrant fresh value");

  expect(adapted.status()).toBe("success");

  expect(adapted.value()).toBe("reentrant fresh value");

  graph.dispose();
});

test("an adapted stream stays dormant until its owner commits", () => {
  const backend = testBackend();
  const stream = createStream({
    name: "adapter.stream",
    key: () => "adapter/stream",
    open: backend.stream<void, number>("adapter.stream"),
  });
  const contract = defineContract({
    namespace: "adapter-stream",
    operations: { stream },
  });
  const graph = createGraph({ contract, idleMs: 5 });
  const owner = makeOwner();
  const feed = createContractApi(owner, graph, contract).stream(undefined);

  expect(backend.calls).toHaveLength(0);

  expect(feed.status()).toBe("empty");

  owner.dispose();

  expect(backend.calls).toHaveLength(0);

  graph.dispose();
});

test("an adapted stream exposes independent public projections", async () => {
  const backend = testBackend();
  const stream = createStream({
    name: "adapter.stream-project",
    key: () => "adapter/stream-project",
    open: backend.stream<void, number>("adapter.stream-project"),
  });
  const contract = defineContract({
    namespace: "adapter-stream-project",
    operations: { stream },
  });
  const graph = createGraph({ contract });
  const owner = makeOwner();
  const latest = createContractApi(owner, graph, contract).stream(undefined);
  const history = latest.project({ kind: "accumulate", max: 4 });
  const sum = latest.project({ kind: "reduce", initial: 0, step: (total, item) => total + item });

  expect(backend.calls).toHaveLength(0);

  owner.commit();

  expect(backend.calls).toHaveLength(1);

  backend.emit("adapter.stream-project", 3);

  backend.emit("adapter.stream-project", 3);

  await Promise.resolve();

  await Promise.resolve();

  expect(latest.value()).toBe(3);

  expect(history.value()).toStrictEqual([3, 3]);

  expect(sum.value()).toBe(6);

  graph.dispose();
});

test("an adapted stream forwards terminal errors through its feed view", async () => {
  const backend = testBackend();
  const stream = createStream({
    name: "adapter.stream-error",
    key: () => "adapter/stream-error",
    open: backend.stream<void, number>("adapter.stream-error"),
  });
  const contract = defineContract({
    namespace: "adapter-stream-error",
    operations: { stream },
  });
  const graph = createGraph({ contract });
  const owner = makeOwner();
  const feed = createContractApi(owner, graph, contract).stream(undefined);

  owner.commit();

  const failure = new Error("adapted stream failed");
  let stop!: () => void;
  const failed = new Promise<void>((resolve) => {
    stop = subscribe(feed.source.status, (status) => {
      if (status === "failed") resolve();
    });
  });

  backend.end("adapter.stream-error", failure);

  await failed;

  stop();

  expect(feed.status()).toBe("failed");

  expect(feed.pending()).toBe(false);

  expect(feed.value()).toBeUndefined();

  expect(feed.error()).toBe(failure);

  expect(feed.source.status.get()).toBe("failed");

  graph.dispose();
});

test("reset forwards the graph promise for marker, bound, and projected APIs", async () => {
  const cell = createStore({ name: "adapter.reset-cell", initial: 4 });
  const contract = defineContract({ namespace: "adapter-reset", operations: { cell } });
  const graph = createGraph({ contract });
  const graphResetVersion = Reflect.get(graph, "resetVersion") as { get(): number };
  const forwarded: Promise<void>[] = [];
  const observedGraph = new Proxy(graph, {
    get(target, property) {
      const value = Reflect.get(target, property, target);

      if (property !== "reset") return value;

      if (typeof value !== "function") throw new Error("Aeolia Graph.reset is unavailable");

      return () => {
        const promise = Reflect.apply(value, target, []) as Promise<void>;

        forwarded.push(promise);

        return promise;
      };
    },
  });
  const imported = withAeolia(observedGraph, contract);
  const owner = makeOwner();

  owner.commit();

  const bound = bindImported(owner, imported) as typeof imported;
  const projectedMarker = markImportedApi(observedGraph, contract, (api) =>
    Object.freeze({ api, provider: "adapter" }),
  );
  const projected = bindImported(owner, projectedMarker) as typeof projectedMarker;

  expect(projected.provider).toBe("adapter");

  expect(projected.api.cell()()).toBe(4);

  const callableMarker = markImportedApi(observedGraph, contract, (api) => () => api.cell()());
  const callable = bindImported(owner, callableMarker) as typeof callableMarker;

  expect(callable()).toBe(4);

  const assertForwardedReset = async (api: object): Promise<void> => {
    const previousVersion = graphResetVersion.get();
    const promise = reset(api);

    expect(forwarded.at(-1)).toBe(promise);

    expect(graphResetVersion.get()).toBe(previousVersion + 1);

    await expect(promise).resolves.toBeUndefined();
  };

  try {
    await assertForwardedReset(imported);

    await assertForwardedReset(bound);

    await assertForwardedReset(projected);

    await assertForwardedReset(callable);

    expect(projected.api.cell()()).toBe(4);

    expect(callable()).toBe(4);
  } finally {
    owner.dispose();

    graph.dispose();
  }
});

test("query progress projections seed late and reset for the next actual execution", async () => {
  const runs: Array<{
    report: (value: number) => void;
    work: { promise: Promise<string>; resolve: (value: string) => void };
  }> = [];
  const query = createQuery<string, string, string, number>({
    name: "adapter.progress-executions",
    key: (input) => input,
    fetch: (_input, { reportProgress }) => {
      const work = Promise.withResolvers<string>();

      runs.push({ report: reportProgress, work });

      return work.promise;
    },
  });
  const contract = defineContract({
    namespace: "adapter-progress-executions",
    operations: { query },
  });
  const graph = createGraph({ contract });
  const owner = makeOwner();

  try {
    const view = createContractApi(owner, graph, contract).query("same");
    const ready = view.ready;
    const history = view.project({ kind: "accumulate", max: 8 });
    const latest = view.project();
    const observation = observeQueryProgress(view.source);
    const firstExecution = observation.capture().execution;

    expect(firstExecution).toBeDefined();
    expect(runs).toHaveLength(1);
    expect(view.value()).toBeUndefined();
    runs[0]!.report(1);
    runs[0]!.report(2);

    const late = view.project({ kind: "accumulate", max: 8 });
    const lateSum = view.project({
      kind: "reduce",
      initial: 10,
      step: (sum, value) => sum + value,
    });

    expect(history.value()).toStrictEqual([1, 2]);
    expect(late.value()).toStrictEqual([2]);
    expect(lateSum.value()).toBe(12);
    expect(latest.value()).toBe(2);
    expect(view.value()).toBeUndefined();

    runs[0]!.work.resolve("first");
    await expect(ready).resolves.toBe("first");
    expect(view.value()).toBe("first");
    expect(history.status()).toBe("complete");

    const refreshed = view.revalidate();
    const secondExecution = observation.capture().execution;

    expect(runs).toHaveLength(2);
    expect(secondExecution).toBeDefined();
    expect(secondExecution).not.toBe(firstExecution);
    expect(history.value()).toStrictEqual([]);
    expect(late.value()).toStrictEqual([]);
    expect(lateSum.value()).toBe(10);
    expect(latest.value()).toBeUndefined();
    expect(history.status()).toBe("pending");
    expect(view.value()).toBe("first");

    runs[0]!.report(99);
    expect(history.value()).toStrictEqual([]);
    runs[1]!.report(3);
    expect(history.value()).toStrictEqual([3]);
    expect(late.value()).toStrictEqual([3]);
    expect(lateSum.value()).toBe(13);
    expect(latest.value()).toBe(3);
    expect(view.value()).toBe("first");

    runs[1]!.work.resolve("second");
    await refreshed;
    expect(view.value()).toBe("second");
    expect(history.status()).toBe("complete");
    expect(observation.capture().execution).toBe(secondExecution);
  } finally {
    for (const run of runs) run.work.resolve("cleanup");
    await owner.dispose();
    graph.dispose();
  }
});

test("a failed projection keeps its own failure through the same query's failed terminal", async () => {
  const work = Promise.withResolvers<string>();
  const terminalFailure = new Error("query failed");
  const reducerFailure = new Error("projection failed");
  let report!: (value: number) => void;
  let ordinaryFetchCalls = 0;
  const query = createQuery<string, string, string, number>({
    name: "adapter.progress-terminal-failure",
    key: (input) => input,
    fetch: (_input, options) => {
      report = options.reportProgress;
      return work.promise;
    },
  });
  const ordinary = createQuery({
    name: "adapter.progress-ordinary",
    key: (input: string) => `ordinary/${input}`,
    fetch: async (input: string) => {
      ordinaryFetchCalls++;
      return `ordinary ${input}`;
    },
  });
  const contract = defineContract({
    namespace: "adapter-progress-terminal",
    operations: { query, ordinary },
  });
  const graph = createGraph({ contract });
  const owner = makeOwner();

  try {
    const api = createContractApi(owner, graph, contract);
    const view = api.query("one");
    const finite = api.ordinary("one");
    const ready = view.ready;

    void ready.catch(() => undefined);
    const observation = observeQueryProgress(view.source);
    const execution = observation.capture().execution;
    const history = view.project({ kind: "accumulate", max: 8 });
    const projected = view.project({
      kind: "reduce",
      initial: [] as readonly number[],
      step: (values, value) => {
        if (value === 2) {
          work.reject(terminalFailure);
          throw reducerFailure;
        }

        return [...values, value];
      },
    });

    expect(finite.key).not.toBe(view.key);
    expect(ordinaryFetchCalls).toBe(1);
    await expect(finite.ready).resolves.toBe("ordinary one");
    report(1);
    report(2);
    await expect(ready).rejects.toBe(terminalFailure);

    expect(observation.capture().execution).toBe(execution);
    expect(observation.capture().status).toBe("failed");
    expect(projected.value()).toStrictEqual([1]);
    expect(projected.status()).toBe("failed");
    expect(projected.error()).toBe(reducerFailure);
    expect(history.value()).toStrictEqual([1, 2]);
    expect(history.status()).toBe("failed");
    expect(history.error()).toBe(terminalFailure);
    expect(view.error()).toBe(terminalFailure);
    expect(view.value()).toBeUndefined();
    expect(finite.value()).toBe("ordinary one");
    expect(finite.error()).toBeUndefined();
  } finally {
    work.resolve("cleanup");
    await owner.dispose();
    graph.dispose();
  }
});

test("an interrupted reducer cannot publish over the manual query value", async () => {
  const work = Promise.withResolvers<string>();
  let report!: (value: number) => void;
  const query = createQuery<string, string, string, number>({
    name: "adapter.progress-interrupted-reducer",
    key: (input) => input,
    fetch: (_input, options) => {
      report = options.reportProgress;
      return work.promise;
    },
  });
  const contract = defineContract({
    namespace: "adapter-progress-interrupted",
    operations: { query },
  });
  const graph = createGraph({ contract });
  const owner = makeOwner();

  try {
    const view = createContractApi(owner, graph, contract).query("one");
    const observation = observeQueryProgress(view.source);
    const execution = observation.capture().execution;
    const reason = new Error("cancel during reduction");
    let statusAfterWrite: string | undefined;
    const projected = view.project({
      kind: "reduce",
      initial: 0,
      step: (total, value) => {
        if (value === 2) {
          view.set("manual");
          statusAfterWrite = observation.capture().status;
          graph.cancelPending(reason);
        }

        return total + value;
      },
    });

    report(1);
    expect(projected.value()).toBe(1);
    report(2);
    expect(statusAfterWrite).toBe("active");
    expect(observation.capture().execution).toBe(execution);
    expect(observation.capture().status).toBe("interrupted");
    expect(observation.capture().error).toBe(reason);
    expect(projected.value()).toBe(1);
    expect(projected.status()).toBe("interrupted");
    expect(view.value()).toBe("manual");

    report(3);
    work.resolve("late");
    await work.promise;
    expect(projected.value()).toBe(1);
    expect(projected.status()).toBe("interrupted");
    expect(view.value()).toBe("manual");
  } finally {
    work.resolve("cleanup");
    await owner.dispose();
    graph.dispose();
  }
});

test("owner disposal inside a reducer revokes only that query projection", async () => {
  const work = Promise.withResolvers<string>();
  let report!: (value: number) => void;
  let reducerCalls = 0;
  let fetchCalls = 0;
  const query = createQuery<string, string, string, number>({
    name: "adapter.progress-revoked-reducer",
    key: (input) => input,
    fetch: (_input, options) => {
      fetchCalls++;
      report = options.reportProgress;
      return work.promise;
    },
  });
  const contract = defineContract({ namespace: "adapter-progress-revoked", operations: { query } });
  const graph = createGraph({ contract });
  const owner = makeOwner();
  const otherOwner = makeOwner();

  try {
    const view = createContractApi(owner, graph, contract).query("one");
    const other = createContractApi(otherOwner, graph, contract).query("one");
    const otherReady = other.ready;
    const otherProgress = other.project({ kind: "accumulate", max: 4 });
    const projected = view.project({
      kind: "reduce",
      initial: 0,
      step: (total, value) => {
        reducerCalls++;
        owner.dispose();
        return total + value;
      },
    });

    expect(fetchCalls).toBe(1);
    expect(observeQueryProgress(other.source).capture().execution).toBe(
      observeQueryProgress(view.source).capture().execution,
    );
    report(1);
    expect(reducerCalls).toBe(1);
    expect(() => projected.value()).toThrow();
    expect(() => view.value()).toThrow();
    expect(otherProgress.value()).toStrictEqual([1]);

    report(2);
    expect(reducerCalls).toBe(1);
    expect(otherProgress.value()).toStrictEqual([1, 2]);
    work.resolve("completed");
    await expect(otherReady).resolves.toBe("completed");
    expect(other.value()).toBe("completed");
    expect(otherProgress.status()).toBe("complete");
  } finally {
    work.resolve("cleanup");
    await owner.dispose();
    await otherOwner.dispose();
    graph.dispose();
  }
});
