import { expect, test } from "bun:test";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { Window } from "happy-dom";
import { AsyncLocalStorage } from "node:async_hooks";
import { createGraph, createMutation, createQuery, defineContract, subscribe } from "aeolia";
import { createClient } from "../../packages/hesperia/src/client.ts";
import { bindImported, createRequestApiScope } from "../../packages/hesperia/src/data/api.ts";
import { createContractApi } from "../../packages/hesperia/src/data/contract.ts";
import {
  bootstrapDataBindingRoot,
  createDataApplication,
} from "../../packages/hesperia/src/data/environment.ts";
import { createTask } from "../../packages/hesperia/src/data/task.ts";
import type { Task } from "../../packages/hesperia/src/data/types.ts";
import {
  registerNativeQueryObservation,
  registerNativeQueryProfile,
  type MappedObservation,
  type NativeObservationReceiver,
} from "../../packages/hesperia/src/data/native-observation.ts";
import { defineComponent } from "../../packages/hesperia/src/runtime/components.ts";
import { createRuntimeRoot } from "../../packages/hesperia/src/runtime/dom.ts";
import {
  acquireServerRenderSessionLifetime,
  renderServerComponent,
  serverText,
} from "../../packages/hesperia/src/runtime/host.ts";
import { createNativeModuleEntryBridge } from "../../packages/hesperia/src/runtime/native-owner.ts";
import {
  readOwnerCleanupDisposition,
  RenderFault,
  type Owner,
} from "../../packages/hesperia/src/runtime/owner.ts";
import type { NativeHttpRequestUseV1 } from "../../packages/hesperia/src/runtime/native-http-work.ts";
import { withAeolia } from "../../packages/hesperia/src/aeolia/index.ts";

test("native module drain waits for a real data query's original fetch after Graph abort", async () => {
  const window = new Window({ url: "https://native-data.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const heldFetch = Promise.withResolvers<string>();
  const fetchStarted = Promise.withResolvers<void>();
  const bootstrapFailure = new Error("entry bootstrap failed after the data query started");
  const bridge = createNativeModuleEntryBridge("native-data-lifetime");
  let querySignal: AbortSignal | undefined;
  let releaseProgressGraph: (() => void) | undefined;

  const query = createQuery({
    name: "native-data-lifetime.held",
    key: (input: string) => `native-data-lifetime/${input}`,
    fetch: (_input: string, { abortSignal }) => {
      querySignal = abortSignal;
      fetchStarted.resolve();

      return heldFetch.promise;
    },
  });
  const contract = defineContract({
    namespace: "native-data-lifetime",
    operations: { query },
  });

  try {
    const graph = bridge.acquireGraphConstruction().create(createGraph, { contract });

    bootstrapDataBindingRoot(runtime.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const imported = withAeolia(graph, contract);
    const api = bindImported(runtime.owner, imported) as typeof imported;
    const pending = api.query("held");

    void pending.ready.catch(() => undefined);

    await fetchStarted.promise;

    const drain = bridge.nativeRuntime.drain();
    let drainSettled = false;
    const drainOutcome = drain.then(
      () => {
        drainSettled = true;

        return { kind: "fulfilled" as const };
      },
      (reason: unknown) => {
        drainSettled = true;

        return { kind: "rejected" as const, reason };
      },
    );

    bridge.failEntryBootstrap(bootstrapFailure);
    bridge.nativeRuntime.beginClose();

    expect(querySignal?.aborted).toBe(true);

    expect(bridge.nativeRuntime.drain()).toBe(drain);

    const progressQuery = createQuery({
      name: "native-data-lifetime.progress",
      key: (input: string) => `native-data-lifetime-progress/${input}`,
      fetch: async (input: string) => `completed ${input}`,
    });
    const progressContract = defineContract({
      namespace: "native-data-lifetime-progress",
      operations: { query: progressQuery },
    });
    const progressGraph = createGraph({ contract: progressContract });

    releaseProgressGraph = () => progressGraph.dispose();

    const progressImported = withAeolia(progressGraph, progressContract);
    const progressApi = bindImported(runtime.owner, progressImported) as typeof progressImported;

    expect(await progressApi.query("barrier").ready).toBe("completed barrier");

    expect(drainSettled).toBe(false);

    heldFetch.resolve("late response");

    const closeOutcome = await drainOutcome;

    if (closeOutcome.kind !== "rejected")
      throw new Error("A failed entry must reject its cached drain");

    const closeFailures =
      closeOutcome.reason instanceof AggregateError
        ? [...closeOutcome.reason.errors]
        : [closeOutcome.reason];

    expect(
      closeFailures.some(
        (failure) =>
          failure instanceof Error &&
          failure.message === "Native entry construction is unacknowledged" &&
          failure.cause === bootstrapFailure,
      ),
    ).toBe(true);
  } finally {
    bridge.failEntryBootstrap(bootstrapFailure);
    bridge.nativeRuntime.beginClose();
    heldFetch.resolve("released during cleanup");

    await bridge.nativeRuntime.drain().catch(() => undefined);

    runtime.owner.dispose();
    releaseProgressGraph?.();
    window.close();
  }
});

test("native request context binds the exact Host Owner and Data API scope", async () => {
  const buildIdentity = "native-request-context";
  const bridge = createNativeModuleEntryBridge(buildIdentity);
  const requestScope = new AsyncLocalStorage<object>();
  const application = createDataApplication();
  const heldFetch = Promise.withResolvers<string>();
  const heldTask = Promise.withResolvers<string>();
  const moduleProgressFetch = Promise.withResolvers<string>();
  const fetchStarted = Promise.withResolvers<void>();
  const moduleProgressStarted = Promise.withResolvers<void>();
  const progressWindow = new Window({ url: "https://native-request-context-progress.test/" });
  const progressRuntime = createRuntimeRoot(progressWindow.document.body as unknown as Element);
  const ownerCleanupGate = Promise.withResolvers<void>();
  const ownerCleanupStarted = Promise.withResolvers<void>();
  const semanticTaskFailure = new Error("native task semantic failure");
  const synchronousTaskFailure = new Error("native task synchronous failure");
  const synchronousFactoryFailure = new Error("native task factory failure");
  const dataBinding = {
    application,
    security: () => ({ kind: "none" as const }),
  };
  const query = createQuery<string, string, string>({
    name: "native-request-context.value",
    key: (input: string) => `native-request-context/${input}`,
    fetch: (input: string) => {
      if (input === "module-progress") {
        moduleProgressStarted.resolve();

        return moduleProgressFetch.promise.then(() => `loaded ${input}`);
      }

      fetchStarted.resolve();

      return heldFetch.promise.then(() => `loaded ${input}`);
    },
  });
  const contract = defineContract({
    namespace: "native-request-context",
    operations: { query },
  });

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
  const uses: NativeHttpRequestUseV1[] = [];
  let firstTaskRun: PromiseLike<string> | undefined;
  let latestTaskRun: PromiseLike<string> | undefined;
  let semanticFailureTaskRun: PromiseLike<string> | undefined;
  let synchronousFailureTaskRun: PromiseLike<string> | undefined;
  let factoryFailureTaskRun: PromiseLike<string> | undefined;
  let throwFactoryNext = false;
  let firstTaskController: Task<string, string> | undefined;
  let firstSessionOwner: Owner | undefined;
  let firstOwnerRetirement: Promise<void> | undefined;

  bridge.nativeRuntime.completeEntryConstruction(construction, entry, companion);

  const graph = bridge.acquireGraphConstruction().create(createGraph, { contract });

  try {
    const firstRequest = new Request("https://native-request-context.test/first");
    const firstUse = bridge.nativeRuntime.acquireHttpRequestUse(entry, firstRequest);

    uses.push(firstUse);
    bridge.nativeRuntime.claimHttpRequestUse(entry, firstRequest);

    let firstContext: object | undefined;
    let firstQuery: Promise<string> | undefined;
    const firstOperation = bridge.runRequestSessionLifetime(
      bridge.moduleCustody,
      entry,
      firstRequest,
      firstUse,
      (lifetime, requestExecutionContext) => {
        firstContext = requestExecutionContext;

        const session = lifetime.create("native-request-context:first", {
          dataBinding,
          requestExecutionContext,
        });

        firstSessionOwner = session.owner;
        createClient(session.owner).cleanup(() => {
          firstOwnerRetirement = session.owner.dispose();
          ownerCleanupStarted.resolve();
          return ownerCleanupGate.promise;
        });
        session.setApiScope(createRequestApiScope(session.owner.signal));

        const imported = withAeolia(graph, contract);
        const api = bindImported(session.owner, imported) as typeof imported;
        const pending = api.query("first");
        const requestReady = pending.ready;

        firstQuery = requestReady;

        void requestReady.catch(() => undefined);

        const requestComponent = defineComponent((owner) => {
          expect(owner).toBe(session.owner);

          const task = createTask<string, string>(owner, () => {
            if (throwFactoryNext) {
              throwFactoryNext = false;
              throw synchronousFactoryFailure;
            }

            return (input: string) => {
              if (input === "original") return heldTask.promise;
              if (input === "semantic-failure") return Promise.reject(semanticTaskFailure);
              if (input === "synchronous-failure") throw synchronousTaskFailure;

              return "latest";
            };
          });

          firstTaskController = task;

          expect(() => task.run("during-body")).toThrow("component body");

          return serverText(owner, () => "native request context");
        });

        renderServerComponent(session, requestComponent, {});

        if (!firstTaskController)
          throw new Error("The native Host component must provide its Task");

        const originalTaskRun = firstTaskController.run("original");

        firstTaskRun = originalTaskRun;
        void originalTaskRun.then(undefined, () => undefined);
        latestTaskRun = firstTaskController.run("latest");

        const retired = requestReady.then(
          () => lifetime.retire(),
          (reason: unknown) =>
            lifetime.retire().then(() => {
              throw reason;
            }),
        );

        return { retired };
      },
    );

    const admittedContext = firstContext;
    const requestResult = firstQuery;

    if (!admittedContext || !requestResult)
      throw new Error("The native request runner did not provide its Host execution inputs");

    expect(Object.isFrozen(admittedContext)).toBe(true);

    let firstRetired = false;

    void firstOperation.retired.then(
      () => {
        firstRetired = true;
      },
      () => {
        firstRetired = true;
      },
    );

    await fetchStarted.promise;

    if (!firstTaskRun || !latestTaskRun || !firstTaskController)
      throw new Error("The native request task operations were not created");

    await expect(Promise.resolve(firstTaskRun)).rejects.toMatchObject({ name: "AbortError" });
    expect(await latestTaskRun).toBe("latest");

    semanticFailureTaskRun = firstTaskController.run("semantic-failure");
    await expect(Promise.resolve(semanticFailureTaskRun)).rejects.toBe(semanticTaskFailure);

    synchronousFailureTaskRun = firstTaskController.run("synchronous-failure");
    await expect(Promise.resolve(synchronousFailureTaskRun)).rejects.toBe(synchronousTaskFailure);

    throwFactoryNext = true;
    factoryFailureTaskRun = firstTaskController.run("factory-failure");
    await expect(Promise.resolve(factoryFailureTaskRun)).rejects.toBe(synchronousFactoryFailure);

    expect(firstRetired).toBe(false);

    const liveRequest = new Request("https://native-request-context.test/live-mismatch");
    const liveUse = bridge.nativeRuntime.acquireHttpRequestUse(entry, liveRequest);

    uses.push(liveUse);
    bridge.nativeRuntime.claimHttpRequestUse(entry, liveRequest);

    let liveContext: object | undefined;
    let liveFailure: unknown;

    try {
      bridge.runRequestSessionLifetime(
        bridge.moduleCustody,
        entry,
        liveRequest,
        liveUse,
        (lifetime, requestExecutionContext) => {
          liveContext = requestExecutionContext;

          if (requestExecutionContext === admittedContext)
            throw new Error("A distinct request received the first request context");

          lifetime.create("native-request-context:live-mismatch", {
            dataBinding,
            requestExecutionContext: admittedContext,
          });

          return { retired: lifetime.retire() };
        },
      );
    } catch (error) {
      liveFailure = error;
    }

    expect(liveContext).toBeDefined();
    expect(liveContext).not.toBe(admittedContext);
    expect(liveFailure).toBeInstanceOf(TypeError);
    expect((liveFailure as Error).message).toBe(
      "A server session requires the request context for its exact native reservation",
    );

    liveUse.failDispatch(new Error("Finish the live-mismatch request"));
    await liveUse.requestScopeRetired.catch(() => undefined);
    await liveUse.retired.catch(() => undefined);

    heldFetch.resolve("complete the original query");

    expect(await requestResult).toBe("loaded first");

    await ownerCleanupStarted.promise;

    if (!firstSessionOwner) throw new Error("The native request Owner was not retained");

    expect(readOwnerCleanupDisposition(firstSessionOwner)).toStrictEqual({ state: "pending" });

    if (!firstOwnerRetirement)
      throw new Error("The cached Owner retirement operation was not retained");

    const sameOwnerRetirement = firstSessionOwner.dispose();

    expect(sameOwnerRetirement).toBe(firstOwnerRetirement);

    ownerCleanupGate.resolve();
    await sameOwnerRetirement;

    expect(readOwnerCleanupDisposition(firstSessionOwner)).toStrictEqual({ state: "settled" });

    bootstrapDataBindingRoot(progressRuntime.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });
    const moduleImported = withAeolia(graph, contract);
    const moduleApi = bindImported(progressRuntime.owner, moduleImported) as typeof moduleImported;

    progressRuntime.owner.commit();

    const moduleProgress = moduleApi.query("module-progress");
    const moduleProgressReady = moduleProgress.ready;

    void moduleProgressReady.catch(() => undefined);

    await moduleProgressStarted.promise;

    moduleProgressFetch.resolve("source Graph progress completed");
    expect(await moduleProgressReady).toBe("loaded module-progress");
    await progressRuntime.owner.dispose();

    expect(firstRetired).toBe(false);

    heldTask.resolve("complete the canceled original task");
    await heldTask.promise;

    await firstOperation.retired;
    await firstUse.requestScopeRetired.catch(() => undefined);

    firstUse.failDispatch(new Error("Finish the first request dispatch"));
    await firstUse.retired.catch(() => undefined);

    const staleRequest = new Request("https://native-request-context.test/stale-mismatch");
    const staleUse = bridge.nativeRuntime.acquireHttpRequestUse(entry, staleRequest);

    uses.push(staleUse);
    bridge.nativeRuntime.claimHttpRequestUse(entry, staleRequest);

    let staleContext: object | undefined;
    let staleFailure: unknown;

    try {
      bridge.runRequestSessionLifetime(
        bridge.moduleCustody,
        entry,
        staleRequest,
        staleUse,
        (lifetime, requestExecutionContext) => {
          staleContext = requestExecutionContext;

          lifetime.create("native-request-context:stale-mismatch", {
            dataBinding,
            requestExecutionContext: admittedContext,
          });

          return { retired: lifetime.retire() };
        },
      );
    } catch (error) {
      staleFailure = error;
    }

    expect(staleContext).toBeDefined();
    expect(staleContext).not.toBe(admittedContext);
    expect(staleFailure).toBeInstanceOf(TypeError);
    expect((staleFailure as Error).message).toBe(
      "A server session requires its live request execution context",
    );

    staleUse.failDispatch(new Error("Finish the stale-mismatch request"));
    await staleUse.requestScopeRetired.catch(() => undefined);
    await staleUse.retired.catch(() => undefined);
  } finally {
    heldFetch.resolve("released during native request context cleanup");
    heldTask.resolve("released during native task cleanup");
    moduleProgressFetch.resolve("released during module query cleanup");
    ownerCleanupGate.resolve();

    try {
      await progressRuntime.owner.dispose();
    } catch {
      // Continue closing the native graph after source Owner cleanup reporting.
    }

    progressWindow.close();
    bridge.nativeRuntime.beginClose();

    for (const use of uses) {
      try {
        use.failDispatch(new Error("Clean up the native request context test"));
      } catch {
        // A completed request use has no dispatch left to fail.
      }

      await use.requestScopeRetired.catch(() => undefined);
      await use.retired.catch(() => undefined);
    }

    try {
      graph.dispose();
    } catch {
      // Continue closing the request owner and module after Graph cleanup.
    }

    await bridge.nativeRuntime.drain().catch(() => undefined);
  }
});

test("native observation close waits for each held original after independent progress", async () => {
  const verifyHeldLast = async (lastHeld: "map" | "schema") => {
    const window = new Window({ url: "https://native-observation-" + lastHeld + ".test/" });
    const runtime = createRuntimeRoot(window.document.body as unknown as Element);
    const bridge = createNativeModuleEntryBridge("native-observation-" + lastHeld);
    const requestScope = new AsyncLocalStorage<object>();
    const heldFetch = Promise.withResolvers<string>();
    const fetchStarted = Promise.withResolvers<void>();
    const mapGuardOriginal = Promise.withResolvers<MappedObservation>();
    const mapJoinOriginal = Promise.withResolvers<MappedObservation>();
    const mapGuardStarted = Promise.withResolvers<void>();
    const mapJoinStarted = Promise.withResolvers<void>();
    const schemaGuardOriginal = Promise.withResolvers<StandardSchemaV1.Result<string>>();
    const schemaJoinOriginal = Promise.withResolvers<StandardSchemaV1.Result<string>>();
    const schemaGuardStarted = Promise.withResolvers<void>();
    const schemaJoinStarted = Promise.withResolvers<void>();
    const stopOriginal = Promise.withResolvers<void>();
    const stopStarted = Promise.withResolvers<void>();
    const application = createDataApplication();
    const observedValues: string[] = [];
    let querySignal: AbortSignal | undefined;
    let observedReceiver: NativeObservationReceiver<string> | undefined;
    let observedStopCalls = 0;
    let synchronousStopCalls = 0;
    const synchronousRelease = new Set([true]);
    let observedStartReturned = false;
    let synchronousStartReturned = false;
    let schemaCalls = 0;
    let stopStoreSubscription: (() => void) | undefined;
    let graphRetirement: Promise<void> | undefined;
    let progressWindow: Window | undefined;
    let progressRuntime: ReturnType<typeof createRuntimeRoot> | undefined;
    let releaseProgressGraph: (() => void) | undefined;
    const progressStarted = Promise.withResolvers<void>();

    bridge.admitRequestScope(() => requestScope);

    const construction = bridge.nativeRuntime.consumeEntryCapability(bridge.entryCapability);
    const entry = Object.freeze({ buildIdentity: "native-observation-" + lastHeld });
    const companion = Object.freeze({
      version: 1 as const,
      entry,
      buildIdentity: "native-observation-" + lastHeld,
      beginClose() {},
      drain() {
        return Promise.resolve();
      },
    });

    bridge.nativeRuntime.completeEntryConstruction(construction, entry, companion);

    const output: StandardSchemaV1<string, string> = {
      "~standard": {
        version: 1,
        vendor: "native-observation-lifetime-test",
        validate(value: unknown) {
          schemaCalls++;

          if (value === "candidate-guard") {
            schemaGuardStarted.resolve();

            if (!observedReceiver)
              throw new Error("The native watch receiver was not retained during installation");

            observedReceiver.notify("late-map-guard");
            observedReceiver.notify("candidate-join");
            observedReceiver.notify("late-map-join");
            observedReceiver.terminate(new Error("The native watch stopped during installation"));

            return schemaGuardOriginal.promise;
          }

          if (value === "candidate-join") {
            schemaJoinStarted.resolve();

            return schemaJoinOriginal.promise;
          }

          return { value: String(value) };
        },
      },
    };
    const observedQuery = registerNativeQueryObservation(
      createQuery<string, string, string>({
        name: "native-observation-lifetime.held-" + lastHeld,
        key: (input: string) => "native-observation-lifetime/" + lastHeld + "/" + input,
        fetch: (_input: string, { abortSignal }) => {
          querySignal = abortSignal;
          fetchStarted.resolve();

          return heldFetch.promise;
        },
      }),
      {
        provider: {},
        representation: {},
        schemas: { output },
        map(event: string) {
          if (event === "late-map-guard") {
            mapGuardStarted.resolve();

            return mapGuardOriginal.promise;
          }

          if (event === "late-map-join") {
            mapJoinStarted.resolve();

            return mapJoinOriginal.promise;
          }

          if (event === "candidate-join") return { kind: "complete", value: "candidate-join" };

          return { kind: "complete", value: "candidate-guard" };
        },
        start(_input, receiver) {
          observedReceiver = receiver;
          receiver.notify("candidate-guard");
          observedStartReturned = true;

          return () => {
            if (!observedStartReturned)
              throw new Error("The actual watch release ran before installation returned");

            observedStopCalls++;
            stopStarted.resolve();

            return stopOriginal.promise;
          };
        },
      },
    );
    const synchronousQuery = registerNativeQueryObservation(
      createQuery<string, string, string>({
        name: "native-observation-lifetime.synchronous-" + lastHeld,
        key: (input: string) => "native-observation-lifetime-sync/" + lastHeld + "/" + input,
        fetch: async () => "synchronous result",
      }),
      {
        provider: {},
        representation: {},
        map(event: string) {
          return { kind: "complete", value: event };
        },
        start(_input, receiver) {
          receiver.terminate(new Error("The synchronous watch stopped during installation"));
          synchronousStartReturned = true;

          const release: () => void = () => {
            if (!synchronousStartReturned)
              throw new Error("The synchronous watch release ran before installation returned");

            synchronousStopCalls++;
            return synchronousRelease.delete(true);
          };

          return release;
        },
      },
    );
    const contract = defineContract({
      namespace: "native-observation-lifetime-" + lastHeld,
      operations: { observed: observedQuery, synchronous: synchronousQuery },
    });
    const graph = bridge.acquireGraphConstruction().create(createGraph, { contract });

    try {
      bootstrapDataBindingRoot(runtime.owner, {
        application,
        security: () => ({ kind: "none" }),
      });

      const imported = withAeolia(graph, contract);
      const api = bindImported(runtime.owner, imported) as typeof imported;
      const observed = api.observed("held");
      const synchronous = api.synchronous("done");
      const observedReady = observed.ready;
      const synchronousReady = synchronous.ready;

      void observedReady.catch(() => undefined);
      void synchronousReady.catch(() => undefined);

      await fetchStarted.promise;
      const observedStore = observed.source;

      if (!observedStore) throw new Error("The active native query must expose its acquired store");

      stopStoreSubscription = subscribe(observedStore, (value) => {
        if (
          [
            "candidate-guard",
            "candidate-join",
            "late map guard",
            "late map join",
            "late schema guard",
            "late schema join",
          ].includes(value)
        )
          observedValues.push(value);
      });

      runtime.owner.commit();

      await Promise.all([
        schemaGuardStarted.promise,
        schemaJoinStarted.promise,
        mapGuardStarted.promise,
        mapJoinStarted.promise,
        stopStarted.promise,
      ]);

      expect(observedStartReturned).toBe(true);
      expect(synchronousStartReturned).toBe(true);
      expect(observedStopCalls).toBe(1);
      expect(synchronousStopCalls).toBe(1);
      expect(schemaCalls).toBe(2);

      const valuesBeforeLateCompletion = [...observedValues];

      mapGuardOriginal.resolve({ kind: "complete", value: "late map guard" });
      schemaGuardOriginal.resolve({ value: "late schema guard" });

      await Promise.all([mapGuardOriginal.promise, schemaGuardOriginal.promise]);

      expect(schemaCalls).toBe(2);
      expect(observedValues).toStrictEqual(valuesBeforeLateCompletion);

      stopStoreSubscription?.();
      stopStoreSubscription = undefined;

      expect(querySignal?.aborted).toBe(false);

      const ownerRetirement = runtime.owner.dispose();

      void ownerRetirement.then(undefined, () => undefined);

      expect(querySignal?.aborted).toBe(false);
      await expect(observedReady).rejects.toMatchObject({ name: "AbortError" });
      expect(querySignal?.aborted).toBe(false);
      expect(observedStopCalls).toBe(1);
      expect(synchronousStopCalls).toBe(1);

      const drain = bridge.nativeRuntime.drain();
      let drainSettled = false;
      const drainOutcome = drain.then(
        () => {
          drainSettled = true;

          return { kind: "fulfilled" as const };
        },
        (reason: unknown) => {
          drainSettled = true;

          return { kind: "rejected" as const, reason };
        },
      );

      bridge.nativeRuntime.beginClose();
      graphRetirement = graph.retire();
      expect(querySignal?.aborted).toBe(true);
      void graphRetirement.then(undefined, () => undefined);

      heldFetch.resolve("late query completion after unsubscribe");
      await heldFetch.promise;

      stopOriginal.reject(undefined);
      await stopOriginal.promise.catch(() => undefined);

      if (lastHeld === "map") {
        schemaJoinOriginal.resolve({ value: "late schema join" });
        await schemaJoinOriginal.promise;
      } else {
        mapJoinOriginal.resolve({ kind: "complete", value: "late map join" });
        await mapJoinOriginal.promise;
      }

      progressWindow = new Window({ url: "https://native-observation-progress.test/" });
      progressRuntime = createRuntimeRoot(progressWindow.document.body as unknown as Element);
      bootstrapDataBindingRoot(progressRuntime.owner, {
        application: createDataApplication(),
        security: () => ({ kind: "none" }),
      });
      const progressQuery = createQuery<string, string, string>({
        name: "native-observation-lifetime.progress-" + lastHeld,
        key: (input: string) => "native-observation-lifetime-progress/" + lastHeld + "/" + input,
        fetch: async (input: string) => {
          progressStarted.resolve();

          return "completed " + input;
        },
      });
      const progressContract = defineContract({
        namespace: "native-observation-lifetime-progress-" + lastHeld,
        operations: { query: progressQuery },
      });
      const progressGraph = createGraph({ contract: progressContract });

      releaseProgressGraph = () => progressGraph.dispose();
      const progressImported = withAeolia(progressGraph, progressContract);
      const progressApi = bindImported(
        progressRuntime.owner,
        progressImported,
      ) as typeof progressImported;

      progressRuntime.owner.commit();
      const progressReady = progressApi.query("barrier").ready;

      void progressReady.catch(() => undefined);

      await progressStarted.promise;
      expect(await progressReady).toBe("completed barrier");

      expect(drainSettled).toBe(false);

      if (lastHeld === "map") {
        mapJoinOriginal.resolve({ kind: "complete", value: "late map join" });
        await mapJoinOriginal.promise;
      } else {
        schemaJoinOriginal.resolve({ value: "late schema join" });
        await schemaJoinOriginal.promise;
      }

      await graphRetirement;

      const closeOutcome = await drainOutcome;

      expect(closeOutcome.kind).toBe("rejected");

      if (closeOutcome.kind !== "rejected")
        throw new Error("Native close must retain the actual watcher cleanup failure");

      expect(closeOutcome.reason).toBeUndefined();
      expect(bridge.nativeRuntime.drain()).toBe(drain);

      await ownerRetirement;
    } finally {
      heldFetch.resolve("released during native observation cleanup");
      mapGuardOriginal.resolve({ kind: "complete", value: "released map guard" });
      mapJoinOriginal.resolve({ kind: "complete", value: "released map join" });
      schemaGuardOriginal.resolve({ value: "released schema guard" });
      schemaJoinOriginal.resolve({ value: "released schema join" });
      stopOriginal.resolve();

      try {
        stopStoreSubscription?.();
      } catch {
        // Continue closing the graph after observer cleanup fails.
      }

      try {
        await runtime.owner.dispose();
      } catch {
        // Continue closing the native owner after Owner cleanup reporting.
      }

      bridge.nativeRuntime.beginClose();

      try {
        await graphRetirement;
      } catch {
        // Continue closing the bridge after native Graph retirement failure.
      }

      await bridge.nativeRuntime.drain().catch(() => undefined);

      try {
        await progressRuntime?.owner.dispose();
      } catch {
        // Continue closing the independent progress owner after query cleanup fails.
      }

      releaseProgressGraph?.();
      progressWindow?.close();
      window.close();
    }
  };

  for (const lastHeld of ["map", "schema"] as const) await verifyHeldLast(lastHeld);
});

test("Host retirement detects its cached wrapper in Owner cleanup", async () => {
  const bridge = createNativeModuleEntryBridge("native-host-retirement-cycle");
  const requestScope = new AsyncLocalStorage<object>();
  const buildIdentity = "native-host-retirement-cycle";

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

  const request = new Request("https://native-host-retirement-cycle.test/");
  const use = bridge.nativeRuntime.acquireHttpRequestUse(entry, request);

  bridge.nativeRuntime.claimHttpRequestUse(entry, request);

  try {
    const sessionOperation = bridge.runRequestSessionLifetime(
      bridge.moduleCustody,
      entry,
      request,
      use,
      (lifetime, requestExecutionContext) => {
        const session = lifetime.create("native-host-retirement-cycle", {
          requestExecutionContext,
        });

        session.owner.onRelease(() => lifetime.retire());

        return { retired: lifetime.retire() };
      },
    );
    const outcome = await sessionOperation.retired.then(
      () => undefined,
      (reason: unknown) => reason,
    );
    const failures = outcome instanceof AggregateError ? [...outcome.errors] : [outcome];
    const cycleFailures = failures.filter(
      (failure) =>
        failure &&
        typeof failure === "object" &&
        "kind" in failure &&
        failure.kind === "cleanup-retirement-cycle" &&
        "incomplete" in failure &&
        failure.incomplete === true,
    );

    expect(cycleFailures).toHaveLength(1);
  } finally {
    bridge.nativeRuntime.beginClose();

    try {
      use.failDispatch(new Error("Finish the Host retirement cycle request"));
    } catch {
      // The request may already have completed through the cycle failure.
    }

    await use.requestScopeRetired.catch(() => undefined);
    await use.retired.catch(() => undefined);
    await bridge.nativeRuntime.drain().catch(() => undefined);
  }
});

test("a server Owner waits for the original superseded mutation on a borrowed Graph", async () => {
  const pending = Promise.withResolvers<string>();
  const caller = new AbortController();
  let originalSignal: AbortSignal | undefined;
  const mutation = createMutation({
    name: "requestless-mutation",
    run(input: string, { abortSignal }) {
      if (input === "next") return Promise.resolve("latest");
      originalSignal = abortSignal;
      return pending.promise;
    },
    affects: [],
  });
  const contract = defineContract({ namespace: "requestless-mutation", operations: { mutation } });
  const graph = createGraph({ contract });
  const lifetime = acquireServerRenderSessionLifetime();

  try {
    const session = lifetime.create("requestless-mutation", {
      dataBinding: {
        application: createDataApplication(),
        security: () => ({ kind: "none" }),
      },
    });
    const task = createContractApi(session.owner, graph, contract).mutation();

    session.owner.commit();
    const first = task.run("held", { abortSignal: caller.signal });
    const next = task.run("next");

    await expect(first).rejects.toHaveProperty("name", "AbortError");
    expect(originalSignal?.aborted).toBe(true);
    expect(caller.signal.aborted).toBe(false);
    expect(await next).toBe("latest");

    const retirement = lifetime.retire();
    const retiredEarly = await Promise.race([
      retirement.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 0)),
    ]);

    expect(retiredEarly).toBe(false);
    pending.resolve("late result");
    await retirement;
    expect(graph.active).toBe(true);
  } finally {
    pending.resolve("released during cleanup");

    try {
      await lifetime.retire();
    } finally {
      graph.dispose();
    }
  }
});

test("requestless server root joins an untracked Graph and its actual context original", async () => {
  const window = new Window({ url: "https://requestless-server-context.test/" });
  const application = createDataApplication();
  const heldFetch = Promise.withResolvers<string>();
  const fetchStarted = Promise.withResolvers<void>();
  const stopOriginal = Promise.withResolvers<void>();
  const stopStarted = Promise.withResolvers<void>();
  let querySignal: AbortSignal | undefined;
  let sessionRetired = false;

  const query = registerNativeQueryObservation(
    createQuery<string, string, string>({
      name: "requestless-server-context.value",
      key: (input: string) => "requestless-server-context/" + input,
      fetch: (_input: string, { abortSignal }) => {
        querySignal = abortSignal;
        fetchStarted.resolve();

        return heldFetch.promise;
      },
    }),
    {
      provider: {},
      representation: {},
      map: (value: string) => ({ kind: "complete", value }) as const,
      start() {
        return () => {
          stopStarted.resolve();

          return stopOriginal.promise;
        };
      },
    },
  );
  const contract = defineContract({
    namespace: "requestless-server-context",
    operations: { query },
  });
  const graph = createGraph({ contract });
  const lifetime = acquireServerRenderSessionLifetime();
  let session: ReturnType<typeof lifetime.create> | undefined;

  try {
    session = lifetime.create("requestless-server-context", {
      dataBinding: {
        application,
        security: () => ({ kind: "none" }),
      },
    });

    const view = createContractApi(session.owner, graph, contract).query("held");

    const savedReady = view.ready;

    void savedReady.catch(() => undefined);

    session.owner.commit();
    await fetchStarted.promise;

    expect(querySignal?.aborted).toBe(false);

    const retirement = lifetime.retire();

    void retirement.then(
      () => {
        sessionRetired = true;
      },
      () => {
        sessionRetired = true;
      },
    );

    expect(querySignal?.aborted).toBe(false);
    await expect(savedReady).rejects.toMatchObject({ name: "AbortError" });
    expect(querySignal?.aborted).toBe(false);
    await stopStarted.promise;

    stopOriginal.reject(undefined);
    await stopOriginal.promise.catch(() => undefined);

    const progressWindow = new Window({ url: "https://requestless-server-progress.test/" });
    const progressRuntime = createRuntimeRoot(progressWindow.document.body as unknown as Element);
    const progressQuery = createQuery<string, string, string>({
      name: "requestless-server-context.progress",
      key: (input: string) => "requestless-server-progress/" + input,
      fetch: async (input: string) => "completed " + input,
    });
    const progressContract = defineContract({
      namespace: "requestless-server-progress",
      operations: { query: progressQuery },
    });
    const progressGraph = createGraph({ contract: progressContract });

    try {
      bootstrapDataBindingRoot(progressRuntime.owner, {
        application: createDataApplication(),
        security: () => ({ kind: "none" }),
      });
      const progressApi = createContractApi(progressRuntime.owner, progressGraph, progressContract);
      const progressReady = progressApi.query("barrier").ready;

      progressRuntime.owner.commit();

      expect(await progressReady).toBe("completed barrier");
    } finally {
      await progressRuntime.owner.dispose().catch(() => undefined);
      progressGraph.dispose();
      progressWindow.close();
    }

    expect(sessionRetired).toBe(false);
    expect(querySignal?.aborted).toBe(false);

    heldFetch.resolve("requestless raw query completed after owner revoke");

    const outcome = await retirement.then(
      () => ({ kind: "fulfilled" as const }),
      (reason: unknown) => ({ kind: "rejected" as const, reason }),
    );

    expect(outcome.kind).toBe("rejected");

    if (outcome.kind !== "rejected")
      throw new Error("The actual stop cleanup failure must remain on the server lifetime");

    expect(outcome.reason).toBeUndefined();
    expect(sessionRetired).toBe(true);
  } finally {
    heldFetch.resolve("released during requestless server cleanup");
    stopOriginal.resolve();

    try {
      await lifetime.retire();
    } catch {
      // Preserve the observed retirement failure while releasing the borrowed Graph.
    }

    graph.dispose();
    window.close();
  }
}, 45_000);

test("a Host request joins its exact Data context and native module drain", async () => {
  const buildIdentity = "native-host-context-owner";
  const bridge = createNativeModuleEntryBridge(buildIdentity);
  const requestScope = new AsyncLocalStorage<object>();
  const application = createDataApplication();
  const heldFetch = Promise.withResolvers<string>();
  const fetchStarted = Promise.withResolvers<void>();
  const mapOriginal = Promise.withResolvers<MappedObservation>();
  const mapStarted = Promise.withResolvers<void>();
  const schemaOriginal = Promise.withResolvers<StandardSchemaV1.Result<string>>();
  const schemaStarted = Promise.withResolvers<void>();
  const stopOriginal = Promise.withResolvers<void>();
  const stopStarted = Promise.withResolvers<void>();
  const dataBinding = {
    application,
    security: () => ({ kind: "none" as const }),
  };
  let querySignal: AbortSignal | undefined;
  let queryReady: Promise<string> | undefined;
  let requestOwner: Owner | undefined;
  let sessionOperation: ReturnType<typeof bridge.runRequestSessionLifetime> | undefined;
  let nativeUse: NativeHttpRequestUseV1 | undefined;
  let responseObserved = false;

  const output: StandardSchemaV1<string, string> = {
    "~standard": {
      version: 1,
      vendor: "native-host-context-owner-test",
      validate(value: unknown) {
        schemaStarted.resolve();

        if (value === "schema-original") return schemaOriginal.promise;

        return { value: String(value) };
      },
    },
  };
  const query = registerNativeQueryObservation(
    createQuery<string, string, string>({
      name: "native-host-context-owner.query",
      key: (input: string) => "native-host-context-owner/" + input,
      fetch: (_input: string, { abortSignal }) => {
        querySignal = abortSignal;
        fetchStarted.resolve();

        return heldFetch.promise;
      },
    }),
    {
      provider: {},
      representation: {},
      schemas: { output },
      map(event: string) {
        mapStarted.resolve();

        if (event === "map-original") return mapOriginal.promise;

        if (event === "schema-original") return { kind: "complete", value: "schema-original" };

        return { kind: "complete", value: "map-original" };
      },
      start(_input, receiver) {
        receiver.notify("map-original");
        receiver.notify("schema-original");

        return () => {
          stopStarted.resolve();

          return stopOriginal.promise;
        };
      },
    },
  );
  const contract = defineContract({
    namespace: "native-host-context-owner",
    operations: { query },
  });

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

  const graph = bridge.acquireGraphConstruction().create(createGraph, { contract });

  try {
    const request = new Request("https://native-host-context-owner.test/request");
    const use = bridge.nativeRuntime.acquireHttpRequestUse(entry, request);

    nativeUse = use;
    bridge.nativeRuntime.claimHttpRequestUse(entry, request);

    const imported = withAeolia(graph, contract);

    sessionOperation = bridge.runRequestSessionLifetime(
      bridge.moduleCustody,
      entry,
      request,
      use,
      (lifetime, requestExecutionContext) => {
        const session = lifetime.create("native-host-context-owner", {
          dataBinding,
          requestExecutionContext,
        });

        requestOwner = session.owner;
        session.setApiScope(createRequestApiScope(session.owner.signal));

        const api = bindImported(session.owner, imported) as typeof imported;
        const view = api.query("held");

        queryReady = view.ready;

        void queryReady.catch(() => undefined);

        session.owner.commit();

        const retired = queryReady.then(
          () => lifetime.retire(),
          (reason: unknown) =>
            lifetime.retire().then(() => {
              throw reason;
            }),
        );

        return { retired };
      },
    );

    const response = use.createBodylessResponse();
    const originalResponse = Promise.resolve(response);

    use.observeResponse(originalResponse);
    expect(await originalResponse).toBe(response);

    const originalDelivery = Promise.resolve();

    use.observeDelivery(response, originalDelivery);
    await originalDelivery;
    responseObserved = true;

    const moduleDrain = bridge.nativeRuntime.drain();
    let drainSettled = false;
    const drainOutcome = moduleDrain.then(
      () => {
        drainSettled = true;

        return { kind: "fulfilled" as const };
      },
      (reason: unknown) => {
        drainSettled = true;

        return { kind: "rejected" as const, reason };
      },
    );

    bridge.nativeRuntime.beginClose();

    await Promise.all([fetchStarted.promise, mapStarted.promise, schemaStarted.promise]);

    expect(querySignal?.aborted).toBe(false);

    if (!requestOwner) throw new Error("The actual Host request Owner must be retained");
    if (!queryReady) throw new Error("The actual Host request query must be retained");

    const requestOwnerClose = requestOwner.dispose();

    void requestOwnerClose.then(undefined, () => undefined);

    expect(querySignal?.aborted).toBe(true);

    const queryReadyOutcome = await queryReady.then(
      () => ({ kind: "fulfilled" as const }),
      (reason: unknown) => ({ kind: "rejected" as const, reason }),
    );

    expect(queryReadyOutcome.kind).toBe("rejected");

    if (queryReadyOutcome.kind !== "rejected")
      throw new Error("Explicit Host Owner disposal must cancel the request query");

    expect(queryReadyOutcome.reason).toBeInstanceOf(DOMException);
    expect(queryReadyOutcome.reason).toMatchObject({ name: "AbortError" });

    heldFetch.resolve("completed Host request query original");
    await heldFetch.promise;

    await stopStarted.promise;

    mapOriginal.resolve({ kind: "complete", value: "released map original" });
    schemaOriginal.resolve({ value: "released schema original" });

    await Promise.all([mapOriginal.promise, schemaOriginal.promise]);

    const progressWindow = new Window({ url: "https://native-host-context-progress.test/" });
    const progressRuntime = createRuntimeRoot(progressWindow.document.body as unknown as Element);
    const progressQuery = createQuery<string, string, string>({
      name: "native-host-context-owner.progress",
      key: (input: string) => "native-host-context-owner-progress/" + input,
      fetch: async (input: string) => "completed " + input,
    });
    const progressContract = defineContract({
      namespace: "native-host-context-owner-progress",
      operations: { query: progressQuery },
    });
    const progressGraph = createGraph({ contract: progressContract });

    try {
      bootstrapDataBindingRoot(progressRuntime.owner, {
        application: createDataApplication(),
        security: () => ({ kind: "none" }),
      });
      const progressApi = bindImported(
        progressRuntime.owner,
        withAeolia(progressGraph, progressContract),
      ) as typeof progressGraph.api;

      progressRuntime.owner.commit();

      expect(await progressApi.query("barrier").ready).toBe("completed barrier");
    } finally {
      await progressRuntime.owner.dispose().catch(() => undefined);
      progressGraph.dispose();
      progressWindow.close();
    }

    let sessionSettled = false;

    void sessionOperation.retired.then(
      () => {
        sessionSettled = true;
      },
      () => {
        sessionSettled = true;
      },
    );

    expect(sessionSettled).toBe(false);
    expect(drainSettled).toBe(false);

    stopOriginal.resolve();

    await expect(sessionOperation.retired).rejects.toBe(queryReadyOutcome.reason);
    await use.requestScopeRetired;
    await use.retired;

    const closeOutcome = await drainOutcome;

    expect(closeOutcome.kind).toBe("fulfilled");

    if (closeOutcome.kind !== "fulfilled")
      throw new Error("The successful Host request must drain its actual module Graph");

    expect(drainSettled).toBe(true);

    await requestOwnerClose;
  } finally {
    heldFetch.resolve("released during Host context cleanup");
    mapOriginal.resolve({ kind: "complete", value: "released map cleanup" });
    schemaOriginal.resolve({ value: "released schema cleanup" });
    stopOriginal.resolve();

    if (nativeUse && !responseObserved) {
      try {
        nativeUse.failDispatch(new Error("Finish the Host context request cleanup"));
      } catch {
        // Preserve the primary test failure if the use already completed.
      }
    }

    bridge.nativeRuntime.beginClose();

    try {
      await requestOwner?.dispose();
    } catch {
      // Continue closing the exact request and module owners.
    }

    await nativeUse?.requestScopeRetired.catch(() => undefined);
    await nativeUse?.retired.catch(() => undefined);
    await sessionOperation?.retired.catch(() => undefined);
    await bridge.nativeRuntime.drain().catch(() => undefined);
    graph.dispose();
  }
}, 45_000);

test("native static execution cancels its local Graph, retains held originals, and leaves the module Graph reusable", async () => {
  const bridge = createNativeModuleEntryBridge("native-static-execution-lifetime");
  const requestScope = new AsyncLocalStorage<object>();
  const heldExecutionFetch = Promise.withResolvers<string>();
  const heldParentCloseFetch = Promise.withResolvers<string>();
  const executionFetchStarted = Promise.withResolvers<void>();
  const parentCloseFetchStarted = Promise.withResolvers<void>();
  const ordinaryFetchStarted = Promise.withResolvers<void>();
  let executionFetchSignal: AbortSignal | undefined;
  let parentCloseFetchSignal: AbortSignal | undefined;
  let executionFetchScope: object | undefined;
  let parentCloseFetchScope: object | undefined;
  let executionFetchOriginal: Promise<string> | undefined;
  let parentCloseFetchOriginal: Promise<string> | undefined;
  let executionFetchSettled = false;
  let parentCloseFetchSettled = false;
  let noBackendFetchStarted = false;
  let noBackendObservationStarted = false;
  let nativeUse: NativeHttpRequestUseV1 | undefined;
  let responseObserved = false;

  bridge.admitRequestScope(() => requestScope);

  const query = createQuery<string, string, string>({
    name: "native-static-execution.value",
    key: (input: string) => "native-static-execution/" + input,
    fetch: (input: string, { abortSignal }) => {
      if (input === "execution-held") {
        executionFetchSignal = abortSignal;
        executionFetchScope = requestScope.getStore();
        executionFetchStarted.resolve();
        const original = heldExecutionFetch.promise.then((value) => {
          executionFetchSettled = true;

          return value;
        });

        executionFetchOriginal = original;

        return original;
      }

      if (input === "parent-held") {
        parentCloseFetchSignal = abortSignal;
        parentCloseFetchScope = requestScope.getStore();
        parentCloseFetchStarted.resolve();
        const original = heldParentCloseFetch.promise.then((value) => {
          parentCloseFetchSettled = true;

          return value;
        });

        parentCloseFetchOriginal = original;

        return original;
      }

      ordinaryFetchStarted.resolve();

      return Promise.resolve("loaded " + input);
    },
  });
  const nativeProfileInputValues: string[] = [];
  const nativeProfileOutputValues: string[] = [];
  const nativeProfileFetchInputs: string[] = [];
  const nativeProfileObservationInputs: string[] = [];
  const nativeProfileInput: StandardSchemaV1<string, string> = {
    "~standard": {
      version: 1,
      vendor: "native-static-execution-lifetime-test",
      validate(value: unknown) {
        const input = String(value);

        nativeProfileInputValues.push(input);

        return { value: input };
      },
    },
  };
  const nativeProfileOutput: StandardSchemaV1<string, string> = {
    "~standard": {
      version: 1,
      vendor: "native-static-execution-lifetime-test",
      validate(value: unknown) {
        const output = String(value);

        nativeProfileOutputValues.push(output);

        return { value: output };
      },
    },
  };
  const nativeProfileQuery = registerNativeQueryObservation(
    createQuery<string, string, string>({
      name: "native-static-execution.profiled",
      key: (input: string) => "native-static-execution/profiled/" + input,
      fetch: (input: string) => {
        nativeProfileFetchInputs.push(input);
        if (input === "no-backend") noBackendFetchStarted = true;

        return Promise.resolve("loaded " + input);
      },
    }),
    {
      provider: Object.freeze({}),
      representation: Object.freeze({}),
      schemas: { input: nativeProfileInput, output: nativeProfileOutput },
      map(event: string) {
        return { kind: "complete", value: event } as const;
      },
      start(input: string, _receiver: NativeObservationReceiver<string>) {
        nativeProfileObservationInputs.push(input);
        if (input === "no-backend") noBackendObservationStarted = true;

        return () => {};
      },
    },
  );
  const contract = defineContract({
    namespace: "native-static-execution",
    operations: { query, nativeProfileQuery },
  });
  const construction = bridge.nativeRuntime.consumeEntryCapability(bridge.entryCapability);
  const entry = Object.freeze({ buildIdentity: "native-static-execution-lifetime" });
  const companion = Object.freeze({
    version: 1 as const,
    entry,
    buildIdentity: "native-static-execution-lifetime",
    beginClose() {},
    drain() {
      return Promise.resolve();
    },
  });

  bridge.nativeRuntime.completeEntryConstruction(construction, entry, companion);

  const moduleGraph = bridge.acquireGraphConstruction().create(createGraph, { contract });
  const application = createDataApplication();
  const dataBinding = {
    application,
    security: () => ({ kind: "none" as const }),
  };
  const startStaticExecution = (
    input: string,
    includeDataBinding: boolean,
    outerContext?: object,
  ) => {
    const start = () => {
      const execution = includeDataBinding
        ? bridge.nativeRuntime.beginStaticBuildExecution(entry, dataBinding)
        : bridge.nativeRuntime.beginStaticBuildExecution(entry);
      const lifetime = bridge.nativeRuntime.acquireExecutionServerRenderSessionLifetime(execution);
      let asyncScope: object | undefined;
      let operation:
        | {
            readonly result: Promise<unknown>;
            readonly settled: Promise<unknown>;
            readonly retired: Promise<void>;
          }
        | undefined;
      let failure: unknown;

      try {
        operation = bridge.nativeRuntime.runServerExecution(execution, (executionContext) => {
          asyncScope = requestScope.getStore();
          const session = lifetime.create("native-static-execution:" + input, {
            ...(includeDataBinding ? { dataBinding } : {}),
            executionContext: executionContext.policyContext,
          });

          session.setApiScope(createRequestApiScope(session.owner.signal));

          const imported = withAeolia(moduleGraph, contract);
          const api = bindImported(session.owner, imported) as typeof imported;
          const pending =
            input === "no-backend" ? api.nativeProfileQuery(input).ready : api.query(input).ready;
          let rejectAbort!: (reason: unknown) => void;
          const aborted = new Promise<never>((_resolve, reject) => {
            rejectAbort = reject;
          });
          const onAbort = (): void => rejectAbort(session.owner.signal.reason);

          session.owner.signal.addEventListener("abort", onAbort, { once: true });

          if (session.owner.signal.aborted) onAbort();

          const result = Promise.race([pending, aborted]);
          const settled = Promise.all([
            result.then(
              () => undefined,
              () => undefined,
            ),
            pending.then(
              () => undefined,
              () => undefined,
            ),
          ]).then(() => {
            session.owner.signal.removeEventListener("abort", onAbort);
          });
          const retired = settled.then(() => lifetime.retire());

          return Object.freeze({ result, settled, retired });
        });
      } catch (reason) {
        failure = reason;
      }

      return { execution, lifetime, asyncScope, operation, failure };
    };

    return outerContext === undefined ? start() : requestScope.run(outerContext, start);
  };

  let firstExecution: ReturnType<typeof startStaticExecution> | undefined;
  let firstRetired = false;
  let requestOwner: Owner | undefined;

  try {
    const outerContext = Object.freeze({});

    firstExecution = startStaticExecution("execution-held", true, outerContext);

    if (!firstExecution.operation)
      throw new Error("The static execution did not return its original operation");

    const firstOperation = firstExecution.operation;

    expect(firstExecution.asyncScope).toBe(firstExecution.execution);
    expect(firstExecution.asyncScope).not.toBe(outerContext);

    void firstOperation.retired.then(
      () => {
        firstRetired = true;
      },
      () => {
        firstRetired = true;
      },
    );
    await executionFetchStarted.promise;
    expect(executionFetchScope).toBe(firstExecution.execution);
    expect(executionFetchSignal?.aborted).toBe(false);

    firstExecution.lifetime.dispose(new Error("Close the first static execution"));

    expect(executionFetchSignal?.aborted).toBe(true);
    expect(executionFetchOriginal).toBeDefined();
    expect(executionFetchSettled).toBe(false);
    const firstResultOutcome = await firstOperation.result.then(
      () => "fulfilled" as const,
      () => "rejected" as const,
    );

    expect(firstResultOutcome).toBe("rejected");
    await Promise.resolve();
    expect(firstRetired).toBe(false);

    heldExecutionFetch.resolve("release the first original fetch");
    await firstOperation.retired;
    expect(executionFetchSettled).toBe(true);
    expect(firstRetired).toBe(true);

    const ordinaryRequest = new Request(
      "https://native-static-execution.test/after-static-retirement",
    );
    const use = bridge.nativeRuntime.acquireHttpRequestUse(entry, ordinaryRequest);

    nativeUse = use;
    bridge.nativeRuntime.claimHttpRequestUse(entry, ordinaryRequest);

    let ordinaryQueryReady: Promise<string> | undefined;
    let nativeProfileReady: Promise<string> | undefined;
    let ordinaryRequestExecutionContext: object | undefined;
    let noBackendExecution: ReturnType<typeof startStaticExecution> | undefined;
    const requestOperation = bridge.runRequestSessionLifetime(
      bridge.moduleCustody,
      entry,
      ordinaryRequest,
      use,
      (lifetime, requestExecutionContext) => {
        ordinaryRequestExecutionContext = requestExecutionContext;
        const session = lifetime.create("native-static-execution:ordinary-request", {
          dataBinding,
          requestExecutionContext,
        });

        requestOwner = session.owner;
        session.setApiScope(createRequestApiScope(session.owner.signal));

        const imported = withAeolia(moduleGraph, contract);
        const api = bindImported(session.owner, imported) as typeof imported;
        const ordinaryReady = api.query("ordinary-after-static").ready;
        const profileReady = api.nativeProfileQuery("parent-profile").ready;

        ordinaryQueryReady = ordinaryReady;
        nativeProfileReady = profileReady;

        noBackendExecution = startStaticExecution("no-backend", false, requestExecutionContext);

        const retired = Promise.all([ordinaryReady, profileReady]).then(
          () => lifetime.retire(),
          (reason: unknown) =>
            lifetime.retire().then(() => {
              throw reason;
            }),
        );

        return { retired };
      },
    );

    if (!ordinaryQueryReady || !nativeProfileReady || !noBackendExecution)
      throw new Error("The ordinary request did not create its actual Host session");

    const ordinaryReady = ordinaryQueryReady;
    const profileReady = nativeProfileReady;
    const isolatedExecution = noBackendExecution;

    await ordinaryFetchStarted.promise;
    expect(await ordinaryReady).toBe("loaded ordinary-after-static");
    expect(await profileReady).toBe("loaded parent-profile");
    await requestOperation.retired;
    expect(nativeProfileInputValues).toStrictEqual(["parent-profile"]);
    expect(nativeProfileOutputValues).toStrictEqual(["loaded parent-profile"]);
    expect(nativeProfileFetchInputs).toStrictEqual(["parent-profile"]);
    expect(nativeProfileObservationInputs).not.toContain("no-backend");

    expect(isolatedExecution.asyncScope).toBe(isolatedExecution.execution);
    expect(isolatedExecution.asyncScope).not.toBe(ordinaryRequestExecutionContext);
    const noBackendOperation = isolatedExecution.operation;
    const noBackendFailure = noBackendOperation
      ? await noBackendOperation.result.then(
          () => undefined,
          (reason: unknown) => reason,
        )
      : isolatedExecution.failure;

    if (noBackendOperation) await noBackendOperation.retired;

    expect(noBackendFailure).toBeInstanceOf(RenderFault);

    if (!(noBackendFailure instanceof RenderFault))
      throw new Error(
        "The profile query without child DataBinding must fail at the data environment",
        {
          cause: noBackendFailure,
        },
      );

    expect(noBackendFailure.kind).toBe("data-binding-environment");
    expect(nativeProfileInputValues).toStrictEqual(["parent-profile"]);
    expect(nativeProfileFetchInputs).toStrictEqual(["parent-profile"]);
    expect(noBackendFetchStarted).toBe(false);
    expect(noBackendObservationStarted).toBe(false);

    const failedExecution = bridge.nativeRuntime.beginStaticBuildExecution(entry);
    const startFailure = new Error("Static producer rejected before returning its operation");
    let observedFailure: unknown;

    bridge.nativeRuntime.acquireExecutionServerRenderSessionLifetime(failedExecution);

    try {
      bridge.nativeRuntime.runServerExecution(failedExecution, () => {
        throw startFailure;
      });
    } catch (reason) {
      observedFailure = reason;
    }

    expect(observedFailure).toBe(startFailure);

    const response = use.createBodylessResponse();

    use.observeResponse(Promise.resolve(response));
    use.observeDelivery(response, Promise.resolve());
    responseObserved = true;

    await use.requestScopeRetired;
    await use.retired;

    const parentCloseExecution = startStaticExecution("parent-held", true);

    if (!parentCloseExecution.operation)
      throw new Error("The second static execution did not return its original operation");

    const secondOperation = parentCloseExecution.operation;

    await parentCloseFetchStarted.promise;
    expect(parentCloseFetchScope).toBe(parentCloseExecution.execution);
    expect(parentCloseFetchSignal?.aborted).toBe(false);

    let secondRetired = false;

    void secondOperation.retired.then(
      () => {
        secondRetired = true;
      },
      () => {
        secondRetired = true;
      },
    );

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

    bridge.nativeRuntime.beginClose();

    expect(() => bridge.nativeRuntime.beginStaticBuildExecution(entry)).toThrow(TypeError);
    expect(() =>
      bridge.nativeRuntime.beginIndependentServerExecution(parentCloseExecution.execution),
    ).toThrow(TypeError);
    expect(parentCloseFetchSignal?.aborted).toBe(true);
    expect(parentCloseFetchOriginal).toBeDefined();
    expect(parentCloseFetchSettled).toBe(false);
    const parentCloseResultOutcome = await secondOperation.result.then(
      () => "fulfilled" as const,
      () => "rejected" as const,
    );

    expect(parentCloseResultOutcome).toBe("rejected");
    await Promise.resolve();
    expect(secondRetired).toBe(false);
    expect(drainSettled).toBe(false);

    heldParentCloseFetch.resolve("release the parent-close original fetch");
    await secondOperation.retired;
    await drain;
    expect(parentCloseFetchSettled).toBe(true);
    expect(secondRetired).toBe(true);
    expect(drainSettled).toBe(true);
  } finally {
    heldExecutionFetch.resolve("released during static execution cleanup");
    heldParentCloseFetch.resolve("released during parent close cleanup");

    if (nativeUse && !responseObserved) {
      try {
        nativeUse.failDispatch(new Error("Finish the static execution request cleanup"));
      } catch {
        // Preserve the primary test failure if the request use already completed.
      }
    }

    bridge.nativeRuntime.beginClose();

    try {
      await bridge.nativeRuntime.drain();
    } catch {
      // Continue releasing the source Graph after native lifetime reporting.
    }

    try {
      await requestOwner?.dispose();
    } catch {
      // Continue closing the source Graph after Owner cleanup reporting.
    }

    try {
      moduleGraph.dispose();
    } catch {
      // The native module close already owns the source Graph retirement.
    }
  }
});

for (const scenario of ["then", "constructor", "rejection"] as const) {
  test(`admitted request retires the original output validation ${scenario}`, async () => {
    const buildIdentity = `native-output-validation-${scenario}`;
    const bridge = createNativeModuleEntryBridge(buildIdentity);
    const requestScope = new AsyncLocalStorage<object>();
    const application = createDataApplication();
    const cause = new Error(`output validation ${scenario}`);
    const validation = Promise.withResolvers<StandardSchemaV1.Result<string>>();
    const original = validation.promise;
    const outputStarted = Promise.withResolvers<void>();
    let validationCalls = 0;
    let fetchCalls = 0;

    if (scenario !== "rejection") {
      Object.defineProperty(original, scenario, {
        configurable: true,
        get() {
          throw cause;
        },
      });
    }

    const query = registerNativeQueryProfile(
      createQuery<string, string, string>({
        name: buildIdentity,
        key: (input) => `${buildIdentity}/${input}`,
        fetch: async () => {
          fetchCalls++;

          return "raw";
        },
      }),
      {
        output: {
          "~standard": {
            version: 1,
            vendor: "test",
            validate(value: unknown) {
              expect(value).toBe("raw");
              validationCalls++;
              outputStarted.resolve();

              return original;
            },
          },
        },
      },
    );
    const contract = defineContract({ namespace: buildIdentity, operations: { query } });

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
    const graph = bridge.acquireGraphConstruction().create(createGraph, { contract });
    const request = new Request(`https://native-output-validation.test/${scenario}`);
    const use = bridge.nativeRuntime.acquireHttpRequestUse(entry, request);

    bridge.nativeRuntime.claimHttpRequestUse(entry, request);
    let ready: Promise<string> | undefined;
    let releaseRequest!: () => void;
    const requestGate = new Promise<void>((resolve) => {
      releaseRequest = resolve;
    });
    const imported = withAeolia(graph, contract);
    const operation = bridge.runRequestSessionLifetime(
      bridge.moduleCustody,
      entry,
      request,
      use,
      (lifetime, requestExecutionContext) => {
        const session = lifetime.create(buildIdentity, {
          dataBinding: { application, security: () => ({ kind: "none" as const }) },
          requestExecutionContext,
        });

        session.setApiScope(createRequestApiScope(session.owner.signal));
        const api = bindImported(session.owner, imported) as typeof imported;

        ready = api.query("input").ready;
        void ready.catch(() => undefined);
        session.owner.commit();

        return { retired: requestGate.then(() => lifetime.retire()) };
      },
    );

    let dispatched = false;

    try {
      if (!ready) throw new Error("The admitted request did not start the query");

      await Promise.race([outputStarted.promise, ready]);
      if (scenario === "rejection") validation.reject(cause);
      await expect(ready).rejects.toBe(cause);
      expect(validationCalls).toBe(1);
      expect(fetchCalls).toBe(1);

      const response = use.createBodylessResponse();
      const responseReady = Promise.resolve(response);

      use.observeResponse(responseReady);
      await responseReady;
      const delivered = Promise.resolve();

      use.observeDelivery(response, delivered);
      await delivered;
      dispatched = true;
      const results = Promise.allSettled([use.requestScopeRetired, operation.retired]);

      releaseRequest();

      const [scope, session] = await results;

      await use.retired;
      bridge.nativeRuntime.beginClose();
      const [drain] = await Promise.allSettled([bridge.nativeRuntime.drain()]);

      if (scenario === "rejection") {
        expect(drain.status).toBe("fulfilled");
        expect(scope.status).toBe("fulfilled");
        expect(session.status).toBe("fulfilled");
      } else {
        const leaves = (error: unknown): unknown[] =>
          error instanceof AggregateError ? error.errors.flatMap(leaves) : [error];
        const faults = [scope, session, drain].map((result) => {
          if (result.status !== "rejected") throw new Error("Missing validation cleanup failure");
          const failures = leaves(result.reason);

          expect(failures).toHaveLength(1);
          const fault = failures[0] as Error & { original: unknown; incomplete: boolean };

          expect(fault).toBeInstanceOf(Error);
          expect(fault.original).toBe(original);
          expect(fault.cause).toBe(cause);
          expect(fault.incomplete).toBe(true);

          return fault;
        });

        expect(faults[0]).toBe(faults[1]);
        expect(faults[0]).toBe(faults[2]);
      }
    } finally {
      if (scenario !== "rejection") Reflect.deleteProperty(original, scenario);
      validation.resolve({ value: "released" });
      releaseRequest();
      if (!dispatched) use.failDispatch(new Error("Finish validation request dispatch"));
      await Promise.allSettled([operation.retired, use.requestScopeRetired, use.retired]);
      bridge.nativeRuntime.beginClose();
      await bridge.nativeRuntime.drain().catch(() => undefined);
    }
  });
}
