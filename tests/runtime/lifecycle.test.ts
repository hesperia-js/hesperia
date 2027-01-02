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

  test("mixed native writes and effects retain their phases across suspension and disposal", async () => {
    const target = container();
    const count = new Signal.State(0);
    const events: string[] = [];
    let parent!: Owner;
    const App = defineComponent((owner) => {
      parent = owner;
      const client = createClient(owner);
      const observe = (name: string) => {
        client.effect(() => {
          const value = count.get();

          events.push(`${name} ${value} DOM ${target.textContent}`);

          return () => {
            events.push(`release ${name} ${value}`);
          };
        });
      };

      observe("first");

      const output = text(owner, () => count.get());

      observe("last");

      return output;
    });
    const app = mount(target, App, {});

    await app.settled();

    expect(events).toStrictEqual(["first 0 DOM 0", "last 0 DOM 0"]);

    events.length = 0;

    count.set(1);

    expect(target.textContent).toBe("1");

    parent.suspend();

    count.set(2);

    expect(target.textContent).toBe("1");

    parent.resume();

    expect(target.textContent).toBe("2");

    expect(events).toStrictEqual(["release first 0", "release last 0"]);

    await app.settled();

    expect(events.slice(2)).toStrictEqual(["first 2 DOM 2", "last 2 DOM 2"]);

    events.length = 0;

    count.set(3);

    app.dispose();

    app.dispose();

    count.set(4);

    await app.settled();

    expect(events).toStrictEqual(["release last 2", "release first 2"]);

    expect(target.childNodes.length).toBe(0);
  });

  test("a batch runs in registration order and defers work created during the pass", async () => {
    const events: string[] = [];
    let first!: State<number>;
    let last!: State<number>;
    let root!: Owner;
    const App = defineComponent((owner) => {
      root = owner;
      const client = createClient(owner);

      first = client.state(0);
      last = client.state(0);

      client.effect(() => {
        const value = first();

        events.push(`first ${value}`);

        if (value) {
          client.effect(() => {
            events.push("late");
          });
        }

        return () => events.push(`cleanup ${value}`);
      });

      client.effect(() => {
        events.push("steady");
      });

      client.effect(() => {
        events.push(`last ${last()}`);
      });

      return null;
    });
    const app = mount(container(), App, {});

    try {
      await app.settled();

      expect(events).toStrictEqual(["first 0", "steady", "last 0"]);

      events.length = 0;

      root.publicationChecks.add(() => events.push("check"));

      last.set(1);

      first.set(1);

      await app.settled();

      expect(events).toStrictEqual(["cleanup 0", "first 1", "last 1", "check", "late", "check"]);
    } finally {
      app.dispose();
    }
  });

  test("a scheduler never runs a lone effect on a different root sharing its context", async () => {
    const events: unknown[] = [];
    let root!: Owner;
    const App = defineComponent((owner) => {
      root = owner;
      return null;
    });
    const app = mount(container(), App, {}, { onError: (error) => events.push(error) });
    const other = new Owner(root.context, null, "other");

    try {
      other.commit();

      createClient(other).effect(() => {
        events.push("other");
      });

      await app.settled();

      expect(events).toMatchObject([{ kind: "render-cycle" }]);
    } finally {
      other.dispose();

      app.dispose();
    }
  });

  test("a lone effect finishes publication checks before a newly invalidated child runs", async () => {
    const events: string[] = [];
    let trigger!: State<number>;
    let downstream!: State<number>;
    let root!: Owner;
    const Child = defineComponent((owner) => {
      createClient(owner).effect(() => {
        events.push(`child:${downstream()}`);
      });

      return null;
    });
    const App = defineComponent((owner) => {
      root = owner;
      const client = createClient(owner);

      trigger = client.state(0);
      downstream = client.state(0);

      client.effect(() => {
        const value = trigger();

        events.push(`parent:${value}`);

        if (value) downstream.set(value);
      });

      return component(owner, Child, {});
    });
    const app = mount(container(), App, {});

    try {
      await app.settled();

      expect(events).toStrictEqual(["child:0", "parent:0"]);

      events.length = 0;

      root.publicationChecks.add(() => events.push("check"));

      trigger.set(1);

      await app.settled();

      expect(events).toStrictEqual(["parent:1", "check", "child:1", "check"]);
    } finally {
      app.dispose();
    }
  });

  test("publication checks added to later siblings and ancestors run in the same pass", async () => {
    const events: string[] = [];
    const App = defineComponent((root) => {
      const first = new Owner(root.context, root, "first");
      const second = new Owner(root.context, root, "second");
      const retained = second.publicationChecks;

      first.publicationChecks.add(() => {
        events.push("first");

        retained.add(() => events.push("second"));

        root.publicationChecks.add(() => events.push("root"));
      });

      return null;
    });
    const app = mount(container(), App, {});

    try {
      await app.settled();

      expect(events).toStrictEqual(["first", "second", "root"]);
    } finally {
      app.dispose();
    }
  });

  test.each([31, 32, 33])(
    "%i pending effects keep registration and fault order after reversed notifications",
    async (size) => {
      const events: string[] = [];
      const faults: unknown[] = [];
      const firstFailure = new Error("first cleanup");
      const lastFailure = new Error("last effect");
      const inputs = Array.from({ length: size }, () => new Signal.State(0));
      let root!: Owner;
      const App = defineComponent((owner) => {
        root = owner;
        const client = createClient(owner);

        for (const [index, input] of inputs.entries()) {
          client.effect(() => {
            const value = input.get();

            events.push(index + ":" + value);

            if (index === size - 1 && value === 1) throw lastFailure;

            if (index === 0 && value === 0) {
              return () => {
                if (owner.state === "mounted") {
                  events.push("release first");
                  throw firstFailure;
                }
              };
            }
          });
        }

        return null;
      });
      const app = mount(
        container(),
        App,
        {},
        {
          onError(error) {
            faults.push(error);
            events.push("fault");
          },
        },
      );

      try {
        await app.settled();
        expect(events).toStrictEqual(inputs.map((_, index) => index + ":0"));
        expect(faults).toHaveLength(0);

        events.length = 0;
        root.publicationChecks.add(() => events.push("check"));

        for (const input of inputs.slice().reverse()) input.set(1);

        await app.settled();

        expect(events).toStrictEqual([
          "release first",
          "fault",
          ...inputs.slice(1).map((_, index) => index + 1 + ":1"),
          "fault",
          "check",
        ]);

        expect(faults).toHaveLength(2);
        expect(faults[0]).toBe(firstFailure);
        expect(faults[1]).toBe(lastFailure);
      } finally {
        await app.dispose();
      }
    },
  );

  test("a throwing effect cleanup can retire a notified sibling before its turn", async () => {
    const events: string[] = [];
    const faults: unknown[] = [];
    const cleanupFailure = new Error("left cleanup");
    const effectFailure = new Error("tail effect");
    const leftValue = new Signal.State(0);
    const rightValue = new Signal.State(0);
    const tailValue = new Signal.State(0);
    let right!: Owner;
    const Left = defineComponent((owner) => {
      createClient(owner).effect(() => {
        const value = leftValue.get();

        events.push("left:" + value);

        return () => {
          if (value === 0 && owner.state === "mounted") {
            events.push("release left");
            right.disposeSync();

            throw cleanupFailure;
          }
        };
      });

      return null;
    });
    const Right = defineComponent((owner) => {
      right = owner;
      createClient(owner).effect(() => {
        events.push("right:" + rightValue.get());

        return () => {
          events.push("release right");
        };
      });

      return null;
    });
    const Tail = defineComponent((owner) => {
      createClient(owner).effect(() => {
        const value = tailValue.get();

        events.push("tail:" + value);

        if (value === 1) throw effectFailure;
      });

      return null;
    });
    const App = defineComponent((owner) => [
      component(owner, Left, {}),
      component(owner, Right, {}),
      component(owner, Tail, {}),
    ]);
    const app = mount(
      container(),
      App,
      {},
      {
        onError(error) {
          faults.push(error);
          events.push("fault");
        },
      },
    );

    try {
      await app.settled();
      expect(events).toStrictEqual(["left:0", "right:0", "tail:0"]);
      expect(faults).toHaveLength(0);

      events.length = 0;
      tailValue.set(1);
      rightValue.set(1);
      leftValue.set(1);

      await app.settled();

      expect(events).toStrictEqual(["release left", "release right", "fault", "tail:1", "fault"]);
      expect(right.state).toBe("destroyed");
      expect(faults).toHaveLength(2);
      expect(faults[0]).toBe(cleanupFailure);
      expect(faults[1]).toBe(effectFailure);
    } finally {
      await app.dispose();
    }
  });

  for (const [title, retireInEffect] of [
    ["an ordinary rerun keeps its new disposer until retirement", false],
    ["an effect that disposes its app still hands back its new disposer", true],
  ] as const) {
    test(title, async () => {
      const value = new Signal.State(0);
      const events: string[] = [];
      const faults: unknown[] = [];
      const App = defineComponent((owner) => {
        createClient(owner).effect(() => {
          const current = value.get();

          events.push(`run:${current}`);

          if (retireInEffect && current === 1) {
            app.disposeSync();
            events.push(`disposed:${owner.state}`);
          }

          return () => {
            events.push(`cleanup:${current}`);
          };
        });

        return null;
      });
      const app = mount(container(), App, {}, { onError: (error) => faults.push(error) });

      try {
        await app.settled();
        expect(events).toStrictEqual(["run:0"]);

        value.set(1);
        await app.settled();

        const beforeJoin = ["run:0", "cleanup:0", "run:1"];

        if (retireInEffect) beforeJoin.push("disposed:destroyed", "cleanup:1");

        expect(events).toStrictEqual(beforeJoin);

        const retirement = app.dispose();

        expect(app.dispose()).toBe(retirement);
        await retirement;

        value.set(2);
        await app.settled();
        await app.dispose();

        expect(events).toStrictEqual(retireInEffect ? beforeJoin : [...beforeJoin, "cleanup:1"]);
        expect(faults).toStrictEqual([]);
      } finally {
        await app.dispose();
      }
    });
  }

  test("late effect disposal reports once in invocation order", async () => {
    const trigger = new Signal.State(false);
    const earlier = new Error("earlier cleanup");
    const late = new Error("late effect cleanup");
    const events: string[] = [];
    const reports: unknown[] = [];
    let joined!: Promise<void>;
    const App = defineComponent((owner) => {
      const client = createClient(owner);

      client.cleanup(() => {
        events.push("earlier");
        throw earlier;
      });

      client.effect(() => {
        if (!trigger.get()) return;

        app.disposeSync();
        events.push("returned");
        joined = app.dispose();

        return () => {
          events.push("late");
          throw late;
        };
      });

      return null;
    });
    const app = mount(
      container(),
      App,
      {},
      {
        onError(error) {
          reports.push(error);
          events.push("report");
        },
      },
    );

    try {
      await app.settled();
      expect(events).toStrictEqual([]);

      trigger.set(true);
      await app.settled();

      expect(app.dispose()).toBe(joined);

      const failure = await joined.catch((error: unknown) => error);

      if (!(failure instanceof AggregateError)) throw new Error("Expected retirement to reject");

      expect(failure.errors).toHaveLength(2);
      expect(failure.errors[0]).toBe(earlier);
      expect(failure.errors[1]).toBe(late);
      expect(reports).toHaveLength(2);

      const [syncReport, lateReport] = reports;

      if (!(syncReport instanceof AggregateError) || !(lateReport instanceof AggregateError)) {
        throw new Error("Expected immediate and late retirement reports");
      }

      expect(syncReport.errors).toHaveLength(1);
      expect(syncReport.errors[0]).toBe(earlier);
      expect(lateReport.errors).toHaveLength(1);
      expect(lateReport.errors[0]).toBe(late);
      expect(await app.dispose().catch((error: unknown) => error)).toBe(failure);
      await app.settled();
      expect(events).toStrictEqual(["earlier", "report", "returned", "late", "report"]);
    } finally {
      await app.dispose().catch(() => undefined);
    }
  });

  test("joined disposal waits for ordinary cleanup and keeps a late effect failure", async () => {
    const trigger = new Signal.State(false);
    const late = new Error("joined effect cleanup");
    const disposals: string[] = [];
    const reports: unknown[] = [];
    let release!: () => void;
    let joined!: Promise<void>;
    let outcome!: Promise<unknown>;
    let settled = false;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const App = defineComponent((owner) => {
      const client = createClient(owner);

      client.cleanup(() => {
        disposals.push("pending");
        return pending;
      });

      client.effect(() => {
        if (!trigger.get()) return;

        joined = app.dispose();
        outcome = joined
          .catch((error: unknown) => error)
          .then((result) => {
            settled = true;
            return result;
          });

        return () => {
          disposals.push("late");
          throw late;
        };
      });

      return null;
    });
    const app = mount(container(), App, {}, { onError: (error) => reports.push(error) });

    try {
      await app.settled();
      expect(disposals).toStrictEqual([]);

      trigger.set(true);
      await app.settled();

      expect(disposals).toStrictEqual(["pending", "late"]);
      expect(app.dispose()).toBe(joined);
      expect(settled).toBe(false);

      release();

      const failure = await outcome;

      if (!(failure instanceof AggregateError)) {
        throw new Error("Expected joined disposal to reject");
      }

      expect(failure.errors).toHaveLength(1);
      expect(failure.errors[0]).toBe(late);
      expect(settled).toBe(true);
      expect(await app.dispose().catch((error: unknown) => error)).toBe(failure);
      await app.settled();
      expect(disposals).toStrictEqual(["pending", "late"]);
      expect(reports).toStrictEqual([]);
    } finally {
      release();
      await app.dispose().catch(() => undefined);
    }
  });

  for (const [title, transition, rejects = false, retireReplacement = false] of [
    ["late child disposer runs without a parent transition", "none"],
    ["late child disposer runs after its parent suspends during child cleanup", "suspend"],
    ["late child disposer runs after its parent suspends and resumes during cleanup", "resume"],
    ["late child disposer keeps its rejection after its parent resumes", "resume", true],
    ["a child remounted on resume has an independent retirement", "suspend", false, true],
  ] as const) {
    test(title, async () => {
      const trigger = new Signal.State(false);
      const failure = new Error("late disposer failed");
      const replacementFailure = new Error("replacement cleanup failed");
      const generations: { owner: Owner; events: string[] }[] = [];
      const reports: unknown[] = [];
      let parent!: Owner;
      let joined!: Promise<void>;
      let outcome!: Promise<unknown>;
      const Child = defineComponent((owner) => {
        const first = generations.length === 0;
        const events: string[] = [];
        const client = createClient(owner);

        generations.push({ owner, events });

        client.effect(() => {
          if (!trigger.get()) {
            events.push("initial");

            return () => {
              events.push("initial disposer");
            };
          }

          events.push("rerun");
          joined = owner.dispose();
          outcome = joined.catch((error: unknown) => error);
          events.push("returned");

          return () => {
            events.push("late disposer");

            if (rejects) throw failure;
          };
        });

        client.cleanup(() => {
          events.push("child cleanup");

          if (!first && retireReplacement) throw replacementFailure;
          if (transition !== "none") parent.suspend();
          if (transition === "resume") parent.resume();
        });

        return null;
      });
      const App = defineComponent((owner) => {
        parent = owner;

        return component(owner, Child, {});
      });
      const app = mount(container(), App, {}, { onError: (error) => reports.push(error) });

      try {
        await app.settled();
        expect(generations).toHaveLength(1);
        const original = generations[0]!;

        expect(original.events).toStrictEqual(["initial"]);

        trigger.set(true);
        await app.settled();

        expect(generations).toHaveLength(1);
        expect(original.owner.dispose()).toBe(joined);
        const result = await outcome;
        const originalEvents = [
          "initial",
          "initial disposer",
          "rerun",
          "child cleanup",
          "returned",
          "late disposer",
        ];

        expect(original.events).toStrictEqual(originalEvents);

        if (rejects) {
          if (!(result instanceof AggregateError)) throw new Error("Child cleanup should fail");

          expect(result.errors).toHaveLength(1);
          expect(result.errors[0]).toBe(failure);
        } else expect(result).toBeUndefined();

        expect(original.owner.state).toBe("destroyed");
        expect(parent.state).toBe(transition === "suspend" ? "suspended" : "mounted");

        if (transition === "suspend" && !retireReplacement) parent.resume();

        trigger.set(false);
        await app.settled();

        if (retireReplacement) {
          expect(generations).toHaveLength(1);
          expect(original.events).toStrictEqual(originalEvents);

          parent.resume();
          await app.settled();
        }

        if (transition === "suspend") {
          expect(generations).toHaveLength(2);
          const replacement = generations[1]!;

          expect(replacement.owner).not.toBe(original.owner);
          expect(replacement.owner.identity).toBe(original.owner.identity);
          expect(replacement.owner.generation).toBeGreaterThan(original.owner.generation);
          expect(original.owner.state).toBe("destroyed");
          expect(replacement.owner.state).toBe("mounted");
          expect(replacement.events).toStrictEqual(["initial"]);
        }

        if (retireReplacement) {
          const replacement = generations[1]!;
          const replacementJoin = replacement.owner.dispose();
          const replacementResult = await replacementJoin.catch((error: unknown) => error);

          expect(replacementJoin).not.toBe(joined);
          expect(replacement.owner.dispose()).toBe(replacementJoin);

          if (!(replacementResult instanceof AggregateError)) {
            throw new Error("Replacement cleanup should fail");
          }

          expect(replacementResult.errors).toHaveLength(1);
          expect(replacementResult.errors[0]).toBe(replacementFailure);
          expect(replacement.owner.state).toBe("destroyed");
        }

        await app.dispose();

        expect(generations).toHaveLength(transition === "suspend" ? 2 : 1);
        expect(original.owner.dispose()).toBe(joined);
        expect(await original.owner.dispose().catch((error: unknown) => error)).toBe(result);
        expect(original.events).toStrictEqual(originalEvents);

        if (transition === "suspend") {
          const replacement = generations[1]!;

          expect(replacement.owner.state).toBe("destroyed");
          expect(replacement.events).toStrictEqual([
            "initial",
            "child cleanup",
            "initial disposer",
          ]);
        }

        expect(reports).toStrictEqual([]);
      } finally {
        await app.dispose().catch(() => undefined);
      }
    });
  }

  for (const [title, fails] of [
    ["overlapping child and app retirement joins successful cleanup once", false],
    ["overlapping child and app retirement preserves cleanup invocation order", true],
  ] as const) {
    test(title, async () => {
      const trigger = new Signal.State(false);
      const childFailure = new Error("C");
      const parentFailure = new Error("P");
      const lateFailure = new Error("L");
      const events: string[] = [];
      const reports: unknown[] = [];
      let childOwner!: Owner;
      let childJoin!: Promise<void>;
      let appJoin!: Promise<void>;
      let childOutcome!: Promise<unknown>;
      let appOutcome!: Promise<unknown>;
      const Child = defineComponent((owner) => {
        childOwner = owner;
        const client = createClient(owner);

        client.cleanup(() => {
          events.push("C");

          if (fails) throw childFailure;
        });

        client.effect(() => {
          if (!trigger.get()) return;

          childJoin = owner.dispose();
          childOutcome = childJoin.catch((error: unknown) => error);
          appJoin = app.dispose();
          appOutcome = appJoin.catch((error: unknown) => error);

          return () => {
            events.push("L");

            if (fails) throw lateFailure;
          };
        });

        return null;
      });
      const App = defineComponent((owner) => {
        createClient(owner).cleanup(() => {
          events.push("P");

          if (fails) throw parentFailure;
        });

        return component(owner, Child, {});
      });
      const app = mount(container(), App, {}, { onError: (error) => reports.push(error) });

      try {
        await app.settled();
        expect(events).toStrictEqual([]);

        trigger.set(true);
        await app.settled();

        expect(childOwner.dispose()).toBe(childJoin);
        expect(app.dispose()).toBe(appJoin);
        expect(childJoin).not.toBe(appJoin);

        const [childResult, appResult] = await Promise.all([childOutcome, appOutcome]);

        expect(events).toStrictEqual(["C", "P", "L"]);
        expect(reports).toStrictEqual([]);

        if (!fails) {
          expect(childResult).toBeUndefined();
          expect(appResult).toBeUndefined();

          return;
        }

        if (!(childResult instanceof AggregateError) || !(appResult instanceof AggregateError)) {
          throw new Error("Expected separate child and app retirement failures");
        }

        expect(childResult).not.toBe(appResult);
        expect(childResult.errors).toHaveLength(2);
        expect(childResult.errors[0]).toBe(childFailure);
        expect(childResult.errors[1]).toBe(lateFailure);
        expect(await childOwner.dispose().catch((error: unknown) => error)).toBe(childResult);
        expect(await app.dispose().catch((error: unknown) => error)).toBe(appResult);
        expect(appResult.errors).toHaveLength(3);
        expect(appResult.errors[0]).toBe(childFailure);
        expect(appResult.errors[1]).toBe(parentFailure);
        expect(appResult.errors[2]).toBe(lateFailure);
      } finally {
        await app.dispose().catch(() => undefined);
      }
    });
  }

  test("a late disposer precedes nested retirement failures through a returned alias", async () => {
    const trigger = new Signal.State(false);
    const sharedFailure = new Error("shared cleanup failure");
    const lateFailure = new Error("late cleanup failure");
    const calls: string[] = [];
    const reports: unknown[] = [];
    let releaseChild!: () => void;
    let rejectChild!: (reason: unknown) => void;
    const pendingChild = new Promise<void>((resolve, reject) => {
      releaseChild = resolve;
      rejectChild = reject;
    });
    let childJoin!: Promise<void>;
    let appJoin!: Promise<void>;
    let childOutcome!: Promise<unknown>;
    let appOutcome!: Promise<unknown>;
    let appFinished = false;
    const Child = defineComponent((owner) => {
      const client = createClient(owner);

      client.cleanup(() => {
        calls.push("child");
        return pendingChild;
      });

      client.effect(() => {
        if (!trigger.get()) return;

        childJoin = owner.dispose();
        childOutcome = childJoin.catch((error: unknown) => error);

        return () => {
          calls.push("late");
          appJoin = app.dispose();
          appOutcome = appJoin
            .catch((error: unknown) => error)
            .then((outcome) => {
              appFinished = true;
              return outcome;
            });

          throw lateFailure;
        };
      });

      return null;
    });
    const App = defineComponent((owner) => {
      const client = createClient(owner);

      client.cleanup(() => {
        calls.push("parent alias");
        return childJoin;
      });

      client.cleanup(() => {
        calls.push("parent failure");
        throw sharedFailure;
      });

      return component(owner, Child, {});
    });
    const app = mount(container(), App, {}, { onError: (error) => reports.push(error) });

    try {
      await app.settled();
      expect(calls).toStrictEqual([]);

      trigger.set(true);
      await app.settled();

      expect(calls).toStrictEqual(["child", "late", "parent failure", "parent alias"]);
      expect(app.dispose()).toBe(appJoin);
      expect(appFinished).toBe(false);

      rejectChild(sharedFailure);
      const [childError, appError] = await Promise.all([childOutcome, appOutcome]);

      if (!(childError instanceof AggregateError) || !(appError instanceof AggregateError)) {
        throw new Error("Expected the child and app retirement failures");
      }

      expect(childError.errors).toHaveLength(2);
      expect(childError.errors[0]).toBe(sharedFailure);
      expect(childError.errors[1]).toBe(lateFailure);
      expect(appError.errors).toHaveLength(3);
      expect(appError.errors[0]).toBe(sharedFailure);
      expect(appError.errors[1]).toBe(lateFailure);
      expect(appError.errors[2]).toBe(sharedFailure);
      expect(reports).toStrictEqual([]);
    } finally {
      releaseChild();
      await app.dispose().catch(() => undefined);
    }
  });

  test("a disposing effect that throws without returning a disposer still retires", async () => {
    const failure = new Error("effect body");
    const reports: unknown[] = [];
    let joined!: Promise<void>;
    const App = defineComponent((owner) => {
      createClient(owner).effect(() => {
        joined = app.dispose();
        throw failure;
      });

      return null;
    });
    const app = mount(container(), App, {}, { onError: (error) => reports.push(error) });

    try {
      await app.settled();
      expect(app.dispose()).toBe(joined);
      await joined;
      expect(reports).toHaveLength(1);
      expect(reports[0]).toBe(failure);
    } finally {
      await app.dispose();
    }
  });

  test("a sparse batch defers a newly invalidated high effect slot through publication", async () => {
    const values = Array.from({ length: 65 }, () => new Signal.State(0));
    const events: string[] = [];
    const faults: unknown[] = [];
    let root!: Owner;
    const App = defineComponent((owner) => {
      root = owner;
      const client = createClient(owner);

      for (const [slot, value] of values.entries()) {
        client.effect(() => {
          const current = value.get();

          events.push(`slot:${slot}:${current}`);

          if (slot === 0 && current === 1) values[64]!.set(1);
        });
      }

      return null;
    });
    const app = mount(container(), App, {}, { onError: (error) => faults.push(error) });

    try {
      await app.settled();
      expect(events).toStrictEqual(values.map((_, slot) => `slot:${slot}:0`));

      events.length = 0;
      root.publicationChecks.add(() => events.push("check"));

      values[41]!.set(1);
      values[0]!.set(1);
      await app.settled();
      await app.dispose();
      await app.settled();

      expect(events).toStrictEqual(["slot:0:1", "slot:41:1", "check", "slot:64:1", "check"]);
      expect(faults).toStrictEqual([]);
    } finally {
      await app.dispose();
    }
  });

  test("same-owner disposal from an effect fault skips a pending rerun", async () => {
    const first = new Signal.State(0);
    const tail = new Signal.State(0);
    const failure = new Error("first effect");
    const events: string[] = [];
    const faults: unknown[] = [];
    let root!: Owner;
    const App = defineComponent((owner) => {
      root = owner;
      const client = createClient(owner);

      client.effect(() => {
        const current = first.get();

        events.push(`first:${current}`);

        if (current === 1) throw failure;

        return () => {
          events.push(`cleanup:first:${current}`);
        };
      });

      client.effect(() => {
        const current = tail.get();

        events.push(`tail:${current}`);

        return () => {
          events.push(`cleanup:tail:${current}`);
        };
      });

      return null;
    });
    const app = mount(
      container(),
      App,
      {},
      {
        onError(error) {
          faults.push(error);
          events.push("fault");
          app.disposeSync();
          events.push(`disposed:${root.state}`);
        },
      },
    );

    try {
      await app.settled();
      expect(events).toStrictEqual(["first:0", "tail:0"]);
      expect(faults).toStrictEqual([]);

      events.length = 0;
      root.publicationChecks.add(() => events.push("check"));

      tail.set(1);
      first.set(1);
      await app.settled();
      await app.dispose();

      first.set(2);
      tail.set(2);
      await app.settled();
      await app.dispose();

      expect(events).toStrictEqual([
        "cleanup:first:0",
        "first:1",
        "fault",
        "cleanup:tail:0",
        "disposed:destroyed",
      ]);
      expect(faults).toHaveLength(1);
      expect(faults[0]).toBe(failure);
    } finally {
      await app.dispose();
    }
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
