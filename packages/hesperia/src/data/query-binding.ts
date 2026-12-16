import { normalizeOperationArguments, queryStoreLifetime, signal, subscribe } from "aeolia";
import { prepareQueryProviderCall } from "aeolia/contract";
import type {
  Graph,
  QueryProgressCohortEntry,
  QueryStore,
  QueryStoreLifetime,
  StoreOptions,
  WritableSignal,
} from "aeolia";
import { RenderFault, type Owner } from "../runtime/owner.ts";
import { prepareProfileQueryInput } from "../validation/native-operation.ts";
import {
  reserveDataBindingContextJoin,
  type DataApplication,
  type DataBindingContextJoin,
  type DataBindingEnvironment,
  type DataSecurityPartition,
} from "./environment.ts";
import type { RegisteredNativeQuery } from "./native-observation.ts";
import { joinRawQueryObservation, type ObservationIssueTable } from "./observation.ts";
import { createPreparedQueryView } from "./query.ts";
import {
  deriveQueryView,
  createQueryCompletionTracker,
  type DerivedQueryView,
} from "./query-validation.ts";
import type { ValidationQueryView } from "./types.ts";

type QueryProviderScope = Pick<ReturnType<typeof prepareQueryProviderCall>, "close" | "retired">;
const nativePromiseThen = Promise.prototype.then;

interface QueryContext {
  state: "creating" | "ready" | "retiring";
  readonly remove: () => void;
  readonly environments: Map<
    DataBindingEnvironment,
    {
      readonly join: DataBindingContextJoin;
      readonly release: () => void;
    }
  >;
  readonly observationIssues: ObservationIssueTable;
  readonly trackCompletion: ReturnType<typeof createQueryCompletionTracker<unknown>>;
  readonly observationRetirements: Set<Promise<void>>;
  readonly validationRetirements: Set<Promise<void>>;
  readonly providerScopes: Set<QueryProviderScope>;
  closeCompletion?: Promise<void>;
  stopAuthority?: () => void;
}

const contexts = new WeakMap<
  Graph,
  WeakMap<DataApplication, Map<DataSecurityPartition | undefined, QueryContext>>
>();

const rawQueryAuthorities = new WeakMap<
  object,
  Pick<DataBindingEnvironment, "application" | "security">
>();

function contextCurrent(context: QueryContext, graph: Graph): boolean {
  return context.state === "ready" && graph.active;
}

/** Fence one captured root generation without selecting a replacement for an existing view. @internal */
export function assertQueryEnvironment(owner: Owner, environment: DataBindingEnvironment): void {
  owner.assertReadable();

  if (environment.lifetime.aborted)
    throw new RenderFault(
      "query-environment-expired",
      "The query's data environment is no longer current",
    );
}

function closeQueryContext(
  current: QueryContext,
  finalJoin?: DataBindingContextJoin,
): Promise<void> {
  if (current.closeCompletion) {
    finalJoin?.waitFor(current.closeCompletion);

    return current.closeCompletion;
  }

  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const completion = new Promise<void>((success, failure) => {
    resolve = success;
    reject = failure;
  });

  completion.catch(() => undefined);
  current.closeCompletion = completion;
  current.state = "retiring";
  current.remove();

  const members = [...current.environments.entries()];

  current.environments.clear();

  for (const [environment, member] of members) {
    environment.lifetime.removeEventListener("abort", member.release);
    if (member.join !== finalJoin) member.join.waitFor(completion);
  }

  finalJoin?.waitFor(completion);

  const cleanupFailures: unknown[] = [];
  const providers = [...current.providerScopes];

  for (const provider of providers) {
    try {
      provider.close();
    } catch (reason) {
      cleanupFailures.push(reason);
    }
  }

  const stop = current.stopAuthority;

  current.stopAuthority = undefined;

  try {
    stop?.();
  } catch (reason) {
    cleanupFailures.push(reason);
  }

  const originals = [
    ...current.observationRetirements,
    ...current.validationRetirements,
    ...providers.map((provider) => provider.retired),
  ];

  void Promise.allSettled(originals).then((outcomes) => {
    const failures = [...cleanupFailures];

    for (const outcome of outcomes) {
      if (outcome.status === "rejected") failures.push(outcome.reason);
    }

    if (failures.length === 1) reject(failures[0]);
    else if (failures.length > 1)
      reject(new AggregateError(failures, "Query BindingContext retirement failed"));
    else resolve();
  });

  return completion;
}

function releaseQueryEnvironment(
  current: QueryContext,
  environment: DataBindingEnvironment,
  join: DataBindingContextJoin,
): void {
  const member = current.environments.get(environment);

  if (!member || member.join !== join) return;

  environment.lifetime.removeEventListener("abort", member.release);
  current.environments.delete(environment);

  if (current.state !== "ready") return;

  if (current.environments.size > 0) {
    join.complete();

    return;
  }

  closeQueryContext(current, join);
}

function addQueryEnvironment(
  current: QueryContext,
  environment: DataBindingEnvironment,
  join: DataBindingContextJoin,
): void {
  const release = (): void => releaseQueryEnvironment(current, environment, join);

  current.environments.set(environment, { join, release });
  environment.lifetime.addEventListener("abort", release, { once: true });

  if (environment.lifetime.aborted) release();
}

function queryContext(graph: Graph, environment: DataBindingEnvironment): QueryContext {
  let applications = contexts.get(graph);

  if (!applications) {
    applications = new WeakMap();
    contexts.set(graph, applications);
  }

  let security = applications.get(environment.application);

  if (!security) {
    security = new Map();
    applications.set(environment.application, security);
  }

  let record = security.get(environment.security);

  if (record?.state === "creating")
    throw new TypeError("A query BindingContext cannot be acquired during its construction");

  if (record && !contextCurrent(record, graph)) {
    closeQueryContext(record);
    record = undefined;
  }

  if (record) {
    if (!record.environments.has(environment)) {
      const join = reserveDataBindingContextJoin(environment);

      addQueryEnvironment(record, environment, join);
    }

    if (!contextCurrent(record, graph))
      throw new RenderFault(
        "query-environment-expired",
        "The query's shared BindingContext is no longer current",
      );

    return record;
  }

  const join = reserveDataBindingContextJoin(environment);
  const current: QueryContext = {
    state: "creating",
    remove: () => {
      if (security.get(environment.security) === current) security.delete(environment.security);
    },
    environments: new Map(),
    observationIssues: new WeakMap(),
    trackCompletion: createQueryCompletionTracker<unknown>(),
    observationRetirements: new Set(),
    validationRetirements: new Set(),
    providerScopes: new Set(),
  };

  security.set(environment.security, current);

  try {
    current.state = "ready";
    addQueryEnvironment(current, environment, join);

    if (!contextCurrent(current, graph))
      throw new RenderFault(
        "query-environment-expired",
        "The query's shared BindingContext ended during acquisition",
      );

    const checkLifetime = (): void => {
      if (!contextCurrent(current, graph)) closeQueryContext(current);
    };
    const stop = subscribe(graph.resetVersion, checkLifetime);

    if (current.state !== "ready") stop();
    else if (contextCurrent(current, graph)) current.stopAuthority = stop;
    else {
      stop();
      closeQueryContext(current);
    }

    if (current.state !== "ready")
      throw new RenderFault(
        "query-environment-expired",
        "The query's shared BindingContext ended during acquisition",
      );

    return current;
  } catch (reason) {
    closeQueryContext(current);

    throw reason;
  }
}

function snapshotQueryOptions(
  value: unknown,
  check: () => void,
): StoreOptions<unknown> | undefined {
  if (value === undefined) return undefined;

  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Invalid query options.");

  const options: StoreOptions<unknown> = Object.create(null);
  const keys = [
    "abortSignal",
    "initial",
    "equals",
    "snapshot",
    "revalidateAfterMs",
  ] as const satisfies readonly (keyof StoreOptions<unknown>)[];

  for (const key of keys) {
    const field: unknown = Reflect.get(value, key);

    check();

    // An own initial value, including undefined, establishes the Store's seed.
    if (key === "initial") {
      const supplied = Object.hasOwn(value, key);

      check();
      if (!supplied) continue;
    } else if (field === undefined) {
      continue;
    }

    Object.defineProperty(options, key, { value: field, enumerable: true });
  }

  return options;
}

/** Acquire the issued member for a registered raw query. @internal */
export function createRegisteredRawQuery(
  owner: Owner,
  graph: Graph,
  member: (input: unknown, options?: StoreOptions<unknown>) => QueryStore<unknown, unknown>,
  args: readonly [input?: unknown, options?: StoreOptions<unknown>],
  registration: RegisteredNativeQuery,
  environment: DataBindingEnvironment,
): ValidationQueryView<unknown, unknown> | DerivedQueryView<unknown, unknown, unknown> {
  const admissionEpoch = graph.resetVersion.peek();
  const ownerContext = owner.context;
  let callerSignal: AbortSignal | undefined;
  let context: QueryContext | undefined;
  let lifetime: QueryStoreLifetime | undefined;
  let observation: WritableSignal<ReturnType<typeof joinRawQueryObservation>> | undefined;
  const assertCurrent = (): void => {
    assertQueryEnvironment(owner, environment);

    if (callerSignal?.aborted) throw callerSignal.reason;

    if (owner.context !== ownerContext || !graph.active)
      throw new RenderFault("query-reset-expired", "The registered query was superseded");

    if (context && !contextCurrent(context, graph))
      throw new RenderFault("query-environment-expired", "The shared query context was retired");
  };

  const checkEpoch = (epoch: number): void => {
    owner.assertActive();
    assertCurrent();

    if (graph.resetVersion.peek() !== epoch)
      throw new RenderFault("query-reset-expired", "Query admission was superseded");
  };
  const checkInput = (): void => checkEpoch(admissionEpoch);

  checkInput();
  const call = normalizeOperationArguments("query", args[0], args[1], checkInput);

  checkInput();
  const options = snapshotQueryOptions(call.options, checkInput);

  callerSignal = options?.abortSignal;
  checkInput();

  const acquireStore = (
    current: QueryContext,
    input: unknown,
    cohort: readonly QueryProgressCohortEntry<unknown, unknown>[],
    check: () => void,
  ): QueryStore<unknown, unknown> => {
    owner.assertActive();
    check();
    const provider = prepareQueryProviderCall(
      member,
      [input, options],
      cohort,
      check,
      (identity) => {
        const authority = rawQueryAuthorities.get(identity);

        if (
          authority &&
          (authority.application !== environment.application ||
            authority.security !== environment.security)
        )
          throw new RenderFault(
            "query-environment-expired",
            "The raw Query Store already belongs to another application or security partition",
          );

        if (authority === undefined)
          rawQueryAuthorities.set(identity, {
            application: environment.application,
            security: environment.security,
          });
      },
    );

    try {
      owner.onRelease(provider.close);
      current.providerScopes.add(provider);
      void Reflect.apply(nativePromiseThen, provider.retired, [
        () => current.providerScopes.delete(provider),
        () => undefined,
      ]);

      const store = provider.acquire();

      check();
      return store;
    } catch (cause) {
      provider.close();
      throw cause;
    }
  };

  const { profile } = registration;
  let completion: ReturnType<QueryContext["trackCompletion"]> | undefined;

  const bindLifetime = (
    current: QueryContext,
    store: QueryStore<unknown, unknown>,
    lease: QueryStoreLifetime,
  ) => {
    lifetime = lease;

    if (profile.output !== undefined) {
      completion?.stop();
      completion = current.trackCompletion(store, lease);
    }
  };

  if (profile.output !== undefined) {
    const stop = () => {
      environment.lifetime.removeEventListener("abort", stop);
      callerSignal?.removeEventListener("abort", stop);
      completion?.stop();
      completion = undefined;
    };

    owner.onRelease(stop);
    environment.lifetime.addEventListener("abort", stop, { once: true });
    callerSignal?.addEventListener("abort", stop, { once: true });
  }

  const raw = createPreparedQueryView<
    Awaited<ReturnType<typeof prepareProfileQueryInput>>,
    unknown,
    unknown
  >(
    owner,
    graph,
    (track) => prepareProfileQueryInput(call.input, profile, track),
    ({ input }, _receipt, cohort, acquisitionCurrent) => {
      acquisitionCurrent();
      const selected = queryContext(graph, environment);

      context = selected;
      const admit = (): void => {
        acquisitionCurrent();
        assertCurrent();
      };

      admit();
      const store = acquireStore(selected, input, cohort, admit);
      const captured = queryStoreLifetime(store);

      admit();

      if (!captured.isCurrent())
        throw new RenderFault("query-reset-expired", "The acquired query Store was retired");

      bindLifetime(selected, store, captured);

      const openObservation = (source: QueryStore<unknown, unknown>, active: QueryStoreLifetime) =>
        joinRawQueryObservation(
          owner,
          graph,
          source,
          active,
          registration,
          input,
          environment,
          selected.observationIssues,
          assertCurrent,
          callerSignal ? [environment.lifetime, callerSignal] : [environment.lifetime],
          (completion) => {
            selected.observationRetirements.add(completion);
            completion.catch(() => undefined);
          },
        );

      observation = registration.observation ? signal(openObservation(store, captured)) : undefined;

      return {
        store,
        assertCurrent,
        recover() {
          const epoch = graph.resetVersion.peek();
          const check = (): void => checkEpoch(epoch);

          check();
          const recovered = acquireStore(selected, input, [], check);

          check();

          if (recovered.value !== store.value || recovered.key !== store.key)
            throw new TypeError("Query recovery changed the acquired Store");

          const next = queryStoreLifetime(recovered);

          if (!next.isCurrent())
            throw new RenderFault("query-reset-expired", "The recovered query Store was retired");

          if (observation && !lifetime?.isCurrent()) {
            const watch = observation;

            watch.peek().release();
            const replacement = openObservation(recovered, next);

            bindLifetime(selected, recovered, next);
            watch.set(replacement);
          } else bindLifetime(selected, recovered, next);
        },
        ...(observation
          ? {
              release: () => observation?.peek().release(),
              observationIssue: () => observation?.get().issue(),
            }
          : {}),
      };
    },
    callerSignal,
    { assertCurrent },
  );

  if (profile.output === undefined) return raw;

  return deriveQueryView(
    owner,
    graph,
    raw,
    profile.output,
    assertCurrent,
    callerSignal ? [environment.lifetime, callerSignal] : [environment.lifetime],
    () => lifetime,
    () => completion?.read(),
    (completion) => {
      assertCurrent();
      const active = context;

      if (!active) throw new TypeError("Output validation requires an acquired query");

      active.validationRetirements.add(completion);
      void completion.then(
        () => active.validationRetirements.delete(completion),
        () => undefined,
      );
    },
    (input) => observation?.get().validatedValue(input),
  );
}
