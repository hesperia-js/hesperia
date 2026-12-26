import { mount } from "hesperia/runtime";
import { Router } from "hesperia/routing";
import type { Component } from "hesperia";
import { createRuntimeRoot } from "../../../packages/hesperia/dist/runtime/dom.js";
import { installRootProjectPolicy } from "../../../packages/hesperia/dist/runtime/project-policy.js";
import {
  createRouteHost,
  type RouteHostModule,
} from "../../../packages/hesperia/dist/routing/route-host.js";
import {
  applyRecoveryNativeLatestTablePlan,
  armRecoveryNativeTableReentry,
  asyncEvents,
  awaitedChildBodies,
  createAsyncBoundary,
  createCachedRecoveryPage,
  createIndependentParent,
  createRecoveryAwayPage,
  createRecoveryOutside,
  recoveryChildBodies,
  recoveryLifecycle,
  recoveryNativeFramePagehide,
  recoveryNativeTableReentrySnapshot,
  recoveryOutsideBodies,
  recoveryParentBodies,
  recoveryProbeReady,
  refusedChildBodies,
} from "../Async.tsx";
import {
  beginReset,
  probeDisposedViewSource,
  probeStaleAccessor,
  resetIdentity,
  resetState,
  savedQueryValue,
  savedSourceState,
} from "./async-recovery-api.ts";

const errors: string[] = [];
const independentErrors: string[] = [];
const recoveryErrors: string[] = [];

interface RecoveryErrorDetail {
  readonly name: string;
  readonly message: string;
  readonly isDOMException: boolean;
  readonly aggregateErrors: readonly RecoveryErrorDetail[];
  readonly cause?: RecoveryErrorDetail;
}

function describeRecoveryError(error: unknown, ancestors = new Set<object>()): RecoveryErrorDetail {
  const object = error !== null && typeof error === "object" ? error : undefined;
  const name = object && "name" in object ? String(object.name) : "Error";
  const message = object && "message" in object ? String(object.message) : String(error);
  const isDOMException = typeof DOMException !== "undefined" && error instanceof DOMException;

  if (object && ancestors.has(object))
    return { name, message, isDOMException, aggregateErrors: [] };

  const nextAncestors = new Set(ancestors);

  if (object) nextAncestors.add(object);

  const aggregateErrors =
    error instanceof AggregateError
      ? Array.from(error.errors, (nested) => describeRecoveryError(nested, nextAncestors))
      : [];
  const cause =
    object && "cause" in object
      ? describeRecoveryError((object as { readonly cause?: unknown }).cause, nextAncestors)
      : undefined;
  const detail: RecoveryErrorDetail = { name, message, isDOMException, aggregateErrors };

  return cause === undefined ? detail : { ...detail, cause };
}

const recoveryErrorObjects: unknown[] = [];
let recoveryNativeDisposalMode = false;
let recoveryNativeOwnerDisposePromise: Promise<void> | undefined;
let recoveryNativeSchedulerSettledPromise: Promise<void> | undefined;
let recoveryNativeOwnerDisposalObservation:
  | ReturnType<typeof captureRecoveryNativeDisposalObservation>
  | undefined;
let recoveryNativeSchedulerObservation:
  | ReturnType<typeof captureRecoveryNativeDisposalObservation>
  | undefined;
const recoveryNativeDisposalErrors: unknown[] = [];
let recoveryNativeSettlementSentinelRan = false;
let recoveryNativeLatestPlanMode = false;
let recoveryNativeResetSettledPromise: Promise<void> | undefined;
let recoveryNativeResetSettlementSentinelRan = false;
let recoveryNativeResetObservation:
  | ReturnType<typeof captureRecoveryNativeResetObservation>
  | undefined;
const recoveryNativeResetErrors: unknown[] = [];

function recordRecoveryError(error: unknown): void {
  recoveryErrorObjects.push(error);
  recoveryErrors.push(error instanceof Error ? error.message : String(error));
}

const recoveryMode = new URL(window.location.href).searchParams.has("reset");
const recoveryContainer = recoveryMode ? document.getElementById("independent-app")! : undefined;
const recoveryPageTarget = recoveryContainer ? document.createElement("div") : undefined;
const recoveryOutsideTarget = recoveryContainer ? document.createElement("div") : undefined;

if (recoveryPageTarget && recoveryOutsideTarget)
  recoveryContainer!.append(recoveryPageTarget, recoveryOutsideTarget);

const primary = mount(
  document.getElementById("async-app")!,
  createAsyncBoundary,
  {},
  {
    onError: (error) => errors.push(error instanceof Error ? error.message : String(error)),
  },
);
const independent = recoveryMode
  ? undefined
  : mount(
      document.getElementById("independent-app")!,
      createIndependentParent,
      {},
      {
        onError: (error) =>
          independentErrors.push(error instanceof Error ? error.message : String(error)),
      },
    );
const recoveryRuntime = recoveryPageTarget
  ? createRuntimeRoot(recoveryPageTarget, {
      onError: recordRecoveryError,
    })
  : undefined;

// This route fixture creates its own root, so it must install the compiled page policy before preparation.
if (recoveryRuntime) installRootProjectPolicy(recoveryRuntime.owner, createCachedRecoveryPage);

const recoveryHost =
  recoveryRuntime && recoveryPageTarget
    ? createRouteHost(recoveryRuntime, recoveryPageTarget)
    : undefined;

recoveryRuntime?.owner.commit();

const recoveryOutside = recoveryOutsideTarget
  ? mount(
      recoveryOutsideTarget,
      createRecoveryOutside,
      {},
      {
        onError: recordRecoveryError,
      },
    )
  : undefined;
const recoveryPage: RouteHostModule = {
  node: {},
  definition: createCachedRecoveryPage as Component<unknown>,
};
const recoveryAwayPage: RouteHostModule = {
  node: {},
  definition: createRecoveryAwayPage as Component<unknown>,
};
let recoveryRouter: Router | undefined;

if (recoveryRuntime && recoveryHost) {
  const host = recoveryHost;

  recoveryRouter = new Router({
    window,
    pageCacheSize: 1,
    onError: recordRecoveryError,

    resolve(url) {
      const page = url.pathname === "/async-recovery-away" ? recoveryAwayPage : recoveryPage;

      return {
        params: {},
        departingOwners: host.departingOwners([]),

        prepare(inputs) {
          return host.prepare({
            layouts: [],
            page: { node: page.node, definition: page.definition, props: () => ({}) },
            inputs,
          });
        },
      };
    },
  });
}

type NativeDOMTraceMethod = "appendChild" | "insertBefore" | "removeChild";

interface NativeDOMTraceRawEvent {
  readonly sequence: number;
  readonly kind: string;
  readonly method?: NativeDOMTraceMethod;
  readonly callId?: number;
  readonly receiver?: unknown;
  readonly args?: readonly unknown[];
  readonly result?: unknown;
  readonly error?: unknown;
  readonly hasError?: boolean;
  readonly eventOrdinal?: number;
  readonly activeCallIds: readonly number[];
  readonly pagehideStack: readonly number[];
}

interface NativeDOMTraceDescriptor {
  readonly method: NativeDOMTraceMethod;
  readonly descriptor: PropertyDescriptor;
}

let nativeDOMTraceActive = false;
let nativeDOMTraceSequence = 0;
let nativeDOMTraceNextCallId = 0;
let nativeDOMTraceNextObjectId = 0;
let nativeDOMTraceEvents: NativeDOMTraceRawEvent[] = [];
let nativeDOMTraceCallStack: number[] = [];
let nativeDOMTracePagehideStack: number[] = [];
let nativeDOMTraceDescriptors: NativeDOMTraceDescriptor[] | undefined;
let nativeDOMTraceRequested = false;
let nativeDOMTraceCompletedSnapshot: ReturnType<typeof nativeDOMTraceSnapshot> | undefined;
let nativeDOMTraceIds = new WeakMap<object, number>();
let nativeDOMTraceLabels = new WeakMap<object, string>();
let nativeDOMTraceTargets: { readonly role: string; readonly node: object }[] = [];

function nativeDOMTraceObjectId(value: unknown): number | null {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return null;

  const object = value as object;
  let id = nativeDOMTraceIds.get(object);

  if (id === undefined) {
    id = ++nativeDOMTraceNextObjectId;
    nativeDOMTraceIds.set(object, id);
  }

  return id;
}

function nativeDOMTraceReference(value: unknown) {
  if (value !== null && (typeof value === "object" || typeof value === "function")) {
    const object = value as object;
    const role = nativeDOMTraceLabels.get(object) ?? null;
    let kind = "object";

    if (typeof Node !== "undefined" && value instanceof Node)
      kind = "node-type-" + String((value as Node).nodeType);

    return { id: nativeDOMTraceObjectId(value), role, kind };
  }

  return {
    id: null,
    role: null,
    kind: typeof value,
    primitive:
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
        ? value
        : String(value),
  };
}

function nativeDOMTracePush(
  event: Omit<NativeDOMTraceRawEvent, "sequence" | "activeCallIds" | "pagehideStack">,
): void {
  if (!nativeDOMTraceActive) return;

  nativeDOMTraceEvents.push({
    ...event,
    sequence: ++nativeDOMTraceSequence,
    activeCallIds: [...nativeDOMTraceCallStack],
    pagehideStack: [...nativeDOMTracePagehideStack],
  });
}

function nativeDOMTraceSnapshot() {
  return {
    targets: nativeDOMTraceTargets.map(({ role, node }) => ({
      role,
      id: nativeDOMTraceObjectId(node),
    })),
    events: nativeDOMTraceEvents.map((event) => ({
      sequence: event.sequence,
      kind: event.kind,
      method: event.method,
      callId: event.callId,
      receiver: "receiver" in event ? nativeDOMTraceReference(event.receiver) : undefined,
      args: event.args?.map((value) => nativeDOMTraceReference(value)),
      result: "result" in event ? nativeDOMTraceReference(event.result) : undefined,
      error: event.hasError
        ? { id: nativeDOMTraceObjectId(event.error), detail: describeRecoveryError(event.error) }
        : undefined,
      eventOrdinal: event.eventOrdinal,
      activeCallIds: [...event.activeCallIds],
      pagehideStack: [...event.pagehideStack],
    })),
  };
}

function restoreRecoveryNativeDOMTrace(): void {
  nativeDOMTraceActive = false;
  nativeDOMTraceRequested = false;
  const installed = nativeDOMTraceDescriptors;

  if (!installed) return;

  let snapshotFailed = false;
  let snapshotError: unknown;

  if (!nativeDOMTraceCompletedSnapshot) {
    try {
      nativeDOMTraceCompletedSnapshot = nativeDOMTraceSnapshot();
    } catch (error) {
      snapshotFailed = true;
      snapshotError = error;
    }
  }

  let restoreFailed = false;
  let restoreError: unknown;

  for (const { method, descriptor } of [...installed].reverse()) {
    try {
      Object.defineProperty(Node.prototype, method, descriptor);
    } catch (error) {
      if (!restoreFailed) {
        restoreFailed = true;
        restoreError = error;
      }
    }
  }

  if (restoreFailed) throw restoreError;

  nativeDOMTraceDescriptors = undefined;

  if (snapshotFailed) throw snapshotError;
}

function beginRecoveryNativeDOMTrace(): boolean {
  if (!nativeDOMTraceRequested) return false;

  if (nativeDOMTraceDescriptors) throw new Error("The recovery native DOM trace is already armed");

  const table = document.querySelector<HTMLTableElement>("#recovery-native-table");
  const frame = document.querySelector<HTMLIFrameElement>('iframe[name="recovery-native-frame"]');
  const row = frame?.closest("tr");
  const rowParent = row?.parentNode;

  if (!table || !frame || !(row instanceof HTMLTableRowElement) || !rowParent)
    throw new Error("The recovery native DOM trace targets are missing");

  nativeDOMTraceActive = false;
  nativeDOMTraceSequence = 0;
  nativeDOMTraceNextCallId = 0;
  nativeDOMTraceNextObjectId = 0;
  nativeDOMTraceEvents = [];
  nativeDOMTraceCallStack = [];
  nativeDOMTracePagehideStack = [];
  nativeDOMTraceIds = new WeakMap();
  nativeDOMTraceLabels = new WeakMap();
  nativeDOMTraceTargets = [
    { role: "table", node: table },
    { role: "frame", node: frame },
    { role: "row", node: row },
    { role: "row-parent", node: rowParent },
  ];

  for (const { role, node } of nativeDOMTraceTargets) {
    nativeDOMTraceLabels.set(node, role);
    nativeDOMTraceObjectId(node);
  }

  const methods: readonly NativeDOMTraceMethod[] = ["appendChild", "insertBefore", "removeChild"];
  const installed: NativeDOMTraceDescriptor[] = [];

  try {
    for (const method of methods) {
      const descriptor = Object.getOwnPropertyDescriptor(Node.prototype, method);

      if (!descriptor || descriptor.configurable !== true || typeof descriptor.value !== "function")
        throw new Error("The native Node method cannot be instrumented: " + method);

      installed.push({ method, descriptor });
      const original = descriptor.value as (...args: unknown[]) => unknown;
      const wrapped = function (this: Node, ...args: unknown[]): unknown {
        if (!nativeDOMTraceActive) return Reflect.apply(original, this, args);

        const callId = ++nativeDOMTraceNextCallId;

        nativeDOMTraceCallStack.push(callId);
        nativeDOMTracePush({
          kind: "native-enter",
          method,
          callId,
          receiver: this,
          args: [...args],
        });

        try {
          const result = Reflect.apply(original, this, args);

          nativeDOMTracePush({
            kind: "native-return",
            method,
            callId,
            receiver: this,
            args: [...args],
            result,
          });
          return result;
        } catch (error) {
          nativeDOMTracePush({
            kind: "native-throw",
            method,
            callId,
            receiver: this,
            args: [...args],
            error,
            hasError: true,
          });
          throw error;
        } finally {
          nativeDOMTraceCallStack.pop();
        }
      };

      Object.defineProperty(Node.prototype, method, { ...descriptor, value: wrapped });
    }

    nativeDOMTraceDescriptors = installed;
    nativeDOMTraceActive = true;
    return true;
  } catch (error) {
    let restoreFailed = false;
    let restoreError: unknown;

    for (const { method, descriptor } of installed.reverse()) {
      try {
        Object.defineProperty(Node.prototype, method, descriptor);
      } catch (failure) {
        if (!restoreFailed) {
          restoreFailed = true;
          restoreError = failure;
        }
      }
    }

    nativeDOMTraceRequested = false;

    if (restoreFailed) {
      nativeDOMTraceDescriptors = installed;
      throw new AggregateError([error, restoreError], "The native DOM trace could not be restored");
    }

    throw error;
  }
}

function armRecoveryNativeDOMTrace(): void {
  if (nativeDOMTraceDescriptors) throw new Error("Cannot rearm native DOM tracing during a setter");

  nativeDOMTraceRequested = true;
  nativeDOMTraceCompletedSnapshot = undefined;
  nativeDOMTraceSequence = 0;
  nativeDOMTraceNextCallId = 0;
  nativeDOMTraceNextObjectId = 0;
  nativeDOMTraceEvents = [];
  nativeDOMTraceCallStack = [];
  nativeDOMTracePagehideStack = [];
  nativeDOMTraceIds = new WeakMap();
  nativeDOMTraceLabels = new WeakMap();
  nativeDOMTraceTargets = [];
}

function endRecoveryNativeDOMTrace(): void {
  try {
    nativeDOMTraceCompletedSnapshot = nativeDOMTraceSnapshot();
  } finally {
    nativeDOMTraceRequested = false;
    restoreRecoveryNativeDOMTrace();
  }
}

function getRecoveryNativeDOMTrace() {
  return nativeDOMTraceCompletedSnapshot ?? nativeDOMTraceSnapshot();
}

function captureRecoveryNativeDisposalObservation() {
  const probe = recoveryNativeTableReentrySnapshot();

  return {
    callbackCount: probe.callbackCount,
    callbackEventOrdinal: probe.callbackEventOrdinal,
    callbackDuringMove: probe.callbackDuringMove,
    callbackInSetterStack: probe.callbackInSetterStack,
    moveActive: probe.moveActive,
    moveReturned: probe.moveReturned,
    settlementSentinelRan: recoveryNativeSettlementSentinelRan,
    ownerDisposalStarted: recoveryNativeOwnerDisposePromise !== undefined,
    tablePresent: document.querySelector("#recovery-native-table") !== null,
  };
}

function captureRecoveryNativeResetObservation() {
  const probe = recoveryNativeTableReentrySnapshot();
  const table = document.querySelector<HTMLTableElement>("#recovery-native-table");
  const frame = document.querySelector<HTMLIFrameElement>('iframe[name="recovery-native-frame"]');
  const tracedFrame = nativeDOMTraceTargets.find((target) => target.role === "frame")?.node;

  return {
    callbackDuringMove: probe.callbackDuringMove,
    callbackInSetterStack: probe.callbackInSetterStack,
    moveActive: probe.moveActive,
    moveReturned: probe.moveReturned,
    settlementSentinelRan: recoveryNativeResetSettlementSentinelRan,
    tablePresent: table !== null,
    rowOrder: table ? [...table.querySelectorAll("tr")].map((row) => row.id) : [],
    sameFrame: frame !== null && frame === tracedFrame,
  };
}

function armRecoveryNativeReset(): boolean {
  recoveryNativeLatestPlanMode = false;
  recoveryNativeResetSettledPromise = undefined;
  recoveryNativeResetObservation = undefined;
  recoveryNativeResetSettlementSentinelRan = false;
  recoveryNativeResetErrors.length = 0;
  return armRecoveryNativeTableReentry();
}

function armRecoveryNativeLatestPlan(): boolean {
  const armed = armRecoveryNativeReset();

  recoveryNativeLatestPlanMode = armed;
  return armed;
}

function observeRecoveryNativeReset(): void {
  if (!recoveryRuntime) throw new Error("The recovery runtime is not mounted");
  const settled = recoveryRuntime.context.scheduler.settled();

  recoveryNativeResetSettledPromise = settled;
  void settled.then(
    () => {
      recoveryNativeResetObservation = captureRecoveryNativeResetObservation();
    },
    (error: unknown) => {
      recoveryNativeResetErrors.push(error);
    },
  );
  queueMicrotask(() => {
    recoveryNativeResetSettlementSentinelRan = true;
  });
}

function recoveryNativeResetSettled(): Promise<void> {
  if (!recoveryNativeResetSettledPromise)
    throw new Error("No reset-time scheduler settled Promise was captured");

  return recoveryNativeResetSettledPromise;
}

function recoveryNativeResetSnapshot() {
  return {
    schedulerSettledCaptured: recoveryNativeResetSettledPromise !== undefined,
    observation: recoveryNativeResetObservation,
    errors: recoveryNativeResetErrors.map((error) => describeRecoveryError(error)),
  };
}

function disposeRecoveryRuntimeOwner(): Promise<void> {
  if (!recoveryRuntime) throw new Error("The recovery runtime is not mounted");

  if (!recoveryNativeOwnerDisposePromise)
    recoveryNativeOwnerDisposePromise = recoveryRuntime.owner.dispose();

  return recoveryNativeOwnerDisposePromise;
}

function armRecoveryNativeDisposal(): boolean {
  if (!recoveryRuntime) return false;

  recoveryNativeDisposalMode = true;
  recoveryNativeOwnerDisposePromise = undefined;
  recoveryNativeSchedulerSettledPromise = undefined;
  recoveryNativeOwnerDisposalObservation = undefined;
  recoveryNativeSchedulerObservation = undefined;
  recoveryNativeDisposalErrors.length = 0;
  recoveryNativeSettlementSentinelRan = false;

  const armed = armRecoveryNativeTableReentry();

  if (!armed) recoveryNativeDisposalMode = false;

  return armed;
}

function recoveryNativeDisposalSnapshot() {
  return {
    disposalMode: recoveryNativeDisposalMode,
    ownerDisposalStarted: recoveryNativeOwnerDisposePromise !== undefined,
    schedulerSettledCaptured: recoveryNativeSchedulerSettledPromise !== undefined,
    callback: recoveryNativeTableReentrySnapshot(),
    ownerDisposalObservation: recoveryNativeOwnerDisposalObservation,
    schedulerObservation: recoveryNativeSchedulerObservation,
    errors: recoveryNativeDisposalErrors.map((error) => describeRecoveryError(error)),
  };
}

function recoveryNativeSchedulerSettled(): Promise<void> {
  if (!recoveryNativeSchedulerSettledPromise)
    throw new Error("No in-flight recovery scheduler settled Promise was captured");

  return recoveryNativeSchedulerSettledPromise;
}

function recoveryNativeOwnerDisposalJoin(): Promise<void> {
  if (!recoveryNativeOwnerDisposePromise)
    throw new Error("No recovery Owner disposal join Promise was captured");

  return recoveryNativeOwnerDisposePromise;
}

function handleRecoveryNativeFramePagehide(
  frame: HTMLIFrameElement | null,
  eventOrdinal: number,
): void {
  const tracing = nativeDOMTraceActive;

  if (tracing) {
    nativeDOMTracePagehideStack.push(eventOrdinal);
    nativeDOMTracePush({
      kind: "pagehide-enter",
      receiver: frame,
      args: [frame, eventOrdinal],
      eventOrdinal,
    });
  }

  try {
    const onFirstCallback = recoveryNativeDisposalMode
      ? () => {
          const runtime = recoveryRuntime;

          if (!runtime) throw new Error("The recovery runtime is not mounted");

          recoveryNativeOwnerDisposePromise = disposeRecoveryRuntimeOwner();
          recoveryNativeSchedulerSettledPromise = runtime.context.scheduler.settled();

          void recoveryNativeSchedulerSettledPromise.then(
            () => {
              recoveryNativeSchedulerObservation = captureRecoveryNativeDisposalObservation();
            },
            (error: unknown) => {
              recoveryNativeDisposalErrors.push(error);
            },
          );
          queueMicrotask(() => {
            recoveryNativeSettlementSentinelRan = true;
          });
          void recoveryNativeOwnerDisposePromise.then(
            () => {
              recoveryNativeOwnerDisposalObservation = captureRecoveryNativeDisposalObservation();
            },
            (error: unknown) => {
              recoveryNativeDisposalErrors.push(error);
            },
          );
        }
      : recoveryNativeLatestPlanMode
        ? () => {
            applyRecoveryNativeLatestTablePlan();
            observeRecoveryNativeReset();
          }
        : undefined;

    recoveryNativeFramePagehide(frame, eventOrdinal, onFirstCallback, observeRecoveryNativeReset);
  } finally {
    if (tracing) {
      nativeDOMTracePush({
        kind: "pagehide-exit",
        receiver: frame,
        args: [frame, eventOrdinal],
        eventOrdinal,
      });
      nativeDOMTracePagehideStack.pop();
    }
  }
}

Object.assign(globalThis, {
  asyncFixture: {
    errors,
    independentErrors,

    get events() {
      return [...asyncEvents];
    },

    get awaitedChildBodies() {
      return awaitedChildBodies;
    },

    get refusedChildBodies() {
      return refusedChildBodies;
    },

    get recovery() {
      return {
        parentBodies: recoveryParentBodies,
        childBodies: recoveryChildBodies,
        outsideBodies: recoveryOutsideBodies,
        probeReady: recoveryProbeReady,
        errors: [...recoveryErrors],
        errorDetails: recoveryErrorObjects.map((error) => describeRecoveryError(error)),
        lifecycle: { ...recoveryLifecycle },
      };
    },

    async dispose() {
      primary.dispose();

      independent?.dispose();

      recoveryRouter?.dispose();

      recoveryHost?.dispose();

      if (recoveryRuntime) await disposeRecoveryRuntimeOwner();

      recoveryOutside?.dispose();
    },
  },
  asyncNativeReentryControl: {
    pagehide: handleRecoveryNativeFramePagehide,
  },
  asyncNativeDisposalControl: {
    arm: armRecoveryNativeDisposal,
    schedulerSettled: recoveryNativeSchedulerSettled,
    ownerDisposalJoin: recoveryNativeOwnerDisposalJoin,
    snapshot: recoveryNativeDisposalSnapshot,
    armNativeTrace: armRecoveryNativeDOMTrace,
    beginNativeSetterTrace: beginRecoveryNativeDOMTrace,
    endNativeSetterTrace: endRecoveryNativeDOMTrace,
    nativeTraceSnapshot: getRecoveryNativeDOMTrace,
    restoreNativeTrace: restoreRecoveryNativeDOMTrace,
  },
  asyncRecoveryControl: {
    beginReset,
    armNativeTableReentry: armRecoveryNativeReset,
    armNativeLatestPlan: armRecoveryNativeLatestPlan,
    nativeTableReentrySnapshot: recoveryNativeTableReentrySnapshot,
    nativeResetSettled: recoveryNativeResetSettled,
    nativeResetSnapshot: recoveryNativeResetSnapshot,
    settled() {
      if (!recoveryRuntime) throw new Error("The recovery runtime is not mounted");

      return recoveryRuntime.context.scheduler.settled();
    },
    resetState,
    resetIdentity,
    savedQueryValue,
    savedSourceState,
    probeDisposedViewSource,
    probeStaleAccessor,
  },
  asyncCacheControl: recoveryRouter
    ? {
        async navigateAway() {
          const result = await recoveryRouter!.navigate("/async-recovery-away", {
            history: "push",
          });

          await recoveryRuntime!.context.scheduler.settled();

          return result.status;
        },
      }
    : undefined,
});

await primary.settled();

await independent?.settled();

if (recoveryRouter) {
  const result = await recoveryRouter.navigate("/async-recovery-one", { history: "replace" });

  if (result.status !== "committed") throw new Error("The async recovery route did not mount");

  recoveryRouter.installHistoryNavigation();

  await recoveryRuntime?.context.scheduler.settled();
}

await recoveryOutside?.settled();

document.documentElement.dataset.ready = "true";
