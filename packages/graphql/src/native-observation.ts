import type { Cache, InMemoryCache, OperationVariables, TypedDocumentNode } from "@apollo/client";
import type { NativeQueryObservation } from "hesperia/runtime";

import {
  observeConfirmations,
  type CacheNotice,
  type QueryConfirmation,
} from "./confirmed-fields.ts";
import type { QueryRefresh } from "./query-publication.ts";

interface BaseReader {
  readonly input: unknown;
  readonly publish: (refresh: QueryRefresh, correction: boolean) => boolean;
}

const bases = new WeakMap<object, Set<BaseReader>>();

export function prepareRefresh(cache: InMemoryCache, refresh: QueryRefresh, correction = false) {
  const entries = bases.get(refresh.representation);

  if (!entries || !refresh.current()) return false;

  const matches = [...entries].filter((reader) => Object.is(reader.input, refresh.input));

  const [reader] = matches;

  if (matches.length !== 1 || !reader?.publish(refresh, correction)) return false;

  prepareConfirmedDisplay(cache, refresh);

  return true;
}

interface DisplayReader {
  readonly cache: InMemoryCache;
  readonly input: unknown;
  readonly refresh: () => void;
}

const displays = new WeakMap<object, Set<DisplayReader>>();

export function prepareConfirmedDisplay(
  cache: InMemoryCache,
  confirmation: Pick<QueryConfirmation, "representation" | "input">,
): void {
  const readers = displays.get(confirmation.representation);

  if (!readers) return;

  const cohort = [...readers];

  for (const reader of cohort) {
    if (
      reader.cache === cache &&
      Object.is(reader.input, confirmation.input) &&
      readers.has(reader)
    )
      reader.refresh();
  }
}

interface CacheObservationOwner {
  readonly prepareDisplay: boolean;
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
): NativeQueryObservation<TVariables, CacheNotice<TData>> {
  function watch(
    variables: TVariables,
    optimistic: boolean,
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
        optimistic,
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

  return {
    provider,
    representation,
    map(event) {
      const mapped = map(event.diff);

      if (mapped.kind === "incomplete") return { ...mapped, partial: { data: event.diff.result } };

      if (event.supersedesExecution)
        return { ...mapped, supersedesExecution: event.supersedesExecution };

      return event.supplied.length ? { ...mapped, confirmedPaths: event.supplied } : mapped;
    },
    start(variables, receiver) {
      const primary = observeConfirmations<TData>(
        cache,
        document,
        representation,
        variables,
        (notice) => receiver.notify(notice),
      );

      let readers = bases.get(representation);

      if (!readers) bases.set(representation, (readers = new Set()));

      let previous: Cache.DiffResult<TData> | undefined;
      let prepared: Cache.DiffResult<TData> | undefined;
      const reader: BaseReader = {
        input: variables,
        publish(refresh, correction) {
          const prior = previous;

          if (owner.stopped() || !prior?.complete) return false;

          const diff = cache.diff<TData>({ query: document, variables, optimistic: false });

          if (
            !diff.complete ||
            previous !== prior ||
            diff.result === prior.result ||
            !readers.has(reader) ||
            !refresh.current()
          )
            return false;

          previous = diff;
          prepared = diff;

          receiver.notify({
            diff,
            supplied: [],
            ...(correction ? { supersedesExecution: refresh.execution } : {}),
          });

          return true;
        },
      };

      try {
        const stop = watch(variables, false, {
          notify(event) {
            const alreadySent =
              prepared?.complete && event.complete && prepared.result === event.result;

            previous = event;
            prepared = undefined;

            if (!alreadySent) primary.receive(event);
          },
          terminate(cause) {
            readers.delete(reader);
            primary.stop();
            receiver.terminate(cause);
          },
        });

        primary.installed();

        if (owner.prepareDisplay && !owner.stopped()) readers.add(reader);

        return () => {
          readers.delete(reader);
          primary.stop();
          stop();
        };
      } catch (cause) {
        primary.stop();

        throw cause;
      }
    },
    watchSamples(variables, receiver) {
      const deliver = (read: () => Cache.DiffResult<TData>) =>
        receiver.notify((check) => {
          check();
          if (owner.stopped()) throw new Error("The GraphQL client has been stopped");
          const visible = map(read());

          check();
          return Object.freeze({
            visible,
            readBase(assertCurrent: () => void) {
              assertCurrent();
              if (owner.stopped()) throw new Error("The GraphQL client has been stopped");
              const base = map(
                cache.diff<TData>({ query: document, variables, optimistic: false }),
              );

              assertCurrent();
              return base;
            },
          });
        });
      let active = true;
      const reader: DisplayReader = {
        cache,
        input: variables,
        refresh() {
          if (!active || owner.stopped()) return;
          deliver(() => cache.diff<TData>({ query: document, variables, optimistic: true }));
        },
      };
      const release = () => {
        active = false;
        displays.get(representation)?.delete(reader);
      };
      const detach = watch(variables, true, {
        notify: (event) => deliver(() => event),
        terminate(cause) {
          release();
          receiver.terminate(cause);
        },
      });

      if (active && owner.prepareDisplay) {
        let readers = displays.get(representation);

        if (!readers) displays.set(representation, (readers = new Set()));
        readers.add(reader);
      }

      return () => {
        release();
        detach();
      };
    },
  };
}
