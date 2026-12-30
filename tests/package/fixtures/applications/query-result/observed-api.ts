import { createGraph, createQuery, defineContract, type QueryStore } from "aeolia";
import { withAeolia } from "hesperia/aeolia";
import { registerNativeQueryObservation, type NativeObservationReceiver } from "hesperia/runtime";

export interface Message {
  readonly value: string;
}

export const moduleIdentity = Object.freeze({});
export const providerCalls = { count: 0 };
export const schemaCalls = { count: 0 };
let completeWatchStop!: () => void;
const watchStopCompletion = new Promise<void>((resolve) => {
  completeWatchStop = resolve;
});

export const watchState: {
  starts: number;
  stops: number;
  holdNextStop: boolean;
  onStop?: () => void;
  onStopSettled?: () => void;
  receiver?: NativeObservationReceiver<Message | undefined>;
} = { starts: 0, stops: 0, holdNextStop: false };

export function releaseWatchStop(): void {
  completeWatchStop();
}

let repeated: Message | undefined;
let equalMarker: Message | undefined;
let equalValidations = 0;
let equalReject = false;
const equalRejectIssues = [{ message: "equal refresh rejected" }];
let cancelEqualRecovery: (() => void) | undefined;

export function cancelEqualRejectionRecovery(): void {
  cancelEqualRecovery?.();
}

type ProviderGate = {
  readonly started: PromiseWithResolvers<void>;
  readonly result: PromiseWithResolvers<Message>;
};

let controlledProviders: ProviderGate[] | undefined;

function providerGate(): ProviderGate {
  return { started: Promise.withResolvers<void>(), result: Promise.withResolvers<Message>() };
}

export function repeatWatch(value: Message | undefined): void {
  if (value?.value !== "server-A" || providerCalls.count !== 0 || schemaCalls.count !== 0)
    throw new Error("Expected the cold adopted Query before any browser fetch or validation");

  repeated = value;
  publishWatch(value);
}

export function publishWatch(value: Message | undefined): void {
  const receiver = watchState.receiver;

  if (!receiver) throw new Error("The actual Query Watch has not started");
  receiver.notify(value);
}

const definition = createQuery<string, Message | undefined, string>({
  name: "q15.precommit.message",
  key: (input) => input,
  equals: (left, right) => left?.value === right?.value,
  async fetch(_input, { abortSignal }) {
    providerCalls.count++;

    if (controlledProviders) {
      const gate = controlledProviders.shift();

      if (!gate) throw new Error("Unexpected additional provider request");
      gate.started.resolve();

      return gate.result.promise;
    }

    if (heldRefresh) {
      heldRefresh.signal = abortSignal;
      return heldRefresh.provider.promise;
    }

    return { value: "server-A" };
  },
});

const message = registerNativeQueryObservation(definition, {
  provider: watchState,
  representation: moduleIdentity,
  map: (value: Message | undefined) => ({ kind: "complete", value }),
  start(_input, receiver) {
    watchState.starts++;
    watchState.receiver = receiver;
    return () => {
      watchState.stops++;
      const hold = watchState.holdNextStop;

      watchState.holdNextStop = false;

      if (watchState.receiver === receiver) delete watchState.receiver;
      if (!hold) return;

      watchState.onStop?.();
      void watchStopCompletion.then(() => watchState.onStopSettled?.());
      return watchStopCompletion;
    };
  },
  schemas: {
    output: {
      "~standard": {
        version: 1,
        vendor: "q15-precommit",
        validate(value: unknown) {
          schemaCalls.count++;

          if (heldValidation && value === heldValidation.marker) {
            heldValidation.validations++;
            heldValidation.started.resolve();
            return heldValidation.result.promise;
          }

          if (equalMarker !== undefined && value === equalMarker) {
            equalValidations++;
            if (equalReject) return { issues: equalRejectIssues };
            return { value: "equal-refreshed:" + equalMarker.value };
          }

          if (value === undefined) return { value: "projected:undefined" };

          if (
            typeof value !== "object" ||
            value === null ||
            !("value" in value) ||
            typeof value.value !== "string"
          )
            return { issues: [{ message: "Expected a message or undefined" }] };

          return { value: (value === repeated ? "rechecked:" : "projected:") + value.value };
        },
      },
    },
  },
});

const contract = defineContract({ namespace: "q15-precommit", operations: { message } });

export const graph = createGraph({ contract });
export const api = withAeolia(graph, contract);

let heldRefresh:
  | {
      provider: PromiseWithResolvers<Message>;
      signal?: AbortSignal;
      waitForClose?: () => Promise<string>;
      finish?: () => Promise<string>;
    }
  | undefined;

export function startRefresh(
  source: QueryStore<Message | undefined>,
  revalidate: () => Promise<void>,
  ready: () => Promise<unknown>,
): string {
  if (heldRefresh) throw new Error("The browser refresh has already started");
  const marker = source.value.peek();
  const sibling = graph.api.message("q15");

  if (marker?.value !== "q15-cross-handle-marker" || sibling.value.peek() !== marker)
    throw new Error("The surviving caller did not share the adopted Query");

  const provider = Promise.withResolvers<Message>();

  heldRefresh = { provider };
  const request = revalidate();
  let settled = 0;
  const observe = (wait: Promise<unknown>) =>
    wait.then(
      () => {
        settled++;
        return "fulfilled";
      },
      (cause: unknown) => {
        settled++;
        return cause instanceof Error ? cause.name : "unknown rejection";
      },
    );
  const raw = observe(source.ready);
  const checked = observe(ready());
  let siblingSettled = false;
  const siblingReady = sibling.ready.finally(() => {
    siblingSettled = true;
  });
  const surviving = Promise.allSettled([request, siblingReady] as const);

  heldRefresh.waitForClose = async () => {
    const before = settled;
    const results = await Promise.all([raw, checked]);

    return JSON.stringify({
      before,
      results,
      siblingSettled,
      providerAborted: heldRefresh?.signal?.aborted,
      status: sibling.status.peek(),
      value: sibling.value.peek()?.value,
      calls: providerCalls.count,
    });
  };
  heldRefresh.finish = async () => {
    provider.resolve({ value: "survivor" });
    const [refresh, result] = await surviving;

    if (refresh.status === "rejected") throw refresh.reason;
    if (result.status === "rejected") throw result.reason;
    return JSON.stringify({
      ready: result.value?.value,
      current: sibling.value.peek()?.value,
      calls: providerCalls.count,
    });
  };

  return JSON.stringify({
    started: heldRefresh.signal !== undefined,
    status: source.status.peek(),
    calls: providerCalls.count,
  });
}

let heldValidation:
  | {
      marker: Message;
      started: PromiseWithResolvers<void>;
      result: PromiseWithResolvers<{ value: string }>;
      validations: number;
      released: boolean;
      waitForClose?: () => Promise<string>;
    }
  | undefined;

export async function startValidation(
  source: QueryStore<Message | undefined>,
  ready: () => Promise<unknown>,
): Promise<string> {
  if (heldValidation || heldRefresh) throw new Error("Query work already pending");

  const marker = { value: "validation-held" };
  const started = Promise.withResolvers<void>();
  const result = Promise.withResolvers<{ value: string }>();

  heldValidation = { marker, started, result, validations: 0, released: false };
  const hold = heldValidation;

  source.set(marker);
  const raw = source.ready;
  let settled = false;
  const checked = ready().then(
    () => {
      settled = true;
      return "fulfilled";
    },
    (cause: unknown) => {
      settled = true;
      return cause instanceof Error ? cause.name : "unknown rejection";
    },
  );

  const [committed] = await Promise.all([raw, started.promise]);

  if (committed !== marker || source.value.peek() !== marker)
    throw new Error("The checked view did not receive its own committed value");

  hold.waitForClose = async () => {
    const before = settled;

    return JSON.stringify({
      before,
      outcome: await checked,
      raw: (await raw)?.value,
      released: hold.released,
      calls: providerCalls.count,
    });
  };

  return JSON.stringify({
    raw: committed.value,
    settled,
    validations: hold.validations,
    calls: providerCalls.count,
  });
}

export function closingReadiness(): Promise<string> {
  if (heldValidation?.waitForClose) return heldValidation.waitForClose();
  return heldRefresh?.waitForClose?.() ?? Promise.resolve("idle");
}

export async function releasePending(): Promise<string> {
  if (retainedPairView) {
    const view = retainedPairView;
    const before = pairCalls.count;

    try {
      const unexpected = view.revalidate();

      void unexpected.catch(() => undefined);
      throw new Error("The retired paired Query accepted revalidation");
    } catch (cause) {
      if (
        !(cause instanceof Error) ||
        cause.name !== "RenderFault" ||
        !("kind" in cause) ||
        cause.kind !== "disposed"
      )
        throw cause;
    }

    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    if (pairCalls.count !== before || pairWatch.receivers.size !== 0)
      throw new Error("The retired paired Query dispatched or retained its Watch");

    retainedPairView = undefined;

    return JSON.stringify({ kind: "disposed", callsUnchanged: true, watchStopped: true });
  }

  if (heldValidation) {
    heldValidation.released = true;
    heldValidation.result.resolve({ value: "projected:validation-held" });
    const { value } = await heldValidation.result.promise;

    return JSON.stringify({
      value,
      validations: heldValidation.validations,
      calls: providerCalls.count,
    });
  }

  if (heldRefresh?.finish) return heldRefresh.finish();
  heldRefresh?.provider.resolve({ value: "cleanup" });
  return "idle";
}

const pairWatch = {
  starts: 0,
  stops: 0,
  receivers: new Set<NativeObservationReceiver<Message | undefined>>(),
};
const pairCalls = { count: 0 };
let pairProviders: ProviderGate[] | undefined;
let retainedPairView: ReturnType<typeof pairApi.message> | undefined;

const pairDefinition = createQuery<string, Message | undefined, string>({
  name: "q20.paired.message",
  key: (input) => input,
  equals: (left, right) => left?.value === right?.value,
  async fetch() {
    pairCalls.count++;

    if (!pairProviders) return { value: "server-A" };

    const gate = pairProviders.shift();

    if (!gate) throw new Error("Unexpected additional paired provider request");

    gate.started.resolve();

    return gate.result.promise;
  },
});

const pairMessage = registerNativeQueryObservation(pairDefinition, {
  provider: pairWatch,
  representation: moduleIdentity,
  map: (value: Message | undefined) => ({ kind: "complete", value }),
  start(_input, receiver) {
    pairWatch.starts++;
    pairWatch.receivers.add(receiver);

    return () => {
      pairWatch.stops++;
      pairWatch.receivers.delete(receiver);
    };
  },
  schemas: {
    output: {
      "~standard": {
        version: 1,
        vendor: "q20-paired",
        validate(value: unknown) {
          if (value === undefined) return { value: "projected:undefined" };

          if (
            typeof value !== "object" ||
            value === null ||
            !("value" in value) ||
            typeof value.value !== "string"
          )
            return { issues: [{ message: "Expected a message or undefined" }] };

          return { value: "projected:" + value.value };
        },
      },
    },
  },
});

const pairContract = defineContract({
  namespace: "q20-paired",
  operations: { message: pairMessage },
});
const pairGraph = createGraph({ contract: pairContract });

export const pairApi = withAeolia(pairGraph, pairContract);

export function snapshotOriginalWatch() {
  const receiver = watchState.receiver;

  if (!receiver) throw new Error("The original Query Watch is not active");

  return {
    receiver,
    starts: watchState.starts,
    stops: watchState.stops,
    calls: providerCalls.count,
  };
}

function assertOriginalWatch(original: ReturnType<typeof snapshotOriginalWatch>): void {
  if (
    watchState.receiver !== original.receiver ||
    watchState.starts !== original.starts ||
    watchState.stops !== original.stops ||
    providerCalls.count !== original.calls
  )
    throw new Error("The paired Query changed the original Watch");
}

type MessageView = ReturnType<typeof api.message>;
type PairView = ReturnType<typeof pairApi.message>;

type RefreshOutcome =
  | { readonly status: "fulfilled" }
  | { readonly status: "rejected"; readonly reason: unknown };

type PairedRefresh = {
  readonly view: PairView;
  readonly sibling: PairView;
  readonly original: ReturnType<typeof snapshotOriginalWatch>;
  readonly first: ProviderGate;
  readonly second: ProviderGate;
  third?: ProviderGate;
  cancelled: boolean;
  readonly callsBeforeReset: number;
  readonly callsDuringReset: number;
  readonly callsBefore: number;
  firstSettled: boolean;
  secondSettled: boolean;
  firstOutcome?: Promise<RefreshOutcome>;
  secondOutcome?: Promise<RefreshOutcome>;
};

let pair: PairedRefresh | undefined;

function observeRefresh(request: Promise<void>, settled?: () => void): Promise<RefreshOutcome> {
  return request.then(
    () => {
      settled?.();
      return { status: "fulfilled" };
    },
    (reason: unknown) => {
      settled?.();
      return { status: "rejected", reason };
    },
  );
}

function requireSuccess(result: RefreshOutcome): void {
  if (result.status === "rejected") throw result.reason;
}

function pairStage(stage: string): void {
  try {
    console.debug(
      "Q20_PAIR_STAGE " +
        JSON.stringify({
          stage,
          calls: pairCalls.count,
          starts: pairWatch.starts,
          stops: pairWatch.stops,
        }),
    );
  } catch {
    // A diagnostic must not change Query behavior.
  }
}

async function waitForProviderStart(
  gate: ProviderGate,
  outcome: Promise<RefreshOutcome>,
): Promise<void> {
  const result = await Promise.race([
    gate.started.promise.then(() => ({ kind: "started" as const })),
    outcome.then((value) => ({ kind: "outcome" as const, value })),
  ]);

  if (result.kind === "outcome") {
    requireSuccess(result.value);
    throw new Error("The refresh completed before its controlled provider started");
  }
}

export async function startPair(
  view: PairView,
  sibling: PairView,
  original: ReturnType<typeof snapshotOriginalWatch>,
): Promise<string> {
  pairStage("entered");

  if (pair || pairProviders || controlledProviders || heldRefresh || heldValidation)
    throw new Error("Query work already pending");

  const viewReady = view.ready;

  void viewReady.then(
    () => pairStage("view-ready"),
    () => pairStage("view-ready-rejected"),
  );
  const siblingReady = sibling.ready;

  void siblingReady.then(
    () => pairStage("sibling-ready"),
    () => pairStage("sibling-ready-rejected"),
  );
  await Promise.all([viewReady, siblingReady]);
  pairStage("ready");
  assertOriginalWatch(original);

  const watchActiveBeforeReset = pairWatch.receivers.size > 0;
  const distinctCallers = view !== sibling;
  const firstSource = view.source;
  const secondSource = sibling.source;
  const sharedSource =
    !!firstSource &&
    !!secondSource &&
    firstSource.graph === secondSource.graph &&
    firstSource.key === secondSource.key &&
    firstSource.value === secondSource.value;

  if (!watchActiveBeforeReset || !distinctCallers || !sharedSource)
    throw new Error("The paired callers did not share an active independent Query");

  const callsBeforeReset = pairCalls.count;
  const first = providerGate();
  const second = providerGate();

  pairStage("reset-started");
  await pairGraph.reset();
  pairStage("reset-completed");
  assertOriginalWatch(original);

  const callsBefore = pairCalls.count;
  const callsDuringReset = callsBefore - callsBeforeReset;
  const state: PairedRefresh = {
    view,
    sibling,
    original,
    first,
    second,
    cancelled: false,
    callsBeforeReset,
    callsDuringReset,
    callsBefore,
    firstSettled: false,
    secondSettled: false,
  };

  pair = state;
  pairProviders = [first, second];
  state.firstOutcome = observeRefresh(view.revalidate(), () => {
    state.firstSettled = true;
  });
  pairStage("request-returned");
  await waitForProviderStart(first, state.firstOutcome);
  pairStage("provider-started");
  assertOriginalWatch(original);

  const watchActiveAfterRecovery = pairWatch.receivers.size > 0;

  if (!watchActiveAfterRecovery) throw new Error("The recovered paired Watch is not active");

  return JSON.stringify({
    phase: "first",
    watchActiveBeforeReset,
    watchActiveAfterRecovery,
    originalUnchanged: true,
    distinctCallers,
    sharedSource,
    callsBeforeReset,
    callsDuringReset,
    calls: pairCalls.count - callsBefore,
  });
}

export async function startSibling(): Promise<string> {
  const state = pair;

  if (!state?.firstOutcome || state.secondOutcome) throw new Error("Missing first refresh");

  state.secondOutcome = observeRefresh(state.sibling.revalidate(), () => {
    state.secondSettled = true;
  });
  pairStage("sibling-request-returned");
  await Promise.race([
    waitForProviderStart(state.second, state.secondOutcome),
    state.firstOutcome.then((result) => {
      requireSuccess(result);
      throw new Error("The first refresh settled before the sibling provider started");
    }),
  ]);
  pairStage("sibling-provider-started");

  const firstPendingAtSecondStart = !state.firstSettled;
  const secondPendingAtStart = !state.secondSettled;

  assertOriginalWatch(state.original);
  state.second.result.resolve({ value: "second-response" });
  await Promise.race([
    state.secondOutcome.then(requireSuccess),
    state.firstOutcome.then((result) => {
      requireSuccess(result);
      throw new Error("The first refresh settled before the sibling completed");
    }),
  ]);

  // Yield one task so any incorrectly shared completion can settle.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));

  if (state.firstSettled) requireSuccess(await state.firstOutcome);

  assertOriginalWatch(state.original);
  return JSON.stringify({
    phase: "second",
    firstPendingAtSecondStart,
    secondPendingAtStart,
    originalUnchanged: true,
    callsBeforeReset: state.callsBeforeReset,
    callsDuringReset: state.callsDuringReset,
    firstSettled: state.firstSettled,
    second: "fulfilled",
    calls: pairCalls.count - state.callsBefore,
  });
}

export async function releasePair(): Promise<string> {
  const state = pair;

  if (!state) throw new Error("Missing paired refresh");

  state.cancelled = true;

  try {
    state.second.result.resolve({ value: "second-response" });
    state.third?.result.resolve({ value: "third-response" });

    const firstSettledBeforeRelease = state.firstSettled;

    state.first.result.resolve({ value: "first-response" });
    if (state.firstOutcome) requireSuccess(await state.firstOutcome);
    if (state.secondOutcome) requireSuccess(await state.secondOutcome);
    if (!state.firstOutcome || !state.secondOutcome) return JSON.stringify({ phase: "cleaned" });
    if (pair !== state) throw new Error("The paired refresh was replaced during cleanup");

    assertOriginalWatch(state.original);
    retainedPairView = state.view;

    return JSON.stringify({
      phase: "released",
      originalUnchanged: true,
      callsBeforeReset: state.callsBeforeReset,
      callsDuringReset: state.callsDuringReset,
      firstSettledBeforeRelease,
      first: "fulfilled",
      calls: pairCalls.count - state.callsBefore,
    });
  } finally {
    if (pair === state) {
      pairProviders = undefined;
      pair = undefined;
    }
  }
}

export async function rejectPair(): Promise<string> {
  const state = pair;

  if (!state?.firstOutcome || !state.secondOutcome || state.firstSettled)
    throw new Error("Missing the pending original refresh");

  const source = state.sibling.source;
  const newer = source?.value.peek();

  if (!source || newer?.value !== "second-response")
    throw new Error("The newer sibling result is not current");

  const priorStatus = source.status.peek();
  const priorError = source.error.peek();
  const sentinel = new Error("original provider rejected");
  const providerFailure = state.first.result.promise.then(
    () => false,
    (reason: unknown) => reason === sentinel,
  );
  const third = providerGate();

  state.third = third;

  try {
    state.first.result.reject(sentinel);
    const first = await state.firstOutcome;
    const rejectedSentinel = await providerFailure;

    if (state.cancelled) throw new Error("The paired refresh was cancelled");
    const afterFailure = {
      first: first.status,
      rejectedSentinel,
      sameRaw: source.value.peek() === newer,
      sameStatus: source.status.peek() === priorStatus,
      sameError: source.error.peek() === priorError,
      noPublishedError: source.error.peek() === undefined,
      view: state.view.value(),
      sibling: state.sibling.value(),
    };

    assertOriginalWatch(state.original);
    if (state.cancelled) throw new Error("The paired refresh was cancelled");
    pairProviders = [third];
    const recovery = observeRefresh(state.sibling.revalidate());

    await waitForProviderStart(third, recovery);
    if (state.cancelled) throw new Error("The paired refresh was cancelled");
    third.result.resolve({ value: "third-response" });
    requireSuccess(await recovery);
    if (state.cancelled) throw new Error("The paired refresh was cancelled");
    assertOriginalWatch(state.original);
    retainedPairView = state.view;

    return JSON.stringify({
      phase: "rejected-recovered",
      afterFailure,
      recoveredView: state.view.value(),
      recoveredSibling: state.sibling.value(),
      recoveredRaw: source.value.peek()?.value,
      recoveredErrorUndefined: source.error.peek() === undefined,
      originalUnchanged: true,
      calls: pairCalls.count - state.callsBefore,
    });
  } finally {
    state.first.result.resolve({ value: "cleanup-first" });
    state.second.result.resolve({ value: "second-response" });
    third.result.resolve({ value: "third-response" });

    if (pair === state) {
      pairProviders = undefined;
      pair = undefined;
    }
  }
}

export async function equalRefresh(view: MessageView, readDerived: () => unknown): Promise<string> {
  if (pair || controlledProviders || heldRefresh || heldValidation)
    throw new Error("Query work already pending");

  await view.ready;
  const source = view.source;
  const marker = source?.value.peek();

  if (!source || !marker) throw new Error("Missing committed raw Query value");

  // Warm the saved accessor before the equal raw result is refreshed.
  readDerived();
  const starts = watchState.starts;
  const stops = watchState.stops;
  const gate = providerGate();

  equalMarker = marker;
  equalValidations = 0;
  controlledProviders = [gate];

  try {
    const request = observeRefresh(view.revalidate());

    await gate.started.promise;
    gate.result.resolve(marker);
    requireSuccess(await request);

    // Read the saved derived accessor first, then the direct public view.
    const derived = readDerived();
    const derivedValidations = equalValidations;
    const direct = view.value();

    return JSON.stringify({
      direct,
      derived,
      derivedValidations,
      validations: equalValidations,
      sameRaw: source.value.peek() === marker,
      starts: watchState.starts - starts,
      stops: watchState.stops - stops,
    });
  } finally {
    gate.result.resolve(marker);
    controlledProviders = undefined;
    equalMarker = undefined;
  }
}

export async function equalRejectionRecovery(
  view: MessageView,
  readDerived: () => unknown,
): Promise<string> {
  if (pair || controlledProviders || heldRefresh || heldValidation)
    throw new Error("Query work already pending");

  await view.ready;
  const source = view.source;
  const marker = source?.value.peek();

  if (!source || !marker) throw new Error("Missing committed raw Query value");
  const warm = readDerived();

  if (typeof warm !== "string") throw new Error("Saved Derived was not warmed with a value");
  const starts = watchState.starts;
  const stops = watchState.stops;
  const first = providerGate();
  const recovery = providerGate();
  const cancelled = Promise.withResolvers<never>();
  const cancel = () => cancelled.reject(new Error("The equal refresh was cancelled"));

  cancelEqualRecovery = cancel;
  equalMarker = marker;
  equalValidations = 0;
  equalReject = true;
  controlledProviders = [first, recovery];

  try {
    const request = observeRefresh(view.revalidate());

    await Promise.race([waitForProviderStart(first, request), cancelled.promise]);
    first.result.resolve(marker);
    requireSuccess(await Promise.race([request, cancelled.promise]));
    const rejectedDerived = readDerived();
    const rejectedValidations = equalValidations;
    const rejectedDirect = view.value();
    const error = view.error();
    const rejected = {
      derivedUndefined: rejectedDerived === undefined,
      directUndefined: rejectedDirect === undefined,
      status: view.status(),
      errorName: error instanceof Error ? error.name : null,
      issuesIdentical: error instanceof Error && Reflect.get(error, "issues") === equalRejectIssues,
      derivedValidations: rejectedValidations,
      validations: equalValidations,
      sameRaw: source.value.peek() === marker,
      available: source.available.peek(),
    };

    equalReject = false;
    const retry = observeRefresh(view.revalidate());

    await Promise.race([waitForProviderStart(recovery, retry), cancelled.promise]);
    recovery.result.resolve(marker);
    requireSuccess(await Promise.race([retry, cancelled.promise]));
    const recoveredDerived = readDerived();
    const recoveredDirect = view.value();

    return JSON.stringify({
      warm,
      rejected,
      recoveredDerived,
      recoveredDirect,
      recoveredStatus: view.status(),
      recoveredErrorUndefined: view.error() === undefined,
      recoveredSameRaw: source.value.peek() === marker,
      starts: watchState.starts - starts,
      stops: watchState.stops - stops,
    });
  } finally {
    first.result.resolve(marker);
    recovery.result.resolve(marker);
    controlledProviders = undefined;
    equalMarker = undefined;
    equalReject = false;
    if (cancelEqualRecovery === cancel) cancelEqualRecovery = undefined;
  }
}
