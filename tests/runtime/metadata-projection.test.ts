import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { createClient, type State } from "../../packages/hesperia/src/client.ts";
import {
  componentItem,
  defineComponent,
  element,
  mount,
  region,
} from "../../packages/hesperia/src/runtime/dom.ts";
import {
  bindMetadataProjection,
  createMetadataSource,
  readMetadataSourceCall,
  type ResolvedMetadata,
  type ResolvedMetadataElement,
} from "../../packages/hesperia/src/runtime/metadata.ts";
import type { Owner } from "../../packages/hesperia/src/runtime/owner.ts";

const windows: Window[] = [];

afterEach(async () => {
  for (const window of windows.splice(0)) await window.happyDOM.close();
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
