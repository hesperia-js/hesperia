import { callQueryWithProgress, normalizeOperationArguments, signal, subscribe } from "aeolia";
import type {
  Contract,
  ContractApi,
  Graph,
  MemberOf,
  MutationDefinition,
  MutationOptions,
  OperationDefinition,
  OperationTree,
  QueryDefinition,
  QueryStore,
  Store,
  StoreDefinition,
  StoreOptions,
  StreamDefinition,
  StreamStore,
  ValueOptions,
  queryOptions,
} from "aeolia";
import { RenderFault, reportFault, type Owner } from "../runtime/owner.ts";
import { projectPolicyFor } from "../runtime/project-policy.ts";
import { isNonArrayObject, isNonNullObject } from "../utils.ts";
import { createChannelView } from "./channel.ts";
import { isChannelIncoming, registeredChannel } from "./channel-registry.ts";
import type { ChannelDeclaration, ChannelView } from "./channel-types.ts";
import { createFeed } from "./feed.ts";
import { createPreparedQueryView, createQueryView } from "./query.ts";
import { createTask } from "./task.ts";
import type { NativeOperationPolicy } from "../validation/native-operation.ts";
import { nativeQueryRegistration, type NativeQueryProfile } from "./native-observation.ts";
import { currentDataBindingEnvironment } from "./environment.ts";
import { createRegisteredRawQuery } from "./query-binding.ts";
import type { DerivedQueryView } from "./query-validation.ts";
import type {
  Accessor,
  Cell,
  Feed,
  QueryView,
  Task,
  TaskRun,
  ValidationQueryView,
} from "./types.ts";

type BrandedOperationOptions<Options extends StoreOptions<any> | MutationOptions> = ReturnType<
  typeof queryOptions<Options>
>;
type FiniteOperation = Extract<OperationDefinition, { readonly kind: "query" | "mutation" }>;
type OperationPolicies = ReadonlyMap<FiniteOperation, NativeOperationPolicy>;
type QueryApiMember = (
  ...args: [input?: unknown, options?: StoreOptions<unknown>]
) => QueryStore<unknown>;

/** One Query member issued by an Owner-bound contract API. @internal */
export interface OwnerBoundQueryApiMember {
  readonly owner: Owner;
  readonly graph: Graph;
  readonly definition: object;
  readonly registration: object | undefined;
  readonly apiMember: Function;
  readonly receiver: object;
  readonly nativeMember: QueryApiMember;
  readonly nativeReceiver: object;
}

const ownerBoundQueryApiMembers = new WeakMap<
  object,
  ReadonlyMap<string, OwnerBoundQueryApiMember>
>();

/** Resolve an unchanged own-data Query member from its issuing API. @internal */
export function resolveOwnerBoundQueryApiMember(
  owner: Owner,
  boundApi: unknown,
  memberName: string,
): OwnerBoundQueryApiMember | undefined {
  if (boundApi === null || typeof boundApi !== "object" || typeof memberName !== "string")
    return undefined;

  const member = ownerBoundQueryApiMembers.get(boundApi)?.get(memberName);

  if (
    member === undefined ||
    member.owner !== owner ||
    member.receiver !== boundApi ||
    !Object.isFrozen(boundApi)
  )
    return undefined;

  const descriptor = Object.getOwnPropertyDescriptor(boundApi, memberName);
  const nativeDescriptor = Object.getOwnPropertyDescriptor(member.nativeReceiver, memberName);

  if (
    !descriptor ||
    !("value" in descriptor) ||
    descriptor.value !== member.apiMember ||
    !nativeDescriptor ||
    !("value" in nativeDescriptor) ||
    nativeDescriptor.value !== member.nativeMember ||
    member.registration !==
      nativeQueryRegistration(member.definition as QueryDefinition<any, any, string, any>)
  )
    return undefined;

  return member;
}

/**
 * Owner-bound mutation controller returned by an adapted contract member.
 *
 * Construction is dormant. The mutation payload and optional Aeolia
 * cancellation/optimistic options are supplied to each invocation, so one
 * controller can be reused for multiple independent submissions.
 */
export type MutationTask<Input, Output> = Omit<Task<Input, Output>, "run"> & {
  /**
   * Start a mutation, immediately cancelling this controller's previous run.
   * @param input - Payload for this invocation, passed to the Aeolia mutation.
   * @param options - Per-invocation Aeolia cancellation and optimistic options.
   * @returns A cancellable handle that resolves this invocation's result or rejects
   * its failure/cancellation. Superseded results cannot replace controller state.
   * A graph reset cancels a pending invocation and keeps the last successful
   * value visible until this controller starts another run.
   * @throws A rendering fault if called in a component body or after teardown starts.
   */
  readonly run: ((input: Input, options?: MutationOptions) => TaskRun<Output>) &
    ([Input] extends [void | undefined]
      ? (() => TaskRun<Output>) &
          ((
            options: BrandedOperationOptions<MutationOptions>,
            overrides?: MutationOptions,
          ) => TaskRun<Output>)
      : {});
};

interface MutationInvocation {
  readonly sequence: number;
  readonly version: number;
  readonly context: Owner["context"];
  handle?: TaskRun<unknown>;
  resetReason?: unknown;
  finished?: boolean;
}

type RawProfileResult<Source, Output, P, Mode> = Mode extends "input"
  ? ValidationQueryView<Source, P>
  : DerivedQueryView<Source, Output, P>;

type RegisteredMember<Input, Source, Output, P, Mode> = Mode extends "observed"
  ? ((input: Input, options?: StoreOptions<Output>) => ValidationQueryView<Output, P>) &
      ([Input] extends [void | undefined] ? () => ValidationQueryView<Output, P> : {})
  : ((input: Input, options?: StoreOptions<Source>) => RawProfileResult<Source, Output, P, Mode>) &
      ([Input] extends [void | undefined]
        ? (() => RawProfileResult<Source, Output, P, Mode>) &
            ((
              options: BrandedOperationOptions<StoreOptions<Source>>,
              overrides?: StoreOptions<Source>,
            ) => RawProfileResult<Source, Output, P, Mode>)
        : {});

/** Map an Aeolia contract declaration to Hesperia's owner-bound member shape. */
export type HesperiaMember<D, Validating extends boolean = false> =
  D extends QueryDefinition<infer I, infer T, any, infer Progress>
    ? D extends NativeQueryProfile<infer Raw, infer Completed, infer P, infer Mode>
      ? RegisteredMember<Raw, T, Completed, P, Mode>
      : ((
          input: I,
          options?: StoreOptions<T>,
        ) => Validating extends true ? ValidationQueryView<T, Progress> : QueryView<T, Progress>) &
          ([I] extends [void | undefined]
            ? (() => Validating extends true
                ? ValidationQueryView<T, Progress>
                : QueryView<T, Progress>) &
                ((
                  options: BrandedOperationOptions<StoreOptions<T>>,
                  overrides?: StoreOptions<T>,
                ) => Validating extends true
                  ? ValidationQueryView<T, Progress>
                  : QueryView<T, Progress>)
            : {})
    : D extends MutationDefinition<infer I, infer R>
      ? () => MutationTask<I, R>
      : D extends ChannelDeclaration<infer Opening, infer Incoming, infer Message, infer Result>
        ? ((opening: Opening) => ChannelView<Incoming, Message, Result>) &
            ([Opening] extends [void | undefined]
              ? () => ChannelView<Incoming, Message, Result>
              : {})
        : D extends StreamDefinition<infer I, infer T, any>
          ? (input: I, options?: ValueOptions<T>) => Feed<T>
          : D extends StoreDefinition<infer T, any>
            ? () => Cell<T>
            : D extends OperationTree
              ? { readonly [K in keyof D]: HesperiaMember<D[K], Validating> }
              : never;

/** Hesperia's owner-bound projection of an Aeolia contract tree. */
export type HesperiaContractApi<C extends Contract, Validating extends boolean = false> =
  C extends Contract<infer T>
    ? { readonly [K in keyof T]: HesperiaMember<T[K], Validating> }
    : never;

/**
 * Adapt the public Aeolia graph API to Hesperia's owner-bound data handles.
 *
 * The contract is passed explicitly because Aeolia's public `Graph` deliberately
 * exposes no declaration-tree introspection. Query members are materialized when
 * called, stream and channel members remain dormant until owner commit, and
 * mutation members return task controllers whose invocation dispatches the
 * underlying Aeolia mutation.
 */
export function createContractApi<C extends Contract>(
  owner: Owner,
  graph: Graph<C>,
  contract: C,
  policies?: OperationPolicies,
): HesperiaContractApi<C> {
  owner.assertActive();

  const rawApi = graph.api as ContractApi<C>;

  return buildTree(owner, graph, rawApi, contract.operations, policies) as HesperiaContractApi<C>;
}

type InputProjection = (input: unknown) => unknown;
type OperationBindings = Map<string, (mapInput: InputProjection) => unknown>;
type QueryArguments = [input?: unknown, options?: StoreOptions<unknown>];

export type BindOperation = (operation: string, mapInput: InputProjection) => unknown;

/** Bind a provider's route projection to members captured on this Owner's API. @internal */
export function createProviderBinding(owner: Owner, graph: Graph, contract: Contract) {
  owner.assertActive();
  const operations: OperationBindings = new Map();
  const bound = buildTree(owner, graph, graph.api, contract.operations, undefined, operations);
  const bindOperation: BindOperation = (name, mapInput) => {
    owner.assertActive();
    const bind = operations.get(name);

    if (!bind || typeof mapInput !== "function")
      throw new TypeError("Expected an ordinary bound query or mutation and an input projection");

    return bind(mapInput);
  };

  return { bound, bindOperation };
}

function buildTree(
  owner: Owner,
  graph: Graph,
  rawApi: unknown,
  declarations: OperationTree,
  policies: OperationPolicies | undefined,
  operations?: OperationBindings,
): object {
  if (rawApi === null || typeof rawApi !== "object")
    throw new TypeError("Aeolia graph API must be an object");

  const source = rawApi as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  const queryMembers = new Map<string, OwnerBoundQueryApiMember>();

  for (const [property, declaration] of Object.entries(declarations)) {
    const channel = registeredChannel(declaration);

    if (channel !== undefined) {
      const memberDescriptor = Object.getOwnPropertyDescriptor(source, property);
      const member =
        memberDescriptor && Object.hasOwn(memberDescriptor, "value")
          ? memberDescriptor.value
          : undefined;
      const incomingDescriptor =
        member !== null && typeof member === "object" && !Array.isArray(member)
          ? Object.getOwnPropertyDescriptor(member, "incoming")
          : undefined;

      if (
        !incomingDescriptor ||
        !Object.hasOwn(incomingDescriptor, "value") ||
        typeof incomingDescriptor.value !== "function" ||
        Reflect.ownKeys(member).length !== 1
      )
        throw malformedMember(property);

      const incoming = incomingDescriptor.value as MemberOf<
        ChannelDeclaration<any, any, any, any>["incoming"]
      >;

      Object.defineProperty(result, property, {
        enumerable: true,
        value: (opening: unknown) => {
          owner.assertActive();

          return createChannelView(
            owner,
            graph,
            channel.declaration,
            incoming,
            opening,
            () => currentDataBindingEnvironment(owner.context),
            projectPolicyFor(owner).channelDefaults,
          );
        },
      });

      continue;
    }

    const member = source[property];

    if (isStoreDefinition(declaration)) {
      if (typeof member !== "function") throw malformedMember(property);

      result[property] = () => {
        owner.assertActive();

        return createCellView(owner, member() as Store<unknown>);
      };
    } else if (isQueryDefinition(declaration)) {
      if (typeof member !== "function") throw malformedMember(property);

      const queryMember = member as QueryApiMember;
      const query = (args: QueryArguments, mapInput?: InputProjection) => {
        owner.assertActive();

        const registration = nativeQueryRegistration(declaration);

        if (registration) {
          if (mapInput) throw new TypeError("Registered queries require their authored input");
          const environment = currentDataBindingEnvironment(owner.context);

          return createRegisteredRawQuery(
            owner,
            graph,
            queryMember,
            args,
            registration,
            environment,
          );
        }

        const policy = policies?.get(declaration);

        if (mapInput) {
          const assertPreparing = queryInputGuard(owner, graph);
          const call = normalizeOperationArguments("query", args[0], args[1], assertPreparing);
          const options = call.options as StoreOptions<unknown> | undefined;
          const input = mapInput(call.input);

          assertPreparing();
          const acquire = (assertCurrent: () => void) =>
            callQueryWithProgress(queryMember, [input, options], [], assertCurrent);
          const store = acquire(assertPreparing);

          return createQueryView(owner, graph, store, () => {
            owner.assertActive();
            acquire(queryInputGuard(owner, graph));
          });
        }

        if (policy) {
          const assertPreparing = queryInputGuard(owner, graph);
          const call = normalizeOperationArguments("query", args[0], args[1], assertPreparing);
          const options = call.options as StoreOptions<unknown> | undefined;
          const callerSignal = options?.abortSignal;

          assertPreparing();

          return createPreparedQueryView(
            owner,
            graph,
            (track) => policy.prepare(call.input, track),
            (input, _receipt, progressCohort, acquisitionCurrent) => {
              const preparedArgs: [input: unknown, options: StoreOptions<unknown> | undefined] = [
                input,
                options,
              ];
              const store = progressCohort.length
                ? callQueryWithProgress(
                    queryMember,
                    preparedArgs,
                    progressCohort,
                    acquisitionCurrent,
                  )
                : queryMember(...preparedArgs);

              return {
                store,
                recover: () => {
                  queryMember(...preparedArgs);
                },
              };
            },
            callerSignal,
          );
        }

        const store = queryMember(...args);

        return createQueryView(owner, graph, store, () => {
          queryMember(...args);
        });
      };

      result[property] = (...args: QueryArguments) => query(args);

      queryMembers.set(
        property,
        Object.freeze({
          owner,
          graph,
          definition: declaration,
          registration: nativeQueryRegistration(declaration),
          apiMember: result[property] as Function,
          receiver: result,
          nativeMember: queryMember,
          nativeReceiver: source,
        }),
      );

      if (operations && !nativeQueryRegistration(declaration))
        operations.set(
          property,
          (mapInput) =>
            (...args: QueryArguments) =>
              query(args, mapInput),
        );
    } else if (isMutationDefinition(declaration)) {
      if (typeof member !== "function") throw malformedMember(property);

      const policy = policies?.get(declaration);

      const mutation = (mapInput?: InputProjection) => {
        type Invocation = {
          readonly args: [input?: unknown, options?: MutationOptions];
          readonly record: MutationInvocation;
        };

        type RetainedValue = { readonly sequence: number; readonly value: unknown | undefined };

        const retainedValue = signal<RetainedValue | undefined>(undefined, {
          label: "contract:mutation-retained-value",
        });
        let sequence = 0;
        let latest: MutationInvocation | undefined;
        let lastSettled:
          | { readonly sequence: number; readonly value: unknown | undefined }
          | undefined;

        const task = createTask<Invocation, unknown>(
          owner,
          ({ signal: taskSignal }) =>
            (invocation) => {
              const { record } = invocation;

              const assertAttempt = (): void => {
                owner.assertActive();
                if (taskSignal.aborted) throw taskSignal.reason ?? cancellationReason();

                if (
                  latest !== record ||
                  owner.context !== record.context ||
                  record.resetReason !== undefined ||
                  record.version !== graph.resetVersion.get()
                )
                  throw record.resetReason ?? cancellationReason();
              };

              assertAttempt();
              const call = normalizeOperationArguments(
                "mutation",
                invocation.args[0],
                invocation.args[1],
                assertAttempt,
              );
              const options = call.options as MutationOptions | undefined;
              const callerSignal = isNonArrayObject(options) ? options.abortSignal : undefined;

              assertAttempt();

              if (
                callerSignal !== undefined &&
                !acceptsMutationAbortSignal(callerSignal, assertAttempt)
              )
                throw new TypeError("Invalid mutation options.");

              const linked = linkAbortSignals(taskSignal, callerSignal, assertAttempt, (reason) =>
                reportMutationListenerCleanup(owner, record, reason),
              );

              const assertCurrent = (): void => {
                assertAttempt();
                if (linked.signal.aborted) throw linked.signal.reason ?? cancellationReason();
              };

              const dispatch = (input: unknown): Promise<unknown> => {
                assertAttempt();

                // Preserve invalid containers for the native member's own validation.
                const operationOptions =
                  options === undefined || isNonArrayObject(options)
                    ? { optimistic: options?.optimistic, abortSignal: linked.signal }
                    : options;

                assertAttempt();
                const operation = (
                  member as (value: unknown, callOptions: unknown) => Promise<unknown>
                )(input, operationOptions);

                return rejectOnAbort(
                  operation,
                  callerSignal === undefined ? undefined : linked.signal,
                );
              };

              try {
                if (policy === undefined) {
                  if (!mapInput) return dispatch(call.input).finally(linked.stop);
                  assertAttempt();
                  const input = mapInput(call.input);

                  assertAttempt();
                  return dispatch(input).finally(linked.stop);
                }

                assertCurrent();
                const prepared = policy.prepare(call.input, (completion) =>
                  owner.onRelease(() => completion),
                );
                const dispatchPrepared = (input: unknown): Promise<unknown> => {
                  assertCurrent();
                  return dispatch(input);
                };
                let operation: Promise<unknown>;

                if (isPreparedPromise(prepared)) {
                  const preparation = Promise.resolve(prepared);

                  void preparation.catch(() => undefined);
                  operation = rejectOnAbort(preparation, linked.signal).then(dispatchPrepared);
                } else operation = dispatchPrepared(prepared);

                return operation.finally(linked.stop);
              } catch (error) {
                linked.stop();

                throw error;
              }
            },
        );

        let observedVersion = graph.resetVersion.get();
        const stopReset = subscribe(graph.resetVersion, (version) => {
          if (version === observedVersion) return;

          observedVersion = version;

          if (owner.state === "cleaning" || owner.state === "destroyed") return;

          const record = latest;

          if (!record) return;

          if (record.handle && task.status() === "success") {
            const value = task.value();

            if (record.sequence >= (lastSettled?.sequence ?? -1)) {
              lastSettled = { sequence: record.sequence, value };
            }
          }

          if (record.version === version || record.resetReason !== undefined || record.finished)
            return;

          const starting = record.handle === undefined;

          if (!starting && !task.pending()) return;

          const reason = cancellationReason();

          record.resetReason = reason;

          try {
            if (lastSettled) {
              retainedValue.set({ sequence: record.sequence, value: lastSettled.value });
            }
          } finally {
            record.handle?.cancel(reason);
          }
        });

        owner.onRelease(stopReset);

        const value = (): unknown | undefined => {
          const currentValue = task.value();
          const currentStatus = task.status();
          const record = latest;
          const retained = retainedValue.get();

          if (
            record?.resetReason !== undefined &&
            currentStatus === "cancelled" &&
            retained?.sequence === record.sequence
          ) {
            return retained.value;
          }

          return currentValue;
        };

        const run = (...args: [input?: unknown, options?: MutationOptions]) => {
          owner.assertActive();

          if (owner.executingBody)
            throw new RenderFault("task-body", "Task dispatch is forbidden in a component body");

          const previous = latest;

          if (previous && task.status() === "success") {
            const settledValue = task.value();

            if (previous.sequence >= (lastSettled?.sequence ?? -1)) {
              lastSettled = { sequence: previous.sequence, value: settledValue };
            }
          }

          const record: MutationInvocation = {
            sequence: ++sequence,
            version: graph.resetVersion.get(),
            context: owner.context,
          };

          latest = record;
          const handle = task.run({ args, record });

          record.handle = handle;

          if (record.resetReason !== undefined) handle.cancel(record.resetReason);

          void handle.then(
            (settledValue) => {
              record.finished = true;

              if (
                record.resetReason === undefined &&
                record.sequence >= (lastSettled?.sequence ?? -1)
              ) {
                lastSettled = { sequence: record.sequence, value: settledValue };
              }
            },
            () => {
              record.finished = true;
            },
          );

          return handle;
        };

        return Object.freeze({ ...task, value, run });
      };

      result[property] = () => mutation();
      operations?.set(property, (mapInput) => () => mutation(mapInput));
    } else if (isStreamDefinition(declaration)) {
      if (isChannelIncoming(declaration)) throw malformedMember(property);

      if (typeof member !== "function") throw malformedMember(property);

      result[property] = (input: unknown, options?: ValueOptions<unknown>) =>
        createFeed(
          owner,
          () => member(input, options) as StreamStore<unknown>,
          undefined,
          graph.resetVersion,
        );
    } else if (isOperationTree(declaration)) {
      result[property] = buildTree(owner, graph, member, declaration, policies);
    } else {
      throw malformedMember(property);
    }
  }

  const frozen = Object.freeze(result);

  ownerBoundQueryApiMembers.set(frozen, queryMembers);

  return frozen;
}

function queryInputGuard(owner: Owner, graph: Graph): () => void {
  const context = owner.context;
  const version = graph.resetVersion.get();

  return () => {
    owner.assertActive();

    if (owner.context !== context || graph.resetVersion.get() !== version)
      throw new RenderFault("query-reset-expired", "Query input validation was superseded");
  };
}

function isPreparedPromise<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof Reflect.get(value, "then") === "function"
  );
}

function createCellView<T>(owner: Owner, store: Store<T>): Cell<T> {
  const read: Accessor<T | undefined> = () => {
    owner.assertReadable();

    return store.value.get();
  };

  const cell = read as Cell<T>;

  Object.defineProperties(cell, {
    source: {
      get() {
        owner.assertReadable();

        return store;
      },
    },
    set: {
      value(value: T) {
        owner.assertActive();

        store.set(value);
      },
    },
    update: {
      value(next: (current: T | undefined) => T) {
        owner.assertActive();

        store.update(next);
      },
    },
  });

  return Object.freeze(cell);
}

function isOperationTree(value: unknown): value is OperationTree {
  return isNonNullObject(value) && !isOperationDefinition(value) && !isStoreDefinition(value);
}

function isOperationDefinition(value: unknown): value is OperationDefinition {
  if (!isNonNullObject(value)) return false;

  const kind = (value as { kind?: unknown }).kind;

  return kind === "query" || kind === "mutation" || kind === "stream";
}

function isStoreDefinition(value: unknown): value is StoreDefinition<unknown> {
  return isNonNullObject(value) && (value as { kind?: unknown }).kind === "store";
}

function isQueryDefinition(
  value: unknown,
): value is QueryDefinition<unknown, unknown, string, any> {
  return isOperationDefinition(value) && value.kind === "query";
}

function isMutationDefinition(value: unknown): value is MutationDefinition<unknown, unknown> {
  return isOperationDefinition(value) && value.kind === "mutation";
}

function isStreamDefinition(value: unknown): value is StreamDefinition<unknown, unknown, string> {
  return isOperationDefinition(value) && value.kind === "stream";
}

function malformedMember(property: string): RenderFault {
  return new RenderFault(
    "contract",
    `Aeolia graph member ${property} does not match its declaration`,
  );
}

// Match Aeolia's portable signal check before replacing it with the linked signal.
function acceptsMutationAbortSignal(
  value: unknown,
  assertCurrent: () => void,
): value is AbortSignal {
  if (!isNonNullObject(value) && typeof value !== "function") return false;

  const read = (field: keyof AbortSignal): unknown => {
    const member: unknown = Reflect.get(value, field);

    assertCurrent();

    return member;
  };

  if (typeof read("aborted") !== "boolean") return false;

  const onabort = read("onabort");

  return (
    (onabort === null || typeof onabort === "function") &&
    typeof read("addEventListener") === "function" &&
    typeof read("removeEventListener") === "function" &&
    typeof read("dispatchEvent") === "function" &&
    typeof read("throwIfAborted") === "function"
  );
}

function linkAbortSignals(
  primary: AbortSignal,
  secondary: AbortSignal | undefined,
  assertCurrent: () => void,
  reportCleanupFailure: (reason: unknown) => void,
): {
  readonly signal: AbortSignal;
  readonly stop: () => void;
} {
  if (secondary === undefined) return { signal: primary, stop: () => undefined };

  const controller = new AbortController();
  const listeners: Array<() => void> = [];
  let active = true;

  const forward = (source: AbortSignal): void => {
    if (active && !controller.signal.aborted) controller.abort(source.reason);
  };

  const onPrimary = (): void => forward(primary);
  const onSecondary = (): void => forward(secondary);
  const stop = (): void => {
    if (!active) return;

    active = false;

    for (const remove of listeners) {
      try {
        remove();
      } catch (reason) {
        reportCleanupFailure(reason);
      }
    }
  };

  try {
    const addSecondary = secondary.addEventListener;

    assertCurrent();

    // Registration can throw after adding the listener.
    listeners.push(() => primary.removeEventListener("abort", onPrimary));
    primary.addEventListener("abort", onPrimary, { once: true });
    assertCurrent();

    listeners.push(() => secondary.removeEventListener("abort", onSecondary));
    Reflect.apply(addSecondary, secondary, ["abort", onSecondary, { once: true }]);
    assertCurrent();

    if (primary.aborted) onPrimary();
    else {
      const aborted = secondary.aborted;

      assertCurrent();

      if (aborted) onSecondary();
    }

    assertCurrent();
    return { signal: controller.signal, stop };
  } catch (reason) {
    stop();

    throw reason;
  }
}

function reportMutationListenerCleanup(
  owner: Owner,
  invocation: MutationInvocation,
  reason: unknown,
): void {
  // The task can finish synchronously before its handle is assigned.
  queueMicrotask(() => {
    const report = () => {
      try {
        reportFault(owner, reason);
      } catch (reportingFailure) {
        console.error(
          new AggregateError(
            [reason, reportingFailure],
            "Mutation listener cleanup reporting failed",
            {
              cause: reason,
            },
          ),
        );
      }
    };

    if (invocation.handle === undefined) report();
    else void invocation.handle.then(report, report);
  });
}

function rejectOnAbort<T>(operation: PromiseLike<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return Promise.resolve(operation);

  if (signal.aborted) {
    // The dispatched operation can still reject after synchronous cancellation.
    void Promise.resolve(operation).catch(() => undefined);

    return Promise.reject(signal.reason ?? cancellationReason());
  }

  return new Promise<T>((resolve, reject) => {
    let active = true;

    const stop = (): void => {
      if (!active) return;

      active = false;

      signal.removeEventListener("abort", abort);
    };

    const abort = (): void => {
      if (!active) return;

      stop();

      reject(signal.reason ?? cancellationReason());
    };

    signal.addEventListener("abort", abort, { once: true });

    Promise.resolve(operation).then(
      (value) => {
        if (!active) return;

        stop();

        resolve(value);
      },
      (error: unknown) => {
        if (!active) return;

        stop();

        reject(error);
      },
    );
  });
}

function cancellationReason(): DOMException {
  return new DOMException("Mutation invocation cancelled", "AbortError");
}

export type { Cell } from "./types.ts";
