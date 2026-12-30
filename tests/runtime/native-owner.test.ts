import { expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { createGraph, createQuery, defineContract } from "aeolia";
import {
  createDataApplication,
  type DataBindingBootstrap,
} from "../../packages/hesperia/src/data/environment.ts";
import {
  actualExecutionBuildMatches,
  actualProviderInvocationMatches,
  configuredStaticScopeFor,
  createNativeModuleEntryBridge,
  createNativeModuleRuntime,
  prepareCheckedResumeSourceProof,
  runCheckedSourcePlanPreparation,
  runWithServerScope,
  type NativeModuleRuntimeV1,
  type OwnedProviderInvocation,
  type ProviderBodyOutcome,
  type ProviderCleanupToken,
  type ProviderDriverUse,
  type ProviderInput,
  type ProviderValue,
} from "../../packages/hesperia/src/runtime/native-owner.ts";
import {
  NativeHttpWorkLedger,
  type NativeHttpRequestUseV1,
} from "../../packages/hesperia/src/runtime/native-http-work.ts";
import { RenderFault } from "../../packages/hesperia/src/runtime/owner.ts";
import { readServerSourceOwnerBinding } from "../../packages/hesperia/src/runtime/server-policy.ts";
import type { PhysicalNativeRequestLifetime } from "../../packages/hesperia/src/runtime/retirement.ts";

function createRequestScopedEntry(configuredProvider?: {
  readonly configuration: object;
  readonly driver: object;
}) {
  const buildIdentity = "same-build";
  const bridge = createNativeModuleEntryBridge(buildIdentity);
  const requestScope = new AsyncLocalStorage<object>();

  bridge.admitRequestScope(() => requestScope);

  const construction = bridge.nativeRuntime.consumeEntryCapability(bridge.entryCapability);
  const entry = Object.freeze({ buildIdentity });
  const companion = Object.freeze({
    version: 1 as const,
    entry,
    buildIdentity,
    beginClose() {},
    drain() {
      return Promise.resolve();
    },
  });

  bridge.nativeRuntime.completeEntryConstruction(construction, entry, companion);

  const providerBinding =
    configuredProvider === undefined
      ? undefined
      : bridge.nativeRuntime.bindConfiguredProvider(
          entry,
          bridge.moduleCustody,
          bridge.nativeRuntime.issueConfiguredProviderInstallation(
            entry,
            bridge.moduleCustody,
            configuredProvider.configuration as never,
            configuredProvider.driver as never,
          ),
        );

  return { bridge, entry, requestScope, providerBinding };
}

function createCloudflareReadRequestEntry(selectedResources?: object) {
  const configuration: Parameters<
    NativeModuleRuntimeV1["issueCloudflareWorkerReadProviderInstallation"]
  >[2] = Object.freeze({
    schemaVersion: 1,
    applicationId: "static-handoff-test",
    publicationId: "publication",
    partitionId: "partition",
    publicationRevision: "revision",
    resources: Object.freeze({
      provider: "cloudflare",
      accountId: "account",
      workerName: "worker",
      durableObjectClassName: "Authority",
      durableObjectNamespaceId: "namespace",
      r2BucketName: "bucket",
    }),
  });
  const bridge = createNativeModuleEntryBridge("same-build");
  const requestScope = new AsyncLocalStorage<object>();

  bridge.admitRequestScope(() => requestScope);

  const construction = bridge.nativeRuntime.consumeEntryCapability(bridge.entryCapability);
  const entry = Object.freeze({ buildIdentity: "same-build" });
  const companion = Object.freeze({
    version: 1 as const,
    entry,
    buildIdentity: "same-build",
    beginClose() {},
    drain: () => Promise.resolve(),
  });

  bridge.nativeRuntime.completeEntryConstruction(construction, entry, companion);

  const unused = (): never => {
    throw new Error("Unexpected Cloudflare Worker read command");
  };
  const driver: Parameters<
    NativeModuleRuntimeV1["issueCloudflareWorkerReadProviderInstallation"]
  >[3] = Object.freeze({
    configuration,
    authorityRead: unused,
    payloadRead: unused,
    ...(selectedResources === undefined
      ? {}
      : { selectedInvocationResources: () => selectedResources }),
  });
  const installation = bridge.nativeRuntime.issueCloudflareWorkerReadProviderInstallation(
    entry,
    bridge.moduleCustody,
    configuration,
    driver,
  );
  const binding = bridge.nativeRuntime.bindConfiguredProvider(
    entry,
    bridge.moduleCustody,
    installation,
  );

  return { bridge, entry, requestScope, configuration, binding };
}

function createAdmittedEntryBridge() {
  const buildIdentity = "native-entry-bootstrap";
  const bridge = createNativeModuleEntryBridge(buildIdentity);
  const entry = Object.freeze({ buildIdentity });
  const companion = Object.freeze({
    version: 1 as const,
    entry,
    buildIdentity,
    beginClose() {},
    drain: () => Promise.resolve(),
  });

  bridge.admitRequestScope(() => new AsyncLocalStorage<object>());
  bridge.admitClosureBindings({
    version: 1,
    buildIdentity,
    serverClosure: {
      version: 2,
      buildIdentity,
      target: "server",
      evidenceRef: "closure-evidence.json",
      resolverGraphDigest: "sha256-" + "a".repeat(64),
    },
    resumeClosure: {
      version: 2,
      buildIdentity,
      target: "resume",
      evidenceRef: "closure-evidence.json",
      resolverGraphDigest: "sha256-" + "b".repeat(64),
    },
  });

  return { bridge, entry, companion };
}
function createLedgerUse() {
  const ledger = new NativeHttpWorkLedger(
    () => {},
    () => {},
    () => {
      throw new Error("The ledger retirement fixture does not admit a response handoff");
    },
    () => {},
  );
  const entry = {};
  const request = new Request("https://example.test/request");
  const use = ledger.acquire(entry, request);

  return { ledger, entry, request, use };
}

type UseRetirementOutcome =
  | { readonly kind: "fulfilled" }
  | { readonly kind: "rejected"; readonly reason: unknown };

interface TrackedNativeUse {
  readonly use: NativeHttpRequestUseV1;
  readonly outcome: Promise<UseRetirementOutcome>;
  readonly state: { settled: boolean };
  dispatched: boolean;
}

function trackNativeUse(uses: TrackedNativeUse[], use: NativeHttpRequestUseV1): TrackedNativeUse {
  const state = { settled: false };
  const outcome = use.retired.then(
    () => {
      state.settled = true;

      return { kind: "fulfilled" as const };
    },
    (reason: unknown) => {
      state.settled = true;

      return { kind: "rejected" as const, reason };
    },
  );
  const tracked = { use, outcome, state, dispatched: false };

  uses.push(tracked);

  return tracked;
}

function failTrackedUse(tracked: TrackedNativeUse, reason: unknown): void {
  if (tracked.dispatched) return;

  tracked.dispatched = true;
  tracked.use.failDispatch(reason);
}

function withTestDeadline<T>(
  operation: Promise<T>,
  description: string,
  timeoutMs = 3_000,
): Promise<T> {
  let timer!: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${description} did not settle before the test deadline`)),
      timeoutMs,
    );
  });

  return Promise.race([operation, deadline]).finally(() => clearTimeout(timer));
}

function finishTestCleanup(
  primaryFailure: { readonly error: unknown } | undefined,
  cleanupFailures: readonly unknown[],
  description: string,
): void {
  if (cleanupFailures.length > 0) {
    const cleanupFailure =
      cleanupFailures.length === 1
        ? cleanupFailures[0]
        : new AggregateError(cleanupFailures, `${description} cleanup failed`);

    if (primaryFailure) {
      try {
        console.error(
          `${description} cleanup failed after the primary test failure`,
          cleanupFailure,
        );
      } catch {
        // Preserve the primary failure if reporting is intercepted.
      }
    } else {
      throw cleanupFailure;
    }
  }

  if (primaryFailure) throw primaryFailure.error;
}

async function runWithTestCleanup(
  description: string,
  body: () => Promise<void>,
  cleanup: () => Promise<void>,
): Promise<void> {
  let primaryFailure: { readonly error: unknown } | undefined;
  const cleanupFailures: unknown[] = [];

  try {
    await body();
  } catch (error) {
    primaryFailure = { error };
  } finally {
    try {
      await cleanup();
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  finishTestCleanup(primaryFailure, cleanupFailures, description);
}

test("native module capabilities are parent-bound and consumed once", () => {
  const first = createNativeModuleRuntime("same-build");
  const second = createNativeModuleRuntime("same-build");
  let structuralReads = 0;
  const structuralCapability = new Proxy(
    {},
    {
      get() {
        structuralReads++;

        throw new Error("A capability must not be read as a structural record");
      },
    },
  );

  expect(() => first.consumeEntryCapability(structuralCapability)).toThrow(TypeError);

  expect(structuralReads).toBe(0);

  expect(() => second.consumeEntryCapability(first.entryCapability)).toThrow(TypeError);

  first.consumeEntryCapability(first.entryCapability);

  expect(() => first.consumeEntryCapability(first.entryCapability)).toThrow(TypeError);

  expect(structuralReads).toBe(0);
});

test.each(["forged", "foreign"] as const)(
  "a first bridge call with a %s capability retires only its own failed bootstrap",
  async (kind) => {
    const local = createAdmittedEntryBridge();
    const foreign = createAdmittedEntryBridge();
    const cleanupFailure = new Error("native entry bootstrap test cleanup");
    let localDrainObserved = false;
    let foreignInvoked = false;
    let callbacks = 0;
    const unexpectedInput = () => {
      callbacks++;

      return Promise.resolve(undefined);
    };
    const original = local.bridge.createEntry(
      unexpectedInput,
      kind === "foreign" ? foreign.bridge.entryCapability : Object.freeze({}),
      async () => {
        callbacks++;

        return { entry: local.entry, companion: local.companion };
      },
    );

    await runWithTestCleanup(
      "rejected first bridge construction",
      async () => {
        const failure = await original.then(
          () => {
            throw new Error("The invalid capability was accepted");
          },
          (reason: unknown) => reason,
        );

        expect(failure).toBeInstanceOf(TypeError);
        expect(callbacks).toBe(0);

        foreignInvoked = true;

        const entry = await foreign.bridge.createEntry(
          () => Promise.resolve(undefined),
          foreign.bridge.entryCapability,
          async () => ({ entry: foreign.entry, companion: foreign.companion }),
        );

        expect(entry).toBe(foreign.entry);
        expect(foreign.bridge.ownerForEntry(entry)).toBe(foreign.companion);

        local.bridge.nativeRuntime.beginClose();

        const closeFailure: unknown = await withTestDeadline(
          local.bridge.nativeRuntime.drain().catch((reason: unknown) => reason),
          "rejected first bridge construction retirement",
        );

        localDrainObserved = true;

        if (!(closeFailure instanceof Error))
          throw new Error("The failed bootstrap drain fulfilled");

        expect(closeFailure.message).toBe("Native entry construction is unacknowledged");
        expect(closeFailure.cause).toBe(failure);

        foreign.bridge.nativeRuntime.beginClose();

        await withTestDeadline(foreign.bridge.nativeRuntime.drain(), "foreign entry retirement");
      },
      async () => {
        if (!localDrainObserved) local.bridge.failEntryBootstrap(cleanupFailure);
        if (!foreignInvoked) foreign.bridge.failEntryBootstrap(cleanupFailure);
        local.bridge.nativeRuntime.beginClose();
        foreign.bridge.nativeRuntime.beginClose();

        await withTestDeadline(
          Promise.allSettled([
            local.bridge.nativeRuntime.drain(),
            foreign.bridge.nativeRuntime.drain(),
          ]),
          "bridge bootstrap test cleanup",
        );
      },
    );
  },
);

test("repeated and synchronous reentrant bridge calls preserve the original construction", async () => {
  const { bridge, entry, companion } = createAdmittedEntryBridge();
  const input = Promise.withResolvers<void>();
  let callbacks = 0;
  const unexpectedInput = () => {
    callbacks++;

    return Promise.resolve(undefined);
  };
  const constructEntry = async () => ({ entry, companion });
  let reentrantFailure!: Promise<unknown>;
  const original = bridge.createEntry(
    () => {
      reentrantFailure = bridge
        .createEntry(unexpectedInput, bridge.entryCapability, constructEntry)
        .then(
          () => {
            throw new Error("The reentrant construction was accepted");
          },
          (reason: unknown) => reason,
        );

      return input.promise;
    },
    bridge.entryCapability,
    constructEntry,
  );
  const repeatedFailure = bridge
    .createEntry(unexpectedInput, bridge.entryCapability, constructEntry)
    .then(
      () => {
        throw new Error("The repeated construction was accepted");
      },
      (reason: unknown) => reason,
    );

  await runWithTestCleanup(
    "reentrant bridge construction",
    async () => {
      bridge.nativeRuntime.beginClose();

      const drain = bridge.nativeRuntime.drain();
      let settled = false;
      const outcome = drain.then(
        () => {
          settled = true;
          return { kind: "fulfilled" as const };
        },
        (reason: unknown) => {
          settled = true;
          return { kind: "rejected" as const, reason };
        },
      );

      expect(await reentrantFailure).toBeInstanceOf(TypeError);
      expect(await repeatedFailure).toBeInstanceOf(TypeError);
      expect(callbacks).toBe(0);
      expect(settled).toBe(false);

      input.resolve();

      expect(await original).toBe(entry);
      expect(bridge.ownerForEntry(entry)).toBe(companion);

      await expect(
        bridge.createEntry(unexpectedInput, bridge.entryCapability, constructEntry),
      ).rejects.toBeInstanceOf(TypeError);
      expect(
        await withTestDeadline(outcome, "original bridge construction retirement"),
      ).toStrictEqual({ kind: "fulfilled" });

      expect(bridge.nativeRuntime.drain()).toBe(drain);
      expect(callbacks).toBe(0);
    },
    async () => {
      input.resolve();

      await original.catch(() => undefined);

      bridge.nativeRuntime.beginClose();

      await withTestDeadline(
        bridge.nativeRuntime.drain().catch(() => undefined),
        "reentrant test cleanup",
      );
    },
  );
});

test.each(["input", "entry"] as const)(
  "bridge retirement preserves an undefined original %s failure",
  async (stage) => {
    const { bridge } = createAdmittedEntryBridge();
    let constructorCalled = false;
    const original = bridge.createEntry(
      () => {
        if (stage === "input") throw undefined;

        return Promise.resolve(undefined);
      },
      bridge.entryCapability,
      () => {
        constructorCalled = true;

        throw undefined;
      },
    );

    await expect(original).rejects.toBeUndefined();

    expect(constructorCalled).toBe(stage === "entry");

    bridge.nativeRuntime.beginClose();

    const failure: unknown = await withTestDeadline(
      bridge.nativeRuntime.drain().catch((reason: unknown) => reason),
      "undefined bridge construction failure retirement",
    );

    if (!(failure instanceof Error)) throw new Error("The failed construction drain fulfilled");

    expect(failure.message).toBe("Native entry construction is unacknowledged");
    expect(Object.hasOwn(failure, "cause")).toBe(true);
    expect(failure.cause).toBeUndefined();
  },
);

test.each([
  ["request and static input", "rejected", ["request-input", "plans", "hosting-runtime"]],
  ["request and static input", "fulfilled", ["request-input", "plans", "hosting-runtime"]],
  ["static entries", "rejected", ["hosting-runtime", "entries-importer", "route"]],
  ["static entries", "fulfilled", ["hosting-runtime", "entries-importer", "route"]],
] as const)(
  "construction retirement joins %s startup siblings after the original Promise.all is %s",
  async (caller, result, roles) => {
    const { bridge, entry, companion } = createAdmittedEntryBridge();
    const firstImport = Promise.withResolvers<void>();
    const secondImport = Promise.withResolvers<void>();
    const thirdImport = Promise.withResolvers<void>();
    const identities: boolean[] = [];
    let aggregate!: Promise<[void, void, void]>;
    let constructorCalled = false;
    let drainSettled = false;
    const drain = bridge.nativeRuntime.drain().then(
      () => {
        drainSettled = true;
        return { kind: "fulfilled" as const };
      },
      (reason: unknown) => {
        drainSettled = true;
        return { kind: "rejected" as const, reason };
      },
    );

    if (result === "fulfilled") bridge.nativeRuntime.beginClose();

    const original = bridge.createEntry(
      (startup) => {
        const firstOriginal = startup.start(roles[0], () => firstImport.promise);
        const secondOriginal = startup.start(roles[1], () => secondImport.promise);
        const thirdOriginal = startup.start(roles[2], () => thirdImport.promise);

        identities.push(
          firstOriginal === firstImport.promise,
          secondOriginal === secondImport.promise,
          thirdOriginal === thirdImport.promise,
        );

        aggregate = Promise.all([firstOriginal, secondOriginal, thirdOriginal]);

        return aggregate;
      },
      bridge.entryCapability,
      async () => {
        constructorCalled = true;

        return { entry, companion };
      },
    );
    const observed = original.then(
      (value) => ({ kind: "fulfilled" as const, value }),
      (reason: unknown) => ({ kind: "rejected" as const, reason }),
    );

    await runWithTestCleanup(
      "construction startup originals for " + caller,
      async () => {
        expect(identities).toStrictEqual([true, true, true]);

        if (result === "rejected") {
          firstImport.reject(undefined);

          await expect(aggregate).rejects.toBeUndefined();

          expect(await observed).toStrictEqual({ kind: "rejected", reason: undefined });
        } else firstImport.resolve();

        bridge.nativeRuntime.beginClose();

        secondImport.resolve();

        await secondImport.promise;

        expect(drainSettled).toBe(false);
        expect(constructorCalled).toBe(false);

        thirdImport.resolve();

        if (result === "fulfilled") {
          expect(await observed).toStrictEqual({ kind: "fulfilled", value: entry });
          expect(bridge.ownerForEntry(entry)).toBe(companion);
          expect(await withTestDeadline(drain, "successful startup retirement")).toStrictEqual({
            kind: "fulfilled",
          });
        } else {
          const outcome = await withTestDeadline(drain, "failed startup sibling retirement");

          if (outcome.kind !== "rejected" || !(outcome.reason instanceof AggregateError))
            throw new Error("Failed startup must retain the construction and import failures");

          expect(outcome.reason.errors[0].cause).toBeUndefined();
          expect(Object.hasOwn(outcome.reason.errors[0], "cause")).toBe(true);
          expect(constructorCalled).toBe(false);
        }
      },
      async () => {
        firstImport.resolve();
        secondImport.resolve();
        thirdImport.resolve();

        await observed;

        bridge.nativeRuntime.beginClose();

        await withTestDeadline(drain, "startup originals test cleanup");
      },
    );
  },
);

test("startup observation failure preserves the original aggregate and retains sibling ownership", async () => {
  const { bridge, entry, companion } = createAdmittedEntryBridge();
  const sibling = Promise.withResolvers<void>();
  const observationFailure = new Error("startup observer attachment failed");
  let resolveUnacknowledged!: () => void;
  const unacknowledged = new Promise<void>((resolve) => {
    resolveUnacknowledged = resolve;
  });

  Object.defineProperty(unacknowledged, "constructor", {
    get() {
      throw observationFailure;
    },
  });

  let aggregate!: Promise<[void, void, void]>;
  let started = 0;
  let constructorCalled = false;
  let drainSettled = false;
  const drain = bridge.nativeRuntime.drain().then(
    () => {
      drainSettled = true;
      return { kind: "fulfilled" as const };
    },
    (reason: unknown) => {
      drainSettled = true;
      return { kind: "rejected" as const, reason };
    },
  );
  const original = bridge.createEntry(
    (startup) => {
      aggregate = Promise.all([
        startup.start("request-input", () => {
          started++;
          return unacknowledged;
        }),
        startup.start("plans", () => {
          started++;
          return sibling.promise;
        }),
        startup.start("hosting-runtime", () => {
          started++;
          return Promise.resolve();
        }),
      ]);

      return aggregate;
    },
    bridge.entryCapability,
    async () => {
      constructorCalled = true;
      return { entry, companion };
    },
  );
  const observed = original.catch((reason: unknown) => reason);

  await runWithTestCleanup(
    "startup observer attachment",
    async () => {
      expect(started).toBe(3);

      const firstFailure = await aggregate.catch((reason: unknown) => reason);

      expect(firstFailure).toBe(observationFailure);
      expect(await observed).toBe(firstFailure);

      bridge.nativeRuntime.beginClose();

      expect(drainSettled).toBe(false);

      resolveUnacknowledged();
      sibling.resolve();

      const outcome = await withTestDeadline(drain, "unacknowledged startup retirement");

      if (outcome.kind !== "rejected" || !(outcome.reason instanceof AggregateError))
        throw new Error("Unknown startup observation must retain incomplete retirement");

      expect(
        outcome.reason.errors.some(
          (error: Error) =>
            error.message === "Native startup import request-input is unacknowledged" &&
            error.cause === observationFailure,
        ),
      ).toBe(true);
      expect(constructorCalled).toBe(false);
    },
    async () => {
      resolveUnacknowledged();
      sibling.resolve();

      await observed;

      bridge.nativeRuntime.beginClose();

      await withTestDeadline(drain, "startup observation test cleanup");
    },
  );
});

test("an input loader cannot construct an entry before its retained startup original completes", async () => {
  const { bridge, entry, companion } = createAdmittedEntryBridge();
  const startupOriginal = Promise.withResolvers<void>();
  let constructorCalled = false;
  let drainSettled = false;
  const drain = bridge.nativeRuntime.drain().then(
    () => {
      drainSettled = true;
      return { kind: "fulfilled" as const };
    },
    (reason: unknown) => {
      drainSettled = true;
      return { kind: "rejected" as const, reason };
    },
  );
  const original = bridge.createEntry(
    (startup) => {
      startup.start("request-input", () => startupOriginal.promise);

      return Promise.resolve(undefined);
    },
    bridge.entryCapability,
    async () => {
      constructorCalled = true;
      return { entry, companion };
    },
  );

  await runWithTestCleanup(
    "unfinished startup input gate",
    async () => {
      await expect(original).rejects.toThrow("The native entry startup imports are not complete");

      bridge.nativeRuntime.beginClose();

      expect(drainSettled).toBe(false);
      expect(constructorCalled).toBe(false);

      startupOriginal.resolve();

      const outcome = await withTestDeadline(drain, "unfinished startup original retirement");

      expect(outcome.kind).toBe("rejected");
    },
    async () => {
      startupOriginal.resolve();

      await original.catch(() => undefined);

      bridge.nativeRuntime.beginClose();

      await withTestDeadline(drain, "unfinished startup gate test cleanup");
    },
  );
});
test("native module drain joins the genuine entry Graph retirement", async () => {
  const buildIdentity = "native-owner-positive-graph";
  const bridge = createNativeModuleEntryBridge(buildIdentity);
  const requestScope = new AsyncLocalStorage<object>();

  bridge.admitRequestScope(() => requestScope);

  const construction = bridge.nativeRuntime.consumeEntryCapability(bridge.entryCapability);
  const entry = Object.freeze({ buildIdentity });
  let graph!: { retire(): Promise<void> };
  const companion = Object.freeze({
    version: 1 as const,
    entry,
    buildIdentity,
    beginClose() {
      graph.retire();
    },
    drain() {
      return graph.retire();
    },
  });

  bridge.nativeRuntime.completeEntryConstruction(construction, entry, companion);

  const query = createQuery({
    name: "native-owner.positive-graph",
    key: (input: string) => "native-owner-positive/" + input,
    fetch: async (input: string) => "value " + input,
  });
  const contract = defineContract({
    namespace: "native-owner-positive",
    operations: { query },
  });

  graph = bridge.acquireGraphConstruction().create(createGraph, { contract });
  const drain = bridge.nativeRuntime.drain();

  try {
    bridge.nativeRuntime.beginClose();

    const graphRetirement = graph.retire();

    await withTestDeadline(graphRetirement, "native module Graph retirement");
    await withTestDeadline(drain, "native module close");

    expect(bridge.nativeRuntime.drain()).toBe(drain);
  } finally {
    bridge.nativeRuntime.beginClose();
    await drain.catch(() => undefined);
  }
});

test("close waits for an admitted construction and preserves its first failure", async () => {
  const runtime = createNativeModuleRuntime("same-build");
  const foreign = createNativeModuleRuntime("same-build");
  const drain = runtime.drain();
  let drainSettled = false;

  void drain.then(
    () => {
      drainSettled = true;
    },
    () => {
      drainSettled = true;
    },
  );

  expect(runtime.drain()).toBe(drain);

  runtime.beginClose();

  expect(runtime.drain()).toBe(drain);

  runtime.beginClose();

  expect(runtime.drain()).toBe(drain);

  await Promise.resolve();

  expect(drainSettled).toBe(false);

  const construction = runtime.consumeEntryCapability(runtime.entryCapability);

  expect(() => foreign.failEntryConstruction(construction, new Error("foreign failure"))).toThrow(
    TypeError,
  );

  const retryFailure = new Error("later failure from drain observer");
  const observedFailure = drain.catch((reason: unknown) => {
    runtime.failEntryConstruction(construction, retryFailure);

    return reason;
  });

  runtime.failEntryConstruction(construction, undefined);

  const firstFailure = await observedFailure;

  if (!(firstFailure instanceof Error))
    throw new Error("The retained construction failure must reject the cached drain");

  expect(firstFailure.message).toBe("Native entry construction is unacknowledged");

  expect(Object.hasOwn(firstFailure, "cause")).toBe(true);

  expect((firstFailure as Error & { cause?: unknown }).cause).toBeUndefined();

  expect(await drain.catch((reason: unknown) => reason)).toBe(firstFailure);

  expect(runtime.drain()).toBe(drain);
});

test.each([false, true])(
  "a pending empty response retains its own capture across close (prepare after close: %s)",
  async (afterClose) => {
    const { bridge, entry, requestScope } = createRequestScopedEntry();
    const uses: TrackedNativeUse[] = [];
    const release = Promise.withResolvers<void>();
    const foreignRequest = new Request("https://example.test/other");
    const controller = new AbortController();
    const request = new Request("https://example.test/held", { signal: controller.signal });
    const runtime = bridge.nativeRuntime;
    const admit = (input: Request) => {
      const tracked = trackNativeUse(uses, runtime.acquireHttpRequestUse(entry, input));

      expect(runtime.claimHttpRequestUse(entry, input)).toBe(tracked.use);
      return tracked.use;
    };

    await runWithTestCleanup(
      "held response capture",
      async () => {
        const foreign = bridge.runRequestSessionLifetime(
          bridge.moduleCustody,
          entry,
          foreignRequest,
          admit(foreignRequest),
          (lifetime, requestExecutionContext) => {
            const session = lifetime.create("foreign", { requestExecutionContext });

            return {
              binding: readServerSourceOwnerBinding(session.owner),
              retired: release.promise.then(() => lifetime.retire()),
            };
          },
        );
        const use = admit(request);
        const scopeRetired = use.requestScopeRetired;
        const operation = bridge.runRequestSessionLifetime(
          bridge.moduleCustody,
          entry,
          request,
          use,
          (lifetime, requestExecutionContext, actual) => {
            const result = Promise.resolve().then(async () => {
              if (afterClose) runtime.beginClose();

              const { owner } = lifetime.create("held", {
                requestExecutionContext,
                dataBinding: {
                  application: createDataApplication(),
                  security: () => ({ kind: "none" }),
                },
              });
              const binding = readServerSourceOwnerBinding(owner);

              if (binding?.kind !== "request" || foreign.binding?.kind !== "request")
                throw new Error("Missing admitted request bindings");

              const other = foreign.binding;

              expect(() => prepareCheckedResumeSourceProof(owner, [], other)).toThrow(TypeError);
              expect(() => prepareCheckedResumeSourceProof(owner, [], { ...binding })).toThrow(
                TypeError,
              );
              expect(() =>
                requestScope.exit(() => prepareCheckedResumeSourceProof(owner, [], binding)),
              ).toThrow(TypeError);

              const capture = prepareCheckedResumeSourceProof(owner, [], binding);

              if (!capture) throw new Error("The empty request capture was not prepared");

              const { plan, recheck } = capture;
              let published = false;

              try {
                expect(recheck()).toBe(true);
                runtime.beginClose();
                expect(recheck()).toBe(true);
                expect(requestScope.exit(recheck)).toBe(false);
                expect(() => prepareCheckedResumeSourceProof(owner, [], binding)).toThrow(
                  TypeError,
                );

                let calls = 0;
                const unexpected = () => {
                  calls++;
                  throw new Error("Unexpected post-close callback");
                };

                expect(() => runWithServerScope(actual.execution, unexpected)).toThrow(TypeError);
                expect(() => runCheckedSourcePlanPreparation(owner, unexpected)).toThrow(TypeError);
                expect(() =>
                  runtime.acquireHttpRequestUse(entry, new Request("https://example.test/late")),
                ).toThrow(TypeError);
                expect(calls).toBe(0);
                expect(plan.sources).toHaveLength(0);
                expect(recheck()).toBe(true);

                if (!afterClose) {
                  controller.abort();
                  expect(recheck()).toBe(false);
                  return;
                }

                const commit = plan.seal();

                if (!commit) throw new Error("The pending capture did not seal");

                commit.publish();
                published = true;
                commit.notifications.deliver();
              } finally {
                if (!published) plan.discard();
                await plan.retired;
              }
            });
            const retired = result.then(
              () => lifetime.retire(),
              () => lifetime.retire(),
            );

            return { result, retired };
          },
        );

        await withTestDeadline(operation.result, "held response source proof");
        await withTestDeadline(operation.retired, "held response retirement");
        expect(use.requestScopeRetired).toBe(scopeRetired);
        await withTestDeadline(scopeRetired, "held physical request retirement");
        release.resolve();
        await withTestDeadline(foreign.retired, "foreign session retirement");
      },
      async () => {
        release.resolve();

        // Neither admitted request dispatches a response. Drain retains both original failures.
        const failures = [
          new Error("End foreign response control"),
          new Error("End held response control"),
        ];

        for (const [index, tracked] of uses.entries()) failTrackedUse(tracked, failures[index]);

        runtime.beginClose();
        const outcomes = await withTestDeadline(
          Promise.all(uses.map((tracked) => tracked.outcome)),
          "HTTP uses",
        );
        const [drain] = await withTestDeadline(
          Promise.allSettled([runtime.drain()]),
          "held response module retirement",
        );

        expect(outcomes).toHaveLength(2);

        for (const [index, outcome] of outcomes.entries()) {
          if (outcome.kind !== "rejected") throw new Error("Missing dispatch failure");

          expect(outcome.reason).toBe(failures[index]);
        }

        if (drain.status !== "rejected" || !(drain.reason instanceof AggregateError))
          throw new Error("Module retirement must report both dispatch failures");

        expect(drain.reason.errors).toHaveLength(2);
        expect(drain.reason.errors[0]).toBe(failures[0]);
        expect(drain.reason.errors[1]).toBe(failures[1]);
      },
    );
  },
  20_000,
);

test("serving build matches only the live configured request's native parent", async () => {
  const configuration = Object.freeze({
    schemaVersion: 1,
    applicationId: "serving-build-test",
    publicationId: "publication",
    partitionId: "partition",
    publicationRevision: "revision",
    resources: Object.freeze({
      provider: "cloudflare",
      accountId: "account",
      workerName: "worker",
      durableObjectClassName: "Authority",
      durableObjectNamespaceId: "namespace",
      r2BucketName: "bucket",
    }),
  });
  const fixture = createRequestScopedEntry({
    configuration,
    driver: Object.freeze({ configuration }),
  });
  const uses: TrackedNativeUse[] = [];

  await runWithTestCleanup(
    "serving build request ownership",
    async () => {
      const request = new Request("https://example.test/serving-build");
      const tracked = trackNativeUse(
        uses,
        fixture.bridge.nativeRuntime.acquireHttpRequestUse(fixture.entry, request),
      );
      const use = fixture.bridge.nativeRuntime.claimHttpRequestUse(fixture.entry, request);

      expect(use).toBe(tracked.use);
      const observation: { afterScope?: () => boolean } = {};
      const operation = fixture.bridge.runRequestSessionLifetime(
        fixture.bridge.moduleCustody,
        fixture.entry,
        request,
        use,
        (lifetime, requestExecutionContext, actual) => {
          expect(actualExecutionBuildMatches(actual, "same-build")).toBe(false);
          expect(configuredStaticScopeFor(actual)).toBeNull();
          lifetime.create("serving-build-test", { requestExecutionContext });
          expect(actualExecutionBuildMatches(actual, "same-build")).toBe(true);
          expect(configuredStaticScopeFor(actual)).toEqual({
            configuration,
            dataSecurityKind: "unbound",
          });
          expect(actualExecutionBuildMatches(actual, "other-build")).toBe(false);
          expect(actualExecutionBuildMatches({ ...actual } as typeof actual, "same-build")).toBe(
            false,
          );
          expect(configuredStaticScopeFor({ ...actual } as typeof actual)).toBeNull();
          observation.afterScope = () =>
            actualExecutionBuildMatches(actual, "same-build") ||
            configuredStaticScopeFor(actual) !== null;
          const production = use.beginStaticServingProduction();
          const result = Promise.resolve(new Response(null));

          production.observe(result);
          const settled = result.then(
            () => undefined,
            () => undefined,
          );
          const retired = production.retired.then(
            () => lifetime.retire(),
            async (reason) => {
              try {
                await lifetime.retire();
              } catch (cleanupFailure) {
                throw new AggregateError(
                  [reason, cleanupFailure],
                  "Static producer and session retirement failed",
                );
              }

              throw reason;
            },
          );

          return { result, settled, retired };
        },
      );

      if (!observation.afterScope)
        throw new Error("The request scope did not expose its observation");

      expect(observation.afterScope()).toBe(false);
      await withTestDeadline(operation.retired, "serving build session retirement");
      failTrackedUse(tracked, new Error("Test request completed without response dispatch"));
      await withTestDeadline(tracked.outcome, "serving build HTTP retirement");
    },
    async () => {
      for (const tracked of uses) failTrackedUse(tracked, new Error("Clean up serving build test"));
      fixture.bridge.nativeRuntime.beginClose();
      await withTestDeadline(
        fixture.bridge.nativeRuntime.drain().then(
          () => undefined,
          () => undefined,
        ),
        "serving build module retirement",
      );
    },
  );
}, 20_000);

test("visitor arrival requires an observation from the original request", async () => {
  const fixture = createCloudflareReadRequestEntry(Object.freeze({}));
  const uses: TrackedNativeUse[] = [];

  await runWithTestCleanup(
    "visitor arrival without original observation",
    async () => {
      const request = new Request("https://example.test/static-unobserved");
      const tracked = trackNativeUse(
        uses,
        fixture.bridge.nativeRuntime.acquireHttpRequestUse(fixture.entry, request),
      );
      const use = fixture.bridge.nativeRuntime.claimHttpRequestUse(fixture.entry, request);
      let witness: object | undefined;
      const operation = fixture.bridge.runRequestSessionLifetime(
        fixture.bridge.moduleCustody,
        fixture.entry,
        request,
        use,
        (lifetime, requestExecutionContext, actual) => {
          lifetime.create("visitor-arrival", { requestExecutionContext });
          witness = fixture.bridge.nativeRuntime.issueVisitorSelectedArrival(actual, request);
          const production = use.beginStaticServingProduction();
          const result = Promise.resolve(new Response(null));

          production.observe(result);
          const settled = result.then(() => undefined);
          const retired = production.retired.then(() => lifetime.retire());

          return { result, settled, retired };
        },
      );

      expect(witness).toBeUndefined();
      await withTestDeadline(operation.retired, "visitor request retirement");
      failTrackedUse(tracked, new Error("Test request completed without response dispatch"));
      await withTestDeadline(tracked.outcome, "visitor HTTP retirement");
    },
    async () => {
      for (const tracked of uses) failTrackedUse(tracked, new Error("Clean up visitor request"));
      fixture.bridge.nativeRuntime.beginClose();
      await withTestDeadline(
        fixture.bridge.nativeRuntime.drain().catch(() => undefined),
        "visitor module retirement",
      );
    },
  );
}, 20_000);

test("visitor observation joins only its exact live request once", async () => {
  const fixture = createCloudflareReadRequestEntry(Object.freeze({}));
  const uses: TrackedNativeUse[] = [];
  const request = new Request("https://example.test/static-observed");
  const observation = fixture.bridge.observeSelectedRequest(fixture.entry, request);

  if (!observation) throw new Error("The actual request observation was unavailable");
  await runWithTestCleanup(
    "visitor request observation",
    async () => {
      expect(() => fixture.bridge.observeSelectedRequest(fixture.entry, request)).toThrow(
        TypeError,
      );
      const tracked = trackNativeUse(
        uses,
        fixture.bridge.nativeRuntime.acquireHttpRequestUse(fixture.entry, request),
      );
      const use = fixture.bridge.nativeRuntime.claimHttpRequestUse(fixture.entry, request);
      let witness: object | undefined;
      const operation = fixture.bridge.runRequestSessionLifetime(
        fixture.bridge.moduleCustody,
        fixture.entry,
        request,
        use,
        (lifetime, requestExecutionContext, actual) => {
          lifetime.create("visitor-arrival", { requestExecutionContext });
          expect(() =>
            fixture.bridge.nativeRuntime.issueVisitorSelectedArrival(actual, new Request(request)),
          ).toThrow(TypeError);
          witness = fixture.bridge.nativeRuntime.issueVisitorSelectedArrival(actual, request);
          expect(() =>
            fixture.bridge.nativeRuntime.issueVisitorSelectedArrival(actual, request),
          ).toThrow(TypeError);
          const production = use.beginStaticServingProduction();
          const result = Promise.resolve(new Response(null));

          production.observe(result);
          const settled = result.then(() => undefined);
          const retired = production.retired.then(() => lifetime.retire());

          return { result, settled, retired };
        },
      );

      expect(witness).toBeDefined();
      await withTestDeadline(operation.retired, "observed visitor request retirement");
      failTrackedUse(tracked, new Error("Test request completed without response dispatch"));
      await withTestDeadline(tracked.outcome, "observed visitor HTTP retirement");
      observation.release();
      const nextObservation = fixture.bridge.observeSelectedRequest(fixture.entry, request);

      expect(nextObservation).toBeDefined();
      nextObservation?.release();
    },
    async () => {
      observation.release();

      for (const tracked of uses)
        failTrackedUse(tracked, new Error("Clean up observed visitor request"));

      fixture.bridge.nativeRuntime.beginClose();
      await withTestDeadline(
        fixture.bridge.nativeRuntime.drain().catch(() => undefined),
        "observed visitor module retirement",
      );
    },
  );
}, 20_000);

test("static serving retires its producer after the host adopts the response", async () => {
  const fixture = createRequestScopedEntry();
  const uses: TrackedNativeUse[] = [];
  let cancellations = 0;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      cancel() {
        cancellations++;
      },
    }),
  );

  await runWithTestCleanup(
    "adopted static serving response",
    async () => {
      const request = new Request("https://example.test/static-adopted");
      const tracked = trackNativeUse(
        uses,
        fixture.bridge.nativeRuntime.acquireHttpRequestUse(fixture.entry, request),
      );
      const use = fixture.bridge.nativeRuntime.claimHttpRequestUse(fixture.entry, request);
      const observation: { retired?: Promise<void> } = {};
      const operation = fixture.bridge.runRequestSessionLifetime(
        fixture.bridge.moduleCustody,
        fixture.entry,
        request,
        use,
        (lifetime) => {
          const production = use.beginStaticServingProduction();
          const original = Promise.resolve(response);

          production.observe(original);
          const handed = original.then(() => {
            expect(use.enrollResponseBody(response)).toBe(response.body);
            return production.retired;
          });

          observation.retired = handed;
          return { retired: handed.then(() => lifetime.retire()) };
        },
      );

      if (!observation.retired) throw new Error("Static serving production was not admitted");
      await withTestDeadline(observation.retired, "adopted static producer retirement");
      expect(cancellations).toBe(0);
      expect(tracked.state.settled).toBe(false);
      await use.cancelResponseBody(response);
      expect(cancellations).toBe(1);
      await withTestDeadline(operation.retired, "adopted static request session retirement");
      failTrackedUse(tracked, new Error("Test request completed without response dispatch"));
      await withTestDeadline(tracked.outcome, "adopted static request use retirement");
    },
    async () => {
      for (const tracked of uses)
        failTrackedUse(tracked, new Error("Clean up static serving test"));

      fixture.bridge.nativeRuntime.beginClose();
      await withTestDeadline(
        fixture.bridge.nativeRuntime.drain().then(
          () => undefined,
          () => undefined,
        ),
        "static serving module retirement",
      );
    },
  );
}, 20_000);

test.each([false, true])(
  "a configured static response handoff rechecks its retained Data Owner after settlement (revoke=%s)",
  async (revokeBeforeHandoff) => {
    const fixture = createCloudflareReadRequestEntry();
    const application = createDataApplication();
    const request = new Request("https://example.test/static-final-handoff", { method: "GET" });
    const use = fixture.bridge.nativeRuntime.acquireHttpRequestUse(
      fixture.entry,
      request,
      "platform-handoff",
    );

    fixture.bridge.nativeRuntime.claimHttpRequestUse(fixture.entry, request);
    const response = new Response(null, { status: 200 });
    const handoff = Promise.withResolvers<void>();
    let dataSecurityReads = 0;
    let revokeData: ((reason?: unknown) => void) | undefined;
    let requestOperation:
      | {
          readonly result: Promise<Response>;
          readonly settled: Promise<unknown>;
          readonly retired: Promise<void>;
        }
      | undefined;

    await runWithTestCleanup(
      "configured static final response handoff",
      async () => {
        requestOperation = fixture.bridge.runRequestSessionLifetime(
          fixture.bridge.moduleCustody,
          fixture.entry,
          request,
          use,
          (lifetime, requestExecutionContext, actual) => {
            const dataBinding: DataBindingBootstrap = Object.freeze({
              application,
              security: () => {
                dataSecurityReads++;
                return Object.freeze({ kind: "none" as const });
              },
              attach: (control: Parameters<NonNullable<DataBindingBootstrap["attach"]>>[0]) => {
                revokeData = (reason) => control.revoke(reason);
              },
            });
            const session = lifetime.create("static-final-handoff", {
              requestExecutionContext,
              dataBinding,
            });

            fixture.bridge.nativeRuntime.captureRequestStaticCacheAssociation(
              actual,
              session.owner,
              {
                application,
                security: Object.freeze({ kind: "none" as const }),
                scope: Object.freeze({
                  applicationId: fixture.configuration.applicationId,
                  publicationId: fixture.configuration.publicationId,
                  partitionId: fixture.configuration.partitionId,
                }),
              },
            );

            const production = use.beginStaticServingProduction();
            const original = Promise.resolve(response);

            production.observe(original);

            const retired = (async () => {
              const work = await Promise.allSettled([production.retired, handoff.promise]);
              const failures = work.flatMap((outcome) =>
                outcome.status === "rejected" ? [outcome.reason] : [],
              );

              try {
                await lifetime.retire();
              } catch (reason) {
                failures.push(reason);
              }

              if (failures.length === 1) throw failures[0];

              if (failures.length > 1)
                throw new AggregateError(failures, "Static Owner and response retirement failed");
            })();

            return { result: original, settled: Promise.resolve(), retired };
          },
        );

        expect(requestOperation).toBeDefined();
        expect(await withTestDeadline(requestOperation!.result, "static response result")).toBe(
          response,
        );
        await withTestDeadline(requestOperation!.settled, "static response settlement");
        expect(dataSecurityReads).toBe(1);
        expect(revokeData).toBeDefined();

        expect(use.enrollResponseBody(response)).toBeNull();
        const hostResponse = Promise.resolve(response);

        use.observeResponse(hostResponse);
        await hostResponse;

        const retirement = Promise.allSettled([use.retired]);
        let refusal: RenderFault | undefined;

        if (revokeBeforeHandoff) {
          revokeData!(new Error("Data authority was revoked"));

          try {
            use.recordPlatformResponseHandoff(response);
          } catch (reason) {
            if (!(reason instanceof RenderFault)) throw reason;

            refusal = reason;
          }

          if (!refusal) throw new Error("The revoked Data Owner allowed a response handoff");

          expect(refusal.kind).toBe("data-binding-environment");
          expect(refusal.message).toBe(
            "No current data environment; configure explicit dataBinding through createServerRenderSession options.dataBinding",
          );
        } else {
          expect(use.recordPlatformResponseHandoff(response)).toBe(response);
        }

        expect(dataSecurityReads).toBe(1);

        handoff.resolve(undefined);
        await withTestDeadline(
          requestOperation!.retired.then(
            () => undefined,
            () => undefined,
          ),
          "static response and Owner retirement",
        );
        const [outcome] = await withTestDeadline(retirement, "static native response retirement");

        if (revokeBeforeHandoff) {
          if (outcome.status !== "rejected")
            throw new Error("Revoked handoff retirement succeeded");

          expect(outcome.reason).toBe(refusal);
        } else {
          expect(outcome.status).toBe("fulfilled");
        }
      },
      async () => {
        handoff.resolve(undefined);
        fixture.bridge.nativeRuntime.beginClose();
        await withTestDeadline(
          fixture.bridge.nativeRuntime.drain().then(
            () => undefined,
            () => undefined,
          ),
          "static final handoff module retirement",
        );
      },
    );
  },
);

test("a configured asset or not-found handoff without static production skips the static gate", async () => {
  const fixture = createCloudflareReadRequestEntry();
  const request = new Request("https://example.test/missing-static", { method: "GET" });
  const use = fixture.bridge.nativeRuntime.acquireHttpRequestUse(
    fixture.entry,
    request,
    "platform-handoff",
  );

  fixture.bridge.nativeRuntime.claimHttpRequestUse(fixture.entry, request);
  const response = new Response(null, { status: 404 });

  await runWithTestCleanup(
    "configured generic platform response",
    async () => {
      expect(use.enrollResponseBody(response)).toBeNull();
      const hostResponse = Promise.resolve(response);

      use.observeResponse(hostResponse);
      await hostResponse;

      expect(use.recordPlatformResponseHandoff(response)).toBe(response);
      await withTestDeadline(use.retired, "generic platform response retirement");
    },
    async () => {
      fixture.bridge.nativeRuntime.beginClose();
      await withTestDeadline(
        fixture.bridge.nativeRuntime.drain().then(
          () => undefined,
          () => undefined,
        ),
        "generic platform response module retirement",
      );
    },
  );
});

test("static serving rejects a response alias that shares the producer body", async () => {
  const fixture = createRequestScopedEntry();
  const uses: TrackedNativeUse[] = [];
  const response = new Response(new ReadableStream<Uint8Array>());

  await runWithTestCleanup(
    "aliased static serving response",
    async () => {
      const request = new Request("https://example.test/static-alias");
      const tracked = trackNativeUse(
        uses,
        fixture.bridge.nativeRuntime.acquireHttpRequestUse(fixture.entry, request),
      );
      const use = fixture.bridge.nativeRuntime.claimHttpRequestUse(fixture.entry, request);
      const observation: { retired?: Promise<void> } = {};
      const operation = fixture.bridge.runRequestSessionLifetime(
        fixture.bridge.moduleCustody,
        fixture.entry,
        request,
        use,
        (lifetime) => {
          const production = use.beginStaticServingProduction();
          const original = Promise.resolve(response);

          production.observe(original);
          const checked = original.then(() => {
            const alias = new Response(response.body);

            expect(alias.body).toBe(response.body);
            expect(() => use.enrollResponseBody(alias)).toThrow(
              "Host must adopt the exact static-serving Response object",
            );
            expect(use.enrollResponseBody(response)).toBe(response.body);
            return production.retired;
          });

          observation.retired = checked;
          return {
            retired: checked.then(
              () => lifetime.retire(),
              () => lifetime.retire(),
            ),
          };
        },
      );

      if (!observation.retired) throw new Error("Static serving production was not admitted");
      await withTestDeadline(observation.retired, "aliased static producer retirement");
      await use.cancelResponseBody(response);
      await withTestDeadline(operation.retired, "aliased static request session retirement");
      failTrackedUse(tracked, new Error("Test request completed without response dispatch"));
      expect(
        (await withTestDeadline(tracked.outcome, "aliased static request use retirement")).kind,
      ).toBe("rejected");
    },
    async () => {
      for (const tracked of uses) failTrackedUse(tracked, new Error("Clean up static alias test"));
      fixture.bridge.nativeRuntime.beginClose();
      await withTestDeadline(
        fixture.bridge.nativeRuntime.drain().then(
          () => undefined,
          () => undefined,
        ),
        "static alias module retirement",
      );
    },
  );
}, 20_000);

test("static serving retains a late response through native body cancellation", async () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((settle) => {
      resolve = settle;
    });

    return { promise, resolve };
  }
  const fixture = createRequestScopedEntry();
  const uses: TrackedNativeUse[] = [];
  const lateResponse = deferred<Response>();
  const cancellationStarted = deferred<unknown>();
  const cancellationRelease = deferred<void>();
  let cancellationCalls = 0;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      cancel(reason) {
        cancellationCalls++;
        cancellationStarted.resolve(reason);
        return cancellationRelease.promise;
      },
    }),
  );

  await runWithTestCleanup(
    "late static serving response",
    async () => {
      const request = new Request("https://example.test/static-late");
      const tracked = trackNativeUse(
        uses,
        fixture.bridge.nativeRuntime.acquireHttpRequestUse(fixture.entry, request),
      );
      const use = fixture.bridge.nativeRuntime.claimHttpRequestUse(fixture.entry, request);
      const observation: { retired?: Promise<void> } = {};
      const operation = fixture.bridge.runRequestSessionLifetime(
        fixture.bridge.moduleCustody,
        fixture.entry,
        request,
        use,
        (lifetime) => {
          const production = use.beginStaticServingProduction();

          observation.retired = production.retired;
          production.observe(lateResponse.promise);
          return { retired: lifetime.retire() };
        },
      );

      if (!observation.retired) throw new Error("Static serving production was not admitted");
      const retired = observation.retired;
      let retiredSettled = false;

      void retired.then(
        () => {
          retiredSettled = true;
        },
        () => {
          retiredSettled = true;
        },
      );
      const failure = new Error("The request ended before static serving finished");

      failTrackedUse(tracked, failure);
      lateResponse.resolve(response);
      expect(
        await withTestDeadline(cancellationStarted.promise, "late static body cancellation"),
      ).toBe(failure);
      expect(cancellationCalls).toBe(1);
      expect(retiredSettled).toBe(false);
      cancellationRelease.resolve(undefined);
      await withTestDeadline(retired, "late static producer retirement");
      await withTestDeadline(operation.retired, "late static request session retirement");
      expect(
        (await withTestDeadline(tracked.outcome, "late static request use retirement")).kind,
      ).toBe("rejected");
    },
    async () => {
      lateResponse.resolve(response);
      cancellationRelease.resolve(undefined);

      for (const tracked of uses)
        failTrackedUse(tracked, new Error("Clean up static serving test"));

      fixture.bridge.nativeRuntime.beginClose();
      await withTestDeadline(
        fixture.bridge.nativeRuntime.drain().then(
          () => undefined,
          () => undefined,
        ),
        "static serving module retirement",
      );
    },
  );
}, 20_000);

test("native request-scope retirement stays exact and independent for both use admissions", async () => {
  for (const unacknowledged of [false, true]) {
    let fixture: ReturnType<typeof createRequestScopedEntry> | undefined;
    const uses: TrackedNativeUse[] = [];

    await runWithTestCleanup(
      `request-scope retirement independence (${unacknowledged ? "unacknowledged" : "acknowledged"})`,
      async () => {
        fixture = createRequestScopedEntry();

        const { bridge, entry, requestScope } = fixture;
        const unboundRequest = new Request("https://example.test/unbound");
        const unboundUse = trackNativeUse(
          uses,
          unacknowledged
            ? bridge.nativeRuntime.acquireUnacknowledgedHttpRequestUse(entry, unboundRequest)
            : bridge.nativeRuntime.acquireHttpRequestUse(entry, unboundRequest),
        );

        failTrackedUse(unboundUse, new Error("The admitted use failed before session claim"));

        const unboundResult = await withTestDeadline(unboundUse.outcome, "unbound use retirement");

        expect(unboundResult.kind).toBe("rejected");

        await withTestDeadline(
          unboundUse.use.requestScopeRetired,
          "unbound request-scope retirement",
        );

        const request = new Request("https://example.test/request");
        const admittedUse = trackNativeUse(
          uses,
          unacknowledged
            ? bridge.nativeRuntime.acquireUnacknowledgedHttpRequestUse(entry, request)
            : bridge.nativeRuntime.acquireHttpRequestUse(entry, request),
        );
        const use = bridge.nativeRuntime.claimHttpRequestUse(entry, request);

        expect(use).toBe(admittedUse.use);

        bridge.nativeRuntime.beginClose();

        const drain = bridge.nativeRuntime.drain();
        let drainSettled = false;

        void drain.then(
          () => {
            drainSettled = true;
          },
          () => {
            drainSettled = true;
          },
        );

        let scopeOriginal: Promise<void> | undefined;

        const requestSession = bridge.runRequestSessionLifetime(
          bridge.moduleCustody,
          entry,
          request,
          use,
          (lifetime, requestExecutionContext, actualExecutionContext) => {
            const current = requestScope.getStore() as PhysicalNativeRequestLifetime | undefined;

            if (!current) throw new Error("The admitted request scope was not active");

            expect(actualExecutionContext.binding).toBeUndefined();
            expect(
              bridge.nativeRuntime.actualExecutionContextFor(actualExecutionContext.execution),
            ).toBe(actualExecutionContext);
            expect(
              runWithServerScope(actualExecutionContext.execution, () => requestScope.getStore()),
            ).toBe(current);
            expect(requestExecutionContext).not.toBe(actualExecutionContext);

            scopeOriginal = current.retired;

            return { retired: lifetime.retire() };
          },
        );

        if (scopeOriginal === undefined)
          throw new Error(
            "The admitted request scope did not expose its original retirement promise",
          );

        const originalScopeRetired = scopeOriginal;

        expect(use.requestScopeRetired).toBe(originalScopeRetired);

        expect(use.requestScopeRetired).not.toBe(use.retired);

        await withTestDeadline(requestSession.retired, "request session retirement");
        await withTestDeadline(use.requestScopeRetired, "request-scope retirement");

        expect(drainSettled).toBe(false);

        expect(admittedUse.state.settled).toBe(false);

        failTrackedUse(admittedUse, new Error("The response dispatch was not completed"));

        const outcome = await withTestDeadline(admittedUse.outcome, "HTTP use retirement");

        expect(outcome.kind).toBe("rejected");

        expect(use.requestScopeRetired).toBe(originalScopeRetired);
      },
      async () => {
        const cleanupFailures: unknown[] = [];

        for (const tracked of uses) {
          try {
            failTrackedUse(tracked, new Error("Clean up the admitted request use"));
          } catch (error) {
            cleanupFailures.push(error);
          }
        }

        if (fixture) {
          try {
            fixture.bridge.nativeRuntime.beginClose();
          } catch (error) {
            cleanupFailures.push(error);
          }

          try {
            const drain = fixture.bridge.nativeRuntime.drain().then(
              () => undefined,
              () => undefined,
            );

            await withTestDeadline(drain, "native module cleanup retirement");
          } catch (error) {
            cleanupFailures.push(error);
          }
        }

        if (cleanupFailures.length > 0)
          throw new AggregateError(cleanupFailures, "Request-scope retirement test cleanup failed");
      },
    );
  }
}, 45_000);

test("request-scope retirement binds once to the exact unclaimed ledger use", async () => {
  const uses: TrackedNativeUse[] = [];
  let resolveOriginal: (() => void) | undefined;
  let originalResolved = false;

  await runWithTestCleanup(
    "request-scope retirement ledger binding",
    async () => {
      const { ledger, entry, request, use: admittedUse } = createLedgerUse();
      const use = trackNativeUse(uses, admittedUse);
      const original = new Promise<void>((resolve) => {
        resolveOriginal = () => {
          if (originalResolved) return;

          originalResolved = true;
          resolve();
        };
      });

      expect(() => use.use.requestScopeRetired).toThrow(TypeError);

      expect(() => ledger.bindRequestScopeRetirement({}, request, use.use, original)).toThrow(
        TypeError,
      );

      const foreign = trackNativeUse(
        uses,
        ledger.acquire(entry, new Request("https://example.test/foreign")),
      );

      expect(() =>
        ledger.bindRequestScopeRetirement(entry, request, foreign.use, original),
      ).toThrow(TypeError);

      const sameUrlRequest = new Request(request.url);
      const sameUrlUse = trackNativeUse(uses, ledger.acquire(entry, sameUrlRequest));

      expect(sameUrlRequest).not.toBe(request);

      expect(() =>
        ledger.bindRequestScopeRetirement(entry, sameUrlRequest, use.use, original),
      ).toThrow(TypeError);

      ledger.bindRequestScopeRetirement(entry, request, use.use, original);

      expect(use.use.requestScopeRetired).toBe(original);

      expect(() => ledger.bindRequestScopeRetirement(entry, request, use.use, original)).toThrow(
        TypeError,
      );

      failTrackedUse(use, new Error("Finish the ledger use"));
      failTrackedUse(foreign, new Error("Finish the foreign ledger use"));

      if (resolveOriginal === undefined)
        throw new Error("The original retirement resolver was not installed");

      resolveOriginal();

      expect((await withTestDeadline(use.outcome, "bound use retirement")).kind).toBe("rejected");

      expect((await withTestDeadline(foreign.outcome, "foreign use retirement")).kind).toBe(
        "rejected",
      );

      const claimed = createLedgerUse();
      const claimedUse = trackNativeUse(uses, claimed.use);

      claimed.ledger.claim(claimed.entry, claimed.request);

      expect(() =>
        claimed.ledger.bindRequestScopeRetirement(
          claimed.entry,
          claimed.request,
          claimed.use,
          original,
        ),
      ).toThrow(TypeError);

      failTrackedUse(claimedUse, new Error("Finish the claimed ledger use"));

      await withTestDeadline(claimedUse.outcome, "claimed use retirement");

      const completed = createLedgerUse();
      const completedUse = trackNativeUse(uses, completed.use);

      failTrackedUse(completedUse, new Error("Complete the ledger use"));

      await withTestDeadline(completedUse.outcome, "completed use retirement");

      expect(() =>
        completed.ledger.bindRequestScopeRetirement(
          completed.entry,
          completed.request,
          completed.use,
          original,
        ),
      ).toThrow(TypeError);

      expect(sameUrlUse.state.settled).toBe(false);
    },
    async () => {
      const cleanupFailures: unknown[] = [];

      if (resolveOriginal) {
        try {
          resolveOriginal();
        } catch (error) {
          cleanupFailures.push(error);
        }
      }

      for (const tracked of uses) {
        try {
          failTrackedUse(tracked, new Error("Clean up the ledger use"));
        } catch (error) {
          cleanupFailures.push(error);
        }
      }

      try {
        await withTestDeadline(
          Promise.all(uses.map(({ outcome }) => outcome)).then(() => undefined),
          "ledger use cleanup retirement",
        );
      } catch (error) {
        cleanupFailures.push(error);
      }

      if (cleanupFailures.length > 0)
        throw new AggregateError(cleanupFailures, "Ledger binding test cleanup failed");
    },
  );
}, 20_000);

test("provider read custody follows the original invocation within its active execution", async () => {
  const configuration = Object.freeze({
    schemaVersion: 1,
    applicationId: "provider-read-custody",
    publicationId: "publication",
    partitionId: "partition",
    publicationRevision: "revision",
    resources: Object.freeze({
      provider: "cloudflare",
      accountId: "account",
      workerName: "worker",
      durableObjectClassName: "Authority",
      durableObjectNamespaceId: "namespace",
      r2BucketName: "bucket",
    }),
  });
  let resolveRead!: (value: ProviderValue<"authorityRead">) => void;
  const originalRead = new Promise<ProviderValue<"authorityRead">>((resolve) => {
    resolveRead = resolve;
  });
  const driver = Object.freeze({ configuration, authorityRead: () => originalRead });
  const fixture = createRequestScopedEntry({ configuration, driver });
  const input: ProviderInput<"authorityRead"> = {
    plan: {
      query: { kind: "scope-fence", scopeKey: "scope" },
      cursor: null,
      limit: 1,
      consistentRead: true,
    },
  };
  const response: ProviderValue<"authorityRead"> = { result: { kind: "unavailable" } };
  const observation: { afterRetirement?: () => boolean } = {};

  await runWithTestCleanup(
    "provider read custody",
    async () => {
      const binding = fixture.providerBinding;

      if (!binding) throw new Error("The configured provider binding was not issued");
      const execution = fixture.bridge.nativeRuntime.beginProviderJobExecution(
        fixture.entry,
        binding,
      );

      expect(() =>
        Reflect.apply(
          fixture.bridge.nativeRuntime.runServerExecution,
          fixture.bridge.nativeRuntime,
          [execution, undefined],
        ),
      ).toThrow(TypeError);

      const operation = fixture.bridge.nativeRuntime.runServerExecution(execution, ({ actual }) => {
        expect(() =>
          fixture.bridge.nativeRuntime.runServerExecution(execution, () => {
            throw new Error("A repeated producer must not run");
          }),
        ).toThrow(TypeError);

        const child = fixture.bridge.nativeRuntime.beginIndependentServerExecution(execution);
        const childResult = Promise.resolve("child");
        const childSettled = childResult.then(() => undefined);
        const childRetired = Promise.resolve();
        const childOperation = fixture.bridge.nativeRuntime.runServerExecution(child, () => ({
          result: childResult,
          settled: childSettled,
          retired: childRetired,
        }));

        expect(childOperation.result).toBe(childResult);

        const invocation = fixture.bridge.nativeRuntime.invokeProviderOperation(
          actual,
          "authorityRead",
          input,
        );

        expect(
          actualProviderInvocationMatches(actual, "authorityRead", input, invocation, response),
        ).toBe(false);

        const checked = invocation.result.then(async (value) => {
          expect(await childOperation.result).toBe("child");
          await childOperation.settled;
          await childOperation.retired;
          expect(
            actualProviderInvocationMatches(actual, "authorityRead", input, invocation, value),
          ).toBe(true);
          expect(
            actualProviderInvocationMatches(
              actual,
              "authorityRead",
              { ...input },
              invocation,
              value,
            ),
          ).toBe(false);
          expect(
            actualProviderInvocationMatches(actual, "payloadRead", input, invocation, value),
          ).toBe(false);
          expect(
            actualProviderInvocationMatches(
              actual,
              "authorityRead",
              input,
              { ...invocation },
              value,
            ),
          ).toBe(false);
          expect(
            actualProviderInvocationMatches(actual, "authorityRead", input, invocation, {
              ...value,
            }),
          ).toBe(false);
          expect(
            actualProviderInvocationMatches(
              { ...actual },
              "authorityRead",
              input,
              invocation,
              value,
            ),
          ).toBe(false);
          observation.afterRetirement = () =>
            actualProviderInvocationMatches(actual, "authorityRead", input, invocation, value);
          return value;
        });

        return {
          result: checked,
          settled: checked.then(() => undefined),
          retired: invocation.retired,
        };
      });

      resolveRead(response);
      expect(await operation.result).toBe(response);
      await operation.settled;
      await operation.retired;

      const failedExecution = fixture.bridge.nativeRuntime.beginProviderJobExecution(
        fixture.entry,
        binding,
      );
      const failure = new Error("original provider producer failure");
      let actualFailure: unknown;

      try {
        fixture.bridge.nativeRuntime.runServerExecution(failedExecution, () => {
          throw failure;
        });
      } catch (reason) {
        actualFailure = reason;
      }

      expect(actualFailure).toBe(failure);

      const undefinedExecution = fixture.bridge.nativeRuntime.beginProviderJobExecution(
        fixture.entry,
        binding,
      );
      let undefinedFailureCaught = false;

      try {
        fixture.bridge.nativeRuntime.runServerExecution(undefinedExecution, () => {
          throw undefined;
        });
      } catch (reason) {
        undefinedFailureCaught = true;
        expect(reason).toBeUndefined();
      }

      expect(undefinedFailureCaught).toBe(true);

      const abandonedExecution = fixture.bridge.nativeRuntime.beginProviderJobExecution(
        fixture.entry,
        binding,
      );

      fixture.bridge.nativeRuntime.beginClose();
      expect(() =>
        fixture.bridge.nativeRuntime.runServerExecution(abandonedExecution, () => {
          throw new Error("An abandoned producer must not run");
        }),
      ).toThrow(TypeError);
      await withTestDeadline(
        fixture.bridge.nativeRuntime.drain(),
        "provider read custody retirement",
      );

      if (!observation.afterRetirement)
        throw new Error("The provider read did not reach its fulfillment check");

      expect(observation.afterRetirement()).toBe(false);
    },
    async () => {
      resolveRead(response);
      fixture.bridge.nativeRuntime.beginClose();
      await withTestDeadline(
        fixture.bridge.nativeRuntime.drain().then(
          () => undefined,
          () => undefined,
        ),
        "provider read custody cleanup",
      );
    },
  );
}, 20_000);

test.each([undefined, new Error("provider cleanup failure")])(
  "a throwing provider producer preserves its cause and the real reader cleanup failure",
  async (cleanupFailure) => {
    const cancellation = Promise.withResolvers<void>();
    const cancellationStarted = Promise.withResolvers<void>();
    const reader = new ReadableStream<Uint8Array>({
      cancel() {
        cancellationStarted.resolve();
        return cancellation.promise;
      },
    }).getReader();
    const configuration = Object.freeze({
      schemaVersion: 1,
      applicationId: "provider-throw-cleanup",
      publicationId: "publication",
      partitionId: "partition",
      publicationRevision: "revision",
      resources: Object.freeze({
        provider: "cloudflare",
        accountId: "account",
        workerName: "worker",
        durableObjectClassName: "Authority",
        durableObjectNamespaceId: "namespace",
        r2BucketName: "bucket",
      }),
    });
    let resourceOffered = false;

    void cancellation.promise.catch(() => undefined);
    const driver = Object.freeze({
      configuration,
      authorityRead(_input: unknown, use: ProviderDriverUse<"authorityRead">) {
        resourceOffered = true;
        use.ownResource({ kind: "provider-response-body-stream", reader });
        return Promise.resolve({ result: { kind: "unavailable" } });
      },
    });
    const fixture = createRequestScopedEntry({ configuration, driver });
    const failure = new Error("producer invocation failed");
    const input: ProviderInput<"authorityRead"> = {
      plan: {
        query: { kind: "scope-fence", scopeKey: "scope" },
        cursor: null,
        limit: 1,
        consistentRead: true,
      },
    };
    let primaryFailure: { readonly error: unknown } | undefined;
    const cleanupFailures: unknown[] = [];

    try {
      const binding = fixture.providerBinding;

      if (!binding) throw new Error("The configured provider binding was not issued");
      const execution = fixture.bridge.nativeRuntime.beginProviderJobExecution(
        fixture.entry,
        binding,
      );
      let caught = false;
      let actualFailure: unknown;

      try {
        fixture.bridge.nativeRuntime.runServerExecution(execution, ({ actual }) => {
          fixture.bridge.nativeRuntime.invokeProviderOperation(actual, "authorityRead", input);
          throw failure;
        });
      } catch (reason) {
        caught = true;
        actualFailure = reason;
      }

      expect(caught).toBe(true);
      expect(actualFailure).toBe(failure);
      const child = fixture.bridge.nativeRuntime.finishExecutionAdmission(execution);
      const childOutcome = child.then(
        () => ({ kind: "fulfilled" as const }),
        (reason: unknown) => ({ kind: "rejected" as const, reason }),
      );

      fixture.bridge.nativeRuntime.beginClose();
      let drainSettled = false;
      const drain = fixture.bridge.nativeRuntime.drain().then(
        () => {
          drainSettled = true;
          return { kind: "fulfilled" as const };
        },
        (reason: unknown) => {
          drainSettled = true;
          return { kind: "rejected" as const, reason };
        },
      );

      await withTestDeadline(cancellationStarted.promise, "real reader cancellation start");
      expect(drainSettled).toBe(false);
      cancellation.reject(cleanupFailure);
      expect(await withTestDeadline(childOutcome, "native child retirement")).toStrictEqual({
        kind: "rejected",
        reason: cleanupFailure,
      });
      const outcome = await withTestDeadline(drain, "native module retirement");

      if (outcome.kind !== "rejected") throw new Error("Cleanup failure did not reject the drain");
      const leaves = (reason: unknown): unknown[] =>
        reason instanceof AggregateError ? reason.errors.flatMap(leaves) : [reason];

      expect(leaves(outcome.reason).some((reason) => Object.is(reason, cleanupFailure))).toBe(true);
    } catch (error) {
      primaryFailure = { error };
    } finally {
      try {
        cancellation.reject(cleanupFailure);
      } catch (error) {
        cleanupFailures.push(error);
      }

      try {
        fixture.bridge.nativeRuntime.beginClose();
      } catch (error) {
        cleanupFailures.push(error);
      }

      if (!resourceOffered) {
        try {
          reader.releaseLock();
        } catch (error) {
          cleanupFailures.push(error);
        }
      }

      try {
        await withTestDeadline(
          fixture.bridge.nativeRuntime.drain().then(
            () => undefined,
            () => undefined,
          ),
          "provider throw cleanup",
        );
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    if (primaryFailure && cleanupFailures.length > 0)
      throw new AggregateError(
        [primaryFailure.error, ...cleanupFailures],
        "Provider throw control and cleanup failed",
      );

    if (primaryFailure) throw primaryFailure.error;
    if (cleanupFailures.length === 1) throw cleanupFailures[0];

    if (cleanupFailures.length > 1)
      throw new AggregateError(cleanupFailures, "Provider throw cleanup failed");
  },
  20_000,
);

test("native static execution preserves no-backend scope, transparent carrier, and original operation channels", async () => {
  const { bridge, entry, requestScope } = createRequestScopedEntry();
  const outerContext = Object.freeze({});
  let execution: ReturnType<typeof bridge.nativeRuntime.beginStaticBuildExecution> | undefined;
  let originals:
    | {
        readonly result: Promise<unknown>;
        readonly settled: Promise<unknown>;
        readonly retired: Promise<void>;
      }
    | undefined;

  try {
    const operation = requestScope.run(outerContext, () => {
      const issuedExecution = bridge.nativeRuntime.beginStaticBuildExecution(entry);

      execution = issuedExecution;
      const actual = bridge.nativeRuntime.actualExecutionContextFor(issuedExecution);

      expect(actual.binding).toBeUndefined();
      expect(actual.scope).not.toBe(outerContext);
      expect(() =>
        bridge.nativeRuntime.runServerExecution(issuedExecution, () => {
          throw new Error("A premature static producer must not run");
        }),
      ).toThrow(TypeError);

      for (const command of ["constructor", "toString", "__proto__"]) {
        expect(() =>
          Reflect.apply(bridge.nativeRuntime.invokeProviderOperation, bridge.nativeRuntime, [
            actual,
            command,
            undefined,
          ]),
        ).toThrow("A provider command must be one of the fixed Runtime operations");
      }

      const lifetime =
        bridge.nativeRuntime.acquireExecutionServerRenderSessionLifetime(issuedExecution);

      return bridge.nativeRuntime.runServerExecution(issuedExecution, (context) => {
        expect(requestScope.getStore()).toBe(issuedExecution);
        expect(context.execution).toBe(issuedExecution);
        expect(context.actual).toBe(actual);

        const scopePromise = Promise.resolve("transparent server scope result");
        const scopedResult = runWithServerScope(issuedExecution, () => {
          expect(requestScope.getStore()).toBe(issuedExecution);
          expect(() =>
            bridge.nativeRuntime.invokeProviderOperation(
              actual,
              "authorityRead",
              undefined as never,
            ),
          ).toThrow(TypeError);

          return scopePromise;
        });

        expect(scopedResult).toBe(scopePromise);

        const result = Promise.resolve("original callback result");
        const settled = Promise.resolve("original callback settlement");
        const retired = lifetime.retire();

        originals = Object.freeze({ result, settled, retired });

        return originals;
      });
    });

    if (!execution || !originals)
      throw new Error("The native execution producer did not retain its original operation");

    expect(requestScope.getStore()).toBeUndefined();
    expect(operation.result).toBe(originals.result);
    expect(operation.settled).toBe(originals.settled);
    expect(operation.retired).toBe(originals.retired);
    expect(operation.result).not.toBe(operation.settled);
    expect(operation.retired).not.toBe(operation.result);

    await operation.result;
    await operation.settled;
    await operation.retired;
  } finally {
    bridge.nativeRuntime.beginClose();
    await bridge.nativeRuntime.drain().catch(() => undefined);
  }
});

test("module close cleans provider readers from an admitted command and its late continuation", async () => {
  function deferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });

    return { promise, resolve, reject };
  }

  const events: string[] = [];

  function createObservedReader(name: string) {
    const cancellationCompletion = deferred<void>();
    const cancellationStarted = deferred<void>();
    const consumerCompletion = deferred<void>();
    const readCompleted = deferred<void>();
    let cancelCalls = 0;
    let releaseCalls = 0;
    let cancelOriginal: Promise<void> | undefined;
    let cancelReason: unknown;
    const stream = new ReadableStream<Uint8Array>({
      cancel(_reason) {
        return cancellationCompletion.promise;
      },
    });
    const reader = stream.getReader();
    const intrinsicCancel = reader.cancel;
    const intrinsicReleaseLock = reader.releaseLock;

    Object.defineProperty(reader, "cancel", {
      configurable: true,
      value: function (
        this: ReadableStreamDefaultReader<Uint8Array>,
        reason?: unknown,
      ): Promise<void> {
        cancelCalls++;
        cancelReason = reason;
        const original = Reflect.apply(intrinsicCancel, this, [reason]) as Promise<void>;

        cancelOriginal = original;
        events.push(name + ":cancel-called");
        cancellationStarted.resolve(undefined);

        return original;
      },
    });
    Object.defineProperty(reader, "releaseLock", {
      configurable: true,
      value: function (this: ReadableStreamDefaultReader<Uint8Array>): void {
        releaseCalls++;
        events.push(name + ":lock-released");
        Reflect.apply(intrinsicReleaseLock, this, []);
      },
    });

    return {
      stream,
      reader,
      cancellationCompletion,
      cancellationStarted,
      consumerCompletion,
      readCompleted,
      get cancelCalls() {
        return cancelCalls;
      },
      get releaseCalls() {
        return releaseCalls;
      },
      get cancelOriginal() {
        return cancelOriginal;
      },
      get cancelReason() {
        return cancelReason;
      },
    };
  }

  const configuration = Object.freeze({
    schemaVersion: 1,
    applicationId: "runtime-shutdown-test",
    publicationId: "runtime-shutdown-publication",
    partitionId: "runtime-shutdown-partition",
    publicationRevision: "runtime-shutdown-activation",
    resources: Object.freeze({
      provider: "cloudflare",
      accountId: "runtime-shutdown-account",
      workerName: "runtime-shutdown-worker",
      durableObjectClassName: "RuntimeShutdownObject",
      durableObjectNamespaceId: "runtime-shutdown-namespace",
      r2BucketName: "runtime-shutdown-artifacts",
    }),
  });
  let closeModule!: () => void;
  let commandOriginal: Promise<unknown> | undefined;
  let commandUse: ProviderDriverUse<"authorityRead">["commandUse"] | undefined;
  let firstReader: ReturnType<typeof createObservedReader> | undefined;
  let lateReader: ReturnType<typeof createObservedReader> | undefined;
  let firstToken: ProviderCleanupToken | undefined;
  let lateToken: ProviderCleanupToken | undefined;
  let firstConsumerOriginal: Promise<ProviderBodyOutcome> | undefined;
  let invocation: OwnedProviderInvocation<"authorityRead"> | undefined;
  let producerSettled: Promise<unknown> | undefined;
  let commandSettled = false;
  let commandPendingAtClose = false;
  let firstReadPendingAtClose = false;
  let cleanupDeferredUntilHandoff = false;
  let lateResourceCreated!: ReturnType<typeof deferred<void>>;

  const driver = Object.freeze({
    configuration,
    authorityRead(_input: unknown, use: ProviderDriverUse<"authorityRead">): Promise<unknown> {
      commandUse = use.commandUse;

      const first = createObservedReader("first");

      firstReader = first;
      const firstCleanupToken = use.ownResource({
        kind: "provider-response-body-stream",
        reader: first.reader,
      });

      firstToken = firstCleanupToken;
      const firstRead = use.startResource(firstCleanupToken).read();
      let firstReadSettled = false;

      void firstRead.then(() => {
        firstReadSettled = true;
        first.readCompleted.resolve(undefined);
      });

      const firstConsumer: Promise<ProviderBodyOutcome> = firstRead.then(async (outcome) => {
        await first.consumerCompletion.promise;
        events.push("first:consumer-settled");

        return { kind: outcome.done ? "cancelled" : "eof" } as ProviderBodyOutcome;
      });

      firstConsumerOriginal = firstConsumer;
      lateResourceCreated = deferred<void>();

      const command = firstConsumer.then(async () => {
        events.push("command:late-continuation");

        const late = createObservedReader("late");

        lateReader = late;
        events.push("late:resource-own-started");
        const token = use.ownResource({
          kind: "provider-response-body-stream",
          reader: late.reader,
        });

        lateToken = token;
        events.push("late:resource-owned");
        lateResourceCreated.resolve(undefined);

        await late.cancellationStarted.promise;

        if (!late.cancelOriginal)
          throw new Error("The unhanded reader did not retain its actual cancel Promise");

        const cancellationOriginal = late.cancelOriginal;

        await cancellationOriginal;
        events.push("late:cancellation-acknowledged");

        return undefined;
      });

      commandOriginal = command;
      void command.then(
        () => {
          commandSettled = true;
          events.push("command:settled");
        },
        () => {
          commandSettled = true;
          events.push("command:settled");
        },
      );
      commandPendingAtClose = !commandSettled;
      firstReadPendingAtClose = !firstReadSettled && first.stream.locked;

      events.push("first:read-started");
      closeModule();
      events.push("module:close-returned");
      cleanupDeferredUntilHandoff =
        first.cancelCalls === 0 && first.stream.locked && !firstReadSettled;

      events.push("first:handoff-started");
      use.handoffResource(firstCleanupToken, firstConsumer);
      events.push("first:handoff-returned");

      return command;
    },
  });

  const fixture = createRequestScopedEntry({ configuration, driver });

  closeModule = () => fixture.bridge.nativeRuntime.beginClose();

  await runWithTestCleanup(
    "provider module-shutdown reader retirement",
    async () => {
      const binding = fixture.providerBinding;

      if (!binding)
        throw new Error("The configured provider binding was not issued for the actual entry");

      const execution = fixture.bridge.nativeRuntime.beginProviderJobExecution(
        fixture.entry,
        binding,
      );
      const operation = fixture.bridge.nativeRuntime.runServerExecution(execution, (context) => {
        invocation = fixture.bridge.nativeRuntime.invokeProviderOperation(
          context.actual,
          "authorityRead",
          undefined as never,
        );

        return Object.freeze({
          result: invocation.result,
          settled: (producerSettled = invocation.result.then(
            () => undefined,
            () => undefined,
          )),
          retired: invocation.retired,
        });
      });

      if (!invocation || !commandOriginal || !firstReader || !firstToken || !commandUse)
        throw new Error("The actual provider command did not retain its original reader work");

      const exactInvocation = invocation;
      const exactCommandOriginal = commandOriginal;
      const exactFirstReader = firstReader;
      const exactFirstToken = firstToken;
      const exactCommandUse = commandUse;

      expect(operation.result).toBe(exactInvocation.result);
      expect(Object.is(operation.settled, producerSettled)).toBe(true);
      expect(operation.settled).not.toBe(operation.result);
      expect(operation.retired).toBe(exactInvocation.retired);
      expect(Object.is(exactInvocation.result, exactCommandOriginal)).toBe(true);
      expect(exactInvocation.use).toBe(exactCommandUse);
      expect(exactInvocation.use.retired).toBe(exactInvocation.retired);
      expect(commandPendingAtClose).toBe(true);
      expect(firstReadPendingAtClose).toBe(true);
      expect(cleanupDeferredUntilHandoff).toBe(true);
      expect(exactFirstReader.cancelCalls).toBe(1);
      expect(exactFirstReader.releaseCalls).toBe(0);
      expect(exactFirstReader.stream.locked).toBe(true);

      let retirementSettled = false;

      void exactInvocation.retired.then(
        () => {
          retirementSettled = true;
        },
        () => {
          retirementSettled = true;
        },
      );

      await withTestDeadline(
        exactFirstReader.cancellationStarted.promise,
        "first reader cancellation request",
      );

      if (!exactFirstReader.cancelOriginal)
        throw new Error("The first reader did not retain its actual cancel Promise");

      const firstCancellationOriginal = exactFirstReader.cancelOriginal;

      expect(exactFirstReader.cancelReason).toBeInstanceOf(Error);
      expect(events.indexOf("module:close-returned")).toBeLessThan(
        events.indexOf("first:cancel-called"),
      );
      expect(events.indexOf("first:handoff-started")).toBeLessThan(
        events.indexOf("first:cancel-called"),
      );
      expect(events.indexOf("first:cancel-called")).toBeGreaterThanOrEqual(0);

      const firstCleanup = exactCommandUse.cleanupResource(exactFirstToken);

      expect(firstCleanup).toBe(firstCancellationOriginal);

      exactFirstReader.cancellationCompletion.resolve(undefined);
      await withTestDeadline(firstCancellationOriginal, "first reader cancellation completion");
      await withTestDeadline(
        exactFirstReader.readCompleted.promise,
        "first reader read completion",
      );

      expect(exactFirstReader.releaseCalls).toBe(0);
      expect(exactFirstReader.stream.locked).toBe(true);
      expect(retirementSettled).toBe(false);
      expect(commandSettled).toBe(false);

      if (!firstConsumerOriginal) throw new Error("The first consumer original was not retained");

      const exactFirstConsumer = firstConsumerOriginal;

      exactFirstReader.consumerCompletion.resolve(undefined);
      await withTestDeadline(exactFirstConsumer, "first provider consumer original");
      await withTestDeadline(
        lateResourceCreated.promise,
        "late resource from the admitted command",
      );

      if (!lateReader || !lateToken)
        throw new Error("The admitted command did not retain its later unhanded reader resource");

      const exactLateReader = lateReader;
      const exactLateToken = lateToken;

      expect(exactLateReader.cancelCalls).toBe(1);
      expect(exactLateReader.releaseCalls).toBe(0);
      expect(exactLateReader.stream.locked).toBe(true);
      expect(commandSettled).toBe(false);
      expect(events.indexOf("module:close-returned")).toBeLessThan(
        events.indexOf("command:late-continuation"),
      );
      expect(events.indexOf("command:late-continuation")).toBeLessThan(
        events.indexOf("late:resource-own-started"),
      );
      expect(events.indexOf("late:resource-own-started")).toBeLessThan(
        events.indexOf("late:cancel-called"),
      );
      expect(events.indexOf("late:cancel-called")).toBeLessThan(
        events.indexOf("late:resource-owned"),
      );

      await withTestDeadline(
        exactLateReader.cancellationStarted.promise,
        "late unhanded reader cancellation request",
      );

      if (!exactLateReader.cancelOriginal)
        throw new Error("The late reader did not retain its actual cancel Promise");

      const lateCancellationOriginal = exactLateReader.cancelOriginal;

      expect(exactLateReader.cancelReason).toBe(exactFirstReader.cancelReason);

      const lateCleanup = exactCommandUse.cleanupResource(exactLateToken);

      expect(lateCleanup).toBe(lateCancellationOriginal);

      exactLateReader.cancellationCompletion.resolve(undefined);
      await withTestDeadline(lateCancellationOriginal, "late reader cancellation completion");

      expect(exactLateReader.releaseCalls).toBe(1);
      expect(exactLateReader.stream.locked).toBe(false);

      await withTestDeadline(exactCommandOriginal, "original provider command");
      await withTestDeadline(exactInvocation.retired, "provider command physical retirement");

      expect(commandSettled).toBe(true);
      expect(retirementSettled).toBe(true);
      expect(exactFirstReader.releaseCalls).toBe(1);
      expect(exactLateReader.releaseCalls).toBe(1);
      expect(exactFirstReader.stream.locked).toBe(false);
      expect(exactLateReader.stream.locked).toBe(false);
      expect(events.indexOf("first:cancel-called")).toBeLessThan(events.indexOf("command:settled"));
      expect(events.indexOf("late:cancel-called")).toBeLessThan(events.indexOf("command:settled"));

      await withTestDeadline(fixture.bridge.nativeRuntime.drain(), "native module shutdown");
    },
    async () => {
      const cleanupFailures: unknown[] = [];

      try {
        fixture.bridge.nativeRuntime.beginClose();
      } catch (reason) {
        cleanupFailures.push(reason);
      }

      try {
        if (firstToken && commandUse) commandUse.cleanupResource(firstToken);
      } catch (reason) {
        cleanupFailures.push(reason);
      }

      firstReader?.cancellationCompletion.resolve(undefined);
      firstReader?.consumerCompletion.resolve(undefined);

      const observedCommand = commandOriginal?.then(
        () => undefined,
        () => undefined,
      );

      if (observedCommand) {
        try {
          await withTestDeadline(
            Promise.race([lateResourceCreated.promise, observedCommand]),
            "late provider resource cleanup boundary",
          );
        } catch (reason) {
          cleanupFailures.push(reason);
        }
      }

      try {
        if (lateToken && commandUse) commandUse.cleanupResource(lateToken);
      } catch (reason) {
        cleanupFailures.push(reason);
      }

      lateReader?.cancellationCompletion.resolve(undefined);

      if (observedCommand) {
        try {
          await withTestDeadline(observedCommand, "provider command test cleanup");
        } catch (reason) {
          cleanupFailures.push(reason);
        }
      }

      try {
        await withTestDeadline(
          fixture.bridge.nativeRuntime.drain().then(
            () => undefined,
            () => undefined,
          ),
          "native module test cleanup",
        );
      } catch (reason) {
        cleanupFailures.push(reason);
      }

      if (cleanupFailures.length > 0)
        throw new AggregateError(cleanupFailures, "Provider module-shutdown test cleanup failed");
    },
  );
});
