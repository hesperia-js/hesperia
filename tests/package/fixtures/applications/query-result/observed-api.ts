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

type MessageView = ReturnType<typeof api.message>;

type RefreshOutcome =
  | { readonly status: "fulfilled" }
  | { readonly status: "rejected"; readonly reason: unknown };

type PairedRefresh = {
  readonly first: ProviderGate;
  readonly second: ProviderGate;
  readonly sibling: MessageView;
  readonly callsBeforeReset: number;
  readonly callsDuringReset: number;
  readonly callsBefore: number;
  firstSettled: boolean;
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
          calls: providerCalls.count,
          starts: watchState.starts,
          stops: watchState.stops,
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

export async function startPair(view: MessageView, sibling: MessageView): Promise<string> {
  pairStage("entered");

  if (pair || controlledProviders || heldRefresh || heldValidation)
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
  const callsBeforeReset = providerCalls.count;
  const first = providerGate();
  const second = providerGate();

  pairStage("reset-started");
  await graph.reset();
  pairStage("reset-completed");

  const callsBefore = providerCalls.count;
  const callsDuringReset = callsBefore - callsBeforeReset;
  const state: PairedRefresh = {
    first,
    second,
    sibling,
    callsBeforeReset,
    callsDuringReset,
    callsBefore,
    firstSettled: false,
  };

  pair = state;
  controlledProviders = [first, second];
  state.firstOutcome = observeRefresh(view.revalidate(), () => {
    state.firstSettled = true;
  });
  pairStage("request-returned");
  await waitForProviderStart(first, state.firstOutcome);
  pairStage("provider-started");
  return JSON.stringify({
    phase: "first",
    callsBeforeReset,
    callsDuringReset,
    calls: providerCalls.count - callsBefore,
  });
}

export async function startSibling(): Promise<string> {
  const state = pair;

  if (!state?.firstOutcome || state.secondOutcome) throw new Error("Missing first refresh");

  state.secondOutcome = observeRefresh(state.sibling.revalidate());
  pairStage("sibling-request-returned");
  await waitForProviderStart(state.second, state.secondOutcome);
  pairStage("sibling-provider-started");
  state.second.result.resolve({ value: "second-response" });
  requireSuccess(await state.secondOutcome);

  // Yield one task so any incorrectly shared completion can settle.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  if (state.firstSettled) requireSuccess(await state.firstOutcome);
  return JSON.stringify({
    phase: "second",
    callsBeforeReset: state.callsBeforeReset,
    callsDuringReset: state.callsDuringReset,
    firstSettled: state.firstSettled,
    second: "fulfilled",
    calls: providerCalls.count - state.callsBefore,
  });
}

export async function releasePair(): Promise<string> {
  const state = pair;

  if (!state) throw new Error("Missing paired refresh");

  try {
    state.second.result.resolve({ value: "second-response" });
    const firstSettledBeforeRelease = state.firstSettled;

    state.first.result.resolve({ value: "first-response" });
    if (state.firstOutcome) requireSuccess(await state.firstOutcome);
    if (state.secondOutcome) requireSuccess(await state.secondOutcome);
    if (!state.firstOutcome || !state.secondOutcome) return JSON.stringify({ phase: "cleaned" });
    return JSON.stringify({
      phase: "released",
      callsBeforeReset: state.callsBeforeReset,
      callsDuringReset: state.callsDuringReset,
      firstSettledBeforeRelease,
      first: "fulfilled",
      calls: providerCalls.count - state.callsBefore,
    });
  } finally {
    controlledProviders = undefined;
    pair = undefined;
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
