import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { installHistoryCloneAdapter } from "./history-platform.ts";
import { createClient } from "../../packages/hesperia/src/client.ts";
import {
  createRouteHost,
  type RouteHostModule,
} from "../../packages/hesperia/src/routing/route-host.ts";
import {
  Router,
  redirect,
  registerDeparture,
  type PreparedRoute,
  type RouteCandidate,
  type RouteInputs,
} from "../../packages/hesperia/src/routing/index.ts";
import { Owner, type RuntimeContext } from "../../packages/hesperia/src/runtime/owner.ts";
import { Scheduler } from "../../packages/hesperia/src/runtime/scheduler.ts";
import { createRuntimeRoot, element, text } from "../../packages/hesperia/src/runtime/dom.ts";
import { defineComponent, type Component } from "../../packages/hesperia/src/runtime/components.ts";
import {
  routeLoadValuesForInputs,
  type PreparedRouteLoadDataV1,
  type RouteLoadFetchResultV1,
} from "../../packages/hesperia/src/runtime/route-data.ts";

function requireRouteDataObject(value: unknown): object {
  if (typeof value !== "object" || value === null)
    throw new TypeError("The plain routeData input must be an object");

  return value;
}

function isRouteDataReader(value: unknown): value is () => unknown {
  return typeof value === "function";
}

const windows: Window[] = [];

afterEach(() => {
  for (const window of windows.splice(0)) window.close();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });

  return { promise, resolve };
}

function browser() {
  const window = new Window({ url: "https://example.test/" });

  windows.push(window);

  installHistoryCloneAdapter(window as unknown as globalThis.Window);

  const events: string[] = [];
  const nativeScrollTo = window.scrollTo.bind(window);

  window.scrollTo = ((x: number, y: number) => {
    nativeScrollTo(x, y);

    events.push("scroll");
  }) as typeof window.scrollTo;
  return { window: window as unknown as globalThis.Window, events };
}

function mouse(window: globalThis.Window, init: MouseEventInit): MouseEvent {
  const Constructor = (window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent;

  return new Constructor("click", init);
}

function page(
  window: globalThis.Window,
  inputs: RouteInputs,
  label: string,
  events: string[],
  cacheable = false,
): PreparedRoute {
  const context = {
    document: window.document,
    container: window.document.body,
    nextGeneration: 0,
    warn: () => undefined,
    onError: (error: unknown) => {
      throw error;
    },
  } as unknown as RuntimeContext;
  const owner = new Owner(context, null, label);

  context.scheduler = new Scheduler(owner);
  const node = window.document.createElement("main");

  owner.nodes.add(node);

  node.id = "focus";
  node.tabIndex = -1;
  node.focus = () => {
    events.push(`focus:${label}`);
  };

  node.append(text(owner, () => `${label}:${inputs.queryParams().get("tab") ?? "none"}`));

  owner.executingBody = false;
  const prepared: PreparedRoute = {
    owners: [owner],
    title: label,
    language: "en",
    focusTarget: "#focus",
    announcement: label,

    install() {
      events.push(`install:${label}`);

      window.document.body.append(node);

      owner.commit();

      context.scheduler.requestEffects();
    },

    dispose() {
      events.push(`dispose:${label}`);

      owner.dispose();
    },
  };

  if (cacheable) {
    Object.assign(prepared, {
      park: () => {
        node.parentNode?.removeChild(node);

        owner.suspend();
      },
      restore: () => {
        window.document.body.append(node);

        owner.resume();
      },
    });
  }

  return prepared;
}

type RouteDataPageProps = {
  label: string;
  routeData: Record<string, () => unknown>;
};

type RouteDataPageObservation = {
  label: string;
  node: HTMLElement;
  data: object;
  reader: (() => unknown) | undefined;
  read(): string;
};

function routeDataHostFixture(
  window: globalThis.Window,
  onEffect?: (label: string, value: string) => void,
) {
  const runtime = createRuntimeRoot(window.document.body as unknown as Element, {
    development: false,
  });

  runtime.owner.commit();

  const host = createRouteHost(runtime, window.document.body as unknown as Node);
  const pageBodies = new Map<string, number>();
  const observations: RouteDataPageObservation[] = [];
  const effects: string[] = [];

  const Page = defineComponent<RouteDataPageProps>(
    (owner, props) => {
      const label = props.label();
      const routeData = requireRouteDataObject(props.routeData);

      pageBodies.set(label, (pageBodies.get(label) ?? 0) + 1);
      const client = createClient(owner);
      const clicks = client.state(0);
      const reader: unknown = Reflect.get(routeData, label);

      if (reader !== undefined && !isRouteDataReader(reader))
        throw new TypeError("The routeData entry must be a reader");

      const read = () => {
        const value = reader?.();

        if (
          typeof value !== "object" ||
          value === null ||
          !("label" in value) ||
          typeof value.label !== "string"
        )
          return "none";

        return value.label;
      };
      const main = element(owner, "main", { id: "route-data-page" }, [
        text(owner, () => props.label() + ":" + read()),
        element(
          owner,
          "button",
          {
            id: "route-data-state",
            "on:click": () => clicks.update((value) => value + 1),
          },
          [text(owner, clicks)],
        ),
      ]);

      const pageWindow = window.document.defaultView;

      if (pageWindow === null) throw new Error("The route-data page document has no window");

      if (!(main instanceof pageWindow.HTMLElement))
        throw new Error("The route-data page did not create an HTML element");

      observations.push({
        label,
        node: main,
        data: routeData,
        reader,
        read,
      });

      client.effect(() => {
        const value = read();
        const currentLabel = props.label();

        effects.push(currentLabel + ":" + value);
        onEffect?.(currentLabel, value);
      });

      return main;
    },
    {
      props: {
        label: { kind: "value", optional: false },
        routeData: { kind: "plain", optional: false },
      },
    },
  );
  const modules = new Map<string, RouteHostModule>();

  const moduleFor = (path: string): RouteHostModule => {
    let module = modules.get(path);

    if (!module) {
      module = {
        node: { id: path },
        definition: Page as Component<unknown>,
        props: () => ({ label: path }),
      };
      modules.set(path, module);
    }

    return module;
  };

  const prepare = (path: string, inputs: RouteInputs): PreparedRoute =>
    host.prepare({
      layouts: [],
      page: moduleFor(path),
      inputs,
      selectedPageRouteNodeId: path,
    });

  return { runtime, host, prepare, pageBodies, observations, effects };
}

function presentationPage(
  window: globalThis.Window,
  inputs: RouteInputs,
  label: string,
): PreparedRoute {
  const context = {
    document: window.document,
    container: window.document.body,
    nextGeneration: 0,
    warn: () => undefined,
    onError: (error: unknown) => {
      throw error;
    },
  } as unknown as RuntimeContext;
  const owner = new Owner(context, null, label);

  context.scheduler = new Scheduler(owner);
  const main = window.document.createElement("main");

  main.tabIndex = -1;
  const control = window.document.createElement("button");

  control.id = "remembered-focus";

  main.append(
    text(owner, () => `${label}:${inputs.queryParams().get("tab") ?? "none"}`),
    control,
  );

  owner.nodes.add(main);

  owner.executingBody = false;
  return {
    owners: [owner],
    title: label,
    announcement: label,

    install() {
      window.document.body.append(main);

      owner.commit();
    },

    dispose() {
      owner.dispose();
    },
  };
}

test("incoming guards precede every outgoing departure interest and veto prevents preparation and terminal effects", async () => {
  const { window, events } = browser();
  let current!: PreparedRoute;
  let denyGuard = false;
  let veto = false;
  const router = new Router({
    window,
    announce: (message) => events.push(`announce:${message}`),
    resolve: (url) => ({
      params: {},
      guards: [
        () => {
          events.push("guard");

          return !denyGuard;
        },
      ],

      prepare(inputs) {
        events.push("prepare");

        current = page(window, inputs, url.pathname, events);
        return current;
      },
    }),
  });

  await router.navigate("/first", { history: "replace" });

  registerDeparture(current.owners[0]!, () => {
    events.push("parent-check");

    return !veto;
  });

  const child = new Owner(current.owners[0]!.context, current.owners[0]!, "child");

  child.commit();

  registerDeparture(child, () => {
    events.push("child-check");

    return true;
  });

  events.length = 0;
  denyGuard = true;

  expect((await router.navigate("/second", { history: "push" })).status).toBe("denied");

  expect(events).toStrictEqual(["guard"]);

  denyGuard = false;
  veto = true;
  events.length = 0;

  expect((await router.navigate("/second", { history: "push" })).status).toBe("denied");

  expect(events).toStrictEqual(["guard", "parent-check", "child-check"]);

  expect(window.location.pathname).toBe("/first");

  expect(window.document.title).toBe("/first");

  expect(window.document.body.textContent).toBe("/first:none");

  router.dispose();
});

test("superseded pending guards cancel immediately and cannot later install", async () => {
  const { window, events } = browser();
  const gate = deferred<boolean>();
  const entered = deferred<void>();
  let oldSignal!: AbortSignal;
  const router = new Router({
    window,
    resolve: (url, signal) => ({
      params: {},
      guards: [
        () => {
          if (url.pathname !== "/slow") return true;

          oldSignal = signal;

          entered.resolve();

          return gate.promise;
        },
      ],
      prepare: (inputs) => page(window, inputs, url.pathname, events),
    }),
  });
  const slow = router.navigate("/slow", { history: "push" });

  await entered.promise;
  const fast = router.navigate("/fast", { history: "replace" });

  expect((await slow).status).toBe("cancelled");

  expect(oldSignal.aborted).toBe(true);

  await fast;

  gate.resolve(true);

  await gate.promise;

  expect(events.filter((event) => event.startsWith("install"))).toStrictEqual(["install:/fast"]);

  expect(router.url).toBe("https://example.test/fast");

  router.dispose();
});

test("late prepared candidates are disposed and never replace a newer committed page", async () => {
  const { window, events } = browser();
  const entered = deferred<void>();
  const ready = deferred<PreparedRoute>();
  let late!: PreparedRoute;
  const router = new Router({
    window,
    resolve: (url) => ({
      params: {},

      prepare(inputs) {
        const result = page(window, inputs, url.pathname, events);

        if (url.pathname === "/slow") {
          late = result;

          entered.resolve();

          return ready.promise;
        }

        return result;
      },
    }),
  });
  const slow = router.navigate("/slow", { history: "push" });

  await entered.promise;

  await router.navigate("/fast", { history: "replace" });

  expect((await slow).status).toBe("cancelled");

  ready.resolve(late);

  await ready.promise;

  expect(events.filter((event) => event.startsWith("install"))).toStrictEqual(["install:/fast"]);

  expect(events).toContain("dispose:/slow");

  expect(late.owners[0]!.state).toBe("destroyed");

  router.dispose();
});

test("query-only navigation retains the page while changed parameters remount", async () => {
  const { window, events } = browser();
  const inputs: RouteInputs[] = [];
  let checks = 0;
  let bodies = 0;
  const router = new Router({
    window,
    announce: () => events.push("announce"),
    resolve: (url) => ({
      params: { id: url.pathname.slice(1) },
      guards: [
        ({ queryParams }) => {
          checks++;

          if (queryParams.get("tab") === "denied") return false;

          if (queryParams.get("tab") === "redirect") return redirect("/1?tab=redirected");

          return true;
        },
      ],

      prepare(input) {
        inputs.push(input);

        bodies++;
        return page(window, input, url.pathname, events);
      },
    }),
  });

  await router.navigate("/1?tab=first&keep=yes", { history: "replace" });

  const node = window.document.querySelector("main");
  const length = window.history.length;

  events.length = 0;

  router.updateQuery("tab", "second", { history: "push", state: { tab: 2 } });

  expect(window.history.length).toBe(length + 1);

  expect(router.state).toStrictEqual({ tab: 2 });

  expect(window.location.search).toBe("?keep=yes&tab=second");

  expect(window.document.body.textContent).toBe("/1:second");

  expect(window.document.querySelector("main")).toBe(node);

  expect(events).toStrictEqual([]);

  expect(checks).toBe(1);

  const view = inputs[0]!.queryParams();

  expect(() => (view as unknown as URLSearchParams).set("tab", "forbidden")).toThrow("read-only");

  router.updateQuery("tab", ["alpha", "beta"], { history: "replace" });

  const arrayView = inputs[0]!.queryParams();

  expect(window.location.search).toBe("?keep=yes&tab=alpha&tab=beta");

  expect(router.url).toBe(window.location.href);

  expect(arrayView.getAll("tab")).toStrictEqual(["alpha", "beta"]);

  expect(arrayView.get("keep")).toBe("yes");

  expect(view.getAll("tab")).toStrictEqual(["second"]);

  expect(window.history.length).toBe(length + 1);

  expect(window.document.body.textContent).toBe("/1:alpha");

  expect(window.document.querySelector("main")).toBe(node);

  router.updateQuery("tab", null, { history: "replace" });

  expect(window.location.search).toBe("?keep=yes");

  expect(router.url).toBe(window.location.href);

  expect(inputs[0]!.queryParams().has("tab")).toBe(false);

  expect(inputs[0]!.queryParams().getAll("tab")).toStrictEqual([]);

  expect(inputs[0]!.queryParams().get("keep")).toBe("yes");

  expect(arrayView.getAll("tab")).toStrictEqual(["alpha", "beta"]);

  expect(view.getAll("tab")).toStrictEqual(["second"]);

  expect(window.history.length).toBe(length + 1);

  expect(window.document.body.textContent).toBe("/1:none");

  expect(window.document.querySelector("main")).toBe(node);

  expect(bodies).toBe(1);

  expect(checks).toBe(1);

  expect(events).toStrictEqual([]);

  router.updateQuery("tab", "second", { history: "replace" });

  const historyLength = window.history.length;
  const denied = await router.navigate("/1?tab=denied", { history: "push" });

  expect(denied.status).toBe("denied");

  expect(window.location.search).toBe("?keep=yes&tab=second");

  expect(window.history.length).toBe(historyLength);

  expect(window.document.querySelector("main")).toBe(node);

  expect(bodies).toBe(1);

  const redirected = await router.navigate("/1?tab=redirect", {
    history: "push",
    state: { redirected: true },
  });

  expect(redirected.status).toBe("committed");

  expect(router.url).toBe("https://example.test/1?tab=redirected");

  expect(window.location.href).toBe(router.url);

  expect(router.state).toStrictEqual({ redirected: true });

  expect(window.history.length).toBe(historyLength + 1);

  expect(window.document.querySelector("main")).toBe(node);

  await router.navigate("/1?tab=third", { history: "replace" });

  expect(bodies).toBe(1);

  expect(window.document.querySelector("main")).toBe(node);

  expect(inputs[0]!.queryParams().get("tab")).toBe("third");

  await router.navigate("/2?tab=third", { history: "replace" });

  expect(inputs[1]!.params).toStrictEqual({ id: "2" });

  expect(bodies).toBe(2);

  expect(window.document.querySelector("main")).not.toBe(node);

  expect(() => inputs[0]!.queryParams()).toThrow("disposed route");

  router.dispose();
});

test("keeps stale data when a newer navigation wins after redirected preparation starts", async () => {
  const { window, events } = browser();
  const latePrepared = deferred<PreparedRouteLoadDataV1>();
  const latePrepareStarted = deferred<void>();
  const lateRefreshReleased = deferred<void>();
  const fetches: string[] = [];
  let refreshSignal: AbortSignal | undefined;
  let redirectedFetchSignal: AbortSignal | undefined;
  let currentData: string | undefined;
  let finalCandidateResolves = 0;
  let finalTargetGuardCalls = 0;
  let finalPrepares = 0;
  let publications = 0;

  const data = (target: URL, value: string): PreparedRouteLoadDataV1 => ({
    finalUrl: target.href,
    view: "page",
    routeId: target.pathname,
    params: { id: target.pathname.slice(1) },
    querySearch: target.search,
    status: 200,
    values: [{ producingRouteId: target.pathname, value }],
  });
  const routeLoadFor = (url: URL) => {
    if (url.pathname !== "/1" && url.pathname !== "/2") return undefined;

    const routeId = url.pathname;

    return {
      view: "page" as const,
      routeId,
      actionRouteIds: [routeId],
      fetch(target: URL, signal: AbortSignal, assertCurrent: () => void) {
        assertCurrent();
        fetches.push(target.href);

        if (url.pathname === "/1" && target.search === "?tab=next") refreshSignal = signal;
        if (url.pathname === "/2") redirectedFetchSignal = signal;

        return Promise.resolve({
          requestedUrl: target.href,
          finalUrl:
            url.pathname === "/1" && target.search === "?tab=next"
              ? "https://example.test/1?tab=redirect"
              : target.href,
          httpStatus: 200,
          payload: target.search === "?tab=initial" ? "initial" : "late",
        });
      },
      async prepare(result: RouteLoadFetchResultV1, target: URL) {
        if (target.pathname === "/2" && target.search === "?tab=redirected") {
          finalPrepares++;
          latePrepareStarted.resolve(undefined);
          return latePrepared.promise;
        }

        return data(target, result.payload as string);
      },
    };
  };
  const router = new Router({
    window,
    resolve(url) {
      if (url.pathname === "/2" && url.search === "?tab=redirected") finalCandidateResolves++;

      const routeLoad = routeLoadFor(url);

      return {
        params: { id: url.pathname.slice(1) },
        guards: [
          ({ queryParams }) => {
            if (url.pathname === "/1" && queryParams.get("tab") === "redirect") {
              finalTargetGuardCalls++;
              return redirect("/2?tab=redirected");
            }

            return queryParams.get("tab") !== "denied";
          },
        ],
        ...(routeLoad ? { routeLoad } : {}),
        release() {
          if (url.pathname === "/2" && url.search === "?tab=redirected")
            lateRefreshReleased.resolve(undefined);
        },
        prepare(inputs: RouteInputs) {
          const values = routeLoadValuesForInputs(inputs);

          if (values.length) currentData = values[0]!.value as string;

          const prepared = page(window, inputs, url.pathname, events);

          return {
            ...prepared,
            prepareRouteData(
              nextValues: readonly { readonly producingRouteId: string; readonly value: unknown }[],
            ) {
              return {
                recheck() {},
                publish() {
                  currentData = nextValues[0]!.value as string;
                  publications++;
                },
                discard() {},
              };
            },
          };
        },
      };
    },
  });

  await router.navigate("/1?tab=initial", { history: "replace" });
  expect(currentData).toBe("initial");
  expect(fetches).toHaveLength(1);

  router.updateQuery("tab", "manual", { history: "replace" });
  expect(fetches).toHaveLength(1);

  const denied = await router.navigate("/1?tab=denied", { history: "push" });

  expect(denied.status).toBe("denied");
  expect(fetches).toHaveLength(1);

  const committed = await router.navigate("/1?tab=next", { history: "push" });

  expect(committed.status).toBe("committed");
  expect(currentData).toBe("initial");
  expect(fetches).toHaveLength(2);
  await latePrepareStarted.promise;
  expect(fetches).toHaveLength(3);
  expect(fetches[2]).toBe("https://example.test/2?tab=redirected");

  expect((await router.navigate("/3", { history: "push" })).status).toBe("committed");
  expect(router.url).toBe("https://example.test/3");
  expect(window.document.querySelector("main")?.textContent).toBe("/3:none");
  expect(refreshSignal?.aborted).toBe(true);
  expect(redirectedFetchSignal).toBe(refreshSignal);
  expect(redirectedFetchSignal?.aborted).toBe(true);
  latePrepared.resolve(data(new URL("https://example.test/2?tab=redirected"), "late"));
  await lateRefreshReleased.promise;

  expect(currentData).toBe("initial");
  expect(finalCandidateResolves).toBe(1);
  expect(finalTargetGuardCalls).toBe(1);
  expect(finalPrepares).toBe(1);
  expect(publications).toBe(0);

  router.dispose();
});

test("background final guard redirects retain redirect cycle protection", async () => {
  const { window, events } = browser();
  const fetches: string[] = [];
  const reported = deferred<unknown>();
  let currentData: string | undefined;
  let publications = 0;
  let prepares = 0;

  const routeLoad: NonNullable<RouteCandidate["routeLoad"]> = {
    view: "page",
    routeId: "/1",
    actionRouteIds: ["/1"],
    fetch(target, _signal, assertCurrent) {
      assertCurrent();
      fetches.push(target.href);

      return Promise.resolve({
        requestedUrl: target.href,
        finalUrl:
          target.search === "?tab=next" ? "https://example.test/1?tab=redirect" : target.href,
        httpStatus: 200,
        payload: target.search === "?tab=initial" ? "initial" : "stale",
      });
    },
    async prepare(result: RouteLoadFetchResultV1, target: URL) {
      prepares++;

      return {
        finalUrl: target.href,
        view: "page",
        routeId: "/1",
        params: { id: "1" },
        querySearch: target.search,
        status: 200,
        values: [{ producingRouteId: "/1", value: result.payload }],
      };
    },
  };
  const router = new Router({
    window,
    onError(error) {
      reported.resolve(error);
    },
    resolve(url) {
      return {
        params: { id: "1" },
        guards: [
          ({ queryParams }) =>
            queryParams.get("tab") === "redirect" ? redirect("/1?tab=next") : true,
        ],
        routeLoad,
        prepare(inputs: RouteInputs) {
          const values = routeLoadValuesForInputs(inputs);

          if (values.length) currentData = values[0]!.value as string;

          const prepared = page(window, inputs, url.pathname, events);

          return {
            ...prepared,
            prepareRouteData(
              nextValues: readonly { readonly producingRouteId: string; readonly value: unknown }[],
            ) {
              return {
                recheck() {},
                publish() {
                  currentData = nextValues[0]!.value as string;
                  publications++;
                },
                discard() {},
              };
            },
          };
        },
      };
    },
  });

  await router.navigate("/1?tab=initial", { history: "replace" });
  router.updateQuery("tab", "manual", { history: "replace" });
  expect((await router.navigate("/1?tab=next", { history: "push" })).status).toBe("committed");

  const error = await reported.promise;

  expect(error).toMatchObject({ kind: "navigation-redirect-cycle" });
  expect(fetches).toStrictEqual([
    "https://example.test/1?tab=initial",
    "https://example.test/1?tab=next",
  ]);
  expect(prepares).toBe(1);
  expect(currentData).toBe("initial");
  expect(publications).toBe(0);

  router.dispose();
});

test("fetches a final guard redirect target once under the same navigation", async () => {
  const { window, events } = browser();
  const fetches: string[] = [];
  const preparedValues: string[] = [];
  let finalGuardCalls = 0;
  let originalSignal: AbortSignal | undefined;
  let destinationSignal: AbortSignal | undefined;

  const routeLoadFor = (url: URL): NonNullable<RouteCandidate["routeLoad"]> => ({
    view: "page",
    routeId: url.pathname,
    actionRouteIds: [url.pathname],
    fetch(target, signal, assertCurrent) {
      assertCurrent();

      if (target.pathname === "/source") originalSignal = signal;
      if (target.pathname === "/destination") destinationSignal = signal;
      fetches.push(target.href);

      return Promise.resolve({
        requestedUrl: target.href,
        finalUrl:
          target.pathname === "/source"
            ? "https://example.test/http-final?tab=redirect"
            : target.href,
        httpStatus: 200,
        payload: target.pathname,
      });
    },
    async prepare(result, target) {
      return {
        finalUrl: target.href,
        view: "page",
        routeId: url.pathname,
        params: {},
        querySearch: target.search,
        status: 200,
        values: [{ producingRouteId: url.pathname, value: result.payload }],
      };
    },
  });

  const router = new Router({
    window,
    resolve(url) {
      const routeLoad = routeLoadFor(url);

      return {
        params: {},
        guards: [
          () => {
            if (url.pathname === "/http-final") {
              finalGuardCalls++;
              return redirect("/destination?tab=final");
            }

            return true;
          },
        ],
        routeLoad,
        prepare(inputs: RouteInputs) {
          const values = routeLoadValuesForInputs(inputs);

          if (values.length) preparedValues.push(values[0]!.value as string);

          return page(window, inputs, url.pathname, events);
        },
      };
    },
  });

  const historyLength = window.history.length;
  const result = await router.navigate("/source?tab=start", { history: "replace" });

  expect(result.status).toBe("committed");
  expect(router.url).toBe("https://example.test/destination?tab=final");
  expect(fetches).toStrictEqual([
    "https://example.test/source?tab=start",
    "https://example.test/destination?tab=final",
  ]);
  expect(finalGuardCalls).toBe(1);
  expect(destinationSignal).toBe(originalSignal);
  expect(window.history.length).toBe(historyLength);
  expect(preparedValues).toStrictEqual(["/destination"]);
  expect(window.document.querySelector("main")?.textContent).toBe("/destination:final");

  router.dispose();
});

test("foreground same-URI guard fragments reuse the inspected response URL", async () => {
  const { window, events } = browser();
  const fetches: string[] = [];
  const prepareTargets: string[] = [];
  const guardUrls: string[] = [];

  const routeLoadFor = (url: URL): NonNullable<RouteCandidate["routeLoad"]> => ({
    view: "page",
    routeId: url.pathname,
    actionRouteIds: [url.pathname],
    fetch(target, _signal, assertCurrent) {
      assertCurrent();
      fetches.push(target.href);

      return Promise.resolve({
        requestedUrl: target.href,
        finalUrl:
          target.pathname === "/source"
            ? "https://example.test/http-final?tab=redirect"
            : target.href,
        httpStatus: 200,
        payload: "final-value",
      });
    },
    async prepare(result, target) {
      prepareTargets.push(target.href);
      expect(target.href).toBe(result.finalUrl);

      return {
        finalUrl: target.href,
        view: "page",
        routeId: url.pathname,
        params: {},
        querySearch: target.search,
        status: 200,
        values: [{ producingRouteId: url.pathname, value: result.payload }],
      };
    },
  });

  const router = new Router({
    window,
    resolve(url) {
      return {
        params: {},
        guards: [
          ({ url: guardedUrl }) => {
            guardUrls.push(guardedUrl.href);

            if (guardedUrl.pathname === "/http-final" && guardedUrl.hash === "")
              return redirect("/http-final?tab=redirect#known");

            return true;
          },
        ],
        routeLoad: routeLoadFor(url),
        prepare(inputs: RouteInputs): PreparedRoute {
          const prepared = page(window, inputs, url.pathname, events);
          const fragment = window.document.createElement("a");

          fragment.id = "known";
          fragment.tabIndex = -1;
          const focus = fragment.focus.bind(fragment);

          fragment.focus = (options?: FocusOptions) => {
            events.push("fragment-focus");
            focus(options);
          };
          fragment.scrollIntoView = () => {
            events.push("fragment-scroll");
          };
          prepared.owners[0]!.nodes.add(fragment);
          const install = prepared.install.bind(prepared);

          return {
            ...prepared,
            install(options) {
              install(options);
              window.document.body.append(fragment);
            },
          };
        },
      };
    },
  });

  const result = await router.navigate("/source?tab=start", { history: "replace" });

  expect(result.status).toBe("committed");
  expect(router.url).toBe("https://example.test/http-final?tab=redirect#known");
  expect(fetches).toStrictEqual(["https://example.test/source?tab=start"]);
  expect(prepareTargets).toStrictEqual(["https://example.test/http-final?tab=redirect"]);
  expect(guardUrls).toStrictEqual([
    "https://example.test/source?tab=start",
    "https://example.test/http-final?tab=redirect",
    "https://example.test/http-final?tab=redirect#known",
  ]);
  expect(events).toContain("fragment-focus");
  expect(events).toContain("fragment-scroll");
  expect(window.document.activeElement?.id).toBe("known");

  router.dispose();
});

test.each(["push", "replace", "none"] as const)(
  "background same-URI guard fragments preserve %s history intent",
  async (history) => {
    const { window, events } = browser();
    const routeHost = routeDataHostFixture(window);
    const fetches: string[] = [];
    const prepareTargets: string[] = [];
    const guardUrls: string[] = [];
    const finalCandidateReleased = deferred<void>();
    let finalCandidateCreated = false;
    const routeLoad: NonNullable<RouteCandidate["routeLoad"]> = {
      view: "page",
      routeId: "/1",
      actionRouteIds: ["/1"],
      fetch(target, _signal, assertCurrent) {
        assertCurrent();
        fetches.push(target.href);

        return Promise.resolve({
          requestedUrl: target.href,
          finalUrl:
            target.search === "?tab=next" ? "https://example.test/1?tab=redirect" : target.href,
          httpStatus: 200,
          payload: { label: target.search === "?tab=initial" ? "initial" : "refreshed" },
        });
      },
      async prepare(result, target) {
        prepareTargets.push(target.href);
        expect(target.href).toBe(result.finalUrl);

        return {
          finalUrl: target.href,
          view: "page",
          routeId: "/1",
          params: { id: "1" },
          querySearch: target.search,
          status: 200,
          values: [{ producingRouteId: "/1", value: result.payload }],
        };
      },
    };
    const router = new Router({
      window,
      resolve(url) {
        const finalCandidate = url.search === "?tab=redirect" && url.hash === "";

        if (finalCandidate) finalCandidateCreated = true;

        return {
          params: { id: "1" },
          guards: [
            ({ url: guardedUrl }) => {
              guardUrls.push(guardedUrl.href);

              if (guardedUrl.search === "?tab=redirect" && guardedUrl.hash === "")
                return redirect("/1?tab=redirect#known");

              return true;
            },
          ],
          routeLoad,
          release() {
            if (finalCandidate) finalCandidateReleased.resolve(undefined);
          },
          prepare(inputs: RouteInputs): PreparedRoute {
            const prepared = routeHost.prepare("/1", inputs);
            const fragment = window.document.createElement("a");

            fragment.id = "known";
            fragment.tabIndex = -1;
            const focus = fragment.focus.bind(fragment);

            fragment.focus = (options?: FocusOptions) => {
              events.push("fragment-focus");
              focus(options);
            };
            fragment.scrollIntoView = () => {
              events.push("fragment-scroll");
            };
            prepared.owners[0]!.nodes.add(fragment);
            const install = prepared.install.bind(prepared);

            prepared.install = (options) => {
              install(options);
              window.document.body.append(fragment);
            };

            return prepared;
          },
        };
      },
    });
    let primaryError: { readonly value: unknown } | undefined;

    try {
      expect((await router.navigate("/1?tab=initial", { history: "replace" })).status).toBe(
        "committed",
      );
      await routeHost.runtime.context.scheduler.settled();

      const currentPage = routeHost.observations.find((item) => item.label === "/1")!;
      const beforeUpdate = window.history.length;
      const physicalUrlBeforeRefresh = window.location.href;

      expect((await router.navigate("/1?tab=next", { history })).status).toBe("committed");

      const afterUpdate = window.history.length;

      events.length = 0;
      await finalCandidateReleased.promise;
      await routeHost.runtime.context.scheduler.settled();

      expect(router.url).toBe("https://example.test/1?tab=redirect#known");
      expect(window.location.href).toBe(history === "none" ? physicalUrlBeforeRefresh : router.url);
      expect(window.history.length).toBe(afterUpdate);
      expect(afterUpdate).toBe(beforeUpdate + (history === "push" ? 1 : 0));
      expect(fetches).toStrictEqual([
        "https://example.test/1?tab=initial",
        "https://example.test/1?tab=next",
      ]);
      expect(prepareTargets).toStrictEqual([
        "https://example.test/1?tab=initial",
        "https://example.test/1?tab=redirect",
      ]);
      expect(guardUrls).toStrictEqual([
        "https://example.test/1?tab=initial",
        "https://example.test/1?tab=next",
        "https://example.test/1?tab=redirect",
        "https://example.test/1?tab=redirect#known",
      ]);
      expect(currentPage.read()).toBe("refreshed");
      expect(Reflect.get(currentPage.data, "/1")).toBe(currentPage.reader);
      expect(window.document.querySelector("#route-data-page")).toBe(currentPage.node);
      expect(routeHost.pageBodies.get("/1")).toBe(1);
      expect(routeHost.effects.filter((effect) => effect === "/1:refreshed")).toHaveLength(1);
      expect(events).toContain("fragment-focus");
      expect(events).toContain("fragment-scroll");
      expect(window.document.activeElement?.id).toBe("known");
    } catch (error) {
      primaryError = { value: error };
      throw error;
    } finally {
      const cleanupErrors: unknown[] = [];

      try {
        router.dispose();
      } catch (error) {
        cleanupErrors.push(error);
      }

      if (finalCandidateCreated) await finalCandidateReleased.promise;

      try {
        routeHost.host.dispose();
      } catch (error) {
        cleanupErrors.push(error);
      }

      if (cleanupErrors.length) {
        // oxlint-disable-next-line no-unsafe-finally -- After route work and owners settle, the aggregate retains the primary value even when it is falsy.
        throw new AggregateError(
          primaryError ? [primaryError.value, ...cleanupErrors] : cleanupErrors,
          "Navigation test cleanup failed",
        );
      }
    }
  },
);

test("post-Fetch guard redirects keep the existing navigation cycle limit", async () => {
  const { window, events } = browser();
  const fetches: string[] = [];
  let loaderPrepares = 0;
  let pagePrepares = 0;

  const routeLoadFor = (url: URL): NonNullable<RouteCandidate["routeLoad"]> => ({
    view: "page",
    routeId: url.pathname,
    actionRouteIds: [url.pathname],
    fetch(target, _signal, assertCurrent) {
      assertCurrent();
      fetches.push(target.href);

      return Promise.resolve({
        requestedUrl: target.href,
        finalUrl: "https://example.test/http-final",
        httpStatus: 200,
        payload: "unused",
      });
    },
    async prepare(result, target) {
      loaderPrepares++;

      return {
        finalUrl: target.href,
        view: "page",
        routeId: url.pathname,
        params: {},
        querySearch: target.search,
        status: 200,
        values: [{ producingRouteId: url.pathname, value: result.payload }],
      };
    },
  });

  const router = new Router({
    window,
    resolve(url) {
      return {
        params: {},
        guards: [() => (url.pathname === "/http-final" ? redirect("/start") : true)],
        routeLoad: routeLoadFor(url),
        prepare(inputs: RouteInputs) {
          pagePrepares++;

          return page(window, inputs, url.pathname, events);
        },
      };
    },
  });

  await expect(router.navigate("/start", { history: "push" })).rejects.toMatchObject({
    kind: "navigation-redirect-cycle",
  });

  expect(fetches).toStrictEqual(["https://example.test/start"]);
  expect(loaderPrepares).toBe(0);
  expect(pagePrepares).toBe(0);
  expect(window.location.pathname).toBe("/");

  router.dispose();
});

test("fragment-only navigation retains the route lifetime and applies native fragment presentation", async () => {
  const { window, events } = browser();
  let bodies = 0;
  let guardCalls = 0;
  let departureCalls = 0;
  const router = new Router({
    window,
    announce: (message) => events.push(`announce:${message}`),
    resolve: (url) => ({
      params: {},
      guards: [
        () => {
          guardCalls++;
          return true;
        },
      ],

      prepare(inputs) {
        bodies++;
        const prepared = page(window, inputs, url.pathname, events);
        const fragment = window.document.createElement("a");

        fragment.id = "details";
        fragment.tabIndex = -1;
        const focus = fragment.focus.bind(fragment);

        fragment.focus = (options?: FocusOptions) => {
          events.push("fragment-focus");

          focus(options);
        };
        fragment.scrollIntoView = () => {
          events.push("fragment-scroll");
        };

        prepared.owners[0]!.nodes.add(fragment);

        registerDeparture(prepared.owners[0]!, () => {
          departureCalls++;
          return true;
        });

        return {
          ...prepared,

          install(options) {
            prepared.install(options);

            window.document.body.append(fragment);
          },
        };
      },
    }),
  });

  await router.navigate("/one", { history: "replace" });

  const node = window.document.querySelector("main");
  const length = window.history.length;

  events.length = 0;

  const result = await router.navigate("/one#details", {
    history: "push",
    state: { fragment: true },
  });

  expect(result.status).toBe("committed");

  expect(router.url).toBe("https://example.test/one#details");

  expect(window.location.href).toBe("https://example.test/one#details");

  expect(window.history.length).toBe(length + 1);

  expect(router.state).toStrictEqual({ fragment: true });

  expect(window.document.querySelector("main")).toBe(node);

  expect(bodies).toBe(1);

  expect(guardCalls).toBe(2);

  expect(departureCalls).toBe(0);

  expect(events).toStrictEqual(["fragment-focus", "fragment-scroll", "announce:/one"]);

  events.length = 0;
  const cleared = await router.navigate("/one", { history: "push" });

  expect(cleared.status).toBe("committed");

  expect(router.url).toBe("https://example.test/one");

  expect(window.document.querySelector("main")).toBe(node);

  expect(bodies).toBe(1);

  expect(events).toStrictEqual(["focus:/one", "scroll", "announce:/one"]);

  router.dispose();
});

test("a superseded query-only guard leaves the current page until the newer query commits", async () => {
  const { window } = browser();
  const gate = deferred<boolean>();
  const entered = deferred<void>();
  let slowSignal!: AbortSignal;
  let bodies = 0;
  const router = new Router({
    window,
    resolve: (url) => ({
      params: { id: url.pathname.slice(1) },
      guards: [
        ({ queryParams, signal: guardSignal }) => {
          if (queryParams.get("tab") !== "slow") return true;

          slowSignal = guardSignal;

          entered.resolve();

          return gate.promise;
        },
      ],

      prepare(inputs) {
        bodies++;
        return page(window, inputs, url.pathname, []);
      },
    }),
  });

  await router.navigate("/1?tab=first", { history: "replace" });

  const node = window.document.querySelector("main");
  const length = window.history.length;
  const slow = router.navigate("/1?tab=slow", { history: "push" });

  await entered.promise;
  const fast = router.navigate("/1?tab=fast", { history: "push" });

  expect((await slow).status).toBe("cancelled");

  expect(slowSignal.aborted).toBe(true);

  expect((await fast).status).toBe("committed");

  expect(window.location.search).toBe("?tab=fast");

  expect(window.history.length).toBe(length + 1);

  expect(window.document.querySelector("main")).toBe(node);

  expect(bodies).toBe(1);

  gate.resolve(true);

  await gate.promise;

  router.dispose();
});

test("managed history state preserves null, undefined, and colliding author objects", async () => {
  const { window, events } = browser();
  const router = new Router({
    window,
    resolve: (url) => ({
      params: {},
      prepare: (inputs) => page(window, inputs, url.pathname, events),
    }),
  });
  const authorState = { __hesperiaHistory: {}, state: "author" };

  window.history.replaceState(authorState, "", "/before-startup");

  expect(router.state).toStrictEqual(authorState);

  await router.navigate("/object", { history: "replace", state: authorState });

  expect(router.state).toStrictEqual(authorState);

  await router.navigate("/undefined", { history: "replace", state: undefined });

  expect(router.state).toBeUndefined();

  await router.navigate("/null", { history: "replace", state: null });

  expect(router.state).toBeNull();

  router.dispose();
});

test("fragment guard redirects retain the requested history disposition", async () => {
  const { window, events } = browser();
  let bodies = 0;
  const router = new Router({
    window,
    resolve: (url) => ({
      params: {},
      guards: [({ url: target }) => (target.hash === "#bad" ? redirect("#details") : true)],

      prepare(inputs) {
        bodies++;
        return page(window, inputs, url.pathname, events);
      },
    }),
  });

  await router.navigate("/one", { history: "replace" });

  const node = window.document.querySelector("main");
  const length = window.history.length;
  const result = await router.navigate("/one#bad", {
    history: "push",
    state: { requested: true },
  });

  expect(result.status).toBe("committed");

  expect(router.url).toBe("https://example.test/one#details");

  expect(window.location.href).toBe("https://example.test/one#details");

  expect(window.history.length).toBe(length + 1);

  expect(router.state).toStrictEqual({ requested: true });

  expect(window.document.querySelector("main")).toBe(node);

  expect(bodies).toBe(1);

  router.dispose();
});

test("guard redirects use fresh immutable input snapshots and terminals follow installation", async () => {
  const { window, events } = browser();
  const router = new Router({
    window,
    announce: (message) => events.push(`announce:${message}`),
    resolve: (url): RouteCandidate => ({
      params: { id: url.pathname },
      guards: [
        ({ url: copy, params }) => {
          copy.pathname = "/tampered";

          expect(Object.isFrozen(params)).toBe(true);

          return url.pathname === "/start" ? redirect("/finish") : true;
        },
      ],
      prepare: (inputs) => page(window, inputs, url.pathname, events),
    }),
  });

  await router.navigate("/start", { history: "replace" });

  expect(events).toStrictEqual(["install:/finish", "focus:/finish", "scroll", "announce:/finish"]);

  expect(window.location.pathname).toBe("/finish");

  expect(window.document.title).toBe("/finish");

  expect(window.document.documentElement.lang).toBe("en");

  router.dispose();
});

test("retained layout owners survive page commits while departing page owners clean up once", async () => {
  const { window, events } = browser();
  let layout: Owner | undefined;
  let currentPage: Owner | undefined;
  const cleaned: string[] = [];
  const checked: string[] = [];
  const router = new Router({
    window,
    resolve: (url) => ({
      params: {},
      departingOwners: currentPage ? [currentPage] : [],

      prepare(inputs) {
        const fresh = page(window, inputs, url.pathname, events);

        if (!layout) {
          layout = new Owner(fresh.owners[0]!.context, null, "layout");
          layout.executingBody = false;

          layout.onCleanup(() => {
            cleaned.push("layout");
          });

          registerDeparture(layout, () => {
            checked.push("layout");

            return true;
          });

          layout.commit();
        }

        const child = fresh.owners[0]!;

        child.onCleanup(() => {
          cleaned.push(url.pathname);

          expect(inputs.queryParams().get("tab")).toBe("value");
        });

        registerDeparture(child, () => {
          checked.push(url.pathname);

          return true;
        });

        const shared = layout;

        return {
          ...fresh,
          owners: [shared, child],

          install() {
            fresh.install();

            currentPage = child;
          },

          dispose(reason, preserving) {
            if (!preserving?.has(shared)) shared.dispose(reason);

            if (!preserving?.has(child)) fresh.dispose(reason);
          },
        };
      },
    }),
  });

  await router.navigate("/first?tab=value", { history: "replace" });

  const retained = layout;

  await router.navigate("/second?tab=value", { history: "replace" });

  expect(layout).toBe(retained);

  expect(layout!.state).toBe("mounted");

  expect(cleaned).toStrictEqual(["/first"]);

  expect(checked).toStrictEqual(["/first"]);

  router.dispose();

  expect(cleaned).toStrictEqual(["/first", "layout", "/second"]);
});

test("explicit cancellation and failed preparation preserve the committed owner and history", async () => {
  const { window, events } = browser();
  const waiting = deferred<void>();
  const never = new Promise<boolean>(() => undefined);
  const failure = new Error("prepare failed");
  const router = new Router({
    window,
    resolve: (url) => ({
      params: {},
      guards: [
        () => {
          if (url.pathname === "/cancel") {
            waiting.resolve();

            return never;
          }

          return true;
        },
      ],
      prepare: (inputs) => {
        if (url.pathname === "/failure") throw failure;

        return page(window, inputs, url.pathname, events);
      },
    }),
  });

  await router.navigate("/current", { history: "replace" });

  events.length = 0;
  const candidate = router.navigate("/cancel", { history: "push" });

  await waiting.promise;

  router.cancel();

  expect((await candidate).status).toBe("cancelled");

  await expect(router.navigate("/failure", { history: "push" })).rejects.toBe(failure);

  expect(events).toStrictEqual([]);

  expect(window.location.pathname).toBe("/current");

  expect(window.document.querySelectorAll("main")).toHaveLength(1);

  expect(window.document.querySelector("main")!.textContent).toBe("/current:none");

  expect(window.document.querySelector('[role="status"]')!.textContent).toBe("/current");

  router.dispose();
});

test("link interception preserves native escape paths and releases its listener", async () => {
  const { window, events } = browser();
  let installed!: () => void;
  const committed = new Promise<void>((resolve) => {
    installed = resolve;
  });
  const router = new Router({
    window,
    resolve: (url) => ({
      params: {},

      prepare(inputs) {
        const prepared = page(window, inputs, url.pathname, events);

        return {
          ...prepared,

          install() {
            prepared.install();

            installed();
          },
        };
      },
    }),
  });
  const remove = router.listenToLinks();
  const sameOrigin = window.document.createElement("a");

  sameOrigin.href = "/next";
  sameOrigin.textContent = "next";

  window.document.body.append(sameOrigin);

  const primary = mouse(window, { bubbles: true, cancelable: true, button: 0 });

  sameOrigin.dispatchEvent(primary);

  expect(primary.defaultPrevented).toBe(true);

  await committed;

  expect(router.url).toBe("https://example.test/next");

  const external = window.document.createElement("a");

  external.href = "https://other.test/away";

  window.document.body.append(external);

  const externalClick = mouse(window, {
    bubbles: true,
    cancelable: true,
    button: 0,
  });

  external.dispatchEvent(externalClick);

  expect(externalClick.defaultPrevented).toBe(false);

  const modified = mouse(window, {
    bubbles: true,
    cancelable: true,
    button: 0,
    ctrlKey: true,
  });

  sameOrigin.dispatchEvent(modified);

  expect(modified.defaultPrevented).toBe(false);

  remove();

  const afterRemoval = mouse(window, {
    bubbles: true,
    cancelable: true,
    button: 0,
  });

  sameOrigin.dispatchEvent(afterRemoval);

  expect(afterRemoval.defaultPrevented).toBe(false);

  router.dispose();
});

test("redirect cycles and cross-origin targets fail before preparation, and disposal revokes navigation", async () => {
  const { window, events } = browser();
  const router = new Router({
    window,
    resolve: (url) => ({
      params: {},
      guards: [() => redirect(url.pathname === "/one" ? "/two" : "/one")],
      prepare: (inputs) => page(window, inputs, url.pathname, events),
    }),
  });

  await expect(router.navigate("/one", { history: "push" })).rejects.toMatchObject({
    kind: "navigation-redirect-cycle",
  });

  expect(events).toStrictEqual([]);

  expect(window.location.pathname).toBe("/");

  await expect(
    router.navigate("https://other.test/away", { history: "push" }),
  ).rejects.toMatchObject({ kind: "navigation-origin" });

  expect(events).toStrictEqual([]);

  router.dispose();

  await expect(router.navigate("/after-dispose", { history: "push" })).rejects.toMatchObject({
    kind: "disposed",
  });
});

test("cached and active alias guard redirects share one cycle transaction", async () => {
  const { window } = browser();
  let redirectCycle = false;
  const router = new Router({
    window,
    pageCacheSize: 2,
    resolve: (url) => ({
      params: {},
      guards: [() => (redirectCycle ? redirect(url.pathname === "/one" ? "/two" : "/one") : true)],

      prepare(inputs) {
        return page(window, inputs, url.pathname, [], true);
      },
    }),
  });

  await router.navigate("/one", { history: "replace" });

  await router.navigate("/two", { history: "push" });

  redirectCycle = true;

  await expect(router.navigate("/one", { history: "none" })).rejects.toMatchObject({
    kind: "navigation-redirect-cycle",
  });

  router.dispose();
});

test("history-entry cache restores a parked route instance and evicts at the configured limit", async () => {
  const { window, events } = browser();
  let bodies = 0;
  let firstNode: HTMLElement | null = null;
  const router = new Router({
    window,
    pageCacheSize: 1,
    resolve: (url, signal) => ({
      params: {},

      prepare(inputs) {
        bodies++;
        const result = page(window, inputs, url.pathname, events, true);

        if (url.pathname === "/one") firstNode = window.document.querySelector<HTMLElement>("main");

        signal.addEventListener("abort", () => result.dispose(signal.reason), { once: true });

        return result;
      },
    }),
  });

  await router.navigate("/one", { history: "replace" });

  firstNode = window.document.querySelector<HTMLElement>("main");

  await router.navigate("/two", { history: "push" });

  expect(window.document.querySelector("main")).not.toBe(firstNode);

  window.history.back();

  await router.navigate(window.location.href, { history: "none" });

  expect(window.document.querySelector("main")).toBe(firstNode);

  expect(bodies).toBe(2);

  router.dispose();
});

test("failed cached restore restores the outgoing route and keeps the cached entry retryable", async () => {
  const { window, events } = browser();
  const prepared = new Map<string, PreparedRoute>();
  const router = new Router({
    window,
    pageCacheSize: 2,
    resolve: (url) => ({
      params: {},

      prepare(inputs) {
        const result = page(window, inputs, url.pathname, events, true);

        prepared.set(url.pathname, result);

        return result;
      },
    }),
  });

  await router.navigate("/one", { history: "replace" });

  const first = prepared.get("/one")!;

  await router.navigate("/two", { history: "push" });

  const outgoing = prepared.get("/two")!;
  const outgoingOwner = outgoing.owners[0]!;
  const outgoingNode = window.document.querySelector("main");
  const restore = first.restore!;
  const failure = new Error("restore boom");

  Object.assign(first, {
    restore: () => {
      throw failure;
    },
  });

  window.history.back();

  await expect(router.navigate("/one", { history: "none" })).rejects.toBe(failure);

  expect(router.url).toBe("https://example.test/two");

  expect(window.location.href).toBe("https://example.test/one");

  expect(window.document.querySelector("main")).toBe(outgoingNode);

  expect(outgoingOwner.state).toBe("mounted");

  Object.assign(first, { restore });

  expect(await router.navigate("/one", { history: "none" })).toMatchObject({ status: "committed" });

  expect(window.document.querySelector("main")?.textContent).toContain("/one");

  router.dispose();
});

test("failed cached history traversal restores the physical and managed outgoing route once", async () => {
  const { window, events } = browser();
  const prepared = new Map<string, PreparedRoute>();
  const reported = deferred<unknown>();
  const returned = deferred<void>();
  const router = new Router({
    window,
    pageCacheSize: 2,
    onError: (error) => reported.resolve(error),
    resolve: (url) => ({
      params: {},

      prepare(inputs) {
        const result = page(window, inputs, url.pathname, events, true);

        prepared.set(url.pathname, result);

        return result;
      },
    }),
  });

  await router.navigate("/one", { history: "replace" });

  const first = prepared.get("/one")!;

  await router.navigate("/two", { history: "push" });

  const outgoing = prepared.get("/two")!;
  const outgoingOwner = outgoing.owners[0]!;
  const outgoingNode = window.document.querySelector("main");
  const failure = new Error("restore boom");

  Object.assign(first, {
    restore: () => {
      throw failure;
    },
  });

  const remove = router.installHistoryNavigation();

  const onPopState = () => {
    if (window.location.pathname === "/two") returned.resolve();
  };

  window.addEventListener("popstate", onPopState);

  window.history.back();

  expect(await reported.promise).toBe(failure);

  await returned.promise;

  expect(window.location.href).toBe("https://example.test/two");

  expect(router.url).toBe("https://example.test/two");

  expect(window.document.querySelector("main")).toBe(outgoingNode);

  expect(outgoingOwner.state).toBe("mounted");

  window.removeEventListener("popstate", onPopState);

  remove();

  router.dispose();
});

test("history traversal restores a cached same-path lifetime instead of updating the active query", async () => {
  const { window, events } = browser();
  let bodies = 0;
  const router = new Router({
    window,
    pageCacheSize: 2,
    resolve: (url, signal) => ({
      params: { id: "same" },

      prepare(inputs) {
        bodies++;
        const prepared = page(window, inputs, url.pathname, events, true);

        signal.addEventListener("abort", () => prepared.dispose(signal.reason), { once: true });

        return prepared;
      },
    }),
  });

  await router.navigate("/same?tab=first", { history: "replace" });

  const firstNode = window.document.querySelector("main");

  await router.navigate("/other?tab=other", { history: "push" });

  await router.navigate("/same?tab=second", { history: "push" });

  const secondNode = window.document.querySelector("main");

  expect(secondNode).not.toBe(firstNode);

  expect(bodies).toBe(3);

  window.history.back();

  await router.navigate(window.location.href, { history: "none" });

  window.history.back();

  await router.navigate(window.location.href, { history: "none" });

  expect(window.location.href).toBe("https://example.test/same?tab=first");

  expect(window.document.querySelector("main")).toBe(firstNode);

  expect(window.document.querySelector("main")).not.toBe(secondNode);

  expect(bodies).toBe(3);

  router.dispose();
});

test("the default cache retains five inactive pages alongside the current page", async () => {
  const { window } = browser();
  let bodies = 0;
  const router = new Router({
    window,
    resolve: (url, signal) => ({
      params: {},

      prepare(inputs) {
        bodies++;
        const prepared = page(window, inputs, url.pathname, [], true);

        signal.addEventListener("abort", () => prepared.dispose(signal.reason), { once: true });

        return prepared;
      },
    }),
  });

  await router.navigate("/0", { history: "replace" });

  for (let index = 1; index <= 6; index++) await router.navigate(`/${index}`, { history: "push" });

  expect(bodies).toBe(7);

  for (let index = 0; index < 5; index++) {
    window.history.back();

    await router.navigate(window.location.href, { history: "none" });
  }

  expect(window.location.pathname).toBe("/1");

  expect(bodies).toBe(7);

  window.history.back();

  await router.navigate(window.location.href, { history: "none" });

  expect(window.location.pathname).toBe("/0");

  expect(bodies).toBe(8);

  router.dispose();
});

test("uncached history traversal restores the recreated page's focus and scroll snapshot", async () => {
  const { window } = browser();
  const router = new Router({
    window,
    pageCacheSize: 0,
    resolve: (url, inputsSignal) => ({
      params: {},
      prepare: (inputs) => {
        const prepared = presentationPage(window, inputs, url.pathname);

        inputsSignal.addEventListener("abort", () => prepared.dispose(inputsSignal.reason), {
          once: true,
        });

        return prepared;
      },
    }),
  });

  await router.navigate("/one", { history: "replace" });

  const firstMain = window.document.querySelector("main");

  window.document.querySelector<HTMLButtonElement>("#remembered-focus")!.focus();

  window.scrollTo(11, 22);

  await router.navigate("/two", { history: "push" });

  window.history.back();

  await router.navigate(window.location.href, { history: "none" });

  expect(window.document.querySelector("main")).not.toBe(firstMain);

  expect(window.document.activeElement?.id).toBe("remembered-focus");

  expect([window.scrollX, window.scrollY]).toStrictEqual([11, 22]);

  router.dispose();
});

test("native precommit history traversal restores before the physical URL changes", async () => {
  const { window } = browser();
  const router = new Router({
    window,
    pageCacheSize: 0,
    resolve: (url) => ({
      params: {},
      prepare: (inputs) => presentationPage(window, inputs, url.pathname),
    }),
  });

  await router.navigate("/one", { history: "replace" });

  const navigation = new EventTarget() as EventTarget & {
    currentEntry: NavigationHistoryEntry;
  };
  const firstEntry = {
    key: "one",
    index: 0,
    url: "https://example.test/one",
    getState: () => null,
  } as NavigationHistoryEntry;
  const secondEntry = {
    key: "two",
    index: 1,
    url: "https://example.test/two",
    getState: () => null,
  } as NavigationHistoryEntry;

  navigation.currentEntry = firstEntry;

  function TestNavigateEvent() {}

  Object.defineProperty(TestNavigateEvent, "prototype", {
    value: { intercept() {} },
  });

  Object.defineProperty(window, "NavigateEvent", { configurable: true, value: TestNavigateEvent });

  Object.defineProperty(window, "NavigationPrecommitController", {
    configurable: true,
    value: function NavigationPrecommitController() {},
  });

  Object.defineProperty(window, "navigation", { configurable: true, value: navigation });

  const remove = router.installHistoryNavigation();

  window.document.querySelector<HTMLButtonElement>("#remembered-focus")!.focus();

  window.scrollTo(17, 27);

  navigation.currentEntry = secondEntry;

  await router.navigate("/two", { history: "push" });

  let intercepted!: NavigationInterceptOptions;
  let commit!: () => void;
  const event = new Event("navigate") as NavigateEvent;

  Object.defineProperties(event, {
    navigationType: { value: "traverse" },
    canIntercept: { value: true },
    destination: {
      value: {
        key: "one",
        index: 0,
        url: "https://example.test/one",
        sameDocument: true,
        getState: () => null,
      },
    },
    signal: { value: new AbortController().signal },
  });

  Object.defineProperty(event, "intercept", {
    value: (options: NavigationInterceptOptions) => {
      intercepted = options;
    },
  });

  navigation.dispatchEvent(event);

  await intercepted.precommitHandler!({
    addHandler(handler) {
      commit = handler;
    },

    redirect() {
      throw new Error("unexpected redirect");
    },
  } as NavigationPrecommitController);

  expect(window.location.pathname).toBe("/two");

  expect(window.document.activeElement?.id).not.toBe("remembered-focus");

  expect([window.scrollX, window.scrollY]).toStrictEqual([0, 0]);

  navigation.currentEntry = firstEntry;

  commit();

  expect(window.document.activeElement?.id).toBe("remembered-focus");

  expect([window.scrollX, window.scrollY]).toStrictEqual([17, 27]);

  remove();

  router.dispose();
});

test("ordinary replacement keeps the new navigation's default focus and scroll", async () => {
  const { window } = browser();
  const router = new Router({
    window,
    resolve: (url) => ({
      params: {},
      prepare: (inputs) => presentationPage(window, inputs, url.pathname),
    }),
  });

  await router.navigate("/one", { history: "replace" });

  window.document.querySelector<HTMLButtonElement>("#remembered-focus")!.focus();

  window.scrollTo(15, 25);

  await router.navigate("/two", { history: "replace" });

  expect(window.document.activeElement?.tagName).toBe("MAIN");

  expect([window.scrollX, window.scrollY]).toStrictEqual([0, 0]);

  router.dispose();
});

test("query-only history entries restore the earlier entry's focus and scroll snapshot", async () => {
  const { window } = browser();
  const router = new Router({
    window,
    resolve: (url) => ({
      params: {},
      prepare: (inputs) => presentationPage(window, inputs, url.pathname),
    }),
  });

  await router.navigate("/one?tab=first", { history: "replace" });

  const firstMain = window.document.querySelector("main");

  window.document.querySelector<HTMLButtonElement>("#remembered-focus")!.focus();

  window.scrollTo(13, 24);

  router.updateQuery("tab", "second", { history: "push" });

  expect(window.document.querySelector("main")).toBe(firstMain);

  window.scrollTo(31, 42);

  window.history.back();

  await router.navigate(window.location.href, { history: "none" });

  expect(window.document.querySelector("main")).toBe(firstMain);

  expect(window.location.search).toBe("?tab=first");

  expect(window.document.body.textContent).toContain("/one:first");

  expect(window.document.activeElement?.id).toBe("remembered-focus");

  expect([window.scrollX, window.scrollY]).toStrictEqual([13, 24]);

  router.dispose();
});

test("restoring a cached route checks the current outgoing owner", async () => {
  const { window, events } = browser();
  let veto = false;
  let allowDestination = true;
  let waitForDeparture = false;
  let bodies = 0;
  let completed = false;
  const departureEntered = deferred<void>();
  const departureGate = deferred<boolean>();
  let cached!: PreparedRoute;
  let current!: PreparedRoute;
  const router = new Router({
    window,
    pageCacheSize: 2,
    resolve: (url, signal) => ({
      params: {},
      guards: [
        () => {
          events.push(`guard:${url.pathname}`);

          return url.pathname !== "/two" || allowDestination;
        },
      ],

      prepare(inputs) {
        bodies++;
        const prepared = page(window, inputs, url.pathname, events, true);

        current = prepared;

        if (url.pathname === "/two") {
          cached = prepared;
          const restore = prepared.restore!;

          Object.assign(prepared, {
            restore: () => {
              events.push("restore:/two");

              restore();
            },
          });
        }

        if (url.pathname === "/three") {
          registerDeparture(current.owners[0]!, () => {
            events.push("first-check");

            return !veto;
          });

          registerDeparture(current.owners[0]!, () => {
            events.push("second-check");

            if (!waitForDeparture) return true;

            departureEntered.resolve();

            return departureGate.promise;
          });
        }

        signal.addEventListener("abort", () => prepared.dispose(signal.reason), { once: true });

        return prepared;
      },
    }),
  });

  await router.navigate("/one", { history: "replace" });

  await router.navigate("/two", { history: "push" });

  const cachedNode = window.document.querySelector("main");

  await router.navigate("/three", { history: "push" });

  const outgoingNode = window.document.querySelector("main");
  const outgoingOwner = current.owners[0]!;
  const installsBefore = events.filter((event) => event === "install:two").length;

  veto = true;

  window.history.back();

  const result = await router.navigate(window.location.href, { history: "none" });

  expect(result.status).toBe("denied");

  expect(window.document.querySelector<HTMLElement>("main")?.textContent).toContain("three");

  expect(events.filter((event) => event === "install:two")).toHaveLength(installsBefore);

  veto = false;
  allowDestination = false;
  events.length = 0;

  expect((await router.navigate(window.location.href, { history: "none" })).status).toBe("denied");

  expect(events).toStrictEqual(["guard:/two"]);

  expect(router.url).toBe("https://example.test/three");

  expect(window.document.querySelector("main")).toBe(outgoingNode);

  expect(outgoingOwner.state).toBe("mounted");

  expect(cached.owners[0]!.state).toBe("suspended");

  expect(bodies).toBe(3);

  allowDestination = true;
  waitForDeparture = true;
  events.length = 0;
  const restoration = router.navigate(window.location.href, { history: "none" }).then((result) => {
    completed = true;
    return result;
  });

  await departureEntered.promise;
  await new Promise<void>((resolve) => setImmediate(resolve));

  expect(completed).toBe(false);

  expect(events).toStrictEqual(["guard:/two", "first-check", "second-check"]);

  expect(router.url).toBe("https://example.test/three");

  expect(window.document.querySelector("main")).toBe(outgoingNode);

  expect(outgoingOwner.state).toBe("mounted");

  expect(cached.owners[0]!.state).toBe("suspended");

  expect(bodies).toBe(3);

  departureGate.resolve(true);

  expect((await restoration).status).toBe("committed");

  expect(completed).toBe(true);

  expect(window.location.href).toBe("https://example.test/two");

  expect(router.url).toBe(window.location.href);

  expect(window.document.querySelector("main")).toBe(cachedNode);

  expect(cached.owners[0]!.state).toBe("mounted");

  expect(outgoingOwner.state).toBe("suspended");

  expect(events.filter((event) => event === "restore:/two")).toHaveLength(1);

  expect(bodies).toBe(3);

  router.dispose();
});

test("cancelled loading composition restores the outgoing owner without aborting its lifetime", async () => {
  const { window, events } = browser();
  const entered = deferred<void>();
  const gate = deferred<PreparedRoute>();
  let firstNode: HTMLElement | null = null;
  const router = new Router({
    window,
    resolve: (url) => ({
      params: {},
      prepareLoading:
        url.pathname === "/slow"
          ? (inputs) => page(window, inputs, "loading", events, true)
          : undefined,

      prepare(inputs) {
        if (url.pathname === "/first") {
          const result = page(window, inputs, "first", events, true);

          firstNode = window.document.querySelector<HTMLElement>("main");
          return result;
        }

        entered.resolve();

        return gate.promise;
      },
    }),
  });

  await router.navigate("/first", { history: "replace" });

  firstNode = window.document.querySelector<HTMLElement>("main");
  const pending = router.navigate("/slow", { history: "push" });

  await entered.promise;

  expect(events).toContain("install:loading");

  router.cancel();

  expect((await pending).status).toBe("cancelled");

  expect(window.document.querySelector("main")).toBe(firstNode);

  expect(events).not.toContain("dispose:first");

  router.dispose();
});

test("query updates restore a parked active page and publish the new query", async () => {
  const { window, events } = browser();
  const entered = deferred<void>();
  const gate = deferred<PreparedRoute>();
  const router = new Router({
    window,
    resolve: (url) => ({
      params: {},
      prepareLoading:
        url.pathname === "/slow"
          ? (inputs) => page(window, inputs, "loading", events, true)
          : undefined,

      prepare(inputs) {
        if (url.pathname === "/first") return page(window, inputs, "first", events, true);

        entered.resolve();

        return gate.promise;
      },
    }),
  });

  await router.navigate("/first", { history: "replace" });

  const firstNode = window.document.querySelector("main");
  const pending = router.navigate("/slow", { history: "push" });

  await entered.promise;

  expect(events).toContain("install:loading");

  router.updateQuery("tab", "second", { history: "push" });

  expect((await pending).status).toBe("cancelled");

  expect(window.document.querySelector("main")).toBe(firstNode);

  expect(window.location.search).toBe("?tab=second");

  expect(firstNode?.textContent).toBe("first:second");

  expect(window.document.querySelector("main")?.textContent).not.toContain("loading");

  router.dispose();
});

test("disposing after explicit cancellation does not restore a parked owner", async () => {
  const { window, events } = browser();
  const entered = deferred<void>();
  const gate = deferred<PreparedRoute>();
  const router = new Router({
    window,
    resolve: (url) => ({
      params: {},
      prepareLoading:
        url.pathname === "/slow"
          ? (inputs) => page(window, inputs, "loading", events, true)
          : undefined,

      prepare(inputs) {
        if (url.pathname === "/first") return page(window, inputs, "first", events, true);

        entered.resolve();

        return gate.promise;
      },
    }),
  });

  await router.navigate("/first", { history: "replace" });

  const pending = router.navigate("/slow", { history: "push" });

  await entered.promise;

  expect(events).toContain("install:loading");

  router.cancel();

  router.dispose();

  expect((await pending).status).toBe("cancelled");

  expect(window.document.querySelector("main")).toBeNull();
});

test("superseding a loading composition keeps the outgoing page cacheable", async () => {
  const { window, events } = browser();
  const entered = deferred<void>();
  const gate = deferred<PreparedRoute>();
  const router = new Router({
    window,
    resolve: (url) => ({
      params: {},
      prepareLoading:
        url.pathname === "/slow"
          ? (inputs) => page(window, inputs, "loading", events, true)
          : undefined,

      prepare(inputs) {
        if (url.pathname === "/slow") {
          entered.resolve();

          return gate.promise;
        }

        return page(window, inputs, "fast", events, true);
      },
    }),
  });

  await router.navigate("/first", { history: "replace" });

  const slow = router.navigate("/slow", { history: "push" });

  await entered.promise;
  const fast = router.navigate("/fast", { history: "push" });

  expect((await slow).status).toBe("cancelled");

  expect((await fast).status).toBe("committed");

  expect(events).not.toContain("dispose:first");

  expect(events).toContain("dispose:loading");

  expect(events).toContain("install:fast");

  router.dispose();
});

test("history:none query continuation restores and updates the retained RouteHost Page under the original refresh", async () => {
  const { window, events } = browser();
  const routeHost = routeDataHostFixture(window);

  type RefreshGate = {
    oEntered: ReturnType<typeof deferred<void>>;
    oResponse: ReturnType<typeof deferred<RouteLoadFetchResultV1>>;
    cEntered: ReturnType<typeof deferred<void>>;
    cResponse: ReturnType<typeof deferred<RouteLoadFetchResultV1>>;
    cReturned: ReturnType<typeof deferred<void>>;
    oReturned: ReturnType<typeof deferred<void>>;
    oStarted: boolean;
    oSettled: boolean;
    cStarted: boolean;
    cSettled: boolean;
    oSignal?: AbortSignal;
    cSignal?: AbortSignal;
  };
  const makeRefreshGate = (): RefreshGate => ({
    oEntered: deferred<void>(),
    oResponse: deferred<RouteLoadFetchResultV1>(),
    cEntered: deferred<void>(),
    cResponse: deferred<RouteLoadFetchResultV1>(),
    cReturned: deferred<void>(),
    oReturned: deferred<void>(),
    oStarted: false,
    oSettled: false,
    cStarted: false,
    cSettled: false,
  });
  const refreshes: [ReturnType<typeof makeRefreshGate>, ReturnType<typeof makeRefreshGate>] = [
    makeRefreshGate(),
    makeRefreshGate(),
  ];
  const cCandidateReleases: { count: number; released: ReturnType<typeof deferred<void>> }[] = [];
  const requests: { path: string; url: string; signal: AbortSignal; candidate: number }[] = [];
  const preparedValues: { path: string; label: string }[] = [];
  const candidateInputs: { path: string; inputs: RouteInputs }[] = [];
  const loadingPrepared: string[] = [];
  const router = new Router({
    window,
    pageCacheSize: 3,
    resolve(url) {
      const path = url.pathname;
      const candidateIndex = path === "/c" ? cCandidateReleases.length : -1;
      const releaseWatch =
        candidateIndex >= 0 ? { count: 0, released: deferred<void>() } : undefined;

      if (releaseWatch) cCandidateReleases.push(releaseWatch);

      const routeLoad =
        path === "/c" || path === "/o"
          ? {
              view: "page" as const,
              routeId: path,
              actionRouteIds: [path],
              fetch(target: URL, signal: AbortSignal, assertCurrent: () => void) {
                assertCurrent();
                requests.push({ path, url: target.href, signal, candidate: candidateIndex });

                const tab = target.searchParams.get("tab");

                if (path === "/o" && tab === "ready")
                  return Promise.resolve({
                    requestedUrl: target.href,
                    finalUrl: "https://example.test/c?tab=back",
                    httpStatus: 200,
                    payload: { label: "ready" },
                  });

                if (path === "/o" && (tab === "next" || tab === "next2")) {
                  const gate = refreshes[tab === "next" ? 0 : 1];

                  gate.oSignal = signal;
                  gate.oStarted = true;
                  gate.oEntered.resolve(undefined);
                  return gate.oResponse.promise.then((result) => {
                    gate.oReturned.resolve(undefined);
                    return result;
                  });
                }

                if (path === "/c" && candidateIndex === 1) {
                  const gate = refreshes[0]!;

                  gate.cSignal = signal;
                  gate.cStarted = true;
                  gate.cEntered.resolve(undefined);
                  return gate.cResponse.promise.then((result) => {
                    gate.cReturned.resolve(undefined);
                    return result;
                  });
                }

                if (path === "/c" && candidateIndex === 3) {
                  const gate = refreshes[1]!;

                  gate.cSignal = signal;
                  gate.cStarted = true;
                  gate.cEntered.resolve(undefined);
                  return gate.cResponse.promise.then((result) => {
                    gate.cReturned.resolve(undefined);
                    return result;
                  });
                }

                const label = path === "/c" ? "stale" : tab === "source2" ? "source2" : "source";

                return Promise.resolve({
                  requestedUrl: target.href,
                  finalUrl: target.href,
                  httpStatus: 200,
                  payload: { label },
                });
              },
              async prepare(
                result: RouteLoadFetchResultV1,
                target: URL,
              ): Promise<PreparedRouteLoadDataV1> {
                const label = (result.payload as { label: string }).label;

                preparedValues.push({ path, label });
                return {
                  finalUrl: target.href,
                  view: "page",
                  routeId: path,
                  params: { path },
                  querySearch: target.search,
                  status: 200,
                  values: [{ producingRouteId: path, value: { label } }],
                };
              },
            }
          : undefined;

      return {
        params: { path },
        ...(path === "/o-final" ? { guards: [() => redirect("/c?tab=back")] } : {}),
        ...(routeLoad ? { routeLoad } : {}),
        ...(path === "/c" && candidateIndex > 0
          ? {
              prepareLoading(inputs: RouteInputs) {
                loadingPrepared.push(path);
                return page(window, inputs, "loading:" + path, events, true);
              },
            }
          : {}),
        prepare(inputs: RouteInputs) {
          candidateInputs.push({ path, inputs });
          return routeHost.prepare(path, inputs);
        },
        release() {
          if (releaseWatch) {
            releaseWatch.count++;
            releaseWatch.released.resolve(undefined);
          }
        },
      };
    },
  });

  const cUrl = "https://example.test/c?tab=back";
  const oUrl = "https://example.test/o?tab=source";
  const resolveO = (index: number, result: RouteLoadFetchResultV1): void => {
    const gate = refreshes[index]!;

    if (gate.oSettled) return;
    gate.oSettled = true;
    gate.oResponse.resolve(result);
  };
  const resolveC = (index: number, result: RouteLoadFetchResultV1): void => {
    const gate = refreshes[index]!;

    if (gate.cSettled) return;
    gate.cSettled = true;
    gate.cResponse.resolve(result);
  };
  let primaryError: { readonly value: unknown } | undefined;

  try {
    await router.navigate(cUrl, { history: "replace" });
    await routeHost.runtime.context.scheduler.settled();

    const cachedPage = routeHost.observations.find((item) => item.label === "/c")!;
    const cachedButton = window.document.querySelector<HTMLButtonElement>("button")!;

    cachedButton.click();
    await routeHost.runtime.context.scheduler.settled();
    expect(cachedButton.textContent).toBe("1");
    expect(cachedPage.read()).toBe("stale");

    await router.navigate(oUrl, { history: "push" });
    const historyLength = window.history.length;
    const firstOInputs = candidateInputs.find((item) => item.path === "/o")!.inputs;

    window.history.back();

    expect(window.location.href).toBe(cUrl);
    expect(router.url).toBe(oUrl);
    expect(window.history.length).toBe(historyLength);

    await router.navigate("/o?tab=next", { history: "none" });
    await refreshes[0]!.oEntered.promise;

    expect(window.location.href).toBe(cUrl);
    expect(router.url).toBe("https://example.test/o?tab=next");
    expect(window.history.length).toBe(historyLength);

    resolveO(0, {
      requestedUrl: "https://example.test/o?tab=next",
      finalUrl: "https://example.test/o-final?tab=via-http",
      httpStatus: 200,
      payload: { label: "unused" },
    });
    await refreshes[0]!.cEntered.promise;

    expect(window.location.href).toBe(cUrl);
    expect(router.url).toBe(cUrl);
    expect(window.document.querySelector("main")).toBe(cachedPage.node);
    expect(window.document.querySelector("main")?.textContent).toContain("/c:stale");
    expect(cachedPage.read()).toBe("stale");
    expect(Reflect.get(cachedPage.data, "/c")).toBe(cachedPage.reader);
    expect(cachedButton.textContent).toBe("1");
    expect(routeHost.pageBodies.get("/c")).toBe(1);
    expect(loadingPrepared).toStrictEqual([]);
    expect(firstOInputs.signal.aborted).toBe(true);
    expect(refreshes[0]!.oSignal).toBe(refreshes[0]!.cSignal);
    expect(refreshes[0]!.oSignal?.aborted).toBe(false);
    expect(window.history.length).toBe(historyLength);
    expect(
      requests.map((request) => new URL(request.url).pathname + new URL(request.url).search),
    ).toStrictEqual(["/c?tab=back", "/o?tab=source", "/o?tab=next", "/c?tab=back"]);

    resolveC(0, {
      requestedUrl: cUrl,
      finalUrl: cUrl,
      httpStatus: 200,
      payload: { label: "fresh" },
    });
    await cCandidateReleases[1]!.released.promise;
    await routeHost.runtime.context.scheduler.settled();

    expect(cCandidateReleases[1]!.count).toBe(1);
    expect(refreshes[0]!.cSignal?.aborted).toBe(false);
    expect(window.document.querySelector("main")).toBe(cachedPage.node);
    expect(Reflect.get(cachedPage.data, "/c")).toBe(cachedPage.reader);
    expect(cachedPage.read()).toBe("fresh");
    expect(window.document.querySelector("main")?.textContent).toContain("/c:fresh");
    expect(cachedButton.textContent).toBe("1");
    expect(routeHost.pageBodies.get("/c")).toBe(1);
    expect(routeHost.effects.filter((effect) => effect === "/c:fresh")).toHaveLength(1);
    expect(preparedValues).toContainEqual({ path: "/c", label: "fresh" });
    expect(loadingPrepared).toStrictEqual([]);
    expect(window.history.length).toBe(historyLength);

    await router.navigate("/o?tab=source-ready", { history: "push" });
    const readyHistoryLength = window.history.length;
    const readyOInputsList = candidateInputs.filter((item) => item.path === "/o");
    const readyOInputs = readyOInputsList[readyOInputsList.length - 1]!.inputs;
    const cFetchCountBeforeReady = requests.filter((request) => request.path === "/c").length;

    window.history.back();

    expect(window.location.href).toBe(cUrl);
    expect(router.url).toBe("https://example.test/o?tab=source-ready");

    await router.navigate("/o?tab=ready", { history: "none" });
    await cCandidateReleases[2]!.released.promise;
    await routeHost.runtime.context.scheduler.settled();

    expect(window.location.href).toBe(cUrl);
    expect(router.url).toBe(cUrl);
    expect(window.history.length).toBe(readyHistoryLength);
    expect(requests.filter((request) => request.path === "/c")).toHaveLength(
      cFetchCountBeforeReady,
    );
    expect(window.document.querySelector("main")).toBe(cachedPage.node);
    expect(cachedPage.read()).toBe("ready");
    expect(window.document.querySelector("main")?.textContent).toContain("/c:ready");
    expect(Reflect.get(cachedPage.data, "/c")).toBe(cachedPage.reader);
    expect(cachedButton.textContent).toBe("1");
    expect(routeHost.pageBodies.get("/c")).toBe(1);
    expect(routeHost.effects.filter((effect) => effect === "/c:ready")).toHaveLength(1);
    expect(readyOInputs.signal.aborted).toBe(true);
    expect(cCandidateReleases[2]!.count).toBe(1);
    expect(loadingPrepared).toStrictEqual([]);

    await router.navigate("/o?tab=source2", { history: "push" });
    const secondHistoryLength = window.history.length;
    const secondOInputsList = candidateInputs.filter((item) => item.path === "/o");
    const secondOInputs = secondOInputsList[secondOInputsList.length - 1]!.inputs;

    window.history.back();

    expect(window.location.href).toBe(cUrl);
    expect(router.url).toBe("https://example.test/o?tab=source2");
    expect(window.history.length).toBe(secondHistoryLength);

    await router.navigate("/o?tab=next2", { history: "none" });
    await refreshes[1]!.oEntered.promise;
    resolveO(1, {
      requestedUrl: "https://example.test/o?tab=next2",
      finalUrl: "https://example.test/o-final?tab=via-http",
      httpStatus: 200,
      payload: { label: "unused" },
    });
    await refreshes[1]!.cEntered.promise;

    expect(window.location.href).toBe(cUrl);
    expect(router.url).toBe(cUrl);
    expect(window.document.querySelector("main")).toBe(cachedPage.node);
    expect(cachedPage.read()).toBe("ready");
    expect(window.document.querySelector("main")?.textContent).toContain("/c:ready");
    expect(secondOInputs.signal.aborted).toBe(true);
    expect(refreshes[1]!.oSignal).toBe(refreshes[1]!.cSignal);
    expect(refreshes[1]!.oSignal?.aborted).toBe(false);
    expect(loadingPrepared).toStrictEqual([]);

    const preparedCountBeforeSupersession = preparedValues.length;

    expect((await router.navigate("/d?tab=winner", { history: "push" })).status).toBe("committed");

    expect(refreshes[1]!.cSignal?.aborted).toBe(true);
    expect(window.document.querySelector("main")?.textContent).toContain("/d:none");

    resolveC(1, {
      requestedUrl: cUrl,
      finalUrl: cUrl,
      httpStatus: 200,
      payload: { label: "late" },
    });
    await Promise.all([refreshes[1]!.cReturned.promise, cCandidateReleases[3]!.released.promise]);
    await routeHost.runtime.context.scheduler.settled();

    expect(cCandidateReleases[3]!.count).toBe(1);
    expect(preparedValues).toHaveLength(preparedCountBeforeSupersession);
    expect(cachedPage.read()).toBe("ready");
    expect(routeHost.effects).not.toContain("/c:late");
    expect(routeHost.pageBodies.get("/c")).toBe(1);
    expect(window.document.querySelector("main")?.textContent).toContain("/d:none");
  } catch (error) {
    primaryError = { value: error };
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];

    try {
      router.dispose();
    } catch (error) {
      cleanupErrors.push(error);
    }

    resolveO(0, {
      requestedUrl: "https://example.test/o?tab=next",
      finalUrl: "https://example.test/o-final?tab=via-http",
      httpStatus: 200,
      payload: { label: "late" },
    });
    resolveO(1, {
      requestedUrl: "https://example.test/o?tab=next2",
      finalUrl: "https://example.test/o-final?tab=via-http",
      httpStatus: 200,
      payload: { label: "late" },
    });
    resolveC(0, {
      requestedUrl: cUrl,
      finalUrl: cUrl,
      httpStatus: 200,
      payload: { label: "late" },
    });
    resolveC(1, {
      requestedUrl: cUrl,
      finalUrl: cUrl,
      httpStatus: 200,
      payload: { label: "late" },
    });

    const joins: Promise<unknown>[] = [];

    for (const gate of refreshes) {
      if (gate.oStarted) joins.push(gate.oReturned.promise);
      if (gate.cStarted) joins.push(gate.cReturned.promise);
    }

    for (const candidate of cCandidateReleases.slice(1)) joins.push(candidate.released.promise);
    await Promise.allSettled(joins);

    try {
      routeHost.host.dispose();
    } catch (error) {
      cleanupErrors.push(error);
    }

    if (cleanupErrors.length) {
      // oxlint-disable-next-line no-unsafe-finally -- After route work and owners settle, the aggregate retains the primary value even when it is falsy.
      throw new AggregateError(
        primaryError ? [primaryError.value, ...cleanupErrors] : cleanupErrors,
        "Navigation test cleanup failed",
      );
    }
  }
});

test("a superseding route discards late Loading and Fetch candidates for an ineligible cached Page", async () => {
  const { window, events } = browser();
  const routeHost = routeDataHostFixture(window);
  const oFetchEntered = deferred<void>();
  const oFetchResult = deferred<RouteLoadFetchResultV1>();
  const cFetchEntered = deferred<void>();
  const cFetchResult = deferred<RouteLoadFetchResultV1>();
  const cFetchReturned = deferred<void>();
  const oFetchReturned = deferred<void>();
  const loadingEntered = deferred<void>();
  const loadingResult = deferred<PreparedRoute>();
  const cCandidateReleased = deferred<void>();
  const requests: { path: string; url: string; signal: AbortSignal }[] = [];
  const preparedValues: string[] = [];
  const candidateInputs: { path: string; inputs: RouteInputs }[] = [];
  let lateLoading: PreparedRoute | undefined;
  let oFetchStarted = false;
  let oFetchSettled = false;
  let cFetchStarted = false;
  let cFetchSettled = false;
  let loadingStarted = false;
  let loadingSettled = false;
  let cCandidateCreated = false;
  let primaryError: { readonly value: unknown } | undefined;
  let cReleaseCount = 0;
  let loadingDisposeCount = 0;
  let enableCLoader = false;
  let refreshSignal: AbortSignal | undefined;
  let cSignal: AbortSignal | undefined;
  const router = new Router({
    window,
    pageCacheSize: 2,
    resolve(url) {
      const path = url.pathname;
      const hasCLoader = path === "/c" && enableCLoader;

      if (hasCLoader) cCandidateCreated = true;
      const routeLoad =
        path === "/o" || hasCLoader
          ? {
              view: "page" as const,
              routeId: path,
              actionRouteIds: [path],
              fetch(target: URL, signal: AbortSignal, assertCurrent: () => void) {
                assertCurrent();
                requests.push({ path, url: target.href, signal });

                if (path === "/o" && target.searchParams.get("tab") === "next") {
                  refreshSignal = signal;
                  oFetchStarted = true;
                  oFetchEntered.resolve(undefined);
                  return oFetchResult.promise.then((result) => {
                    oFetchReturned.resolve(undefined);
                    return result;
                  });
                }

                if (path === "/c") {
                  cSignal = signal;
                  cFetchStarted = true;
                  cFetchEntered.resolve(undefined);
                  return cFetchResult.promise.then((result) => {
                    cFetchReturned.resolve(undefined);
                    return result;
                  });
                }

                return Promise.resolve({
                  requestedUrl: target.href,
                  finalUrl:
                    path === "/o" && target.searchParams.get("tab") === "next"
                      ? "https://example.test/o-final?tab=via-http"
                      : target.href,
                  httpStatus: 200,
                  payload: { label: "source" },
                });
              },
              async prepare(
                result: RouteLoadFetchResultV1,
                target: URL,
              ): Promise<PreparedRouteLoadDataV1> {
                const label = (result.payload as { label: string }).label;

                preparedValues.push(label);
                return {
                  finalUrl: target.href,
                  view: "page",
                  routeId: path,
                  params: { path },
                  querySearch: target.search,
                  status: 200,
                  values: [{ producingRouteId: path, value: { label } }],
                };
              },
            }
          : undefined;

      return {
        params: { path },
        ...(path === "/o-final" ? { guards: [() => redirect("/c?tab=back")] } : {}),
        ...(routeLoad ? { routeLoad } : {}),
        ...(hasCLoader
          ? {
              prepareLoading(inputs: RouteInputs) {
                lateLoading = page(window, inputs, "late-loading", events, true);
                const disposeLoading = lateLoading.dispose.bind(lateLoading);

                Object.assign(lateLoading, {
                  dispose(reason?: unknown) {
                    loadingDisposeCount++;
                    disposeLoading(reason);
                  },
                });
                loadingStarted = true;
                loadingEntered.resolve(undefined);
                return loadingResult.promise;
              },
            }
          : {}),
        prepare(inputs: RouteInputs) {
          candidateInputs.push({ path, inputs });
          return routeHost.prepare(path, inputs);
        },
        release() {
          if (hasCLoader) {
            cReleaseCount++;
            cCandidateReleased.resolve(undefined);
          }
        },
      };
    },
  });

  const cUrl = "https://example.test/c?tab=back";
  const oUrl = "https://example.test/o?tab=source";
  const resolveLateLoading = (): void => {
    if (!loadingStarted || loadingSettled) return;
    loadingSettled = true;
    loadingResult.resolve(lateLoading!);
  };

  try {
    await router.navigate(cUrl, { history: "replace" });
    await routeHost.runtime.context.scheduler.settled();
    expect(routeHost.observations.find((item) => item.label === "/c")!.read()).toBe("none");

    await router.navigate(oUrl, { history: "push" });
    const oInputs = candidateInputs.find((item) => item.path === "/o")!.inputs;

    window.history.back();

    expect(window.location.href).toBe(cUrl);
    expect(router.url).toBe(oUrl);

    enableCLoader = true;
    await router.navigate("/o?tab=next", { history: "none" });
    await oFetchEntered.promise;
    oFetchSettled = true;
    oFetchResult.resolve({
      requestedUrl: "https://example.test/o?tab=next",
      finalUrl: "https://example.test/o-final?tab=via-http",
      httpStatus: 200,
      payload: { label: "redirected" },
    });

    await Promise.all([cFetchEntered.promise, loadingEntered.promise]);

    expect(window.location.href).toBe(cUrl);
    expect(router.url).toBe("https://example.test/o?tab=next");
    expect(
      requests.map((request) => new URL(request.url).pathname + new URL(request.url).search),
    ).toStrictEqual(["/o?tab=source", "/o?tab=next", "/c?tab=back"]);
    expect(refreshSignal).toBe(cSignal);
    expect(refreshSignal?.aborted).toBe(false);
    expect(oInputs.signal.aborted).toBe(false);
    expect(window.document.querySelector("main")?.textContent).toContain("/o:source");

    expect((await router.navigate("/d?tab=winner", { history: "push" })).status).toBe("committed");

    expect(refreshSignal?.aborted).toBe(true);
    expect(oInputs.signal.aborted).toBe(true);
    expect(window.document.querySelector("main")?.textContent).toContain("/d:none");

    cFetchSettled = true;
    cFetchResult.resolve({
      requestedUrl: cUrl,
      finalUrl: cUrl,
      httpStatus: 200,
      payload: { label: "late" },
    });
    resolveLateLoading();

    await Promise.all([cFetchReturned.promise, cCandidateReleased.promise, loadingResult.promise]);
    await routeHost.runtime.context.scheduler.settled();

    expect(cReleaseCount).toBe(1);
    expect(loadingDisposeCount).toBe(1);
    expect(preparedValues).toStrictEqual(["source"]);
    expect(window.document.querySelector("main")?.textContent).toContain("/d:none");
    expect(router.url).toBe("https://example.test/d?tab=winner");
  } catch (error) {
    primaryError = { value: error };
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];

    try {
      router.dispose();
    } catch (error) {
      cleanupErrors.push(error);
    }

    if (oFetchStarted && !oFetchSettled) {
      oFetchSettled = true;
      oFetchResult.resolve({
        requestedUrl: "https://example.test/o?tab=next",
        finalUrl: "https://example.test/o-final?tab=via-http",
        httpStatus: 200,
        payload: { label: "late" },
      });
    }

    if (cFetchStarted && !cFetchSettled) {
      cFetchSettled = true;
      cFetchResult.resolve({
        requestedUrl: cUrl,
        finalUrl: cUrl,
        httpStatus: 200,
        payload: { label: "late" },
      });
    }

    resolveLateLoading();

    const joins: Promise<unknown>[] = [];

    if (oFetchStarted) joins.push(oFetchReturned.promise);
    if (cFetchStarted) joins.push(cFetchReturned.promise);
    if (loadingStarted) joins.push(loadingResult.promise);
    if (cCandidateCreated) joins.push(cCandidateReleased.promise);
    await Promise.allSettled(joins);

    try {
      routeHost.host.dispose();
    } catch (error) {
      cleanupErrors.push(error);
    }

    if (cleanupErrors.length) {
      // oxlint-disable-next-line no-unsafe-finally -- After route work and owners settle, the aggregate retains the primary value even when it is falsy.
      throw new AggregateError(
        primaryError ? [primaryError.value, ...cleanupErrors] : cleanupErrors,
        "Navigation test cleanup failed",
      );
    }
  }
});

test("a same-URL cached history restore revalidates once when it has no prepared continuation body", async () => {
  const { window } = browser();
  const freshVisible = deferred<void>();
  const routeHost = routeDataHostFixture(window, (label, value) => {
    if (label === "/c" && value === "fresh") freshVisible.resolve(undefined);
  });
  const cFetchEntered = deferred<void>();
  const cFetchResult = deferred<RouteLoadFetchResultV1>();
  const cFetchReturned = deferred<void>();
  const requests: string[] = [];
  let cFetchCount = 0;
  let cFetchStarted = false;
  let cFetchSettled = false;
  let primaryError: { readonly value: unknown } | undefined;
  let refreshSignal: AbortSignal | undefined;
  const router = new Router({
    window,
    pageCacheSize: 2,
    resolve(url) {
      const path = url.pathname;

      return {
        params: { path },
        ...(path === "/c"
          ? {
              routeLoad: {
                view: "page" as const,
                routeId: path,
                actionRouteIds: [path],
                fetch(target: URL, signal: AbortSignal, assertCurrent: () => void) {
                  assertCurrent();
                  requests.push(target.href);
                  cFetchCount++;

                  if (cFetchCount === 2) {
                    refreshSignal = signal;
                    cFetchStarted = true;
                    cFetchEntered.resolve(undefined);
                    return cFetchResult.promise.then((result) => {
                      cFetchReturned.resolve(undefined);
                      return result;
                    });
                  }

                  return Promise.resolve({
                    requestedUrl: target.href,
                    finalUrl: target.href,
                    httpStatus: 200,
                    payload: { label: "stale" },
                  });
                },
                async prepare(
                  result: RouteLoadFetchResultV1,
                  target: URL,
                ): Promise<PreparedRouteLoadDataV1> {
                  const label = (result.payload as { label: string }).label;

                  return {
                    finalUrl: target.href,
                    view: "page",
                    routeId: path,
                    params: { path },
                    querySearch: target.search,
                    status: 200,
                    values: [{ producingRouteId: path, value: { label } }],
                  };
                },
              },
            }
          : {}),
        prepare(inputs: RouteInputs) {
          return routeHost.prepare(path, inputs);
        },
      };
    },
  });

  const cUrl = "https://example.test/c?tab=back";

  try {
    await router.navigate(cUrl, { history: "replace" });
    await routeHost.runtime.context.scheduler.settled();

    const cachedPage = routeHost.observations.find((item) => item.label === "/c")!;

    await router.navigate("/o?tab=source", { history: "push" });
    const historyLength = window.history.length;

    window.history.back();

    expect(window.location.href).toBe(cUrl);
    expect(router.url).toBe("https://example.test/o?tab=source");

    await router.navigate(cUrl, { history: "none" });
    await cFetchEntered.promise;

    expect(router.url).toBe(cUrl);
    expect(window.location.href).toBe(cUrl);
    expect(window.history.length).toBe(historyLength);
    expect(cFetchCount).toBe(2);
    expect(requests).toStrictEqual([cUrl, cUrl]);
    expect(refreshSignal?.aborted).toBe(false);
    expect(window.document.querySelector("main")).toBe(cachedPage.node);
    expect(cachedPage.read()).toBe("stale");
    expect(Reflect.get(cachedPage.data, "/c")).toBe(cachedPage.reader);
    expect(routeHost.pageBodies.get("/c")).toBe(1);

    cFetchSettled = true;
    cFetchResult.resolve({
      requestedUrl: cUrl,
      finalUrl: cUrl,
      httpStatus: 200,
      payload: { label: "fresh" },
    });
    await cFetchReturned.promise;
    await freshVisible.promise;
    await routeHost.runtime.context.scheduler.settled();

    expect(cFetchCount).toBe(2);
    expect(window.document.querySelector("main")).toBe(cachedPage.node);
    expect(Reflect.get(cachedPage.data, "/c")).toBe(cachedPage.reader);
    expect(cachedPage.read()).toBe("fresh");
    expect(routeHost.effects.filter((effect) => effect === "/c:fresh")).toHaveLength(1);
    expect(routeHost.pageBodies.get("/c")).toBe(1);
  } catch (error) {
    primaryError = { value: error };
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];

    try {
      router.dispose();
    } catch (error) {
      cleanupErrors.push(error);
    }

    if (cFetchStarted && !cFetchSettled) {
      cFetchSettled = true;
      cFetchResult.resolve({
        requestedUrl: cUrl,
        finalUrl: cUrl,
        httpStatus: 200,
        payload: { label: "late" },
      });
    }

    if (cFetchStarted) await cFetchReturned.promise;

    try {
      routeHost.host.dispose();
    } catch (error) {
      cleanupErrors.push(error);
    }

    if (cleanupErrors.length) {
      // oxlint-disable-next-line no-unsafe-finally -- After route work and owners settle, the aggregate retains the primary value even when it is falsy.
      throw new AggregateError(
        primaryError ? [primaryError.value, ...cleanupErrors] : cleanupErrors,
        "Navigation test cleanup failed",
      );
    }
  }
});

test("a failed retained-data stage restores the outgoing route and leaves the cached Page retryable", async () => {
  const { window } = browser();
  const errorReported = deferred<void>();
  const retryVisible = deferred<void>();
  const routeHost = routeDataHostFixture(window, (label, value) => {
    if (label === "/c" && value === "retry") retryVisible.resolve(undefined);
  });
  const candidateReleases: { count: number; released: ReturnType<typeof deferred<void>> }[] = [];
  const requests: string[] = [];
  const candidateInputs: { path: string; inputs: RouteInputs }[] = [];
  let cCandidates = 0;
  let cFetchCount = 0;
  let cachedPrepared: PreparedRoute | undefined;
  let stageCalls = 0;
  let stageDiscards = 0;
  let reportedError: unknown;
  let restoreStage: (() => void) | undefined;
  let primaryError: { readonly value: unknown } | undefined;
  const stageFailure = new Error("route-data stage failed");
  const router = new Router({
    window,
    pageCacheSize: 2,
    onError(error) {
      reportedError = error;
      errorReported.resolve(undefined);
    },
    resolve(url) {
      const path = url.pathname;
      const cIndex = path === "/c" ? cCandidates++ : -1;
      const releaseWatch = cIndex >= 0 ? { count: 0, released: deferred<void>() } : undefined;

      if (releaseWatch) candidateReleases.push(releaseWatch);

      const routeLoad =
        path === "/c" || path === "/o"
          ? {
              view: "page" as const,
              routeId: path,
              actionRouteIds: [path],
              fetch(target: URL, _signal: AbortSignal, assertCurrent: () => void) {
                assertCurrent();
                requests.push(target.href);
                const tab = target.searchParams.get("tab");

                if (path === "/o" && (tab === "next" || tab === "retry"))
                  return Promise.resolve({
                    requestedUrl: target.href,
                    finalUrl: "https://example.test/c?tab=back",
                    httpStatus: 200,
                    payload: { label: tab === "next" ? "stage-failure" : "retry" },
                  });

                if (path === "/c") {
                  cFetchCount++;
                  return Promise.resolve({
                    requestedUrl: target.href,
                    finalUrl: target.href,
                    httpStatus: 200,
                    payload: { label: "stale" },
                  });
                }

                return Promise.resolve({
                  requestedUrl: target.href,
                  finalUrl: target.href,
                  httpStatus: 200,
                  payload: { label: "source" },
                });
              },
              async prepare(
                result: RouteLoadFetchResultV1,
                target: URL,
              ): Promise<PreparedRouteLoadDataV1> {
                const label = (result.payload as { label: string }).label;

                return {
                  finalUrl: target.href,
                  view: "page",
                  routeId: path,
                  params: { path },
                  querySearch: target.search,
                  status: 200,
                  values: [{ producingRouteId: path, value: { label } }],
                };
              },
            }
          : undefined;

      return {
        params: { path },
        ...(routeLoad ? { routeLoad } : {}),
        prepare(inputs: RouteInputs) {
          candidateInputs.push({ path, inputs });
          const prepared = routeHost.prepare(path, inputs);

          if (path === "/c" && cIndex === 0) cachedPrepared = prepared;

          return prepared;
        },
        release() {
          if (releaseWatch) {
            releaseWatch.count++;
            releaseWatch.released.resolve(undefined);
          }
        },
      };
    },
  });

  const cUrl = "https://example.test/c?tab=back";

  try {
    await router.navigate(cUrl, { history: "replace" });
    await routeHost.runtime.context.scheduler.settled();

    const cachedPage = routeHost.observations.find((item) => item.label === "/c")!;
    const originalPrepareRouteData = cachedPrepared!.prepareRouteData!;

    cachedPrepared!.prepareRouteData = (values) => {
      stageCalls++;
      const stage = originalPrepareRouteData.call(cachedPrepared, values);

      return {
        recheck() {
          throw stageFailure;
        },
        publish() {
          stage.publish();
        },
        discard() {
          stageDiscards++;
          stage.discard();
        },
      };
    };
    restoreStage = () => {
      cachedPrepared!.prepareRouteData = originalPrepareRouteData;
    };

    await router.navigate("/o?tab=source", { history: "push" });
    const oPage = routeHost.observations.find((item) => item.label === "/o")!;
    const oInputs = candidateInputs.find((item) => item.path === "/o")!.inputs;
    const historyLength = window.history.length;

    window.history.back();

    expect(window.location.href).toBe(cUrl);
    expect(router.url).toBe("https://example.test/o?tab=source");

    await router.navigate("/o?tab=next", { history: "none" });
    await candidateReleases[1]!.released.promise;
    await errorReported.promise;
    await routeHost.runtime.context.scheduler.settled();

    expect(reportedError).toBe(stageFailure);
    expect(stageCalls).toBe(1);
    expect(stageDiscards).toBe(1);
    expect(window.location.href).toBe(cUrl);
    expect(router.url).toBe("https://example.test/o?tab=next");
    expect(window.document.querySelector("main")).toBe(oPage.node);
    expect(oInputs.signal.aborted).toBe(false);
    expect(cachedPage.read()).toBe("stale");
    expect(window.history.length).toBe(historyLength);
    expect(requests).toStrictEqual([
      cUrl,
      "https://example.test/o?tab=source",
      "https://example.test/o?tab=next",
    ]);
    expect(cFetchCount).toBe(1);

    restoreStage();
    restoreStage = undefined;

    await router.navigate("/o?tab=retry", { history: "none" });
    await candidateReleases[2]!.released.promise;
    await retryVisible.promise;
    await routeHost.runtime.context.scheduler.settled();

    expect(window.location.href).toBe(cUrl);
    expect(router.url).toBe(cUrl);
    expect(window.document.querySelector("main")).toBe(cachedPage.node);
    expect(cachedPage.read()).toBe("retry");
    expect(routeHost.pageBodies.get("/c")).toBe(1);
    expect(routeHost.effects.filter((effect) => effect === "/c:retry")).toHaveLength(1);
    expect(candidateReleases[1]!.count).toBe(1);
    expect(candidateReleases[2]!.count).toBe(1);
    expect(cFetchCount).toBe(1);
    expect(window.history.length).toBe(historyLength);
  } catch (error) {
    primaryError = { value: error };
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];

    try {
      restoreStage?.();
    } catch (error) {
      cleanupErrors.push(error);
    }

    try {
      router.dispose();
    } catch (error) {
      cleanupErrors.push(error);
    }

    await Promise.allSettled(
      candidateReleases.slice(1).map((candidate) => candidate.released.promise),
    );

    try {
      routeHost.host.dispose();
    } catch (error) {
      cleanupErrors.push(error);
    }

    if (cleanupErrors.length) {
      // oxlint-disable-next-line no-unsafe-finally -- After route work and owners settle, the aggregate retains the primary value even when it is falsy.
      throw new AggregateError(
        primaryError ? [primaryError.value, ...cleanupErrors] : cleanupErrors,
        "Navigation test cleanup failed",
      );
    }
  }
});

test("500, 404, and incompatible prepared bodies bypass retained success publication", async () => {
  const cases: {
    readonly name: string;
    readonly responseStatus: 200 | 404 | 500;
    readonly routeView: "page" | "not-found";
    readonly bodyStatus: 200 | 404 | 500;
    readonly bodyView: "page" | "not-found";
    readonly params: Readonly<Record<string, string>>;
    readonly failed: boolean;
    readonly nextValue: string;
  }[] = [
    {
      name: "500",
      responseStatus: 500,
      routeView: "page",
      bodyStatus: 500,
      bodyView: "page",
      params: { path: "/c" },
      failed: true,
      nextValue: "none",
    },
    {
      name: "404",
      responseStatus: 404,
      routeView: "not-found",
      bodyStatus: 404,
      bodyView: "not-found",
      params: { path: "/c" },
      failed: false,
      nextValue: "none",
    },
    {
      name: "incompatible",
      responseStatus: 200,
      routeView: "page",
      bodyStatus: 200,
      bodyView: "page",
      params: { path: "/other" },
      failed: false,
      nextValue: "incompatible",
    },
  ];

  for (const scenario of cases) {
    const { window } = browser();
    const routeHost = routeDataHostFixture(window);
    const candidateReleases: { count: number; released: ReturnType<typeof deferred<void>> }[] = [];
    const requests: string[] = [];
    const preparedBodies: { path: string; status: number }[] = [];
    const preparedCandidates: string[] = [];
    let cCandidates = 0;
    let primaryError: { readonly value: unknown } | undefined;
    const router = new Router({
      window,
      pageCacheSize: 2,
      resolve(url) {
        const path = url.pathname;
        const cIndex = path === "/c" ? cCandidates++ : -1;
        const releaseWatch = cIndex >= 0 ? { count: 0, released: deferred<void>() } : undefined;

        if (releaseWatch) candidateReleases.push(releaseWatch);

        const routeLoad =
          path === "/c" || path === "/o"
            ? {
                view: path === "/c" && cIndex > 0 ? scenario.routeView : ("page" as const),
                routeId: path,
                actionRouteIds: [path],
                fetch(target: URL, _signal: AbortSignal, assertCurrent: () => void) {
                  assertCurrent();
                  requests.push(target.href);

                  if (path === "/o" && target.searchParams.get("tab") === "next")
                    return Promise.resolve({
                      requestedUrl: target.href,
                      finalUrl: "https://example.test/c?tab=back",
                      httpStatus: scenario.responseStatus,
                      payload: { label: scenario.name },
                    });

                  return Promise.resolve({
                    requestedUrl: target.href,
                    finalUrl: target.href,
                    httpStatus: 200,
                    payload: { label: path === "/c" ? "stale" : "source" },
                  });
                },
                async prepare(
                  result: RouteLoadFetchResultV1,
                  target: URL,
                ): Promise<PreparedRouteLoadDataV1> {
                  const label = (result.payload as { label: string }).label;
                  const continuationBody = path === "/c" && label === scenario.name;
                  const status = continuationBody ? scenario.bodyStatus : 200;
                  const view = continuationBody ? scenario.bodyView : "page";
                  const params = continuationBody ? scenario.params : { path };

                  preparedBodies.push({ path, status });
                  return {
                    finalUrl: target.href,
                    view,
                    routeId: path,
                    params,
                    querySearch: target.search,
                    status,
                    values:
                      scenario.name === "incompatible" && continuationBody
                        ? [{ producingRouteId: path, value: { label: scenario.nextValue } }]
                        : status === 200
                          ? [{ producingRouteId: path, value: { label } }]
                          : [],
                    ...(scenario.failed && continuationBody
                      ? {
                          failure: {
                            producingRouteId: path,
                            error: new Error("loader failed"),
                          },
                        }
                      : {}),
                  };
                },
              }
            : undefined;

        return {
          params: { path },
          ...(routeLoad ? { routeLoad } : {}),
          prepare(inputs: RouteInputs) {
            preparedCandidates.push(path);
            return routeHost.prepare(path, inputs);
          },
          release() {
            if (releaseWatch) {
              releaseWatch.count++;
              releaseWatch.released.resolve(undefined);
            }
          },
        };
      },
    });

    const cUrl = "https://example.test/c?tab=back";

    try {
      await router.navigate(cUrl, { history: "replace" });
      await routeHost.runtime.context.scheduler.settled();

      const cachedPage = routeHost.observations.find((item) => item.label === "/c")!;

      await router.navigate("/o?tab=source", { history: "push" });
      const historyLength = window.history.length;

      window.history.back();

      expect(window.location.href).toBe(cUrl);
      expect(router.url).toBe("https://example.test/o?tab=source");

      await router.navigate("/o?tab=next", { history: "none" });
      await candidateReleases[1]!.released.promise;
      await routeHost.runtime.context.scheduler.settled();

      const pages = routeHost.observations.filter((item) => item.label === "/c");
      const preparedPage = pages[pages.length - 1]!;

      expect(requests).toStrictEqual([
        cUrl,
        "https://example.test/o?tab=source",
        "https://example.test/o?tab=next",
      ]);
      expect(preparedBodies).toStrictEqual([
        { path: "/c", status: 200 },
        { path: "/o", status: 200 },
        { path: "/c", status: scenario.bodyStatus },
      ]);
      expect(preparedCandidates.filter((path) => path === "/c")).toHaveLength(2);
      expect(candidateReleases[1]!.count).toBe(1);
      expect(pages).toHaveLength(2);
      expect(preparedPage.read()).toBe(scenario.nextValue);
      expect(cachedPage.read()).toBe("stale");
      expect(Reflect.get(cachedPage.data, "/c")).toBe(cachedPage.reader);
      expect(routeHost.pageBodies.get("/c")).toBe(2);
      expect(window.document.querySelector("main")?.textContent).toContain(
        "/c:" + scenario.nextValue,
      );
      expect(window.history.length).toBe(historyLength);
      expect(router.url).toBe(cUrl);
    } catch (error) {
      primaryError = { value: error };
      throw error;
    } finally {
      const cleanupErrors: unknown[] = [];

      try {
        router.dispose();
      } catch (error) {
        cleanupErrors.push(error);
      }

      await Promise.allSettled(
        candidateReleases.slice(1).map((candidate) => candidate.released.promise),
      );

      try {
        routeHost.host.dispose();
      } catch (error) {
        cleanupErrors.push(error);
      }

      if (cleanupErrors.length) {
        // oxlint-disable-next-line no-unsafe-finally -- After route work and owners settle, the aggregate retains the primary value even when it is falsy.
        throw new AggregateError(
          primaryError ? [primaryError.value, ...cleanupErrors] : cleanupErrors,
          "Navigation test cleanup failed",
        );
      }
    }
  }
});

test("navigation rejects with undefined after outgoing cleanup fails", async () => {
  const { window } = browser();
  const installed: string[] = [];
  const disposed: string[] = [];
  let failOutgoing = false;
  const router = new Router({
    window,
    pageCacheSize: 0,
    resolve: (url) => ({
      params: {},
      prepare() {
        const path = url.pathname;

        return {
          owners: [],
          install() {
            installed.push(path);
          },
          dispose() {
            disposed.push(path);

            if (path === "/first" && failOutgoing) throw undefined;
          },
        };
      },
    }),
  });

  try {
    expect((await router.navigate("/first", { history: "replace" })).status).toBe("committed");
    failOutgoing = true;

    const outcome = await router.navigate("/second", { history: "push" }).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason) => ({ status: "rejected" as const, reason }),
    );

    expect(outcome).toStrictEqual({ status: "rejected", reason: undefined });
    expect(router.url).toBe("https://example.test/second");
    expect(window.location.pathname).toBe("/second");
    expect(installed).toStrictEqual(["/first", "/second"]);
    expect(disposed).toStrictEqual(["/first"]);
  } finally {
    failOutgoing = false;
    router.dispose();
  }

  expect(disposed).toStrictEqual(["/first", "/second"]);
});

test("router disposal releases cached and active owners after either cleanup throws", async () => {
  const { window } = browser();
  const disposed: string[] = [];
  const originalPush = window.history.pushState;
  const router = new Router({
    window,
    pageCacheSize: 1,
    resolve: (url) => ({
      params: {},

      prepare() {
        const label = url.pathname;

        return {
          owners: [],

          install() {},

          park() {},

          restore() {},

          dispose() {
            disposed.push(label);

            throw new Error(`dispose:${label}`);
          },
        };
      },
    }),
  });

  await router.navigate("/one", { history: "replace" });

  await router.navigate("/two", { history: "push" });

  expect(() => router.dispose()).toThrow();

  expect(disposed.sort()).toStrictEqual(["/one", "/two"]);

  expect(window.history.pushState).toBe(originalPush);
});
