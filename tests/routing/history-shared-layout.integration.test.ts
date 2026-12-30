import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { createClient, type State } from "../../packages/hesperia/src/client.ts";
import { navigation } from "../../packages/hesperia/src/navigation.ts";
import type { RouteTableNode } from "../../packages/hesperia/src/routing/route-table.ts";
import { bootstrapApplication } from "../../packages/hesperia/src/runtime/application.ts";
import { defineComponent } from "../../packages/hesperia/src/runtime/components.ts";
import { child, element, type Rendered } from "../../packages/hesperia/src/runtime/dom.ts";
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
