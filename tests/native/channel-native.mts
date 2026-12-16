import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { create } from "@bufbuild/protobuf";
import {
  Code,
  ConnectError,
  type Interceptor,
  type StreamResponse,
  type Transport,
} from "@connectrpc/connect";
import { Http2SessionManager } from "@connectrpc/connect-node";
import { grpcMutation, grpcQuery, grpcStream } from "@hesperia/grpc";
import { createGrpcTransport, nativeGrpcChannel } from "@hesperia/grpc/native";
import { createDataApplication } from "hesperia";
import { bindChannel } from "hesperia/aeolia";
import { createGraph, defineContract, Fault, subscribe, type Readable } from "aeolia";
import { ServiceAll } from "./fixtures/grpc/service-all_pb.ts";

type Opening = {
  readonly label:
    | "public-a"
    | "public-b"
    | "public-c"
    | "held"
    | "held-null"
    | "backpressure"
    | "default-capacity"
    | "deadline-before-handoff"
    | "native-error"
    | "success"
    | "zero-responses"
    | "two-responses";
};

type RequestFrame = string | { readonly byteLength: number; readonly sha256: string };

type PeerEvent = {
  readonly name: string;
  readonly label: string;
  readonly path: string;
  readonly closeCode?: number;
  readonly requestFrames?: readonly RequestFrame[];
};

type PeerCall = {
  readonly label: string;
  readonly path: string;
  readonly requestHeaders: readonly (readonly [string, string])[];
  readonly requestFrames: readonly RequestFrame[];
  readonly requestBytesReceived: number;
  readonly responseFrames: readonly string[];
  readonly responseTrailers: readonly (readonly [string, string])[];
  readonly closeCode?: number;
  readonly requestErrors: readonly string[];
};

type Peer = {
  readonly baseUrl: string;
  readonly observations: {
    readonly calls: readonly PeerCall[];
    readonly events: readonly PeerEvent[];
    readonly serverErrors: readonly string[];
  };
  readonly waitForEvent: (name: string, label: string, timeoutMs?: number) => Promise<PeerEvent>;
  readonly resumeRequest: (label: string) => void;
  readonly releaseTerminal: (label: string) => void;
  readonly writeHeldResponse: () => void;
  readonly close: () => Promise<void>;
};

const runtimeVersion = "22.23.2";
const waitBoundMs = 8_000;
const requestFirst = "00000000070a056669727374";
const requestSecond = "00000000080a067365636f6e64";
const requestKept = "00000000060a046b657074";
const requestNext = "00000000060a046e657874";
const requestNew = "00000000050a036e6577";
const requestHeld = "00000000060a0468656c64";

function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((fulfill) => {
    resolve = fulfill;
  });

  return { promise, resolve };
}

function emit(record: object): void {
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

function failureOf(action: () => unknown): unknown {
  try {
    action();
  } catch (cause) {
    return cause;
  }

  throw new Error("Expected a public channel operation to refuse this input");
}

async function within<T>(promise: PromiseLike<T>, description: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out: ${description}`)), waitBoundMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function waitFor<T>(
  source: Readable<T>,
  predicate: (value: T) => boolean,
  description: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let stop: (() => void) | undefined;
    let matched: { readonly value: T } | undefined;
    let settled = false;
    const timer = setTimeout(
      () => finish({ cause: new Error(`Timed out observing ${description}`) }),
      waitBoundMs,
    );
    const finish = (failure?: { readonly cause: unknown }): void => {
      if (settled) return;

      settled = true;

      clearTimeout(timer);

      try {
        stop?.();
      } catch (cause) {
        reject(cause);

        return;
      }

      if (failure) reject(failure.cause);
      else resolve(matched!.value);
    };

    try {
      stop = subscribe(source, (value) => {
        if (settled) return;

        try {
          if (!predicate(value)) return;

          matched = { value };

          if (stop) finish();
        } catch (cause) {
          finish({ cause });
        }
      });

      if (matched) finish();
      else if (settled) stop();
    } catch (cause) {
      finish({ cause });
    }
  });
}

async function main(): Promise<void> {
  assert.equal(process.versions.node, runtimeVersion, "Use the selected native Node runtime");

  const serverPath = process.argv[2];
  const outputRoot = process.argv[3];

  if (serverPath === undefined || !isAbsolute(serverPath)) {
    throw new Error("Pass the absolute raw HTTP/2 peer fixture path");
  }

  if (outputRoot === undefined || !isAbsolute(outputRoot)) {
    throw new Error("Pass the absolute fresh compiled-package output root");
  }

  const serverModule = (await import(pathToFileURL(serverPath).href)) as {
    startGrpcChannelServerFixture: () => Promise<Peer>;
  };
  const peer = await serverModule.startGrpcChannelServerFixture();
  const lifetimes: AbortController[] = [];
  const graphs: Array<{ dispose(): void }> = [];
  const checks: string[] = [];
  const diagnostics: unknown[] = [];
  const metadataLabels: string[] = [];
  const nativeCallbackEvents: string[] = [];
  const clientStreamMetadataLabels: string[] = [];
  const closedRequests: string[] = [];
  const cleanup: Array<() => void> = [];
  const cleanupFailures: unknown[] = [];
  const retainedResponseMessages = new WeakMap<Headers, StreamResponse["message"]>();
  const lateOpening = {
    response: deferred<AbortSignal>(),
    handoff: deferred<void>(),
    originalReturn: deferred<
      { readonly completion: PromiseLike<unknown> } | { readonly cause: unknown }
    >(),
    releaseReturn: deferred<void>(),
    returned: deferred<void>(),
    acquisitions: 0,
    pulls: 0,
    returnLookups: 0,
    returns: 0,
  };
  const heldOptionsEntered = deferred<void>();
  const heldResponseCaptured = deferred<void>();
  const releaseHeldResponse = deferred<void>();
  const heldIteratorReturned = deferred<void>();
  let latePayloadReads = 0;
  const nullReasonOptionsEntered = deferred<void>();
  const postHandoffObserved = deferred<void>();
  const postHandoffReason = new Error("Cancel after the Connect request takes its value");
  let cancelPostHandoffSend: ((reason: unknown) => void) | undefined;
  let postHandoffSendSeen = false;
  let heldSignal: AbortSignal | undefined;
  let nullReasonSignal: AbortSignal | undefined;
  let nativeErrorHeaderIncludesBoth = false;
  let nativeErrorTrailerCalled = false;
  const nativeErrorObservation: { failure?: { readonly cause: unknown } } = {};
  let scenarioFailure: { readonly cause: unknown } | undefined;
  let joinOpeningRetirement: (() => Promise<void>) | undefined;
  let completed: Record<string, unknown> | undefined;
  let capacitySemantics: Record<string, unknown> | undefined;
  let defaultCapacitySemantics: Record<string, unknown> | undefined;
  let clientStreamSemantics: Record<string, unknown> | undefined;
  let transportManagerStateAfterCleanup: string | undefined;
  let keyCalls = 0;
  let clientStreamKeyCalls = 0;
  let foreignKeyCalls = 0;

  emit({
    event: "server-ready",
    nodeVersion: process.versions.node,
    nodeExecutable: process.execPath,
    baseUrl: peer.baseUrl,
  });

  try {
    const application = createDataApplication();
    const sessionManager = new Http2SessionManager(peer.baseUrl);

    cleanup.push(() => {
      sessionManager.abort();

      transportManagerStateAfterCleanup = sessionManager.state();

      assert.equal(transportManagerStateAfterCleanup, "closed");
    });

    const cancelAfterHandoff: Interceptor = (next) => async (request) => {
      if (
        !request.stream ||
        request.method.methodKind !== "bidi_streaming" ||
        request.header.get("x-fixture-case") !== "backpressure"
      ) {
        return next(request);
      }

      const source = request.message;
      const forwarded = (async function* () {
        for await (const message of source) {
          const value = (message as unknown as { readonly value?: unknown }).value;

          if (value === "h") {
            if (!cancelPostHandoffSend) {
              throw new Error("The public send handle was not ready at Connect handoff");
            }

            postHandoffSendSeen = true;
            postHandoffObserved.resolve(undefined);
            cancelPostHandoffSend(postHandoffReason);
          }

          yield message;
        }
      })();

      return next({ ...request, message: forwarded });
    };
    const observeNativeError: Interceptor = (next) => async (request) => {
      if (!request.stream || request.header.get("x-fixture-case") !== "native-error") {
        return next(request);
      }

      try {
        const response = await next(request);

        if (!response.stream) return response;

        const source = response.message;
        const observed = (async function* () {
          try {
            for await (const message of source) yield message;
          } catch (cause) {
            nativeErrorObservation.failure = { cause };

            throw cause;
          }
        })();

        return { ...response, message: observed };
      } catch (cause) {
        nativeErrorObservation.failure = { cause };

        throw cause;
      }
    };
    const holdLateResponse: Interceptor = (next) => async (request) => {
      if (!request.stream || request.header.get("x-fixture-case") !== "held") return next(request);

      const response = await next(request);

      if (!response.stream) return response;

      const source = response.message;

      retainedResponseMessages.set(response.header, {
        [Symbol.asyncIterator]() {
          const iterator = source[Symbol.asyncIterator]();
          let received = 0;

          return {
            async next() {
              const result = await iterator.next();

              if (result.done || ++received !== 2) return result;

              const payload = result.value;

              assert.equal((payload as { readonly value?: unknown }).value, 8);
              heldResponseCaptured.resolve(undefined);
              await releaseHeldResponse.promise;

              return {
                done: false as const,
                get value() {
                  latePayloadReads++;
                  return payload;
                },
              };
            },
            async return() {
              const close = iterator.return;

              assert.ok(close);

              const result = await close.call(iterator);

              heldIteratorReturned.resolve(undefined);
              return result;
            },
          };
        },
      });

      return response;
    };

    const holdBeforeIterator: Interceptor = (next) => async (request) => {
      if (!request.stream || request.header.get("x-fixture-case") !== "held-opening")
        return next(request);

      const response = await next(request);

      if (!response.stream) throw new Error("The held opening did not return a stream");

      retainedResponseMessages.set(response.header, {
        [Symbol.asyncIterator]() {
          lateOpening.acquisitions++;

          const iterator = response.message[Symbol.asyncIterator]();

          return {
            next() {
              lateOpening.pulls++;

              return iterator.next();
            },
            get return() {
              if (++lateOpening.returnLookups !== 1)
                throw new Error("Read the retained Connect iterator return more than once");

              return async () => {
                lateOpening.returns++;

                try {
                  const close = iterator.return;

                  if (close === undefined)
                    throw new Error("The actual Connect response had no iterator return");

                  const completion = close.call(iterator);

                  lateOpening.originalReturn.resolve({ completion });

                  const result = await completion;

                  await lateOpening.releaseReturn.promise;

                  lateOpening.returned.resolve(undefined);

                  return result;
                } catch (cause) {
                  lateOpening.originalReturn.resolve({ cause });

                  throw cause;
                }
              };
            },
          };
        },
      });
      lateOpening.response.resolve(request.signal);
      await lateOpening.handoff.promise;

      return response;
    };

    cleanup.push(() => releaseHeldResponse.resolve(undefined));
    cleanup.push(() => lateOpening.handoff.resolve(undefined));
    cleanup.push(() => lateOpening.releaseReturn.resolve(undefined));

    const connect = createGrpcTransport({
      baseUrl: peer.baseUrl,
      sessionManager,
      interceptors: [cancelAfterHandoff, observeNativeError, holdLateResponse, holdBeforeIterator],
    });
    const transport: Transport = {
      ...connect,
      async stream(method, signal, timeout, headers, input, contextValues) {
        const response = await connect.stream(
          method,
          signal,
          timeout,
          headers,
          input,
          contextValues,
        );
        const message = retainedResponseMessages.get(response.header) as
          | typeof response.message
          | undefined;

        if (!message) return response;

        // Connect-Node omits return from its outer iterator, including when an interceptor supplied it.
        retainedResponseMessages.delete(response.header);
        return { ...response, message };
      },
    };
    const lifetimeA = new AbortController();
    const lifetimeB = new AbortController();
    const lifetimeC = new AbortController();
    const negativeLifetime = new AbortController();

    lifetimes.push(lifetimeA, lifetimeB, lifetimeC, negativeLifetime);

    const declaration = nativeGrpcChannel(ServiceAll.method.bidi, {
      transport,
      key: function (this: unknown, _opening: Opening) {
        assert.equal(this, undefined);

        keyCalls++;

        return "same-public-channel";
      },
      nativeOptions: (opening: Opening, context: { readonly abortSignal: AbortSignal }) => {
        metadataLabels.push(opening.label);

        if (opening.label === "held") {
          heldSignal = context.abortSignal;
          heldOptionsEntered.resolve(undefined);
        }

        return {
          headers: { "x-fixture-case": opening.label },
          onHeader: () => nativeCallbackEvents.push(`${opening.label}:header`),
          onTrailer: () => nativeCallbackEvents.push(`${opening.label}:trailer`),
        };
      },
    });
    const foreignDeclaration = nativeGrpcChannel(ServiceAll.method.bidi, {
      transport,
      key: (_opening: Opening) => {
        foreignKeyCalls++;

        return "same-public-channel";
      },
    });
    const capacityDeclaration = nativeGrpcChannel(ServiceAll.method.bidi, {
      transport,
      key: (_opening: Opening) => "shared-backpressure-channel",
      nativeOptions: (opening: Opening) => ({ headers: { "x-fixture-case": opening.label } }),
      maxPendingSends: 2,
    });
    const defaultCapacityDeclaration = nativeGrpcChannel(ServiceAll.method.bidi, {
      transport,
      key: (opening: Opening) => opening.label,
      nativeOptions: (opening: Opening) => ({ headers: { "x-fixture-case": opening.label } }),
    });
    const nullReasonDeclaration = nativeGrpcChannel(ServiceAll.method.bidi, {
      transport,
      key: (_opening: Opening) => "null-reason-channel",
      nativeOptions: (_opening: Opening, context: { readonly abortSignal: AbortSignal }) => {
        nullReasonSignal = context.abortSignal;
        nullReasonOptionsEntered.resolve(undefined);

        return { headers: { "x-fixture-case": "held-null" } };
      },
    });
    const nativeErrorDeclaration = nativeGrpcChannel(ServiceAll.method.bidi, {
      transport,
      key: (_opening: Opening) => "native-error-channel",
      nativeOptions: () => ({
        headers: { "x-fixture-case": "native-error" },
        onHeader: (headers) => {
          const value = headers.get("x-fixture-head") ?? "";

          nativeErrorHeaderIncludesBoth =
            value.includes("error-head-one") && value.includes("error-head-two");
        },
        onTrailer: () => {
          nativeErrorTrailerCalled = true;
        },
      }),
    });
    const clientStreamDeclaration = nativeGrpcChannel(ServiceAll.method.clientStream, {
      transport,
      key: (opening: Opening) => {
        clientStreamKeyCalls++;

        return opening.label;
      },
      nativeOptions: (opening: Opening) => {
        clientStreamMetadataLabels.push(opening.label);

        return { headers: { "x-fixture-case": opening.label } };
      },
    });
    const unaryQueryDeclaration = grpcQuery({
      name: "public-channel-native.unary-query",
      key: () => "public-channel-native/unary-query",
      transport,
      method: ServiceAll.method.unary,
      nativeOptions: () => ({ headers: { "x-fixture-case": "unary-query" } }),
    });
    const unaryMutationDeclaration = grpcMutation({
      name: "public-channel-native.unary-mutation",
      affects: [],
      transport,
      method: ServiceAll.method.unary,
      nativeOptions: () => ({ headers: { "x-fixture-case": "unary-mutation" } }),
    });
    const serverStreamDeclaration = grpcStream({
      name: "public-channel-native.server-stream",
      key: () => "public-channel-native/server-stream",
      transport,
      method: ServiceAll.method.serverStream,
      nativeOptions: () => ({ headers: { "x-fixture-case": "server-success" } }),
    });
    const serverStreamErrorDeclaration = grpcStream({
      name: "public-channel-native.server-stream-error",
      key: () => "public-channel-native/server-stream-error",
      transport,
      method: ServiceAll.method.serverStream,
      nativeOptions: () => ({ headers: { "x-fixture-case": "server-late-error" } }),
    });
    const contract = defineContract({
      namespace: "public-channel-native",
      operations: {
        room: declaration,
        clientStream: clientStreamDeclaration,
        unaryQuery: unaryQueryDeclaration,
        unaryMutation: unaryMutationDeclaration,
        serverStream: serverStreamDeclaration,
        serverStreamError: serverStreamErrorDeclaration,
      },
    });
    const capacityContract = defineContract({
      namespace: "public-channel-native-capacity",
      operations: { capacity: capacityDeclaration },
    });
    const defaultCapacityContract = defineContract({
      namespace: "public-channel-native-default-capacity",
      operations: { capacity: defaultCapacityDeclaration },
    });
    const nullReasonContract = defineContract({
      namespace: "public-channel-native-null-reason",
      operations: { room: nullReasonDeclaration },
    });
    const nativeErrorContract = defineContract({
      namespace: "public-channel-native-error",
      operations: { room: nativeErrorDeclaration },
    });
    const foreignContract = defineContract({
      namespace: "public-channel-native-foreign",
      operations: { room: foreignDeclaration },
    });
    const graph = createGraph({ contract, onUnobservedFault: (cause) => diagnostics.push(cause) });

    graphs.push(graph);

    const capacityGraph = createGraph({
      contract: capacityContract,
      onUnobservedFault: (cause) => diagnostics.push(cause),
    });

    graphs.push(capacityGraph);

    const defaultCapacityGraph = createGraph({
      contract: defaultCapacityContract,
      onUnobservedFault: (cause) => diagnostics.push(cause),
    });

    graphs.push(defaultCapacityGraph);

    const nullReasonGraph = createGraph({
      contract: nullReasonContract,
      onUnobservedFault: (cause) => diagnostics.push(cause),
    });

    graphs.push(nullReasonGraph);

    const nativeErrorGraph = createGraph({
      contract: nativeErrorContract,
      onUnobservedFault: (cause) => diagnostics.push(cause),
    });

    graphs.push(nativeErrorGraph);

    const foreignGraph = createGraph({
      contract: foreignContract,
      onUnobservedFault: (cause) => diagnostics.push(cause),
    });

    graphs.push(foreignGraph);

    const context = (lifetime: AbortController) => ({
      application,
      security: { kind: "none" as const },
      lifetime: lifetime.signal,
    });

    assert.equal(keyCalls, 0);
    assert.equal(clientStreamKeyCalls, 0);
    assert.equal(foreignKeyCalls, 0);
    assert.deepEqual(metadataLabels, []);
    const callsBeforeAcquisition = peer.observations.calls;

    assert.deepEqual(callsBeforeAcquisition, []);

    checks.push("inert-public-declaration");

    const rawDenial = failureOf(() =>
      graph.api.room.incoming({
        opening: { label: "public-a" },
        operation: Object.freeze({}),
      }),
    );

    assert.ok(rawDenial instanceof TypeError || rawDenial instanceof Fault);

    if (rawDenial instanceof Fault) assert.equal(rawDenial.kind, "contract");

    assert.throws(
      () =>
        bindChannel(
          foreignGraph,
          contract,
          declaration,
          { label: "public-a" },
          context(negativeLifetime),
        ),
      TypeError,
    );
    assert.throws(
      () =>
        bindChannel(
          graph,
          foreignContract,
          foreignDeclaration,
          { label: "public-a" },
          context(negativeLifetime),
        ),
      TypeError,
    );
    assert.equal(keyCalls, 0);
    assert.equal(foreignKeyCalls, 0);
    assert.deepEqual(metadataLabels, []);
    const callsAfterRejectedAcquisitions = peer.observations.calls;

    assert.deepEqual(callsAfterRejectedAcquisitions, []);

    for (const diagnostic of diagnostics) assert.equal(diagnostic, rawDenial);

    diagnostics.length = 0;

    negativeLifetime.abort(new Error("Invalid public acquisitions have ended"));

    checks.push("raw-and-crossed-member-refusal");

    const first = bindChannel(
      graph,
      contract,
      declaration,
      { label: "public-a" },
      context(lifetimeA),
    );
    const sibling = bindChannel(
      graph,
      contract,
      declaration,
      { label: "public-a" },
      context(lifetimeB),
    );
    const history = sibling.project({ kind: "accumulate", max: 4 });

    cleanup.push(
      () => first.close(),
      () => sibling.close(),
      () => history.close(),
    );

    let firstTerminalSettled = false;
    let siblingTerminalSettled = false;
    const firstTerminal = Promise.resolve(first).then((value) => {
      firstTerminalSettled = true;

      return value;
    });
    const siblingTerminal = Promise.resolve(sibling).then((value) => {
      siblingTerminalSettled = true;

      return value;
    });

    void firstTerminal.catch(() => undefined);
    void siblingTerminal.catch(() => undefined);

    await Promise.all([
      waitFor(first.value, (value) => value?.value === 7, "first public view's server-first value"),
      waitFor(sibling.value, (value) => value?.value === 7, "sibling server-first value"),
      waitFor(history.value, (value) => value.length === 1, "public projection's first emission"),
    ]);

    assert.equal(first.key, sibling.key);
    assert.equal(first.graph, graph.id);
    assert.equal(sibling.graph, graph.id);
    assert.equal(keyCalls, 2);
    assert.deepEqual(metadataLabels, ["public-a"]);
    assert.equal(peer.observations.calls.length, 1);
    assert.deepEqual(nativeCallbackEvents, ["public-a:header"]);
    assert.deepEqual(
      history.value.get().map((value) => value.value),
      [7],
    );

    checks.push("shared-public-operation");

    const firstSend = first.send(create(ServiceAll.method.bidi.input, { value: "first" }));
    const siblingSend = sibling.send(create(ServiceAll.method.bidi.input, { value: "second" }));

    assert.ok(firstSend instanceof Promise);
    assert.ok(siblingSend instanceof Promise);
    assert.notEqual(firstSend, siblingSend);
    assert.notEqual(firstSend.id, siblingSend.id);
    assert.notEqual(firstSend.signal, siblingSend.signal);
    assert.deepEqual(
      await within(Promise.all([firstSend, siblingSend]), "independent public sends"),
      [undefined, undefined],
    );
    assert.equal(firstSend.signal.aborted, false);
    assert.equal(siblingSend.signal.aborted, false);

    checks.push("independent-public-sends");

    const departed = new Error("The first public caller left");

    lifetimeA.abort(departed);

    assert.equal(
      failureOf(() => first.value.get()),
      departed,
    );
    assert.equal(
      failureOf(() => first.send(create(ServiceAll.method.bidi.input, { value: "denied" }))),
      departed,
    );
    assert.equal(sibling.value.get()?.value, 7);
    assert.equal(sibling.available.get(), true);

    await within(
      sibling.send(create(ServiceAll.method.bidi.input, { value: "kept" })),
      "sibling send after first lifetime abort",
    );

    assert.equal(peer.observations.calls.length, 1);
    assert.deepEqual(metadataLabels, ["public-a"]);

    checks.push("sibling-lifetime-isolation");

    const finished = sibling.finish();

    assert.equal(sibling.finish(), finished);

    await within(finished, "shared writable finish");

    const ended = await peer.waitForEvent("request-ended", "public-a", waitBoundMs);

    assert.deepEqual(ended.requestFrames, [requestFirst, requestSecond, requestKept]);
    assert.equal(firstTerminalSettled, false);
    assert.equal(siblingTerminalSettled, false);
    assert.equal(sibling.value.get()?.value, 7);

    checks.push("finish-before-native-terminal");

    peer.releaseTerminal("public-a");

    const oldResult = await within(siblingTerminal, "original public operation terminal");

    assert.equal(oldResult, undefined);
    assert.equal(sibling.value.get()?.value, 8);
    assert.equal(sibling.available.get(), true);
    assert.equal(sibling.status.get(), "closed");
    assert.deepEqual(nativeCallbackEvents, ["public-a:header", "public-a:trailer"]);

    const successor = bindChannel(
      graph,
      contract,
      declaration,
      { label: "public-b" },
      context(lifetimeC),
    );
    const successorHistory = successor.project({ kind: "accumulate", max: 4 });

    cleanup.push(
      () => successor.close(),
      () => successorHistory.close(),
    );

    assert.equal(await within(firstTerminal, "departed view's original terminal"), undefined);

    await Promise.all([
      waitFor(successor.value, (value) => value?.value === 0, "same-key successor's first value"),
      waitFor(
        successorHistory.value,
        (value) => value.length === 1,
        "successor projection's first emission",
      ),
    ]);

    assert.equal(successor.key, sibling.key);
    assert.equal(successor.graph, sibling.graph);
    assert.equal(successor.available.get(), true);
    assert.equal(sibling.value.get()?.value, 8);
    assert.equal(sibling.available.get(), true);
    assert.deepEqual(
      history.value.get().map((value) => value.value),
      [7, 8],
    );
    assert.deepEqual(
      successorHistory.value.get().map((value) => value.value),
      [0],
    );
    assert.equal(
      await within(Promise.resolve(sibling), "old then while successor terminal is held"),
      undefined,
    );
    assert.equal(keyCalls, 3);
    assert.deepEqual(metadataLabels, ["public-a", "public-b"]);
    assert.equal(peer.observations.calls.length, 2);
    assert.deepEqual(nativeCallbackEvents, [
      "public-a:header",
      "public-a:trailer",
      "public-b:header",
    ]);

    await within(
      successor.send(create(ServiceAll.method.bidi.input, { value: "next" })),
      "successor public send",
    );
    await within(successor.finish(), "successor writable finish");

    const successorEnded = await peer.waitForEvent("request-ended", "public-b", waitBoundMs);

    assert.deepEqual(successorEnded.requestFrames, [requestNext]);
    assert.equal(successor.value.get()?.value, 0);

    peer.releaseTerminal("public-b");

    assert.equal(await within(Promise.resolve(successor), "successor native terminal"), undefined);
    assert.equal(successor.value.get()?.value, 7);
    assert.equal(successor.available.get(), true);
    assert.equal(successor.status.get(), "closed");
    assert.equal(sibling.value.get()?.value, 8);
    assert.equal(sibling.available.get(), true);
    assert.deepEqual(
      history.value.get().map((value) => value.value),
      [7, 8],
    );
    assert.deepEqual(
      successorHistory.value.get().map((value) => value.value),
      [0, 7],
    );
    assert.equal(sibling.error.get(), undefined);
    assert.equal(successor.error.get(), undefined);
    assert.deepEqual<unknown[]>(diagnostics, []);
    assert.deepEqual(nativeCallbackEvents, [
      "public-a:header",
      "public-a:trailer",
      "public-b:header",
      "public-b:trailer",
    ]);

    checks.push("fixed-terminal-capture-across-successor");

    completed = {
      keyCalls,
      foreignKeyCalls,
      metadataLabels,
      nativeCallbackEvents,
      firstSendIds: [firstSend.id, siblingSend.id],
      oldTerminal: "void",
      successorTerminal: "void",
      oldValue: sibling.value.get()?.value,
      oldAvailable: sibling.available.get(),
      successorValue: successor.value.get()?.value,
      successorAvailable: successor.available.get(),
      oldProjection: history.value.get().map((value) => value.value),
      successorProjection: successorHistory.value.get().map((value) => value.value),
      rawDenial: rawDenial instanceof Fault ? rawDenial.kind : "TypeError",
    };

    history.close();
    successorHistory.close();
    first.close();
    sibling.close();
    successor.close();
    lifetimeB.abort(new Error("The old public sibling lifetime ended"));
    lifetimeC.abort(new Error("The old public successor lifetime ended"));

    for (const label of ["public-a", "public-b"]) {
      const closed = await peer.waitForEvent("request-closed", label, waitBoundMs);

      assert.equal(closed.closeCode, 0);

      closedRequests.push(label);
    }

    const lifetimeD = new AbortController();
    const lifetimeE = new AbortController();

    lifetimes.push(lifetimeD, lifetimeE);

    const held = bindChannel(graph, contract, declaration, { label: "held" }, context(lifetimeD));

    cleanup.push(() => held.close());

    const heldTerminal = Promise.resolve(held).then(
      () => ({ status: "fulfilled" as const }),
      (cause: unknown) => ({ status: "rejected" as const, cause }),
    );

    await within(heldOptionsEntered.promise, "held operation's native options callback");
    await peer.waitForEvent("request-started", "held", waitBoundMs);
    await waitFor(held.value, (value) => value?.value === 7, "held live native response");
    assert.deepEqual(nativeCallbackEvents, [
      "public-a:header",
      "public-a:trailer",
      "public-b:header",
      "public-b:trailer",
      "held:header",
    ]);

    const heldSend = held.send(create(ServiceAll.method.bidi.input, { value: "held" }));

    await within(heldSend, "held public send");
    await within(held.finish(), "held public finish");

    const heldEnded = await peer.waitForEvent("request-ended", "held", waitBoundMs);

    assert.deepEqual(heldEnded.requestFrames, [requestHeld]);
    assert.equal(keyCalls, 4);
    assert.deepEqual(metadataLabels, ["public-a", "public-b", "held"]);
    assert.equal(peer.observations.calls.length, 3);

    peer.writeHeldResponse();
    await within(heldResponseCaptured.promise, "held channel's second HTTP/2 response");

    const transition: {
      outcome?: { readonly admitted: true } | { readonly admitted: false; readonly cause: unknown };
    } = {};
    const attemptDuringRevocation = (): void => {
      try {
        const unexpected = bindChannel(
          graph,
          contract,
          declaration,
          { label: "public-c" },
          context(lifetimeE),
        );

        cleanup.push(() => unexpected.close());

        transition.outcome = { admitted: true };
      } catch (cause) {
        transition.outcome = { admitted: false, cause };
      }
    };
    const lastDeparture = new Error("The last eligible public scope ended during a live call");

    lifetimeD.signal.addEventListener("abort", attemptDuringRevocation, { once: true });
    lifetimeD.abort(lastDeparture);
    lifetimeD.signal.removeEventListener("abort", attemptDuringRevocation);

    const reentrantAcquisition = transition.outcome;

    if (!reentrantAcquisition || reentrantAcquisition.admitted) {
      throw new Error("A fresh acquisition joined the old scope during last-lifetime revocation");
    }

    assert.ok(reentrantAcquisition.cause instanceof TypeError);
    assert.equal(keyCalls, 4);

    assert.equal(heldSignal?.aborted, true);
    assert.equal(heldSignal?.reason, lastDeparture);

    releaseHeldResponse.resolve(undefined);
    await within(heldIteratorReturned.promise, "held channel's original response iterator return");
    assert.equal(latePayloadReads, 0);
    checks.push("late-transport-message-discarded-during-cleanup");

    const heldRequestClosed = await peer.waitForEvent("request-closed", "held", waitBoundMs);

    closedRequests.push("held");
    assert.deepEqual(nativeCallbackEvents, [
      "public-a:header",
      "public-a:trailer",
      "public-b:header",
      "public-b:trailer",
      "held:header",
    ]);

    const heldOutcome = await within(heldTerminal, "last-scope terminal rejection for live call");

    if (heldOutcome.status !== "rejected") {
      throw new Error("The cancelled held operation fulfilled its public terminal");
    }

    assert.equal(heldOutcome.cause, lastDeparture);

    const replacement = bindChannel(
      graph,
      contract,
      declaration,
      { label: "public-c" },
      context(lifetimeE),
    );

    cleanup.push(() => replacement.close());

    assert.ok(heldOutcome.cause instanceof Error);
    assert.equal(
      failureOf(() => held.value.get()),
      lastDeparture,
    );
    assert.equal(
      failureOf(() => held.send(create(ServiceAll.method.bidi.input, { value: "denied" }))),
      lastDeparture,
    );

    checks.push("last-scope-cancellation-of-live-native-call");

    await waitFor(
      replacement.value,
      (value) => value?.value === 8,
      "replacement scope server-first value after old call retirement",
    );

    assert.equal(replacement.available.get(), true);
    assert.equal(keyCalls, 5);
    assert.deepEqual(metadataLabels, ["public-a", "public-b", "held", "public-c"]);
    assert.equal(peer.observations.calls.length, 4);
    assert.deepEqual(nativeCallbackEvents, [
      "public-a:header",
      "public-a:trailer",
      "public-b:header",
      "public-b:trailer",
      "held:header",
      "public-c:header",
    ]);

    await within(
      replacement.send(create(ServiceAll.method.bidi.input, { value: "new" })),
      "replacement scope send after old call retirement",
    );
    await within(replacement.finish(), "replacement scope writable finish");

    const replacementEnded = await peer.waitForEvent("request-ended", "public-c", waitBoundMs);

    assert.deepEqual(replacementEnded.requestFrames, [requestNew]);
    assert.equal(replacement.value.get()?.value, 8);

    peer.releaseTerminal("public-c");

    assert.equal(
      await within(Promise.resolve(replacement), "replacement scope native terminal"),
      undefined,
    );
    assert.equal(replacement.value.get()?.value, 7);
    assert.equal(replacement.available.get(), true);
    assert.equal(replacement.status.get(), "closed");
    assert.deepEqual(nativeCallbackEvents, [
      "public-a:header",
      "public-a:trailer",
      "public-b:header",
      "public-b:trailer",
      "held:header",
      "public-c:header",
      "public-c:trailer",
    ]);
    assert.equal(
      failureOf(() => held.value.get()),
      lastDeparture,
    );
    assert.equal(
      failureOf(() => held.send(create(ServiceAll.method.bidi.input, { value: "denied" }))),
      lastDeparture,
    );
    assert.deepEqual<unknown[]>(diagnostics, []);

    checks.push("replacement-scope-runs-after-old-call-retirement");

    const nullReasonLifetime = new AbortController();

    lifetimes.push(nullReasonLifetime);

    const nullReasonView = bindChannel(
      nullReasonGraph,
      nullReasonContract,
      nullReasonDeclaration,
      { label: "held-null" },
      context(nullReasonLifetime),
    );

    cleanup.push(() => nullReasonView.close());

    const nullReasonTerminal = Promise.resolve(nullReasonView).then(
      () => ({ status: "fulfilled" as const }),
      (cause: unknown) => ({ status: "rejected" as const, cause }),
    );

    await within(nullReasonOptionsEntered.promise, "null-reason native options callback");
    await peer.waitForEvent("request-started", "held-null", waitBoundMs);
    await waitFor(nullReasonView.value, (value) => value?.value === 7, "null-reason held response");

    await within(
      nullReasonView.send(create(ServiceAll.method.bidi.input, { value: "n" })),
      "last-scope null-reason public send",
    );
    await within(nullReasonView.finish(), "last-scope null-reason public finish");

    const nullReasonEnded = await peer.waitForEvent("request-ended", "held-null", waitBoundMs);

    assert.deepEqual(nullReasonEnded.requestFrames, ["00000000030a016e"]);

    nullReasonLifetime.abort(null);

    assert.equal(nullReasonSignal?.aborted, true);
    assert.equal(nullReasonSignal?.reason, null);

    const nullReasonOutcome = await within(
      nullReasonTerminal,
      "last-scope null-reason terminal rejection",
    );

    assert.equal(nullReasonOutcome.status, "rejected");

    if (nullReasonOutcome.status !== "rejected") {
      throw new Error("The last-scope null-reason operation fulfilled");
    }

    assert.equal(nullReasonOutcome.cause, null);
    assert.equal(
      failureOf(() => nullReasonView.value.get()),
      null,
    );

    const nullReasonClosed = await peer.waitForEvent("request-closed", "held-null", waitBoundMs);

    assert.equal(typeof nullReasonClosed.closeCode, "number");
    closedRequests.push("held-null");
    checks.push("last-scope-abort-null-preserves-observable-cause");

    const lifetimeF = new AbortController();
    const lifetimeG = new AbortController();

    lifetimes.push(lifetimeF, lifetimeG);

    const capacityFirst = bindChannel(
      capacityGraph,
      capacityContract,
      capacityDeclaration,
      { label: "backpressure" },
      context(lifetimeF),
    );
    const capacitySibling = bindChannel(
      capacityGraph,
      capacityContract,
      capacityDeclaration,
      { label: "backpressure" },
      context(lifetimeG),
    );

    cleanup.push(
      () => capacityFirst.close(),
      () => capacitySibling.close(),
    );

    assert.equal(capacityFirst.key, capacitySibling.key);
    assert.equal(capacityFirst.graph, capacitySibling.graph);
    assert.equal(capacityFirst.graph, capacityGraph.id);

    let largeSendSettled = false;
    let smallSendSettled = false;
    let capacityWaitSettled = false;
    const largeSend = capacityFirst.send(
      create(ServiceAll.method.bidi.input, { value: "x".repeat(700_000) }),
    );
    const smallSend = capacitySibling.send(create(ServiceAll.method.bidi.input, { value: "kept" }));

    void largeSend.then(
      () => {
        largeSendSettled = true;
      },
      () => {
        largeSendSettled = true;
      },
    );
    void smallSend.then(
      () => {
        smallSendSettled = true;
      },
      () => {
        smallSendSettled = true;
      },
    );

    const capacityWait = capacityFirst.waitForCapacity();

    void capacityWait.then(
      () => {
        capacityWaitSettled = true;
      },
      () => {
        capacityWaitSettled = true;
      },
    );

    const capacityRefusal = failureOf(() =>
      capacityFirst.send(create(ServiceAll.method.bidi.input, { value: "third" })),
    );

    assert.ok(capacityRefusal instanceof TypeError);
    assert.match(capacityRefusal.message, /Channel send capacity is exhausted/u);

    await peer.waitForEvent("request-started", "backpressure", waitBoundMs);

    peer.resumeRequest("backpressure");

    await within(
      Promise.all([largeSend, smallSend, capacityWait]),
      "shared send capacity release after the accepted sends transfer",
    );

    assert.equal(largeSendSettled, true);
    assert.equal(smallSendSettled, true);
    assert.equal(capacityWaitSettled, true);

    const successfulAliasBytes = Uint8Array.of(7);
    const successfulAliasInput = create(ServiceAll.method.bidi.input, { value: "s" });

    successfulAliasInput.$unknown = [{ no: 100, wireType: 0, data: successfulAliasBytes }];

    const successfulAliasSend = capacitySibling.send(successfulAliasInput);

    await within(successfulAliasSend, "send with retained protobuf byte alias");

    successfulAliasInput.value = "m";
    successfulAliasBytes[0] = 9;

    const postHandoffInput = create(ServiceAll.method.bidi.input, { value: "h" });
    const postHandoffSend = capacityFirst.send(postHandoffInput);

    cancelPostHandoffSend = (reason) => postHandoffSend.cancel(reason);

    const postHandoffOutcome = Promise.resolve(postHandoffSend).then(
      () => ({ status: "fulfilled" as const }),
      (cause: unknown) => ({ status: "rejected" as const, cause }),
    );
    const postHandoffResult = await within(postHandoffOutcome, "post-handoff send cancellation");

    assert.equal(postHandoffSendSeen, true);
    await within(postHandoffObserved.promise, "Connect request value handoff before cancellation");
    assert.equal(postHandoffResult.status, "fulfilled");
    assert.equal(postHandoffSend.signal.aborted, false);

    await within(capacityFirst.waitForCapacity(), "capacity before queued cancellation send");

    const queuedCancellationReason = new Error("Cancel before Connect consumes the send");
    const queuedInput = create(ServiceAll.method.bidi.input, { value: "not-delivered" });
    let queuedInputReads = 0;

    Object.defineProperty(queuedInput, "value", {
      configurable: true,
      enumerable: true,
      get() {
        queuedInputReads++;

        return "not-delivered";
      },
    });

    const queuedSend = capacityFirst.send(queuedInput);

    queuedSend.cancel(queuedCancellationReason);

    const queuedOutcome = await within(
      Promise.resolve(queuedSend).then(
        () => ({ status: "fulfilled" as const }),
        (cause: unknown) => ({ status: "rejected" as const, cause }),
      ),
      "queued individual send cancellation",
    );

    assert.equal(queuedOutcome.status, "rejected");

    if (queuedOutcome.status !== "rejected") {
      throw new Error("The queued cancelled send fulfilled");
    }

    assert.equal(queuedOutcome.cause, queuedCancellationReason);
    assert.equal(queuedSend.signal.aborted, true);
    assert.equal(queuedSend.signal.reason, queuedCancellationReason);
    assert.equal(queuedInputReads, 0);

    const reentrantCancellation = new AbortController();
    const reentrantCancellationReason = new Error("Cancel while encoding this individual send");
    const cancelledInput = create(ServiceAll.method.bidi.input, { value: "not-delivered" });
    const rejectedAliasBytes = Uint8Array.of(8);
    let cancelledInputReads = 0;

    cancelledInput.$unknown = [{ no: 101, wireType: 0, data: rejectedAliasBytes }];

    Object.defineProperty(cancelledInput, "value", {
      configurable: true,
      enumerable: true,
      get() {
        cancelledInputReads++;
        reentrantCancellation.abort(reentrantCancellationReason);

        return "cancelled";
      },
    });

    await within(capacityFirst.waitForCapacity(), "capacity before reentrant cancellation send");

    const cancelledSend = capacityFirst.send(cancelledInput, {
      signal: reentrantCancellation.signal,
    });
    const cancelledOutcome = Promise.resolve(cancelledSend).then(
      () => ({ status: "fulfilled" as const }),
      (cause: unknown) => ({ status: "rejected" as const, cause }),
    );
    const cancelledResult = await within(
      cancelledOutcome,
      "reentrant individual send cancellation",
    );

    assert.equal(cancelledResult.status, "rejected");

    if (cancelledResult.status !== "rejected") {
      throw new Error("The reentrantly cancelled send fulfilled");
    }

    assert.equal(cancelledResult.cause, reentrantCancellationReason);
    assert.equal(cancelledSend.signal.aborted, true);
    assert.equal(cancelledInputReads > 0, true);

    Object.defineProperty(cancelledInput, "value", {
      configurable: true,
      enumerable: true,
      writable: true,
      value: "r",
    });
    rejectedAliasBytes[0] = 10;

    await within(capacityFirst.waitForCapacity(), "capacity after cancellation");

    const survivingSend = capacitySibling.send(cancelledInput);

    await within(survivingSend, "same payload alias send after reentrant cancellation");
    assert.equal(survivingSend.signal.aborted, false);

    await within(capacityFirst.finish(), "shared backpressure writable finish");

    await peer.waitForEvent("request-ended", "backpressure", waitBoundMs);

    assert.equal(
      await within(Promise.resolve(capacityFirst), "backpressure operation terminal"),
      undefined,
    );
    assert.equal(
      await within(Promise.resolve(capacitySibling), "backpressure sibling terminal"),
      undefined,
    );
    assert.equal(capacityFirst.value.get()?.value, 7);
    assert.equal(capacitySibling.value.get()?.value, 7);
    assert.equal(capacityFirst.available.get(), true);
    assert.equal(capacityFirst.status.get(), "closed");

    capacityFirst.close();
    capacitySibling.close();
    lifetimeF.abort(new Error("The first backpressure caller ended"));
    lifetimeG.abort(new Error("The sibling backpressure caller ended"));

    const capacityClosed = await peer.waitForEvent("request-closed", "backpressure", waitBoundMs);

    assert.equal(capacityClosed.closeCode, 0);

    closedRequests.push("backpressure");

    capacitySemantics = {
      maxPendingSends: 2,
      sendIds: [
        largeSend.id,
        smallSend.id,
        successfulAliasSend.id,
        postHandoffSend.id,
        queuedSend.id,
        cancelledSend.id,
        survivingSend.id,
      ],
      twoSendTicketsAcceptedBeforeThirdRefusal: true,
      thirdSendRefusal: capacityRefusal.message,
      capacityWaitResolved: capacityWaitSettled,
      queuedCancellationPreservedCause: queuedOutcome.cause === queuedCancellationReason,
      queuedCancellationAvoidedPayloadAccess: queuedInputReads === 0,
      reentrantCancellationPreservedCause: cancelledResult.cause === reentrantCancellationReason,
      siblingSendAfterCancellation: survivingSend.signal.aborted === false,
      successfulObjectAndByteAliasesMutatedAfterSend: true,
      rejectedObjectAndByteAliasesReusedAfterSend: true,
      postHandoffCancellationPreservedSettlement:
        postHandoffResult.status === "fulfilled" && !postHandoffSend.signal.aborted,
    };

    checks.push("shared-send-capacity-at-admission");
    checks.push("queued-cancellation-preserves-cause-before-payload-access");
    checks.push("reentrant-cancellation-preserves-sibling-send");
    checks.push("public-payload-alias-reuse-after-success-and-rejection");
    checks.push("post-handoff-cancellation-preserves-settlement");

    const defaultCapacityLifetime = new AbortController();

    lifetimes.push(defaultCapacityLifetime);

    const defaultCapacityView = bindChannel(
      defaultCapacityGraph,
      defaultCapacityContract,
      defaultCapacityDeclaration,
      { label: "default-capacity" },
      context(defaultCapacityLifetime),
    );

    cleanup.push(() => defaultCapacityView.close());

    const defaultPayloads = Array.from({ length: 64 }, (_unused, index) =>
      create(ServiceAll.method.bidi.input, { value: `p${String(index).padStart(2, "0")}` }),
    );
    const defaultSends = defaultPayloads.map((payload) => defaultCapacityView.send(payload));
    const defaultCapacityRefusal = failureOf(() =>
      defaultCapacityView.send(create(ServiceAll.method.bidi.input, { value: "overflow" })),
    );

    assert.ok(defaultCapacityRefusal instanceof TypeError);
    assert.match(defaultCapacityRefusal.message, /Channel send capacity is exhausted/u);

    await within(Promise.all(defaultSends), "default public send capacity release");
    await within(defaultCapacityView.finish(), "default public send capacity finish");

    const defaultCapacityEnded = await peer.waitForEvent(
      "request-ended",
      "default-capacity",
      waitBoundMs,
    );

    assert.equal(defaultCapacityEnded.requestFrames?.length, 64);
    assert.equal(
      defaultCapacityEnded.requestFrames?.every((frame) => typeof frame === "string"),
      true,
    );
    assert.equal(
      await within(Promise.resolve(defaultCapacityView), "default capacity terminal"),
      undefined,
    );

    const defaultCapacityClosed = await peer.waitForEvent(
      "request-closed",
      "default-capacity",
      waitBoundMs,
    );

    assert.equal(defaultCapacityClosed.closeCode, 0);

    closedRequests.push("default-capacity");
    defaultCapacitySemantics = {
      accepted: defaultSends.length,
      refusal: defaultCapacityRefusal.message,
      sixtyFifthSendRefusedSynchronously: true,
    };

    checks.push("default-send-capacity-64-before-handoff");

    const deadlineLifetime = new AbortController();

    lifetimes.push(deadlineLifetime);

    const deadlineView = bindChannel(
      defaultCapacityGraph,
      defaultCapacityContract,
      defaultCapacityDeclaration,
      { label: "deadline-before-handoff" },
      context(deadlineLifetime),
    );

    cleanup.push(() => deadlineView.close());

    await peer.waitForEvent("request-started", "deadline-before-handoff", waitBoundMs);

    const deadlineTimeoutMs = 100;
    let deadlineGetterEntered = false;
    let deadlineGetterElapsedMs = 0;
    const deadlineInput = create(ServiceAll.method.bidi.input, { value: "initial" });

    Object.defineProperty(deadlineInput, "value", {
      configurable: true,
      enumerable: true,
      get() {
        deadlineGetterEntered = true;

        const startedAt = performance.now();
        let current = startedAt;
        let samples = 0;

        while (current - startedAt < 150 && samples < 10_000_000) {
          current = performance.now();
          samples++;
        }

        deadlineGetterElapsedMs = current - startedAt;

        return "late";
      },
    });

    const deadlineSend = deadlineView.send(deadlineInput, { timeoutMs: deadlineTimeoutMs });
    const deadlineOutcome = Promise.resolve(deadlineSend).then(
      () => ({ status: "fulfilled" as const }),
      (cause: unknown) => ({ status: "rejected" as const, cause }),
    );
    const deadlineResult = await within(deadlineOutcome, "fixed send deadline before handoff");

    assert.equal(deadlineGetterEntered, true);
    assert.ok(deadlineGetterElapsedMs > deadlineTimeoutMs);
    assert.equal(deadlineResult.status, "rejected");

    if (deadlineResult.status !== "rejected") {
      throw new Error("The expired pre-handoff send fulfilled");
    }

    assert.ok(deadlineResult.cause instanceof DOMException);
    assert.equal(deadlineResult.cause.name, "TimeoutError");

    await within(deadlineView.finish(), "deadline public input finish");

    const deadlineEnded = await peer.waitForEvent(
      "request-ended",
      "deadline-before-handoff",
      waitBoundMs,
    );

    assert.deepEqual(deadlineEnded.requestFrames, []);
    assert.equal(
      await within(Promise.resolve(deadlineView), "deadline public terminal"),
      undefined,
    );

    const deadlineClosed = await peer.waitForEvent(
      "request-closed",
      "deadline-before-handoff",
      waitBoundMs,
    );

    assert.equal(deadlineClosed.closeCode, 0);

    closedRequests.push("deadline-before-handoff");
    checks.push("fixed-send-deadline-before-native-handoff");

    const callsBeforeResolverFailures = peer.observations.calls.length;

    for (const failure of [
      { name: "null", cause: null },
      { name: "undefined", cause: undefined },
    ] as const) {
      const failingDeclaration = nativeGrpcChannel(ServiceAll.method.bidi, {
        transport,
        key: (opening: string) => opening,
        nativeOptions: () => {
          throw failure.cause;
        },
      });
      const failingContract = defineContract({
        namespace: `public-channel-native-resolver-${failure.name}`,
        operations: { room: failingDeclaration },
      });
      const failingGraph = createGraph({
        contract: failingContract,
        onUnobservedFault: (cause) => diagnostics.push(cause),
      });
      const lifetime = new AbortController();

      graphs.push(failingGraph);
      lifetimes.push(lifetime);

      const view = bindChannel(
        failingGraph,
        failingContract,
        failingDeclaration,
        failure.name,
        context(lifetime),
      );

      cleanup.push(() => view.close());

      const outcome = await within(
        Promise.resolve(view).then(
          () => ({ status: "fulfilled" as const }),
          (cause: unknown) => ({ status: "rejected" as const, cause }),
        ),
        `${failure.name} native options rejection`,
      );

      assert.equal(outcome.status, "rejected");

      if (outcome.status !== "rejected")
        throw new Error(`The ${failure.name} native options failure fulfilled`);

      assert.equal(outcome.cause, failure.cause);
      assert.equal(peer.observations.calls.length, callsBeforeResolverFailures);

      view.close();
      lifetime.abort();
    }

    checks.push("native-options-preserves-null-and-undefined-failures");

    const nativeErrorLifetime = new AbortController();

    lifetimes.push(nativeErrorLifetime);

    const nativeErrorView = bindChannel(
      nativeErrorGraph,
      nativeErrorContract,
      nativeErrorDeclaration,
      { label: "native-error" },
      context(nativeErrorLifetime),
    );

    cleanup.push(() => nativeErrorView.close());

    const nativeErrorTerminal = Promise.resolve(nativeErrorView).then(
      () => ({ status: "fulfilled" as const }),
      (cause: unknown) => ({ status: "rejected" as const, cause }),
    );
    const nativeErrorSend = nativeErrorView.send(
      create(ServiceAll.method.bidi.input, { value: "f" }),
    );

    await within(nativeErrorSend, "send before native-error terminal");
    assert.equal(nativeErrorSend.signal.aborted, false);

    await peer.waitForEvent("request-started", "native-error", waitBoundMs);
    await within(nativeErrorView.finish(), "public native-error request finish");

    const nativeErrorEnded = await peer.waitForEvent("request-ended", "native-error", waitBoundMs);

    assert.deepEqual(nativeErrorEnded.requestFrames, ["00000000030a0166"]);
    peer.releaseTerminal("native-error");

    const nativeErrorOutcome = await within(nativeErrorTerminal, "public native-error terminal");

    assert.equal(nativeErrorOutcome.status, "rejected");

    if (nativeErrorOutcome.status !== "rejected") {
      throw new Error("The public native-error response fulfilled");
    }

    assert.ok(nativeErrorOutcome.cause instanceof ConnectError);
    assert.ok(nativeErrorObservation.failure);
    assert.equal(nativeErrorOutcome.cause, nativeErrorObservation.failure.cause);
    assert.equal(nativeErrorOutcome.cause.code, Code.PermissionDenied);
    assert.equal(nativeErrorOutcome.cause.rawMessage, "denied");
    assert.equal(
      await within(Promise.resolve(nativeErrorSend), "settled send after RPC error"),
      undefined,
    );
    assert.equal(nativeErrorSend.signal.aborted, false);

    const repeatedErrorMetadata = nativeErrorOutcome.cause.metadata.get("x-fixture-repeat") ?? "";

    assert.ok(repeatedErrorMetadata.includes("error-one"));
    assert.ok(repeatedErrorMetadata.includes("error-two"));
    assert.equal(nativeErrorOutcome.cause.metadata.get("x-fixture-data-bin-bin"), "AwD/");
    assert.equal(nativeErrorHeaderIncludesBoth, true);
    assert.equal(nativeErrorTrailerCalled, false);

    const nativeErrorClosed = await peer.waitForEvent(
      "request-closed",
      "native-error",
      waitBoundMs,
    );

    assert.equal(nativeErrorClosed.closeCode, 0);
    closedRequests.push("native-error");
    checks.push("public-channel-native-error-code-message-metadata-callbacks");
    checks.push("settled-send-survives-later-native-error");

    const clientStreamSuccessLifetime = new AbortController();

    lifetimes.push(clientStreamSuccessLifetime);

    const clientStreamSuccess = bindChannel(
      graph,
      contract,
      clientStreamDeclaration,
      { label: "success" },
      context(clientStreamSuccessLifetime),
    );

    cleanup.push(() => clientStreamSuccess.close());

    const noIncomingValue: undefined = clientStreamSuccess.value.get();

    assert.equal(noIncomingValue, undefined);

    const wrongInputWitness = (): void => {
      // @ts-expect-error Client-streaming sends use the generated input message.
      clientStreamSuccess.send(create(ServiceAll.method.clientStream.output, { value: 7 }));
    };

    void wrongInputWitness;

    let clientStreamSuccessSettled = false;
    const clientStreamSuccessTerminal = Promise.resolve(clientStreamSuccess).then((result) => {
      clientStreamSuccessSettled = true;

      return result;
    });

    void clientStreamSuccessTerminal.catch(() => undefined);

    const clientStreamFirstSend = clientStreamSuccess.send(
      create(ServiceAll.method.clientStream.input, { value: "first" }),
    );
    const clientStreamSecondSend = clientStreamSuccess.send(
      create(ServiceAll.method.clientStream.input, { value: "second" }),
    );

    await within(
      Promise.all([clientStreamFirstSend, clientStreamSecondSend]),
      "client-streaming public sends",
    );
    await within(clientStreamSuccess.finish(), "client-streaming public finish");

    const clientStreamSuccessEnded = await peer.waitForEvent(
      "request-ended",
      "success",
      waitBoundMs,
    );

    assert.deepEqual(clientStreamSuccessEnded.requestFrames, [requestFirst, requestSecond]);
    assert.equal(clientStreamSuccessSettled, false);

    peer.releaseTerminal("success");

    const clientStreamResult = await within(
      clientStreamSuccessTerminal,
      "client-streaming public terminal response",
    );

    const terminalOutputWitness = (): void => {
      const terminalValue: number = clientStreamResult.value;

      // @ts-expect-error The client-streaming terminal output is generated Int32Value data.
      const wrongTerminalValue: string = clientStreamResult.value;

      void terminalValue;
      void wrongTerminalValue;
    };

    void terminalOutputWitness;

    assert.equal(clientStreamResult.value, 7);
    assert.equal(clientStreamSuccess.available.get(), false);
    assert.equal(clientStreamSuccess.value.get(), undefined);
    assert.equal(clientStreamKeyCalls, 1);

    clientStreamSuccess.close();
    clientStreamSuccessLifetime.abort(new Error("Client-streaming success scope ended"));

    const clientStreamSuccessClosed = await peer.waitForEvent(
      "request-closed",
      "success",
      waitBoundMs,
    );

    assert.equal(clientStreamSuccessClosed.closeCode, 0);
    closedRequests.push("success");

    const cardinalityCases = [
      { label: "zero-responses", inputValue: "kept", requestFrame: requestKept },
      { label: "two-responses", inputValue: "next", requestFrame: requestNext },
    ] as const;
    const clientStreamFailures: Record<"zero-responses" | "two-responses", boolean> =
      Object.create(null);

    for (const cardinalityCase of cardinalityCases) {
      const lifetime = new AbortController();

      lifetimes.push(lifetime);

      const view = bindChannel(
        graph,
        contract,
        clientStreamDeclaration,
        { label: cardinalityCase.label },
        context(lifetime),
      );

      cleanup.push(() => view.close());

      const terminal = Promise.resolve(view).then(
        (result) => ({ status: "fulfilled" as const, result }),
        (cause: unknown) => ({ status: "rejected" as const, cause }),
      );
      const send = view.send(
        create(ServiceAll.method.clientStream.input, { value: cardinalityCase.inputValue }),
      );

      await within(send, `${cardinalityCase.label} client-streaming send`);
      await within(view.finish(), `${cardinalityCase.label} client-streaming finish`);

      const ended = await peer.waitForEvent("request-ended", cardinalityCase.label, waitBoundMs);

      assert.deepEqual(ended.requestFrames, [cardinalityCase.requestFrame]);

      peer.releaseTerminal(cardinalityCase.label);

      const outcome = await within(terminal, `${cardinalityCase.label} client-streaming terminal`);

      if (outcome.status !== "rejected") {
        throw new Error(
          `A successful client-streaming ${cardinalityCase.label} response was accepted`,
        );
      }

      assert.ok(outcome.cause instanceof ConnectError);
      assert.equal(outcome.cause.code, Code.Unimplemented);

      view.close();
      lifetime.abort(new Error(`${cardinalityCase.label} client-streaming scope ended`));

      const closed = await peer.waitForEvent("request-closed", cardinalityCase.label, waitBoundMs);

      assert.ok(closed.closeCode === 0 || closed.closeCode === 8);
      closedRequests.push(cardinalityCase.label);
      clientStreamFailures[cardinalityCase.label] = true;
    }

    clientStreamSemantics = {
      keyCalls: clientStreamKeyCalls,
      metadataLabels: clientStreamMetadataLabels,
      noIncomingValue: noIncomingValue === undefined,
      successSendIds: [clientStreamFirstSend.id, clientStreamSecondSend.id],
      successResult: clientStreamResult.value,
      zeroResponseRejected: clientStreamFailures["zero-responses"],
      multipleResponseRejected: clientStreamFailures["two-responses"],
    };

    checks.push("client-streaming-terminal-cardinality-and-input");

    const grpcInputTypeWitness = (): void => {
      // @ts-expect-error The generated unary and server-streaming input is StringValue data.
      graph.api.unaryQuery(7);

      // @ts-expect-error The generated unary and server-streaming input is StringValue data.
      graph.api.unaryMutation(7);

      // @ts-expect-error The generated unary and server-streaming input is StringValue data.
      graph.api.serverStream(7);
    };

    void grpcInputTypeWitness;

    const unaryQueryStore = graph.api.unaryQuery(
      create(ServiceAll.method.unary.input, { value: "new" }),
    );
    const unaryQueryReady = unaryQueryStore.ready;

    void unaryQueryReady.catch(() => undefined);

    const unaryQueryEnded = await within(
      peer.waitForEvent("request-ended", "unary-query", waitBoundMs),
      "public unary query request completion",
    );

    assert.equal(unaryQueryEnded.path, "/spec.ServiceAll/Unary");

    assert.deepEqual(unaryQueryEnded.requestFrames, [requestNew]);

    peer.releaseTerminal("unary-query");

    const unaryQueryResult = await within(unaryQueryReady, "public unary query result");

    assert.equal(unaryQueryResult.value, 7);

    const unaryQueryClosed = await within(
      peer.waitForEvent("request-closed", "unary-query", waitBoundMs),
      "public unary query request close",
    );

    assert.equal(unaryQueryClosed.closeCode, 0);

    closedRequests.push("unary-query");

    const unaryQueryOutputWitness = (): void => {
      const numericQueryResult: number = unaryQueryResult.value;

      // @ts-expect-error The generated Int32Value output is numeric.
      const wrongQueryResult: string = unaryQueryResult.value;

      void numericQueryResult;
      void wrongQueryResult;
    };

    void unaryQueryOutputWitness;

    const unaryMutationPromise = graph.api.unaryMutation(
      create(ServiceAll.method.unary.input, { value: "kept" }),
    );

    void unaryMutationPromise.catch(() => undefined);

    const unaryMutationEnded = await within(
      peer.waitForEvent("request-ended", "unary-mutation", waitBoundMs),
      "public unary mutation request completion",
    );

    assert.equal(unaryMutationEnded.path, "/spec.ServiceAll/Unary");

    assert.deepEqual(unaryMutationEnded.requestFrames, [requestKept]);

    peer.releaseTerminal("unary-mutation");

    const unaryMutationResult = await within(unaryMutationPromise, "public unary mutation result");

    assert.equal(unaryMutationResult.value, 7);

    const unaryMutationClosed = await within(
      peer.waitForEvent("request-closed", "unary-mutation", waitBoundMs),
      "public unary mutation request close",
    );

    assert.equal(unaryMutationClosed.closeCode, 0);

    closedRequests.push("unary-mutation");

    checks.push("public-unary-query-and-mutation");

    const unaryMutationOutputWitness = (): void => {
      const numericMutationResult: number = unaryMutationResult.value;

      // @ts-expect-error The generated Int32Value output is numeric.
      const wrongMutationResult: string = unaryMutationResult.value;

      void numericMutationResult;
      void wrongMutationResult;
    };

    void unaryMutationOutputWitness;

    const serverStreamValues: number[] = [];
    const firstServerStreamValue = deferred<number>();
    const serverStreamStore = graph.api.serverStream(
      create(ServiceAll.method.serverStream.input, { value: "first" }),
    );
    const stopServerStream = subscribe(serverStreamStore, (value) => {
      const numericValue: number = value.value;

      // @ts-expect-error The generated Int32Value stream output is numeric.
      const wrongValue: string = value.value;

      void wrongValue;
      serverStreamValues.push(numericValue);

      if (numericValue === 7) firstServerStreamValue.resolve(numericValue);
    });

    cleanup.push(stopServerStream);

    const serverStreamClosed = waitFor(
      serverStreamStore.status,
      (status) => status === "closed",
      "public server-stream normal completion",
    );

    void serverStreamClosed.catch(() => undefined);

    const firstStreamValue = await within(
      firstServerStreamValue.promise,
      "public server-stream first value",
    );

    assert.equal(firstStreamValue, 7);

    const serverStreamEnded = await within(
      peer.waitForEvent("request-ended", "server-success", waitBoundMs),
      "public server-stream request completion",
    );

    assert.equal(serverStreamEnded.path, "/spec.ServiceAll/ServerStream");

    assert.deepEqual(serverStreamEnded.requestFrames, [requestFirst]);

    const serverStreamCall = peer.observations.calls.find(
      (call) => call.label === "server-success",
    );

    assert.ok(serverStreamCall);

    assert.deepEqual(serverStreamCall.responseFrames, ["00000000020807"]);

    assert.deepEqual(serverStreamCall.responseTrailers, []);

    peer.releaseTerminal("server-success");

    assert.equal(
      await within(serverStreamClosed, "public server-stream completion status"),
      "closed",
    );
    assert.deepEqual(serverStreamValues, [7, 0]);
    assert.equal(serverStreamStore.value.get()?.value, 0);
    assert.equal(serverStreamStore.error.get(), undefined);

    const serverStreamRequestClosed = await within(
      peer.waitForEvent("request-closed", "server-success", waitBoundMs),
      "public server-stream request close",
    );

    assert.equal(serverStreamRequestClosed.closeCode, 0);

    closedRequests.push("server-success");
    checks.push("public-server-stream-value-sequence-and-completion");

    const lateErrorValues: number[] = [];
    const firstLateErrorValue = deferred<number>();
    const lateErrorStore = graph.api.serverStreamError(
      create(ServiceAll.method.serverStream.input, { value: "next" }),
    );
    const stopLateErrorStream = subscribe(lateErrorStore, (value) => {
      const numericValue: number = value.value;

      // @ts-expect-error The generated Int32Value stream output is numeric.
      const wrongValue: string = value.value;

      void wrongValue;
      lateErrorValues.push(numericValue);

      if (numericValue === 7) firstLateErrorValue.resolve(numericValue);
    });

    cleanup.push(stopLateErrorStream);

    const lateStreamFailed = waitFor(
      lateErrorStore.status,
      (status) => status === "failed",
      "public server-stream failure status",
    );

    void lateStreamFailed.catch(() => undefined);

    const lateStreamError = waitFor(
      lateErrorStore.error,
      (error) => error !== undefined,
      "public server-stream failure value",
    );

    void lateStreamError.catch(() => undefined);

    const firstLateValue = await within(
      firstLateErrorValue.promise,
      "public server-stream value before terminal error",
    );

    assert.equal(firstLateValue, 7);

    const lateErrorEnded = await within(
      peer.waitForEvent("request-ended", "server-late-error", waitBoundMs),
      "public late-error stream request completion",
    );

    assert.equal(lateErrorEnded.path, "/spec.ServiceAll/ServerStream");

    assert.deepEqual(lateErrorEnded.requestFrames, [requestNext]);

    const lateErrorCall = peer.observations.calls.find(
      (call) => call.label === "server-late-error",
    );

    assert.ok(lateErrorCall);

    assert.deepEqual(lateErrorCall.responseFrames, ["00000000020807"]);

    assert.deepEqual(lateErrorCall.responseTrailers, []);

    peer.releaseTerminal("server-late-error");

    const [lateErrorStatus, lateError] = await within(
      Promise.all([lateStreamFailed, lateStreamError]),
      "public server-stream late error",
    );

    assert.equal(lateErrorStatus, "failed");
    assert.ok(lateError instanceof ConnectError);
    assert.equal(lateError.code, Code.PermissionDenied);
    assert.equal(lateError.rawMessage, "permission denied");
    assert.equal(lateError.metadata.get("x-fixture-late-error"), "after-first-value");
    assert.deepEqual(lateErrorValues, [7]);
    assert.equal(lateErrorStore.value.get()?.value, 7);
    assert.equal(lateErrorStore.status.get(), "failed");

    const lateErrorRequestClosed = await within(
      peer.waitForEvent("request-closed", "server-late-error", waitBoundMs),
      "public late-error stream request close",
    );

    assert.equal(lateErrorRequestClosed.closeCode, 0);

    closedRequests.push("server-late-error");
    checks.push("public-server-stream-visible-value-before-connect-error");

    const finiteModeSemantics = {
      unaryQuery: unaryQueryResult.value,
      unaryMutation: unaryMutationResult.value,
      serverStreamValues,
      serverStreamStatus: serverStreamStore.status.get(),
      lateErrorValues,
      lateErrorStatus,
      lateErrorCode: lateError.code,
      lateErrorRawMessage: lateError.rawMessage,
      lateErrorMetadata: lateError.metadata.get("x-fixture-late-error"),
    };

    assert.notEqual(sessionManager.state(), "closed");

    let openingSignal: AbortSignal | undefined;
    let openingHeaders = 0;
    const openingDeclaration = nativeGrpcChannel(ServiceAll.method.bidi, {
      transport,
      key: () => "held-opening",
      nativeOptions: (_input: undefined, { abortSignal }) => {
        openingSignal = abortSignal;

        return {
          headers: { "x-fixture-case": "held-opening" },
          onHeader: () => {
            openingHeaders++;
          },
        };
      },
    });
    const openingContract = defineContract({
      namespace: "grpc-held-opening",
      operations: { opening: openingDeclaration },
    });
    const openingGraph = createGraph({
      contract: openingContract,
      onUnobservedFault: (cause) => diagnostics.push(cause),
    });
    const openingLifetime = new AbortController();
    const openingCause = new Error(
      "Final view closed before the Connect response iterator arrived",
    );

    graphs.push(openingGraph);
    lifetimes.push(openingLifetime);
    joinOpeningRetirement = () => openingGraph.retire();

    const opening = bindChannel(
      openingGraph,
      openingContract,
      openingDeclaration,
      undefined,
      context(openingLifetime),
    );

    cleanup.push(() => opening.close());

    const openingTerminal = Promise.resolve(opening).then(
      () => ({ status: "fulfilled" as const }),
      (cause: unknown) => ({ status: "rejected" as const, cause }),
    );
    const transportSignal = await within(
      lateOpening.response.promise,
      "actual HTTP/2 response held before supplying its iterator",
    );

    await peer.waitForEvent("request-started", "held-opening", waitBoundMs);
    assert.equal(lateOpening.acquisitions, 0);
    openingLifetime.abort(openingCause);

    const openingOutcome = await within(openingTerminal, "public cancellation before iterator");

    if (openingOutcome.status !== "rejected")
      throw new Error("The cancelled opening fulfilled its public terminal");

    assert.equal(openingOutcome.cause, openingCause);
    assert.equal(openingSignal?.aborted, true);
    assert.equal(openingSignal?.reason, openingCause);
    assert.equal(transportSignal.aborted, true);

    let graphRetirementSettled = false;
    const graphRetirement = openingGraph.retire();
    const observeGraphRetirement = () => {
      graphRetirementSettled = true;
    };

    joinOpeningRetirement = () => graphRetirement;

    void graphRetirement.then(observeGraphRetirement, observeGraphRetirement);

    assert.equal(lateOpening.returns, 0);
    lateOpening.handoff.resolve(undefined);

    const originalReturn = await within(
      lateOpening.originalReturn.promise,
      "the original Connect iterator return after late handoff",
    );

    if ("cause" in originalReturn) throw originalReturn.cause;

    await within(
      Promise.all([
        originalReturn.completion,
        peer.waitForEvent("request-closed", "held-opening", waitBoundMs),
      ]),
      "original Connect iterator return and peer close",
    );

    // Drain reactions to the underlying return while the transport still owes its completion.
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(
      graphRetirementSettled,
      false,
      "The Graph must wait while the Connect response iterator still owes its return",
    );

    lateOpening.releaseReturn.resolve(undefined);
    await within(
      Promise.all([lateOpening.returned.promise, graphRetirement]),
      "Graph retirement after the Connect response iterator returns",
    );

    joinOpeningRetirement = undefined;

    assert.equal(peer.observations.calls.filter((call) => call.label === "held-opening").length, 1);

    assert.equal(lateOpening.acquisitions, 1);
    assert.equal(lateOpening.returnLookups, 1);
    assert.equal(lateOpening.returns, 1);
    assert.equal(lateOpening.pulls, 0);
    assert.equal(openingHeaders, 0);
    checks.push("late-registered-connect-opening-returns-original-iterator");

    const trailerPeer = await serverModule.startGrpcChannelServerFixture();
    const trailerSession = new Http2SessionManager(trailerPeer.baseUrl);
    const finishRead = deferred<void>();
    const permitRead = deferred<void>();
    const originalIteratorDrained = deferred<void>();
    const trailerLifetime = new AbortController();
    const trailerCause = new Error("Final view closed before the Connect completion was delivered");
    let trailerCallbacks = 0;

    lifetimes.push(trailerLifetime);

    try {
      const trailerTransport = createGrpcTransport({
        baseUrl: trailerPeer.baseUrl,
        sessionManager: trailerSession,
      });
      const holdCompletion: Transport = {
        ...trailerTransport,
        async stream(method, signal, timeout, headers, input, contextValues) {
          const response = await trailerTransport.stream(
            method,
            signal,
            timeout,
            headers,
            input,
            contextValues,
          );

          return {
            ...response,
            message: {
              [Symbol.asyncIterator]() {
                const original = response.message[Symbol.asyncIterator]();

                return {
                  async next() {
                    const result = await original.next();

                    if (result.done) {
                      finishRead.resolve(undefined);
                      await permitRead.promise;
                    }

                    return result;
                  },
                  async return() {
                    const result = await original.return?.();

                    originalIteratorDrained.resolve(undefined);

                    return result ?? { done: true as const, value: undefined };
                  },
                };
              },
            },
          };
        },
      };
      const trailerDeclaration = nativeGrpcChannel(ServiceAll.method.clientStream, {
        transport: holdCompletion,
        key: () => "held-trailer",
        nativeOptions: () => ({
          headers: { "x-fixture-case": "success" },
          onTrailer: () => {
            trailerCallbacks++;
          },
        }),
      });
      const trailerContract = defineContract({
        namespace: "grpc-held-trailer",
        operations: { trailer: trailerDeclaration },
      });
      const trailerGraph = createGraph({
        contract: trailerContract,
        onUnobservedFault: (cause) => diagnostics.push(cause),
      });

      graphs.push(trailerGraph);

      const trailer = bindChannel(
        trailerGraph,
        trailerContract,
        trailerDeclaration,
        undefined,
        context(trailerLifetime),
      );

      cleanup.push(() => trailer.close());

      const outcome = Promise.resolve(trailer).then(
        () => ({ status: "fulfilled" as const }),
        (cause: unknown) => ({ status: "rejected" as const, cause }),
      );

      await within(trailer.finish(), "held-trailer public finish");
      await trailerPeer.waitForEvent("request-ended", "success", waitBoundMs);
      trailerPeer.releaseTerminal("success");
      await within(finishRead.promise, "original Connect response exhaustion");
      await trailerPeer.waitForEvent("request-closed", "success", waitBoundMs);

      assert.equal(trailerCallbacks, 0);
      trailerLifetime.abort(trailerCause);

      const terminal = await within(outcome, "held-trailer public cancellation");

      assert(terminal.status === "rejected");
      assert.equal(terminal.cause, trailerCause);
      permitRead.resolve(undefined);
      await within(originalIteratorDrained.promise, "held-trailer iterator retirement");
      assert.equal(trailerCallbacks, 0);
      checks.push("late-registered-connect-completion-skips-authored-trailer");
    } finally {
      trailerLifetime.abort(trailerCause);
      permitRead.resolve(undefined);

      try {
        trailerSession.abort();
        await trailerPeer.close();
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    Object.assign(completed, {
      lateTransportOpening: {
        originalCancellation: openingOutcome.cause === openingCause,
        responseIteratorAcquisitions: lateOpening.acquisitions,
        responseIteratorReturnLookups: lateOpening.returnLookups,
        responseIteratorReturns: lateOpening.returns,
        responseIteratorPulls: lateOpening.pulls,
        headerCallbacks: openingHeaders,
        graphRetirementPendingWhileReturnHeld: true,
        graphRetirementJoinedAfterReturn: graphRetirementSettled,
      },
      keyCalls,
      lastScopeCancellation: {
        originalCausePreserved: heldSignal?.reason === lastDeparture,
        transitionRefusalBeforeKey: true,
        nativeSignalAborted: heldSignal?.aborted === true,
        oldRequestClosedBeforeReplacement: heldRequestClosed.name === "request-closed",
        replacementValue: replacement.value.get()?.value,
      },
      sendCapacity: capacitySemantics,
      defaultSendCapacity: defaultCapacitySemantics,
      clientStreaming: clientStreamSemantics,
      finiteGrpc: finiteModeSemantics,
    });
  } catch (cause) {
    scenarioFailure = { cause };
  } finally {
    for (const release of cleanup.reverse()) {
      try {
        release();
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    for (const lifetime of lifetimes) {
      try {
        lifetime.abort(new Error("Public channel fixture cleanup"));
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    for (const current of graphs) {
      try {
        current.dispose();
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    if (joinOpeningRetirement !== undefined) {
      try {
        await within(joinOpeningRetirement(), "held-opening Graph retirement during cleanup");
      } catch (cause) {
        if (!scenarioFailure || !Object.is(cause, scenarioFailure.cause))
          cleanupFailures.push(cause);
      }
    }
  }

  if (!scenarioFailure) {
    try {
      const closed = await peer.waitForEvent("request-closed", "public-c", waitBoundMs);

      assert.equal(closed.closeCode, 0);

      closedRequests.push("public-c");
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  try {
    await peer.close();
  } catch (cause) {
    cleanupFailures.push(cause);
  }

  if (scenarioFailure || cleanupFailures.length > 0) {
    throw new AggregateError(
      scenarioFailure ? [scenarioFailure.cause, ...cleanupFailures] : cleanupFailures,
      "Public channel scenario or cleanup failed",
      { cause: scenarioFailure?.cause },
    );
  }

  assert.deepEqual(peer.observations.serverErrors, []);
  assert.deepEqual<unknown[]>(diagnostics, []);
  assert.ok(lifetimes.every((lifetime) => lifetime.signal.aborted));

  checks.push("public-lifetime-and-peer-cleanup");

  emit({
    event: "completed",
    nodeVersion: process.versions.node,
    nodeExecutable: process.execPath,
    serverCleanup: "complete",
    transportManagerStateAfterCleanup,
    closedRequests,
    checks,
    publicSemantics: completed,
    moduleResolutions: {
      grpc: import.meta.resolve("@hesperia/grpc"),
      grpcNative: import.meta.resolve("@hesperia/grpc/native"),
      connect: import.meta.resolve("@connectrpc/connect"),
      connectNode: import.meta.resolve("@connectrpc/connect-node"),
      hesperia: import.meta.resolve("hesperia"),
      hesperiaAeolia: import.meta.resolve("hesperia/aeolia"),
      protobuf: import.meta.resolve("@bufbuild/protobuf"),
      aeolia: import.meta.resolve("aeolia"),
    },
    observations: peer.observations,
  });
}

void main().catch((cause: unknown) => {
  console.error(cause);
  process.exitCode = 1;
});
