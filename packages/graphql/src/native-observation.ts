import type { Cache, InMemoryCache, OperationVariables, TypedDocumentNode } from "@apollo/client";
import type { NativeQueryObservation } from "hesperia/runtime";
import { canonicalStringify } from "@apollo/client/utilities";
import { batch } from "aeolia/reactive";
import {
  getOperationAST,
  valueFromASTUntyped,
  type DocumentNode,
  type SelectionSetNode,
} from "graphql";

import {
  changedConfirmedFields,
  observeConfirmations,
  type CacheNotice,
  type QueryConfirmation,
} from "./confirmed-fields.ts";
import { sameVariables, type QueryRefresh } from "./query-publication.ts";

interface PreparedReader {
  readonly reconcile: () => void;
}

interface ObservationBroadcast {
  generation: number;
  revision: number;
  reads: ObservationReads | undefined;
  reconciling: boolean;
  readonly pending: Set<PreparedReader>;
  readonly watched: WeakMap<DocumentNode, Set<BaseReader>>;
  readonly diffs: WeakMap<object, number>;
}

const observationBroadcasts = new WeakMap<InMemoryCache, ObservationBroadcast>();

function observationBroadcast(cache: InMemoryCache): ObservationBroadcast {
  let state = observationBroadcasts.get(cache);

  if (!state) {
    state = {
      generation: 0,
      revision: 0,
      reads: undefined,
      reconciling: false,
      pending: new Set(),
      watched: new WeakMap(),
      diffs: new WeakMap(),
    };
    observationBroadcasts.set(cache, state);
  }

  return state;
}

interface ObservationReads {
  readonly separateLayers: () => boolean;
  revision: number;
  snapshot: ReturnType<InMemoryCache["extract"]> | undefined;
  readonly delivered: Map<DocumentNode, { result: unknown; variables: OperationVariables }>;
  readonly metadata: Map<DocumentNode, WeakMap<object, MetadataCheck[]>>;
  readonly documents: Map<
    DocumentNode,
    Map<string, { diff: Cache.DiffResult<unknown> } | { cause: unknown }>
  >;
}

interface MetadataCheck {
  readonly variables: OperationVariables;
  readonly fields: QueryConfirmation["fields"];
  readonly affected: boolean;
}

/** A write or a new broadcast ends the authority of all earlier reads. @internal */
export function invalidateObservationReads(cache: InMemoryCache): void {
  const state = observationBroadcasts.get(cache);

  if (state) state.revision++;
}

/** Share reads only inside this publication and restore the enclosing scope on reentry. @internal */
export function withObservationReads<T>(
  cache: InMemoryCache,
  separateLayers: () => boolean,
  run: () => T,
): T {
  const state = observationBroadcast(cache);
  const previous = state.reads;

  state.reads = {
    separateLayers,
    revision: state.revision,
    snapshot: undefined,
    delivered: new Map(),
    metadata: new Map(),
    documents: new Map(),
  };

  try {
    return run();
  } finally {
    state.reads = previous;
  }
}

function currentObservationReads(state: ObservationBroadcast): ObservationReads | undefined {
  const reads = state.reads;

  if (reads && reads.revision !== state.revision) {
    reads.documents.clear();
    reads.metadata.clear();
    reads.delivered.clear();
    reads.snapshot = undefined;
    reads.revision = state.revision;
  }

  return reads;
}

function readObservation<TData>(
  cache: InMemoryCache,
  query: DocumentNode,
  variables: OperationVariables,
  optimistic: boolean,
): Cache.DiffResult<TData> | undefined {
  const state = observationBroadcast(cache);
  const reads = currentObservationReads(state);
  const revision = state.revision;

  if (!reads) return cache.diff<TData>({ query, variables, optimistic });
  const layer = optimistic && reads.separateLayers();
  const key = (layer ? "optimistic:" : "base:") + canonicalStringify(variables);
  let entries = reads.documents.get(query);

  if (!entries) reads.documents.set(query, (entries = new Map()));
  const entry = entries.get(key);

  if (entry) {
    if ("cause" in entry) throw entry.cause;
    return entry.diff as Cache.DiffResult<TData>;
  }

  try {
    const diff = cache.diff<TData>({ query, variables, optimistic: layer });

    // A policy may synchronously write or broadcast while Apollo is reading.
    if (revision !== state.revision) return;
    entries.set(key, { diff });
    return diff;
  } catch (cause) {
    if (revision === state.revision) entries.set(key, { cause });
    throw cause;
  }
}

// A custom read can depend on fields absent from the selection. Inspect the
// currently registered public policies without invoking application functions.
function hasCustomRead(
  cache: InMemoryCache,
  document: DocumentNode,
  variables: OperationVariables,
  result: unknown,
): boolean {
  const operation = getOperationAST(document);

  if (!operation) return false;
  const fragments = new Map(
    document.definitions.flatMap((definition) =>
      definition.kind === "FragmentDefinition"
        ? [[definition.name.value, definition] as const]
        : [],
    ),
  );
  const visiting = new Set<SelectionSetNode>();
  const own = (value: unknown, key: string): unknown =>
    value && typeof value === "object"
      ? Object.getOwnPropertyDescriptor(value, key)?.value
      : undefined;

  function walk(set: SelectionSetNode, value: unknown, rootType?: string): boolean {
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) {
        if (walk(set, own(value, String(index)))) return true;
      }

      return false;
    }

    if (!value || typeof value !== "object" || visiting.has(set)) return false;
    const typename = rootType ?? own(value, "__typename");

    // A missing typename prevents a reliable policy lookup on this object.
    if (typeof typename !== "string") return true;
    visiting.add(set);

    try {
      for (const selection of set.selections) {
        let included = true;

        for (const directive of selection.directives ?? []) {
          const name = directive.name.value;
          const condition = directive.arguments?.find((arg) => arg.name.value === "if");

          if (
            condition &&
            (name === "include" || name === "skip") &&
            valueFromASTUntyped(condition.value, variables) !== (name === "include")
          )
            included = false;
        }

        if (!included) continue;

        if (selection.kind !== "Field") {
          const fragment =
            selection.kind === "InlineFragment"
              ? selection
              : (fragments.get(selection.name.value) ?? cache.lookupFragment(selection.name.value));

          if (
            fragment &&
            cache.fragmentMatches(fragment, typename) &&
            walk(fragment.selectionSet, value, typename)
          )
            return true;

          continue;
        }

        const field = selection.name.value;

        if (field === "__typename") continue;

        if (
          cache.policies.getReadFunction(typename, field) ||
          cache.policies.hasKeyArgs(typename, field) ||
          cache.policies.getMergeFunction(typename, field, undefined)
        )
          return true;

        if (
          selection.selectionSet &&
          walk(selection.selectionSet, own(value, selection.alias?.value ?? field))
        )
          return true;
      }

      return false;
    } finally {
      visiting.delete(set);
    }
  }

  return walk(operation.selectionSet, result, cache.getRootTypename(operation.operation));
}

// Reuse only the same result object, selection, variables and confirmation.
// Policy registration and cache writes invalidate the whole publication scope.
function mayBeAffected(
  cache: InMemoryCache,
  document: DocumentNode,
  variables: OperationVariables,
  result: unknown,
  fields: QueryConfirmation["fields"],
): boolean {
  const state = observationBroadcast(cache);
  const reads = currentObservationReads(state);

  if (!reads)
    return (
      changedConfirmedFields(cache, document, variables, result, fields) ||
      hasCustomRead(cache, document, variables, result)
    );

  const revision = state.revision;
  let checks: MetadataCheck[] | undefined;

  if (result !== null && typeof result === "object") {
    let results = reads.metadata.get(document);

    if (!results) reads.metadata.set(document, (results = new WeakMap()));
    checks = results.get(result);
    if (!checks) results.set(result, (checks = []));

    for (const check of checks) {
      if (check.fields === fields && sameVariables(check.variables, variables))
        return check.affected;
    }
  }

  const snapshot = (reads.snapshot ??= cache.extract(false));
  const affected =
    changedConfirmedFields(cache, document, variables, result, fields, snapshot) ||
    hasCustomRead(cache, document, variables, result);

  if (revision !== state.revision) return true;
  checks?.push({ variables, fields, affected });
  return affected;
}

/** Stamp actual reads so a reentrant broadcast cannot deliver an old diff. @internal */
export function observationGeneration(cache: InMemoryCache): number {
  return observationBroadcast(cache).generation;
}

export function recordObservationDiff(
  cache: InMemoryCache,
  diff: object,
  generation: number,
): void {
  observationBroadcast(cache).diffs.set(diff, generation);
}

function currentObservationDiff(cache: InMemoryCache, diff: object): boolean {
  const state = observationBroadcast(cache);
  const generation = state.diffs.get(diff);

  return generation === undefined || generation === state.generation;
}

/** Recheck only samples published ahead of their Apollo watch. @internal */
export function beginObservationBroadcast(cache: InMemoryCache): void {
  const state = observationBroadcast(cache);

  invalidateObservationReads(cache);
  const generation = ++state.generation;

  if (state.reconciling || !state.pending.size) return;
  state.reconciling = true;

  try {
    const cohort = [...state.pending];

    for (const reader of cohort) {
      if (state.generation !== generation) break;
      if (state.pending.has(reader)) reader.reconcile();
    }
  } finally {
    state.reconciling = false;
  }
}

export function hasPreparedObservations(cache: InMemoryCache): boolean {
  return !!observationBroadcasts.get(cache)?.pending.size;
}

// Compare only own data records, leaving custom scalar objects opaque.
function sameSample(a: unknown, b: unknown, seen = new Set<object>()): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || seen.has(a)) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const prototype = Object.getPrototypeOf(a);

  if (
    prototype !== Object.getPrototypeOf(b) ||
    (prototype !== null && prototype !== Object.prototype && prototype !== Array.prototype)
  )
    return false;

  seen.add(a);

  try {
    const left = Object.getOwnPropertyDescriptors(a);
    const right = Object.getOwnPropertyDescriptors(b);
    const keys = Reflect.ownKeys(left);

    if (keys.length !== Reflect.ownKeys(right).length) return false;
    return keys.every((key) => {
      const x = Reflect.get(left, key) as PropertyDescriptor | undefined;
      const y = Reflect.get(right, key) as PropertyDescriptor | undefined;

      return (
        !!x &&
        !!y &&
        Object.hasOwn(x, "value") &&
        Object.hasOwn(y, "value") &&
        sameSample(x.value, y.value, seen)
      );
    });
  } finally {
    seen.delete(a);
  }
}

interface BaseReader extends PreparedReader {
  readonly project: (active: boolean) => void;
  readonly observe: (diff: Cache.DiffResult<unknown>) => void;
  readonly inspectPolicy: () => void;
  readonly input: unknown;
  readonly confirm: (confirmation: QueryConfirmation) => void;
  readonly publish: (refresh: QueryRefresh, correction: boolean) => boolean;
}

const cacheBases = new WeakMap<InMemoryCache, Set<BaseReader>>();
const projecting = new WeakSet<InMemoryCache>();

/** Fold the live cache layers into peer Stores before Apollo enters its outward Watches. @internal */
export function preparePeerPredictions(cache: InMemoryCache, active: boolean): void {
  if (!active && !projecting.delete(cache)) return;
  if (active) projecting.add(cache);
  const cohort = cacheBases.get(cache);

  if (!cohort) return;
  const generation = observationGeneration(cache);

  const snapshot = [...cohort];

  for (const reader of snapshot) {
    if (generation !== observationGeneration(cache)) return;
    if (cohort.has(reader)) reader.project(active);
  }
}

// Reuse Apollo's actual diff for ordinary base edits. The first application
// Watch can precede every mounted consumer, and a veto can prevent a later
// Watch from seeing the return to its last accepted value.
export function prepareObservedEdit(
  cache: InMemoryCache,
  watch: Cache.WatchOptions,
  diff: Cache.DiffResult<unknown>,
): void {
  const state = observationBroadcasts.get(cache);

  if (!state || !diff.complete || (watch.optimistic && state.reads?.separateLayers())) return;
  if (watch.id !== undefined && watch.id !== "ROOT_QUERY") return;
  const readers = state.watched.get(watch.query);

  if (!readers || !currentObservationDiff(cache, diff)) return;

  // Apollo creates a separate diff envelope for each Watch even when all
  // identical selections share the same cached result. Publish that cohort once.
  const handled = currentObservationReads(state)?.delivered;
  const prior = handled?.get(watch.query);
  const variables = watch.variables ?? {};

  if (prior && Object.is(prior.result, diff.result) && sameVariables(prior.variables, variables))
    return;

  handled?.set(watch.query, { result: diff.result, variables });
  const generation = state.generation;
  const cohort = [...readers];

  batch(() => {
    for (const reader of cohort) {
      if (generation !== state.generation) return;

      if (readers.has(reader) && sameVariables(reader.input, variables)) reader.observe(diff);
    }
  });
}

// A modify can invalidate a read through fields absent from its document.
// Enter such a policy outside Apollo's memoized watch callback so a nested
// edit can invalidate this sample before the application sees it.
export function preparePolicyEdits(cache: InMemoryCache): void {
  const readers = cacheBases.get(cache);

  if (!readers) return;
  const generation = observationGeneration(cache);

  const cohort = [...readers];

  for (const reader of cohort) {
    if (generation !== observationGeneration(cache)) return;
    if (readers.has(reader)) reader.inspectPolicy();
  }
}

/** Deliver the committed cache sample before any outward confirmation callback. @internal */
export function prepareConfirmedBase(cache: InMemoryCache, confirmation: QueryConfirmation): void {
  const readers = cacheBases.get(cache);

  if (!readers) return;

  const cohort = [...readers];

  for (const reader of cohort) {
    if (readers.has(reader)) reader.confirm(confirmation);
  }
}

export function prepareRefresh(cache: InMemoryCache, refresh: QueryRefresh, correction = false) {
  const readers = cacheBases.get(cache);

  if (!readers || !refresh.current()) return false;

  let published = false;

  const cohort = [...readers];

  for (const reader of cohort) {
    if (readers.has(reader) && refresh.current())
      published = reader.publish(refresh, correction) || published;
  }

  if (published) prepareCacheDisplays(cache, refresh);

  return published;
}

interface DisplayReader extends PreparedReader {
  readonly confirm: (confirmation: QueryConfirmation) => void;
  readonly cache: InMemoryCache;
  readonly input: unknown;
  readonly refresh: () => void;
}

const cacheDisplays = new WeakMap<InMemoryCache, Set<DisplayReader>>();

/** Refresh only changed visible samples before a cache confirmation is broadcast. @internal */
export function prepareCacheDisplays(cache: InMemoryCache, confirmation: QueryConfirmation): void {
  const readers = cacheDisplays.get(cache);

  if (!readers) return;

  const cohort = [...readers];

  for (const reader of cohort) {
    if (readers.has(reader)) reader.confirm(confirmation);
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

      const publication = event.rawPublication
        ? { ...mapped, rawPublication: true as const }
        : mapped;

      if (event.supersedesExecution)
        return { ...publication, supersedesExecution: event.supersedesExecution };

      return event.supplied.length
        ? { ...publication, confirmedPaths: event.supplied }
        : publication;
    },
    start(variables, receiver) {
      const primary = observeConfirmations<TData>(
        cache,
        document,
        representation,
        variables,
        (notice) => receiver.notify(notice),
      );

      let previous: Cache.DiffResult<TData> | undefined;
      let prepared: Cache.DiffResult<TData> | undefined;
      let wasPrepared = false;
      const pending = observationBroadcast(cache).pending;
      const readers = observationBroadcast(cache).watched;
      let projected: Cache.DiffResult<TData> | undefined;
      const reader: BaseReader = {
        input: variables,
        project(active) {
          if (owner.stopped() || !receiver.project) return;
          const generation = observationGeneration(cache);
          const base = previous;
          const visible =
            active && base?.complete
              ? readObservation<TData>(cache, document, variables, true)
              : undefined;

          if (
            observationGeneration(cache) !== generation ||
            previous !== base ||
            !cacheBases.get(cache)?.has(reader)
          )
            return;

          if (!visible?.complete || !base?.complete || sameSample(base.result, visible.result)) {
            if (!projected) return;

            projected = undefined;
            receiver.project(undefined);
            return;
          }

          if (projected && sameSample(projected.result, visible.result)) return;
          projected = visible;
          receiver.project({ base: { data: base.result }, visible: { data: visible.result } });
        },
        inspectPolicy() {
          if (!previous?.complete || !hasCustomRead(cache, document, variables, previous.result))
            return;

          const diff = readObservation<TData>(cache, document, variables, false);

          if (diff && cacheBases.get(cache)?.has(reader)) this.observe(diff);
        },
        observe(event) {
          if (owner.stopped() || !previous?.complete || !event.complete) return;
          if (sameSample(previous.result, event.result)) return;

          const diff = event as Cache.DiffResult<TData>;

          previous = diff;
          prepared = diff;
          wasPrepared = true;
          pending.add(reader);
          receiver.notify({ diff, supplied: [], rawPublication: true });
        },
        reconcile() {
          const prior = previous;
          const generation = observationGeneration(cache);

          if (owner.stopped() || !prior?.complete) return;
          let diff: Cache.DiffResult<TData> | undefined;

          try {
            diff = readObservation<TData>(cache, document, variables, false);
          } catch {
            return;
          }

          if (
            !diff ||
            generation !== observationGeneration(cache) ||
            previous !== prior ||
            sameSample(prior.result, diff.result) ||
            !pending.has(reader)
          )
            return;

          previous = diff;
          prepared = diff;
          receiver.notify({ diff, supplied: [], rawPublication: true });
        },
        confirm(confirmation) {
          if (owner.stopped() || !previous?.complete || !cacheBases.get(cache)?.has(reader)) return;

          const selected =
            sameVariables(confirmation.input, variables) &&
            representation === confirmation.representation;

          if (
            !selected &&
            !mayBeAffected(cache, document, variables, previous.result, confirmation.fields)
          )
            return;

          const prior = previous;
          const generation = observationGeneration(cache);
          const diff = readObservation<TData>(cache, document, variables, false);

          if (
            !diff ||
            generation !== observationGeneration(cache) ||
            previous !== prior ||
            !cacheBases.get(cache)?.has(reader) ||
            !diff.complete ||
            (!selected && sameSample(diff.result, prior.result))
          )
            return;

          previous = diff;
          prepared = diff;
          wasPrepared = true;
          pending.add(reader);
          primary.confirm(diff, confirmation.fields);
        },
        publish(refresh, correction) {
          const prior = previous;

          if (owner.stopped() || !prior?.complete) return false;

          const selected =
            sameVariables(refresh.input, variables) && representation === refresh.representation;

          if (!selected && !mayBeAffected(cache, document, variables, prior.result, refresh.fields))
            return false;

          const generation = observationGeneration(cache);
          const diff = readObservation<TData>(cache, document, variables, false);

          if (
            !diff ||
            generation !== observationGeneration(cache) ||
            !diff.complete ||
            previous !== prior ||
            sameSample(diff.result, prior.result) ||
            !cacheBases.get(cache)?.has(reader) ||
            !refresh.current()
          )
            return false;

          previous = diff;
          prepared = diff;
          wasPrepared = true;
          pending.add(reader);

          receiver.notify({
            diff,
            supplied: [],
            rawPublication: true,
            ...(correction && selected ? { supersedesExecution: refresh.execution } : {}),
          });

          return true;
        },
      };

      try {
        const stop = watch(variables, false, {
          notify(event) {
            if (!currentObservationDiff(cache, event)) {
              if (wasPrepared) {
                pending.add(reader);
                return;
              }

              const current = cache.diff<TData>({ query: document, variables, optimistic: false });

              if (
                previous?.complete === current.complete &&
                sameSample(previous?.result, current.result)
              )
                return;

              previous = current;
              primary.receive(current);
              return;
            }

            const alreadySent =
              prepared?.complete && event.complete && sameSample(prepared.result, event.result);

            previous = event;
            prepared = undefined;
            pending.delete(reader);

            if (!alreadySent) primary.receive(event);
          },
          terminate(cause) {
            cacheBases.get(cache)?.delete(reader);
            readers.get(document)?.delete(reader);
            pending.delete(reader);
            primary.stop();
            receiver.terminate(cause);
          },
        });

        primary.installed();

        if (owner.prepareDisplay && !owner.stopped()) {
          let cacheReaders = cacheBases.get(cache);

          if (!cacheReaders) cacheBases.set(cache, (cacheReaders = new Set()));
          cacheReaders.add(reader);
          let matching = readers.get(document);

          if (!matching) readers.set(document, (matching = new Set()));
          matching.add(reader);
          if (projecting.has(cache)) reader.project(true);
        }

        return () => {
          readers.get(document)?.delete(reader);
          cacheBases.get(cache)?.delete(reader);
          pending.delete(reader);
          primary.stop();
          stop();
        };
      } catch (cause) {
        primary.stop();

        throw cause;
      }
    },
    watchSamples(variables, receiver) {
      let previous: Cache.DiffResult<TData> | undefined;
      const deliver = (read: () => Cache.DiffResult<TData>) =>
        receiver.notify((check) => {
          check();
          if (owner.stopped()) throw new Error("The GraphQL client has been stopped");
          const diff = read();

          previous = diff;

          const visible = map(diff);

          check();
          return Object.freeze({
            visible,
            readBase(assertCurrent: () => void) {
              assertCurrent();
              if (owner.stopped()) throw new Error("The GraphQL client has been stopped");
              const diff = readObservation<TData>(cache, document, variables, false);

              assertCurrent();
              if (!diff) throw new Error("The GraphQL cache changed during the observation");
              return map(diff);
            },
          });
        });
      let active = true;
      let wasPrepared = false;
      const pending = observationBroadcast(cache).pending;
      const reader: DisplayReader = {
        cache,
        input: variables,
        reconcile() {
          if (active && pending.has(reader)) this.refresh();
        },
        confirm(confirmation) {
          if (!active || owner.stopped()) return;

          if (!previous?.complete) return;

          const selected =
            sameVariables(confirmation.input, variables) &&
            representation === confirmation.representation;

          if (
            selected ||
            mayBeAffected(cache, document, variables, previous.result, confirmation.fields)
          )
            this.refresh();
        },
        refresh() {
          if (!active || owner.stopped()) return;
          const generation = observationGeneration(cache);
          let diff: Cache.DiffResult<TData> | undefined;

          try {
            diff = readObservation<TData>(cache, document, variables, true);
          } catch {
            return;
          }

          if (
            !diff ||
            generation !== observationGeneration(cache) ||
            (previous &&
              previous.complete === diff.complete &&
              sameSample(previous.result, diff.result))
          )
            return;

          wasPrepared = true;
          pending.add(reader);
          deliver(() => diff);
        },
      };
      const release = () => {
        active = false;
        pending.delete(reader);
        cacheDisplays.get(cache)?.delete(reader);
      };
      const detach = watch(variables, true, {
        notify(event) {
          if (!currentObservationDiff(cache, event)) {
            if (wasPrepared) {
              pending.add(reader);
              return;
            }

            const current = cache.diff<TData>({ query: document, variables, optimistic: true });

            if (
              previous?.complete === current.complete &&
              sameSample(previous?.result, current.result)
            )
              return;

            deliver(() => current);
            return;
          }

          const alreadySent =
            wasPrepared &&
            previous &&
            previous.complete === event.complete &&
            sameSample(previous.result, event.result);

          pending.delete(reader);
          if (!alreadySent) deliver(() => event);
        },
        terminate(cause) {
          release();
          receiver.terminate(cause);
        },
      });

      if (active && owner.prepareDisplay) {
        let cacheReaders = cacheDisplays.get(cache);

        if (!cacheReaders) cacheDisplays.set(cache, (cacheReaders = new Set()));
        cacheReaders.add(reader);
      }

      return () => {
        release();
        detach();
      };
    },
  };
}
