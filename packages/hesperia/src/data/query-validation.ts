import { observeQueryCommits, observeQueryProgress } from "aeolia";
import type { QueryStore, QueryStoreLifetime } from "aeolia";
import type { QueryProgressView } from "./query-progress.ts";
import type { PreparedQueryResult } from "./query-result.ts";

export interface QueryCompletion<T> {
  readonly execution: object;
  readonly hasProgress: boolean;
  readonly value: T;
}

/** Remember only results observed in the owning application and security context. @internal */
export function createQueryCompletionTracker<T>() {
  const completions = new WeakMap<object, QueryCompletion<T>>();
  const active = new WeakMap<object, ReturnType<typeof observeCompletion<T>>>();

  return (identity: object, store: QueryStore<T, unknown>, lease: QueryStoreLifetime) => {
    // Passive callers wrap the value facet but share the admitted physical Store.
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

/** Keep the raw projection's value and gate its terminal state on the same execution. */
export function validatedProgress<T>(
  progress: QueryProgressView<unknown>,
  result: () => PreparedQueryResult<T> | undefined,
): QueryProgressView<unknown> {
  const checked = () => {
    if (progress.status() !== "complete") return undefined;

    return result()?.progress();
  };

  return Object.freeze({
    value: progress.value,
    pending() {
      const validation = checked();

      return validation?.state.kind === "validating" ? !validation.hasProgress : progress.pending();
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
}
