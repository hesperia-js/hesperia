import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { nativeProgressivePolicyV1 } from "../../packages/hosting/src/progressive-policy.ts";
import { createClient, type State } from "../../packages/hesperia/src/client.ts";
import {
  component,
  defineComponent,
  dynamic,
  element,
  mount,
  progressiveNativeOutputDigest,
} from "../../packages/hesperia/src/runtime/index.ts";
import type { WritableBinding } from "../../packages/hesperia/src/runtime/binding.ts";

const windows: Window[] = [];

afterEach(() => {
  for (const window of windows.splice(0)) window.close();
});

function container(): Element {
  const window = new Window();

  windows.push(window);

  return window.document.body as unknown as Element;
}

test("native progressive digest counts the template content fragment at the fixed node limit", async () => {
  const target = container();
  const document = target.ownerDocument;
  const region = document.createDocumentFragment();
  const template = document.createElement("template");

  for (let index = 0; index < 2_046; index++) {
    const span = document.createElement("span");

    span.appendChild(document.createTextNode("x"));
    template.content.appendChild(span);
  }

  region.appendChild(template);
  region.appendChild(document.createTextNode("x"));

  await expect(progressiveNativeOutputDigest(region, nativeProgressivePolicyV1)).resolves.toMatch(
    /^[0-9a-f]{64}$/u,
  );

  template.content.appendChild(document.createComment(""));

  await expect(
    progressiveNativeOutputDigest(region, nativeProgressivePolicyV1),
  ).rejects.toMatchObject({
    name: "RenderFault",
    kind: "resume-progressive",
    message: "A progressive template exceeded its finite node limit",
  });
});

test("native event callbacks receive the element and are released with its owner", () => {
  const target = container();
  const errors: unknown[] = [];
  const failure = new Error("event failed");
  let button!: HTMLButtonElement;
  let receiverWasButton = false;
  let calls = 0;
  const App = defineComponent((owner) => {
    button = element(owner, "button", {
      "on:click": function (this: HTMLButtonElement) {
        receiverWasButton = this === button;
        calls++;
        throw failure;
      },
    });
    return button;
  });

  const app = mount(target, App, {}, { onError: (error) => errors.push(error) });

  button.click();

  expect(receiverWasButton).toBe(true);

  expect(calls).toBe(1);

  expect(errors).toStrictEqual([failure]);

  app.dispose();

  button.textContent = "still native";

  button.click();

  expect(button.textContent).toBe("still native");

  expect(calls).toBe(1);

  expect(errors).toStrictEqual([failure]);
});

test("dynamic native properties reset and ordinary attributes are removed", () => {
  const target = container();
  let value!: State<string | undefined>;
  let checked!: State<boolean | undefined>;
  let title!: State<string | undefined>;
  let input!: HTMLInputElement;
  const App = defineComponent((owner) => {
    const client = createClient(owner);

    value = client.state<string | undefined>("initial");
    checked = client.state<boolean | undefined>(true);
    title = client.state<string | undefined>("label");
    input = element(owner, "input", {
      value: dynamic(value),
      checked: dynamic(checked),
      title: dynamic(title),
    });
    return input;
  });

  const app = mount(target, App, {});

  expect(input.value).toBe("initial");

  expect(input.checked).toBe(true);

  expect(input.getAttribute("title")).toBe("label");

  value.set(undefined);

  checked.set(undefined);

  title.set(undefined);

  expect(input.value).toBe("");

  expect(input.checked).toBe(false);

  expect(input.hasAttribute("title")).toBe(false);

  app.dispose();
});

test("ARIA booleans use string values and HTML aliases follow native context", async () => {
  const target = container();
  let pressed!: State<boolean | undefined>;
  let button!: HTMLButtonElement;
  let label!: HTMLLabelElement;
  let generic!: HTMLDivElement;
  let svg!: SVGSVGElement;
  let svgTitle!: SVGTitleElement;
  let dispose: (() => Promise<void>) | undefined;
  let hasPrimaryFailure = false;
  let primaryFailure: unknown;
  const cleanupFailures: unknown[] = [];

  try {
    const App = defineComponent((owner) => {
      const client = createClient(owner);

      pressed = client.state<boolean | undefined>(false);
      button = element(owner, "button", {
        "aria-pressed": dynamic(pressed),
        "ARIA-hidden": true,
        disabled: true,
      });
      label = element(owner, "label", { htmlFor: "field", className: "field-label" });
      generic = element(owner, "div", { htmlFor: "not-a-label", className: "group" });
      svg = element(
        owner,
        "svg",
        {
          className: "shape",
          htmlFor: "svg-target",
          "aria-label": false,
          "ARIA-hidden": true,
        },
        [],
        "http://www.w3.org/2000/svg",
      ) as SVGSVGElement;
      svgTitle = element(
        owner,
        "title",
        {},
        ["SVG title"],
        "http://www.w3.org/2000/svg",
      ) as SVGTitleElement;

      return [
        button,
        label,
        element(owner, "output", { htmlFor: "field" }),
        generic,
        svg,
        svgTitle,
      ];
    });

    const application = mount(target, App, {});

    dispose = () => application.dispose();

    expect(button.getAttribute("aria-pressed")).toBe("false");

    expect(button.getAttribute("aria-hidden")).toBe("true");
    expect(button.getAttribute("disabled")).toBe("");

    pressed.set(true);

    expect(button.getAttribute("aria-pressed")).toBe("true");

    pressed.set(undefined);

    expect(button.hasAttribute("aria-pressed")).toBe(false);

    expect(label.getAttribute("for")).toBe("field");

    expect(label.hasAttribute("htmlfor")).toBe(false);

    expect(label.getAttribute("class")).toBe("field-label");
    expect(target.querySelector("output")?.getAttribute("for")).toBe("field");

    expect(generic.getAttribute("for")).toBeNull();

    expect(generic.getAttribute("htmlfor")).toBe("not-a-label");

    expect(generic.getAttribute("class")).toBe("group");

    expect(svg.getAttribute("class")).toBe("shape");

    expect(svg.getAttribute("className")).toBeNull();

    expect(svg.getAttribute("for")).toBeNull();

    expect(svg.getAttribute("htmlFor")).toBe("svg-target");

    expect(svg.getAttribute("aria-label")).toBe("false");

    expect(svg.getAttribute("ARIA-hidden")).toBe("");

    expect(svg.getAttribute("aria-hidden")).toBeNull();

    expect(svgTitle.namespaceURI).toBe("http://www.w3.org/2000/svg");

    expect(svgTitle.textContent).toBe("SVG title");
  } catch (failure) {
    hasPrimaryFailure = true;
    primaryFailure = failure;
  } finally {
    try {
      await dispose?.();
    } catch (failure) {
      cleanupFailures.push(failure);
    }
  }

  if (hasPrimaryFailure) {
    if (cleanupFailures.length > 0)
      throw new AggregateError(
        [primaryFailure, ...cleanupFailures],
        "ARIA Runtime assertions and cleanup failed",
        { cause: primaryFailure },
      );

    throw primaryFailure;
  }

  if (cleanupFailures.length > 0)
    throw new AggregateError(cleanupFailures, "ARIA Runtime test cleanup failed", {
      cause: cleanupFailures[0],
    });
});

test("textContent uses native prop-before-child order and replaces children on updates", async () => {
  const window = new Window();

  windows.push(window);

  const target = window.document.body as unknown as Element;
  const writes: unknown[] = [];

  class TextProbe extends window.HTMLElement {
    override get textContent(): string {
      return super.textContent;
    }

    override set textContent(value: string) {
      writes.push(value);
      super.textContent = value;
    }
  }

  window.customElements.define("native-text-probe", TextProbe);

  const direct = window.document.createElement("p");

  Reflect.set(direct, "textContent", false);

  let value!: State<string | undefined>;
  let child!: HTMLSpanElement;
  let childless!: HTMLDivElement;
  let booleanText!: Element;
  let parent!: HTMLDivElement;
  let dispose: (() => Promise<void>) | undefined;
  let hasPrimaryFailure = false;
  let primaryFailure: unknown;
  const cleanupFailures: unknown[] = [];

  try {
    const App = defineComponent((owner) => {
      value = createClient(owner).state<string | undefined>("prefix");
      childless = element(owner, "div", { textContent: dynamic(value) }) as HTMLDivElement;
      booleanText = element(owner, "native-text-probe", { textContent: false });
      child = element(owner, "span", {}, ["child"]);
      parent = element(owner, "div", { textContent: dynamic(value) }, [child]) as HTMLDivElement;

      return [childless, booleanText, parent];
    });

    const application = mount(target, App, {});

    dispose = () => application.dispose();

    expect(childless.textContent).toBe("prefix");

    expect(childless.hasAttribute("textContent")).toBe(false);

    expect(writes).toStrictEqual([false]);

    expect(booleanText.textContent).toBe(direct.textContent);

    expect(booleanText.hasAttribute("textContent")).toBe(false);

    expect(parent.textContent).toBe("prefixchild");

    expect(child.parentNode).toBe(parent);

    value.set("replacement");

    expect(childless.textContent).toBe("replacement");

    expect(parent.textContent).toBe("replacement");

    expect(child.parentNode).toBeNull();

    expect(target.contains(parent)).toBe(true);

    value.set(undefined);

    expect(childless.textContent).toBe("");

    expect(parent.textContent).toBe("");

    expect(childless.childNodes).toHaveLength(0);

    expect(parent.childNodes).toHaveLength(0);

    expect(parent.hasAttribute("textContent")).toBe(false);
  } catch (failure) {
    hasPrimaryFailure = true;
    primaryFailure = failure;
  } finally {
    try {
      await dispose?.();
    } catch (failure) {
      cleanupFailures.push(failure);
    }
  }

  if (hasPrimaryFailure) {
    if (cleanupFailures.length > 0)
      throw new AggregateError(
        [primaryFailure, ...cleanupFailures],
        "textContent Runtime assertions and cleanup failed",
        { cause: primaryFailure },
      );

    throw primaryFailure;
  }

  if (cleanupFailures.length > 0)
    throw new AggregateError(cleanupFailures, "textContent Runtime test cleanup failed", {
      cause: cleanupFailures[0],
    });
});

test("native textContent replaces DOM children without retiring their component owner", async () => {
  const target = container();
  let text!: State<string | null>;
  let section!: HTMLElement;
  let button!: HTMLButtonElement;
  let releases = 0;
  let clicks = 0;
  const Child = defineComponent((owner) => {
    owner.onRelease(() => {
      releases++;
    });

    button = element(
      owner,
      "button",
      {
        "on:click": () => {
          clicks++;
        },
      },
      ["child"],
    );

    return button;
  });
  const App = defineComponent((owner) => {
    text = createClient(owner).state<string | null>("prefix-");
    section = element(owner, "section", { textContent: dynamic(text) }, [
      component(owner, Child, {}, "text-content-child"),
    ]);

    return section;
  });
  const app = mount(target, App, {});

  try {
    expect(section.textContent).toBe("prefix-child");
    expect(section.firstChild?.nodeValue).toBe("prefix-");
    expect(section.querySelector("button")).toBe(button);
    expect(section.hasAttribute("textcontent")).toBe(false);

    text.set("replacement");

    expect(section.textContent).toBe("replacement");
    expect(button.isConnected).toBe(false);
    expect(releases).toBe(0);

    button.click();

    expect(clicks).toBe(1);

    text.set(null);

    expect(section.childNodes).toHaveLength(0);
    expect(section.hasAttribute("textcontent")).toBe(false);
  } finally {
    await app.dispose();
  }

  expect(releases).toBe(1);

  button.click();

  expect(clicks).toBe(1);
});

test("direct Runtime adoption preserves template bindings across suspension", async () => {
  const target = container();
  const errors: unknown[] = [];
  let title!: State<string>;
  let requiredId!: State<string>;
  let optionalId!: State<string>;
  let suspendOwner!: () => void;
  let resumeOwner!: () => void;
  let template!: HTMLTemplateElement;
  let button!: HTMLButtonElement;
  let optionalButton!: HTMLButtonElement;
  let calls = 0;
  const App = defineComponent((owner) => {
    const client = createClient(owner);

    title = client.state("initial");
    const required = client.bind<HTMLButtonElement>();
    const optional = client.unsafeBind<HTMLButtonElement>();

    suspendOwner = () => owner.suspend();
    resumeOwner = () => owner.resume();

    requiredId = client.state("");

    optionalId = client.state("");

    client.effect(() => requiredId.set(required().id));

    client.effect(() => optionalId.set(optional()?.id ?? "absent"));

    button = element(
      owner,
      "button",
      {
        id: "runtime-template-button",
        bind: required,
        title: dynamic(title),
        "on:click": () => calls++,
      },
      ["authored"],
    );
    optionalButton = element(owner, "button", {
      id: "runtime-template-optional",
      bind: optional,
    });
    template = element(owner, "template", {}, [button, optionalButton]) as HTMLTemplateElement;

    return template;
  });

  const app = mount(target, App, {}, { onError: (error) => errors.push(error) });

  await app.settled();

  expect(template.content.childNodes[0]).toBe(button);

  expect(template.content.childNodes[1]).toBe(optionalButton);

  expect(button.ownerDocument).toBe(template.content.ownerDocument);

  expect(requiredId()).toBe("runtime-template-button");

  expect(optionalId()).toBe("runtime-template-optional");

  expect(button.title).toBe("initial");

  suspendOwner();

  expect(errors).toStrictEqual([]);

  resumeOwner();

  await app.settled();

  expect(requiredId()).toBe("runtime-template-button");

  expect(optionalId()).toBe("runtime-template-optional");

  button.click();

  expect(calls).toBe(1);

  title.set("updated");

  expect(button.title).toBe("updated");

  optionalButton.remove();

  await windows.at(-1)!.happyDOM.whenAsyncComplete();

  await app.settled();

  expect(optionalId()).toBe("absent");

  expect(errors).toHaveLength(1);

  expect((errors[0] as Error).message).toContain("removed from its rendered tree");

  await app.dispose();

  expect(template.parentNode).toBeNull();

  expect(template.content.childNodes).toHaveLength(0);

  expect(button.parentNode).toBeNull();

  button.click();

  expect(calls).toBe(1);

  template.content.appendChild(button);

  button.remove();

  await windows.at(-1)!.happyDOM.whenAsyncComplete();

  expect(errors).toHaveLength(1);
});

test("removing a template reports each lost binding without a second publication fault", async () => {
  const target = container();
  const errors: unknown[] = [];
  const observed: (HTMLButtonElement | undefined)[] = [];
  let template!: Element;
  let button!: HTMLButtonElement;
  let other!: HTMLButtonElement;
  let read!: () => HTMLButtonElement;
  let tick!: State<number>;
  const App = defineComponent((owner) => {
    const client = createClient(owner);
    const required = client.bind<HTMLButtonElement>();
    const optional = client.unsafeBind<HTMLButtonElement>();

    read = required;
    tick = client.state(0);
    client.effect(() => {
      tick();
      observed.push(optional());
    });

    button = element(owner, "button", { bind: required });
    other = element(owner, "button", { bind: optional });

    template = element(owner, "template", {}, [button, other]);

    return template;
  });
  const app = mount(target, App, {}, { onError: (error) => errors.push(error) });

  try {
    await app.settled();

    expect(read()).toBe(button);
    expect(observed[0]).toBe(other);
    expect(errors).toStrictEqual([]);

    template.remove();
    await windows.at(-1)!.happyDOM.whenAsyncComplete();
    await app.settled();

    expect(read).toThrow("Required binding has no live target");
    expect(observed).toHaveLength(2);
    expect(observed[1]).toBeUndefined();

    const removal = {
      kind: "binding-removed",
      message: "A bound element was removed from its rendered tree",
    };

    expect(errors).toMatchObject([removal, removal]);

    tick.set(1);
    await app.settled();

    expect(observed).toHaveLength(3);
    expect(observed[2]).toBeUndefined();
    expect(errors).toHaveLength(2);
  } finally {
    await app.dispose();
  }

  expect(errors).toHaveLength(2);
});

test("unsafe bindings publish absence after external removal", async () => {
  const target = container();
  const errors: unknown[] = [];
  let read!: () => HTMLDivElement | undefined;
  const seen: (HTMLDivElement | undefined)[] = [];
  let runs = 0;
  let node!: HTMLDivElement;
  const App = defineComponent((owner) => {
    const client = createClient(owner);
    const binding = client.unsafeBind<HTMLDivElement>();

    read = binding;

    client.effect(() => {
      runs++;

      seen.push(binding());
    });

    node = element(owner, "div", { bind: binding });
    return node;
  });

  const app = mount(target, App, {}, { onError: (error) => errors.push(error) });

  await app.settled();

  expect(runs).toBe(1);

  expect(seen).toStrictEqual([node]);

  node.remove();

  await windows.at(-1)!.happyDOM.whenAsyncComplete();

  await app.settled();

  expect(runs).toBe(2);

  expect(seen).toStrictEqual([node, undefined]);

  expect(read()).toBeUndefined();

  expect(errors).toHaveLength(1);

  expect((errors[0] as Error).message).toContain("removed from its rendered tree");

  app.dispose();
});

test("component bindings reject a duplicate live attachment", () => {
  const Child = defineComponent<{ bind: { read(): string } }>(
    (owner, props) => {
      createClient(owner).effect(() => props.bind.set({ read: () => "published" }));

      return element(owner, "span");
    },
    { props: { bind: { kind: "binding", optional: false } } },
  );
  const App = defineComponent((owner) => {
    const binding = createClient(owner).bind<{ read(): string }>();

    return [
      component(owner, Child, { bind: binding }, "first"),
      component(owner, Child, { bind: binding }, "second"),
    ];
  });

  expect(() => mount(container(), App, {})).toThrow("multiple live targets");
});

test("a component publication endpoint rejects writes after its owner is destroyed", async () => {
  const target = container();
  let endpoint!: WritableBinding<{ read(): string }>;
  const Child = defineComponent<{ bind: { read(): string } }>(
    (owner, props) => {
      endpoint = props.bind;

      createClient(owner).effect(() => props.bind.set({ read: () => "published" }));

      return element(owner, "span");
    },
    { props: { bind: { kind: "binding", optional: false } } },
  );
  const App = defineComponent((owner) => {
    const binding = createClient(owner).bind<{ read(): string }>();

    return component(owner, Child, { bind: binding }, "child");
  });

  const app = mount(target, App, {});

  await app.settled();

  app.dispose();

  expect(() => endpoint.set({ read: () => "late" })).toThrow("no longer active");
});
