import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { Signal } from "aeolia";
import { createClient, type State } from "../../packages/hesperia/src/client.ts";
import {
  child,
  component,
  defineComponent,
  dynamic,
  element,
  mount,
  text,
} from "../../packages/hesperia/src/runtime/dom.ts";
import {
  Owner,
  registerOwnerResourceLifecycle,
} from "../../packages/hesperia/src/runtime/owner.ts";

const windows: Window[] = [];

afterEach(() => {
  for (const window of windows.splice(0)) window.close();
});

function container(): Element {
  const window = new Window();

  windows.push(window);

  return window.document.body as unknown as Element;
}

describe("browser component lifetimes", () => {
  test("stops remaining commit callbacks after a component is disposed", () => {
    const target = container();
    const calls: string[] = [];
    const Child = defineComponent((owner) => {
      owner.onCommit(() => {
        calls.push("dispose");
        owner.dispose();
      });

      owner.onCommit(() => calls.push("late"));

      return element(owner, "span");
    });
    const App = defineComponent((owner) => component(owner, Child, {}));
    const app = mount(target, App, {});

    try {
      expect(calls).toStrictEqual(["dispose"]);
      expect(target.querySelector("span")).toBeNull();
    } finally {
      app.dispose();
    }
  });

  test("removing one resource lifecycle during resume does not skip the next", () => {
    const target = container();
    const resumed: string[] = [];
    let root!: Owner;
    const App = defineComponent((owner) => {
      root = owner;
      let unregisterFirst!: () => void;

      unregisterFirst = registerOwnerResourceLifecycle(owner, {
        suspended() {},

        resumed() {
          resumed.push("first");

          unregisterFirst();
        },
      });

      registerOwnerResourceLifecycle(owner, {
        suspended() {},

        resumed() {
          resumed.push("second");
        },
      });

      return null;
    });
    const app = mount(target, App, {});

    try {
      root.suspend();

      root.resume();

      expect(resumed).toStrictEqual(["first", "second"]);

      root.suspend();

      root.resume();

      expect(resumed).toStrictEqual(["first", "second", "second"]);
    } finally {
      app.dispose();
    }
  });

  test("compiler-declared plain page parameters retain the immutable route input object", () => {
    const target = container();
    const params = Object.freeze({ id: "42" });
    let received: unknown;
    const Page = defineComponent<{ params: { readonly id: string } }>(
      (owner, props) => {
        received = props.params;
        return text(owner, () => (props.params as unknown as typeof params).id);
      },
      { props: { params: { kind: "plain", optional: false } } },
    );
    const app = mount(target, Page, { params });

    expect(received).toBe(params);

    expect(target.textContent).toBe("42");

    app.dispose();
  });

  test("native fragment child expressions retain and remove their complete inserted range", () => {
    const target = container();
    let value!: State<Node | undefined>;
    const fragment = target.ownerDocument.createDocumentFragment();
    const first = target.ownerDocument.createElement("i");
    const second = target.ownerDocument.createElement("b");

    fragment.append(first, second);

    const App = defineComponent((owner) => {
      value = createClient(owner).state<Node | undefined>(fragment);
      return child(owner, value);
    });
    const app = mount(target, App, {});

    expect([...target.children]).toStrictEqual([first, second]);

    value.set(undefined);

    expect(target.children.length).toBe(0);

    const later = target.ownerDocument.createDocumentFragment();

    later.append(first, second);

    value.set(later);

    expect([...target.children]).toStrictEqual([first, second]);

    app.dispose();

    expect(target.childNodes.length).toBe(0);
  });

  test("disposing a primitive root removes its owned text", async () => {
    const target = container();
    const App = defineComponent(() => "hello");
    const app = mount(target, App, {});

    expect(target.textContent).toBe("hello");

    await app.settled();

    app.dispose();

    expect(target.textContent).toBe("");
  });

  test("bound native movement preserves identity and continued removal faults", async () => {
    const target = container();
    const errors: unknown[] = [];
    let read!: () => HTMLInputElement;
    let input!: HTMLInputElement;
    const App = defineComponent((owner) => {
      const client = createClient(owner);
      const bind = client.bind<HTMLInputElement>();

      read = bind;
      input = element(owner, "input", { bind });
      return element(owner, "section", {}, [input, element(owner, "aside")]);
    });
    const app = mount(target, App, {}, { onError: (error) => errors.push(error) });

    await app.settled();

    target.querySelector("aside")!.appendChild(input);

    input.remove();

    target.querySelector("section")!.appendChild(input);

    await windows.at(-1)!.happyDOM.whenAsyncComplete();

    expect(read()).toBe(input);

    expect(errors).toStrictEqual([]);

    input.remove();

    await windows.at(-1)!.happyDOM.whenAsyncComplete();

    expect(errors).toHaveLength(1);

    expect((errors[0] as Error).message).toContain("removed from its rendered tree");

    expect(() => read()).toThrow("no live target");

    app.dispose();
  });

  test("a duplicate target faults before the second attachment can replace the first", () => {
    const App = defineComponent((owner) => {
      const bind = createClient(owner).bind<HTMLInputElement>();

      return [element(owner, "input", { bind }), element(owner, "input", { bind })];
    });

    expect(() => mount(container(), App, {})).toThrow("multiple live targets");
  });

  test("native child expressions preserve the original element and namespaced events update DOM", async () => {
    const target = container();
    let input!: HTMLInputElement;
    const App = defineComponent((owner) => {
      const client = createClient(owner);
      const count = client.state(0);

      input = element(owner, "input");
      return element(owner, "section", {}, [
        child(owner, () => input),
        element(owner, "button", { "on:click": () => count.update((n) => n + 1) }, [
          text(owner, count),
        ]),
      ]);
    });
    const app = mount(target, App, {});

    expect(target.querySelector("input")).toBe(input);

    target.querySelector("button")!.click();

    expect(target.querySelector("button")!.textContent).toBe("1");

    await app.settled();

    app.dispose();
  });

  test("an effect's own read-then-write survives tracking and runs at the next pass", async () => {
    const values: number[] = [];
    const App = defineComponent((owner) => {
      const client = createClient(owner);
      const count = client.state(0);

      client.effect(() => {
        const value = count();

        values.push(value);

        if (value < 2) count.set(value + 1);
      });

      return text(owner, count);
    });
    const app = mount(container(), App, {});

    await app.settled();

    expect(values).toStrictEqual([0, 1, 2]);

    app.dispose();
  });

  test("computed equality skips effects and dynamic dependencies detach abandoned branches", async () => {
    let choose!: State<boolean>;
    let left!: State<number>;
    let right!: State<number>;
    const seen: number[] = [];
    const App = defineComponent((owner) => {
      const client = createClient(owner);

      choose = client.state(true);
      left = client.state(1);
      right = client.state(10);
      const selected = client.derived(() => (choose() ? left() % 2 : right() % 2));

      client.effect(() => {
        seen.push(selected());
      });

      return text(owner, selected);
    });
    const app = mount(container(), App, {});

    await app.settled();

    left.set(3);

    await app.settled();

    expect(seen).toStrictEqual([1]);

    choose.set(false);

    await app.settled();

    expect(seen).toStrictEqual([1, 0]);

    left.set(4);

    await app.settled();

    expect(seen).toStrictEqual([1, 0]);

    right.set(11);

    await app.settled();

    expect(seen).toStrictEqual([1, 0, 1]);

    app.dispose();
  });

  test("each independent write updates the same native nodes before returning", async () => {
    const target = container();
    let count!: State<number>;
    const seen: string[] = [];
    const App = defineComponent((owner) => {
      const client = createClient(owner);

      count = client.state(0);
      const output = element(owner, "output", { title: dynamic(() => `Count ${count()}`) }, [
        text(owner, count),
      ]);

      client.effect(() => {
        count();

        seen.push(output.textContent!);
      });

      return output;
    });
    const app = mount(target, App, {});
    const output = target.firstChild;

    expect(output?.textContent).toBe("0");

    expect(seen).toStrictEqual([]);

    count.set(1);

    expect(target.firstChild).toBe(output);

    expect(output?.textContent).toBe("1");

    count.set(2);

    expect(output?.textContent).toBe("2");

    expect((output as Element).getAttribute("title")).toBe("Count 2");

    await app.settled();

    expect(seen).toStrictEqual(["2"]);

    app.dispose();

    expect(target.childNodes.length).toBe(0);

    expect(() => count.set(3)).toThrow("no longer active");
  });

  test("descendant effects finish each branch before parents and preserve own registration order", async () => {
    const events: string[] = [];
    const Leaf = defineComponent<{ name: string }>((owner, props) => {
      createClient(owner).effect(() => {
        events.push(props.name());
      });

      return element(owner, "span");
    });
    const Branch = defineComponent<{ name: string }>((owner, props) => {
      createClient(owner).effect(() => {
        events.push(props.name());
      });

      return component(owner, Leaf, { name: `${props.name()}Child` });
    });
    const App = defineComponent((owner) => {
      const client = createClient(owner);

      client.effect(() => {
        events.push("App1");
      });

      client.effect(() => {
        events.push("App2");
      });

      return [
        component(owner, Branch, { name: "Left" }),
        component(owner, Branch, { name: "Right" }),
      ];
    });
    const app = mount(container(), App, {});

    await app.settled();

    expect(events).toStrictEqual(["LeftChild", "Left", "RightChild", "Right", "App1", "App2"]);

    app.dispose();
  });

  test("a child's published interface is available to parent effects and retained methods revoke", async () => {
    const events: string[] = [];
    let saved!: () => void;
    const Child = defineComponent<{ bind: { sayHi(): void } }>((owner, props) => {
      createClient(owner).effect(() => {
        props.bind.set(
          Object.freeze({
            sayHi: () => {
              events.push("hi");
            },
          }),
        );
      });

      return element(owner, "span");
    });
    const App = defineComponent((owner) => {
      const client = createClient(owner);
      const bind = client.bind<{ sayHi(): void }>();

      client.effect(() => {
        saved = bind().sayHi;

        saved();
      });

      return component(owner, Child, { bind });
    });
    const app = mount(container(), App, {});

    await app.settled();

    expect(events).toStrictEqual(["hi"]);

    app.dispose();

    expect(() => saved()).toThrow("destroyed");
  });

  test("an unread required binding faults after first effects and body reads fault immediately", async () => {
    const errors: unknown[] = [];
    const Missing = defineComponent((owner) => {
      createClient(owner).bind<Element>();

      return element(owner, "span");
    });
    const app = mount(container(), Missing, {}, { onError: (error) => errors.push(error) });

    await app.settled();

    expect(errors).toHaveLength(1);

    expect((errors[0] as Error).message).toContain("did not publish");

    app.dispose();

    const Invalid = defineComponent((owner) => createClient(owner).bind<Element>()());

    expect(() => mount(container(), Invalid, {})).toThrow("component body");
  });

  test("cleanup runs parent first, in reverse order, and continues after failures", async () => {
    const order: string[] = [];
    const errors: unknown[] = [];
    const Child = defineComponent((owner) => {
      const client = createClient(owner);

      client.cleanup(() => {
        order.push("child");
      });

      return element(owner, "span");
    });
    const App = defineComponent((owner) => {
      const client = createClient(owner);

      client.cleanup(() => {
        order.push("parent first");
      });

      client.cleanup(() => {
        order.push("parent last");

        throw new Error("cleanup failure");
      });

      return component(owner, Child, {});
    });
    const app = mount(container(), App, {}, { onError: (error) => errors.push(error) });

    await app.settled();

    app.disposeSync();

    app.disposeSync();

    expect(order).toStrictEqual(["parent last", "parent first", "child"]);

    expect(errors).toHaveLength(1);

    expect(errors[0]).toBeInstanceOf(AggregateError);
  });

  test("cleanup cannot write raw Aeolia signals", async () => {
    const errors: unknown[] = [];
    const raw = new Signal.State(0);
    const App = defineComponent((owner) => {
      createClient(owner).cleanup(() => {
        raw.set(1);
      });

      return element(owner, "span");
    });
    const app = mount(container(), App, {}, { onError: (error) => errors.push(error) });

    await app.settled();

    app.disposeSync();

    expect(raw.get()).toBe(0);

    expect(errors).toHaveLength(1);
  });

  test("disposal revokes immediately and joins cleanup before reporting its original failure", async () => {
    const target = container();
    const errors: unknown[] = [];
    const failure = new Error("cleanup failed");
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let state!: State<number>;
    const App = defineComponent((owner) => {
      const client = createClient(owner);

      state = client.state(0);
      client.cleanup(() => pending);
      client.cleanup(() => {
        throw failure;
      });
      return element(owner, "span");
    });
    const app = mount(target, App, {}, { onError: (error) => errors.push(error) });

    await app.settled();

    const disposal = app.dispose();
    const result = disposal.then(
      () => undefined,
      (error: unknown) => error,
    );

    try {
      expect(app.dispose()).toBe(disposal);
      expect(target.childNodes.length).toBe(0);
      expect(() => state.set(1)).toThrow();
      expect(await Promise.race([result, Promise.resolve("pending")])).toBe("pending");
      expect(errors).toStrictEqual([]);
    } finally {
      release();
    }

    const error = await result;

    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toStrictEqual([failure]);
    expect(errors).toStrictEqual([]);
  });

  test("cleanup observation does not assimilate an arbitrary thenable", async () => {
    let reads = 0;
    // The rejected cleanup object deliberately exposes a thenable getter.
    // oxlint-disable-next-line unicorn/no-thenable
    const thenable = Object.defineProperty({}, "then", {
      get() {
        reads++;
        throw new Error("then must not be read");
      },
    });
    const App = defineComponent((owner) => {
      createClient(owner).cleanup(() => thenable);
      return null;
    });
    const app = mount(container(), App, {});
    const result = await app.dispose().then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(reads).toBe(0);
    expect(result).toBeInstanceOf(AggregateError);
    const failure = (result as AggregateError).errors[0];

    expect(failure).toMatchObject({ kind: "cleanup-observation", incomplete: true });
    expect(failure.cause).toBeInstanceOf(TypeError);
  });

  test("cleanup cannot wait for its own mounted application disposal", async () => {
    let app!: ReturnType<typeof mount>;
    const App = defineComponent((owner) => {
      createClient(owner).cleanup(() => app.dispose());
      return null;
    });

    app = mount(container(), App, {});

    const result = await app.dispose().then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(result).toBeInstanceOf(AggregateError);
    expect((result as AggregateError).errors[0]).toMatchObject({
      kind: "cleanup-retirement-cycle",
      incomplete: true,
    });
  });

  test("disposeSync reports incomplete cleanups even without a thrown callback", async () => {
    const reports: unknown[] = [];
    let app!: ReturnType<typeof mount>;
    const App = defineComponent((owner) => {
      const client = createClient(owner);

      client.cleanup(() => app.dispose());

      client.cleanup(() => ({}));

      return null;
    });

    app = mount(container(), App, {}, { onError: (error) => reports.push(error) });

    app.disposeSync();

    expect(reports).toHaveLength(1);

    const immediate = (reports[0] as AggregateError).errors;

    expect(immediate).toHaveLength(2);

    expect(immediate[0]).toMatchObject({ kind: "cleanup-observation", incomplete: true });

    expect(immediate[1]).toMatchObject({ kind: "cleanup-retirement-cycle", incomplete: true });

    const joined = await app.dispose().catch((error: AggregateError) => error);

    expect(joined).toBeInstanceOf(AggregateError);

    expect((joined as AggregateError).errors).toStrictEqual(immediate);

    expect(reports).toHaveLength(1);
  });

  test("a nested child disposal preserves its parent's earlier cleanup slot", async () => {
    const reports: unknown[] = [];
    const outer = new Error("outer");
    const nested = new Error("nested");
    const later = new Error("async");
    let childOwner!: Owner;
    const Child = defineComponent((owner) => {
      childOwner = owner;

      createClient(owner).cleanup(() => {
        throw nested;
      });

      return null;
    });
    const App = defineComponent((owner) => {
      const client = createClient(owner);

      client.cleanup(() => Promise.reject(later));

      client.cleanup(() => {
        childOwner.disposeSync();

        throw outer;
      });

      return component(owner, Child, {});
    });
    const app = mount(container(), App, {}, { onError: (error) => reports.push(error) });

    app.disposeSync();

    expect(reports).toHaveLength(1);

    expect((reports[0] as AggregateError).errors).toStrictEqual([outer, nested]);

    const joined = await app.dispose().catch((error: AggregateError) => error);

    expect((joined as AggregateError).errors).toStrictEqual([outer, nested, later]);

    expect(reports).toHaveLength(2);

    expect((reports[1] as AggregateError).errors).toStrictEqual([later]);
  });

  test("joins a reparented pending cleanup once during ancestor registration", async () => {
    for (const move of [false, true]) {
      const failure = new Error("child cleanup");
      const observations: { registeringParent: boolean; wasSibling: boolean; moved: boolean }[] =
        [];
      let parent!: Owner;
      let left!: Owner;
      let right!: Owner;
      let boundLeft: Promise<void> | undefined;
      let rightDisposal: Promise<void> | undefined;
      let parentDisposal: Promise<void> | undefined;
      let registeringParent = false;

      const App = defineComponent((owner) => {
        parent = owner;
        left = new Owner(owner.context, owner, "left");
        right = new Owner(owner.context, owner, "right");

        left.onCleanup(() => {
          const disposal = left.dispose();

          boundLeft = disposal;

          Object.defineProperty(disposal, "constructor", {
            configurable: true,

            get() {
              Reflect.deleteProperty(disposal, "constructor");

              const wasSibling = right.parent === parent;

              if (move) right.reparent(left);

              observations.push({ registeringParent, wasSibling, moved: right.parent === left });

              return Promise;
            },
          });

          rightDisposal = right.dispose();

          if (move) return rightDisposal;

          throw failure;
        });

        right.onCleanup(() => {
          parent.suspend();
          parent.resume();
          right.suspend();

          registeringParent = true;

          try {
            parentDisposal = parent.dispose();
          } finally {
            registeringParent = false;
          }

          throw failure;
        });

        return null;
      });
      const app = mount(container(), App, {});
      let retirementObserved = false;

      try {
        await app.settled();

        expect(parent.children.length).toBe(2);
        expect(parent.children[0] === left && parent.children[1] === right).toBe(true);
        expect([parent.state, left.state, right.state]).toStrictEqual([
          "mounted",
          "mounted",
          "mounted",
        ]);

        const leftDisposal = left.dispose();
        const appDisposal = app.dispose();
        const [leftResult, rightResult, parentResult, appResult] = await Promise.allSettled([
          leftDisposal,
          rightDisposal,
          parentDisposal,
          appDisposal,
        ]);

        retirementObserved = true;

        expect(boundLeft === leftDisposal).toBe(true);
        expect(appDisposal === parentDisposal).toBe(true);

        if (appResult.status !== "rejected" || parentResult.status !== "rejected")
          throw new Error("Expected the mounted application to join its rejected retirement");

        expect(appResult.reason === parentResult.reason).toBe(true);
        expect(observations).toStrictEqual([
          { registeringParent: true, wasSibling: true, moved: move },
        ]);
        expect(right.parent === (move ? left : parent)).toBe(true);
        expect([left.state, right.state, parent.state]).toStrictEqual([
          "destroyed",
          "destroyed",
          "destroyed",
        ]);

        const failures = [leftResult, rightResult, parentResult].map((result) => {
          if (result.status !== "rejected") throw new Error("Expected retirement to reject");

          expect(result.reason).toBeInstanceOf(AggregateError);

          return (result.reason as AggregateError).errors as unknown[];
        });

        expect(failures.every((errors) => errors.every((reason) => reason === failure))).toBe(true);
        expect(failures.map((errors) => errors.length)).toStrictEqual([1, 1, move ? 1 : 2]);
      } catch (primary) {
        if (!retirementObserved) {
          try {
            await app.dispose();
          } catch (cleanup) {
            throw new AggregateError([primary, cleanup], "Retirement test and its cleanup failed", {
              cause: primary,
            });
          }
        }

        throw primary;
      }
    }
  });

  test("sync-first disposal reports failures once and a later dispose joins cleanup", async () => {
    const target = container();
    const errors: unknown[] = [];
    const syncFailure = new Error("synchronous cleanup");
    const asyncFailure = new Error("asynchronous cleanup");
    const calls: string[] = [];
    let rejectCleanup!: (reason: unknown) => void;
    const pending = new Promise<void>((_resolve, reject) => {
      rejectCleanup = reject;
    });
    let state!: State<number>;
    const App = defineComponent((owner) => {
      const client = createClient(owner);

      state = client.state(0);
      client.cleanup(() => {
        calls.push("async");
        return pending;
      });
      client.cleanup(() => {
        calls.push("sync");
        throw syncFailure;
      });
      return element(owner, "span");
    });
    const app = mount(target, App, {}, { onError: (error) => errors.push(error) });

    await app.settled();

    app.disposeSync();

    expect(target.childNodes.length).toBe(0);
    expect(() => state.set(1)).toThrow();
    expect(calls).toStrictEqual(["sync", "async"]);
    expect(errors).toHaveLength(1);
    expect((errors[0] as AggregateError).errors).toStrictEqual([syncFailure]);

    const joined = app.dispose();
    const outcome = joined.then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(app.dispose()).toBe(joined);
    rejectCleanup(asyncFailure);

    const failure = await outcome;

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toStrictEqual([syncFailure, asyncFailure]);
    expect(calls).toStrictEqual(["sync", "async"]);
    expect(errors).toHaveLength(2);
    expect((errors[1] as AggregateError).errors).toStrictEqual([asyncFailure]);
  });

  test("invalidating an effect after its turn defers its second run until the next DOM/effect pass", async () => {
    const seen: string[] = [];
    const App = defineComponent((owner) => {
      const client = createClient(owner);
      const count = client.state(0);
      const output = element(owner, "output", {}, [text(owner, count)]);

      client.effect(() => {
        seen.push(`read ${count()} DOM ${output.textContent}`);
      });

      client.effect(() => {
        seen.push("write");

        count.set(1);
      });

      return output;
    });
    const app = mount(container(), App, {});

    await app.settled();

    expect(seen).toStrictEqual(["read 0 DOM 0", "write", "read 1 DOM 1"]);

    app.dispose();
  });

  test("owner cleanup may read a child method before child destruction", async () => {
    const events: string[] = [];
    let childOwner!: Owner;
    const Child = defineComponent<{ bind: { ping(): void } }>((owner, props) => {
      childOwner = owner;

      createClient(owner).effect(() => {
        props.bind.set({
          ping: () => {
            events.push(owner.state);
          },
        });
      });

      return element(owner, "span");
    });
    const App = defineComponent((owner) => {
      const client = createClient(owner);
      const bind = client.bind<{ ping(): void }>();

      client.cleanup(() => {
        bind().ping();
      });

      return component(owner, Child, { bind });
    });
    const app = mount(container(), App, {});

    await app.settled();

    app.dispose();

    expect(events).toStrictEqual(["mounted"]);

    expect(childOwner.state).toBe("destroyed");
  });
});
