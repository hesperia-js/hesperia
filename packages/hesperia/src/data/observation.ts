import { afterPropagation, observeQueryCommits, signal, subscribe } from "aeolia";
import {
  predictionEditReceipt,
  prepareQueryPrediction,
  publishObservedQueryValue,
  type QueryPrediction,
} from "aeolia/contract";
import { batch } from "aeolia/reactive";
import type {
  Graph,
  PassiveTransferClaim,
  QueryCommitSnapshot,
  QueryStore,
  QueryStoreLifetime,
} from "aeolia";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { RenderFault, registerOwnerResourceLifecycle, type Owner } from "../runtime/owner.ts";
import type {
  MappedObservation,
  NativeQuerySample,
  RegisteredNativeQuery,
} from "./native-observation.ts";
import { requireOperationValue } from "../validation/operation.ts";
import type { ObservationIssue } from "./types.ts";
import {
  acquirePhysicalNativeWork,
  completePhysicalNativeWork,
  failPhysicalNativeWork,
  nativePromiseBrand,
  recordPhysicalNativeWorkCleanupFailure,
  retainPhysicalNativeWork,
  type PhysicalNativeWork,
} from "../runtime/retirement.ts";

import { observationReporter, type DataBindingEnvironment } from "./environment.ts";
import { mergeObservedFields, sameObservedField } from "./observation-fields.ts";

export interface ValidatedRawWatchSample {
  readonly input: unknown;
  readonly value: unknown;
  readonly isCurrent: () => boolean;
}

interface RawWatch {
  readonly outputRegistration?: RegisteredNativeQuery;
  readonly validated: ReturnType<typeof signal<ValidatedRawWatchSample | undefined>>;
  baseRevision?: ReturnType<typeof signal<number>>;
  readonly registration: RegisteredNativeQuery;
  readonly environment: Pick<DataBindingEnvironment, "application" | "security">;
  readonly lifetime: QueryStoreLifetime;
  readonly issue: ReturnType<typeof signal<ObservationIssue | undefined>>;
  readonly diagnostic: (cause: unknown) => void;
  resource?: Resource | undefined;
}
const rawWatches = new WeakMap<Graph, WeakMap<object, RawWatch>>();

interface Membership {
  store?: QueryStore<unknown, unknown> | undefined;
  prediction?: CallerPrediction | undefined;
  readonly owner: Owner;
  readonly guard: () => void;
  activity?: MembershipActivity | undefined;
  released: boolean;
}

interface MembershipActivity {
  checking?: { readonly receipt: object; pending: number };
  witness?: {
    readonly activation: Activation;
    readonly token: object;
  };
}

interface NativeObservationOriginal {
  state: "invoking" | "pending" | "settled";
  // Keep mapper, validator, or stop results alive until their original work settles.
  original?: unknown;
}

interface Activation {
  visible?: VisibleSample | undefined;
  providerBase?: {
    readonly value: unknown;
    readonly retainedEdit?: {
      readonly input: unknown;
      readonly isCurrent: () => boolean;
    };
    readonly publication?: {
      readonly sequence: number;
      readonly input: unknown;
      readonly isCurrent: () => boolean;
    };
  };
  partialBase?: { readonly value: unknown };
  stopped: boolean;
  stopAssigned: boolean;
  stopCalled: boolean;
  stop?: () => void | Promise<void>;
  physical?: PhysicalNativeWork;
}

export type QuerySampleState<T = CheckedQuerySample> =
  | { readonly kind: "waiting" }
  | { readonly kind: "settled"; readonly sample: T }
  | { readonly kind: "failed"; readonly cause: unknown }
  | { readonly kind: "closed" };

export interface CheckedSampleWatch {
  readonly read: () => QuerySampleState;
  readonly release: () => void;
  readonly retired: Promise<void>;
}

type ReadCheckedSample = (assertMember: () => void) => QuerySampleState;

interface Resource {
  sharedWriters?: Set<object>;
  latestWriter?: object;
  sampleState?: ReturnType<typeof signal<QuerySampleState<ReadCheckedSample>>>;
  pendingSample?: {
    readonly sequence: number;
    readonly state: QuerySampleState<ReadCheckedSample>;
  };
  readonly raw: RawWatch;
  processingDiagnostic?: number;
  readonly graph: Graph;
  readonly store: QueryStore<unknown, unknown>;
  readonly registration: RegisteredNativeQuery;
  readonly input: unknown;
  readonly version: number;
  members: Set<Membership>;
  stopAuthority?: () => void;
  activation?: Activation;
  terminal: boolean;
  retired: boolean;
  sequence: number;
  readonly originals: Set<NativeObservationOriginal>;
  readonly cleanupFailures: unknown[];
  readonly closeCompletion: Promise<void>;
  readonly resolveClose: () => void;
  readonly rejectClose: (cause: unknown) => void;
  readonly propagateFailures: boolean;
  closeSettled: boolean;
  retireInProgress: boolean;
}

const nativePromiseThen = Promise.prototype.then;
const nativeApply = Reflect.apply;

function createObservationResource(
  graph: Graph,
  store: QueryStore<unknown, unknown>,
  registration: RegisteredNativeQuery,
  input: unknown,
  version: number,
  raw: RawWatch,
  propagateFailures: boolean,
): Resource {
  let resolveClose!: () => void;
  let rejectClose!: (cause: unknown) => void;
  const closeCompletion = new Promise<void>((resolve, reject) => {
    resolveClose = resolve;
    rejectClose = reject;
  });

  closeCompletion.catch(() => undefined);

  return {
    graph,
    store,
    registration,
    input,
    version,
    members: new Set(),
    raw,
    terminal: false,
    retired: false,
    sequence: 0,
    originals: new Set(),
    cleanupFailures: [],
    closeCompletion,
    resolveClose,
    rejectClose,
    propagateFailures,
    closeSettled: false,
    retireInProgress: false,
  };
}

function finishResourceClose(resource: Resource): void {
  if (
    !resource.retired ||
    resource.retireInProgress ||
    resource.originals.size > 0 ||
    resource.closeSettled
  )
    return;

  resource.closeSettled = true;

  if (resource.propagateFailures && resource.cleanupFailures.length === 1)
    resource.rejectClose(resource.cleanupFailures[0]);
  else if (resource.propagateFailures && resource.cleanupFailures.length > 1)
    resource.rejectClose(
      new AggregateError(resource.cleanupFailures, "Native query observation retirement failed"),
    );
  else resource.resolveClose();
}

function reserveObservationOriginal(resource: Resource): NativeObservationOriginal {
  const original: NativeObservationOriginal = {
    state: "invoking",
  };

  resource.originals.add(original);

  return original;
}

function completeObservationOriginal(
  resource: Resource,
  original: NativeObservationOriginal,
): void {
  if (original.state === "settled") return;

  original.state = "settled";
  resource.originals.delete(original);
  finishResourceClose(resource);
}

function failObservationOriginal(
  resource: Resource,
  original: NativeObservationOriginal,
  reason: unknown,
): void {
  if (original.state === "settled") return;

  original.state = "settled";

  if (resource.propagateFailures) resource.cleanupFailures.push(reason);

  resource.originals.delete(original);
  finishResourceClose(resource);
}

function observeAdoptedOriginal(
  resource: Resource,
  original: NativeObservationOriginal,
  raw: unknown,
  completion: Promise<unknown>,
): void {
  original.original = raw;
  original.state = "pending";

  try {
    void completion
      .then(
        () => completeObservationOriginal(resource, original),
        () => completeObservationOriginal(resource, original),
      )
      .catch((reason: unknown) => failObservationOriginal(resource, original, reason));
  } catch (reason) {
    failObservationOriginal(resource, original, reason);
  }
}

function observeStopOriginal(
  resource: Resource,
  original: NativeObservationOriginal,
  raw: unknown,
): void {
  original.original = raw;

  const promiseBrand = nativePromiseBrand;

  if (promiseBrand !== undefined && !promiseBrand(raw)) {
    if (resource.propagateFailures)
      failObservationOriginal(
        resource,
        original,
        new TypeError(
          "A native query stop must return its actual native Promise or a synchronous value",
        ),
      );
    else completeObservationOriginal(resource, original);

    return;
  }

  original.state = "pending";

  // The captured native then method validates the receiver when the browser leaf lacks the Node brand helper.
  try {
    nativeApply(nativePromiseThen, raw, [
      () => completeObservationOriginal(resource, original),
      (reason: unknown) =>
        resource.propagateFailures
          ? failObservationOriginal(resource, original, reason)
          : completeObservationOriginal(resource, original),
    ]);
  } catch (reason) {
    failObservationOriginal(resource, original, reason);
  }
}

function issueOf(resource: Resource): ObservationIssue | undefined {
  const { lifetime } = resource.raw;

  return lifetime.active.get() && lifetime.isCurrent() ? resource.raw.issue.get() : undefined;
}

function report(resource: Resource, cause: unknown): void {
  try {
    resource.raw.diagnostic(cause);
  } catch {
    // Native continuation reporting owns hook failures.
  }
}

function stopActivation(resource: Resource): void {
  const activation = resource.activation;

  if (!activation) return;

  activation.stopped = true;
  resource.activation = undefined;
  resource.sequence++;

  try {
    if (activation.visible)
      batch(() => {
        for (const member of resource.members) {
          if (resource.activation) return;

          try {
            setPrediction(member, undefined);
          } catch (cause) {
            report(resource, cause);
          }
        }
      });
  } catch (cause) {
    report(resource, cause);
  } finally {
    releaseStop(resource, activation);

    if (resource.sampleState && !resource.activation && !resource.retired && !resource.terminal) {
      try {
        resource.sampleState.set({ kind: "waiting" });
      } catch (cause) {
        report(resource, cause);
      }
    }
  }
}

function releaseStop(resource: Resource, activation: Activation): void {
  if (!activation.stopped || !activation.stopAssigned || activation.stopCalled) return;

  activation.stopCalled = true;
  const original = reserveObservationOriginal(resource);

  try {
    const cleanup = activation.stop?.();

    original.original = cleanup;

    if (cleanup === null || (typeof cleanup !== "object" && typeof cleanup !== "function")) {
      completePhysicalNativeWork(activation.physical);
      completeObservationOriginal(resource, original);
    } else {
      retainPhysicalNativeWork(activation.physical, cleanup, (cause) => report(resource, cause));
      observeStopOriginal(resource, original, cleanup);
    }
  } catch (cause) {
    recordPhysicalNativeWorkCleanupFailure(activation.physical, cause);
    completePhysicalNativeWork(activation.physical);
    failObservationOriginal(resource, original, cause);

    report(resource, cause);
  }
}

function retire(resource: Resource): void {
  if (resource.retired) return;

  resource.retired = true;
  resource.retireInProgress = true;

  stopActivation(resource);

  if (resource.raw.resource === resource) resource.raw.resource = undefined;

  const stopAuthority = resource.stopAuthority;

  resource.stopAuthority = undefined;

  try {
    stopAuthority?.();
  } catch (cause) {
    report(resource, cause);
  }

  resource.retireInProgress = false;
  finishResourceClose(resource);

  if (resource.sampleState) {
    try {
      resource.sampleState.set({ kind: "closed" });
    } catch (cause) {
      report(resource, cause);
    }
  }
}

function publisherCurrent(resource: Resource): boolean {
  return resource.raw.lifetime.isCurrent();
}

function currentActivation(resource: Resource, activation: Activation, sequence: number): boolean {
  return (
    !resource.retired &&
    !resource.terminal &&
    resource.activation === activation &&
    !activation.stopped &&
    sequence === resource.sequence &&
    resource.version === resource.graph.resetVersion.get() &&
    publisherCurrent(resource)
  );
}

function currentMember(resource: Resource, member: Membership): boolean {
  return (
    resource.members.has(member) &&
    member.activity !== undefined &&
    !member.released &&
    member.owner.isCommitted()
  );
}

// A normalized refresh can reach a document on a different Graph. A newer
// edit may replace that exact publication while its own check is outstanding.
// This receipt describes Store currency only. It cannot settle an execution.
function replacesPendingSample(resource: Resource, activation: Activation): boolean {
  const receipt = activation.providerBase?.publication;

  if (!receipt || receipt.sequence + 1 !== resource.sequence || !receipt.isCurrent()) return false;

  for (const member of resource.members) {
    if (member.activity?.checking?.receipt === receipt && currentMember(resource, member))
      return true;
  }

  return false;
}

function eligible(resource: Resource, activation: Activation, sequence: number): boolean {
  if (!currentActivation(resource, activation, sequence)) return false;

  for (const member of resource.members) {
    const activity = member.activity;

    if (!currentMember(resource, member)) continue;

    try {
      member.guard();
    } catch {
      if (!currentActivation(resource, activation, sequence)) return false;

      // Another compatible owner may still authorize this shared activation.
      continue;
    }

    if (!currentActivation(resource, activation, sequence)) return false;
    if (member.activity === activity && currentMember(resource, member)) return true;
  }

  return false;
}

function scheduleRawPublication(
  resource: Resource,
  activation: Activation,
  sequence: number,
  write: () => void,
  schedule: (publish: () => void) => void = afterPropagation,
): void {
  try {
    schedule(() => {
      if (!eligible(resource, activation, sequence)) return;

      try {
        write();
      } catch (failure) {
        report(resource, failure);
      }
    });
  } catch (deliveryFailure) {
    // The outer propagation can fail after the batch has already committed.
    report(resource, deliveryFailure);
  }
}

function rejectProcessing(
  resource: Resource,
  activation: Activation,
  sequence: number,
  phase: "mapping" | "validation",
  cause: unknown,
  retry?: () => boolean,
): void {
  if (!eligible(resource, activation, sequence)) return;

  const issue = Object.freeze({ kind: "processing", phase, cause } as const);

  scheduleRawPublication(resource, activation, sequence, () => {
    if (resource.processingDiagnostic === sequence || retry?.()) return;

    resource.processingDiagnostic = sequence;

    try {
      resource.raw.issue.set(issue);
    } finally {
      report(resource, cause);
    }
  });
}

// A displayed Store can include predictions. Only the original committed
// snapshot is eligible to contribute independent fields to a cache write.
function committedSnapshot(resource: Resource): QueryCommitSnapshot<unknown> | undefined {
  let observed: QueryCommitSnapshot<unknown> | undefined;
  const stop = observeQueryCommits(resource.store, (snapshot) => {
    observed = snapshot;
  });

  stop();

  return observed;
}

interface WatchCandidate {
  readonly base: QueryCommitSnapshot<unknown>;
  readonly value: unknown;
}

function validateCandidate(
  resource: Resource,
  activation: Activation,
  sequence: number,
  mapped: MappedObservation,
  pending?: WatchCandidate,
): void {
  if (!eligible(resource, activation, sequence)) return;

  if (mapped.kind === "incomplete") {
    // The first mutation may fill the missing field. Keep the other cache
    // fields for comparison only, without publishing an incomplete result.
    if (!activation.providerBase && mapped.partial !== undefined)
      activation.partialBase = { value: mapped.partial };

    const revision = resource.raw.baseRevision;

    if (revision)
      scheduleRawPublication(resource, activation, sequence, () =>
        revision.set(revision.peek() + 1),
      );

    return;
  }

  const previous =
    activation.providerBase ?? (mapped.confirmedPaths?.length ? activation.partialBase : undefined);

  if (mapped.supersedesExecution && previous && sameObservedField(previous.value, mapped.value))
    return;

  const shared = pending !== undefined || !!resource.sharedWriters?.size;
  const writer = resource.latestWriter;
  const checked = resource.registration.observation?.watchSamples;
  const base = pending?.base ?? (checked ? committedSnapshot(resource) : undefined);

  if (checked && !base) return;

  const confirmedValue = () =>
    previous && base?.hasValue
      ? mergeObservedFields(
          previous.value,
          mapped.value,
          base.value,
          "provider",
          mapped.confirmedPaths,
        )
      : mapped.value;
  const candidate = pending ? pending.value : shared ? confirmedValue() : mapped.value;
  const sameBase = (): boolean => {
    if (!shared) return writer === resource.latestWriter;
    if (!base) return false;

    const live = committedSnapshot(resource);

    return (
      !!live &&
      live.hasValue === base.hasValue &&
      (!live.hasValue || (base.hasValue && Object.is(live.value, base.value)))
    );
  };
  const revalidate = (): void => {
    if (!base || !eligible(resource, activation, sequence)) return;

    const live = committedSnapshot(resource);

    if (!live) return;

    // A later edit can arrive while the schema is pending. Apply that edit
    // over the candidate and validate the resulting value before publication.
    const confirmed = shared ? candidate : confirmedValue();
    let value = confirmed;

    if (live.hasValue)
      value = base.hasValue
        ? mergeObservedFields(base.value, confirmed, live.value, "store")
        : live.value;

    validateCandidate(resource, activation, sequence, mapped, { base: live, value });
  };
  const progress = mapped.supersedesExecution && resource.store.progress.peek();
  const replacesRequest =
    progress?.status === "active" && mapped.supersedesExecution === progress.execution;

  // An application boundary and a live shared writer coordinate delivery.
  // A replacement may also supersede an exact request or the prior checked
  // publication. Only the selected Store can replace the request's value.
  const coordinated =
    checked &&
    !pending &&
    (mapped.rawPublication ||
      resource.sharedWriters?.size ||
      replacesRequest ||
      replacesPendingSample(resource, activation)) &&
    (!shared || sameObservedField(candidate, mapped.value));
  let deferred = false;
  const publish = (value: unknown, validated?: { readonly value: unknown }): void => {
    if (!eligible(resource, activation, sequence)) return;

    const raw = resource.raw;

    const write = () => {
      const current = (): boolean => eligible(resource, activation, sequence);
      const live = resource.store.progress.peek();
      const execution =
        live.status === "active" && mapped.supersedesExecution === live.execution
          ? live.execution
          : undefined;
      const publication = publishObservedQueryValue(
        resource.store,
        value,
        () => current() && sameBase(),
        execution,
      );

      if (!publication) {
        if (current() && !sameBase()) revalidate();

        return;
      }

      if (current() && publication.isLatestWrite()) {
        if (resource.registration.observation?.watchSamples) {
          activation.providerBase = {
            value: mapped.value,
            ...(execution !== undefined
              ? { retainedEdit: { input: value, isCurrent: publication.isCurrent } }
              : {}),
            ...(mapped.rawPublication && mapped.refreshPublication && !validated
              ? { publication: { sequence, input: value, isCurrent: publication.isCurrent } }
              : {}),
          };
          delete activation.partialBase;
        }

        raw.issue.set(undefined);

        if (validated && publication.isCurrent())
          raw.validated.set({
            input: value,
            value: validated.value,
            isCurrent: publication.isCurrent,
          });

        const revision = raw.baseRevision;

        if (revision) revision.set(revision.peek() + 1);
      }
    };
    const schedule =
      !deferred &&
      checked &&
      (resource.sharedWriters?.size || coordinated || mapped.supersedesExecution)
        ? batch
        : afterPropagation;

    scheduleRawPublication(resource, activation, sequence, write, schedule);
  };

  // Validate the actual merged candidate before commitment. An ordinary edit
  // also stays behind the schema unless this delivery requires raw agreement.
  const validateOutput = coordinated
    ? undefined
    : (resource.raw.outputRegistration?.validateOutput ?? resource.registration.validateOutput);

  if (!eligible(resource, activation, sequence)) return;

  if (validateOutput === undefined) {
    publish(candidate);

    return;
  }

  const reject = (cause: unknown): void =>
    rejectProcessing(resource, activation, sequence, "validation", cause, () => {
      if (sameBase()) return false;

      revalidate();

      return true;
    });
  const accept = (settled: StandardSchemaV1.Result<unknown>): void => {
    if (!eligible(resource, activation, sequence)) return;

    try {
      const issues = settled.issues;

      if (!eligible(resource, activation, sequence)) return;

      if (issues !== undefined) {
        const issue = Object.freeze({ kind: "schema", issues } as const);

        scheduleRawPublication(resource, activation, sequence, () => {
          if (sameBase()) resource.raw.issue.set(issue);
          else revalidate();
        });
      } else publish(candidate, { value: settled.value });
    } catch (cause) {
      reject(cause);
    }
  };

  const physical = acquirePhysicalNativeWork(resource.graph);
  const original = reserveObservationOriginal(resource);
  let returned: { readonly value: unknown } | undefined;
  let assigned = false;

  try {
    const result = validateOutput(candidate);

    returned = { value: result };
    original.original = result;

    if (isPromiseLike(result)) {
      deferred = true;
      retainPhysicalNativeWork(physical, result);
      const completion = Promise.resolve(result);
      const processed = completion.then(accept, reject);
      const settled = processed.catch((cause: unknown) => report(resource, cause));

      observeAdoptedOriginal(resource, original, result, settled);
      assigned = true;
    } else {
      completePhysicalNativeWork(physical);
      completeObservationOriginal(resource, original);
      assigned = true;

      accept(result);
    }
  } catch (cause) {
    if (!assigned) {
      if (returned) {
        retainPhysicalNativeWork(physical, returned.value);
        failObservationOriginal(resource, original, cause);
      } else {
        completePhysicalNativeWork(physical);
        completeObservationOriginal(resource, original);
      }
    }

    reject(cause);
  }
}

interface VisibleSample {
  readonly base: unknown;
  readonly visible: unknown;
}

interface CallerPrediction {
  readonly handle: QueryPrediction;
  readonly samples: Map<string, VisibleSample>;
  readonly revision: bigint;
}

function withdrawPrediction(member: Membership, current: CallerPrediction): void {
  const witness = predictionEditReceipt();

  try {
    const status = current.handle.remove(current.revision, witness);

    if (status === "refused") throw new TypeError("The current Query prediction refused removal");
    if (status === "unavailable" && member.prediction === current) member.prediction = undefined;
  } finally {
    if (member.prediction === current && witness.installed) member.prediction = undefined;
  }
}

// Apollo has one physical Watch per resource, but each native acquisition has
// its own provider scope. Losing the first caller must not retract a sibling.
function setPrediction(member: Membership, sample: VisibleSample | undefined): void {
  const current = member.prediction;
  const store = member.store;

  if (!sample) {
    if (current) withdrawPrediction(member, current);

    return;
  }

  if (!store) return;

  const witness = predictionEditReceipt();
  const revision = current ? current.revision + 1n : 0n;
  // Keep native envelopes intact. The SDK stores only the current replay key;
  // both versions are available during trial, then the receipt selects the survivor.
  const facts = String(revision);
  const samples = current?.samples ?? new Map<string, VisibleSample>();

  samples.set(facts, sample);
  const handle =
    current?.handle ??
    prepareQueryPrediction(store, facts, (base, key) => {
      const captured = samples.get(key);

      if (!captured) throw new TypeError("The Query prediction sample expired");
      if (base === undefined) throw new TypeError("The predicted Query lost its base");

      if (base === captured.base || base === captured.visible) return captured.visible;

      return mergeObservedFields(captured.base, captured.visible, base, "provider");
    });

  try {
    const status = current
      ? handle.replace(current.revision, facts, witness)
      : handle.install(witness);

    if (status === "unavailable") {
      if (member.prediction === current) member.prediction = undefined;
      return;
    }

    if (status === "refused") {
      // An ordinary mutation can lack replay authority. Never reinstall above
      // it or keep showing an obsolete projection after a refused replacement.
      if (current && member.prediction === current) withdrawPrediction(member, current);

      throw new TypeError("The Query refused its visible prediction");
    }
  } finally {
    // The receipt is authoritative even when a subscriber throws after publication.
    if (witness.installed) {
      if (current) samples.delete(String(current.revision));
      if (member.prediction === current) member.prediction = { handle, samples, revision };
    } else samples.delete(facts);
  }
}

function projectVisible(resource: Resource, activation: Activation, sample?: VisibleSample): void {
  if (!eligible(resource, activation, resource.sequence)) return;

  // The enrolled writer already supplies its own ordered mutation predictions.
  const visible = resource.sharedWriters?.size ? undefined : sample;
  const sequence = resource.sequence;

  activation.visible = visible;
  batch(() => {
    for (const member of resource.members) {
      if (activation.visible !== visible || !currentActivation(resource, activation, sequence))
        return;

      if (!member.store || !currentMember(resource, member)) continue;
      const epoch = member.activity;

      try {
        member.guard();

        if (activation.visible !== visible || !currentActivation(resource, activation, sequence))
          return;

        if (epoch === member.activity && currentMember(resource, member))
          setPrediction(member, visible);
      } catch (cause) {
        if (activation.visible === visible && currentActivation(resource, activation, sequence)) {
          resource.raw.issue.set({ kind: "processing", phase: "mapping", cause });
        }

        report(resource, cause);
      }
    }
  });
}

function notify(resource: Resource, activation: Activation, event: unknown): void {
  if (!eligible(resource, activation, resource.sequence)) return;

  const sequence = ++resource.sequence;

  if (!eligible(resource, activation, sequence)) return;

  const physical = acquirePhysicalNativeWork(resource.graph);
  const original = reserveObservationOriginal(resource);
  let returned: { readonly value: unknown } | undefined;
  let assigned = false;

  try {
    const mapped = resource.registration.observation!.map(event);

    returned = { value: mapped };
    original.original = mapped;
    const accept = (candidate: MappedObservation): void => {
      try {
        validateCandidate(resource, activation, sequence, candidate);
      } catch (cause) {
        rejectProcessing(resource, activation, sequence, "mapping", cause);
      }
    };

    if (isPromiseLike(mapped)) {
      retainPhysicalNativeWork(physical, mapped);
      const completion = Promise.resolve(mapped);
      const processed = completion.then(accept, (cause: unknown) =>
        rejectProcessing(resource, activation, sequence, "mapping", cause),
      );
      const settled = processed.catch((cause: unknown) => report(resource, cause));

      observeAdoptedOriginal(resource, original, mapped, settled);
      assigned = true;
    } else {
      completePhysicalNativeWork(physical);
      completeObservationOriginal(resource, original);
      assigned = true;

      accept(mapped);
    }
  } catch (cause) {
    if (!assigned) {
      if (returned) {
        retainPhysicalNativeWork(physical, returned.value);
        failObservationOriginal(resource, original, cause);
      } else {
        completePhysicalNativeWork(physical);
        completeObservationOriginal(resource, original);
      }
    }

    rejectProcessing(resource, activation, sequence, "mapping", cause);
  }
}

function isPromiseLike<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof Reflect.get(value, "then") === "function"
  );
}

function terminate(resource: Resource, cause: unknown): void {
  if (resource.retired || resource.terminal) return;

  resource.terminal = true;

  stopActivation(resource);

  try {
    resource.sampleState?.set({ kind: "failed", cause });
  } catch (deliveryFailure) {
    report(resource, deliveryFailure);
  }

  report(resource, cause);
}

function activate(resource: Resource): void {
  if (resource.activation || resource.terminal || resource.retired) return;

  const activation: Activation = {
    stopped: false,
    stopAssigned: false,
    stopCalled: false,
  };

  resource.activation = activation;

  if (!eligible(resource, activation, resource.sequence)) {
    stopActivation(resource);

    return;
  }

  const physical = acquirePhysicalNativeWork(resource.graph, true);

  activation.physical = physical;
  const startOriginal = reserveObservationOriginal(resource);

  try {
    const observation = resource.registration.observation!;
    const end = (cause: unknown): void => {
      if (resource.activation === activation && !activation.stopped) terminate(resource, cause);
    };
    const stop = resource.sampleState
      ? observation.watchSamples!(resource.input, {
          notify: (read) => refreshCheckedSample(resource, activation, read),
          terminate: end,
        })
      : observation.start(resource.input, {
          ...(observation.watchSamples && {
            project: (sample: VisibleSample | undefined) =>
              projectVisible(resource, activation, sample),
          }),
          notify: (event) => {
            try {
              notify(resource, activation, event);
            } catch (cause) {
              report(resource, cause);
            }
          },
          terminate: end,
        });

    startOriginal.original = stop;

    if (typeof stop !== "function")
      throw new TypeError("A native query watch must return its stop function");

    activation.stop = stop;
    activation.stopAssigned = true;

    releaseStop(resource, activation);
    completeObservationOriginal(resource, startOriginal);
  } catch (cause) {
    failPhysicalNativeWork(activation.physical, cause);
    failObservationOriginal(resource, startOriginal, cause);

    if (resource.activation === activation && !activation.stopped) terminate(resource, cause);
  }
}

export interface PreparedPassiveQueryObservationPublication {
  recheck(): void;
  publish(): void;
  discard(): void;
}

export interface PassiveQueryObservationCohort {
  readonly owner: Owner;
}

type PassiveObservationCohortState = "open" | "composed" | "published" | "discarded";

interface PassiveObservationCohortRecord {
  readonly owner: Owner;
  state: PassiveObservationCohortState;
  readonly pendingCleanup: Set<() => void>;
}

const passiveObservationCohortRecords = new WeakMap<
  PassiveQueryObservationCohort,
  PassiveObservationCohortRecord
>();

/** Create one explicit Data observation cohort for one receiver candidate. @internal */
export function createPassiveQueryObservationCohort(owner: Owner): PassiveQueryObservationCohort {
  owner.assertActive();

  const cohort: PassiveQueryObservationCohort = Object.freeze({ owner });

  passiveObservationCohortRecords.set(cohort, {
    owner,
    state: "open",
    pendingCleanup: new Set(),
  });

  return cohort;
}

/** Check an explicit candidate cohort before creating any native passive claim. @internal */
export function assertPassiveQueryObservationCohort(
  cohort: PassiveQueryObservationCohort,
  owner: Owner,
): void {
  owner.assertActive();

  const record = passiveObservationCohortRecords.get(cohort);

  if (record === undefined || record.state !== "open" || record.owner.context !== owner.context)
    throw new RenderFault(
      "query-environment-expired",
      "The passive observation cohort is unavailable to this Data Owner",
    );
}

/** Permit final source rechecks before native seal, including after local composition. @internal */
export function assertPendingRawWatchCohort(
  cohort: PassiveQueryObservationCohort,
  owner: Owner,
): void {
  const record = passiveObservationCohortRecords.get(cohort);

  if (
    !record ||
    record.owner.context !== owner.context ||
    (record.state !== "open" && record.state !== "composed")
  )
    throw new RenderFault("query-environment-expired", "Expected a pending receiver Watch cohort");
}

type RawWatchNotifications = NonNullable<
  ReturnType<ReturnType<typeof import("aeolia").prepareRequiredTransferAdoption>["seal"]>
>["notifications"];

const rawWatchDeliveries = new WeakMap<
  PassiveQueryObservationCohort,
  "waiting" | "delivering" | "returned"
>();

/** Bind the actual sealed adoption's notification object for a cohort that has raw memberships. @internal */
export function bindRawWatchNotificationDelivery(
  cohort: PassiveQueryObservationCohort,
  notifications: RawWatchNotifications,
): () => void {
  const record = passiveObservationCohortRecords.get(cohort);

  if (!record || record.state !== "composed" || rawWatchDeliveries.has(cohort))
    throw new TypeError("Expected one sealed notification delivery for this raw Watch cohort");

  const deliver = notifications.deliver;

  if (typeof deliver !== "function")
    throw new TypeError("A sealed native notification must have its delivery method");

  rawWatchDeliveries.set(cohort, "waiting");
  return () => {
    if (record.state !== "published" || rawWatchDeliveries.get(cohort) !== "waiting")
      throw new TypeError("Raw Watch notification delivery is out of order");

    rawWatchDeliveries.set(cohort, "delivering");

    try {
      Reflect.apply(deliver, notifications, []);
    } finally {
      // Host attempts activation after a delivery error; each Store still needs its own native delivery.
      rawWatchDeliveries.set(cohort, "returned");
    }
  };
}

/** Require both local publication and the exit of the exact Host notification call. @internal */
export function assertRawWatchDeliveryReturned(
  cohort: PassiveQueryObservationCohort,
  owner: Owner,
): void {
  assertPublishedRawWatchCohort(cohort, owner);

  if (rawWatchDeliveries.get(cohort) !== "returned")
    throw new RenderFault(
      "query-environment-expired",
      "The raw Watch notification delivery has not returned",
    );
}

/** Check the Host's local cohort publication before admitting raw Watch activation. @internal */
export function assertPublishedRawWatchCohort(
  cohort: PassiveQueryObservationCohort,
  owner: Owner,
): void {
  const record = passiveObservationCohortRecords.get(cohort);

  if (!record || record.owner.context !== owner.context || record.state !== "published")
    throw new RenderFault(
      "query-environment-expired",
      "Expected the published receiver Watch cohort",
    );
}

/** Retain actual Data claim cleanup before passive native preparation can call out. @internal */
export function retainPassiveQueryObservationCleanup(
  cohort: PassiveQueryObservationCohort,
  owner: Owner,
  discard: () => void,
): void {
  assertPassiveQueryObservationCohort(cohort, owner);

  const record = passiveObservationCohortRecords.get(cohort)!;

  record.pendingCleanup.add(discard);
}

/** Discard every pending participant for one failed receiver candidate. @internal */
export function discardPassiveQueryObservationCohort(cohort: PassiveQueryObservationCohort): void {
  const record = passiveObservationCohortRecords.get(cohort);

  if (record === undefined)
    throw new TypeError("Passive observation cleanup requires its actual Data cohort");

  if (record.state === "published" || record.state === "discarded") return;

  record.state = "discarded";
  const failures: unknown[] = [];

  for (const cleanup of record.pendingCleanup) {
    try {
      cleanup();
    } catch (cause) {
      failures.push(cause);
    }
  }

  record.pendingCleanup.clear();

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Passive observation cohort cleanup failed", {
      cause: failures[0],
    });
}

/** Seal the local cohort before binding or delivering the native adoption notifications. @internal */
export function composePassiveQueryObservationPublication(
  cohort: PassiveQueryObservationCohort,
): PreparedPassiveQueryObservationPublication {
  const record = passiveObservationCohortRecords.get(cohort);

  if (record === undefined || record.state !== "open")
    throw new TypeError("Passive observation composition requires one open actual Data cohort");

  record.owner.assertActive();
  record.state = "composed";

  return Object.freeze({
    recheck(): void {
      record.owner.assertActive();

      if (record.state !== "composed")
        throw new RenderFault(
          "query-environment-expired",
          "The composed passive observation publication is no longer pending",
        );
    },
    publish(): void {
      if (record.state !== "composed") return;

      record.state = "published";
      record.pendingCleanup.clear();
    },
    discard(): void {
      discardPassiveQueryObservationCohort(cohort);
    },
  });
}

interface PreparedMembershipOperations {
  readonly membership: Membership;
  readonly pause: () => void;
  readonly release: () => void;
  readonly resume: () => void;
  setUnregister(unregister: () => void): void;
}

function prepareMembershipOperations(
  current: Resource,
  owner: Owner,
  guard: () => void,
  signals: readonly AbortSignal[],
  onRelease?: () => void,
  membership: Membership = { owner, guard, released: false },
): PreparedMembershipOperations {
  let unregister: (() => void) | undefined;

  const pause = (): void => {
    membership.activity = undefined;

    try {
      setPrediction(membership, undefined);
    } catch (cause) {
      report(current, cause);
    }

    if (![...current.members].some((member) => member.activity !== undefined && !member.released))
      stopActivation(current);
  };

  const release = (): void => {
    if (membership.released) return;

    membership.released = true;
    onRelease?.();
    pause();

    try {
      unregister?.();
    } catch (cause) {
      report(current, cause);
    }

    for (const signal of signals) {
      try {
        signal.removeEventListener("abort", release);
      } catch (cause) {
        report(current, cause);
      }
    }

    const nextMembers = new Set(current.members);

    nextMembers.delete(membership);
    current.members = nextMembers;

    if (current.members.size === 0) retire(current);
  };

  const resume = (): void => {
    if (membership.released) return;

    guard();

    if (
      membership.released ||
      current.retired ||
      !current.members.has(membership) ||
      !owner.isCommitted()
    )
      return;

    membership.activity ??= {};
    const sample = current.activation?.visible;

    if (sample && membership.store && !membership.prediction)
      batch(() => setPrediction(membership, sample));

    activate(current);

    if (membership.released || current.retired) return;

    try {
      guard();
    } catch {
      release();
    }
  };

  return {
    membership,
    pause,
    release,
    resume,
    setUnregister(next): void {
      unregister = next;
    },
  };
}

function installMembership(
  resource: Resource,
  prepared: PreparedMembershipOperations,
  signals: readonly AbortSignal[],
): void {
  const { membership, pause, release, resume } = prepared;

  issueOf(resource);
  membership.guard();

  if (!resource.stopAuthority) {
    const stop = subscribe(resource.raw.lifetime.active, (active) => {
      if (!active) retire(resource);
    });

    if (resource.retired) stop();
    else resource.stopAuthority = stop;
  }

  prepared.setUnregister(
    registerOwnerResourceLifecycle(membership.owner, { suspended: pause, resumed: resume }),
  );

  for (const signal of signals) {
    if (membership.released) break;

    try {
      signal.addEventListener("abort", release, { once: true });
    } catch (cause) {
      try {
        signal.removeEventListener("abort", release);
      } catch (cleanup) {
        report(resource, cleanup);
      }

      throw cause;
    }

    if (membership.released) {
      try {
        signal.removeEventListener("abort", release);
      } catch (cleanup) {
        report(resource, cleanup);
      }

      break;
    }
  }

  membership.owner.onRelease(release);
  membership.guard();
  membership.owner.onCommit(resume);
  membership.guard();

  if (
    signals.some((signal) => signal.aborted) ||
    membership.released ||
    resource.retired ||
    !publisherCurrent(resource)
  )
    throw new TypeError("The query observation membership ended during acquisition");
}

function joinLiveMembership(
  current: Resource,
  owner: Owner,
  guard: () => void,
  signals: readonly AbortSignal[],
  onRelease?: () => void,
  membership?: Membership,
) {
  const prepared = prepareMembershipOperations(
    current,
    owner,
    guard,
    signals,
    onRelease,
    membership,
  );
  const nextMembers = new Set(current.members);

  nextMembers.add(prepared.membership);
  current.members = nextMembers;

  try {
    installMembership(current, prepared, signals);

    return {
      issue: () => issueOf(current),
      release: prepared.release,
      activeEpoch(): object | undefined {
        const { membership } = prepared;
        const { activity } = membership;
        const activation = current.activation;

        if (
          activity === undefined ||
          !currentMember(current, membership) ||
          current.terminal ||
          current.retired ||
          !activation?.stopAssigned ||
          activation.stopped ||
          current.version !== current.graph.resetVersion.peek() ||
          !publisherCurrent(current)
        )
          return undefined;

        // A sibling can keep the provider active while this member pauses and resumes.
        if (activity.witness?.activation === activation) return activity.witness.token;

        const token = Object.freeze({});

        activity.witness = { activation, token };
        return token;
      },
      assertCaptureAuthority() {
        guard();

        if (
          signals.some((signal) => signal.aborted) ||
          prepared.membership.released ||
          !current.members.has(prepared.membership) ||
          current.retired ||
          !publisherCurrent(current)
        )
          throw new RenderFault(
            "query-environment-expired",
            "The raw Watch lost its capture authority",
          );
      },
    };
  } catch (cause) {
    prepared.release();

    throw cause;
  }
}

export interface CheckedQuerySample {
  readonly base: MappedObservation;
  readonly visible: MappedObservation;
  readonly completed: MappedObservation;
  readonly assertCurrent: () => void;
}

/** Retain the original output attempt even if reading or validation retires the membership. */
function sampleCheckedQuery(
  resource: Resource,
  registration: RegisteredNativeQuery,
  sample: (check: () => void) => NativeQuerySample,
  check: () => void,
): ReadCheckedSample | Promise<ReadCheckedSample> {
  check();
  const revisions = resource.raw.baseRevision;
  const visibleSequence = resource.sequence;

  if (
    !revisions ||
    !registration.observation ||
    resource.raw.registration.observation !== registration.observation
  )
    throw new TypeError("The enrolled provider cannot sample this query");

  const physical = acquirePhysicalNativeWork(resource.graph);
  const original = reserveObservationOriginal(resource);
  let unclassified: { readonly original: unknown } | undefined;
  let physicalRetained = false;
  let retained = false;

  try {
    const pair = sample(check);

    check();
    const visible = pair.visible;

    check();
    const readBase = pair.readBase.bind(pair);

    check();
    const initialRevision = revisions.peek();
    const initialBase = readBase(check);

    check();
    const finish = (completed: MappedObservation): ReadCheckedSample => {
      check();
      let cached:
        | { revision: number; base: MappedObservation }
        | { revision: number; cause: unknown } = { revision: initialRevision, base: initialBase };

      return (assertMember) => {
        const revision = revisions.get();
        const assertCurrent = (): void => {
          check();
          assertMember();

          if (
            resource.terminal ||
            resource.retired ||
            resource.sequence !== visibleSequence ||
            revisions.peek() !== revision
          )
            throw new RenderFault("query-environment-expired", "The checked query sample changed");
        };

        assertCurrent();

        if (cached.revision !== revision) {
          // A confirmed write can change the base while a later Apollo layer keeps the visible result.
          const work = acquirePhysicalNativeWork(resource.graph);
          const reading = reserveObservationOriginal(resource);

          try {
            const refreshed = readBase(assertCurrent);

            assertCurrent();
            cached = { revision, base: refreshed };
          } catch (cause) {
            assertCurrent();
            cached = { revision, cause };
          } finally {
            completePhysicalNativeWork(work);
            completeObservationOriginal(resource, reading);
          }
        }

        assertCurrent();
        if ("cause" in cached) return { kind: "failed", cause: cached.cause };
        return {
          kind: "settled",
          sample: Object.freeze({ base: cached.base, visible, completed, assertCurrent }),
        };
      };
    };

    if (visible.kind !== "complete" || !registration.validateOutput) return finish(visible);

    const value = visible.value;

    check();
    const result = registration.validateOutput(value);

    unclassified = { original: result };
    original.original = result;
    const accept = (settled: StandardSchemaV1.Result<unknown>): ReadCheckedSample => {
      check();
      return finish({ kind: "complete", value: requireOperationValue(settled) });
    };

    if (!isPromiseLike(result)) {
      unclassified = undefined;
      return accept(result);
    }

    retainPhysicalNativeWork(physical, result);
    physicalRetained = true;
    const completion = nativeApply(nativePromiseThen, Promise.resolve(result), [
      accept,
    ]) as Promise<ReadCheckedSample>;

    observeAdoptedOriginal(resource, original, result, completion);
    unclassified = undefined;
    retained = true;
    return completion;
  } catch (cause) {
    if (unclassified) {
      if (!physicalRetained) retainPhysicalNativeWork(physical, unclassified.original);
      retained = true;
      observeStopOriginal(resource, original, unclassified.original);
    }

    throw cause;
  } finally {
    if (!retained) {
      completePhysicalNativeWork(physical);
      completeObservationOriginal(resource, original);
    }
  }
}

function refreshCheckedSample(
  resource: Resource,
  activation: Activation,
  read: (check: () => void) => NativeQuerySample,
): void {
  const state = resource.sampleState!;
  const sequence = ++resource.sequence;
  const current = () => eligible(resource, activation, sequence);
  const check = (): void => {
    if (!current())
      throw new RenderFault("query-environment-expired", "The visible sample was superseded");
  };
  const publish = (next: QuerySampleState<ReadCheckedSample>): void => {
    if (!current()) return;
    const publication = reserveObservationOriginal(resource);
    const pending = { sequence, state: next };
    const clear = () => {
      if (resource.pendingSample === pending) delete resource.pendingSample;
    };

    // A dependent can run before afterPropagation publishes this state.
    // The old reader belongs to a superseded sequence even while validation waits.
    resource.pendingSample = pending;

    try {
      afterPropagation(() => {
        clear();

        try {
          if (current()) state.set(next);
        } catch (cause) {
          report(resource, cause);
        } finally {
          completeObservationOriginal(resource, publication);
        }
      });
    } catch (cause) {
      clear();
      completeObservationOriginal(resource, publication);
      report(resource, cause);
    }
  };

  if (!current()) return;
  const delivery = reserveObservationOriginal(resource);
  let deferred = false;

  try {
    const sample = sampleCheckedQuery(resource, resource.registration, read, check);

    if (isPromiseLike(sample)) {
      const delivered = Promise.resolve(sample).then(
        (value) => publish({ kind: "settled", sample: value }),
        (cause: unknown) => publish({ kind: "failed", cause }),
      );

      observeAdoptedOriginal(resource, delivery, sample, delivered);
      deferred = true;
      publish({ kind: "waiting" });
    } else publish({ kind: "settled", sample });
  } catch (cause) {
    if (current()) publish({ kind: "failed", cause });
  } finally {
    if (!deferred) completeObservationOriginal(resource, delivery);
  }
}

export interface CheckedSamplePopulation {
  current?: Resource | undefined;
}

/** Attach a no-output Watch only to the registered raw Store returned by acquisition or delivery. @internal */
export function joinRegisteredRawWatch(
  owner: Owner,
  graph: Graph,
  store: QueryStore<unknown, unknown>,
  lifetime: QueryStoreLifetime,
  storeIdentity: object,
  registration: RegisteredNativeQuery,
  input: unknown,
  environment: DataBindingEnvironment,
  guard: () => void,
  signals: readonly AbortSignal[],
  track: (original: Promise<void>) => void,
  failuresOwnedByPhysical: boolean,
  onRelease?: () => void,
  membership?: Membership,
  outputRegistration?: RegisteredNativeQuery,
) {
  guard();

  if (
    outputRegistration &&
    (outputRegistration.observation !== registration.observation ||
      outputRegistration.profile.input !== registration.profile.input ||
      outputRegistration.profile.output === undefined ||
      !outputRegistration.validateOutput)
  )
    throw new TypeError("The raw Watch output must use the matching checked registration");

  if (
    !registration.observation ||
    registration.profile.output !== undefined ||
    store.graph !== graph.id
  )
    throw new TypeError("Expected a registered raw Watch on the receiving Graph");

  if (!lifetime.isCurrent())
    throw new RenderFault("query-reset-expired", "The raw Watch Store was retired");

  let table = rawWatches.get(graph);

  if (!table) {
    table = new WeakMap();
    rawWatches.set(graph, table);
  }

  let raw = table.get(storeIdentity);

  if (raw && !raw.lifetime.isCurrent()) {
    if (raw.resource) retire(raw.resource);
    guard();

    if (!lifetime.isCurrent())
      throw new RenderFault("query-reset-expired", "The raw Watch changed during release");

    raw = table.get(storeIdentity);
    if (raw && !raw.lifetime.isCurrent()) raw = undefined;
  }

  if (
    raw &&
    (raw.registration !== registration ||
      raw.outputRegistration !== outputRegistration ||
      raw.environment.application !== environment.application ||
      raw.environment.security !== environment.security)
  ) {
    if (raw.resource) throw new TypeError("The Store already has an incompatible raw Watch");
    raw = undefined;
  }

  if (!raw) {
    raw = {
      registration,
      outputRegistration,
      validated: signal<ValidatedRawWatchSample | undefined>(undefined),
      environment: { application: environment.application, security: environment.security },
      lifetime,
      issue: signal<ObservationIssue | undefined>(undefined),
      diagnostic: observationReporter(environment.application),
    };
    table.set(storeIdentity, raw);
  }

  let resource = raw.resource;

  if (!resource) {
    resource = createObservationResource(
      graph,
      store,
      registration,
      input,
      graph.resetVersion.get(),
      raw,
      !failuresOwnedByPhysical,
    );
    raw.resource = resource;
  }

  if (resource.retired) throw new TypeError("The raw Watch changed during acquisition");

  track(resource.closeCompletion);
  const selected = resource;
  const releases = new Set<() => void>();
  const forget = () => {
    try {
      onRelease?.();
    } finally {
      for (const release of Array.from(releases)) {
        try {
          release();
        } catch (cause) {
          report(selected, cause);
        }
      }
    }
  };
  const caller: Membership = membership ?? { owner, guard, released: false };

  caller.store = store;
  const joined = joinLiveMembership(selected, owner, guard, signals, forget, caller);

  return {
    ...joined,
    // Capture the exact refresh before invoking the schema. Only an async
    // check attached to that same publication can admit a later replacement.
    prepareSampleCheck(input: unknown) {
      const activity = caller.activity;
      const receipt = selected.activation?.providerBase?.publication;

      if (!activity || !receipt || !Object.is(receipt.input, input)) return;

      return {
        start() {
          if (
            caller.activity !== activity ||
            selected.activation?.providerBase?.publication !== receipt ||
            receipt.sequence !== selected.sequence ||
            !Object.is(receipt.input, store.value.peek()) ||
            !receipt.isCurrent() ||
            !currentMember(selected, caller)
          )
            return;

          let check = activity.checking;

          if (check?.receipt !== receipt) {
            check = { receipt, pending: 0 };
            activity.checking = check;
          }

          check.pending++;

          return () => {
            check.pending--;
            if (check.pending === 0 && activity.checking === check) delete activity.checking;
          };
        },
      };
    },
    shareFieldsUntilRetirement(retire: () => void) {
      const writers = (selected.sharedWriters ??= new Set<object>());
      const writer = {};

      writers.add(writer);
      selected.latestWriter = writer;

      return () => {
        if (!writers.has(writer)) return;

        retire();
        writers.delete(writer);
      };
    },
    retainedEdit(input: unknown): object | undefined {
      const receipt = selected.activation?.providerBase?.retainedEdit;

      if (!receipt || !Object.is(receipt.input, input)) return undefined;

      joined.assertCaptureAuthority();
      return receipt.isCurrent() ? receipt : undefined;
    },
    validatedValue(input: unknown): ValidatedRawWatchSample | undefined {
      joined.assertCaptureAuthority();
      if (!raw.lifetime.isCurrent() || selected.retired) return undefined;
      const sample = raw.validated.get();

      return sample && Object.is(sample.input, input) && sample.isCurrent() ? sample : undefined;
    },
    watchSamples(
      full: RegisteredNativeQuery,
      population: CheckedSamplePopulation,
      check: () => void,
    ): CheckedSampleWatch {
      const verify = (): void => {
        check();
        joined.assertCaptureAuthority();

        if (joined.activeEpoch() === undefined)
          throw new RenderFault(
            "query-environment-expired",
            "The scoped query Watch is not active",
          );
      };

      verify();

      if (!full.observation?.watchSamples || full.observation !== registration.observation)
        throw new TypeError("The checked enrollment has no sample Watch");

      selected.raw.baseRevision ??= signal(0);
      let current = population.current;

      if (!current || current.retired) {
        current = createObservationResource(
          graph,
          store,
          full,
          input,
          graph.resetVersion.peek(),
          raw,
          !failuresOwnedByPhysical,
        );
        current.sampleState = signal<QuerySampleState<ReadCheckedSample>>({ kind: "waiting" });
        population.current = current;
        track(current.closeCompletion);
      } else if (current.raw !== raw || current.registration !== full) {
        throw new TypeError("The checked view already observes another query source");
      }

      const observed = current;
      let attached: ReturnType<typeof joinLiveMembership> | undefined;
      let closed = false;
      const release = () => {
        closed = true;
        releases.delete(release);
        attached?.release();
      };

      releases.add(release);

      try {
        attached = joinLiveMembership(observed, owner, verify, signals, () => {
          closed = true;
          releases.delete(release);
        });

        if (closed) {
          attached.release();
          throw new RenderFault(
            "query-environment-expired",
            "The sample Watch closed during enrollment",
          );
        }

        verify();
        return {
          read: () => {
            const state = observed.sampleState!.get();

            if (closed || observed.retired) return { kind: "closed" };
            if (observed.terminal) return state.kind === "failed" ? state : { kind: "closed" };
            const activity = attached?.activeEpoch();

            if (activity === undefined) return { kind: "waiting" };
            const assertMember = (): void => {
              verify();

              if (closed || attached?.activeEpoch() !== activity)
                throw new RenderFault(
                  "query-environment-expired",
                  "The checked sample reader was retired",
                );
            };

            assertMember();
            const pending = observed.pendingSample;
            const current = pending?.sequence === observed.sequence ? pending.state : state;

            return current.kind === "settled" ? current.sample(assertMember) : current;
          },
          release,
          retired: observed.closeCompletion,
        };
      } catch (cause) {
        release();
        throw cause;
      }
    },
  };
}

const receiverMembers = new WeakMap<object, Set<Membership>>();

/** Allocate the eventual live membership against the original pending claim without reading its Store. @internal */
export function prepareDormantRawWatch(
  owner: Owner,
  graph: Graph,
  claim: PassiveTransferClaim<unknown, unknown>,
  storeIdentity: object,
  registration: RegisteredNativeQuery,
  input: unknown,
  environment: DataBindingEnvironment,
  guard: () => void,
  signals: readonly AbortSignal[],
  track: (completion: Promise<void>) => void,
  failuresOwnedByPhysical: boolean,
  onRelease: () => void,
  outputRegistration?: RegisteredNativeQuery,
) {
  const membership: Membership = { owner, guard, released: false };
  const members = receiverMembers.get(claim) ?? new Set<Membership>();

  members.add(membership);
  receiverMembers.set(claim, members);
  let published = false;
  const forget = (): void => {
    members.delete(membership);
    if (members.size === 0 && receiverMembers.get(claim) === members) receiverMembers.delete(claim);
  };

  return {
    publish() {
      if (members.has(membership)) published = true;
    },
    attach(lifetime: QueryStoreLifetime) {
      if (!published || !members.has(membership) || membership.released)
        throw new RenderFault(
          "query-environment-expired",
          "The raw Watch membership is not published",
        );

      return joinRegisteredRawWatch(
        owner,
        graph,
        claim.store,
        lifetime,
        storeIdentity,
        registration,
        input,
        environment,
        guard,
        signals,
        track,
        failuresOwnedByPhysical,
        () => {
          forget();
          onRelease();
        },
        membership,
        outputRegistration,
      );
    },
    forget,
  };
}
