import type { Cache, InMemoryCache, OperationVariables, TypedDocumentNode } from "@apollo/client";
import type { NativeQueryObservation } from "hesperia/runtime";

interface CacheObservationOwner {
  readonly stopped: () => boolean;
  readonly terminations: Set<() => void>;
}

/** Build the base-cache provider for one query declaration. @internal */
export function createCacheObservation<TData, TVariables extends OperationVariables>(
  cache: InMemoryCache,
  document: TypedDocumentNode<TData, TVariables>,
  provider: object,
  representation: object,
  owner: CacheObservationOwner,
): NativeQueryObservation<TVariables, Cache.DiffResult<TData>> {
  function start(
    variables: TVariables,
    receiver: { notify(event: Cache.DiffResult<TData>): void; terminate(cause: unknown): void },
  ) {
    if (owner.stopped()) throw new Error("The GraphQL client has been stopped");

    let retired = false;
    let detach: (() => void) | undefined;

    const stop = (): void => {
      if (retired) return;

      retired = true;
      owner.terminations.delete(terminate);
      const remove = detach;

      detach = undefined;

      remove?.();
    };

    const terminate = (): void => {
      if (retired) return;

      try {
        stop();
      } finally {
        receiver.terminate(new Error("The GraphQL client has been stopped"));
      }
    };

    // An immediate delivery can stop the client before cache.watch returns its detach.
    owner.terminations.add(terminate);

    try {
      const remove = cache.watch<TData, TVariables>({
        query: document,
        variables,
        optimistic: false,
        immediate: true,
        callback: (event) => {
          if (!retired) receiver.notify(event);
        },
      });

      if (retired) remove();
      else detach = remove;
    } catch (cause) {
      stop();

      throw cause;
    }

    return stop;
  }

  const map = (event: Cache.DiffResult<TData>) =>
    event.complete
      ? ({ kind: "complete", value: { data: event.result } } as const)
      : ({ kind: "incomplete" } as const);

  return { provider, representation, map, start };
}
