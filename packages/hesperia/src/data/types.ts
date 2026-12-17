import type {
  AccumulatePolicy,
  ProjectionPolicy,
  ReducePolicy,
  QueryStore,
  StreamStore,
  Store,
  StoreStatus,
  StreamStatus,
} from "aeolia";
import type { Owner } from "../runtime/owner.ts";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { QueryProgressProject } from "./query-progress.ts";

/** Latest eligible cache validation issue, independent of finite request failure. */
export type ObservationIssue =
  | {
      /** The output schema returned issues rather than a value. */
      readonly kind: "schema";
      /** Original provider issues, without an accumulated history. */
      readonly issues: readonly StandardSchemaV1.Issue[];
    }
  | {
      /** Mapping or validation threw or rejected instead of returning issues. */
      readonly kind: "processing";
      /** The stage that produced the original cause. */
      readonly phase: "mapping" | "validation";
      /** Original reason, including a thrown undefined. */
      readonly cause: unknown;
    };

/** The lifecycle state published by an owner-bound task controller. */
export type TaskStatus = "idle" | "pending" | "success" | "failure" | "cancelled";

/** A callable reactive read used by Hesperia's authoring surface. */
export type Accessor<T> = () => T;

/** Context supplied to a task factory for one invocation. */
export interface TaskContext {
  /** Aborts when this invocation is cancelled or its owner is destroyed. */
  readonly signal: AbortSignal;
}

/** The callable operation constructed for one task invocation. */
export type TaskInvocation<Input = void, Output = unknown> = (
  input: Input,
) => Output | PromiseLike<Output>;

/** Factory that creates a fresh callable operation for each task invocation. */
export type TaskFactory<Input = void, Output = unknown> = (
  context: TaskContext,
) => TaskInvocation<Input, Output>;

/** Awaitable handle for one particular task invocation. */
export interface TaskRun<Output> extends PromiseLike<Output> {
  /** Monotonically increasing identity local to the task controller. */
  readonly id: number;
  /** Cancellation signal supplied to the invocation factory. */
  readonly signal: AbortSignal;

  /** Cancel this invocation; repeated cancellation is harmless. */
  cancel(reason?: unknown): void;
}

/**
 * Owner-bound task state and its latest-invocation-wins dispatcher.
 * `Optional` records parameter optionality separately from its value type.
 */
export interface Task<
  Input = void,
  Output = unknown,
  Optional extends boolean = [Input] extends [void] ? true : false,
> {
  /**
   * Start one invocation and return its directly awaitable handle.
   * @param args - The invocation input. Inferred optional parameters and `void`
   * inputs can be omitted; required parameters retain their input requirement.
   * @returns The cancellable handle for this invocation.
   */
  readonly run: (
    ...args: Optional extends true ? [input?: Input] : [input: Input]
  ) => TaskRun<Output>;
  /** Latest successful output, or `undefined` when no output is published. */
  readonly value: Accessor<Output | undefined>;
  /** Whether the latest invocation is still pending. */
  readonly pending: Accessor<boolean>;
  /** Latest declared or unexpected invocation failure. */
  readonly error: Accessor<unknown>;
  /** Current latest-invocation lifecycle state. */
  readonly status: Accessor<TaskStatus>;
}

/** Task shape accepting calls supported by every possible returned operation. */
export type InferredTask<
  Args extends unknown[],
  Operation extends TaskInvocation<never, unknown>,
> = Task<
  [Args] extends [[]]
    ? void
    : [Operation] extends [(input: infer Input) => unknown]
      ? Input
      : never,
  Awaited<ReturnType<Operation>>,
  [Operation] extends [() => unknown] ? true : false
>;

/** A live query view whose reads and await are owned by one component. */
interface QueryViewCore<T, P> {
  /** Shared query/profile issue; only valid observation publication clears it. */
  readonly observationIssue: Accessor<ObservationIssue | undefined>;
  /** The underlying store key. */
  readonly key: QueryStore<T, P>["key"];
  /** The graph owning the underlying store. */
  readonly graph: QueryStore<T, P>["graph"];
  /**
   * Live committed or predicted value read. A call while rendering content
   * consumes this query source for that rendered lifetime. If a graph reset
   * invalidates the consumed source, affected boundaries show their fallback
   * until fresh data is committed; a callback read of that unavailable source
   * throws a rendering fault and is not replayed.
   */
  readonly value: Accessor<T | undefined>;
  /** Whether this query caller is fetching or revalidating. */
  readonly pending: Accessor<boolean>;
  /** Latest shared query failure. */
  readonly error: Accessor<unknown>;
  /** Current query caller status. */
  readonly status: Accessor<StoreStatus>;
  /**
   * Wait for this caller's committed value. Closing a scoped view rejects its
   * pending waits with `AbortError`. Other callers can keep waiting on the same
   * Store. Provider cleanup can continue after this promise settles.
   */
  readonly ready: QueryStore<T, P>["ready"];
  /** The underlying Aeolia query store, for explicit interoperability. */
  readonly source: QueryStore<T, P>;
  /** Commit a local value through the underlying store. */
  readonly set: (value: T) => void;
  /** Compute and commit a local value through the underlying store. */
  readonly update: (next: (current: T | undefined) => T) => void;
  /**
   * Explicitly revalidate through the underlying query caller.
   *
   * This is an author initiated retry and re-arms Aeolia's automatic recovery
   * allowance. Awaiting a failed view uses the query member's internal
   * recovery path instead, so failed recovery remains disarmed until this
   * method is called.
   */
  readonly revalidate: QueryStore<T, P>["revalidate"];
  /**
   * Await the query state observed at the start of the await.
   *
   * A ready, stale, or revalidating query resolves immediately with a live
   * owner-bound accessor and starts a refresh when no request is pending. A
   * fetching query without committed data waits for that request; an initial
   * request failure rejects with its backend reason. An already failed query
   * rejects immediately with `{ status: "failed", error }` and starts one
   * shared recovery attempt. A failed recovery is disarmed by Aeolia until an
   * explicit {@link revalidate} call. A graph reset starts a new data epoch:
   * an awaited accessor never returns a value cached from before that reset,
   * and an accessor whose creating owner is released remains unusable.
   */
  readonly then: <TResult1 = Accessor<T>, TResult2 = never>(
    onfulfilled?: ((value: Accessor<T>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ) => PromiseLike<TResult1 | TResult2>;
}

/**
 * A query view with progress methods only when its progress type is non-never.
 *
 * @typeParam T - Complete committed query value.
 * @typeParam P - Raw progress value reported by the same query execution.
 */
export type QueryView<T, P = never> = QueryViewCore<T, P> &
  ([P] extends [never] ? {} : { readonly project: QueryProgressProject<P> });

/**
 * A configured query that may be validating input before a store exists.
 *
 * @typeParam T - Complete committed query value.
 * @typeParam P - Raw progress value reported by the same query execution.
 */
export type ValidationQueryView<T, P = never> = Omit<
  QueryView<T, P>,
  "key" | "source" | "status" | "ready"
> & {
  /** The real query key after input validation and acquisition succeed. */
  readonly key: QueryStore<T, P>["key"] | undefined;
  /** The real acquired store; absent while input is validating or has failed. */
  readonly source: QueryStore<T, P> | undefined;
  /** Input preparation is Hesperia-owned; acquired states remain Aeolia states. */
  readonly status: Accessor<StoreStatus | "validating">;
  /**
   * Wait for acquisition and any required output validation. Closing a scoped
   * view rejects its pending waits with `AbortError`, even during validation.
   */
  readonly ready: QueryStore<T, P>["ready"];
};

/** The validated result is read-only. The underlying Store retains the provider's raw value. */
export type DerivedQueryView<Raw, Completed, P = never> = Omit<
  ValidationQueryView<Completed, P>,
  "source" | "set" | "update" | "revalidate"
> & {
  readonly source: QueryStore<Raw, P> | undefined;
  readonly revalidate: QueryStore<Raw, P>["revalidate"];
};

/** A callable owner-bound view over a declared writable Aeolia store. */
export interface Cell<T> extends Accessor<T | undefined> {
  /** Commit a local value through the underlying store. */
  set(value: T): void;

  /** Compute and commit a local value through the underlying store. */
  update(next: (current: T | undefined) => T): void;

  /** The underlying Aeolia store, for explicit interoperability. */
  readonly source: Store<T>;
}

/** Aeolia's projection policy accepted by a shared feed view. */
export type FeedPolicy<T, V = T> = ProjectionPolicy<T, V>;

/** The common state accessors exposed by a non-awaitable stream view. */
interface FeedState<T, V> {
  /** Latest source value, or the initialized projected value for a policy view. */
  readonly value: Accessor<V>;
  /** Whether the shared source is awaiting its first emission. */
  readonly pending: Accessor<boolean>;
  /** Source or projection failure, if one occurred. */
  readonly error: Accessor<unknown>;
  /** The underlying stream lifecycle, including dormant `empty`. */
  readonly status: Accessor<StreamStatus>;
  /**
   * The shared Aeolia stream store, available after owner activation.
   * Reading this getter while dormant or after the owner is released throws a rendering fault.
   */
  readonly source: StreamStore<T>;
}

/**
 * A reduced or accumulated owner-bound stream view.
 *
 * Its value accessor is initialized before the source opens: accumulation
 * starts with an empty readonly array and reduction starts with `initial`.
 * A graph reset restores that initial value, including while the owner is
 * parked in the history cache. Ordinary cache restoration keeps its continuation.
 * Reset clears projection errors. Failed or completed projections remain terminal
 * and do not consume later stream emissions.
 */
export type FeedProjection<T, V> = FeedState<T, V>;

/**
 * A non-awaitable owner-bound latest-value stream view.
 *
 * Calling {@link Feed.project} creates an independent view over the same shared
 * source. Each view has its own accumulation or reduction state and listener;
 * it does not replay the source store's latest value.
 */
export interface Feed<T> extends FeedState<T, T | undefined> {
  /** Select an independent projection; the returned view cannot be projected again. */
  readonly project: {
    /**
     * Create an independent bounded accumulation view.
     *
     * The returned view is owner-bound, stays cold until owner commit, and
     * retains its own history while sharing the keyed source with this feed.
     *
     * @param policy - The positive maximum and optional overflow behavior.
     * @returns A view initialized to an empty readonly array.
     * @throws A rendering fault if called after this owner is released. An
     * invalid maximum is reported through the owner fault channel at commit.
     */
    (policy: AccumulatePolicy): FeedProjection<T, readonly T[]>;
    /**
     * Create an independent reducer view.
     *
     * The returned view is owner-bound, stays cold until owner commit, and
     * retains its own accumulator while sharing the keyed source with this
     * feed. Its value accessor starts at `policy.initial`.
     * A later `step` failure affects only this view: `status()` becomes
     * `"failed"` and `error()` returns the thrown value. Other views keep receiving events.
     *
     * @param policy - The initial accumulator and one-item reducer.
     * @returns A view initialized to the reducer's accumulator.
     * @throws A rendering fault if called after this owner is released.
     */
    <V>(policy: ReducePolicy<T, V>): FeedProjection<T, V>;
  };
}

/** Construct an owner-bound task controller. */
export type CreateTask = {
  /** Infer optional input parameters from the factory's operation. */
  <Args extends Parameters<Operation>, Output, Operation extends TaskInvocation<never, Output>>(
    owner: Owner,
    factory: (context: TaskContext) => Operation,
  ): InferredTask<Args, Operation>;
  /** Construct a controller with explicitly selected input and output types. */
  <Input = void, Output = unknown>(
    owner: Owner,
    factory: TaskFactory<Input, Output>,
  ): Task<Input, Output>;
};
