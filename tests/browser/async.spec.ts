import { expect, test, type Page, type Route } from "@playwright/test";
import {
  browserCssCoverageOwnerIds,
  browserCssCoverageScenariosByOwnerId,
} from "../../scripts/ci/browser-css-coverage-contract.ts";

type AsyncPageCoverageOwnerId =
  | typeof browserCssCoverageOwnerIds.asyncAwaited
  | typeof browserCssCoverageOwnerIds.asyncRequiredBinding
  | typeof browserCssCoverageOwnerIds.asyncRecovery;

async function captureAsyncPageCoverage(
  page: Page,
  ownerId: AsyncPageCoverageOwnerId,
): Promise<void> {
  const runId = process.env.HESPERIA_BROWSER_COVERAGE_RUN_ID;

  if (!runId) return;

  const populationFingerprint = process.env.HESPERIA_BROWSER_COVERAGE_POPULATION;

  if (!populationFingerprint) {
    throw new Error("Browser async page coverage is missing its source population identity");
  }

  const response = await page.evaluate(
    async ({ runId, populationFingerprint, ownerId, scenario, pid }) => {
      const result = await fetch("/__coverage/browser-css-page", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          runId,
          populationFingerprint,
          ownerId,
          scenario,
          pid,
          coverage: Reflect.get(globalThis, "__hesperiaCoverage__"),
        }),
      });

      return { status: result.status, body: await result.text() };
    },
    {
      runId,
      populationFingerprint,
      ownerId,
      scenario: browserCssCoverageScenariosByOwnerId[ownerId],
      pid: process.pid,
    },
  );

  expect(response).toStrictEqual({ status: 204, body: "" });
}

interface AsyncFixture {
  readonly errors: readonly string[];
  readonly independentErrors: readonly string[];
  readonly events: readonly string[];
  readonly awaitedChildBodies: number;
  readonly refusedChildBodies: number;
  readonly recovery: RecoverySnapshot;

  dispose(): Promise<void>;
}

interface RecoverySnapshot {
  readonly parentBodies: number;
  readonly childBodies: number;
  readonly outsideBodies: number;
  readonly probeReady: boolean;
  readonly errors: readonly string[];
  readonly errorDetails: readonly {
    readonly name: string;
    readonly message: string;
    readonly isDOMException: boolean;
    readonly aggregateErrors: readonly unknown[];
    readonly cause?: unknown;
  }[];
  readonly lifecycle: {
    readonly parentEffects: number;
    readonly childEffects: number;
    readonly parentDisposals: number;
    readonly childDisposals: number;
    readonly tableRowDisposals: number;
    readonly outsideEffects: number;
    readonly probeHandlerCalls: number;
    readonly probeHandlerFaults: number;
    readonly probeHandlerFaultKind: string;
    readonly probeTaskRuns: number;
    readonly probeTaskFaults: number;
    readonly probeTaskFaultKind: string;
  };
}

interface NativeTableReentrySnapshot {
  readonly armed: boolean;
  readonly callbackCount: number;
  readonly lastEventOrdinal: number;
  readonly callbackEventOrdinal: number;
  readonly callbackDuringMove: boolean;
  readonly callbackInSetterStack: boolean;
  readonly moveActive: boolean;
  readonly moveReturned: boolean;
  readonly callbackFrameMatches: boolean;
  readonly callbackRowMatches: boolean;
  readonly callbackTableConnected: boolean;
  readonly callbackRowConnected: boolean;
  readonly callbackRowParentMatchesOriginal: boolean;
  readonly callbackRowInTable: boolean;
  readonly callbackRowParentName: string | null;
  readonly callbackRowText: string | null;
  readonly callbackParentBodies: number;
  readonly callbackParentDisposals: number;
  readonly callbackRowDisposals: number;
  readonly resetId: number | null;
}

interface NativeDisposalObservation {
  readonly callbackCount: number;
  readonly callbackEventOrdinal: number;
  readonly callbackDuringMove: boolean;
  readonly callbackInSetterStack: boolean;
  readonly moveActive: boolean;
  readonly moveReturned: boolean;
  readonly settlementSentinelRan: boolean;
  readonly ownerDisposalStarted: boolean;
  readonly tablePresent: boolean;
}

interface NativeDOMTraceReference {
  readonly id: number | null;
  readonly role: string | null;
  readonly kind: string;
  readonly primitive?: string | number | boolean | null;
}

interface NativeDOMTraceEvent {
  readonly sequence: number;
  readonly kind: string;
  readonly method?: "appendChild" | "insertBefore" | "removeChild";
  readonly callId?: number;
  readonly receiver?: NativeDOMTraceReference;
  readonly args?: readonly NativeDOMTraceReference[];
  readonly result?: NativeDOMTraceReference;
  readonly error?: {
    readonly id: number | null;
    readonly detail: {
      readonly name: string;
      readonly message: string;
      readonly isDOMException: boolean;
      readonly aggregateErrors: readonly unknown[];
      readonly cause?: unknown;
    };
  };
  readonly eventOrdinal?: number;
  readonly activeCallIds: readonly number[];
  readonly pagehideStack: readonly number[];
}

interface NativeDOMTraceSnapshot {
  readonly targets: readonly { readonly role: string; readonly id: number | null }[];
  readonly events: readonly NativeDOMTraceEvent[];
}

interface AsyncNativeDisposalControl {
  arm(): boolean;

  schedulerSettled(): Promise<void>;

  ownerDisposalJoin(): Promise<void>;

  armNativeTrace(): void;

  beginNativeSetterTrace(): boolean;

  endNativeSetterTrace(): void;

  nativeTraceSnapshot(): NativeDOMTraceSnapshot;

  restoreNativeTrace(): void;

  snapshot(): {
    readonly disposalMode: boolean;
    readonly ownerDisposalStarted: boolean;
    readonly schedulerSettledCaptured: boolean;
    readonly callback: NativeTableReentrySnapshot;
    readonly ownerDisposalObservation: NativeDisposalObservation | undefined;
    readonly schedulerObservation: NativeDisposalObservation | undefined;
    readonly errors: readonly {
      readonly name: string;
      readonly message: string;
      readonly isDOMException: boolean;
      readonly aggregateErrors: readonly unknown[];
      readonly cause?: unknown;
    }[];
  };
}

interface AsyncRecoveryControl {
  beginReset(kind: "bridge" | "graph"): number;

  resetState(id: number): {
    readonly status: string;
    readonly error?: { readonly name: string; readonly message: string };
  };

  resetIdentity(name: string): {
    readonly graphApi: boolean;
    readonly key: boolean;
    readonly graph: boolean;
    readonly value: boolean;
    readonly currentValue: string | undefined;
    readonly resetVersion: number;
  };

  savedQueryValue(name: string): string | undefined;

  savedSourceState(name: string): {
    readonly status: string | undefined;
    readonly pending: boolean | undefined;
    readonly value?: string;
    readonly valueIsUndefined: boolean;
  };

  probeDisposedViewSource(name: string): { readonly threw: boolean; readonly kind?: string };

  probeStaleAccessor(name: string): { readonly threw: boolean; readonly kind?: string };

  armNativeTableReentry(): boolean;

  armNativeLatestPlan(): boolean;

  nativeTableReentrySnapshot(): NativeTableReentrySnapshot;

  nativeResetSettled(): Promise<void>;

  nativeResetSnapshot(): {
    readonly schedulerSettledCaptured: boolean;
    readonly observation?: {
      readonly callbackDuringMove: boolean;
      readonly callbackInSetterStack: boolean;
      readonly moveActive: boolean;
      readonly moveReturned: boolean;
      readonly settlementSentinelRan: boolean;
      readonly tablePresent: boolean;
      readonly rowOrder: readonly string[];
      readonly sameFrame: boolean;
    };
    readonly errors: readonly unknown[];
  };

  settled(): Promise<void>;
}

interface AsyncCacheControl {
  navigateAway(): Promise<string>;
}

interface HeldRequest {
  readonly route: Route;
  readonly release: () => void;
}

test("awaited child composition commits descendant effects before the parent", async ({ page }) => {
  await page.goto("/async");

  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");

  await expect(page.locator("#awaiting-parent")).toContainText("awaited child");

  await expect(page.locator("#awaited-input")).toBeFocused();

  const fixture = await page.evaluate(
    () => (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture,
  );

  expect(fixture.events).toEqual(["child-effect", "parent-effect"]);

  expect(fixture.awaitedChildBodies).toBe(1);

  expect(fixture.errors).toEqual([]);

  await page.evaluate(() =>
    (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture.dispose(),
  );

  await expect(page.locator("#awaiting-parent")).toHaveCount(0);

  await expect(page.locator("#awaited-input")).toHaveCount(0);

  await captureAsyncPageCoverage(page, browserCssCoverageOwnerIds.asyncAwaited);
});

test("an independently composed async child rejects a required binding before its body", async ({
  page,
}) => {
  await page.goto("/async");

  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");

  const fixture = await page.evaluate(
    () => (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture,
  );

  expect(fixture.refusedChildBodies).toBe(0);

  expect(fixture.independentErrors).toEqual([
    "An async component requires an enclosing async boundary",
  ]);

  await expect(page.locator("#refused-child")).toHaveCount(0);

  await expect(page.locator("#awaiting-parent")).toContainText("awaited child");

  await page.evaluate(() =>
    (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture.dispose(),
  );

  await captureAsyncPageCoverage(page, browserCssCoverageOwnerIds.asyncRequiredBinding);
});

function expectedPagehideRow() {
  // During removeChild, Firefox has detached the row while Chromium and WebKit still expose it.
  const attached = test.info().project.name !== "firefox";

  return {
    callbackTableConnected: true,
    callbackRowConnected: attached,
    callbackRowParentMatchesOriginal: attached,
    callbackRowInTable: attached,
    callbackRowParentName: attached ? "tbody" : null,
  };
}

test("reset recovers consumed async sources and leaves unrelated rendered owners live", async ({
  page,
}) => {
  const windowsFirefoxCi =
    process.env.CI === "true" &&
    process.platform === "win32" &&
    test.info().project.name === "firefox";

  if (windowsFirefoxCi) test.setTimeout(60_000);

  const attempts = new Map<string, number>();
  const pendingRequests = new Map<string, HeldRequest>();
  const requestWaiters = new Map<string, ((request: HeldRequest) => void)[]>();

  const waitForRequest = (key: string): Promise<HeldRequest> => {
    const pending = pendingRequests.get(key);

    if (pending) {
      pendingRequests.delete(key);

      return Promise.resolve(pending);
    }

    return new Promise((resolve) => {
      const waiters = requestWaiters.get(key) ?? [];

      waiters.push(resolve);

      requestWaiters.set(key, waiters);
    });
  };

  const fulfillHeld = async (held: HeldRequest, value: string | null): Promise<void> => {
    try {
      await held.route.fulfill({ json: { value } });
    } finally {
      held.release();
    }
  };

  const abortHeld = async (held: HeldRequest): Promise<void> => {
    try {
      await held.route.abort("failed").catch(() => undefined);
    } finally {
      held.release();
    }
  };

  const failHeld = async (held: HeldRequest, status: number, body: string): Promise<void> => {
    try {
      await held.route.fulfill({ status, body, contentType: "text/plain" });
    } finally {
      held.release();
    }
  };

  await page.route("**/api/async-recovery/**", async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop()!;
    const attempt = (attempts.get(name) ?? 0) + 1;

    attempts.set(name, attempt);

    const key = `${name}:${attempt}`;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const request = { route, release };
    const waiters = requestWaiters.get(key) ?? [];
    const waiter = waiters.shift();

    if (waiter) waiter(request);
    else pendingRequests.set(key, request);

    await held;
  });

  const initialParent = waitForRequest("parent:1");
  const initialProbe = waitForRequest("probe:1");
  const navigation = page.goto("/async?reset=1");
  const [parentA, probeA] = await Promise.all([initialParent, initialProbe]);

  await Promise.all([fulfillHeld(parentA, "A-parent"), fulfillHeld(probeA, "A-probe")]);

  const childA = await waitForRequest("child:1");

  await fulfillHeld(childA, null);

  await navigation;

  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");

  try {
    await expect(page.locator("#recovery-parent-value")).toHaveText("A-parent");
  } catch (failure) {
    try {
      const snapshot = await page.evaluate(() => {
        const { recovery } = (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture;
        const { lifecycle } = recovery;

        return {
          parentLoading: !!document.getElementById("recovery-parent-loading"),
          parentPresent: !!document.getElementById("recovery-parent-value"),
          childLoading: !!document.getElementById("recovery-child-loading"),
          childPresent: !!document.getElementById("recovery-child-value"),
          parentBodies: recovery.parentBodies,
          childBodies: recovery.childBodies,
          outsideBodies: recovery.outsideBodies,
          probeReady: recovery.probeReady,
          parentEffects: lifecycle.parentEffects,
          childEffects: lifecycle.childEffects,
          outsideEffects: lifecycle.outsideEffects,
          parentDisposals: lifecycle.parentDisposals,
          childDisposals: lifecycle.childDisposals,
          tableRowDisposals: lifecycle.tableRowDisposals,
          errorCount: recovery.errors.length,
          errors: recovery.errorDetails.slice(0, 3).map((error) => ({
            name: error.name.slice(0, 64),
            message: error.message.slice(0, 256),
            isDOMException: error.isDOMException,
            aggregateCount: error.aggregateErrors.length,
            hasCause: error.cause !== undefined,
          })),
        };
      });

      console.error("Initial async recovery publication", JSON.stringify(snapshot));
    } catch {
      // Reporting must preserve the original Playwright failure.
    }

    throw failure;
  }

  await expect(page.locator("#recovery-child-value")).toHaveText("undefined");

  await expect(page.locator("#recovery-probe-handler-result")).toHaveText("idle");

  const outside = await page.locator("#recovery-outside").elementHandle();

  if (!outside) throw new Error("The unrelated recovery sibling is missing");

  await page.locator("#recovery-parent-local").click();

  await page.locator("#recovery-child-local").click();

  await page.locator("#recovery-outside button").first().click();

  await expect(page.locator("#recovery-parent-local")).toHaveText("parent:1");

  await expect(page.locator("#recovery-child-local")).toHaveText("child:1");

  await expect(page.locator("#recovery-outside button").first()).toHaveText("outside:1");

  const initial = await page.evaluate(
    () => (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture.recovery,
  );

  expect(initial).toMatchObject({
    parentBodies: 1,
    childBodies: 1,
    outsideBodies: 1,
    probeReady: true,
    errors: [],
    errorDetails: [],
    lifecycle: {
      parentEffects: 1,
      childEffects: 1,
      outsideEffects: 1,
      parentDisposals: 0,
      childDisposals: 0,
      tableRowDisposals: 0,
      probeHandlerCalls: 0,
      probeTaskRuns: 0,
    },
  });

  await expect(
    page.frameLocator('iframe[name="recovery-native-frame"]').locator("html"),
  ).toHaveAttribute("data-recovery-embed-ready", "true");

  const originalNativeTable = await page.locator("#recovery-native-table").elementHandle();
  const originalNativeFrame = await page
    .locator('iframe[name="recovery-native-frame"]')
    .elementHandle();
  const originalNativeFrameRow = await page.locator("#recovery-native-row-frame").elementHandle();

  if (!originalNativeTable || !originalNativeFrame || !originalNativeFrameRow)
    throw new Error("The recovery native table, frame, or frame row is missing");

  await page.locator("#recovery-native-row-local-frame").click();
  await expect(page.locator("#recovery-native-row-local-frame")).toHaveText("frame:1");

  expect(
    await page.evaluate(() =>
      (
        globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
      ).asyncRecoveryControl.armNativeTableReentry(),
    ),
  ).toBe(true);

  const parentB = waitForRequest("parent:2");
  const childB = waitForRequest("child:2");

  await page.evaluate(() =>
    (
      globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
    ).asyncNativeDisposalControl.armNativeTrace(),
  );
  let resetTrace: NativeDOMTraceSnapshot | undefined;

  try {
    await page.locator("#recovery-native-table-reorder").click();
    resetTrace = await page.evaluate(() =>
      (
        globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
      ).asyncNativeDisposalControl.nativeTraceSnapshot(),
    );
  } finally {
    await page.evaluate(() =>
      (
        globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
      ).asyncNativeDisposalControl.restoreNativeTrace(),
    );
  }

  const resetPagehide = resetTrace?.events.find((event) => event.kind === "pagehide-enter");
  const resetCallId = resetPagehide?.activeCallIds.at(-1);
  const resetCallEnter = resetTrace?.events.find(
    (event) => event.kind === "native-enter" && event.callId === resetCallId,
  );
  const resetCallExit = resetTrace?.events.find(
    (event) =>
      (event.kind === "native-return" || event.kind === "native-throw") &&
      event.callId === resetCallId,
  );

  expect(resetCallId).toBeDefined();
  expect(
    resetCallEnter &&
      resetPagehide &&
      resetCallExit &&
      resetCallEnter.sequence < resetPagehide.sequence &&
      resetPagehide.sequence < resetCallExit.sequence,
  ).toBe(true);
  expect(
    [resetCallEnter?.receiver, ...(resetCallEnter?.args ?? [])].some((reference) =>
      ["table", "row", "row-parent", "frame"].includes(reference?.role ?? ""),
    ),
  ).toBe(true);

  const nativeReentry = await page.evaluate(() =>
    (
      globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
    ).asyncRecoveryControl.nativeTableReentrySnapshot(),
  );

  expect(nativeReentry).toMatchObject({
    armed: true,
    callbackCount: expect.any(Number),
    lastEventOrdinal: expect.any(Number),
    callbackEventOrdinal: 1,
    callbackDuringMove: true,
    callbackInSetterStack: true,
    callbackFrameMatches: true,
    callbackRowMatches: true,
    ...expectedPagehideRow(),
    callbackRowText: expect.stringContaining("frame:1"),
    moveReturned: true,
    callbackParentBodies: 1,
    callbackParentDisposals: 0,
    callbackRowDisposals: 0,
    resetId: expect.any(Number),
  });

  expect(nativeReentry.callbackCount).toBeGreaterThan(0);

  expect(nativeReentry.callbackCount).toBe(nativeReentry.lastEventOrdinal);

  if (typeof nativeReentry.resetId !== "number")
    throw new Error("The native frame callback did not start the bridge reset");

  const resetB = nativeReentry.resetId;

  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
        ).asyncRecoveryControl.nativeResetSnapshot(),
      ),
    )
    .toMatchObject({
      schedulerSettledCaptured: true,
      observation: {
        callbackDuringMove: true,
        callbackInSetterStack: true,
        moveActive: false,
        moveReturned: true,
        settlementSentinelRan: true,
        tablePresent: false,
      },
      errors: [],
    });
  await page.evaluate(() =>
    (
      globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
    ).asyncRecoveryControl.nativeResetSettled(),
  );
  const [heldParentB, heldChildB] = await Promise.all([parentB, childB]);

  await expect(page.locator("#recovery-parent-loading")).toBeVisible();

  await expect(page.locator("#recovery-parent-value")).toHaveCount(0);

  await fulfillHeld(heldParentB, "B-parent");

  await expect
    .poll(async () => {
      const state = await page.evaluate(() =>
        (
          globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
        ).asyncRecoveryControl.savedSourceState("parent"),
      );

      return state;
    })
    .toMatchObject({ status: "ready", pending: false, value: "B-parent" });

  await expect
    .poll(async () => {
      const state = await page.evaluate(
        (id) =>
          (
            globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
          ).asyncRecoveryControl.resetState(id),
        resetB,
      );

      return state.status;
    })
    .toBe("pending");

  const parentC = waitForRequest("parent:3");
  const childC = waitForRequest("child:3");
  const resetC = await page.evaluate(() =>
    (
      globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
    ).asyncRecoveryControl.beginReset("graph"),
  );
  const [heldParentC, heldChildC] = await Promise.all([parentC, childC]);

  expect(
    await page.evaluate(
      (id) =>
        (
          globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
        ).asyncRecoveryControl.resetState(id),
      resetB,
    ),
  ).toMatchObject({ status: "rejected", error: { name: "AbortError" } });

  expect(heldParentB.route.request().url()).toContain("parent");

  expect(heldChildB.route.request().url()).toContain("child");

  const retainedIdentity = await page.evaluate(() => {
    const control = (globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl })
      .asyncRecoveryControl;

    return {
      parent: control.resetIdentity("parent"),
      child: control.resetIdentity("child"),
    };
  });

  expect(retainedIdentity.parent).toMatchObject({
    graphApi: true,
    key: true,
    graph: true,
    value: true,
  });

  expect(retainedIdentity.child).toMatchObject({
    graphApi: true,
    key: true,
    graph: true,
    value: true,
  });

  const oldParentAccessor = await page.evaluate(() =>
    (
      globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
    ).asyncRecoveryControl.probeStaleAccessor("parent"),
  );
  const oldParentSourceGetter = await page.evaluate(() =>
    (
      globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
    ).asyncRecoveryControl.probeDisposedViewSource("parent"),
  );

  expect(oldParentAccessor.threw).toBe(true);

  expect(oldParentSourceGetter.threw).toBe(true);

  const unavailableProbe = await page.evaluate(() =>
    (
      globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
    ).asyncRecoveryControl.probeStaleAccessor("probe"),
  );

  expect(unavailableProbe).toMatchObject({ threw: true, kind: "query-reset-unavailable" });

  await page.locator("#recovery-probe-handler").click();

  await page.locator("#recovery-probe-task").click();

  await expect(page.locator("#recovery-probe-handler-result")).toHaveText("fault");

  await expect(page.locator("#recovery-probe-task-result")).toHaveText("fault");

  const pendingRecovery = await page.evaluate(
    () => (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture.recovery,
  );

  expect(pendingRecovery).toMatchObject({
    parentBodies: 1,
    childBodies: 1,
    outsideBodies: 1,
    lifecycle: {
      parentEffects: 1,
      childEffects: 1,
      outsideEffects: 1,
      parentDisposals: 1,
      childDisposals: 1,
      tableRowDisposals: 2,
      probeHandlerCalls: 1,
      probeHandlerFaults: 1,
      probeHandlerFaultKind: "query-reset-unavailable",
      probeTaskRuns: 1,
      probeTaskFaults: 1,
      probeTaskFaultKind: "query-reset-unavailable",
    },
  });

  expect(
    await page.evaluate((node) => node === document.querySelector("#recovery-outside"), outside),
  ).toBe(true);

  expect(attempts.get("probe")).toBe(1);

  await fulfillHeld(heldChildC, null);

  await expect
    .poll(async () => {
      const state = await page.evaluate(() =>
        (
          globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
        ).asyncRecoveryControl.savedSourceState("child"),
      );

      return state;
    })
    .toMatchObject({ status: "ready", pending: false, valueIsUndefined: true });

  await expect
    .poll(async () => {
      const state = await page.evaluate(
        (id) =>
          (
            globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
          ).asyncRecoveryControl.resetState(id),
        resetC,
      );

      return state.status;
    })
    .toBe("pending");

  await expect(page.locator("#recovery-parent-loading")).toBeVisible();

  await fulfillHeld(heldParentC, "C-parent");

  await expect
    .poll(async () => {
      const state = await page.evaluate(
        (id) =>
          (
            globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
          ).asyncRecoveryControl.resetState(id),
        resetC,
      );

      return state.status;
    })
    .toBe("fulfilled");

  await expect(page.locator("#recovery-parent-value")).toHaveText("C-parent");

  await expect(page.locator("#recovery-child-value")).toHaveText("undefined");

  await expect(page.locator("#recovery-parent-local")).toHaveText("parent:0");

  await expect(page.locator("#recovery-child-local")).toHaveText("child:0");

  await page.evaluate(async () =>
    (
      globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
    ).asyncRecoveryControl.settled(),
  );

  await expect(
    page.frameLocator('iframe[name="recovery-native-frame"]').locator("html"),
  ).toHaveAttribute("data-recovery-embed-ready", "true");

  const currentNativeRows = await page
    .locator("#recovery-native-table")
    .evaluate((table) => Array.from(table.querySelectorAll("tr"), (row) => row.id));

  expect(currentNativeRows).toEqual(["recovery-native-row-frame", "recovery-native-row-sibling"]);

  expect(await originalNativeTable.evaluate((node) => node.isConnected)).toBe(false);

  expect(await originalNativeFrame.evaluate((node) => node.isConnected)).toBe(false);

  expect(await originalNativeFrameRow.evaluate((node) => node.isConnected)).toBe(false);

  const recovered = await page.evaluate(
    () => (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture.recovery,
  );

  expect(recovered).toMatchObject({
    parentBodies: 2,
    childBodies: 2,
    outsideBodies: 1,
    probeReady: true,
    errors: [],
    errorDetails: [],
    lifecycle: {
      parentEffects: 2,
      childEffects: 2,
      outsideEffects: 1,
      parentDisposals: 1,
      childDisposals: 1,
      tableRowDisposals: 2,
      probeHandlerCalls: 1,
      probeHandlerFaults: 1,
      probeHandlerFaultKind: "query-reset-unavailable",
      probeTaskRuns: 1,
      probeTaskFaults: 1,
      probeTaskFaultKind: "query-reset-unavailable",
    },
  });

  expect(attempts.get("child")).toBe(3);

  expect(attempts.get("probe")).toBe(1);

  const savedValues = await page.evaluate(() => {
    const control = (globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl })
      .asyncRecoveryControl;

    return {
      parent: control.savedQueryValue("parent"),
      child: control.savedQueryValue("child"),
      probe: control.savedQueryValue("probe"),
    };
  });

  expect(savedValues).toEqual({ parent: "C-parent", child: undefined, probe: undefined });

  expect(
    await page.evaluate((node) => node === document.querySelector("#recovery-outside"), outside),
  ).toBe(true);

  await page.locator("#recovery-parent-local").click();

  await expect(page.locator("#recovery-parent-local")).toHaveText("parent:1");

  expect(
    (
      await page.evaluate(
        () => (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture.recovery,
      )
    ).parentBodies,
  ).toBe(2);

  expect(
    await page.evaluate(async () =>
      (
        globalThis as unknown as { asyncCacheControl: AsyncCacheControl }
      ).asyncCacheControl.navigateAway(),
    ),
  ).toBe("committed");

  await expect(page.locator("#async-cache-away")).toBeVisible();

  expect(attempts.get("parent")).toBe(3);

  expect(attempts.get("child")).toBe(3);

  expect(
    await page.evaluate(
      () => (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture.recovery,
    ),
  ).toMatchObject({ parentBodies: 2, childBodies: 2 });

  const parkedReset = await page.evaluate(() =>
    (
      globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
    ).asyncRecoveryControl.beginReset("graph"),
  );

  await expect
    .poll(
      async () =>
        page.evaluate(
          (id) =>
            (
              globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
            ).asyncRecoveryControl.resetState(id).status,
          parkedReset,
        ),
      { timeout: windowsFirefoxCi ? 20_000 : undefined },
    )
    .toBe("fulfilled");

  expect(attempts.get("parent")).toBe(3);

  expect(attempts.get("child")).toBe(3);

  const restoredParent = waitForRequest("parent:4");
  const restoredChild = waitForRequest("child:4");

  await page.evaluate(() => window.history.back());

  const [heldParentD, heldChildD] = await Promise.all([restoredParent, restoredChild]);

  await expect(page.locator("#recovery-parent-loading")).toBeVisible();

  await expect(page.locator("#recovery-parent-value")).toHaveCount(0);

  await expect(page.locator("#recovery-child-value")).toHaveCount(0);

  await Promise.all([fulfillHeld(heldParentD, "D-parent"), fulfillHeld(heldChildD, "D-child")]);

  await expect(page.locator("#recovery-parent-value")).toHaveText("D-parent");

  await expect(page.locator("#recovery-child-value")).toHaveText("D-child");

  await expect(page.locator("#recovery-parent-local")).toHaveText("parent:0");

  await expect(page.locator("#recovery-child-local")).toHaveText("child:0");

  expect(
    await page.evaluate(
      () => (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture.recovery,
    ),
  ).toMatchObject({
    parentBodies: 3,
    childBodies: 3,
    lifecycle: { parentDisposals: 2, childDisposals: 2 },
  });

  expect(
    await page.evaluate((node) => node === document.querySelector("#recovery-outside"), outside),
  ).toBe(true);

  const failedParent = waitForRequest("parent:5");
  const failedChild = waitForRequest("child:5");
  const failedReset = await page.evaluate(() =>
    (
      globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
    ).asyncRecoveryControl.beginReset("graph"),
  );
  const [heldParentE, heldChildE] = await Promise.all([failedParent, failedChild]);

  await expect(page.locator("#recovery-parent-loading")).toBeVisible();

  await expect(page.locator("#recovery-parent-value")).toHaveCount(0);

  await expect(page.locator("#recovery-child-value")).toHaveCount(0);

  await fulfillHeld(heldParentE, "E-parent");

  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
        ).asyncRecoveryControl.savedQueryValue("parent"),
      ),
    )
    .toBe("E-parent");

  await expect(page.locator("#recovery-parent-loading")).toBeVisible();

  await expect(page.locator("#recovery-parent-value")).toHaveCount(0);

  await expect(page.locator("#recovery-child-value")).toHaveCount(0);

  await failHeld(heldChildE, 503, "fresh child refresh failed");

  await expect
    .poll(async () =>
      page.evaluate(
        (id) =>
          (
            globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
          ).asyncRecoveryControl.resetState(id),
        failedReset,
      ),
    )
    .toMatchObject({
      status: "rejected",
      error: { name: "Error", message: "fresh child refresh failed" },
    });

  await expect(page.locator("#recovery-parent-value")).toHaveCount(0);

  await expect(page.locator("#recovery-child-value")).toHaveCount(0);

  const failedRecovery = await page.evaluate(
    () => (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture.recovery,
  );

  expect(failedRecovery.errors).toContain("fresh child refresh failed");

  expect(failedRecovery.errorDetails).toContainEqual(
    expect.objectContaining({
      name: "Error",
      message: "fresh child refresh failed",
      isDOMException: false,
    }),
  );

  expect(
    await page.evaluate(() =>
      (
        globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
      ).asyncRecoveryControl.savedQueryValue("parent"),
    ),
  ).toBe("E-parent");

  expect(attempts.get("parent")).toBe(5);

  expect(attempts.get("child")).toBe(5);

  await abortHeld(heldChildB);

  await page.evaluate(() =>
    (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture.dispose(),
  );

  await captureAsyncPageCoverage(page, browserCssCoverageOwnerIds.asyncRecovery);
});

test("a native table callback settles only after its latest row plan is installed", async ({
  page,
}) => {
  await page.route("**/api/async-recovery/**", async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop() ?? "unknown";

    await route.fulfill({ json: { value: "latest-" + name } });
  });
  await page.goto("/async?reset=1");
  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
  await expect(page.locator("#recovery-parent-value")).toHaveText("latest-parent");
  await expect(page.locator("#recovery-child-value")).toHaveText("latest-child");
  await expect(
    page.frameLocator('iframe[name="recovery-native-frame"]').locator("html"),
  ).toHaveAttribute("data-recovery-embed-ready", "true");
  await page.evaluate(() =>
    (
      globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
    ).asyncRecoveryControl.settled(),
  );
  await page.locator("#recovery-native-row-local-frame").click();
  const frame = await page.locator('iframe[name="recovery-native-frame"]').elementHandle();

  if (!frame) throw new Error("The recovery frame is missing");
  expect(
    await page.evaluate(() =>
      (
        globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
      ).asyncRecoveryControl.armNativeLatestPlan(),
    ),
  ).toBe(true);
  await page.evaluate(() =>
    (
      globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
    ).asyncNativeDisposalControl.armNativeTrace(),
  );
  let trace: NativeDOMTraceSnapshot | undefined;

  try {
    await page.locator("#recovery-native-table-reorder").click();
    trace = await page.evaluate(() =>
      (
        globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
      ).asyncNativeDisposalControl.nativeTraceSnapshot(),
    );
  } finally {
    await page.evaluate(() =>
      (
        globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
      ).asyncNativeDisposalControl.restoreNativeTrace(),
    );
  }

  const pagehide = trace?.events.find((event) => event.kind === "pagehide-enter");
  const callId = pagehide?.activeCallIds.at(-1);
  const enter = trace?.events.find(
    (event) => event.kind === "native-enter" && event.callId === callId,
  );
  const exit = trace?.events.find(
    (event) => event.kind === "native-return" && event.callId === callId,
  );

  expect(callId).toBeDefined();
  expect(
    enter &&
      pagehide &&
      exit &&
      enter.sequence < pagehide.sequence &&
      pagehide.sequence < exit.sequence,
  ).toBe(true);
  expect(
    [enter?.receiver, ...(enter?.args ?? [])].some((reference) =>
      ["table", "row", "row-parent", "frame"].includes(reference?.role ?? ""),
    ),
  ).toBe(true);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
        ).asyncRecoveryControl.nativeResetSnapshot(),
      ),
    )
    .toMatchObject({
      schedulerSettledCaptured: true,
      observation: {
        callbackDuringMove: true,
        callbackInSetterStack: true,
        moveActive: false,
        moveReturned: true,
        settlementSentinelRan: true,
        tablePresent: true,
        rowOrder: [
          "recovery-native-row-sibling",
          "recovery-native-row-added",
          "recovery-native-row-frame",
        ],
        sameFrame: true,
      },
      errors: [],
    });
  await page.evaluate(() =>
    (
      globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
    ).asyncRecoveryControl.nativeResetSettled(),
  );
  expect(
    await page.evaluate(
      (node) => node === document.querySelector('iframe[name="recovery-native-frame"]'),
      frame,
    ),
  ).toBe(true);
  await expect(page.locator("#recovery-native-row-local-frame")).toHaveText("frame:1");
  expect(
    (
      await page.evaluate(
        () => (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture.recovery,
      )
    ).errors,
  ).toEqual([]);
  await page.evaluate(() =>
    (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture.dispose(),
  );
});

test("an in-flight native table disposal joins the actual recovery runtime", async ({ page }) => {
  await page.route("**/api/async-recovery/**", async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop() ?? "unknown";

    await route.fulfill({ json: { value: "settled-" + name } });
  });

  await page.goto("/async?reset=1");

  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
  await expect(page.locator("#recovery-parent-value")).toHaveText("settled-parent");
  await expect(page.locator("#recovery-child-value")).toHaveText("settled-child");
  await expect(
    page.frameLocator('iframe[name="recovery-native-frame"]').locator("html"),
  ).toHaveAttribute("data-recovery-embed-ready", "true");

  await page.evaluate(async () =>
    (
      globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
    ).asyncRecoveryControl.settled(),
  );

  await page.locator("#recovery-native-row-local-frame").click();
  await expect(page.locator("#recovery-native-row-local-frame")).toHaveText("frame:1");

  expect(
    await page.evaluate(() =>
      (
        globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
      ).asyncNativeDisposalControl.arm(),
    ),
  ).toBe(true);

  await page.locator("#recovery-native-table-reorder").click();

  await expect
    .poll(async () => {
      const snapshot = await page.evaluate(() =>
        (
          globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
        ).asyncNativeDisposalControl.snapshot(),
      );

      return snapshot.callback.callbackCount;
    })
    .toBeGreaterThan(0);

  const entered = await page.evaluate(() =>
    (
      globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
    ).asyncNativeDisposalControl.snapshot(),
  );

  await page.evaluate(async () =>
    (
      globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
    ).asyncNativeDisposalControl.schedulerSettled(),
  );

  const settled = await page.evaluate(() =>
    (
      globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
    ).asyncNativeDisposalControl.snapshot(),
  );

  await page.evaluate(async () =>
    (
      globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
    ).asyncNativeDisposalControl.ownerDisposalJoin(),
  );

  const disposed = await page.evaluate(() =>
    (
      globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
    ).asyncNativeDisposalControl.snapshot(),
  );

  expect({
    disposalMode: disposed.disposalMode,
    ownerDisposalStarted: disposed.ownerDisposalStarted,
    schedulerSettledCaptured: disposed.schedulerSettledCaptured,
    callbackCount: entered.callback.callbackCount,
    callbackMatchesEventCount: entered.callback.callbackCount === entered.callback.lastEventOrdinal,
    finalCallbackCount: disposed.callback.callbackCount,
    finalCallbackMatchesEventCount:
      disposed.callback.callbackCount === disposed.callback.lastEventOrdinal,
    callback: entered.callback,
    schedulerObservation: settled.schedulerObservation,
    ownerDisposalObservation: disposed.ownerDisposalObservation,
    errors: disposed.errors,
  }).toMatchObject({
    disposalMode: true,
    ownerDisposalStarted: true,
    schedulerSettledCaptured: true,
    callbackCount: expect.any(Number),
    callbackMatchesEventCount: true,
    finalCallbackCount: expect.any(Number),
    finalCallbackMatchesEventCount: true,
    callback: {
      callbackDuringMove: true,
      callbackInSetterStack: true,
      callbackFrameMatches: true,
      callbackRowMatches: true,
      ...expectedPagehideRow(),
      callbackRowText: expect.stringContaining("frame:1"),
      callbackParentBodies: 1,
      callbackParentDisposals: 0,
      callbackRowDisposals: 0,
      moveReturned: true,
    },
    schedulerObservation: {
      callbackDuringMove: true,
      callbackInSetterStack: true,
      moveActive: false,
      moveReturned: true,
      settlementSentinelRan: true,
      ownerDisposalStarted: true,
      tablePresent: false,
    },
    ownerDisposalObservation: {
      callbackDuringMove: true,
      callbackInSetterStack: true,
      moveReturned: true,
      ownerDisposalStarted: true,
      tablePresent: false,
    },
    errors: [],
  });

  await expect(page.locator("#recovery-native-table")).toHaveCount(0);

  const recovery = await page.evaluate(
    () => (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture.recovery,
  );

  expect(recovery.lifecycle).toMatchObject({
    parentDisposals: 1,
    tableRowDisposals: 2,
  });
  expect(recovery.errors).toEqual([]);
  expect(recovery.errorDetails).toEqual([]);

  await page.evaluate(async () =>
    (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture.dispose(),
  );
});

test("native Node calls bracket the real Embed pagehide during row movement", async ({ page }) => {
  await page.route("**/api/async-recovery/**", async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop() ?? "unknown";

    await route.fulfill({ json: { value: "trace-" + name } });
  });

  await page.goto("/async?reset=1");

  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
  await expect(page.locator("#recovery-parent-value")).toHaveText("trace-parent");
  await expect(page.locator("#recovery-child-value")).toHaveText("trace-child");
  await expect(
    page.frameLocator('iframe[name="recovery-native-frame"]').locator("html"),
  ).toHaveAttribute("data-recovery-embed-ready", "true");

  await page.evaluate(async () =>
    (
      globalThis as unknown as { asyncRecoveryControl: AsyncRecoveryControl }
    ).asyncRecoveryControl.settled(),
  );

  await page.locator("#recovery-native-row-local-frame").click();
  await expect(page.locator("#recovery-native-row-local-frame")).toHaveText("frame:1");

  expect(
    await page.evaluate(() =>
      (
        globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
      ).asyncNativeDisposalControl.arm(),
    ),
  ).toBe(true);

  let entered: ReturnType<AsyncNativeDisposalControl["snapshot"]> | undefined;
  let settled: ReturnType<AsyncNativeDisposalControl["snapshot"]> | undefined;
  let disposed: ReturnType<AsyncNativeDisposalControl["snapshot"]> | undefined;
  let nativeTrace: NativeDOMTraceSnapshot | undefined;

  await page.evaluate(() =>
    (
      globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
    ).asyncNativeDisposalControl.armNativeTrace(),
  );

  try {
    await page.locator("#recovery-native-table-reorder").click();

    await expect
      .poll(async () => {
        const snapshot = await page.evaluate(() =>
          (
            globalThis as unknown as {
              asyncNativeDisposalControl: AsyncNativeDisposalControl;
            }
          ).asyncNativeDisposalControl.snapshot(),
        );

        return snapshot.callback.callbackCount;
      })
      .toBeGreaterThan(0);

    entered = await page.evaluate(() =>
      (
        globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
      ).asyncNativeDisposalControl.snapshot(),
    );

    await page.evaluate(async () =>
      (
        globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
      ).asyncNativeDisposalControl.schedulerSettled(),
    );

    settled = await page.evaluate(() =>
      (
        globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
      ).asyncNativeDisposalControl.snapshot(),
    );

    await page.evaluate(async () =>
      (
        globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
      ).asyncNativeDisposalControl.ownerDisposalJoin(),
    );

    disposed = await page.evaluate(() =>
      (
        globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
      ).asyncNativeDisposalControl.snapshot(),
    );
  } finally {
    try {
      nativeTrace = await page.evaluate(() =>
        (
          globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
        ).asyncNativeDisposalControl.nativeTraceSnapshot(),
      );
    } finally {
      await page.evaluate(() =>
        (
          globalThis as unknown as { asyncNativeDisposalControl: AsyncNativeDisposalControl }
        ).asyncNativeDisposalControl.restoreNativeTrace(),
      );
    }

    if (nativeTrace)
      await test.info().attach("native-dom-call-trace", {
        body: JSON.stringify(nativeTrace, null, 2),
        contentType: "application/json",
      });
  }

  const pagehideEnter = nativeTrace?.events.find((event) => event.kind === "pagehide-enter");
  const activeCallIds = pagehideEnter?.activeCallIds ?? [];
  const activeCallId = activeCallIds[activeCallIds.length - 1];
  const nativeCallEnter = nativeTrace?.events.find(
    (event) => event.kind === "native-enter" && event.callId === activeCallId,
  );
  const nativeCallExit = nativeTrace?.events.find(
    (event) =>
      (event.kind === "native-return" || event.kind === "native-throw") &&
      event.callId === activeCallId,
  );
  const nativeCallReferences = [nativeCallEnter?.receiver, ...(nativeCallEnter?.args ?? [])];
  const nativeCallTouchesTarget = nativeCallReferences.some((reference) =>
    ["table", "row", "row-parent", "frame"].includes(reference?.role ?? ""),
  );
  const nativeCallBracketsCallback = Boolean(
    nativeCallEnter &&
    pagehideEnter &&
    nativeCallExit &&
    nativeCallEnter.sequence < pagehideEnter.sequence &&
    pagehideEnter.sequence < nativeCallExit.sequence,
  );

  expect({
    callback: entered?.callback,
    schedulerObservation: settled?.schedulerObservation,
    ownerDisposalObservation: disposed?.ownerDisposalObservation,
    nativeTrace,
    nativeCallEnter,
    pagehideEnter,
    nativeCallExit,
    nativeCallTouchesTarget,
    nativeCallBracketsCallback,
  }).toMatchObject({
    callback: {
      callbackDuringMove: true,
      callbackInSetterStack: true,
      callbackFrameMatches: true,
      callbackRowMatches: true,
      ...expectedPagehideRow(),
    },
    schedulerObservation: {
      callbackInSetterStack: true,
      ownerDisposalStarted: true,
    },
    ownerDisposalObservation: {
      moveReturned: true,
      ownerDisposalStarted: true,
      tablePresent: false,
    },
    nativeTrace: {
      targets: expect.arrayContaining([
        expect.objectContaining({ role: "table" }),
        expect.objectContaining({ role: "frame" }),
        expect.objectContaining({ role: "row" }),
        expect.objectContaining({ role: "row-parent" }),
      ]),
      events: expect.arrayContaining([
        expect.objectContaining({
          kind: "native-enter",
          method: expect.stringMatching(/^(appendChild|insertBefore|removeChild)$/),
        }),
        expect.objectContaining({ kind: "pagehide-enter" }),
        expect.objectContaining({
          kind: expect.stringMatching(/^native-(return|throw)$/),
        }),
      ]),
    },
    pagehideEnter: {
      kind: "pagehide-enter",
      receiver: expect.objectContaining({ role: "frame" }),
      eventOrdinal: expect.any(Number),
      activeCallIds: expect.arrayContaining([expect.any(Number)]),
    },
    nativeCallEnter: {
      method: "removeChild",
      receiver: expect.objectContaining({ id: expect.any(Number), role: "row-parent" }),
      args: [expect.objectContaining({ id: expect.any(Number), role: "row" })],
    },
    nativeCallExit: {
      callId: activeCallId,
    },
    nativeCallTouchesTarget: true,
    nativeCallBracketsCallback: true,
  });

  await expect(page.locator("#recovery-native-table")).toHaveCount(0);

  await page.evaluate(async () =>
    (globalThis as unknown as { asyncFixture: AsyncFixture }).asyncFixture.dispose(),
  );
});
