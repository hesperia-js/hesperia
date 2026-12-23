import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator, type Request } from "@playwright/test";

interface NativeState {
  readonly instanceId: string;
  readonly graphqlWsUrl: string;
  readonly revision: number;
  readonly writes: readonly string[];
  readonly resolverCalls: { readonly state: number; readonly incrementalBoard: number };
  readonly gates: readonly (GateState & { readonly id: string })[];
  readonly incrementalTransport: {
    readonly started: number;
    readonly terminalFrames: number;
    readonly finished: number;
    readonly closedEarly: number;
  };
}

interface NativeSubscriptionSnapshot {
  readonly id: string;
  readonly incarnation: number;
  readonly started: number;
  readonly finally: number;
  readonly emitted: number;
  readonly protocolComplete: number;
  readonly clientComplete: number;
  readonly socketClose: number;
  readonly active: boolean;
}

type NativeSubscriptionPhase =
  | "started"
  | "finally"
  | "emitted"
  | "protocolComplete"
  | "clientComplete"
  | "socketClose";

type NativeSubscriptionEvent = {
  readonly sequence: number;
  readonly value: string;
  readonly broken?: boolean;
  readonly fatal?: boolean;
};

interface GateState {
  readonly started: number;
  readonly aborted: number;
  readonly completed: number;
  readonly lateCompletions: number;
  readonly pending: boolean;
}

type NativeCacheIssueSnapshot =
  | { readonly kind: "schema"; readonly messages: readonly string[] }
  | { readonly kind: "processing"; readonly message: string; readonly causeMatches: boolean }
  | { readonly kind: "unknown" };

interface NativeCacheSnapshot {
  readonly watchStarts: number;
  readonly watchStops: number;
  readonly activeWatches: number;
  readonly inputValidationCalls: number;
  readonly keyCalls: number;
  readonly pendingValidation: boolean;
  readonly owners: Readonly<
    Record<"first" | "second", { readonly state: string; readonly committed: boolean }>
  >;
  readonly issues: Readonly<Record<"first" | "second", NativeCacheIssueSnapshot | null>>;
  readonly cachedState: {
    readonly state: {
      readonly __typename: "MutationState";
      readonly revision: number;
      readonly writes: readonly string[];
    };
  } | null;
}

interface GraphQLBrowserFixture {
  dispose(): Promise<void>;
  subscription: {
    resetGraph(): Promise<void>;
    disposeGraph(): void;
    disposeSocket(): Promise<void>;
  };
  nativeCache: {
    writeState(revision: number, writes: readonly string[]): void;
    evictState(): void;
    snapshot(): NativeCacheSnapshot;
    releaseValidation(): void;
    suspend(name: "first" | "second"): void;
    resume(name: "first" | "second"): void;
  };
}

interface NativeCacheControls {
  readonly graphqlFixture?: GraphQLBrowserFixture;
}

async function control<T>(
  request: APIRequestContext,
  session: string,
  path: string,
  method: "GET" | "POST" = "GET",
  parameters: Record<string, string> = {},
  body?: NativeSubscriptionEvent,
): Promise<T> {
  const search = new URLSearchParams({ session, ...parameters });
  const response = await request.fetch(`/__graphql-native/__fixture/${path}?${search}`, {
    method,
    timeout: 35_000,
    ...(body === undefined ? {} : { data: body }),
  });

  expect(response.ok(), `Native GraphQL control ${path}: ${await response.text()}`).toBe(true);

  return response.json() as Promise<T>;
}

async function readNativeSubscription(
  request: APIRequestContext,
  session: string,
  id: string,
  incarnation?: number,
): Promise<NativeSubscriptionSnapshot> {
  return control(request, session, "subscription", "GET", {
    id,
    ...(incarnation === undefined ? {} : { incarnation: String(incarnation) }),
  });
}

async function waitForNativeSubscription(
  request: APIRequestContext,
  session: string,
  id: string,
  phase: NativeSubscriptionPhase,
  count = 1,
  incarnation?: number,
): Promise<NativeSubscriptionSnapshot> {
  return control(request, session, "wait-subscription", "GET", {
    id,
    phase,
    count: String(count),
    ...(incarnation === undefined ? {} : { incarnation: String(incarnation) }),
  });
}

async function sendNativeSubscriptionControl(
  request: APIRequestContext,
  session: string,
  route:
    | "subscription-event"
    | "subscription-finish"
    | "subscription-throw"
    | "subscription-cancel",
  id: string,
  body?: NativeSubscriptionEvent,
  incarnation?: number,
): Promise<void> {
  await control(
    request,
    session,
    route,
    "POST",
    { id, ...(incarnation === undefined ? {} : { incarnation: String(incarnation) }) },
    body,
  );
}

async function subscriptionUrl(
  request: APIRequestContext,
  session: string,
  mode: "events" | "reset" | "dispose",
  id?: string,
): Promise<string> {
  const state = await control<NativeState>(request, session, "state");
  const search = new URLSearchParams({
    session,
    "subscription-ws": state.graphqlWsUrl,
    "subscription-mode": mode,
  });

  if (id) search.set("subscription-id", id);

  return `/graphql?${search}`;
}

async function retireCancelledNativeSubscriptions(
  request: APIRequestContext,
  session: string,
  ids: readonly string[],
): Promise<void> {
  for (const id of ids) {
    const current = await readNativeSubscription(request, session, id);

    for (let incarnation = 1; incarnation <= current.started; incarnation++) {
      const generation = await readNativeSubscription(request, session, id, incarnation);

      if (generation.started === 0 || generation.finally >= generation.started) continue;

      const clientComplete = await waitForNativeSubscription(
        request,
        session,
        id,
        "clientComplete",
        1,
        incarnation,
      );

      if (clientComplete.active)
        await sendNativeSubscriptionControl(
          request,
          session,
          "subscription-cancel",
          id,
          undefined,
          incarnation,
        );

      await waitForNativeSubscription(request, session, id, "finally", 1, incarnation);
    }
  }
}

async function renderedJson(locator: Locator): Promise<unknown> {
  return JSON.parse(await locator.innerText()) as unknown;
}

function snapshotNativeCacheInBrowser(): NativeCacheSnapshot {
  const fixture = (globalThis as unknown as NativeCacheControls).graphqlFixture;

  if (!fixture) throw new Error("The GraphQL browser fixture is unavailable");

  return fixture.nativeCache.snapshot();
}

function writeNativeCacheStateInBrowser(input: {
  readonly revision: number;
  readonly writes: readonly string[];
}): void {
  const fixture = (globalThis as unknown as NativeCacheControls).graphqlFixture;

  if (!fixture) throw new Error("The GraphQL browser fixture is unavailable");

  fixture.nativeCache.writeState(input.revision, input.writes);
}

function evictNativeCacheStateInBrowser(): void {
  const fixture = (globalThis as unknown as NativeCacheControls).graphqlFixture;

  if (!fixture) throw new Error("The GraphQL browser fixture is unavailable");

  fixture.nativeCache.evictState();
}

function releaseNativeCacheValidationInBrowser(): void {
  const fixture = (globalThis as unknown as NativeCacheControls).graphqlFixture;

  if (!fixture) throw new Error("The GraphQL browser fixture is unavailable");

  fixture.nativeCache.releaseValidation();
}

function changeNativeCacheOwnerStateInBrowser(input: {
  readonly action: "suspend" | "resume";
  readonly name: "first" | "second";
}): void {
  const fixture = (globalThis as unknown as NativeCacheControls).graphqlFixture;

  if (!fixture) throw new Error("The GraphQL browser fixture is unavailable");

  fixture.nativeCache[input.action](input.name);
}

async function disposeGraphQLFixtureInBrowser(): Promise<NativeCacheSnapshot> {
  const fixture = (globalThis as unknown as NativeCacheControls).graphqlFixture;

  if (!fixture) throw new Error("The GraphQL browser fixture is unavailable");

  await fixture.dispose();

  return fixture.nativeCache.snapshot();
}

async function resetGraphQLGraphInBrowser(): Promise<void> {
  const fixture = (globalThis as unknown as NativeCacheControls).graphqlFixture;

  if (!fixture) throw new Error("The GraphQL browser fixture is unavailable");

  await fixture.subscription.resetGraph();
}

function disposeGraphQLGraphInBrowser(): void {
  const fixture = (globalThis as unknown as NativeCacheControls).graphqlFixture;

  if (!fixture) throw new Error("The GraphQL browser fixture is unavailable");

  fixture.subscription.disposeGraph();
}

async function disposeGraphQLSocketInBrowser(): Promise<void> {
  const fixture = (globalThis as unknown as NativeCacheControls).graphqlFixture;

  if (!fixture) throw new Error("The GraphQL browser fixture is unavailable");

  await fixture.subscription.disposeSocket();
}

test("compiled GraphQL imports share queries, preserve native results, apply declared effects, and cancel Tasks", async ({
  page,
  request,
  browserName,
}) => {
  test.setTimeout(60_000);

  const session = `${browserName}-${randomUUID()}`;
  const errors: string[] = [];

  page.on("pageerror", (error) => errors.push(error.message));

  await control(request, session, "reset", "POST");

  try {
    await page.goto(`/graphql?session=${encodeURIComponent(session)}`);

    await expect(page.locator("html")).toHaveAttribute("data-ready", "true");

    const first = page.getByTestId("state-first");
    const second = page.getByTestId("state-second");

    await expect.poll(() => renderedJson(first)).toMatchObject({ revision: 0, writes: [] });

    await expect.poll(() => renderedJson(second)).toMatchObject({ revision: 0, writes: [] });

    const initial = await control<NativeState>(request, session, "state");

    expect(initial.resolverCalls.state).toBe(1);

    await expect
      .poll(() => renderedJson(page.getByTestId("partial-data")))
      .toMatchObject({
        ok: "partial-ok",
        broken: null,
      });

    await expect(page.getByTestId("partial-errors")).toHaveText("fixture partial field failure");

    await expect(page.getByTestId("partial-instance")).toHaveText(initial.instanceId);

    const retainedSecond = await second.elementHandle();

    expect(retainedSecond).not.toBeNull();

    await page.getByRole("button", { name: "Remove first consumer", exact: true }).click();

    await expect(first).toHaveCount(0);

    await expect(second).toBeVisible();

    await page.getByRole("button", { name: "Restore first consumer", exact: true }).click();

    await expect.poll(() => renderedJson(first)).toMatchObject({ revision: 0, writes: [] });

    expect(
      await retainedSecond!.evaluate(
        (node) => node === document.querySelector('[data-testid="state-second"]'),
      ),
    ).toBe(true);

    expect((await control<NativeState>(request, session, "state")).resolverCalls.state).toBe(1);

    await page.getByRole("button", { name: "Fail native mutation", exact: true }).click();

    await expect(page.getByTestId("mutation-status")).toHaveText("failure");

    await expect
      .poll(() => renderedJson(page.getByTestId("mutation-result")))
      .toMatchObject({
        data: { writeThenFail: { value: "browser-failed-write", failure: null } },
        errors: [{ message: "fixture mutation field failure" }],
        extensions: { fixture: { instanceId: initial.instanceId } },
      });

    await expect.poll(() => renderedJson(first)).toMatchObject({ revision: 0, writes: [] });

    await expect.poll(() => renderedJson(second)).toMatchObject({ revision: 0, writes: [] });

    const afterFailure = await control<NativeState>(request, session, "state");

    expect(afterFailure.writes).toEqual(["browser-failed-write"]);

    expect(afterFailure.revision).toBe(1);

    expect(afterFailure.resolverCalls.state).toBe(1);

    await page.getByRole("button", { name: "Succeed native mutation", exact: true }).click();

    await expect(page.getByTestId("mutation-status")).toHaveText("success");

    await expect
      .poll(() => renderedJson(page.getByTestId("mutation-result")))
      .toMatchObject({
        data: { writeThenFail: { value: "browser-success" } },
        extensions: { fixture: { instanceId: initial.instanceId } },
      });

    const committed = { revision: 2, writes: ["browser-failed-write", "browser-success"] };

    await expect.poll(() => renderedJson(first)).toMatchObject(committed);

    await expect.poll(() => renderedJson(second)).toMatchObject(committed);

    expect((await control<NativeState>(request, session, "state")).resolverCalls.state).toBe(2);

    await page.getByRole("button", { name: "Start held mutation", exact: true }).click();

    const gate = { gate: "browser-cancel" };
    const started = await control<GateState>(request, session, "wait", "GET", {
      ...gate,
      phase: "started",
    });

    expect(started.started).toBe(1);

    await expect(page.getByTestId("cancellation-status")).toHaveText("pending");

    await page.getByRole("button", { name: "Cancel held mutation", exact: true }).click();

    const aborted = await control<GateState>(request, session, "wait", "GET", {
      ...gate,
      phase: "aborted",
    });

    expect(aborted.aborted).toBe(1);

    await control(request, session, "release", "POST", gate);

    const completed = await control<GateState>(request, session, "wait", "GET", {
      ...gate,
      phase: "lateCompletion",
    });

    expect(completed.completed).toBe(1);

    expect(completed.lateCompletions).toBe(1);

    await expect(page.getByTestId("cancellation-status")).toHaveText("cancelled");

    await expect(page.getByTestId("cancellation-outcome")).toHaveText("rejected:AbortError");

    await expect(page.getByTestId("cancellation-result")).toHaveText("none");

    await expect(page.locator("html")).not.toHaveAttribute("data-fault");

    expect(errors).toEqual([]);
  } finally {
    if (!page.isClosed()) {
      await page.evaluate(() => {
        (
          globalThis as unknown as { graphqlFixture?: { dispose(): void } }
        ).graphqlFixture?.dispose();
      });
    }

    const search = new URLSearchParams({ session, gate: "browser-cancel" });

    await request.post(`/__graphql-native/__fixture/release?${search}`, { timeout: 5_000 });
  }
});

test("compiled opted-in GraphQL queries render actual incremental progress and the final result", async ({
  page,
  request,
  browserName,
}) => {
  test.setTimeout(60_000);
  const session = `${browserName}-${randomUUID()}`;
  const errors: string[] = [];
  const requests: Request[] = [];
  const finished: Request[] = [];
  const failed: Request[] = [];
  const gate = { gate: "incremental-streamed-details" };
  let released = false;
  const isIncremental = (candidate: Request) =>
    new URL(candidate.url()).pathname === "/__graphql-native/graphql-incremental";

  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (candidate) => {
    if (isIncremental(candidate)) requests.push(candidate);
  });
  page.on("requestfinished", (candidate) => {
    if (isIncremental(candidate)) finished.push(candidate);
  });
  page.on("requestfailed", (candidate) => {
    if (isIncremental(candidate)) failed.push(candidate);
  });
  await control(request, session, "reset", "POST");
  const state = await control<NativeState>(request, session, "state");
  const search = new URLSearchParams({
    session,
    "incremental-mode": "progress",
  });

  try {
    await page.goto(`/graphql?${search}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("incremental-data-state")).toHaveText("streaming");
    await expect(page.getByTestId("incremental-query-status")).toHaveText("fetching");
    await expect(page.getByTestId("incremental-query-pending")).toHaveText("true");
    await expect(page.getByTestId("incremental-result")).toHaveText("null");
    expect(await renderedJson(page.getByTestId("incremental-progress-value"))).toMatchObject({
      dataState: "streaming",
      data: { incrementalBoard: { items: [{ id: "initial", title: "Initial item" }] } },
      extensions: { fixture: { instanceId: state.instanceId } },
    });
    const started = await control<GateState>(request, session, "wait", "GET", {
      ...gate,
      phase: "started",
    });

    expect(started).toMatchObject({ started: 1, aborted: 0, completed: 0, pending: true });
    const beforeRelease = await control<NativeState>(request, session, "state");

    expect(beforeRelease.resolverCalls.incrementalBoard).toBe(1);
    expect(beforeRelease.incrementalTransport).toEqual({
      started: 1,
      terminalFrames: 0,
      finished: 0,
      closedEarly: 0,
    });
    expect(requests).toHaveLength(1);
    expect(finished).toHaveLength(0);
    expect(failed).toHaveLength(0);
    const response = await requests[0]!.response();

    expect(response?.status()).toBe(200);
    expect(response?.headers()["content-type"]).toContain("multipart/mixed");
    expect(requests[0]!.method()).toBe("POST");
    await control(request, session, "release", "POST", gate);
    released = true;
    await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
    await expect(page.getByTestId("incremental-data-state")).toHaveText("complete");
    await expect(page.getByTestId("incremental-progress-status")).toHaveText("complete");
    await expect(page.getByTestId("incremental-query-status")).toHaveText("ready");
    await expect(page.getByTestId("incremental-query-pending")).toHaveText("false");
    const data = {
      incrementalBoard: {
        items: [
          { id: "initial", title: "Initial item", details: "Initial details" },
          {
            id: "streamed",
            title: "Streamed item",
            details: "released:incremental-streamed-details",
          },
        ],
      },
    };

    expect(await renderedJson(page.getByTestId("incremental-progress-value"))).toMatchObject({
      dataState: "complete",
      data,
      extensions: { fixture: { phase: "subsequent" } },
    });
    expect(await renderedJson(page.getByTestId("incremental-result"))).toMatchObject({ data });
    await expect
      .poll(
        async () => (await control<NativeState>(request, session, "state")).incrementalTransport,
      )
      .toEqual({ started: 1, terminalFrames: 1, finished: 1, closedEarly: 0 });
    const terminal = await control<NativeState>(request, session, "state");

    expect(terminal.instanceId).toBe(state.instanceId);
    expect(terminal.resolverCalls.incrementalBoard).toBe(1);
    expect(terminal.gates.find((item) => item.id === gate.gate)).toEqual({
      id: gate.gate,
      started: 1,
      aborted: 0,
      completed: 1,
      lateCompletions: 0,
      pending: false,
    });
    await expect.poll(() => finished.length + failed.length).toBe(1);
    expect(requests).toHaveLength(1);
    expect(failed[0] ?? finished[0]).toBe(requests[0]);

    if (failed.length > 0) {
      // Check the completed result and server finish independently of the browser's request status.
      const error = failed[0]!.failure()?.errorText;

      if (browserName === "webkit") expect(error).toBe("Load request cancelled");
      else {
        expect(browserName).toBe("chromium");
        expect(error).toBe("net::ERR_ABORTED");
      }
    }

    await expect(page.locator("html")).not.toHaveAttribute("data-fault");
    expect(errors).toEqual([]);
  } finally {
    if (!released) await control(request, session, "release", "POST", gate).catch(() => undefined);

    if (!page.isClosed()) {
      await page.evaluate(async () => {
        await (globalThis as unknown as NativeCacheControls).graphqlFixture?.dispose();
      });
    }
  }
});

test("compiled native-cache GraphQL queries share owner lifecycle, validation, and cache recovery", async ({
  page,
  request,
  browserName,
}) => {
  test.setTimeout(60_000);

  const session = `${browserName}-${randomUUID()}`;
  const errors: string[] = [];

  page.on("pageerror", (error) => errors.push(error.message));

  await control(request, session, "reset", "POST");

  try {
    await page.goto(`/graphql?session=${encodeURIComponent(session)}&native-cache=true`);

    await expect(page.locator("html")).toHaveAttribute("data-ready", "true");

    const firstCacheValue = page.getByTestId("native-cache-first");
    const secondCacheValue = page.getByTestId("native-cache-second");
    const firstIssue = page.getByTestId("native-cache-issue-first");
    const secondIssue = page.getByTestId("native-cache-issue-second");

    await expect(page.getByTestId("native-cache-pending-first")).toHaveText("false");

    await expect(page.getByTestId("native-cache-pending-second")).toHaveText("false");

    await expect
      .poll(() => renderedJson(firstCacheValue))
      .toMatchObject({
        data: { state: { __typename: "MutationState", revision: 0, writes: [] } },
      });

    await expect
      .poll(() => renderedJson(secondCacheValue))
      .toMatchObject({
        data: { state: { __typename: "MutationState", revision: 0, writes: [] } },
      });

    const initialValue = await renderedJson(secondCacheValue);

    await expect
      .poll(() => renderedJson(page.getByTestId("state-first")))
      .toStrictEqual({
        __typename: "MutationState",
        revision: 0,
        writes: [],
      });

    const initial = await page.evaluate(snapshotNativeCacheInBrowser);

    expect(initial.watchStarts).toBe(1);

    expect(initial.watchStops).toBe(0);

    expect(initial.activeWatches).toBe(1);

    expect(initial.cachedState).toStrictEqual({
      state: { __typename: "MutationState", revision: 0, writes: [] },
    });

    expect(initial.owners).toStrictEqual({
      first: { state: "mounted", committed: true },
      second: { state: "mounted", committed: true },
    });

    expect(initial.issues).toStrictEqual({ first: null, second: null });

    const invalidInputCalls = initial.inputValidationCalls;
    const keyCallsBeforeInvalidInput = initial.keyCalls;

    await page.getByTestId("try-invalid-native-input").click();

    await expect(page.getByTestId("invalid-native-input-status")).toHaveText("failed");

    const afterInvalidInput = await page.evaluate(snapshotNativeCacheInBrowser);

    expect(afterInvalidInput.inputValidationCalls).toBe(invalidInputCalls + 1);

    expect(afterInvalidInput.keyCalls).toBe(keyCallsBeforeInvalidInput);

    expect(afterInvalidInput.watchStarts).toBe(1);

    const retainedFirst = await firstCacheValue.elementHandle();

    expect(retainedFirst).not.toBeNull();

    const suspendFirst = {
      action: "suspend",
      name: "first",
    } satisfies Parameters<typeof changeNativeCacheOwnerStateInBrowser>[0];

    await page.evaluate(changeNativeCacheOwnerStateInBrowser, suspendFirst);

    const parked = await page.evaluate(snapshotNativeCacheInBrowser);

    expect(parked.owners.first).toStrictEqual({ state: "suspended", committed: false });

    expect(parked.owners.second).toStrictEqual({ state: "mounted", committed: true });

    await page.evaluate(writeNativeCacheStateInBrowser, {
      revision: 1,
      writes: ["invalid-schema"],
    });

    const schemaIssue: NativeCacheIssueSnapshot = {
      kind: "schema",
      messages: ["fixture native cache schema rejected revision 1"],
    };

    await expect.poll(() => renderedJson(secondIssue)).toStrictEqual(schemaIssue);

    await expect.poll(() => renderedJson(secondCacheValue)).toStrictEqual(initialValue);

    await expect(firstIssue).toHaveText("null");

    const firstNodeRetained = await retainedFirst!.evaluate(
      (node) => node === document.querySelector('[data-testid="native-cache-first"]'),
    );

    expect(firstNodeRetained).toBe(true);

    const whileParked = await page.evaluate(snapshotNativeCacheInBrowser);

    expect(whileParked.issues).toStrictEqual({ first: schemaIssue, second: schemaIssue });

    const resumeFirst = {
      action: "resume",
      name: "first",
    } satisfies Parameters<typeof changeNativeCacheOwnerStateInBrowser>[0];

    await page.evaluate(changeNativeCacheOwnerStateInBrowser, resumeFirst);

    await expect.poll(() => renderedJson(firstIssue)).toStrictEqual(schemaIssue);

    await expect.poll(() => renderedJson(firstCacheValue)).toStrictEqual(initialValue);

    const initialResolverCalls = (await control<NativeState>(request, session, "state"))
      .resolverCalls.state;

    await page.getByTestId("revalidate-native-cache").click();

    await expect
      .poll(async () => (await control<NativeState>(request, session, "state")).resolverCalls.state)
      .toBe(initialResolverCalls + 1);

    await expect(page.getByTestId("native-cache-pending-first")).toHaveText("false");

    await expect.poll(() => renderedJson(secondIssue)).toStrictEqual(schemaIssue);

    const afterQuerySuccess = await page.evaluate(snapshotNativeCacheInBrowser);

    expect(afterQuerySuccess.issues.second).toStrictEqual(schemaIssue);

    expect(afterQuerySuccess.cachedState).toStrictEqual({
      state: { __typename: "MutationState", revision: 1, writes: ["invalid-schema"] },
    });

    await page.getByRole("button", { name: "Remove first consumer", exact: true }).click();

    await expect(page.getByTestId("consumer-first")).toHaveCount(0);

    await expect(page.getByTestId("consumer-second")).toBeVisible();

    await expect.poll(() => renderedJson(secondIssue)).toStrictEqual(schemaIssue);

    const afterOwnerRemoval = await page.evaluate(snapshotNativeCacheInBrowser);

    expect(afterOwnerRemoval.owners.first).toStrictEqual({ state: "absent", committed: false });

    expect(afterOwnerRemoval.owners.second).toStrictEqual({ state: "mounted", committed: true });

    expect(afterOwnerRemoval.watchStarts).toBe(1);

    expect(afterOwnerRemoval.watchStops).toBe(0);

    expect(afterOwnerRemoval.activeWatches).toBe(1);

    await page.evaluate(writeNativeCacheStateInBrowser, {
      revision: 3,
      writes: ["valid-recovery"],
    });

    const recoveredValue = {
      data: { state: { __typename: "MutationState", revision: 3, writes: ["valid-recovery"] } },
    };

    await expect.poll(() => renderedJson(secondCacheValue)).toStrictEqual(recoveredValue);

    await expect.poll(() => renderedJson(secondIssue)).toBeNull();

    await page.evaluate(writeNativeCacheStateInBrowser, {
      revision: 2,
      writes: ["processing-fault"],
    });

    const processingIssue: NativeCacheIssueSnapshot = {
      kind: "processing",
      message: "Error:fixture native cache processing fault",
      causeMatches: true,
    };

    await expect.poll(() => renderedJson(secondIssue)).toStrictEqual(processingIssue);

    await expect.poll(() => renderedJson(secondCacheValue)).toStrictEqual(recoveredValue);

    await page.evaluate(writeNativeCacheStateInBrowser, {
      revision: 5,
      writes: ["superseded-valid"],
    });

    await expect
      .poll(async () => (await page.evaluate(snapshotNativeCacheInBrowser)).pendingValidation)
      .toBe(true);

    await page.evaluate(evictNativeCacheStateInBrowser);

    expect((await page.evaluate(snapshotNativeCacheInBrowser)).cachedState).toBeNull();

    await page.evaluate(releaseNativeCacheValidationInBrowser);

    await expect.poll(() => renderedJson(secondIssue)).toStrictEqual(processingIssue);

    await expect.poll(() => renderedJson(secondCacheValue)).toStrictEqual(recoveredValue);

    await page.evaluate(writeNativeCacheStateInBrowser, {
      revision: 4,
      writes: ["recovered-after-incomplete"],
    });

    const finalValue = {
      data: {
        state: { __typename: "MutationState", revision: 4, writes: ["recovered-after-incomplete"] },
      },
    };

    await expect.poll(() => renderedJson(secondCacheValue)).toStrictEqual(finalValue);

    await expect.poll(() => renderedJson(secondIssue)).toBeNull();

    const beforeDispose = await page.evaluate(snapshotNativeCacheInBrowser);

    expect(beforeDispose.watchStarts).toBe(1);

    expect(beforeDispose.activeWatches).toBe(1);

    expect(beforeDispose.cachedState).toStrictEqual({
      state: { __typename: "MutationState", revision: 4, writes: ["recovered-after-incomplete"] },
    });

    const afterDispose = await page.evaluate(disposeGraphQLFixtureInBrowser);

    expect(afterDispose.watchStarts).toBe(1);

    expect(afterDispose.watchStops).toBe(1);

    expect(afterDispose.activeWatches).toBe(0);

    await expect(page.locator("html")).not.toHaveAttribute("data-fault");

    expect(errors).toEqual([]);
  } finally {
    if (!page.isClosed()) await page.evaluate(disposeGraphQLFixtureInBrowser);
  }
});

test("compiled GraphQL subscriptions preserve event policies, shared ownership, and terminal provenance", async ({
  page,
  request,
  browserName,
}) => {
  test.setTimeout(90_000);

  const session = `${browserName}-${randomUUID()}`;
  const errors: string[] = [];
  const sharedId = "browser-shared";
  const allId = "browser-all";
  const ignoreId = "browser-ignore";

  page.on("pageerror", (error) => errors.push(error.message));

  await control(request, session, "reset", "POST");

  try {
    await page.goto(await subscriptionUrl(request, session, "events"));

    await expect(page.locator("html")).toHaveAttribute("data-ready", "true");

    await waitForNativeSubscription(request, session, sharedId, "started");
    await waitForNativeSubscription(request, session, allId, "started");
    await waitForNativeSubscription(request, session, ignoreId, "started");

    expect((await readNativeSubscription(request, session, sharedId)).started).toBe(1);
    expect((await readNativeSubscription(request, session, allId)).started).toBe(1);
    expect((await readNativeSubscription(request, session, ignoreId)).started).toBe(1);

    const first = page.getByTestId("subscription-first");
    const second = page.getByTestId("subscription-second");
    const all = page.getByTestId("subscription-result-all");
    const ignore = page.getByTestId("subscription-result-ignore");
    const retainedSecond = await second.elementHandle();

    expect(retainedSecond).not.toBeNull();

    await sendNativeSubscriptionControl(request, session, "subscription-event", sharedId, {
      sequence: 1,
      value: "none-partial",
      broken: true,
    });
    await waitForNativeSubscription(request, session, sharedId, "emitted");

    const nonePartialLocator = page.getByTestId("subscription-result-first");

    await expect
      .poll(() => renderedJson(nonePartialLocator))
      .toMatchObject({
        errors: [{ message: "fixture subscription field failure" }],
      });

    const nonePartial = await renderedJson(nonePartialLocator);

    expect(nonePartial).not.toHaveProperty("data");
    await expect(page.getByTestId("subscription-status-first")).toHaveText("live");
    await expect(page.getByTestId("subscription-error-first")).toHaveText("none");

    await sendNativeSubscriptionControl(request, session, "subscription-event", allId, {
      sequence: 1,
      value: "all-partial",
      broken: true,
    });
    await waitForNativeSubscription(request, session, allId, "emitted");
    await expect
      .poll(() => renderedJson(all))
      .toMatchObject({
        data: { events: { sequence: 1, value: "all-partial", broken: null } },
        errors: [{ message: "fixture subscription field failure" }],
      });

    await sendNativeSubscriptionControl(request, session, "subscription-event", ignoreId, {
      sequence: 1,
      value: "ignore-partial",
      broken: true,
    });
    await waitForNativeSubscription(request, session, ignoreId, "emitted");
    await expect
      .poll(() => renderedJson(ignore))
      .toMatchObject({
        data: { events: { sequence: 1, value: "ignore-partial", broken: null } },
      });
    const ignoredPartial = await renderedJson(ignore);

    expect(ignoredPartial).toMatchObject({
      data: { events: { sequence: 1, value: "ignore-partial", broken: null } },
    });
    expect(ignoredPartial).not.toHaveProperty("errors");

    await sendNativeSubscriptionControl(request, session, "subscription-event", sharedId, {
      sequence: 2,
      value: "none-live",
    });
    await waitForNativeSubscription(request, session, sharedId, "emitted", 2);
    await expect
      .poll(() => renderedJson(page.getByTestId("subscription-result-second")))
      .toMatchObject({ data: { events: { sequence: 2, value: "none-live" } } });

    await sendNativeSubscriptionControl(request, session, "subscription-event", allId, {
      sequence: 2,
      value: "all-live",
    });
    await waitForNativeSubscription(request, session, allId, "emitted", 2);
    await expect
      .poll(() => renderedJson(all))
      .toMatchObject({
        data: { events: { sequence: 2, value: "all-live" } },
      });

    await sendNativeSubscriptionControl(request, session, "subscription-event", ignoreId, {
      sequence: 2,
      value: "ignore-live",
    });
    await waitForNativeSubscription(request, session, ignoreId, "emitted", 2);
    await expect
      .poll(() => renderedJson(ignore))
      .toMatchObject({
        data: { events: { sequence: 2, value: "ignore-live" } },
      });

    await page.getByTestId("remove-subscription-owner").click();

    await expect(first).toHaveCount(0);

    expect(await readNativeSubscription(request, session, sharedId)).toMatchObject({
      started: 1,
      finally: 0,
      active: true,
      clientComplete: 0,
    });

    await sendNativeSubscriptionControl(request, session, "subscription-event", sharedId, {
      sequence: 3,
      value: "second-owner-remains",
    });
    await waitForNativeSubscription(request, session, sharedId, "emitted", 3);
    await expect
      .poll(() => renderedJson(page.getByTestId("subscription-result-second")))
      .toMatchObject({ data: { events: { sequence: 3, value: "second-owner-remains" } } });

    expect(
      await retainedSecond!.evaluate(
        (node) => node === document.querySelector('[data-testid="subscription-second"]'),
      ),
    ).toBe(true);

    await sendNativeSubscriptionControl(request, session, "subscription-event", allId, {
      sequence: 3,
      value: "all-null-data",
      fatal: true,
    });
    await waitForNativeSubscription(request, session, allId, "emitted", 3);
    await expect
      .poll(() => renderedJson(all))
      .toMatchObject({
        data: null,
        errors: [{ message: "fixture subscription root failure" }],
      });
    await expect(page.getByTestId("subscription-status-all")).toHaveText("live");

    await sendNativeSubscriptionControl(request, session, "subscription-finish", sharedId);
    await waitForNativeSubscription(request, session, sharedId, "protocolComplete");
    const sharedComplete = await waitForNativeSubscription(request, session, sharedId, "finally");

    expect(sharedComplete.active).toBe(false);
    await expect(page.getByTestId("subscription-status-second")).toHaveText("closed");

    await sendNativeSubscriptionControl(request, session, "subscription-finish", allId);
    await waitForNativeSubscription(request, session, allId, "protocolComplete");
    await waitForNativeSubscription(request, session, allId, "finally");
    await expect(page.getByTestId("subscription-status-all")).toHaveText("closed");

    await sendNativeSubscriptionControl(request, session, "subscription-throw", ignoreId);
    const ignoredFailure = await waitForNativeSubscription(request, session, ignoreId, "finally");

    expect(ignoredFailure.active).toBe(false);
    await expect(page.getByTestId("subscription-status-ignore")).toHaveText("failed");
    await expect(page.getByTestId("subscription-error-ignore")).toContainText(
      "fixture subscription failure: browser-ignore",
    );

    expect((await readNativeSubscription(request, session, sharedId)).socketClose).toBe(0);
    expect((await readNativeSubscription(request, session, allId)).socketClose).toBe(0);
    expect((await readNativeSubscription(request, session, ignoreId)).socketClose).toBe(0);
    await expect(page.locator("html")).not.toHaveAttribute("data-fault");
    expect(errors).toEqual([]);
  } finally {
    if (!page.isClosed()) {
      await page.evaluate(disposeGraphQLGraphInBrowser);
      await retireCancelledNativeSubscriptions(request, session, [sharedId, allId, ignoreId]);
      await page.evaluate(disposeGraphQLFixtureInBrowser);
    }
  }
});

test("compiled GraphQL subscription graph reset retires stale work and publishes a fresh incarnation", async ({
  page,
  request,
  browserName,
}) => {
  test.setTimeout(60_000);

  const session = `${browserName}-${randomUUID()}`;
  const id = "browser-reset";
  const errors: string[] = [];

  page.on("pageerror", (error) => errors.push(error.message));

  await control(request, session, "reset", "POST");

  try {
    await page.goto(await subscriptionUrl(request, session, "reset", id));

    await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
    await waitForNativeSubscription(request, session, id, "started", 1, 1);

    await page.evaluate(resetGraphQLGraphInBrowser);
    await waitForNativeSubscription(request, session, id, "started", 1, 2);
    const oldClientComplete = await waitForNativeSubscription(
      request,
      session,
      id,
      "clientComplete",
      1,
      1,
    );

    expect(oldClientComplete).toMatchObject({
      incarnation: 1,
      started: 1,
      finally: 0,
      active: true,
    });
    expect(await readNativeSubscription(request, session, id, 2)).toMatchObject({
      incarnation: 2,
      started: 1,
      finally: 0,
      active: true,
    });

    await sendNativeSubscriptionControl(
      request,
      session,
      "subscription-event",
      id,
      { sequence: 9001, value: "old-late-event" },
      1,
    );
    await waitForNativeSubscription(request, session, id, "emitted", 1, 1);
    const retired = await waitForNativeSubscription(request, session, id, "finally", 1, 1);

    expect(retired).toMatchObject({
      incarnation: 1,
      started: 1,
      finally: 1,
      clientComplete: 1,
      emitted: 1,
      active: false,
    });
    expect(retired.socketClose).toBe(0);
    expect(await readNativeSubscription(request, session, id)).toMatchObject({
      incarnation: 2,
      started: 2,
      finally: 1,
      active: true,
    });

    const lifecycleResult = page.getByTestId("subscription-result-lifecycle");

    await expect.poll(() => renderedJson(lifecycleResult)).toBeNull();

    await sendNativeSubscriptionControl(
      request,
      session,
      "subscription-event",
      id,
      { sequence: 1, value: "fresh-after-reset" },
      2,
    );
    await waitForNativeSubscription(request, session, id, "emitted", 1, 2);
    await expect
      .poll(() => renderedJson(lifecycleResult))
      .toMatchObject({
        data: { events: { sequence: 1, value: "fresh-after-reset" } },
      });

    await page.evaluate(disposeGraphQLGraphInBrowser);
    const freshClientComplete = await waitForNativeSubscription(
      request,
      session,
      id,
      "clientComplete",
      1,
      2,
    );

    expect(freshClientComplete.active).toBe(true);

    await sendNativeSubscriptionControl(request, session, "subscription-cancel", id, undefined, 2);
    const freshRetired = await waitForNativeSubscription(request, session, id, "finally", 1, 2);

    expect(freshRetired).toMatchObject({
      incarnation: 2,
      started: 1,
      finally: 1,
      clientComplete: 1,
      active: false,
    });
    expect(freshRetired.socketClose).toBe(0);

    await page.evaluate(disposeGraphQLSocketInBrowser);
    const socketClosed = await waitForNativeSubscription(request, session, id, "socketClose");

    expect(socketClosed.socketClose).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    if (!page.isClosed()) {
      await page.evaluate(disposeGraphQLGraphInBrowser);
      await retireCancelledNativeSubscriptions(request, session, [id]);
      await page.evaluate(disposeGraphQLFixtureInBrowser);
    }
  }
});

test("compiled GraphQL subscription graph disposal retires the iterator before caller socket disposal", async ({
  page,
  request,
  browserName,
}) => {
  test.setTimeout(60_000);

  const session = `${browserName}-${randomUUID()}`;
  const id = "browser-dispose";
  const errors: string[] = [];

  page.on("pageerror", (error) => errors.push(error.message));

  await control(request, session, "reset", "POST");

  try {
    await page.goto(await subscriptionUrl(request, session, "dispose", id));

    await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
    await waitForNativeSubscription(request, session, id, "started");

    await page.evaluate(disposeGraphQLGraphInBrowser);
    const clientComplete = await waitForNativeSubscription(request, session, id, "clientComplete");

    expect(clientComplete.active).toBe(true);
    expect(clientComplete.finally).toBe(0);

    await sendNativeSubscriptionControl(request, session, "subscription-cancel", id);
    const retired = await waitForNativeSubscription(request, session, id, "finally");

    expect(retired).toMatchObject({ started: 1, finally: 1, clientComplete: 1, active: false });
    expect(retired.socketClose).toBe(0);

    await page.evaluate(disposeGraphQLSocketInBrowser);
    const socketClosed = await waitForNativeSubscription(request, session, id, "socketClose");

    expect(socketClosed.socketClose).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    if (!page.isClosed()) {
      await page.evaluate(disposeGraphQLGraphInBrowser);
      await retireCancelledNativeSubscriptions(request, session, [id]);
      await page.evaluate(disposeGraphQLFixtureInBrowser);
    }
  }
});
