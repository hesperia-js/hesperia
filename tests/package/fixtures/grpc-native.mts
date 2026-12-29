import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Code, ConnectError, type Interceptor, type Transport } from "@connectrpc/connect";
import { createDataApplication, createDataSecurityPartition } from "hesperia";
import { bindChannel, withAeolia } from "hesperia/aeolia";
import { bindImported, defineComponent, mount, text } from "hesperia/runtime";
import { Http2SessionManager } from "@connectrpc/connect-node";
import { create, type MessageShape } from "@bufbuild/protobuf";
import {
  affects,
  createGraph,
  defineContract,
  storeKey,
  subscribe,
  type Graph,
  type Readable,
} from "aeolia";
import { grpcMutation, grpcQuery, grpcStream } from "@hesperia/grpc";
import { browserGrpcChannel, type BrowserGrpcChannelOptions } from "@hesperia/grpc/browser";
import {
  createGrpcTransport,
  nativeGrpcChannel,
  type GrpcTransportOptions,
} from "@hesperia/grpc/native";
import { ServiceAll } from "../../data/fixtures/grpc/service-all_pb.js";

type FixtureEvent = "deadline-observed" | "unary-held" | "unary-cancelled" | "stream-cancelled";

type RecordedCall = {
  readonly id: number;
  readonly http2StreamId: number;
  readonly path: string;
  readonly requestFrames: readonly string[];
  readonly responseFrames: readonly string[];
  readonly requestHeaders: Readonly<Record<string, string>>;
  readonly requestError?: string;
  readonly responseHeaders: Readonly<Record<string, string>>;
  readonly responseTrailers: Readonly<Record<string, string>>;
  readonly closeCode: number | undefined;
  readonly streamErrors?: readonly string[];
  readonly streamErrorEvents: readonly {
    readonly code: string | null;
    readonly rstCode: number;
    readonly http2StreamId: number;
  }[];
};

type FixtureEventRecord = {
  readonly name: string;
  readonly callId: number;
  readonly path: string;
  readonly requestLabel: string | undefined;
  readonly closeCode: number | undefined;
};

type GrpcServerFixture = {
  readonly baseUrl: string;
  readonly observations: {
    readonly calls: RecordedCall[];
    readonly events: FixtureEventRecord[];
    readonly serverErrors: string[];
  };
  readonly waitForEvent: (name: FixtureEvent, timeoutMs?: number) => Promise<FixtureEventRecord>;
  readonly close: () => Promise<void>;
};

type GrpcServerFixtureModule = {
  readonly startGrpcServerFixture: () => Promise<GrpcServerFixture>;
};

type ChannelPeerCall = {
  readonly label: string;
  readonly path: string;
  readonly requestFrames: readonly string[];
  readonly responseFrames: readonly string[];
  readonly requestErrors: readonly string[];
};

type ChannelLabel = "success" | "held" | "isolated";

type GrpcChannelPeer = {
  readonly baseUrl: string;
  readonly observations: {
    readonly calls: readonly ChannelPeerCall[];
    readonly serverErrors: readonly string[];
  };
  readonly waitForEvent: (
    event: "request-started" | "request-ended" | "request-closed",
    label: ChannelLabel,
    timeoutMs: number,
  ) => Promise<{ readonly path: string; readonly closeCode?: number }>;
  releaseTerminal(label: "success" | "isolated"): void;
  close(): Promise<void>;
};

type StreamOutput = MessageShape<typeof ServiceAll.method.serverStream.output>;
type StreamIterator = AsyncIterator<StreamOutput, void, unknown>;

const unaryPath = "/spec.ServiceAll/Unary";
const streamPath = "/spec.ServiceAll/ServerStream";
const frame = {
  q: "00000000030a0151",
  m: "00000000030a014d",
  f: "00000000030a0146",
  d: "00000000030a0144",
  u: "00000000030a0155",
  s: "00000000030a0153",
  e: "00000000030a0145",
  c: "00000000030a0143",
  int32Seven: "00000000020807",
  int32Eight: "00000000020808",
  int32Nine: "00000000020809",
  int32Fourteen: "0000000002080e",
  int32Fifteen: "0000000002080f",
  int32Zero: "0000000000",
} as const;

const nativeDeadlineMs = 500;

function waitFor<T>(
  source: Readable<T>,
  predicate: (value: T) => boolean,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let stop: (() => void) | undefined;
    let settled = false;
    let stopWhenAvailable = false;

    const cleanup = (): void => {
      if (stop === undefined) stopWhenAvailable = true;
      else stop();

      signal.removeEventListener("abort", abort);
    };

    const finish = (complete: () => void): void => {
      if (settled) return;

      settled = true;
      cleanup();
      complete();
    };

    const abort = (): void => {
      finish(() => reject(signal.reason));
    };

    const observer = (value: T): void => {
      if (!predicate(value)) return;

      finish(() => resolve(value));
    };

    if (signal.aborted) {
      abort();

      return;
    }

    signal.addEventListener("abort", abort, { once: true });
    stop = subscribe(source, observer);

    if (stopWhenAvailable) stop();

    if (signal.aborted) abort();
  });
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });

  return { promise, resolve };
}

async function captureFailure<T>(promise: Promise<T>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("Expected the native RPC to reject");
    },
    (error: unknown) => error,
  );
}

async function settleWithin(
  promises: readonly Promise<unknown>[],
  timeoutMs: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    await Promise.race([
      Promise.allSettled(promises),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("Native client cleanup exceeded its bound")),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function readHeader(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const target = name.toLowerCase();

  return Object.entries(headers).find(([key]) => key.toLowerCase() === target)?.[1];
}

function hex(frames: readonly string[]): string[] {
  return frames.map((value) => value.replaceAll(/[\s:]/g, "").toLowerCase());
}

function callFor(calls: readonly RecordedCall[], path: string, requestFrame: string): RecordedCall {
  const call = calls.find(
    (item) => item.path === path && hex(item.requestFrames).join("") === requestFrame,
  );

  assert.ok(call, `Missing ${path} call for request frame ${requestFrame}`);

  return call;
}

function expectConnectError(value: unknown, code: Code, rawMessage?: string): ConnectError {
  assert.ok(value instanceof ConnectError, `Expected ConnectError, received ${String(value)}`);
  assert.equal(value.code, code);

  if (rawMessage !== undefined) assert.equal(value.rawMessage, rawMessage);

  return value;
}

async function beforeChannelDeadline<T>(
  work: PromiseLike<T>,
  deadline: number,
  description: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Installed Channel timed out: ${description}`)),
          Math.max(0, deadline - performance.now()),
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function exerciseInstalledChannel(peerPath: string, pendingCalls: Promise<unknown>[]) {
  // Keep original work in the outer teardown even if the local deadline wins.
  const retain = <T,>(work: Promise<T>): Promise<T> => {
    pendingCalls.push(work);

    return work;
  };
  const fixtureModule = (await import(pathToFileURL(peerPath).href)) as {
    startGrpcChannelServerFixture(): Promise<GrpcChannelPeer>;
  };
  const domModule = import.meta.resolve("happy-dom");
  const { Window } = await import(domModule);
  const window = new Window({ url: "https://grpc-channel-bound.test/" });
  let peer: GrpcChannelPeer | undefined;
  let session: Http2SessionManager | undefined;
  const receivedHeldResponse = deferred<void>();
  const releaseHeldRead = deferred<void>();
  const originalIteratorReturned = deferred<void>();
  const allowIteratorCompletion = deferred<void>();
  const issues: unknown[] = [];
  const failures: unknown[] = [];
  let iteratorReturns = 0;

  // Connect 2.2.0 leaves return() off its outer iterator. Retain the actual response source.
  type HeldSource = {
    readonly signal: AbortSignal;
    original?: AsyncIterator<unknown>;
    reads: number;
  };
  const heldSources = new WeakMap<Headers, HeldSource>();
  const retainHeldSource: Interceptor = (next) => async (request) => {
    if (!request.stream || request.header.get("x-fixture-case") !== "held") return next(request);

    const response = await next(request);

    assert.ok(response.stream);

    const held: HeldSource = { signal: request.signal, reads: 0 };

    heldSources.set(response.header, held);

    return {
      ...response,
      message: {
        [Symbol.asyncIterator]() {
          assert.equal(held.original, undefined);
          const original = response.message[Symbol.asyncIterator]();

          held.original = original;

          return {
            next() {
              held.reads++;

              return original.next();
            },
          };
        },
      },
    };
  };
  const observeResponse = (connect: Transport): Transport => ({
    unary: (...args) => connect.unary(...args),
    stream: async (...args) => {
      const response = await connect.stream(...args);

      if (new Headers(args[3]).get("x-fixture-case") !== "held") return response;

      const source = heldSources.get(response.header);

      assert.ok(source, "The held call must match its intercepted Connect response");
      heldSources.delete(response.header);

      return {
        ...response,
        message: {
          [Symbol.asyncIterator]() {
            const outer = response.message[Symbol.asyncIterator]();
            const original = source.original as typeof outer | undefined;

            assert.ok(original, "Connect must use the intercepted response iterator");

            return {
              async next() {
                const result = await outer.next();

                if (!result.done) {
                  receivedHeldResponse.resolve(undefined);
                  await releaseHeldRead.promise;
                }

                return result;
              },
              async return() {
                const close = original.return;

                assert.ok(close, "Connect must supply its actual iterator return");
                iteratorReturns++;

                const result = await close.call(original);
                const signal = args[1];

                assert.ok(signal?.aborted);
                assert.ok(source.signal.aborted);
                assert.equal(source.signal.reason, signal.reason);
                await assert.rejects(outer.next(), (cause) => cause === source.signal.reason);
                assert.equal(source.reads, 1);
                originalIteratorReturned.resolve(undefined);
                await allowIteratorCompletion.promise;

                return result;
              },
            };
          },
        },
      };
    },
  });
  let graph: Pick<Graph, "retire"> | undefined;
  let application: ReturnType<typeof mount> | undefined;
  let sibling: ReturnType<typeof mount> | undefined;
  let siblingResult: number | undefined;
  const standaloneLifetime = new AbortController();
  const deadline = performance.now() + 9_000;
  const wait = <T,>(work: PromiseLike<T>, description: string) =>
    beforeChannelDeadline(work, deadline, description);

  try {
    peer = await fixtureModule.startGrpcChannelServerFixture();
    session = new Http2SessionManager(peer.baseUrl);

    const transport = observeResponse(
      createGrpcTransport({
        baseUrl: peer.baseUrl,
        sessionManager: session,
        interceptors: [retainHeldSource],
      }),
    );
    const method = ServiceAll.method.clientStream;
    const declaration = nativeGrpcChannel(method, {
      transport,
      // Keep the key and Graph identical across the two security partitions.
      key: (label: ChannelLabel) => (label === "isolated" ? "held" : label),
      nativeOptions: (label) => ({ headers: { "x-fixture-case": label }, timeoutMs: 6_000 }),
    });
    const contract = defineContract({
      namespace: "installed-grpc-channel",
      operations: { upload: declaration },
    });
    const actualGraph = createGraph({ contract });

    graph = actualGraph;
    const imported = withAeolia(actualGraph, contract);
    const dataApplication = createDataApplication();
    const partition = createDataSecurityPartition();
    const open = (label: ChannelLabel) => {
      const bound: { upload?: ReturnType<typeof imported.upload> } = {};
      const Consumer = defineComponent((owner) => {
        const api = bindImported(owner, imported) as typeof imported;

        bound.upload = api.upload(label);

        return text(owner, () => "upload");
      });
      const container = window.document.createElement("div");

      window.document.body.append(container);
      const mounted = mount(
        container as unknown as Element,
        Consumer,
        {},
        {
          dataBinding: {
            application: dataApplication,
            security: () =>
              label === "isolated" ? { kind: "partition", partition } : { kind: "none" },
          },
          onError: (cause) => issues.push(cause),
        },
      );

      return { mounted, upload: bound.upload };
    };
    const successful = open("success");

    application = successful.mounted;
    await wait(application.settled(), "successful component commit");

    const upload = successful.upload;

    assert.ok(upload, "The mounted Owner must acquire the registered Channel");
    let rpcSettled = false;
    const terminal = retain(
      Promise.resolve(upload).finally(() => {
        rpcSettled = true;
      }),
    );

    void terminal.catch(() => undefined);
    await wait(upload.send(create(method.input, { value: "first" })), "first send");
    const context = {
      application: dataApplication,
      security: { kind: "none" as const },
      lifetime: standaloneLifetime.signal,
    };
    let foreignKeys = 0;
    const foreign = nativeGrpcChannel(method, {
      transport,
      key: (input: ChannelLabel) => {
        foreignKeys++;
        return input;
      },
    });
    const foreignContract = defineContract({
      namespace: "foreign-grpc-channel",
      operations: { upload: foreign },
    });

    assert.throws(
      () => bindChannel(actualGraph, foreignContract, foreign, "success", context),
      TypeError,
    );
    assert.equal(foreignKeys, 0, "A foreign Channel ran its key before rejection");
    const shared = bindChannel(actualGraph, contract, declaration, "success", context);

    assert.equal(shared.graph, upload.graph);
    assert.equal(shared.key, upload.key);
    await wait(shared.send(create(method.input, { value: "C" })), "shared standalone send");
    shared.close();
    standaloneLifetime.abort();
    await wait(upload.send(create(method.input, { value: "second" })), "second send");
    await wait(upload.finish(), "local finish");
    await wait(peer.waitForEvent("request-ended", "success", 6_000), "peer input end");
    assert.equal(rpcSettled, false, "Local finish cannot settle the held RPC");
    peer.releaseTerminal("success");

    assert.equal((await wait(terminal, "RPC result")).value, 7);
    const successClose = await wait(
      peer.waitForEvent("request-closed", "success", 6_000),
      "successful HTTP/2 close",
    );

    assert.equal(successClose.closeCode, 0);
    await wait(retain(application.dispose()), "successful Owner disposal");
    application = undefined;

    const pending = open("held");

    application = pending.mounted;
    await wait(application.settled(), "pending component commit");

    const held = pending.upload;

    assert.ok(held, "The mounted Owner must acquire the held Channel");
    const heldFailure = retain(captureFailure(Promise.resolve(held)));

    void heldFailure.catch(() => undefined);
    await wait(held.send(create(method.input, { value: "held" })), "held send");
    await wait(held.finish(), "held local finish");
    await wait(peer.waitForEvent("request-ended", "held", 6_000), "held peer input end");
    await wait(receivedHeldResponse.promise, "original response read");

    const concurrent = open("isolated");

    sibling = concurrent.mounted;
    await wait(sibling.settled(), "sibling component commit");
    const other = concurrent.upload;

    assert.ok(other, "The second Owner must acquire its Channel");
    assert.notEqual(other, held);
    assert.equal(other.graph, actualGraph.id);
    assert.equal(other.graph, held.graph);
    assert.equal(other.key, held.key);
    const otherTerminal = retain(Promise.resolve(other));

    void otherTerminal.catch(() => undefined);
    await wait(other.send(create(method.input, { value: "C" })), "sibling first send");
    await wait(peer.waitForEvent("request-started", "isolated", 6_000), "sibling HTTP/2 start");

    const closeCause = new ConnectError("installed Channel Owner closed", Code.Canceled);
    let ownerDisposed = false;

    const disposal = retain(
      application.dispose(closeCause).finally(() => {
        ownerDisposed = true;
      }),
    );

    void disposal.catch(() => undefined);
    const heldClose = await wait(
      peer.waitForEvent("request-closed", "held", 6_000),
      "cancelled HTTP/2 close",
    );

    assert.equal(heldClose.path, "/spec.ServiceAll/ClientStream");
    assert.equal(heldClose.closeCode, 8);
    assert.equal(ownerDisposed, false, "Owner disposal must wait for the held read");
    releaseHeldRead.resolve(undefined);
    await wait(originalIteratorReturned.promise, "original Connect iterator return");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(ownerDisposed, false, "Owner disposal must wait for the original iterator");
    await wait(other.send(create(method.input, { value: "S" })), "sibling send during cleanup");
    await wait(other.finish(), "sibling local finish");
    await wait(peer.waitForEvent("request-ended", "isolated", 6_000), "sibling peer input end");
    peer.releaseTerminal("isolated");
    siblingResult = (await wait(otherTerminal, "sibling RPC result")).value;
    assert.equal(siblingResult, 8);
    const siblingClose = await wait(
      peer.waitForEvent("request-closed", "isolated", 6_000),
      "sibling HTTP/2 close",
    );

    assert.equal(siblingClose.closeCode, 0);
    await wait(retain(sibling.dispose()), "sibling Owner disposal");
    sibling = undefined;
    assert.equal(ownerDisposed, false, "Sibling completion released the held iterator");
    allowIteratorCompletion.resolve(undefined);
    assert.equal(await wait(heldFailure, "cancelled RPC outcome"), closeCause);
    await wait(disposal, "cancelled Owner disposal");
    application = undefined;

    assert.equal(iteratorReturns, 1);
    assert.deepEqual(
      peer.observations.calls.map(
        ({ label, path, requestFrames, responseFrames, requestErrors }) => ({
          label,
          path,
          requestFrames,
          responseFrames,
          requestErrors,
        }),
      ),
      [
        {
          label: "success",
          path: "/spec.ServiceAll/ClientStream",
          requestFrames: ["00000000070a056669727374", frame.c, "00000000080a067365636f6e64"],
          responseFrames: [frame.int32Seven],
          requestErrors: [],
        },
        {
          label: "held",
          path: "/spec.ServiceAll/ClientStream",
          requestFrames: ["00000000060a0468656c64"],
          responseFrames: [frame.int32Seven],
          requestErrors: [],
        },
        {
          label: "isolated",
          path: "/spec.ServiceAll/ClientStream",
          requestFrames: [frame.c, frame.s],
          responseFrames: [frame.int32Eight],
          requestErrors: [],
        },
      ],
    );
  } catch (cause) {
    failures.push(cause);
  } finally {
    releaseHeldRead.resolve(undefined);
    allowIteratorCompletion.resolve(undefined);
    peer?.releaseTerminal("success");
    peer?.releaseTerminal("isolated");
    standaloneLifetime.abort();

    const cleanupDeadline = performance.now() + 3_000;

    const owners = await Promise.allSettled(
      [application, sibling].map(async (root, index) => {
        if (!root) return;

        await beforeChannelDeadline(
          retain(root.dispose()),
          cleanupDeadline,
          index === 0 ? "Owner cleanup" : "sibling cleanup",
        );
      }),
    );

    for (const result of owners) {
      if (result.status === "rejected") failures.push(result.reason);
    }

    try {
      if (graph)
        await beforeChannelDeadline(retain(graph.retire()), cleanupDeadline, "Graph retirement");
    } catch (cause) {
      failures.push(cause);
    }

    try {
      if (session) {
        session.abort();
        assert.equal(session.state(), "closed");
      }
    } catch (cause) {
      failures.push(cause);
    }

    try {
      await peer?.close();
    } catch (cause) {
      failures.push(cause);
    }

    try {
      window.close();
    } catch (cause) {
      failures.push(cause);
    }
  }

  if (failures.length > 0)
    throw new AggregateError(failures, "Installed Channel or cleanup failed");

  assert.ok(peer);
  assert.deepEqual(issues, []);
  assert.deepEqual(peer.observations.serverErrors, []);

  return {
    calls: peer.observations.calls,
    originalIteratorReturns: iteratorReturns,
    siblingResult,
  };
}

async function main(): Promise<void> {
  assert.equal(process.versions.node, "22.23.2");

  const fixtureModulePath = process.argv[2];

  if (fixtureModulePath === undefined || !isAbsolute(fixtureModulePath)) {
    throw new Error("Pass the absolute path to grpc-server.fixture.mjs as the first argument");
  }

  const channelPeerPath = process.argv[3];

  if (channelPeerPath === undefined || !isAbsolute(channelPeerPath))
    throw new Error(
      "Pass the absolute path to grpc-channel-server.fixture.mjs as the second argument",
    );

  const fixtureModule = (await import(
    pathToFileURL(fixtureModulePath).href
  )) as GrpcServerFixtureModule;
  const fixture = await fixtureModule.startGrpcServerFixture();
  let sessionManager: Http2SessionManager | undefined;
  let cancelledOpening: RecordedCall | undefined;
  const graphs: Array<{ dispose: () => void }> = [];
  const parents: AbortController[] = [];
  const refreshWaitController = new AbortController();
  const iterators: StreamIterator[] = [];
  const pendingCalls: Promise<unknown>[] = [];
  const checks: string[] = [];
  let moduleResolutions: Record<string, string> = {};
  let channel: Awaited<ReturnType<typeof exerciseInstalledChannel>> | undefined;
  let scenarioError: unknown;
  let scenarioFailed = false;
  const cleanupErrors: unknown[] = [];

  try {
    sessionManager = new Http2SessionManager(fixture.baseUrl);

    const transportOptions: GrpcTransportOptions = {
      baseUrl: fixture.baseUrl,
      sessionManager,
    };
    const transport = createGrpcTransport(transportOptions);
    const browserOptions: BrowserGrpcChannelOptions<void> = {
      transport,
      key: () => "installed-browser-entry",
    };
    const browserDeclaration = browserGrpcChannel(ServiceAll.method.clientStream, browserOptions);
    const browserBidiDeclaration = browserGrpcChannel(ServiceAll.method.bidi, browserOptions);

    assert.ok(browserDeclaration.incoming);
    assert.ok(browserBidiDeclaration.incoming);
    const streamEvents = new Map<string, string[]>();
    const query = grpcQuery({
      transport,
      method: ServiceAll.method.unary,
      name: "grpc.native.state-query",
      key: ({ value }) => `native:${value ?? ""}`,
      nativeOptions: (input) => {
        if (input.value === "D") return { timeoutMs: nativeDeadlineMs };

        if (input.value === "Q") return { headers: { "x-fixture-client": "Q" } };

        if (input.value === "F") return { headers: { "x-fixture-client": "F" } };

        return undefined;
      },
    });
    const mutation = grpcMutation({
      transport,
      method: ServiceAll.method.unary,
      name: "grpc.native.state-mutation",
      affects: [affects(query, { select: () => ({ value: "Q" }), on: "revalidate" })],
      nativeOptions: () => ({ headers: { "x-fixture-client": "M" } }),
    });
    const stream = grpcStream({
      transport,
      method: ServiceAll.method.serverStream,
      name: "grpc.native.receive-stream",
      key: ({ value }) => `native-stream:${value ?? ""}`,
      nativeOptions: (input) => {
        const mode = input.value ?? "";
        const events = streamEvents.get(mode) ?? [];

        streamEvents.set(mode, events);

        return {
          onHeader: (headers) => events.push(`header:${headers.get("x-fixture-header") ?? ""}`),
          onTrailer: (trailers) => {
            const status = trailers.get("grpc-status") ?? "";
            const fixtureTrailer = trailers.get("x-fixture-trailer") ?? "";

            events.push(`trailer:${status}:${fixtureTrailer}`);
          },
        };
      },
    });
    const contract = defineContract({
      namespace: "grpc.native.fixture",
      operations: { query, mutation, stream },
    });
    const graph = createGraph({ contract });

    graphs.push(graph);

    moduleResolutions = {
      hesperiaGrpc: import.meta.resolve("@hesperia/grpc"),
      hesperiaGrpcNative: import.meta.resolve("@hesperia/grpc/native"),
      hesperiaGrpcBrowser: import.meta.resolve("@hesperia/grpc/browser"),
      hesperiaRuntime: import.meta.resolve("hesperia/runtime"),
      hesperiaAeolia: import.meta.resolve("hesperia/aeolia"),
      connectNode: import.meta.resolve("@connectrpc/connect-node"),
      protobuf: import.meta.resolve("@bufbuild/protobuf"),
      aeolia: import.meta.resolve("aeolia"),
    };

    const aeoliaEntry = realpathSync(fileURLToPath(moduleResolutions.aeolia!));

    for (const importer of [
      moduleResolutions.hesperiaGrpc!,
      moduleResolutions.hesperiaRuntime!,
      moduleResolutions.hesperiaAeolia!,
    ]) {
      assert.equal(realpathSync(createRequire(importer).resolve("aeolia")), aeoliaEntry);
    }

    process.stdout.write(
      `${JSON.stringify({
        event: "server-ready",
        nodeVersion: process.versions.node,
        nodeExecutable: process.execPath,
        baseUrl: fixture.baseUrl,
      })}\n`,
    );

    const initialQueryInput = create(ServiceAll.method.unary.input, { value: "Q" });
    const state = graph.api.query(initialQueryInput);

    await state.ready;

    const initialValue = state.value.get();

    assert.ok(initialValue);

    assert.equal(initialValue.value, 7);

    const refreshedState = waitFor(
      state.value,
      (value) => value?.value === 9,
      refreshWaitController.signal,
    );

    pendingCalls.push(refreshedState);

    void refreshedState.catch(() => undefined);

    const mutationResult = await graph.api.mutation(
      create(ServiceAll.method.unary.input, { value: "M" }),
    );

    assert.equal(mutationResult.value, 8);

    const refreshed = await refreshedState;

    assert.ok(refreshed);

    assert.equal(refreshed.value, 9);

    const unaryCalls = fixture.observations.calls.filter((call) => call.path === unaryPath);
    const initialQueryCall = callFor(unaryCalls, unaryPath, frame.q);
    const mutationCall = callFor(unaryCalls, unaryPath, frame.m);
    const refreshCalls = unaryCalls.filter((call) => hex(call.requestFrames).join("") === frame.q);

    assert.equal(refreshCalls.length, 2);

    assert.deepEqual(hex(initialQueryCall.requestFrames), [frame.q]);

    assert.deepEqual(hex(initialQueryCall.responseFrames), [frame.int32Seven]);

    assert.deepEqual(hex(mutationCall.requestFrames), [frame.m]);

    assert.deepEqual(hex(mutationCall.responseFrames), [frame.int32Eight]);

    assert.deepEqual(hex(refreshCalls[1]!.responseFrames), [frame.int32Nine]);

    assert.equal(readHeader(initialQueryCall.requestHeaders, "x-fixture-client"), "Q");

    assert.equal(readHeader(mutationCall.requestHeaders, "x-fixture-client"), "M");

    for (const call of [initialQueryCall, mutationCall, refreshCalls[1]!]) {
      assert.equal(readHeader(call.requestHeaders, "grpc-timeout"), undefined);

      assert.equal(readHeader(call.responseTrailers, "grpc-status"), "0");
    }

    checks.push("query-mutation-effects");

    const failureStore = graph.api.query(create(ServiceAll.method.unary.input, { value: "F" }));
    const failure = await captureFailure(failureStore.ready);
    const connectFailure = expectConnectError(failure, Code.PermissionDenied, "permission denied");
    const details = connectFailure.findDetails(ServiceAll.method.unary.input);

    assert.equal(connectFailure.metadata.get("x-fixture-header"), "F-header");

    assert.equal(connectFailure.metadata.get("x-fixture-error-trailer"), "F-trailer");

    assert.equal(details.length, 1);

    assert.equal(details[0]?.value, "permission-detail");

    const failureCall = callFor(fixture.observations.calls, unaryPath, frame.f);

    assert.deepEqual(hex(failureCall.requestFrames), [frame.f]);

    assert.deepEqual(hex(failureCall.responseFrames), []);

    assert.equal(readHeader(failureCall.requestHeaders, "x-fixture-client"), "F");

    assert.equal(readHeader(failureCall.responseHeaders, "x-fixture-header"), "F-header");

    assert.equal(readHeader(failureCall.responseTrailers, "grpc-status"), "7");

    assert.equal(readHeader(failureCall.responseTrailers, "grpc-message"), "permission%20denied");

    assert.ok(readHeader(failureCall.responseTrailers, "grpc-status-details-bin"));

    checks.push("error-details");

    const deadlineStore = graph.api.query(create(ServiceAll.method.unary.input, { value: "D" }));
    const deadlineOutcome = captureFailure(deadlineStore.ready);

    pendingCalls.push(deadlineOutcome);

    void deadlineOutcome.catch(() => undefined);

    const deadlineEventOutcome = fixture.waitForEvent("deadline-observed", 10_000);

    pendingCalls.push(deadlineEventOutcome);

    const [deadlineFailure, deadlineEvent] = await Promise.all([
      deadlineOutcome,
      deadlineEventOutcome,
    ]);
    const deadlineError = expectConnectError(deadlineFailure, Code.DeadlineExceeded);

    assert.ok(deadlineError instanceof ConnectError);

    const deadlineCall = callFor(fixture.observations.calls, unaryPath, frame.d);

    assert.deepEqual(hex(deadlineCall.requestFrames), [frame.d]);

    assert.deepEqual(hex(deadlineCall.responseFrames), []);

    assert.deepEqual(deadlineCall.responseHeaders, {});

    assert.ok(readHeader(deadlineCall.requestHeaders, "grpc-timeout"));

    assert.equal(deadlineCall.closeCode, 2);

    assert.equal(deadlineEvent.closeCode, 2);

    assert.equal(deadlineCall.id, deadlineEvent.callId);

    assert.equal(deadlineEvent.requestLabel, "D");

    checks.push("deadline");

    const cancellationController = new AbortController();

    parents.push(cancellationController);

    const cancellationGraph = createGraph({ contract, abortSignal: cancellationController.signal });

    graphs.push(cancellationGraph);

    const cancellationStore = cancellationGraph.api.query(
      create(ServiceAll.method.unary.input, { value: "U" }),
    );
    const cancellationOutcome = cancellationStore.ready.then(
      () => "resolved" as const,
      () => "rejected" as const,
    );

    pendingCalls.push(cancellationOutcome);

    const unaryHeldOutcome = fixture.waitForEvent("unary-held", 10_000);

    pendingCalls.push(unaryHeldOutcome);

    await unaryHeldOutcome;

    cancellationController.abort(new DOMException("native unary canceled", "AbortError"));

    const unaryCancelledOutcome = fixture.waitForEvent("unary-cancelled", 10_000);

    pendingCalls.push(unaryCancelledOutcome);

    const [cancellationSettlement, unaryCancelledEvent] = await Promise.all([
      cancellationOutcome,
      unaryCancelledOutcome,
    ]);

    assert.equal(cancellationSettlement, "rejected");

    const cancellationCall = callFor(fixture.observations.calls, unaryPath, frame.u);

    assert.deepEqual(hex(cancellationCall.requestFrames), [frame.u]);

    assert.deepEqual(hex(cancellationCall.responseFrames), []);

    assert.equal(cancellationCall.closeCode, 8);

    assert.equal(unaryCancelledEvent.closeCode, 8);

    checks.push("unary-cancel");

    const streamParent = new AbortController();

    parents.push(streamParent);

    const open = (value: string): StreamIterator => {
      const iterator = stream
        .open(create(ServiceAll.method.serverStream.input, { value }), {
          abortSignal: streamParent.signal,
          graph: graph.id,
          key: storeKey(`native-stream:${value}`),
          reportGap: () => undefined,
        })
        [Symbol.asyncIterator]();

      iterators.push(iterator);

      return iterator;
    };

    const successIterator = open("S");
    const firstSuccess = await successIterator.next();

    if (firstSuccess.done) throw new Error("Server stream S ended before its first message");

    assert.equal(firstSuccess.value.value, 7);

    const zeroSuccess = await successIterator.next();

    if (zeroSuccess.done) throw new Error("Server stream S ended before its wrapper zero message");

    assert.equal(zeroSuccess.value.value, 0);

    const normalEnd = await successIterator.next();

    assert.equal(normalEnd.done, true);

    assert.deepEqual(streamEvents.get("S"), ["header:S-header", "trailer:0:S-trailer"]);

    const successCall = callFor(fixture.observations.calls, streamPath, frame.s);

    assert.deepEqual(hex(successCall.requestFrames), [frame.s]);

    assert.deepEqual(hex(successCall.responseFrames), [frame.int32Seven, frame.int32Zero]);

    assert.equal(readHeader(successCall.responseTrailers, "grpc-status"), "0");

    assert.equal(readHeader(successCall.responseTrailers, "x-fixture-trailer"), "S-trailer");

    assert.equal(readHeader(successCall.responseHeaders, "x-fixture-header"), "S-header");

    checks.push("stream");

    const lateErrorIterator = open("E");
    const lateErrorItem = await lateErrorIterator.next();

    if (lateErrorItem.done) throw new Error("Server stream E ended before its late error item");

    assert.equal(lateErrorItem.value.value, 14);

    const lateError = expectConnectError(
      await captureFailure(lateErrorIterator.next()),
      Code.PermissionDenied,
      "stream denied",
    );

    assert.equal(lateError.metadata.get("x-fixture-header"), "E-header");

    assert.equal(lateError.metadata.get("x-fixture-error-trailer"), "E-trailer");

    assert.deepEqual(streamEvents.get("E"), ["header:E-header"]);

    const lateErrorCall = callFor(fixture.observations.calls, streamPath, frame.e);

    assert.deepEqual(hex(lateErrorCall.requestFrames), [frame.e]);

    assert.deepEqual(hex(lateErrorCall.responseFrames), [frame.int32Fourteen]);

    assert.equal(readHeader(lateErrorCall.responseTrailers, "grpc-status"), "7");

    assert.equal(
      readHeader(lateErrorCall.responseTrailers, "x-fixture-error-trailer"),
      "E-trailer",
    );

    checks.push("late-error");

    const earlyReturnIterator = open("C");
    const earlyItem = await earlyReturnIterator.next();

    if (earlyItem.done) throw new Error("Server stream C ended before its early-return item");

    assert.equal(earlyItem.value.value, 15);

    const pendingItem = earlyReturnIterator.next();

    pendingCalls.push(pendingItem);

    void pendingItem.catch(() => undefined);

    if (earlyReturnIterator.return === undefined) {
      throw new Error("Server stream C does not expose iterator return");
    }

    const returning = earlyReturnIterator.return();

    pendingCalls.push(returning);

    void returning.catch(() => undefined);

    const streamCancelledOutcome = fixture.waitForEvent("stream-cancelled", 10_000);

    pendingCalls.push(streamCancelledOutcome);

    const [pendingFailure, returned] = await Promise.all([
      captureFailure(pendingItem),
      returning,
      streamCancelledOutcome,
    ]);

    expectConnectError(pendingFailure, Code.Canceled);

    assert.equal(returned.done, true);

    assert.deepEqual(streamEvents.get("C"), ["header:C-header"]);

    const earlyReturnCall = callFor(fixture.observations.calls, streamPath, frame.c);

    assert.deepEqual(hex(earlyReturnCall.requestFrames), [frame.c]);

    assert.deepEqual(hex(earlyReturnCall.responseFrames), [frame.int32Fifteen]);

    assert.deepEqual(earlyReturnCall.responseTrailers, {});

    assert.equal(earlyReturnCall.closeCode, 8);

    checks.push("early-return");

    const lateCause = new Error("Return the original response after the stream is cancelled");
    const lateParent = new AbortController();
    const heldResponse = deferred<AbortSignal>();
    const releaseResponse = deferred<void>();
    const releaseReturn = deferred<void>();
    const firstResponseEffect = deferred<"header" | "trailer" | "pull" | "return">();
    const originalMessages = new WeakMap<Headers, AsyncIterable<unknown>>();
    let headerReads = 0;
    let headerCallbacks = 0;
    let trailerCallbacks = 0;
    let acquisitions = 0;
    let pulls = 0;
    let returnLookups = 0;
    let returns = 0;
    let originalReturned = false;
    const retainResponse: Interceptor = (next) => async (request) => {
      const response = await next(request);

      if (!response.stream) throw new Error("The held opening must return a streaming response");

      assert.equal(response.header.get("x-fixture-header"), "C-header");
      originalMessages.set(response.header, response.message);

      return response;
    };
    const lateConnect = createGrpcTransport({
      ...transportOptions,
      interceptors: [retainResponse],
    });
    const lateTransport: Transport = {
      ...lateConnect,
      async stream(method, signal, timeout, headers, input, contextValues) {
        const response = await lateConnect.stream(
          method,
          signal,
          timeout,
          headers,
          input,
          contextValues,
        );
        const message = originalMessages.get(response.header) as
          | typeof response.message
          | undefined;

        assert.ok(message, "The held response must retain the actual Connect iterator source");
        originalMessages.delete(response.header);
        assert.ok(signal, "The adapter must supply its owned cancellation signal");
        heldResponse.resolve(signal);
        await releaseResponse.promise;

        return {
          ...response,
          get header() {
            headerReads++;
            firstResponseEffect.resolve("header");

            return response.header;
          },
          message: {
            [Symbol.asyncIterator]() {
              acquisitions++;
              const original = message[Symbol.asyncIterator]();

              return {
                next() {
                  pulls++;
                  firstResponseEffect.resolve("pull");

                  return original.next();
                },
                get return() {
                  returnLookups++;
                  const close = original.return;

                  assert.ok(close, "The actual Connect response iterator must support return");

                  return async () => {
                    returns++;
                    const returned = close.call(original);

                    firstResponseEffect.resolve("return");
                    const [result] = await Promise.all([returned, releaseReturn.promise]);

                    originalReturned = true;
                    return result;
                  };
                },
              };
            },
          },
        };
      },
    };
    const lateStream = grpcStream({
      transport: lateTransport,
      method: ServiceAll.method.serverStream,
      name: "grpc.native.cancelled-opening",
      key: () => "native-stream:cancelled-opening",
      nativeOptions: () => ({
        onHeader: () => {
          headerCallbacks++;
          firstResponseEffect.resolve("header");
        },
        onTrailer: () => {
          trailerCallbacks++;
          firstResponseEffect.resolve("trailer");
        },
      }),
    });
    const earlierCalls = fixture.observations.calls.length;

    parents.push(lateParent);

    const lateIterator = lateStream
      .open(create(ServiceAll.method.serverStream.input, { value: "C" }), {
        abortSignal: lateParent.signal,
        graph: graph.id,
        key: storeKey("native-stream:cancelled-opening"),
        reportGap: () => undefined,
      })
      [Symbol.asyncIterator]();

    iterators.push(lateIterator);

    const lateFailure = captureFailure(lateIterator.next());

    pendingCalls.push(lateFailure);
    void lateFailure.catch(() => undefined);

    try {
      const nativeSignal = await Promise.race([
        heldResponse.promise,
        lateFailure.then((cause) => {
          throw cause;
        }),
      ]);

      lateParent.abort(lateCause);

      assert.equal(nativeSignal.aborted, true);
      assert.equal(nativeSignal.reason, lateCause);

      const close = lateIterator.return;

      assert.ok(close);

      const returning = close.call(lateIterator);
      let returnSettled = false;

      pendingCalls.push(returning);
      void returning.then(
        () => {
          returnSettled = true;
        },
        () => {
          returnSettled = true;
        },
      );
      releaseResponse.resolve(undefined);

      assert.equal(
        await Promise.race([firstResponseEffect.promise, lateFailure.then(() => "settled")]),
        "return",
      );
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      assert.equal(returnSettled, false, "Stream teardown must wait for the original return");
      assert.equal(originalReturned, false);

      releaseReturn.resolve(undefined);

      assert.equal(await lateFailure, lateCause);
      assert.equal((await returning).done, true);
      assert.equal(originalReturned, true);
      assert.equal(acquisitions, 1);
      assert.equal(returnLookups, 1);
      assert.equal(returns, 1);
      assert.equal(headerReads, 0);
      assert.equal(headerCallbacks, 0);
      assert.equal(trailerCallbacks, 0);
      assert.equal(pulls, 0);

      const lateCall = callFor(fixture.observations.calls.slice(earlierCalls), streamPath, frame.c);

      assert.deepEqual(hex(lateCall.responseFrames), [frame.int32Fifteen]);
      cancelledOpening = lateCall;
      checks.push("cancelled-opening-returns-original-response");
    } finally {
      lateParent.abort(lateCause);
      releaseResponse.resolve(undefined);
      releaseReturn.resolve(undefined);
    }

    assert.equal(fixture.observations.calls.length, 10);

    for (const call of fixture.observations.calls) {
      assert.equal(call.requestError, undefined);

      // Connect-Node 2.2.0 uses reset 2 for deadlines, which Node reports as a stream error.
      if (call === deadlineCall) {
        assert.equal(call.streamErrors?.length, 1);

        assert.deepEqual(call.streamErrorEvents, [
          {
            code: "ERR_HTTP2_STREAM_ERROR",
            rstCode: 2,
            http2StreamId: deadlineCall.http2StreamId,
          },
        ]);
      } else if (call !== cancelledOpening) {
        assert.deepEqual(call.streamErrors ?? [], []);

        assert.deepEqual(call.streamErrorEvents, []);
      }
    }

    assert.deepEqual(fixture.observations.serverErrors, []);

    const boundGraph = createGraph({ contract });

    graphs.push(boundGraph);

    const imported = withAeolia(boundGraph, contract);
    const domModule = import.meta.resolve("happy-dom");
    const { Window } = await import(domModule);
    const window = new Window({ url: "https://grpc-bound.test/" });
    let application: ReturnType<typeof mount> | undefined;
    const bindings: { query?: ReturnType<typeof imported.query> } = {};

    try {
      const Consumer = defineComponent((owner) => {
        const api = bindImported(owner, imported) as typeof imported;
        const current = api.query(create(ServiceAll.method.unary.input, { value: "Q" }));

        bindings.query = current;

        return text(owner, () => current.value()?.value ?? "pending");
      });
      const previousCalls = fixture.observations.calls.length;

      application = mount(window.document.body as unknown as Element, Consumer, {});

      const actualQuery = bindings.query;

      assert.ok(actualQuery, "The mounted component must bind the gRPC query");

      await actualQuery.ready;
      await application.settled();

      assert.equal(actualQuery.value()?.value, 9);
      assert.equal(window.document.body.textContent, "9");

      const boundCalls = fixture.observations.calls.slice(previousCalls);

      assert.equal(boundCalls.length, 1);
      assert.equal(boundCalls[0]!.path, unaryPath);
      assert.deepEqual(hex(boundCalls[0]!.requestFrames), [frame.q]);
      assert.deepEqual(hex(boundCalls[0]!.responseFrames), [frame.int32Nine]);
      assert.equal(readHeader(boundCalls[0]!.responseTrailers, "grpc-status"), "0");

      await application.dispose();
      application = undefined;

      assert.equal(window.document.body.textContent, "");
      assert.throws(() => actualQuery.value());
      assert.deepEqual(fixture.observations.serverErrors, []);

      checks.push("hesperia-owned-query");
    } finally {
      try {
        await application?.dispose();
      } finally {
        window.close();
      }
    }

    channel = await exerciseInstalledChannel(channelPeerPath, pendingCalls);
    checks.push(
      "hesperia-owned-client-streaming-channel",
      "channel-shared-standalone",
      "channel-foreign-member-before-key",
      "channel-sibling-during-cleanup",
    );
  } catch (error) {
    scenarioFailed = true;
    scenarioError = error;
  }

  try {
    refreshWaitController.abort(new Error("scenario cleanup"));
  } catch (error) {
    cleanupErrors.push(error);
  }

  for (const parent of parents) {
    try {
      parent.abort();
    } catch (error) {
      cleanupErrors.push(error);
    }
  }

  for (const iterator of iterators) {
    try {
      const close = iterator.return?.();

      if (close !== undefined) {
        pendingCalls.push(close);

        void close.catch(() => undefined);
      }
    } catch (error) {
      cleanupErrors.push(error);
    }
  }

  for (const currentGraph of graphs) {
    try {
      currentGraph.dispose();
    } catch (error) {
      cleanupErrors.push(error);
    }
  }

  // Connect aborts the session with CANCEL. Let the peer finish its graceful GOAWAY first.
  try {
    await fixture.close();

    if (!scenarioFailed) {
      const call = cancelledOpening;

      assert.ok(call);

      // The late abort uses a plain Error. Connect-Node 2.2.0 sends INTERNAL_ERROR
      // for that reason, and the peer can observe the reset after iterator return.
      assert.equal(call.requestError, undefined);
      assert.equal(call.closeCode, 2);
      assert.equal(call.streamErrors?.length, 1);
      assert.deepEqual(call.streamErrorEvents, [
        {
          code: "ERR_HTTP2_STREAM_ERROR",
          rstCode: 2,
          http2StreamId: call.http2StreamId,
        },
      ]);
      assert.deepEqual(
        fixture.observations.events
          .filter((event) => event.name === "stream-cancelled" && event.callId === call.id)
          .map((event) => event.closeCode),
        [2],
      );
    }
  } catch (error) {
    cleanupErrors.push(error);
  }

  if (sessionManager !== undefined) {
    try {
      sessionManager.abort();
    } catch (error) {
      cleanupErrors.push(error);
    }

    try {
      const clientSessionState = sessionManager.state();

      assert.equal(clientSessionState, "closed");
    } catch (error) {
      cleanupErrors.push(error);
    }
  }

  try {
    await settleWithin(pendingCalls, 5_000);
  } catch (error) {
    cleanupErrors.push(error);
  }

  if (scenarioFailed || cleanupErrors.length > 0) {
    const failures = scenarioFailed ? [scenarioError, ...cleanupErrors] : cleanupErrors;

    throw new AggregateError(failures, "Native gRPC scenario or cleanup failed");
  }

  process.stdout.write(
    `${JSON.stringify({
      event: "completed",
      nodeVersion: process.versions.node,
      nodeExecutable: process.execPath,
      clientSessionState: sessionManager?.state() ?? "not-created",
      serverCleanup: "complete",
      checks,
      channel,
      moduleResolutions,
      observations: {
        calls: fixture.observations.calls.map((call) => ({
          callId: call.id,
          http2StreamId: call.http2StreamId,
          path: call.path,
          requestFrames: call.requestFrames,
          responseFrames: call.responseFrames,
          requestHeaders: call.requestHeaders,
          responseHeaders: call.responseHeaders,
          responseTrailers: call.responseTrailers,
          closeCode: call.closeCode ?? null,
          requestError: call.requestError ?? null,
          streamErrors: call.streamErrors ?? [],
          streamErrorEvents: call.streamErrorEvents,
        })),
        events: fixture.observations.events,
        serverErrors: fixture.observations.serverErrors,
      },
    })}\n`,
  );
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
