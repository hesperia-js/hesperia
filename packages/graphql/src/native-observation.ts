import type { Cache, InMemoryCache, OperationVariables, TypedDocumentNode } from "@apollo/client";
import type { NativeQueryObservation } from "hesperia/runtime";
import { canonicalStringify } from "@apollo/client/utilities";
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
  readonly reconcile: (ordinary: boolean) => void;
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
  readonly previous: ObservationReads | undefined;
  readonly sampled: Set<BaseReader>;
  deliveries?: Map<BaseReader, (outward: boolean) => void>;
  outwardRevision?: number | undefined;
  selectionErrors?: Set<unknown>;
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
  const reads: ObservationReads = {
    separateLayers,
    revision: state.revision,
    snapshot: undefined,
    previous,
    sampled: new Set(),
    metadata: new Map(),
    documents: new Map(),
  };

  state.reads = reads;

  let result: T;

  try {
    result = run();
  } catch (cause) {
    const errors = reads.selectionErrors;

    if (!errors) throw cause;
    errors.delete(cause);
    if (!errors.size) throw cause;

    throw new AggregateError([cause, ...errors], "Apollo delivery and selection reads failed");
  } finally {
    state.reads = previous;
  }

  const errors = reads.selectionErrors;

  if (!errors) return result;
  if (errors.size === 1) throw errors.values().next().value;
  throw new AggregateError(errors, "Apollo selection reads failed");
}

function currentObservationReads(state: ObservationBroadcast): ObservationReads | undefined {
  const reads = state.reads;

  if (reads && reads.revision !== state.revision) {
    reads.documents.clear();
    reads.metadata.clear();
    reads.sampled.clear();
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

// Only extra selection reads are deferred. A failed read supplies no sample;
// let Apollo run its own Watches and eligible hooks before reporting the error.
function sampleSelection<TData>(
  cache: InMemoryCache,
  query: DocumentNode,
  variables: OperationVariables,
  optimistic: boolean,
): Cache.DiffResult<TData> | undefined {
  try {
    return readObservation<TData>(cache, query, variables, optimistic);
  } catch (cause) {
    const reads = observationBroadcast(cache).reads;

    if (!reads) throw cause;
    (reads.selectionErrors ??= new Set()).add(cause);
    return;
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
export function beginObservationBroadcast(
  cache: InMemoryCache,
  ordinary = false,
  refresh?: QueryRefresh,
): void {
  const state = observationBroadcast(cache);

  invalidateObservationReads(cache);
  const generation = ++state.generation;

  // Apollo can skip an equal Watch after confirmation. Let the authenticated
  // refresh claim its changed diff before that pending reader reconciles it
  // as an ordinary sample and consumes the request's publication boundary.
  if (refresh) prepareRefresh(cache, refresh);

  if (state.generation !== generation || state.reconciling || !state.pending.size) return;
  state.reconciling = true;

  try {
    const cohort = [...state.pending];

    for (const reader of cohort) {
      if (state.generation !== generation) break;
      if (state.pending.has(reader)) reader.reconcile(ordinary);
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
  readonly sample: (reason: "policy" | "early") => void;
  readonly input: unknown;
  readonly confirm: (confirmation: QueryConfirmation) => void;
  readonly publish: (refresh: QueryRefresh, correction: boolean) => boolean;
}

const internalObservers = new WeakSet<object>();
const cacheBases = new WeakMap<InMemoryCache, Set<BaseReader>>();

/** @internal */
export function hasBaseReaders(cache: InMemoryCache): boolean {
  return !!cacheBases.get(cache)?.size;
}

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

// A provider Watch can run before the first application callback. Retain its
// actual diff until that boundary, or admit it normally if Apollo never calls
// out. Nested broadcasts have their own scope and supersede the older samples.
export function withObservedEdits(cache: InMemoryCache, broadcast: () => void): void {
  const state = observationBroadcast(cache);
  const scope = state.reads;

  if (!scope) return broadcast();
  scope.deliveries ??= new Map();
  const deliveries = scope.deliveries;

  try {
    broadcast();
  } finally {
    delete scope.deliveries;
    for (const deliver of deliveries.values()) deliver(false);
  }
}

// An application Watch may select only part of a mounted query. Reuse real
// provider deliveries and Apollo's matching diff before reading missing selections.
export function prepareObservedEdit(
  cache: InMemoryCache,
  watch: Cache.WatchOptions,
  diff: Cache.DiffResult<unknown>,
  applicationHook: boolean,
  previous?: Cache.DiffResult<unknown>,
): void {
  const state = observationBroadcasts.get(cache);
  const active = cacheBases.get(cache);

  if (!state || !active?.size || !currentObservationDiff(cache, diff)) return;
  if (!applicationHook && internalObservers.has(watch.callback)) return;

  const scope = currentObservationReads(state);
  const sampled = scope?.sampled;

  // Unregister removes each retired reader from every open scope, so the
  // samples here are always a subset of the live readers for this revision.
  if (sampled?.size === active.size) return;

  // Apollo also calls onWatchUpdated for a recomputation whose result is
  // unchanged. Without an application hook that Watch has no delivery.
  if (!applicationHook && previous && sameSample(previous.result, diff.result)) return;

  const matching =
    diff.complete &&
    (watch.id === undefined || watch.id === "ROOT_QUERY") &&
    !(watch.optimistic && state.reads?.separateLayers())
      ? state.watched.get(watch.query)
      : undefined;
  const variables = watch.variables ?? {};
  const generation = state.generation;
  const snapshot = [...active];

  const previousOutward = scope?.outwardRevision;

  if (scope) scope.outwardRevision = state.revision;

  try {
    for (const reader of snapshot) {
      if (generation !== state.generation) return;
      if (!active.has(reader) || sampled?.has(reader)) continue;

      const deliver = scope?.deliveries?.get(reader);

      if (deliver) {
        scope?.deliveries?.delete(reader);
        sampled?.add(reader);
        deliver(true);
        continue;
      }

      const direct = matching?.has(reader) && sameVariables(reader.input, variables);

      // Comparing application variables can reenter before this sample is claimed.
      if (generation !== state.generation) return;
      if (!active.has(reader)) continue;
      sampled?.add(reader);

      if (direct) reader.observe(diff);
      else reader.sample("early");
    }
  } finally {
    if (scope) scope.outwardRevision = previousOutward;
  }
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
    if (readers.has(reader)) reader.sample("policy");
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
      const notify = (event: Cache.DiffResult<TData>) => {
        if (!retired) receiver.notify(event);
      };

      internalObservers.add(notify);
      const remove = cache.watch<TData, TVariables>({
        query: document,
        variables,
        optimistic,
        immediate: true,
        callback: notify,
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
        ? {
            ...mapped,
            rawPublication: true as const,
            ...(event.refreshPublication ? { refreshPublication: true as const } : {}),
          }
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

      // An edit can arrive after Apollo has returned from broadcasting the response
      // but before the selected Store settles that same request. A peer document
      // has no authority over a different execution, even on a shared entity.
      let refreshedExecution: object | undefined;
      const edit = (diff: Cache.DiffResult<TData>, outward = false) => {
        const execution = refreshedExecution;

        refreshedExecution = undefined;
        receiver.notify({
          diff,
          supplied: [],
          ...(outward ? { rawPublication: true as const } : {}),
          ...(execution ? { supersedesExecution: execution } : {}),
        });
      };

      let previous: Cache.DiffResult<TData> | undefined;
      let prepared: Cache.DiffResult<TData> | undefined;
      let wasPrepared = false;
      const state = observationBroadcast(cache);
      const { pending, watched: readers } = state;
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
        sample(reason) {
          if (owner.stopped() || !previous) return;

          if (
            reason === "policy" &&
            (!previous.complete || !hasCustomRead(cache, document, variables, previous.result))
          )
            return;

          const diff = sampleSelection<TData>(cache, document, variables, false);

          // A policy preflight can reenter, but it is not an application
          // delivery. Keep the revision's diff for the real Watch traversal.
          if (reason === "early" && diff && cacheBases.get(cache)?.has(reader)) this.observe(diff);
        },
        observe(event) {
          // An incomplete Watch keeps the last good Store. When the selection
          // fills again, even an equal result must close that incomplete sample.
          if (owner.stopped() || !previous || !event.complete) return;
          if (previous.complete && sameSample(previous.result, event.result)) return;

          const diff = event as Cache.DiffResult<TData>;

          previous = diff;
          prepared = diff;
          wasPrepared = true;
          pending.add(reader);
          edit(diff, true);
        },
        reconcile(ordinary) {
          const prior = previous;
          const generation = observationGeneration(cache);

          if (owner.stopped() || !prior?.complete) return;

          const diff = sampleSelection<TData>(cache, document, variables, false);

          if (
            !diff ||
            generation !== observationGeneration(cache) ||
            previous !== prior ||
            sameSample(prior.result, diff.result) ||
            !pending.has(reader)
          )
            return;

          // If an earlier callback edits again before this Watch runs, the
          // correction has the same admission boundary as the new edit. Its
          // memoized Watch can be skipped, so retain this exact selection.
          const apply = (outward: boolean) => {
            if (
              generation !== observationGeneration(cache) ||
              previous !== prior ||
              !pending.has(reader)
            )
              return;

            previous = diff;
            prepared = diff;
            edit(diff, outward);
          };

          if (ordinary && state.reads) {
            state.reads.deliveries ??= new Map();
            state.reads.deliveries.set(reader, apply);
          } else apply(false);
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
          refreshedExecution = undefined;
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

          refreshedExecution = selected ? refresh.execution : undefined;

          receiver.notify({
            diff,
            supplied: [],
            rawPublication: true,
            refreshPublication: true,
            ...(correction && selected ? { supersedesExecution: refresh.execution } : {}),
          });

          return true;
        },
      };

      const unregister = () => {
        if (cacheBases.get(cache)?.delete(reader)) {
          for (let scope = state.reads; scope; scope = scope.previous) {
            scope.sampled.delete(reader);
            scope.deliveries?.delete(reader);
          }
        }

        readers.get(document)?.delete(reader);
        pending.delete(reader);
        primary.stop();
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
              refreshedExecution = undefined;
              primary.receive(current);
              return;
            }

            const alreadySent =
              prepared?.complete && event.complete && sameSample(prepared.result, event.result);
            const deliveries = state.reads?.deliveries;

            if (
              !alreadySent &&
              event.complete &&
              deliveries &&
              cacheBases.get(cache)?.has(reader)
            ) {
              // Reconcile if a policy starts a nested edit after Apollo has
              // recorded this result but before it reaches the application.
              wasPrepared = true;
              pending.add(reader);
              deliveries.set(reader, (outward) => {
                if (!currentObservationDiff(cache, event) || !cacheBases.get(cache)?.has(reader))
                  return;

                previous = event;
                prepared = undefined;
                pending.delete(reader);

                if (outward) {
                  // Preserve the selected refresh identity until edit consumes it.
                  edit(event, true);
                } else {
                  refreshedExecution = undefined;
                  primary.receive(event);
                }
              });
              return;
            }

            // A reader enrolled during this preparation has no place in the
            // captured cohort. Its immediate diff must precede the same callback.
            const initialOutward =
              previous === undefined &&
              event.complete &&
              owner.prepareDisplay &&
              state.reads?.outwardRevision === state.revision;

            previous = event;
            prepared = undefined;
            pending.delete(reader);

            if (alreadySent) return;
            refreshedExecution = undefined;
            primary.receive(event, initialOutward);
          },
          terminate(cause) {
            unregister();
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
          unregister();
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
          const diff = sampleSelection<TData>(cache, document, variables, true);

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
