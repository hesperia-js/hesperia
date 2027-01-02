import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { createDataApplication as createPublicDataApplication } from "hesperia";
import { mount, type MountedApplication } from "hesperia/runtime";
import {
  affects,
  captureReactiveConstruction,
  computed,
  createGraph,
  createMutation,
  createQuery,
  createStore,
  createStream,
  createPositionedStream,
  defineContract,
  observeQueryProgress,
  prepareRequiredTransferAdoption,
  prepareRequiredTransferCapture,
  type RequiredTransferCodec,
  Signal,
  storeKey,
  subscribe,
  type StoreOptions,
} from "aeolia";
import { testBackend } from "aeolia/testing";
import type { ValidationQueryView } from "../../packages/hesperia/src/data/types.ts";
import { createNativeOperationPolicy } from "../../packages/hesperia/src/validation/native-operation.ts";
import {
  bindImported,
  createRecordedAeoliaGraph,
  createRequestApiScope,
  markImportedApi,
  resolveProjectorFreeImportedMutationMember,
  type RequestApiPair,
} from "../../packages/hesperia/src/data/api.ts";
import { queryOptions, reset, withAeolia } from "../../packages/hesperia/src/aeolia/index.ts";
import {
  createContractApi,
  prepareResumeQuery,
  recordActualQueryCall,
} from "../../packages/hesperia/src/data/contract.ts";
import {
  enrollNativeOptimisticQueryScope,
  readRawQueryWatchParticipations,
} from "../../packages/hesperia/src/data/query-binding.ts";
import {
  createQueryView,
  prepareAdoptedQueryOutcome,
  prepareQueryResumeSource,
  readActualQueryPreparation,
} from "../../packages/hesperia/src/data/query.ts";
import {
  createClient,
  readActualReactiveConstruction,
} from "../../packages/hesperia/src/client.ts";
import {
  acquireServerRenderSessionLifetime,
  captureDormantMutationTask,
  prepareDormantMutationTask,
  readResumeCapture,
  resumeNodeKey,
  setResumeIdentity,
  type ComponentResumeRecord,
} from "../../packages/hesperia/src/runtime/host.ts";
import { Owner, type RuntimeContext } from "../../packages/hesperia/src/runtime/owner.ts";
import {
  componentResumeDescriptor,
  defineComponent,
  instantiateComponent,
  prepareComponent,
} from "../../packages/hesperia/src/runtime/components.ts";
import { createRuntimeRoot, element } from "../../packages/hesperia/src/runtime/dom.ts";
import { createNativeModuleEntryBridge } from "../../packages/hesperia/src/runtime/native-owner.ts";
import { prepareQueryResultPolicy } from "../../packages/hesperia/src/runtime/query-transfer.ts";
import {
  canonicalProgressiveFrameText,
  createProgressiveProtocolSession,
  PROGRESSIVE_DIGEST_ALGORITHM,
  progressiveNativeOutputDigest,
} from "../../packages/hesperia/src/runtime/progressive-protocol.ts";
import {
  createProgressiveResumeGraphArenaV1,
  createResumeGraphEncoderSessionWithRecipes,
  prepareResumeTree,
} from "../../packages/hesperia/src/runtime/resume.ts";
import { nativeProgressivePolicyV1 } from "../../packages/hosting/src/progressive-policy.ts";
import {
  bootstrapDataBindingRoot,
  createDataApplication,
  createDataSecurityPartition,
  type DataBindingRootControl,
} from "../../packages/hesperia/src/data/environment.ts";
import {
  nativeQueryRegistration,
  registerNativeQueryObservation,
  registerNativeQueryProfile,
  type MappedObservation,
  type NativeObservationReceiver,
} from "../../packages/hesperia/src/data/native-observation.ts";
import {
  createRegisteredChannel,
  type NativeGrpcSuccess,
} from "../../packages/hesperia/src/data/channel-registry.ts";
import { registerNativeOptimism } from "../../packages/hesperia/src/data/native-optimism.ts";
import { compile } from "../../packages/compiler/src/index.ts";
import { readConfiguration } from "../../packages/tooling/src/configuration.ts";

const owners: Owner[] = [];
const generatedChannelFixtureRoot = resolve(import.meta.dir, "../../.hesperia");
const grpcChannelPeerFixture = resolve(
  import.meta.dir,
  "../native/fixtures/grpc-channel-server.fixture.mjs",
);

type GrpcRequestFrame = string | { readonly byteLength: number; readonly sha256: string };

interface GrpcPeerEvent {
  readonly name: string;
  readonly label: string;
  readonly requestFrames?: readonly GrpcRequestFrame[];
  readonly closeCode?: number;
}

interface GrpcChannelPeer {
  readonly baseUrl: string;
  readonly observations: {
    readonly calls: readonly {
      readonly label: string;
      readonly requestFrames: readonly GrpcRequestFrame[];
    }[];
    readonly serverErrors: readonly string[];
  };
  waitForEvent(name: string, label: string, timeoutMs?: number): Promise<GrpcPeerEvent>;
  releaseTerminal(label: string): void;
  close(): Promise<void>;
}

interface GeneratedChannelProbe {
  readonly started: PromiseWithResolvers<void>;
  readonly overflow: PromiseWithResolvers<unknown>;
  readonly send: PromiseWithResolvers<void>;
  readonly finish: PromiseWithResolvers<void>;
  readonly terminal: PromiseWithResolvers<unknown>;
}

interface GeneratedChannelApi {
  readonly graph: { readonly active: boolean; retire(): Promise<void>; dispose(): void };
  readonly priorityGraph: GeneratedChannelApi["graph"];
  readonly observations: {
    readonly success: GeneratedChannelProbe;
    readonly held: GeneratedChannelProbe;
  };
}

interface BorrowedInput {
  readonly value: string;
  readonly original: { readonly value: string };
  then(resolve: (value: unknown) => void): void;
}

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

test("registered generic queries share a committed watch across real compatible roots and replacement", async () => {
  const firstWindow = new Window({ url: "https://query.test/" });
  const secondWindow = new Window({ url: "https://query.test/" });
  const first = createRuntimeRoot(firstWindow.document.body as unknown as Element);
  const second = createRuntimeRoot(secondWindow.document.body as unknown as Element);
  const application = createDataApplication();
  let firstControl!: DataBindingRootControl;
  let starts = 0;
  let stops = 0;
  const definition = createQuery({
    name: "adapter.observed",
    key: (input: string) => `observed/${input}`,
    fetch: async (input: string) => input,
  });
  const provider = {};
  const representation = {};
  const map = (value: string) => ({ kind: "complete", value }) as const;
  const start = (_input: string) => {
    starts++;

    return () => {
      stops++;
    };
  };
  const query = registerNativeQueryObservation(definition, {
    provider,
    representation,
    map,
    start,
  });
  const contract = defineContract({ namespace: "adapter-observed", operations: { query } });
  const graph = createGraph({ contract });
  const imported = withAeolia(graph, contract);

  try {
    expect(Object.is(query, definition)).toBe(true);
    expect(
      Object.is(
        registerNativeQueryObservation(definition, { provider, representation, map, start }),
        definition,
      ),
    ).toBe(true);
    expect(() =>
      registerNativeQueryObservation(definition, {
        provider,
        representation,
        map,
        start: () => () => {},
      }),
    ).toThrow("incompatible registration");
    expect(starts).toBe(0);

    bootstrapDataBindingRoot(first.owner, {
      application,
      security: () => ({ kind: "none" }),
      attach: (control) => {
        firstControl = control;
      },
    });
    bootstrapDataBindingRoot(second.owner, { application, security: () => ({ kind: "none" }) });

    const firstApi = bindImported(first.owner, imported) as typeof imported;
    const secondApi = bindImported(second.owner, imported) as typeof imported;
    const a = firstApi.query("same");
    const b = secondApi.query("same");

    const firstStore = a.source;
    const secondStore = b.source;

    if (!firstStore || !secondStore) throw new Error("Expected both acquired Query Stores");
    const keyedValue = graph.at("observed/same").value;

    expect(starts).toBe(0);
    expect(Object.is(firstStore.value, keyedValue)).toBe(true);
    expect(Object.is(secondStore.value, keyedValue)).toBe(true);
    expect(Object.is(firstStore, secondStore)).toBe(false);

    first.owner.commit();
    second.owner.commit();

    expect(starts).toBe(1);

    const replacing = firstControl.replaceSecurity(
      firstControl.generation,
      { kind: "none" },
      () => {},
    );

    await replacing;

    expect(() => a.value()).toThrow("environment");
    expect(stops).toBe(0);

    const replacement = firstApi.query("same");
    const replacementStore = replacement.source;

    if (!replacementStore) throw new Error("Expected the replacement Query Store");

    expect(bindImported(first.owner, imported)).toBe(firstApi);
    expect(Object.is(replacementStore.value, keyedValue)).toBe(true);
    expect(Object.is(replacementStore, firstStore)).toBe(false);
    expect(Object.is(replacementStore, secondStore)).toBe(false);
    expect(starts).toBe(1);

    first.owner.dispose();

    expect(stops).toBe(0);

    second.owner.suspend();

    expect(stops).toBe(1);
    expect(b.observationIssue()).toBeUndefined();

    second.owner.resume();

    expect(starts).toBe(2);

    second.owner.dispose();

    expect(stops).toBe(2);
  } finally {
    first.owner.dispose();
    second.owner.dispose();
    graph.dispose();
    firstWindow.close();
    secondWindow.close();
  }
});

test.each(["release", "fetch failure", "owner close"] as const)(
  "primary raw Watch participation follows actual enrollment and %s",
  async (outcome) => {
    const window = new Window({ url: "https://query.test/" });
    const runtime = createRuntimeRoot(window.document.body as unknown as Element);
    const owner = runtime.owner;
    const provider = {};
    const cache = {};
    const failure = new Error("primary fetch failed");
    const mapperFailure = new Error("primary Watch mapping failed");
    const rawFetch = Promise.withResolvers<string>();
    const fetchStarted = Promise.withResolvers<void>();
    const watchStarted = Promise.withResolvers<void>();
    const receivers: NativeObservationReceiver<string>[] = [];
    const watchInputs: unknown[] = [];
    const pending: ReturnType<typeof enrollNativeOptimisticQueryScope>[] = [];
    let keyCalls = 0;
    let fetchCalls = 0;
    let displayWatches = 0;
    let stops = 0;
    const definition = createQuery<unknown, unknown, string>({
      name: "adapter.primary-raw-watch",
      key(input) {
        keyCalls++;

        return "raw-watch/" + String(input);
      },
      fetch(_input) {
        fetchCalls++;
        fetchStarted.resolve();

        return rawFetch.promise;
      },
    });
    const query = registerNativeQueryObservation(definition, {
      provider,
      representation: {},
      map(event: string) {
        if (event === "invalid") throw mapperFailure;

        return { kind: "complete", value: event };
      },
      start(input, receiver) {
        watchInputs.push(input);
        receivers.push(receiver);
        watchStarted.resolve();

        return () => {
          stops++;
        };
      },
      watchSamples(_input, receiver) {
        displayWatches++;
        receiver.notify((check) => {
          check();

          return {
            visible: { kind: "complete", value: "optimistic display" },
            readBase(assertCurrent) {
              assertCurrent();

              return { kind: "complete", value: "cache base" };
            },
          };
        });

        return () => {};
      },
    });
    const contract = defineContract({ namespace: "primary-raw-watch", operations: { query } });
    const graph = createGraph({ contract });
    const use = Object.freeze({ kind: "query", id: "primary-raw-watch/query" });

    const expectOriginalAcquisition = () => {
      expect(keyCalls).toBe(1);
      expect(fetchCalls).toBe(1);
      expect(watchInputs).toStrictEqual(["room"]);
      expect(receivers).toHaveLength(1);
      expect(displayWatches).toBe(0);
    };

    try {
      bootstrapDataBindingRoot(owner, {
        application: createDataApplication(),
        security: () => ({ kind: "none" }),
      });

      const imported = withAeolia(graph, contract);
      const api = bindImported(owner, imported) as typeof imported;
      const view = recordActualQueryCall(owner, use, () => api.query("room"));

      owner.commit();
      await Promise.all([fetchStarted.promise, watchStarted.promise]);

      const rawStore = view.source;

      if (!rawStore) throw new Error("Missing original primary raw Store");

      const member = graph.api.query;
      const copiedMember = (...args: Parameters<typeof member>) => member(...args);
      const capture = () => {
        const snapshot = readRawQueryWatchParticipations(owner, view, use);

        if (!snapshot) throw new Error("Missing checked primary raw Query");

        return snapshot;
      };
      const enroll = (source = rawStore, queryMember = member) =>
        enrollNativeOptimisticQueryScope(
          owner,
          graph,
          definition,
          source,
          cache,
          provider,
          "query",
          queryMember,
        );
      const before = capture();

      expect(before.participations).toHaveLength(0);
      expect(readRawQueryWatchParticipations(owner, view, { ...use })).toBeUndefined();

      // Copy the descriptors without starting a readiness waiter on the real Store.
      const copiedStore = Object.freeze(
        Object.create(Object.getPrototypeOf(rawStore), Object.getOwnPropertyDescriptors(rawStore)),
      ) as typeof rawStore;

      await expect(enroll(copiedStore)).rejects.toBeInstanceOf(TypeError);
      await expect(enroll(rawStore, copiedMember)).rejects.toBeInstanceOf(TypeError);

      before.recheck();

      const firstPending = enroll();
      const secondPending = enroll();

      pending.push(firstPending, secondPending);

      void firstPending.catch(() => undefined);
      void secondPending.catch(() => undefined);

      const waiting = Symbol("waiting for the original fetch");

      expect(await Promise.race([firstPending, Promise.resolve(waiting)])).toBe(waiting);
      expect(await Promise.race([secondPending, Promise.resolve(waiting)])).toBe(waiting);
      expect(capture().participations).toHaveLength(0);
      expect(stops).toBe(0);

      before.recheck();
      expectOriginalAcquisition();

      if (outcome === "owner close") {
        const close = owner.dispose();

        rawFetch.resolve("after close");

        await expect(firstPending).rejects.toBeDefined();
        await expect(secondPending).rejects.toBeDefined();
        await close;

        expect(() => before.recheck()).toThrow();
        expectOriginalAcquisition();
        expect(stops).toBe(1);
        expect(graph.active).toBe(true);
        return;
      }

      if (outcome === "fetch failure") {
        rawFetch.reject(failure);

        await expect(firstPending).rejects.toBe(failure);
        await expect(secondPending).rejects.toBe(failure);

        expect(capture().participations).toHaveLength(0);
        before.recheck();

        expectOriginalAcquisition();
        expect(stops).toBe(0);

        await owner.dispose();

        expect(stops).toBe(1);
        expect(graph.active).toBe(true);
        return;
      }

      rawFetch.resolve("original fetch");

      const [first, second] = await Promise.all([firstPending, secondPending]);
      const both = capture();

      expect(await view.ready).toBe("original fetch");
      expect(first).not.toBe(second);
      expect(first.rawStore).toBe(rawStore);
      expect(second.rawStore).toBe(rawStore);
      expect(both.participations).toHaveLength(2);
      expect(both.participations[0]).not.toBe(both.participations[1]);

      for (const participation of both.participations) {
        expect(participation.rawStore).toBe(rawStore);
        expect(participation.member).toBe(member);
        expect(participation.rawRegistration.observation?.provider).toBe(provider);
      }

      const rawReceiver = receivers[0]!;

      rawReceiver.notify("invalid");

      const issue = { kind: "processing", phase: "mapping", cause: mapperFailure } as const;

      expect(first.issues()).toContainEqual(issue);
      expect(second.issues()).toContainEqual(issue);
      expect(view.observationIssue()).toStrictEqual(issue);
      first.assertCurrent();
      second.assertCurrent();
      expect(view.value()).toBe("original fetch");

      rawReceiver.notify("accepted cache value");

      expect(first.issues()).toStrictEqual([]);
      expect(second.issues()).toStrictEqual([]);
      expect(view.observationIssue()).toBeUndefined();

      both.recheck();

      first.release();

      expect(stops).toBe(0);
      expect(() => first.assertCurrent()).toThrow();
      expect(() => both.recheck()).toThrow();

      const surviving = capture();

      expect(surviving.participations).toHaveLength(1);
      expect(surviving.participations[0]!.rawStore).toBe(second.rawStore);

      first.release();
      second.assertCurrent();
      surviving.recheck();
      second.release();

      expect(() => surviving.recheck()).toThrow();
      expect(capture().participations).toHaveLength(0);
      expect(() => before.recheck()).toThrow();
      expect(view.source).toBe(rawStore);
      expect(stops).toBe(0);

      const empty = capture();

      first.release();
      second.release();
      empty.recheck();

      await owner.dispose();

      expectOriginalAcquisition();
      expect(stops).toBe(1);
      expect(graph.active).toBe(true);
    } finally {
      rawFetch.resolve("teardown");

      try {
        await owner.dispose();
        await Promise.allSettled(pending);
      } finally {
        graph.dispose();
        window.close();
      }
    }
  },
);

test("a resumed primary Watch refuses enrollment from the parked membership", async () => {
  const firstWindow = new Window({ url: "https://query.test/" });
  const secondWindow = new Window({ url: "https://query.test/" });
  const first = createRuntimeRoot(firstWindow.document.body as unknown as Element);
  const second = createRuntimeRoot(secondWindow.document.body as unknown as Element);
  const application = createDataApplication();
  const provider = {};
  const cache = {};
  const rawFetch = Promise.withResolvers<string>();
  const pending: ReturnType<typeof enrollNativeOptimisticQueryScope>[] = [];
  let fetches = 0;
  let starts = 0;
  let stops = 0;
  const definition = createQuery<unknown, unknown, string>({
    name: "adapter.primary-watch-resume",
    key: (input) => "primary-watch-resume/" + String(input),
    fetch(_input) {
      fetches++;

      return rawFetch.promise;
    },
  });
  const query = registerNativeQueryObservation(definition, {
    provider,
    representation: {},
    map: (event: string) => ({ kind: "complete", value: event }),
    start() {
      starts++;

      return () => {
        stops++;
      };
    },
  });
  const carrier = createMutation<object, void>({
    name: "primary-watch-resume-carrier",
    affects: [affects(query, { select: () => "room" })],
    run: async () => {
      throw new Error("Exclusion must precede dispatch");
    },
  });
  const registration = nativeQueryRegistration(query);

  if (!registration) throw new Error("Missing primary Watch registration");

  registerNativeOptimism(carrier, cache, registration);
  const contract = defineContract({
    namespace: "primary-watch-resume",
    operations: { query, carrier },
  });
  const graph = createGraph({ contract });
  const imported = withAeolia(graph, contract);
  const firstUse = Object.freeze({ kind: "query", id: "primary-watch-resume/first" });
  const secondUse = Object.freeze({ kind: "query", id: "primary-watch-resume/second" });

  try {
    bootstrapDataBindingRoot(first.owner, { application, security: () => ({ kind: "none" }) });
    bootstrapDataBindingRoot(second.owner, { application, security: () => ({ kind: "none" }) });

    const firstApi = bindImported(first.owner, imported) as typeof imported;
    const secondApi = bindImported(second.owner, imported) as typeof imported;
    const firstView = recordActualQueryCall(first.owner, firstUse, () => firstApi.query("room"));
    const secondView = recordActualQueryCall(second.owner, secondUse, () =>
      secondApi.query("room"),
    );

    first.owner.commit();
    second.owner.commit();

    const firstStore = firstView.source;
    const secondStore = secondView.source;

    if (!firstStore || !secondStore) throw new Error("Missing acquired primary Watch Stores");

    expect(firstStore).not.toBe(secondStore);
    expect(firstStore.value).toBe(secondStore.value);
    expect(fetches).toBe(1);
    expect(starts).toBe(1);

    const enroll = (owner: Owner, store: typeof firstStore) => {
      const result = enrollNativeOptimisticQueryScope(
        owner,
        graph,
        definition,
        store,
        cache,
        provider,
        "query",
        graph.api.query,
      );

      pending.push(result);

      void result.catch(() => undefined);

      return result;
    };
    const stale = enroll(first.owner, firstStore);
    const sibling = enroll(second.owner, secondStore);
    const waiting = Symbol("waiting for the original fetch");

    expect(await Promise.race([stale, Promise.resolve(waiting)])).toBe(waiting);
    expect(await Promise.race([sibling, Promise.resolve(waiting)])).toBe(waiting);

    first.owner.suspend();

    expect(stops).toBe(0);

    first.owner.resume();

    expect(starts).toBe(1);
    expect(stops).toBe(0);
    expect(firstView.source).toBe(firstStore);

    const fresh = enroll(first.owner, firstStore);

    rawFetch.resolve("original shared fetch");

    await expect(stale).rejects.toThrow();

    const [firstScope, secondScope] = await Promise.all([fresh, sibling]);

    expect(firstScope.rawStore).toBe(firstStore);
    expect(secondScope.rawStore).toBe(secondStore);
    expect(
      readRawQueryWatchParticipations(first.owner, firstView, firstUse)?.participations,
    ).toHaveLength(1);
    const capture = () => {
      const snapshot = readRawQueryWatchParticipations(second.owner, secondView, secondUse);

      if (!snapshot) throw new Error("Missing sibling Watch snapshot");

      return snapshot;
    };
    const before = capture();

    expect(before.participations).toHaveLength(1);
    expect(() => firstScope.beginTransferExclusion({ ...carrier }, "room")).toThrow(
      "does not cover this enrolled Query",
    );
    expect(() => firstScope.beginTransferExclusion(carrier, "elsewhere")).toThrow(
      "outside its enrolled query target",
    );
    before.recheck();

    const between = firstScope.beginTransferExclusion(carrier, "room");

    between();
    expect(() => before.recheck()).toThrow("unresolved or changed mutation work");
    capture().recheck();

    const finishFirst = firstScope.beginTransferExclusion(carrier, "room");
    const finishSecond = secondScope.beginTransferExclusion(carrier, "room");

    try {
      expect(capture).toThrow("unresolved or changed mutation work");
      firstScope.release();
      await first.owner.dispose();

      secondScope.assertCurrent();
      expect(stops).toBe(0);
      finishFirst();
      finishFirst();
      expect(capture).toThrow("unresolved or changed mutation work");
      finishSecond();
      capture().recheck();
    } finally {
      finishFirst();
      finishSecond();
    }

    const finishLast = secondScope.beginTransferExclusion(carrier, "room");

    try {
      secondScope.release();
      await second.owner.dispose();

      expect(fetches).toBe(1);
      expect(starts).toBe(1);
      expect(stops).toBe(1);

      const nextGraph = createGraph({ contract });
      const nextWindow = new Window({ url: "https://query.test/" });
      const next = createRuntimeRoot(nextWindow.document.body as unknown as Element);

      try {
        bootstrapDataBindingRoot(next.owner, { application, security: () => ({ kind: "none" }) });

        const nextImported = withAeolia(nextGraph, contract);
        const nextApi = bindImported(next.owner, nextImported) as typeof nextImported;
        const roomUse = Object.freeze({ kind: "query", id: "primary-watch-resume/room" });
        const otherUse = Object.freeze({ kind: "query", id: "primary-watch-resume/other" });
        const room = recordActualQueryCall(next.owner, roomUse, () => nextApi.query("room"));
        const other = recordActualQueryCall(next.owner, otherUse, () => nextApi.query("elsewhere"));

        next.owner.commit();
        await Promise.all([room.ready, other.ready]);

        const unaffected = readRawQueryWatchParticipations(next.owner, other, otherUse);

        if (!unaffected) throw new Error("Missing independent Watch snapshot");

        expect(() => readRawQueryWatchParticipations(next.owner, room, roomUse)).toThrow(
          "unresolved or changed mutation work",
        );
        finishLast();
        unaffected.recheck();

        const restored = readRawQueryWatchParticipations(next.owner, room, roomUse);

        if (!restored) throw new Error("Missing replacement Watch snapshot");

        restored.recheck();
      } finally {
        try {
          await next.owner.dispose();
        } finally {
          nextGraph.dispose();
          nextWindow.close();
        }
      }
    } finally {
      finishLast();
    }
  } finally {
    rawFetch.resolve("teardown");

    try {
      await Promise.all([first.owner.dispose(), second.owner.dispose()]);
      await Promise.allSettled(pending);
    } finally {
      graph.dispose();
      firstWindow.close();
      secondWindow.close();
    }
  }
});

test("checked enrollment waits for the original completed value and keeps the visible sample separate", async () => {
  type Envelope = { readonly count: number };
  const base: Envelope = { count: 2 };
  const visible: Envelope = { count: 5 };
  const validation = Promise.withResolvers<StandardSchemaV1.Result<string>>();
  const started = Promise.withResolvers<void>();
  const provider = {};
  const cache = {};
  const seen: unknown[] = [];
  const output: StandardSchemaV1<Envelope, string> = {
    "~standard": {
      vendor: "checked-watch",
      version: 1,
      validate(input) {
        seen.push(input);

        if (input === base) {
          started.resolve();

          return validation.promise;
        }

        if (input === visible) return { value: "count:5" };

        return { issues: [{ message: "Unexpected sample" }] };
      },
    },
  };
  let starts = 0;
  let displayStops = 0;
  const displayStop = Promise.withResolvers<void>();
  const primaryStopping = Promise.withResolvers<void>();
  const primaryStop = Promise.withResolvers<void>();
  let displayStarts = 0;
  let stops = 0;
  let fetches = 0;
  let keys = 0;
  const definition = createQuery<unknown, Envelope, string>({
    name: "checked-watch",
    key() {
      keys++;

      return "checked-watch";
    },
    fetch: async () => {
      fetches++;

      return base;
    },
  });
  const query = registerNativeQueryObservation(definition, {
    provider,
    representation: {},
    schemas: { output },
    map: (event: Envelope) => ({ kind: "complete", value: event }),
    start() {
      starts++;

      return () => {
        stops++;
        primaryStopping.resolve();

        return primaryStop.promise;
      };
    },
    watchSamples(_input, receiver) {
      displayStarts++;
      receiver.notify((check) => {
        check();

        return {
          visible: { kind: "complete", value: visible },
          readBase(guard) {
            guard();

            return { kind: "complete", value: base };
          },
        };
      });

      return () => {
        displayStops++;

        return displayStop.promise;
      };
    },
  });
  const carrier = createMutation<object, void>({
    name: "checked-observer",
    affects: [affects(query, { select: () => "key" })],
    run: async () => {
      throw new Error("Observing must not start a mutation");
    },
  });
  const registration = nativeQueryRegistration(query);

  if (!registration) throw new Error("Missing checked registration");

  registerNativeOptimism(carrier, cache, registration);
  const contract = defineContract({ namespace: "checked-watch", operations: { query, carrier } });
  const graph = createGraph({ contract });
  const window = new Window();
  const { owner } = createRuntimeRoot(window.document.body as unknown as Element);

  try {
    bootstrapDataBindingRoot(owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });
    const imported = withAeolia(graph, contract);
    const api = bindImported(owner, imported) as typeof imported;
    const use = Object.freeze({ kind: "query", id: "checked-watch/key" });
    const view = recordActualQueryCall(owner, use, () => api.query("key"));
    const roster = () => readRawQueryWatchParticipations(owner, view, use)?.participations;

    owner.commit();
    const source = view.source;

    if (!source) throw new Error("Missing acquired primary Query");

    const enroll = () =>
      enrollNativeOptimisticQueryScope(
        owner,
        graph,
        definition,
        source,
        cache,
        provider,
        "query",
        graph.api.query,
      );

    const enrollment = enroll();
    const waiting = Symbol("validation started");

    expect(await Promise.race([started.promise.then(() => waiting), enrollment])).toBe(waiting);
    expect(roster()).toHaveLength(0);
    expect(await source.ready).toBe(base);
    const held = Symbol("waiting for schema");

    expect(await Promise.race([enrollment, Promise.resolve(held)])).toBe(held);

    validation.resolve({ value: "count:2" });
    const current = await enrollment;

    expect(await view.ready).toBe("count:2");
    expect(roster()).toHaveLength(1);
    expect(roster()?.[0]?.rawStore).toBe(source);
    expect(Object.is(roster()?.[0]?.member, graph.api.query)).toBe(true);
    expect(() => current.projectionFor({ ...carrier })).toThrow();
    const projection = current.projectionFor(carrier);

    expect(projection.source).toBe(source);
    const watch = projection.watch();
    const sibling = await enroll();
    const other = sibling.projectionFor(carrier).watch();

    expect(other.retired).toBe(watch.retired);
    expect(displayStarts).toBe(1);
    const state = watch.read();

    if (state.kind !== "settled") throw new Error("Expected a checked visible sample");

    expect(state.sample.base).toStrictEqual({ kind: "complete", value: base });
    expect(state.sample.visible).toStrictEqual({ kind: "complete", value: visible });
    expect(state.sample.completed).toStrictEqual({ kind: "complete", value: "count:5" });
    expect(source.value.get()).toBe(base);
    expect(view.value()).toBe("count:2");
    expect(await view.ready).toBe("count:2");
    expect(seen).toStrictEqual([base, visible]);
    current.release();
    expect(watch.read()).toStrictEqual({ kind: "closed" });
    expect(() => state.sample.assertCurrent()).toThrow();
    expect(displayStops).toBe(0);
    expect(roster()).toHaveLength(1);
    const remaining = other.read();

    if (remaining.kind !== "settled") throw new Error("The second sample was retired early");

    expect(remaining.sample.completed).toStrictEqual({ kind: "complete", value: "count:5" });
    remaining.sample.assertCurrent();
    sibling.release();
    expect(roster()).toHaveLength(0);
    expect(displayStops).toBe(1);
    expect(() => remaining.sample.assertCurrent()).toThrow();

    const closed = await Promise.race([
      watch.retired.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 0)),
    ]);

    expect(closed).toBe(false);
    displayStop.resolve();
    await watch.retired;
    expect(stops).toBe(0);
    expect(keys).toBe(1);
    expect(fetches).toBe(1);
    expect(starts).toBe(1);
    const retiring = Promise.resolve(owner.dispose());
    const stopping = Symbol("primary Watch stopping");

    expect(await Promise.race([primaryStopping.promise.then(() => stopping), retiring])).toBe(
      stopping,
    );
    expect(stops).toBe(1);

    const retired = await Promise.race([
      retiring.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 0)),
    ]);

    expect(retired).toBe(false);
    primaryStop.resolve();
    await retiring;
    expect(stops).toBe(1);
  } finally {
    primaryStop.resolve();
    displayStop.resolve();
    validation.resolve({ value: "cleanup" });

    try {
      await owner.dispose();
    } finally {
      graph.dispose();
      window.close();
    }
  }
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
      "The raw Query Store belongs to another Data partition",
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

test("a shared checked raw Watch validates once before publishing to both views", async () => {
  type Envelope = { readonly data: { readonly count: number } };
  const initial: Envelope = { data: { count: 1 } };
  const accepted: Envelope = { data: { count: 2 } };
  const obsolete: Envelope = { data: { count: 3 } };
  const afterSiblingClose: Envelope = { data: { count: 4 } };
  const invalid: Envelope = { data: { count: -1 } };
  const pending: Envelope = { data: { count: 5 } };
  const pendingStarted = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<StandardSchemaV1.Result<string>>();
  const heldValidation = Promise.withResolvers<StandardSchemaV1.Result<string>>();
  const heldClose = Promise.withResolvers<void>();
  const validations: unknown[] = [];
  const receivers: NativeObservationReceiver<Envelope>[] = [];
  const deliveries: unknown[] = [];
  const selected: (string | undefined)[] = [];
  let stopProjected: (() => void) | undefined;
  let checked = "count:2";
  let stopRaw: (() => void) | undefined;
  const windows = [new Window(), new Window()];
  const roots = windows.map((window) =>
    createRuntimeRoot(window.document.body as unknown as Element),
  );
  const application = createDataApplication();
  let fetches = 0;
  let stops = 0;
  const output: StandardSchemaV1<Envelope, string> = {
    "~standard": {
      vendor: "native-raw-watch-output",
      version: 1,
      validate(value) {
        validations.push(value);

        if (value === pending) {
          if (validations.filter((item) => item === pending).length === 1) {
            pendingStarted.resolve();

            return delayed.promise;
          }

          return { value: "watch:5" };
        }

        if (value === obsolete) return heldValidation.promise;
        if (value === invalid) return { issues: [{ message: "Negative count" }] };

        const envelope = [initial, accepted, afterSiblingClose].find((sample) => sample === value);

        if (!envelope) return { issues: [{ message: "Unexpected Watch envelope" }] };

        return { value: value === accepted ? checked : "count:" + envelope.data.count };
      },
    },
  };
  const definition = createQuery<string, Envelope, string>({
    name: "native-raw-watch-output",
    key: (input) => input,
    fetch: async () => {
      fetches++;
      return initial;
    },
  });
  const query = registerNativeQueryObservation(definition, {
    schemas: { output },
    provider: {},
    representation: {},
    map: (value: Envelope) => ({ kind: "complete", value }),
    start(_input, receiver) {
      receivers.push(receiver);
      return () => {
        stops++;
        return heldClose.promise;
      };
    },
  });
  const contract = defineContract({ namespace: "native-raw-watch-output", operations: { query } });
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
    const raw = views[0]!.source;

    if (!raw) throw new Error("Expected the acquired raw Query Store");
    expect(raw.value.get()).toBe(initial);
    stopRaw = subscribe(raw.value, (value) => {
      if (value === accepted)
        deliveries.push({
          raw: value,
          projected: views.map((view) => view.value()),
          issues: views.map((view) => view.observationIssue()),
        });
    });

    receiver.notify(invalid);
    const issue = views[0]!.observationIssue();

    expect(issue?.kind).toBe("schema");
    expect(views[1]!.observationIssue()).toBe(issue);
    expect(raw.value.get()).toBe(initial);
    expect(views.map((view) => view.value())).toEqual(["count:1", "count:1"]);

    receiver.notify(obsolete);
    expect(validations).toContain(obsolete);
    receiver.notify(accepted);
    heldValidation.resolve({ issues: [{ message: "Obsolete validation" }] });
    await heldValidation.promise;
    expect(raw.value.get()).toBe(accepted);
    expect(views.map((view) => view.value())).toEqual(["count:2", "count:2"]);
    expect(await Promise.all(views.map((view) => view.ready))).toEqual(["count:2", "count:2"]);
    expect(views.map((view) => view.observationIssue())).toEqual([undefined, undefined]);
    expect(validations.filter((value) => value === accepted)).toHaveLength(1);
    expect(deliveries).toEqual([
      { raw: accepted, projected: ["count:2", "count:2"], issues: [undefined, undefined] },
    ]);
    expect(fetches).toBe(1);

    const originalReady = views[0]!.ready;
    const capture = readActualQueryPreparation(roots[0]!.owner, views[0]!)?.result;

    if (!capture) throw new Error("Expected the original checked Watch result");
    const previous = capture.source.peek();

    expect(previous).toStrictEqual({ kind: "value", value: "count:2" });
    expect(capture.assertCaptured(previous)).toBe(true);
    expect(views[1]!.source?.value).toBe(raw.value);
    const projection = createClient(roots[1]!.owner).derived(() => views[1]!.value());
    const record = readActualReactiveConstruction(roots[1]!.owner, projection);

    if (!record) throw new Error("Expected the live projected read");

    expect(record.source).toBe(projection.source);
    stopProjected = subscribe(projection.source, (value) => selected.push(value));
    expect(selected).toStrictEqual(["count:2"]);
    expect(await originalReady).toBe("count:2");

    checked = "rechecked:2";
    receiver.notify(accepted);

    expect(raw.value.get()).toBe(accepted);
    expect(validations.filter((value) => value === accepted)).toHaveLength(2);
    expect(receivers).toHaveLength(1);
    expect(fetches).toBe(1);
    expect(deliveries).toHaveLength(1);
    expect(selected).toStrictEqual(["count:2", "rechecked:2"]);
    expect(() => capture.assertCaptured()).toThrow("no longer current");
    expect(views.map((view) => view.value())).toStrictEqual(["rechecked:2", "rechecked:2"]);
    expect(await Promise.all(views.map((view) => view.ready))).toStrictEqual([
      "rechecked:2",
      "rechecked:2",
    ]);
    expect(await originalReady).toBe("count:2");
    const latest = readActualQueryPreparation(roots[0]!.owner, views[0]!)?.result;

    if (!latest) throw new Error("Expected the current Watch result");
    const current = latest.source.peek();

    expect(latest.source).not.toBe(capture.source);
    expect(() => capture.assertCaptured(previous)).toThrow("no longer current");
    expect(current).toStrictEqual({ kind: "value", value: "rechecked:2" });
    expect(latest.assertCaptured(current)).toBe(true);
    expect(() => latest.assertCaptured(previous)).toThrow("no portable terminal result");
    expect(validations.filter((value) => value === accepted)).toHaveLength(2);
    stopProjected();
    stopProjected = undefined;
    stopRaw();
    stopRaw = undefined;

    await roots[0]!.owner.dispose();
    expect(stops).toBe(0);
    expect(views[1]!.value()).toBe("rechecked:2");
    receiver.notify(afterSiblingClose);
    expect(views[1]!.source?.value.get()).toBe(afterSiblingClose);
    expect(views[1]!.value()).toBe("count:4");
    expect(await views[1]!.ready).toBe("count:4");
    expect(validations.filter((value) => value === afterSiblingClose)).toHaveLength(1);
    expect(receivers).toHaveLength(1);
    expect(fetches).toBe(1);

    const survivor = views[1]!;

    if (!survivor.source) throw new Error("Missing sibling Query source");
    survivor.source.set(pending);
    const waiting = survivor.ready;

    void waiting.catch(() => undefined);
    const deadline = Promise.withResolvers<never>();
    const timer = setTimeout(() => {
      deadline.reject(new Error("The equal Watch update did not supersede pending validation"));
    }, 5_000);

    try {
      await Promise.race([pendingStarted.promise, deadline.promise]);
      expect(survivor.value()).toBeUndefined();
      receiver.notify(pending);
      expect(await Promise.race([waiting, deadline.promise])).toBe("watch:5");
    } finally {
      clearTimeout(timer);
    }

    expect(survivor.value()).toBe("watch:5");
    delayed.resolve({ value: "late:5" });
    await completeIndependentQueryProgress("superseded-validation");
    expect(await survivor.ready).toBe("watch:5");
    expect(survivor.value()).toBe("watch:5");
    expect(validations.filter((item) => item === pending)).toHaveLength(2);
    expect(receivers).toHaveLength(1);
    expect(fetches).toBe(1);

    let finalClosed = false;
    const finalClose = Promise.resolve(roots[1]!.owner.dispose()).then(() => {
      finalClosed = true;
    });

    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(stops).toBe(1);
    expect(finalClosed).toBe(false);
    heldClose.resolve();
    await finalClose;
    expect(finalClosed).toBe(true);
  } finally {
    stopProjected?.();
    stopRaw?.();
    delayed.resolve({ value: "released" });
    heldValidation.resolve({ issues: [{ message: "cleanup" }] });
    heldClose.resolve();

    try {
      await Promise.all(roots.map(({ owner }) => owner.dispose()));
    } finally {
      graph.dispose();
      for (const window of windows) window.close();
    }
  }
});

test("a stopped watch tail cannot obsolete the restored watch's pending valid publication", async () => {
  const window = new Window({ url: "https://query.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const receivers: NativeObservationReceiver<string>[] = [];
  const validation = Promise.withResolvers<StandardSchemaV1.Result<string>>();
  const validating = Promise.withResolvers<void>();
  let stops = 0;
  const output: StandardSchemaV1<string, string> = {
    "~standard": {
      version: 1,
      vendor: "watch-tail-test",
      validate(value) {
        if (value === "invalid") return { issues: [{ message: "invalid observation" }] };

        if (value === "candidate") {
          validating.resolve();

          return validation.promise;
        }

        return typeof value === "string" ? { value } : { issues: [{ message: "expected text" }] };
      },
    },
  };
  const query = registerNativeQueryObservation(
    createQuery({
      name: "adapter.watch-tail",
      key: (input: string) => `watch-tail/${input}`,
      fetch: async (_input: string) => "finite",
    }),
    {
      provider: {},
      representation: {},
      schemas: { output },
      map: (value: string) => ({ kind: "complete", value }),
      start: (_input, receiver) => {
        receivers.push(receiver);

        return () => {
          stops++;
        };
      },
    },
  );
  const contract = defineContract({ namespace: "adapter-watch-tail", operations: { query } });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(runtime.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const imported = withAeolia(graph, contract);
    const api = bindImported(runtime.owner, imported) as typeof imported;
    const view = api.query("same");

    expect(await view.ready).toBe("finite");

    runtime.owner.commit();
    runtime.owner.suspend();
    runtime.owner.resume();

    expect(receivers).toHaveLength(2);
    expect(stops).toBe(1);

    const [oldWatch, currentWatch] = receivers as [
      NativeObservationReceiver<string>,
      NativeObservationReceiver<string>,
    ];

    currentWatch.notify("invalid");

    expect(view.observationIssue()?.kind).toBe("schema");

    currentWatch.notify("candidate");

    await validating.promise;

    oldWatch.notify("stale-tail");
    validation.resolve({ value: "accepted-current" });

    await validation.promise;

    expect(view.value()).toBe("accepted-current");
    expect(view.observationIssue()).toBeUndefined();
  } finally {
    validation.resolve({ value: "released" });
    runtime.owner.dispose();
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
      runtime.owner.dispose();
      graph.dispose();
      window.close();
    }
  },
);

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
  const preparedInputs: unknown[] = [];
  const schema: StandardSchemaV1<void, void> = {
    "~standard": {
      version: 1,
      vendor: "branded-options",
      validate(input: unknown) {
        preparedInputs.push(input);

        return input === undefined
          ? { value: undefined }
          : { issues: [{ message: "unexpected input" }] };
      },
    },
  };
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
      profiled: registerNativeQueryProfile(inputless("profiled"), { input: schema }),
    },
  });
  const graph = createGraph({ contract });
  const window = new Window({ url: "https://query-options.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const { owner } = runtime;

  try {
    bootstrapDataBindingRoot(owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });
    const marker = withAeolia(graph, contract);
    const api = bindImported(owner, marker) as typeof marker;
    const input = { initial: "payload" };
    const view = api.lookup(input);
    const branded = api.branded(queryOptions({ initial: "branded seed" }));
    const positional = api.positional(undefined, { initial: "positional seed" });
    const overridden = api.overridden(queryOptions({ initial: "first seed" }), {
      initial: "second seed",
    });

    const profiled = api.profiled(queryOptions({ initial: "first seed" }), {
      initial: "checked seed",
    });

    expect(branded.value()).toBe("branded seed");
    expect(positional.value()).toBe("positional seed");
    expect(overridden.value()).toBe("second seed");
    owner.commit();
    expect(await profiled.ready).toBe("checked seed");
    expect(preparedInputs).toStrictEqual([undefined]);
    expect(await view.ready).toBe("fetched payload");
    expect(fetched).toBe(input);
  } finally {
    await owner.dispose();
    graph.dispose();
    window.close();
  }
});

test("registered query preparation retains a fresh undefined seed and caller abort", async () => {
  const window = new Window({ url: "https://query.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const resumeValidation = Promise.withResolvers<void>();
  const controller = new AbortController();
  const reason = new Error("caller cancelled before acquisition");
  const fetched: string[] = [];
  const input: StandardSchemaV1<unknown, string> = {
    "~standard": {
      version: 1,
      vendor: "positional-query-options",
      async validate(value: unknown) {
        await resumeValidation.promise;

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
  const contract = defineContract({ namespace: "raw-positional-options", operations: { query } });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(runtime.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const imported = withAeolia(graph, contract);
    const api = bindImported(runtime.owner, imported) as typeof imported;
    const freshness = { revalidateAfterMs: 600_000 };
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
  } finally {
    resumeValidation.resolve();
    await runtime.owner.dispose();
    graph.dispose();
    window.close();
  }
});

test("retiring a raw Query Owner skips reading its pending output validation result", async () => {
  const window = new Window({ url: "https://query-output-retirement.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const validating = Promise.withResolvers<void>();
  const validation = Promise.withResolvers<StandardSchemaV1.Result<string>>();
  let resultReads = 0;

  const output: StandardSchemaV1<string, string> = {
    "~standard": {
      version: 1,
      vendor: "query-output-retirement",
      validate() {
        validating.resolve();

        return validation.promise;
      },
    },
  };
  const query = registerNativeQueryProfile(
    createQuery({
      name: "query-output-retirement",
      key: (key: string) => key,
      fetch: async () => "raw value",
    }),
    { output },
  );
  const contract = defineContract({ namespace: "query-output-retirement", operations: { query } });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(runtime.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const imported = withAeolia(graph, contract);
    const api = bindImported(runtime.owner, imported) as typeof imported;

    runtime.owner.commit();

    const view = api.query("input");
    const ready = view.ready.then(
      () => ({ kind: "fulfilled" as const }),
      (cause: unknown) => ({ kind: "rejected" as const, cause }),
    );

    await validating.promise;
    expect(view.source?.value.get()).toBe("raw value");

    const closing = runtime.owner.dispose(new Error("Closed during output validation"));

    expect(runtime.owner.signal.aborted).toBe(true);
    const turn = new Promise<void>((resolve) => setImmediate(resolve));

    expect(await Promise.race([ready, turn])).toMatchObject({
      kind: "rejected",
      cause: { name: "AbortError" },
    });

    validation.resolve({
      get value() {
        resultReads++;

        return "validated value";
      },
    });

    await closing;
    await expect(ready).resolves.toMatchObject({ kind: "rejected" });
    expect(resultReads).toBe(0);
  } finally {
    validation.resolve({ value: "released for cleanup" });

    try {
      await runtime.owner.dispose();
    } finally {
      graph.dispose();
      window.close();
    }
  }
});

function expectValidationRetirementFailure(
  failure: unknown,
  original: Promise<unknown>,
  cause: unknown,
): void {
  const leaves = (error: unknown): unknown[] =>
    error instanceof AggregateError ? error.errors.flatMap(leaves) : [error];
  const failures = leaves(failure);

  expect(failure).toBeInstanceOf(AggregateError);
  expect(failures).toHaveLength(1);
  expect(failures[0]).toBeInstanceOf(Error);
  const fault = failures[0] as Error & { incomplete: boolean; original: unknown };

  expect(fault.incomplete).toBe(true);
  expect(fault.original).toBe(original);
  expect(fault.cause).toBe(cause);
}

test("synchronous input validation acquires the transformed query immediately", async () => {
  let calls = 0;
  const fixture = validationFixture("policy", (input) => {
    calls++;
    return { value: String(input).toUpperCase() };
  });

  try {
    const view = fixture.query();

    expect(calls).toBe(1);
    expect(view.key).toBe(storeKey("INPUT"));
    expect(fixture.inputs).toStrictEqual(["INPUT"]);
    await expect(view.ready).resolves.toBe("provider");
    await fixture.owner.dispose();
  } finally {
    await fixture.close();
  }
});

function validationFixture(
  stage: "input" | "output" | "policy",
  validate: StandardSchemaV1<string, string>["~standard"]["validate"],
) {
  const window = new Window({ url: "https://validation-retirement.test/" });
  const { owner } = createRuntimeRoot(window.document.body as unknown as Element);
  const inputs: string[] = [];
  const schema: StandardSchemaV1<string, string> = {
    "~standard": { version: 1, vendor: "validation-retirement", validate },
  };
  const definition = createQuery<string, string, string>({
    name: "validation-retirement." + stage,
    key: (input) => input,
    fetch: async (input) => {
      inputs.push(input);

      return "provider";
    },
  });
  const query =
    stage === "policy"
      ? definition
      : registerNativeQueryProfile(
          definition,
          stage === "input" ? { input: schema } : { output: schema },
        );
  const contract = defineContract({
    namespace: "validation-retirement-" + stage,
    operations: { query },
  });
  const graph = createGraph({ contract });

  bootstrapDataBindingRoot(owner, {
    application: createDataApplication(),
    security: () => ({ kind: "none" }),
  });

  const imported =
    stage === "policy"
      ? markImportedApi(
          graph,
          contract,
          (bound) => bound,
          new Map([
            [
              definition,
              createNativeOperationPolicy((input) => ({
                input,
                schemas: { input: schema },
                replace: (value) => value,
              })),
            ],
          ]),
        )
      : withAeolia(graph, contract);
  const api = bindImported(owner, imported) as typeof imported;
  const open = () => api.query("input");

  return {
    owner,
    inputs,
    query: open,
    fetches: () => inputs.length,
    start() {
      const ready = open().ready;

      void ready.catch(() => undefined);
      owner.commit();

      return ready;
    },
    async close() {
      await owner.dispose().catch(() => undefined);
      graph.dispose();
      window.close();
    },
  };
}

for (const stage of ["input", "output", "policy"] as const) {
  test(`Query disposal joins pending ${stage} validation after cancellation`, async () => {
    const validation = Promise.withResolvers<StandardSchemaV1.Result<string>>();
    const started = Promise.withResolvers<void>();
    let closed = false;
    const { owner, start, fetches, close } = validationFixture(stage, () => {
      started.resolve();

      return validation.promise;
    });

    try {
      const ready = start();

      await started.promise;
      const reason = new Error("cancel validation");
      const closing = owner.dispose(reason);

      void closing.then(
        () => {
          closed = true;
        },
        () => {
          closed = true;
        },
      );

      if (stage === "policy") await expect(ready).rejects.toBe(reason);
      else await expect(ready).rejects.toMatchObject({ name: "AbortError" });

      await completeIndependentQueryProgress(`validation-retirement-${stage}`);
      expect(closed).toBe(false);
      expect(fetches()).toBe(stage === "output" ? 1 : 0);
      validation.resolve({ value: "validated" });
      await closing;
      expect(fetches()).toBe(stage === "output" ? 1 : 0);
    } finally {
      validation.resolve({ value: "cleanup" });
      await close();
    }
  });

  for (const late of ["original", "delivery"] as const) {
    test(`Query cleanup waits for late ${stage} validation ${late}`, async () => {
      const raw = Promise.withResolvers<StandardSchemaV1.Result<string>>();
      const forwarded = Promise.withResolvers<StandardSchemaV1.Result<string>>();
      const subscribed = Promise.withResolvers<void>();
      const cause = new Error("native observer cannot attach");

      // oxlint-disable-next-line unicorn/no-thenable -- The genuine validator Promise delegates delivery independently.
      Object.defineProperty(raw.promise, "then", {
        configurable: true,
        value: (
          success: (value: StandardSchemaV1.Result<string>) => unknown,
          failure?: (reason: unknown) => unknown,
        ) => {
          subscribed.resolve();

          return forwarded.promise.then(success, failure);
        },
      });

      if (late === "delivery") {
        Object.defineProperty(raw.promise, "constructor", {
          configurable: true,
          get() {
            throw cause;
          },
        });
      }

      const { owner, start, close } = validationFixture(stage, () => raw.promise);

      try {
        const ready = start();

        await subscribed.promise;

        if (late === "original") {
          forwarded.resolve({ value: "checked" });
          await expect(ready).resolves.toBe(stage === "output" ? "checked" : "provider");
        } else {
          raw.resolve({ value: "first" });
        }

        const closing = owner.dispose();
        let settled = false;
        const observed = closing.then(
          () => {
            settled = true;
          },
          (reason: unknown) => {
            settled = true;
            return reason;
          },
        );

        if (late === "delivery") {
          if (stage === "policy") await expect(ready).rejects.toBe(owner.signal.reason);
          else await expect(ready).rejects.toMatchObject({ name: "AbortError" });
        }

        await completeIndependentQueryProgress("waiting-" + stage + "-" + late);
        expect(settled).toBe(false);

        if (late === "original") {
          raw.resolve({ value: "last" });
          await closing;
        } else {
          forwarded.resolve({ value: "last" });
          expectValidationRetirementFailure(await observed, raw.promise, cause);
        }
      } finally {
        Reflect.deleteProperty(raw.promise, "then");
        Reflect.deleteProperty(raw.promise, "constructor");
        raw.resolve({ value: "cleanup" });
        forwarded.resolve({ value: "cleanup" });
        await close();
      }
    });
  }

  for (const mode of ["throw", "reject"] as const) {
    test(`Query ${stage} validation ${mode} rejects readiness alone`, async () => {
      const cause = new Error("validator failed");
      const { owner, start, fetches, close } = validationFixture(stage, () => {
        if (mode === "throw") throw cause;

        return Promise.reject(cause);
      });

      try {
        await expect(start()).rejects.toBe(cause);
        expect(fetches()).toBe(stage === "output" ? 1 : 0);
        await owner.dispose();
      } finally {
        await close();
      }
    });
  }

  for (const property of ["then", "constructor"] as const) {
    test(`Query reports incomplete ${stage} validation when ${property} access fails`, async () => {
      const validation = Promise.withResolvers<StandardSchemaV1.Result<string>>();
      const original = validation.promise;
      const cause = new Error("validation observation failed");

      Object.defineProperty(original, property, {
        configurable: true,
        get: () => {
          throw cause;
        },
      });

      const { owner, start, fetches, close } = validationFixture(stage, () => original);

      try {
        await expect(start()).rejects.toBe(cause);
        const failure = await owner.dispose().then(
          () => undefined,
          (error: unknown) => error,
        );

        expectValidationRetirementFailure(failure, original, cause);
        expect(fetches()).toBe(stage === "output" ? 1 : 0);
      } finally {
        Reflect.deleteProperty(original, property);
        validation.resolve({ value: "cleanup" });
        await close();
      }
    });
  }
}

test("registered async schemas retain borrowed thenable input and gate query completion", async () => {
  const window = new Window({ url: "https://query.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const backend = testBackend();
  const inputValidation = Promise.withResolvers<StandardSchemaV1.Result<BorrowedInput>>();
  const outputValidation = Promise.withResolvers<StandardSchemaV1.Result<string>>();
  const inputStarted = Promise.withResolvers<void>();
  const inputReachedKey = Promise.withResolvers<void>();
  const outputStarted = Promise.withResolvers<void>();
  let thenCalls = 0;
  let keyCalls = 0;
  let keyedInput: BorrowedInput | undefined;
  let rawInputSeen: unknown;
  let outputInput: unknown;
  let inputReads = 0;
  let outputReads = 0;
  const input: StandardSchemaV1<{ readonly value: string }, BorrowedInput> = {
    "~standard": {
      version: 1,
      vendor: "borrowed-input-test",
      validate(value: unknown) {
        inputReads++;
        rawInputSeen = value;
        inputStarted.resolve();

        return inputValidation.promise;
      },
    },
  };
  const output: StandardSchemaV1<string, string> = {
    "~standard": {
      version: 1,
      vendor: "output-completion-test",
      validate(value: unknown) {
        outputReads++;
        outputInput = value;
        outputStarted.resolve();

        return outputValidation.promise;
      },
    },
  };
  const definition = createQuery({
    name: "adapter.borrowed-profile-input",
    key: (nativeInput: BorrowedInput) => {
      keyCalls++;
      keyedInput = nativeInput;
      inputReachedKey.resolve();

      return `borrowed/${nativeInput.value}`;
    },
    fetch: backend.respond<BorrowedInput, string>("adapter.borrowed-profile-input"),
  });
  const query = registerNativeQueryProfile(definition, { input, output });
  const contract = defineContract({ namespace: "adapter-borrowed-profile", operations: { query } });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(runtime.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const imported = withAeolia(graph, contract);
    const api = bindImported(runtime.owner, imported) as typeof imported;
    const rawInput = { value: "caller" };
    const view = api.query(rawInput);
    const ready = view.ready;

    runtime.owner.commit();
    await inputStarted.promise;

    expect(inputReads).toBe(1);
    expect(rawInputSeen).toBe(rawInput);
    expect(keyCalls).toBe(0);
    expect(keyedInput).toBeUndefined();
    expect(backend.calls).toHaveLength(0);
    expect(view.status()).toBe("validating");

    const borrowed: BorrowedInput = {
      value: "native",
      original: rawInput,
      // The transformed input must retain its authored thenable identity.
      // oxlint-disable-next-line unicorn/no-thenable
      then(resolve) {
        thenCalls++;
        resolve("assimilated");
      },
    };

    inputValidation.resolve({ value: borrowed });
    await inputReachedKey.promise;

    expect(keyedInput).toBe(borrowed);
    expect(keyCalls).toBe(1);
    expect(keyedInput?.original).toBe(rawInput);
    expect(Object.isFrozen(borrowed)).toBe(false);
    expect(thenCalls).toBe(0);
    expect(backend.calls).toHaveLength(1);
    expect(backend.calls[0]?.input).toBe(borrowed);

    backend.resolve(backend.calls[0]!, "native result");
    await outputStarted.promise;

    expect(outputReads).toBe(1);
    expect(outputInput).toBe("native result");
    expect(view.value()).toBeUndefined();

    outputValidation.resolve({ value: "completed result" });

    await expect(ready).resolves.toBe("completed result");
    expect(view.value()).toBe("completed result");
    expect(thenCalls).toBe(0);
    expect(backend.calls).toHaveLength(1);
  } finally {
    inputValidation.resolve({
      value: {
        value: "release",
        original: { value: "release" },
        // Cleanup must preserve the schema output's thenable shape.
        // oxlint-disable-next-line unicorn/no-thenable
        then: () => undefined,
      },
    });
    outputValidation.resolve({ value: "release" });
    runtime.owner.dispose();
    graph.dispose();
    window.close();
  }
});

test("awaited Query transfer keeps reset tracking local to the live view", async () => {
  const lifetime = acquireServerRenderSessionLifetime();
  const window = new Window({ url: "https://query.test/" });
  const client = createRuntimeRoot(window.document.body as unknown as Element);
  const query = createQuery({
    name: "transfer.awaited",
    key: (id: string) => "transfer/" + id,
    fetch: async (id: string) => "value:" + id,
  });
  const contract = defineContract({ namespace: "transfer-test", operations: { query } });
  const graph = createGraph({ contract });

  try {
    const { owner } = lifetime.create("transfer-test");
    const store = graph.api.query("one");
    const recover = () => {
      throw new Error("Unexpected recovery");
    };
    const read = await createQueryView(owner, graph, store, recover);
    const derived = computed(() => read());

    expect(derived.get()).toBe("value:one");

    if (!(derived instanceof Signal.Computed)) throw new Error("Expected a Derived source");

    const sources = Signal.subtle.introspectSources(derived);

    expect(sources).toContain(store.value);
    expect(sources).toContain(store.status);
    expect(sources).not.toContain(graph.resetVersion);
    client.owner.commit();

    const liveStore = graph.api.query("two");
    const liveRead = await createQueryView(client.owner, graph, liveStore, recover);
    const live = computed(() => liveRead());

    expect(live.get()).toBe("value:two");

    if (!(live instanceof Signal.Computed)) throw new Error("Expected a live Derived source");

    expect(Signal.subtle.introspectSources(live)).toContain(graph.resetVersion);

    const plan = prepareRequiredTransferCapture({
      graphs: [graph],
      roots: [{ source: derived, construction: captureReactiveConstruction(derived) }],
      codec: {
        encodeValue(value) {
          if (typeof value !== "string") throw new TypeError("Unexpected transfer value");

          return value;
        },
        encodeFailure() {
          throw new TypeError("Unexpected failure");
        },
        decodeValue: (value) => value,
        decodeFailure: (value) => value,
      },
    });

    try {
      expect(plan.sources.some((row) => row.store === store)).toBe(true);

      const standalone = plan.sources.filter((row) => !row.store);

      expect(standalone).toHaveLength(1);
      expect(standalone[0]?.readable).toBe(derived);
      await graph.reset();
      expect(plan.seal()).toBeUndefined();
      expect(read).toThrow("no fresh committed value");
      expect(() => derived.get()).toThrow("no fresh committed value");
      expect(liveRead).toThrow("no fresh committed value");
      expect(() => live.get()).toThrow("no fresh committed value");
    } finally {
      plan.discard();
    }
  } finally {
    try {
      await lifetime.retire();
    } finally {
      try {
        await client.owner.dispose();
      } finally {
        graph.dispose();
        window.close();
      }
    }
  }
});

test("awaited Query transfer drops a saved undefined fallback on a failed reset", async () => {
  const lifetime = acquireServerRenderSessionLifetime();
  const before = new Error("prior failure");
  const after = new Error("new failure");
  let failure: Error | undefined;
  const query = createQuery({
    name: "transfer.failure",
    key: (id: string) => "failure/" + id,
    fetch: async () => {
      if (failure) throw failure;

      return undefined;
    },
  });
  const contract = defineContract({ namespace: "transfer-failure", operations: { query } });
  const graph = createGraph({ contract });

  try {
    const { owner } = lifetime.create("transfer-failure");
    const store = graph.api.query("one");
    const read = await createQueryView(owner, graph, store, () => {
      throw new Error("Unexpected recovery");
    });
    const saved = computed(() => read());

    expect(saved.get()).toBeUndefined();
    expect(store.available.peek()).toBe(true);
    failure = before;
    await store.revalidate().catch(() => undefined);
    expect(store.status.peek()).toBe("failed");
    expect(store.error.peek()).toBe(before);
    expect(saved.get()).toBeUndefined();

    const prior = store.value.peek();

    await graph.reset();
    failure = after;
    await store.revalidate().catch(() => undefined);
    expect(store.status.peek()).toBe("failed");
    expect(store.value.peek()).toBe(prior);
    expect(store.available.peek()).toBe(false);
    expect(store.error.peek()).toBe(after);
    expect(() => saved.get()).toThrow(after);
    expect(read).toThrow(after);
  } finally {
    try {
      await lifetime.retire();
    } finally {
      graph.dispose();
    }
  }
});

test("Query result transfer checks the original caller when a sibling opts out", async () => {
  const window = new Window({ url: "https://query.test/" });
  const { owner } = createRuntimeRoot(window.document.body as unknown as Element);
  let fetches = 0;
  const query = createQuery({
    name: "adapter.shared-transfer-policy",
    key: (id: string) => "transfer-policy/" + id,
    fetch: async () => {
      fetches++;

      return undefined;
    },
  });
  const contract = defineContract({ namespace: "shared-transfer-policy", operations: { query } });
  const graph = createGraph({ contract });

  try {
    owner.commit();
    const first = graph.api.query("room");

    await first.ready;
    const sibling = graph.api.query("room");

    await sibling.ready;
    expect(sibling.value).toBe(first.value);
    expect(sibling.status).not.toBe(first.status);
    expect(first.available.get()).toBe(true);
    expect(first.value.get()).toBeUndefined();

    const prior = prepareQueryResultPolicy(owner, graph, first);

    if (!prior) throw new Error("The committed undefined result should be transferable");

    try {
      expect(
        prior.sources.some((row) => row.readable === first.status && row.store === first),
      ).toBe(true);
      expect(prior.sources.some((row) => row.readable === sibling.status)).toBe(false);
      const local = graph.api.query("room", { snapshot: false });

      expect(local.value).toBe(first.value);
      expect(prior.seal()).toBeUndefined();
      expect(prepareQueryResultPolicy(owner, graph, first)).toBeUndefined();
      expect(prepareQueryResultPolicy(owner, graph, sibling)).toBeUndefined();
      expect(first.available.get()).toBe(true);
      expect(fetches).toBe(1);
    } finally {
      prior.discard();
    }
  } finally {
    try {
      await owner.dispose();
    } finally {
      graph.dispose();
      window.close();
    }
  }
});

test("a settled Derived tracks raw Query facets without capturing its private result", async () => {
  const window = new Window({ url: "https://query.test/" });
  const { owner } = createRuntimeRoot(window.document.body as unknown as Element);
  const fetched = Promise.withResolvers<string>();
  const validated = Promise.withResolvers<StandardSchemaV1.Result<string>>();
  const validationInputs: string[] = [];
  let fetches = 0;
  let stop: (() => void) | undefined;
  const output: StandardSchemaV1<string, string> = {
    "~standard": {
      version: 1,
      vendor: "query-terminal-dependencies",
      validate(value) {
        if (typeof value !== "string") return { issues: [{ message: "Expected text" }] };
        validationInputs.push(value);

        return value === "raw first" ? validated.promise : { value: "completed " + value };
      },
    },
  };
  const query = registerNativeQueryProfile(
    createQuery({
      name: "adapter.query-terminal-dependencies",
      key: (input: string) => "query-terminal-dependencies/" + input,
      snapshot: false,
      fetch() {
        fetches++;

        return fetched.promise;
      },
    }),
    { output },
  );
  const contract = defineContract({
    namespace: "query-terminal-dependencies",
    operations: { query },
  });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });
    const imported = withAeolia(graph, contract);
    const api = bindImported(owner, imported) as typeof imported;
    const view = api.query("room");
    const store = view.source;
    const result = readActualQueryPreparation(owner, view)?.result;
    const derived = createClient(owner).derived(() => view.value());
    const receipt = readActualReactiveConstruction(owner, derived);

    if (!store || !result || !receipt || !(receipt.source instanceof Signal.Computed))
      throw new Error("Expected the actual Query Store, result and Derived construction");

    const source = receipt.source;
    const values: unknown[] = [];

    owner.commit();
    stop = subscribe(source, (value) => values.push(value));

    expect(fetches).toBe(1);
    expect(store.available.get()).toBe(false);
    expect(values).toStrictEqual([undefined]);
    expect(Signal.subtle.introspectSources(source)).toContain(store.available);

    fetched.resolve("raw first");
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(store.available.get()).toBe(true);
    expect(store.value.get()).toBe("raw first");
    expect(validationInputs).toStrictEqual(["raw first"]);
    expect(values).toStrictEqual([undefined]);
    expect(Signal.subtle.introspectSources(source)).toContain(result.source);

    validated.resolve({ value: "completed first" });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(values).toStrictEqual([undefined, "completed first"]);
    expect(derived()).toBe("completed first");
    const settledSources = Signal.subtle.introspectSources(source);

    expect(settledSources).toContain(store.value);
    expect(settledSources).toContain(store.available);
    expect(settledSources).not.toContain(result.source);

    const capture = prepareRequiredTransferCapture({
      graphs: [graph],
      roots: [{ source, construction: receipt.construction }],
      codec: {
        encodeValue(value) {
          if (typeof value !== "string")
            throw new TypeError("Expected only public string values in the Derived capture");

          return value;
        },
        encodeFailure() {
          throw new TypeError("Unexpected failure in the Derived capture");
        },
        decodeValue(value) {
          return value;
        },
        decodeFailure(value) {
          return value;
        },
      },
    });

    try {
      expect(capture.sources.some(({ readable }) => readable === result.source)).toBe(false);
      const rootSlot = capture.image.roots[0];

      expect(capture.image.nodes.find(({ slot }) => slot === rootSlot)).toMatchObject({
        kind: "computed",
        hasValue: true,
        value: "completed first",
      });
      const capturedStore = capture.image.stores.find(({ key }) => key === store.key);

      if (!capturedStore) throw new Error("The Derived lost its raw Store dependencies");
      expect(capturedStore.hasValue).toBe(false);
      expect(Object.hasOwn(capturedStore, "value")).toBe(false);
    } finally {
      capture.discard();
    }

    store.set("later");
    expect(values).toStrictEqual([undefined, "completed first", "completed later"]);
    expect(validationInputs).toStrictEqual(["raw first", "later"]);
    expect(fetches).toBe(1);
  } finally {
    fetched.resolve("raw first");
    validated.resolve({ value: "completed first" });

    try {
      stop?.();
    } finally {
      try {
        await owner.dispose();
      } finally {
        graph.dispose();
        window.close();
      }
    }
  }
});

test("a late passive caller shares equal-refresh completion with its live sibling", async () => {
  const window = new Window({ url: "https://query.test/" });
  const { owner } = createRuntimeRoot(window.document.body as unknown as Element);
  const output: StandardSchemaV1<string, string> = {
    "~standard": {
      version: 1,
      vendor: "passive-progress",
      validate: (value) => ({ value: String(value).toUpperCase() }),
    },
  };
  const query = registerNativeQueryProfile(
    createQuery<string, string, string, number>({
      name: "adapter.passive-progress",
      key: (key) => key,
      fetch: async (key, { reportProgress }) => {
        reportProgress(1);
        return key;
      },
    }),
    { output },
  );
  const contract = defineContract({ namespace: "passive-progress", operations: { query } });
  const graph = createGraph({ contract });
  const server = createGraph({ contract });
  const codec: RequiredTransferCodec = {
    encodeValue: (value) => JSON.stringify(value),
    decodeValue: (value) => JSON.parse(String(value)),
    encodeFailure() {
      throw new Error("Unexpected sender failure");
    },
    decodeFailure() {
      throw new Error("Unexpected receiver failure");
    },
  };

  try {
    bootstrapDataBindingRoot(owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const imported = withAeolia(graph, contract);
    const api = bindImported(owner, imported) as typeof imported;
    const live = api.query("same");

    owner.commit();
    expect(await live.ready).toBe("SAME");

    const seed = server.api.query("same");

    await seed.ready;
    const capture = prepareRequiredTransferCapture({
      graphs: [server],
      roots: [{ source: seed.status, construction: captureReactiveConstruction(seed.status) }],
      codec,
    });
    const sender = capture.seal();

    if (!sender) {
      capture.discard();
      throw new Error("Expected the original sender to seal");
    }

    sender.publish();
    sender.notifications.deliver();

    await live.revalidate();

    const view = prepareResumeQuery(owner, Object.freeze({ kind: "query", id: "late" }), () =>
      api.query("same"),
    );
    const source = prepareQueryResumeSource(owner, view);

    if (!source?.preparationDelivered) throw new Error("Missing passive preparation");
    await source.preparationDelivered;
    const passive = source.snapshot().passivePreparation;

    if (!passive?.activate) throw new Error("Missing passive Query claim");

    const outcome = prepareAdoptedQueryOutcome(owner, view, {
      phase: "acquired",
      hasFailure: false,
    });
    const adoption = prepareRequiredTransferAdoption(capture.image, {
      graphs: [graph],
      sources: capture.image.callers.map(({ slot }) => ({ slot, claim: passive.claim })),
      reactive: [],
      mappedStateWrites: [],
      codec,
    });

    try {
      passive.recheck();
      outcome.recheck();
      const receiver = adoption.seal();

      if (!receiver) throw new Error("Expected the original receiver to seal");
      receiver.publish();
      passive.publish();
      outcome.publish();
      receiver.notifications.deliver();
      passive.activate();
      await Promise.all([adoption.retired, passive.retired]);

      expect(Object.is(view.source, passive.claim.store)).toBe(true);
      expect(Object.is(view.source?.value, live.source?.value)).toBe(false);

      const progress = view.project();

      expect(progress.value()).toBe(1);
      expect(progress.status()).toBe("complete");
      expect(progress.error()).toBeUndefined();
      expect(await view.ready).toBe("SAME");
    } finally {
      adoption.discard();
    }
  } finally {
    try {
      await owner.dispose();
    } finally {
      graph.dispose();
      server.dispose();
      window.close();
    }
  }
});

test.each([true, false])(
  "a caller abort during completion registration preserves late detach errors (throwing add: %s)",
  async (throwOnAdd) => {
    const window = new Window({ url: "https://query.test/" });
    const runtime = createRuntimeRoot(window.document.body as unknown as Element);
    const controller = new AbortController();
    const caller = controller.signal;
    const abort = new Error("caller cancelled");
    const registration = new Error("caller registration failed");
    const removal = new Error("late removal failed");
    const add = caller.addEventListener.bind(caller);
    const remove = caller.removeEventListener.bind(caller);
    let late: EventListenerOrEventListenerObject | undefined;
    let registrations = 0;
    let removals = 0;
    let fetches = 0;
    const output: StandardSchemaV1<string, string> = {
      "~standard": {
        version: 1,
        vendor: "late-detach",
        validate: (value) => ({ value: String(value) }),
      },
    };
    const query = registerNativeQueryProfile(
      createQuery({
        name: "adapter.late-completion-listener",
        key: (key: string) => key,
        fetch: async (key) => {
          fetches++;
          return key;
        },
      }),
      { output },
    );
    const contract = defineContract({
      namespace: "late-completion-listener",
      operations: { query },
    });
    const graph = createGraph({ contract });

    Object.defineProperties(caller, {
      addEventListener: {
        configurable: true,
        value: (...args: Parameters<typeof add>) => {
          add(...args);
          if (args[0] !== "abort" || !args[1] || ++registrations !== 2) return;

          late = args[1];
          controller.abort(abort);
          if (throwOnAdd) throw registration;
        },
      },
      removeEventListener: {
        configurable: true,
        value: (...args: Parameters<typeof remove>) => {
          remove(...args);
          if (args[0] !== "abort" || !late || args[1] !== late) return;

          removals++;
          throw removal;
        },
      },
    });

    try {
      bootstrapDataBindingRoot(runtime.owner, {
        application: createDataApplication(),
        security: () => ({ kind: "none" }),
      });

      const imported = withAeolia(graph, contract);
      const api = bindImported(runtime.owner, imported) as typeof imported;
      const view = api.query("same", { abortSignal: caller, initial: "seed" });

      await expect(view.ready).rejects.toBe(abort);
      expect(fetches).toBe(0);
      expect(removals).toBe(1);
      const [closed] = await Promise.allSettled([runtime.owner.dispose()]);

      if (closed.status !== "rejected" || !(closed.reason instanceof AggregateError))
        throw new Error("Expected the Owner to retain the late registration cleanup failure");

      const [failure] = closed.reason.errors;

      if (!(failure instanceof AggregateError)) throw new Error("Missing both listener causes");
      expect(failure.cause).toBe(throwOnAdd ? registration : abort);
      expect(failure.errors[0]).toBe(failure.cause);
      expect(failure.errors[1]).toBe(removal);
      expect(removals).toBe(1);
    } finally {
      await Promise.allSettled([runtime.owner.dispose()]);
      graph.dispose();
      window.close();
    }
  },
);

test("a throwing caller detach still retires the last completion observer", async () => {
  const window = new Window({ url: "https://query.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const owner = new Owner(runtime.owner.context, runtime.owner, "completion-consumer");
  const caller = new AbortController();
  const fault = new Error("caller detach failed");
  const definition = createQuery<string, string, string, number>({
    name: "adapter.completion-release",
    key: (key) => key,
    fetch: async (key, { reportProgress }) => {
      reportProgress(1);
      return key;
    },
  });
  const output: StandardSchemaV1<string, string> = {
    "~standard": {
      version: 1,
      vendor: "completion-release",
      validate: (value) => ({ value: String(value).toUpperCase() }),
    },
  };
  const query = registerNativeQueryProfile(definition, { output });
  const contract = defineContract({ namespace: "completion-release", operations: { query } });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(runtime.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const imported = withAeolia(graph, contract);
    const api = bindImported(owner, imported) as typeof imported;
    const view = api.query("same", { abortSignal: caller.signal });

    runtime.owner.commit();
    expect(await view.ready).toBe("SAME");
    const remove = caller.signal.removeEventListener.bind(caller.signal);
    const detach = spyOn(caller.signal, "removeEventListener").mockImplementation(
      (...args: Parameters<typeof remove>) => {
        remove(...args);
        throw fault;
      },
    );

    try {
      const [closed] = await Promise.allSettled([owner.dispose()]);

      if (closed.status !== "rejected" || !(closed.reason instanceof AggregateError))
        throw new Error("Expected the original cleanup failure");

      expect(closed.reason.errors.some((cause: unknown) => cause === fault)).toBe(true);
    } finally {
      detach.mockRestore();
    }

    const direct = graph.api.query("same");

    await direct.revalidate();
    direct.set("local");
    const next = bindImported(runtime.owner, imported) as typeof imported;
    const late = next.query("same");

    expect(await late.ready).toBe("LOCAL");
    expect(late.project().error()).toMatchObject({ kind: "query-unavailable" });
  } finally {
    try {
      await runtime.owner.dispose();
    } finally {
      graph.dispose();
      window.close();
    }
  }
});

test("a raw Query resume source keeps its absent preparation gate", async () => {
  const window = new Window({ url: "https://query.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const query = createQuery({
    name: "adapter.resume-raw-query",
    key: (value: string) => "resume-raw/" + value,
    fetch: async () => "complete",
  });
  const contract = defineContract({ namespace: "adapter-resume-raw-query", operations: { query } });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(runtime.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const imported = withAeolia(graph, contract);
    const api = bindImported(runtime.owner, imported) as typeof imported;
    const view = api.query("same");
    const source = prepareQueryResumeSource(runtime.owner, view)!;

    expect(source.preparationDelivered).toBeUndefined();
    expect(source.snapshot().kind).toBe("raw");
    source.recheck();
  } finally {
    await runtime.owner.dispose();
    graph.dispose();
    window.close();
  }
});

test("discarding a never-activated passive query reports its listener failure at preparation", async () => {
  const window = new Window({ url: "https://query.test/" });
  const faults: unknown[] = [];
  const runtime = createRuntimeRoot(window.document.body as unknown as Element, {
    onError: (cause) => faults.push(cause),
  });
  const backend = testBackend();
  const validating = Promise.withResolvers<StandardSchemaV1.Result<string>>();
  const keys: string[] = [];
  const definition = createQuery({
    name: "adapter.passive-cleanup",
    key(value: string) {
      keys.push(value);
      return "passive-cleanup/" + value;
    },
    fetch: backend.respond<string, string>("adapter.passive-cleanup"),
  });
  const input: StandardSchemaV1<string, string> = {
    "~standard": { version: 1, vendor: "passive-cleanup", validate: () => validating.promise },
  };
  const query = registerNativeQueryProfile(definition, { input });
  const contract = defineContract({ namespace: "passive-cleanup", operations: { query } });
  const graph = createGraph({ contract });
  const owner = runtime.owner;
  const fault = new Error("could not detach preparation listener");
  const signal = owner.signal;
  const originalRemove = signal.removeEventListener.bind(signal);
  let retired: Promise<void> | undefined;
  let providerRetired: Promise<unknown> | undefined;

  try {
    bootstrapDataBindingRoot(owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });
    const imported = withAeolia(graph, contract);
    const api = bindImported(owner, imported) as typeof imported;
    const use = Object.freeze({ id: "passive-cleanup/query", kind: "query" });
    const enrollment = spyOn(signal, "addEventListener");
    let view: ReturnType<typeof api.query>;
    let preparationListener: Parameters<AbortSignal["addEventListener"]>[1];

    try {
      view = prepareResumeQuery(owner, use, () => api.query("room"));
      const registrations = enrollment.mock.calls.filter(([type]) => type === "abort");

      if (registrations.length !== 1)
        throw new Error("Could not identify the passive preparation's Owner abort listener");

      preparationListener = registrations[0]![1];
    } finally {
      enrollment.mockRestore();
    }

    const source = prepareQueryResumeSource(owner, view);
    const delivered = source?.preparationDelivered;

    if (!source || !delivered) throw new Error("The profiled query has no preparation delivery");
    const pending = Promise.allSettled([view.ready]);

    owner.commit();

    const detach = spyOn(signal, "removeEventListener").mockImplementation(
      (...[type, listener, options]: Parameters<typeof originalRemove>) => {
        originalRemove(type, listener, options);
        if (type === "abort" && listener === preparationListener) throw fault;
      },
    );

    try {
      validating.resolve({ value: "room" });
      const deadline = Promise.withResolvers<never>();
      const timer = setTimeout(() => {
        deadline.reject(
          new Error("Passive query preparation was not delivered after listener removal"),
        );
      }, 1_000);

      try {
        await Promise.race([delivered, deadline.promise]);
      } finally {
        clearTimeout(timer);
      }

      const prepared = source.snapshot();

      expect(prepared.phaseState).toBe("acquired");
      expect(prepared.checkedUse).toBe(use);
      if (!prepared.passivePreparation) throw new Error("The query did not issue a passive claim");
      const passive = prepared.passivePreparation;

      retired = passive.retired;
      const { claim } = passive;

      if (
        !("provider" in claim) ||
        typeof claim.provider !== "object" ||
        claim.provider === null ||
        !("retired" in claim.provider) ||
        !(claim.provider.retired instanceof Promise)
      )
        throw new Error("The selected Query claim has no scoped provider retirement");

      providerRetired = claim.provider.retired;
      expect(providerRetired).not.toBe(retired);
      expect(prepared.sourceRole).toBe("raw");
      expect(Object.is(prepared.callFacts?.member, graph.api.query)).toBe(true);
      expect(passive.prepareSourceClaim("raw")).toBe(passive.claim);
      expect(() => passive.prepareSourceClaim("bound")).toThrow(
        "The registered raw Query has no bound Store",
      );

      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(faults).toHaveLength(1);
      expect(faults[0]).toBe(fault);
      expect(keys).toEqual(["room"]);
      expect(backend.calls).toHaveLength(0);
    } finally {
      detach.mockRestore();
    }

    const closing = owner.dispose(new Error("Closed before activation"));

    try {
      const turn = new Promise<void>((resolve) => setImmediate(resolve));

      expect(await Promise.race([pending, turn])).toMatchObject([
        { status: "rejected", reason: { name: "AbortError" } },
      ]);
      expect(backend.calls).toHaveLength(0);
    } finally {
      await closing;
    }
  } finally {
    validating.resolve({ value: "room" });

    try {
      await owner.dispose();
      await retired;
      await providerRetired;
    } finally {
      graph.dispose();
      window.close();
    }
  }

  expect(faults).toHaveLength(1);
});

test("a Query resume gate settles at acquisition before query completion", async () => {
  const window = new Window({ url: "https://query.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const backend = testBackend();
  const inputValidation = Promise.withResolvers<StandardSchemaV1.Result<string>>();
  const inputStarted = Promise.withResolvers<void>();
  let backendCompleted = false;
  let queryReady = false;
  const input: StandardSchemaV1<string, string> = {
    "~standard": {
      version: 1,
      vendor: "resume-query-input",
      validate() {
        inputStarted.resolve();

        return inputValidation.promise;
      },
    },
  };
  const definition = createQuery({
    name: "adapter.resume-query-gate",
    key: (value: string) => "resume-query/" + value,
    fetch: backend.respond<string, string>("adapter.resume-query-gate"),
  });
  const query = registerNativeQueryProfile(definition, { input });
  const contract = defineContract({
    namespace: "adapter-resume-query-gate",
    operations: { query },
  });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(runtime.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const imported = withAeolia(graph, contract);
    const api = bindImported(runtime.owner, imported) as typeof imported;
    const view = api.query("same");
    const source = prepareQueryResumeSource(runtime.owner, view)!;
    const delivered = source.preparationDelivered;

    if (delivered === undefined) throw new Error("Expected the query preparation delivery gate");

    const ready = view.ready;

    void ready.then(
      () => {
        queryReady = true;
      },
      () => {
        queryReady = true;
      },
    );

    const snapshotDelivered = source.snapshot().preparationDelivered;

    if (snapshotDelivered === undefined)
      throw new Error("Expected the query preparation snapshot delivery gate");

    expect(delivered).toBe(snapshotDelivered);
    source.recheck();
    runtime.owner.commit();
    await inputStarted.promise;

    let preparationReady = false;

    void delivered.then(
      () => {
        preparationReady = true;
      },
      () => {
        preparationReady = true;
      },
    );
    await Promise.resolve();

    expect(source.snapshot().phaseState).toBe("validating");
    expect(preparationReady).toBe(false);
    expect(queryReady).toBe(false);

    inputValidation.resolve({ value: "native" });
    await expect(delivered).resolves.toBeUndefined();

    const acquired = source.snapshot();

    expect(acquired.phaseState).toBe("acquired");
    expect(acquired.kind).toBe("profiled");
    expect(acquired.sourceRole).toBe("raw");
    expect(Object.is(acquired.callFacts?.member, graph.api.query)).toBe(true);
    expect(acquired.store).toBe(view.source);
    expect(Object.is(view.source?.value, graph.at("resume-query/native").value)).toBe(true);
    expect(backend.calls).toHaveLength(1);
    expect(preparationReady).toBe(true);
    expect(queryReady).toBe(false);
    source.recheck();

    backendCompleted = true;
    backend.resolve(backend.calls[0]!, "complete");
    await expect(ready).resolves.toBe("complete");
    expect(queryReady).toBe(true);

    await runtime.owner.dispose();
    expect(() => source.snapshot()).toThrow("no longer active");
  } finally {
    inputValidation.resolve({ value: "cleanup" });

    const pending = backend.calls[0];

    if (pending !== undefined && !backendCompleted) {
      backendCompleted = true;
      backend.resolve(pending, "cleanup");
    }

    await runtime.owner.dispose();
    graph.dispose();
    window.close();
  }
});

test("a Query resume gate retains the actual input failure", async () => {
  const window = new Window({ url: "https://query.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const validation = Promise.withResolvers<StandardSchemaV1.Result<string>>();
  const held = Promise.withResolvers<StandardSchemaV1.Result<string>>();
  const inputStarted = Promise.withResolvers<void>();
  const keys: string[] = [];
  const failure = new Error("original query input failure");
  let fetchCalls = 0;
  const input: StandardSchemaV1<string, string> = {
    "~standard": {
      version: 1,
      vendor: "resume-query-failure",
      validate(value) {
        if (value !== "same") return held.promise;
        inputStarted.resolve();

        return validation.promise;
      },
    },
  };
  const definition = createQuery({
    name: "adapter.resume-query-failure",
    key(value: string) {
      keys.push(value);

      return "resume-failure/" + value;
    },
    fetch: async () => {
      fetchCalls++;

      return "unexpected";
    },
  });
  const query = registerNativeQueryProfile(definition, { input });
  const contract = defineContract({
    namespace: "adapter-resume-query-failure",
    operations: { query },
  });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(runtime.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const imported = withAeolia(graph, contract);
    const api = bindImported(runtime.owner, imported) as typeof imported;
    const view = api.query("same");
    const source = prepareQueryResumeSource(runtime.owner, view)!;
    const delivered = source.preparationDelivered!;
    const ready = view.ready;
    const live = api.query("live");
    const use = Object.freeze({ id: "resume-query-failure/passive", kind: "query" });
    const passive = prepareResumeQuery(runtime.owner, use, () => api.query("passive"));
    const preparation = prepareQueryResumeSource(runtime.owner, passive)?.preparationDelivered;

    if (!preparation) throw new Error("Missing passive Query preparation");

    const waits = [live.ready, passive.ready];
    const results = Promise.allSettled(waits);
    const nextTurn = () =>
      new Promise<"pending">((resolve) => setImmediate(() => resolve("pending")));

    runtime.owner.commit();
    await inputStarted.promise;
    validation.reject(failure);

    await expect(delivered).rejects.toBe(failure);
    await expect(ready).rejects.toBe(failure);

    const outcome = source.snapshot();

    expect(outcome.phaseState).toBe("failed");
    expect(outcome.hasFailure).toBe(true);
    expect(outcome.failure).toBe(failure);
    expect(fetchCalls).toBe(0);
    source.recheck();

    expect(live.status()).toBe("validating");
    expect(passive.status()).toBe("validating");
    expect(await Promise.race([...waits, nextTurn()])).toBe("pending");

    const reason = new Error("Closed during input validation");
    const closing = runtime.owner.dispose(reason);

    expect(await Promise.race([results, nextTurn()])).toMatchObject([
      { status: "rejected", reason: { name: "AbortError" } },
      { status: "rejected", reason: { name: "AbortError" } },
    ]);
    await expect(preparation).rejects.toBe(reason);
    await expect(ready).rejects.toBe(failure);
    held.resolve({ value: "late" });
    await closing;
    await nextTurn();
    expect(keys).toEqual([]);
    expect(fetchCalls).toBe(0);
  } finally {
    held.resolve({ value: "cleanup" });
    validation.resolve({ value: "cleanup" });
    await runtime.owner.dispose();
    graph.dispose();
    window.close();
  }
});

test.each([1, 2])("reentrant root disposal cannot retain caller registration %i", (disposeAt) => {
  const window = new Window({ url: "https://query.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const controller = new AbortController();
  const caller = controller.signal;
  const add = caller.addEventListener;
  const remove = caller.removeEventListener;
  const listeners = new Set<EventListenerOrEventListenerObject>();
  const reason = new Error("root disposed before native listener registration returned");
  let registrations = 0;
  let fetches = 0;
  const query = registerNativeQueryObservation(
    createQuery({
      name: "adapter.late-listener",
      key: (input: string) => `late-listener/${input}`,
      fetch: async (_input: string) => {
        fetches++;

        return "finite";
      },
    }),
    {
      provider: {},
      representation: {},
      map: (value: string) => ({ kind: "complete", value }),
      start: () => () => {},
    },
  );
  const contract = defineContract({ namespace: "adapter-late-listener", operations: { query } });
  const graph = createGraph({ contract });

  Object.defineProperty(caller, "addEventListener", {
    configurable: true,
    value: (...args: Parameters<AbortSignal["addEventListener"]>) => {
      const [type, listener] = args;

      if (type === "abort" && listener) {
        registrations++;

        if (registrations === disposeAt) runtime.owner.dispose(reason);
      }

      Reflect.apply(add, caller, args);

      if (type === "abort" && listener) listeners.add(listener);
    },
  });
  Object.defineProperty(caller, "removeEventListener", {
    configurable: true,
    value: (...args: Parameters<AbortSignal["removeEventListener"]>) => {
      const [type, listener] = args;

      if (type === "abort" && listener) listeners.delete(listener);

      Reflect.apply(remove, caller, args);
    },
  });

  try {
    bootstrapDataBindingRoot(runtime.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const imported = withAeolia(graph, contract);
    const api = bindImported(runtime.owner, imported) as typeof imported;
    const view = api.query("same", { initial: "seed", abortSignal: caller });

    expect(registrations).toBe(disposeAt);
    expect(fetches).toBe(0);
    expect(runtime.owner.signal.aborted).toBe(true);
    expect(runtime.owner.signal.reason).toBe(reason);
    expect(() => view.value()).toThrow("destroyed");
    expect(listeners.size).toBe(0);
  } finally {
    for (const listener of listeners) Reflect.apply(remove, caller, ["abort", listener]);

    runtime.owner.dispose();
    graph.dispose();
    window.close();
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

test("an ordinary incoming accessor remains a nested Query through withAeolia", async () => {
  const window = new Window();
  const { owner } = createRuntimeRoot(window.document.body as unknown as Element);
  const keyInputs: string[] = [];
  const fetchInputs: string[] = [];
  let incomingReads = 0;
  const query = createQuery({
    name: "ordinary-incoming",
    key(room: string) {
      keyInputs.push(room);

      return room;
    },
    async fetch(room: string) {
      fetchInputs.push(room);

      return "hello " + room;
    },
  });
  const contract = defineContract({
    namespace: "ordinary-incoming",
    operations: {
      inbox: {
        get incoming() {
          incomingReads++;

          return query;
        },
      },
    },
  });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const beforeBinding = incomingReads;
    const imported = withAeolia(graph, contract);
    const api = bindImported(owner, imported) as typeof imported;

    expect(incomingReads).toBe(beforeBinding + 1);
    expect(keyInputs).toStrictEqual([]);
    expect(fetchInputs).toStrictEqual([]);
    owner.commit();

    await expect(api.inbox.incoming("world").ready).resolves.toBe("hello world");
    expect(keyInputs).toStrictEqual(["world"]);
    expect(fetchInputs).toStrictEqual(["world"]);
    expect(incomingReads).toBe(beforeBinding + 1);
  } finally {
    await owner.dispose();
    await graph.retire();
    window.close();
  }
});

test("a registered Channel incoming accessor is refused by withAeolia", async () => {
  const window = new Window();
  const { owner } = createRuntimeRoot(window.document.body as unknown as Element);
  let incomingReads = 0;
  let keyCalls = 0;
  let callStarts = 0;
  const channel = createRegisteredChannel<string, string, string, void>({
    name: "registered-incoming",
    key(room) {
      keyCalls++;

      return room;
    },
    createCall() {
      callStarts++;

      throw new Error("The refused Channel must not create a transport call");
    },
  });
  const contract = defineContract({
    namespace: "registered-incoming",
    operations: {
      inbox: {
        get incoming() {
          incomingReads++;

          return channel.incoming;
        },
      },
    },
  });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const beforeBinding = incomingReads;
    const imported = withAeolia(graph, contract);

    expect(() => bindImported(owner, imported)).toThrow(
      "Aeolia graph member incoming does not match its declaration",
    );
    expect(incomingReads).toBe(beforeBinding + 1);
    expect(keyCalls).toBe(0);
    expect(callStarts).toBe(0);
  } finally {
    await owner.dispose();
    await graph.retire();
    window.close();
  }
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

async function openProgressiveMutationReceiver() {
  const window = new Window({ url: "https://mutation.test/" });
  const target = window.document.body as unknown as HTMLElement;
  const root = createRuntimeRoot(target);
  const responseIdentity = "progressive-mutation";
  const buildIdentity = "progressive-mutation-build";
  const renderIdentity = "progressive-mutation-render";
  const backend = testBackend();
  const save = createMutation({
    name: "progressive.save",
    run: backend.perform<string, string>("progressive.save"),
    affects: [],
  });
  const contract = defineContract({ namespace: "progressive-mutation", operations: { save } });
  const graph = createGraph({ contract });
  const marker = withAeolia(graph, contract);
  const senderGraph = createGraph({ contract });
  const senderMarker = withAeolia(senderGraph, contract);
  const senderRoot = createRuntimeRoot(
    window.document.createElement("section") as unknown as Element,
  );

  setResumeIdentity(root.context, responseIdentity);

  const makeRange = (slot: string) => {
    const ownerId = root.owner.identity + "/" + slot;
    const boundary = new Owner(root.context, root.owner, ownerId);
    const loading = new Owner(root.context, boundary, ownerId + "/loading");
    const content = new Owner(root.context, boundary, ownerId + "/content");

    loading.executingBody = false;
    content.executingBody = false;

    return {
      boundary: { ownerId, slot, key: resumeNodeKey(boundary, slot) },
      owner: boundary,
      loading,
      content,
    };
  };
  const ranges = [makeRange("async:first"), makeRange("async:second")] as const;
  const [first, second] = ranges;
  const senderRange = new Owner(senderRoot.context, senderRoot.owner, first.owner.identity);
  const sender = new Owner(senderRoot.context, senderRange, first.content.identity);
  const componentId = "progressive-mutation-page";
  const captureId = "task";
  const useId = "progressive.save";
  const source = resolveProjectorFreeImportedMutationMember(sender, senderMarker, "save");

  if (!source) throw new Error("Missing the actual sender Mutation");

  const capture = structuredClone(
    captureDormantMutationTask(
      sender,
      captureId,
      componentId,
      useId,
      senderMarker,
      "save",
      source.construct(),
    ),
  );

  await senderRoot.owner.dispose();
  senderGraph.dispose();

  const record: ComponentResumeRecord = {
    owner: first.content.identity,
    parent: first.owner.identity,
    ancestry: [root.owner.identity, first.owner.identity],
    componentId,
    continuationId: "page",
    captures: [capture],
    effects: [],
  };
  const output = window.document.createElement("button") as unknown as HTMLButtonElement;
  const sibling = window.document.createElement("p") as unknown as HTMLElement;
  let preparedTask: ReturnType<typeof marker.save> | undefined;
  let receiverRecord: ComponentResumeRecord | undefined;
  let subscribedDuringPreparation = false;
  let run: ReturnType<ReturnType<typeof marker.save>["run"]> | undefined;
  let preparations = 0;
  let resumes = 0;
  const definition = defineComponent(
    () => {
      throw new Error("The Page body must not run on resumption");
    },
    {
      id: componentId,
      prepareResume(owner, component) {
        preparations++;
        prepareDormantMutationTask(
          owner,
          component,
          component,
          captureId,
          componentId,
          useId,
          marker,
          "save",
        );
        preparedTask = readResumeCapture(owner, component, captureId) as ReturnType<
          typeof marker.save
        >;
        receiverRecord = component;
        subscribedDuringPreparation = resetSubscribed();
      },
      resume(owner, component) {
        resumes++;
        const task = readResumeCapture(owner, component, captureId) as ReturnType<
          typeof marker.save
        >;

        if (!preparedTask) throw new Error("The Mutation task was not prepared before resume");

        expect(task).toBe(preparedTask);
        const status = computed(() => task.status());

        owner.onRelease(
          subscribe(status, (value) => {
            output.textContent = value;
          }),
        );
        const onClick = () => {
          run = task.run("retained");
          void run.then(undefined, () => undefined);
        };

        output.addEventListener("click", onClick);
        owner.onRelease(() => output.removeEventListener("click", onClick));

        return output;
      },
    },
  );
  const siblingRecord: ComponentResumeRecord = {
    owner: second.content.identity,
    parent: second.owner.identity,
    ancestry: [root.owner.identity, second.owner.identity],
    componentId: "progressive-mutation-sibling",
    continuationId: "sibling",
    captures: [],
    effects: [],
  };
  const siblingDefinition = defineComponent(
    () => {
      throw new Error("The sibling body must not run on resumption");
    },
    { id: siblingRecord.componentId, resume: () => sibling },
  );
  const resetVersion = graph.resetVersion;

  if (!Signal.isComputed(resetVersion)) throw new Error("Expected the built Graph reset computed");

  resetVersion.get();
  const [resetSource] = Signal.subtle.introspectSources(resetVersion);

  if (!Signal.isState(resetSource)) throw new Error("Expected the Graph's actual reset source");

  const resetSubscribed = () => Signal.subtle.introspectSinks(resetSource).includes(resetVersion);
  const claim = prepareResumeTree(
    target,
    { version: 1, identity: responseIdentity, graph: { version: 1, root: null, objects: [] } },
    [componentResumeDescriptor(definition), componentResumeDescriptor(siblingDefinition)],
    {},
    {
      root,
      progressive: true,
      decode(_rendered, owners) {
        for (const range of ranges)
          for (const owner of [range.owner, range.loading, range.content])
            owners.set(owner.identity, owner);

        return [];
      },
    },
  );
  const hosts = ranges.map(({ boundary, loading, content }) => ({
    boundary,
    loadingOwnerId: loading.identity,
    contentOwnerId: content.identity,
  }));
  const asyncBoundaries = hosts.map((host) => ({
    ...host,
    parentOwnerId: root.owner.identity,
    selected: "loading" as const,
  }));
  const boundaries = ranges.map(({ boundary }) => boundary);
  const request = {
    href: "https://mutation.test/",
    mountPath: "/",
    routeId: "/",
    params: {},
    querySearch: "",
  };
  const closure = (target: "server" | "resume") => ({
    version: 2 as const,
    buildIdentity,
    target,
    evidenceRef: target,
    resolverGraphDigest: "sha256-" + "a".repeat(64),
  });
  const closureBindings = {
    version: 1 as const,
    buildIdentity,
    serverClosure: closure("server"),
    resumeClosure: closure("resume"),
  };
  const unexpectedSource = (): never => {
    throw new Error("A Mutation task descriptor must carry only plain graph operands");
  };
  const encoder = createResumeGraphEncoderSessionWithRecipes<never>(root.context, () => undefined);
  const shellDelta = encoder.append(null);
  const terminals = [encoder.append([record]), encoder.append([siblingRecord])] as const;
  const arena = createProgressiveResumeGraphArenaV1(responseIdentity, unexpectedSource);
  const limits = nativeProgressivePolicyV1;
  let boundaryRejection: Error | undefined;
  const aborts: unknown[] = [];
  const protocol = createProgressiveProtocolSession({
    responseIdentity,
    buildIdentity,
    renderIdentity,
    closureBindings,
    request,
    limits,
    hooks: {
      prepareShell(frame) {
        const raw = arena.prepare(frame.graphDelta);

        return {
          admission: "live",
          boundaries,
          asyncBoundaries,
          boundaryHosts: hosts,
          preparePublication() {},
          recheck: () => raw.recheck(),
          publish: () => raw.publish(),
          activate: () => claim.activate(),
          rollback(reason) {
            raw.discard();
            claim.rollback(reason);
          },
        };
      },
      async prepareBoundary(frame, region) {
        if (!region || !frame.graphDelta) throw new Error("Missing the fulfilled terminal extent");

        const candidate = claim.prepareProgressiveCandidate();
        const raw = arena.prepare(frame.graphDelta);
        const delivered = frame.boundary.ownerId === first.owner.identity ? first : second;
        const materializer = {
          assertCurrent: () => root.owner.assertActive(),
          ownerFor: (id: string) => candidate.tree.owners.get(id),
          native: unexpectedSource,
          component: unexpectedSource,
          recipe: unexpectedSource,
          validateNative: unexpectedSource,
          validateComponent: unexpectedSource,
          validateRecipe: unexpectedSource,
        };
        const discard = async (reason: unknown) => {
          try {
            await candidate.discard(reason);
          } finally {
            raw.discard();
          }
        };

        try {
          const incoming = raw.materializeReachable(
            raw.root,
            materializer,
          ) as ComponentResumeRecord[];

          candidate.tree.createProgressiveOwners(incoming);
          await candidate.tree.prepareProgressiveComponents(incoming);

          return {
            admission: "live",
            boundaries: [],
            asyncBoundaries: [],
            preparePublication() {},
            recheck() {
              raw.recheck();
              candidate.recheck();
              if (boundaryRejection) throw boundaryRejection;
            },
            publish() {
              raw.publish();
              candidate.publish();
            },
            activate() {
              candidate.tree.resumeProgressiveComponents(incoming);
              const node = candidate.tree.outputs.get(delivered.content.identity);

              expect(node).toBe(delivered === first ? output : sibling);
              target.append(region);
            },
            rollback: discard,
          };
        } catch (error) {
          await discard(error);

          throw error;
        }
      },
      isDescendant: () => false,
      isErrorViewDescendant: () => false,
      allowsClientDeferred: () => false,
      graphObjectCount: () => arena.objectCount,
      finish() {},
      abort(reason) {
        aborts.push(reason);
      },
    },
  });
  const close = async () => {
    try {
      await root.owner.dispose();
    } finally {
      graph.dispose();
      window.close();
    }
  };

  try {
    await protocol.accept(
      canonicalProgressiveFrameText({
        kind: "shell",
        sequence: 0,
        version: 2,
        responseIdentity,
        buildIdentity,
        renderIdentity,
        closureBindings,
        request,
        graphDelta: shellDelta,
        boundaries,
        boundaryHosts: hosts,
        asyncBoundaries,
        errorBoundaries: [],
        inputAllocations: [],
      }),
    );
  } catch (cause) {
    await close();

    throw cause;
  }

  return {
    output,
    sibling,
    first: first.content,
    backend,
    aborts,
    resetSubscribed,
    subscribedDuringPreparation: () => subscribedDuringPreparation,
    prepared: () => preparedTask,
    run: () => run,
    preparations: () => preparations,
    resumes: () => resumes,
    firstRead() {
      if (!receiverRecord) throw new Error("No received component record");

      return readResumeCapture(first.content, receiverRecord, captureId);
    },
    publishedOutput: () => claim.outputs.get(first.content.identity),
    publishedOwner: () => claim.owners.get(first.content.identity),
    async terminal(sequence: 1 | 2, failure?: Error) {
      boundaryRejection = failure;
      const region = window.document.createDocumentFragment() as unknown as DocumentFragment;

      region.append(sequence === 1 ? output : sibling);

      return protocol.accept(
        canonicalProgressiveFrameText({
          kind: "boundary-terminal",
          version: 1,
          sequence,
          responseIdentity,
          boundary: (sequence === 1 ? first : second).boundary,
          outcome: "fulfilled",
          declaredBoundaries: [],
          boundaryHosts: [],
          asyncBoundaries: [],
          errorBoundaries: [],
          inputAllocations: [],
          graphDelta: terminals[sequence - 1]!,
          nativeOutputDigest: await progressiveNativeOutputDigest(region, limits),
        }),
        region,
      );
    },
    complete: () =>
      protocol.accept(
        canonicalProgressiveFrameText({
          kind: "complete",
          version: 1,
          sequence: 3,
          responseIdentity,
          registeredCount: 2,
          terminalCount: 2,
          objectCount: arena.objectCount,
          fulfilledCount: 2,
          failedCount: 0,
          cancelledCount: 0,
          clientDeferredCount: 0,
          digestAlgorithm: PROGRESSIVE_DIGEST_ALGORITHM,
          digest: protocol.digest,
        }),
      ),
    joinAbort: (reason: unknown) => protocol.abort(reason),
    dispose: () => root.owner.dispose(),
    close,
  };
}

test("progressive rollovers retain the published Mutation controller and its Owner resources", async () => {
  const fixture = await openProgressiveMutationReceiver();
  const add = spyOn(fixture.first.signal, "addEventListener");
  const remove = spyOn(fixture.first.signal, "removeEventListener");
  const cleanupReads: unknown[][] = [];
  let readDuringCleanup: (() => unknown[]) | undefined;

  fixture.first.onRelease(() => {
    if (readDuringCleanup) cleanupReads.push(readDuringCleanup());
  });

  try {
    expect(fixture.resetSubscribed()).toBe(false);
    await fixture.terminal(1);

    const task = fixture.prepared();
    const abort = add.mock.calls.find(([type]) => type === "abort")?.[1];

    if (!task || !abort) throw new Error("The published Page did not prepare its actual task");

    expect(fixture.publishedOwner()).toBe(fixture.first);
    expect(fixture.publishedOutput()).toBe(fixture.output);
    expect(fixture.resetSubscribed()).toBe(true);
    expect(task.status()).toBe("idle");
    fixture.output.click();
    expect(task.status()).toBe("pending");
    expect(fixture.backend.calls.map((call) => call.input)).toEqual(["retained"]);

    await fixture.terminal(2);
    await fixture.complete();

    expect(fixture.sibling.isConnected).toBe(true);
    expect(fixture.output.isConnected).toBe(true);
    expect(fixture.publishedOutput()).toBe(fixture.output);
    expect(fixture.firstRead()).toBe(task);
    expect(fixture.preparations()).toBe(1);
    expect(fixture.resumes()).toBe(1);
    expect(fixture.resetSubscribed()).toBe(true);
    expect(remove.mock.calls.filter(([, callback]) => callback === abort)).toHaveLength(0);
    expect(task.status()).toBe("pending");
    expect(task.pending()).toBe(true);
    expect(task.value()).toBeUndefined();
    expect(task.error()).toBeUndefined();

    fixture.backend.resolve(fixture.backend.calls[0]!, "saved");
    await expect(fixture.run()).resolves.toBe("saved");
    expect(task.status()).toBe("success");
    expect(task.value()).toBe("saved");
    expect(fixture.output.textContent).toBe("success");
    expect(fixture.backend.calls).toHaveLength(1);
    readDuringCleanup = () => [task.status(), task.value(), task.pending(), task.error()];

    await fixture.dispose();

    expect(cleanupReads).toEqual([["success", "saved", false, undefined]]);

    for (const read of [task.status, task.value, task.pending, task.error])
      expect(read).toThrow("was destroyed");

    expect(fixture.resetSubscribed()).toBe(false);
    expect(remove.mock.calls.filter(([, callback]) => callback === abort)).toHaveLength(1);
    fixture.output.click();
    expect(fixture.backend.calls).toHaveLength(1);
  } finally {
    add.mockRestore();
    remove.mockRestore();
    await fixture.close();
  }
});

test("a rejected first progressive Mutation frame retires its resources while the shell Owner survives", async () => {
  const fixture = await openProgressiveMutationReceiver();
  const add = spyOn(fixture.first.signal, "addEventListener");
  const remove = spyOn(fixture.first.signal, "removeEventListener");
  const failure = new Error("terminal publication recheck rejected");

  try {
    expect(fixture.resetSubscribed()).toBe(false);

    await expect(fixture.terminal(1, failure)).rejects.toBe(failure);
    await fixture.joinAbort(failure);

    const task = fixture.prepared();
    const abort = add.mock.calls.find(([type]) => type === "abort")?.[1];

    if (!task || !abort) throw new Error("The refused frame did not actually prepare a task");

    fixture.first.assertActive();
    expect(fixture.publishedOwner()).toBe(fixture.first);
    expect(fixture.publishedOutput()).toBeUndefined();
    expect(fixture.output.isConnected).toBe(false);
    expect(fixture.preparations()).toBe(1);
    expect(fixture.resumes()).toBe(0);
    expect(fixture.aborts).toEqual([failure]);
    expect(fixture.subscribedDuringPreparation()).toBe(true);
    expect(fixture.resetSubscribed()).toBe(false);
    expect(remove.mock.calls.filter(([, callback]) => callback === abort)).toHaveLength(1);
    expect(fixture.firstRead).toThrow("A Mutation capture was not prepared for this Owner");
    expect(() => task.run("unpublished")).toThrow("Task owner is no longer active");

    for (const read of [task.status, task.value, task.pending, task.error])
      expect(read).toThrow("Task controller was revoked");

    expect(fixture.backend.calls).toHaveLength(0);

    await expect(fixture.terminal(1)).rejects.toThrow("progressive response session is not active");

    expect(fixture.preparations()).toBe(1);
    expect(fixture.aborts).toEqual([failure]);
    await fixture.dispose();

    expect(remove.mock.calls.filter(([, callback]) => callback === abort)).toHaveLength(1);
  } finally {
    add.mockRestore();
    remove.mockRestore();
    await fixture.close();
  }
});

test("a checked imported Mutation member admits only its own dormant task", async () => {
  const window = new Window({ url: "https://mutation.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const first = new Owner(runtime.owner.context, runtime.owner, "mutation-sender");
  const peer = new Owner(runtime.owner.context, runtime.owner, "mutation-peer");
  const backend = testBackend();
  const mutate = createMutation({
    name: "adapter.checked-mutation",
    run: backend.perform<string, string>("adapter.checked-mutation"),
    affects: [],
  });
  const other = createMutation({
    name: "adapter.other-mutation",
    run: backend.perform<string, string>("adapter.other-mutation"),
    affects: [],
  });
  const contract = defineContract({
    namespace: "adapter-checked-mutation",
    operations: { mutate, other },
  });
  const graph = createGraph({ contract });
  const foreignGraph = createGraph({ contract });
  const marker = withAeolia(graph, contract);
  const projected = markImportedApi(graph, contract, () => {
    throw new Error("A projector must not be called by the checked resolver");
  });

  try {
    expect(resolveProjectorFreeImportedMutationMember(first, {}, "mutate")).toBeUndefined();
    expect(resolveProjectorFreeImportedMutationMember(first, projected, "mutate")).toBeUndefined();
    expect(resolveProjectorFreeImportedMutationMember(first, marker, "missing")).toBeUndefined();

    const member = resolveProjectorFreeImportedMutationMember(first, marker, "mutate");
    const peerMember = resolveProjectorFreeImportedMutationMember(peer, marker, "mutate");
    const otherMember = resolveProjectorFreeImportedMutationMember(first, marker, "other");
    const foreignMember = resolveProjectorFreeImportedMutationMember(
      first,
      withAeolia(foreignGraph, contract),
      "mutate",
    );

    if (!member || !peerMember || !otherMember || !foreignMember)
      throw new Error("Expected actual Owner-bound Mutation members");

    const task = member.construct() as ReturnType<typeof marker.mutate>;
    const separate = member.construct() as typeof task;
    const peerTask = peerMember.construct() as typeof task;
    const resolvedAgain = resolveProjectorFreeImportedMutationMember(first, marker, "mutate");

    if (!resolvedAgain) throw new Error("Expected the same bound Mutation member");

    member.assertDormant(task);
    resolvedAgain.assertDormant(task);
    const original = bindImported(first, marker) as typeof marker;

    member.assertDormant(original.mutate());
    expect(() =>
      member.assertDormant(Reflect.apply(original.mutate, original, [undefined])),
    ).toThrow("dormant Owner-bound Mutation task");
    expect(() => member.assertDormant({ ...task })).toThrow("dormant Owner-bound Mutation task");
    expect(() => peerMember.assertDormant(task)).toThrow("dormant Owner-bound Mutation task");
    expect(() => otherMember.assertDormant(task)).toThrow("dormant Owner-bound Mutation task");
    expect(() => foreignMember.assertDormant(task)).toThrow("dormant Owner-bound Mutation task");
    expect(task).not.toBe(separate);
    expect(task.status()).toBe("idle");
    expect(task.value()).toBeUndefined();
    expect(peerTask.status()).toBe("idle");
    expect(backend.calls).toHaveLength(0);
    expect(() => task.run("body")).toThrow("component body");
    member.assertDormant(task);

    first.commit();
    peer.commit();
    const pending = task.run("held");

    void pending.then(undefined, () => undefined);
    expect(backend.calls.map((call) => call.input)).toEqual(["held"]);
    expect(task.pending()).toBe(true);
    expect(() => member.assertDormant(task)).toThrow("dormant Owner-bound Mutation task");
    member.assertDormant(separate);
    await first.dispose();

    expect(first.signal.reason).toMatchObject({ name: "RenderFault", kind: "cancelled" });
    await expect(pending).rejects.toBe(first.signal.reason);
    expect(pending.signal.reason).toBe(first.signal.reason);
    expect(backend.calls[0]?.aborted).toBe(true);
    expect(() => member.construct()).toThrow("no longer active");
    expect(() => member.assertDormant(separate)).toThrow("no longer active");
    expect(() => task.status()).toThrow();

    peerMember.assertDormant(peerTask);
    const next = peerTask.run("peer");

    void next.then(undefined, () => undefined);

    expect(backend.calls.map((call) => call.input)).toEqual(["held", "peer"]);
    backend.resolve(backend.calls[1]!, "complete");
    await expect(next).resolves.toBe("complete");
    expect(peerTask.value()).toBe("complete");
    expect(() => peerMember.assertDormant(peerTask)).toThrow("dormant Owner-bound Mutation task");

    const beforeReset = peerMember.construct();

    peerMember.assertDormant(beforeReset);
    await graph.reset();
    expect(() => peerMember.construct()).toThrow("Mutation member source changed");
    const afterReset = resolveProjectorFreeImportedMutationMember(peer, marker, "mutate");

    if (!afterReset) throw new Error("Expected an active Mutation member after reset");

    expect(() => afterReset.assertDormant(beforeReset)).toThrow(
      "dormant Owner-bound Mutation task",
    );
    afterReset.assertDormant(afterReset.construct());
    expect(backend.calls).toHaveLength(2);
  } finally {
    try {
      await runtime.owner.dispose();
    } finally {
      graph.dispose();
      foreignGraph.dispose();
      window.close();
    }
  }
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
    await owner.dispose();
    graph.dispose();
  }
});

for (const stop of ["caller", "owner", "owner-explicit", "override"] as const) {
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

      let closed: Promise<void> | undefined;

      if (stop === "owner") closed = owner.dispose();
      else if (stop === "owner-explicit") closed = owner.dispose(reason);
      else caller.abort(reason);

      if (stop === "owner") {
        expect(owner.signal.reason).toMatchObject({ name: "RenderFault", kind: "cancelled" });
        await expect(handle).rejects.toBe(owner.signal.reason);
      } else await expect(handle).rejects.toBe(reason);

      await closed;
      expect(backend.calls[0]?.aborted).toBe(true);
      expect(caller.signal.aborted).toBe(stop === "caller" || stop === "override");
    } finally {
      await owner.dispose();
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
    await owner.dispose();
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

test("an adapted positioned feed stays dormant and opens its actual source on commit", async () => {
  const input = { room: "adapter-positioned" };
  const caller = new AbortController();
  const options = { abortSignal: caller.signal };
  const first = Promise.withResolvers<void>();
  const firstRead = Promise.withResolvers<void>();
  const advance = Promise.withResolvers<void>();
  const advanced = Promise.withResolvers<void>();
  let releaseSource!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseSource = resolve;
  });
  let opens = 0;
  let openedInput: typeof input | undefined;
  let openedSignal: AbortSignal | undefined;
  const positioned = createPositionedStream({
    name: "adapter.positioned",
    key: (value: typeof input) => "adapter-positioned/" + value.room,
    source: {
      open(value: typeof input, openOptions) {
        opens += 1;
        openedInput = value;
        openedSignal = openOptions.abortSignal;

        return {
          async *[Symbol.asyncIterator]() {
            await first.promise;
            yield { position: 1, value: value.room };
            firstRead.resolve();
            await advance.promise;

            for (let position = 2; position <= 5; position++) {
              yield { position, value: value.room + position };
            }

            advanced.resolve();
            await held;
          },
        };
      },
      validateReader: () => true,
      isReaderCurrent: () => true,
      acknowledge: () => undefined,
      releaseReader: () => undefined,
    },
  });
  const contract = defineContract({
    namespace: "adapter-positioned",
    operations: { positioned },
  });
  const graph = createGraph({ contract });
  const owner = makeOwner();

  try {
    const feed = createContractApi(owner, graph, contract).positioned(input, options);
    const history = feed.project({ kind: "accumulate", max: 4 });
    const rolling = feed.project({ kind: "accumulate", max: 4, onOverflow: "drop-oldest" });

    expect(opens).toBe(0);
    expect(feed.status()).toBe("empty");
    expect(() => feed.source).toThrow("not active");

    owner.commit();

    expect(opens).toBe(1);
    expect(openedInput).toBe(input);
    expect(openedSignal).toBeDefined();

    const actualStore = graph.api.positioned(input, options);

    for (const store of [feed.source, history.source, rolling.source]) {
      expect(store.graph).toBe(actualStore.graph);
      expect(store.key).toBe(actualStore.key);
      expect(Object.is(store.value, actualStore.value)).toBe(true);
      expect(Object.is(store.available, actualStore.available)).toBe(true);
      expect(Object.is(store.status, actualStore.status)).toBe(true);
      expect(Object.is(store.error, actualStore.error)).toBe(true);
      expect(store.pending.get()).toBe(actualStore.pending.get());
    }

    expect(actualStore.available.get()).toBe(false);
    expect(actualStore.pending.get()).toBe(true);
    expect(feed.source.pending.get()).toBe(true);
    expect(history.source.pending.get()).toBe(true);
    expect(openedSignal?.aborted).toBe(false);
    expect(rolling.pending()).toBe(true);
    first.resolve();
    await firstRead.promise;
    expect(actualStore.available.get()).toBe(true);
    expect(actualStore.pending.get()).toBe(false);
    expect(feed.value()).toBe(input.room);
    expect(history.value()).toStrictEqual([input.room]);
    expect(rolling.value()).toStrictEqual([input.room]);
    expect(rolling.pending()).toBe(false);
    expect(feed.source.pending.get()).toBe(false);
    expect(history.source.pending.get()).toBe(false);
    advance.resolve();
    await advanced.promise;
    expect(feed.value()).toBe(input.room + 5);
    expect(actualStore.value.get()).toBe(input.room + 5);
    expect(feed.status()).toBe("live");
    expect(history.status()).toBe("failed");
    expect(history.error()).toBeInstanceOf(Error);
    expect(history.value()).toStrictEqual([input.room, ...[2, 3, 4].map((n) => input.room + n)]);
    expect(rolling.status()).toBe("live");
    expect(rolling.error()).toBeUndefined();
    expect(rolling.value()).toStrictEqual([2, 3, 4, 5].map((n) => input.room + n));
    expect(opens).toBe(1);
    expect(openedSignal?.aborted).toBe(false);
    const reason = new Error("Positioned caller closed");

    caller.abort(reason);

    expect(openedSignal?.aborted).toBe(true);
    expect(openedSignal?.reason).toBe(reason);
  } finally {
    first.resolve();
    advance.resolve();
    releaseSource();
    await owner.dispose();
    graph.dispose();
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
      validate(value: unknown) {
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
  const watchedInputs: QueryProgressEnrollmentInput[] = [];
  const query =
    route === "generic-policy"
      ? definition
      : registerNativeQueryObservation(definition, {
          provider: {},
          representation: {},
          schemas: { input },
          map: (event: string) => ({ kind: "complete", value: event }),
          start(queryInput) {
            watchedInputs.push(queryInput);

            return () => {};
          },
        });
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
    let reducerSource: typeof view.source;
    let failedReducerSource: typeof view.source;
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
    expect(view.key).toBeUndefined();
    expect(watchedInputs).toStrictEqual([]);

    inputValidation.resolve({ value: validatedInput });

    await expect(ready).resolves.toBe("completed");

    expect(fetchCalls).toBe(1);
    expect(fetchedInput).toBe(validatedInput);
    expect(watchedInputs).toStrictEqual(route === "generic-policy" ? [] : [validatedInput]);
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

test("a registered raw query enrolls pending progress projections before its provider starts", async () => {
  await assertPreAcquisitionQueryProgressEnrollment("native-profile");
});

test("a reentrant query progress report preserves both reductions before completion", async () => {
  let reportProgress!: (value: number) => void;
  let resolveFetch!: (value: string) => void;
  const query = createQuery<string, string, string, number>({
    name: "adapter.query-progress-reentrant",
    key: (input) => `query-progress/${input}`,
    fetch: (_input, options) => {
      reportProgress = options.reportProgress;

      return new Promise<string>((resolve) => {
        resolveFetch = resolve;
      });
    },
  });
  const contract = defineContract({
    namespace: "adapter-query-progress-reentrant",
    operations: { query },
  });
  const graph = createGraph({ contract });
  const owner = makeOwner();

  try {
    const view = createContractApi(owner, graph, contract).query("same");
    const reduced = view.project({
      kind: "reduce",
      initial: [] as number[],
      step: (values, value) => {
        if (value === 1) {
          reportProgress(2);
          resolveFetch("completed");
        }

        return [...values, value];
      },
    });
    const ready = view.ready;

    expect(typeof reportProgress).toBe("function");

    reportProgress(1);

    await expect(ready).resolves.toBe("completed");
    expect(reduced.value()).toStrictEqual([1, 2]);
    expect(reduced.status()).toBe("complete");
  } finally {
    resolveFetch?.("cleanup");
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

test("a request scope rejects same-source graph reentry without blocking another source", async () => {
  const query = createQuery({
    name: "adapter.request-scope-reentry",
    key: (input: string) => `request-scope/${input}`,
    fetch: async (input: string) => `ready:${input}`,
  });
  const contract = defineContract({
    namespace: "adapter-request-scope-reentry",
    operations: { query },
  });
  const rootController = new AbortController();
  const sourceController = new AbortController();
  const otherSourceController = new AbortController();
  const scope = createRequestApiScope(rootController.signal);
  const sourceSignal = sourceController.signal;
  const originalAdd = sourceSignal.addEventListener;
  const originalDescriptor = Object.getOwnPropertyDescriptor(sourceSignal, "addEventListener");
  const createRecordedGraph = (abortSignal: AbortSignal) =>
    createRecordedAeoliaGraph(createGraph, { contract, abortSignal });
  let sourceGraph: ReturnType<typeof createRecordedGraph> | undefined;
  let otherSourceGraph: ReturnType<typeof createRecordedGraph> | undefined;
  let sameSourcePair: RequestApiPair<typeof contract> | undefined;
  let sameSourceFailure: unknown;
  let otherSourcePair: RequestApiPair<typeof contract> | undefined;
  let otherSourceFailure: unknown;
  let listenerRegistrations = 0;
  let sourceListenerRegistrations = 0;
  let armed = false;
  let reentered = false;

  Object.defineProperty(sourceSignal, "addEventListener", {
    configurable: true,
    value: (...args: Parameters<AbortSignal["addEventListener"]>) => {
      const [type, listener] = args;
      const result = Reflect.apply(originalAdd, sourceSignal, args);

      if (type === "abort" && listener) {
        listenerRegistrations++;

        if (armed) {
          armed = false;
          reentered = true;

          try {
            sameSourcePair = scope.select(sourceGraph!, contract);
          } catch (error) {
            sameSourceFailure = error;
          }

          try {
            otherSourcePair = scope.select(otherSourceGraph!, contract);
          } catch (error) {
            otherSourceFailure = error;
          }
        }
      }

      return result;
    },
  });

  try {
    sourceGraph = createRecordedGraph(sourceSignal);
    sourceListenerRegistrations = listenerRegistrations;
    otherSourceGraph = createRecordedGraph(otherSourceController.signal);
    armed = true;

    const sourcePair = scope.select(sourceGraph, contract);

    armed = false;

    expect(reentered).toBe(true);
    expect(sameSourcePair).toBeUndefined();
    expect(sameSourceFailure).toBeInstanceOf(TypeError);
    expect(otherSourceFailure).toBeUndefined();
    expect(otherSourcePair).toBeDefined();

    if (!otherSourcePair) throw new Error("A separate source must receive its request API pair");

    expect(sourceListenerRegistrations).toBeGreaterThan(0);
    expect(listenerRegistrations).toBe(sourceListenerRegistrations + 1);
    expect(scope.select(sourceGraph, contract)).toBe(sourcePair);
    expect(scope.select(otherSourceGraph, contract)).toBe(otherSourcePair);
    expect(otherSourcePair.graph).not.toBe(sourcePair.graph);
    expect(sourcePair.contract).toBe(contract);
    expect(otherSourcePair.contract).toBe(contract);

    await expect(sourcePair.graph.api.query("source").ready).resolves.toBe("ready:source");
    await expect(otherSourcePair.graph.api.query("other").ready).resolves.toBe("ready:other");
  } finally {
    armed = false;

    try {
      scope.dispose();
    } finally {
      try {
        sourceGraph?.dispose();
      } finally {
        try {
          otherSourceGraph?.dispose();
        } finally {
          if (originalDescriptor === undefined)
            Reflect.deleteProperty(sourceSignal, "addEventListener");
          else Object.defineProperty(sourceSignal, "addEventListener", originalDescriptor);
        }
      }
    }
  }
});

test("request scopes isolate recorded graphs and reject invalid selections", () => {
  const contract = defineContract({ namespace: "request-scope", operations: {} });
  const otherContract = defineContract({ namespace: "other-request-scope", operations: {} });
  const graph = createRecordedAeoliaGraph(createGraph, { contract });
  const unrecorded = createGraph({ contract });
  const firstRoot = new AbortController();
  const secondRoot = new AbortController();
  const first = createRequestApiScope(firstRoot.signal);
  const second = createRequestApiScope(secondRoot.signal);

  try {
    expect(() => first.select(unrecorded, contract)).toThrow();
    expect(() => first.select(graph, otherContract)).toThrow();

    const firstPair = first.select(graph, contract);
    const secondPair = second.select(graph, contract);

    expect(first.select(graph, contract)).toBe(firstPair);
    expect(firstPair.graph).not.toBe(graph);
    expect(secondPair.graph).not.toBe(graph);
    expect(firstPair.graph).not.toBe(secondPair.graph);
    expect(firstPair.contract).toBe(contract);

    firstRoot.abort();

    expect(() => first.select(graph, contract)).toThrow();
    expect(second.select(graph, contract)).toBe(secondPair);
  } finally {
    first.dispose();
    second.dispose();
    graph.dispose();
    unrecorded.dispose();
  }
});

test("untracked Graph root close waits each actual observation original", async () => {
  const verifyHeldOriginal = async (
    held: "map" | "schema" | "stop" | "context",
    failStop: boolean,
    retireGraph: boolean,
  ): Promise<void> => {
    const window = new Window({ url: "https://untracked-root-close.test/" });
    const runtime = createRuntimeRoot(window.document.body as unknown as Element);
    const application = createDataApplication();
    const heldFetch = Promise.withResolvers<string>();
    const fetchStarted = Promise.withResolvers<void>();
    const mapOriginal = Promise.withResolvers<MappedObservation>();
    const mapStarted = Promise.withResolvers<void>();
    const schemaOriginal = Promise.withResolvers<StandardSchemaV1.Result<string>>();
    const schemaStarted = Promise.withResolvers<void>();
    const stopOriginal = Promise.withResolvers<void>();
    const stopStarted = Promise.withResolvers<void>();
    let querySignal: AbortSignal | undefined;
    let stopSubscription: (() => void) | undefined;
    let closeSettled = false;
    let aborts = 0;
    let stops = 0;

    const output: StandardSchemaV1<string, string> = {
      "~standard": {
        version: 1,
        vendor: "untracked-root-close-test",
        validate(value: unknown) {
          schemaStarted.resolve();

          if (held === "schema" && value === "schema-original") return schemaOriginal.promise;

          return { value: String(value) };
        },
      },
    };
    const query = registerNativeQueryObservation(
      createQuery<string, string, string>({
        name: "untracked-root-close.query-" + held + "-" + String(failStop),
        key: (input: string) =>
          "untracked-root-close/" + held + "/" + String(failStop) + "/" + input,
        fetch: (_input: string, { abortSignal }) => {
          querySignal = abortSignal;
          abortSignal.addEventListener("abort", () => {
            aborts++;
          });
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

          if (held === "map" && event === "map-original") return mapOriginal.promise;

          if (event === "schema-original") return { kind: "complete", value: "schema-original" };

          return { kind: "complete", value: "map-original" };
        },
        start(_input, receiver) {
          receiver.notify("map-original");
          receiver.notify("schema-original");

          return () => {
            stops++;
            stopStarted.resolve();

            return held === "stop" || failStop ? stopOriginal.promise : undefined;
          };
        },
      },
    );
    const contract = defineContract({
      namespace: "untracked-root-close-" + held + "-" + String(failStop),
      operations: { query },
    });
    const graph = createGraph({ contract });

    try {
      bootstrapDataBindingRoot(runtime.owner, {
        application,
        security: () => ({ kind: "none" }),
      });

      const imported = withAeolia(graph, contract);
      const api = bindImported(runtime.owner, imported) as typeof imported;
      const observed = api.query("held");
      const observedReady = observed.ready;

      void observedReady.catch(() => undefined);

      await fetchStarted.promise;
      const observedStore = observed.source;

      if (!observedStore) throw new Error("The active native query must expose its acquired store");

      stopSubscription = subscribe(observedStore, () => undefined);

      runtime.owner.commit();

      await Promise.all([mapStarted.promise, schemaStarted.promise]);

      const stop = stopSubscription;

      stopSubscription = undefined;
      expect(querySignal?.aborted).toBe(false);
      stop?.();
      expect(querySignal?.aborted).toBe(false);

      const callers = [observedReady, observedStore.ready, observedStore.ready];
      const waits = Promise.allSettled(callers);
      const nextTurn = () =>
        new Promise<"pending">((resolve) => setImmediate(() => resolve("pending")));

      expect(await Promise.race([...callers, nextTurn()])).toBe("pending");
      expect(aborts).toBe(0);
      expect(stops).toBe(0);
      const close = runtime.owner.dispose();

      void close.then(
        () => {
          closeSettled = true;
        },
        () => {
          closeSettled = true;
        },
      );

      expect(querySignal?.aborted).toBe(false);
      await stopStarted.promise;
      expect(querySignal?.aborted).toBe(false);

      expect(stops).toBe(1);
      expect(await Promise.race([waits, nextTurn()])).toMatchObject([
        { status: "rejected", reason: { name: "AbortError" } },
        { status: "rejected", reason: { name: "AbortError" } },
        { status: "rejected", reason: { name: "AbortError" } },
      ]);
      expect(aborts).toBe(0);
      expect(querySignal?.aborted).toBe(false);
      expect(closeSettled).toBe(false);
      const retirement = retireGraph ? graph.retire() : undefined;

      expect(querySignal?.aborted).toBe(retireGraph);
      expect(aborts).toBe(retireGraph ? 1 : 0);

      if (retirement) expect(await Promise.race([retirement, nextTurn()])).toBe("pending");

      if (failStop) {
        stopOriginal.reject(undefined);
        await stopOriginal.promise.catch(() => undefined);
      }

      if (held !== "context") {
        heldFetch.resolve("query original completed");
        await heldFetch.promise;
      }

      await completeIndependentQueryProgress("untracked-" + held + "-" + String(failStop));

      expect(closeSettled).toBe(false);

      if (held === "map") mapOriginal.resolve({ kind: "complete", value: "released map original" });
      if (held === "schema") schemaOriginal.resolve({ value: "released schema original" });
      if (held === "stop" && !failStop) stopOriginal.resolve();

      if (held === "context") {
        heldFetch.resolve("released query original");
        await heldFetch.promise;
      }

      const outcome = await close.then(
        () => ({ kind: "fulfilled" as const }),
        (reason: unknown) => ({ kind: "rejected" as const, reason }),
      );

      if (failStop) {
        expect(outcome.kind).toBe("rejected");

        if (outcome.kind === "rejected") {
          expect(outcome.reason).toBeInstanceOf(AggregateError);

          if (outcome.reason instanceof AggregateError)
            expect(outcome.reason.errors).toStrictEqual([undefined]);
        }
      } else expect(outcome.kind).toBe("fulfilled");

      if (retirement) await retirement;
      else {
        expect(querySignal?.aborted).toBe(false);
        expect(aborts).toBe(0);
        await graph.retire();
      }

      expect(stops).toBe(1);
    } finally {
      heldFetch.resolve("released during untracked root cleanup");
      mapOriginal.resolve({ kind: "complete", value: "released during cleanup" });
      schemaOriginal.resolve({ value: "released during cleanup" });
      stopOriginal.resolve();

      const fallbackStop = stopSubscription;

      stopSubscription = undefined;

      try {
        fallbackStop?.();
      } catch {
        // Continue closing the root after observer cleanup fails.
      }

      await runtime.owner.dispose().catch(() => undefined);
      graph.dispose();
      window.close();
    }
  };

  for (const scenario of [
    { held: "map", failStop: false },
    { held: "schema", failStop: false },
    { held: "stop", failStop: false },
    { held: "schema", failStop: true },
    { held: "context", failStop: true },
  ] as const) {
    await verifyHeldOriginal(scenario.held, scenario.failStop, false);
    await verifyHeldOriginal(scenario.held, scenario.failStop, true);
  }
}, 45_000);

test("closing one raw Query view rejects only its waits and the last root joins the provider", async () => {
  const window = new Window({ url: "https://shared-query.test/" });
  const root = () => {
    const element = window.document.createElement("div");

    window.document.body.append(element);

    return createRuntimeRoot(element as unknown as Element);
  };
  const first = root();
  const second = root();
  const application = createDataApplication();
  const shared = Promise.withResolvers<string>();
  const last = Promise.withResolvers<string>();
  const calls: { input: string; signal: AbortSignal }[] = [];
  const query = registerNativeQueryProfile(
    createQuery({
      name: "shared-query.readiness",
      key: (input: string) => input,
      fetch(input: string, { abortSignal }) {
        calls.push({ input, signal: abortSignal });

        return input === "shared" ? shared.promise : last.promise;
      },
    }),
    {},
  );
  const validation = Promise.withResolvers<StandardSchemaV1.Result<number>>();
  const validationInputs: unknown[] = [];
  const output: StandardSchemaV1<string, number> = {
    "~standard": {
      version: 1,
      vendor: "shared-query",
      validate(value) {
        validationInputs.push(value);
        return validation.promise;
      },
    },
  };
  let summaryFetches = 0;
  const summary = registerNativeQueryProfile(
    createQuery({
      name: "shared-query.summary",
      key: (input: string) => input,
      fetch: async () => {
        summaryFetches++;
        return "Grace";
      },
    }),
    { output },
  );
  const contract = defineContract({ namespace: "shared-query", operations: { query, summary } });
  const graph = createGraph({ contract });
  const imported = withAeolia(graph, contract);
  const nextTurn = () =>
    new Promise<"pending">((resolve) => setImmediate(() => resolve("pending")));
  const failures: unknown[] = [];

  try {
    for (const { owner } of [first, second]) {
      bootstrapDataBindingRoot(owner, { application, security: () => ({ kind: "none" }) });
    }

    const firstApi = bindImported(first.owner, imported) as typeof imported;
    const secondApi = bindImported(second.owner, imported) as typeof imported;

    first.owner.commit();
    second.owner.commit();

    const left = firstApi.query("shared");
    const right = secondApi.query("shared");
    const leftStore = left.source;
    const rightStore = right.source;

    if (!leftStore || !rightStore) throw new Error("Missing shared Query callers");

    expect(leftStore).not.toBe(rightStore);
    expect(leftStore.value).toBe(rightStore.value);
    expect(calls.map(({ input }) => input)).toEqual(["shared"]);

    const closingWaits = [left.ready, left.ready, leftStore.ready];
    const closing = Promise.allSettled(closingWaits);
    const survivor = right.ready;
    const survivingWaits = [survivor, rightStore.ready];
    const pending = Promise.allSettled(survivingWaits);

    const firstSummary = firstApi.summary("summary");
    const secondSummary = secondApi.summary("summary");
    const validationWaits = [firstSummary.ready, firstSummary.ready];
    const validating = Promise.allSettled(validationWaits);
    const remaining = secondSummary.ready;
    const settled = firstSummary.source?.ready;

    if (!settled || !secondSummary.source) throw new Error("Missing shared summary callers");

    await expect(settled).resolves.toBe("Grace");
    expect(firstSummary.source?.value).toBe(secondSummary.source.value);
    expect(summaryFetches).toBe(1);
    expect(await Promise.race([...validationWaits, nextTurn()])).toBe("pending");
    expect(validationInputs).toContain("Grace");
    expect(await Promise.race([remaining, nextTurn()])).toBe("pending");

    expect(await Promise.race([...closingWaits, ...survivingWaits, nextTurn()])).toBe("pending");
    const firstClose = first.owner.dispose(new Error("First view closed"));

    expect(await Promise.race([closing, nextTurn()])).toMatchObject([
      { status: "rejected", reason: { name: "AbortError" } },
      { status: "rejected", reason: { name: "AbortError" } },
      { status: "rejected", reason: { name: "AbortError" } },
    ]);
    expect(await Promise.race([validating, nextTurn()])).toMatchObject([
      { status: "rejected", reason: { name: "AbortError" } },
      { status: "rejected", reason: { name: "AbortError" } },
    ]);
    await expect(settled).resolves.toBe("Grace");
    expect(await Promise.race([remaining, nextTurn()])).toBe("pending");

    validation.resolve({ value: 5 });
    await expect(remaining).resolves.toBe(5);
    expect(summaryFetches).toBe(1);
    expect(await Promise.race([firstClose.then(() => "closed"), nextTurn()])).toBe("closed");
    expect(await Promise.race([...survivingWaits, nextTurn()])).toBe("pending");
    expect(calls[0]?.signal.aborted).toBe(false);

    shared.resolve("original response");
    expect(await pending).toStrictEqual([
      { status: "fulfilled", value: "original response" },
      { status: "fulfilled", value: "original response" },
    ]);

    const held = secondApi.query("held");
    const heldWait = held.ready;
    const finalWait = Promise.allSettled([heldWait]);

    expect(await Promise.race([heldWait, nextTurn()])).toBe("pending");
    expect(calls.map(({ input }) => input)).toEqual(["shared", "held"]);
    const finalClose = second.owner.dispose(new Error("Last view closed"));

    expect(await Promise.race([finalWait, nextTurn()])).toMatchObject([
      { status: "rejected", reason: { name: "AbortError" } },
    ]);
    await expect(survivor).resolves.toBe("original response");
    await expect(remaining).resolves.toBe(5);
    expect(await Promise.race([finalClose.then(() => "closed"), nextTurn()])).toBe("pending");

    last.resolve("provider finished");
    await finalClose;
    expect(calls.map(({ input }) => input)).toEqual(["shared", "held"]);
  } catch (cause) {
    failures.push(cause);
  } finally {
    validation.resolve({ value: 5 });
    shared.resolve("cleanup");
    last.resolve("cleanup");
    const results = await Promise.allSettled(
      [first, second].map(({ owner }) => Promise.resolve().then(() => owner.dispose())),
    );

    for (const result of results) {
      if (result.status === "rejected" && !failures.includes(result.reason))
        failures.push(result.reason);
    }

    for (const cleanup of [() => graph.retire(), () => window.happyDOM.close()]) {
      try {
        await cleanup();
      } catch (cause) {
        failures.push(cause);
      }
    }
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length)
    throw new AggregateError(failures, "Shared Query readiness and cleanup failed");
});

test("a borrowed Graph keeps a sibling query live while root close waits for an unobserved provider", async () => {
  const window = new Window({ url: "https://borrowed-query-close.test/" });
  const firstContainer = window.document.createElement("div");
  const siblingContainer = window.document.createElement("div");

  window.document.body.append(firstContainer, siblingContainer);

  const first = createRuntimeRoot(firstContainer as unknown as Element);
  const sibling = createRuntimeRoot(siblingContainer as unknown as Element);
  const original = Promise.withResolvers<string>();
  const started = Promise.withResolvers<AbortSignal>();
  const calls: string[] = [];
  let closeSettled = false;
  const failures: unknown[] = [];

  const definition = createQuery({
    name: "borrowed-query-close.provider",
    key: (input: string) => "borrowed-query-close/" + input,
    fetch(input: string, { abortSignal }) {
      calls.push(input);

      if (input === "held") {
        started.resolve(abortSignal);

        return original.promise;
      }

      return Promise.resolve("value:" + input);
    },
  });
  const output: StandardSchemaV1<string, string> = {
    "~standard": {
      version: 1,
      vendor: "borrowed-query-close-test",
      validate: (value: unknown) =>
        typeof value === "string" ? { value } : { issues: [{ message: "expected text" }] },
    },
  };
  const query = registerNativeQueryProfile(definition, { output });
  const contract = defineContract({
    namespace: "adapter-borrowed-query-close",
    operations: { query },
  });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(first.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });
    bootstrapDataBindingRoot(sibling.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const imported = withAeolia(graph, contract);
    const firstApi = bindImported(first.owner, imported) as typeof imported;
    const siblingApi = bindImported(sibling.owner, imported) as typeof imported;

    first.owner.commit();
    sibling.owner.commit();

    const caller = new AbortController();
    const held = firstApi.query("held", { abortSignal: caller.signal });

    expect(held.graph).toBe(graph.id);

    const readiness = held.ready.then(
      () => ({ kind: "fulfilled" as const }),
      (reason: unknown) => ({ kind: "rejected" as const, reason }),
    );
    const originalSignal = await started.promise;
    const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

    expect(await Promise.race([readiness, nextTurn()])).toBeUndefined();
    const close = first.owner.dispose(new Error("Close the borrowed Query view"));

    void close.then(
      () => {
        closeSettled = true;
      },
      () => {
        closeSettled = true;
      },
    );

    expect(await Promise.race([readiness, nextTurn()])).toMatchObject({
      kind: "rejected",
      reason: { name: "AbortError" },
    });
    expect(closeSettled).toBe(false);
    expect(originalSignal.aborted).toBe(false);
    const reason = new Error("Cancel the original request after closing its view");

    caller.abort(reason);
    expect(originalSignal.aborted).toBe(true);
    expect(originalSignal.reason).toBe(reason);

    const surviving = siblingApi.query("sibling");

    expect(surviving.graph).toBe(graph.id);
    await expect(surviving.ready).resolves.toBe("value:sibling");
    expect(closeSettled).toBe(false);
    expect(calls).toEqual(["held", "sibling"]);

    original.resolve("original provider finished");

    await close;
    await expect(readiness).resolves.toMatchObject({ kind: "rejected" });
    await expect(siblingApi.query("after-close").ready).resolves.toBe("value:after-close");
    expect(calls).toEqual(["held", "sibling", "after-close"]);
  } catch (cause) {
    failures.push(cause);
  }

  original.resolve("released during cleanup");

  for (const cleanup of [
    () => first.owner.dispose(),
    () => sibling.owner.dispose(),
    () => graph.retire(),
    () => window.happyDOM.close(),
  ]) {
    try {
      await cleanup();
    } catch (cause) {
      if (!failures.includes(cause)) failures.push(cause);
    }
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length) throw new AggregateError(failures, "Borrowed Query retirement failed");
}, 45_000);

test("security replacement publishes a successor while the old generation stays joined", async () => {
  const window = new Window({ url: "https://query-generation-close.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const application = createDataApplication();
  const oldStop = Promise.withResolvers<void>();
  const oldStopStarted = Promise.withResolvers<void>();
  let control!: DataBindingRootControl;
  let startCount = 0;
  let stopCount = 0;
  let ownerRetired = false;

  const query = registerNativeQueryObservation(
    createQuery<string, string, string>({
      name: "query-generation-close",
      key: (input: string) => "query-generation-close/" + input,
      fetch: async (input: string) => input,
    }),
    {
      provider: {},
      representation: {},
      map: (value: string) => ({ kind: "complete", value }) as const,
      start() {
        const current = ++startCount;

        return () => {
          stopCount++;

          if (current === 1) {
            oldStopStarted.resolve();

            return oldStop.promise;
          }
        };
      },
    },
  );
  const contract = defineContract({
    namespace: "query-generation-close",
    operations: { query },
  });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(runtime.owner, {
      application,
      security: () => ({ kind: "none" }),
      attach: (next) => {
        control = next;
      },
    });

    const imported = withAeolia(graph, contract);
    const api = bindImported(runtime.owner, imported) as typeof imported;
    const oldView = api.query("old");
    const oldReady = oldView.ready;

    void oldReady.catch(() => undefined);

    runtime.owner.commit();
    expect(await oldReady).toBe("old");

    const published = control.replaceSecurity(
      control.generation,
      { kind: "partition", partition: createDataSecurityPartition() },
      () => {},
    );

    await published;
    await oldStopStarted.promise;

    expect(control.generation).toBe(2);
    expect(stopCount).toBe(1);

    const nextReady = api.query("new").ready;

    void nextReady.catch(() => undefined);

    expect(await nextReady).toBe("new");
    expect(startCount).toBe(2);

    const close = runtime.owner.dispose();

    void close.then(
      () => {
        ownerRetired = true;
      },
      () => {
        ownerRetired = true;
      },
    );

    await completeIndependentQueryProgress("replacement-old-generation");

    expect(ownerRetired).toBe(false);

    oldStop.resolve();
    await close;

    expect(ownerRetired).toBe(true);
    expect(stopCount).toBe(2);
  } finally {
    oldStop.resolve();
    await runtime.owner.dispose().catch(() => undefined);
    graph.dispose();
    window.close();
  }
}, 45_000);

function createChannelModule() {
  const buildIdentity = "channel-factory-reentrant-close";
  const bridge = createNativeModuleEntryBridge(buildIdentity);
  const construction = bridge.nativeRuntime.consumeEntryCapability(bridge.entryCapability);
  const entry = Object.freeze({ buildIdentity });

  bridge.nativeRuntime.completeEntryConstruction(
    construction,
    entry,
    Object.freeze({
      version: 1 as const,
      entry,
      buildIdentity,
      beginClose() {},
      drain: () => Promise.resolve(),
    }),
  );

  return bridge;
}

test.each(["none", "cancel", "late", "module", "module-late", "module-reporter"] as const)(
  "a reentrant Owner close cancels before start (cleanup: %s)",
  async (cleanup) => {
    const window = new Window({ url: "https://channel-factory-reentrant-close.test/" });
    const tracked =
      cleanup === "module" || cleanup === "module-late" || cleanup === "module-reporter";
    const late = cleanup === "late" || cleanup === "module-late" || cleanup === "module-reporter";
    const reporterFault = new Error("the initiating Owner's error handler failed");
    const faults: unknown[] = [];
    const cleanupFault = new Error("cancel cleanup failed after the Owner closed");
    const runtime = createRuntimeRoot(window.document.body as unknown as Element, {
      onError(cause) {
        faults.push(cause);
        if (cleanup === "module-reporter") throw reporterFault;
      },
    });
    const application = createDataApplication();
    const callReleased = Promise.withResolvers<void>();
    const callCancelled = Promise.withResolvers<void>();
    const allowLateCleanup = Promise.withResolvers<void>();
    const cleanupReported = Promise.withResolvers<void>();
    const incomingDone = Promise.withResolvers<IteratorResult<string>>();
    const terminal = Promise.withResolvers<NativeGrpcSuccess<string>>();
    const cancellationReason = new Error(
      "Owner closed while the native call was being constructed",
    );

    void terminal.promise.catch(() => undefined);
    void cleanupReported.promise.catch(() => undefined);
    let ownerClose: Promise<void> | undefined;
    let ownerCloseSettled = false;
    let createCount = 0;
    let startCount = 0;
    let cancelCount = 0;
    let receivedReason: unknown;

    const success: NativeGrpcSuccess<string> = {
      result: "done",
    };

    if (late) {
      // oxlint-disable-next-line unicorn/no-thenable -- Guard against calling a replacement on the actual transport Promise.
      Object.defineProperty(callReleased.promise, "then", {
        value() {
          throw new Error("A shadowed then cannot witness transport release");
        },
      });
    }

    const channel = createRegisteredChannel<string, string, string, string>({
      name: "channel-factory-reentrant-close",
      key: (opening: string) => "channel-factory-reentrant-close/" + opening,
      createCall: (_opening, { reportCleanupFailure }) => {
        createCount++;

        if (late) {
          void allowLateCleanup.promise
            .then(() => reportCleanupFailure(cleanupFault))
            .then(cleanupReported.resolve, cleanupReported.reject);
        }

        const close = runtime.owner.dispose(cancellationReason);

        ownerClose = close;
        void close.then(
          () => {
            ownerCloseSettled = true;
          },
          () => {
            ownerCloseSettled = true;
          },
        );

        return {
          incoming: {
            [Symbol.asyncIterator]() {
              return {
                next() {
                  return incomingDone.promise;
                },
                async return() {
                  incomingDone.resolve({ done: true, value: undefined });

                  return { done: true as const, value: undefined };
                },
              };
            },
          },
          terminal: terminal.promise,
          released: callReleased.promise,
          start() {
            startCount++;
          },
          write() {
            const completed = Promise.resolve();

            return { completion: completed, released: completed };
          },
          finish() {
            return Promise.resolve();
          },
          cancel(reason?: unknown) {
            cancelCount++;
            receivedReason = reason;
            callCancelled.resolve();
            incomingDone.resolve({ done: true, value: undefined });
            terminal.resolve(success);
            if (cleanup === "cancel") throw cleanupFault;
          },
        };
      },
    });
    const contract = defineContract({
      namespace: "channel-factory-reentrant-close",
      operations: { channel },
    });
    const bridge = tracked ? createChannelModule() : undefined;
    const graph = bridge
      ? bridge.acquireGraphConstruction().create(createGraph, { contract })
      : createGraph({ contract });
    const drain = bridge?.nativeRuntime.drain();
    let drainSettled = false;
    const drained = drain?.then(
      () => {
        drainSettled = true;

        return { ok: true as const };
      },
      (cause: unknown) => {
        drainSettled = true;

        return { ok: false as const, cause };
      },
    );

    try {
      bootstrapDataBindingRoot(runtime.owner, {
        application,
        security: () => ({ kind: "none" }),
      });

      const view = createContractApi(runtime.owner, graph, contract).channel("reentrant");

      const outcome = view.then(
        (value) => ({ kind: "success" as const, value }),
        (cause: unknown) => ({ kind: "failure" as const, cause }),
      );

      runtime.owner.commit();
      await callCancelled.promise;

      if (!ownerClose) throw new Error("The native factory must initiate actual Owner disposal");

      const close = ownerClose;

      expect(createCount).toBe(1);
      expect(cancelCount).toBe(1);
      expect(receivedReason).toBe(cancellationReason);
      expect(startCount).toBe(0);

      await completeIndependentQueryProgress("channel-factory-reentrant-close");

      expect(ownerCloseSettled).toBe(false);
      expect(await terminal.promise).toBe(success);
      expect(faults).toHaveLength(cleanup === "cancel" ? 1 : 0);
      if (cleanup === "cancel") expect(faults[0]).toBe(cleanupFault);

      expect(await outcome).toEqual({ kind: "success", value: success.result });

      expect(graph.active).toBe(true);

      if (bridge) {
        bridge.nativeRuntime.beginClose();
        expect(graph.active).toBe(false);
      }

      if (late) {
        allowLateCleanup.resolve();
        await cleanupReported.promise;

        expect(faults).toHaveLength(1);
        expect(faults[0]).toBe(cleanupFault);
        expect(ownerCloseSettled).toBe(false);
        expect(await outcome).toEqual({ kind: "success", value: success.result });
      }

      let graphRetired = false;
      const retired = graph.retire().then(() => {
        graphRetired = true;
      });

      await completeIndependentQueryProgress("channel-transport-release");
      expect(graphRetired).toBe(false);
      if (bridge) expect(drainSettled).toBe(false);
      expect(ownerCloseSettled).toBe(false);
      callReleased.resolve();
      await Promise.all([close, retired]);

      expect(graphRetired).toBe(true);
      expect(ownerCloseSettled).toBe(true);

      if (bridge) {
        if (!drain) throw new Error("The native module lost its original drain");
        expect(bridge.nativeRuntime.drain()).toBe(drain);
        const result = await drained;

        if (!result) throw new Error("Missing module drain");

        if (cleanup === "module") {
          expect(result.ok).toBe(true);
        } else {
          if (result.ok) throw new Error("Module drain lost the transport cleanup failure");

          if (cleanup === "module-reporter") {
            if (!(result.cause instanceof AggregateError))
              throw new Error("Expected both failures");

            expect(result.cause.errors).toHaveLength(2);
            expect(result.cause.errors[0]).toBe(cleanupFault);
            expect(result.cause.errors[1]).toBe(reporterFault);
          } else {
            expect(result.cause).toBe(cleanupFault);
          }
        }

        expect(await outcome).toEqual({ kind: "success", value: success.result });
      }

      expect(faults).toHaveLength(cleanup === "none" || cleanup === "module" ? 0 : 1);
    } finally {
      allowLateCleanup.resolve();
      callReleased.resolve();
      incomingDone.resolve({ done: true, value: undefined });

      try {
        await ownerClose;
      } catch {
        // Keep the primary assertion if reentrant native cleanup also failed.
      }

      graph.dispose();
      bridge?.nativeRuntime.beginClose();
      await drained;
      window.close();
    }
  },
  45_000,
);

test("a committed Channel Owner can send and finish from its event after pending and body calls are refused", async () => {
  const fixture = createChannelSiblingFixture();

  try {
    const active = fixture.prepareView("active");
    const event = Promise.withResolvers<void>();
    const pending = fixture.prepareView("pending", async (view) => {
      try {
        await view.send("from the committed event");
        await view.finish();
        event.resolve();
      } catch (cause) {
        event.reject(cause);
      }
    });

    void event.promise.catch(() => undefined);
    pending.owner.commitDeferred = true;
    fixture.root.commit();
    await fixture.started;

    expect(active.owner.isCommitted()).toBe(true);
    expect(pending.owner.isCommitted()).toBe(false);
    expect(pending.owner.executingBody).toBe(false);
    pending.button.click();
    expect(pending.clicks).toHaveLength(0);
    expect(() => pending.view.send("before commit")).toThrow();
    expect(() => pending.view.finish()).toThrow();

    const rendering = new Owner(fixture.root.context, fixture.root, "rendering");
    const Body = defineComponent<object>(() => {
      expect(() => active.view.send("from another body")).toThrow();
      expect(() => active.view.finish()).toThrow();

      return null;
    });

    instantiateComponent(rendering, prepareComponent(Body, {}));
    expect(fixture.writes).toStrictEqual([]);
    expect(fixture.finishCount).toBe(0);

    pending.owner.commitDeferred = false;
    fixture.root.commit();

    expect(pending.owner.isCommitted()).toBe(true);
    await pending.view.send("after commit");
    await active.view.send("from the original sibling");
    pending.button.click();
    expect(pending.clicks).toHaveLength(1);
    expect(pending.clicks[0]?.receiver).toBe(pending.button);
    expect(pending.clicks[0]?.target).toBe(pending.button);
    await event.promise;

    expect(fixture.writes).toStrictEqual([
      "after commit",
      "from the original sibling",
      "from the committed event",
    ]);
    expect(fixture.createCount).toBe(1);
    expect(fixture.startCount).toBe(1);
    expect(fixture.finishCount).toBe(1);
  } finally {
    await fixture.retire();
  }
}, 45_000);

test("closing a Channel during projection setup leaves the committed sibling receiving", async () => {
  const fixture = createChannelSiblingFixture();

  try {
    const closing = fixture.prepareView("closing");
    const sibling = fixture.prepareView("sibling");

    fixture.root.commit();
    await fixture.started;

    const delivery = Promise.withResolvers<string>();
    const siblingProjection = sibling.view.project({
      kind: "reduce",
      initial: "",
      step: (_previous, value) => {
        delivery.resolve(value);

        return value;
      },
    });
    const cancellation = new Error("Channel closed during projection setup");
    let revokedReductions = 0;
    let stepReads = 0;
    let failure: unknown;

    try {
      closing.view.project({
        kind: "reduce",
        initial: "",
        get step() {
          stepReads++;
          closing.view.close(cancellation);

          return (_previous: string, value: string) => {
            revokedReductions++;

            return value;
          };
        },
      });
    } catch (cause) {
      failure = cause;
    }

    fixture.receive.resolve("live sibling message");
    await expect(delivery.promise).resolves.toBe("live sibling message");
    expect(fixture.createCount).toBe(1);
    expect(fixture.startCount).toBe(1);
    expect(siblingProjection.value()).toBe("live sibling message");
    expect(stepReads).toBe(1);
    expect(revokedReductions).toBe(0);
    expect(failure).toBe(cancellation);
  } finally {
    await fixture.retire();
  }
}, 45_000);

function createSiblingChannel(name: string) {
  const started = Promise.withResolvers<void>();
  const receive = Promise.withResolvers<string | undefined>();
  const stop = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const terminal = Promise.withResolvers<NativeGrpcSuccess<string>>();
  const writes: string[] = [];
  let finishCount = 0;
  let createCount = 0;
  let startCount = 0;
  let receiving = false;
  let keyCount = 0;
  const channel = createRegisteredChannel<string, string, string, string>({
    name,
    key: (opening) => {
      keyCount++;
      return "channel-sibling/" + opening;
    },
    createCall() {
      createCount++;
      let startedHere = false;

      return {
        incoming: {
          async *[Symbol.asyncIterator]() {
            receiving = true;

            try {
              const value = await receive.promise;

              if (value !== undefined) yield value;

              await stop.promise;
            } finally {
              receiving = false;
              released.resolve();
            }
          },
        },
        terminal: terminal.promise,
        released: released.promise,
        start() {
          startedHere = true;
          startCount++;
          started.resolve();
        },
        write(message) {
          if (!startedHere) throw new Error("Cannot send before starting this call");

          writes.push(message);

          const done = Promise.resolve();

          return { completion: done, released: done };
        },
        finish() {
          if (!startedHere) throw new Error("Cannot finish before starting this call");

          finishCount++;

          return Promise.resolve();
        },
        cancel() {
          terminal.resolve({ result: "closed" });
          receive.resolve(undefined);
          stop.resolve();

          if (!receiving) released.resolve();
        },
      };
    },
  });

  return {
    channel,
    started: started.promise,
    receive,
    writes,
    get keyCount() {
      return keyCount;
    },
    get createCount() {
      return createCount;
    },
    get startCount() {
      return startCount;
    },
    get finishCount() {
      return finishCount;
    },
  };
}

function createChannelSiblingFixture() {
  const window = new Window({ url: "https://channel-sibling.test/" });
  const target = window.document.body as unknown as Element;
  const runtime = createRuntimeRoot(target);
  const source = createSiblingChannel("channel-sibling");
  const { channel } = source;
  const contract = defineContract({
    namespace: "channel-sibling",
    operations: { channel },
  });
  const graph = createGraph({ contract });
  const imported = withAeolia(graph, contract);

  bootstrapDataBindingRoot(runtime.owner, {
    application: createDataApplication(),
    security: () => ({ kind: "none" }),
  });

  const open = (owner: Owner) =>
    (bindImported(owner, imported) as typeof imported).channel("shared");

  return {
    root: runtime.owner,
    started: source.started,
    receive: source.receive,
    writes: source.writes,
    get createCount() {
      return source.createCount;
    },
    get startCount() {
      return source.startCount;
    },
    get finishCount() {
      return source.finishCount;
    },
    prepareView(identity: string, onClick?: (view: ReturnType<typeof open>) => Promise<void>) {
      const owner = new Owner(runtime.owner.context, runtime.owner, identity);
      const clicks: { receiver: HTMLButtonElement; target: EventTarget | null }[] = [];
      const views: { view: ReturnType<typeof open>; button: HTMLButtonElement }[] = [];
      const Body = defineComponent<object>((componentOwner) => {
        const view = open(componentOwner);
        const button = element(componentOwner, "button", {
          "on:click"(this: HTMLButtonElement, event: Event) {
            clicks.push({ receiver: this, target: event.currentTarget });

            return onClick?.(view);
          },
        });

        views.push({ view, button });

        return button;
      });

      instantiateComponent(owner, prepareComponent(Body, {}));

      const [prepared] = views;

      if (!prepared) throw new Error("The component body did not acquire its Channel view");

      target.append(prepared.button);

      return { owner, clicks, ...prepared };
    },
    async retire() {
      try {
        await runtime.owner.dispose();
      } finally {
        try {
          await graph.retire();
        } finally {
          window.close();
        }
      }
    },
  };
}

async function completeIndependentQueryProgress(label: string): Promise<void> {
  const window = new Window({ url: "https://independent-progress.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const query = createQuery<string, string, string>({
    name: "independent-progress-" + label,
    key: (input: string) => "independent-progress/" + label + "/" + input,
    fetch: async (input: string) => "completed " + input,
  });
  const contract = defineContract({
    namespace: "independent-progress-" + label,
    operations: { query },
  });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(runtime.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const imported = withAeolia(graph, contract);
    const api = bindImported(runtime.owner, imported) as typeof imported;

    runtime.owner.commit();

    await expect(api.query("barrier").ready).resolves.toBe("completed barrier");
  } finally {
    await runtime.owner.dispose().catch(() => undefined);
    graph.dispose();
    window.close();
  }
}

test("compiled withAeolia channel owners send through Connect and retire against the peer", async () => {
  await mkdir(generatedChannelFixtureRoot, { recursive: true });

  const testDirectory = await mkdtemp(join(generatedChannelFixtureRoot, "channel-owner-"));
  const apiFile = join(testDirectory, "api.ts");
  const componentFile = join(testDirectory, "app.tsx");
  const generatedFile = join(testDirectory, "app.generated.mjs");
  const runtimeShimFile = join(testDirectory, "runtime-shim.ts");
  const ownerCloseReason = new Error("Generated channel component owner disposed");
  let peer: GrpcChannelPeer | undefined;
  let apiModule: GeneratedChannelApi | undefined;
  let activeMount: MountedApplication | undefined;
  let window: Window | undefined;

  try {
    const serverModule = (await import(pathToFileURL(grpcChannelPeerFixture).href)) as {
      startGrpcChannelServerFixture(): Promise<GrpcChannelPeer>;
    };

    peer = await serverModule.startGrpcChannelServerFixture();

    const apiSource = `import { create } from "@bufbuild/protobuf";
import { createGrpcTransport, nativeGrpcChannel } from "@hesperia/grpc/native";
import { createGraph, defineContract } from "aeolia";
import { withAeolia } from "hesperia/aeolia";
import { ServiceAll } from "../../tests/native/fixtures/grpc/service-all_pb.ts";

function deferred<T>() {
  const result = Promise.withResolvers<T>();
  void result.promise.catch(() => undefined);
  return result;
}

export const observations = {
  success: { started: deferred<void>(), send: deferred<void>(), finish: deferred<void>(), terminal: deferred<unknown>(), overflow: deferred<unknown>() },
  held: { started: deferred<void>(), send: deferred<void>(), finish: deferred<void>(), terminal: deferred<unknown>(), overflow: deferred<unknown>() },
};

const transport = createGrpcTransport({ baseUrl: ${JSON.stringify(peer.baseUrl)} });
const settings = {
  transport,
  key: (opening: string) => opening,
  nativeOptions: (opening: string) => ({ headers: { "x-fixture-case": opening } }),
};
const upload = nativeGrpcChannel(ServiceAll.method.clientStream, settings);
const prioritized = nativeGrpcChannel(ServiceAll.method.clientStream, { ...settings, maxPendingSends: 2 });
const contract = defineContract({ namespace: "generated-channel-owner", operations: { upload } });
const priorityContract = defineContract({ namespace: "generated-priority-owner", operations: { prioritized } });
export const graph = createGraph({ contract });
export const priorityGraph = createGraph({ contract: priorityContract });
export const api = withAeolia(graph, contract);
export const priorityApi = withAeolia(priorityGraph, priorityContract);

export function messageFor(value: string) {
  return create(ServiceAll.method.clientStream.input, { value });
}

export function observeOverflow(send: () => PromiseLike<void>, result: PromiseWithResolvers<unknown>) {
  try {
    void send().then(
      () => result.reject(new Error("The sender handed off an excess message")),
      (cause) => result.reject(cause),
    );
  } catch (cause) {
    result.resolve(cause);
  }
}
`;
    const componentSource = `import { client } from "hesperia";
import { api, priorityApi, messageFor, observations, observeOverflow } from "./api.ts";

export function Success() {
  const channel = api.upload("success");

  client.effect(() => {
    observations.success.started.resolve();
    try {
      void channel.send(messageFor("generated-success")).then(
        () => observations.success.send.resolve(),
        (cause: unknown) => observations.success.send.reject(cause),
      );
      observeOverflow(() => channel.send(messageFor("project overflow")), observations.success.overflow);
      void channel.finish().then(
        () => observations.success.finish.resolve(),
        (cause: unknown) => observations.success.finish.reject(cause),
      );
      void channel.then(
        (value: unknown) => observations.success.terminal.resolve(value),
        (cause: unknown) => observations.success.terminal.reject(cause),
      );
    } catch (cause) {
      observations.success.send.reject(cause);
      observations.success.finish.reject(cause);
      observations.success.terminal.reject(cause);
    }
  });

  return <output>success</output>;
}

export function Held() {
  const channel = priorityApi.prioritized("held");

  client.effect(() => {
    observations.held.started.resolve();
    try {
      void Promise.all([
        channel.send(messageFor("generated-held")),
        channel.send(messageFor("B")),
      ]).then(
        () => observations.held.send.resolve(),
        (cause: unknown) => observations.held.send.reject(cause),
      );
      observeOverflow(() => channel.send(messageFor("declaration overflow")), observations.held.overflow);
      void channel.finish().then(
        () => observations.held.finish.resolve(),
        (cause: unknown) => observations.held.finish.reject(cause),
      );
      void channel.then(
        (value: unknown) => observations.held.terminal.resolve(value),
        (cause: unknown) => observations.held.terminal.reject(cause),
      );
    } catch (cause) {
      observations.held.send.reject(cause);
      observations.held.finish.reject(cause);
      observations.held.terminal.reject(cause);
    }
  });

  return <output>held</output>;
}
`;

    await writeFile(apiFile, apiSource);
    await writeFile(componentFile, componentSource);
    await writeFile(
      runtimeShimFile,
      'export * from "hesperia/runtime";\nexport { registerDeparture } from "hesperia/routing";\n',
    );

    await writeFile(
      join(testDirectory, "hesperia.config.json"),
      JSON.stringify({ channels: { maxPendingSends: 1 } }),
    );

    const configuration = await readConfiguration(testDirectory);
    const compiled = await compile(componentSource, {
      filename: componentFile,
      runtimeModule: pathToFileURL(runtimeShimFile).href,
      channelDefaults: configuration.channelDefaults,
    });

    expect(compiled.diagnostics).toStrictEqual([]);

    const generated = (await importGeneratedModule(generatedFile, compiled.code)) as {
      Success: (props: object) => unknown;
      Held: (props: object) => unknown;
    };

    apiModule = (await import(pathToFileURL(apiFile).href)) as GeneratedChannelApi;
    window = new Window();

    const mountOptions = {
      dataBinding: {
        application: createPublicDataApplication(),
        security: () => ({ kind: "none" as const }),
      },
    };
    const successMount = mount(
      window.document.body as unknown as Element,
      generated.Success as never,
      {},
      mountOptions,
    );

    activeMount = successMount;

    await successMount.settled();
    await apiModule.observations.success.started.promise;
    await Promise.all([
      apiModule.observations.success.send.promise,
      apiModule.observations.success.finish.promise,
    ]);

    const capacityError = "Channel send capacity is exhausted; waitForCapacity is advisory";
    const projectRefusal = await apiModule.observations.success.overflow.promise;

    expect(projectRefusal).toBeInstanceOf(TypeError);
    expect(projectRefusal).toMatchObject({ message: capacityError });

    const successRequest = await peer.waitForEvent("request-ended", "success", 8_000);

    expect(successRequest.requestFrames).toStrictEqual([
      "00000000130a1167656e6572617465642d73756363657373",
    ]);

    peer.releaseTerminal("success");

    const successResult = (await apiModule.observations.success.terminal.promise) as {
      readonly value?: unknown;
    };

    expect(successResult.value).toBe(7);
    await successMount.dispose();
    activeMount = undefined;

    await apiModule.graph.retire();
    expect(apiModule.graph.active).toBe(false);
    expect(apiModule.priorityGraph.active).toBe(true);

    const heldMount = mount(
      window.document.body as unknown as Element,
      generated.Held as never,
      {},
      mountOptions,
    );

    activeMount = heldMount;

    await heldMount.settled();
    await apiModule.observations.held.started.promise;
    await Promise.all([
      apiModule.observations.held.send.promise,
      apiModule.observations.held.finish.promise,
    ]);

    const declarationRefusal = await apiModule.observations.held.overflow.promise;

    expect(declarationRefusal).toBeInstanceOf(TypeError);
    expect(declarationRefusal).toMatchObject({ message: capacityError });

    const heldRequest = await peer.waitForEvent("request-ended", "held", 8_000);

    expect(heldRequest.requestFrames).toStrictEqual([
      "00000000100a0e67656e6572617465642d68656c64",
      "00000000030a0142",
    ]);

    const heldTerminal = apiModule.observations.held.terminal.promise.then(
      (value) => ({ kind: "fulfilled" as const, value }),
      (cause: unknown) => ({ kind: "rejected" as const, cause }),
    );
    const heldRequestClosed = peer.waitForEvent("request-closed", "held", 8_000);

    await heldMount.dispose(ownerCloseReason);
    activeMount = undefined;

    const [heldOutcome, closedEvent] = await Promise.all([heldTerminal, heldRequestClosed]);

    expect(heldOutcome.kind).toBe("rejected");

    if (heldOutcome.kind !== "rejected") {
      throw new Error("Disposing the generated component owner must cancel its native channel");
    }

    expect(heldOutcome.cause).toBe(ownerCloseReason);
    await apiModule.priorityGraph.retire();
    expect(apiModule.priorityGraph.active).toBe(false);
    expect(closedEvent.name).toBe("request-closed");
    expect(typeof closedEvent.closeCode).toBe("number");
    expect(peer.observations.calls.map((call) => call.label)).toStrictEqual(["success", "held"]);
  } finally {
    await activeMount?.dispose(ownerCloseReason).catch(() => undefined);
    apiModule?.graph.dispose();
    apiModule?.priorityGraph.dispose();

    if (peer) await peer.close();
    if (window) await window.happyDOM.close();

    await rm(testDirectory, { recursive: true, force: true });
  }
}, 45_000);

async function importGeneratedModule(filename: string, code: string): Promise<object> {
  await writeFile(filename, code);

  return await import(pathToFileURL(filename).href);
}
