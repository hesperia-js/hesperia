import {
  component,
  createClient,
  createInternalStyleRuntime,
  defineComponent,
  element,
  mount,
  type MountedApplication,
  type PreparedStyleRevision,
  type StyleAsset,
  type StyleCompositionId,
  type StyleEntryId,
  type StyleId,
  type StyleOwnerId,
} from "hesperia/runtime";
import type { Owner } from "hesperia/runtime";

type Failure = { readonly name: string; readonly kind?: string; readonly message: string };

type RevisionOutcome = { readonly status: string; readonly kind?: string };

interface CssRuntimeHarness {
  mountDirect(target: Element, name: string): void;

  mountBlue(target: Element, name: string): void;

  mountConditional(target: Element, name: string, includeChild: boolean): void;

  exerciseMediaHandoff(): Promise<{
    readonly caught: boolean;
    readonly beforeNested: readonly string[];
    readonly intercepted: number;
    readonly sameOwnedSheet: boolean;
    readonly afterFailure: readonly (string | null)[];
    readonly afterFirst: readonly (string | null)[];
    readonly peerColor: string;
    readonly afterPeer: readonly (string | null)[];
  }>;

  mountOrdered(target: Element, name: string, reversed: boolean): Promise<void>;

  mountNested(target: Element, name: string): void;

  exerciseRootReleaseBound(name: string): Promise<{
    readonly initialRegistrations: number;
    readonly afterSwitches: number;
    readonly afterHeadRetirement: number;
    readonly afterReactivation: number;
    readonly redMediaBeforeDispose: string | null;
    readonly redMediaAfterDispose: string | null;
    readonly activation: unknown;
    readonly beforeStyle: unknown;
    readonly afterStyle: unknown;
  }>;

  replaceHeadThenDispose(name: string): {
    readonly faultCount: number;
    readonly oldHeadLinkCount: number;
  };

  mountDocument(): void;

  settle(name: string): Promise<"resolved" | "rejected">;

  dispose(name: string): void;

  disposeAll(): void;

  settleFailed(name: string): Promise<{ readonly sameFault: boolean; readonly kind?: string }>;

  suspendNested(): void;

  resumeNested(): void;

  startRevisionSupersession(): Promise<RevisionOutcome>;

  publishSupersedingRevision(): Promise<void>;

  retainRevisionPreload(): Promise<void>;

  releaseRevisionPreload(): void;

  prepareRevisionWithLateBlue(): Promise<RevisionOutcome>;

  failRevision(): Promise<RevisionOutcome>;

  exerciseRetainedPreparedCrossing(): Promise<{
    readonly timeline: readonly unknown[];
    readonly before: unknown;
    readonly after: unknown;
    readonly afterFirstDispose: unknown;
    readonly afterPeerDispose: unknown;
    readonly probes: readonly string[];
    readonly intercepted: number;
  }>;

  prepareNativeRevision(): Promise<{ readonly ready: boolean; readonly kind?: string }>;

  commitNativeRevision(index: number): void;

  releaseNativeRevisions(): void;

  preloadOriginalDocumentHead(): Promise<void>;

  snapshot(): {
    readonly effects: readonly string[];
    readonly faults: readonly Failure[];
    readonly unhandled: readonly string[];
    readonly directButtons: readonly HTMLButtonElement[];
    readonly documentSnapshot?: { readonly display: string; readonly color: string };
    readonly documentStyle?: unknown;
    readonly oldHeadDetached: boolean;
    readonly oldHeadLeaseCount: number;
    readonly leaseCount: number;
    readonly validLeaseMembership: boolean;
  };
}

declare global {
  interface Window {
    __cssRuntimeHarness: CssRuntimeHarness;
    __cssRuntimeUnhandled: string[];
  }
}

window.__cssRuntimeUnhandled = [];

window.addEventListener("unhandledrejection", (event) => {
  window.__cssRuntimeUnhandled.push(String(event.reason));
});

const styleId = (value: string): StyleId => value as StyleId;

const ownerId = (value: string): StyleOwnerId => value as StyleOwnerId;

const entryId = (value: string): StyleEntryId => value as StyleEntryId;

const compositionId = (value: string): StyleCompositionId => value as StyleCompositionId;

const ids = {
  red: styleId("css-red"),
  blue: styleId("css-blue"),
  document: styleId("css-document"),
  rootRed: ownerId("root-red"),
  rootBlue: ownerId("root-blue"),
  rootEmpty: ownerId("root-empty"),
  childRed: ownerId("child-red"),
  conditionalRoot: ownerId("conditional-root"),
  conditionalBlue: ownerId("conditional-blue"),
  orderedRoot: ownerId("ordered-root"),
  rootDocument: ownerId("root-document"),
  redEntry: entryId("entry-red"),
  blueEntry: entryId("entry-blue"),
  childEntry: entryId("entry-child"),
  documentEntry: entryId("entry-document"),
  conditionalEntry: entryId("entry-conditional"),
  orderedForwardEntry: entryId("entry-order-forward"),
  orderedReverseEntry: entryId("entry-order-reverse"),
  documentComposition: compositionId("document-red"),
  orderedForwardComposition: compositionId("order-forward"),
  orderedReverseComposition: compositionId("order-reverse"),
};

const redAsset: StyleAsset = {
  id: ids.red,
  revision: "r1",
  href: "/css/red.css",
};
const blueAsset: StyleAsset = {
  id: ids.blue,
  revision: "b1",
  href: "/css/blue.css",
};
const documentAsset: StyleAsset = {
  id: ids.document,
  revision: "d1",
  href: "/css/document.css",
};

function plan(assets: readonly StyleAsset[] = [redAsset, blueAsset, documentAsset]) {
  return {
    assets,
    owners: [
      { ownerId: ids.rootRed, styles: [ids.red] },
      { ownerId: ids.rootBlue, styles: [ids.blue] },
      { ownerId: ids.rootEmpty, styles: [] },
      { ownerId: ids.childRed, styles: [ids.red] },
      { ownerId: ids.conditionalRoot, styles: [ids.red] },
      { ownerId: ids.conditionalBlue, styles: [ids.blue] },
      { ownerId: ids.orderedRoot, styles: [ids.red, ids.blue] },
      { ownerId: ids.rootDocument, styles: [ids.document] },
    ],
    entries: [
      { entryId: ids.redEntry, closure: [ids.red] },
      { entryId: ids.blueEntry, closure: [ids.blue] },
      { entryId: ids.childEntry, closure: [ids.red] },
      { entryId: ids.documentEntry, closure: [ids.document] },
      { entryId: ids.conditionalEntry, closure: [ids.red, ids.blue] },
      { entryId: ids.orderedForwardEntry, closure: [ids.red, ids.blue] },
      { entryId: ids.orderedReverseEntry, closure: [ids.blue, ids.red] },
    ],
    compositions: [
      {
        compositionId: ids.documentComposition,
        entries: [ids.documentEntry],
        styles: [ids.document],
      },
      {
        compositionId: ids.orderedForwardComposition,
        entries: [ids.orderedForwardEntry],
        styles: [ids.red, ids.blue],
      },
      {
        compositionId: ids.orderedReverseComposition,
        entries: [ids.orderedReverseEntry],
        styles: [ids.blue, ids.red],
      },
    ],
  };
}

const runtime = createInternalStyleRuntime(plan());
const applications = new Map<string, MountedApplication>();
const orderedLeases = new Map<string, { release(): void }>();
const effects: string[] = [];
const faults = new Map<string, unknown[]>();
const directButtons: HTMLButtonElement[] = [];
const rootOwners = new Map<string, Owner>();
const rootReleaseRegistrations = new WeakMap<Owner, { count: number }>();
const childOwners = new Map<string, Owner>();
let nextName = "";
let nextConditionalChild = false;
let documentSnapshot: { display: string; color: string } | undefined;
let documentStyle: unknown;
let originalHead: HTMLHeadElement | undefined;
let originalPreload: { release(): void } | undefined;
let revisionPreload: { release(): void } | undefined;
let revisionPromise: Promise<import("hesperia/runtime").PreparedStyleRevision> | undefined;
const nativeRevisions: {
  revision: PreparedStyleRevision;
  preparation: ReturnType<PreparedStyleRevision["prepareCommit"]>;
}[] = [];

function safelyObserve<T>(read: () => T): T | { error: "style-observation" } {
  try {
    return read();
  } catch {
    return { error: "style-observation" };
  }
}

function mediaCategory(value: string | undefined): "all" | "not-all" | "other" | null {
  if (value === undefined) return null;
  if (value === "all") return "all";
  if (value === "not all") return "not-all";
  return "other";
}

function observeStyleLink(
  link: HTMLLinkElement | null,
  previousSheet: CSSStyleSheet | null,
  node: Element | null,
) {
  const sheet = link?.sheet ?? null;
  const color = node?.isConnected ? getComputedStyle(node).color : null;

  return {
    linkPresent: Boolean(link),
    linkMedia: mediaCategory(link?.media),
    sheetMedia: mediaCategory(sheet?.media.mediaText),
    sheetPresent: Boolean(sheet),
    sameSheet: sheet && previousSheet ? sheet === previousSheet : null,
    ownerIsLink: sheet && "ownerNode" in sheet ? sheet.ownerNode === link : null,
    color:
      color === null
        ? null
        : color === "rgb(220, 0, 0)"
          ? "red"
          : color === "rgb(80, 0, 160)"
            ? "document"
            : "other",
  };
}

function onError(name: string): (error: unknown) => void {
  const list = faults.get(name) ?? [];

  faults.set(name, list);

  return (error) => list.push(error);
}

function button(owner: Owner, name: string, className = "css-red-node"): HTMLButtonElement {
  const node = element(owner, "button", { class: className, "data-css-name": name });

  node.textContent = name;

  directButtons.push(node);

  return node;
}

function rootOwnerOf(owner: Owner): Owner {
  let root = owner;

  while (root.parent) root = root.parent;

  return root;
}

const DirectRed = defineComponent((owner) => {
  const name = nextName;

  rootOwners.set(name, owner);

  const registrations = { count: 0 };
  const registerRelease = owner.onRelease.bind(owner);

  owner.onRelease = (release) => {
    registrations.count++;

    registerRelease(release);
  };

  rootReleaseRegistrations.set(owner, registrations);

  runtime.bindStyles(owner, ids.rootRed);

  const node = button(owner, name);

  createClient(owner).effect(() => effects.push(`${name}:${node.parentElement?.id ?? "detached"}`));

  return [`new range ${name}:`, node];
});

runtime.bindEntry(DirectRed, ids.redEntry, ids.documentComposition);

const DirectBlue = defineComponent((owner) => {
  const name = nextName;

  rootOwners.set(name, owner);

  runtime.bindStyles(owner, ids.rootBlue);

  return button(owner, name, "css-blue-node");
});

runtime.bindEntry(DirectBlue, ids.blueEntry);

const ConditionalBlue = defineComponent((owner) => {
  const name = nextName;

  childOwners.set(name, owner);

  runtime.bindStyles(owner, ids.conditionalBlue);

  return button(owner, `${name}-conditional`, "css-blue-node");
});

const ConditionalShell = defineComponent((owner) => {
  const name = nextName;

  rootOwners.set(name, owner);

  runtime.bindStyles(owner, ids.conditionalRoot);

  const shell = element(owner, "div", {
    id: `${name}-conditional-shell`,
    class: "css-red-node",
  });

  if (nextConditionalChild) shell.append(component(owner, ConditionalBlue, {}));

  return shell;
});

runtime.bindEntry(ConditionalShell, ids.conditionalEntry);

const OrderedForward = defineComponent((owner) => {
  const name = nextName;

  rootOwners.set(name, rootOwnerOf(owner));

  runtime.bindStyles(owner, ids.orderedRoot);

  return button(owner, name, "order-node");
});

const OrderedReverse = defineComponent((owner) => {
  const name = nextName;

  rootOwners.set(name, rootOwnerOf(owner));

  runtime.bindStyles(owner, ids.orderedRoot);

  return button(owner, name, "order-node");
});

const ChildRed = defineComponent((owner) => {
  const name = nextName;

  childOwners.set(name, owner);

  runtime.bindStyles(owner, ids.childRed);

  return button(owner, `${name}-child`);
});

const Nested = defineComponent((owner) => {
  const name = nextName;

  rootOwners.set(name, owner);

  runtime.bindStyles(owner, ids.rootEmpty);

  const section = element(owner, "section", { id: "nested-css-root" });

  section.append(component(owner, ChildRed, {}));

  return section;
});

runtime.bindEntry(Nested, ids.childEntry, ids.documentComposition);

const DocumentShell = defineComponent((owner) => {
  rootOwners.set("document", owner);

  runtime.bindStyles(owner, ids.rootDocument);

  const client = createClient(owner);
  const head = element(owner, "head", {}, [element(owner, "title", {}, ["CSS shell"])]);
  const body = element(owner, "body", { id: "css-document-body" }, [
    "document text ",
    button(owner, "document", "css-document-node"),
  ]);

  body.style.display = "grid";
  const html = element(owner, "html", {}, [head, body]);

  client.effect(() => {
    documentSnapshot = {
      display: window.getComputedStyle(body).display,
      color: window.getComputedStyle(body.querySelector(".css-document-node")!).color,
    };

    documentStyle = safelyObserve(() => {
      const link = document.head.querySelector<HTMLLinkElement>(
        'link[data-hesperia-style-id="css-document"]',
      );

      return observeStyleLink(link, null, body.querySelector(".css-document-node"));
    });

    effects.push("document");
  });

  return html;
});

runtime.bindEntry(DocumentShell, ids.documentEntry, ids.documentComposition);

const failuresFor = (name: string): readonly unknown[] => faults.get(name) ?? [];

async function settle(name: string): Promise<"resolved" | "rejected"> {
  const application = applications.get(name);

  if (!application) throw new Error(`No mounted application named ${name}`);

  try {
    await application.settled();

    return "resolved";
  } catch {
    return "rejected";
  }
}

const nextRevisionPlan = plan([
  { id: ids.red, revision: "r2", href: "/css/red-next.css" },
  blueAsset,
  documentAsset,
]);

window.__cssRuntimeHarness = {
  mountDirect(target, name) {
    nextName = name;

    applications.set(name, mount(target, DirectRed, {}, { onError: onError(name) }));
  },

  mountBlue(target, name) {
    nextName = name;

    applications.set(name, mount(target, DirectBlue, {}, { onError: onError(name) }));
  },

  async exerciseRootReleaseBound(name) {
    const root = rootOwners.get(name);
    const application = applications.get(name);
    const registrations = root && rootReleaseRegistrations.get(root);

    if (!root || !application || !registrations)
      throw new Error(`No tracked root Owner named ${name}`);

    const initialRegistrations = registrations.count;
    const forward = await runtime.prepareInstalledHead(
      ids.orderedForwardComposition,
      document.head,
    );
    const reverse = await runtime.prepareInstalledHead(
      ids.orderedReverseComposition,
      document.head,
    );

    for (let index = 0; index < 20; index++) {
      (index % 2 === 0 ? forward : reverse).activate(root);
    }

    const afterSwitches = registrations.count;

    const oldHead = document.head;
    const replacement = document.createElement("head");

    oldHead.parentNode!.replaceChild(replacement, oldHead);

    const renewed = await runtime.prepareInstalledHead(ids.orderedForwardComposition, replacement);
    const afterHeadRetirement = registrations.count;

    const activationBefore = safelyObserve(() => {
      const link = replacement.querySelector<HTMLLinkElement>(
        'link[data-hesperia-style-id="css-red"]',
      );

      return { link, sheet: link?.sheet ?? null, style: observeStyleLink(link, null, null) };
    });

    renewed.activate(root);

    const afterReactivation = registrations.count;
    const redLink = replacement.querySelector(
      'link[data-hesperia-style-id="css-red"]',
    ) as HTMLLinkElement | null;
    const redMediaBeforeDispose = redLink?.sheet?.media.mediaText ?? null;
    const activationAfter = safelyObserve(() => {
      const link = replacement.querySelector<HTMLLinkElement>(
        'link[data-hesperia-style-id="css-red"]',
      );

      return {
        sameLink:
          link && "link" in activationBefore && activationBefore.link
            ? link === activationBefore.link
            : null,
        style: observeStyleLink(
          link,
          "sheet" in activationBefore ? activationBefore.sheet : null,
          document.querySelector("#ordered-target .css-red-node"),
        ),
      };
    });
    const previousSheet = safelyObserve(() => redLink?.sheet ?? null);
    const comparisonSheet = previousSheet && "error" in previousSheet ? null : previousSheet;
    const beforeStyle = safelyObserve(() =>
      observeStyleLink(
        redLink,
        comparisonSheet,
        document.querySelector("#ordered-target .css-red-node"),
      ),
    );

    application.dispose();

    const redMediaAfterDispose = redLink?.sheet?.media.mediaText ?? null;
    const afterStyle = safelyObserve(() =>
      observeStyleLink(
        redLink,
        comparisonSheet,
        document.querySelector("#ordered-target .css-red-node"),
      ),
    );

    renewed.release();

    forward.release();

    reverse.release();

    return {
      initialRegistrations,
      afterSwitches,
      afterHeadRetirement,
      afterReactivation,
      redMediaBeforeDispose,
      redMediaAfterDispose,
      beforeStyle,
      afterStyle,
      activation: {
        before: "style" in activationBefore ? activationBefore.style : activationBefore,
        after: activationAfter,
      },
    };
  },

  replaceHeadThenDispose(name) {
    const oldHead = document.head;
    const application = applications.get(name);

    if (!application) throw new Error(`No mounted application named ${name}`);

    const replacement = document.createElement("head");

    oldHead.parentNode!.replaceChild(replacement, oldHead);

    application.dispose();

    return {
      faultCount: failuresFor(name).length,
      oldHeadLinkCount: oldHead.querySelectorAll("link[data-hesperia-style-id]").length,
    };
  },

  mountConditional(target, name, includeChild) {
    nextName = name;
    nextConditionalChild = includeChild;

    applications.set(name, mount(target, ConditionalShell, {}, { onError: onError(name) }));
  },

  async exerciseMediaHandoff() {
    let onRead: (() => void) | undefined;
    const authored = {
      rel: "stylesheet",
      get media() {
        const read = onRead;

        onRead = undefined;
        read?.();

        return "screen";
      },
    };
    const revision = await runtime.prepareRevision(
      plan([redAsset, { ...blueAsset, link: authored }, documentAsset]),
      document.head,
    );

    revision.publish();

    const harness = window.__cssRuntimeHarness;

    await harness.mountOrdered(document.querySelector("#first-target")!, "first", true);
    await harness.mountOrdered(document.querySelector("#second-target")!, "peer", true);

    const first = rootOwners.get("first")!;
    const peer = rootOwners.get("peer")!;
    const candidate = await runtime.prepareInstalledHead(
      ids.orderedForwardComposition,
      document.head,
    );
    const retained = await runtime.prepareInstalledHead(
      ids.orderedForwardComposition,
      document.head,
    );
    const links = [
      ...document.head.querySelectorAll<HTMLLinkElement>("link[data-hesperia-style-id]"),
    ];
    const red = links[2]!;
    const sheet = red.sheet!;
    const list = sheet.media;
    const other = links[0]!.sheet!.media;
    const failure = new Error("authored media failed");
    let intercepted = 0;
    const beforeNested: string[] = [];
    let caught = false;

    Object.defineProperty(sheet, "media", {
      configurable: true,
      get() {
        intercepted++;
        return other;
      },
    });

    try {
      onRead = () => {
        beforeNested.push(red.media, list.mediaText);
        retained.activate(peer);
        throw failure;
      };

      try {
        candidate.activate(first);
      } catch (error) {
        if (error !== failure) throw error;
        caught = true;
      }
    } finally {
      Reflect.deleteProperty(sheet, "media");
    }

    const media = () => links.map((link) => link.sheet?.media.mediaText ?? null);
    const sameOwnedSheet = red.sheet === sheet && sheet.ownerNode === red && sheet.media === list;
    const afterFailure = media();

    candidate.release();
    harness.dispose("first");

    const afterFirst = media();
    const peerColor = getComputedStyle(document.querySelector("#second-target .order-node")!).color;

    harness.dispose("peer");

    const afterPeer = media();

    retained.release();

    return {
      caught,
      beforeNested,
      intercepted,
      sameOwnedSheet,
      afterFailure,
      afterFirst,
      peerColor,
      afterPeer,
    };
  },

  async mountOrdered(target, name, reversed) {
    nextName = name;
    const definition = reversed ? OrderedReverse : OrderedForward;

    applications.set(name, mount(target, definition, {}, { onError: onError(name) }));

    await applications.get(name)!.settled();

    const owner = rootOwners.get(name);

    if (!owner) throw new Error(`No root Owner captured for ${name}`);

    const composition = reversed ? ids.orderedReverseComposition : ids.orderedForwardComposition;
    const lease = await runtime.prepareInstalledHead(composition, document.head);

    orderedLeases.set(name, lease);

    lease.activate(owner);
  },

  mountNested(target, name) {
    nextName = name;

    applications.set(name, mount(target, Nested, {}, { onError: onError(name) }));
  },

  mountDocument() {
    applications.set(
      "document",
      mount(document, DocumentShell, {}, { onError: onError("document") }),
    );
  },

  settle,

  dispose(name) {
    applications.get(name)?.dispose();

    orderedLeases.get(name)?.release();

    orderedLeases.delete(name);
  },

  disposeAll() {
    for (const application of applications.values()) application.dispose();

    for (const lease of orderedLeases.values()) lease.release();

    orderedLeases.clear();

    originalPreload?.release();

    revisionPreload?.release();

    for (const { revision } of nativeRevisions) revision.release();

    nativeRevisions.length = 0;
  },

  async settleFailed(name) {
    try {
      await applications.get(name)!.settled();

      return { sameFault: false };
    } catch (error) {
      return {
        sameFault: failuresFor(name).at(-1) === error,
        kind: (error as { kind?: string }).kind,
      };
    }
  },

  suspendNested() {
    const root = rootOwners.get("nested");
    const child = childOwners.get("nested");

    root?.suspend();

    child?.suspend();
  },

  resumeNested() {
    rootOwners.get("nested")?.resume();
  },

  async startRevisionSupersession() {
    const first = runtime.prepareRevision(nextRevisionPlan, document.head).then(
      () => ({ status: "resolved" }),
      (error: unknown) => ({ status: "rejected", kind: (error as { kind?: string }).kind }),
    );

    revisionPromise = runtime.prepareRevision(nextRevisionPlan, document.head);
    return Promise.race([
      first,
      new Promise<RevisionOutcome>((resolve) => {
        window.setTimeout(() => resolve({ status: "still-waiting" }), 1000);
      }),
    ]);
  },

  async publishSupersedingRevision() {
    if (!revisionPromise) throw new Error("No superseding stylesheet revision is pending");

    (await revisionPromise).publish();

    revisionPromise = undefined;
  },

  async retainRevisionPreload() {
    revisionPreload = await runtime.preloadEntry(ids.redEntry, document.head);
  },

  releaseRevisionPreload() {
    revisionPreload?.release();

    revisionPreload = undefined;
  },

  async prepareRevisionWithLateBlue() {
    const pending = runtime.prepareRevision(nextRevisionPlan, document.head);

    nextName = "late-blue";
    const blueApplication = mount(
      document.querySelector("#blue-target")!,
      DirectBlue,
      {},
      { onError: onError("late-blue") },
    );

    applications.set("late-blue", blueApplication);

    await blueApplication.settled();

    const revision = await pending;

    try {
      revision.publish();

      return { status: "published" };
    } catch (error) {
      return { status: "rejected", kind: (error as { kind?: string }).kind };
    }
  },

  async failRevision() {
    try {
      const revision = await runtime.prepareRevision(nextRevisionPlan, document.head);

      revision.release();

      return { status: "resolved" };
    } catch (error) {
      return { status: "rejected", kind: (error as { kind?: string }).kind };
    }
  },

  async exerciseRetainedPreparedCrossing() {
    const harness = window.__cssRuntimeHarness;
    const firstTarget = document.querySelector("#first-target")!;
    const peerTarget = document.querySelector("#second-target")!;

    harness.mountDirect(firstTarget, "retained-first");

    if ((await harness.settle("retained-first")) !== "resolved")
      throw new Error("The first root did not settle");

    const first = rootOwners.get("retained-first")!;
    const firstNode = firstTarget.querySelector(".css-red-node")!;
    const toB = await runtime.prepareRevision(nextRevisionPlan, document.head);
    const firstCommit = toB.prepareCommit();

    if (!firstCommit.ready) throw firstCommit.fault;

    const findLink = () =>
      document.head.querySelector<HTMLLinkElement>('link[data-hesperia-style-revision="r2"]');
    const platform = Object.getOwnPropertyDescriptor(MediaList.prototype, "mediaText")!;
    const mediaText = platform.get!;
    const link = findLink();
    const href = new URL("/css/red-next.css", document.baseURI).href;

    if (!link) throw new Error("The staged B link is unavailable");

    const sameLink = () =>
      findLink() === link &&
      link.parentNode === document.head &&
      link.ownerDocument === document &&
      link.dataset.hesperiaStyleId === ids.red &&
      link.href === href &&
      link.rel === "stylesheet";

    const identities = new WeakMap<object, number>();
    const timeline: unknown[] = [];
    let serial = 0;

    const identity = (value: object | null | undefined) => {
      if (!value) return null;

      const prior = identities.get(value);

      if (prior !== undefined) return prior;

      const id = ++serial;

      identities.set(value, id);

      return id;
    };

    const failure = (phase: string) => new Error(`${phase}: ${JSON.stringify(timeline)}`);
    const sample = (phase: string) => {
      const current = findLink();
      const currentSheet = current?.sheet;
      const currentList = currentSheet?.media;

      timeline.push({
        phase,
        link: identity(current),
        sheet: identity(currentSheet),
        owner: identity(currentSheet?.ownerNode),
        list: identity(currentList),
        reflected: current?.media ?? null,
        liveMedia: currentList ? Reflect.apply(mediaText, currentList, []) : null,
      });

      if (!sameLink()) throw failure(phase);
    };

    sample("staged");
    firstCommit.commit();
    sample("activated");
    toB.release();

    const fresh = link.sheet;

    sample("fresh");

    if (!fresh || fresh.ownerNode !== link || fresh.href !== href || link.media !== "all")
      throw failure("Invalid fresh activation");

    const freshList = fresh.media;

    const peerRuntime = createInternalStyleRuntime(nextRevisionPlan);
    const Peer = defineComponent((owner) => {
      rootOwners.set("retained-peer", owner);
      peerRuntime.bindStyles(owner, ids.rootRed);

      return button(owner, "retained-peer");
    });
    const peerApplication = mount(peerTarget, Peer, {}, { onError: onError("retained-peer") });

    applications.set("retained-peer", peerApplication);

    if ((await harness.settle("retained-peer")) !== "resolved")
      throw new Error("The peer root did not settle");

    const peer = rootOwners.get("retained-peer")!;
    const peerLease = await peerRuntime.preloadEntry(ids.redEntry, document.head);

    peerLease.activate(peer);
    sample("shared");

    peer.suspend();
    sample("suspended");

    const alternate = await runtime.prepareInstalledHead(
      ids.orderedForwardComposition,
      document.head,
    );

    // The fresh link write can replace its sheet. Pin the live CSSOM pair before the first
    // ordinary write and require that exact receiver through commit and peer ownership.
    const activeColor = getComputedStyle(firstNode).color;

    sample("before-ordinary-off");

    const sheet = link.sheet;

    if (!sheet) throw failure("Missing active B sheet");

    const list = sheet.media;
    const sameSheet = () =>
      link.sheet === sheet && sheet.ownerNode === link && sheet.media === list;
    const retained = (phase: string, media: "all" | "not all") => {
      sample(phase);

      if (!sameSheet() || link.media !== "all" || Reflect.apply(mediaText, list, []) !== media)
        throw failure(phase);
    };

    if (
      !sameSheet() ||
      sheet.href !== href ||
      fresh.media !== freshList ||
      (fresh !== sheet && (fresh.ownerNode !== null || freshList === list)) ||
      link.media !== "all" ||
      Reflect.apply(mediaText, list, []) !== "all" ||
      !firstNode.isConnected ||
      activeColor !== "rgb(0, 180, 0)"
    )
      throw failure(`Invalid active B sheet ${activeColor}`);

    alternate.activate(first);
    retained("ordinary-off", "not all");

    const toA = await runtime.prepareRevision(plan(), document.head);
    const backToA = toA.prepareCommit();

    if (!backToA.ready) throw backToA.fault;

    retained("return-ready", "not all");
    backToA.commit();
    retained("returned", "not all");
    toA.release();

    const direct = await runtime.preloadEntry(ids.redEntry, document.head);

    direct.activate(first);
    retained("direct", "not all");
    alternate.release();

    const again = await runtime.prepareRevision(nextRevisionPlan, document.head);

    retained("retained", "not all");

    const own = Object.getOwnPropertyDescriptor(list, "mediaText");
    const restoreInstance = () => {
      if (own) Object.defineProperty(list, "mediaText", own);
      else if (!Reflect.deleteProperty(list, "mediaText")) throw failure("Restore mediaText");
    };

    const readTrap = new Error("own get");
    const writeTrap = new Error("own set");
    const lateTrap = new Error("prototype set");
    const probes: string[] = [];
    let checking: Error | undefined;
    let intercepted = 0;

    const shadow = (sentinel: Error) =>
      function (this: MediaList) {
        if (checking !== sentinel || this !== list) intercepted++;

        throw sentinel;
      };
    const prove = (sentinel: Error, dispatch: () => unknown) => {
      checking = sentinel;

      try {
        dispatch();
      } catch (error) {
        if (error !== sentinel) throw error;

        probes.push(sentinel.message);
        return;
      } finally {
        checking = undefined;
      }

      throw failure(`Unreachable ${sentinel.message} accessor`);
    };

    const read = () => ({
      sameLink: sameLink(),
      sameSheet: sameSheet(),
      originalSheet: identity(fresh),
      originalOwner: identity(fresh.ownerNode),
      originalList: identity(freshList),
      originalSheetList: identity(fresh.media),
      linkMedia: link.media,
      sheetMedia: Reflect.apply(mediaText, list, []) as string,
      firstColor: firstNode.isConnected ? getComputedStyle(firstNode).color : null,
      peerColor: getComputedStyle(peerTarget.querySelector(".css-red-node")!).color,
    });

    try {
      Object.defineProperty(list, "mediaText", {
        configurable: true,
        get: shadow(readTrap),
        set: shadow(writeTrap),
      });
      prove(readTrap, () => list.mediaText);
      prove(writeTrap, () => Reflect.set(list, "mediaText", "not all"));

      const prepared = again.prepareCommit();

      if (!prepared.ready) throw prepared.fault;

      retained("prepared", "not all");

      const before = read();

      retained("observed", "not all");

      // Starting lookup on the prototype bypasses the own shadow with the same live receiver.
      const origin = MediaList.prototype;
      const saved = Object.getOwnPropertyDescriptor(origin, "mediaText");

      if (
        Object.getPrototypeOf(list) !== origin ||
        !saved?.configurable ||
        saved.get !== mediaText ||
        !saved.set ||
        saved.set !== platform.set
      )
        throw failure("Unexpected mediaText descriptor");

      try {
        Object.defineProperty(origin, "mediaText", { ...saved, set: shadow(lateTrap) });
        prove(lateTrap, () => Reflect.set(origin, "mediaText", "not all", list));
        prepared.commit();
      } finally {
        Object.defineProperty(origin, "mediaText", saved);
      }

      retained("committed", "all");

      const after = read();

      peer.resume();
      retained("resumed", "all");
      harness.dispose("retained-first");

      const afterFirstDispose = read();

      retained("peer-only", "all");

      peerApplication.dispose();
      peerLease.release();
      direct.release();
      again.release();

      return {
        timeline,
        before,
        after,
        afterFirstDispose,
        afterPeerDispose: {
          connected: link.isConnected,
          firstConnected: firstNode.isConnected,
          peerConnected: Boolean(peerTarget.querySelector(".css-red-node")),
          faults: harness.snapshot().faults,
          unhandled: harness.snapshot().unhandled,
        },
        probes,
        intercepted,
      };
    } finally {
      restoreInstance();

      again.release();
      direct.release();
      peerLease.release();
      alternate.release();
      harness.disposeAll();
    }
  },

  async prepareNativeRevision() {
    const revision = await runtime.prepareRevision(nextRevisionPlan, document.head);
    const preparation = revision.prepareCommit();

    nativeRevisions.push({ revision, preparation });

    return preparation.ready
      ? { ready: true }
      : { ready: false, kind: (preparation.fault as { kind?: string })?.kind };
  },

  commitNativeRevision(index) {
    const preparation = nativeRevisions[index]?.preparation;

    if (!preparation?.ready) throw new Error("No ready native stylesheet commit");

    preparation.commit();
  },

  releaseNativeRevisions() {
    for (const { revision } of nativeRevisions) revision.release();

    nativeRevisions.length = 0;
  },

  async preloadOriginalDocumentHead() {
    originalHead = document.head;
    originalPreload = await runtime.preloadEntry(ids.redEntry, originalHead);
  },

  snapshot() {
    const allFaults = [...faults.values()].flat().map((error) => ({
      name: error instanceof Error ? error.name : typeof error,
      kind: (error as { kind?: string })?.kind,
      message: error instanceof Error ? error.message : String(error),
    }));
    const state = (
      runtime as unknown as {
        state?: {
          leases?: Set<{ group?: { head?: HTMLHeadElement; leases?: Set<unknown> } }>;
        };
      }
    ).state;
    const oldHeadLeaseCount = originalHead
      ? [...(state?.leases ?? [])].filter((lease) => lease.group?.head === originalHead).length
      : 0;

    return {
      effects: effects.slice(),
      faults: allFaults,
      unhandled: window.__cssRuntimeUnhandled.slice(),
      directButtons: directButtons.slice(),
      ...(documentSnapshot ? { documentSnapshot: { ...documentSnapshot } } : {}),
      ...(documentStyle ? { documentStyle } : {}),
      oldHeadDetached: originalHead
        ? !originalHead.isConnected &&
          originalHead.querySelectorAll("link[data-hesperia-style-id]").length === 0
        : false,
      oldHeadLeaseCount,
      leaseCount: state?.leases?.size ?? 0,
      validLeaseMembership: [...(state?.leases ?? [])].every((lease) =>
        lease.group?.leases?.has(lease),
      ),
    };
  },
};
