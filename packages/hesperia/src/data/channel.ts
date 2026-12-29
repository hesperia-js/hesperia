import { captureReactiveConstruction, computed, project, signal, subscribe } from "aeolia";
import {
  createStreamScope,
  type ScopedStreamBinding,
  type ScopedStreamSession,
  type StreamScope,
} from "aeolia/contract";
import type {
  AccumulatePolicy,
  Contract,
  Graph,
  MemberOf,
  OpenOptions,
  PassiveTransferClaim,
  Projection,
  ReducePolicy,
  StreamDefinition,
  StreamStore,
} from "aeolia";
import {
  currentRenderOwner,
  isExecutingBody,
  recordPageChannelValueRead,
  RenderFault,
  type Owner,
} from "../runtime/owner.ts";
import {
  normalizeStandaloneChannelContext,
  reserveDataBindingContextJoin,
  type DataApplication,
  type DataBindingContextJoin,
  type DataBindingEnvironment,
  type DataBindingEnvironmentInput,
  type DataSecurity,
  type DataSecurityPartition,
} from "./environment.ts";
import { createFeedController } from "./feed.ts";
import {
  issueChannelCarrier,
  registeredChannel,
  revokeChannelCarrier,
  type NativeGrpcCall,
  type NativeGrpcSuccess,
  type RegisteredChannel,
} from "./channel-registry.ts";
import type {
  ChannelCarrier,
  ChannelDeclaration,
  ChannelProjection,
  ChannelView,
  StandaloneChannel,
} from "./channel-types.ts";
import { registerFrameworkAwaitable } from "./protocol.ts";
import { captureOptions, ChannelSendLedger, type ChannelSender } from "./sending.ts";
import type { FeedPolicy } from "./types.ts";
import {
  acquirePhysicalBindingContext,
  acquirePhysicalNativeWork,
  bindPhysicalBindingContextRetirement,
  completePhysicalBindingContext,
  failPhysicalBindingContext,
  failPhysicalNativeWork,
  physicalNativeRequestForOwner,
  recordPhysicalBindingContextCleanupFailure,
  retainPhysicalNativeWork,
  type NativeBindingContextRetirement,
  type PhysicalBindingContextConstruction,
} from "../runtime/retirement.ts";

/** Explicit scope of a non-owner channel caller; its lifetime does not own compatible callers. */
export interface StandaloneChannelContext {
  /** Genuine application singleton shared with compatible roots. */
  readonly application: DataApplication;
  /** Explicit public scope or genuine application-owned security partition. */
  readonly security: DataSecurity;
  /** This caller's scope lifetime; closing one view does not end it. */
  readonly lifetime: AbortSignal;
}

/** Resolved compiled project settings, supplied by the actual owner-bound caller. @internal */
export interface ChannelDefaults {
  /** Positive finite default for one send, below any declaration override. */
  readonly sendTimeoutMs: number;
  /** Positive safe default for accepted sends, below any declaration override. */
  readonly maxPendingSends: number;
}

type IncomingDefinition = StreamDefinition<ChannelCarrier<any>, any, string>;
type AnyOperation = ChannelOperation<any, any, any, any>;

interface ScopeSlot {
  state: "creating" | "ready" | "retiring";
  scope?: ChannelScope;
}

interface ChannelScope {
  readonly graph: Graph;
  readonly native: StreamScope;
  readonly physical: PhysicalBindingContextConstruction | undefined;
  readonly slot: ScopeSlot;
  readonly remove: () => void;
  readonly leases: Map<object, ScopeLease>;
  readonly retirement: NativeBindingContextRetirement;
  readonly pendingFinalJoins: Set<DataBindingContextJoin>;
  readonly closeFailures: unknown[];
  closeCompletion?: Promise<void>;
  closeInitiated: boolean;
  resolveClose?: () => void;
  rejectClose?: (cause: unknown) => void;
  readonly bindings: Map<IncomingDefinition, Map<object, ChannelBinding>>;
  latestOperations?: WeakMap<object, Map<string, AnyOperation>>;
  latestRequest?: ReturnType<typeof physicalNativeRequestForOwner>;
  readonly operations: Set<AnyOperation>;
  readonly cleanup: Set<object>;
  readonly failures: unknown[];
  disposing?: boolean;
  transitionQueued?: boolean;
  stopAuthority?: () => void;
}

interface ScopeLease {
  readonly key: object;
  readonly scope: ChannelScope;
  readonly lifetime: AbortSignal;
  readonly contextJoin?: DataBindingContextJoin;
  readonly views: Set<ViewMembership>;
  readonly release: () => void;
}

interface ChannelBinding {
  readonly scope: ChannelScope;
  readonly native: ScopedStreamBinding<ChannelCarrier<any>, any>;
  readonly slots: Map<string, OperationSlot>;
}

interface OperationSlot {
  readonly binding: ChannelBinding;
  readonly key: string;
  readonly ledger: ChannelSendLedger;
  readonly cleanup: Set<object>;
  operation?: AnyOperation;
  pageClaim?: PassiveTransferClaim<any, never, StreamStore<any>>;
}

interface ViewMembership {
  readonly close: (reason?: unknown) => void;
}

interface ChannelOperation<Opening, Incoming, Message, Result> {
  readonly slot: OperationSlot;
  readonly registration: RegisteredChannel<Opening, Incoming, Message, Result>;
  readonly opening: Opening;
  readonly carrier: ChannelCarrier<Opening>;
  readonly maxPendingSends: number;
  readonly changed: ReturnType<typeof signal<number>>;
  readonly members: Set<ViewMembership>;
  readonly senders: Set<ChannelSender<Message>>;
  readonly terminal: Promise<Result>;
  readonly resolveTerminal: (value: Result) => void;
  readonly rejectTerminal: (cause: unknown) => void;
  readonly attached: Promise<void>;
  readonly releaseAttachment: () => void;
  transportReleased?: Promise<void>;
  phase: "prepared" | "attaching" | "active" | "draining" | "retiring" | "ended";
  cleanupRecipient?: (cause: unknown) => void;
  open?: OpenOptions;
  closeReceive?: () => void;
  store?: StreamStore<Incoming>;
  session?: ScopedStreamSession<Incoming>;
  call?: NativeGrpcCall<Incoming, Message, Result>;
  outcome?:
    | { readonly ok: true; readonly value: NativeGrpcSuccess<Result> }
    | { readonly ok: false; readonly cause: unknown };
  detachment?: Awaited<ScopedStreamSession<Incoming>["detached"]>;
  retired?: boolean;
  cancellation?: { readonly cause: unknown; callDelivered: boolean };
  inputFinished: boolean;
  finish?: Promise<void>;
  sendRetention?: { count: number; stop: () => void };
}

const pools = new WeakMap<
  Graph,
  WeakMap<DataApplication, Map<DataSecurityPartition | undefined, ScopeSlot>>
>();
const nativePromiseThen = Promise.prototype.then;
const signalAborted = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "aborted")!.get!;
const signalReason = Object.getOwnPropertyDescriptor(AbortSignal.prototype, "reason")!.get!;
const addSignalListener = EventTarget.prototype.addEventListener;
const removeSignalListener = EventTarget.prototype.removeEventListener;

function lifecycle(message: string): TypeError {
  return new TypeError(message);
}

function assertLease(lease: ScopeLease): void {
  if (signalAborted.call(lease.lifetime)) throw signalReason.call(lease.lifetime);

  if (lease.scope.slot.state !== "ready" || !lease.scope.native.active.get())
    throw lifecycle("The channel's shared data scope is no longer active");
}

function reportCleanup(
  scope: ChannelScope,
  cause: unknown,
  recipient?: (cause: unknown) => void,
  recordPhysicalFailure = true,
): void {
  scope.failures.push(cause);

  if (recordPhysicalFailure) recordPhysicalBindingContextCleanupFailure(scope.physical, cause);

  if (recipient === undefined) return;

  try {
    recipient(cause);
  } catch (failure) {
    scope.failures.push(failure);

    recordPhysicalBindingContextCleanupFailure(scope.physical, failure);
  }
}

function beginScopeClose(scope: ChannelScope): Promise<void> {
  if (scope.closeCompletion) return scope.closeCompletion;

  const completion = new Promise<void>((resolve, reject) => {
    scope.resolveClose = resolve;
    scope.rejectClose = reject;
  });

  completion.catch(() => undefined);
  scope.closeCompletion = completion;
  scope.slot.state = "retiring";

  const joins = new Set(scope.pendingFinalJoins);

  scope.pendingFinalJoins.clear();

  for (const lease of scope.leases.values()) {
    if (lease.contextJoin) joins.add(lease.contextJoin);
  }

  for (const join of joins) join.waitFor(completion);

  return completion;
}

function transferFinalScopeMemberships(scope: ChannelScope): void {
  if (scope.closeCompletion) return;

  for (const join of scope.pendingFinalJoins) join.complete();

  scope.pendingFinalJoins.clear();
}

function finishScopeRetirement(scope: ChannelScope): void {
  if (!scope.closeCompletion) beginScopeClose(scope);

  const completion = scope.closeCompletion!;

  void Promise.allSettled([scope.retirement.completion]).then((outcomes) => {
    if (scope.physical) {
      scope.resolveClose?.();

      return;
    }

    const failures = [...scope.closeFailures];

    for (const outcome of outcomes) {
      if (outcome.status === "rejected") failures.push(outcome.reason);
    }

    if (failures.length === 1) scope.rejectClose?.(failures[0]);
    else if (failures.length > 1)
      scope.rejectClose?.(new AggregateError(failures, "Channel BindingContext retirement failed"));
    else scope.resolveClose?.();
  });

  completion.catch((cause: unknown) => {
    scope.closeFailures.push(cause);
  });
}

function publishOperation(operation: AnyOperation): void {
  try {
    operation.changed.update((version) => version + 1);
  } catch (cause) {
    reportCleanup(operation.slot.binding.scope, cause, operation.cleanupRecipient);
  }
}

function retireScope(scope: ChannelScope): void {
  if (scope.disposing || scope.closeInitiated || scope.leases.size || scope.operations.size) return;

  if (scope.cleanup.size) {
    if (scope.slot.state === "retiring" && !scope.transitionQueued && scope.native.active.get()) {
      scope.transitionQueued = true;

      queueMicrotask(() => {
        scope.transitionQueued = false;

        if (
          scope.slot.scope === scope &&
          !scope.disposing &&
          !scope.closeInitiated &&
          !scope.leases.size &&
          !scope.operations.size &&
          scope.native.active.get()
        )
          scope.slot.state = "ready";
      });
    }

    return;
  }

  beginScopeClose(scope);
  scope.slot.state = "retiring";
  scope.closeInitiated = true;
  scope.disposing = true;

  try {
    scope.retirement.retire();

    if (scope.native.active.get())
      throw lifecycle("Native channel scope retirement did not revoke its authority");

    scope.stopAuthority?.();
    scope.stopAuthority = undefined;
    scope.remove();
  } catch (cause) {
    reportCleanup(scope, cause);
    if (!scope.physical) scope.closeFailures.push(cause);
  } finally {
    scope.disposing = false;
    finishScopeRetirement(scope);
  }
}

function releaseSlot(slot: OperationSlot): void {
  if (!slot.operation && !slot.cleanup.size && slot.binding.slots.get(slot.key) === slot)
    slot.binding.slots.delete(slot.key);

  retireScope(slot.binding.scope);
}

function retainCleanup(slot: OperationSlot): () => void {
  const token = Object.freeze({});
  const scope = slot.binding.scope;

  slot.cleanup.add(token);
  scope.cleanup.add(token);

  return () => {
    if (!slot.cleanup.has(token)) return;

    slot.cleanup.delete(token);
    scope.cleanup.delete(token);

    releaseSlot(slot);
  };
}

function cancelOperation(operation: AnyOperation, reason: unknown): void {
  const existing = operation.cancellation;

  if (existing && operation.phase !== "prepared") {
    const call = operation.call;

    if (!call || existing.callDelivered) return;

    existing.callDelivered = true;

    try {
      call.cancel(existing.cause);
    } catch (cause) {
      reportCleanup(operation.slot.binding.scope, cause, operation.cleanupRecipient);
    }

    return;
  }

  const cancellation = existing ?? { cause: reason, callDelivered: false };

  operation.cancellation = cancellation;

  const callAtStart = operation.call;

  if (callAtStart) cancellation.callDelivered = true;
  operation.closeReceive?.();

  try {
    operation.session?.close(cancellation.cause);
  } catch (cause) {
    reportCleanup(operation.slot.binding.scope, cause, operation.cleanupRecipient);
  }

  for (const sender of operation.senders) {
    try {
      sender.close(cancellation.cause);
    } catch (cause) {
      reportCleanup(operation.slot.binding.scope, cause, operation.cleanupRecipient);
    }
  }

  if (callAtStart) {
    try {
      callAtStart.cancel(cancellation.cause);
    } catch (cause) {
      reportCleanup(operation.slot.binding.scope, cause, operation.cleanupRecipient);
    }

    return;
  }

  const callAfterCallouts = operation.call;

  if (callAfterCallouts) {
    if (!cancellation.callDelivered) {
      cancellation.callDelivered = true;

      try {
        callAfterCallouts.cancel(cancellation.cause);
      } catch (cause) {
        reportCleanup(operation.slot.binding.scope, cause, operation.cleanupRecipient);
      }
    }

    return;
  }

  if (operation.phase === "attaching") {
    operation.outcome = { ok: false, cause: cancellation.cause };
    operation.releaseAttachment();

    return;
  }

  if (operation.phase !== "prepared") return;

  operation.outcome = { ok: false, cause: cancellation.cause };
  operation.phase = "ended";

  revokeChannelCarrier(operation.carrier);
  operation.releaseAttachment();
  operation.rejectTerminal(cancellation.cause);

  if (operation.slot.operation === operation) operation.slot.operation = undefined;

  operation.slot.binding.scope.operations.delete(operation);
  publishOperation(operation);

  releaseSlot(operation.slot);
}

function releaseScopeLease(
  scope: ChannelScope,
  key: object,
  lifetime: AbortSignal,
  contextJoin: DataBindingContextJoin | undefined,
  views: Set<ViewMembership>,
): void {
  const lease = scope.leases.get(key);

  if (!lease || lease.views !== views) return;

  const lastEligible = ![...scope.leases.values()].some(
    (other) => other !== lease && !signalAborted.call(other.lifetime),
  );

  if (lastEligible) {
    scope.slot.state = "retiring";

    if (!scope.closeCompletion && contextJoin) scope.pendingFinalJoins.add(contextJoin);
  }

  removeSignalListener.call(lifetime, "abort", lease.release);

  const closingViews = [...views];

  for (const view of closingViews) view.close(signalReason.call(lifetime));

  scope.leases.delete(key);

  if (contextJoin && !lastEligible && !scope.closeCompletion) contextJoin.complete();

  if (lastEligible) {
    for (const operation of scope.operations)
      cancelOperation(
        operation,
        signalAborted.call(lifetime)
          ? signalReason.call(lifetime)
          : lifecycle("The last channel scope lifetime ended"),
      );
  }

  retireScope(scope);
}

function createScopeLease(
  scope: ChannelScope,
  key: object,
  lifetime: AbortSignal,
  contextJoin: DataBindingContextJoin | undefined,
): ScopeLease {
  const views = new Set<ViewMembership>();
  const lease: ScopeLease = {
    key,
    scope,
    lifetime,
    contextJoin,
    views,
    release: () => releaseScopeLease(scope, key, lifetime, contextJoin, views),
  };

  scope.leases.set(key, lease);
  transferFinalScopeMemberships(scope);
  addSignalListener.call(lifetime, "abort", lease.release, { once: true });

  if (signalAborted.call(lifetime)) lease.release();

  return lease;
}

function acquireScope(
  graph: Graph,
  input: DataBindingEnvironmentInput,
  lifetime: AbortSignal,
  ownerEnvironment?: DataBindingEnvironment,
  trackingOwner?: Owner,
): ScopeLease {
  if (signalAborted.call(lifetime)) throw signalReason.call(lifetime);

  if (ownerEnvironment && ownerEnvironment.lifetime !== lifetime)
    throw lifecycle("A root channel membership requires its exact environment lifetime");

  const key: object = ownerEnvironment ?? lifetime;
  let applications = pools.get(graph);

  if (!applications) {
    applications = new WeakMap();
    pools.set(graph, applications);
  }

  let security = applications.get(input.application);

  if (!security) {
    security = new Map();
    applications.set(input.application, security);
  }

  let slot = security.get(input.security);

  if (slot && slot.state !== "ready")
    throw lifecycle(
      "The matching channel scope is completing an owned transition; acquire again after it retires",
    );

  if (slot) {
    const scope = slot.scope!;
    const existing = scope.leases.get(key);

    if (existing) {
      assertLease(existing);

      return existing;
    }

    const join = ownerEnvironment ? reserveDataBindingContextJoin(ownerEnvironment) : undefined;
    const lease = createScopeLease(scope, key, lifetime, join);

    assertLease(lease);

    return lease;
  }

  const join = ownerEnvironment ? reserveDataBindingContextJoin(ownerEnvironment) : undefined;
  const reservation: ScopeSlot = { state: "creating" };

  security.set(input.security, reservation);

  let physical: PhysicalBindingContextConstruction | undefined;
  let scope: ChannelScope | undefined;

  try {
    physical = acquirePhysicalBindingContext(graph);
    const native = createStreamScope(graph);

    completePhysicalBindingContext(physical, native);
    const retirement = bindPhysicalBindingContextRetirement(physical, native);

    scope = {
      graph,
      native,
      physical,
      slot: reservation,
      retirement,
      remove: () => {
        if (security.get(input.security) === reservation) security.delete(input.security);
      },
      leases: new Map(),
      pendingFinalJoins: new Set(),
      closeFailures: [],
      closeInitiated: false,
      bindings: new Map(),
      ...(trackingOwner && physicalNativeRequestForOwner(trackingOwner)
        ? {
            latestOperations: new WeakMap<object, Map<string, AnyOperation>>(),
            latestRequest: physicalNativeRequestForOwner(trackingOwner),
          }
        : {}),
      operations: new Set(),
      cleanup: new Set(),
      failures: [],
    };
    reservation.scope = scope;
    reservation.state = "ready";

    if (trackingOwner && scope.latestOperations) {
      const tracked = scope;
      const stopTracking = (): void => {
        tracked.latestOperations = undefined;
        tracked.latestRequest = undefined;
      };
      const request = scope.latestRequest;

      if (request) void request.retired.then(stopTracking, stopTracking);
    }

    const lease = createScopeLease(scope, key, lifetime, join);
    const handleInactive = (): void => {
      if (scope!.closeInitiated) return;

      reservation.state = "retiring";
      beginScopeClose(scope!);
      const reason = lifecycle("The native channel context was revoked");

      const currentLeases = [...scope!.leases.values()];

      for (const current of currentLeases) current.release();

      for (const operation of scope!.operations) cancelOperation(operation, reason);

      retireScope(scope!);
    };
    const stop = subscribe(native.active, (active) => {
      if (!active) handleInactive();
    });

    if (scope.closeInitiated) stop();
    else if (native.active.get()) scope.stopAuthority = stop;
    else {
      stop();
      handleInactive();
    }

    assertLease(lease);

    return lease;
  } catch (cause) {
    if (scope) {
      const current = scope.leases.get(key);

      if (current) current.release();
      else if (join && !scope.closeCompletion) scope.pendingFinalJoins.add(join);

      reservation.state = "retiring";
      retireScope(scope);
    } else {
      failPhysicalBindingContext(physical, cause);
      join?.complete();

      if (security.get(input.security) === reservation) security.delete(input.security);
    }

    throw cause;
  }
}

function bindingFor(
  lease: ScopeLease,
  registration: RegisteredChannel<any, any, any, any>,
  member: MemberOf<IncomingDefinition>,
): ChannelBinding {
  const scope = lease.scope;
  const definition = registration.declaration.incoming;
  let members = scope.bindings.get(definition);

  if (!members) {
    members = new Map();
    scope.bindings.set(definition, members);
  }

  let binding = members.get(member);

  if (!binding) {
    const native = scope.native.bind(definition, member);

    assertLease(lease);

    binding = { scope, native, slots: new Map() };
    members.set(member, binding);
  }

  return binding;
}

function assertOperation(operation: AnyOperation): void {
  const scope = operation.slot.binding.scope;

  if (
    scope.slot.state !== "ready" ||
    !scope.native.active.get() ||
    operation.slot.operation !== operation ||
    (operation.phase !== "prepared" &&
      operation.phase !== "attaching" &&
      operation.phase !== "active" &&
      operation.phase !== "draining")
  )
    throw lifecycle("This fixed channel operation is completing retirement");

  if (operation.open && signalAborted.call(operation.open.abortSignal))
    throw signalReason.call(operation.open.abortSignal);
}

function settleTerminal(operation: AnyOperation): void {
  if (!operation.retired || !operation.detachment || !operation.outcome) return;

  if (operation.outcome.ok) operation.resolveTerminal(operation.outcome.value.result);
  else operation.rejectTerminal(operation.outcome.cause);
}

function receiveSource<Incoming>(
  operation: ChannelOperation<any, Incoming, any, any>,
  options: OpenOptions,
): AsyncIterable<Incoming> {
  assertOperation(operation);

  if (
    operation.open ||
    options.graph !== operation.slot.binding.scope.graph.id ||
    options.key !== operation.slot.key
  )
    throw lifecycle("The channel source does not match its reserved native operation");

  operation.open = options;
  let iterator: AsyncIterator<Incoming> | undefined;
  let closing: Promise<IteratorResult<Incoming>> | undefined;
  const done = { done: true as const, value: undefined };

  const canPull = (): boolean => {
    if (operation.cancellation) {
      if (operation.members.size === 0) return false;

      throw operation.cancellation.cause;
    }

    assertOperation(operation);

    return true;
  };

  const close = (): Promise<IteratorResult<Incoming>> => {
    if (closing) return closing;

    const release = retainCleanup(operation.slot);

    // Publish the close before cancellation can reenter, and let any synchronous acquisition finish.
    closing = Promise.resolve().then(async () => {
      const current = iterator;

      iterator = undefined;

      try {
        const returnIterator = current?.return;

        return returnIterator ? await Reflect.apply(returnIterator, current, []) : done;
      } catch (cause) {
        // The SDK joins this rejection through its wrapper return.
        reportCleanup(operation.slot.binding.scope, cause, operation.cleanupRecipient, false);
        throw cause;
      } finally {
        release();
      }
    });
    void closing.catch(() => undefined);

    return closing;
  };

  operation.closeReceive = close;

  return {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          await operation.attached;

          if (!operation.call && operation.outcome && !operation.outcome.ok)
            throw operation.outcome.cause;

          if (!canPull()) return done;

          const call = operation.call;

          if (!call)
            throw operation.outcome && !operation.outcome.ok
              ? operation.outcome.cause
              : lifecycle("The channel did not acquire its native call");

          const release = retainCleanup(operation.slot);

          try {
            if (!iterator) {
              const incoming = call.incoming;

              if (!canPull()) return done;

              const acquireIterator = incoming[Symbol.asyncIterator];

              if (!canPull()) return done;

              iterator = Reflect.apply(acquireIterator, incoming, []);
              if (!canPull()) return done;
            }

            const pull = iterator.next;

            if (!canPull()) return done;

            const next = await Reflect.apply(pull, iterator, []);

            if (
              operation.members.size === 0 &&
              (operation.cancellation !== undefined ||
                operation.phase === "retiring" ||
                operation.phase === "ended" ||
                signalAborted.call(options.abortSignal))
            )
              return done;

            if (!canPull()) return done;

            const exhausted = next.done;

            if (!canPull()) return done;

            if (exhausted) {
              iterator = undefined;
              operation.phase = "retiring";

              return done;
            }

            const value = next.value;

            if (!canPull()) return done;

            return { done: false as const, value };
          } finally {
            release();
          }
        },
        async return() {
          const completion = close();

          cancelOperation(operation, signalReason.call(options.abortSignal));

          // Cancellation may have reentered the synchronous call factory. The Graph must
          // join the returned transport even if iterator cleanup fails first.
          try {
            return await completion;
          } finally {
            await operation.attached;
            await operation.transportReleased;
          }
        },
      };
    },
  };
}

function prepareOperation<Opening, Incoming, Message, Result>(
  lease: ScopeLease,
  registration: RegisteredChannel<Opening, Incoming, Message, Result>,
  member: MemberOf<ChannelDeclaration<Opening, Incoming, Message, Result>["incoming"]>,
  opening: Opening,
  defaults: ChannelDefaults,
  assertCurrent: () => void,
  savedKey?: string,
): ChannelOperation<Opening, Incoming, Message, Result> {
  const assertPreparation = (): void => {
    assertCurrent();
    assertLease(lease);
  };

  assertPreparation();

  const binding = bindingFor(lease, registration, member);

  assertPreparation();

  const resolveKey = registration.recipe.key;
  const key = savedKey === undefined ? resolveKey(opening) : savedKey;

  assertPreparation();

  if (typeof key !== "string" || !key)
    throw new TypeError("A channel key must be a nonempty string");

  let slot = binding.slots.get(key);

  if (!slot) {
    slot = { binding, key, ledger: new ChannelSendLedger(), cleanup: new Set() };
    binding.slots.set(key, slot);
  }

  const current = slot.operation as
    | ChannelOperation<Opening, Incoming, Message, Result>
    | undefined;

  if (current) {
    if (current.phase !== "prepared" && current.phase !== "active")
      throw lifecycle(
        "The matching channel operation is draining or retiring; acquire again after native detachment",
      );

    assertOperation(current);

    return current;
  }

  let resolveTerminal!: (value: Result) => void;
  let rejectTerminal!: (cause: unknown) => void;
  const terminal = new Promise<Result>((resolve, reject) => {
    resolveTerminal = resolve;
    rejectTerminal = reject;
  });
  let releaseAttachment!: () => void;
  const attached = new Promise<void>((resolve) => {
    releaseAttachment = resolve;
  });
  const identity = Object.freeze({});
  let operation!: ChannelOperation<Opening, Incoming, Message, Result>;
  const carrier = issueChannelCarrier(registration, opening, identity, {
    key,
    assertCurrent: () => {
      if (operation) assertOperation(operation);
      else assertPreparation();
    },
    open: (options) => receiveSource(operation, options),
  });

  operation = {
    slot,
    registration,
    opening,
    carrier,
    terminal,
    resolveTerminal,
    rejectTerminal,
    attached,
    releaseAttachment,
    changed: signal(0),
    members: new Set(),
    senders: new Set(),
    phase: "prepared",
    inputFinished: false,
    maxPendingSends: registration.recipe.maxPendingSends ?? defaults.maxPendingSends,
  };
  slot.operation = operation;
  const history = binding.scope.latestOperations;

  if (history) {
    let byKey = history.get(binding.native);

    if (!byKey) {
      byKey = new Map();
      history.set(binding.native, byKey);
    }

    byKey.set(key, operation);
  }

  binding.scope.operations.add(operation);

  void terminal.catch(() => undefined);

  return operation;
}

function attachOperation<Incoming>(
  operation: ChannelOperation<any, Incoming, any, any>,
  recipient: ((cause: unknown) => void) | undefined,
): StreamStore<Incoming> {
  if (operation.store) return operation.store;

  assertOperation(operation);

  const binding = operation.slot.binding;

  if (operation.phase === "prepared") operation.cleanupRecipient = recipient;

  const cleanupRecipient = operation.cleanupRecipient;

  operation.phase = "attaching";
  let session: ScopedStreamSession<Incoming>;

  try {
    session = binding.native.prepare(operation.carrier);
  } catch (cause) {
    operation.phase = "prepared";
    cancelOperation(operation, cause);
    throw cause;
  }

  const store = session.store;

  operation.store = store;
  operation.session = session;

  void session.detached.then((receipt) => {
    if (operation.session !== session) return;

    operation.detachment = receipt;

    if (!operation.call && (receipt.status === "failed" || !operation.outcome))
      operation.outcome = { ok: false, cause: receipt.reason };

    operation.phase = "ended";

    revokeChannelCarrier(operation.carrier);

    queueMicrotask(() => {
      if (operation.slot.operation !== operation || operation.session !== session) return;

      operation.slot.operation = undefined;
      binding.scope.operations.delete(operation);
      operation.retired = true;

      releaseSlot(operation.slot);
      settleTerminal(operation);
    });

    for (const sender of operation.senders) {
      try {
        sender.close(receipt.reason);
      } catch (cause) {
        reportCleanup(binding.scope, cause, cleanupRecipient);
      }
    }

    publishOperation(operation);
  });

  try {
    // Native preparation may finish after its last Owner has already closed.
    const abandoned = operation.cancellation;

    if (abandoned !== undefined) {
      session.close(abandoned.cause);
      throw abandoned.cause;
    }

    assertOperation(operation);
    session.activate();

    if (!session.isCurrent()) {
      // The detachment receipt carries the original failure if activation never opened a call.
      operation.releaseAttachment();
      return store;
    }

    assertOperation(operation);

    if (!operation.open || operation.open.abortSignal !== session.abortSignal)
      throw lifecycle("The native stream returned a different opening session");

    const physical = acquirePhysicalNativeWork(binding.scope.graph, true);
    const release = retainCleanup(operation.slot);
    const transport = Promise.withResolvers<void>();

    operation.transportReleased = transport.promise;
    let call: NativeGrpcCall<Incoming, any, any>;
    let originalRelease: Promise<void>;

    try {
      call = operation.registration.recipe.createCall(operation.opening, {
        abortSignal: session.abortSignal,
        reportCleanupFailure: (cause) => reportCleanup(binding.scope, cause, cleanupRecipient),
      });

      operation.call = call;
      originalRelease = call.released;

      retainPhysicalNativeWork(physical, originalRelease, (reason) =>
        reportCleanup(binding.scope, reason, cleanupRecipient, false),
      );
    } catch (cause) {
      failPhysicalNativeWork(physical, cause);

      if (!operation.call) {
        transport.resolve();
        release();
      } else {
        operation.outcome = { ok: false, cause };
        reportCleanup(binding.scope, cause, cleanupRecipient, false);
      }

      throw cause;
    }

    // A close inside createCall can precede its return. The returned RPC owns the terminal outcome.
    operation.outcome = undefined;
    operation.phase = "active";

    // Only a positive release can discharge the transport's two lifetime obligations.
    Reflect.apply(nativePromiseThen, originalRelease, [
      () => {
        transport.resolve();
        release();
      },
      (reason: unknown) => {
        if (physical === undefined) reportCleanup(binding.scope, reason, cleanupRecipient);
      },
    ]);
    Reflect.apply(nativePromiseThen, call.terminal, [
      (value: NativeGrpcSuccess<any>) => {
        operation.outcome = { ok: true, value };

        if (operation.phase === "active") operation.phase = "draining";

        for (const sender of operation.senders) sender.seal();

        settleTerminal(operation);
      },
      (cause: unknown) => {
        operation.outcome = { ok: false, cause };

        if (operation.phase === "active") operation.phase = "draining";

        for (const sender of operation.senders) sender.seal(cause);

        settleTerminal(operation);
      },
    ]);

    const cancellationBeforePublish = operation.cancellation;

    if (cancellationBeforePublish) {
      operation.phase = "retiring";
      cancelOperation(operation, cancellationBeforePublish.cause);
      operation.releaseAttachment();
      publishOperation(operation);

      return store;
    }

    assertOperation(operation);
    operation.releaseAttachment();
    publishOperation(operation);

    const cancellationAfterPublish = operation.cancellation;

    if (cancellationAfterPublish) {
      operation.phase = "retiring";
      cancelOperation(operation, cancellationAfterPublish.cause);

      return store;
    }

    call.start();
  } catch (cause) {
    cancelOperation(operation, cause);

    operation.releaseAttachment();
    settleTerminal(operation);

    throw cause;
  }

  return store;
}

function assertOutsideBody(owner?: Owner): void {
  if (owner?.executingBody || isExecutingBody() || currentRenderOwner()?.executingBody)
    throw new RenderFault(
      "channel-body",
      "Channel sending and standalone acquisition are forbidden in a component body",
    );
}

function validateDefaults(defaults: ChannelDefaults): void {
  if (
    !Number.isFinite(defaults.sendTimeoutMs) ||
    defaults.sendTimeoutMs <= 0 ||
    !Number.isSafeInteger(defaults.maxPendingSends) ||
    defaults.maxPendingSends <= 0
  )
    throw new TypeError(
      "Channel defaults require a positive finite timeout and positive safe send count",
    );
}

function createView<Opening, Incoming, Message, Result>(
  lease: ScopeLease,
  operation: ChannelOperation<Opening, Incoming, Message, Result>,
  defaults: ChannelDefaults,
  owner?: Owner,
  passiveTarget?: ReturnType<typeof signal<StreamStore<Incoming> | undefined>>,
): ChannelView<Incoming, Message, Result> | StandaloneChannel<Incoming, Message, Result> {
  // Physical cleanup can outlive every view of the operation.
  const context = owner?.context;
  const recipient = context?.onError.bind(context);
  const controller = new AbortController();
  const changed = signal(0);
  const projections = new Set<() => void>();
  let sender: ChannelSender<Message> | undefined;
  const assertMembership = (): void => {
    assertLease(lease);

    if (signalAborted.call(controller.signal)) throw signalReason.call(controller.signal);
  };
  const assertReadable = (): void => {
    changed.get();
    owner?.assertReadable();

    assertMembership();
  };
  const retainProjection = (close: () => void): void => {
    // An authored policy getter can close the view during synchronous setup.
    try {
      assertMembership();
    } catch (cause) {
      try {
        close();
      } catch (cleanup) {
        reportCleanup(lease.scope, cleanup, recipient);
      }

      throw cause;
    }

    projections.add(close);
  };
  const assertUsable = (): void => {
    owner?.assertActive();

    assertMembership();
    assertOutsideBody(owner);
    assertOperation(operation);
  };
  const assertActive = (): void => {
    assertUsable();

    if (operation.phase !== "active") throw lifecycle("The channel is not active for sending");
  };
  const assertSender = (): void => {
    if (passiveTarget && operation.phase === "prepared") assertUsable();
    else assertActive();
  };
  const assertDispatchEligible = (): void => {
    if (owner && !owner.isCommitted()) {
      throw lifecycle("The channel owner is not eligible to dispatch");
    }
  };
  const getSender = (): ChannelSender<Message> => {
    assertSender();

    if (!sender) {
      sender = operation.slot.ledger.createSender({
        // A capacity waiter can own this sender before its first admitted write.
        get call() {
          return operation.call!;
        },
        signal: controller.signal,
        assertActive: assertSender,
        assertDispatchEligible,
        maxPendingSends: operation.maxPendingSends,
        sendTimeoutMs: operation.registration.recipe.sendTimeoutMs ?? defaults.sendTimeoutMs,
        reportCleanupFailure: (cause) => reportCleanup(lease.scope, cause, recipient),
        retain: () => {
          const release = retainCleanup(operation.slot);
          let retention = operation.sendRetention;

          if (!retention) {
            const stop = subscribe(operation.store!, () => {});

            retention = { count: 0, stop };
            operation.sendRetention = retention;
          }

          retention.count++;
          let released = false;

          return () => {
            if (released) return;

            if (retention.count === 1) {
              retention.stop();
              operation.sendRetention = undefined;
            }

            retention.count--;
            released = true;

            release();
          };
        },
      });
      operation.senders.add(sender);

      if (operation.inputFinished) sender.seal();
    }

    return sender;
  };
  const membership: ViewMembership = {
    close(reason = new DOMException("Channel view closed", "AbortError")) {
      if (signalAborted.call(controller.signal)) return;

      controller.abort(reason);
      sender?.close(reason);

      if (sender) operation.senders.delete(sender);

      const closingProjections = [...projections];

      for (const close of closingProjections) {
        try {
          close();
        } catch (cause) {
          reportCleanup(lease.scope, cause, recipient);
        }
      }

      lease.views.delete(membership);
      operation.members.delete(membership);
      if (owner) removeSignalListener.call(owner.signal, "abort", onOwnerAbort);

      try {
        changed.update((version) => version + 1);
      } catch (cause) {
        reportCleanup(lease.scope, cause, recipient);
      }

      if (
        (operation.phase === "prepared" || operation.phase === "attaching") &&
        operation.members.size === 0
      )
        cancelOperation(operation, reason);
    },
  };
  const onOwnerAbort = (): void =>
    membership.close(owner ? signalReason.call(owner.signal) : undefined);

  lease.views.add(membership);
  operation.members.add(membership);
  if (owner) addSignalListener.call(owner.signal, "abort", onOwnerAbort, { once: true });

  owner?.onRelease(() => membership.close(signalReason.call(owner.signal)));

  const source = (): StreamStore<Incoming> => {
    assertReadable();

    return attachOperation(operation, recipient);
  };

  // A resumed Page can publish its claimed Store without opening an RPC.
  if (!owner) source();
  else if (!passiveTarget)
    owner.onCommit(() => {
      if (!signalAborted.call(controller.signal)) source();
    });

  const activateForUse = (): void => {
    if (!passiveTarget || operation.phase !== "prepared") return;

    assertUsable();
    assertDispatchEligible();
    source();
  };

  let deferredTerminal: Promise<Result> | undefined;

  const observeTerminal = (): Promise<Result> => {
    const terminal = operation.terminal;

    if (
      !owner ||
      !passiveTarget ||
      operation.phase !== "prepared" ||
      signalAborted.call(controller.signal)
    )
      return terminal;

    if (owner.isCommitted()) {
      try {
        activateForUse();
      } catch (cause) {
        if (!operation.cancellation) return Promise.reject<Result>(cause);
      }

      return terminal;
    }

    if (deferredTerminal) return deferredTerminal;

    // Unlike onCommit, publication checks revisit retained and deferred subtrees.
    deferredTerminal = new Promise<Result>((resolve, reject) => {
      const detach = (): void => {
        owner.publicationChecks.delete(publish);
        removeSignalListener.call(controller.signal, "abort", detach);
      };
      const publish = (): void => {
        if (!owner.isCommitted()) return;

        detach();
        if (signalAborted.call(controller.signal) || operation.phase !== "prepared") return;

        try {
          activateForUse();
        } catch (cause) {
          if (!operation.cancellation) reject(cause);
        }
      };

      void terminal.then(resolve, reject);
      void terminal.then(detach, detach);
      owner.publicationChecks.add(publish);
      addSignalListener.call(controller.signal, "abort", detach, { once: true });
      owner.context.scheduler.requestEffects();
    });

    return deferredTerminal;
  };

  const facet =
    <T>(
      read: (store: StreamStore<Incoming>) => T,
      dormant: T,
      reportPageValue = false,
    ): (() => T) =>
    () => {
      assertReadable();
      operation.changed.get();

      const claimedStore = passiveTarget?.get();
      const store = operation.store ?? claimedStore;

      if (!store) return dormant;

      const value = read(store);

      if (
        reportPageValue &&
        owner &&
        passiveTarget &&
        claimedStore &&
        operation.slot.operation === operation &&
        currentRenderOwner() === owner
      )
        recordPageChannelValueRead(owner, passiveTarget, claimedStore);

      return value;
    };
  const reads = {
    value: facet((store) => store.value.get(), undefined, true),
    available: facet((store) => store.available.get(), false),
    pending: facet((store) => store.pending.get(), false),
    error: facet((store) => store.error.get(), undefined),
    status: facet((store) => store.status.get(), "empty" as const),
  };
  const state = {
    key: operation.slot.key as StreamStore<Incoming>["key"],
    graph: lease.scope.graph.id,
    send(message: Message, options?: Parameters<ChannelSender<Message>["send"]>[1]) {
      if (passiveTarget && operation.phase === "prepared" && options !== undefined) {
        const check = (): void => {
          assertUsable();
          assertDispatchEligible();
        };

        check();
        const captured = captureOptions(options, true, check);

        check();

        if (captured.signal && signalAborted.call(captured.signal))
          throw signalReason.call(captured.signal);

        options = captured;
      }

      activateForUse();
      assertActive();
      assertDispatchEligible();

      const handle = getSender().send(message, options);

      return owner ? registerFrameworkAwaitable(handle, owner, "task") : handle;
    },
    waitForCapacity(options?: { readonly signal?: AbortSignal }) {
      return getSender().waitForCapacity(options);
    },
    finish() {
      activateForUse();
      assertActive();
      assertDispatchEligible();

      if (!operation.finish) {
        operation.inputFinished = true;

        for (const current of operation.senders) current.seal();

        const call = operation.call!;

        operation.finish = Promise.resolve().then(() => {
          assertOperation(operation);

          return call.finish();
        });
      }

      return operation.finish;
    },
    close: membership.close,
    // The public channel contract awaits this fixed RPC terminal.
    // oxlint-disable-next-line unicorn/no-thenable
    then<Success = Result, Failure = never>(
      fulfilled?: ((result: Result) => Success | PromiseLike<Success>) | null,
      rejected?: ((reason: unknown) => Failure | PromiseLike<Failure>) | null,
    ) {
      return observeTerminal().then(fulfilled, rejected);
    },
  };

  if (owner) {
    function projectOwner(
      policy: AccumulatePolicy,
    ): ChannelProjection<Incoming, readonly Incoming[]>;
    function projectOwner<Value>(
      policy: ReducePolicy<Incoming, Value>,
    ): ChannelProjection<Incoming, Value>;
    function projectOwner<Value>(
      policy: FeedPolicy<Incoming, Value>,
    ): ChannelProjection<Incoming, Value> {
      assertReadable();

      const control = createFeedController(owner!, source, policy);
      const closed = signal(false);
      const close = (): void => {
        if (closed.peek()) return;

        control.close();
        closed.set(true);
        projections.delete(close);
      };
      const projection = control.view;
      const guarded =
        <T>(read: () => T): (() => T) =>
        () => {
          assertReadable();

          return read();
        };

      retainProjection(close);

      return Object.freeze({
        value: guarded(projection.value),
        pending: guarded(() => !closed.get() && projection.pending()),
        error: guarded(projection.error),
        status: guarded(() => (closed.get() ? "closed" : projection.status())),
        close,
      });
    }

    const view = Object.assign(state, reads, { project: projectOwner }) as ChannelView<
      Incoming,
      Message,
      Result
    >;
    const terminalForOwner = (): Promise<Result> => {
      if (!owner.isCommitted())
        throw new RenderFault(
          "channel-dormant-await",
          "A prepared channel cannot be awaited in a component body before owner commit",
        );

      return observeTerminal();
    };

    return Object.freeze(
      registerFrameworkAwaitable(view, owner, "task", terminalForOwner, terminalForOwner),
    );
  }

  function projectStandalone(policy: AccumulatePolicy): Projection<readonly Incoming[]>;
  function projectStandalone<Value>(policy: ReducePolicy<Incoming, Value>): Projection<Value>;
  function projectStandalone<Value>(policy: FeedPolicy<Incoming, Value>): Projection<Value> {
    assertReadable();

    const projection = project(operation.store!, policy) as Projection<Value>;
    const close = (): void => {
      projection.close();
      projections.delete(close);
    };
    const guarded = <T>(read: () => T) =>
      computed(() => {
        assertReadable();

        return read();
      });

    retainProjection(close);

    return Object.freeze({
      value: guarded(() => projection.value.get()),
      status: guarded(() => projection.status.get()),
      error: guarded(() => projection.error.get()),
      close,
    });
  }

  const standalone = Object.assign(state, {
    value: computed(reads.value),
    available: computed(reads.available),
    pending: computed(reads.pending),
    error: computed(reads.error),
    status: computed(reads.status),
    project: projectStandalone,
  });

  return Object.freeze(standalone) as StandaloneChannel<Incoming, Message, Result>;
}

/**
 * Prepare a fixed owner-bound operation. Resumed readers keep their claimed Store until demand.
 * @param owner - Actual component owner used for lifetime and await provenance.
 * @param graph - Actual request-substituted native graph.
 * @param declaration - Genuine registered one-leaf contract declaration.
 * @param incomingMember - Exact raw member at that declaration's contract path.
 * @param opening - Original opening input for this view.
 * @param resolveEnvironment - Current root environment resolver for this fresh acquisition only.
 * @param defaults - Resolved actual compiled project policy.
 * @param savedKey - Original key from the verified passive call, when resuming a page.
 * @returns The fixed view and its binding. Reading the session checks membership without opening it.
 * @internal
 */
export function createChannelView<Opening, Incoming, Message, Result>(
  owner: Owner,
  graph: Graph,
  declaration: ChannelDeclaration<Opening, Incoming, Message, Result>,
  incomingMember: MemberOf<ChannelDeclaration<Opening, Incoming, Message, Result>["incoming"]>,
  opening: Opening,
  resolveEnvironment: () => DataBindingEnvironment,
  defaults: ChannelDefaults,
  savedKey?: string,
): {
  readonly view: ChannelView<Incoming, Message, Result>;
  readonly environment: DataBindingEnvironment;
  readonly binding: ScopedStreamBinding<ChannelCarrier<Opening>, Incoming>;
  readonly key: string;
  readonly opening: Opening;
  readonly session: () => ScopedStreamSession<Incoming> | undefined;
  readonly preparePageAdoption: (
    existing?: PassiveTransferClaim<Incoming, never, StreamStore<Incoming>>,
  ) => {
    readonly claim: PassiveTransferClaim<Incoming, never, StreamStore<Incoming>>;
    readonly receiver: ScopedStreamSession<Incoming> | undefined;
    readonly target: ReturnType<typeof signal<StreamStore<Incoming> | undefined>>;
    readonly construction: ReturnType<
      typeof captureReactiveConstruction<StreamStore<Incoming> | undefined>
    >;
    readonly recheck: () => void;
  };
} {
  owner.assertActive();
  validateDefaults(defaults);

  const environment = resolveEnvironment();
  const assertCurrent = (): void => {
    owner.assertActive();

    if (signalAborted.call(environment.lifetime)) throw signalReason.call(environment.lifetime);
  };

  assertCurrent();

  if (
    defaults.sendTimeoutMs !== environment.channelDefaults.sendTimeoutMs ||
    defaults.maxPendingSends !== environment.channelDefaults.maxPendingSends
  )
    throw new TypeError(
      "Channel acquisition defaults do not match the actual root environment policy",
    );

  const registration = registeredChannel(declaration);

  if (!registration) throw new TypeError("The contract leaf is not a registered channel");

  const epoch = graph.resetVersion.peek();
  const trackingOwner = owner.context.target === "server" ? owner : undefined;
  const lease = acquireScope(graph, environment, environment.lifetime, environment, trackingOwner);
  const operation = prepareOperation(
    lease,
    registration,
    incomingMember,
    opening,
    defaults,
    assertCurrent,
    savedKey,
  );

  assertCurrent();

  const passiveTarget =
    savedKey === undefined ? undefined : signal<StreamStore<Incoming> | undefined>(undefined);
  const view = createView(lease, operation, defaults, owner, passiveTarget) as ChannelView<
    Incoming,
    Message,
    Result
  >;
  const { slot } = operation;
  const { scope } = lease;

  const session = (): ScopedStreamSession<Incoming> | undefined => {
    owner.assertActive();
    const liveSlot = slot.binding.slots.get(slot.key);
    const completed =
      operation.phase === "ended" &&
      operation.retired === true &&
      operation.detachment?.status === "closed" &&
      operation.outcome?.ok === true &&
      scope.latestRequest !== undefined &&
      scope.latestRequest === physicalNativeRequestForOwner(owner) &&
      scope.latestOperations?.get(slot.binding.native)?.get(slot.key) === operation &&
      (liveSlot === undefined || liveSlot === slot) &&
      (slot.operation === undefined || slot.operation === operation);

    if (
      signalAborted.call(lease.lifetime) ||
      graph.resetVersion.peek() !== epoch ||
      scope.slot.state !== "ready" ||
      scope.slot.scope !== scope ||
      scope.leases.get(environment) !== lease ||
      scope.bindings.get(declaration.incoming)?.get(incomingMember) !== slot.binding ||
      (!completed &&
        (liveSlot !== slot || slot.operation !== operation || !scope.operations.has(operation))) ||
      operation.registration !== registration ||
      ![...operation.members].some(
        (member) => member.close === view.close && lease.views.has(member),
      )
    )
      throw lifecycle("The checked Channel view no longer owns its original operation");

    const session = operation.session;

    if (
      session === undefined
        ? operation.phase !== "prepared" || operation.store !== undefined
        : session.store !== operation.store ||
          (!completed &&
            ((operation.phase !== "active" && operation.phase !== "draining") ||
              !session.isCurrent()))
    )
      throw lifecycle("The checked Channel session changed during capture");

    return session;
  };

  return {
    view,
    environment,
    binding: slot.binding.native,
    key: slot.key,
    opening,
    session,
    preparePageAdoption(existing) {
      if (!passiveTarget)
        throw lifecycle("Only a prepared browser Channel can reserve a page value");

      const receiver = session();
      const recheckReceiver = (): void => {
        if (session() !== receiver)
          throw lifecycle("The local Channel session changed during adoption");
      };

      if (existing !== undefined && slot.pageClaim !== existing)
        throw lifecycle("The Channel page claim belongs to another operation");

      if (existing === undefined && slot.pageClaim !== undefined)
        throw lifecycle("The Channel operation already owns a page claim");

      const construction = captureReactiveConstruction(passiveTarget);
      const claim = existing ?? slot.binding.native.prepareAdoption(slot.key);

      try {
        recheckReceiver();
      } catch (cause) {
        if (existing === undefined) {
          try {
            claim.discard();
          } catch (cleanup) {
            throw new AggregateError([cause, cleanup], "Channel page claim preparation failed");
          }
        }

        throw cause;
      }

      if (existing === undefined) {
        slot.pageClaim = claim;
        void claim.retired.then(
          () => {
            if (slot.pageClaim === claim) slot.pageClaim = undefined;
          },
          () => {
            if (slot.pageClaim === claim) slot.pageClaim = undefined;
          },
        );
      }

      return Object.freeze({
        claim,
        receiver,
        target: passiveTarget,
        construction,
        recheck() {
          recheckReceiver();
          if (slot.pageClaim !== claim) throw lifecycle("The Channel page claim has retired");
        },
      });
    },
  };
}

function originalMember(
  graph: Graph,
  contract: Contract,
  registration: RegisteredChannel<any, any, any, any>,
): MemberOf<IncomingDefinition> {
  const visit = (declarations: object, api: object): MemberOf<IncomingDefinition> | undefined => {
    for (const property of Reflect.ownKeys(declarations)) {
      const declared = Object.getOwnPropertyDescriptor(declarations, property);

      // Only own data entries can lead to a Channel. Never invoke a sibling getter here.
      if (!declared || !("value" in declared)) continue;
      const actual = Object.getOwnPropertyDescriptor(api, property);

      if (!actual || !("value" in actual))
        throw new TypeError("Channel lookup requires matching own-data contract members");

      const found = registeredChannel(declared.value);

      if (found === registration) {
        const incoming = Object.getOwnPropertyDescriptor(actual.value, "incoming");

        if (!incoming || !("value" in incoming) || typeof incoming.value !== "function")
          throw new TypeError("The graph's channel incoming member is malformed");

        return incoming.value;
      }

      if (
        declared.value !== null &&
        typeof declared.value === "object" &&
        !Object.hasOwn(declared.value, "kind") &&
        actual.value !== null &&
        typeof actual.value === "object"
      ) {
        const nested = visit(declared.value, actual.value);

        if (nested) return nested;
      }
    }

    return undefined;
  };
  const member = visit(contract.operations, graph.api);

  if (!member)
    throw new TypeError("The registered channel is not present at a matching graph contract path");

  return member;
}

/**
 * Acquire a channel outside a component using an explicit compatible data scope.
 * @param graph - Actual native graph containing the original channel member.
 * @param contract - Explicit declaration tree matching that graph API.
 * @param declaration - Genuine channel leaf present in that tree.
 * @param opening - Authored opening input, separate from every outgoing message.
 * @param context - Genuine application/security identities and this caller's lifetime.
 * @returns A fixed native-readable view sharing compatible root and standalone operations.
 * @throws TypeError for malformed scope/provenance or an operation completing retirement.
 * @throws RenderFault when called as a component-body effect.
 */
export function bindChannel<Opening, Incoming, Message, Result>(
  graph: Graph,
  contract: Contract,
  declaration: ChannelDeclaration<Opening, Incoming, Message, Result>,
  opening: NoInfer<Opening>,
  context: StandaloneChannelContext,
): StandaloneChannel<Incoming, Message, Result> {
  assertOutsideBody();

  const input = normalizeStandaloneChannelContext(context);
  const registration = registeredChannel(declaration);

  if (!registration) throw new TypeError("A standalone channel requires genuine registration");

  const member = originalMember(graph, contract, registration);
  const lease = acquireScope(graph, input, input.lifetime);
  const operation = prepareOperation(
    lease,
    registration,
    member,
    opening,
    input.channelDefaults,
    () => assertLease(lease),
  );

  return createView(lease, operation, input.channelDefaults) as StandaloneChannel<
    Incoming,
    Message,
    Result
  >;
}
