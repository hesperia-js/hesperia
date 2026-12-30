import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { createClient, type State } from "../../packages/hesperia/src/client.ts";
import { navigation } from "../../packages/hesperia/src/navigation.ts";
import type { ReadonlyQueryParams, RouteGuard } from "../../packages/hesperia/src/routing/index.ts";
import type { RouteTableNode } from "../../packages/hesperia/src/routing/route-table.ts";
import { bootstrapApplication } from "../../packages/hesperia/src/runtime/application.ts";
import { defineComponent } from "../../packages/hesperia/src/runtime/components.ts";
import { child, element, text, type Rendered } from "../../packages/hesperia/src/runtime/dom.ts";
import { installHistoryCloneAdapter } from "./history-platform.ts";

// Supply physical traversal and popstate while the application owns the logical entries.
function installTraversal(window: globalThis.Window) {
  const history = window.history;
  const push = history.pushState.bind(history);
  const replace = history.replaceState.bind(history);
  let prototype = Object.getPrototypeOf(history) as object | null;
  let getter: (() => unknown) | undefined;

  while (prototype && !getter) {
    getter = Object.getOwnPropertyDescriptor(prototype, "state")?.get as
      | (() => unknown)
      | undefined;
    prototype = Object.getPrototypeOf(prototype) as object | null;
  }

  if (!getter) throw new Error("Missing physical History state");

  const readState = getter;
  const snapshot = () => ({
    url: window.location.href,
    state: structuredClone(Reflect.apply(readState, history, [])),
  });
  const rows = [snapshot()];
  let index = 0;

  history.pushState = (...args) => {
    push(...args);
    rows.splice(++index, rows.length, snapshot());
  };
  history.replaceState = (...args) => {
    replace(...args);
    rows[index] = snapshot();
  };
  history.go = (delta = 0) => {
    const next = index + delta;
    const row = rows[next];

    if (!row) throw new Error("Traversal escaped the physical stack");

    index = next;
    replace(row.state, "", row.url);

    const PopState = (window as unknown as { PopStateEvent: typeof PopStateEvent }).PopStateEvent;

    window.dispatchEvent(new PopState("popstate", { state: row.state }));
  };
}

test("fallback traversal restores each Page while the shared layout stays live", async () => {
  const browser = new Window({ url: "https://example.test/" });
  const window = browser as unknown as globalThis.Window;
  const prior = Object.getOwnPropertyDescriptor(globalThis, "window");

  try {
    Object.defineProperty(window, "navigation", { configurable: true, value: undefined });
    Object.defineProperty(globalThis, "window", { configurable: true, value: window });
    installHistoryCloneAdapter(window);
    installTraversal(window);
    window.document.documentElement.remove();

    const bodies = { layout: 0, a: 0, b: 0 };
    const effects = { layout: 0, a: 0, b: 0 };
    const cleanups = { layout: 0, a: 0, b: 0 };
    let publication!: State<number>;
    const layout = defineComponent<{ children: Rendered }>(
      (owner, props) => {
        const client = createClient(owner);

        bodies.layout++;
        publication = client.state(0);
        client.effect(() => {
          publication();
          effects.layout++;
        });
        client.cleanup(() => {
          cleanups.layout++;
        });

        return element(owner, "section", { id: "shared-layout" }, [child(owner, props.children)]);
      },
      { props: { children: { kind: "value", optional: false } } },
    );
    const page = (name: "a" | "b") =>
      defineComponent((owner) => {
        const client = createClient(owner);

        bodies[name]++;
        client.effect(() => {
          publication();
          effects[name]++;
        });
        client.cleanup(() => {
          cleanups[name]++;
        });

        return element(owner, "main", { id: name }, [name]);
      });
    const a = page("a");
    const b = page("b");
    const sibling: RouteTableNode = {
      id: "b",
      pattern: "/b",
      segments: [{ kind: "static", value: "b" }],
      files: { page: { filename: "/routes/b/+page.tsx", load: async () => b } },
      children: [],
    };
    const root: RouteTableNode = {
      id: "root",
      pattern: "/",
      segments: [],
      files: {
        layout: { filename: "/routes/+layout.tsx", load: async () => layout },
        page: { filename: "/routes/+page.tsx", load: async () => a },
      },
      children: [sibling],
    };
    const shell = defineComponent<{ children: Rendered }>((owner, props) =>
      element(owner, "html", {}, [
        element(owner, "head", {}, []),
        element(owner, "body", {}, [props.children()]),
      ]),
    );
    const app = await bootstrapApplication(window, {
      configuration: () => ({}),
      shell: () => shell,
      routes: () => ({ version: 1, root, routes: [root, sibling] }),
    });
    const flags = () => [navigation.canGoBack, navigation.canGoForward];
    const publish = async (active: "a" | "b") => {
      const before = { ...effects };

      publication.update((value) => value + 1);
      await app.settled();
      expect(effects).toStrictEqual({
        layout: before.layout + 1,
        a: before.a + Number(active === "a"),
        b: before.b + Number(active === "b"),
      });
    };

    try {
      await app.settled();
      const frame = window.document.querySelector("#shared-layout");
      const first = window.document.querySelector("#a");

      expect(frame).not.toBeNull();
      expect(frame?.contains(first)).toBe(true);
      expect(first).not.toBeNull();
      expect(flags()).toStrictEqual([false, false]);
      await publish("a");
      await navigation.navigate("/b").finished;
      await app.settled();

      const second = window.document.querySelector("#b");

      expect(second).not.toBeNull();
      expect(frame?.contains(second)).toBe(true);
      expect(window.document.querySelector("#shared-layout")).toBe(frame);
      expect(first!.isConnected).toBe(false);
      expect(flags()).toStrictEqual([true, false]);
      await publish("b");
      await navigation.back().finished;
      await app.settled();
      expect(window.document.querySelector("#shared-layout")).toBe(frame);
      expect(window.document.querySelector("#a")).toBe(first);
      expect(second!.isConnected).toBe(false);
      expect(flags()).toStrictEqual([false, true]);
      await publish("a");
      await navigation.forward().finished;
      await app.settled();
      expect(window.document.querySelector("#shared-layout")).toBe(frame);
      expect(window.document.querySelector("#b")).toBe(second);
      expect(first!.isConnected).toBe(false);
      expect(flags()).toStrictEqual([true, false]);
      await publish("b");
      expect(bodies).toStrictEqual({ layout: 1, a: 1, b: 1 });
      expect(cleanups).toStrictEqual({ layout: 0, a: 0, b: 0 });
    } finally {
      await app.dispose();
    }

    expect(cleanups).toStrictEqual({ layout: 1, a: 1, b: 1 });
  } finally {
    if (prior) Object.defineProperty(globalThis, "window", prior);
    else Reflect.deleteProperty(globalThis, "window");

    browser.close();
  }
});

test("fallback traversal keeps first query values through a veto and a branch", async () => {
  const route = (path: string, tab: string) => {
    const params = new URLSearchParams({ tab });

    // Exercise the indexed getter after 32 reads on a snapshot with at least 32 pairs.
    for (let index = 0; index < 30; index++) params.append("pad", String(index));

    params.append("tab", "later");

    return `${path}?${params.toString()}`;
  };
  const browser = new Window({ url: new URL(route("/", "one"), "https://example.test").href });
  const window = browser as unknown as globalThis.Window;
  const prior = Object.getOwnPropertyDescriptor(globalThis, "window");

  try {
    Object.defineProperty(window, "navigation", { configurable: true, value: undefined });
    Object.defineProperty(globalThis, "window", { configurable: true, value: window });
    installHistoryCloneAdapter(window);
    installTraversal(window);
    window.document.documentElement.remove();

    const cleanups = { layout: 0, a: 0, b: 0 };
    const layout = defineComponent<{ children: Rendered }>(
      (owner, props) => {
        createClient(owner).cleanup(() => {
          cleanups.layout++;
        });

        return element(owner, "section", {}, [child(owner, props.children)]);
      },
      { props: { children: { kind: "value", optional: false } } },
    );
    let read!: () => ReadonlyQueryParams;
    const page = (name: "a" | "b") =>
      defineComponent<{ queryParams: ReadonlyQueryParams }>(
        (owner, props) => {
          if (name === "a") read = props.queryParams;

          createClient(owner).cleanup(() => {
            cleanups[name]++;
          });

          return element(owner, "main", { id: name }, [
            text(owner, () => props.queryParams().get("tab")),
          ]);
        },
        { props: { queryParams: { kind: "plain", optional: false } } },
      );
    const a = page("a");
    const b = page("b");
    const sibling: RouteTableNode = {
      id: "b",
      pattern: "/b",
      segments: [{ kind: "static", value: "b" }],
      files: { page: { filename: "/routes/b/+page.tsx", load: async () => b } },
      children: [],
    };
    let rejected: ReadonlyQueryParams | undefined;
    const guard: RouteGuard = ({ queryParams }) => {
      if (queryParams.get("tab") !== "blocked") return true;

      rejected = queryParams;
      return false;
    };
    const root: RouteTableNode = {
      id: "root",
      pattern: "/",
      segments: [],
      files: {
        guard: { filename: "/routes/+guard.ts", load: async () => guard },
        layout: { filename: "/routes/+layout.tsx", load: async () => layout },
        page: { filename: "/routes/+page.tsx", load: async () => a },
      },
      children: [sibling],
    };
    const shell = defineComponent<{ children: Rendered }>((owner, props) =>
      element(owner, "html", {}, [
        element(owner, "head", {}, []),
        element(owner, "body", {}, [props.children()]),
      ]),
    );
    const app = await bootstrapApplication(window, {
      configuration: () => ({}),
      shell: () => shell,
      routes: () => ({ version: 1, root, routes: [root, sibling] }),
    });

    try {
      await app.settled();

      const frame = window.document.querySelector("section");
      const first = window.document.querySelector("#a");
      const original = read();
      const checkPage = (tab: string, back: boolean, forward: boolean) => {
        const snapshot = read();

        expect(window.document.querySelector("section")).toBe(frame);
        expect(window.document.querySelector("#a")).toBe(first);
        expect(first?.textContent).toBe(tab);
        expect(window.document.querySelector("#b")).toBeNull();
        expect([navigation.canGoBack, navigation.canGoForward]).toStrictEqual([back, forward]);
        expect(snapshot.size).toBe(32);

        for (let index = 0; index < 34; index++) expect(snapshot.get("tab")).toBe(tab);

        expect(snapshot.getAll("tab")).toStrictEqual([tab, "later"]);
      };

      expect(frame?.contains(first)).toBe(true);
      checkPage("one", false, false);
      await navigation.navigate(route("/", "two")).finished;
      await app.settled();
      checkPage("two", true, false);

      const alias = read();

      expect(alias).not.toBe(original);
      await navigation.navigate(route("/b", "other")).finished;
      await app.settled();

      const other = window.document.querySelector("#b");

      expect(window.document.querySelector("section")).toBe(frame);
      expect(other?.textContent).toBe("other");
      expect(first!.isConnected).toBe(false);
      await navigation.back().finished;
      await app.settled();
      checkPage("two", true, true);
      await navigation.back().finished;
      await app.settled();
      checkPage("one", false, true);
      await navigation.forward().finished;
      await app.settled();
      checkPage("two", true, true);

      const before = read();
      const url = window.location.href;
      const denied = navigation.navigate(route("/", "blocked"));
      const [committed, finished] = await Promise.all([
        denied.committed.catch((error: unknown) => error),
        denied.finished.catch((error: unknown) => error),
      ]);

      expect(committed).toMatchObject({ name: "AbortError" });
      expect(finished).toBe(committed);
      await app.settled();
      expect(window.location.href).toBe(url);
      expect(rejected?.getAll("tab")).toStrictEqual(["blocked", "later"]);
      expect(read()).toBe(before);
      checkPage("two", true, true);
      await navigation.navigate(route("/", "branch")).finished;
      await app.settled();
      checkPage("branch", true, false);
      expect(window.location.href).toBe(new URL(route("/", "branch"), url).href);
      expect(other!.isConnected).toBe(false);
      expect(original.get("tab")).toBe("one");
      expect(alias.get("tab")).toBe("two");
      expect(original.getAll("tab")).toStrictEqual(["one", "later"]);
      expect(alias.getAll("tab")).toStrictEqual(["two", "later"]);
      expect(cleanups.layout).toBe(0);
      expect(cleanups.a).toBe(0);
    } finally {
      await app.dispose();
    }

    expect(cleanups).toStrictEqual({ layout: 1, a: 1, b: 1 });
  } finally {
    if (prior) Object.defineProperty(globalThis, "window", prior);
    else Reflect.deleteProperty(globalThis, "window");

    browser.close();
  }
});
