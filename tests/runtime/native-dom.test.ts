import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { createClient, type State } from "../../packages/hesperia/src/client.ts";
import {
  component,
  defineComponent,
  dynamic,
  element,
  mount,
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

test("ARIA values and native attribute aliases retain their DOM semantics", async () => {
  const target = container();
  const svgNamespace = "http://www.w3.org/2000/svg";
  let pressed!: State<boolean | undefined>;
  const App = defineComponent((owner) => {
    pressed = createClient(owner).state<boolean | undefined>(false);

    return [
      element(owner, "button", {
        "aria-pressed": dynamic(pressed),
        "ARIA-hidden": true,
        disabled: true,
      }),
      element(owner, "label", { htmlFor: "subject", className: "label" }),
      element(owner, "output", { htmlFor: "subject" }),
      element(owner, "div", { htmlFor: "subject" }),
      element(
        owner,
        "svg",
        { className: "graphic", htmlFor: "named", "aria-hidden": false },
        [],
        svgNamespace,
      ),
    ];
  });
  const app = mount(target, App, {});

  try {
    const button = target.querySelector("button")!;
    const label = target.querySelector("label")!;
    const output = target.querySelector("output")!;
    const div = target.querySelector("div")!;
    const svg = target.querySelector("svg")!;

    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.getAttribute("aria-hidden")).toBe("true");
    expect(button.getAttribute("disabled")).toBe("");

    pressed.set(true);

    expect(button.getAttribute("aria-pressed")).toBe("true");

    pressed.set(undefined);

    expect(button.hasAttribute("aria-pressed")).toBe(false);

    expect(label.getAttribute("for")).toBe("subject");
    expect(label.hasAttribute("htmlfor")).toBe(false);
    expect(label.getAttribute("class")).toBe("label");
    expect(output.getAttribute("for")).toBe("subject");
    expect(div.getAttribute("for")).toBeNull();
    expect(div.getAttribute("htmlfor")).toBe("subject");
    expect(svg.namespaceURI).toBe(svgNamespace);
    expect(svg.getAttribute("class")).toBe("graphic");
    expect(svg.getAttribute("htmlFor")).toBe("named");
    expect(svg.getAttribute("for")).toBeNull();
    expect(svg.getAttribute("aria-hidden")).toBe("false");
  } finally {
    await app.dispose();
  }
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
