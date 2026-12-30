import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
  createRuntimeRoot,
  defineComponent,
  element,
  mount,
} from "../../packages/hesperia/src/runtime/dom.ts";
import {
  createDevelopmentControlSession,
  endDevelopmentControlSession,
} from "../../packages/hesperia/src/runtime/development-control.ts";
import {
  createDevelopmentRetentionRoot,
  invokeDevelopmentOwnerComponentFactory,
  readDevelopmentMemberRetirementState,
  recordDevelopmentRootMounted,
  type DevelopmentMemberRetention,
} from "../../packages/hesperia/src/runtime/development-retention.ts";

import { Owner, registerDevelopmentRootOwner } from "../../packages/hesperia/src/runtime/owner.ts";
import { createInternalStyleRuntime } from "../../packages/hesperia/src/runtime/style.ts";
import {
  compositionIds,
  compiledStylePlan,
  createCssLifecycleFixture,
  entryIds,
  ownerIds,
  styleIds,
  type CssLifecycleFixture,
} from "./css-lifecycle.fixture.ts";

const windows: Window[] = [];

afterEach(() => {
  for (const window of windows.splice(0)) window.close();
});

function fixture(plan = compiledStylePlan(), url?: string): CssLifecycleFixture {
  const created = createCssLifecycleFixture(plan, url);

  windows.push(created.window);

  return created;
}

function container(document: Document): Element {
  const target = document.createElement("div");

  document.body.appendChild(target);

  return target;
}

test("shared prepared CSS stays inactive until mounted owners activate it", async () => {
  const current = fixture();
  const firstTarget = container(current.document);
  const secondTarget = container(current.document);
  const thirdTarget = container(current.document);
  const component = current.makeComponent("red");
  const preload = current.runtime.preloadEntry(entryIds.red, current.head);
  const composition = current.runtime.prepareInstalledHead(compositionIds.red, current.head);
  const link = current.link(styleIds.red, "r1");
  const first = mount(firstTarget, component.definition, {});
  const second = mount(secondTarget, component.definition, {});

  expect(current.links()).toStrictEqual([link]);

  expect(current.mediaText(link)).toBe("not all");

  expect(firstTarget.querySelector("[data-hesperia-pending]")?.textContent).toBe("red");

  expect(secondTarget.querySelector("[data-hesperia-pending]")?.textContent).toBe("red");

  expect(component.effects).toStrictEqual([]);

  current.completeLoad(link);

  const [preloaded, installed] = await Promise.all([preload, composition]);

  await Promise.all([first.settled(), second.settled()]);

  expect(current.mediaText(link)).toBe("all");

  expect(component.effects).toHaveLength(2);

  expect(firstTarget.querySelector("[data-hesperia-pending]")).toBeNull();

  expect(secondTarget.querySelector("[data-hesperia-pending]")).toBeNull();

  const third = mount(thirdTarget, component.definition, {});

  expect(thirdTarget.querySelector("button")?.textContent).toBe("red");

  await third.settled();

  expect(component.effects).toHaveLength(3);

  first.dispose();

  expect(current.mediaText(link)).toBe("all");

  second.dispose();

  expect(current.mediaText(link)).toBe("all");

  third.dispose();

  expect(current.mediaText(link)).toBe("not all");

  preloaded.release();

  expect(link.parentNode).toBe(current.head);

  installed.release();

  expect(link.parentNode).toBeNull();
});

test("parent and child style references suspend once, resume, and release with their Owners", async () => {
  const current = fixture();
  const target = container(current.document);
  const tree = current.makeParentChildTree();
  const faults: unknown[] = [];
  const app = mount(target, tree.definition, {}, { onError: (error) => faults.push(error) });
  const link = current.link(styleIds.red, "r1");
  const parent = tree.parentOwners[0]!;
  const child = tree.childOwners[0]!;
  const childNode = tree.nodes.find((node) => node.localName === "i")!;

  current.completeLoad(link);

  await app.settled();

  expect(current.mediaText(link)).toBe("all");

  expect(childNode.isConnected).toBe(true);

  expect(tree.effects.filter((event) => event.startsWith("run:"))).toHaveLength(2);

  parent.suspend();

  child.suspend();

  expect(parent.state).toBe("suspended");

  expect(child.state).toBe("suspended");

  expect(current.mediaText(link)).toBe("not all");

  expect(childNode.isConnected).toBe(true);

  expect(tree.effects.filter((event) => event.startsWith("cleanup:"))).toHaveLength(2);

  parent.resume();

  await app.settled();

  expect(current.mediaText(link)).toBe("all");

  expect(childNode.isConnected).toBe(true);

  expect(tree.effects.filter((event) => event.startsWith("run:"))).toHaveLength(4);

  expect(faults).toStrictEqual([]);

  app.dispose();

  expect(current.links()).toHaveLength(0);
});

test("a successful revision retains mounted nodes without rerunning effects", async () => {
  const current = fixture();
  const target = container(current.document);
  const component = current.makeComponent("red");
  const app = mount(target, component.definition, {});
  const originalLink = current.link(styleIds.red, "r1");

  current.completeLoad(originalLink);

  await app.settled();

  const button = component.nodes[0]!;
  const initialEffects = [...component.effects];

  const pendingRevision = current.runtime.prepareRevision(
    compiledStylePlan("r2", "r1"),
    current.head,
  );
  const nextLink = current.link(styleIds.red, "r2");

  expect(current.mediaText(originalLink)).toBe("all");

  expect(current.mediaText(nextLink)).toBe("not all");

  current.completeLoad(nextLink);

  const revision = await pendingRevision;

  expect(current.mediaText(originalLink)).toBe("all");

  expect(current.mediaText(nextLink)).toBe("not all");

  revision.publish();

  expect(originalLink.parentNode).toBeNull();

  expect(current.mediaText(nextLink)).toBe("all");

  expect(target.querySelector("button")).toBe(button);

  expect(component.effects).toStrictEqual(initialEffects);

  app.dispose();

  expect(nextLink.parentNode).toBeNull();
});

test("a failed multi-vector revision preserves old active bytes after another vector loads", async () => {
  const current = fixture();
  const target = container(current.document);
  const component = current.makeComponent("red");
  const app = mount(target, component.definition, {});
  const originalRed = current.link(styleIds.red, "r1");

  current.completeLoad(originalRed);

  await app.settled();

  const bluePreparation = current.runtime.preloadEntry(entryIds.blue, current.head);
  const originalBlue = current.link(styleIds.blue, "r1");

  current.completeLoad(originalBlue);

  const blueLease = await bluePreparation;

  const pendingRevision = current.runtime.prepareRevision(
    compiledStylePlan("r2", "r2"),
    current.head,
  );
  const nextRed = current.link(styleIds.red, "r2");
  const nextBlue = current.link(styleIds.blue, "r2");

  current.completeLoad(nextRed);

  current.failLoad(nextBlue);

  await expect(pendingRevision).rejects.toMatchObject({ kind: "stylesheet-load" });

  expect(current.mediaText(originalRed)).toBe("all");

  expect(originalBlue.parentNode).toBe(current.head);

  expect(current.mediaText(originalBlue)).toBe("not all");

  expect(nextRed.parentNode).toBeNull();

  expect(nextBlue.parentNode).toBeNull();

  expect(component.nodes[0]!.isConnected).toBe(true);

  expect(component.effects.filter((event) => event.startsWith("run:"))).toHaveLength(1);

  app.dispose();

  blueLease.release();
});

test("publishing a revision staged before a new active vector fails without changing either root", async () => {
  const current = fixture();
  const redTarget = container(current.document);
  const blueTarget = container(current.document);
  const red = current.makeComponent("red");
  const blue = current.makeComponent("blue", ownerIds.blue, entryIds.blue);
  const redApp = mount(redTarget, red.definition, {});
  const originalRed = current.link(styleIds.red, "r1");

  current.completeLoad(originalRed);

  await redApp.settled();

  const pendingRevision = current.runtime.prepareRevision(
    compiledStylePlan("r2", "r2"),
    current.head,
  );
  const nextRed = current.link(styleIds.red, "r2");
  const blueApp = mount(blueTarget, blue.definition, {});
  const originalBlue = current.link(styleIds.blue, "r1");

  current.completeLoad(originalBlue);

  await blueApp.settled();

  current.completeLoad(nextRed);

  const revision = await pendingRevision;

  let failure: unknown;

  try {
    revision.publish();
  } catch (error) {
    failure = error;
  }

  expect(failure).toMatchObject({ kind: "style-revision-stale" });

  expect(originalRed.parentNode).toBe(current.head);

  expect(originalBlue.parentNode).toBe(current.head);

  expect(current.mediaText(originalRed)).toBe("all");

  expect(current.mediaText(originalBlue)).toBe("all");

  expect(nextRed.parentNode).toBeNull();

  expect(red.nodes[0]!.isConnected).toBe(true);

  expect(blue.nodes[0]!.isConnected).toBe(true);

  redApp.dispose();

  blueApp.dispose();
});

test("aborting and superseding staged revisions promptly release links", async () => {
  const current = fixture();
  const target = container(current.document);
  const component = current.makeComponent("red");
  const app = mount(target, component.definition, {});
  const originalLink = current.link(styleIds.red, "r1");

  current.completeLoad(originalLink);

  await app.settled();

  const controller = new AbortController();
  const reason = new Error("revision cancelled by caller");
  const aborted = current.runtime.prepareRevision(
    compiledStylePlan("r2", "r1"),
    current.head,
    controller.signal,
  );
  const abortedLink = current.link(styleIds.red, "r2");

  controller.abort(reason);

  await expect(aborted).rejects.toBe(reason);

  expect(abortedLink.parentNode).toBeNull();

  expect(current.mediaText(originalLink)).toBe("all");

  const superseded = current.runtime.prepareRevision(compiledStylePlan("r3", "r1"), current.head);
  const supersededLink = current.link(styleIds.red, "r3");
  const latest = current.runtime.prepareRevision(compiledStylePlan("r4", "r1"), current.head);
  const latestLink = current.link(styleIds.red, "r4");

  await expect(superseded).rejects.toMatchObject({ kind: "style-revision-superseded" });

  expect(supersededLink.parentNode).toBeNull();

  expect(current.mediaText(originalLink)).toBe("all");

  current.completeLoad(latestLink);

  const revision = await latest;

  revision.publish();

  expect(originalLink.parentNode).toBeNull();

  expect(current.mediaText(latestLink)).toBe("all");

  app.dispose();

  expect(latestLink.parentNode).toBeNull();
});

test("retiring one document head releases only its groups and permits same-root activation", async () => {
  const current = fixture();
  const target = container(current.document);
  const component = current.makeComponent("red");
  const app = mount(target, component.definition, {});
  const oldHead = current.head;
  const oldRed = current.link(styleIds.red, "r1", oldHead);

  current.completeLoad(oldRed);

  await app.settled();

  const rootOwner = component.owners[0]!;

  const otherWindow = new Window({ settings: { disableCSSFileLoading: true } });

  windows.push(otherWindow);

  const otherHead = otherWindow.document.head as unknown as HTMLHeadElement;
  const otherBluePreparation = current.runtime.preloadEntry(entryIds.blue, otherHead);
  const otherBlue = current.link(styleIds.blue, "r1", otherHead);

  current.completeLoad(otherBlue);

  const otherBlueLease = await otherBluePreparation;

  const newHead = current.document.createElement("head") as HTMLHeadElement;

  current.document.documentElement.replaceChild(newHead, oldHead);

  const replacementPreparation = current.runtime.preloadEntry(entryIds.red, newHead);
  const replacementRed = current.link(styleIds.red, "r1", newHead);

  expect(oldRed.parentNode).toBeNull();

  expect(otherBlue.parentNode).toBe(otherHead);

  expect(current.mediaText(otherBlue)).toBe("not all");

  current.completeLoad(replacementRed);

  const replacementLease = await replacementPreparation;

  replacementLease.activate(rootOwner);

  expect(current.mediaText(replacementRed)).toBe("all");

  expect(current.mediaText(otherBlue)).toBe("not all");

  app.dispose();

  expect(current.mediaText(replacementRed)).toBe("not all");

  replacementLease.release();

  otherBlueLease.release();

  expect(replacementRed.parentNode).toBeNull();

  expect(otherBlue.parentNode).toBeNull();
});

test("activating a building root includes its committed child but excludes other roots", async () => {
  const current = fixture();
  const parent = createRuntimeRoot(container(current.document));
  const child = new Owner(parent.context, parent.owner, "child");
  const other = createRuntimeRoot(container(current.document));
  const preload = current.runtime.preloadEntry(entryIds.red, current.head);
  const link = current.link(styleIds.red, "r1");

  current.completeLoad(link);

  const lease = await preload;

  current.runtime.bindStyles(child, ownerIds.redChild);

  child.commit();

  current.runtime.bindStyles(other.owner, ownerIds.red);

  lease.activate(other.owner);

  expect(current.mediaText(link)).toBe("not all");

  lease.activate(parent.owner);

  expect(current.mediaText(link)).toBe("all");

  child.dispose();

  expect(current.mediaText(link)).toBe("not all");

  other.owner.commit();

  expect(current.mediaText(link)).toBe("all");

  parent.owner.dispose();

  expect(current.mediaText(link)).toBe("all");

  other.owner.dispose();

  expect(current.mediaText(link)).toBe("not all");

  lease.release();

  expect(current.links()).toHaveLength(0);
});

test.each([
  "same root",
  "another root",
  "disposal",
  "return after same root",
  "return after another root",
] as const)(
  "a CSS switch preserves nested ownership during authored media access: %s",
  async (action) => {
    const plan = compiledStylePlan();
    const styles = [styleIds.red, styleIds.blue];
    const failure = new Error("authored media failed");
    let onRead: (() => void) | undefined;
    const link = {
      rel: "stylesheet",
      get media() {
        const run = onRead;

        onRead = undefined;
        run?.();

        return "screen";
      },
    };
    const current = fixture({
      ...plan,
      assets: [plan.assets[0]!, { ...plan.assets[1]!, link }],
      owners: [{ ownerId: ownerIds.red, styles }],
      entries: [
        { entryId: entryIds.red, closure: [styleIds.blue, styleIds.red] },
        { entryId: entryIds.blue, closure: styles },
      ],
      compositions: [],
    });
    const { runtime, head } = current;
    const root = createRuntimeRoot(container(current.document)).owner;
    const nested = action.endsWith("another root")
      ? createRuntimeRoot(container(current.document)).owner
      : root;

    for (const owner of new Set([root, nested])) {
      runtime.bindStyles(owner, ownerIds.red);
      owner.commit();
    }

    const first = runtime.preloadEntry(entryIds.red, head);
    const switchGroup = runtime.preloadEntry(entryIds.blue, head);
    const shared = runtime.preloadEntry(entryIds.blue, head);
    const links = current.links();

    expect(links).toHaveLength(4);

    for (const stylesheet of links) current.completeLoad(stylesheet);

    const [original, candidate, retained] = await Promise.all([first, switchGroup, shared]);

    original.activate(root);

    expect(links.map(current.mediaText)).toStrictEqual(["screen", "all", "not all", "not all"]);

    onRead = () => {
      if (action === "disposal") root.disposeSync();
      else retained.activate(nested);

      if (!action.startsWith("return")) throw failure;
    };

    if (action === "return after another root") candidate.activate(root);
    else if (action === "return after same root")
      expect(() => candidate.activate(root)).toThrow("selection changed during activation");
    else expect(() => candidate.activate(root)).toThrow(failure);

    const inactive = ["not all", "not all"];

    expect(links.map(current.mediaText)).toStrictEqual([
      ...(action === "another root" ? ["screen", "all"] : inactive),
      ...(action === "disposal" ? inactive : ["all", "screen"]),
    ]);

    candidate.release();

    if (nested !== root) {
      await root.dispose();

      expect(links.map(current.mediaText)).toStrictEqual([...inactive, "all", "screen"]);
    }

    await nested.dispose();

    expect(links.map(current.mediaText)).toStrictEqual([...inactive, ...inactive]);

    original.release();
    retained.release();

    expect(current.links()).toHaveLength(0);
  },
);

test("a returning media getter cannot select CSS for a disposed root on first activation", async () => {
  const plan = compiledStylePlan();
  const styles = [styleIds.red, styleIds.blue];
  let onRead: (() => void) | undefined;
  const link = {
    rel: "stylesheet",
    get media() {
      onRead?.();

      return "print";
    },
  };
  const current = fixture({
    ...plan,
    assets: [plan.assets[0]!, { ...plan.assets[1]!, link }],
    owners: [{ ownerId: ownerIds.red, styles }],
    entries: [{ entryId: entryIds.red, closure: styles }],
    compositions: [],
  });
  const { runtime, head } = current;
  const root = createRuntimeRoot(container(current.document)).owner;
  const observer = createRuntimeRoot(container(current.document)).owner;

  for (const owner of [root, observer]) {
    runtime.bindStyles(owner, ownerIds.red);
    owner.commit();
  }

  const preparation = runtime.preloadEntry(entryIds.red, head);
  const links = current.links();

  for (const stylesheet of links) current.completeLoad(stylesheet);

  const lease = await preparation;
  const observations: string[][] = [];

  onRead = () => {
    observations.push(links.map(current.mediaText));
    root.disposeSync();
  };

  expect(() => lease.activate(root)).toThrow("is no longer active");
  expect(root.state).toBe("destroyed");
  expect(observations).toStrictEqual([["not all", "not all"]]);
  expect(links.map(current.mediaText)).toStrictEqual(["not all", "not all"]);

  onRead = undefined;
  lease.activate(observer);

  expect(links.map(current.mediaText)).toStrictEqual(["all", "print"]);

  await observer.dispose();

  expect(links.map(current.mediaText)).toStrictEqual(["not all", "not all"]);

  lease.release();

  expect(current.links()).toHaveLength(0);
});

test.each(["disposal", "throw"] as const)(
  "a child media getter cannot publish after child disposal or failure: %s",
  async (action) => {
    const plan = compiledStylePlan();
    const failure = new Error("child media failed");
    let onRead: (() => void) | undefined;
    const link = {
      rel: "stylesheet",
      get media() {
        const run = onRead;

        onRead = undefined;
        run?.();

        return "print";
      },
    };
    const current = fixture({
      ...plan,
      assets: [plan.assets[0]!, { ...plan.assets[1]!, link }],
      entries: [{ entryId: entryIds.red, closure: [styleIds.red, styleIds.blue] }],
      compositions: [],
    });
    const root = createRuntimeRoot(container(current.document)).owner;
    const peer = createRuntimeRoot(container(current.document)).owner;

    current.runtime.bindStyles(root, ownerIds.red);
    current.runtime.bindStyles(peer, ownerIds.blue);
    root.commit();
    peer.commit();

    const preparation = current.runtime.preloadEntry(entryIds.red, current.head);
    const links = current.links();

    for (const stylesheet of links) current.completeLoad(stylesheet);
    const lease = await preparation;

    lease.activate(root);
    expect(links.map(current.mediaText)).toStrictEqual(["all", "not all"]);

    const child = new Owner(root.context, root, "blue child");

    current.runtime.bindStyles(child, ownerIds.blue);
    let reads = 0;

    onRead = () => {
      reads++;

      if (action === "disposal") child.disposeSync();
      else throw failure;
    };

    if (action === "throw") {
      expect(() => child.commit()).toThrow(failure);
      child.disposeSync();
    } else {
      child.commit();
      expect(child.state).toBe("destroyed");
    }

    expect(reads).toBe(1);
    expect(links.map(current.mediaText)).toStrictEqual(["all", "not all"]);
    lease.activate(peer);
    expect(links.map(current.mediaText)).toStrictEqual(["all", "print"]);
    await peer.dispose();
    expect(links.map(current.mediaText)).toStrictEqual(["all", "not all"]);
    await root.dispose();
    expect(links.map(current.mediaText)).toStrictEqual(["not all", "not all"]);
    lease.release();
    expect(current.links()).toHaveLength(0);
  },
);

test.each(["rollback", "peer handoff"] as const)(
  "a failed second media write supports %s",
  async (action) => {
    const styles = [styleIds.red, styleIds.blue];
    const current = fixture({
      ...compiledStylePlan(),
      owners: [
        { ownerId: ownerIds.red, styles },
        { ownerId: ownerIds.blue, styles: [styleIds.blue] },
      ],
      entries: [{ entryId: entryIds.red, closure: styles }],
      compositions: [],
    });
    const root = createRuntimeRoot(container(current.document)).owner;

    const peer = createRuntimeRoot(container(current.document)).owner;

    current.runtime.bindStyles(peer, ownerIds.blue);
    peer.commit();
    current.runtime.bindStyles(root, ownerIds.red);
    root.commit();

    const preparation = current.runtime.preloadEntry(entryIds.red, current.head);
    const links = current.links();

    for (const stylesheet of links) current.completeLoad(stylesheet);

    const lease = await preparation;
    const failure = new Error("second stylesheet write failed");
    const media = links[1]!.sheet!.media;
    const observed: string[] = [];
    let armed = true;
    let value = media.mediaText;

    Object.defineProperty(media, "mediaText", {
      configurable: true,
      get() {
        return value;
      },
      set(next: string) {
        value = next;
        observed.push(current.mediaText(links[0]!));

        if (armed && next === "all") {
          armed = false;

          if (action === "peer handoff") lease.activate(peer);

          throw failure;
        }
      },
    });

    expect(() => lease.activate(root)).toThrow(failure);
    expect(observed).toStrictEqual(["all", "all"]);

    if (action === "peer handoff") {
      expect(links.map(current.mediaText)).toStrictEqual(["not all", "all"]);
      lease.activate(peer);
      expect(links.map(current.mediaText)).toStrictEqual(["not all", "all"]);
    }

    await peer.dispose();
    expect(links.map(current.mediaText)).toStrictEqual(["not all", "not all"]);

    Object.defineProperty(media, "mediaText", { value, writable: true });
    lease.activate(root);
    expect(links.map(current.mediaText)).toStrictEqual(["all", "all"]);

    await root.dispose();
    expect(links.map(current.mediaText)).toStrictEqual(["not all", "not all"]);
    lease.release();
    expect(current.links()).toHaveLength(0);
  },
);

test("preparing the same CSS after failure and release installs fresh links", async () => {
  const current = fixture();
  const prepare = () => current.runtime.prepareInstalledHead(compositionIds.red, current.head);
  const failed = prepare();
  const first = current.link(styleIds.red, "r1");

  current.failLoad(first);

  await expect(failed).rejects.toMatchObject({ kind: "stylesheet-load" });

  expect(first.parentNode).toBeNull();

  const retry = prepare();
  const shared = prepare();
  const second = current.link(styleIds.red, "r1");

  expect(second).not.toBe(first);

  current.completeLoad(second);

  (await retry).release();

  expect(second.parentNode).toBe(current.head);

  (await shared).release();

  expect(second.parentNode).toBeNull();

  const next = prepare();
  const third = current.link(styleIds.red, "r1");

  expect(third).not.toBe(second);

  current.completeLoad(third);

  (await next).release();

  expect(current.links()).toStrictEqual([]);
});

test("preloading a stylesheet respects changes to authored link attributes", async () => {
  const current = fixture();
  const plan = compiledStylePlan();
  const link = { rel: "stylesheet", title: "first" };
  const revision = await current.runtime.prepareRevision(
    { ...plan, assets: plan.assets.map((asset) => ({ ...asset, link })) },
    current.head,
  );

  revision.publish();

  const first = current.runtime.preloadEntry(entryIds.red, current.head);
  const original = current.link(styleIds.red, "r1");

  current.completeLoad(original);

  const lease = await first;

  link.title = "second";

  const second = current.runtime.preloadEntry(entryIds.red, current.head);
  const links = current.links();

  expect(links.map((node) => node.title)).toStrictEqual(["first", "second"]);

  current.completeLoad(links[1]!);

  (await second).release();

  expect(current.links()).toStrictEqual([original]);

  lease.release();

  expect(current.links()).toStrictEqual([]);
});

test("each ordered CSS group enables only its own link for the same owner style", async () => {
  const current = fixture({
    ...compiledStylePlan(),
    entries: [
      { entryId: entryIds.red, closure: [styleIds.red, styleIds.blue] },
      { entryId: entryIds.blue, closure: [styleIds.blue, styleIds.red] },
    ],
    compositions: [],
  });
  const first = current.makeComponent("first", ownerIds.red, entryIds.red);
  const second = current.makeComponent("second", ownerIds.red, entryIds.blue);
  const left = mount(container(current.document), first.definition, {});
  const right = mount(container(current.document), second.definition, {});
  const links = current.links();

  for (const link of links) current.completeLoad(link);

  await Promise.all([left.settled(), right.settled()]);

  expect(links.map(current.mediaText)).toStrictEqual(["all", "not all", "not all", "all"]);

  left.dispose();

  expect(links.map(current.mediaText)).toStrictEqual(["not all", "not all", "not all", "all"]);

  right.dispose();

  expect(current.links()).toStrictEqual([]);
});

test("a revision moves every group sharing style IDs in its own head, including late leases", async () => {
  const current = fixture();
  const other = fixture();
  const { runtime } = current;
  const target = container(current.document);
  const component = current.makeComponent("red");
  const app = mount(target, component.definition, {});
  const original = current.link(styleIds.red, "r1");

  current.completeLoad(original);

  await app.settled();

  const first = await runtime.prepareInstalledHead(compositionIds.red, current.head);
  const preload = runtime.preloadEntry(entryIds.red, other.head);

  other.completeLoad(other.link(styleIds.red, "r1"));

  const foreign = await preload;
  const update = runtime.prepareRevision(compiledStylePlan("r2", "r1"), other.head);
  const foreignLink = other.link(styleIds.red, "r2");

  other.completeLoad(foreignLink);

  (await update).publish();

  const pending = runtime.preloadEntry(entryIds.red, current.head);
  const second = current.link(styleIds.red, "r2");

  current.completeLoad(second);

  const early = await pending;
  const revision = runtime.prepareRevision(compiledStylePlan("r3", "r1"), current.head);
  const next = current.link(styleIds.red, "r3");
  const late = await runtime.prepareInstalledHead(compositionIds.red, current.head);

  expect(current.links().length).toBe(3);

  expect(current.mediaText(original)).toBe("all");

  expect(current.mediaText(next)).toBe("not all");

  current.completeLoad(next);

  (await revision).publish();

  expect(current.links().length).toBe(1);

  expect(next.isConnected).toBe(true);

  expect(current.mediaText(next)).toBe("all");

  expect(target.querySelector("button")).toBe(component.nodes[0]!);

  expect(foreignLink.isConnected).toBe(true);

  app.dispose();

  first.release();

  early.release();

  expect(current.mediaText(next)).toBe("not all");

  expect(next.isConnected).toBe(true);

  late.release();

  expect(current.links()).toHaveLength(0);

  expect(foreignLink.isConnected).toBe(true);

  foreign.release();

  expect(other.links()).toHaveLength(0);
});

test("different plans with the same style IDs retain their own physical bytes", async () => {
  const current = fixture();
  const plan = compiledStylePlan();
  const other = createInternalStyleRuntime({
    ...plan,
    assets: plan.assets.map((asset) => ({ ...asset, href: `/other${asset.href}` })),
  });
  const first = current.runtime.preloadEntry(entryIds.red, current.head);
  const second = other.preloadEntry(entryIds.red, current.head);
  const links = current.links();

  expect(links.map((link) => link.getAttribute("href"))).toStrictEqual([
    "/css/red-r1.css",
    "/other/css/red-r1.css",
  ]);

  for (const link of links) current.completeLoad(link);

  const [one, two] = await Promise.all([first, second]);

  one.release();

  expect(current.links()).toStrictEqual([links[1]!]);

  two.release();

  expect(current.links()).toStrictEqual([]);
});

test("a development Owner retains a cached physical stylesheet until its lease is released", async () => {
  const current = fixture();
  const rootId = "css-cache-retention";
  const assetAttemptId = "11111111-1111-4111-8111-111111111111";
  const publication = { epoch: rootId, sequence: 1, buildIdentity: "sha256-" + "0".repeat(64) };
  let control: ReturnType<typeof createDevelopmentControlSession> | undefined;
  let app: ReturnType<typeof mount> | undefined;
  let original: Awaited<ReturnType<typeof current.runtime.preloadEntry>> | undefined;
  let hit: Awaited<ReturnType<typeof current.runtime.preloadEntry>> | undefined;

  try {
    const warm = current.runtime.preloadEntry(entryIds.red, current.head);
    const link = current.link(styleIds.red, "r1");

    current.completeLoad(link);
    original = await warm;
    current.window.happyDOM.setURL("https://runtime-lifecycle.test/");

    control = createDevelopmentControlSession(
      current.window as unknown as Parameters<typeof createDevelopmentControlSession>[0],
      rootId,
      new URL("/_hesperia/control", current.window.location.href),
    );
    const retention = createDevelopmentRetentionRoot(current.document, control, {
      root: rootId,
      initialAssetAttemptId: assetAttemptId,
      initialPublication: publication,
      nativeImportSites: [],
    });
    let owner!: Owner;
    let member!: DevelopmentMemberRetention;
    const App = defineComponent((actualOwner) => {
      owner = actualOwner;
      member = registerDevelopmentRootOwner(actualOwner, retention, {
        kind: "initial",
        installedPublication: publication,
        assetAttemptId,
      });
      return element(actualOwner, "div");
    });

    app = mount(container(current.document), App, {});
    expect(recordDevelopmentRootMounted(retention, publication, assetAttemptId)).toBeDefined();
    await app.settled();
    hit = await invokeDevelopmentOwnerComponentFactory<
      ReturnType<typeof current.runtime.preloadEntry>
    >(
      owner,
      undefined,
      () => current.runtime.preloadEntry(entryIds.red, current.head, { kind: "owner", owner }),
      undefined,
      [],
    );
    expect(current.window.document as unknown as Document).toBe(current.document);
    expect(current.link(styleIds.red, "r1")).toBe(link);
    expect(link.getAttribute("href")).toBe("/css/red-r1.css");
    expect(link.href).toBe("https://runtime-lifecycle.test/css/red-r1.css");
    expect(current.links()).toStrictEqual([link]);
    await app.dispose();
    expect(readDevelopmentMemberRetirementState(member, assetAttemptId).state).toBe("live");
    hit.release();
    expect(readDevelopmentMemberRetirementState(member, assetAttemptId).state).not.toBe("live");
    expect(link.parentNode).toBe(current.head);
    original.release();
    expect(link.parentNode).toBeNull();
  } finally {
    try {
      await app?.dispose();
    } finally {
      try {
        hit?.release();
      } finally {
        try {
          original?.release();
        } finally {
          if (control) {
            const ended = endDevelopmentControlSession(control, new Error("test cleanup"));

            await Promise.all(ended.operations);
          }
        }
      }
    }
  }
});

test("the Bun revision path refuses native commit without a captured browser setter", async () => {
  const current = fixture();
  let app: ReturnType<typeof mount> | undefined;
  let revision: Awaited<ReturnType<typeof current.runtime.prepareRevision>> | undefined;

  try {
    app = mount(container(current.document), current.makeComponent("red").definition, {});
    const original = current.link(styleIds.red, "r1");

    current.completeLoad(original);
    await app.settled();
    const pending = current.runtime.prepareRevision(compiledStylePlan("r2", "r1"), current.head);
    const next = current.link(styleIds.red, "r2");

    current.completeLoad(next);
    revision = await pending;
    const prepared = revision.prepareCommit();

    expect(prepared.ready).toBe(false);
    if (!prepared.ready) expect(prepared.fault).toMatchObject({ kind: "style-revision-native" });
    expect(current.mediaText(original)).toBe("all");
    expect(current.mediaText(next)).toBe("not all");
    revision.publish();
    expect(current.mediaText(next)).toBe("all");
  } finally {
    try {
      revision?.release();
    } finally {
      await app?.dispose();
    }
  }
});

test("a source-less Owner cache hit cannot prove development retirement", async () => {
  const current = fixture();
  const rootId = "css-cache-no-origin";
  const assetAttemptId = "11111111-1111-4111-8111-111111111111";
  const publication = { epoch: rootId, sequence: 1, buildIdentity: "sha256-" + "0".repeat(64) };
  let control: ReturnType<typeof createDevelopmentControlSession> | undefined;
  let app: ReturnType<typeof mount> | undefined;
  let original: Awaited<ReturnType<typeof current.runtime.preloadEntry>> | undefined;
  let hit: Awaited<ReturnType<typeof current.runtime.preloadEntry>> | undefined;

  try {
    const warm = current.runtime.preloadEntry(entryIds.red, current.head);
    const link = current.link(styleIds.red, "r1");

    current.completeLoad(link);
    original = await warm;
    current.window.happyDOM.setURL("https://runtime-lifecycle.test/");

    control = createDevelopmentControlSession(
      current.window as unknown as Parameters<typeof createDevelopmentControlSession>[0],
      rootId,
      new URL("/_hesperia/control", current.window.location.href),
    );
    const retention = createDevelopmentRetentionRoot(current.document, control, {
      root: rootId,
      initialAssetAttemptId: assetAttemptId,
      initialPublication: publication,
      nativeImportSites: [],
    });
    let owner!: Owner;
    let member!: DevelopmentMemberRetention;
    const App = defineComponent((actualOwner) => {
      owner = actualOwner;
      member = registerDevelopmentRootOwner(actualOwner, retention, {
        kind: "initial",
        installedPublication: publication,
        assetAttemptId,
      });
      return element(actualOwner, "div");
    });

    app = mount(container(current.document), App, {});
    expect(recordDevelopmentRootMounted(retention, publication, assetAttemptId)).toBeDefined();
    await app.settled();
    hit = await current.runtime.preloadEntry(entryIds.red, current.head, {
      kind: "owner",
      owner,
    });
    expect(current.window.document as unknown as Document).toBe(current.document);
    expect(current.link(styleIds.red, "r1")).toBe(link);
    expect(link.getAttribute("href")).toBe("/css/red-r1.css");
    expect(link.href).toBe("https://runtime-lifecycle.test/css/red-r1.css");
    expect(current.links()).toStrictEqual([link]);
    await app.dispose();
    hit.release();
    original.release();
    expect(readDevelopmentMemberRetirementState(member, assetAttemptId).state).toBe("live");
  } finally {
    try {
      await app?.dispose();
    } finally {
      try {
        hit?.release();
      } finally {
        try {
          original?.release();
        } finally {
          if (control) {
            const ended = endDevelopmentControlSession(control, new Error("test cleanup"));

            await Promise.all(ended.operations);
          }
        }
      }
    }
  }
});

test.each(["release", "suspend", "peer"] as const)(
  "a %s during authored media resolution invalidates the projected revision",
  async (action) => {
    const current = fixture();
    const target = container(current.document);
    const component = current.makeComponent("red");
    const app = mount(target, component.definition, {});
    const original = current.link(styleIds.red, "r1");

    current.completeLoad(original);
    await app.settled();

    const button = target.querySelector("button");
    const effects = [...component.effects];
    const owner = component.owners[0]!;
    const other = createInternalStyleRuntime(compiledStylePlan());
    const peer = createRuntimeRoot(container(current.document)).owner;

    other.bindStyles(peer, ownerIds.red);
    peer.commit();

    const peerLease =
      action === "peer" ? await other.preloadEntry(entryIds.red, current.head) : undefined;
    let onRead: (() => void) | undefined;
    const link = {
      rel: "stylesheet",
      get media() {
        const run = onRead;

        onRead = undefined;
        run?.();

        return "screen";
      },
    };
    const plan = compiledStylePlan("r2", "r1");
    const pending = current.runtime.prepareRevision(
      { ...plan, assets: [{ ...plan.assets[0]!, link }, plan.assets[1]!] },
      current.head,
    );
    const next = current.link(styleIds.red, "r2");

    current.completeLoad(next);

    const revision = await pending;
    const observations: string[][] = [];

    onRead = () => {
      observations.push([current.mediaText(original), current.mediaText(next)]);

      if (action === "release") revision.release();
      else if (action === "suspend") owner.suspend();
      else {
        peerLease!.activate(peer);
        observations.push([current.mediaText(original), current.mediaText(next)]);
      }
    };

    try {
      let failure: unknown;

      try {
        revision.publish();
      } catch (error) {
        failure = error;
      }

      expect(failure).toMatchObject({ kind: "style-revision-stale" });
      expect(observations).toStrictEqual(
        action === "peer"
          ? [
              ["all", "not all"],
              ["all", "not all"],
            ]
          : [["all", "not all"]],
      );
      expect(current.links()).toStrictEqual([original]);
      expect(current.mediaText(next)).toBe("not all");
      expect(next.parentNode).toBeNull();
      expect(target.querySelector("button")).toBe(button);

      if (action === "suspend") {
        expect(owner.state).toBe("suspended");
        expect(current.mediaText(original)).toBe("not all");
        owner.resume();
        await app.settled();
      } else expect(component.effects).toStrictEqual(effects);

      expect(current.mediaText(original)).toBe("all");
      revision.release();

      const retainedEffects = [...component.effects];
      const later = current.runtime.prepareRevision(compiledStylePlan("r3", "r1"), current.head);
      const laterLink = current.link(styleIds.red, "r3");

      current.completeLoad(laterLink);

      const valid = await later;

      try {
        valid.publish();
        expect(current.mediaText(laterLink)).toBe("all");
        expect(target.querySelector("button")).toBe(button);
        expect(component.effects).toStrictEqual(retainedEffects);

        if (peerLease) {
          expect(current.mediaText(original)).toBe("all");
          await peer.dispose();
          expect(current.mediaText(original)).toBe("not all");
          expect(current.mediaText(laterLink)).toBe("all");
        } else expect(current.links()).toStrictEqual([laterLink]);
      } finally {
        valid.release();
      }
    } finally {
      try {
        revision.release();
      } finally {
        try {
          await peer.dispose();
        } finally {
          try {
            peerLease?.release();
          } finally {
            await app.dispose();
          }
        }
      }
    }

    expect(current.links()).toHaveLength(0);
  },
);
