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
  const faults: unknown[] = [];
  const App = defineComponent((owner) => {
    input = element(owner, "input", { value: "local" });
    content = createClient(owner).state<Rendered>([input, ["first", null, false]]);
    return element(owner, "section", {}, [child(owner, content)]);
  });
  const application = mount(document.body, App, {}, { onError: (error) => faults.push(error) });

  try {
    expect(faults).toStrictEqual([]);

    const section = document.querySelector("section")!;
    const scalar = [...section.childNodes].find((node) => node.nodeType === 3)!;

    input.focus();

    content.set([input, ["second", undefined]]);

    expect(section.textContent).toBe("second");

    expect(document.querySelector("input")).toBe(input);

    expect(document.activeElement).toBe(input);

    expect([...section.childNodes].find((node) => node.nodeType === 3)).toBe(scalar);

    content.set(["third", input]);

    expect(section.textContent).toBe("third");

    expect(document.querySelector("input")).toBe(input);

    content.set([]);

    expect(section.textContent).toBe("");

    expect(document.querySelector("input")).toBeNull();
  } finally {
    application.dispose();

    await window.happyDOM.close();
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
