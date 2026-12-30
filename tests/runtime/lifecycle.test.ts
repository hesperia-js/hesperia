import { afterEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { Signal } from "aeolia";
import {
  createDataApplication,
  createDataSecurityPartition,
  type DataBindingRootControl,
} from "../../packages/hesperia/src/index.ts";
import { createClient, type State } from "../../packages/hesperia/src/client.ts";
import { bootstrapDataBindingRoot } from "../../packages/hesperia/src/data/environment.ts";
import { invokeDevelopmentOwnerFunction } from "../../packages/hesperia/src/runtime/components.ts";
import { acquirePhysicalServerLifetime } from "../../packages/hesperia/src/runtime/retirement.ts";
import {
  createDevelopmentControlSession,
  endDevelopmentControlSession,
} from "../../packages/hesperia/src/runtime/development-control.ts";
import {
  beginDevelopmentMemberAcquisition,
  completeDevelopmentSynchronousWork,
  createDevelopmentRetentionRoot,
  failDevelopmentSynchronousWork,
  isDevelopmentOwnerSourceSuppressed,
  recordDevelopmentRootMounted,
  type DevelopmentMemberRetention,
  type DevelopmentRetentionRoot,
} from "../../packages/hesperia/src/runtime/development-retention.ts";
import {
  child,
  component,
  createRuntimeRoot,
  defineComponent,
  dynamic,
  element,
  mount,
  text,
} from "../../packages/hesperia/src/runtime/dom.ts";
import {
  createOwnerStagingFactory,
  installTemplateCreationDocument,
  readOwnerCleanupDisposition,
  registerOwnerDisposalPromiseAlias,
  registerDevelopmentRootOwner,
  registerOwnerResourceLifecycle,
  Owner,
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
  test("synchronous disposal preserves both reasons when physical observation fails", async () => {
    const browserRoot = createRuntimeRoot(container(), { onError: () => {} });
    const lifetime = acquirePhysicalServerLifetime();

    lifetime.beginConstruction();
    lifetime.bindContext(browserRoot.context);

    const parent = new Owner(browserRoot.context, null, "physical-root");

    lifetime.completeConstruction();
    parent.onCleanup(() => ({}));

    const physicalFailure = new Error("physical cleanup observation");
    const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator);

    if (!descriptor || typeof descriptor.value !== "function") {
      throw new Error("Array iterator is unavailable");
    }

    let injections = 0;
    let immediate: readonly unknown[];

    try {
      Object.defineProperty(Array.prototype, Symbol.iterator, {
        ...descriptor,
        value(this: unknown[]) {
          const value = this[0];

          if (
            injections === 0 &&
            this.length === 1 &&
            value instanceof Error &&
            value.name === "CleanupObservationFault"
          ) {
            injections++;
            throw physicalFailure;
          }

          return Reflect.apply(descriptor.value, this, []);
        },
      });

      immediate = parent.disposeWithErrors("test");
    } finally {
      Object.defineProperty(Array.prototype, Symbol.iterator, descriptor);
    }

    const joined = await parent.dispose().catch((error: unknown) => error);
    const physical = await lifetime.retired.catch((error: unknown) => error);

    expect(injections).toBe(1);

    expect(immediate).toHaveLength(2);

    expect(immediate[0]).toBe(physicalFailure);

    expect(immediate[1]).toMatchObject({
      name: "CleanupObservationFault",
      kind: "cleanup-observation",
      incomplete: true,
      cause: expect.any(TypeError),
    });

    expect(joined).toBeInstanceOf(AggregateError);

    expect((joined as AggregateError).errors).toStrictEqual([physicalFailure]);

    expect(physical).toBe(physicalFailure);

    await browserRoot.owner.dispose();
  });

  test("synchronous disposal retains an observation fault after slot reclassification", async () => {
    const { owner: parent } = createRuntimeRoot(container());
    const child = new Owner(parent.context, parent, "child");
    const gate = Promise.withResolvers<void>();
    const observationFailure = new Error("child promise constructor");
    const childFailure = new Error("child cleanup");

    child.onCleanup(() => gate.promise);

    const pending = child.dispose();
    const observed = pending.catch((error: unknown) => error);

    Object.defineProperty(pending, "constructor", {
      configurable: true,
      get() {
        throw observationFailure;
      },
    });

    parent.onCleanup(() => {
      throw undefined;
    });

    parent.onCleanup(() => pending);

    let immediate: readonly unknown[];

    try {
      immediate = parent.disposeWithErrors("test");
    } finally {
      Reflect.deleteProperty(pending, "constructor");
      gate.reject(childFailure);
    }

    const childOutcome = await observed;
    const joined = await parent.dispose().catch((error: unknown) => error);

    expect(immediate).toHaveLength(2);

    expect(immediate[0]).toBeUndefined();

    const fault = immediate[1];

    expect(fault).toMatchObject({
      name: "CleanupObservationFault",
      kind: "cleanup-observation",
      incomplete: true,
      cause: observationFailure,
    });

    expect((fault as Error).cause).toBe(observationFailure);

    expect(childOutcome).toBeInstanceOf(AggregateError);

    expect((childOutcome as AggregateError).errors).toStrictEqual([childFailure]);

    expect(joined).toBeInstanceOf(AggregateError);

    expect((joined as AggregateError).errors).toHaveLength(2);

    expect((joined as AggregateError).errors[0]).toBe(fault);

    expect((joined as AggregateError).errors[1]).toBeUndefined();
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

    expect(reports).toHaveLength(2);

    expect((reports[0] as AggregateError).errors).toStrictEqual([nested]);

    expect((reports[0] as AggregateError).errors[0]).toBe(nested);

    expect((reports[1] as AggregateError).errors).toStrictEqual([outer]);

    expect((reports[1] as AggregateError).errors[0]).toBe(outer);

    const joined = await app.dispose().catch((error: AggregateError) => error);

    expect((joined as AggregateError).errors).toStrictEqual([outer, nested, later]);

    expect((joined as AggregateError).errors[0]).toBe(outer);

    expect((joined as AggregateError).errors[1]).toBe(nested);

    expect((joined as AggregateError).errors[2]).toBe(later);

    expect(reports).toHaveLength(3);

    expect((reports[2] as AggregateError).errors).toStrictEqual([later]);

    expect((reports[2] as AggregateError).errors[0]).toBe(later);
  });

  test("stops remaining commit callbacks after a component is disposed", async () => {
    const target = container();
    const calls: string[] = [];
    let retiring: Promise<void> | undefined;
    const Child = defineComponent((owner) => {
      owner.onCommit(() => {
        calls.push("dispose");
        retiring = owner.dispose();
      });

      owner.onCommit(() => calls.push("late"));

      return element(owner, "span");
    });
    const App = defineComponent((owner) => component(owner, Child, {}));
    const app = mount(target, App, {});

    try {
      expect(calls).toStrictEqual(["dispose"]);
      expect(target.querySelector("span")).toBeNull();
      await retiring;
    } finally {
      await app.dispose();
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

  test("a staged descendant retains its template document through owner reparent", async () => {
    const target = container();
    const destinationTarget = container();
    const destinationDocument = destinationTarget.ownerDocument;
    let root!: Owner;
    const App = defineComponent((owner) => {
      root = owner;

      return null;
    });
    const app = mount(target, App, {});
    let disposal: Promise<void> | undefined;

    try {
      const stage = createOwnerStagingFactory(root);
      const sourceOwner = stage(root, "staged-template-source");
      const retainedOwner = stage(sourceOwner, "retained-template-descendant");
      const sourceTemplate = element(sourceOwner, "template") as HTMLTemplateElement;
      const destinationOwner = stage(root, "different-template-destination");
      const destinationTemplate = destinationDocument.createElement("template");

      target.appendChild(sourceTemplate);
      destinationTarget.appendChild(destinationTemplate);

      installTemplateCreationDocument(sourceOwner, sourceTemplate);
      installTemplateCreationDocument(destinationOwner, destinationTemplate);

      const sourceContent = sourceTemplate.content;
      const destinationContent = destinationTemplate.content;

      expect(sourceOwner.state).toBe("building");
      expect(retainedOwner.state).toBe("building");
      expect(destinationOwner.state).toBe("building");
      expect(sourceOwner.context).toBe(root.context);
      expect(retainedOwner.context).toBe(root.context);
      expect(destinationOwner.context).toBe(root.context);

      sourceOwner.commit();
      destinationOwner.commit();

      expect(sourceOwner.state).toBe("mounted");
      expect(retainedOwner.state).toBe("mounted");
      expect(destinationOwner.state).toBe("mounted");
      expect(sourceOwner.children).toContain(retainedOwner);
      expect(retainedOwner.parent).toBe(sourceOwner);
      expect(sourceContent.ownerDocument).not.toBe(destinationContent.ownerDocument);

      retainedOwner.suspend();

      expect(retainedOwner.state).toBe("suspended");

      retainedOwner.reparent(destinationOwner);

      expect(retainedOwner.parent).toBe(destinationOwner);
      expect(sourceOwner.children).not.toContain(retainedOwner);
      expect(destinationOwner.children).toContain(retainedOwner);

      retainedOwner.resume();

      expect(retainedOwner.state).toBe("mounted");

      const created = element(retainedOwner, "span");

      expect(created.ownerDocument).toBe(sourceContent.ownerDocument);
      expect(created.ownerDocument).not.toBe(destinationContent.ownerDocument);

      sourceContent.appendChild(created);

      expect(sourceContent.firstChild).toBe(created);

      disposal = app.dispose();
      await disposal;

      expect(sourceContent.childNodes.length).toBe(0);
      expect(target.childNodes.length).toBe(0);
    } catch (failure) {
      if (disposal !== undefined) throw failure;

      try {
        disposal = app.dispose();
        await disposal;
      } catch (cleanupFailure) {
        throw new AggregateError(
          [failure, cleanupFailure],
          "Owner reparent test and cleanup failed",
          {
            cause: failure,
          },
        );
      }

      throw failure;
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

  test("adopted reads preserve native output until invalidation across repeated suspension", async () => {
    const target = container();
    const value = new Signal.State("server");
    const events: string[] = [];
    let parent!: Owner;
    let output!: HTMLElement;
    let writes = 0;
    const errors: unknown[] = [];
    const failure = new Error("suspended cleanup failed");
    let failCleanup = true;
    const App = defineComponent((owner) => {
      parent = owner;
      output = element(owner, "span");
      output.textContent = "server";

      owner.context.scheduler.adopt(
        owner,
        () => value.get(),
        () => {
          writes += 1;
          output.textContent = value.get();
        },
      );

      createClient(owner).effect(() => {
        events.push(`effect ${value.get()} DOM ${output.textContent}`);

        return () => {
          events.push("cleanup");

          if (parent.state === "suspended") {
            parent.suspend();

            if (failCleanup) {
              failCleanup = false;
              throw failure;
            }
          }
        };
      });

      return output;
    });
    const app = mount(target, App, {}, { onError: (error) => errors.push(error) });

    try {
      await app.settled();

      expect(writes).toBe(0);
      expect(output.textContent).toBe("server");
      expect(events).toStrictEqual(["effect server DOM server"]);

      value.set("first");

      expect(output.textContent).toBe("first");

      await app.settled();

      for (const next of ["second", "third"]) {
        parent.suspend();

        if (next === "second") {
          expect(errors).toHaveLength(1);
          expect((errors[0] as AggregateError).errors).toStrictEqual([failure]);
        }

        const suspendedText = output.textContent;
        const suspendedWrites = writes;

        value.set(next);

        expect(output.textContent).toBe(suspendedText);
        expect(writes).toBe(suspendedWrites);

        parent.resume();

        expect(output.textContent).toBe(next);

        await app.settled();

        expect(events.at(-1)).toBe(`effect ${next} DOM ${next}`);
      }
    } finally {
      await app.dispose();
    }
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

  test("reversed notifications preserve registration order and defer newly registered effects", async () => {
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
      await app.dispose();
    }
  });

  for (const size of [32, 33]) {
    const indices = Array.from({ length: size }, (_, index) => index);
    const runs = (value: number) => indices.map((index) => `run ${index}:${value}`);
    const releases = (value: number) => indices.map((index) => `release ${index}:${value}`);
    const reruns = (from: number, to: number) =>
      indices.flatMap((index) => [`release ${index}:${from}`, `run ${index}:${to}`]);

    function mountEffects(onRelease?: (owner: Owner, index: number) => void, addLate = false) {
      const events: string[] = [];
      const values = indices.map(() => new Signal.State(0));
      let root!: Owner;
      const App = defineComponent((owner) => {
        root = owner;
        const client = createClient(owner);

        for (const [index, state] of values.entries()) {
          client.effect(() => {
            const value = state.get();

            events.push(`run ${index}:${value}`);

            if (addLate && index === 0 && value === 1) {
              client.effect(() => {
                events.push("late");

                return () => {
                  events.push("release late");
                };
              });
            }

            return () => {
              events.push(`release ${index}:${value}`);
              if (value === 0) onRelease?.(owner, index);
            };
          });
        }

        return text(owner, () => values[0]!.get());
      });
      const target = container();
      const app = mount(target, App, {});
      const invalidate = (value: number) => {
        for (const state of [...values].reverse()) state.set(value);
      };

      return { app, events, invalidate, root, target };
    }

    test(`${size} reversed notifications preserve order before a late effect`, async () => {
      const { app, events, invalidate } = mountEffects(undefined, true);

      try {
        await app.settled();
        expect(events).toStrictEqual(runs(0));
        events.length = 0;
        invalidate(1);
        await app.settled();

        expect(events).toStrictEqual([...reruns(0, 1), "late"]);
        events.length = 0;
      } finally {
        await app.dispose();
      }

      expect(events).toStrictEqual(["release late", ...releases(1).reverse()]);
    });

    test(`${size} queued effects pause when parked before dispatch`, async () => {
      const { app, events, invalidate, root } = mountEffects();

      try {
        await app.settled();
        expect(events).toStrictEqual(runs(0));
        events.length = 0;
        invalidate(1);
        root.suspend();
        invalidate(2);
        await app.settled();
        expect([...events].sort()).toStrictEqual(releases(0).sort());

        events.length = 0;
        root.resume();
        await app.settled();
        expect(events).toStrictEqual(runs(2));
      } finally {
        await app.dispose();
      }
    });

    test(`${size} effects wait when the first cleanup parks their own owner`, async () => {
      const { app, events, invalidate, root, target } = mountEffects((owner, index) => {
        if (index === 0) owner.suspend();
      });

      try {
        await app.settled();
        expect(events).toStrictEqual(runs(0));
        events.length = 0;
        invalidate(1);
        await app.settled();

        expect(root.state).toBe("suspended");
        expect(events[0]).toBe("release 0:0");
        expect([...events].sort()).toStrictEqual(releases(0).sort());
        events.length = 0;
        invalidate(2);
        await app.settled();
        expect(target.textContent).toBe("1");
        expect(events).toStrictEqual([]);

        root.resume();
        expect(target.textContent).toBe("2");
        await app.settled();
        expect(events).toStrictEqual(runs(2));

        events.length = 0;
        invalidate(3);
        await app.settled();
        expect(events).toStrictEqual(reruns(2, 3));
        events.length = 0;
      } finally {
        await app.dispose();
      }

      expect(events).toStrictEqual(releases(3).reverse());
    });

    test(`${size} effects retire once when the first cleanup disposes their owner`, async () => {
      const { app, events, invalidate, root } = mountEffects((owner, index) => {
        if (index === 0) owner.disposeSync();
      });

      try {
        await app.settled();
        expect(events).toStrictEqual(runs(0));
        events.length = 0;
        invalidate(1);
        await app.settled();
        expect(root.state).toBe("destroyed");

        invalidate(2);
        await app.settled();
      } finally {
        await app.dispose();
      }

      expect(events).toStrictEqual(["release 0:0", ...releases(0).slice(1).reverse()]);
    });

    test(`${size} effects resume in order when cleanup parks and restores them`, async () => {
      const { app, events, invalidate } = mountEffects((owner, index) => {
        if (index !== 1) return;

        owner.suspend();
        events.push("restore");
        owner.resume();
      });

      try {
        await app.settled();
        expect(events).toStrictEqual(runs(0));
        events.length = 0;
        invalidate(1);
        await app.settled();

        const restore = events.indexOf("restore");

        expect(restore).toBe(size + 2);
        expect(events.slice(0, 3)).toStrictEqual(["release 0:0", "run 0:1", "release 1:0"]);
        // Parking releases every live generation once. Restoration orders the new bodies.
        expect(events.slice(3, restore).sort()).toStrictEqual(
          ["release 0:1", ...releases(0).slice(2)].sort(),
        );
        expect(events.slice(restore + 1)).toStrictEqual(runs(1));
        events.length = 0;
      } finally {
        await app.dispose();
      }

      expect(events).toStrictEqual(releases(1).reverse());
    });
  }

  test("restoring during cleanup leaves queued siblings in the current pass", async () => {
    const events: string[] = [];
    const count = new Signal.State(0);
    const latest = new Signal.State(0);
    const Left = defineComponent((owner) => {
      createClient(owner).effect(() => {
        const value = count.get();

        events.push(`left ${value}`);

        return () => {
          if (value !== 0) return;

          owner.suspend();
          owner.resume();
        };
      });
      return null;
    });
    const Right = defineComponent((owner) => {
      const client = createClient(owner);

      client.effect(() => {
        const value = count.get();

        events.push(`right ${value}`);
        if (value === 1) latest.set(2);
      });
      client.effect(() => {
        events.push(`tail ${latest.get()}`);
      });
      return null;
    });
    const App = defineComponent((owner) => [
      component(owner, Left, {}),
      component(owner, Right, {}),
    ]);
    const app = mount(container(), App, {});

    try {
      await app.settled();
      expect(events).toStrictEqual(["left 0", "right 0", "tail 0"]);

      events.length = 0;
      latest.set(1);
      count.set(1);
      await app.settled();

      expect(events).toStrictEqual(["right 1", "tail 2", "left 1"]);
    } finally {
      await app.dispose();
    }
  });

  test("cleanup failure after resume preserves the fault and fresh effects", async () => {
    const count = new Signal.State(0);
    const failure = new Error("cleanup after resume");
    const errors: unknown[] = [];
    const events: string[] = [];
    const App = defineComponent((owner) => {
      const client = createClient(owner);

      client.effect(() => {
        const value = count.get();

        events.push(`first ${value}`);

        return () => {
          events.push(`release ${value}`);
          if (value !== 0) return;

          owner.suspend();
          owner.resume();
          throw failure;
        };
      });
      client.effect(() => {
        events.push(`second ${count.get()}`);
      });
      return null;
    });
    const app = mount(container(), App, {}, { onError: (error) => errors.push(error) });

    try {
      await app.settled();
      expect(events).toStrictEqual(["first 0", "second 0"]);

      events.length = 0;
      count.set(1);
      await app.settled();

      expect(errors).toHaveLength(1);
      expect(errors[0]).toBe(failure);
      expect(events).toStrictEqual(["release 0", "first 1", "second 1"]);
    } finally {
      await app.dispose();
    }

    expect(events).toStrictEqual(["release 0", "first 1", "second 1", "release 1"]);
  });

  test("nested cleanup can retire a restored sibling before its fresh turn", async () => {
    const count = new Signal.State(0);
    const events: string[] = [];
    let right!: Owner;
    const Left = defineComponent((owner) => {
      const client = createClient(owner);

      client.effect(() => {
        const value = count.get();

        events.push(`left ${value}`);

        return () => {
          if (value !== 0) return;

          owner.suspend();
          owner.resume();
        };
      });
      client.effect(() => {
        return () => {
          if (right.state === "destroyed") return;

          right.suspend();
          right.resume();
          right.disposeSync();
        };
      });
      return null;
    });
    const Right = defineComponent((owner) => {
      right = owner;
      createClient(owner).effect(() => {
        const value = count.get();

        events.push(`right ${value}`);
        return () => {
          events.push(`release right ${value}`);
        };
      });
      return null;
    });
    const App = defineComponent((owner) => [
      component(owner, Left, {}),
      component(owner, Right, {}),
    ]);
    const app = mount(container(), App, {});

    try {
      await app.settled();
      expect(events).toStrictEqual(["left 0", "right 0"]);
      events.length = 0;
      count.set(1);
      await app.settled();

      expect(right.state).toBe("destroyed");
      expect(events).toStrictEqual(["release right 0", "left 1"]);
      count.set(2);
      await app.settled();
      expect(events).toStrictEqual(["release right 0", "left 1", "left 2"]);
    } finally {
      await app.dispose();
    }
  });

  test("effects on different owners retain child-first order after parent-first notification", async () => {
    const events: string[] = [];
    const parentValue = new Signal.State(0);
    const childValue = new Signal.State(0);
    const Child = defineComponent((owner) => {
      createClient(owner).effect(() => {
        events.push(`child ${childValue.get()}`);
      });
      return null;
    });
    const App = defineComponent((owner) => {
      createClient(owner).effect(() => {
        events.push(`parent ${parentValue.get()}`);
      });
      return component(owner, Child, {});
    });
    const app = mount(container(), App, {});

    try {
      await app.settled();
      expect(events).toStrictEqual(["child 0", "parent 0"]);

      events.length = 0;
      parentValue.set(1);
      childValue.set(1);
      await app.settled();

      expect(events).toStrictEqual(["child 1", "parent 1"]);
    } finally {
      await app.dispose();
    }
  });

  test("suspending an owner during an effect defers its remaining effects until resume", async () => {
    const events: string[] = [];
    const count = new Signal.State(0);
    let root!: Owner;
    let suspended = false;
    const App = defineComponent((owner) => {
      root = owner;
      const client = createClient(owner);

      client.effect(() => {
        const value = count.get();

        events.push(`first ${value}`);

        if (value === 1 && !suspended) {
          suspended = true;
          owner.suspend();
        }
      });
      client.effect(() => {
        events.push(`last ${count.get()}`);
      });
      return null;
    });
    const app = mount(container(), App, {});

    try {
      await app.settled();
      expect(events).toStrictEqual(["first 0", "last 0"]);

      events.length = 0;
      count.set(1);
      await app.settled();
      expect(root.state).toBe("suspended");
      expect(events).toStrictEqual(["first 1"]);

      root.resume();
      await app.settled();
      expect(events).toStrictEqual(["first 1", "first 1", "last 1"]);
    } finally {
      await app.dispose();
    }
  });

  test("a reentrant effect cleanup can dispose a later sibling before its turn", async () => {
    const events: string[] = [];
    const count = new Signal.State(0);
    let right!: Owner;
    const Left = defineComponent((owner) => {
      createClient(owner).effect(() => {
        const value = count.get();

        events.push(`left ${value}`);
        return () => {
          events.push(`release left ${value}`);
          if (value === 0) right.disposeSync();
        };
      });
      return null;
    });
    const Right = defineComponent((owner) => {
      right = owner;
      createClient(owner).effect(() => {
        const value = count.get();

        events.push(`right ${value}`);
        return () => {
          events.push(`release right ${value}`);
        };
      });
      return null;
    });
    const App = defineComponent((owner) => [
      component(owner, Left, {}),
      component(owner, Right, {}),
    ]);
    const app = mount(container(), App, {});

    try {
      await app.settled();
      expect(events).toStrictEqual(["left 0", "right 0"]);

      events.length = 0;
      count.set(1);
      await app.settled();

      expect(events).toStrictEqual(["release left 0", "release right 0", "left 1"]);
      expect(right.state).toBe("destroyed");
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

  test("root disposal fences a pending security replacement and detaches authentication", async () => {
    const target = container();
    const partition = createDataSecurityPartition();
    const events: string[] = [];
    let control!: DataBindingRootControl;
    let release!: () => void;
    const apply = new Promise<void>((resolve) => {
      release = resolve;
    });
    const app = mount(
      target,
      defineComponent(() => "ready"),
      {},
      {
        dataBinding: {
          application: createDataApplication(),
          security: () => ({ kind: "none" }),
          attach(value) {
            control = value;
            return () => events.push("detached");
          },
        },
      },
    );
    const generation = control.generation;
    const replacement = control.replaceSecurity(
      generation,
      { kind: "partition", partition },
      () => apply,
    );
    const outcome = replacement.then(
      () => undefined,
      (error: unknown) => error,
    );
    let staleApplyCalled = false;

    try {
      await expect(
        control.replaceSecurity(generation, { kind: "none" }, () => {
          staleApplyCalled = true;
        }),
      ).rejects.toBeDefined();
      expect(staleApplyCalled).toBe(false);

      const reason = new Error("root closed");
      const disposal = app.dispose(reason);

      expect(control.signal.aborted).toBe(true);
      expect(control.signal.reason).toBe(reason);
      expect(events).toStrictEqual(["detached"]);
      expect(await outcome).toBe(reason);

      release();
      await disposal;
      expect(control.generation).toBe(generation);
      expect(target.childNodes.length).toBe(0);
    } finally {
      release();
      await app.dispose();
    }
  });

  test("a root disposed inside authentication attachment drains the late returned detach", async () => {
    const runtime = createRuntimeRoot(container());
    const failure = new Error("detach failed");
    let detachCalls = 0;
    let setupFailure: unknown;
    let original: Promise<void> | undefined;

    try {
      bootstrapDataBindingRoot(runtime.owner, {
        application: createDataApplication(),
        security: () => ({ kind: "none" }),
        attach() {
          runtime.owner.disposeSync();
          original = runtime.owner.dispose();

          void original.catch(() => undefined);

          return () => {
            detachCalls++;
            runtime.owner.disposeSync();
            throw failure;
          };
        },
      });
    } catch (cause) {
      setupFailure = cause;
    }

    expect(detachCalls).toBe(1);
    expect(setupFailure).toBeInstanceOf(AggregateError);
    expect((setupFailure as AggregateError).errors).toContain(failure);

    if (!original) throw new Error("Authentication did not dispose its root during attachment");

    expect(runtime.owner.dispose()).toBe(original);

    const retirement = await runtime.owner.dispose().then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(retirement).toBeInstanceOf(AggregateError);
    expect((retirement as AggregateError).errors).toHaveLength(1);
    expect((retirement as AggregateError).errors[0]).toBe(failure);
    expect(detachCalls).toBe(1);
  });

  test("cleanup runs parent first, in reverse order, and continues after failures", async () => {
    const order: string[] = [];
    const errors: unknown[] = [];
    const parentTailFailure = Object.freeze({ message: "parent cleanup tail failed" });
    const childTailFailure = Object.freeze({ message: "child cleanup tail failed" });
    let releaseParentTail!: () => void;
    let releaseChildTail!: () => void;
    let childRetirement!: Promise<void>;
    let childOwner!: Owner;
    const parentTailGate = new Promise<void>((resolve) => {
      releaseParentTail = resolve;
    });
    const childTailGate = new Promise<void>((resolve) => {
      releaseChildTail = resolve;
    });
    const Child = defineComponent((owner) => {
      childOwner = owner;
      const client = createClient(owner);

      client.cleanup(async () => {
        order.push("child");
        await childTailGate;

        throw childTailFailure;
      });

      return element(owner, "span");
    });
    const App = defineComponent((owner) => {
      const client = createClient(owner);

      client.cleanup(async () => {
        order.push("parent first");
        await parentTailGate;

        throw parentTailFailure;
      });

      client.cleanup(() => {
        order.push("parent last");
        childRetirement = childOwner.dispose();

        throw new Error("cleanup failure");
      });

      return component(owner, Child, {});
    });
    const app = mount(container(), App, {}, { onError: (error) => errors.push(error) });

    await app.settled();

    const retirement = app.dispose();

    expect(app.dispose()).toBe(retirement);

    let finished = false;

    void retirement.then(
      () => {
        finished = true;
      },
      () => {
        finished = true;
      },
    );
    releaseChildTail();

    await expect(childRetirement).rejects.toMatchObject({ errors: [childTailFailure] });
    await Promise.resolve();

    expect(finished).toBe(false);

    releaseParentTail();

    await expect(retirement).rejects.toMatchObject({
      errors: [
        expect.objectContaining({ message: "cleanup failure" }),
        childTailFailure,
        parentTailFailure,
      ],
    });

    expect(order).toStrictEqual(["parent last", "child", "parent first"]);

    expect(errors).toStrictEqual([]);
  });

  test("cleanup revokes immediately and joins genuine cleanup Promises in invocation order", async () => {
    const target = container();
    const shared = new Signal.State(0);
    const order: string[] = [];
    let owner!: Owner;
    let state!: State<number>;
    let ownerWriteFailure: unknown;
    let reentrantRetirement: Promise<void> | undefined;
    let disposeApplication!: () => Promise<void>;
    let releaseCleanup!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseCleanup = resolve;
    });
    const App = defineComponent((current) => {
      owner = current;
      const client = createClient(current);

      state = client.state(0);
      client.cleanup(async () => {
        order.push("async cleanup");
        reentrantRetirement = disposeApplication();
        await gate;
        shared.set(1);

        try {
          state.set(1);
        } catch (error) {
          ownerWriteFailure = error;
        }
      });
      client.cleanup(() => {
        order.push("second cleanup");
      });

      return text(current, state);
    });
    const app = mount(target, App, {});

    disposeApplication = () => app.dispose();

    await app.settled();

    expect(readOwnerCleanupDisposition(owner)).toStrictEqual({ state: "not-started" });

    expect(() => readOwnerCleanupDisposition({} as Owner)).toThrow(TypeError);

    const retirement = app.dispose();

    expect(reentrantRetirement).toBe(retirement);
    expect(readOwnerCleanupDisposition(owner)).toStrictEqual({ state: "pending" });
    expect(owner.state).toBe("destroyed");
    expect(target.textContent).toBe("");
    expect(order).toStrictEqual(["second cleanup", "async cleanup"]);

    let finished = false;

    void retirement.then(
      () => {
        finished = true;
      },
      () => {
        finished = true;
      },
    );
    await app.settled();

    expect(finished).toBe(false);

    releaseCleanup();
    await retirement;

    expect(readOwnerCleanupDisposition(owner)).toStrictEqual({ state: "settled" });

    expect(shared.get()).toBe(1);
    expect(ownerWriteFailure).toMatchObject({ kind: "disposed" });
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

  test("sync-first disposal reports async cleanup once and later joins the same outcome", async () => {
    const errors: unknown[] = [];
    const asynchronousFailure = Object.freeze({ message: "asynchronous cleanup failed" });
    const synchronousFailure = Object.freeze({ message: "synchronous cleanup failed" });
    let owner!: Owner;
    const App = defineComponent((current) => {
      owner = current;
      const client = createClient(current);

      client.cleanup(() => {
        throw synchronousFailure;
      });
      client.cleanup(() => Promise.reject(asynchronousFailure));

      return text(current, () => "ready");
    });
    const app = mount(container(), App, {}, { onError: (error) => errors.push(error) });

    await app.settled();

    expect(readOwnerCleanupDisposition(owner)).toStrictEqual({ state: "not-started" });

    app.disposeSync();

    expect(errors).toHaveLength(1);
    expect((errors[0] as AggregateError).errors).toStrictEqual([synchronousFailure]);

    const retirement = app.dispose();

    expect(app.dispose()).toBe(retirement);
    await expect(retirement).rejects.toMatchObject({
      errors: [asynchronousFailure, synchronousFailure],
    });

    expect(readOwnerCleanupDisposition(owner)).toStrictEqual({ state: "settled" });

    expect(errors).toHaveLength(2);
    expect((errors[1] as AggregateError).errors).toStrictEqual([asynchronousFailure]);
  });

  test("cleanup retirement cycles reject as incomplete without waiting on themselves", async () => {
    let rootOwner!: Owner;
    let childOwner!: Owner;
    let disposeApplication!: () => Promise<void>;
    let settleWrapperDisposal!: () => void;
    const wrapperDisposal = new Promise<void>((resolve) => {
      settleWrapperDisposal = resolve;
    });
    const Child = defineComponent((owner) => {
      childOwner = owner;
      createClient(owner).cleanup(() => disposeApplication());

      return text(owner, () => "child");
    });
    const App = defineComponent((owner) => {
      rootOwner = owner;
      const client = createClient(owner);

      client.cleanup(() => wrapperDisposal);
      client.cleanup(() => {
        childOwner.dispose();
      });
      client.cleanup(() => disposeApplication());

      return component(owner, Child, {});
    });
    const app = mount(container(), App, {});

    disposeApplication = () => app.dispose();
    registerOwnerDisposalPromiseAlias(rootOwner, wrapperDisposal);

    await app.settled();

    const retirement = app.dispose();

    settleWrapperDisposal();

    const outcome = await retirement.then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(outcome).toBeInstanceOf(AggregateError);
    const failures = (outcome as AggregateError).errors;

    expect(failures).toHaveLength(3);
    expect(
      failures.every(
        (error) =>
          error &&
          typeof error === "object" &&
          "kind" in error &&
          error.kind === "cleanup-retirement-cycle" &&
          "incomplete" in error &&
          error.incomplete === true,
      ),
    ).toBe(true);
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

    await expect(app.dispose()).rejects.toThrow();

    expect(raw.get()).toBe(0);

    expect(errors).toStrictEqual([]);
  });

  test("source-less DOM callbacks suppress member work and retain one cleanup", async () => {
    const window = new Window({ url: "https://runtime-lifecycle.test/" });
    const runtimeWindow = window as unknown as Parameters<
      typeof createDevelopmentControlSession
    >[0];
    const rootId = "runtime-lifecycle-suppression";
    const initialAssetAttemptId = "11111111-1111-4111-8111-111111111111";
    const initialPublication = Object.freeze({
      epoch: "runtime-lifecycle",
      sequence: 1,
      buildIdentity: "sha256-" + "0".repeat(64),
    });
    let control: ReturnType<typeof createDevelopmentControlSession> | undefined;
    let app: ReturnType<typeof mount> | undefined;
    let disposal: Promise<void> | undefined;

    try {
      control = createDevelopmentControlSession(
        runtimeWindow,
        rootId,
        new URL("/_hesperia/control", runtimeWindow.location.href),
      );
      const retentionRoot: DevelopmentRetentionRoot = createDevelopmentRetentionRoot(
        runtimeWindow.document,
        control,
        { root: rootId, initialAssetAttemptId, initialPublication, nativeImportSites: [] },
      );
      const membership = Object.freeze({
        kind: "initial" as const,
        installedPublication: initialPublication,
        assetAttemptId: initialAssetAttemptId,
      });
      let owner!: Owner;
      let member!: DevelopmentMemberRetention;
      let workCalls = 0;
      let workCallsAtRefusal = -1;
      let cleanupCalls = 0;
      let suppressedInHandler = false;
      let workRefusal: unknown;

      const work = () => {
        workCalls += 1;
      };
      const runWork = () => {
        const acquisition = beginDevelopmentMemberAcquisition(
          member,
          initialAssetAttemptId,
          "work",
          work,
        );

        try {
          work();
        } catch (cause) {
          failDevelopmentSynchronousWork(acquisition, cause);
          throw cause;
        }

        completeDevelopmentSynchronousWork(acquisition);
      };
      const App = defineComponent((actualOwner) => {
        owner = actualOwner;
        member = registerDevelopmentRootOwner(actualOwner, retentionRoot, membership);
        const client = createClient(actualOwner);

        return element(actualOwner, "button", {
          "on:click": () => {
            suppressedInHandler = isDevelopmentOwnerSourceSuppressed(actualOwner);

            try {
              runWork();
            } catch (cause) {
              workRefusal = cause;
            }

            workCallsAtRefusal = workCalls;
            client.cleanup(() => {
              cleanupCalls += 1;
            });
          },
        });
      });

      app = mount(runtimeWindow.document.body, App, {});
      expect(
        recordDevelopmentRootMounted(retentionRoot, initialPublication, initialAssetAttemptId),
      ).toBeDefined();
      await app.settled();

      runWork();

      expect(workCalls).toBe(1);

      runtimeWindow.document.querySelector("button")!.click();

      expect(suppressedInHandler).toBe(true);
      expect(workRefusal).toBeInstanceOf(TypeError);
      expect((workRefusal as Error).message).toContain("source-less callback scope");
      expect(workCallsAtRefusal).toBe(1);
      expect(workCalls).toBe(1);
      expect(cleanupCalls).toBe(0);
      expect(isDevelopmentOwnerSourceSuppressed(owner)).toBe(false);

      runWork();

      expect(workCalls).toBe(2);

      const sentinel = new Error("callback sentinel");
      let suppressedBeforeThrow = false;
      let bridgeFailure: unknown;

      try {
        invokeDevelopmentOwnerFunction(
          owner,
          () => {
            suppressedBeforeThrow = isDevelopmentOwnerSourceSuppressed(owner);
            throw sentinel;
          },
          undefined,
          [],
        );
      } catch (cause) {
        bridgeFailure = cause;
      }

      expect(suppressedBeforeThrow).toBe(true);
      expect(bridgeFailure).toBe(sentinel);
      expect(isDevelopmentOwnerSourceSuppressed(owner)).toBe(false);

      runWork();

      expect(workCalls).toBe(3);

      disposal = app.dispose();
      expect(app.dispose()).toBe(disposal);
      await disposal;

      expect(cleanupCalls).toBe(1);
    } finally {
      try {
        if (app) {
          disposal ??= app.dispose();
          await disposal.catch(() => undefined);
        }
      } finally {
        try {
          if (control) {
            const ended = endDevelopmentControlSession(control, new Error("test cleanup"));

            await Promise.all(ended.operations);
            expect(ended.pagehideOutcome).toStrictEqual({ state: "removed" });
            expect(ended.abortFailures).toStrictEqual([]);
          }
        } finally {
          window.close();
        }
      }
    }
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

    const retirement = app.dispose();

    expect(events).toStrictEqual(["mounted"]);

    expect(childOwner.state).toBe("destroyed");

    await retirement;

    expect(readOwnerCleanupDisposition(childOwner)).toStrictEqual({ state: "settled" });
  });
});
