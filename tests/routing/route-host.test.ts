import { afterEach, expect, test } from "bun:test";
import { createGraph, createQuery, defineContract } from "aeolia";
import { Window } from "happy-dom";
import { createContractApi } from "../../packages/hesperia/src/data/contract.ts";
import { createClient } from "../../packages/hesperia/src/client.ts";
import {
  createRouteHost,
  type RouteHostModule,
  type RouteHostStyles,
} from "../../packages/hesperia/src/routing/route-host.ts";
import { createQueryParams } from "../../packages/hesperia/src/routing/query.ts";
import {
  associateRouteLoadValues,
  type MatchedRouteLoadValueV1,
} from "../../packages/hesperia/src/runtime/route-data.ts";
import {
  child,
  createRuntimeRoot,
  element,
  text,
  type Rendered,
  type RuntimeRoot,
} from "../../packages/hesperia/src/runtime/dom.ts";
import {
  defineComponent,
  type Component,
  type ComponentProps,
} from "../../packages/hesperia/src/runtime/components.ts";
import { createBinding } from "../../packages/hesperia/src/runtime/binding.ts";
import { readRetainedRouteData } from "../../packages/hesperia/src/routing/navigation.ts";
import type { PreparedRoute, RouteInputs } from "../../packages/hesperia/src/routing/navigation.ts";
import type { PreparedStyleGroupLease } from "../../packages/hesperia/src/runtime/style.ts";
import { createCssLifecycleFixture, entryIds, styleIds } from "../runtime/css-lifecycle.fixture.ts";

function requireRouteDataObject(value: unknown): object {
  if (typeof value !== "object" || value === null)
    throw new TypeError("The plain routeData input must be an object");

  return value;
}

function isRouteDataReader(value: unknown): value is () => unknown {
  return typeof value === "function";
}

const windows: Window[] = [];

function readRouteDataReader(routeData: object, routeId: string): () => unknown {
  const reader: unknown = Reflect.get(routeData, routeId);

  if (!isRouteDataReader(reader)) throw new Error("The routeData map is missing its route reader");

  return reader;
}

function readRouteDataValue(routeData: unknown, routeId: string): unknown {
  return readRouteDataReader(requireRouteDataObject(routeData), routeId)();
}

afterEach(() => {
  for (const window of windows.splice(0)) window.close();
});

function browser(): { window: globalThis.Window; runtime: RuntimeRoot; events: string[] } {
  const window = new Window({ url: "https://example.test/" });

  windows.push(window);

  const target = window.document.body as unknown as Element;
  const runtime = createRuntimeRoot(target, { development: false });

  runtime.owner.commit();

  return { window: window as unknown as globalThis.Window, runtime, events: [] };
}

function deferred<T>() {
  let resolve!: (value: T) => void;

  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });

  return { promise, resolve };
}

type LayoutProps = { children: Rendered };

type PageProps = { label: string; query: () => string | null };

function definitions(events: string[]) {
  const Frame = defineComponent<LayoutProps>(
    (owner, props) => {
      const client = createClient(owner);
      const count = client.state(0);

      events.push("body:frame");

      client.effect(() => {
        props.children();

        events.push("effect:frame");
      });

      client.cleanup(() => {
        events.push("cleanup:frame");
      });

      return element(owner, "section", { id: "frame" }, [
        element(
          owner,
          "button",
          { id: "count", "on:click": () => count.update((value) => value + 1) },
          [text(owner, count)],
        ),
        child(owner, props.children),
      ]);
    },
    { props: { children: { kind: "value", optional: false } } },
  );
  const Nested = defineComponent<LayoutProps>(
    (owner, props) => {
      events.push("body:nested");

      clientEffect(owner, props, events, "nested");

      return element(owner, "article", { id: "nested" }, [child(owner, props.children)]);
    },
    { props: { children: { kind: "value", optional: false } } },
  );
  const Page = defineComponent<PageProps>(
    (owner, props) => {
      events.push(`body:${props.label()}`);

      const node = element(owner, "main", { id: "page" }, [
        text(owner, () => props.label()),
        text(owner, () => `:${props.query() ?? "none"}`),
      ]);

      createClient(owner).effect(() => {
        events.push(`effect:${props.label()}:${node.isConnected}`);
      });

      createClient(owner).cleanup(() => {
        events.push(`cleanup:${props.label()}:${node.isConnected}`);
      });

      return node;
    },
    {
      props: {
        label: { kind: "value", optional: false },
        query: { kind: "callback", optional: false },
      },
    },
  );

  return { Frame, Nested, Page };
}

function moduleOf<P>(
  definition: Component<P>,
  node: object,
  props?: RouteHostModule["props"],
): RouteHostModule {
  return { definition: definition as Component<unknown>, node, props };
}

function routeInputs(
  label: string,
  search: string,
): {
  inputs: RouteInputs;
  query: ReturnType<typeof createQueryParams>;
  controller: AbortController;
} {
  const controller = new AbortController();
  const query = createQueryParams(search, controller.signal);

  return {
    query,
    controller,
    inputs: { params: { label }, queryParams: query.read, signal: controller.signal },
  };
}

type AbortListenerRegistration = readonly [
  string,
  EventListenerOrEventListenerObject | null,
  boolean | AddEventListenerOptions | undefined,
];

function overrideMethod<T extends object, K extends keyof T>(
  target: T,
  key: K,
  replacement: T[K],
): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  let restored = false;

  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: descriptor?.enumerable ?? false,
    writable: true,
    value: replacement,
  });

  return () => {
    if (restored) return;

    if (descriptor) Object.defineProperty(target, key, descriptor);
    else if (!Reflect.deleteProperty(target, key))
      throw new TypeError(`Could not restore ${String(key)}`);

    restored = true;
  };
}

function captureAbortListener(signal: AbortSignal): {
  readonly nativeRemove: AbortSignal["removeEventListener"];
  readonly registration: AbortListenerRegistration | undefined;
  restore(): void;
} {
  const nativeAdd = signal.addEventListener;
  const nativeRemove = signal.removeEventListener;
  let registration: AbortListenerRegistration | undefined;
  const restore = overrideMethod(signal, "addEventListener", function (
    this: AbortSignal,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    if (type === "abort") registration = [type, listener, options];

    Reflect.apply(nativeAdd, this, [type, listener, options]);
  } as AbortSignal["addEventListener"]);

  return {
    nativeRemove,
    get registration() {
      return registration;
    },
    restore,
  };
}

function routeStyles(lease: PreparedStyleGroupLease, runtime: RuntimeRoot): RouteHostStyles {
  return {
    activate() {
      lease.activate(runtime.owner);
    },
    release() {
      lease.release();
    },
  };
}

async function createStyledRouteCandidates(): Promise<{
  readonly fixture: ReturnType<typeof createCssLifecycleFixture>;
  readonly runtime: RuntimeRoot;
  readonly host: ReturnType<typeof createRouteHost>;
  readonly redController: AbortController;
  readonly blueController: AbortController;
  readonly redRegistration: ReturnType<typeof captureAbortListener>;
  readonly blueRegistration: ReturnType<typeof captureAbortListener>;
  readonly redLease: PreparedStyleGroupLease;
  readonly blueLease: PreparedStyleGroupLease;
  readonly redPrepared: PreparedRoute;
  readonly bluePrepared: PreparedRoute;
  readonly redLink: HTMLLinkElement;
  readonly blueLink: HTMLLinkElement;
  readonly nativeRemoveChild: Node["removeChild"];
}> {
  const fixture = createCssLifecycleFixture();

  windows.push(fixture.window);

  const nativeRemoveChild = fixture.head.removeChild;
  let redLease: PreparedStyleGroupLease | undefined;
  let blueLease: PreparedStyleGroupLease | undefined;
  let runtime: RuntimeRoot | undefined;
  let host: ReturnType<typeof createRouteHost> | undefined;
  let redController: AbortController | undefined;
  let blueController: AbortController | undefined;
  let redRegistration: ReturnType<typeof captureAbortListener> | undefined;
  let blueRegistration: ReturnType<typeof captureAbortListener> | undefined;
  let redPrepared: PreparedRoute | undefined;
  let bluePrepared: PreparedRoute | undefined;
  let redLink: HTMLLinkElement | undefined;
  let blueLink: HTMLLinkElement | undefined;

  try {
    const redReady = fixture.runtime.preloadEntry(entryIds.red, fixture.head);

    redLink = fixture.link(styleIds.red, "r1");
    fixture.completeLoad(redLink);
    redLease = await redReady;

    const blueReady = fixture.runtime.preloadEntry(entryIds.blue, fixture.head);

    blueLink = fixture.link(styleIds.blue, "r1");
    fixture.completeLoad(blueLink);
    blueLease = await blueReady;

    runtime = createRuntimeRoot(fixture.document.body, { development: false });

    runtime.owner.commit();

    host = createRouteHost(runtime, fixture.document.body);
    redController = new AbortController();
    blueController = new AbortController();
    const redQuery = createQueryParams("", redController.signal);
    const blueQuery = createQueryParams("", blueController.signal);

    redRegistration = captureAbortListener(redController.signal);
    blueRegistration = captureAbortListener(blueController.signal);
    const Page = defineComponent(() => null);

    redPrepared = host.prepare({
      layouts: [],
      page: moduleOf(Page as Component<unknown>, { candidate: "red" }),
      inputs: {
        params: { label: "red" },
        queryParams: redQuery.read,
        signal: redController.signal,
      },
      styles: routeStyles(redLease, runtime),
    });

    bluePrepared = host.prepare({
      layouts: [],
      page: moduleOf(Page as Component<unknown>, { candidate: "blue" }),
      inputs: {
        params: { label: "blue" },
        queryParams: blueQuery.read,
        signal: blueController.signal,
      },
      styles: routeStyles(blueLease, runtime),
    });

    if (
      !redLease ||
      !blueLease ||
      !runtime ||
      !host ||
      !redController ||
      !blueController ||
      !redRegistration ||
      !blueRegistration ||
      !redPrepared ||
      !bluePrepared ||
      !redLink ||
      !blueLink
    )
      throw new Error("Route candidate setup did not retain every prepared resource");

    redRegistration.restore();
    blueRegistration.restore();

    return {
      fixture,
      runtime,
      host,
      redController,
      blueController,
      redRegistration,
      blueRegistration,
      redLease,
      blueLease,
      redPrepared,
      bluePrepared,
      redLink,
      blueLink,
      nativeRemoveChild,
    };
  } catch (setupFailure) {
    const cleanupFailures: unknown[] = [];

    try {
      redRegistration?.restore();
    } catch (error) {
      cleanupFailures.push(error);
    }

    try {
      blueRegistration?.restore();
    } catch (error) {
      cleanupFailures.push(error);
    }

    if (host) {
      try {
        await host.dispose();
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    for (const lease of [redLease, blueLease]) {
      if (!lease) continue;

      try {
        lease.release();
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    for (const [signal, registration] of [
      [redController?.signal, redRegistration],
      [blueController?.signal, blueRegistration],
    ] as const) {
      const args = registration?.registration;

      if (!signal || !registration || !args) continue;

      try {
        Reflect.apply(registration.nativeRemove, signal, [...args]);
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    for (const link of fixture.links()) {
      if (!link.parentNode) continue;

      try {
        Reflect.apply(nativeRemoveChild, link.parentNode, [link]);
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    if (runtime) {
      try {
        runtime.owner.disposeSync();
      } catch (error) {
        cleanupFailures.push(error);
      }
    }

    if (cleanupFailures.length)
      throw new AggregateError(
        [setupFailure, ...cleanupFailures],
        "Route candidate setup and cleanup failed",
      );

    throw setupFailure;
  }
}

function restoreOverrides(restorers: readonly (() => void)[]): unknown[] {
  const failures: unknown[] = [];

  for (const restore of [...restorers].reverse()) {
    try {
      restore();
    } catch (error) {
      failures.push(error);
    }
  }

  return failures;
}

function observeCandidateCleanup(
  candidates: Awaited<ReturnType<typeof createStyledRouteCandidates>>,
  restorers: Array<() => void>,
  faults: { readonly abort?: unknown; readonly style?: unknown } = {},
): {
  readonly events: string[];
  readonly calls: { redAbort: number; redStyle: number; blueAbort: number; blueStyle: number };
} {
  const events: string[] = [];
  const calls = { redAbort: 0, redStyle: 0, blueAbort: 0, blueStyle: 0 };
  const redSignal = candidates.redController.signal;
  const blueSignal = candidates.blueController.signal;
  const redTarget = candidates.redRegistration.registration;
  const blueTarget = candidates.blueRegistration.registration;

  if (!redTarget || redTarget[0] !== "abort" || typeof redTarget[1] !== "function")
    throw new Error("The red route candidate did not register its abort listener");

  if (!blueTarget || blueTarget[0] !== "abort" || typeof blueTarget[1] !== "function")
    throw new Error("The blue route candidate did not register its abort listener");

  try {
    restorers.push(
      overrideMethod(redSignal, "removeEventListener", function (
        this: AbortSignal,
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: boolean | EventListenerOptions,
      ): void {
        if (this !== redSignal || type !== redTarget[0] || listener !== redTarget[1]) {
          Reflect.apply(candidates.redRegistration.nativeRemove, this, [type, listener, options]);

          return;
        }

        calls.redAbort++;
        events.push("red:abort");

        if (faults.abort !== undefined && calls.redAbort === 1) throw faults.abort;

        Reflect.apply(candidates.redRegistration.nativeRemove, this, [type, listener, options]);
      } as AbortSignal["removeEventListener"]),
    );

    restorers.push(
      overrideMethod(blueSignal, "removeEventListener", function (
        this: AbortSignal,
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        options?: boolean | EventListenerOptions,
      ): void {
        if (this !== blueSignal || type !== blueTarget[0] || listener !== blueTarget[1]) {
          Reflect.apply(candidates.blueRegistration.nativeRemove, this, [type, listener, options]);

          return;
        }

        calls.blueAbort++;
        events.push("blue:abort");

        Reflect.apply(candidates.blueRegistration.nativeRemove, this, [type, listener, options]);
      } as AbortSignal["removeEventListener"]),
    );

    restorers.push(
      overrideMethod(candidates.fixture.head, "removeChild", function <T extends Node>(
        this: Node,
        child: T,
      ): T {
        const removedChild: Node = child;

        if (this === candidates.fixture.head && removedChild === candidates.redLink) {
          calls.redStyle++;
          events.push("red:style");

          if (faults.style !== undefined && calls.redStyle === 1) throw faults.style;
        } else if (this === candidates.fixture.head && removedChild === candidates.blueLink) {
          calls.blueStyle++;
          events.push("blue:style");
        }

        return Reflect.apply(candidates.nativeRemoveChild, this, [child]) as T;
      } as Node["removeChild"]),
    );
  } catch (setupFailure) {
    const restorationFailures = restoreOverrides(restorers);

    if (restorationFailures.length)
      throw new AggregateError(
        [setupFailure, ...restorationFailures],
        "Cleanup observation setup and restoration failed",
      );

    throw setupFailure;
  }

  return {
    events,
    calls,
  };
}

function aggregateCauses(error: unknown, originalCauses: readonly unknown[]): unknown[] {
  if (originalCauses.some((cause) => Object.is(error, cause))) return [error];

  return error instanceof AggregateError && error.errors.length > 0
    ? error.errors.flatMap((cause: unknown) => aggregateCauses(cause, originalCauses))
    : [error];
}

function expectPreparedRouteDestroyed(prepared: PreparedRoute): void {
  expect(prepared.owners.length).toBeGreaterThan(0);

  expect(prepared.owners.every((owner) => owner.state === "destroyed")).toBe(true);
}

async function cleanStyledRouteCandidates(
  candidates: Awaited<ReturnType<typeof createStyledRouteCandidates>>,
  restoreObservation: () => void,
  disposalObserved: boolean,
): Promise<unknown[]> {
  const failures: unknown[] = [];

  try {
    restoreObservation();
  } catch (error) {
    failures.push(error);
  }

  if (!disposalObserved) {
    try {
      await candidates.host.dispose();
    } catch (error) {
      failures.push(error);
    }
  }

  const registrations = [
    [candidates.redController.signal, candidates.redRegistration],
    [candidates.blueController.signal, candidates.blueRegistration],
  ] as const;

  for (const [signal, registration] of registrations) {
    const args = registration.registration;

    if (!args) continue;

    try {
      Reflect.apply(registration.nativeRemove, signal, [...args]);
    } catch (error) {
      failures.push(error);
    }
  }

  for (const lease of [candidates.redLease, candidates.blueLease]) {
    try {
      lease.release();
    } catch (error) {
      failures.push(error);
    }
  }

  for (const link of [candidates.redLink, candidates.blueLink]) {
    if (!link.parentNode) continue;

    try {
      Reflect.apply(candidates.nativeRemoveChild, link.parentNode, [link]);
    } catch (error) {
      failures.push(error);
    }
  }

  try {
    candidates.runtime.owner.disposeSync();
  } catch (error) {
    failures.push(error);
  }

  return failures;
}

async function finishStyledRouteTest(
  candidates: Awaited<ReturnType<typeof createStyledRouteCandidates>>,
  restoreObservation: () => void,
  disposalObserved: boolean,
  testFailure: { readonly error: unknown } | undefined,
): Promise<void> {
  const cleanupFailures = await cleanStyledRouteCandidates(
    candidates,
    restoreObservation,
    disposalObserved,
  );

  if (testFailure) {
    if (cleanupFailures.length)
      throw new AggregateError(
        [testFailure.error, ...cleanupFailures],
        "Route candidate assertion and cleanup failed",
      );

    throw testFailure.error;
  }

  if (cleanupFailures.length)
    throw new AggregateError(cleanupFailures, "Route candidate test cleanup failed");
}

function clientEffect(
  owner: import("../../packages/hesperia/src/runtime/owner.ts").Owner,
  props: ComponentProps<LayoutProps>,
  events: string[],
  label: string,
): void {
  createClient(owner).effect(() => {
    props.children();

    events.push(`effect:${label}`);
  });

  createClient(owner).cleanup(() => events.push(`cleanup:${label}`));
}

test("route disposal continues through real abort and stylesheet release failures", async () => {
  const candidates = await createStyledRouteCandidates();
  const abortInnerFailure = new Error("abort listener removal inner failure");
  const abortFailure = new AggregateError([abortInnerFailure], "abort listener removal failed");
  const styleFailure = new Error("stylesheet removal failed");
  const restorers: Array<() => void> = [];
  const restoreObservation = (): void => {
    const failures = restoreOverrides(restorers);

    if (failures.length)
      throw new AggregateError(failures, "Cleanup observation restoration failed");
  };
  let disposalObserved = false;
  let testFailure: { readonly error: unknown } | undefined;

  try {
    const observation = observeCandidateCleanup(candidates, restorers, {
      abort: abortFailure,
      style: styleFailure,
    });

    const disposal = candidates.host.dispose(new Error("leave route"));
    const repeatedDisposal = candidates.host.dispose(new Error("repeat leave"));

    expect(repeatedDisposal).toBe(disposal);

    const failure = await disposal.then(
      () => undefined,
      (error: unknown) => error,
    );

    disposalObserved = true;

    expect(failure).toBeInstanceOf(AggregateError);

    const causes = aggregateCauses(failure, [abortFailure, styleFailure]);

    expect(causes).toHaveLength(2);

    expect(causes[0]).toBe(abortFailure);

    expect(causes[1]).toBe(styleFailure);

    expect(observation.events).toStrictEqual([
      "red:abort",
      "red:style",
      "blue:abort",
      "blue:style",
    ]);

    expect(observation.calls).toStrictEqual({
      redAbort: 1,
      redStyle: 1,
      blueAbort: 1,
      blueStyle: 1,
    });

    expect(candidates.redLink.parentNode).toBe(candidates.fixture.head);

    expect(candidates.blueLink.parentNode).toBeNull();

    expect(candidates.fixture.links()).toStrictEqual([candidates.redLink]);

    expectPreparedRouteDestroyed(candidates.redPrepared);

    expectPreparedRouteDestroyed(candidates.bluePrepared);
  } catch (error) {
    testFailure = { error };
  } finally {
    await finishStyledRouteTest(candidates, restoreObservation, disposalObserved, testFailure);
  }
});

test("route disposal removes real prepared stylesheets when platform releases succeed", async () => {
  const candidates = await createStyledRouteCandidates();
  const restorers: Array<() => void> = [];
  const restoreObservation = (): void => {
    const failures = restoreOverrides(restorers);

    if (failures.length)
      throw new AggregateError(failures, "Cleanup observation restoration failed");
  };
  let disposalObserved = false;
  let testFailure: { readonly error: unknown } | undefined;

  try {
    const observation = observeCandidateCleanup(candidates, restorers);
    const disposal = candidates.host.dispose();

    try {
      await disposal;
    } finally {
      disposalObserved = true;
    }

    expect(observation.events).toStrictEqual([
      "red:abort",
      "red:style",
      "blue:abort",
      "blue:style",
    ]);

    expect(observation.calls).toStrictEqual({
      redAbort: 1,
      redStyle: 1,
      blueAbort: 1,
      blueStyle: 1,
    });

    expect(candidates.fixture.links()).toHaveLength(0);

    expect(candidates.redLink.parentNode).toBeNull();

    expect(candidates.blueLink.parentNode).toBeNull();

    expectPreparedRouteDestroyed(candidates.redPrepared);

    expectPreparedRouteDestroyed(candidates.bluePrepared);
  } catch (error) {
    testFailure = { error };
  } finally {
    await finishStyledRouteTest(candidates, restoreObservation, disposalObserved, testFailure);
  }
});

test("stages a fresh page, retains common layout owners, and publishes a live query accessor", async () => {
  const { window, runtime, events } = browser();
  const { Frame, Nested, Page } = definitions(events);
  const frameNode = {};
  const nestedNode = {};
  const pageNode = {};
  const host = createRouteHost(runtime, window.document.body);
  const first = routeInputs("/nested/one", "?tab=one");
  const firstPrepared = host.prepare({
    layouts: [
      moduleOf(Frame as Component<unknown>, frameNode),
      moduleOf(Nested as Component<unknown>, nestedNode),
    ],
    page: moduleOf(Page as Component<unknown>, pageNode, (inputs) => ({
      label: inputs.params.label,
      query: () => inputs.queryParams().get("tab"),
    })),
    inputs: first.inputs,
  });

  firstPrepared.install();

  await runtime.context.scheduler.settled();

  const frame = window.document.querySelector("#frame");
  const nested = window.document.querySelector("#nested");
  const page = window.document.querySelector("#page");

  expect(window.document.body.textContent).toContain("/nested/one:one");

  window.document.querySelector<HTMLButtonElement>("#count")!.click();

  expect(window.document.querySelector("#count")!.textContent).toBe("1");

  const second = routeInputs("/nested/two", "?tab=two");
  const secondPrepared = host.prepare({
    layouts: [
      moduleOf(Frame as Component<unknown>, frameNode),
      moduleOf(Nested as Component<unknown>, nestedNode),
    ],
    page: moduleOf(Page as Component<unknown>, pageNode, (inputs) => ({
      label: inputs.params.label,
      query: () => inputs.queryParams().get("tab"),
    })),
    inputs: second.inputs,
  });

  expect(window.document.querySelector("#page")).toBe(page);

  secondPrepared.install();

  await runtime.context.scheduler.settled();

  expect(window.document.querySelector("#frame")).toBe(frame);

  expect(window.document.querySelector("#nested")).toBe(nested);

  expect(window.document.querySelector("#page")).not.toBe(page);

  expect(window.document.querySelector("#count")!.textContent).toBe("1");

  expect(window.document.body.textContent).toContain("/nested/two:two");

  second.query.update("?tab=latest");

  await runtime.context.scheduler.settled();

  expect(window.document.body.textContent).toContain("/nested/two:latest");

  expect(events.filter((event) => event === "body:frame")).toHaveLength(1);

  expect(events.filter((event) => event === "body:nested")).toHaveLength(1);

  expect(events).toContain("cleanup:/nested/one:true");

  host.dispose();
});

test("publishes refreshed routeData Maps into retained roles without replacing their readers", async () => {
  const { window, runtime } = browser();
  let frameBodies = 0;
  let pageBodies = 0;
  let frameData!: object;
  let pageData!: object;
  const Frame = defineComponent<{ children: Rendered; routeData: Record<string, () => unknown> }>(
    (owner, props) => {
      frameBodies++;
      frameData = requireRouteDataObject(props.routeData);
      const clicks = createClient(owner).state(0);

      return element(owner, "section", { id: "route-data-frame" }, [
        element(
          owner,
          "button",
          {
            id: "route-data-click",
            "on:click": () => clicks.update((value) => value + 1),
          },
          [text(owner, clicks)],
        ),
        child(owner, props.children),
      ]);
    },
    {
      props: {
        children: { kind: "value", optional: false },
        routeData: { kind: "plain", optional: false },
      },
    },
  );
  const Page = defineComponent<{ routeData: Record<string, () => unknown> }>(
    (owner, props) => {
      pageBodies++;
      pageData = requireRouteDataObject(props.routeData);

      return element(owner, "main", { id: "route-data-page" }, [
        text(owner, () => {
          const value = readRouteDataValue(props.routeData, "/");

          if (
            typeof value !== "object" ||
            value === null ||
            !("label" in value) ||
            typeof value.label !== "string"
          )
            throw new Error("The root route data value has no string label");

          return value.label;
        }),
      ]);
    },
    { props: { routeData: { kind: "plain", optional: false } } },
  );
  const host = createRouteHost(runtime, window.document.body);
  const input = routeInputs("/items/1", "?tab=first");
  const rootValue = { label: "first" };
  const parentValue = { parent: rootValue, label: "parent-first" };
  const firstValues: readonly MatchedRouteLoadValueV1[] = [
    { producingRouteId: "/", value: rootValue },
    { producingRouteId: "/items/[id]", value: parentValue },
    { producingRouteId: "/items/[id]/details", value: undefined },
  ];

  associateRouteLoadValues(input.inputs, firstValues);

  const first = host.prepare({
    layouts: [moduleOf(Frame as Component<unknown>, { id: "/" })],
    page: moduleOf(Page as Component<unknown>, { id: "/items/[id]/details" }),
    inputs: input.inputs,
    selectedPageRouteNodeId: "/items/[id]/details",
  });

  first.install();
  await runtime.context.scheduler.settled();

  const retainedBeforePublish = readRetainedRouteData(first);

  expect(retainedBeforePublish).toBeDefined();
  expect([...retainedBeforePublish!.values.keys()]).toStrictEqual([
    "/",
    "/items/[id]",
    "/items/[id]/details",
  ]);
  expect(retainedBeforePublish!.values.has("/items/[id]/details")).toBe(true);
  expect(retainedBeforePublish!.values.get("/items/[id]/details")).toBeUndefined();
  expect(retainedBeforePublish!.isCurrent()).toBe(true);

  const frameNode = window.document.querySelector("#route-data-frame");
  const pageNode = window.document.querySelector("#route-data-page");
  const frameDataObject = frameData;
  const pageDataObject = pageData;
  const frameRootReader = readRouteDataReader(frameData, "/");
  const pageRootReader = readRouteDataReader(pageData, "/");
  const parentReader = readRouteDataReader(pageData, "/items/[id]");
  const detailsReader = readRouteDataReader(pageData, "/items/[id]/details");

  expect(Object.keys(frameData)).toStrictEqual(["/"]);
  expect(Object.keys(pageData)).toStrictEqual(["/", "/items/[id]", "/items/[id]/details"]);
  expect(pageRootReader()).toBe(rootValue);
  expect(window.document.querySelector("#route-data-page")?.textContent).toBe("first");
  expect((parentReader() as { parent: unknown }).parent).toBe(rootValue);
  expect(detailsReader()).toBeUndefined();

  window.document.querySelector<HTMLButtonElement>("#route-data-click")!.click();
  expect(window.document.querySelector("#route-data-click")?.textContent).toBe("1");

  const nextRootValue = { label: "second" };
  const nextParentValue = { parent: nextRootValue, label: "parent-second" };
  const nextValues: readonly MatchedRouteLoadValueV1[] = [
    { producingRouteId: "/", value: nextRootValue },
    { producingRouteId: "/items/[id]", value: nextParentValue },
    { producingRouteId: "/items/[id]/details", value: undefined },
  ];
  const publication = first.prepareRouteData!(nextValues);

  publication.recheck();

  expect(frameRootReader()).toBe(rootValue);
  expect(pageRootReader()).toBe(rootValue);
  expect((parentReader() as { label: string }).label).toBe("parent-first");
  expect(detailsReader()).toBeUndefined();

  publication.publish();
  await runtime.context.scheduler.settled();

  expect(frameData).toBe(frameDataObject);
  expect(pageData).toBe(pageDataObject);
  expect(Reflect.get(pageData, "/")).toBe(pageRootReader);
  expect(Reflect.get(pageData, "/items/[id]")).toBe(parentReader);
  expect(Reflect.get(pageData, "/items/[id]/details")).toBe(detailsReader);
  expect(frameRootReader()).toBe(nextRootValue);
  expect(pageRootReader()).toBe(nextRootValue);
  expect(window.document.querySelector("#route-data-page")?.textContent).toBe("second");
  expect((parentReader() as { parent: unknown }).parent).toBe(nextRootValue);
  expect(detailsReader()).toBeUndefined();
  expect(window.document.querySelector("#route-data-frame")).toBe(frameNode);
  expect(window.document.querySelector("#route-data-page")).toBe(pageNode);
  expect(window.document.querySelector("#route-data-click")?.textContent).toBe("1");
  expect(frameBodies).toBe(1);
  expect(pageBodies).toBe(1);

  window.document.querySelector<HTMLButtonElement>("#route-data-click")!.click();
  expect(window.document.querySelector("#route-data-click")?.textContent).toBe("2");

  expect(retainedBeforePublish!.isCurrent()).toBe(false);
  const retainedAfterPublish = readRetainedRouteData(first);

  expect(retainedAfterPublish).toBeDefined();
  expect(retainedAfterPublish!.values).toBe(retainedBeforePublish!.values);
  expect(retainedAfterPublish!.values.get("/")).toBe(nextRootValue);
  expect(retainedAfterPublish!.values.has("/items/[id]/details")).toBe(true);
  expect(retainedAfterPublish!.values.get("/items/[id]/details")).toBeUndefined();
  expect(retainedAfterPublish!.isCurrent()).toBe(true);

  first.park?.();
  const retainedWhileParked = readRetainedRouteData(first);

  expect(retainedWhileParked?.values).toBe(retainedAfterPublish!.values);
  expect(retainedWhileParked?.isCurrent()).toBe(true);
  first.restore?.();
  const retainedAfterRestore = readRetainedRouteData(first);

  expect(retainedAfterRestore?.values).toBe(retainedAfterPublish!.values);
  expect(retainedAfterRestore?.isCurrent()).toBe(true);

  host.disposeSync();
  expect(retainedAfterRestore?.isCurrent()).toBe(false);
});

test("a canceled staged candidate disposes only its suffix and reports retained departure roots", async () => {
  const { window, runtime, events } = browser();
  const { Frame, Nested, Page } = definitions(events);
  const frameNode = {};
  const nestedNode = {};
  const pageNode = {};
  const host = createRouteHost(runtime, window.document.body);
  const first = routeInputs("/nested/one", "");

  const route = (inputs: RouteInputs, nested: boolean, label: string) => ({
    layouts: [
      moduleOf(Frame as Component<unknown>, frameNode),
      ...(nested ? [moduleOf(Nested as Component<unknown>, nestedNode)] : []),
    ],
    page: moduleOf(Page as Component<unknown>, pageNode, (current) => ({
      label,
      query: () => current.queryParams().get("tab"),
    })),
    inputs,
  });

  const current = host.prepare(route(first.inputs, true, "/nested/one"));

  current.install();

  await runtime.context.scheduler.settled();

  const departingNested = host.departingOwners(route(first.inputs, false, "/outside").layouts);

  expect(departingNested).toHaveLength(1);

  expect(departingNested[0]!.identity).toBe("route-layout:1");

  expect(host.departingOwners(route(first.inputs, true, "/nested/two").layouts)).toHaveLength(1);

  const next = routeInputs("/nested/slow", "");
  const staged = host.prepare(route(next.inputs, true, "/nested/slow"));
  const stagedPage = staged.owners.at(-1)!;

  expect(stagedPage.state).toBe("building");

  next.controller.abort(new Error("superseded"));

  expect(stagedPage.state).toBe("destroyed");

  expect(window.document.body.textContent).toContain("/nested/one");

  expect(events).not.toContain("effect:/nested/slow:false");

  const afterCancellation = events.slice();

  expect(() => host.prepare(route(next.inputs, true, "/nested/slow"))).toThrow("superseded");

  expect(events).toStrictEqual(afterCancellation);

  host.dispose();
});

test("disposing the host releases its outlet and makes reuse fail without disposing the runtime root", () => {
  const { window, runtime, events } = browser();
  const { Page } = definitions(events);
  const host = createRouteHost(runtime, window.document.body);
  const input = routeInputs("/only", "");
  const prepared = host.prepare({
    layouts: [],
    page: moduleOf(Page as Component<unknown>, {}, (current) => ({
      label: current.params.label,
      query: () => current.queryParams().get("tab"),
    })),
    inputs: input.inputs,
  });

  prepared.install();

  expect(window.document.querySelector("#page")).not.toBeNull();

  const staged = host.prepare({
    layouts: [],
    page: moduleOf(Page as Component<unknown>, {}, () => ({ label: "staged", query: () => null })),
    inputs: routeInputs("staged", "").inputs,
  });

  host.dispose(new Error("unmount"));

  expect(window.document.body.childNodes).toHaveLength(0);

  expect(staged.owners.every((owner) => owner.state === "destroyed")).toBe(true);

  expect(() => staged.install()).toThrow(/disposed/u);

  expect(runtime.owner.state).toBe("mounted");

  expect(() =>
    host.prepare({
      layouts: [],
      page: moduleOf(Page as Component<unknown>, {}),
      inputs: input.inputs,
    }),
  ).toThrow(/disposed/u);
});

test("retained layouts use the new candidate's props snapshot and reject bad mappings before commit", () => {
  const { window, runtime, events } = browser();
  const { Page } = definitions(events);
  const node = {};
  const reads: string[] = [];
  const Frame = defineComponent<{ children: Rendered; title: string }>(
    (owner, props) =>
      element(owner, "section", {}, [
        element(owner, "h1", {}, [text(owner, props.title)]),
        child(owner, props.children),
      ]),
    {
      props: {
        children: { kind: "value", optional: false },
        title: { kind: "value", optional: false },
      },
    },
  );
  const host = createRouteHost(runtime, window.document.body);

  const route = (title: string) => ({
    layouts: [
      moduleOf(Frame as Component<unknown>, node, () => {
        reads.push(title);

        if (title === "bad") throw new Error("bad mapping");

        return { title };
      }),
    ],
    page: moduleOf(Page as Component<unknown>, {}, () => ({ label: title, query: () => null })),
    inputs: routeInputs(title, "").inputs,
  });

  const first = host.prepare(route("one"));

  first.install();

  const frame = window.document.querySelector("section");
  const second = host.prepare(route("two"));

  expect(reads).toStrictEqual(["one", "two"]);

  expect(window.document.querySelector("h1")?.textContent).toBe("one");

  second.install();

  expect(reads).toStrictEqual(["one", "two"]);

  expect(window.document.querySelector("h1")?.textContent).toBe("two");

  expect(window.document.querySelector("section")).toBe(frame);

  const page = window.document.querySelector("#page");

  expect(() => host.prepare(route("bad"))).toThrow("bad mapping");

  expect(window.document.querySelector("#page")).toBe(page);

  expect(events).not.toContain("body:bad");

  host.dispose();
});

test("a damaged retained layout is replaced after cleanup from one captured prop snapshot", () => {
  const { window, runtime, events } = browser();
  let bodyProps!: ComponentProps<{ children: Rendered; title: string }>;
  let mapperReads = 0;
  const Layout = defineComponent<{ children: Rendered; title: string }>(
    (owner, props) => {
      bodyProps = props;
      const title = props.title();

      events.push(`body:${title}`);

      createClient(owner).cleanup(() => events.push(`cleanup:${title}`));

      return element(owner, "section", { id: "recover-layout" }, [
        text(owner, props.title),
        child(owner, props.children),
      ]);
    },
    {
      props: {
        children: { kind: "value", optional: false },
        title: { kind: "value", optional: false },
      },
    },
  );
  const host = createRouteHost(runtime, window.document.body);
  const layoutNode = {};
  const pageNode = {};
  const Page = definitions(events).Page;

  const route = (title: string) => ({
    layouts: [
      moduleOf(Layout as Component<unknown>, layoutNode, () => {
        mapperReads++;
        return { title };
      }),
    ],
    page: moduleOf(Page as Component<unknown>, pageNode, (inputs) => ({
      label: inputs.params.label,
      query: () => null,
    })),
    inputs: routeInputs(title, "").inputs,
  });

  const first = host.prepare(route("one"));

  first.install();

  const oldNode = window.document.querySelector("#recover-layout");

  Object.defineProperty(bodyProps, "title", {
    configurable: true,

    get() {
      throw new Error("damaged props getter must not run");
    },
  });

  const beforeRecovery = events.slice();

  for (let attempt = 0; attempt < 3; attempt++) {
    const canceled = host.prepare(route("two"));

    canceled.dispose(new Error("canceled recovery"));
  }

  const second = host.prepare(route("two"));

  expect(events).toStrictEqual(beforeRecovery);

  expect(mapperReads).toBe(5);

  expect(window.document.querySelector("#recover-layout")).toBe(oldNode);

  second.install();

  expect(events.indexOf("cleanup:one")).toBeLessThan(events.indexOf("body:two"));

  expect(window.document.querySelector("#recover-layout")).not.toBe(oldNode);

  expect(window.document.body.textContent).toContain("two");

  host.dispose();
});

test("late retained-prop invalidation refuses install before changing the active route", () => {
  const { window, runtime, events } = browser();
  const propsSnapshots: ComponentProps<{ children: Rendered; title: string }>[] = [];
  const Layout = defineComponent<{ children: Rendered; title: string }>(
    (owner, props) => {
      propsSnapshots.push(props);

      const title = props.title();

      createClient(owner).cleanup(() => events.push(`cleanup:late:${title}`));

      return element(owner, "section", { id: "late-layout" }, [
        text(owner, props.title),
        child(owner, props.children),
      ]);
    },
    {
      props: {
        children: { kind: "value", optional: false },
        title: { kind: "value", optional: false },
      },
    },
  );
  const Page = defineComponent((owner) => element(owner, "main", { id: "late-page" }));
  const host = createRouteHost(runtime, window.document.body);
  const layoutNode = {};
  const pageNode = {};

  const route = (title: string) => ({
    layouts: [moduleOf(Layout as Component<unknown>, layoutNode, () => ({ title }))],
    page: moduleOf(Page as Component<unknown>, pageNode),
    inputs: routeInputs(title, "").inputs,
  });

  host.prepare(route("one")).install();

  const oldNode = window.document.querySelector("#late-layout");
  const late = host.prepare(route("two"));

  Object.defineProperty(propsSnapshots[0]!, "title", {
    configurable: true,

    get() {
      throw new Error("late damaged getter must not run");
    },
  });

  expect(() => late.install()).toThrow("captured props snapshot");

  expect(window.document.querySelector("#late-layout")).toBe(oldNode);

  expect(events).not.toContain("cleanup:late:one");

  host.dispose();
});

test("late retained children accessor corruption refuses install before changing the active route", () => {
  const { window, runtime, events } = browser();
  let bodyProps!: ComponentProps<{ children: Rendered; title: string }>;
  const Layout = defineComponent<{ children: Rendered; title: string }>(
    (owner, props) => {
      bodyProps = props;
      return element(owner, "section", { id: "children-damaged-layout" }, [
        text(owner, props.title),
        child(owner, props.children),
      ]);
    },
    {
      props: {
        children: { kind: "value", optional: false },
        title: { kind: "value", optional: false },
      },
    },
  );
  const host = createRouteHost(runtime, window.document.body);
  const layoutNode = {};
  const pageNode = {};
  const Page = definitions(events).Page;

  const route = (title: string) => ({
    layouts: [moduleOf(Layout as Component<unknown>, layoutNode, () => ({ title }))],
    page: moduleOf(Page as Component<unknown>, pageNode, (inputs) => ({
      label: inputs.params.label,
      query: () => null,
    })),
    inputs: routeInputs(title, "").inputs,
  });

  host.prepare(route("one")).install();

  const oldLayout = window.document.querySelector("#children-damaged-layout");
  const candidate = host.prepare(route("two"));

  expect(Reflect.deleteProperty(bodyProps, "children")).toBe(true);

  expect(() => candidate.install()).toThrow("captured props snapshot");

  expect(window.document.querySelector("#children-damaged-layout")).toBe(oldLayout);

  expect(window.document.body.textContent).toContain("one");

  host.dispose();
});

test("a failed deferred recovery tears down staged owners without running staged effects", async () => {
  const { window, runtime, events } = browser();
  let bodyProps!: ComponentProps<{ children: Rendered; title: string }>;
  const Layout = defineComponent<{ children: Rendered; title: string }>(
    (owner, props) => {
      bodyProps = props;
      const title = props.title();

      events.push(`body:failure:${title}`);

      createClient(owner).effect(() => {
        events.push(`effect:failure:${title}`);
      });

      createClient(owner).cleanup(() => {
        events.push(`cleanup:failure:${title}`);
      });

      if (title === "boom") throw new Error("recovery body failed");

      return element(owner, "section", { id: "failure-layout" }, [child(owner, props.children)]);
    },
    {
      props: {
        children: { kind: "value", optional: false },
        title: { kind: "value", optional: false },
      },
    },
  );
  const Page = defineComponent((owner) => element(owner, "main", { id: "failure-page" }));
  const host = createRouteHost(runtime, window.document.body);
  const layoutNode = {};
  const pageNode = {};

  const route = (title: string) => ({
    layouts: [moduleOf(Layout as Component<unknown>, layoutNode, () => ({ title }))],
    page: moduleOf(Page as Component<unknown>, pageNode),
    inputs: routeInputs(title, "").inputs,
  });

  host.prepare(route("one")).install();

  await runtime.context.scheduler.settled();

  Object.defineProperty(bodyProps, "title", {
    configurable: true,

    get() {
      throw new Error("failed recovery damaged getter must not run");
    },
  });

  const failed = host.prepare(route("boom"));

  expect(() => failed.install()).toThrow("recovery body failed");

  expect(window.document.querySelector("#failure-layout")).toBeNull();

  expect(events.indexOf("cleanup:failure:one")).toBeLessThan(events.indexOf("body:failure:boom"));

  expect(events).not.toContain("effect:failure:boom");

  host.dispose();
});

test("optional retained callback presence changes recreate the layout from its captured snapshot", () => {
  const { window, runtime, events } = browser();
  let bodies = 0;
  const Layout = defineComponent<{ children: Rendered; onDone?: () => void }>(
    (owner, props) => {
      const generation = ++bodies;
      const onDone: unknown = props.onDone;

      events.push(`body:optional:${generation}:${onDone === undefined ? "absent" : "present"}`);

      createClient(owner).cleanup(() => events.push(`cleanup:optional:${generation}`));

      return element(owner, "section", { id: "optional-layout" }, [child(owner, props.children)]);
    },
    {
      props: {
        children: { kind: "value", optional: false },
        onDone: { kind: "callback", optional: true },
      },
    },
  );
  const Page = defineComponent((owner) => element(owner, "main", { id: "optional-page" }));
  const host = createRouteHost(runtime, window.document.body);
  const layoutNode = {};
  const pageNode = {};

  const route = (present: boolean) => ({
    layouts: [
      moduleOf(Layout as Component<unknown>, layoutNode, () =>
        present ? { onDone: () => undefined } : {},
      ),
    ],
    page: moduleOf(Page as Component<unknown>, pageNode),
    inputs: routeInputs(present ? "present" : "absent", "").inputs,
  });

  host.prepare(route(false)).install();

  host.prepare(route(true)).install();

  host.prepare(route(false)).install();

  expect(events).toStrictEqual([
    "body:optional:1:absent",
    "cleanup:optional:1",
    "body:optional:2:present",
    "cleanup:optional:2",
    "body:optional:3:absent",
  ]);

  host.dispose();
});

test("ancestor commit cannot activate staged candidates and an intervening commit invalidates their handles", async () => {
  const { window, runtime, events } = browser();
  const { Page } = definitions(events);
  const host = createRouteHost(runtime, window.document.body);

  const prepare = (label: string) =>
    host.prepare({
      layouts: [],
      page: moduleOf(Page as Component<unknown>, {}, () => ({ label, query: () => null })),
      inputs: routeInputs(label, "").inputs,
    });

  const older = prepare("older");

  runtime.owner.commit();

  await runtime.context.scheduler.settled();

  expect(events.filter((event) => event.startsWith("effect:"))).toStrictEqual([]);

  const newer = prepare("newer");

  newer.install();

  await runtime.context.scheduler.settled();

  expect(events.filter((event) => event.startsWith("effect:"))).toStrictEqual([
    "effect:newer:true",
  ]);

  newer.dispose();

  expect(() => older.install()).toThrow(/no longer current/);

  older.dispose();

  host.dispose();
});

test("parks an outgoing page with its owner identity and restores it without rerunning the body", async () => {
  const { window, runtime, events } = browser();
  const { Page } = definitions(events);
  const host = createRouteHost(runtime, window.document.body);

  const route = (label: string) => ({
    layouts: [],
    page: moduleOf(Page as Component<unknown>, {}, (inputs) => ({
      label,
      query: () => inputs.queryParams().get("tab"),
    })),
    inputs: routeInputs(label, "").inputs,
  });

  const first = host.prepare(route("one"));

  first.install();

  await runtime.context.scheduler.settled();

  const pageNode = window.document.querySelector("#page");
  const bodies = events.filter((event) => event === "body:one").length;

  const second = host.prepare(route("two"));

  second.install({ preserving: new Set(first.owners) });

  await runtime.context.scheduler.settled();

  expect(first.owners.at(-1)!.state).toBe("suspended");

  expect(window.document.querySelector("#page")).not.toBe(pageNode);

  second.park?.();

  first.restore?.();

  await runtime.context.scheduler.settled();

  expect(first.owners.at(-1)!.state).toBe("mounted");

  expect(window.document.querySelector("#page")).toBe(pageNode);

  expect(events.filter((event) => event === "body:one")).toHaveLength(bodies);

  expect(events.filter((event) => event.startsWith("effect:one:"))).toStrictEqual([
    "effect:one:true",
    "effect:one:true",
  ]);

  host.dispose();
});

test("restores retained bindings and effects only after the native target is connected", async () => {
  const { window, runtime, events } = browser();
  const Bound = defineComponent((owner) => {
    const binding = createBinding<HTMLElement>(owner, false);
    const node = element(owner, "main", { id: "bound", bind: binding });

    createClient(owner).effect(() => {
      events.push(`bound:${binding() === node && node.isConnected}`);
    });

    return node;
  });
  const Page = definitions(events).Page;
  const host = createRouteHost(runtime, window.document.body);

  const input = (label: string): RouteInputs => routeInputs(label, "").inputs;

  const first = host.prepare({
    layouts: [],
    page: moduleOf(Bound as Component<unknown>, {}, () => ({ label: "bound" })),
    inputs: input("bound"),
  });

  first.install();

  await runtime.context.scheduler.settled();

  const second = host.prepare({
    layouts: [],
    page: moduleOf(Page as Component<unknown>, {}, (current) => ({
      label: "other",
      query: () => current.queryParams().get("tab"),
    })),
    inputs: input("other"),
  });

  second.install({ preserving: new Set(first.owners) });

  await runtime.context.scheduler.settled();

  second.park?.();

  first.restore?.();

  await runtime.context.scheduler.settled();

  expect(events.filter((event) => event.startsWith("bound:"))).toStrictEqual([
    "bound:true",
    "bound:true",
  ]);

  host.dispose();
});

test("restores a retained layout binding only after its parked native range is connected", async () => {
  const { window, runtime, events } = browser();
  const Layout = defineComponent<LayoutProps>(
    (owner, props) => {
      const binding = createBinding<HTMLElement>(owner, false);
      const node = element(owner, "section", { id: "bound-layout", bind: binding }, [
        child(owner, props.children),
      ]);

      createClient(owner).effect(() => {
        events.push(`layout-bound:${binding() === node && node.isConnected}`);
      });

      return node;
    },
    { props: { children: { kind: "value", optional: false } } },
  );
  const Page = definitions(events).Page;
  const host = createRouteHost(runtime, window.document.body);

  const input = (label: string): RouteInputs => routeInputs(label, "").inputs;

  const first = host.prepare({
    layouts: [moduleOf(Layout, {})],
    page: moduleOf(Page as Component<unknown>, {}, () => ({ label: "first", query: () => null })),
    inputs: input("first"),
  });

  first.install();

  await runtime.context.scheduler.settled();

  const second = host.prepare({
    layouts: [],
    page: moduleOf(Page as Component<unknown>, {}, () => ({ label: "second", query: () => null })),
    inputs: input("second"),
  });

  second.install({ preserving: new Set() });

  await runtime.context.scheduler.settled();

  second.park?.();

  first.restore?.();

  await runtime.context.scheduler.settled();

  expect(events.filter((event) => event.startsWith("layout-bound:"))).toStrictEqual([
    "layout-bound:true",
    "layout-bound:true",
  ]);

  host.dispose();
});

test("retained pages survive replacement of their former shared layout", async () => {
  const { window, runtime, events } = browser();
  const { Frame, Nested, Page } = definitions(events);
  const frameNode = {};
  const nestedNode = {};
  const pageNode = {};
  const host = createRouteHost(runtime, window.document.body);

  const route = (label: string, layout: "frame" | "nested") => ({
    layouts: [
      moduleOf(layout === "frame" ? Frame : Nested, layout === "frame" ? frameNode : nestedNode),
    ],
    page: moduleOf(Page as Component<unknown>, pageNode, (inputs) => ({
      label,
      query: () => inputs.queryParams().get("tab"),
    })),
    inputs: routeInputs(label, "").inputs,
  });

  const first = host.prepare(route("one", "frame"));

  first.install();

  await runtime.context.scheduler.settled();

  const firstPage = window.document.querySelector("#page");
  const second = host.prepare(route("two", "frame"));

  second.install({ preserving: new Set([first.owners[0]!]) });

  await runtime.context.scheduler.settled();

  second.park?.();

  const third = host.prepare(route("three", "nested"));

  third.install({ preserving: new Set() });

  await runtime.context.scheduler.settled();

  first.restore?.();

  await runtime.context.scheduler.settled();

  expect(window.document.querySelector("#page")).toBe(firstPage);

  expect(events.filter((event) => event === "body:one")).toHaveLength(1);

  expect(events.filter((event) => event === "body:frame")).toHaveLength(1);

  expect(events.filter((event) => event === "effect:two:true")).toHaveLength(1);

  host.dispose();
});

test("a layout error boundary owns descendant page preparation and fallback effects", async () => {
  const { window, runtime, events } = browser();
  const fallback = defineComponent<{ error: unknown }>(
    (owner, props) => {
      events.push("body:error");

      createClient(owner).effect(() => void events.push("effect:error"));

      return element(owner, "p", { id: "route-error" }, [text(owner, () => String(props.error()))]);
    },
    { props: { error: { kind: "value", optional: false } } },
  );
  const layout = defineComponent<LayoutProps>(
    (owner, props) =>
      element(owner, "section", { id: "boundary-layout" }, [child(owner, props.children)]),
    { props: { children: { kind: "value", optional: false } } },
  );
  const page = defineComponent((_owner) => {
    events.push("body:page-fails");

    throw new Error("page failed");
  });
  const controller = new AbortController();
  const query = createQueryParams("", controller.signal);
  const host = createRouteHost(runtime, window.document.body);

  host
    .prepare({
      layouts: [
        {
          node: {},
          definition: layout as Component<unknown>,
          error: fallback as Component<unknown>,
        },
      ],
      page: { node: {}, definition: page as Component<unknown> },
      inputs: { params: {}, queryParams: query.read, signal: controller.signal },
    })
    .install();

  await runtime.context.scheduler.settled();

  expect(window.document.querySelector("#route-error")?.textContent).toBe("Error: page failed");

  expect(events).toContain("body:error");

  expect(events).toContain("effect:error");

  host.dispose();
});

test("a failing nearest route error view bubbles to the enclosing boundary", () => {
  const { window, runtime } = browser();
  const outerError = defineComponent<{ error: unknown }>(
    (owner, props) =>
      element(owner, "p", { id: "outer-route-error" }, [text(owner, () => String(props.error()))]),
    { props: { error: { kind: "value", optional: false } } },
  );
  const brokenError = defineComponent<{ error: unknown }>(
    () => {
      throw new Error("error view failed");
    },
    { props: { error: { kind: "value", optional: false } } },
  );
  const layout = defineComponent<LayoutProps>(
    (owner, props) => element(owner, "section", {}, [child(owner, props.children)]),
    { props: { children: { kind: "value", optional: false } } },
  );
  const page = defineComponent(() => {
    throw new Error("page failed");
  });
  const controller = new AbortController();
  const query = createQueryParams("", controller.signal);
  const host = createRouteHost(runtime, window.document.body);

  host
    .prepare({
      layouts: [
        {
          node: {},
          definition: layout as Component<unknown>,
          error: outerError as Component<unknown>,
        },
        {
          node: {},
          definition: layout as Component<unknown>,
          error: brokenError as Component<unknown>,
        },
      ],
      page: { node: {}, definition: page as Component<unknown> },
      inputs: { params: {}, queryParams: query.read, signal: controller.signal },
    })
    .install();

  expect(window.document.querySelector("#outer-route-error")?.textContent).toBe(
    "Error: error view failed",
  );

  host.dispose();
});

test("a failing layout body prevents the descendant page body from executing", () => {
  const { window, runtime } = browser();
  let pageBodies = 0;
  const layout = defineComponent(
    (_owner, _props) => {
      throw new Error("layout failed");
    },
    { props: { children: { kind: "value", optional: false } } },
  );
  const page = defineComponent((_owner) => {
    pageBodies++;
    return "page";
  });
  const controller = new AbortController();
  const query = createQueryParams("", controller.signal);
  const host = createRouteHost(runtime, window.document.body);

  expect(() =>
    host.prepare({
      layouts: [{ node: {}, definition: layout as Component<unknown> }],
      page: { node: {}, definition: page as Component<unknown> },
      inputs: { params: {}, queryParams: query.read, signal: controller.signal },
    }),
  ).toThrow("layout failed");

  expect(pageBodies).toBe(0);

  host.dispose();
});

test("an implicit async route keeps retained data current while revoking its live view", async () => {
  const { window, runtime } = browser();
  const gate = deferred<void>();
  const pageMounted = deferred<void>();
  const loading = defineComponent((_owner) => "wait");
  const page = defineComponent<{ routeData: Record<string, () => unknown> }>(
    async (owner, props) => {
      await gate.promise;

      const pageNode = element(owner, "main", { id: "route-ready" }, [
        text(owner, () => String(readRouteDataValue(props.routeData, "/"))),
      ]);

      createClient(owner).effect(() => {
        if (pageNode.isConnected) pageMounted.resolve(undefined);
      });

      return pageNode;
    },
    {
      async: true,
      props: { routeData: { kind: "plain", optional: false } },
    },
  );
  const controller = new AbortController();
  const query = createQueryParams("", controller.signal);
  const inputs = { params: {}, queryParams: query.read, signal: controller.signal };

  associateRouteLoadValues(inputs, [{ producingRouteId: "/", value: undefined }]);
  const host = createRouteHost(runtime, window.document.body);
  const prepared = host.prepare({
    layouts: [],
    page: {
      node: { id: "/" },
      definition: page as Component<unknown>,
      loading: loading as Component<unknown>,
    },
    inputs,
    selectedPageRouteNodeId: "/",
  });

  prepared.install();

  await runtime.context.scheduler.settled();

  expect(window.document.body.textContent).toContain("wait");
  expect(readRetainedRouteData(prepared)).toBeUndefined();

  gate.resolve(undefined);

  await pageMounted.promise;
  await runtime.context.scheduler.settled();

  expect(window.document.querySelector("#route-ready")?.textContent).toBe("undefined");
  const retained = readRetainedRouteData(prepared);

  expect(retained).toBeDefined();
  expect(retained!.values.has("/")).toBe(true);
  expect(retained!.values.get("/")).toBeUndefined();
  expect(retained!.isCurrent()).toBe(true);

  const replacement = host.captureReplacement();

  expect(replacement?.terminal?.kind).toBe("page");
  expect(replacement?.terminal?.async?.kind).toBe("content");
  const liveView = replacement!.terminal!.async!;

  expect(liveView.isCurrent()).toBe(true);
  expect(liveView.invalidationSignal.aborted).toBe(false);

  const pageNode = window.document.querySelector("#route-ready");
  const away = host.prepare({
    layouts: [],
    page: moduleOf(defineComponent((_owner) => "away") as Component<unknown>, {}),
    inputs: routeInputs("away", "").inputs,
  });

  away.install({ preserving: new Set(prepared.owners) });

  await runtime.context.scheduler.settled();

  expect(window.document.body.textContent).toContain("away");
  expect(pageNode?.isConnected).toBe(false);
  expect(liveView.invalidationSignal.aborted).toBe(true);
  expect(liveView.isCurrent()).toBe(false);
  const retainedWhileParked = readRetainedRouteData(prepared);

  expect(retainedWhileParked?.values).toBe(retained!.values);
  expect(retainedWhileParked?.isCurrent()).toBe(true);
  expect(retained!.isCurrent()).toBe(true);

  away.park?.();
  prepared.restore?.();
  await runtime.context.scheduler.settled();
  expect(pageNode?.isConnected).toBe(true);
  expect(liveView.isCurrent()).toBe(false);
  const retainedAfterRestore = readRetainedRouteData(prepared);

  expect(retainedAfterRestore?.values).toBe(retained!.values);
  expect(retainedAfterRestore?.isCurrent()).toBe(true);

  host.disposeSync();
  expect(retained!.isCurrent()).toBe(false);
});

test("a parked implicit async route rejects retained data after its consumed graph resets", async () => {
  const { window, runtime } = browser();
  const initialPageMounted = deferred<void>();
  const freshPageMounted = deferred<void>();
  const initialContentDisposed = deferred<void>();
  const freshRequestStarted = deferred<void>();
  const freshResponse = deferred<string>();
  let fetchCount = 0;
  let initialCleanupCount = 0;
  const query = createQuery({
    name: "route-host.parked-reset",
    key: () => "route-host/parked-reset",
    fetch: () => {
      fetchCount++;

      if (fetchCount === 1) return Promise.resolve("initial");

      freshRequestStarted.resolve(undefined);

      return freshResponse.promise;
    },
  });
  const contract = defineContract({
    namespace: "route-host-parked-reset",
    operations: { query },
  });
  const graph = createGraph({ contract });

  expect(await graph.api.query(undefined).ready).toBe("initial");

  const loading = defineComponent((_owner) => "wait");
  const page = defineComponent<{ routeData: Record<string, () => unknown> }>(
    async (owner, props) => {
      const pageQuery = createContractApi(owner, graph, contract).query(undefined);
      const valueWhenCreated = pageQuery.value();
      const client = createClient(owner);

      client.cleanup(() => {
        if (valueWhenCreated === "initial") {
          initialCleanupCount++;
          initialContentDisposed.resolve(undefined);
        }
      });

      const pageNode = element(owner, "main", { id: "route-query-page" }, [
        text(owner, () => String(readRouteDataValue(props.routeData, "/"))),
        text(owner, () => ":" + String(pageQuery.value())),
      ]);

      client.effect(() => {
        const value = pageQuery.value();

        if (!pageNode.isConnected) return;

        if (value === "initial") initialPageMounted.resolve(undefined);
        if (value === "fresh") freshPageMounted.resolve(undefined);
      });

      return pageNode;
    },
    {
      async: true,
      props: { routeData: { kind: "plain", optional: false } },
    },
  );
  const controller = new AbortController();
  const routeQuery = createQueryParams("", controller.signal);
  const inputs = { params: {}, queryParams: routeQuery.read, signal: controller.signal };

  associateRouteLoadValues(inputs, [{ producingRouteId: "/", value: undefined }]);
  const host = createRouteHost(runtime, window.document.body);
  let hostDisposed = false;
  let reset: ReturnType<typeof graph.reset> | undefined;
  let failure: { readonly value: unknown } | undefined;

  try {
    const prepared = host.prepare({
      layouts: [],
      page: {
        node: { id: "/" },
        definition: page as Component<unknown>,
        loading: loading as Component<unknown>,
      },
      inputs,
      selectedPageRouteNodeId: "/",
    });

    prepared.install();

    await initialPageMounted.promise;
    await runtime.context.scheduler.settled();

    const initialNode = window.document.querySelector("#route-query-page");

    expect(initialNode?.textContent).toBe("undefined:initial");
    const replacement = host.captureReplacement();

    expect(replacement?.terminal?.kind).toBe("page");
    expect(replacement?.terminal?.async?.kind).toBe("content");
    const liveView = replacement!.terminal!.async!;

    expect(liveView.isCurrent()).toBe(true);

    const retained = readRetainedRouteData(prepared);

    expect(retained).toBeDefined();
    expect(retained!.values.has("/")).toBe(true);
    expect(retained!.values.get("/")).toBeUndefined();
    expect(retained!.isCurrent()).toBe(true);

    const away = host.prepare({
      layouts: [],
      page: moduleOf(defineComponent((_owner) => "away") as Component<unknown>, {}),
      inputs: routeInputs("away", "").inputs,
    });

    away.install({ preserving: new Set(prepared.owners) });

    await runtime.context.scheduler.settled();

    expect(window.document.body.textContent).toContain("away");
    expect(initialNode?.isConnected).toBe(false);
    expect(initialCleanupCount).toBe(0);
    expect(liveView.invalidationSignal.aborted).toBe(true);
    expect(liveView.isCurrent()).toBe(false);
    const retainedWhileParked = readRetainedRouteData(prepared);

    expect(retainedWhileParked?.values).toBe(retained!.values);
    expect(retainedWhileParked?.isCurrent()).toBe(true);
    expect(retained!.isCurrent()).toBe(true);

    reset = graph.reset();
    const resetOutcome = await Promise.race([
      reset.then(() => "reset" as const),
      freshRequestStarted.promise.then(() => "request" as const),
    ]);

    expect(resetOutcome).toBe("reset");
    expect(fetchCount).toBe(1);
    expect(initialCleanupCount).toBe(1);
    await initialContentDisposed.promise;
    expect(window.document.body.textContent).toContain("away");
    expect(retained!.isCurrent()).toBe(false);
    expect(readRetainedRouteData(prepared)).toBeUndefined();
    expect(window.document.querySelector("#route-query-page")).toBeNull();

    away.park?.();
    prepared.restore?.();
    await freshRequestStarted.promise;
    await runtime.context.scheduler.settled();

    expect(window.document.body.textContent).toContain("wait");
    expect(window.document.body.textContent).not.toContain("initial");
    expect(window.document.querySelector("#route-query-page")).toBeNull();

    freshResponse.resolve("fresh");
    await freshPageMounted.promise;
    await runtime.context.scheduler.settled();

    const freshNode = window.document.querySelector("#route-query-page");

    expect(freshNode?.textContent).toBe("undefined:fresh");
    expect(freshNode).not.toBe(initialNode);
    const retainedAfterRecovery = readRetainedRouteData(prepared);

    expect(retainedAfterRecovery).toBeDefined();
    expect(retainedAfterRecovery!.values).toBe(retained!.values);
    expect(retainedAfterRecovery!.values.has("/")).toBe(true);
    expect(retainedAfterRecovery!.values.get("/")).toBeUndefined();
    expect(retainedAfterRecovery!.isCurrent()).toBe(true);
    expect(retained!.isCurrent()).toBe(false);

    const resumedReplacement = host.captureReplacement();

    expect(resumedReplacement?.terminal?.kind).toBe("page");
    expect(resumedReplacement?.terminal?.async?.kind).toBe("content");
    expect(resumedReplacement?.terminal?.async?.isCurrent()).toBe(true);

    host.disposeSync();
    hostDisposed = true;
    expect(retainedAfterRecovery!.isCurrent()).toBe(false);
  } catch (value) {
    failure = { value };
  } finally {
    const cleanupFailures: unknown[] = [];

    try {
      if (!hostDisposed) host.disposeSync();
    } catch (error) {
      cleanupFailures.push(error);
    }

    freshResponse.resolve("fresh");
    await freshResponse.promise;

    try {
      graph.dispose();
    } catch (error) {
      cleanupFailures.push(error);
    }

    try {
      await reset;
    } catch (error) {
      if (!failure || error !== failure.value) cleanupFailures.push(error);
    }

    if (failure && cleanupFailures.length)
      // oxlint-disable-next-line no-unsafe-finally -- The captured failure and cleanup errors are reported after host, graph, and reset cleanup completes.
      throw new AggregateError(
        [failure.value, ...cleanupFailures],
        "Parked reset and cleanup failed",
      );

    if (cleanupFailures.length)
      // oxlint-disable-next-line no-unsafe-finally -- Cleanup errors are reported after host, graph, and reset cleanup completes.
      throw new AggregateError(cleanupFailures, "Parked reset cleanup failed");
  }

  if (failure) throw failure.value;
});
