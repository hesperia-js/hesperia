import { afterPropagation, signal, subscribe } from "aeolia";
import { publishObservedQueryValue } from "aeolia/contract";
import type { Graph, QueryStore, QueryStoreLifetime, Readable, WritableSignal } from "aeolia";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import { registerOwnerResourceLifecycle, type Owner } from "../runtime/owner.ts";
import { validateStandardSchema } from "../validation/standard-schema.ts";
import { observationReporter, type DataBindingEnvironment } from "./environment.ts";
import type { MappedObservation, RegisteredNativeQuery } from "./native-observation.ts";
import type { ObservationIssue } from "./types.ts";

interface Membership {
  readonly owner: Owner;
  readonly guard: () => void;
  active: boolean;
  released: boolean;
}

interface NativeObservationOriginal {
  state: "invoking" | "pending" | "settled" | "unobserved";
  originalAssigned: boolean;
  original?: unknown;
}

interface Activation {
  readonly epoch: number;
  stopped: boolean;
  stopAssigned: boolean;
  stopCalled: boolean;
  stop?: () => void | Promise<void>;
}

interface RawObservationPublisher {
  readonly identity: Readable<unknown>;
  readonly lifetime: QueryStoreLifetime;
  readonly application: DataBindingEnvironment["application"];
  readonly security: DataBindingEnvironment["security"];
  readonly issue: WritableSignal<ObservationIssue | undefined>;
  readonly validated: WritableSignal<ValidatedObservation | undefined>;
  readonly report: (cause: unknown) => void;
}

interface Resource {
  readonly graph: Graph;
  readonly store: QueryStore<unknown, unknown>;
  readonly registration: RegisteredNativeQuery;
  readonly input: unknown;
  readonly version: number;
  members: Set<Membership>;
  readonly raw: RawObservationPublisher;
  stopAuthority?: () => void;
  activation?: Activation;
  terminal: boolean;
  retired: boolean;
  sequence: number;
  processingDiagnostic?: number;
  epoch: number;
  readonly originals: Set<NativeObservationOriginal>;
  readonly cleanupFailures: unknown[];
  readonly closeCompletion: Promise<void>;
  readonly resolveClose: () => void;
  readonly rejectClose: (cause: unknown) => void;
  closeSettled: boolean;
  retireInProgress: boolean;
}

/** Keep the issue across Watch restarts within one live query context. @internal */
export type ObservationIssueTable = WeakMap<
  Readable<unknown>,
  {
    readonly registration: RegisteredNativeQuery;
    readonly lifetime: QueryStoreLifetime;
    readonly issue: WritableSignal<ObservationIssue | undefined>;
  }
>;

interface ValidatedObservation {
  readonly input: unknown;
  readonly value: unknown;
  readonly isCurrent: () => boolean;
}

const rawResources = new WeakMap<Graph, WeakMap<Readable<unknown>, Resource>>();
const nativePromiseThen = Promise.prototype.then;
const nativeApply = Reflect.apply;

function createObservationResource(
  graph: Graph,
  store: QueryStore<unknown, unknown>,
  registration: RegisteredNativeQuery,
  input: unknown,
  version: number,
  raw: RawObservationPublisher,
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
    epoch: 0,
    originals: new Set(),
    cleanupFailures: [],
    closeCompletion,
    resolveClose,
    rejectClose,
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

  if (resource.cleanupFailures.length === 1) resource.rejectClose(resource.cleanupFailures[0]);
  else if (resource.cleanupFailures.length > 1)
    resource.rejectClose(
      new AggregateError(resource.cleanupFailures, "Native query observation retirement failed"),
    );
  else resource.resolveClose();
}

function reserveObservationOriginal(resource: Resource): NativeObservationOriginal {
  const original: NativeObservationOriginal = {
    state: "invoking",
    originalAssigned: false,
  };

  resource.originals.add(original);

  return original;
}

function completeObservationOriginal(
  resource: Resource,
  original: NativeObservationOriginal,
): void {
  if (original.state === "settled" || original.state === "unobserved") return;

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

  resource.cleanupFailures.push(reason);

  resource.originals.delete(original);
  finishResourceClose(resource);
}

function failUnobservedOriginal(
  resource: Resource,
  original: NativeObservationOriginal,
  cause: unknown,
): void {
  if (original.state === "settled" || original.state === "unobserved") return;

  original.state = "unobserved";
  const failure = Object.assign(
    new Error("Native observation retirement is incomplete", { cause }),
    {
      incomplete: true,
      original: original.original,
    },
  );

  resource.cleanupFailures.push(failure);
  resource.originals.delete(original);
  finishResourceClose(resource);
}

function observeValidationOriginal(resource: Resource, original: NativeObservationOriginal): void {
  original.state = "pending";

  try {
    nativeApply(nativePromiseThen, original.original, [
      () => completeObservationOriginal(resource, original),
      () => completeObservationOriginal(resource, original),
    ]);
  } catch (cause) {
    failUnobservedOriginal(resource, original, cause);
  }
}

function observeAdoptedOriginal(
  resource: Resource,
  original: NativeObservationOriginal,
  raw: unknown,
  completion: Promise<unknown>,
): void {
  original.original = raw;
  original.originalAssigned = true;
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
  original.originalAssigned = true;

  original.state = "pending";

  // The captured native then method validates the receiver when the browser leaf lacks the Node brand helper.
  try {
    nativeApply(nativePromiseThen, raw, [
      () => completeObservationOriginal(resource, original),
      (reason: unknown) => failObservationOriginal(resource, original, reason),
    ]);
  } catch (reason) {
    failObservationOriginal(resource, original, reason);
  }
}

function issueOf(resource: Resource): ObservationIssue | undefined {
  const { lifetime } = resource.raw;

  return lifetime.active.get() && lifetime.isCurrent() && !resource.retired
    ? resource.raw.issue.get()
    : undefined;
}

function report(resource: Resource, cause: unknown): void {
  try {
    resource.raw.report(cause);
  } catch {
    // A diagnostic failure must not replace the original issue.
  }
}

function stopActivation(resource: Resource): void {
  const activation = resource.activation;

  if (!activation) return;

  activation.stopped = true;
  resource.activation = undefined;
  resource.sequence++;

  releaseStop(resource, activation);
}

function releaseStop(resource: Resource, activation: Activation): void {
  if (!activation.stopped || !activation.stopAssigned || activation.stopCalled) return;

  activation.stopCalled = true;
  const original = reserveObservationOriginal(resource);

  try {
    const cleanup = activation.stop?.();

    original.original = cleanup;
    original.originalAssigned = true;

    if (cleanup === null || (typeof cleanup !== "object" && typeof cleanup !== "function")) {
      completeObservationOriginal(resource, original);
    } else {
      observeStopOriginal(resource, original, cleanup);
    }
  } catch (cause) {
    failObservationOriginal(resource, original, cause);

    report(resource, cause);
  }
}

function retire(resource: Resource): void {
  if (resource.retired) return;

  resource.retired = true;
  resource.retireInProgress = true;

  stopActivation(resource);

  const table = rawResources.get(resource.graph);

  if (table?.get(resource.raw.identity) === resource) table.delete(resource.raw.identity);

  const stopAuthority = resource.stopAuthority;

  resource.stopAuthority = undefined;

  try {
    stopAuthority?.();
  } catch (cause) {
    report(resource, cause);
    resource.cleanupFailures.push(cause);
  }

  resource.retireInProgress = false;
  finishResourceClose(resource);
}

function publisherCurrent(resource: Resource): boolean {
  return resource.raw.lifetime.isCurrent();
}

function eligible(resource: Resource, activation: Activation, sequence: number): boolean {
  if (
    resource.retired ||
    resource.terminal ||
    resource.activation !== activation ||
    activation.stopped ||
    sequence !== resource.sequence ||
    resource.version !== resource.graph.resetVersion.get() ||
    !publisherCurrent(resource)
  )
    return false;

  for (const member of resource.members) {
    if (!member.active || member.released || !member.owner.isCommitted()) continue;

    try {
      member.guard();

      return (
        !resource.retired &&
        !resource.terminal &&
        resource.activation === activation &&
        !activation.stopped &&
        sequence === resource.sequence &&
        resource.version === resource.graph.resetVersion.get() &&
        publisherCurrent(resource)
      );
    } catch {
      // Another compatible owner may still authorize this shared activation.
    }
  }

  return false;
}

function scheduleRawPublication(
  resource: Resource,
  activation: Activation,
  sequence: number,
  write: () => void,
): void {
  try {
    afterPropagation(() => {
      if (!eligible(resource, activation, sequence)) return;

      try {
        write();
      } catch (failure) {
        report(resource, failure);
      }
    });
  } catch (failure) {
    report(resource, failure);
  }
}

function rejectProcessing(
  resource: Resource,
  activation: Activation,
  sequence: number,
  phase: "mapping" | "validation",
  cause: unknown,
): void {
  if (!eligible(resource, activation, sequence)) return;

  const issue = Object.freeze({ kind: "processing", phase, cause } as const);

  scheduleRawPublication(resource, activation, sequence, () => {
    if (resource.processingDiagnostic === sequence) return;
    resource.processingDiagnostic = sequence;

    try {
      resource.raw.issue.set(issue);
    } finally {
      report(resource, cause);
    }
  });
}

function validateCandidate(
  resource: Resource,
  activation: Activation,
  sequence: number,
  mapped: MappedObservation,
): void {
  if (!eligible(resource, activation, sequence)) return;
  if (mapped.kind === "incomplete") return;

  const candidate = mapped.value;
  const schema = resource.registration.profile.output;
  const publish = (validated?: { readonly value: unknown }): void => {
    scheduleRawPublication(resource, activation, sequence, () => {
      const current = () => eligible(resource, activation, sequence);
      const publication = publishObservedQueryValue(resource.store, candidate, current);

      if (!publication || !current() || !publication.isLatestWrite()) return;

      const { raw } = resource;

      if (validated && publication.isCurrent())
        raw.validated.set({
          input: candidate,
          value: validated.value,
          isCurrent: publication.isCurrent,
        });

      if (raw.issue.peek() !== undefined) raw.issue.set(undefined);
    });
  };

  if (schema === undefined) {
    publish();

    return;
  }

  const accept = (settled: StandardSchemaV1.Result<unknown>): void => {
    if (!eligible(resource, activation, sequence)) return;

    try {
      const issues = settled.issues;

      if (!eligible(resource, activation, sequence)) return;

      if (issues === undefined) publish({ value: settled.value });
      else {
        const issue = Object.freeze({ kind: "schema", issues } as const);

        scheduleRawPublication(resource, activation, sequence, () => resource.raw.issue.set(issue));
      }
    } catch (cause) {
      rejectProcessing(resource, activation, sequence, "validation", cause);
    }
  };

  const original = reserveObservationOriginal(resource);
  let returned: { readonly value: unknown } | undefined;
  let assigned = false;

  try {
    const result = validateStandardSchema(schema, candidate);

    returned = { value: result };
    original.original = result;
    original.originalAssigned = true;

    if (isPromiseLike(result)) {
      observeValidationOriginal(resource, original);
      const completion = Promise.resolve(result);
      const processed = completion.then(accept, (cause: unknown) =>
        rejectProcessing(resource, activation, sequence, "validation", cause),
      );
      const settled = processed.catch((cause: unknown) => report(resource, cause));
      const continuation = reserveObservationOriginal(resource);

      observeAdoptedOriginal(resource, continuation, settled, settled);
      assigned = true;
    } else {
      completeObservationOriginal(resource, original);
      assigned = true;

      accept(result);
    }
  } catch (cause) {
    if (!assigned) {
      if (returned && original.state !== "pending") {
        failUnobservedOriginal(resource, original, cause);
      } else if (!returned) {
        completeObservationOriginal(resource, original);
      }
    }

    rejectProcessing(resource, activation, sequence, "validation", cause);
  }
}

function notify(resource: Resource, activation: Activation, event: unknown): void {
  if (!eligible(resource, activation, resource.sequence)) return;

  const sequence = ++resource.sequence;

  if (!eligible(resource, activation, sequence)) return;

  const original = reserveObservationOriginal(resource);
  let returned: { readonly value: unknown } | undefined;
  let assigned = false;

  try {
    const mapped = resource.registration.observation!.map(event);

    returned = { value: mapped };
    original.original = mapped;
    original.originalAssigned = true;
    const accept = (candidate: MappedObservation): void => {
      try {
        validateCandidate(resource, activation, sequence, candidate);
      } catch (cause) {
        rejectProcessing(resource, activation, sequence, "mapping", cause);
      }
    };

    if (isPromiseLike(mapped)) {
      const completion = Promise.resolve(mapped);
      const processed = completion.then(accept, (cause: unknown) =>
        rejectProcessing(resource, activation, sequence, "mapping", cause),
      );
      const settled = processed.catch((cause: unknown) => report(resource, cause));

      observeAdoptedOriginal(resource, original, mapped, settled);
      assigned = true;
    } else {
      completeObservationOriginal(resource, original);
      assigned = true;

      accept(mapped);
    }
  } catch (cause) {
    if (!assigned) {
      if (returned) {
        failUnobservedOriginal(resource, original, cause);
      } else {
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
  report(resource, cause);
}

function activate(resource: Resource): void {
  if (resource.activation || resource.terminal || resource.retired) return;

  const activation: Activation = {
    epoch: ++resource.epoch,
    stopped: false,
    stopAssigned: false,
    stopCalled: false,
  };

  resource.activation = activation;

  if (!eligible(resource, activation, resource.sequence)) {
    stopActivation(resource);

    return;
  }

  const startOriginal = reserveObservationOriginal(resource);

  try {
    const stop = resource.registration.observation!.start(resource.input, {
      notify: (event) => {
        try {
          notify(resource, activation, event);
        } catch (cause) {
          report(resource, cause);
        }
      },
      terminate: (cause) => {
        if (resource.activation === activation && !activation.stopped) terminate(resource, cause);
      },
    });

    startOriginal.original = stop;
    startOriginal.originalAssigned = true;

    if (typeof stop !== "function")
      throw new TypeError("A native query watch must return its stop function");

    activation.stop = stop;
    activation.stopAssigned = true;

    releaseStop(resource, activation);
    completeObservationOriginal(resource, startOriginal);
  } catch (cause) {
    failObservationOriginal(resource, startOriginal, cause);

    if (resource.activation === activation && !activation.stopped) terminate(resource, cause);
  }
}

interface PreparedMembershipOperations {
  readonly membership: Membership;
  readonly pause: () => void;
  readonly release: () => void;
  readonly resume: () => void;
  setUnregister(unregister: () => void): void;
  setResource(resource: Resource): void;
}

function prepareMembershipOperations(
  resource: Resource,
  owner: Owner,
  guard: () => void,
  signals: readonly AbortSignal[],
): PreparedMembershipOperations {
  let current = resource;
  const membership: Membership = { owner, guard, active: false, released: false };
  let unregister: (() => void) | undefined;

  const pause = (): void => {
    membership.active = false;

    if (![...current.members].some((member) => member.active && !member.released))
      stopActivation(current);
  };

  const release = (): void => {
    if (membership.released) return;

    membership.released = true;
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

    if (!owner.isCommitted()) return;

    membership.active = true;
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
    setResource(next): void {
      current = next;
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

/** Attach a registered observation to the actual raw Store returned to an Owner. @internal */
export function joinRawQueryObservation(
  owner: Owner,
  graph: Graph,
  store: QueryStore<unknown, unknown>,
  lifetime: QueryStoreLifetime,
  registration: RegisteredNativeQuery,
  input: unknown,
  environment: DataBindingEnvironment,
  issues: ObservationIssueTable,
  guard: () => void,
  signals: readonly AbortSignal[],
  trackRetirement: (completion: Promise<void>) => void,
): ObservationMembership {
  guard();

  if (!registration.observation || store.graph !== graph.id)
    throw new TypeError("Expected a registered Watch on its own Graph");

  if (!lifetime.isCurrent()) throw new TypeError("The raw Watch Store has retired");

  const identity = graph.at(store.key).value;

  guard();
  if (!lifetime.isCurrent()) throw new TypeError("The raw Watch Store changed during acquisition");
  let table = rawResources.get(graph);

  if (table === undefined) {
    table = new WeakMap();
    rawResources.set(graph, table);
  }

  let resource = table.get(identity);

  if (resource && !publisherCurrent(resource)) {
    retire(resource);
    guard();
    if (!lifetime.isCurrent()) throw new TypeError("The raw Watch Store changed during retirement");
    resource = table.get(identity);
  }

  if (
    resource &&
    (resource.retired ||
      !publisherCurrent(resource) ||
      resource.registration !== registration ||
      resource.raw.issue !== issues.get(identity)?.issue ||
      resource.raw.application !== environment.application ||
      resource.raw.security !== environment.security)
  )
    throw new TypeError("The raw Store already has an incompatible observation resource");

  if (!resource) {
    const report = observationReporter(environment.application);
    const prior = issues.get(identity);
    const issue =
      prior?.registration === registration && prior.lifetime.isCurrent()
        ? prior.issue
        : signal<ObservationIssue | undefined>(undefined);

    resource = createObservationResource(
      graph,
      store,
      registration,
      input,
      graph.resetVersion.peek(),
      {
        identity,
        lifetime,
        application: environment.application,
        security: environment.security,
        issue,
        validated: signal<ValidatedObservation | undefined>(undefined),
        report,
      },
    );
    issues.set(identity, { registration, lifetime, issue });
    table.set(identity, resource);
  }

  trackRetirement(resource.closeCompletion);
  return joinObservationResource(resource, owner, guard, signals);
}

interface ObservationMembership {
  readonly issue: () => ObservationIssue | undefined;
  readonly validatedValue: (input: unknown) => ValidatedObservation | undefined;
  readonly release: () => void;
}

function joinObservationResource(
  resource: Resource,
  owner: Owner,
  guard: () => void,
  signals: readonly AbortSignal[],
): ObservationMembership {
  const prepared = prepareMembershipOperations(resource, owner, guard, signals);
  const nextMembers = new Set(resource.members);

  nextMembers.add(prepared.membership);
  resource.members = nextMembers;

  try {
    installMembership(resource, prepared, signals);
    return {
      issue: () => issueOf(resource),
      validatedValue(input) {
        if (prepared.membership.released || resource.retired || !publisherCurrent(resource))
          return undefined;

        const sample = resource.raw.validated.get();

        return sample && Object.is(sample.input, input) && sample.isCurrent() ? sample : undefined;
      },
      release: prepared.release,
    };
  } catch (cause) {
    prepared.release();

    throw cause;
  }
}
