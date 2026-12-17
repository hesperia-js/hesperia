import { subscribe } from "aeolia";
import type { Graph } from "aeolia";
import { RenderFault, type Owner } from "../runtime/owner.ts";
import {
  acquirePhysicalNativeExecutionWork,
  beginPhysicalNativeWork,
  physicalNativeRequestForOwner,
  retainPhysicalNativeWork,
} from "../runtime/retirement.ts";
import {
  currentDataBindingEnvironment,
  reserveDataBindingContextJoin,
  type DataBindingContextJoin,
  type DataBindingEnvironment,
  type DataApplication,
  type DataSecurityPartition,
} from "./environment.ts";
import { createQueryCompletionTracker } from "./query-validation.ts";

type Provider = { readonly close: () => void; readonly retired: Promise<void> };
type Member = { readonly join: DataBindingContextJoin; readonly release: () => void };
type Work = { readonly original: Promise<unknown>; physical: boolean };
type Observation = { readonly work: Work; readonly requests: WeakSet<object>; untracked: boolean };
interface Pool {
  readonly graph: Graph;
  readonly trackCompletion: ReturnType<typeof createQueryCompletionTracker<unknown>>;
  readonly version: number;
  readonly environments: Map<DataBindingEnvironment, Member>;
  readonly providers: Set<Provider>;
  readonly work: Set<Work>;
  readonly observations: WeakMap<Promise<void>, Observation>;
  readonly failures: unknown[];
  readonly remove: () => void;
  state: "creating" | "ready" | "retiring";
  stopReset?: () => void;
  completion?: Promise<void>;
}

const pools = new WeakMap<
  Graph,
  WeakMap<DataApplication, Map<DataSecurityPartition | undefined, Pool>>
>();

function fail(cause: unknown, cleanup: unknown): never {
  throw new AggregateError([cause, cleanup], "Raw Query enrollment and cleanup failed", { cause });
}

function closePool(pool: Pool, finalJoin?: DataBindingContextJoin): Promise<void> {
  if (pool.completion) {
    finalJoin?.waitFor(pool.completion);
    return pool.completion;
  }

  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const completion = new Promise<void>((ok, bad) => {
    resolve = ok;
    reject = bad;
  });

  void completion.catch(() => undefined);
  pool.completion = completion;
  pool.state = "retiring";
  pool.remove();

  const members = [...pool.environments.entries()];

  pool.environments.clear();

  for (const [environment, member] of members) {
    environment.lifetime.removeEventListener("abort", member.release);
    if (member.join !== finalJoin) member.join.waitFor(completion);
  }

  finalJoin?.waitFor(completion);

  try {
    pool.stopReset?.();
  } catch (cause) {
    pool.failures.push(cause);
  }

  pool.stopReset = undefined;

  for (const provider of pool.providers) {
    try {
      provider.close();
    } catch (cause) {
      pool.failures.push(cause);
    }
  }

  const work = [...pool.work];

  void Promise.allSettled(work.map((item) => item.original)).then((results) => {
    const failures = [...pool.failures];

    results.forEach((result, index) => {
      if (result.status === "rejected" && !work[index]!.physical) failures.push(result.reason);
    });

    if (failures.length === 1) reject(failures[0]);
    else if (failures.length > 1)
      reject(new AggregateError(failures, "Raw Query pool retirement failed"));
    else resolve();
  });
  return completion;
}

function joinEnvironment(pool: Pool, environment: DataBindingEnvironment): void {
  if (pool.environments.has(environment)) return;
  const join = reserveDataBindingContextJoin(environment);
  const release = (): void => {
    const member = pool.environments.get(environment);

    if (!member || member.join !== join) return;
    environment.lifetime.removeEventListener("abort", release);
    pool.environments.delete(environment);

    if (pool.state !== "ready") {
      join.waitFor(closePool(pool));
      return;
    }

    if (pool.environments.size) join.complete();
    else closePool(pool, join);
  };

  pool.environments.set(environment, { join, release });

  try {
    environment.lifetime.addEventListener("abort", release, { once: true });
    if (environment.lifetime.aborted) release();
  } catch (cause) {
    pool.environments.delete(environment);
    join.complete();
    throw cause;
  }
}

/** Retain raw Query work in the issued Graph, application and security lifetime. @internal */
export function rawQueryPool(graph: Graph, environment: DataBindingEnvironment) {
  let applications = pools.get(graph);

  if (!applications) {
    applications = new WeakMap();
    pools.set(graph, applications);
  }

  let partitions = applications.get(environment.application);

  if (!partitions) {
    partitions = new Map();
    applications.set(environment.application, partitions);
  }

  let pool = partitions.get(environment.security);

  if (pool?.state === "creating") throw new TypeError("A raw Query pool is being constructed");

  if (pool && (pool.state !== "ready" || pool.version !== graph.resetVersion.peek())) {
    closePool(pool);
    pool = undefined;
  }

  if (!pool) {
    const current: Pool = {
      graph,
      version: graph.resetVersion.peek(),
      trackCompletion: createQueryCompletionTracker<unknown>(),
      environments: new Map(),
      providers: new Set(),
      work: new Set(),
      observations: new WeakMap(),
      failures: [],
      state: "creating",
      remove: () => {
        if (partitions!.get(environment.security) === current)
          partitions!.delete(environment.security);
      },
    };

    partitions.set(environment.security, current);

    try {
      joinEnvironment(current, environment);

      if (current.state !== "creating")
        throw new RenderFault(
          "query-environment-expired",
          "The raw Query pool ended during construction",
        );

      current.state = "ready";
      const stop = subscribe(graph.resetVersion, (version) => {
        if (version !== current.version) closePool(current);
      });

      if (current.state === "ready") current.stopReset = stop;
      else stop();

      pool = current;
    } catch (cause) {
      closePool(current);
      throw cause;
    }
  } else joinEnvironment(pool, environment);

  const current = pool;
  const assertCurrent = (): void => {
    if (
      current.state !== "ready" ||
      environment.lifetime.aborted ||
      !current.environments.has(environment) ||
      current.version !== graph.resetVersion.peek()
    )
      throw new RenderFault("query-environment-expired", "The raw Query pool is no longer current");
  };

  assertCurrent();

  const retain = (
    owner: Owner,
    original: Promise<unknown>,
    role: "provider" | "external" | "validation",
  ): void => {
    assertCurrent();
    owner.assertReadable();

    if (currentDataBindingEnvironment(owner.context) !== environment)
      throw new RenderFault(
        "query-environment-expired",
        "The raw Query work belongs to another environment",
      );

    const request = physicalNativeRequestForOwner(owner);
    const work: Work = { original, physical: request !== undefined };

    current.work.add(work);

    if (request && role !== "external") {
      const ticket = acquirePhysicalNativeExecutionWork(request, role === "validation");

      beginPhysicalNativeWork(ticket);
      retainPhysicalNativeWork(ticket, original);
    }

    void original.then(
      () => current.work.delete(work),
      () => undefined,
    );
  };

  return Object.freeze({
    assertCurrent,
    trackCompletion: current.trackCompletion,
    retainProvider(owner: Owner, provider: Provider, trackPhysical = true): () => void {
      assertCurrent();
      let closed = false;
      const close = (): void => {
        if (closed) return;
        closed = true;

        try {
          environment.lifetime.removeEventListener("abort", close);
        } finally {
          provider.close();
        }
      };
      const held: Provider = { close, retired: provider.retired };

      current.providers.add(held);

      try {
        retain(owner, provider.retired, trackPhysical ? "provider" : "external");
        void provider.retired.then(
          () => current.providers.delete(held),
          () => undefined,
        );
        owner.onCleanup(close);
        environment.lifetime.addEventListener("abort", close, { once: true });
        if (environment.lifetime.aborted) close();
        assertCurrent();
        return close;
      } catch (cause) {
        try {
          close();
        } catch (cleanup) {
          fail(cause, cleanup);
        }

        throw cause;
      }
    },
    retainValidation(owner: Owner, original: Promise<void>): void {
      retain(owner, original, "validation");
    },
    retainObservation(owner: Owner, original: Promise<void>): void {
      assertCurrent();
      owner.assertReadable();

      if (currentDataBindingEnvironment(owner.context) !== environment)
        throw new RenderFault(
          "query-environment-expired",
          "The raw Watch belongs to another environment",
        );

      const request = physicalNativeRequestForOwner(owner);
      let observation = current.observations.get(original);

      if (!observation) {
        observation = {
          work: { original, physical: false },
          requests: new WeakSet(),
          untracked: false,
        };
        current.observations.set(original, observation);
        current.work.add(observation.work);
        const work = observation.work;

        void original.then(
          () => current.work.delete(work),
          () => undefined,
        );
      }

      if (!request) {
        observation.untracked = true;
        observation.work.physical = false;
      } else if (!observation.requests.has(request)) {
        const ticket = acquirePhysicalNativeExecutionWork(request, false);

        beginPhysicalNativeWork(ticket);
        retainPhysicalNativeWork(ticket, original);
        observation.requests.add(request);
        observation.work.physical = !observation.untracked;
      }
    },
  });
}
