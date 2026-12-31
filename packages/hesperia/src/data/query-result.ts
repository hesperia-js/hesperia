import {
  Signal,
  captureReactiveConstruction,
  computed,
  observeQueryCommits,
  signal,
  subscribe,
} from "aeolia";
import type { Graph, QueryStore, QueryStoreLifetime, ReactiveConstruction, Readable } from "aeolia";
import { querySuccessToken, trackQuerySuccess } from "aeolia/contract";
import { sampleCaller } from "./private-query-readers.ts";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { RenderFault, reportFault, type Owner } from "../runtime/owner.ts";
import { requireOperationValue } from "../validation/operation.ts";
import {
  observeQueryValidation,
  type ValidationWorkTracker,
} from "../validation/standard-schema.ts";
import type { QueryCompletion } from "./query-validation.ts";

export type QueryResultState<T> =
  | { readonly kind: "empty" }
  | { readonly kind: "validating" }
  | { readonly kind: "value"; readonly value: T }
  | { readonly kind: "failed"; readonly reason: unknown };

export interface QueryResultConstruction<T> {
  readonly source: Readable<QueryResultState<T>>;
  readonly construction: ReactiveConstruction<QueryResultState<T>>;
  hasCurrentSelection(): boolean;
  assertCaptured(expected?: unknown): boolean;
}

export interface PreparedQueryResult<T> {
  readonly transfer: QueryResultConstruction<T>;
  read(): QueryResultState<T>;
  ready(): Promise<T>;
  progress():
    | {
        readonly state: QueryResultState<T> | { readonly kind: "interrupted" };
        readonly hasProgress: boolean;
      }
    | undefined;
}

const queryResultSources = new WeakSet<object>();

/** @internal Recognize a private result reached through another resume root. */
export function isQueryResultSource(source: object): boolean {
  return queryResultSources.has(source);
}

const empty = { kind: "empty" } as const;
const validating = { kind: "validating" } as const;

async function retireValidation(
  original: Promise<void>,
  delivered: () => Promise<void> | undefined,
): Promise<void> {
  // The schema call installs its delivery chain on this stack, after reserving
  // the pool entry. Preserve both failures if reporting a late result also fails.
  const outcomes = await Promise.allSettled([original, Promise.resolve().then(delivered)]);
  const failures = outcomes.flatMap((outcome) =>
    outcome.status === "rejected" ? [outcome.reason as unknown] : [],
  );

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Query validation observation and delivery failed");
}

export function createPreparedQueryResult<T, P>(
  owner: Owner,
  graph: Graph,
  store: QueryStore<unknown, P>,
  schema: StandardSchemaV1<unknown, T>,
  assertCurrent: () => void,
  extraLifetimes: readonly AbortSignal[],
  readLifetime: () => QueryStoreLifetime,
  retain: ValidationWorkTracker,
  completedResult: () => QueryCompletion<unknown> | undefined,
  observedValue?: (input: unknown) => { readonly value: T } | undefined,
  prepareSampleCheck?: (input: unknown) => { start(): (() => void) | undefined } | undefined,
  retainedEdit?: (input: unknown) => object | undefined,
): PreparedQueryResult<T> {
  type State = QueryResultState<T>;
  type Observed = { readonly value: T } | undefined;
  type Sample = {
    readonly input: unknown;
    readonly epoch: number;
    readonly lease: QueryStoreLifetime;
    readonly execution: object | undefined;
    readonly success: object | undefined;
    readonly state: Readable<State>;
    readonly observed: Observed;
  };
  let visible: Sample | undefined;
  let last: Sample | undefined;

  function validate(
    input: unknown,
    epoch: number,
    lease: QueryStoreLifetime,
    success: object | undefined,
    readSuccess: () => object | undefined,
  ): Readable<State> {
    const assertActive = (): void => {
      const aborted = owner.signal.aborted
        ? owner.signal
        : extraLifetimes.find((item) => item.aborted);

      if (aborted) throw aborted.reason;

      assertCurrent();

      if (epoch !== graph.resetVersion.peek() || readLifetime() !== lease || !lease.isCurrent())
        throw new RenderFault("query-reset-expired", "Query validation was superseded");
    };
    const assertSample = (): void => {
      assertActive();

      if (success !== readSuccess())
        throw new RenderFault("query-reset-expired", "A newer result superseded this validation");
    };

    try {
      assertSample();
      const sampleCheck = prepareSampleCheck?.(input);
      let delivery: Promise<void> | undefined;
      const validation = observeQueryValidation(schema, input, (original) =>
        retain(retireValidation(original, () => delivery)),
      );

      if (!validation.pending) {
        return signal<State>({
          kind: "value",
          value: requireOperationValue(validation.result, assertSample),
        });
      }

      const finishSampleCheck = sampleCheck?.start();
      const completion = new Promise<StandardSchemaV1.Result<T>>((resolve, reject) => {
        queueMicrotask(() => {
          try {
            Reflect.apply(validation.chain, validation.original, [resolve, reject]);
          } catch (reason) {
            reject(reason);
          }
        });
      });

      const state = signal<State>(validating);
      let attemptedDelivery = false;
      const publish = (next: State): void => {
        try {
          assertActive();
        } catch {
          return;
        }

        const selectedState = success === readSuccess() ? next : empty;

        attemptedDelivery = true;
        state.set(selectedState);
      };

      delivery = completion
        .then(
          (value) => {
            finishSampleCheck?.();
            publish({ kind: "value", value: requireOperationValue(value, assertSample) });
          },
          (reason: unknown) => {
            finishSampleCheck?.();
            publish({ kind: "failed", reason });
          },
        )
        .catch((reason: unknown) => {
          if (attemptedDelivery && state.peek() !== validating) {
            reportFault(owner, reason);
            return;
          }

          try {
            publish({ kind: "failed", reason });
          } catch (failure) {
            reportFault(owner, failure);
          }
        });
      assertActive();
      return state;
    } catch (reason) {
      return signal<State>({ kind: "failed", reason });
    }
  }

  const caller = sampleCaller.get(readLifetime);
  const currentSuccess = (): object | undefined =>
    caller ? querySuccessToken(caller()) : undefined;

  function currentExecution(): object | undefined {
    const snapshot = store.progress.peek();

    return snapshot.hasValue &&
      (snapshot.status === "complete" || (snapshot.status === "active" && !store.pending.peek()))
      ? snapshot.execution
      : undefined;
  }

  // Landing the superseded request still advances its success and progress.
  // The retained Store publication keeps the same checked output attempt until
  // another Store write replaces it. Operation-specific results use their own identity.
  const rawSuccess = (input: unknown) => retainedEdit?.(input) ?? currentSuccess();
  const rawExecution = (input: unknown) => (retainedEdit?.(input) ? undefined : currentExecution());

  function sample(
    input: unknown,
    epoch: number,
    lease: QueryStoreLifetime,
    observed: Observed,
    completion?: QueryCompletion<unknown>,
  ): Sample {
    const readSuccess = completion ? currentSuccess : () => rawSuccess(input);
    const success = readSuccess();
    const execution = completion?.hasProgress
      ? completion.execution
      : completion
        ? currentExecution()
        : rawExecution(input);
    const matches = (item: Sample | undefined): item is Sample =>
      item !== undefined &&
      item.epoch === epoch &&
      item.lease === lease &&
      item.observed === observed &&
      item.success === success &&
      (execution === undefined || item.execution === execution) &&
      Object.is(item.input, input);

    if (matches(visible)) return visible;
    if (matches(last)) return last;
    const state = observed
      ? signal<State>({ kind: "value", value: observed.value })
      : validate(input, epoch, lease, success, readSuccess);
    const next = { input, epoch, lease, observed, state, execution, success };

    last = next;
    return next;
  }

  function issueTransfer(): QueryResultConstruction<T> {
    const state = computed<State>(() => {
      if (transfer.source !== state) return empty;
      const epoch = Signal.subtle.untrack(() => {
        assertCurrent();
        return graph.resetVersion.peek();
      });

      if (!store.available.get()) {
        visible = undefined;
        return empty;
      }

      const value = store.value.get();
      const current = Signal.subtle.untrack(() => {
        const lease = readLifetime();

        if (!lease.isCurrent()) return undefined;

        return sample(value, epoch, lease, observedValue?.(value));
      });

      if (!current) {
        visible = undefined;
        return empty;
      }

      visible = current;
      const result = current.state.peek();

      return result.kind === "validating" ? current.state.get() : result;
    });

    queryResultSources.add(state);

    function checkSource(): void {
      if (transfer.source !== state)
        throw new RenderFault("resume-source", "The selected Query result is no longer current");
    }

    return Object.freeze({
      source: state,
      construction: captureReactiveConstruction(state),
      hasCurrentSelection() {
        checkSource();
        return currentSelection() !== undefined;
      },
      assertCaptured(expected?: unknown) {
        checkSource();
        return assertCaptured(state, expected);
      },
    });
  }

  let transfer = issueTransfer();
  let selected:
    | {
        readonly input: unknown;
        readonly epoch: number;
        readonly lease: QueryStoreLifetime;
        readonly execution: object | undefined;
        readonly success: object | undefined;
        readonly result: State;
        readonly observed: Observed;
      }
    | undefined;

  function read(): State {
    assertCurrent();

    if (!store.available.get()) {
      selected = undefined;

      return empty;
    }

    const epoch = graph.resetVersion.peek();
    const lease = readLifetime();
    const input = store.value.get();

    if (!lease.isCurrent())
      throw new RenderFault("query-reset-expired", "The acquired Query Store was retired");

    if (caller && owner.context.target !== "server") trackQuerySuccess(caller());
    const success = rawSuccess(input);

    // A Watch can publish a new checked sample without changing the raw signal.
    // Track that publication for live readers, outside the two-facet transfer source.
    const observed =
      owner.context.target === "server"
        ? Signal.subtle.untrack(() => observedValue?.(input))
        : observedValue?.(input);
    let current = transfer.source.peek();

    // The transfer Computed can depend only on native availability and value.
    // Observe refresh identity on the live view outside that Computed.
    if (owner.context.target !== "server") {
      if (caller) caller().status.get();
      else store.progress.get();
    }

    const execution = rawExecution(input);

    if (
      visible?.observed !== observed ||
      visible?.success !== success ||
      (visible && execution !== undefined && visible.execution !== execution)
    ) {
      // Equal raw writes leave the previous Computed warm. A new checked sample
      // needs its own construction so an in-flight capture cannot follow it.
      selected = undefined;
      transfer = issueTransfer();
      current = transfer.source.peek();
    }

    const result = current.kind === "validating" ? transfer.source.get() : current;

    assertCurrent();

    if (
      graph.resetVersion.peek() !== epoch ||
      readLifetime() !== lease ||
      !lease.isCurrent() ||
      !store.available.peek() ||
      !Object.is(input, store.value.peek()) ||
      success !== rawSuccess(input) ||
      (execution !== undefined && execution !== rawExecution(input)) ||
      (observedValue && Signal.subtle.untrack(() => observedValue(input)) !== observed)
    )
      throw new RenderFault("query-reset-expired", "The Query result changed during its read");

    selected = { input, epoch, lease, observed, result, execution, success };

    if (
      owner.context.target !== "server" &&
      !visible &&
      !last &&
      observed === undefined &&
      execution === undefined &&
      result.kind === "value"
    ) {
      visible = { ...selected, state: signal<State>(result) };
    }

    return result;
  }

  function currentSelection(): State | undefined {
    assertCurrent();
    if (selected === undefined) return undefined;

    if (
      selected.epoch !== graph.resetVersion.peek() ||
      selected.execution !== rawExecution(selected.input) ||
      selected.lease !== readLifetime() ||
      !selected.lease.isCurrent() ||
      selected.success !== rawSuccess(selected.input) ||
      !store.available.peek() ||
      !Object.is(selected.input, store.value.peek()) ||
      selected.observed !== observedValue?.(selected.input)
    )
      throw new RenderFault("resume-source", "The selected Query result is no longer current");

    return selected.result;
  }

  function assertCaptured(state: Signal.Computed<State>, expected?: unknown): boolean {
    const result = currentSelection();

    if (!result) return false;
    const sources = Signal.subtle.introspectSources(state);

    if (
      (result.kind !== "value" && result.kind !== "failed") ||
      selected?.observed !== visible?.observed ||
      (expected !== undefined && expected !== result) ||
      sources.length !== 2 ||
      !sources.some((source) => source === store.available) ||
      !sources.some((source) => source === store.value)
    )
      throw new RenderFault("resume-source", "The selected Query has no portable terminal result");

    return true;
  }

  let terminal: { completion: QueryCompletion<unknown>; sample: Sample } | undefined;
  let unavailable: RenderFault | undefined;

  function progress(): ReturnType<PreparedQueryResult<T>["progress"]> {
    assertCurrent();
    const lease = readLifetime();
    const interrupted = { state: { kind: "interrupted" }, hasProgress: false } as const;

    if (!lease.active.get() || !lease.isCurrent()) return interrupted;

    const completion = completedResult();

    if (!completion) {
      unavailable ??= new RenderFault(
        "query-unavailable",
        "The completed request predates output observation",
      );

      return { state: { kind: "failed" as const, reason: unavailable }, hasProgress: false };
    }

    if (
      terminal?.completion !== completion ||
      terminal.sample.lease !== lease ||
      terminal.sample.success !== currentSuccess()
    ) {
      const next = sample(
        completion.value,
        graph.resetVersion.get(),
        lease,
        observedValue?.(completion.value),
        completion,
      );

      // A synchronous schema may start a new execution.
      if (
        !lease.isCurrent() ||
        completedResult() !== completion ||
        next.success !== currentSuccess()
      )
        return store.progress.peek().status === "complete" ? interrupted : undefined;

      terminal = { completion, sample: next };
    }

    return { state: terminal.sample.state.get(), hasProgress: completion.hasProgress };
  }

  function ready(): Promise<T> {
    const epoch = graph.resetVersion.peek();
    const signals = new Set([owner.signal, ...extraLifetimes]);

    function closing(): boolean {
      // A root revokes its environment before aborting its children.
      for (let current: Owner | null = owner; current; current = current.parent) {
        if (current.state === "cleaning" || current.state === "destroyed") return true;
      }

      return false;
    }

    const closed = () => new DOMException("Query view closed", "AbortError");
    const promise = new Promise<T>((resolve, reject) => {
      let done = false;
      let stopValue: (() => void) | undefined;
      const stops: (() => void)[] = [];
      const stopSafely = (stop: () => void): void => {
        try {
          stop();
        } catch (reason) {
          queueMicrotask(() => {
            const report = (): void => {
              try {
                reportFault(owner, reason);
              } catch (failure) {
                console.error(
                  new AggregateError([reason, failure], "Query wait cleanup reporting failed", {
                    cause: reason,
                  }),
                );
              }
            };

            void promise.then(report, report);
          });
        }
      };
      const enroll = (stop: () => void): void => {
        if (done) stopSafely(stop);
        else stops.push(stop);
      };
      const finish = (action: () => void): void => {
        if (done) return;
        done = true;
        if (stopValue) stopSafely(stopValue);
        for (const stop of stops) stopSafely(stop);
        action();
      };
      const fail = (reason: unknown): void => finish(() => reject(reason));

      try {
        owner.assertReadable();
        assertCurrent();

        for (const item of signals) {
          const abort = (): void => fail(closing() ? closed() : item.reason);

          if (item.aborted) {
            abort();
            return;
          }

          item.addEventListener("abort", abort, { once: true });
          enroll(() => item.removeEventListener("abort", abort));
        }

        enroll(
          subscribe(graph.resetVersion, (version) => {
            if (version !== epoch)
              fail(new RenderFault("query-reset-expired", "Query validation was superseded"));
          }),
        );
        if (done) return;
        void store.ready
          .then(() => {
            if (done) return;
            const lease = readLifetime();

            if (readLifetime() !== lease || !lease.isCurrent())
              throw new RenderFault("query-reset-expired", "The acquired query Store was retired");

            enroll(
              subscribe(lease.active, (current) => {
                if (!current)
                  fail(
                    new RenderFault("query-reset-expired", "The acquired query Store was retired"),
                  );
              }),
            );
            if (done) return;
            let revision = 0;

            enroll(
              observeQueryCommits(store, function select(snapshot): void {
                const selected = ++revision;

                if (!snapshot.hasValue) return;
                queueMicrotask(() => {
                  if (done || selected !== revision) return;

                  try {
                    assertCurrent();

                    if (readLifetime() !== lease || !lease.isCurrent())
                      throw new RenderFault(
                        "query-reset-expired",
                        "The acquired query Store was retired",
                      );

                    if (stopValue) {
                      const retire = stopValue;

                      stopValue = undefined;
                      stopSafely(retire);
                    }

                    const live = (): boolean =>
                      !done &&
                      selected === revision &&
                      readLifetime() === lease &&
                      lease.isCurrent();

                    if (!live()) return;

                    const checked = observedValue?.(snapshot.value);

                    if (!live()) return;

                    const pending = sample(snapshot.value, epoch, lease, checked);

                    if (!live()) return;

                    const selectedState = observedValue
                      ? computed<State>(() => {
                          if (!live()) return empty;
                          const observed = observedValue(snapshot.value);

                          return observed
                            ? { kind: "value", value: observed.value }
                            : pending.state.get();
                        })
                      : pending.state;
                    const stop = subscribe(selectedState, (value) => {
                      if (!live() || value.kind === "validating") return;

                      queueMicrotask(() => {
                        if (!live()) return;

                        try {
                          if (pending.success !== rawSuccess(snapshot.value)) {
                            select(snapshot);
                            return;
                          }

                          const result = selectedState.peek();

                          if (!live()) return;

                          if (pending.success !== rawSuccess(snapshot.value)) {
                            select(snapshot);
                            return;
                          }

                          if (result.kind === "value") finish(() => resolve(result.value));
                          else if (result.kind === "failed") fail(result.reason);
                        } catch (reason) {
                          if (live()) fail(reason);
                        }
                      });
                    });

                    if (done || selected !== revision) stopSafely(stop);
                    else stopValue = stop;
                  } catch (reason) {
                    if (!done && selected === revision) fail(reason);
                  }
                });
              }),
            );
          })
          .catch(fail);
      } catch (reason) {
        fail(reason);
      }
    });

    return promise.then((value) => {
      if (closing()) throw closed();
      owner.assertReadable();

      if (graph.resetVersion.peek() !== epoch)
        throw new RenderFault("query-reset-expired", "Query validation was superseded");

      assertCurrent();
      return value;
    });
  }
  return Object.freeze({
    get transfer() {
      return transfer;
    },
    read,
    ready,
    progress,
  });
}
