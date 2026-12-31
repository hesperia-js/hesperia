import { preparePassiveTransferClaim, queryStoreLifetime, signal } from "aeolia";
import { prepareQueryProviderCall } from "aeolia/contract";
import { refreshPreparedQuery } from "aeolia/contract";
import { sampleCaller, watchRefresh, type ExplicitRefresh } from "./private-query-readers.ts";
import type {
  PassiveTransferClaim,
  Graph,
  QueryDefinition,
  QueryProgressCohortEntry,
  QueryStore,
  QueryStoreLifetime,
  StoreOptions,
} from "aeolia";
import { RenderFault, type Owner } from "../runtime/owner.ts";
import type { PreparedProfileQueryInput } from "../validation/native-operation.ts";
import type { ValidationProfile } from "../validation/profiles.ts";
import { currentDataBindingEnvironment, type DataBindingEnvironment } from "./environment.ts";
import type { RegisteredNativeQuery } from "./native-observation.ts";
import { nativeQueryRegistration, nativeRawQueryRegistration } from "./native-observation.ts";
import { observedCarrierRegistration, targetsNativeQuery } from "./native-optimism.ts";
import { rawQueryPool } from "./raw-query-pool.ts";
import { createPreparedQueryResult } from "./query-result.ts";
import type {
  CheckedSamplePopulation,
  CheckedSampleWatch,
  PassiveQueryObservationCohort,
} from "./observation.ts";
import {
  assertPassiveQueryObservationCohort,
  assertRawWatchDeliveryReturned,
  assertPendingRawWatchCohort,
  joinRegisteredRawWatch,
  prepareDormantRawWatch,
  retainPassiveQueryObservationCleanup,
} from "./observation.ts";
import { readActualQueryPreparation, retainActualQueryPreparationReceipt } from "./query.ts";
import type {
  ActualQueryCallFacts,
  ActualQueryPreparationSnapshot,
  PreparedPassiveQueryPreparation,
  PreparedQuerySource,
} from "./query.ts";
import {
  acquirePhysicalNativeExecutionWork,
  beginPhysicalNativeWork,
  completePhysicalNativeWork,
  hasPhysicalNativeGraph,
  physicalNativeRequestForOwner,
  retainPhysicalNativeWork,
} from "../runtime/retirement.ts";

const nativePromiseCatch = Promise.prototype.catch;
const nativePromiseThen = Promise.prototype.then;

type Definition = QueryDefinition<unknown, unknown, string, any>;
type RawQueryProvider = Pick<ReturnType<typeof prepareQueryProviderCall>, "close" | "retired">;
type RegisteredRawPool = ReturnType<typeof rawQueryPool>;
type ScopedPassiveQueryClaim = PassiveTransferClaim<unknown, unknown> & {
  readonly storeIdentity: object;
  readonly provider: RawQueryProvider;
};

const rawQueryAuthorities = new WeakMap<
  object,
  Pick<DataBindingEnvironment, "application" | "security">
>();

declare const preparedQueryInputBrand: unique symbol;

export interface IssuedPreparedQueryInput {
  readonly [preparedQueryInputBrand]: true;
}

interface IssuedPreparedQueryInputRecord {
  readonly raw: {
    readonly member: ActualQueryCallFacts["member"];
    acquire(
      pool: RegisteredRawPool,
      check: () => void,
      expectedIdentity?: object,
      progress?: readonly QueryProgressCohortEntry<unknown, unknown>[],
      force?: ExplicitRefresh,
    ): {
      store: QueryStore<unknown, unknown>;
      lifetime: QueryStoreLifetime;
      storeIdentity: object;
      close: () => void;
      refresh?: Promise<void>;
    };
    prepareClaim(
      pool: RegisteredRawPool,
      check: () => void,
    ): {
      claim: ScopedPassiveQueryClaim;
      assertDelivered: () => void;
      discard: () => void;
    };
  };
  readonly samples: CheckedSamplePopulation & {
    readonly presentations: Set<CheckedSampleWatch>;
    currentDisplay?: ReturnType<typeof signal<CheckedSampleWatch | undefined>>;
  };
  readonly preparation: ActualQueryPreparationSnapshot;
  readonly owner: Owner;
  readonly graph: Graph;
  readonly definition: Definition;
  readonly registration: RegisteredNativeQuery;
  readonly environment: DataBindingEnvironment;
  readonly options: StoreOptions<unknown> | undefined;
  readonly value: PreparedProfileQueryInput<unknown>;
}

const issuedPreparedQueryInputs = new WeakMap<object, IssuedPreparedQueryInputRecord>();

/** Retain one successful profile input from the exact prepared Data query view. @internal */
export function acceptActualProfileInput(
  owner: Owner,
  graph: Graph,
  definition: QueryDefinition<unknown, unknown, string, any>,
  registration: RegisteredNativeQuery,
  environment: DataBindingEnvironment,
  options: StoreOptions<unknown> | undefined,
  preparationReceipt: object,
  originalSuccess: PreparedProfileQueryInput<unknown>,
  rawWatchCohort?: PassiveQueryObservationCohort,
): IssuedPreparedQueryInput {
  const preparation = readActualQueryPreparation(owner, preparationReceipt);

  if (
    preparation === undefined ||
    preparation.kind !== "profiled" ||
    preparation.owner !== owner ||
    preparation.graph !== graph ||
    preparation.definition !== definition ||
    preparation.registration !== registration ||
    preparation.environment !== environment ||
    preparation.options !== options ||
    !preparation.hasSuccessfulInput ||
    preparation.successfulInput !== originalSuccess ||
    originalSuccess.profile !== registration.profile
  )
    throw new TypeError("Profile input must come from this actual query preparation");

  assertQueryEnvironment(owner, environment);

  if (currentDataBindingEnvironment(owner.context) !== environment)
    throw new RenderFault(
      "query-environment-expired",
      "The query input belongs to another data environment",
    );

  const facts = preparation.callFacts;

  if (
    !facts ||
    facts.kind !== "profiled" ||
    facts.owner !== owner ||
    facts.definition !== definition ||
    facts.registration !== registration ||
    typeof facts.member !== "function"
  )
    throw new TypeError("Prepared query input requires the original registered query call");

  const member = facts.member;
  const input = originalSuccess.input;
  const retain = (
    pool: RegisteredRawPool,
    provider: RawQueryProvider,
    trackPhysical = true,
  ): (() => void) => pool.retainProvider(owner, provider, trackPhysical);

  function admit(identity: object): void {
    const current = rawQueryAuthorities.get(identity);

    if (
      current &&
      (current.application !== environment.application || current.security !== environment.security)
    )
      throw new RenderFault(
        "query-environment-expired",
        "The raw Query Store belongs to another Data partition",
      );

    if (!current)
      rawQueryAuthorities.set(identity, {
        application: environment.application,
        security: environment.security,
      });
  }

  const raw: IssuedPreparedQueryInputRecord["raw"] = Object.freeze({
    member,
    acquire(pool, check, expectedIdentity, progress = [], force) {
      check();
      let storeIdentity: object | undefined;
      const provider = prepareQueryProviderCall(
        member,
        [input, options],
        progress,
        check,
        (identity) => {
          if (expectedIdentity !== undefined && identity !== expectedIdentity)
            throw new TypeError("Query recovery changed the actual raw Store");

          admit(identity);
          storeIdentity = identity;
        },
      );
      const close = retain(pool, provider);

      try {
        check();
        const acquired = force
          ? refreshPreparedQuery(provider, force.options)
          : { store: provider.acquire(), promise: undefined };
        const { store } = acquired;

        check();

        if (storeIdentity === undefined)
          throw new TypeError("The acquired raw Query lost its Store admission");

        const lifetime = queryStoreLifetime(store);

        if (store.graph !== graph.id || !lifetime.isCurrent())
          throw new RenderFault("query-reset-expired", "The acquired raw query was retired");

        return {
          store,
          lifetime,
          storeIdentity,
          close,
          ...(acquired.promise === undefined ? {} : { refresh: acquired.promise }),
        };
      } catch (cause) {
        discardAfterClaimFailure(close, cause);
      }
    },
    prepareClaim(pool, check) {
      check();
      const prepared = prepareOwnedPassiveQuery(owner, graph, member, input, options, (provider) =>
        retain(pool, provider, false),
      );

      try {
        check();
        admit(prepared.claim.storeIdentity);
      } catch (cause) {
        discardAfterClaimFailure(prepared.discard, cause);
      }

      return prepared;
    },
  });
  const receipt = Object.freeze(Object.create(null)) as IssuedPreparedQueryInput;

  issuedPreparedQueryInputs.set(
    receipt,
    Object.freeze({
      raw,
      samples: { presentations: new Set<CheckedSampleWatch>() },
      preparation,
      owner,
      graph,
      definition: definition as Definition,
      registration,
      environment,
      options,
      value: originalSuccess,
    }),
  );

  if (rawWatchCohort && registration.observation) {
    assertPassiveQueryObservationCohort(rawWatchCohort, owner);
    receiverWatchCallers.set(receipt, {
      cohort: rawWatchCohort,
      epoch: graph.resetVersion.peek(),
    });
  }

  retainActualQueryPreparationReceipt(owner, preparationReceipt, receipt);

  return receipt;
}

/** Fence one captured root generation without selecting a replacement for an existing view. @internal */
export function assertQueryEnvironment(owner: Owner, environment: DataBindingEnvironment): void {
  owner.assertReadable();

  if (environment.lifetime.aborted || owner.context.executionGate?.open === false)
    throw new RenderFault(
      "query-environment-expired",
      "The query's data environment is no longer current",
    );
}

type PrimaryWatch = ReturnType<typeof joinRegisteredRawWatch>;

interface PrimaryAcquisition {
  readonly prepared: IssuedPreparedQueryInput;
  readonly record: IssuedPreparedQueryInputRecord;
  readonly store: QueryStore<unknown, unknown>;
  readonly observation: PrimaryWatch;
  readonly lifetime: QueryStoreLifetime;
  readonly ready: () => Promise<unknown>;
  readonly recheck: () => void;
  readonly releases: Set<() => void>;
}

const primaryAcquisitions = new WeakMap<object, Set<PrimaryAcquisition>>();

function retainPrimaryAcquisition(
  prepared: IssuedPreparedQueryInput,
  store: QueryStore<unknown, unknown>,
  identity: object,
  observation: PrimaryWatch,
  lifetime: QueryStoreLifetime,
  ready: () => Promise<unknown>,
  assertReadable: () => void,
): () => void {
  const record = issuedPreparedQueryInputs.get(prepared);

  if (!record) throw new TypeError("The Query lost its original input");

  const owned = primaryAcquisitions.get(store) ?? new Set<PrimaryAcquisition>();
  const releases = new Set<() => void>();
  const acquisition: PrimaryAcquisition = {
    prepared,
    record,
    store,
    observation,
    lifetime,
    ready,
    releases,
    recheck() {
      assertReadable();
      observation.assertCaptureAuthority();
      const actual = readActualQueryPreparation(record.owner, record.preparation.view);
      const authority = rawQueryAuthorities.get(identity);

      if (
        !owned.has(acquisition) ||
        !lifetime.isCurrent() ||
        !actual ||
        actual.view !== record.preparation.view ||
        actual.owner !== record.owner ||
        actual.graph !== record.graph ||
        actual.kind !== "profiled" ||
        actual.phaseState !== "acquired" ||
        actual.sourceRole !== "raw" ||
        actual.definition !== record.definition ||
        actual.registration !== record.registration ||
        actual.preparedInputReceipt !== prepared ||
        actual.successfulInput !== record.value ||
        actual.callFacts !== record.preparation.callFacts ||
        actual.environment !== record.environment ||
        actual.options !== record.options ||
        actual.store !== store ||
        !actual.primaryWatch ||
        authority?.application !== record.environment.application ||
        authority.security !== record.environment.security
      )
        throw new RenderFault("query-environment-expired", "The primary Query Watch changed");
    },
  };

  owned.add(acquisition);
  primaryAcquisitions.set(store, owned);

  return () => {
    if (!owned.delete(acquisition)) return;
    if (!owned.size) primaryAcquisitions.delete(store);

    for (const release of releases) release();
  };
}

// A replacement Graph can observe the same adapter registration and logical key.
// Neither a new Store facade nor the last Watch leaving retires external work.
interface QueryTransferTarget {
  readers: number;
  revision: object;
  readonly pending: Set<object>;
}

const transferTargets = new WeakMap<RegisteredNativeQuery, Map<string, QueryTransferTarget>>();

function retainTransferTarget(registration: RegisteredNativeQuery, key: string) {
  let targets = transferTargets.get(registration);

  if (!targets) {
    targets = new Map();
    transferTargets.set(registration, targets);
  }

  let target = targets.get(key);

  if (!target) {
    target = { readers: 0, revision: {}, pending: new Set() };
    targets.set(key, target);
  }

  const current = target;
  let held = true;

  current.readers++;

  return {
    current,
    release() {
      if (!held) return;

      held = false;
      current.readers--;
      if (current.readers === 0) targets.delete(key);
    },
  };
}

function beginQueryTransferExclusion(registration: RegisteredNativeQuery, key: string): () => void {
  const { current, release } = retainTransferTarget(registration, key);
  const operation = {};

  current.pending.add(operation);
  current.revision = {};

  return () => {
    if (!current.pending.delete(operation)) return;

    current.revision = {};
    release();
  };
}

export interface NativeOptimisticQueryEnrollment {
  /**
   * Prevent transfer of the selected Query before this carrier can notify the cache.
   * @returns A release reserved to this operation, independent of enrollment lifetime.
   * @internal
   */
  readonly beginTransferExclusion: (carrier: object, input: unknown) => () => void;
  readonly projectionFor: (carrier: object) => {
    readonly source: QueryStore<unknown, unknown>;
    readonly lifetime: QueryStoreLifetime;
    readonly registration: RegisteredNativeQuery;
    readonly watch: () => CheckedSampleWatch;
    readonly present: () => () => void;
    readonly assertCurrent: () => void;
  };
  readonly owner: Owner;
  readonly graph: Graph;
  readonly definition: Definition;
  readonly cache: object;
  readonly provider: object;
  readonly input: unknown;
  readonly rawStore: QueryStore<unknown, unknown>;
  readonly environment: DataBindingEnvironment;
  readonly profile: ValidationProfile;
  readonly assertCurrent: () => void;
  readonly assertInput: (input: unknown) => void;
  readonly issues: () => readonly unknown[];
  readonly release: () => void;
}

interface RawQueryWatchParticipation {
  readonly owner: Owner;
  readonly view: object;
  readonly graph: Graph;
  readonly definition: Definition;
  readonly rawStore: QueryStore<unknown, unknown>;
  readonly member: ActualQueryCallFacts["member"];
  readonly preparedInput: IssuedPreparedQueryInput;
  readonly lifetime: QueryStoreLifetime;
  readonly environment: DataBindingEnvironment;
  readonly registration: RegisteredNativeQuery;
  readonly rawRegistration: RegisteredNativeQuery;
}

interface ParticipationState {
  revision: object;
  readonly live: Map<RawQueryWatchParticipation, PrimaryAcquisition>;
}

const rawWatchParticipations = new WeakMap<object, ParticipationState>();

/** Recheck the same checked view, acquisition and active membership across capture and seal. @internal */
export function readRawQueryWatchParticipations(owner: Owner, view: object, checkedUse: object) {
  const actual = readActualQueryPreparation(owner, view);

  if (
    !actual ||
    actual.owner !== owner ||
    actual.view !== view ||
    actual.checkedUse !== checkedUse ||
    actual.kind !== "profiled" ||
    actual.sourceRole !== "raw" ||
    actual.callFacts?.kind !== "profiled" ||
    actual.callFacts.owner !== owner ||
    actual.callFacts.definition !== actual.definition ||
    actual.callFacts.registration !== actual.registration ||
    actual.store === undefined
  )
    return undefined;

  const version = actual.graph.resetVersion.peek();
  const revision = rawWatchParticipations.get(view)?.revision;
  const recheckTransfer = actual.primaryWatch?.prepareTransferCheck();
  const collect = () => {
    const live = new Map<RawQueryWatchParticipation, object>();

    for (const [record, acquisition] of rawWatchParticipations.get(view)?.live ?? []) {
      if (
        record.owner !== owner ||
        record.graph !== actual.graph ||
        record.definition !== actual.definition ||
        record.rawStore !== actual.store ||
        record.environment !== actual.environment ||
        record.registration !== actual.registration ||
        record.rawRegistration !== nativeRawQueryRegistration(record.definition) ||
        record.member !== actual.callFacts?.member ||
        record.preparedInput !== actual.preparedInputReceipt ||
        !record.lifetime.isCurrent()
      )
        throw new RenderFault("query-environment-expired", "The raw Watch lost its checked caller");

      const epoch = acquisition.observation.activeEpoch();

      if (epoch !== undefined) live.set(record, epoch);
    }

    return live;
  };
  const captured = collect();
  const recheck = (): void => {
    for (const record of captured.keys())
      rawWatchParticipations.get(view)?.live.get(record)?.recheck();

    owner.assertActive();
    const next = readActualQueryPreparation(owner, view);

    if (
      !next ||
      !actual.graph.active ||
      actual.graph.resetVersion.peek() !== version ||
      next.owner !== owner ||
      next.view !== view ||
      next.checkedUse !== checkedUse ||
      next.graph !== actual.graph ||
      next.store !== actual.store ||
      next.environment !== actual.environment ||
      next.callFacts !== actual.callFacts ||
      next.preparedInputReceipt !== actual.preparedInputReceipt ||
      next.registration !== actual.registration
    )
      throw new RenderFault("query-environment-expired", "The captured raw Watch query changed");

    const live = collect();

    recheckTransfer?.();

    if (
      rawWatchParticipations.get(view)?.revision !== revision ||
      live.size !== captured.size ||
      [...captured].some(([record, epoch]) => live.get(record) !== epoch)
    )
      throw new RenderFault(
        "query-environment-expired",
        "The captured raw Watch membership changed",
      );
  };

  recheck();
  return Object.freeze({
    checkedUse,
    participations: Object.freeze([...captured.keys()]),
    recheck,
  });
}

/** Enroll the existing checked caller without re-evaluating its key or acquiring another Store. */
export async function enrollNativeOptimisticQueryScope<I, T, P>(
  owner: Owner,
  graph: Graph,
  requested: QueryDefinition<I, T, string, P>,
  source: QueryStore<T, NoInfer<P>>,
  cache: object,
  provider: object,
  queryKey: string,
  requestedMember: (input: I, options?: StoreOptions<T>) => QueryStore<T, NoInfer<P>>,
): Promise<NativeOptimisticQueryEnrollment> {
  const matches = [...(primaryAcquisitions.get(source) ?? [])].filter(
    ({ record }) =>
      record.owner === owner && record.graph === graph && record.definition === requested,
  );
  const [selected] = matches;

  if (!selected || matches.length !== 1)
    throw new TypeError("Native optimism requires one exact acquired Hesperia query view");

  const { record, prepared, store, lifetime, observation } = selected;
  const { definition, environment, registration, value } = record;
  const rawQueryMember = record.raw.member;
  const view = record.preparation.view;
  const member = Object.getOwnPropertyDescriptor(graph.api, queryKey);
  const rawRegistration = nativeRawQueryRegistration(definition);

  if (
    !member ||
    !Object.hasOwn(member, "value") ||
    member.value !== rawQueryMember ||
    requestedMember !== rawQueryMember ||
    nativeQueryRegistration(definition) !== registration ||
    !rawRegistration ||
    rawRegistration.profile.input !== registration.profile.input ||
    rawRegistration.profile.output !== undefined ||
    rawRegistration.observation !== registration.observation ||
    !registration.observation ||
    registration.observation.provider !== provider
  )
    throw new TypeError("Native optimism requires the exact raw member and registered provider");

  const check = (): void => {
    selected.recheck();

    if (
      !owner.isCommitted() ||
      !owner.isDispatchEligible() ||
      observation.activeEpoch() === undefined
    )
      throw new RenderFault("query-environment-expired", "The enrolled Query is not active");
  };

  check();
  const epoch = observation.activeEpoch();

  await selected.ready();
  check();

  if (observation.activeEpoch() !== epoch)
    throw new RenderFault("query-environment-expired", "The Query changed during enrollment");

  const state: ParticipationState = rawWatchParticipations.get(view) ?? {
    revision: {},
    live: new Map(),
  };
  const participating = Object.freeze({
    owner,
    view,
    graph,
    definition,
    rawStore: store,
    member: rawQueryMember,
    preparedInput: prepared,
    lifetime,
    registration,
    rawRegistration,
    environment,
  });
  const subscriptions = new Set<() => void>();
  const release = (): void => {
    if (!state.live.delete(participating)) return;

    state.revision = {};
    selected.releases.delete(release);
    for (const stop of subscriptions) stop();
  };
  const assertCurrent = (): void => {
    check();

    if (state.live.get(participating) !== selected)
      throw new RenderFault("query-environment-expired", "The Query enrollment was released");
  };
  const assertInput = (candidate: unknown): void => {
    assertCurrent();
    const key = definition.key(candidate);

    assertCurrent();

    if (key !== store.key)
      throw new TypeError("Native optimism selection is outside its enrolled query target");
  };
  const scope: NativeOptimisticQueryEnrollment = {
    owner,
    graph,
    definition,
    provider,
    cache,
    input: value.input,
    rawStore: store,
    profile: registration.profile,
    environment,
    assertCurrent,
    issues: () => {
      const issue = observation.issue();

      return issue === undefined ? [] : [issue];
    },
    assertInput,
    beginTransferExclusion(carrier, input) {
      if (!targetsNativeQuery(carrier, cache, definition, registration))
        throw new TypeError("The mutation does not cover this enrolled Query");

      assertInput(input);

      // A skipped prediction can still have a pending confirmation.
      const retire = beginQueryTransferExclusion(registration, store.key);

      return observedCarrierRegistration(carrier)
        ? observation.shareFieldsUntilRetirement(retire)
        : retire;
    },
    projectionFor(carrier) {
      assertCurrent();
      const effect = observedCarrierRegistration(carrier);

      if (
        !effect ||
        effect.cache !== cache ||
        effect.query !== definition ||
        effect.registration !== registration
      )
        throw new TypeError("The carrier does not belong to this observed query enrollment");

      return Object.freeze({
        source: store,
        lifetime,
        registration,
        assertCurrent,
        present() {
          const watch = this.watch();
          const samples = record.samples;
          const display = (samples.currentDisplay ??= signal<CheckedSampleWatch | undefined>(
            undefined,
          ));
          const remove = () => {
            if (!subscriptions.delete(remove)) return;

            samples.presentations.delete(watch);

            try {
              if (display.peek() === watch)
                display.set(samples.presentations.values().next().value);
            } finally {
              watch.release();
            }
          };

          subscriptions.add(remove);
          samples.presentations.add(watch);

          try {
            if (display.peek() === undefined) display.set(watch);

            assertCurrent();

            return remove;
          } catch (cause) {
            discardAfterClaimFailure(remove, cause);
          }
        },
        watch() {
          assertCurrent();
          const sample = observation.watchSamples(registration, record.samples, assertCurrent);
          const stop = () => {
            if (subscriptions.delete(stop)) sample.release();
          };

          subscriptions.add(stop);

          try {
            assertCurrent();
          } catch (cause) {
            discardAfterClaimFailure(stop, cause);
          }

          return { ...sample, release: stop };
        },
      });
    },
    release,
  };

  selected.releases.add(release);
  state.live.set(participating, selected);
  state.revision = {};
  rawWatchParticipations.set(view, state);

  return Object.freeze(scope);
}

/** Prepare a passive query view and native claim for one actual receiver Data input. @internal */
export type PassiveQuerySourceRole = "raw" | "bound";

function observePassiveClaimRetirement(retired: Promise<void>): void {
  void Reflect.apply(nativePromiseCatch, retired, [() => undefined]);
}

function prepareRequestRawClaim<Claim extends PassiveTransferClaim<unknown, unknown>>(
  owner: Owner,
  prepare: () => Claim,
): Claim {
  const request = physicalNativeRequestForOwner(owner);

  if (!request) return prepare();

  const ticket = acquirePhysicalNativeExecutionWork(request, false);

  beginPhysicalNativeWork(ticket);

  let claim: Claim;

  try {
    claim = prepare();
  } catch (cause) {
    // Native raw preparation releases its Store reservation and acquisition work before rethrowing.
    completePhysicalNativeWork(ticket);
    throw cause;
  }

  retainPhysicalNativeWork(ticket, claim.retired);
  return claim;
}

function prepareOwnedPassiveQuery(
  owner: Owner,
  graph: Graph,
  member: (input: unknown, options?: StoreOptions<unknown>) => QueryStore<unknown, unknown>,
  input: unknown,
  options: StoreOptions<unknown> | undefined,
  retain: (registration: RawQueryProvider) => () => void,
) {
  const request = physicalNativeRequestForOwner(owner);
  const ticket = request && acquirePhysicalNativeExecutionWork(request, false);
  const completion = Promise.withResolvers<void>();

  observePassiveClaimRetirement(completion.promise);
  let provider: RawQueryProvider | undefined;
  let closed = false;
  let delivered = false;
  let release: (() => void) | undefined;
  let claim: ScopedPassiveQueryClaim | undefined;
  const close = (): void => {
    if (closed) return;
    closed = true;
    provider?.close();
  };
  const discard = (): void => {
    const retire = release ?? close;

    try {
      claim?.discard();
    } catch (cause) {
      discardAfterClaimFailure(retire, cause);
    }

    retire();
  };

  if (ticket) beginPhysicalNativeWork(ticket);

  try {
    // Cleanup may reenter through the authored key before the SDK can return its scope.
    release = retain({ close, retired: completion.promise });
    if (closed) throw new TypeError("The passive Query provider has retired");
    claim = prepareRequestRawClaim(owner, () =>
      preparePassiveTransferClaim(graph, member, input, options, { scopedProvider: true }),
    );
    provider = claim.provider;
    const original = provider.retired;

    retainPhysicalNativeWork(ticket, original);
    void Reflect.apply(nativePromiseThen, original, [completion.resolve, completion.reject]);

    if (closed) {
      provider.close();
      throw new TypeError("The passive Query provider has retired");
    }

    const selected = claim;

    return {
      claim: selected,
      assertDelivered(): void {
        if (closed) throw new TypeError("The original passive Query caller has retired");

        // Registration occurs at delivery. Recovery may revive the same Store after collection.
        if (!delivered) {
          queryStoreLifetime(selected.store);
          delivered = true;
        }
      },
      discard,
    };
  } catch (cause) {
    if (provider === undefined) {
      completePhysicalNativeWork(ticket);
      completion.resolve();
    }

    discardAfterClaimFailure(discard, cause);
  }
}

function preparePassiveQueryRecovery(
  prepared: ReturnType<typeof prepareOwnedPassiveQuery>,
  member: (input: unknown, options?: StoreOptions<unknown>) => QueryStore<unknown, unknown>,
  input: unknown,
  options: StoreOptions<unknown> | undefined,
  assertCurrent: () => void,
) {
  const check = (): void => {
    assertCurrent();
    prepared.assertDelivered();
  };

  check();
  return prepareQueryProviderCall(member, [input, options], [], check, (identity) => {
    if (identity !== prepared.claim.storeIdentity)
      throw new TypeError("Query recovery changed the authenticated passive Store");
  });
}

function retainPassiveQueryProvider(
  owner: Owner,
  provider: RawQueryProvider,
  trackPhysical = true,
): () => void {
  const request = physicalNativeRequestForOwner(owner);

  try {
    if (!request) {
      owner.onCleanup(() => {
        provider.close();

        return provider.retired;
      });

      return provider.close;
    }

    if (trackPhysical) {
      const work = acquirePhysicalNativeExecutionWork(request, false);

      beginPhysicalNativeWork(work);
      retainPhysicalNativeWork(work, provider.retired);
    }

    owner.onCleanup(provider.close);
    return provider.close;
  } catch (cause) {
    discardAfterClaimFailure(provider.close, cause);
  }
}

function discardAfterClaimFailure(discard: () => void, cause: unknown): never {
  try {
    discard();
  } catch (cleanup) {
    throw new AggregateError(
      [cause, cleanup],
      "Passive query claim enrollment and cleanup failed",
      {
        cause,
      },
    );
  }

  throw cause;
}

function retainPassiveTransferClaim(
  owner: Owner,
  claim: PassiveTransferClaim<unknown, unknown>,
  discardPending: () => void,
): void {
  const retired = claim.retired;

  observePassiveClaimRetirement(retired);

  try {
    owner.onCleanup(() => retired);
    owner.onCleanup(discardPending);
  } catch (cause) {
    discardAfterClaimFailure(discardPending, cause);
  }
}

const receiverWatchCallers = new WeakMap<
  IssuedPreparedQueryInput,
  {
    readonly cohort: PassiveQueryObservationCohort;
    readonly epoch: number;
  }
>();

/**
 * Prepare a raw receiver query from its authentic Data call without invoking the member.
 * @internal
 */
export function preparePassiveRawQuery(
  owner: Owner,
  graph: Graph,
  callFacts: ActualQueryCallFacts,
  observationCohort?: PassiveQueryObservationCohort,
): PreparedQuerySource<unknown, unknown> {
  if (callFacts.kind !== "raw" || callFacts.owner !== owner || callFacts.registration !== undefined)
    throw new TypeError("Raw passive claims require this Owner's actual Data query call");

  const member = callFacts.member;

  if (typeof member !== "function")
    throw new TypeError("Raw passive claims require this Owner's actual Data query call");

  const input = callFacts.args[0];
  const options =
    callFacts.args.length > 1
      ? (callFacts.args[1] as StoreOptions<unknown> | undefined)
      : undefined;

  if (observationCohort !== undefined)
    assertPassiveQueryObservationCohort(observationCohort, owner);

  const prepared = prepareOwnedPassiveQuery(owner, graph, member, input, options, (provider) =>
    retainPassiveQueryProvider(owner, provider, false),
  );
  const { claim } = prepared;

  let published = false;
  let discarded = false;
  const recheck = (): void => {
    owner.assertActive();

    if (discarded)
      throw new RenderFault(
        "query-environment-expired",
        "The raw passive query claim was discarded",
      );
  };
  const assertReadable = (): void => {
    recheck();

    if (!published)
      throw new RenderFault(
        "query-environment-expired",
        "The raw passive query view is not published",
      );
  };
  let activeRecovery: ReturnType<typeof preparePassiveQueryRecovery> | undefined;
  let recoveryAttempt: object | undefined;
  const recover = (): void => {
    assertReadable();
    const attempt = {};

    recoveryAttempt = attempt;
    const assertRecovery = (): void => {
      assertReadable();

      if (recoveryAttempt !== attempt)
        throw new RenderFault("query-reset-expired", "A newer recovery superseded this Query call");
    };
    const recovery = preparePassiveQueryRecovery(prepared, member, input, options, assertRecovery);

    retainPassiveQueryProvider(owner, recovery);

    try {
      recovery.acquire();
      assertRecovery();
    } catch (cause) {
      discardAfterClaimFailure(recovery.close, cause);
    }

    const previous = activeRecovery;

    activeRecovery = recovery;
    previous?.close();
  };
  const discard = (): void => {
    if (published || discarded) return;

    discarded = true;

    prepared.discard();
  };

  retainPassiveTransferClaim(owner, claim, discard);

  if (observationCohort !== undefined) {
    try {
      retainPassiveQueryObservationCleanup(observationCohort, owner, discard);
    } catch (cause) {
      try {
        discard();
      } catch (cleanup) {
        throw new AggregateError(
          [cause, cleanup],
          "Raw passive query cohort registration and claim cleanup failed",
          { cause },
        );
      }

      throw cause;
    }
  }

  const passivePreparation: PreparedPassiveQueryPreparation = Object.freeze({
    claim,
    input,
    preparedInput: undefined,
    retired: claim.retired,
    prepareSourceClaim: (role: PassiveQuerySourceRole): PassiveTransferClaim<unknown, unknown> => {
      if (role !== "raw") throw new TypeError("Raw Data query claims do not have a bound source");

      return claim;
    },
    recheck,
    assertReadable,
    publish: (): void => {
      published = true;
    },
    discard,
  });

  owner.onRelease(passivePreparation.discard);

  return {
    store: claim.store,
    passivePreparation,
    recover,
    assertCurrent: assertReadable,
  };
}

/** Acquire or prepare a dormant claim from the checked registered raw caller. @internal */
export function prepareRegisteredRawQuery(
  prepared: IssuedPreparedQueryInput,
  passive: boolean,
  observationCohort?: PassiveQueryObservationCohort,
  progress: readonly QueryProgressCohortEntry<unknown, unknown>[] = [],
  assertPreparationCurrent?: () => void,
): PreparedQuerySource<unknown, unknown> {
  const record = issuedPreparedQueryInputs.get(prepared);

  if (
    !record ||
    record.preparation.sourceRole !== "raw" ||
    record.preparation.callFacts?.sourceRole !== "raw" ||
    nativeQueryRegistration(record.definition) !== record.registration
  )
    throw new TypeError("A raw Query requires its original checked registration and input");

  const { owner, graph, environment, options, raw, value } = record;
  const registration = record.registration;
  const schema = registration.profile.output;
  const rawWatch = registration.observation
    ? nativeRawQueryRegistration(record.definition)
    : undefined;
  const watchCohort = passive && rawWatch ? observationCohort : undefined;

  if (registration.observation && !rawWatch)
    throw new TypeError("The raw Query lost its registered Watch");

  if (passive && rawWatch) {
    const retained = receiverWatchCallers.get(prepared);

    if (
      !watchCohort ||
      retained?.cohort !== watchCohort ||
      retained.epoch !== graph.resetVersion.peek()
    )
      throw new TypeError("A passive primary Watch requires its original receiver cohort");

    assertPassiveQueryObservationCohort(watchCohort, owner);
  }

  const lifetimes = options?.abortSignal
    ? [environment.lifetime, options.abortSignal]
    : [environment.lifetime];
  const assertAuthority = (): void => {
    assertQueryEnvironment(owner, environment);

    if (currentDataBindingEnvironment(owner.context) !== environment)
      throw new RenderFault("query-environment-expired", "The raw Query Data environment changed");

    if (options?.abortSignal?.aborted) throw options.abortSignal.reason;
  };

  assertAuthority();
  const pool = rawQueryPool(graph, environment);
  const assertPending = (): void => {
    assertAuthority();
    pool.assertCurrent();
  };
  const original = passive ? raw.prepareClaim(pool, assertPending) : undefined;

  const assertLiveAcquisition = (): void => {
    assertPreparationCurrent?.();
    assertPending();
  };
  const live =
    original === undefined
      ? raw.acquire(pool, assertLiveAcquisition, undefined, progress)
      : undefined;
  const store = original?.claim.store ?? live!.store;
  const admittedIdentity = original?.claim.storeIdentity ?? live!.storeIdentity;
  let lifetime = live?.lifetime;
  let activeCaller = store;
  const watchChange = rawWatch ? signal(0) : undefined;
  let completion: ReturnType<typeof pool.trackCompletion> | undefined;

  let stopped = false;
  const completionFailures: unknown[] = [];
  const registered: AbortSignal[] = [];

  const stopOnAbort = (): void => {
    if (stopped) return;

    stopped = true;
    const prior = completion;

    completion = undefined;

    try {
      prior?.stop();
    } catch (cause) {
      completionFailures.push(cause);
    }

    for (const item of registered) {
      try {
        item.removeEventListener("abort", stopOnAbort);
      } catch (cause) {
        completionFailures.push(cause);
      }
    }

    registered.length = 0;
  };

  const stopCompletion = (): void => {
    stopOnAbort();
    const failures = completionFailures.splice(0);

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Query completion cleanup failed", { cause: failures[0] });
  };

  let priorRecovery: (() => void) | undefined;
  let currentRecovery: object | undefined;
  let published = original === undefined;
  let discarded = false;
  let observation: ReturnType<typeof joinRegisteredRawWatch> | undefined;
  let issueWatch: ReturnType<typeof signal<PrimaryWatch | undefined>> | undefined;
  let watchLifetime: QueryStoreLifetime | undefined;
  let dormant: ReturnType<typeof prepareDormantRawWatch> | undefined;
  const originalVersion = graph.resetVersion.peek();
  const recheck = (): void => {
    assertPending();

    if (discarded || published)
      throw new RenderFault(
        "query-environment-expired",
        "The raw Query reservation is no longer pending",
      );

    if (watchCohort) assertPendingRawWatchCohort(watchCohort, owner);
  };
  const assertReadable = (): void => {
    assertAuthority();

    if (!published)
      throw new RenderFault("query-environment-expired", "The raw Query has not been published");
  };
  const readLifetime = (): QueryStoreLifetime => (lifetime ??= queryStoreLifetime(store));
  let target: ReturnType<typeof retainTransferTarget> | undefined;
  let released = false;
  const releaseTransferReader = (): void => {
    released = true;
    target?.release();
  };
  const primaryWatch = rawWatch
    ? Object.freeze({
        prepareTransferCheck() {
          if (discarded || released)
            throw new RenderFault("resume-source", "The observed Query was released");

          target ??= retainTransferTarget(registration, store.key);
          const { current } = target;
          const revision = current.revision;
          const check = () => {
            if (released || discarded || current.pending.size || current.revision !== revision)
              throw new RenderFault(
                "resume-source",
                "The observed Query has unresolved or changed mutation work",
              );
          };

          check();

          return check;
        },
        recheck(): void {
          if (!published) {
            recheck();

            return;
          }

          assertReadable();
          if (!observation) throw new TypeError("The primary Query Watch is unavailable");
          observation.assertCaptureAuthority();
        },
      })
    : undefined;
  const ownsGraphWork = rawWatch !== undefined && hasPhysicalNativeGraph(graph);
  const watchOwner = () => {
    let retired = false;
    let remove: (() => void) | undefined;

    return {
      attach(watch: PrimaryWatch, current: QueryStoreLifetime): void {
        if (retired || remove) throw new TypeError("The raw Query Watch cannot be enrolled twice");

        remove = retainPrimaryAcquisition(
          prepared,
          store,
          admittedIdentity,
          watch,
          current,
          () => (result ? result.ready() : store.ready),
          assertReadable,
        );
      },
      retire(): void {
        retired = true;
        remove?.();
      },
    };
  };
  const initialWatch = watchOwner();
  const joinWatch = (
    binding: ReturnType<typeof watchOwner>,
    source: QueryStore<unknown, unknown>,
    sourceLifetime: QueryStoreLifetime,
    activePool: typeof pool,
  ) => {
    if (!rawWatch) return undefined;

    return joinRegisteredRawWatch(
      owner,
      graph,
      source,
      sourceLifetime,
      admittedIdentity,
      rawWatch,
      value.input,
      environment,
      () => {
        assertReadable();
        activePool.assertCurrent();
      },
      lifetimes,
      (completion) => activePool.retainObservation(owner, completion),
      ownsGraphWork,
      binding.retire,
      undefined,
      schema ? registration : undefined,
    );
  };
  const closePriorRecovery = (close?: () => void): void => {
    try {
      close?.();
    } finally {
      if (issueWatch && issueWatch.peek() !== observation) issueWatch.set(observation);
    }
  };
  const acquireAgain = (force?: ExplicitRefresh): Promise<void> | undefined => {
    assertReadable();
    const attempt = {};
    const version = graph.resetVersion.peek();

    currentRecovery = attempt;
    const currentPool = rawQueryPool(graph, environment);
    const check = (): void => {
      assertReadable();
      currentPool.assertCurrent();

      if (currentRecovery !== attempt || graph.resetVersion.peek() !== version)
        throw new RenderFault("query-reset-expired", "A newer recovery superseded this Query call");
    };
    const acquire = (): {
      store: QueryStore<unknown, unknown>;
      lifetime: QueryStoreLifetime;
      close: () => void;
      refresh?: Promise<void>;
    } => {
      if (force || original === undefined || version !== originalVersion)
        return raw.acquire(currentPool, check, admittedIdentity, [], force);

      const provider = preparePassiveQueryRecovery(
        original,
        raw.member,
        value.input,
        options,
        check,
      );
      const close = currentPool.retainProvider(owner, provider);

      try {
        const recovered = provider.acquire();

        check();
        const result = queryStoreLifetime(recovered);

        if (!result.isCurrent())
          throw new RenderFault("query-reset-expired", "The recovered raw Query Store was retired");

        return { store: recovered, lifetime: result, close };
      } catch (cause) {
        discardAfterClaimFailure(close, cause);
      }
    };
    const recovered = acquire();
    const old = priorRecovery;

    if (rawWatch && !watchLifetime?.isCurrent()) {
      let replacement: typeof observation;

      try {
        const restoring = watchOwner();

        replacement = joinWatch(restoring, recovered.store, recovered.lifetime, currentPool);
        check();
        if (replacement) restoring.attach(replacement, recovered.lifetime);
      } catch (cause) {
        discardAfterClaimFailure(() => {
          try {
            replacement?.release();
          } finally {
            recovered.close();
          }
        }, cause);
      }

      const stale = observation;

      observation = replacement;
      watchLifetime = recovered.lifetime;
      stale?.release();
    }

    const priorCompletion = completion;

    activeCaller = recovered.store;
    lifetime = recovered.lifetime;
    priorRecovery = recovered.close;

    try {
      if (schema)
        completion = currentPool.trackCompletion(
          admittedIdentity,
          recovered.store,
          recovered.lifetime,
        );
    } finally {
      try {
        priorCompletion?.stop();
      } finally {
        closePriorRecovery(old);
      }
    }

    if (force) check();

    if (watchChange) {
      watchChange.set(watchChange.peek() + 1);
      check();
    }

    return recovered.refresh;
  };
  const recover = (): void => {
    acquireAgain();
  };
  const discard = (): void => {
    if (published || discarded) return;

    discarded = true;
    releaseTransferReader();

    try {
      dormant?.forget();
    } finally {
      original?.discard();
    }
  };
  const releaseSources = (): void => {
    releaseTransferReader();

    try {
      observation?.release();
    } finally {
      try {
        priorRecovery?.();
      } finally {
        if (live) live.close();
        else discard();
      }
    }
  };

  const release = (): void => {
    try {
      stopCompletion();
    } finally {
      releaseSources();
    }
  };

  try {
    if (primaryWatch) owner.onRelease(releaseTransferReader);

    if (schema) {
      owner.onRelease(stopCompletion);

      for (const item of lifetimes) {
        let added = false;

        try {
          item.addEventListener("abort", stopOnAbort, { once: true });
          added = true;
          assertLiveAcquisition();
        } catch (cause) {
          if (!stopped) {
            registered.push(item);
            throw cause;
          }

          // Abort can settle preparation before the authored registration returns.
          // The Owner must still receive any failure from detaching this late listener.
          try {
            item.removeEventListener("abort", stopOnAbort);
          } catch (cleanup) {
            completionFailures.push(cleanup);
          }

          if (!added || completionFailures.length) completionFailures.unshift(cause);
          throw cause;
        }

        registered.push(item);
      }

      if (live) completion = pool.trackCompletion(admittedIdentity, store, live.lifetime);
    }

    if (original) {
      if (rawWatch && watchCohort) {
        dormant = prepareDormantRawWatch(
          owner,
          graph,
          original.claim,
          admittedIdentity,
          rawWatch,
          value.input,
          environment,
          assertPending,
          lifetimes,
          (completion) => pool.retainObservation(owner, completion),
          ownsGraphWork,
          initialWatch.retire,
          schema ? registration : undefined,
        );
        retainPassiveQueryObservationCleanup(watchCohort, owner, discard);
      }

      retainPassiveTransferClaim(owner, original.claim, discard);
      owner.onRelease(discard);
    } else if (live && rawWatch) {
      observation = joinWatch(initialWatch, store, live.lifetime, pool);
      watchLifetime = live.lifetime;
      assertReadable();

      if (observation) initialWatch.attach(observation, watchLifetime);
    }
  } catch (cause) {
    // A synchronous abort already delivered its own reason to the Query. Leave
    // listener failures on the registered Owner release if it is still pending.
    discardAfterClaimFailure(stopped && !owner.signal.aborted ? releaseSources : release, cause);
  }

  if (schema) sampleCaller.set(readLifetime, () => activeCaller);

  const result =
    schema &&
    createPreparedQueryResult(
      owner,
      graph,
      store,
      schema,
      assertReadable,
      lifetimes,
      readLifetime,
      (completion) => {
        assertReadable();
        rawQueryPool(graph, environment).retainValidation(owner, completion);
      },
      () => completion?.read(),
      rawWatch ? (input) => observation?.validatedValue(input) : undefined,
      (input) => observation?.prepareSampleCheck(input),
      rawWatch ? (input) => observation?.retainedEdit(input) : undefined,
    );

  if (rawWatch) {
    watchRefresh.set(recover, {
      owner,
      graph,
      store,
      current() {
        watchChange?.get();
        return activeCaller;
      },
      run(operation) {
        assertReadable();

        if (released || !watchLifetime)
          throw new RenderFault("query-reset-expired", "The Watch has no delivered caller");

        if (readLifetime().isCurrent()) return activeCaller.revalidate(operation);

        const refresh = acquireAgain({ options: operation });

        if (refresh === undefined)
          throw new TypeError("An explicit Watch refresh lost its own request");

        return refresh;
      },
    });
  }

  return {
    store,
    ...(result ? { result } : {}),
    ...(primaryWatch
      ? {
          primaryWatch,
          readProjection: () => {
            if (!registration.observation?.watchSamples) return undefined;

            const samples = record.samples;
            const current = (samples.currentDisplay ??= signal<CheckedSampleWatch | undefined>(
              undefined,
            ));
            const watch = current.get();

            if (!watch) return undefined;

            assertReadable();
            const state = watch.read();

            if (state.kind === "failed") return { kind: "failed" as const, reason: state.cause };
            if (state.kind === "waiting") return { kind: "validating" as const };
            if (state.kind === "closed") return undefined;

            state.sample.assertCurrent();
            const value = state.sample.completed;

            return value.kind === "complete"
              ? { kind: "value" as const, value: value.value }
              : { kind: "empty" as const };
          },
          observationIssue: () => {
            issueWatch ??= signal(observation);

            return issueWatch.get()?.issue();
          },
        }
      : {}),
    recover,
    assertCurrent: assertReadable,
    release,
    ...(original === undefined
      ? {}
      : {
          passivePreparation: {
            claim: original.claim,
            input: value.input,
            preparedInput: value,
            retired: original.claim.retired,
            prepareSourceClaim(role: PassiveQuerySourceRole) {
              recheck();

              if (role !== "raw")
                throw new TypeError("The registered raw Query has no bound Store");

              return original.claim;
            },
            recheck,
            assertReadable,
            publish() {
              dormant?.publish();
              published = true;
            },
            activate() {
              if (schema) {
                if (watchCohort) assertRawWatchDeliveryReturned(watchCohort, owner);
                assertReadable();
                completion = pool.trackCompletion(admittedIdentity, store, readLifetime());
              }

              if (!dormant || !watchCohort) return;

              try {
                assertRawWatchDeliveryReturned(watchCohort, owner);
                watchLifetime = readLifetime();
                observation = dormant.attach(watchLifetime);
                initialWatch.attach(observation, watchLifetime);
              } catch (cause) {
                dormant.forget();
                discardAfterClaimFailure(() => observation?.release(), cause);
              }

              issueWatch?.set(observation);
            },
            discard,
          } satisfies PreparedPassiveQueryPreparation,
        }),
  };
}
