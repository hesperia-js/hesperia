import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
  createClient,
  createMetadataSource,
  readActualReactiveConstructionLedger,
  type State,
} from "../../packages/hesperia/src/client.ts";
import {
  component,
  componentItem,
  defineComponent,
  element,
  mount,
  region,
} from "../../packages/hesperia/src/runtime/dom.ts";
import {
  bindMetadataProjection,
  readMetadataRegistrationOrder,
  readMetadataSourceCall,
  resolveMetadataForOwners,
  type MetadataSourceCall,
  type ResolvedMetadata,
  type ResolvedMetadataElement,
} from "../../packages/hesperia/src/runtime/metadata.ts";
import type { Owner } from "../../packages/hesperia/src/runtime/owner.ts";
import {
  createClient as createBufferedClient,
  defineComponent as defineBufferedComponent,
  element as bufferedElement,
  keyedTitle as keyedBufferedTitle,
  renderServerComponent as renderBufferedServerComponent,
  resumeNodeKey as bufferedResumeNodeKey,
  type Owner as BufferedOwner,
} from "hesperia/runtime";
import { renderBufferedServer } from "../../packages/hosting/src/server-render.ts";

const windows: Window[] = [];

afterEach(async () => {
  const cleanupFailures: unknown[] = [];

  for (const window of windows.splice(0)) {
    try {
      await window.happyDOM.close();
    } catch (failure) {
      cleanupFailures.push(failure);
    }
  }

  if (cleanupFailures.length === 1) throw cleanupFailures[0];

  if (cleanupFailures.length > 1)
    throw new AggregateError(cleanupFailures, "Metadata test window cleanup failed", {
      cause: cleanupFailures[0],
    });
});

function container(): Element {
  const window = new Window();

  windows.push(window);

  return window.document.body as unknown as Element;
}

function visibleOwners(root: Owner): readonly Owner[] {
  const owners: Owner[] = [];
  const pending = [root];

  while (pending.length) {
    const owner = pending.shift()!;

    if (!owner.isDispatchEligible()) continue;

    owners.push(owner);
    pending.push(...owner.children);
  }

  return owners;
}

function latest(snapshots: readonly ResolvedMetadata[]): ResolvedMetadata {
  const value = snapshots.at(-1);

  if (!value) throw new Error("No metadata projection was observed");

  return value;
}

function attr(row: ResolvedMetadataElement, name: string): string | null | undefined {
  return row.attributes.find(([key]) => key === name)?.[1];
}

test("metadata inherits omitted fields and replaces managed arrays as a whole", async () => {
  const target = container();
  const snapshots: ResolvedMetadata[] = [];
  let childOwner!: Owner;

  const Child = defineComponent((owner) => {
    childOwner = owner;
    createClient(owner).metadata({
      meta: [
        { name: "description", content: "child first" },
        { name: "description", content: "child second" },
      ],
      link: [],
    });

    return element(owner, "span");
  });
  const App = defineComponent((owner) => {
    createClient(owner).metadata({
      title: "Parent title",
      meta: [{ name: "description", content: "parent" }],
      link: [{ rel: "canonical", href: "/parent" }],
    });
    bindMetadataProjection(
      owner,
      () => visibleOwners(owner),
      (metadata) => snapshots.push(metadata),
    );

    return element(owner, "main", {}, [component(owner, Child, {})]);
  });
  const application = mount(target, App, {});

  try {
    await application.settled();

    const metadata = latest(snapshots);

    expect(metadata.title).toBe("Parent title");
    expect(metadata.meta.map((row) => attr(row, "content"))).toStrictEqual([
      "child first",
      "child second",
    ]);
    expect(metadata.meta.every((row) => row.owner === childOwner)).toBe(true);
    expect(metadata.link).toStrictEqual([]);
  } finally {
    application.dispose();
  }
});

test("later local registrations override supplied fields and reruns keep their rank", async () => {
  const target = container();
  const snapshots: ResolvedMetadata[] = [];
  let value!: State<string>;
  let occurrenceOrder!: readonly string[];

  const App = defineComponent((owner) => {
    const client = createClient(owner);

    value = client.state("first");

    client.metadata({
      title: "earlier title",
      meta: [{ name: "description", content: "first registration" }],
      link: [{ rel: "canonical", href: "/first" }],
    });
    client.metadata(() => ({
      title: "later " + value(),
      link: [],
    }));
    occurrenceOrder = readMetadataRegistrationOrder(owner);
    bindMetadataProjection(
      owner,
      () => visibleOwners(owner),
      (metadata) => snapshots.push(metadata),
    );

    return element(owner, "main");
  });
  const application = mount(target, App, {});

  try {
    await application.settled();

    const initial = latest(snapshots);
    const initialOccurrence = initial.meta[0]!.occurrence;

    expect(occurrenceOrder).toStrictEqual(["client.metadata", "client.metadata"]);
    expect(initial.title).toBe("later first");
    expect(attr(initial.meta[0]!, "content")).toBe("first registration");
    expect(initial.link).toStrictEqual([]);

    value.set("second");
    await application.settled();

    const updated = latest(snapshots);

    expect(updated.title).toBe("later second");
    expect(updated.meta[0]!.occurrence).toBe(initialOccurrence);
    expect(attr(updated.meta[0]!, "content")).toBe("first registration");
  } finally {
    application.dispose();
  }
});

test("equal-valued sibling fields conflict and retain the prior publication", async () => {
  const target = container();
  const snapshots: ResolvedMetadata[] = [];
  const errors: unknown[] = [];
  let leftOwner!: Owner;
  let rightOwner!: Owner;
  let showRight!: State<boolean>;
  let leftTitle!: State<string>;

  const Left = defineComponent((owner) => {
    leftOwner = owner;
    leftTitle = createClient(owner).state("same");
    createClient(owner).metadata(() => ({ title: leftTitle() }));

    return element(owner, "span");
  });
  const Right = defineComponent((owner) => {
    rightOwner = owner;
    createClient(owner).metadata({ title: "same" });

    return element(owner, "span");
  });
  const App = defineComponent((owner) => {
    showRight = createClient(owner).state(false);
    createClient(owner).metadata({
      meta: [{ name: "description", content: "independent ancestor field" }],
    });
    bindMetadataProjection(
      owner,
      () => visibleOwners(owner),
      (metadata) => snapshots.push(metadata),
    );

    return element(owner, "main", {}, [
      component(owner, Left, {}, "left"),
      region(owner, "right", () => (showRight() ? componentItem(Right, {}, "right") : null)),
    ]);
  });
  const application = mount(target, App, {}, { onError: (error) => errors.push(error) });

  try {
    await application.settled();

    expect(latest(snapshots).title).toBe("same");

    const originalLeft = leftOwner;

    showRight.set(true);
    await application.settled();

    expect(leftOwner.state).toBe("mounted");
    expect(rightOwner.state).toBe("mounted");
    expect(errors).toHaveLength(1);
    expect((errors[0] as { kind?: string }).kind).toBe("metadata-conflict");
    expect(latest(snapshots).title).toBe("same");
    expect(attr(latest(snapshots).meta[0]!, "content")).toBe("independent ancestor field");

    leftTitle.set("left updated while conflicted");
    await application.settled();

    expect(errors).toHaveLength(1);
    expect(latest(snapshots).title).toBe("same");

    showRight.set(false);
    await application.settled();

    expect(rightOwner.state).toBe("destroyed");
    expect(leftOwner).toBe(originalLeft);
    expect(leftOwner.state).toBe("mounted");
    expect(latest(snapshots).title).toBe("left updated while conflicted");
    expect(errors).toHaveLength(1);

    leftTitle.set("left after recovery");
    await application.settled();

    expect(latest(snapshots).title).toBe("left after recovery");
    expect(errors).toHaveLength(1);
  } finally {
    application.dispose();
  }
});

test("invalid complete candidates retain last-valid fields through cleanup, parking, and disposal", async () => {
  const target = container();
  const snapshots: ResolvedMetadata[] = [];
  const errors: unknown[] = [];
  const effectEvents: string[] = [];
  let childOwner!: Owner;
  let invalid!: State<boolean>;
  let siblingLink!: State<string>;

  const Child = defineComponent((owner) => {
    childOwner = owner;
    const client = createClient(owner);

    invalid = client.state(false);
    client.effect(() => {
      const value = invalid();

      effectEvents.push("run:" + String(value));

      return () => effectEvents.push("cleanup:" + String(value));
    });
    client.metadata(() => {
      if (invalid()) {
        return {
          title: "invalid replacement",
          meta: [{ name: "description", content: "invalid replacement" }],
          link: [{ "data-hesperia-key": "forged" }],
        };
      }

      return {
        title: "valid child",
        meta: [{ name: "description", content: "valid child" }],
      };
    });

    return element(owner, "span");
  });
  const Link = defineComponent((owner) => {
    const client = createClient(owner);

    siblingLink = client.state("/first");
    client.metadata(() => ({ link: [{ rel: "alternate", href: siblingLink() }] }));

    return element(owner, "span");
  });
  const App = defineComponent((owner) => {
    createClient(owner).metadata({
      title: "ancestor title",
      meta: [{ name: "description", content: "ancestor description" }],
    });
    bindMetadataProjection(
      owner,
      () => visibleOwners(owner),
      (metadata) => snapshots.push(metadata),
    );

    return element(owner, "main", {}, [
      component(owner, Child, {}, "child"),
      component(owner, Link, {}, "link"),
    ]);
  });
  const application = mount(target, App, {}, { onError: (error) => errors.push(error) });

  try {
    await application.settled();

    expect(latest(snapshots).title).toBe("valid child");
    expect(attr(latest(snapshots).meta[0]!, "content")).toBe("valid child");
    expect(effectEvents).toStrictEqual(["run:false"]);

    invalid.set(true);
    await application.settled();

    expect(effectEvents).toStrictEqual(["run:false", "cleanup:false", "run:true"]);
    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toContain("reserved data-hesperia-key");
    expect(latest(snapshots).title).toBe("valid child");
    expect(attr(latest(snapshots).meta[0]!, "content")).toBe("valid child");

    siblingLink.set("/second");
    await application.settled();

    expect(latest(snapshots).title).toBe("valid child");
    expect(attr(latest(snapshots).meta[0]!, "content")).toBe("valid child");
    expect(attr(latest(snapshots).link[0]!, "href")).toBe("/second");
    expect(errors).toHaveLength(1);

    childOwner.suspend();
    await application.settled();

    expect(latest(snapshots).title).toBe("ancestor title");
    expect(attr(latest(snapshots).meta[0]!, "content")).toBe("ancestor description");
    expect(attr(latest(snapshots).link[0]!, "href")).toBe("/second");

    childOwner.resume();
    await application.settled();

    expect(latest(snapshots).title).toBe("valid child");
    expect(attr(latest(snapshots).meta[0]!, "content")).toBe("valid child");
    expect(errors).toHaveLength(1);

    childOwner.disposeSync("metadata owner withdrawn");
    await application.settled();

    expect(childOwner.state).toBe("destroyed");
    expect(latest(snapshots).title).toBe("ancestor title");
    expect(attr(latest(snapshots).meta[0]!, "content")).toBe("ancestor description");
  } finally {
    application.dispose();
  }
});

test("browser metadata reads wait for commit and report each same-value failure computation once", async () => {
  const target = container();
  const snapshots: ResolvedMetadata[] = [];
  const errors: unknown[] = [];
  const failure = new Error("metadata reader failed");
  let evaluations = 0;
  let revision!: State<number>;

  const App = defineComponent((owner) => {
    const client = createClient(owner);

    revision = client.state(1);
    client.metadata(() => {
      evaluations++;
      const current = revision();

      if (current > 0) throw failure;

      return { title: "valid" };
    });
    bindMetadataProjection(
      owner,
      () => visibleOwners(owner),
      (metadata) => snapshots.push(metadata),
    );

    resolveMetadataForOwners(owner, visibleOwners(owner), "browser");
    expect(evaluations).toBe(0);

    return element(owner, "main");
  });
  const application = mount(target, App, {}, { onError: (error) => errors.push(error) });

  try {
    await application.settled();

    expect(evaluations).toBe(1);
    expect(errors).toStrictEqual([failure]);

    revision.set(2);
    await application.settled();

    expect(evaluations).toBe(2);
    expect(errors).toStrictEqual([failure, failure]);
    expect(errors[0]).toBe(errors[1]);
    expect(latest(snapshots).title).toBeUndefined();
  } finally {
    application.dispose();
  }
});

test("buffered server metadata serializes its title and ordered managed head rows", async () => {
  const metadataTitle = 'Generated <title> & "quoted"';
  const authoredTitle = "Authored <title> & baseline";
  const scenarios = [
    { kind: "empty", metadataTitle, expectedTitle: metadataTitle },
    { kind: "literal", metadataTitle, expectedTitle: metadataTitle },
    { kind: "keyed", metadataTitle: undefined, expectedTitle: authoredTitle },
  ] as const;

  for (const scenario of scenarios) {
    let titleOwner!: BufferedOwner;
    let titleKey: string | undefined;
    const Page = defineBufferedComponent((owner) => {
      titleOwner = owner;
      createBufferedClient(owner).metadata({
        ...(scenario.metadataTitle === undefined ? {} : { title: scenario.metadataTitle }),
        meta: [
          { name: "description", content: "managed <first> & same" },
          { name: "description", content: "managed <first> & same" },
          { property: "og:title", content: "managed second" },
        ],
        link: [
          { rel: "alternate", href: "/managed-first" },
          { rel: "alternate", href: "/managed-first" },
          { rel: "icon", href: "/managed-second.ico" },
        ],
      });
      const title =
        scenario.kind === "empty"
          ? bufferedElement(owner, "title", {}, [])
          : scenario.kind === "literal"
            ? bufferedElement(owner, "title", {}, ["Literal authored child"])
            : keyedBufferedTitle(owner, "authored-metadata-title", {}, () => [authoredTitle]);

      return bufferedElement(owner, "html", {}, [
        bufferedElement(owner, "head", {}, [
          title,
          bufferedElement(owner, "meta", { name: "author", content: "literal head" }),
          bufferedElement(owner, "link", { rel: "shortcut icon", href: "/literal.ico" }),
        ]),
        bufferedElement(owner, "body", {}, []),
      ]);
    });

    const rendered = await renderBufferedServer({
      identity: "metadata-buffered-" + scenario.kind,
      format: "document",
      render(session) {
        const output = renderBufferedServerComponent(session, Page, {});

        if (scenario.kind === "keyed")
          titleKey = bufferedResumeNodeKey(titleOwner, "authored-metadata-title");

        return output;
      },
    });
    const parsed = new Window();

    windows.push(parsed);
    parsed.document.write(rendered.html);

    const head = parsed.document.head;
    const title = head.querySelector("title");

    expect(title).not.toBeNull();
    expect(parsed.document.title).toBe(scenario.expectedTitle);

    if (scenario.metadataTitle !== undefined)
      expect(rendered.html).toContain('Generated &lt;title&gt; &amp; "quoted"');
    else {
      if (titleKey === undefined)
        throw new Error("A keyed server title did not produce its resume key");

      expect(title!.getAttribute("data-hesperia-key")).toBe(titleKey);
      expect(rendered.html).toContain("Authored &lt;title&gt; &amp; baseline");
    }

    expect(rendered.html).toContain("managed &lt;first&gt; &amp; same");

    expect(
      Array.from(head.querySelectorAll("meta"), (node) => [
        node.getAttribute("name"),
        node.getAttribute("property"),
        node.getAttribute("content"),
      ]),
    ).toStrictEqual([
      ["author", null, "literal head"],
      ["description", null, "managed <first> & same"],
      ["description", null, "managed <first> & same"],
      [null, "og:title", "managed second"],
    ]);
    expect(
      Array.from(head.querySelectorAll("link"), (node) => [
        node.getAttribute("rel"),
        node.getAttribute("href"),
      ]),
    ).toStrictEqual([
      ["shortcut icon", "/literal.ico"],
      ["alternate", "/managed-first"],
      ["alternate", "/managed-first"],
      ["icon", "/managed-second.ico"],
    ]);
  }
});

test("Happy DOM rejects a native root replacement before detaching the installed shell", () => {
  const window = new Window();
  const document = window.document as unknown as Document;
  const previous = document.documentElement;
  const originalHead = document.head;
  const shell = document.createElement("html");
  const head = document.createElement("head");
  const title = document.createElement("title");
  const text = document.createTextNode("literal title baseline");

  windows.push(window);
  title.appendChild(text);
  head.appendChild(title);
  shell.appendChild(head);
  shell.appendChild(document.createElement("body"));

  // Happy DOM inserts the new root before removing the old one.
  expect(() => document.replaceChild(shell, previous)).toThrow(
    "Failed to execute 'insertBefore' on 'Node': Only one element on document allowed.",
  );
  expect(document.documentElement).toBe(previous);
  expect(document.head).toBe(originalHead);
  expect(document.head.querySelector("title")).toBeNull();
  expect(previous.isConnected).toBe(true);
  expect(originalHead.isConnected).toBe(true);
  expect(document.title).toBe("");
  expect(shell.parentNode).toBeNull();
  expect(shell.firstChild).toBe(head);
  expect(head.firstChild).toBe(title);
  expect(title.firstChild).toBe(text);
  expect(text.textContent).toBe("literal title baseline");
  expect(title.textContent).toBe("literal title baseline");
  for (const node of [shell, head, title, text]) expect(node.isConnected).toBe(false);
});

test("an initial sibling title conflict keeps the title in an empty document", async () => {
  const window = new Window();
  const errors: unknown[] = [];
  const document = window.document as unknown as Document;
  const baseline = "literal title baseline";
  let head!: Element;
  let title!: Element;
  let text!: ChildNode | null;

  windows.push(window);

  document.documentElement.remove();

  const Left = defineComponent((owner) => {
    createClient(owner).metadata({ title: "left title" });

    return element(owner, "span");
  });
  const Right = defineComponent((owner) => {
    createClient(owner).metadata({ title: "right title" });

    return element(owner, "span");
  });
  const App = defineComponent((owner) => {
    title = element(owner, "title", {}, [baseline]);
    text = title.firstChild;
    head = element(owner, "head", {}, [title]);

    const children = [component(owner, Left, {}, "left"), component(owner, Right, {}, "right")];

    return element(owner, "html", {}, [head, element(owner, "body", {}, children)]);
  });

  const inspect = () => ({
    installedHead: document.head === head && head.isConnected,
    authoredTitle: document.head?.querySelector("title") === title && title.isConnected,
    authoredText: text?.isConnected && title.firstChild === text,
    text: text?.textContent,
    contents: title.textContent,
    browserTitle: document.title,
  });

  const reports: ReturnType<typeof inspect>[] = [];
  const application = mount(
    document,
    App,
    {},
    {
      onError(error) {
        errors.push(error);
        reports.push(inspect());
      },
    },
  );

  try {
    const installed = inspect();

    await application.settled();

    const authored = {
      installedHead: true,
      authoredTitle: true,
      authoredText: true,
      text: baseline,
      contents: baseline,
      browserTitle: baseline,
    };

    expect({
      installed,
      reports,
      settled: inspect(),
      faults: errors.map((error) => (error as { kind?: string })?.kind),
    }).toStrictEqual({
      installed: authored,
      reports: [authored],
      settled: authored,
      faults: ["metadata-conflict"],
    });
  } finally {
    await application.dispose();
  }
});

test("metadata rows from two roots in one document keep their actual Owner identity", async () => {
  const window = new Window();
  const document = window.document as unknown as Document;
  const leftTarget = document.createElement("div");
  const rightTarget = document.createElement("div");
  let leftValue!: State<string>;

  windows.push(window);
  document.body.append(leftTarget, rightTarget);

  const Left = defineComponent((owner) => {
    const client = createClient(owner);

    leftValue = client.state("left initial");
    client.metadata(() => ({
      meta: [{ name: "description", content: leftValue() }],
      link: [{ rel: "alternate", href: "/left" }],
    }));

    return element(owner, "main");
  });
  const Right = defineComponent((owner) => {
    createClient(owner).metadata({
      meta: [{ name: "description", content: "right retained" }],
      link: [{ rel: "alternate", href: "/right" }],
    });

    return element(owner, "main");
  });
  const leftApplication = mount(leftTarget, Left, {});
  const rightApplication = mount(rightTarget, Right, {});

  try {
    await Promise.all([leftApplication.settled(), rightApplication.settled()]);

    const leftMeta = document.head.querySelector(
      'meta[name="description"][content="left initial"]',
    );
    const rightMeta = document.head.querySelector(
      'meta[name="description"][content="right retained"]',
    );
    const leftLink = document.head.querySelector('link[rel="alternate"][href="/left"]');
    const rightLink = document.head.querySelector('link[rel="alternate"][href="/right"]');

    expect(leftMeta).not.toBeNull();
    expect(rightMeta).not.toBeNull();
    expect(leftLink).not.toBeNull();
    expect(rightLink).not.toBeNull();

    leftValue.set("left updated");
    await leftApplication.settled();

    expect(
      document.head.querySelector('meta[name="description"][content="left updated"]'),
    ).not.toBeNull();
    expect(document.head.querySelector('meta[name="description"][content="right retained"]')).toBe(
      rightMeta,
    );
    expect(document.head.querySelector('link[rel="alternate"][href="/right"]')).toBe(rightLink);

    leftApplication.disposeSync();

    expect(
      document.head.querySelector('meta[name="description"][content="left updated"]'),
    ).toBeNull();
    expect(document.head.querySelector('meta[name="description"][content="right retained"]')).toBe(
      rightMeta,
    );
    expect(document.head.querySelector('link[rel="alternate"][href="/right"]')).toBe(rightLink);
    expect(rightMeta!.getAttribute("content")).toBe("right retained");
    expect(rightLink!.getAttribute("href")).toBe("/right");
  } finally {
    leftApplication.disposeSync();
    rightApplication.disposeSync();
  }
});

test("metadata call receipts retain the exact Core source and normalized fixed input", async () => {
  const target = container();
  let ownerRef!: Owner;
  let fixedSource!: ReturnType<typeof createMetadataSource>;
  let fixedCall!: MetadataSourceCall;
  let readerCall!: MetadataSourceCall;
  let issuedState!: State<{ title: string }>;
  let explicitUndefinedState!: State<number>;
  let issuedDerived!: () => string;
  let initialStateValue!: { title: string };
  let readerEvaluations = 0;

  const App = defineComponent((owner) => {
    ownerRef = owner;
    const client = createClient(owner);

    initialStateValue = { title: "initial state" };
    issuedState = client.state(initialStateValue);
    explicitUndefinedState = client.state(1, undefined);
    issuedDerived = client.derived(() => issuedState().title);

    const authored = {
      title: "call-time title",
      meta: [{ name: "description", content: "call-time description" }],
    };

    fixedSource = createMetadataSource(owner, authored, "fixed-call");
    authored.title = "later title";
    authored.meta[0]!.content = "later description";
    initialStateValue.title = "later state";
    fixedCall = readMetadataSourceCall(owner, fixedSource);

    const readerSource = createMetadataSource(
      owner,
      () => {
        readerEvaluations++;

        return { title: "reader title" };
      },
      "reader-call",
    );

    readerCall = readMetadataSourceCall(owner, readerSource);

    expect(readerEvaluations).toBe(0);

    return element(owner, "main");
  });
  const application = mount(target, App, {});

  try {
    await application.settled();

    expect(fixedCall.registration.owner).toBe(ownerRef);
    expect(fixedCall.registration.receipt.accessor).toBe(fixedSource);
    expect(fixedCall.input.kind).toBe("fixed");

    if (fixedCall.input.kind !== "fixed") throw new Error("A fixed call lost its Core snapshot");

    expect(fixedCall.input.value.title).toBe("call-time title");
    expect(fixedCall.input.value.meta?.[0]?.content).toBe("call-time description");
    expect(readerCall.registration.owner).toBe(ownerRef);
    expect(readerCall.input).toStrictEqual({ kind: "reader" });
    expect(readerEvaluations).toBe(1);

    const ledger = readActualReactiveConstructionLedger(ownerRef);

    expect(ledger.map(({ kind }) => kind)).toEqual([
      "state",
      "state",
      "derived",
      "derived",
      "derived",
    ]);
    expect(ledger[0]?.accessor).toBe(issuedState);
    expect(ledger[1]?.accessor).toBe(explicitUndefinedState);
    expect(ledger[2]?.accessor).toBe(issuedDerived);
    expect(ledger[0]?.optionsSupplied).toBe(false);
    expect(ledger[0]?.arguments).toHaveLength(1);
    expect(ledger[1]?.optionsSupplied).toBe(true);
    expect(ledger[1]?.arguments).toHaveLength(2);
    expect(ledger[1]?.arguments[1]).toBeUndefined();
    expect(Object.isFrozen(ledger)).toBe(true);
    expect(Object.isFrozen(ledger[0]?.arguments)).toBe(true);
    const initialStateArgument = ledger[0]?.arguments[0];

    expect(initialStateArgument).toBe(initialStateValue);
    expect((initialStateArgument as { title: string }).title).toBe("later state");
    expect(ledger[3]).toBe(fixedCall.registration.receipt);
    expect(ledger[4]).toBe(readerCall.registration.receipt);
  } finally {
    application.dispose();
  }

  expect(() => readActualReactiveConstructionLedger(ownerRef)).toThrow();
});

test("metadata drops a disposed publication during sibling conflict", async () => {
  const target = container();
  const snapshots: ResolvedMetadata[] = [];
  const faults: unknown[] = [];
  const owners = new Map<string, Owner>();

  type Contributor = "previous" | "left" | "right";

  let shown!: State<readonly Contributor[]>;

  const contributor = (name: Contributor, contents: readonly string[]) =>
    defineComponent((owner) => {
      const source = createMetadataSource(
        owner,
        { meta: contents.map((content) => ({ name: "description", content })) },
        name,
      );
      const { registration } = readMetadataSourceCall(owner, source);

      expect(registration.owner).toBe(owner);
      expect(registration.receipt.accessor).toBe(source);
      owners.set(name, owner);

      return element(owner, "span", {}, [name]);
    });

  const contributors = {
    previous: contributor("previous", ["first old row", "second old row"]),
    left: contributor("left", ["new left row"]),
    right: contributor("right", ["new right row"]),
  };
  const App = defineComponent((owner) => {
    shown = createClient(owner).state<readonly Contributor[]>(["previous"]);
    createMetadataSource(
      owner,
      { title: "Catalog", meta: [{ name: "description", content: "parent row" }] },
      "catalog",
    );
    bindMetadataProjection(
      owner,
      () => visibleOwners(owner),
      (metadata) => snapshots.push(metadata),
    );

    return element(owner, "main", {}, [
      region(owner, "metadata-contributors", () =>
        shown().map((name) => componentItem(contributors[name], {}, name, name)),
      ),
    ]);
  });
  const application = mount(target, App, {}, { onError: (error) => faults.push(error) });
  const projectedContents = () => latest(snapshots).meta.map((row) => attr(row, "content"));

  try {
    await application.settled();

    const previous = owners.get("previous");

    expect(previous?.state).toBe("mounted");
    expect(projectedContents()).toStrictEqual(["first old row", "second old row"]);
    expect(latest(snapshots).meta.every((row) => row.owner === previous)).toBe(true);
    expect(faults).toStrictEqual([]);

    shown.set(["previous", "left", "right"]);
    await application.settled();

    expect(target.textContent).toBe("previousleftright");
    expect(faults[0]).toMatchObject({
      kind: "metadata-conflict",
      message: "Unrelated components supplied conflicting meta metadata",
    });
    expect(projectedContents()).toStrictEqual(["first old row", "second old row"]);

    shown.set(["left", "right"]);
    await application.settled();

    expect(previous?.state).toBe("destroyed");
    expect(target.textContent).toBe("leftright");
    expect(latest(snapshots).title).toBe("Catalog");
    expect(projectedContents()).toStrictEqual([]);

    shown.set(["left"]);
    await application.settled();

    expect(owners.get("right")?.state).toBe("destroyed");
    expect(projectedContents()).toStrictEqual(["new left row"]);
    expect(latest(snapshots).meta[0]?.owner).toBe(owners.get("left"));

    shown.set([]);
    await application.settled();

    expect(owners.get("left")?.state).toBe("destroyed");
    expect(projectedContents()).toStrictEqual(["parent row"]);
    expect(
      faults.every(
        (fault) =>
          fault instanceof Error &&
          "kind" in fault &&
          fault.kind === "metadata-conflict" &&
          fault.message === "Unrelated components supplied conflicting meta metadata",
      ),
    ).toBe(true);
  } finally {
    await application.dispose();
  }
});
