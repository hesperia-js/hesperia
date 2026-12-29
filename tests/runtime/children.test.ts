import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { createClient, type State } from "../../packages/hesperia/src/client.ts";
import {
  child,
  component,
  defineComponent,
  dynamic,
  element,
  mount,
  nativeLayoutRangeFor,
  text,
  type Rendered,
} from "../../packages/hesperia/src/runtime/dom.ts";

test("textContent detaches child DOM without ending its Owner lifetime", async () => {
  const window = new Window();
  const document = window.document as unknown as Document;
  let prefix!: State<string>;
  let childText!: State<string>;
  let readBinding!: () => HTMLButtonElement | undefined;
  let button!: HTMLButtonElement;
  let parent!: HTMLDivElement;
  let calls = 0;
  let cleanupStarted = false;
  let releaseCleanup!: () => void;
  const cleanup = new Promise<void>((resolve) => {
    releaseCleanup = resolve;
  });
  const errors: unknown[] = [];
  let dispose: (() => Promise<void>) | undefined;
  let retirement: Promise<void> | undefined;
  let retirementJoined = false;
  let hasPrimaryFailure = false;
  let primaryFailure: unknown;
  const cleanupFailures: unknown[] = [];

  const Child = defineComponent((owner) => {
    const client = createClient(owner);

    childText = client.state("child");
    const binding = client.unsafeBind<HTMLButtonElement>();

    readBinding = binding;
    owner.onCleanup(() => {
      cleanupStarted = true;

      return cleanup;
    });
    button = element(owner, "button", { bind: binding, "on:click": () => calls++ }, [
      text(owner, () => childText()),
    ]) as HTMLButtonElement;

    return button;
  });
  const App = defineComponent((owner) => {
    prefix = createClient(owner).state("prefix");
    parent = element(owner, "div", { textContent: dynamic(prefix) }, [
      component(owner, Child, {}, "retained-child"),
    ]) as HTMLDivElement;

    return parent;
  });

  try {
    const application = mount(document.body, App, {}, { onError: (error) => errors.push(error) });

    dispose = () => application.dispose();

    expect(parent.textContent).toBe("prefixchild");

    expect(readBinding()).toBe(button);

    prefix.set("replacement");

    await window.happyDOM.whenAsyncComplete();

    await application.settled();

    expect(parent.textContent).toBe("replacement");

    expect(button.parentNode).toBeNull();

    expect(readBinding()).toBeUndefined();

    expect(cleanupStarted).toBe(false);

    expect(errors).toHaveLength(1);

    expect((errors[0] as Error).message).toContain("removed from its rendered tree");

    childText.set("updated");

    await application.settled();

    expect(button.textContent).toBe("updated");

    expect(parent.contains(button)).toBe(false);

    button.click();

    expect(calls).toBe(1);

    let disposed = false;

    retirement = application.dispose();
    dispose = () => retirement!;
    const retirementObservation = retirement.then(
      () => {
        disposed = true;
      },
      () => {
        disposed = true;
      },
    );

    expect(cleanupStarted).toBe(true);

    expect(disposed).toBe(false);

    releaseCleanup();

    try {
      await retirement;
    } finally {
      retirementJoined = true;
    }

    await retirementObservation;

    expect(disposed).toBe(true);

    button.click();

    expect(calls).toBe(1);
  } catch (failure) {
    hasPrimaryFailure = true;
    primaryFailure = failure;
  } finally {
    releaseCleanup();

    if (retirement && !retirementJoined) {
      try {
        await retirement;
      } catch (failure) {
        cleanupFailures.push(failure);
      }
    } else if (!retirement && dispose) {
      try {
        await dispose();
      } catch (failure) {
        cleanupFailures.push(failure);
      }
    }

    try {
      await window.happyDOM.close();
    } catch (failure) {
      cleanupFailures.push(failure);
    }
  }

  if (hasPrimaryFailure) {
    if (cleanupFailures.length > 0)
      throw new AggregateError(
        [primaryFailure, ...cleanupFailures],
        "textContent child Owner assertions and cleanup failed",
        { cause: primaryFailure },
      );

    throw primaryFailure;
  }

  if (cleanupFailures.length > 0)
    throw new AggregateError(cleanupFailures, "textContent child Owner test cleanup failed", {
      cause: cleanupFailures[0],
    });
});
test("reactive children preserve native siblings and scalar text across nested array updates", async () => {
  const window = new Window();
  const document = window.document as unknown as Document;
  let content!: State<Rendered>;
  let input!: HTMLInputElement;
  let replacement!: HTMLInputElement;
  let outlet!: DocumentFragment;
  const before = document.createComment("before");
  const after = document.createComment("after");
  let releases = 0;
  const faults: unknown[] = [];
  const App = defineComponent((owner) => {
    input = element(owner, "input", { value: "local" });
    replacement = element(owner, "input", { value: "replacement" });

    owner.onCleanup(() => {
      releases++;
    });

    content = createClient(owner).state<Rendered>([input, ["first", null, false]]);
    outlet = child(owner, content);

    return element(owner, "section", {}, [before, outlet, after]);
  });
  let delivered = 0;
  const observer = new window.MutationObserver((records) => {
    delivered += records.length;
  });
  const childListChanges = () => {
    const count = delivered + observer.takeRecords().length;

    delivered = 0;

    return count;
  };
  const application = mount(document.body, App, {}, { onError: (error) => faults.push(error) });

  try {
    expect(faults).toStrictEqual([]);

    const section = document.querySelector("section")!;
    const range = nativeLayoutRangeFor(outlet)!;
    const scalar = input.nextSibling!;
    const start = input.previousSibling!;
    const end = scalar.nextSibling!;
    const revision = range.revision;

    expect(start.previousSibling).toBe(before);
    expect(end.nextSibling).toBe(after);
    expect(scalar.nodeType).toBe(3);
    expect(start.nodeType).toBe(8);
    expect(end.nodeType).toBe(8);

    input.focus();

    expect(document.activeElement).toBe(input);
    observer.observe(window.document.body, { childList: true, subtree: true });
    content.set([input, ["second", undefined]]);

    expect(childListChanges()).toBe(0);
    expect(input.isConnected).toBe(true);
    expect(range.revision).toBe(revision + 1);
    expect(range.parts[0]).toBe(input);
    expect(range.parts[1]).toBe(scalar);

    expect(scalar.textContent).toBe("second");
    expect(section.textContent).toBe("second");

    expect(document.querySelector("input")).toBe(input);

    expect(document.activeElement).toBe(input);

    expect([...section.childNodes].find((node) => node.nodeType === 3)).toBe(scalar);
    expect(input.nextSibling).toBe(scalar);
    expect(start.nextSibling).toBe(input);
    expect(scalar.nextSibling).toBe(end);

    content.set(["third", input]);

    expect(section.textContent).toBe("third");
    expect(start.nextSibling?.textContent).toBe("third");
    expect(input.previousSibling).toBe(start.nextSibling);
    expect(input.nextSibling).toBe(end);
    expect(range.revision).toBe(revision + 2);
    expect(range.parts[0]).toBe(start.nextSibling);
    expect(range.parts[1]).toBe(input);
    expect(childListChanges()).toBeGreaterThan(0);

    expect(document.querySelector("input")).toBe(input);

    content.set(["third", replacement]);

    expect(input.isConnected).toBe(false);
    expect(replacement.isConnected).toBe(true);
    expect(document.querySelector("input")).toBe(replacement);
    expect(replacement.previousSibling).toBe(start.nextSibling);
    expect(replacement.nextSibling).toBe(end);
    expect(range.revision).toBe(revision + 3);
    expect(range.parts[0]).toBe(start.nextSibling);
    expect(range.parts[1]).toBe(replacement);
    expect(childListChanges()).toBeGreaterThan(0);

    content.set([]);

    expect(section.textContent).toBe("");
    expect(range.revision).toBe(revision + 4);
    expect(range.parts).toHaveLength(0);
    expect(childListChanges()).toBeGreaterThan(0);
    expect(start.previousSibling).toBe(before);
    expect(end.nextSibling).toBe(after);
    expect(start.nextSibling).toBe(end);
    expect(replacement.isConnected).toBe(false);
    expect(faults).toStrictEqual([]);
    expect(releases).toBe(0);

    expect(document.querySelector("input")).toBeNull();

    content.set([input, "restored"]);
    input.focus();
    expect(childListChanges()).toBeGreaterThan(0);

    const cyclic: Rendered[] = [];

    cyclic.push(cyclic);
    content.set([input, "unpublished", cyclic]);

    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({ kind: "render-value" });
    expect(childListChanges()).toBe(0);
    expect(document.activeElement).toBe(input);
    expect(section.textContent).toBe("restored");
    expect(range.revision).toBe(revision + 5);
    expect(range.parts[0]).toBe(input);
    expect(range.parts[1]).toBe(input.nextSibling);
    expect(start.nextSibling).toBe(input);
    expect(input.nextSibling?.nextSibling).toBe(end);
  } finally {
    observer.disconnect();

    try {
      await application.dispose();
      expect(releases).toBe(1);
      expect(nativeLayoutRangeFor(outlet)).toBeUndefined();
      expect(document.querySelector("section")).toBeNull();
    } finally {
      await window.happyDOM.close();
    }
  }
});

test("a retained child validates nested range markers before publishing its revision", async () => {
  const window = new Window();
  const document = window.document as unknown as Document;
  const faults: unknown[] = [];
  let content!: State<Rendered>;
  let nested!: DocumentFragment;
  let container!: DocumentFragment;
  let wrapper!: HTMLElement;
  const App = defineComponent((owner) => {
    nested = child(owner, () => "nested");
    wrapper = element(owner, "div", {}, [nested]);
    content = createClient(owner).state<Rendered>([wrapper, "first"]);
    container = child(owner, content);

    return container;
  });
  const application = mount(document.body, App, {}, { onError: (error) => faults.push(error) });

  try {
    const outer = nativeLayoutRangeFor(container)!;
    const inner = nativeLayoutRangeFor(nested)!;
    const end = inner.segments[0]!.end;
    const initialRevision = outer.revision;
    const innerRevision = inner.revision;

    content.set([wrapper, "second"]);

    expect(outer.revision).toBe(initialRevision + 1);
    expect(inner.revision).toBe(innerRevision);
    expect(wrapper.nextSibling?.textContent).toBe("second");
    expect(wrapper.textContent).toBe("nested");

    expect(faults).toStrictEqual([]);
    expect(end.parentNode).toBe(wrapper);
    expect(wrapper.isConnected).toBe(true);
    wrapper.removeChild(end);

    try {
      content.set([wrapper, ["second", false]]);

      expect(faults).toHaveLength(1);
      expect(faults[0]).toMatchObject({ kind: "native-range" });
      expect(outer.revision).toBe(initialRevision + 1);
      expect(inner.revision).toBe(innerRevision);
      expect(wrapper.nextSibling?.textContent).toBe("second");
      expect(outer.parts[0]).toBe(wrapper);
      expect(wrapper.isConnected).toBe(true);
    } finally {
      wrapper.appendChild(end);
    }
  } finally {
    try {
      await application.dispose();
    } finally {
      await window.happyDOM.close();
    }
  }
});

test("a child update stops if its Owner retires while reading or checking siblings", async () => {
  for (const phase of ["read", "sibling"]) {
    const window = new Window();
    const document = window.document as unknown as Document;
    const faults: unknown[] = [];
    let armed = false;
    let content!: State<Rendered>;
    let outlet!: DocumentFragment;
    let input!: HTMLInputElement;
    let retirement: Promise<void> | undefined;
    let retiredReads = 0;
    const App = defineComponent((owner) => {
      input = element(owner, "input");
      content = createClient(owner).state<Rendered>([input]);
      outlet = child(owner, () => {
        const next = content();

        if (armed && phase === "read") retire();

        return next;
      });

      return outlet;
    });
    const application = mount(document.body, App, {}, { onError: (error) => faults.push(error) });

    function retire(): void {
      retirement ??= application.dispose();
    }

    try {
      const range = nativeLayoutRangeFor(outlet)!;
      const initial = range.revision;

      content.set([input, false]);

      expect(range.revision).toBe(initial + 1);
      expect(faults).toStrictEqual([]);
      expect(input.isConnected).toBe(true);
      armed = true;

      if (phase === "sibling") {
        Object.defineProperty(input, "nextSibling", {
          configurable: true,
          get() {
            Reflect.deleteProperty(input, "nextSibling");

            const end = input.nextSibling;

            retire();

            const descendants = input.childNodes;

            Object.defineProperty(input, "childNodes", {
              configurable: true,
              get() {
                retiredReads++;

                return descendants;
              },
            });

            return end;
          },
        });
      }

      content.set([[input]]);

      expect(retirement).toBeDefined();
      expect(retiredReads).toBe(0);
      expect(faults).toHaveLength(1);
      expect(faults[0]).toMatchObject({ kind: "disposed" });
      expect(range.revision).toBe(initial + 1);
      expect(nativeLayoutRangeFor(outlet)).toBeUndefined();
      expect(input.isConnected).toBe(false);
    } finally {
      if (phase === "sibling") {
        Reflect.deleteProperty(input, "nextSibling");
        Reflect.deleteProperty(input, "childNodes");
      }

      try {
        await (retirement ?? application.dispose());
      } finally {
        await window.happyDOM.close();
      }
    }
  }
});

test("replacing a rendered fragment removes descendants added after its initial installation", async () => {
  const window = new Window();
  const document = window.document as unknown as Document;
  let content!: State<Rendered>;
  let nested!: State<Rendered>;
  const App = defineComponent((owner) => {
    nested = createClient(owner).state<Rendered>("first");
    const fragment = child(owner, nested);

    content = createClient(owner).state<Rendered>([fragment]);
    return child(owner, content);
  });
  const faults: unknown[] = [];
  const application = mount(document.body, App, {}, { onError: (error) => faults.push(error) });

  try {
    expect(faults).toStrictEqual([]);

    nested.set(["later", "nodes"]);

    expect(document.body.textContent).toBe("laternodes");

    content.set("replacement");

    expect(document.body.textContent).toBe("replacement");
  } finally {
    application.dispose();

    await window.happyDOM.close();
  }
});

test("adjacent live child ranges share one table body and preserve moved component rows", async () => {
  const window = new Window();
  const document = window.document as unknown as Document;
  let left!: State<Rendered[]>;
  let right!: State<Rendered[]>;
  let rowAValue!: State<string>;
  const cleanups: string[] = [];
  let rowA!: Rendered;
  let rowB!: Rendered;
  const separator = document.createComment("native-table-separator");
  const whitespace = document.createTextNode(" ");

  const RowA = defineComponent((owner) => {
    rowAValue = createClient(owner).state("A");
    owner.onCleanup(() => cleanups.push("row-a"));
    return element(owner, "tr", { id: "shared-range-row-a" }, [
      element(owner, "td", {}, [text(owner, () => rowAValue())]),
    ]);
  });
  const RowB = defineComponent((owner) => {
    owner.onCleanup(() => cleanups.push("row-b"));
    return element(owner, "tr", { id: "shared-range-row-b" }, [
      element(owner, "td", {}, [text(owner, () => "B")]),
    ]);
  });
  const App = defineComponent((owner) => {
    rowA = component(owner, RowA, {}, "shared-range-row-a");
    rowB = component(owner, RowB, {}, "shared-range-row-b");
    left = createClient(owner).state<Rendered[]>([rowA]);
    right = createClient(owner).state<Rendered[]>([separator, whitespace, rowB]);
    return element(owner, "table", { id: "shared-range-table" }, [
      child(owner, left),
      child(owner, right),
    ]);
  });
  let application: ReturnType<typeof mount> | undefined;
  let disposed = false;

  try {
    application = mount(document.body, App, {});
    await application.settled();

    const table = document.querySelector<HTMLTableElement>("#shared-range-table")!;
    const rowAElement = document.querySelector<HTMLTableRowElement>("#shared-range-row-a")!;
    const rowBElement = document.querySelector<HTMLTableRowElement>("#shared-range-row-b")!;
    const htmlNamespace = "http://www.w3.org/1999/xhtml";
    const bodies = () =>
      [...table.children].map((node) => {
        if (node.namespaceURI !== htmlNamespace || node.localName !== "tbody") {
          throw new Error("Unexpected direct table element");
        }

        return node;
      });
    const directRowIds = (body: Element) => {
      if (body.namespaceURI !== htmlNamespace || body.localName !== "tbody") {
        throw new Error("Unexpected table body element");
      }

      return [...body.children].map((node) => {
        if (node.namespaceURI !== htmlNamespace || node.localName !== "tr") {
          throw new Error("Unexpected direct element in shared-range table body");
        }

        return node.id;
      });
    };

    expect(bodies()).toHaveLength(1);
    expect(separator.parentNode).toBe(bodies()[0]!);
    expect(whitespace.parentNode).toBe(bodies()[0]!);
    expect(directRowIds(bodies()[0]!)).toStrictEqual(["shared-range-row-a", "shared-range-row-b"]);

    rowAValue.set("A updated");
    await application.settled();
    expect(rowAElement.cells[0]?.textContent).toBe("A updated");

    left.set([]);
    await application.settled();
    expect(bodies()).toHaveLength(1);
    expect(directRowIds(bodies()[0]!)).toStrictEqual(["shared-range-row-b"]);
    expect(separator.parentNode).toBe(table);
    expect(whitespace.parentNode).toBe(table);
    expect(cleanups).toStrictEqual([]);

    right.set([rowB, separator, whitespace, rowA]);
    await application.settled();
    expect(bodies()).toHaveLength(1);
    expect(directRowIds(bodies()[0]!)).toStrictEqual(["shared-range-row-b", "shared-range-row-a"]);
    expect(separator.parentNode).toBe(bodies()[0]!);
    expect(whitespace.parentNode).toBe(bodies()[0]!);
    expect(document.querySelector("#shared-range-row-a")).toBe(rowAElement);
    expect(document.querySelector("#shared-range-row-b")).toBe(rowBElement);
    expect(rowAElement.cells[0]?.textContent).toBe("A updated");
    expect(cleanups).toStrictEqual([]);

    right.set([]);
    await application.settled();
    expect(bodies()).toHaveLength(0);
    expect(table.querySelectorAll("tr")).toHaveLength(0);
    expect(separator.parentNode).toBeNull();
    expect(whitespace.parentNode).toBeNull();
    expect(cleanups).toStrictEqual([]);

    left.set([rowA]);
    right.set([separator, whitespace, rowB]);
    await application.settled();
    expect(bodies()).toHaveLength(1);
    expect(directRowIds(bodies()[0]!)).toStrictEqual(["shared-range-row-a", "shared-range-row-b"]);
    expect(document.querySelector("#shared-range-row-a")).toBe(rowAElement);
    expect(document.querySelector("#shared-range-row-b")).toBe(rowBElement);
    expect(separator.parentNode).toBe(bodies()[0]!);
    expect(whitespace.parentNode).toBe(bodies()[0]!);

    await application.dispose();
    disposed = true;
    expect(cleanups.sort()).toStrictEqual(["row-a", "row-b"]);
    expect(table.childNodes).toHaveLength(0);
  } finally {
    if (application && !disposed) await application.dispose();
    await window.happyDOM.close();
  }
});
