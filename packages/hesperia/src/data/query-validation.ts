import { computed, observeQueryCommits, observeQueryProgress, signal, subscribe } from "aeolia";
import type { Graph, QueryStore, QueryStoreLifetime, Readable, StoreStatus } from "aeolia";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { RenderFault, reportFault, type Owner } from "../runtime/owner.ts";
import { requireOperationValue } from "../validation/operation.ts";
import { mapStandardSchema, type ValidationWorkTracker } from "../validation/standard-schema.ts";
import { frameworkAwaitRegistration, registerFrameworkAwaitable } from "./protocol.ts";
import type {
  PreparedQueryProgressPolicy,
  QueryProgressProject,
  QueryProgressView,
} from "./query-progress.ts";
import type { Accessor, ObservationIssue, ValidationQueryView } from "./types.ts";

type DerivedState<T> =
  | { readonly kind: "empty" }
  | { readonly kind: "validating" }
  | { readonly kind: "value"; readonly value: T }
  | { readonly kind: "failed"; readonly reason: unknown };

const empty = { kind: "empty" } as const;
const validating = { kind: "validating" } as const;

interface DerivedQueryViewCore<Source, Output, Progress> {
  readonly graph: Graph["id"];
  readonly key: QueryStore<Source, Progress>["key"] | undefined;
  readonly source: QueryStore<Source, Progress> | undefined;
  readonly observationIssue: Accessor<ObservationIssue | undefined>;
  /** Current validated value. */
  readonly value: Accessor<Output | undefined>;
  /** Validate the latest committed value after the acquired source is ready. */
  readonly ready: Promise<Output>;
  readonly pending: Accessor<boolean>;
  readonly error: Accessor<unknown>;
  readonly status: Accessor<StoreStatus | "validating">;
  readonly revalidate: QueryStore<Source, Progress>["revalidate"];
  /** Await a live accessor to this caller's validated value. */
  readonly then: PromiseLike<Accessor<Output>>["then"];
}

export type DerivedQueryView<Source, Output, Progress> = DerivedQueryViewCore<
  Source,
  Output,
  Progress
> &
  ([Progress] extends [never] ? {} : { readonly project: QueryProgressProject<Progress> });

interface QueryCompletion<T> {
  readonly execution: object;
  readonly hasProgress: boolean;
  readonly value: T;
}

/** Remember only results observed in the owning application and security context. @internal */
export function createQueryCompletionTracker<T>() {
  const completions = new WeakMap<object, QueryCompletion<T>>();
  const active = new WeakMap<object, ReturnType<typeof observeCompletion<T>>>();

  return (store: QueryStore<T, unknown>, lease: QueryStoreLifetime) => {
    const identity = store.value;
    const existing = active.get(identity);
    // Equal writes can skip commit notifications. A later view must use the
    // observer that was already present when the request ran.
    const current = existing?.lease.isCurrent()
      ? existing
      : observeCompletion(store, lease, completions);

    if (current !== existing) active.set(identity, current);

    current.views++;
    let stopped = false;

    return {
      read: current.read,
      stop() {
        if (stopped) return;

        stopped = true;
        current.views--;

        if (current.views !== 0) return;
        if (active.get(identity) === current) active.delete(identity);

        try {
          if (current.lease.isCurrent()) current.read();
        } finally {
          current.stop();
        }
      },
    };
  };
}

function observeCompletion<T>(
  store: QueryStore<T, unknown>,
  lease: QueryStoreLifetime,
  completions: WeakMap<object, QueryCompletion<T>>,
) {
  const progress = observeQueryProgress(store);
  const initial = progress.capture();
  const previous = initial.status === "complete" ? initial.execution : undefined;
  let base: { readonly value: T } | undefined;

  function read() {
    const { status, execution, hasValue } = progress.capture();

    if (status !== "complete" || !execution) return undefined;

    const saved = completions.get(execution);

    if (saved) return saved;

    // A complete seed can predate this view and a subsequent manual write.
    if (!base || execution === previous) return undefined;

    const completion = { execution, hasProgress: hasValue, value: base.value };

    completions.set(execution, completion);

    return completion;
  }

  const stop = observeQueryCommits(store, (next) => {
    if (base) read();

    base = next.hasValue ? next : undefined;

    // Provider settlement clears pending before announcing progress completion.
    // A direct write during the request leaves pending set.
    const snapshot = progress.capture();

    if (
      base &&
      snapshot.status === "active" &&
      snapshot.execution &&
      !store.pending.peek() &&
      !completions.has(snapshot.execution)
    ) {
      completions.set(snapshot.execution, {
        execution: snapshot.execution,
        hasProgress: snapshot.hasValue,
        value: base.value,
      });
    }
  });

  return { lease, views: 0, read, stop };
}

/** Validate the displayed value for this caller; keep its ordinary writable Store as source. @internal */
export function deriveQueryView<Source, Output, Progress>(
  owner: Owner,
  graph: Graph,
  raw: ValidationQueryView<Source, Progress>,
  schema: StandardSchemaV1<Source, Output>,
  assertCurrent: () => void,
  extraLifetimes: readonly AbortSignal[],
  acquisitionLifetime: () => QueryStoreLifetime | undefined,
  completedResult: () => QueryCompletion<Source> | undefined,
  track: ValidationWorkTracker,
  observedValue?: (input: Source) => { readonly value: Output } | undefined,
): DerivedQueryView<Source, Output, Progress> {
  type State = DerivedState<Output>;
  interface ValidationSample {
    readonly value: Source;
    readonly execution: object | undefined;
    readonly epoch: number;
    readonly lease: QueryStoreLifetime | undefined;
    readonly observed: { readonly value: Output } | undefined;
    readonly state: Readable<State>;
  }

  let lastValidation: ValidationSample | undefined;
  let visibleSample: ValidationSample | undefined;

  function validate(value: Source, epoch: number, lease?: QueryStoreLifetime): Readable<State> {
    try {
      assertCurrent();
      const result = mapStandardSchema(
        schema,
        value,
        (settled) => ({ kind: "value" as const, value: requireOperationValue(settled) }),
        track,
      );

      if ("kind" in result) return signal<State>(result);

      const state = signal<State>(validating);

      const publish = (next: State): void => {
        if (owner.signal.aborted || extraLifetimes.some((signal) => signal.aborted)) return;
        if (epoch !== graph.resetVersion.peek() || (lease && !lease.isCurrent())) return;

        try {
          assertCurrent();
        } catch {
          return;
        }

        state.set(next);
      };

      void Promise.resolve(result)
        .then(publish, (reason: unknown) => publish({ kind: "failed", reason }))
        .catch((reason: unknown) => reportFault(owner, reason));

      return state;
    } catch (reason) {
      return signal<State>({ kind: "failed", reason });
    }
  }

  function validateSample(
    value: Source,
    epoch: number,
    lease?: QueryStoreLifetime,
  ): ValidationSample {
    const observed = lease?.isCurrent() ? observedValue?.(value) : undefined;
    const source = lease?.isCurrent() ? raw.source : undefined;
    const snapshot = source?.progress.get();
    // A refresh can finish with the same committed object and a new execution.
    // The landing batch clears pending before it announces progress completion.
    const execution =
      snapshot?.hasValue &&
      (snapshot.status === "complete" || (snapshot.status === "active" && !source?.pending.peek()))
        ? snapshot.execution
        : undefined;

    function matches(sample: ValidationSample | undefined): sample is ValidationSample {
      return (
        sample?.epoch === epoch &&
        sample.lease === lease &&
        sample.observed === observed &&
        (execution === undefined || sample.execution === execution) &&
        Object.is(sample.value, value)
      );
    }

    if (matches(visibleSample)) return visibleSample;

    if (matches(lastValidation)) return lastValidation;

    const state = observed
      ? signal<State>({ kind: "value", value: observed.value })
      : validate(value, epoch, lease);

    lastValidation = { value, execution, epoch, lease, observed, state };

    return lastValidation;
  }

  const derived = computed<State>(() => {
    assertCurrent();
    const epoch = graph.resetVersion.get();
    const source = raw.source;
    const lease = acquisitionLifetime();
    const current = lease?.active.get();

    if (!source?.available.get()) {
      visibleSample = undefined;

      return empty;
    }

    // A stable handle can display a later value after its acquisition lease has expired.
    const sample = validateSample(source.value.get() as Source, epoch, current ? lease : undefined);

    visibleSample = sample;
    const state = sample.state.peek();

    // Only a pending result needs a wake-up from the local validator.
    if (state.kind === "validating") return sample.state.get();

    return state;
  });
  const authority = computed(() => {
    try {
      graph.resetVersion.get();
      void raw.source;
      assertCurrent();
      return { current: true as const };
    } catch (reason) {
      return { current: false as const, reason };
    }
  });
  const registration = frameworkAwaitRegistration(raw);

  function waitForResult(
    consumer: Owner,
    kind: "ready" | "accessor",
    start: (
      observe: (state: Readable<State>, isCurrent?: () => boolean) => void,
      reject: (reason: unknown) => void,
      active: () => boolean,
      enroll: (stop: () => void) => void,
    ) => void,
  ): Promise<Output> {
    const epoch = graph.resetVersion.peek();
    const assertEpoch = (): void => {
      if (graph.resetVersion.peek() !== epoch)
        throw new RenderFault("query-reset-expired", "Query validation was superseded");
    };
    const lifetimes = new Set([owner.signal, consumer.signal, ...extraLifetimes]);

    function closingReady(): boolean {
      if (kind !== "ready") return false;

      // A root revokes its environment before aborting its children.
      for (let current: Owner | null = owner; current; current = current.parent) {
        if (current.state === "cleaning" || current.state === "destroyed") return true;
      }

      return false;
    }

    const closed = () => new DOMException("Query view closed", "AbortError");

    const result = new Promise<Output>((resolve, reject) => {
      let done = false;
      const stops: (() => void)[] = [];
      let stopValue: (() => void) | undefined;

      function stopWaiting(stop: () => void): void {
        try {
          stop();
        } catch (reason) {
          // Wait for the original result and its authority checks before reporting.
          queueMicrotask(() => {
            const report = () => {
              try {
                reportFault(consumer, reason);
              } catch (reportingFailure) {
                console.error(
                  new AggregateError(
                    [reason, reportingFailure],
                    "Query wait cleanup reporting failed",
                    { cause: reason },
                  ),
                );
              }
            };

            void result.then(report, report);
          });
        }
      }
      function enroll(stop: () => void): void {
        if (done) stopWaiting(stop);
        else stops.push(stop);
      }
      function finish(action: () => void): void {
        if (done) return;
        done = true;
        if (stopValue !== undefined) stopWaiting(stopValue);
        for (const stop of stops) stopWaiting(stop);
        action();
      }
      const fail = (reason: unknown): void => finish(() => reject(reason));
      const observe = (state: Readable<State>, isCurrent = (): boolean => true): void => {
        if (done || !isCurrent()) return;

        const previous = stopValue;

        stopValue = undefined;
        if (previous !== undefined) stopWaiting(previous);
        if (done || !isCurrent()) return;
        assertCurrent();

        const stop = subscribe(state, (settled) => {
          if (done || !isCurrent()) return;

          if (settled.kind === "value") finish(() => resolve(settled.value));
          else if (settled.kind === "failed") fail(settled.reason);
        });

        if (done) stopWaiting(stop);
        else stopValue = stop;
      };

      try {
        consumer.assertReadable();

        for (const lifetime of lifetimes) {
          const abort = (): void => fail(closingReady() ? closed() : lifetime.reason);

          if (lifetime.aborted) {
            abort();
            return;
          }

          lifetime.addEventListener("abort", abort, { once: true });
          enroll(() => lifetime.removeEventListener("abort", abort));
        }

        enroll(
          subscribe(graph.resetVersion, (version) => {
            if (version !== epoch)
              fail(new RenderFault("query-reset-expired", "Query validation was superseded"));
          }),
        );
        if (done) return;
        enroll(
          subscribe(authority, (check) => {
            if (!check.current) fail(check.reason);
          }),
        );
        if (!done) start(observe, fail, () => !done, enroll);
      } catch (reason) {
        fail(reason);
      }
    }).then((value) => {
      if (closingReady()) throw closed();
      consumer.assertReadable();
      assertEpoch();
      assertCurrent();
      return value;
    });

    return result;
  }

  function wait(consumer: Owner): Promise<Accessor<Output>> {
    let readSource!: Accessor<Source>;

    return waitForResult(consumer, "accessor", (observe, fail, active) => {
      const sourceWait =
        registration?.kind === "query" && registration.waitForOwner
          ? (registration.waitForOwner(consumer) as PromiseLike<Accessor<Source>>)
          : raw.then((accessor) => accessor);

      void Promise.resolve(sourceWait)
        .then((accessor) => {
          if (!active()) return;
          readSource = accessor;
          observe(derived);
        })
        .catch(fail);
    }).then(() => () => {
      readSource();
      const state = derived.get();

      if (state.kind === "value") return state.value;
      if (state.kind === "failed") throw state.reason;
      throw new RenderFault("query-unavailable", "The current query value is not validated");
    });
  }

  const view: DerivedQueryViewCore<Source, Output, Progress> = {
    graph: raw.graph,
    get key() {
      return raw.key;
    },
    get source() {
      return raw.source;
    },
    get ready() {
      return waitForResult(owner, "ready", (observe, fail, active, enroll) => {
        void raw.ready
          .then(() => {
            if (!active()) return;

            const store = raw.source;
            const lease = acquisitionLifetime();
            const epoch = graph.resetVersion.peek();
            const retired = (): RenderFault =>
              new RenderFault("query-reset-expired", "The acquired query Store was retired");

            if (store === undefined || lease === undefined || !lease.isCurrent()) {
              fail(retired());
              return;
            }

            enroll(
              subscribe(lease.active, (current) => {
                if (!current) fail(retired());
              }),
            );

            if (!active()) return;

            let revision = 0;

            enroll(
              observeQueryCommits(store, (snapshot) => {
                const observed = ++revision;

                if (!snapshot.hasValue) return;

                // Outside the SDK notification, validation may run authored code.
                queueMicrotask(() => {
                  if (!active() || observed !== revision) return;

                  try {
                    if (acquisitionLifetime() !== lease || !lease.isCurrent()) {
                      fail(retired());
                      return;
                    }

                    const sample = validateSample(snapshot.value, epoch, lease);

                    const current = () =>
                      active() &&
                      observed === revision &&
                      acquisitionLifetime() === lease &&
                      lease.isCurrent();

                    // An accepted Watch update can supersede pending validation even
                    // when the raw Store keeps the exact same value.
                    const result =
                      observedValue && sample.state.peek().kind === "validating"
                        ? computed<State>(() => {
                            if (!current()) return empty;
                            const checked = observedValue(snapshot.value);

                            return checked
                              ? { kind: "value", value: checked.value }
                              : sample.state.get();
                          })
                        : sample.state;

                    observe(result, current);
                  } catch (reason) {
                    fail(reason);
                  }
                });
              }),
            );
          })
          .catch(fail);
      });
    },
    observationIssue: raw.observationIssue,
    value() {
      raw.value();
      const state = derived.get();

      return state.kind === "value" ? state.value : undefined;
    },
    pending() {
      return raw.pending() || derived.get().kind === "validating";
    },
    error() {
      const rawError = raw.error();
      const state = derived.get();

      return state.kind === "failed" ? state.reason : rawError;
    },
    status() {
      const status = raw.status();
      const state = derived.get();

      if (state.kind === "failed") return "failed";
      if (state.kind === "validating") return "validating";
      return status;
    },
    revalidate: raw.revalidate,
    // The framework uses this query as a PromiseLike live accessor.
    // oxlint-disable-next-line unicorn/no-thenable
    then(onfulfilled, onrejected) {
      return wait(owner).then(onfulfilled, onrejected);
    },
  };

  if ("project" in raw) {
    let last: { completion: QueryCompletion<Source>; sample: ValidationSample } | undefined;

    const interrupted = { state: { kind: "interrupted" }, hasProgress: false } as const;
    const projectRaw = raw.project as (
      policy?: PreparedQueryProgressPolicy<Progress>,
    ) => QueryProgressView<unknown>;
    const project = ((policy?: PreparedQueryProgressPolicy<Progress>) => {
      const progress = projectRaw(policy);
      let unavailable: RenderFault | undefined;
      const checked = () => {
        if (progress.status() !== "complete") return undefined;

        const lease = acquisitionLifetime();

        if (!lease?.active.get() || !lease.isCurrent()) return interrupted;

        const completion = completedResult();

        if (!completion) {
          unavailable ??= new RenderFault(
            "query-unavailable",
            "The completed request predates output observation",
          );

          return { state: { kind: "failed" as const, reason: unavailable }, hasProgress: false };
        }

        if (last?.completion !== completion) {
          const sample = validateSample(completion.value, graph.resetVersion.get(), lease);

          // A synchronous schema can refresh the query before returning.
          if (!lease.isCurrent() || completedResult() !== completion)
            return progress.status() === "complete" ? interrupted : undefined;

          last = { completion, sample };
        }

        return { state: last.sample.state.get(), hasProgress: completion.hasProgress };
      };

      return Object.freeze({
        value: progress.value,
        pending() {
          const validation = checked();

          return validation?.state.kind === "validating"
            ? !validation.hasProgress
            : progress.pending();
        },
        status() {
          const validation = checked();

          if (validation?.state.kind === "interrupted") return "interrupted";

          if (validation?.state.kind === "failed") return "failed";

          if (validation?.state.kind === "validating")
            return validation.hasProgress ? "streaming" : "pending";

          return progress.status();
        },
        error() {
          const validation = checked();

          return validation?.state.kind === "failed" ? validation.state.reason : progress.error();
        },
      });
    }) as QueryProgressProject<Progress>;

    Object.assign(view, { project });
  }

  return registerFrameworkAwaitable(
    Object.freeze(view) as DerivedQueryView<Source, Output, Progress>,
    owner,
    "query",
    wait,
    registration?.kind === "query" ? registration.onConsume : undefined,
  );
}
