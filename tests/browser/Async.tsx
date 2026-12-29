import { AsyncBoundary, type Component, type Rendered } from "hesperia";
import { Embed } from "hesperia/embed";
import * as client from "hesperia/client";
import {
  api as recoveryApi,
  beginReset,
  captureAccessor,
  captureQuery,
} from "./fixtures/async-recovery-api.ts";

type ChildOutput = { focus(): void };

export const asyncEvents: string[] = [];
export let awaitedChildBodies = 0;
export let refusedChildBodies = 0;
export let recoveryParentBodies = 0;
export let recoveryChildBodies = 0;
export let recoveryOutsideBodies = 0;
export let recoveryProbeReady = false;
export const recoveryLifecycle = {
  parentEffects: 0,
  childEffects: 0,
  parentDisposals: 0,
  childDisposals: 0,
  outsideEffects: 0,
  probeHandlerCalls: 0,
  probeHandlerFaults: 0,
  probeHandlerFaultKind: "",
  probeTaskRuns: 0,
  probeTaskFaults: 0,
  probeTaskFaultKind: "",
  tableRowDisposals: 0,
};

async function AwaitedChild(props: Component.Props<{ bind: ChildOutput }>): Promise<Rendered> {
  awaitedChildBodies++;
  const input = <input id="awaited-input" aria-label="Awaited child" />;

  client.effect(() => {
    asyncEvents.push("child-effect");

    props.bind.set({ focus: () => input.focus() });
  });

  return <label>awaited child{input}</label>;
}

async function RefusedChild(props: Component.Props<{ bind: ChildOutput }>): Promise<Rendered> {
  refusedChildBodies++;
  return <span id="refused-child">{props.bind}</span>;
}

async function AwaitingParent(): Promise<Rendered> {
  const binding = client.bind<ChildOutput>();
  // The compiler lowers this authored child await into the owner-bound render wait.
  // oxlint-disable-next-line unicorn/no-unnecessary-await
  const child = await (<AwaitedChild bind={binding} />);

  client.effect(() => {
    asyncEvents.push("parent-effect");

    binding().focus();
  });

  return <section id="awaiting-parent">{child}</section>;
}

function IndependentParent() {
  const binding = client.bind<ChildOutput>();

  return <RefusedChild bind={binding} />;
}

export function createAsyncBoundary() {
  return (
    <AsyncBoundary fallback={<div id="async-loading">loading</div>}>
      <AwaitingParent />
    </AsyncBoundary>
  );
}

export function createIndependentParent() {
  return <IndependentParent />;
}

let recoveryNativeLatestTablePlan: (() => void) | undefined;

export function applyRecoveryNativeLatestTablePlan(): void {
  if (!recoveryNativeLatestTablePlan)
    throw new Error("The recovery table row state is unavailable");

  recoveryNativeLatestTablePlan();
}

async function RecoveryParent(): Promise<Rendered> {
  recoveryParentBodies++;
  const local = client.state(0);
  const tableRows = client.state([
    { id: "frame", label: "frame row" },
    { id: "sibling", label: "sibling row" },
  ]);

  const applyLatestTablePlan = (): void =>
    tableRows.set([
      { id: "sibling", label: "sibling row" },
      { id: "added", label: "added row" },
      { id: "frame", label: "frame row" },
    ]);

  recoveryNativeLatestTablePlan = applyLatestTablePlan;

  client.cleanup(() => {
    if (recoveryNativeLatestTablePlan === applyLatestTablePlan)
      recoveryNativeLatestTablePlan = undefined;

    recoveryLifecycle.parentDisposals++;
  });

  client.effect(() => {
    recoveryLifecycle.parentEffects++;
  });

  const view = recoveryApi.recovery("parent");

  captureQuery("parent", view);

  // This awaited value must be consumed even though it is not an API handle read.
  // oxlint-disable-next-line unicorn/no-unnecessary-await
  const value = await view;

  captureAccessor("parent", value);

  return (
    <section id="recovery-parent">
      <button id="recovery-parent-local" on:click={() => local.update((current) => current + 1)}>
        parent:{local()}
      </button>
      <output id="recovery-parent-value">{value() ?? "undefined"}</output>
      <AsyncBoundary fallback={<div id="recovery-child-loading">loading child</div>}>
        <RecoveryChild />
      </AsyncBoundary>
      <table id="recovery-native-table">
        {tableRows().map((row) => (
          <RecoveryTableRow key={row.id} id={row.id} label={row.label} />
        ))}
      </table>
      <button
        id="recovery-native-table-reorder"
        on:click={() => {
          const current = tableRows();
          const nativeTraceControl = (
            window as Window & {
              asyncNativeDisposalControl?: {
                beginNativeSetterTrace(): boolean;
                endNativeSetterTrace(): void;
              };
            }
          ).asyncNativeDisposalControl;
          let nativeTraceStarted = false;
          let setterFailed = false;
          let setterError: unknown;
          let traceFailed = false;
          let traceError: unknown;

          recoveryNativeTableMoveActive = true;

          try {
            nativeTraceStarted = nativeTraceControl?.beginNativeSetterTrace() ?? false;
            tableRows.set(current.slice().reverse());
          } catch (error) {
            setterFailed = true;
            setterError = error;
          } finally {
            recoveryNativeTableMoveActive = false;
            recoveryNativeTableMoveReturned = true;

            if (nativeTraceStarted) {
              try {
                nativeTraceControl?.endNativeSetterTrace();
              } catch (error) {
                traceFailed = true;
                traceError = error;
              }
            }
          }

          if (setterFailed) throw setterError;
          if (traceFailed) throw traceError;
        }}
      >
        Reorder recovery rows
      </button>
    </section>
  );
}

async function RecoveryChild(): Promise<Rendered> {
  recoveryChildBodies++;
  const local = client.state(0);

  client.cleanup(() => {
    recoveryLifecycle.childDisposals++;
  });

  client.effect(() => {
    recoveryLifecycle.childEffects++;
  });

  const view = recoveryApi.recovery("child");

  captureQuery("child", view);

  // oxlint-disable-next-line unicorn/no-unnecessary-await
  const value = await view;

  captureAccessor("child", value);

  return (
    <section id="recovery-child">
      <output id="recovery-child-value">{value() ?? "undefined"}</output>
      <button id="recovery-child-local" on:click={() => local.update((current) => current + 1)}>
        child:{local()}
      </button>
    </section>
  );
}

function RecoveryOutside() {
  recoveryOutsideBodies++;
  const local = client.state(0);
  const handlerResult = client.state("idle");
  const taskResult = client.state("idle");
  const probeView = recoveryApi.recovery("probe");

  captureQuery("probe", probeView);

  let probeAccessor: (() => string | undefined) | undefined;

  void probeView.then(
    (value) => {
      probeAccessor = value;

      captureAccessor("probe", value);

      recoveryProbeReady = true;
    },
    () => undefined,
  );

  const task = client.task<void, string | undefined>(() => () => {
    recoveryLifecycle.probeTaskRuns++;

    if (!probeAccessor) throw new Error("The probe query has not committed");

    return probeAccessor();
  });

  client.effect(() => {
    recoveryLifecycle.outsideEffects++;
  });

  return (
    <div id="recovery-outside">
      <button on:click={() => local.update((current) => current + 1)}>outside:{local()}</button>
      <button
        id="recovery-probe-handler"
        on:click={() => {
          recoveryLifecycle.probeHandlerCalls++;

          try {
            if (!probeAccessor) throw new Error("The probe query has not committed");

            probeAccessor();

            handlerResult.set("read");
          } catch (error) {
            recoveryLifecycle.probeHandlerFaults++;
            recoveryLifecycle.probeHandlerFaultKind =
              error !== null && typeof error === "object" && "kind" in error
                ? String(error.kind)
                : "unknown";

            handlerResult.set("fault");
          }
        }}
      >
        read probe in handler
      </button>
      <output id="recovery-probe-handler-result">{handlerResult()}</output>
      <button
        id="recovery-probe-task"
        on:click={() => {
          void task.run().then(
            () => taskResult.set("read"),
            (error: unknown) => {
              recoveryLifecycle.probeTaskFaults++;
              recoveryLifecycle.probeTaskFaultKind =
                error !== null && typeof error === "object" && "kind" in error
                  ? String(error.kind)
                  : "unknown";

              taskResult.set("fault");
            },
          );
        }}
      >
        read probe in task
      </button>
      <output id="recovery-probe-task-result">{taskResult()}</output>
    </div>
  );
}

const recoveryNativeFrameDocument = [
  "<!doctype html><script>",
  "document.documentElement.dataset.recoveryEmbedReady = 'true';",
  // Firefox clears frameElement before pagehide. Keep the actual embedding node from this document.
  "const originalFrame = window.frameElement;",
  "let pagehideEventOrdinal = 0;",
  "window.addEventListener('pagehide', (event) => {",
  "  if (!event.isTrusted || !originalFrame) return;",
  "  if (window.frameElement !== null && window.frameElement !== originalFrame) return;",
  "  pagehideEventOrdinal++;",
  "  parent.asyncNativeReentryControl?.pagehide(originalFrame, pagehideEventOrdinal);",
  "});",
  "</script>",
].join("");

let recoveryNativeTableMoveActive = false;
let recoveryNativeTableMoveReturned = false;
let recoveryNativeTableCallbackCount = 0;
let recoveryNativeTableLastEventOrdinal = 0;
let recoveryNativeTableExpected:
  | {
      readonly table: HTMLTableElement;
      readonly frame: HTMLIFrameElement;
      readonly row: HTMLTableRowElement;
      readonly originalParent: Node;
    }
  | undefined;
let recoveryNativeTableCallback:
  | {
      readonly duringMove: boolean;
      readonly frameMatches: boolean;
      readonly rowMatches: boolean;
      readonly tableConnected: boolean;
      readonly rowConnected: boolean;
      readonly rowParentMatchesOriginal: boolean;
      readonly rowInTable: boolean;
      readonly rowParentName: string | null;
      readonly rowText: string;
      readonly parentBodies: number;
      readonly parentDisposals: number;
      readonly rowDisposals: number;
      readonly eventOrdinal: number;
    }
  | undefined;
let recoveryNativeTableResetId: number | undefined;

function nativeParentName(node: Node | null): string | null {
  if (!node) return null;
  if (node instanceof Element) return node.localName + (node.id ? "#" + node.id : "");
  return node.nodeName.toLowerCase();
}

export function armRecoveryNativeTableReentry(): boolean {
  const table = document.querySelector<HTMLTableElement>("#recovery-native-table");
  const frame = document.querySelector<HTMLIFrameElement>('iframe[name="recovery-native-frame"]');
  const row = frame?.closest("tr");

  if (!table || !frame || !(row instanceof HTMLTableRowElement) || !row.parentNode) return false;

  recoveryNativeTableMoveActive = false;
  recoveryNativeTableMoveReturned = false;
  recoveryNativeTableCallbackCount = 0;
  recoveryNativeTableLastEventOrdinal = 0;
  recoveryNativeTableExpected = { table, frame, row, originalParent: row.parentNode };
  recoveryNativeTableCallback = undefined;
  recoveryNativeTableResetId = undefined;

  return true;
}

export function recoveryNativeTableReentrySnapshot() {
  const expected = recoveryNativeTableExpected;
  const callback = recoveryNativeTableCallback;

  return {
    armed: expected !== undefined,
    callbackCount: recoveryNativeTableCallbackCount,
    lastEventOrdinal: recoveryNativeTableLastEventOrdinal,
    callbackEventOrdinal: callback?.eventOrdinal ?? 0,
    moveActive: recoveryNativeTableMoveActive,
    moveReturned: recoveryNativeTableMoveReturned,
    callbackDuringMove: callback?.duringMove ?? false,
    callbackInSetterStack: callback?.duringMove ?? false,
    callbackFrameMatches: callback?.frameMatches ?? false,
    callbackRowMatches: callback?.rowMatches ?? false,
    callbackTableConnected: callback?.tableConnected ?? false,
    callbackRowConnected: callback?.rowConnected ?? false,
    callbackRowParentMatchesOriginal: callback?.rowParentMatchesOriginal ?? false,
    callbackRowInTable: callback?.rowInTable ?? false,
    callbackRowParentName: callback?.rowParentName ?? null,
    callbackRowText: callback?.rowText ?? null,
    callbackParentBodies: callback?.parentBodies ?? 0,
    callbackParentDisposals: callback?.parentDisposals ?? 0,
    callbackRowDisposals: callback?.rowDisposals ?? 0,
    resetId: recoveryNativeTableResetId ?? null,
  };
}

export function recoveryNativeFramePagehide(
  frame: HTMLIFrameElement | null,
  eventOrdinal: number,
  onFirstCallback?: () => void,
  onResetStarted?: () => void,
): void {
  const expected = recoveryNativeTableExpected;

  if (!expected) return;

  const firstCallback = recoveryNativeTableCallbackCount === 0;

  recoveryNativeTableCallbackCount++;
  recoveryNativeTableLastEventOrdinal = eventOrdinal;

  if (!firstCallback) return;

  const rowParent = expected.row.parentNode;

  recoveryNativeTableCallback = {
    duringMove: recoveryNativeTableMoveActive,
    frameMatches: frame === expected.frame,
    rowMatches: frame?.closest("tr") === expected.row,
    tableConnected: expected.table.isConnected,
    rowConnected: expected.row.isConnected,
    rowParentMatchesOriginal: rowParent === expected.originalParent,
    rowInTable: expected.table.contains(expected.row),
    rowParentName: nativeParentName(rowParent),
    rowText: expected.row.textContent ?? "",
    parentBodies: recoveryParentBodies,
    parentDisposals: recoveryLifecycle.parentDisposals,
    rowDisposals: recoveryLifecycle.tableRowDisposals,
    eventOrdinal,
  };

  if (onFirstCallback) onFirstCallback();
  else {
    recoveryNativeTableResetId = beginReset("bridge");
    onResetStarted?.();
  }
}

type RecoveryTableRowProps = {
  id: string;
  label: string;
};

function RecoveryTableRow(props: Component.Props<RecoveryTableRowProps>) {
  const id = props.id();
  const label = props.label();
  const local = client.state(0);

  client.cleanup(() => {
    recoveryLifecycle.tableRowDisposals++;
  });

  return (
    <tr id={"recovery-native-row-" + id}>
      <td>
        <button
          id={"recovery-native-row-local-" + id}
          on:click={() => local.update((current) => current + 1)}
        >
          {id}:{local()}
        </button>
      </td>
      <td>
        {id === "frame" ? (
          <Embed
            name="recovery-native-frame"
            sandbox="allow-scripts allow-same-origin"
            srcdoc={recoveryNativeFrameDocument}
            title="Recovery table movement"
          />
        ) : (
          <>{label}</>
        )}
      </td>
    </tr>
  );
}

export function createRecoveryOutside() {
  return <RecoveryOutside />;
}

export function createCachedRecoveryPage() {
  return (
    <AsyncBoundary fallback={<div id="recovery-parent-loading">loading parent</div>}>
      <RecoveryParent />
    </AsyncBoundary>
  );
}

export function createRecoveryAwayPage() {
  return <div id="async-cache-away">away</div>;
}
