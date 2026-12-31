import {
  componentItem,
  createClient,
  defineComponent,
  element,
  mount,
  region,
} from "hesperia/runtime";
import Structure, {
  getPanelCleanupCount,
  getStructureControls,
  setStructureDispose,
} from "../Structure.tsx";

export async function probeListCreator(wrappedFirst: boolean) {
  const native = Document.prototype.createElement;
  const options = { is: "getter-emphasis" };
  const callbacks: string[] = [];
  let supported = false;
  let customized = false;
  let masked = false;
  let reads = 0;
  let wrapperCalls = 0;
  let receiver = false;
  let cleanups = 0;
  let lift: (() => void) | undefined;

  class GetterEmphasis extends HTMLElement {
    connectedCallback() {
      callbacks.push("connect");
    }

    disconnectedCallback() {
      callbacks.push("disconnect");
    }
  }

  try {
    customElements.define(options.is, GetterEmphasis, { extends: "em" });
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "NotSupportedError")) throw error;
  }

  // Registration can succeed even when element creation ignores the is option.
  if (customElements.get(options.is) === GetterEmphasis) {
    const probe: HTMLElement = Reflect.apply(native, document, ["em", options]);

    try {
      document.body.append(probe);
      supported = probe instanceof GetterEmphasis;
    } finally {
      probe.remove();
      callbacks.length = 0;
    }
  }

  function wrapped(this: Document, tag: string) {
    receiver = this === document;
    wrapperCalls++;
    const node: HTMLElement = Reflect.apply(native, this, [tag, options]);

    customized = node instanceof GetterEmphasis;

    if (customized) {
      node.removeAttribute("is");
      Object.setPrototypeOf(node, HTMLElement.prototype);
      masked =
        !node.hasAttribute("is") &&
        node.matches(":defined") &&
        Object.getPrototypeOf(node) === HTMLElement.prototype;
    }

    return node;
  }

  const Row = defineComponent<{ id: number }>((owner, props) => {
    const id = props.id();

    createClient(owner).cleanup(() => {
      cleanups++;
    });

    if (id !== 2) return element(owner, "li", {}, [element(owner, "em", {}, [String(id)])]);

    const previous = Object.getOwnPropertyDescriptor(document, "createElement");
    let emphasis: HTMLElement;

    Object.defineProperty(document, "createElement", {
      configurable: true,
      get() {
        reads++;
        return (reads === 1) === wrappedFirst ? wrapped : native;
      },
    });

    try {
      emphasis = element(owner, "em", {}, [String(id)]);
    } finally {
      if (previous) Object.defineProperty(document, "createElement", previous);
      else Reflect.deleteProperty(document, "createElement");
    }

    return element(owner, "li", {}, [emphasis]);
  });

  const List = defineComponent((owner) => {
    const ids = createClient(owner).state([0, 1, 2]);

    lift = () => ids.set([2, 0, 1]);

    return element(owner, "ul", {}, [
      region(owner, "accessor-list", () =>
        ids().map((id) => componentItem(Row, { id }, "accessor-row", id)),
      ),
    ]);
  });

  const container = document.createElement("div");

  document.body.append(container);

  try {
    const mounted = mount(container, List, {});
    let retirement: Promise<void> | undefined;

    try {
      await mounted.settled();

      const list = container.querySelector("ul")!;
      const rows = [...list.children];
      const lifted = rows[2]!;
      const emphasis = lifted.firstElementChild!;
      const start = lifted.previousSibling!;
      const marker = document.createRange();
      const inner = document.createRange();

      marker.selectNodeContents(start);
      inner.selectNodeContents(emphasis);
      lift!();
      await mounted.settled();

      const placement = {
        capable: typeof list.moveBefore === "function" && typeof list.getAnimations === "function",
        markerIsComment: start.nodeType === Node.COMMENT_NODE,
        markerPreserved: !marker.collapsed && marker.startContainer === start,
        innerPreserved: !inner.collapsed && inner.startContainer === emphasis,
        order: [...list.children].map((row) => rows.indexOf(row)),
        preserved: lifted.firstElementChild === emphasis,
        beforeDisposal: cleanups,
        afterLift: [...callbacks],
      };

      retirement = mounted.dispose();
      await retirement;

      return {
        ...placement,
        reads,
        wrapperCalls,
        receiver,
        supported,
        customized,
        masked,
        callbacks,
        cleanups,
        empty: !container.hasChildNodes(),
      };
    } finally {
      await (retirement ?? mounted.dispose());
    }
  } finally {
    container.remove();
  }
}

const errors: string[] = [];
const warnings: string[] = [];
const app = mount(
  document.getElementById("app")!,
  Structure,
  {},
  {
    onError: (error) =>
      errors.push(error instanceof Error ? (error.stack ?? error.message) : String(error)),
    warn: (warning) => warnings.push(warning),
    development: true,
  },
);

setStructureDispose(() => app.dispose());

document.getElementById("remove")!.addEventListener("click", () => app.dispose());

Object.assign(globalThis, {
  structureFixture: {
    errors,
    warnings,

    get panelCleanups() {
      return getPanelCleanupCount();
    },

    controls: getStructureControls(),
    probeListCreator,
    settled: () => app.settled(),

    dispose() {
      app.dispose();
    },
  },
});

await app.settled();

document.documentElement.dataset.ready = "true";
