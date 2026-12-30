import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
  installHistoryTracking,
  type HistoryEntry,
} from "../../packages/hesperia/src/routing/history.ts";
import { Router } from "../../packages/hesperia/src/routing/index.ts";
import { installHistoryCloneAdapter } from "./history-platform.ts";

const windows: Window[] = [];

afterEach(() => {
  for (const window of windows.splice(0)) window.close();
});

function browser() {
  const window = new Window({ url: "https://example.test/" });

  windows.push(window);

  installHistoryCloneAdapter(window as unknown as globalThis.Window);

  return window as unknown as globalThis.Window;
}

function physicalHistoryState(window: globalThis.Window): unknown {
  let prototype = Object.getPrototypeOf(window.history) as object | null;

  while (prototype) {
    const getter = Object.getOwnPropertyDescriptor(prototype, "state")?.get;

    if (getter) return Reflect.apply(getter, window.history, []);

    prototype = Object.getPrototypeOf(prototype) as object | null;
  }

  throw new Error("History has no native state getter");
}

function write(
  tracker: ReturnType<typeof installHistoryTracking>,
  url: string,
  state: unknown,
  disposition: "push" | "replace",
): HistoryEntry {
  const entry = tracker.create(url, state, disposition);

  if (!entry) throw new Error("Expected a tracked history entry");

  tracker.apply(entry, disposition);

  return entry;
}

test("repeated installation shares one patch and releases it only after the final lease", () => {
  const window = browser();
  const first = installHistoryTracking(window);
  const patchedPush = window.history.pushState;
  const second = installHistoryTracking(window);

  expect(second).not.toBe(first);

  expect(window.history.pushState).toBe(patchedPush);

  window.history.pushState({ value: "tracked" }, "", "/tracked");

  expect(second.read()?.state).toStrictEqual({ value: "tracked" });

  first.release();

  first.release();

  expect(window.history.pushState).toBe(patchedPush);

  window.history.replaceState({ value: "still-tracked" }, "", "/still-tracked");

  expect(second.read()?.state).toStrictEqual({ value: "still-tracked" });

  second.release();

  expect(window.history.pushState).not.toBe(patchedPush);

  const reinstalled = installHistoryTracking(window);
  const beforeReplace = reinstalled.read()!;

  write(reinstalled, "/reinstalled", { value: "replaced" }, "replace");

  const afterReplace = reinstalled.read()!;

  expect(afterReplace.trackerId).toBe(beforeReplace.trackerId);

  expect(afterReplace.id).toBe(beforeReplace.id);

  expect(afterReplace.position).toBe(beforeReplace.position);

  reinstalled.release();
});

test("native History writes publish tracked entries and stop publishing after unsubscribe", () => {
  const window = browser();
  const tracker = installHistoryTracking(window);
  const received: Array<{ url: string; state: unknown; position: number; mode: string }> = [];
  const remove = tracker.observeNativeWrites((entry, disposition) => {
    received.push({
      url: entry.url,
      state: entry.state,
      position: entry.position,
      mode: disposition,
    });
  });

  window.history.pushState({ author: "push" }, "", "/direct-push");

  window.history.replaceState({ author: "replace" }, "", "/direct-replace");

  expect(received).toStrictEqual([
    {
      url: "https://example.test/direct-push",
      state: { author: "push" },
      position: 1,
      mode: "push",
    },
    {
      url: "https://example.test/direct-replace",
      state: { author: "replace" },
      position: 1,
      mode: "replace",
    },
  ]);

  remove();

  window.history.pushState({ author: "ignored" }, "", "/after-unsubscribe");

  expect(received).toHaveLength(2);

  tracker.release();
});

test("replace keeps the physical entry identity and position", () => {
  const window = browser();
  const tracker = installHistoryTracking(window);

  write(tracker, "/first", { step: 1 }, "push");

  const before = tracker.read()!;

  write(tracker, "/replacement", { step: 2 }, "replace");

  const after = tracker.read()!;

  expect(after.id).toBe(before.id);

  expect(after.position).toBe(before.position);

  expect(after.url).toBe("https://example.test/replacement");

  expect(after.state).toStrictEqual({ step: 2 });

  tracker.release();
});

test("a native URL failure leaves the physical entry and tracker unchanged", () => {
  const window = browser();
  const tracker = installHistoryTracking(window);

  write(tracker, "/stable", { stable: true }, "replace");

  const before = tracker.read()!;
  const nativeState = window.history.state;

  expect(() =>
    window.history.pushState({ failed: true }, "", "https://other.test/failed"),
  ).toThrow();

  expect(tracker.read()).toStrictEqual(before);

  expect(window.location.href).toBe(before.url);

  expect(window.history.state).toStrictEqual(nativeState);

  tracker.release();
});

test("marker-shaped author state remains author state", () => {
  const window = browser();
  const tracker = installHistoryTracking(window);
  const authorState = {
    __hesperiaHistory: { trackerId: "author-value", id: 7, position: 9 },
    state: "author",
  };

  window.history.pushState(authorState, "", "/author");

  const entry = tracker.read()!;

  expect(entry.state).toStrictEqual(authorState);

  expect(window.history.state).toStrictEqual(authorState);

  tracker.release();
});

test("popstate validates one layer against the receiving window at dispatch", () => {
  const first = browser();
  const second = browser();
  const firstTracker = installHistoryTracking(first);
  const secondTracker = installHistoryTracking(second);

  first.history.replaceState({ author: "first" }, "", "/one");

  second.history.replaceState({ author: "second" }, "", "/two");

  const physical = physicalHistoryState(first) as {
    __hesperiaHistory: Record<string, unknown>;
    state: unknown;
  };
  const metadata = physical.__hesperiaHistory;
  const Constructor = (first as unknown as { PopStateEvent: typeof PopStateEvent }).PopStateEvent;

  // Use one prototype for both targets. The creating realm must not supply the URL.
  const deliver = (target: globalThis.Window, state: unknown) => {
    const event = new Constructor("popstate", { state });

    target.dispatchEvent(event);

    return event;
  };

  const accepted = deliver(first, physical);
  const wrongUrl = deliver(second, physical);
  const other = physicalHistoryState(second) as { state: unknown };

  expect(deliver(second, other).state).toBe(other.state);

  expect(accepted.state).toBe(physical.state);

  expect(wrongUrl.state).toBe(physical);

  const rejected = [
    { ...physical, __hesperiaHistory: { ...metadata, position: -1 } },
    { ...physical, __hesperiaHistory: { ...metadata, origin: "https://foreign.test" } },
    { ...physical, __hesperiaHistory: { ...metadata, url: "https://foreign.test/one" } },
    { ...physical, extra: true },
  ];

  for (const invalid of rejected) {
    expect(deliver(first, invalid).state).toBe(invalid);

    expect(firstTracker.read(first.location.href, invalid)).toBeUndefined();
  }

  expect(secondTracker.read(second.location.href, physical)).toBeUndefined();

  second.history.replaceState({ author: "moved" }, "", "/one");

  expect(wrongUrl.state).toBe(physical);

  expect(second.history.state).toStrictEqual({ author: "moved" });

  firstTracker.release();

  secondTracker.release();

  for (const invalid of rejected) {
    first.history.replaceState(invalid, "", "/one");

    expect(first.history.state).toStrictEqual(invalid);
  }

  first.history.replaceState(physical, "", "/elsewhere");

  expect(first.history.state).toStrictEqual(physical);

  expect(accepted.state).toBe(physical.state);
});

test("popstate revisits the original input on first, second and first window redispatch", () => {
  const first = browser();
  const second = browser();
  const left = installHistoryTracking(first);
  const right = installHistoryTracking(second);

  first.history.replaceState({ tab: "inner" }, "", "/entry");

  const author = physicalHistoryState(first);

  first.history.replaceState(author, "", "/entry");

  second.history.replaceState({ tab: "other" }, "", "/other");

  const physical = physicalHistoryState(first) as { state: unknown };
  const Constructor = (first as unknown as { PopStateEvent: typeof PopStateEvent }).PopStateEvent;
  const event = new Constructor("popstate", { state: physical });
  const observed: unknown[] = [];
  const observe = (incoming: Event) => {
    expect(incoming).toBe(event);

    observed.push(event.state);
  };

  // Construction and an early read do not admit a dispatch on any window.
  expect(event.state).toBe(physical);

  expect(physical.state).toStrictEqual(author);

  first.addEventListener("popstate", observe);

  second.addEventListener("popstate", observe);

  first.dispatchEvent(event);

  expect(observed[0]).toBe(physical.state);

  expect(event.state).toBe(observed[0]);

  second.dispatchEvent(event);

  expect(observed[1]).toBe(physical);

  expect(event.state).toBe(physical);

  first.dispatchEvent(event);

  expect(observed).toHaveLength(3);

  expect(observed[2]).toBe(physical.state);

  expect(event.state).toBe(observed[2]);

  left.release();

  right.release();

  first.history.replaceState(null, "", "/moved");

  expect(event.state).toBe(physical.state);

  first.dispatchEvent(event);

  expect(observed[3]).toBe(physical);

  expect(event.state).toBe(physical);
});

test("immediate stop belongs to live popstate leases and leaves native event methods alone", () => {
  const first = browser();
  const second = browser();
  const realm = first as unknown as typeof globalThis;
  const prototype = realm.PopStateEvent.prototype;
  const name = "stopImmediatePropagation";
  const prior = Object.getOwnPropertyDescriptor(prototype, name);
  const saved = prototype.stopImmediatePropagation;
  const base = realm.Event.prototype.stopImmediatePropagation;
  const dispatch = realm.EventTarget.prototype.dispatchEvent;

  // A pair of Windows can use a common event prototype.
  Object.defineProperty(second, "PopStateEvent", {
    configurable: true,
    value: realm.PopStateEvent,
  });

  const left = installHistoryTracking(first);
  const active = prototype.stopImmediatePropagation;
  const other = installHistoryTracking(first);
  const right = installHistoryTracking(second);

  expect(active).not.toBe(saved);

  expect(prototype.stopImmediatePropagation).toBe(active);

  expect(realm.Event.prototype.stopImmediatePropagation).toBe(base);

  expect(realm.EventTarget.prototype.dispatchEvent).toBe(dispatch);

  left.release();

  left.release();

  expect(prototype.stopImmediatePropagation).toBe(active);

  other.release();

  expect(prototype.stopImmediatePropagation).toBe(active);

  right.release();

  expect(Object.getOwnPropertyDescriptor(prototype, name)).toStrictEqual(prior);

  expect(prototype.stopImmediatePropagation).toBe(saved);

  const next = installHistoryTracking(first);

  expect(prototype.stopImmediatePropagation).not.toBe(saved);

  next.release();

  expect(Object.getOwnPropertyDescriptor(prototype, name)).toStrictEqual(prior);
});

test("an earlier immediate stop leaves the next synthetic event independent", () => {
  const first = browser();
  const second = browser();
  const Constructor = (first as unknown as { PopStateEvent: typeof PopStateEvent }).PopStateEvent;
  let suppress = true;
  let later = 0;

  first.addEventListener(
    "popstate",
    (event) => {
      if (suppress) event.stopImmediatePropagation();
    },
    true,
  );

  const left = installHistoryTracking(first);
  const right = installHistoryTracking(second);

  first.history.replaceState({ tab: "author" }, "", "/entry");

  second.history.replaceState({ tab: "peer" }, "", "/other");

  const original = physicalHistoryState(first) as { state: unknown };
  const event = new Constructor("popstate", { state: original });
  let received: PopStateEvent | undefined;

  first.addEventListener("popstate", (incoming) => {
    received = incoming;
    later++;
  });

  first.dispatchEvent(event);

  expect(later).toBe(0);

  expect(event.state).toBe(original);

  expect(received).toBeUndefined();

  suppress = false;

  // happy-dom carries an immediate stop into the next dispatch of that object.
  // The browser pair checks reuse of the stopped event across both receivers.
  const fresh = new Constructor("popstate", { state: original });

  expect(fresh).not.toBe(event);

  expect(fresh.state).toBe(original);

  first.dispatchEvent(fresh);

  expect(later).toBe(1);

  expect(received).toBe(fresh);

  expect(fresh.state).toBe(original.state);

  second.dispatchEvent(fresh);

  expect(fresh.state).toBe(original);

  first.dispatchEvent(fresh);

  expect(later).toBe(2);

  expect(fresh.state).toBe(original.state);

  expect(event.state).toBe(original);

  left.release();

  right.release();
});

test("a tracked push cannot lend an outgoing object to synthetic delivery", () => {
  const first = browser();
  const second = browser();
  const left = installHistoryTracking(first);
  const right = installHistoryTracking(second);
  const Constructor = (first as unknown as { PopStateEvent: typeof PopStateEvent }).PopStateEvent;

  first.history.replaceState({ tab: "inner" }, "", "/early");

  const inner = physicalHistoryState(first);

  first.history.replaceState(inner, "", "/early");

  const physical = physicalHistoryState(first) as { state: unknown };
  const event = new Constructor("popstate", { state: physical });

  first.history.pushState({ tab: "middle" }, "", "/middle");

  first.history.pushState({ tab: "new" }, "", "/new");

  second.history.replaceState({ tab: "peer" }, "", "/new");

  first.dispatchEvent(event);

  expect(event.state).toBe(physical);

  first.history.replaceState(null, "", "/early");

  first.dispatchEvent(event);

  expect(event.state).toBe(physical.state);

  expect(event.state).toStrictEqual(inner);

  second.dispatchEvent(event);

  expect(event.state).toBe(physical);

  expect(second.history.state).toStrictEqual({ tab: "peer" });

  left.release();

  right.release();

  expect(event.state).toBe(physical);
});

test("synthetic popstate cannot borrow the prior URL of a tracked replacement", () => {
  const window = browser();
  const tracker = installHistoryTracking(window);
  const Constructor = (window as unknown as { PopStateEvent: typeof PopStateEvent }).PopStateEvent;

  window.history.pushState({ tab: "original" }, "", "/entry");

  const original = physicalHistoryState(window);
  const event = new Constructor("popstate", { state: original });

  window.dispatchEvent(event);

  expect(event.state).toStrictEqual({ tab: "original" });

  window.history.replaceState({ tab: "new" }, "", "/entry?normalized=1");

  expect(window.history.state).toStrictEqual({ tab: "new" });

  expect(tracker.read(window.location.href, original)).toBeUndefined();

  window.dispatchEvent(event);

  expect([false, undefined]).toContain(event.isTrusted);

  expect(event.state).toBe(original);

  tracker.release();

  window.history.replaceState(original, "", "/entry?normalized=1");

  expect(window.history.state).toStrictEqual(original);

  window.history.replaceState(null, "", "/entry");

  expect(event.state).toBe(original);
});

test("popstate retains explicit undefined and an unread refusal through tracker release", () => {
  const window = browser();
  const tracker = installHistoryTracking(window);
  const Constructor = (window as unknown as { PopStateEvent: typeof PopStateEvent }).PopStateEvent;

  window.history.replaceState(undefined, "", "/undefined");

  const physical = physicalHistoryState(window);
  const accepted = new Constructor("popstate", { state: physical });

  window.dispatchEvent(accepted);

  window.history.replaceState(null, "", "/other");

  const refused = new Constructor("popstate", { state: physical });

  window.dispatchEvent(refused);

  tracker.release();

  expect(accepted.state).toBeUndefined();

  window.history.replaceState(null, "", "/undefined");

  expect(refused.state).toBe(physical);

  expect(window.history.state).toBeNull();
});

test("public History and synthetic popstate state stay projected after release", () => {
  const window = browser();
  const tracker = installHistoryTracking(window);
  const authored = { classic: "author" };

  window.history.replaceState(authored, "", "/state");

  const first = tracker.updateNavigationState({ api: "entry" })!;
  const physical = physicalHistoryState(window) as {
    readonly __hesperiaHistory: { readonly navigationState: unknown };
  };
  const firstGetter = Object.getOwnPropertyDescriptor(window.history, "state")?.get;

  expect(window.history.state).toStrictEqual(authored);

  expect(first.state).toStrictEqual(authored);

  expect(first.navigationState).toStrictEqual({ api: "entry" });

  expect(physical.__hesperiaHistory.navigationState).toStrictEqual({ api: "entry" });

  let observed: unknown;

  window.addEventListener("popstate", (event) => {
    observed = (event as PopStateEvent).state;
  });

  const PopStateEventConstructor = (window as unknown as { PopStateEvent: typeof PopStateEvent })
    .PopStateEvent;
  const synthetic = new PopStateEventConstructor("popstate", { state: physical });

  window.dispatchEvent(synthetic);

  expect(synthetic.state).toStrictEqual(authored);

  expect(observed).toStrictEqual(authored);

  const patchedPush = window.history.pushState;
  let writesAfterRelease = 0;

  tracker.observeNativeWrites(() => writesAfterRelease++);

  tracker.release();

  expect(window.history.pushState).not.toBe(patchedPush);

  expect(window.history.state).toStrictEqual(authored);

  expect(Object.getOwnPropertyDescriptor(window.history, "state")?.get).toBe(firstGetter);

  const reinstalled = installHistoryTracking(window);

  expect(Object.getOwnPropertyDescriptor(window.history, "state")?.get).toBe(firstGetter);

  expect(reinstalled.read()?.navigationState).toStrictEqual({ api: "entry" });

  reinstalled.release();

  window.dispatchEvent(new PopStateEventConstructor("popstate", { state: physical }));

  expect(observed).toStrictEqual(authored);

  const afterRelease = { classic: "after-release" };

  window.history.pushState(afterRelease, "", "/after-release");

  expect(window.history.state).toStrictEqual(afterRelease);

  expect(writesAfterRelease).toBe(0);
});

test("borrowed native wrappers retain native invalid-receiver errors and do not track", () => {
  const window = browser();
  const tracker = installHistoryTracking(window);

  write(tracker, "/stable", { stable: true }, "replace");

  const before = tracker.read()!;
  const borrowedPush = window.history.pushState;
  const borrowedReplace = window.history.replaceState;

  expect(() => borrowedPush.call({} as History, { value: 1 }, "", "/push")).toThrow();

  expect(() => borrowedReplace.call({} as History, { value: 2 }, "", "/replace")).toThrow();

  expect(tracker.read()).toStrictEqual(before);

  tracker.release();
});

test("startup stamps the initial entry and keeps another window's metadata as author data", () => {
  const firstWindow = browser();
  const first = installHistoryTracking(firstWindow);
  const author = physicalHistoryState(firstWindow);
  const secondWindow = browser();

  secondWindow.history.replaceState(author, "", "/initial");

  const second = installHistoryTracking(secondWindow);

  expect(second.read()?.state).toStrictEqual(author);

  expect(secondWindow.history.state).toStrictEqual(author);

  expect(second.read()?.position).toBe(0);

  secondWindow.history.pushState({ next: true }, "", "/next");

  expect(second.read()?.position).toBe(1);

  expect(second.read()?.state).toStrictEqual({ next: true });

  first.release();

  second.release();
});

test("router disposal releases its patch even when outgoing cleanup throws", async () => {
  const window = browser();
  const originalPush = window.history.pushState;
  const fault = new Error("outgoing cleanup failed");
  const router = new Router({
    window,
    resolve: () => ({
      params: {},
      prepare: () => ({
        owners: [],

        install() {},

        dispose() {
          throw fault;
        },
      }),
    }),
  });

  await router.navigate("/active", { history: "replace" });

  expect(window.history.pushState).not.toBe(originalPush);

  expect(() => router.dispose()).toThrow(fault);

  expect(window.history.pushState).toBe(originalPush);

  expect(() => router.dispose()).not.toThrow();
});
