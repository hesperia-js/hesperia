import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Code, ConnectError } from "@connectrpc/connect";
import { Window } from "happy-dom";
import { createDataApplication as createPublicDataApplication } from "hesperia";
import { mount, type MountedApplication } from "hesperia/runtime";
import { createGraph, createQuery, defineContract, subscribe } from "aeolia";
import { bindChannel, withAeolia } from "../../packages/hesperia/src/aeolia/index.ts";
import { bindImported } from "../../packages/hesperia/src/data/api.ts";
import {
  createContractApi,
  recordActualChannelCall,
  resolveOwnerBoundChannelApiMember,
} from "../../packages/hesperia/src/data/contract.ts";
import {
  bootstrapDataBindingRoot,
  createDataApplication,
} from "../../packages/hesperia/src/data/environment.ts";
import {
  createRegisteredChannel,
  type NativeGrpcSuccess,
} from "../../packages/hesperia/src/data/channel-registry.ts";
import {
  defineComponent,
  instantiateComponent,
  prepareComponent,
} from "../../packages/hesperia/src/runtime/components.ts";
import { createRuntimeRoot } from "../../packages/hesperia/src/runtime/dom.ts";
import { Owner } from "../../packages/hesperia/src/runtime/owner.ts";
import { compile } from "../../packages/compiler/src/index.ts";
import { readConfiguration } from "../../packages/tooling/src/configuration.ts";

const generatedChannelFixtureRoot = resolve(import.meta.dir, "../../.hesperia");
const grpcChannelPeerFixture = resolve(import.meta.dir, "fixtures/grpc-channel-server.fixture.mjs");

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

test("standalone and owner-bound channel members share one context but retain final close", async () => {
  const window = new Window({ url: "https://channel-context-pool.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const application = createDataApplication();
  const standaloneLifetime = new AbortController();
  const callReleased = Promise.withResolvers<void>();
  const callStarted = Promise.withResolvers<void>();
  let finishIncoming: (() => void) | undefined;
  let incomingEnded = false;
  let startCount = 0;
  let createCount = 0;
  let cancelCount = 0;
  let ownerRetired = false;

  const success: NativeGrpcSuccess<string> = {
    result: "done",
  };
  let keyCount = 0;
  const channel = createRegisteredChannel<string, string, string, string>({
    name: "channel-context-pool",
    key: (opening: string) => {
      keyCount++;
      return "channel-context-pool/" + opening;
    },
    createCall: () => {
      createCount++;

      const terminal = Promise.withResolvers<NativeGrpcSuccess<string>>();

      void terminal.promise.catch(() => undefined);

      const endIncoming = (): void => {
        incomingEnded = true;
        finishIncoming?.();
      };

      return {
        incoming: {
          [Symbol.asyncIterator]() {
            return {
              next() {
                return new Promise<IteratorResult<string>>((resolve) => {
                  if (incomingEnded) {
                    resolve({ done: true, value: undefined });

                    return;
                  }

                  finishIncoming = () => resolve({ done: true, value: undefined });
                });
              },
              async return() {
                endIncoming();

                return { done: true as const, value: undefined };
              },
            };
          },
        },
        terminal: terminal.promise,
        released: callReleased.promise,
        start() {
          startCount++;
          callStarted.resolve();
        },
        write() {
          const completed = Promise.resolve();

          return { completion: completed, released: completed };
        },
        finish() {
          return Promise.resolve();
        },
        cancel(_reason?: unknown) {
          cancelCount++;
          endIncoming();
          terminal.resolve(success);
        },
      };
    },
  });
  const contract = defineContract({
    namespace: "channel-context-pool",
    operations: { channel },
  });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(runtime.owner, {
      application,
      security: () => ({ kind: "none" }),
    });

    const otherChannel = createRegisteredChannel<string, string, string, string>({
      name: "other-channel",
      key: () => {
        keyCount++;
        return "channel-context-pool/shared";
      },
      createCall: () => {
        throw new Error("The foreign Channel must not reach its transport");
      },
    });
    const otherContract = defineContract({
      namespace: "other-channel",
      operations: { channel: otherChannel },
    });
    const standaloneContext = {
      application,
      security: { kind: "none" as const },
      lifetime: standaloneLifetime.signal,
    };

    expect(() =>
      bindChannel(graph, otherContract, otherChannel, "shared", standaloneContext),
    ).toThrow(TypeError);
    expect(keyCount).toBe(0);
    const raw = graph.at("channel-context-pool/shared");

    raw.set("local");
    const ownerView = createContractApi(runtime.owner, graph, contract).channel("shared");

    expect(createCount).toBe(0);
    const standalone = bindChannel(graph, contract, channel, "shared", standaloneContext);

    expect(keyCount).toBe(2);
    expect(createCount).toBe(1);
    expect(startCount).toBe(1);
    expect(standalone.available.get()).toBe(false);
    expect(raw.value.get()).toBe("local");

    void ownerView.then(undefined, () => undefined);
    void standalone.then(undefined, () => undefined);

    runtime.owner.commit();
    await callStarted.promise;

    expect(keyCount).toBe(2);
    expect(createCount).toBe(1);
    expect(startCount).toBe(1);

    standalone.close();
    standaloneLifetime.abort();

    expect(cancelCount).toBe(0);

    const close = runtime.owner.dispose();

    void close.then(
      () => {
        ownerRetired = true;
      },
      () => {
        ownerRetired = true;
      },
    );

    await completeIndependentQueryProgress("channel-final-context");

    expect(cancelCount).toBe(1);
    expect(ownerRetired).toBe(false);

    callReleased.resolve();
    finishIncoming?.();
    await close;

    expect(ownerRetired).toBe(true);
    expect(graph.active).toBe(true);
    expect(raw.value.get()).toBe("local");
  } finally {
    standaloneLifetime.abort();
    callReleased.resolve();
    finishIncoming?.();
    await runtime.owner.dispose().catch(() => undefined);
    graph.dispose();
    window.close();
  }
}, 45_000);

test.each(["none", "cancel", "late"] as const)(
  "a reentrant Owner close cancels before start (cleanup: %s)",
  async (cleanup) => {
    const window = new Window({ url: "https://channel-factory-reentrant-close.test/" });
    const faults: unknown[] = [];
    const cleanupFault = new Error("cancel cleanup failed after the Owner closed");
    const runtime = createRuntimeRoot(window.document.body as unknown as Element, {
      onError: (cause) => faults.push(cause),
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
    let ownerClose: Promise<void> | undefined;
    let ownerCloseSettled = false;
    let createCount = 0;
    let startCount = 0;
    let cancelCount = 0;
    let receivedReason: unknown;

    const success: NativeGrpcSuccess<string> = {
      result: "done",
    };

    if (cleanup === "late") {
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

        if (cleanup === "late") {
          void allowLateCleanup.promise.then(() => {
            reportCleanupFailure(cleanupFault);
            cleanupReported.resolve();
          });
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
    const graph = createGraph({ contract });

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

      if (cleanup === "late") {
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
      expect(ownerCloseSettled).toBe(false);
      callReleased.resolve();
      await Promise.all([close, retired]);

      expect(graphRetired).toBe(true);
      expect(ownerCloseSettled).toBe(true);
      expect(faults).toHaveLength(cleanup === "none" ? 0 : 1);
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
      window.close();
    }
  },
  45_000,
);

test("a Channel owner joins the original iterator return after reentrant receive cancellation", async () => {
  const window = new Window({ url: "https://channel-reentrant-receive.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const cancellation = new Error("Owner closed during receive iterator acquisition");
  const acquired = Promise.withResolvers<void>();
  const callReleased = Promise.withResolvers<void>();
  const returnResult = Promise.withResolvers<IteratorResult<string>>();
  const siblingStarted = Promise.withResolvers<void>();
  const siblingResult = Promise.withResolvers<string>();
  const terminal = Promise.withResolvers<NativeGrpcSuccess<string>>();
  const success: NativeGrpcSuccess<string> = { result: "done" };
  const cancellations: unknown[] = [];
  let close: Promise<void> | undefined;
  let ownerRetired = false;
  let pullCount = 0;
  let returnReads = 0;
  let returnCalls = 0;
  let returnedWithOriginalReceiver = false;

  const iterator: AsyncIterator<string> = {
    async next() {
      pullCount++;

      return { done: true, value: undefined };
    },

    get return() {
      returnReads++;

      return function (this: unknown) {
        returnCalls++;
        returnedWithOriginalReceiver = this === iterator;

        return returnResult.promise;
      };
    },
  };
  const channel = createRegisteredChannel<string, string, string, string>({
    name: "channel-reentrant-receive",
    key: (opening: string) => "channel-reentrant-receive/" + opening,
    createCall: () => ({
      incoming: {
        [Symbol.asyncIterator]() {
          close = runtime.owner.dispose(cancellation);

          const markRetired = (): void => {
            ownerRetired = true;
          };

          void close.then(markRetired, markRetired);

          acquired.resolve();

          return iterator;
        },
      },
      terminal: terminal.promise,
      released: callReleased.promise,
      start() {},
      write() {
        const completed = Promise.resolve();

        return { completion: completed, released: completed };
      },
      finish() {
        return Promise.resolve();
      },
      cancel(reason?: unknown) {
        cancellations.push(reason);
        terminal.resolve(success);
        callReleased.resolve();
      },
    }),
  });
  const query = createQuery<string, string, string>({
    name: "channel-reentrant-receive-sibling",
    key: (input: string) => "channel-reentrant-receive-sibling/" + input,
    async fetch(input: string) {
      if (input === "live") {
        siblingStarted.resolve();

        return siblingResult.promise;
      }

      return "value:" + input;
    },
  });
  const contract = defineContract({
    namespace: "channel-reentrant-receive",
    operations: { channel, query },
  });
  const graph = createGraph({ contract });

  try {
    bootstrapDataBindingRoot(runtime.owner, {
      application: createDataApplication(),
      security: () => ({ kind: "none" }),
    });

    const sibling = graph.api.query("live");

    await siblingStarted.promise;

    const view = createContractApi(runtime.owner, graph, contract).channel("receive");
    const result = view.then(
      (value) => ({ kind: "success" as const, value }),
      (cause: unknown) => ({ kind: "failure" as const, cause }),
    );

    runtime.owner.commit();

    await acquired.promise;

    expect(pullCount).toBe(0);
    expect(cancellations).toHaveLength(1);
    expect(cancellations[0]).toBe(cancellation);

    if (!close) throw new Error("The receive iterator factory did not initiate Owner disposal");

    await callReleased.promise;

    expect(await result).toEqual({ kind: "success", value: success.result });

    siblingResult.resolve("value:live");

    expect(sibling.graph).toBe(graph.id);
    await expect(sibling.ready).resolves.toBe("value:live");

    expect(returnReads).toBe(1);
    expect(returnCalls).toBe(1);
    expect(returnedWithOriginalReceiver).toBe(true);
    expect(ownerRetired).toBe(false);

    returnResult.resolve({ done: true, value: undefined });

    await close;

    expect(ownerRetired).toBe(true);
    expect(pullCount).toBe(0);
    expect(returnReads).toBe(1);
    expect(returnCalls).toBe(1);
    expect(cancellations).toHaveLength(1);
    await expect(graph.api.query("after-close").ready).resolves.toBe("value:after-close");
  } finally {
    siblingResult.resolve("value:live");
    returnResult.resolve({ done: true, value: undefined });
    terminal.resolve(success);
    callReleased.resolve();

    try {
      await runtime.owner.dispose().catch(() => undefined);
    } finally {
      graph.dispose();
      window.close();
    }
  }
}, 45_000);

test("one adopted terminal request survives suspension and deferred commit", async () => {
  for (const pause of ["suspended", "deferred"] as const) {
    const attempts: string[] = [];
    const fixture = createChannelSiblingFixture((opening) => {
      attempts.push(opening);
    });

    try {
      const { owner, view } = fixture.prepareView(pause, "shared");

      fixture.root.commit();

      if (pause === "suspended") owner.suspend();
      else fixture.root.commitDeferred = true;

      const observed = view.then((value) => value);

      await fixture.root.context.scheduler.settled();
      expect(attempts).toEqual([]);
      expect(fixture.startCount).toBe(0);
      expect(fixture.keyCount).toBe(0);

      if (pause === "suspended") owner.resume();
      else {
        fixture.root.commitDeferred = false;
        fixture.root.commit();
        fixture.root.context.scheduler.requestEffects();
      }

      await fixture.root.context.scheduler.settled();
      expect(attempts).toEqual(["shared"]);
      expect(fixture.startCount).toBe(1);
      expect(fixture.writes).toEqual([]);
      expect(fixture.finishCount).toBe(0);
      view.close();
      await fixture.root.dispose();
      expect(await observed).toBe("closed");
    } finally {
      await fixture.retire();
    }
  }
}, 45_000);

test("capacity and rejected first sends leave a resumed Channel prepared for finish", async () => {
  const attempts: string[] = [];
  const fixture = createChannelSiblingFixture((opening) => {
    attempts.push(opening);
  });

  try {
    const { view } = fixture.prepareView("first-finish", "shared");

    fixture.root.commit();
    await view.waitForCapacity();

    const refused = new Error("Cancelled before the first Channel send");
    const signal = AbortSignal.abort(refused);

    await expect(view.waitForCapacity({ signal })).rejects.toBe(refused);
    expect(() => view.send("invalid", { timeoutMs: 0 })).toThrow();
    expect(() => view.send("cancelled", { signal })).toThrow(refused);
    expect(attempts).toEqual([]);
    expect(fixture.startCount).toBe(0);
    expect(fixture.writes).toEqual([]);
    expect(fixture.finishCount).toBe(0);
    await view.finish();
    expect(attempts).toEqual(["shared"]);
    expect(fixture.startCount).toBe(1);
    expect(fixture.finishCount).toBe(1);
    expect(fixture.keyCount).toBe(0);
    expect(() => view.send("after finish")).toThrow();
    await expect(view.waitForCapacity()).rejects.toThrow();
    view.close();
  } finally {
    await fixture.retire();
  }
}, 45_000);

test("a closed member can await the shared terminal without starting the call", async () => {
  const fixture = createChannelSiblingFixture();

  try {
    const first = fixture.prepareView("first", "shared");
    const second = fixture.prepareView("second", "shared");

    fixture.root.commit();
    first.owner.suspend();

    const pending = first.view.then((value) => value);

    first.view.close();
    first.owner.resume();
    await fixture.root.context.scheduler.settled();
    expect(fixture.startCount).toBe(0);

    const late = first.view.then((value) => value);

    await second.view.send("surviving payload");
    await second.view.finish();
    expect(fixture.startCount).toBe(1);
    expect(fixture.writes).toEqual(["surviving payload"]);
    second.view.close();
    await fixture.root.dispose();
    expect(await pending).toBe("closed");
    expect(await late).toBe("closed");
  } finally {
    await fixture.retire();
  }
}, 45_000);

test("a refused opening leaves independent queued Channel demand eligible", async () => {
  const failure = new Error("Rejected the first transport attachment");
  const attempts: string[] = [];
  const fixture = createChannelSiblingFixture((opening) => {
    attempts.push(opening);
    if (opening === "reject") throw failure;
  });

  try {
    const first = fixture.prepareView("first", "reject");
    const second = fixture.prepareView("second", "accept");
    const refused = first.view.then(
      () => {
        throw new Error("A rejected opening returned a result");
      },
      (cause: unknown) => cause,
    );
    const accepted = second.view.then((result) => result);

    expect(attempts).toEqual([]);
    fixture.root.commit();
    fixture.root.context.scheduler.requestEffects();
    await fixture.root.context.scheduler.settled();
    expect(attempts).toEqual(["reject", "accept"]);
    expect(fixture.startCount).toBe(1);
    expect(await refused).toBe(failure);
    second.view.close();
    await fixture.root.dispose();
    expect(await accepted).toBe("closed");
  } finally {
    await fixture.retire();
  }
}, 45_000);

test("retiring dormant demand cannot wake a replacement at the same key", async () => {
  const attempts: string[] = [];
  const fixture = createChannelSiblingFixture((opening) => {
    attempts.push(opening);
  });

  try {
    const retired = fixture.prepareView("released", "shared");

    fixture.root.commit();
    retired.owner.suspend();

    const stopped = retired.view.then(
      () => {
        throw new Error("A dormant operation fulfilled after cancellation");
      },
      (reason: unknown) => reason,
    );
    const reason = new Error("Retiring a suspended Page receiver");

    retired.view.close(reason);
    expect(await stopped).toBe(reason);

    const replacement = fixture.prepareView("replacement", "shared");

    fixture.root.commit();
    retired.owner.resume();
    await fixture.root.context.scheduler.settled();
    expect(attempts).toEqual([]);
    expect(fixture.startCount).toBe(0);
    expect(fixture.writes).toEqual([]);
    expect(() => retired.view.send("stale")).toThrow(reason);
    await replacement.view.send("replacement");
    expect(attempts).toEqual(["shared"]);
    expect(fixture.startCount).toBe(1);
    expect(fixture.writes).toEqual(["replacement"]);
    replacement.view.close();
  } finally {
    await fixture.retire();
  }
}, 45_000);

test("a suspended Channel view misses deliveries while its sibling remains live", async () => {
  const fixture = createChannelSiblingFixture(undefined, true);

  try {
    const parked = fixture.prepareView("parked", "shared");
    const sibling = fixture.prepareView("sibling", "shared");

    fixture.root.commit();
    await parked.view.send("before suspension");
    await fixture.started;
    expect(fixture.writes).toEqual(["before suspension"]);
    expect(parked.bodyRuns).toBe(1);
    expect(sibling.bodyRuns).toBe(1);

    let parkedReductions = 0;
    let siblingReductions = 0;
    const parkedProjection = parked.view.project({
      kind: "reduce",
      initial: [] as string[],
      step(previous, value) {
        parkedReductions++;
        return [...previous, value];
      },
    });
    const siblingProjection = sibling.view.project({
      kind: "reduce",
      initial: [] as string[],
      step(previous, value) {
        siblingReductions++;
        return [...previous, value];
      },
    });
    let terminalSettled = false;
    const terminal = sibling.view.then(
      (value) => {
        terminalSettled = true;

        return { kind: "fulfilled", value };
      },
      (cause: unknown) => {
        terminalSettled = true;

        return { kind: "rejected", cause };
      },
    );

    fixture.receive.resolve("first");
    await fixture.delivered[0].promise;
    expect(parkedProjection.value()).toEqual(["first"]);
    expect(siblingProjection.value()).toEqual(["first"]);

    parked.owner.suspend();
    await sibling.view.send("during suspension");
    expect(() => parked.view.send("blocked")).toThrow(
      "The channel owner is not eligible to dispatch",
    );
    expect(() => parked.view.finish()).toThrow("The channel owner is not eligible to dispatch");
    expect(fixture.writes).toEqual(["before suspension", "during suspension"]);
    expect(fixture.finishCount).toBe(0);

    fixture.receiveMore[0].resolve("middle");
    await fixture.delivered[1].promise;
    expect(parkedProjection.value()).toEqual(["first"]);
    expect(siblingProjection.value()).toEqual(["first", "middle"]);
    expect(terminalSettled).toBe(false);

    parked.owner.resume();
    fixture.receiveMore[1].resolve("last");
    await fixture.delivered[2].promise;
    expect(parkedProjection.value()).toEqual(["first", "last"]);
    expect(siblingProjection.value()).toEqual(["first", "middle", "last"]);
    expect(parkedReductions).toBe(2);
    expect(siblingReductions).toBe(3);
    expect(parked.bodyRuns).toBe(1);
    expect(sibling.bodyRuns).toBe(1);
    expect(fixture.startCount).toBe(1);
    await parked.view.send("after resumption");
    parked.view.close();
    await sibling.view.send("after sibling close");
    expect(fixture.writes).toEqual([
      "before suspension",
      "during suspension",
      "after resumption",
      "after sibling close",
    ]);
    await sibling.view.finish();
    expect(fixture.finishCount).toBe(1);
    expect(() => sibling.view.send("after finish")).toThrow();
    await expect(sibling.view.waitForCapacity()).rejects.toThrow();
    expect(fixture.writes).toHaveLength(4);
    expect(terminalSettled).toBe(false);
    sibling.view.close();
    await fixture.root.dispose();
    expect(await terminal).toEqual({ kind: "fulfilled", value: "closed" });
  } finally {
    await fixture.retire();
  }
}, 45_000);

test("a caller can abort or close during the first send option capture", async () => {
  const attempts: string[] = [];
  const fixture = createChannelSiblingFixture((opening) => {
    attempts.push(opening);
  });

  try {
    const first = fixture.prepareView("revoked", "shared");
    const remaining = fixture.prepareView("remaining", "shared");

    fixture.root.commit();

    const detached = new Error("Membership lost during option capture");
    const cancelled = new Error("Cancelled during option capture");
    const controller = new AbortController();
    const revoked = new Proxy(
      {},
      {
        ownKeys() {
          first.view.close(detached);
          return [];
        },
      },
    );
    const aborted = new Proxy(
      { signal: controller.signal },
      {
        getOwnPropertyDescriptor(target, key) {
          controller.abort(cancelled);

          return Reflect.getOwnPropertyDescriptor(target, key);
        },
      },
    );

    expect(() => first.view.send("stale", revoked)).toThrow(detached);
    expect(() => remaining.view.send("cancelled", aborted)).toThrow(cancelled);
    expect(attempts).toEqual([]);
    expect(fixture.startCount).toBe(0);
    expect(fixture.writes).toEqual([]);
    await remaining.view.send("accepted");
    expect(attempts).toEqual(["shared"]);
    expect(fixture.startCount).toBe(1);
    expect(fixture.writes).toEqual(["accepted"]);
    remaining.view.close();
  } finally {
    await fixture.retire();
  }
}, 45_000);

test("an abort inside attachment leaves the sibling able to use the fixed call", async () => {
  const controller = new AbortController();
  const reason = new Error("Aborted during the first native opening");
  const attempts: string[] = [];
  const fixture = createChannelSiblingFixture((opening) => {
    attempts.push(opening);
    controller.abort(reason);
  });

  try {
    const first = fixture.prepareView("first", "shared");
    const sibling = fixture.prepareView("sibling", "shared");

    fixture.root.commit();
    expect(() => first.view.send("lost", { signal: controller.signal })).toThrow(reason);
    expect(attempts).toEqual(["shared"]);
    expect(fixture.startCount).toBe(1);
    expect(fixture.writes).toEqual([]);
    await sibling.view.send("preserved");
    expect(fixture.writes).toEqual(["preserved"]);
    expect(attempts).toEqual(["shared"]);
    await sibling.view.finish();
    expect(fixture.finishCount).toBe(1);
    expect(() => first.view.send("after shared finish")).toThrow();
    await expect(first.view.waitForCapacity()).rejects.toThrow();
    first.view.close();
    sibling.view.close();
  } finally {
    await fixture.retire();
  }
}, 45_000);

test("a Channel handle can send and finish only from a committed Owner outside component bodies", async () => {
  const fixture = createChannelSiblingFixture();

  try {
    const active = fixture.prepareView("active");
    const pending = fixture.prepareView("pending");

    pending.owner.commitDeferred = true;
    fixture.root.commit();
    await fixture.started;

    expect(active.owner.isCommitted()).toBe(true);
    expect(pending.owner.isCommitted()).toBe(false);
    expect(pending.owner.executingBody).toBe(false);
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

    await pending.view.send("after commit");
    await active.view.send("from the original sibling");
    await pending.view.finish();

    expect(fixture.writes).toStrictEqual(["after commit", "from the original sibling"]);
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
    expect(fixture.startCount).toBe(1);
    expect(siblingProjection.value()).toBe("live sibling message");
    expect(stepReads).toBe(1);
    expect(revokedReductions).toBe(0);
    expect(failure).toBe(cancellation);
  } finally {
    await fixture.retire();
  }
}, 45_000);

test("the next Channel at the same key waits for the previous write to release capacity", async () => {
  const terminal = Promise.withResolvers<NativeGrpcSuccess<string>>();
  const writeReleased = Promise.withResolvers<void>();
  const callReleased = Promise.withResolvers<void>();
  const started: string[] = [];
  const writes: string[][] = [];
  const channel = createRegisteredChannel<string, string, string, string>({
    name: "reopen",
    key: () => "room/7",
    maxPendingSends: 1,
    createCall(opening) {
      const first = opening === "first";
      const outcome = first ? terminal : Promise.withResolvers<NativeGrpcSuccess<string>>();
      const messages: string[] = [];

      writes.push(messages);

      return {
        incoming: {
          [Symbol.asyncIterator]() {
            return {
              async next() {
                await outcome.promise;

                return { done: true as const, value: undefined };
              },
            };
          },
        },
        terminal: outcome.promise,
        released: first ? callReleased.promise : outcome.promise.then(() => undefined),
        start() {
          started.push(opening);
        },
        write(message) {
          messages.push(message);

          return {
            completion: Promise.resolve(),
            released: first ? writeReleased.promise : Promise.resolve(),
          };
        },
        finish() {
          outcome.resolve({ result: opening });

          return Promise.resolve();
        },
        cancel() {
          outcome.resolve({ result: "cancelled" });
        },
      };
    },
  });
  const contract = defineContract({ namespace: "channel-reopen", operations: { channel } });
  const graph = createGraph({ contract });
  const lifetime = new AbortController();
  const context = {
    application: createDataApplication(),
    security: { kind: "none" as const },
    lifetime: lifetime.signal,
  };

  try {
    const first = bindChannel(graph, contract, channel, "first", context);

    await first.send("accepted");
    await first.finish();
    expect(await first).toBe("first");
    const next = bindChannel(graph, contract, channel, "next", context);

    expect(next.key).toBe(first.key);
    expect(started).toStrictEqual(["first", "next"]);
    expect(() => next.send("overflow")).toThrow("Channel send capacity is exhausted");
    expect(writes).toStrictEqual([["accepted"], []]);
    const cancelledWaiter = new AbortController();
    const waiterReason = new Error("The caller stopped waiting for the previous write");
    const cancelledOutcomes: unknown[] = [];
    const releaseObservations: boolean[] = [];
    let previousWriteReleased = false;
    const capacity = next.waitForCapacity().then(() => {
      releaseObservations.push(previousWriteReleased);
    });

    void capacity.catch(() => undefined);
    void next.waitForCapacity({ signal: cancelledWaiter.signal }).then(
      () => cancelledOutcomes.push("fulfilled"),
      (cause: unknown) => cancelledOutcomes.push(cause),
    );
    cancelledWaiter.abort(waiterReason);

    await completeIndependentQueryProgress("channel-capacity-waiter-cancellation");

    expect(cancelledOutcomes).toHaveLength(1);
    expect(cancelledOutcomes[0]).toBe(waiterReason);
    expect(releaseObservations).toStrictEqual([]);
    expect(() => next.send("still occupied")).toThrow("Channel send capacity is exhausted");
    expect(writes).toStrictEqual([["accepted"], []]);

    writeReleased.resolve();
    previousWriteReleased = true;
    await capacity;

    expect(releaseObservations).toStrictEqual([true]);
    await next.send("admitted");
    expect(writes).toStrictEqual([["accepted"], ["admitted"]]);
    callReleased.resolve();
    await next.finish();
    expect(await next).toBe("next");
  } finally {
    writeReleased.resolve();
    callReleased.resolve();
    terminal.resolve({ result: "cleanup" });
    lifetime.abort();
    await graph.retire();
  }
}, 45_000);

test("two Channel bindings and a raw Store keep independent values at the same key", async () => {
  const support = createSiblingChannel("support");
  const sales = createSiblingChannel("sales");
  const contract = defineContract({
    namespace: "channel-key",
    operations: { support: support.channel, sales: sales.channel },
  });
  const graph = createGraph({ contract });
  const lifetime = new AbortController();
  const context = {
    application: createDataApplication(),
    security: { kind: "none" as const },
    lifetime: lifetime.signal,
  };

  const failures: unknown[] = [];

  try {
    const key = "channel-sibling/room/7";
    const raw = graph.at(key);

    raw.set("ordinary");
    const first = bindChannel(graph, contract, support.channel, "room/7", context);
    const second = bindChannel(graph, contract, sales.channel, "room/7", context);

    expect<string>(first.key).toBe(key);
    expect<string>(second.key).toBe(key);
    expect(first.graph).toBe(graph.id);
    expect(second.graph).toBe(graph.id);
    expect(support.startCount).toBe(1);
    expect(sales.startCount).toBe(1);

    async function deliver(view: typeof first, source: typeof support, message: string) {
      const received = Promise.withResolvers<string>();
      const stop = subscribe(view.value, (value) => {
        if (value !== undefined) received.resolve(value);
      });

      const timer = setTimeout(() => {
        received.reject(new Error("No Channel delivery for " + message));
      }, 5_000);

      try {
        source.receive.resolve(message);
        expect(await received.promise).toBe(message);
      } finally {
        clearTimeout(timer);
        stop();
      }
    }

    await deliver(first, support, "waiting");
    expect(second.available.get()).toBe(false);
    expect(raw.value.get()).toBe("ordinary");
    await deliver(second, sales, "open");
    expect(first.value.get()).toBe("waiting");
    expect(second.value.get()).toBe("open");
    expect(raw.value.get()).toBe("ordinary");
    expect(support.keyCount).toBe(1);
    expect(sales.keyCount).toBe(1);
  } catch (cause) {
    failures.push(cause);
  }

  lifetime.abort();

  try {
    await graph.retire();
  } catch (cause) {
    failures.push(cause);
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Channel delivery and retirement failed");
}, 45_000);

function createSiblingChannel(
  name: string,
  beforeCall?: (opening: string) => void,
  multiple = false,
) {
  const started = Promise.withResolvers<void>();
  const receive = Promise.withResolvers<string | undefined>();
  const receiveMore = [
    Promise.withResolvers<string | undefined>(),
    Promise.withResolvers<string | undefined>(),
  ] as const;
  const delivered = [
    Promise.withResolvers<void>(),
    Promise.withResolvers<void>(),
    Promise.withResolvers<void>(),
  ] as const;
  const stop = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const terminal = Promise.withResolvers<NativeGrpcSuccess<string>>();
  const writes: string[] = [];
  let finishCount = 0;
  let startCount = 0;
  let receiving = false;
  let keyCount = 0;
  const channel = createRegisteredChannel<string, string, string, string>({
    name,
    key: (opening) => {
      keyCount++;
      return "channel-sibling/" + opening;
    },
    createCall: (opening) => {
      beforeCall?.(opening);

      return {
        incoming: {
          async *[Symbol.asyncIterator]() {
            receiving = true;

            try {
              const value = await receive.promise;

              if (value !== undefined) {
                yield value;
                delivered[0].resolve();
              }

              if (multiple) {
                for (const [index, next] of receiveMore.entries()) {
                  const value = await next.promise;

                  if (value === undefined) return;
                  yield value;

                  if (index === 0) delivered[1].resolve();
                  else delivered[2].resolve();
                }
              }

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
          startCount++;
          started.resolve();
        },
        write(message) {
          writes.push(message);

          const done = Promise.resolve();

          return { completion: done, released: done };
        },
        finish() {
          finishCount++;

          return Promise.resolve();
        },
        cancel() {
          terminal.resolve({ result: "closed" });
          receive.resolve(undefined);
          for (const next of receiveMore) next.resolve(undefined);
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
    receiveMore,
    delivered,
    writes,
    get keyCount() {
      return keyCount;
    },
    get startCount() {
      return startCount;
    },
    get finishCount() {
      return finishCount;
    },
  };
}

function createChannelSiblingFixture(beforeCall?: (opening: string) => void, multiple = false) {
  const window = new Window({ url: "https://channel-sibling.test/" });
  const runtime = createRuntimeRoot(window.document.body as unknown as Element);
  const source = createSiblingChannel("channel-sibling", beforeCall, multiple);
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

  const open = (owner: Owner, savedInput?: string) => {
    const receiver = bindImported(owner, imported) as typeof imported;

    if (savedInput === undefined) return receiver.channel("shared");

    const binding = resolveOwnerBoundChannelApiMember(owner, receiver, "channel");

    if (!binding) throw new Error("Missing the original owner-bound Channel member");

    return recordActualChannelCall(owner, {}, () => receiver.channel(savedInput), {
      graph,
      receiver,
      memberName: "channel",
      nativeMember: binding.nativeMember,
      opening: savedInput,
      key: "channel-sibling/" + savedInput,
    });
  };

  return {
    root: runtime.owner,
    started: source.started,
    receive: source.receive,
    receiveMore: source.receiveMore,
    delivered: source.delivered,
    get keyCount() {
      return source.keyCount;
    },
    writes: source.writes,
    get startCount() {
      return source.startCount;
    },
    get finishCount() {
      return source.finishCount;
    },
    prepareView(identity: string, savedInput?: string) {
      const owner = new Owner(runtime.owner.context, runtime.owner, identity);
      const views: ReturnType<typeof open>[] = [];
      let bodyRuns = 0;
      const Body = defineComponent<object>((componentOwner) => {
        bodyRuns++;
        views.push(open(componentOwner, savedInput));

        return null;
      });

      instantiateComponent(owner, prepareComponent(Body, {}));

      const [view] = views;

      if (!view) throw new Error("The component body did not acquire its Channel view");

      return {
        owner,
        view,
        get bodyRuns() {
          return bodyRuns;
        },
      };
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
import { ServiceAll } from "../../tests/data/fixtures/grpc/service-all_pb.ts";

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

    apiModule = (await import(pathToFileURL(apiFile).href)) as GeneratedChannelApi;

    const generated = (await importGeneratedModule(generatedFile, compiled.code)) as {
      Success: (props: object) => unknown;
      Held: (props: object) => unknown;
    };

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

interface NativeCardinalityApi {
  readonly graph: GeneratedChannelApi["graph"];
  readonly nativeEntryUrl: string;
  readonly written: PromiseWithResolvers<void>;
  readonly terminal: PromiseWithResolvers<unknown>;
}

test("a mounted native gRPC channel rejects a successful response without a message", async () => {
  await mkdir(generatedChannelFixtureRoot, { recursive: true });

  const testDirectory = await mkdtemp(join(generatedChannelFixtureRoot, "channel-cardinality-"));
  const apiFile = join(testDirectory, "api.ts");
  const componentFile = join(testDirectory, "app.tsx");
  const generatedFile = join(testDirectory, "app.generated.mjs");
  const runtimeShimFile = join(testDirectory, "runtime-shim.ts");
  const nativeEntry = "../../packages/grpc/src/native.ts";
  const label = "zero-responses";
  let peer: GrpcChannelPeer | undefined;
  let apiModule: NativeCardinalityApi | undefined;
  let mounted: MountedApplication | undefined;
  let window: Window | undefined;

  try {
    const serverModule = (await import(pathToFileURL(grpcChannelPeerFixture).href)) as {
      startGrpcChannelServerFixture(): Promise<GrpcChannelPeer>;
    };

    peer = await serverModule.startGrpcChannelServerFixture();

    const apiSource = `import { create } from "@bufbuild/protobuf";
import { createGrpcTransport, nativeGrpcChannel } from ${JSON.stringify(nativeEntry)};
import { createGraph, defineContract } from "aeolia";
import { withAeolia } from "hesperia/aeolia";
import { ServiceAll } from "../../tests/data/fixtures/grpc/service-all_pb.ts";

const transport = createGrpcTransport({ baseUrl: ${JSON.stringify(peer.baseUrl)} });
const upload = nativeGrpcChannel(ServiceAll.method.clientStream, {
  transport,
  key: (opening: string) => opening,
  nativeOptions: (opening: string) => ({ headers: { "x-fixture-case": opening } }),
});
const contract = defineContract({ namespace: "generated-native-channel-cardinality", operations: { upload } });

export const nativeEntryUrl = import.meta.resolve(${JSON.stringify(nativeEntry)});
export const graph = createGraph({ contract });
export const api = withAeolia(graph, contract);
export const written = Promise.withResolvers<void>();
export const terminal = Promise.withResolvers<unknown>();
void written.promise.catch(() => undefined);
void terminal.promise.catch(() => undefined);

export function message() {
  return create(ServiceAll.method.clientStream.input, { value: "kept" });
}
`;
    const componentSource = `import { client } from "hesperia";
import { api, message, terminal, written } from "./api.ts";

export function Cardinality() {
  const channel = api.upload(${JSON.stringify(label)});

  client.effect(() => {
    try {
      void Promise.all([channel.send(message()), channel.finish()]).then(
        () => written.resolve(),
        (cause: unknown) => written.reject(cause),
      );
      void channel.then(
        (value: unknown) => terminal.resolve(value),
        (cause: unknown) => terminal.reject(cause),
      );
    } catch (cause) {
      written.reject(cause);
      terminal.reject(cause);
    }
  });

  return <output>cardinality</output>;
}
`;

    await writeFile(apiFile, apiSource);
    await writeFile(componentFile, componentSource);
    await writeFile(
      runtimeShimFile,
      'export * from "hesperia/runtime";\nexport { registerDeparture } from "hesperia/routing";\n',
    );

    const compiled = await compile(componentSource, {
      filename: componentFile,
      runtimeModule: pathToFileURL(runtimeShimFile).href,
    });

    expect(compiled.diagnostics).toStrictEqual([]);

    apiModule = (await import(pathToFileURL(apiFile).href)) as NativeCardinalityApi;

    expect(apiModule.nativeEntryUrl).toBe(
      pathToFileURL(resolve(import.meta.dir, nativeEntry)).href,
    );

    const generated = (await importGeneratedModule(generatedFile, compiled.code)) as {
      Cardinality: (props: object) => unknown;
    };

    window = new Window();
    mounted = mount(
      window.document.body as unknown as Element,
      generated.Cardinality as never,
      {},
      {
        dataBinding: {
          application: createPublicDataApplication(),
          security: () => ({ kind: "none" }),
        },
      },
    );

    await mounted.settled();
    expect(window.document.body.textContent).toBe("cardinality");
    await apiModule.written.promise;

    const ended = await peer.waitForEvent("request-ended", label, 8_000);

    expect(ended.requestFrames).toStrictEqual(["00000000060a046b657074"]);
    peer.releaseTerminal(label);

    await expect(apiModule.terminal.promise).rejects.toBeInstanceOf(ConnectError);
    await expect(apiModule.terminal.promise).rejects.toMatchObject({
      code: Code.Unimplemented,
      rawMessage: "protocol error: missing response message",
    });

    await mounted.dispose();
    mounted = undefined;
    await apiModule.graph.retire();

    const closed = await peer.waitForEvent("request-closed", label, 8_000);

    expect(closed.name).toBe("request-closed");
    expect(closed.closeCode === 0 || closed.closeCode === 8).toBe(true);
    expect(peer.observations.calls).toMatchObject([
      {
        label,
        requestFrames: ["00000000060a046b657074"],
        responseFrames: [],
        responseTrailers: [["grpc-status", "0"]],
      },
    ]);
    expect(peer.observations.serverErrors).toStrictEqual([]);
    expect(apiModule.graph.active).toBe(false);
  } finally {
    await mounted?.dispose().catch(() => undefined);
    apiModule?.graph.dispose();

    try {
      await Promise.all([peer?.close(), window?.happyDOM.close()]);
    } finally {
      await rm(testDirectory, { recursive: true, force: true });
    }
  }
}, 45_000);

async function importGeneratedModule(filename: string, code: string): Promise<object> {
  await writeFile(filename, code);

  return await import(pathToFileURL(filename).href);
}
