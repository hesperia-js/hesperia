import { ApolloClient, InMemoryCache } from "@apollo/client";
import {
  broadcastConfirmation,
  captureDirectFields,
  mutationWrite,
  replayDirectFields,
  replayDirectResult,
  responseShape,
  type DirectCoverage,
  type QueryConfirmation,
} from "./confirmed-fields.ts";
import type {
  ApolloCache,
  DefaultContext,
  ErrorPolicy,
  Cache,
  MaybeMasked,
  OperationVariables,
  TypedDocumentNode,
} from "@apollo/client";
import { visit, type DocumentNode } from "graphql";
import {
  MissingFieldError,
  type DiffIncrementalInfo,
  type IgnoreModifier,
} from "@apollo/client/cache";
import type { DeepPartial } from "@apollo/client/utilities";
import {
  beginObservationBroadcast,
  hasBaseReaders,
  hasPreparedObservations,
  invalidateObservationReads,
  observationGeneration,
  prepareCacheDisplays,
  prepareConfirmedBase,
  prepareObservedEdit,
  preparePeerPredictions,
  preparePolicyEdits,
  prepareRefresh,
  recordObservationDiff,
  withObservationReads,
  withObservedEdits,
} from "./native-observation.ts";
import { matchRefresh, type QueryRefresh } from "./query-publication.ts";
import type { GraphQLResult } from "./types.ts";
import { affects, createGraph, createMutation, queryStoreLifetime } from "aeolia";
import { predictionEditReceipt, prepareMutationPrediction } from "aeolia/contract";
import { batch as batchSignals } from "aeolia/reactive";
import type {
  Affected,
  CallContext,
  Contract,
  Graph,
  GraphOptions,
  MutationDefinition,
  QueryDefinition,
  QueryStore,
} from "aeolia";
import { createNativeOperationPolicy } from "hesperia/runtime";
import {
  enrollNativeOptimisticQueryScope,
  nativeQueryRegistration,
  registerNativeOptimism,
} from "hesperia/runtime";
import type {
  NativeOptimisticQueryEnrollment,
  NativeQueryProfile,
  NativeQuerySchemas,
  Owner,
} from "hesperia/runtime";

interface GraphQLAdapterMutationRecord<Input extends OperationVariables, Data> {
  readonly cache: object;
  readonly document: TypedDocumentNode<Data, Input>;
  readonly errorPolicy: ErrorPolicy;
  readonly context: DefaultContext;
}

interface GraphQLAdapterQueryRecord {
  readonly definition: object;
  readonly cache: InMemoryCache;
  readonly provider: ApolloClient;
  readonly document: object;
  readonly context: DefaultContext;
  readonly representation: object;
  readonly registration: object;
  readonly observation: object;
}

interface CarrierTarget {
  readonly input: unknown;
  readonly validate: (key: string) => void;
}

const selectedTargets = new WeakMap<object, CarrierTarget>();

/** @internal Check the key returned at the SDK's own effect lookup. */
export function nativeOptimismKey<I, K extends string>(key: (input: I) => K): (input: I) => K {
  if (typeof key !== "function") throw new TypeError("Invalid query key");

  function selectKey(this: unknown, input: I): K {
    const selected = selectedTargets.get(selectKey);

    if (selected) {
      selectedTargets.delete(selectKey);

      if (!Object.is(input, selected.input)) throw new TypeError("The carrier selection changed");
    }

    const actual: K = Reflect.apply(key, this, [input]);

    selected?.validate(actual);

    return actual;
  }

  return selectKey;
}

type LayerReceipt = {
  skipped?: boolean;
  readonly reserveName: (release: () => void) => void;
  readonly confirmAbsent: () => void;
  readonly failed: (cause: unknown) => void;
};

function orderedPrediction<Input, Value>(
  effect: Affected<GraphQLNativeOptimismCarrier>,
  predict: (current: Value | undefined, input: Input) => Value,
  input: Input,
) {
  const graph = prepareMutationPrediction<GraphQLNativeOptimismCarrier, Value>(
    effect,
    "[]",
    (current, facts) => {
      if (facts === "null") return current as Value;

      const prediction = predict(current, input);
      const paths = JSON.parse(facts) as DirectCoverage["paths"];

      return paths.length
        ? replayDirectResult(current, prediction, { fields: new Map(), paths })
        : prediction;
    },
  );

  return {
    issue: graph.issue,
    confirm(coverage?: DirectCoverage) {
      const receipt = predictionEditReceipt();
      const status = graph.replace(0n, JSON.stringify(coverage?.paths ?? null), receipt);

      if (status !== "installed" || !receipt.installed)
        throw new TypeError("The confirmed prediction no longer owns its Query layer");
    },
  };
}

interface WriterLayer {
  readonly cache: InMemoryCache;
  readonly id: string;
  recorded: boolean;
  readonly confirmPrediction?: (coverage?: DirectCoverage) => void;
  confirmed?: boolean;
  covered?: DirectCoverage;
  release?: () => void;
}

interface CachePrediction {
  readonly id: string;
  readonly receipt?: LayerReceipt;
  readonly writer?: WriterLayer;
  readonly update: (cache: InMemoryCache) => unknown;
}

// A public layer name belongs to the original caller. Apollo replays the
// update attached to the physical layer whenever a lower layer disappears.
interface ReplaySlot {
  readonly key: string;
  prediction: CachePrediction;
}

interface ConfirmationBatch {
  started?: boolean;
  refresh?: QueryRefresh;
  write?: Pick<Cache.WriteOptions<unknown, OperationVariables>, "query" | "variables" | "result">;
  ambiguous?: boolean;
  writing?: boolean;
  confirmation?: QueryConfirmation;
  directFields?: ReturnType<typeof captureDirectFields>;
  direct?: WriterLayer;
  beforeBroadcast?: () => void;
  finished?: () => void;
  readonly root: boolean;
  readonly removeOptimistic: string | undefined;
  replay?: boolean;
  ready: boolean;
}

type BroadcastOptions = Pick<Cache.BatchOptions<InMemoryCache>, "optimistic" | "onWatchUpdated">;

// Apollo uses the same incremental key on write and diff.
type IncrementalDiff = Record<
  Extract<keyof Parameters<InMemoryCache["write"]>[0], symbol>,
  DiffIncrementalInfo | undefined
>;

interface LayerPopulation {
  publishing?: QueryRefresh;
  modifying?: boolean;
  checkingPolicy?: boolean;
  policyEdited?: boolean;
  next?: LayerReceipt;
  recording?: { readonly update: object; readonly id: string; readonly receipt: LayerReceipt };
  updateDepth: number;
  nextKey: number;
  replayFailed?: boolean;
  readonly pendingNames: Set<string>;
  readonly slots: ReplaySlot[];
  readonly layers: Map<string, CachePrediction>;
  batch?: ConfirmationBatch;
  removing?: { observed: boolean; documents?: WeakMap<DocumentNode, DocumentNode> };
}

const layerPopulations = new WeakMap<InMemoryCache, LayerPopulation>();
const layerCalls = new WeakMap<CallContext, LayerReceipt>();
const pendingWriterUpdates = new WeakMap<object, WriterLayer>();
const directCalls = new WeakMap<CallContext, WriterLayer>();

interface ConfirmationTarget {
  readonly directQuery?: DocumentNode;
  document?: DocumentNode | null;
  readonly cache: InMemoryCache;
  readonly representation: object;
  readonly input: unknown;
  variables?: OperationVariables;
  closed: boolean;
}

const dispatching = new WeakMap<InMemoryCache, ConfirmationTarget>();
const confirmationTargets = new WeakMap<CallContext, ConfirmationTarget>();
const confirmationVariables = new WeakMap<OperationVariables, ConfirmationTarget>();

function recordWriterLayer(
  layer: WriterLayer,
  update: Parameters<InMemoryCache["recordOptimisticTransaction"]>[0],
): void {
  const { cache, id } = layer;

  if (!layerPopulations.has(cache)) {
    cache.recordOptimisticTransaction(update, id);
    return;
  }

  // Apollo forwards this exact update to batch. A nested transaction has its own callback.
  pendingWriterUpdates.set(update, layer);

  try {
    cache.recordOptimisticTransaction(update, id);

    if (!layer.recorded) throw new TypeError("The writer's cache transaction was not recorded");
  } finally {
    pendingWriterUpdates.delete(update);
  }
}

function removeWriterLayer(layer: WriterLayer): void {
  const { cache, id } = layer;
  const population = layerPopulations.get(cache);

  // The application can remove this layer and reuse its name before the request finishes.
  if (population && population.layers.get(id)?.writer !== layer) return;

  cache.removeOptimistic(id);

  if (population?.layers.get(id)?.writer === layer)
    throw new TypeError("The writer's cache transaction was not removed");
}

// Both reset and restore install a new layer stack. A reset watcher can
// start another operation before reset returns, so detach the old roster first.
function replaceCacheLayers<T>(cache: InMemoryCache, replace: () => T): T {
  const population = layerPopulations.get(cache);

  if (!population) return replace();

  if (population.updateDepth || population.removing || population.batch)
    throw new TypeError("Cannot replace the cache during a cache transaction");

  const previous = population.slots.splice(0);

  population.layers.clear();
  delete population.replayFailed;

  let result: T;

  try {
    result = replace();
  } catch (cause) {
    population.replayFailed = true;

    for (const { prediction } of previous) prediction.receipt?.failed(cause);

    throw cause;
  }

  for (const { prediction } of previous) {
    prediction.receipt?.confirmAbsent();
    prediction.writer?.release?.();
  }

  return result;
}

function hasNativePrediction(population: LayerPopulation): boolean {
  return population.slots.some(({ prediction }) => prediction.receipt || prediction.writer);
}

function findRemoval(population: LayerPopulation, id: string) {
  return population.slots.filter((slot) => slot.prediction.id === id);
}

function applyPrediction<T>(population: LayerPopulation, update: () => T): T {
  population.updateDepth++;

  try {
    return update();
  } finally {
    population.updateDepth--;

    if (population.removing && !population.updateDepth) delete population.removing.documents;
  }
}

function removeSlot(
  population: LayerPopulation,
  slot: ReplaySlot,
  rebase: boolean,
  remove: (key: string) => void,
): void {
  const { slots } = population;
  const last = slots.indexOf(slot);

  if (last < 0) return;

  const prediction = slot.prediction;
  const start = rebase
    ? slots.findIndex(({ prediction }) => prediction.receipt || prediction.writer)
    : last;
  const first = start < 0 || start > last ? last : start;
  const oldest = slots[first]!;

  // For A, B, C with B confirmed, remove the first physical layer. Apollo
  // then rebuilds the remaining two once, using A and C against the new base.
  // The same shift preserves intervening application transactions in order.
  for (let i = last; i > first; --i) {
    slots[i]!.prediction = slots[i - 1]!.prediction;
  }

  const removing = { observed: false };

  population.removing = removing;

  try {
    remove(oldest.key);

    if (!removing.observed) throw new TypeError("Apollo did not remove the selected layer");
  } catch (cause) {
    // A failed replay leaves Apollo's original layer chain installed.
    for (let i = first; i < last; ++i) {
      slots[i]!.prediction = slots[i + 1]!.prediction;
    }

    slot.prediction = prediction;

    throw cause;
  } finally {
    delete population.removing;
  }

  slots.splice(first, 1);

  if (population.layers.get(prediction.id) === prediction) population.layers.delete(prediction.id);
}

/**
 * Opt-in Apollo cache for registered optimistic GraphQL writers. Pass this same
 * instance to the app's Apollo client and Hesperia's native cache options.
 */
export class GraphQLNativeOptimismCache extends InMemoryCache {
  constructor(options?: ConstructorParameters<typeof InMemoryCache>[0]) {
    super(options);
    const invalidate = () => invalidateObservationReads(this);
    const policies = this.policies;
    const addTypePolicies = policies.addTypePolicies;
    const addPossibleTypes = policies.addPossibleTypes;

    policies.addTypePolicies = function (definitions) {
      invalidate();
      return addTypePolicies.call(this, definitions);
    };
    policies.addPossibleTypes = function (definitions) {
      invalidate();
      return addPossibleTypes.call(this, definitions);
    };

    layerPopulations.set(this, {
      updateDepth: 0,
      layers: new Map(),
      slots: [],
      nextKey: 0,
      pendingNames: new Set(),
    });
  }

  #replayOptions<Options extends { query: DocumentNode }>(options: Options): Options {
    const active = layerPopulations.get(this);

    if (!active?.removing || !active.updateDepth) return options;

    // Optimistic layers share Apollo's result cache. A surviving update must read
    // its rebuilt parent without hitting results from its own previous layer.
    const documents = (active.removing.documents ??= new WeakMap<DocumentNode, DocumentNode>());
    const expanded = this.config.fragments?.transform(options.query) ?? options.query;
    let query = documents.get(expanded);

    if (!query) {
      query = visit(expanded, {
        SelectionSet: { leave: (node) => ({ ...node }) },
        Field: {
          leave: (node) => (node.name.value === "__typename" ? undefined : { ...node }),
        },
      });
      documents.set(expanded, query);
    }

    return { ...options, query };
  }

  override read<TData = unknown>(
    options: Cache.ReadOptions<TData, OperationVariables> & { returnPartialData: true },
  ): TData | DeepPartial<TData> | null;
  override read<TData = unknown>(
    options: Cache.ReadOptions<TData, OperationVariables>,
  ): TData | null;
  override read<TData = unknown>(
    options: Cache.ReadOptions<TData, OperationVariables>,
  ): TData | DeepPartial<TData> | null {
    return super.read<TData>(this.#replayOptions(options));
  }

  override diff<TData = unknown, TVariables extends OperationVariables = OperationVariables>(
    options: Cache.DiffOptions<TData, TVariables> & IncrementalDiff,
  ): Cache.InternalDiffResultWithDataState<TData>;
  override diff<TData = unknown, TVariables extends OperationVariables = OperationVariables>(
    options: Cache.DiffOptions<TData, TVariables>,
  ): Cache.DiffResult<TData>;
  override diff<TData = unknown, TVariables extends OperationVariables = OperationVariables>(
    options: Cache.DiffOptions<TData, TVariables>,
  ): Cache.DiffResult<TData> | Cache.InternalDiffResultWithDataState<TData> {
    const generation = observationGeneration(this);
    const replay = this.#replayOptions(options);
    const diff = super.diff<TData, TVariables>(replay);

    if (replay === options || diff.complete || !diff.missing) {
      recordObservationDiff(this, diff, generation);
      return diff;
    }

    const { message, path, variables } = diff.missing;
    const result = {
      ...diff,
      missing: new MissingFieldError(message, path, options.query, variables),
    };

    recordObservationDiff(this, result, generation);
    return result;
  }

  override reset(options?: Cache.ResetOptions): Promise<void> {
    invalidateObservationReads(this);
    return replaceCacheLayers(this, () => super.reset(options));
  }

  override restore(data: Parameters<InMemoryCache["restore"]>[0]): this {
    invalidateObservationReads(this);
    return replaceCacheLayers(this, () => super.restore(data));
  }

  override transformForLink(document: DocumentNode): DocumentNode {
    const linked = super.transformForLink(document);
    const subject = dispatching.get(this);

    // Apollo prepares the mutation before resolving variables. Repeating
    // this step can run an uncached application transform a second time.
    if (subject && !subject.variables)
      subject.document = subject.document === undefined ? linked : null;

    return linked;
  }

  override write<TData = unknown, TVariables extends OperationVariables = OperationVariables>(
    options: Cache.WriteOptions<TData, TVariables> & Parameters<InMemoryCache["write"]>[0],
  ) {
    invalidateObservationReads(this);
    const population = layerPopulations.get(this);
    const batch = population?.batch;

    if (
      batch &&
      population?.updateDepth === 1 &&
      !population.removing &&
      options.dataId === "ROOT_QUERY"
    ) {
      const result = super.write(options);
      const refresh = matchRefresh(this, options);

      if (refresh) batch.refresh = refresh;

      return result;
    }

    if (
      !batch?.root ||
      population?.updateDepth !== 1 ||
      population.removing ||
      options.dataId !== "ROOT_MUTATION"
    )
      return super.write(options);

    // Record only the outer write. The driver must still match it to the
    // real caller before application code receives the update callback.
    if (batch.writing || batch.write) batch.ambiguous = true;

    const { query, variables, result } = options;

    const target = variables && confirmationVariables.get(variables);

    if (!target || target.cache !== this || target.closed || target.document !== query)
      return super.write(options);

    if (this.config.scalars || this.config.inputObjects) batch.ambiguous = true;

    if (!batch.ambiguous) {
      batch.writing = true;

      try {
        const shape = responseShape(result);

        if (target.directQuery)
          batch.directFields = captureDirectFields(
            this,
            target.directQuery,
            target.input as OperationVariables,
          );

        if (population.batch !== batch || target.closed || population.updateDepth !== 1)
          batch.ambiguous = true;
        else if (!batch.ambiguous) batch.write = { query, variables, result: shape };
      } catch {
        // A non-JSON Link result must still reach the original cache write.
        batch.ambiguous = true;
      } finally {
        delete batch.writing;
      }
    }

    try {
      const reference = super.write(options);

      if (reference?.__ref !== "ROOT_MUTATION") batch.ambiguous = true;

      return reference;
    } catch (cause) {
      batch.ambiguous = true;

      throw cause;
    }
  }

  override modify<Entity extends Record<string, any> = Record<string, any>>(
    options: Cache.ModifyOptions<Entity>,
  ): boolean {
    invalidateObservationReads(this);
    const population = layerPopulations.get(this);

    if (!population || population.updateDepth || population.modifying) return super.modify(options);
    population.modifying = true;

    try {
      return super.modify(options);
    } finally {
      delete population.modifying;
    }
  }

  override evict(options: Cache.EvictOptions): boolean {
    invalidateObservationReads(this);
    return super.evict(options);
  }

  override recordOptimisticTransaction(
    update: Parameters<InMemoryCache["recordOptimisticTransaction"]>[0],
    id: string,
  ): void {
    const population = layerPopulations.get(this);
    const receipt = population?.next;

    if (!population || !receipt) {
      super.recordOptimisticTransaction(update, id);
      return;
    }

    delete population.next;
    population.recording = { update, id, receipt };

    try {
      super.recordOptimisticTransaction(update, id);

      if (population.recording) throw new TypeError("Apollo did not record the expected layer");
    } catch (cause) {
      receipt.failed(cause);
      throw cause;
    } finally {
      delete population.recording;
    }
  }

  override batch<T>(options: Cache.BatchOptions<InMemoryCache, T>): T {
    invalidateObservationReads(this);
    // Apollo can confirm a write and remove its layer in one batch.
    const { update, optimistic, removeOptimistic, onWatchUpdated } = options;
    const population = layerPopulations.get(this);
    const selected = population?.recording;

    if (selected && (selected.id !== optimistic || selected.update !== update || !selected.id))
      throw new TypeError("The recorded Apollo transaction changed");

    if (!population) return super.batch(options);

    if (population.replayFailed)
      throw new TypeError("Reset or restore the cache after an incomplete replay");

    const writer = pendingWriterUpdates.get(update);

    if (
      writer &&
      (writer.cache !== this || writer.id !== optimistic || writer.recorded || selected)
    )
      throw new TypeError("The writer's cache transaction changed");

    if (population.updateDepth) {
      // Apollo restores the enclosing layer stack after a nested transaction.
      if (selected || writer) {
        delete population.recording;
        selected?.receipt.confirmAbsent();

        throw new TypeError("A registered prediction requires a persistent cache layer");
      }

      return super.batch(options);
    }

    const parent = population.batch;
    const batch: ConfirmationBatch = { ready: false, root: optimistic === false, removeOptimistic };
    let slot: ReplaySlot | undefined;
    let removal: CachePrediction | undefined;
    let placed = false;

    if (typeof optimistic === "string") {
      delete population.recording;
      const prior = population.layers.get(optimistic);
      const receipt = selected?.receipt;

      if (
        population.pendingNames.has(optimistic) ||
        (prior && (receipt || prior.receipt || writer || prior.writer))
      ) {
        receipt?.confirmAbsent();

        throw new TypeError("The Apollo layer must have a unique identity");
      }

      if (writer) writer.recorded = true;

      // Apollo can remove the same name again after onQueryUpdated rejects.
      // Its own generated name remains reserved through that last cleanup.
      if (receipt) {
        population.pendingNames.add(optimistic);
        receipt.reserveName(() => population.pendingNames.delete(optimistic));
      }

      slot = {
        key: "hesperia:layer:" + ++population.nextKey,
        prediction: { id: optimistic, receipt, writer, update },
      };
    }

    batch.beforeBroadcast = () => {
      const direct = batch.direct;
      const id = direct?.id ?? batch.removeOptimistic;

      if (id === undefined) {
        if (batch.replay) this.#replayWithoutRemoval(population);

        return;
      }

      const entry = population.layers.get(id);

      if (!entry || (direct && entry.writer !== direct)) {
        // An application may have retired the original direct layer and reused
        // its public name. The confirmation still belongs to the old writer.
        if (direct) {
          this.#replayWithoutRemoval(population);

          direct.confirmed = true;
          direct.confirmPrediction?.();
          batch.finished = direct.release;
        }

        return;
      }

      if (direct && !batch.ambiguous && batch.confirmation && batch.directFields) {
        // Keep the writer in its original slot until its own outcome. An
        // authenticated response can cover zero fields of this Query.
        direct.covered = batch.directFields(batch.confirmation.fields);

        try {
          this.#replayWithoutRemoval(population);
        } catch (cause) {
          delete direct.covered;
          throw cause;
        }

        direct.confirmPrediction?.(direct.covered);

        return;
      }

      removal = entry;
      const rebase = optimistic === false && (!!direct || !!entry.receipt);

      for (const target of findRemoval(population, id).reverse())
        removeSlot(population, target, rebase, (key) => super.removeOptimistic(key));

      if (direct) {
        direct.confirmed = true;
        direct.confirmPrediction?.();
      }

      batch.finished = () => {
        entry.receipt?.confirmAbsent();
        direct?.release?.();
      };
    };

    population.batch = batch;

    try {
      const result = super.batch({
        optimistic: slot?.key ?? optimistic,
        onWatchUpdated,
        update: (cache) => {
          batch.started = true;

          if (slot) {
            const replay = slot.prediction.update;
            const value = applyPrediction(population, () => replay(cache)) as T;

            if (!placed) {
              placed = true;
              population.slots.push(slot);
              population.layers.set(slot.prediction.id, slot.prediction);
              batch.ready = true;
            }

            return value;
          }

          const value = applyPrediction(population, () => update(cache));

          batch.ready = true;

          return value;
        },
      });

      return result;
    } catch (cause) {
      removal?.receipt?.failed(cause);

      throw cause;
    } finally {
      if (parent) population.batch = parent;
      else delete population.batch;

      const finish = batch.finished;

      delete batch.finished;
      finish?.();
    }
  }

  #replayWithoutRemoval(population: LayerPopulation): void {
    if (!hasNativePrediction(population)) return;

    // A confirmation without a layer must retain every pending edit. Add one
    // empty slot and remove the oldest in a single Apollo transaction. Only
    // the replay of the new slot runs its assigned callback.
    const slot: ReplaySlot = {
      key: "hesperia:layer:" + ++population.nextKey,
      prediction: { id: "", update: () => undefined },
    };

    population.slots.push(slot);

    try {
      removeSlot(population, slot, true, (key) => {
        let initial = true;

        try {
          super.batch({
            optimistic: slot.key,
            removeOptimistic: key,
            update(cache) {
              if (initial) {
                initial = false;

                return;
              }

              const replay = slot.prediction.update;

              applyPrediction(population, () => replay(cache));
            },
          });
        } catch (cause) {
          // Failed rebuilds can leave the empty top layer on the original stack.
          try {
            super.removeOptimistic(slot.key);
          } catch (cleanup) {
            population.replayFailed = true;

            throw new AggregateError([cause, cleanup], "Cache replay and rollback failed");
          }

          throw cause;
        }
      });
    } catch (cause) {
      population.slots.pop();

      throw cause;
    }
  }

  protected override broadcastWatches(options?: BroadcastOptions): void {
    const population = layerPopulations.get(this);

    // The batch may remove its final layer immediately before preparation.
    return withObservationReads(
      this,
      () => !!population?.slots.length,
      () => this.#broadcastWatches(options),
    );
  }

  #broadcastWatches(options?: BroadcastOptions): void {
    const population = layerPopulations.get(this);

    if (!population) return super.broadcastWatches(options);

    if (population.removing) {
      if (!population.updateDepth) population.removing.observed = true;

      return;
    }

    // A public modify during a preflight read cannot reenter the same
    // memoized Apollo selection. Finish the read, then sample the newer
    // revision before entering Apollo's application callback traversal.
    if (population.checkingPolicy && !options) {
      population.policyEdited = true;
      return;
    }

    const batch = population.batch;

    // A Store subscriber can edit a normalized entity before the network
    // write reaches Apollo's first watch. Read that edit before notifying.
    if (population.publishing && !population.updateDepth)
      prepareRefresh(this, population.publishing, true);

    if (batch?.ready && !population.updateDepth) {
      batch.ready = false;
      const before = batch.beforeBroadcast;

      delete batch.beforeBroadcast;
      const publish = () => {
        before?.();
        const confirmed =
          batch.ambiguous || !batch.confirmation?.fields.size ? undefined : batch.confirmation;

        delete batch.write;
        delete batch.directFields;
        delete batch.confirmation;

        if (batch.refresh && !confirmed && !batch.ambiguous && !population.publishing) {
          const refresh = batch.refresh;

          delete batch.refresh;

          population.publishing = refresh;
          batchSignals(() => beginObservationBroadcast(this, false, refresh));
        } else {
          beginObservationBroadcast(
            this,
            !confirmed && !population.publishing && !hasNativePrediction(population),
          );
        }

        return broadcastConfirmation(this, confirmed, () => {
          if (confirmed) {
            prepareConfirmedBase(this, confirmed);
            prepareCacheDisplays(this, confirmed);
          }

          const predicted = hasNativePrediction(population);

          preparePeerPredictions(this, predicted);
          return confirmed || population.publishing || predicted
            ? super.broadcastWatches(options)
            : this.#broadcastEdits(options);
        });
      };

      // A dependent Store can synchronously correct this refresh as the
      // enclosing signal batch leaves. Retain its execution through delivery.
      const enclosing = population.publishing;

      try {
        return batch.direct?.confirmPrediction ||
          batch.confirmation ||
          population.slots.length ||
          batch.removeOptimistic !== undefined ||
          hasPreparedObservations(this)
          ? batchSignals(publish)
          : publish();
      } finally {
        if (enclosing) population.publishing = enclosing;
        else delete population.publishing;
      }
    }

    // Apollo's onWatchUpdated batch prepass runs before the update starts.
    if (!population.updateDepth && (!batch || batch.started)) {
      if (hasPreparedObservations(this))
        batchSignals(() => beginObservationBroadcast(this, !hasNativePrediction(population)));
      else beginObservationBroadcast(this);
    }

    broadcastConfirmation(this, undefined, () => {
      if (population.updateDepth || (batch && !batch.started))
        return super.broadcastWatches(options);

      // An unrelated Apollo layer separates diffs but owns no peer prediction.
      if (hasNativePrediction(population)) {
        batchSignals(() => preparePeerPredictions(this, true));

        return super.broadcastWatches(options);
      }

      preparePeerPredictions(this, false);

      return this.#broadcastEdits(options);
    });
  }

  #broadcastEdits(options?: BroadcastOptions): void {
    const application = options?.onWatchUpdated;
    const generation = observationGeneration(this);
    const population = layerPopulations.get(this);

    if (population?.modifying) {
      delete population.modifying;
      population.checkingPolicy = true;

      try {
        batchSignals(() => {
          do {
            delete population.policyEdited;
            preparePolicyEdits(this);
          } while (population.policyEdited);
        });
      } finally {
        delete population.checkingPolicy;
        delete population.policyEdited;
      }

      if (generation !== observationGeneration(this)) return;
    }

    if (!hasBaseReaders(this)) return super.broadcastWatches(options);

    // Install current samples for synchronous hook reads, but let Apollo finish
    // recording its own Watch history before a Store subscriber can edit again.
    batchSignals(() =>
      withObservedEdits(this, () =>
        super.broadcastWatches({
          ...options,
          onWatchUpdated: (watch, diff, previous) => {
            if (generation === observationGeneration(this))
              prepareObservedEdit(this, watch, diff, !!application, previous);

            return application?.call(this, watch, diff, previous);
          },
        }),
      ),
    );
  }

  override removeOptimistic(id: string): void {
    invalidateObservationReads(this);
    const population = layerPopulations.get(this);

    if (!population) return super.removeOptimistic(id);

    if (population.replayFailed)
      throw new TypeError("Reset or restore the cache after an incomplete replay");

    const slots = findRemoval(population, id);

    if (population.updateDepth) {
      for (const slot of slots) super.removeOptimistic(slot.key);

      return;
    }

    if (!slots.length) return;

    const receipt = population.layers.get(id)?.receipt;
    let removed = false;

    try {
      for (const slot of slots.reverse())
        removeSlot(population, slot, false, (key) => super.removeOptimistic(key));

      removed = true;

      withObservationReads(
        this,
        () => !!population.slots.length,
        () => {
          batchSignals(() => {
            beginObservationBroadcast(this);
            preparePeerPredictions(this, hasNativePrediction(population));
          });

          super.broadcastWatches();
        },
      );
    } catch (cause) {
      receipt?.failed(cause);

      throw cause;
    } finally {
      if (removed) receipt?.confirmAbsent();
    }
  }
}

function trackedResponse(cache: InMemoryCache, receipt: LayerReceipt, original: unknown) {
  const population = layerPopulations.get(cache);

  if (!population) throw new TypeError("Apollo optimism requires GraphQLNativeOptimismCache");

  let first = true;

  return (variables: unknown, helpers: { IGNORE: IgnoreModifier }) => {
    // Nested mutations complete their own response/record step before this
    // callback returns. Apollo can pass the callback on to the Link as well.
    const enroll = first;

    first = false;
    let value: unknown;

    try {
      value =
        typeof original === "function"
          ? Reflect.apply(original, undefined, [variables, helpers])
          : (original ?? helpers.IGNORE);
    } catch (cause) {
      if (enroll) receipt.confirmAbsent();
      throw cause;
    }

    if (enroll) {
      if (value === helpers.IGNORE) {
        receipt.skipped = true;
        receipt.confirmAbsent();
      } else {
        if (population.next) {
          const failure = new TypeError("The prior Apollo layer has not been recorded");

          receipt.failed(failure);
          throw failure;
        }

        population.next = receipt;
      }
    }

    return value;
  };
}

interface CapturedApolloDriverRecord {
  readonly source: object;
  readonly cache: InMemoryCache;
  readonly client: ApolloClient;
  readonly mutate: ApolloClient["mutate"];
  readonly options: Readonly<Record<string, unknown>>;
  readonly mode: "apollo" | "direct-cache";
}

const adapterMutations = new WeakMap<object, unknown>();
const adapterQueries = new WeakMap<object, GraphQLAdapterQueryRecord>();
const driverRecords = new WeakMap<object, CapturedApolloDriverRecord>();
const enrollments = new WeakMap<object, GraphQLNativeOptimismEnrollmentRecord>();
const issuedGraphs = new WeakMap<object, GraphQLNativeOptimismGraphRecord<any>>();

/** @internal Retain the actual first-party Apollo mutation declaration and its fixed factory inputs. */
export function registerGraphQLAdapterMutation<Input extends OperationVariables, Data>(
  definition: MutationDefinition<Input, GraphQLResult<Data>>,
  cache: object,
  metadata: Omit<GraphQLAdapterMutationRecord<Input, Data>, "cache">,
): void {
  if (adapterMutations.has(definition))
    throw new TypeError("GraphQL mutation is already registered");

  adapterMutations.set(definition, Object.freeze({ ...metadata, cache }));
}

function graphQLAdapterMutation<Input extends OperationVariables, Data>(
  definition: MutationDefinition<Input, GraphQLResult<Data>>,
): GraphQLAdapterMutationRecord<Input, Data> | undefined {
  return adapterMutations.get(definition) as GraphQLAdapterMutationRecord<Input, Data> | undefined;
}

function usesGraphQLAdapterMutation(definition: object, cache: object): boolean {
  return (
    graphQLAdapterMutation(
      definition as MutationDefinition<OperationVariables, GraphQLResult<unknown>>,
    )?.cache === cache
  );
}

/** @internal Capture exact factory provenance for one first-party observed query. */
export function registerGraphQLAdapterQuery(
  definition: object,
  metadata: {
    readonly cache: InMemoryCache;
    readonly provider: ApolloClient;
    readonly document: object;
    readonly context: DefaultContext;
    readonly representation: object;
  },
): void {
  if (adapterQueries.has(definition)) throw new TypeError("GraphQL query is already registered");
  const registration = nativeQueryRegistration(definition);
  const observation = registration?.observation;

  if (
    registration === undefined ||
    observation === undefined ||
    observation.provider !== metadata.provider ||
    observation.representation !== metadata.representation ||
    !(metadata.provider instanceof ApolloClient) ||
    metadata.cache === null ||
    typeof metadata.cache !== "object"
  )
    throw new TypeError("GraphQL query provenance must come from its actual first-party factory");

  const representation = metadata.representation as {
    readonly document?: unknown;
    readonly context?: unknown;
  };

  if (representation.document !== metadata.document || representation.context !== metadata.context)
    throw new TypeError("GraphQL query provenance must retain its exact document and context");

  const record = Object.freeze({
    definition,
    ...metadata,
    registration,
    observation,
  });

  adapterQueries.set(definition, record);
}

function graphQLAdapterQueryForDefinition(
  definition: object,
): GraphQLAdapterQueryRecord | undefined {
  const record = adapterQueries.get(definition);
  const registration = nativeQueryRegistration(definition);

  if (
    record === undefined ||
    record.definition !== definition ||
    record.registration !== registration ||
    registration?.observation !== record.observation ||
    registration.observation.provider !== record.provider ||
    registration.observation.representation !== record.representation
  )
    return undefined;

  return record;
}

function graphQLAdapterQuery(
  definition: object,
  cache: InMemoryCache,
): GraphQLAdapterQueryRecord | undefined {
  const record = graphQLAdapterQueryForDefinition(definition);

  return record?.cache === cache ? record : undefined;
}

function tryRetireTransferOperation<Input, Result>(
  operation: CarrierOperation<Input, Result>,
): void {
  if (
    operation.state !== "settled" ||
    !operation.nativeIssuanceComplete ||
    operation.nativeHandlesSettled !== operation.nativeHandlesIssued ||
    (operation.actualStarted && !operation.actualSettled) ||
    !operation.layerRetirementSettled ||
    operation.protocolFailure ||
    operation.retirementBlocked
  )
    return;

  const retire = operation.retireTransfer;

  operation.retireTransfer = undefined;

  try {
    operation.releaseProjection?.();
    retire?.();
    if (!operation.retirementFailure) operation.retirement?.resolve();
  } catch (cause) {
    retirementFailed(operation, cause);
  }
}

function retirementFailed<Input, Result>(
  operation: CarrierOperation<Input, Result>,
  cause: unknown,
): void {
  operation.retirementBlocked = true;
  reportRetirementFailure(operation, cause);
}

function reportRetirementFailure<Input, Result>(
  operation: CarrierOperation<Input, Result>,
  cause: unknown,
): void {
  if (operation.retirementFailure) return;

  operation.retirementFailure = Object.freeze({ cause });
  operation.retirement?.reject(cause);
}

declare const carrierBrand: unique symbol;
declare const enrollmentBrand: unique symbol;
declare const graphBrand: unique symbol;
declare const driverBrand: unique symbol;

/** Opaque public graph issued by the GraphQL native-optimism constructor. */
export interface GraphQLNativeOptimismGraph<C extends Contract> extends Graph<C> {
  readonly [graphBrand]: C;
}

/** Opaque input issued only by a registered GraphQL native-optimism writer. */
export interface GraphQLNativeOptimismCarrier {
  readonly [carrierBrand]: true;
}

/** One actual enrolled GraphQL query shared by its declared writer routes. */
export interface GraphQLNativeOptimismEnrollment<Query extends object> {
  readonly [enrollmentBrand]: Query;
}

/** Query input carried by the exact native query declaration. */
type QueryInput<Query> =
  Query extends QueryDefinition<infer Input, infer _Value, infer _Key, infer _Progress>
    ? Input
    : never;

/** Query value carried by the exact native query declaration. */
type QueryValue<Query> =
  Query extends QueryDefinition<infer _Input, infer Value, infer _Key, infer _Progress>
    ? Value
    : never;

/** One source effect whose predicted response uses the Query output schema. */
export interface GraphQLNativeOptimismEffect<
  Input,
  Query extends QueryDefinition<any, any, any, any> & NativeQueryProfile<never, unknown, unknown>,
> {
  /** The same native query used by the source mutation's original effect. */
  readonly query: Query;

  /** The exact selector from the source mutation's original effect. */
  readonly select: (input: Input) => QueryInput<Query>;

  /** The exact raw producer from the source mutation's original effect, if any. */
  readonly rawOptimistic?: (
    current: NoInfer<QueryValue<Query>> | undefined,
    input: Input,
  ) => NoInfer<QueryValue<Query>>;
}

/** One actual driver fixed when the writer declaration is created. */
export interface GraphQLNativeOptimismDriver<Input, Result> {
  /** Opaque evidence that a supported first-party driver factory issued this value. */
  readonly [driverBrand]: { readonly input: Input; readonly result: Result };

  /** The actual Apollo or adapter operation. Its original promise owns completion. */
  readonly run: (input: Input, context: CallContext) => Promise<Result>;

  /** Optional public-cache optimistic transaction for the direct-cache driver. */
  readonly optimistic?: (cache: ApolloCache, input: Input) => void;
}

export type GraphQLNativeOptimismApolloResult<Data> = ApolloClient.MutateResult<
  MaybeMasked<Data>,
  ErrorPolicy
>;

export type GraphQLNativeOptimismApolloOptions<Data, Input extends OperationVariables> = Omit<
  ApolloClient.MutateOptions<Data, Input>,
  "mutation" | "variables" | "errorPolicy" | "fetchPolicy"
>;

export interface GraphQLNativeOptimismApolloDriverOptions<Data, Input extends OperationVariables> {
  readonly source: MutationDefinition<Input, GraphQLResult<Data>>;
  readonly cache: InMemoryCache;
  readonly client: ApolloClient;
  readonly options?: GraphQLNativeOptimismApolloOptions<Data, Input>;
}

export interface GraphQLNativeOptimismDirectCacheDriverOptions<
  Data,
  Input extends OperationVariables,
> {
  readonly source: MutationDefinition<Input, GraphQLResult<Data>>;
  readonly cache: InMemoryCache;
  readonly client: ApolloClient;
  readonly options?: Omit<GraphQLNativeOptimismApolloOptions<Data, Input>, "optimisticResponse">;
  readonly optimistic: (cache: ApolloCache, input: Input) => void;
}

/** Per-operation cancellation captured before the mutation starts. */
export interface GraphQLNativeOptimismCallOptions {
  readonly abortSignal?: AbortSignal;
}

/** The carrier and the actual work started by one prepared operation. */
export interface GraphQLNativeOptimismExecution<Result> {
  /** Shared carrier barrier, fulfilled only by the actual driver's promise. */
  readonly result: Promise<Result>;

  /** Result returned to the genuine raw Graph API mutation member. */
  readonly raw: Promise<Result>;

  /** The original actual driver's promise, when dispatch occurred. */
  readonly actual: Promise<Result> | undefined;

  /** A protocol failure that leaves already-started work unacknowledged. */
  readonly protocolFailure: { readonly cause: unknown } | undefined;

  /** Operation cleanup, separate from the actual result. */
  readonly retirement: Promise<void> | undefined;

  /** Cleanup or confirmation protocol failure. */
  readonly retirementFailure: { readonly cause: unknown } | undefined;
}

/** A prepared operation can start its registered carrier once. */
interface GraphQLNativeOptimismOperationView<Result> {
  readonly result: Promise<Result>;
  readonly raw: Promise<Result> | undefined;
  readonly actual: Promise<Result> | undefined;
  readonly protocolFailure: { readonly cause: unknown } | undefined;
  readonly retirement: Promise<void> | undefined;
  readonly retirementFailure: { readonly cause: unknown } | undefined;
}

export interface PreparedGraphQLNativeOptimism<Result> {
  /**
   * Read-only view of the exact result barrier and any carrier, driver, and
   * cleanup promises already issued. Reading it starts no work.
   */
  readonly operation: GraphQLNativeOptimismOperationView<Result>;
  /**
   * Protect the affected Query before dispatching the carrier. A synchronous
   * failure preserves every handle already issued.
   */
  start(): GraphQLNativeOptimismExecution<Result>;
}

export interface RegisteredGraphQLNativeOptimism<Input, Result> {
  /** Validate one borrowed input and prepare a carrier before any native owner starts. */
  prepare(
    input: Input,
    options?: GraphQLNativeOptimismCallOptions,
  ): PreparedGraphQLNativeOptimism<Result> | Promise<PreparedGraphQLNativeOptimism<Result>>;
}

type MutationOperationKey<C extends Contract> = {
  [Key in keyof C["operations"]]: C["operations"][Key] extends MutationDefinition<
    infer _Input,
    infer _Result
  >
    ? Key
    : never;
}[keyof C["operations"]] &
  string;

type QueryOperationKey<C extends Contract> = {
  [Key in keyof C["operations"]]: C["operations"][Key] extends QueryDefinition<
    infer _Input,
    infer _Value,
    infer _Key,
    infer _Progress
  >
    ? Key
    : never;
}[keyof C["operations"]] &
  string;

export interface GraphQLNativeOptimismOperationKeys<C extends Contract> {
  /** Contract property for the original first-party adapter mutation. */
  readonly source: MutationOperationKey<C>;

  /** Contract property for the carrier mutation returned by this writer. */
  readonly carrier: MutationOperationKey<C>;

  /** Contract property for the exact enrolled native query. */
  readonly query: QueryOperationKey<C>;
}

interface GraphQLNativeOptimismEnrollmentRecord {
  readonly owner: Owner;
  readonly graph: Graph;
  readonly query: object;
  readonly cache: InMemoryCache;
  readonly queryKey: string;
  readonly provider: ApolloClient;
  readonly queryRegistration: GraphQLAdapterQueryRecord;
  readonly rawQueryMember: Parameters<typeof enrollNativeOptimisticQueryScope>[7];
  readonly scope: NativeOptimisticQueryEnrollment;
}

interface GraphQLNativeOptimismGraphRecord<C extends Contract> {
  readonly contract: object;
  readonly options: object;
  readonly api: Graph<C>["api"];
  readonly operations: ReadonlyMap<
    string,
    { readonly definition: object; readonly member: unknown }
  >;
}

function issuedGraph<C extends Contract>(
  graph: GraphQLNativeOptimismGraph<C>,
  contract: C,
): GraphQLNativeOptimismGraphRecord<C> {
  const record = issuedGraphs.get(graph);

  if (record === undefined || record.contract !== contract || record.api !== graph.api)
    throw new TypeError(
      "Native optimism requires a graph created by its original GraphQL contract",
    );

  return record as GraphQLNativeOptimismGraphRecord<C>;
}

function graphApiMember<C extends Contract, Key extends keyof C["operations"] & string>(
  api: Graph<C>["api"],
  key: Key,
): Graph<C>["api"][Key] | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(api, key) as
    | TypedPropertyDescriptor<Graph<C>["api"][Key]>
    | undefined;

  if (descriptor === undefined) return undefined;

  if (!Object.hasOwn(descriptor, "value"))
    throw new TypeError("Native optimism fields must be own data properties");

  return descriptor.value;
}

function issuedGraphMember<C extends Contract, Key extends keyof C["operations"] & string>(
  record: GraphQLNativeOptimismGraphRecord<C>,
  key: Key,
  definition: object,
): Graph<C>["api"][Key] {
  const captured = record.operations.get(key);
  const current = graphApiMember(record.api, key);

  if (
    captured === undefined ||
    captured.definition !== definition ||
    captured.member !== current ||
    typeof current !== "function"
  )
    throw new TypeError("Native optimism graph member does not match its original contract");

  return current;
}

function issuedGraphQueryMember(
  member: unknown,
  definition: object,
  registration: GraphQLAdapterQueryRecord,
): GraphQLNativeOptimismEnrollmentRecord["rawQueryMember"] {
  if (registration.definition !== definition || typeof member !== "function")
    throw new TypeError("A matching active query has no actual graph member");

  // The caller has verified this exact Graph.api member for the registered query definition.
  return member as GraphQLNativeOptimismEnrollmentRecord["rawQueryMember"];
}

/**
 * Enroll the raw Store already acquired by this checked Query.
 * The view supplies the validated input and existing cache observation.
 */
export async function enrollGraphQLNativeOptimismQuery<
  C extends Contract,
  Key extends QueryOperationKey<C>,
  BoundValue,
  BoundKey,
>(
  graph: GraphQLNativeOptimismGraph<C>,
  owner: Owner,
  contract: C,
  queryKey: Key,
  cache: InMemoryCache,
  source: QueryStore<BoundValue, BoundKey>,
): Promise<GraphQLNativeOptimismEnrollment<C["operations"][Key]>> {
  const graphRecord = issuedGraph(graph, contract);
  const operationsValue = ownDataValue(contract, "operations");

  if (operationsValue === null || typeof operationsValue !== "object")
    throw new TypeError("Native optimism enrollment requires the original contract");

  const queryValue = ownDataValue(operationsValue, queryKey);

  if (
    queryValue === null ||
    typeof queryValue !== "object" ||
    queryValue !== (operationsValue as Record<string, unknown>)[queryKey] ||
    Reflect.get(queryValue, "kind") !== "query"
  )
    throw new TypeError("Native optimism enrollment key must name the exact query definition");

  const query = queryValue as C["operations"][Key] & object;
  const queryRegistration = graphQLAdapterQuery(query, cache);

  if (queryRegistration === undefined)
    throw new TypeError("Native optimism enrollment requires the exact first-party GraphQL query");

  const member = issuedGraphMember(graphRecord, queryKey, query);
  const queryMember = issuedGraphQueryMember(member, query, queryRegistration);

  const scope = await enrollNativeOptimisticQueryScope(
    owner,
    graph,
    query as QueryDefinition<unknown, unknown, string, any>,
    source,
    cache,
    queryRegistration.provider,
    queryKey,
    queryMember,
  );
  const token = Object.freeze({});

  enrollments.set(
    token,
    Object.freeze({
      owner,
      graph,
      query,
      cache,
      queryKey,
      provider: queryRegistration.provider,
      queryRegistration,
      rawQueryMember: queryMember,
      scope,
    }),
  );

  return token as GraphQLNativeOptimismEnrollment<C["operations"][Key]>;
}

/** A dormant carrier declaration and its one graph-bound writer registration. */
export interface GraphQLNativeOptimismWriter<
  Input,
  Result,
  Query extends QueryDefinition<any, any, any, any> & NativeQueryProfile<never, unknown, unknown>,
> {
  /** Original carrier-input mutation to include in the graph contract. */
  readonly definition: MutationDefinition<GraphQLNativeOptimismCarrier, Result>;

  /**
   * Bind this declaration to its exact graph, source contract entry and shared
   * query enrollment. Registration performs no query or mutation acquisition.
   */
  register<C extends Contract>(
    graph: GraphQLNativeOptimismGraph<C>,
    owner: Owner,
    contract: C,
    keys: GraphQLNativeOptimismOperationKeys<C>,
    enrollment: GraphQLNativeOptimismEnrollment<Query>,
  ): RegisteredGraphQLNativeOptimism<Input, Result>;
}

interface GraphQLNativeOptimismWriterImplementation<
  Input,
  RawInput,
  Result,
  Query extends QueryDefinition<any, any, any, any> & NativeQueryProfile<never, unknown, unknown>,
> {
  readonly definition: MutationDefinition<GraphQLNativeOptimismCarrier, Result>;

  register<C extends Contract>(
    graph: GraphQLNativeOptimismGraph<C>,
    owner: Owner,
    contract: C,
    keys: GraphQLNativeOptimismOperationKeys<C>,
    enrollment: GraphQLNativeOptimismEnrollment<Query>,
  ):
    | RegisteredGraphQLNativeOptimism<Input, Result>
    | RegisteredGraphQLNativeOptimism<RawInput, Result>;
}

interface CarrierOperation<Input, Result> {
  readonly input: Input;
  readonly queryInput: unknown;
  readonly abortSignal: AbortSignal | undefined;
  readonly promise: Promise<Result>;
  readonly resolve: (value: Result | PromiseLike<Result>) => void;
  readonly reject: (reason?: unknown) => void;
  state: "prepared" | "starting" | "dispatching" | "dispatched" | "unacknowledged" | "settled";
  actualStarted: boolean;
  targetRefusal: TypeError | undefined;
  protocolFailure: { readonly cause: unknown } | undefined;
  actual?: Promise<Result>;
  retirement: ReturnType<typeof createDeferred<void>> | undefined;
  retirementFailure: { readonly cause: unknown } | undefined;
  optimisticLayer?: WriterLayer;
  confirmPrediction?: (coverage?: DirectCoverage) => void;
  raw?: Promise<Result>;
  releaseProjection?: () => void;
  retireTransfer?: () => void;
  actualSettled: boolean;
  nativeIssuanceComplete: boolean;
  nativeHandlesIssued: number;
  nativeHandlesSettled: number;
  layerRetirementSettled: boolean;
  retirementBlocked: boolean;
}

function ownDataField(
  object: object,
  key: PropertyKey,
): { readonly present: boolean; readonly value: unknown } {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);

  if (descriptor === undefined) return { present: false, value: undefined };

  if (!Object.hasOwn(descriptor, "value"))
    throw new TypeError("Native optimism fields must be own data properties");

  return { present: true, value: descriptor.value };
}

function ownOptionDataField(
  object: object,
  key: "driver" | "inputSchema",
): { readonly present: boolean; readonly value: unknown } {
  const field = ownDataField(object, key);

  if (!field.present && key in object)
    throw new TypeError("Native optimism fields must be own data properties");

  return field;
}

function ownDataValue(object: object, key: PropertyKey): unknown {
  return ownDataField(object, key).value;
}

function requireObject(value: unknown, message: string): object {
  if (value === null || typeof value !== "object") throw new TypeError(message);

  return value;
}

function isPromiseLikeResult(value: unknown): value is PromiseLike<unknown> {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return false;

  return typeof (value as PromiseLike<unknown>).then === "function";
}

/** Create and privately associate one ordinary public graph with its exact contract members. */
export function createGraphQLNativeOptimismGraph<C extends Contract>(
  options: GraphOptions<C>,
): GraphQLNativeOptimismGraph<C> {
  requireObject(options, "Native optimism graph options must be an object");
  const contractValue = ownDataValue(options, "contract");

  if (contractValue === null || typeof contractValue !== "object")
    throw new TypeError("Native optimism graph options require the original contract");

  const operationsValue = ownDataValue(contractValue, "operations");

  if (operationsValue === null || typeof operationsValue !== "object")
    throw new TypeError("Native optimism graph contract has no operations");

  const definitions = new Map<string, object>();

  for (const key of Object.keys(operationsValue)) {
    const definition = ownDataValue(operationsValue, key);

    if (definition === null || typeof definition !== "object")
      throw new TypeError("Native optimism graph operation definitions must be objects");

    definitions.set(key, definition);
  }

  const graph = createGraph(options);

  try {
    const api = graph.api;
    const operations = new Map<string, { readonly definition: object; readonly member: unknown }>();

    for (const [key, definition] of definitions)
      operations.set(key, Object.freeze({ definition, member: ownDataValue(api, key) }));

    const validateGraph = (): void => {
      if (
        ownDataValue(options, "contract") !== contractValue ||
        ownDataValue(contractValue, "operations") !== operationsValue
      )
        throw new TypeError("Native optimism graph contract changed during construction");

      for (const [key, definition] of definitions) {
        const captured = operations.get(key);

        if (
          ownDataValue(operationsValue, key) !== definition ||
          captured === undefined ||
          captured.definition !== definition ||
          ownDataValue(api, key) !== captured.member
        )
          throw new TypeError("Native optimism graph definition changed during construction");
      }
    };

    validateGraph();

    const graphRecord = Object.freeze({ contract: contractValue, options, api, operations });

    issuedGraphs.set(graph, graphRecord);

    return graph as GraphQLNativeOptimismGraph<C>;
  } catch (cause) {
    try {
      graph.dispose();
    } catch (cleanup) {
      throw new AggregateError(
        [cause, cleanup],
        "Native optimism graph association cleanup failed",
      );
    }

    throw cause;
  }
}

function createDeferred<Result>(): {
  readonly promise: Promise<Result>;
  readonly resolve: (value: Result | PromiseLike<Result>) => void;
  readonly reject: (reason?: unknown) => void;
} {
  let resolve!: (value: Result | PromiseLike<Result>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<Result>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  void promise.catch(() => undefined);

  return { promise, resolve, reject };
}

function captureOptions(
  value: object | undefined,
  message: string,
): Readonly<Record<string, unknown>> {
  if (value === undefined) return Object.freeze({});
  requireObject(value, message);
  const captured: Record<string, unknown> = {};

  for (const key of Object.keys(value)) captured[key] = ownDataValue(value, key);
  return Object.freeze(captured);
}

function createApolloDriver<Data, Input extends OperationVariables>(
  options:
    | GraphQLNativeOptimismApolloDriverOptions<Data, Input>
    | GraphQLNativeOptimismDirectCacheDriverOptions<Data, Input>,
  mode: "apollo" | "direct-cache",
  optimistic?: (cache: ApolloCache, input: Input) => void,
): GraphQLNativeOptimismDriver<Input, GraphQLNativeOptimismApolloResult<Data>> {
  requireObject(options, "Native optimism Apollo driver options must be an object");
  const source = ownDataValue(options, "source");
  const cache = ownDataValue(options, "cache");
  const client = ownDataValue(options, "client");
  const mutationOptions = ownDataValue(options, "options");

  if (
    source === null ||
    typeof source !== "object" ||
    !usesGraphQLAdapterMutation(source, cache as object)
  )
    throw new TypeError(
      "Native optimism Apollo driver requires the exact registered adapter mutation",
    );

  if (cache === null || typeof cache !== "object" || client === null || typeof client !== "object")
    throw new TypeError("Native optimism Apollo driver requires its real cache and client");

  if (!(client instanceof ApolloClient))
    throw new TypeError("Native optimism Apollo driver requires an actual ApolloClient instance");

  if ((client as ApolloClient).cache !== cache)
    throw new TypeError(
      "Native optimism Apollo driver client must use the exact integration cache",
    );

  const sourceRecord = graphQLAdapterMutation(
    source as MutationDefinition<Input, GraphQLResult<Data>>,
  );

  if (sourceRecord === undefined || sourceRecord.cache !== cache)
    throw new TypeError("Native optimism Apollo driver source metadata is no longer current");

  const clientValue = client as ApolloClient;
  const mutate = clientValue.mutate;

  if (typeof mutate !== "function")
    throw new TypeError("Native optimism Apollo client must expose its actual mutate method");

  const capturedOptions = captureOptions(
    mutationOptions as object | undefined,
    "Native optimism Apollo mutate options must be an object",
  );
  const configuredPolicy = capturedOptions.errorPolicy;
  const configuredFetchPolicy = capturedOptions.fetchPolicy;

  if (configuredPolicy !== undefined && configuredPolicy !== sourceRecord.errorPolicy)
    throw new TypeError("Native optimism Apollo driver must preserve the source error policy");

  if (configuredFetchPolicy !== undefined && configuredFetchPolicy !== "network-only")
    throw new TypeError(
      "Native optimism Apollo driver requires a network-only cache-writing mutation",
    );

  if (mode === "direct-cache" && capturedOptions.optimisticResponse !== undefined)
    throw new TypeError("Direct-cache optimism cannot also use Apollo optimisticResponse");

  // Apollo merges client defaults at dispatch and ignores undefined overrides.
  const confirmation =
    mode === "direct-cache"
      ? { optimisticResponse: (_: Input, { IGNORE }: { IGNORE: IgnoreModifier }) => IGNORE }
      : {};

  const contextOptions = captureOptions(
    capturedOptions.context as object | undefined,
    "Native optimism Apollo context must be an object",
  );
  const sourceContext = captureOptions(
    sourceRecord.context,
    "Native optimism source context must be an object",
  );
  const context = Object.freeze({ ...sourceContext, ...contextOptions });
  const fetchOptions = Object.freeze({
    ...captureOptions(
      sourceContext.fetchOptions as object | undefined,
      "Native optimism source fetch options must be an object",
    ),
    ...captureOptions(
      contextOptions.fetchOptions as object | undefined,
      "Native optimism Apollo fetch options must be an object",
    ),
  });
  const document = sourceRecord.document;
  const driver = Object.freeze({
    run(input: Input, call: CallContext): Promise<GraphQLNativeOptimismApolloResult<Data>> {
      if (
        clientValue.cache !== cache ||
        graphQLAdapterMutation(source as MutationDefinition<Input, GraphQLResult<Data>>) !==
          sourceRecord
      )
        throw new TypeError("Native optimism Apollo client or source changed after driver capture");

      const layer = layerCalls.get(call);
      const direct = directCalls.get(call);
      const subject = confirmationTargets.get(call);

      confirmationTargets.delete(call);

      if (layer) layerCalls.delete(call);

      if (direct) directCalls.delete(call);

      const update =
        (direct || layer) && capturedOptions.update === undefined
          ? clientValue.defaultOptions.mutate?.update
          : capturedOptions.update;
      const confirmationUpdate =
        direct || layer
          ? {
              update(target: ApolloCache, ...args: unknown[]) {
                const population = layerPopulations.get(cache as InMemoryCache);
                const batch = population?.batch;
                const confirming = !!direct || layer?.skipped === true;

                // A normal Apollo optimistic callback also runs during replay.
                // Only a root update may select a direct or skipped confirmation.
                if (
                  target !== cache ||
                  !population ||
                  !population.updateDepth ||
                  (confirming &&
                    (!batch?.root ||
                      population.updateDepth !== 1 ||
                      population.removing ||
                      batch.direct ||
                      batch.replay))
                )
                  throw new TypeError("Confirmation requires its own cache update");

                const write = batch?.write;

                if (
                  subject &&
                  !subject.closed &&
                  batch?.root &&
                  write &&
                  !batch.ambiguous &&
                  !population.removing &&
                  population.updateDepth === 1
                ) {
                  const details = args[1] as
                    | { variables?: OperationVariables; context?: DefaultContext }
                    | undefined;

                  if (
                    write.variables &&
                    confirmationVariables.get(write.variables) === subject &&
                    details?.variables === write.variables &&
                    details.context?.fetchOptions?.signal === call.abortSignal &&
                    subject.document === write.query
                  ) {
                    const fields = mutationWrite(
                      cache as InMemoryCache,
                      write.query,
                      write.variables,
                      write.result,
                    );

                    if (fields.size || batch.directFields)
                      batch.confirmation = {
                        representation: subject.representation,
                        input: subject.input,
                        fields,
                      };
                  }
                }

                if (update) {
                  if (typeof update !== "function")
                    throw new TypeError("Expected a mutation update function");

                  Reflect.apply(update, undefined, [target, ...args]);
                }

                if (
                  batch?.confirmation &&
                  (population.batch !== batch || population.updateDepth !== 1)
                )
                  throw new TypeError("The registered mutation left its cache transaction");

                if (!confirming) return;

                if (
                  !batch ||
                  population.batch !== batch ||
                  population.updateDepth !== 1 ||
                  population.removing ||
                  batch.direct ||
                  batch.replay
                )
                  throw new TypeError("Confirmation lost its original cache update");

                if (direct) batch.direct = direct;
                else batch.replay = true;
              },
            }
          : {};

      const response = layer
        ? {
            optimisticResponse: trackedResponse(
              cache as InMemoryCache,
              layer,
              capturedOptions.optimisticResponse === undefined
                ? clientValue.defaultOptions.mutate?.optimisticResponse
                : capturedOptions.optimisticResponse,
            ),
          }
        : {};
      // Apollo resolves variables once for the prediction, root write and
      // final update. A second call via the Link must not replace that owner.
      const capture = subject
        ? {
            optimisticResponse(variables: Input, helpers: { IGNORE: IgnoreModifier }) {
              if (!subject.closed && !subject.variables) {
                subject.variables = variables;

                if (!subject.document) subject.document = null;

                if (confirmationVariables.has(variables)) confirmationVariables.delete(variables);
                else confirmationVariables.set(variables, subject);
              }

              return response.optimisticResponse
                ? response.optimisticResponse(variables, helpers)
                : helpers.IGNORE;
            },
          }
        : {};

      const requestContext = {
        ...context,
        fetchOptions: { ...fetchOptions, signal: call.abortSignal },
      };

      const parent = dispatching.get(cache as InMemoryCache);

      if (subject && ownDataValue(clientValue, "mutate") === mutate)
        dispatching.set(subject.cache, subject);
      else dispatching.delete(cache as InMemoryCache);

      try {
        return Reflect.apply(mutate, clientValue, [
          {
            ...capturedOptions,
            ...confirmation,
            ...response,
            ...capture,
            ...confirmationUpdate,
            mutation: document,
            variables: input,
            errorPolicy: sourceRecord.errorPolicy,
            fetchPolicy: "network-only",
            context: requestContext,
          },
        ]) as Promise<GraphQLNativeOptimismApolloResult<Data>>;
      } finally {
        if (parent) dispatching.set(parent.cache, parent);
        else dispatching.delete(cache as InMemoryCache);
      }
    },
    ...(optimistic === undefined ? {} : { optimistic }),
  });

  driverRecords.set(
    driver,
    Object.freeze({
      source,
      cache: cache as InMemoryCache,
      client: clientValue,
      mutate,
      options: capturedOptions,
      mode,
    }),
  );
  return driver as GraphQLNativeOptimismDriver<Input, GraphQLNativeOptimismApolloResult<Data>>;
}

/** Capture an ApolloClient mutation on the integration cache. */
export function createGraphQLNativeOptimismApolloDriver<Data, Input extends OperationVariables>(
  options: GraphQLNativeOptimismApolloDriverOptions<Data, Input>,
): GraphQLNativeOptimismDriver<Input, GraphQLNativeOptimismApolloResult<Data>> {
  return createApolloDriver(options, "apollo");
}

/**
 * Capture a direct cache transaction and its actual Apollo confirmation Promise.
 * Confirmation skips any default optimistic response on the client. Only the
 * transaction supplied here owns the prediction.
 */
export function createGraphQLNativeOptimismDirectCacheDriver<
  Data,
  Input extends OperationVariables,
>(
  options: GraphQLNativeOptimismDirectCacheDriverOptions<Data, Input>,
): GraphQLNativeOptimismDriver<Input, GraphQLNativeOptimismApolloResult<Data>> {
  const optimistic = ownDataValue(options, "optimistic");

  if (typeof optimistic !== "function")
    throw new TypeError("Direct-cache driver requires its actual transaction callback");

  return createApolloDriver(
    options,
    "direct-cache",
    optimistic as (cache: ApolloCache, input: Input) => void,
  );
}

function nativeOptimismId(writerId: string, sequence: number): string {
  return "hesperia-graphql-optimism:" + writerId + ":" + sequence;
}

type GraphQLNativeOptimismWriterOptions<
  Input,
  SourceResult,
  Query extends QueryDefinition<any, any, any, any> & NativeQueryProfile<never, unknown, unknown>,
  Result,
  RawInput,
> = {
  readonly cache: InMemoryCache;
  readonly source: MutationDefinition<Input, SourceResult>;
  readonly effect: GraphQLNativeOptimismEffect<Input, Query>;
  readonly driver?: GraphQLNativeOptimismDriver<Input, Result>;
  readonly inputSchema?: NativeQuerySchemas<Input, unknown, RawInput, unknown>["input"];
  readonly name?: string;
};

/**
 * Create one original carrier mutation over an exact first-party adapter
 * mutation and its already enrolled native query. Without a driver or input
 * schema, the writer preserves the source input and result types.
 */
export function createGraphQLNativeOptimismWriter<
  Input,
  SourceResult,
  Query extends QueryDefinition<any, any, any, any> & NativeQueryProfile<never, unknown, unknown>,
>(
  options: Omit<
    GraphQLNativeOptimismWriterOptions<Input, SourceResult, Query, SourceResult, Input>,
    "driver" | "inputSchema"
  > & { readonly driver?: undefined; readonly inputSchema?: undefined },
): GraphQLNativeOptimismWriter<Input, SourceResult, Query>;
/** Create a no-driver writer that prepares its distinct authored input with a schema. */
export function createGraphQLNativeOptimismWriter<
  Input,
  SourceResult,
  Query extends QueryDefinition<any, any, any, any> & NativeQueryProfile<never, unknown, unknown>,
  RawInput,
>(
  options: Omit<
    GraphQLNativeOptimismWriterOptions<Input, SourceResult, Query, SourceResult, RawInput>,
    "driver" | "inputSchema"
  > & {
    readonly driver?: undefined;
    readonly inputSchema: NonNullable<
      NativeQuerySchemas<Input, unknown, RawInput, unknown>["input"]
    >;
  },
): GraphQLNativeOptimismWriter<RawInput, SourceResult, Query>;
/** Create a writer whose result type comes from its actual captured driver. */
export function createGraphQLNativeOptimismWriter<
  Input,
  SourceResult,
  Query extends QueryDefinition<any, any, any, any> & NativeQueryProfile<never, unknown, unknown>,
  Result,
>(
  options: Omit<
    GraphQLNativeOptimismWriterOptions<Input, SourceResult, Query, Result, Input>,
    "inputSchema"
  > & {
    readonly driver: GraphQLNativeOptimismDriver<Input, Result>;
    readonly inputSchema?: undefined;
  },
): GraphQLNativeOptimismWriter<Input, Result, Query>;
/** Create a driver-backed writer that prepares its distinct authored input with a schema. */
export function createGraphQLNativeOptimismWriter<
  Input,
  SourceResult,
  Query extends QueryDefinition<any, any, any, any> & NativeQueryProfile<never, unknown, unknown>,
  Result,
  RawInput,
>(
  options: Omit<
    GraphQLNativeOptimismWriterOptions<Input, SourceResult, Query, Result, RawInput>,
    "inputSchema"
  > & {
    readonly driver: GraphQLNativeOptimismDriver<Input, Result>;
    readonly inputSchema: NonNullable<
      NativeQuerySchemas<Input, unknown, RawInput, unknown>["input"]
    >;
  },
): GraphQLNativeOptimismWriter<RawInput, Result, Query>;
export function createGraphQLNativeOptimismWriter<
  Input,
  SourceResult,
  Query extends QueryDefinition<any, any, any, any> & NativeQueryProfile<never, unknown, unknown>,
  DriverResult = SourceResult,
  RawInput = Input,
>(
  options: GraphQLNativeOptimismWriterOptions<Input, SourceResult, Query, DriverResult, RawInput>,
): GraphQLNativeOptimismWriterImplementation<Input, RawInput, SourceResult | DriverResult, Query> {
  type Result = SourceResult | DriverResult;
  requireObject(options, "Native optimism options must be an object");

  const cacheField = ownDataField(options, "cache");
  const sourceField = ownDataField(options, "source");
  const effectField = ownDataField(options, "effect");
  const driverField = ownOptionDataField(options, "driver");
  const inputSchemaField = ownOptionDataField(options, "inputSchema");
  const nameField = ownDataField(options, "name");
  const cacheValue = cacheField.value;
  const sourceValue = sourceField.value;
  const effectValue = effectField.value;
  const driverValue = driverField.value;
  const inputSchemaValue = inputSchemaField.value;
  const inputSchema = inputSchemaValue as NativeQuerySchemas<
    Input,
    unknown,
    RawInput,
    unknown
  >["input"];
  const inputPolicy =
    inputSchema === undefined
      ? undefined
      : createNativeOperationPolicy((rawEnvelope) => {
          const envelope = requireObject(
            rawEnvelope,
            "Native optimism input envelope must be an object",
          );
          const field = ownDataField(envelope, "input");

          if (!field.present)
            throw new TypeError("Native optimism input envelope is missing its input");

          return {
            input: field.value,
            schemas: {
              input: inputSchema as NonNullable<NativeQuerySchemas<unknown, unknown>["input"]>,
            },
            replace: (input) => Object.freeze({ input }),
          };
        });
  const suppliedName = nameField.value;

  if (cacheValue === null || typeof cacheValue !== "object")
    throw new TypeError("Native optimism requires an exact Apollo cache");

  if (
    sourceValue === null ||
    typeof sourceValue !== "object" ||
    !usesGraphQLAdapterMutation(sourceValue, cacheValue)
  )
    throw new TypeError("Native optimism requires the exact first-party adapter mutation");

  if (effectValue === null || typeof effectValue !== "object")
    throw new TypeError("Native optimism requires one typed query effect");

  if (
    inputSchemaValue !== undefined &&
    (inputSchemaValue === null ||
      (typeof inputSchemaValue !== "object" && typeof inputSchemaValue !== "function"))
  )
    throw new TypeError("Native optimism inputSchema must be a Standard Schema value");

  if (driverValue !== undefined && (driverValue === null || typeof driverValue !== "object"))
    throw new TypeError("Native optimism driver must be an object");

  const capturedDriver = driverValue === undefined ? undefined : driverRecords.get(driverValue);

  if (driverValue !== undefined) {
    if (
      capturedDriver === undefined ||
      capturedDriver.source !== sourceValue ||
      capturedDriver.cache !== cacheValue
    )
      throw new TypeError("Native optimism driver must be created for this exact source and cache");

    if (
      capturedDriver.client.cache !== cacheValue ||
      capturedDriver.client.mutate !== capturedDriver.mutate
    )
      throw new TypeError(
        "Native optimism captured Apollo client must retain its exact cache and mutate method",
      );
  }

  const cache = cacheValue as InMemoryCache;

  if (capturedDriver?.mode === "apollo" && !layerPopulations.has(cache))
    throw new TypeError("Apollo optimism requires GraphQLNativeOptimismCache");

  const source = sourceValue as MutationDefinition<Input, SourceResult>;
  const effect = effectValue as GraphQLNativeOptimismEffect<Input, Query>;
  const sourceEffects = source.affects;

  if (sourceEffects.length !== 1)
    throw new TypeError("Native optimism requires complete single-query source-effect coverage");

  const sourceEffect = sourceEffects[0];

  if (sourceEffect === undefined) throw new TypeError("Native optimism source effect is missing");

  const queryValue = ownDataValue(effect, "query");
  const selectValue = ownDataValue(effect, "select");
  const rawOptimisticField = ownDataField(effect, "rawOptimistic");
  const rawOptimisticValue = rawOptimisticField.value;
  const sourceQuery = ownDataValue(sourceEffect, "query");
  const sourceSelect = ownDataValue(sourceEffect, "select");
  const sourceOnField = ownDataField(sourceEffect, "on");
  const sourceRawField = ownDataField(sourceEffect, "optimistic");

  if (
    queryValue === null ||
    typeof queryValue !== "object" ||
    queryValue !== sourceQuery ||
    typeof selectValue !== "function" ||
    selectValue !== sourceSelect ||
    "boundOptimistic" in effect ||
    "boundOptimistic" in sourceEffect ||
    (capturedDriver?.mode === "apollo" &&
      ("rawOptimistic" in effect || "optimistic" in sourceEffect)) ||
    (rawOptimisticField.present && typeof rawOptimisticValue !== "function") ||
    (!rawOptimisticField.present && "rawOptimistic" in effect) ||
    rawOptimisticValue !== sourceRawField.value ||
    rawOptimisticField.present !== sourceRawField.present
  )
    throw new TypeError("Native optimism must preserve the exact original query effect");

  const query = queryValue as Query;
  const select = selectValue as (input: Input) => QueryInput<Query>;
  const rawOptimistic = rawOptimisticValue as
    | ((current: QueryValue<Query> | undefined, input: Input) => QueryValue<Query>)
    | undefined;
  const onValue = sourceOnField.value;

  if (onValue !== undefined && onValue !== "invalidate" && onValue !== "revalidate")
    throw new TypeError("Native optimism source effect on field must be a native policy");

  if (suppliedName !== undefined && (typeof suppliedName !== "string" || suppliedName.length === 0))
    throw new TypeError("Native optimism name must be a nonempty string");

  const queryRecord = graphQLAdapterQuery(query, cache);

  if (queryRecord === undefined)
    throw new TypeError("Native optimism requires the exact first-party GraphQL cache query");

  let run: (input: Input, context: CallContext) => Promise<Result>;
  let optimistic: ((cache: ApolloCache, input: Input) => void) | undefined;

  if (driverValue === undefined) {
    run = (input, context) => source.run(input, context);
  } else {
    const runField = ownDataField(driverValue, "run");
    const optimisticField = ownDataField(driverValue, "optimistic");
    const runValue = runField.value;
    const optimisticValue = optimisticField.value;

    if (!runField.present || typeof runValue !== "function")
      throw new TypeError("Native optimism driver requires an own run function");

    if (optimisticValue !== undefined && typeof optimisticValue !== "function")
      throw new TypeError("Native optimism optimistic callback must be a function");

    run = runValue as (input: Input, context: CallContext) => Promise<Result>;
    optimistic = optimisticValue as ((cache: ApolloCache, input: Input) => void) | undefined;
  }

  const orderedCache = layerPopulations.has(cache);
  const projectResponse =
    orderedCache && capturedDriver === undefined && rawOptimistic !== undefined;
  const usesCache = orderedCache && (projectResponse || capturedDriver !== undefined);
  const writerId =
    optimistic === undefined && !projectResponse
      ? undefined
      : typeof globalThis.crypto?.randomUUID === "function"
        ? globalThis.crypto.randomUUID()
        : undefined;

  if ((optimistic !== undefined || projectResponse) && writerId === undefined)
    throw new TypeError("Direct cache optimism requires Web Crypto randomUUID");

  let nextOperation = 0;
  let registered = false;
  let validateTarget:
    | ((key: string, operation?: CarrierOperation<Input, Result>) => void)
    | undefined;
  let registeredGraphId: Graph["id"] | undefined;
  let registeredAssertCurrent: (() => void) | undefined;
  let registeredScope: NativeOptimisticQueryEnrollment | undefined;
  const operations = new WeakMap<object, CarrierOperation<Input, Result>>();

  const operationFor = (carrier: GraphQLNativeOptimismCarrier): CarrierOperation<Input, Result> => {
    const operation = operations.get(carrier);

    if (operation === undefined) throw new TypeError("Unknown native optimism carrier");

    return operation;
  };

  const selectCarrier = (carrier: GraphQLNativeOptimismCarrier): QueryInput<Query> => {
    const operation = operationFor(carrier);
    const validate = validateTarget;

    if (
      !validate ||
      (operation.state !== "starting" && operation.state !== "settled") ||
      selectedTargets.has(query.key)
    )
      throw new TypeError("The native carrier has no available Query target");

    // The SDK calls the frozen effect selector immediately before the Query key
    // at both prediction and refresh. Consume the selection before authored code.
    selectedTargets.set(query.key, {
      input: operation.queryInput,
      validate: (key) => validate(key, operation),
    });

    return operation.queryInput as QueryInput<Query>;
  };

  const rawCarrierProducer =
    rawOptimistic === undefined
      ? undefined
      : (current: QueryValue<Query> | undefined, carrier: GraphQLNativeOptimismCarrier) => {
          const operation = operationFor(carrier);

          // The confirmed value can reach the Store while the mutation is
          // still waiting for its Apollo callbacks and its SDK handle.
          if (operation.optimisticLayer?.confirmed) return current as QueryValue<Query>;

          const prediction = rawOptimistic(current, operation.input);
          const covered = operation.optimisticLayer?.covered;

          return covered ? replayDirectResult(current, prediction, covered) : prediction;
        };

  const carrierEffect: Affected<GraphQLNativeOptimismCarrier> = affects(query, {
    select: selectCarrier,
    ...(onValue === undefined ? {} : { on: onValue }),
    ...(rawCarrierProducer === undefined ? {} : { optimistic: rawCarrierProducer }),
  });

  const definition = createMutation<GraphQLNativeOptimismCarrier, Result>({
    name: suppliedName === undefined ? source.name + ".native-optimism" : (suppliedName as string),
    affects: [carrierEffect],
    run: (carrier, context) => joinCarrier(operationFor(carrier), context),
  });

  const registration = nativeQueryRegistration(query);

  if (!registration) throw new TypeError("The Query registration expired");

  if (capturedDriver?.mode === "apollo") registerNativeOptimism(definition, cache, registration);
  else registerNativeOptimism(definition, cache, registration, carrierEffect, usesCache);

  const observeNativeHandle = (
    operation: CarrierOperation<Input, Result>,
    handle: Promise<Result>,
  ): void => {
    operation.nativeHandlesIssued += 1;
    const settle = (): void => {
      operation.nativeHandlesSettled += 1;
      tryRetireTransferOperation(operation);
    };

    try {
      const observe = Promise.prototype.then;
      const completion = Reflect.apply(observe, handle, [settle, settle]) as Promise<void>;

      void completion.catch((reason: unknown) => {
        retirementFailed(operation, reason);
      });
    } catch (cause) {
      retirementFailed(operation, cause);
    }
  };

  const completeNativeIssuance = (operation: CarrierOperation<Input, Result>): void => {
    operation.nativeIssuanceComplete = true;
    tryRetireTransferOperation(operation);
  };

  const rejectBeforeDispatch = (
    operation: CarrierOperation<Input, Result>,
    reason: unknown,
  ): void => {
    if (operation.actualStarted || operation.state === "settled") return;

    operation.state = "settled";
    operation.reject(reason);
    tryRetireTransferOperation(operation);
  };

  const removeOptimisticLayer = (
    operation: CarrierOperation<Input, Result>,
    layer: WriterLayer,
  ): void => {
    try {
      removeWriterLayer(layer);
      operation.layerRetirementSettled = true;
    } catch (cause) {
      operation.layerRetirementSettled = false;
      retirementFailed(operation, cause);
    }
  };

  const markUnacknowledged = (
    operation: CarrierOperation<Input, Result>,
    reason: unknown,
  ): void => {
    operation.protocolFailure = Object.freeze({ cause: reason });
    operation.retirement?.reject(reason);
    operation.state = "unacknowledged";
    operation.reject(reason);
  };

  const dispatch = (
    operation: CarrierOperation<Input, Result>,
    rawContext: CallContext,
    assertCurrent: () => void,
  ): void => {
    try {
      assertCurrent();
      if (operation.abortSignal?.aborted) throw operation.abortSignal.reason;
      if (rawContext.abortSignal.aborted) throw rawContext.abortSignal.reason;
    } catch (cause) {
      rejectBeforeDispatch(operation, cause);
      return;
    }

    if (optimistic !== undefined || projectResponse) {
      if (nextOperation >= Number.MAX_SAFE_INTEGER) {
        rejectBeforeDispatch(
          operation,
          new RangeError("Native optimism operation identity exhausted"),
        );
        return;
      }

      const layer: WriterLayer = {
        cache,
        id: nativeOptimismId(writerId!, ++nextOperation),
        ...(operation.confirmPrediction ? { confirmPrediction: operation.confirmPrediction } : {}),
        recorded: false,
      };

      operation.optimisticLayer = layer;
      operation.layerRetirementSettled = false;

      try {
        if (optimistic) {
          recordWriterLayer(layer, (target) => {
            if (layer.covered)
              replayDirectFields(cache, layer.covered, () => optimistic(target, operation.input));
            else optimistic(target, operation.input);
          });
        } else {
          // Fold the original adapter prediction into the same ordered cache
          // as Apollo. Replays must use the preceding layers, never the SDK's
          // already-predicted result.
          const project = rawOptimistic;
          const variables = registeredScope?.input as OperationVariables;
          const document = queryRecord.document as TypedDocumentNode<unknown, OperationVariables>;

          if (!project || !registeredScope)
            throw new TypeError("The selected Query has no response prediction");

          recordWriterLayer(layer, (target) => {
            const prior = target.readQuery({ query: document, variables, optimistic: true });
            const current = prior === null ? undefined : ({ data: prior } as QueryValue<Query>);
            const predicted = project(current, operation.input) as GraphQLResult;

            if (predicted?.data == null)
              throw new TypeError("The shared optimistic cache needs complete Query data");

            target.writeQuery({ query: document, variables, data: predicted.data });
          });
        }
      } catch (cause) {
        removeOptimisticLayer(operation, layer);
        rejectBeforeDispatch(operation, cause);
        return;
      }

      try {
        assertCurrent();
        if (operation.abortSignal?.aborted) throw operation.abortSignal.reason;
        if (rawContext.abortSignal.aborted) throw rawContext.abortSignal.reason;
      } catch (cause) {
        removeOptimisticLayer(operation, layer);
        rejectBeforeDispatch(operation, cause);
        return;
      }
    }

    try {
      assertCurrent();
    } catch (cause) {
      if (operation.optimisticLayer) removeOptimisticLayer(operation, operation.optimisticLayer);

      rejectBeforeDispatch(operation, cause);
      return;
    }

    operation.actualStarted = true;
    operation.state = "dispatched";

    const releaseDisplay = () => {
      const release = operation.releaseProjection;

      delete operation.releaseProjection;

      try {
        release?.();
      } catch (cause) {
        retirementFailed(operation, cause);
      }
    };

    const subject: ConfirmationTarget | undefined =
      capturedDriver && orderedCache && registeredScope
        ? {
            cache,
            representation: queryRecord.representation,
            ...(capturedDriver.mode === "direct-cache"
              ? { directQuery: queryRecord.document as DocumentNode }
              : {}),
            input: registeredScope.input,
            closed: false,
          }
        : undefined;

    if (subject) confirmationTargets.set(rawContext, subject);

    const endConfirmation = () => {
      if (!subject) return;

      subject.closed = true;
      confirmationTargets.delete(rawContext);

      if (subject.variables && confirmationVariables.get(subject.variables) === subject)
        confirmationVariables.delete(subject.variables);
    };

    if (capturedDriver?.mode === "direct-cache" && orderedCache && operation.optimisticLayer) {
      operation.optimisticLayer.release = releaseDisplay;
      directCalls.set(rawContext, operation.optimisticLayer);
    }

    // A rejected Apollo mutation can still have a live optimistic layer.
    let releaseName: (() => void) | undefined;

    if (capturedDriver?.mode === "apollo") {
      operation.layerRetirementSettled = false;

      layerCalls.set(rawContext, {
        reserveName(release) {
          releaseName = release;
        },
        confirmAbsent() {
          // The base Watch stays live. Apollo can skip the prediction or remove
          // its layer while onQueryUpdated still holds the mutation open.
          releaseDisplay();

          operation.layerRetirementSettled = true;

          tryRetireTransferOperation(operation);
        },
        // Keep the first error even if a later removal proves the layer is gone.
        failed: (cause) => reportRetirementFailure(operation, cause),
      });
    }

    let actualValue: unknown;

    try {
      actualValue = run(operation.input, rawContext);
    } catch (cause) {
      endConfirmation();
      markUnacknowledged(operation, cause);
      return;
    }

    let actual: Promise<Result>;

    try {
      const observe = Promise.prototype.then;
      const completion = Reflect.apply(observe, actualValue, [
        (value: Result) => {
          endConfirmation();
          releaseName?.();
          operation.state = "settled";
          operation.resolve(value);
          operation.actualSettled = true;
          tryRetireTransferOperation(operation);
        },
        (reason: unknown) => {
          endConfirmation();
          releaseName?.();
          operation.state = "settled";
          operation.reject(reason);
          operation.actualSettled = true;
          tryRetireTransferOperation(operation);
        },
      ]) as Promise<void>;

      actual = actualValue as Promise<Result>;
      operation.actual = actual;
      void completion.catch((reason: unknown) => {
        retirementFailed(operation, reason);
      });
    } catch (cause) {
      endConfirmation();
      markUnacknowledged(
        operation,
        new TypeError("Native optimism driver must return its actual Promise", { cause }),
      );
      return;
    }

    if (operation.optimisticLayer) {
      const layer = operation.optimisticLayer;
      const remove = () => removeWriterLayer(layer);

      try {
        const retirement = Reflect.apply(Promise.prototype.then, actual, [
          remove,
          remove,
        ]) as Promise<void>;

        const retirementObservation = Reflect.apply(Promise.prototype.then, retirement, [
          () => {
            operation.layerRetirementSettled = true;
            tryRetireTransferOperation(operation);
          },
          (reason: unknown) => {
            operation.layerRetirementSettled = false;
            retirementFailed(operation, reason);
          },
        ]) as Promise<void>;

        void retirementObservation.catch((reason: unknown) => {
          retirementFailed(operation, reason);
        });
      } catch (cause) {
        retirementFailed(operation, cause);
      }
    }
  };

  function joinCarrier(
    operation: CarrierOperation<Input, Result>,
    context: CallContext,
  ): Promise<Result> {
    if (
      !registered ||
      registeredGraphId === undefined ||
      registeredAssertCurrent === undefined ||
      registeredScope === undefined
    )
      throw new TypeError("Native optimism carrier is not registered");

    if (context.graph !== registeredGraphId)
      throw new TypeError("Native optimism carrier belongs to another graph");

    if (operation.state !== "starting")
      throw new TypeError("Native optimism carrier is outside its start operation");

    // The selector can reenter through authored code.
    operation.state = "dispatching";

    try {
      registeredAssertCurrent();
      validateTarget!(registeredScope.rawStore.key);
      if (operation.abortSignal?.aborted) throw operation.abortSignal.reason;
      if (context.abortSignal.aborted) throw context.abortSignal.reason;
    } catch (cause) {
      rejectBeforeDispatch(operation, cause);
      return operation.promise;
    }

    dispatch(operation, context, registeredAssertCurrent);

    return operation.promise;
  }

  return Object.freeze({
    definition,
    register<C extends Contract>(
      graph: GraphQLNativeOptimismGraph<C>,
      owner: Owner,
      contract: C,
      keys: GraphQLNativeOptimismOperationKeys<C>,
      enrollment: GraphQLNativeOptimismEnrollment<Query>,
    ):
      | RegisteredGraphQLNativeOptimism<Input, Result>
      | RegisteredGraphQLNativeOptimism<RawInput, Result> {
      if (registered) throw new TypeError("Native optimism writer is already registered");
      requireObject(contract, "Native optimism requires the original contract");
      const graphRecord = issuedGraph(graph, contract);
      const enrollmentRecord = enrollments.get(enrollment);
      const currentQueryRegistration = graphQLAdapterQuery(query, cache);

      if (
        enrollmentRecord === undefined ||
        currentQueryRegistration === undefined ||
        enrollmentRecord.queryRegistration !== currentQueryRegistration ||
        enrollmentRecord.provider !== currentQueryRegistration.provider ||
        enrollmentRecord.scope.provider !== currentQueryRegistration.provider ||
        enrollmentRecord.owner !== owner ||
        enrollmentRecord.graph !== graph ||
        enrollmentRecord.cache !== cache ||
        enrollmentRecord.query !== query
      )
        throw new TypeError("Native optimism requires its exact registered query enrollment");

      const operationsValue = ownDataValue(contract, "operations");

      if (operationsValue === null || typeof operationsValue !== "object")
        throw new TypeError("Native optimism contract has no operations");

      const operationsRecord = operationsValue as object;
      const { source: sourceKey, carrier: carrierKey, query: queryKey } = keys;

      if (
        ownDataValue(operationsRecord, sourceKey) !== source ||
        ownDataValue(operationsRecord, carrierKey) !== definition ||
        ownDataValue(operationsRecord, queryKey) !== query
      )
        throw new TypeError("Native optimism declarations must be in the supplied contract");

      const sourceMember = issuedGraphMember(graphRecord, sourceKey, source);
      const carrierMember = issuedGraphMember(graphRecord, carrierKey, definition);
      const queryMember = issuedGraphMember(graphRecord, queryKey, query);

      if (
        typeof sourceMember !== "function" ||
        typeof carrierMember !== "function" ||
        queryMember !== enrollmentRecord.rawQueryMember
      )
        throw new TypeError("Native optimism requires the exact graph operation members");

      enrollmentRecord.scope.assertCurrent();

      const resetVersion = graph.resetVersion.get();

      const store = enrollmentRecord.scope.rawStore;
      const lifetime = queryStoreLifetime(store);
      const { key: enrolledKey, value: enrolledValue } = store;

      // A resumed caller wraps the Store's value. The SDK checks the physical
      // Store without acquiring another caller or creating a missing key.
      validateTarget = (key, operation) => {
        if (
          key !== enrolledKey ||
          store.key !== enrolledKey ||
          store.graph !== graph.id ||
          store.value !== enrolledValue ||
          !lifetime.isCurrent()
        ) {
          const cause = new TypeError("Native optimism lost the enrolled Query Store");

          if (key !== enrolledKey && operation?.state === "starting")
            operation.targetRefusal = cause;

          throw cause;
        }
      };
      validateTarget(store.key);
      registeredGraphId = graph.id;
      registeredScope = enrollmentRecord.scope;
      registeredAssertCurrent = (): void => {
        if (
          issuedGraph(graph, contract) !== graphRecord ||
          issuedGraphMember(graphRecord, sourceKey, source) !== sourceMember ||
          issuedGraphMember(graphRecord, carrierKey, definition) !== carrierMember ||
          issuedGraphMember(graphRecord, queryKey, query) !== queryMember
        )
          throw new TypeError("The registered GraphQL operations changed");

        if (graph.resetVersion.get() !== resetVersion)
          throw new Error("Native optimism graph was reset after registration");

        enrollmentRecord.scope.assertCurrent();
      };
      registered = true;

      const readAbortSignal = (
        callOptions?: GraphQLNativeOptimismCallOptions,
      ): AbortSignal | undefined => {
        registeredAssertCurrent!();
        let abortSignal: AbortSignal | undefined;

        if (callOptions !== undefined) {
          requireObject(callOptions, "Native optimism call options must be an object");
          const abortField = ownDataField(callOptions, "abortSignal");
          const value = abortField.value;

          if (
            abortField.present &&
            value !== undefined &&
            (value === null || typeof value !== "object")
          )
            throw new TypeError("Native optimism abortSignal must be an AbortSignal");

          abortSignal = value as AbortSignal | undefined;
        }

        if (abortSignal?.aborted) throw abortSignal.reason;

        return abortSignal;
      };

      const prepareNativeInput = (
        input: Input,
        abortSignal: AbortSignal | undefined,
      ): PreparedGraphQLNativeOptimism<Result> => {
        registeredAssertCurrent!();
        const queryInput = select(input);

        registeredAssertCurrent!();
        enrollmentRecord.scope.assertInput(queryInput);
        registeredAssertCurrent!();

        const deferred = createDeferred<Result>();
        const operation: CarrierOperation<Input, Result> = {
          input,
          queryInput,
          abortSignal,
          promise: deferred.promise,
          resolve: deferred.resolve,
          reject: deferred.reject,
          state: "prepared",
          actualStarted: false,
          targetRefusal: undefined,
          actual: undefined,
          protocolFailure: undefined,
          retirement: undefined,
          retirementFailure: undefined,
          actualSettled: false,
          nativeIssuanceComplete: false,
          nativeHandlesIssued: 0,
          nativeHandlesSettled: 0,
          layerRetirementSettled: true,
          retirementBlocked: false,
        };
        const rawCarrier = Object.freeze({}) as GraphQLNativeOptimismCarrier;

        operations.set(rawCarrier, operation);

        const operationView: GraphQLNativeOptimismOperationView<Result> = Object.freeze({
          get result(): Promise<Result> {
            return operation.promise;
          },
          get raw(): Promise<Result> | undefined {
            return operation.raw;
          },
          get actual(): Promise<Result> | undefined {
            return operation.actual;
          },
          get protocolFailure(): { readonly cause: unknown } | undefined {
            return operation.protocolFailure;
          },
          get retirement(): Promise<void> | undefined {
            return operation.retirement?.promise;
          },
          get retirementFailure(): { readonly cause: unknown } | undefined {
            return operation.retirementFailure;
          },
        });
        const executionView: GraphQLNativeOptimismExecution<Result> = Object.freeze({
          result: operation.promise,
          get raw(): Promise<Result> {
            if (operation.raw === undefined)
              throw new TypeError("The raw GraphQL mutation member has not returned");

            return operation.raw;
          },
          get actual(): Promise<Result> | undefined {
            return operation.actual;
          },
          get protocolFailure(): { readonly cause: unknown } | undefined {
            return operation.protocolFailure;
          },
          get retirement(): Promise<void> | undefined {
            return operation.retirement?.promise;
          },
          get retirementFailure(): { readonly cause: unknown } | undefined {
            return operation.retirementFailure;
          },
        });

        return Object.freeze({
          operation: operationView,
          start: (): GraphQLNativeOptimismExecution<Result> => {
            if (operation.state !== "prepared")
              throw new TypeError("Prepared native optimism operation can start only once");

            // The selected Query key can synchronously call this same start method.
            operation.state = "starting";
            operation.retirement = createDeferred<void>();

            try {
              if (abortSignal?.aborted) throw abortSignal.reason;

              registeredAssertCurrent!();
              operation.retireTransfer = enrollmentRecord.scope.beginTransferExclusion(
                definition,
                operation.queryInput,
              );
              registeredAssertCurrent!();

              if (usesCache) {
                operation.releaseProjection = enrollmentRecord.scope
                  .projectionFor(definition)
                  .present();
                registeredAssertCurrent!();
              }

              if (abortSignal?.aborted) throw abortSignal.reason;
            } catch (cause) {
              rejectBeforeDispatch(operation, cause);
              completeNativeIssuance(operation);

              throw cause;
            }

            const mutationOptions = abortSignal === undefined ? undefined : { abortSignal };
            let raw: Promise<Result>;

            try {
              const member = carrierMember as (...args: unknown[]) => Promise<Result>;

              if (usesCache && rawOptimistic) {
                const prediction = orderedPrediction(carrierEffect, rawOptimistic, operation.input);

                if (capturedDriver?.mode === "direct-cache")
                  operation.confirmPrediction = prediction.confirm;

                raw = prediction.issue<Result>(
                  (carrier, options) => Reflect.apply(member, graph.api, [carrier, options]),
                  rawCarrier,
                  abortSignal,
                );
              } else {
                raw = Reflect.apply(
                  member,
                  graph.api,
                  mutationOptions === undefined ? [rawCarrier] : [rawCarrier, mutationOptions],
                );
              }

              operation.raw = raw;
              observeNativeHandle(operation, raw);
              void raw.catch((cause: unknown) => rejectBeforeDispatch(operation, cause));
            } catch (cause) {
              // Only our own effect-key refusal proves that this carrier never reached dispatch.
              if (
                !operation.targetRefusal ||
                operation.targetRefusal !== cause ||
                operation.state !== "starting" ||
                operation.actualStarted
              ) {
                operation.protocolFailure = Object.freeze({ cause });
                operation.retirement?.reject(cause);
              }

              rejectBeforeDispatch(operation, cause);
              completeNativeIssuance(operation);

              throw cause;
            }

            completeNativeIssuance(operation);

            return executionView;
          },
        });
      };

      if (inputPolicy === undefined) {
        const prepare = (
          rawInput: Input,
          callOptions?: GraphQLNativeOptimismCallOptions,
        ):
          | PreparedGraphQLNativeOptimism<Result>
          | Promise<PreparedGraphQLNativeOptimism<Result>> => {
          const abortSignal = readAbortSignal(callOptions);

          return prepareNativeInput(rawInput, abortSignal);
        };

        return Object.freeze({ prepare });
      }

      const prepare = (
        rawInput: RawInput,
        callOptions?: GraphQLNativeOptimismCallOptions,
      ): PreparedGraphQLNativeOptimism<Result> | Promise<PreparedGraphQLNativeOptimism<Result>> => {
        const abortSignal = readAbortSignal(callOptions);

        const rawEnvelope = Object.freeze({ input: rawInput });
        const preparedEnvelope = inputPolicy.prepare(rawEnvelope);

        registeredAssertCurrent!();
        const acceptPrepared = (prepared: unknown): PreparedGraphQLNativeOptimism<Result> => {
          registeredAssertCurrent!();
          const envelope = requireObject(
            prepared,
            "Native optimism prepared input envelope must be an object",
          );
          const inputField = ownDataField(envelope, "input");

          if (!inputField.present)
            throw new TypeError("Native optimism prepared input is missing its input");

          return prepareNativeInput(inputField.value as Input, abortSignal);
        };

        return isPromiseLikeResult(preparedEnvelope)
          ? Promise.resolve(preparedEnvelope).then(acceptPrepared)
          : acceptPrepared(preparedEnvelope);
      };

      return Object.freeze({ prepare });
    },
  });
}
