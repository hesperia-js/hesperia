import { expect, test } from "@playwright/test";

interface StructureFixture {
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly panelCleanups: number;
  settled(): Promise<void>;
  probeListCreator(wrappedFirst: boolean): Promise<{
    readonly capable: boolean;
    readonly markerIsComment: boolean;
    readonly markerPreserved: boolean;
    readonly innerPreserved: boolean;
    readonly order: readonly number[];
    readonly preserved: boolean;
    readonly beforeDisposal: number;
    readonly afterLift: readonly string[];
    readonly reads: number;
    readonly wrapperCalls: number;
    readonly receiver: boolean;
    readonly supported: boolean;
    readonly customized: boolean;
    readonly masked: boolean;
    readonly callbacks: readonly string[];
    readonly cleanups: number;
    readonly empty: boolean;
  }>;

  readonly controls: {
    reorder(): void;

    updateRow(id: string, label: string): void;

    togglePanel(): void;

    replaceRaw(): void;

    dispose(): void;
  };

  dispose(): void;
}

test("compiled structures preserve keyed DOM, scope updates, cleanup, and raw regions", async ({
  page,
}) => {
  await page.goto("/structure");

  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");

  expect(await page.locator("#raw-integrated").evaluate((node) => node.namespaceURI)).toBe(
    "http://www.w3.org/1999/xhtml",
  );

  const readFixture = () =>
    page.evaluate(() => {
      const fixture = (globalThis as unknown as { structureFixture: StructureFixture })
        .structureFixture;

      return {
        errors: [...fixture.errors],
        warnings: [...fixture.warnings],
        panelCleanups: fixture.panelCleanups,
      };
    });

  await expect(page.locator("#keyed-rows button")).toHaveText(["A:0", "B:0", "C:0"]);

  await expect(page.locator("#native-rows span")).toHaveText(["A", "B", "C"]);

  const initialSpans = await page.locator("#native-rows span").elementHandles();
  const initialButtons = await page.locator("#keyed-rows button").elementHandles();

  await page.evaluate(() => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>("#keyed-rows button")];

    buttons[0]!.click();
  });

  await page.evaluate(() => {
    const fixture = (globalThis as unknown as { structureFixture: StructureFixture })
      .structureFixture;

    fixture.controls.reorder();
  });

  const moved = await page.evaluate(
    ({ firstButtons }) => {
      const buttons = [...document.querySelectorAll<HTMLButtonElement>("#keyed-rows button")];

      return {
        order: buttons.map((button) => button.dataset.row ?? button.closest("li")?.dataset.row),
        preserved:
          buttons[1] === firstButtons[0] &&
          buttons[2] === firstButtons[1] &&
          buttons[0] === firstButtons[2],
        text: buttons.map((button) => button.textContent),
      };
    },
    { firstButtons: initialButtons },
  );

  expect(moved.order).toEqual(["c", "a", "b"]);

  expect(moved.preserved).toBe(true);

  expect(moved.text).toEqual(["C:0", "A:1", "B:0"]);

  await expect(page.locator("#native-rows span")).toHaveText(["C", "A", "B"]);

  expect(
    await page.evaluate(
      ({ previous }) => {
        const spans = [...document.querySelectorAll("#native-rows span")];

        return spans[0] === previous[2] && spans[1] === previous[0] && spans[2] === previous[1];
      },
      { previous: initialSpans },
    ),
  ).toBe(true);

  const beforeScoped = await page.locator("#keyed-rows button").elementHandles();

  await page.evaluate(() => {
    const fixture = (globalThis as unknown as { structureFixture: StructureFixture })
      .structureFixture;

    fixture.controls.updateRow("b", "Bee");
  });

  const scopedIdentity = await page.evaluate(
    ({ previous }) =>
      [...document.querySelectorAll<HTMLButtonElement>("#keyed-rows button")].every(
        (button, index) => button === previous[index],
      ),
    { previous: beforeScoped },
  );

  expect(scopedIdentity).toBe(true);

  await expect(page.locator("#keyed-rows button")).toHaveText(["C:0", "A:1", "Bee:0"]);

  await expect(page.locator("#native-rows span")).toHaveText(["C", "A", "Bee"]);

  expect(
    await initialSpans[1]!.evaluate(
      (element) => element === document.querySelector('[data-native-row="b"] span'),
    ),
  ).toBe(true);

  expect((await readFixture()).panelCleanups).toBe(0);

  await page.evaluate(() => {
    const fixture = (globalThis as unknown as { structureFixture: StructureFixture })
      .structureFixture;

    fixture.controls.togglePanel();
  });

  await expect(page.locator("#panel")).toHaveCount(0);

  await expect(page.locator("#panel-removed")).toHaveText("removed");

  expect((await readFixture()).panelCleanups).toBe(1);

  await expect(page.locator("#native-rows span")).toHaveCount(0);

  await expect(page.locator("#native-rows em")).toHaveText(["C", "A", "Bee"]);

  expect(await initialSpans[1]!.evaluate((element) => element.isConnected)).toBe(false);

  const oldHost = await page.locator("#raw-host").elementHandle();
  const oldContent = await page.locator("[data-raw-fragment]").elementHandles();

  expect(oldHost).toBeTruthy();

  expect(oldContent).toHaveLength(2);

  await page.evaluate(() => {
    const fixture = (globalThis as unknown as { structureFixture: StructureFixture })
      .structureFixture;

    fixture.controls.replaceRaw();
  });

  const rawAfter = await page.evaluate(
    ({ oldHost, oldContent }) => ({
      hostChanged: oldHost !== document.querySelector("#raw-host"),
      oldDetached: !oldHost.isConnected && oldContent.every((node) => !node.isConnected),
      hostText: document.querySelector("#raw-host")?.textContent,
      fragment: [...document.querySelectorAll("[data-raw-fragment]")].map(
        (node) => node.textContent,
      ),
    }),
    { oldHost, oldContent },
  );

  expect(rawAfter).toEqual({
    hostChanged: true,
    oldDetached: true,
    hostText: "host two",
    fragment: ["fragment three", "fragment four"],
  });

  await expect(page.locator("[data-independent-raw]")).toHaveText(["host two", "host two"]);

  await page.evaluate(() => {
    const fixture = (globalThis as unknown as { structureFixture: StructureFixture })
      .structureFixture;

    fixture.controls.replaceRaw();
  });

  await page.evaluate(() => {
    const fixture = (globalThis as unknown as { structureFixture: StructureFixture })
      .structureFixture;

    fixture.dispose();
  });

  await expect(page.locator("#structure")).toHaveCount(0);

  const final = await readFixture();

  expect(final.errors).toEqual([]);

  expect(final.warnings.filter((message) => message.includes("unsafe HTML"))).toHaveLength(5);

  expect(final.warnings.filter((message) => !message.includes("unsafe HTML"))).toStrictEqual([]);
});

for (const control of [
  "plain",
  "direct",
  "changed sibling",
  "closed shadow",
  "customized",
  "reset prototype",
  "external emphasis",
  "marker gap",
  "inside marker",
  "foreign",
  "selection",
  "focused",
  "animation",
  "unlisted",
] as const) {
  test(`keyed row placement shows its live Range boundaries: ${control}`, async ({ page }) => {
    await page.goto("/structure");
    await expect(page.locator("html")).toHaveAttribute("data-ready", "true");

    const result = await page.evaluate(async (mode) => {
      const fixture = (globalThis as unknown as { structureFixture: StructureFixture })
        .structureFixture;

      if (mode === "direct") {
        fixture.controls.togglePanel();
        await fixture.settled();
      }

      const list = document.querySelector<HTMLUListElement>(
        mode === "direct" ? "#native-rows" : "#plain-rows",
      )!;
      const rows = Array.from(list.children);
      const lifted = rows[2]!;
      const original = new Set<Node>(list.childNodes);

      // The compiled row also has a nested region and item. Track the outer
      // marker separately: moving the inner item still detaches the li.
      const starts = rows.map((row) => {
        const item = row.previousSibling!;

        return mode === "direct" ? item : item.previousSibling!.previousSibling!;
      });
      const start = starts[2]!;
      const markerLength = start.textContent!.length;
      const childCount = lifted.childNodes.length;
      const labels = [...lifted.children];
      const calls: string[] = [];
      let customized = false;
      let reset = false;

      document.getSelection()?.removeAllRanges();

      if (mode === "closed shadow") {
        customElements.define(
          "row-badge",
          class extends HTMLElement {
            connectedCallback() {
              calls.push("connect");
            }

            disconnectedCallback() {
              calls.push("disconnect");
            }
          },
        );

        const host = document.createElement("span");

        host.attachShadow({ mode: "closed" }).append(document.createElement("row-badge"));
        lifted.append(host);
      } else if (mode === "customized" || mode === "reset prototype") {
        class RowEmphasis extends HTMLElement {
          connectedCallback() {
            calls.push("connect");
          }

          disconnectedCallback() {
            calls.push("disconnect");
          }
        }

        let child: HTMLElement;

        try {
          customElements.define("row-emphasis", RowEmphasis, { extends: "em" });
          child = document.createElement("em", { is: "row-emphasis" });
          customized = child instanceof RowEmphasis;
        } catch (error) {
          if (!(error instanceof DOMException && error.name === "NotSupportedError")) throw error;

          child = document.createElement("em");
        }

        child.setAttribute("is", "row-emphasis");
        lifted.append(child);

        if (customized) {
          child.removeAttribute("is");

          if (mode === "reset prototype") {
            Object.setPrototypeOf(child, HTMLElement.prototype);
            reset =
              !child.hasAttribute("is") &&
              child.matches(":defined") &&
              Object.getPrototypeOf(child) === HTMLElement.prototype;
          }
        }
      } else if (mode === "external emphasis") {
        lifted.append(document.createElement("em"));
      } else if (mode === "marker gap") {
        list.insertBefore(document.createComment("unowned"), list.lastChild);
      } else if (mode === "inside marker") {
        list.insertBefore(document.createComment("unowned"), lifted);
      } else if (mode === "foreign") {
        const frame = document.createElement("iframe");

        document.body.append(frame);
        lifted.append(frame.contentDocument!.createElement("em"));
      } else if (mode === "selection") {
        document.getSelection()!.selectAllChildren(lifted);
      } else if (mode === "focused") {
        lifted.setAttribute("tabindex", "0");
        (lifted as HTMLElement).focus();
      } else if (mode === "animation") {
        labels[0]!.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 50000 }).pause();
      } else if (mode === "unlisted") {
        rows[0]!.append(document.createElement("span"));
      }

      // These live ranges are independent of the user's selection. Staging
      // collapses both ends to the removal site, even after reinsertion.
      const marker = document.createRange();
      const inner = document.createRange();
      const around = document.createRange();

      marker.selectNodeContents(start);
      inner.selectNodeContents(lifted);
      around.selectNode(lifted);

      const endpoints = (range: Range) => {
        const point = (node: Node, offset: number) => {
          if (node === list) return ["list", offset];
          if (node === start) return ["marker", offset];
          if (node === lifted) return ["li", offset];

          return ["unknown", offset];
        };

        return [
          point(range.startContainer, range.startOffset),
          point(range.endContainer, range.endOffset),
        ];
      };

      const events: MutationRecord[] = [];
      const observer = new MutationObserver((records) => {
        events.push(...records);
      });

      const changes = () => {
        events.push(...observer.takeRecords());

        const batch = events.splice(0).filter((record) => record.target === list);
        const touched = (key: "addedNodes" | "removedNodes") => {
          const nodes = batch.flatMap((record) => [...record[key]]);
          const ids = (references: readonly Node[]) =>
            nodes.map((node) => references.indexOf(node)).filter((index) => index >= 0);

          return {
            outer: ids(starts),
            rows: ids(rows),
            nodes: nodes.filter((node) => original.has(node)).length,
          };
        };

        return { added: touched("addedNodes"), removed: touched("removedNodes") };
      };

      // Observe from the application root. Sibling controls publish in the same turn.
      observer.observe(document.querySelector("#structure")!, {
        childList: true,
        subtree: true,
      });
      fixture.controls.reorder();
      await fixture.settled();

      const first = changes();
      const afterLift = [...calls];
      const ranges = {
        marker: endpoints(marker),
        inner: endpoints(inner),
        around: endpoints(around),
      };

      if (mode === "changed sibling") rows[0]!.append(document.createElement("span"));

      fixture.controls.updateRow("b", "Bee");
      await fixture.settled();

      const second = changes();

      observer.disconnect();

      return {
        first,
        second,
        updated: rows[1]!.firstElementChild!.textContent,
        ranges,
        markerLength,
        childCount,
        markers: starts.every((node) => node.nodeType === Node.COMMENT_NODE),
        afterLift,
        calls,
        customized,
        reset,
        order: [...list.children].map((row) => rows.indexOf(row)),
        preserved: labels.every((label, index) => lifted.children[index] === label),
        capable: typeof list.moveBefore === "function" && typeof list.getAnimations === "function",
        errors: [...fixture.errors],
      };
    }, control);

    if (control === "reset prototype") {
      test.skip(!result.customized, "The browser does not support customized built-ins.");
      expect(result.reset).toBe(true);
    }

    const eligible = control === "plain" || control === "direct" || control === "changed sibling";
    const keep = eligible && result.capable;
    const records = (outer: number[]) => {
      const rows = control === "direct" ? outer : [...outer, 2, 0, 1];
      const nodes = control === "direct" ? outer.length * 3 : outer.length * 7 + 9;
      const placements = { outer, rows, nodes };

      return { added: placements, removed: placements };
    };

    expect(result.markers).toBe(true);
    expect(result.order).toStrictEqual([2, 0, 1]);
    expect(result.preserved).toBe(true);
    expect(result.updated).toBe(control === "direct" ? "Bee" : "0-Bee");
    expect(result.errors).toStrictEqual([]);
    expect(result.first).toStrictEqual(records(keep ? [1, 0] : [1, 0, 2]));

    // With the outer entry retained, removing the inner item start puts the row
    // at offset three. Both row ranges collapse there and reinsertion leaves
    // them there. Staging the whole outer entry collapses all three at offset one.
    const collapsed = (offset: number) => [
      ["list", offset],
      ["list", offset],
    ];

    expect(result.ranges.marker).toStrictEqual(
      keep
        ? [
            ["marker", 0],
            ["marker", result.markerLength],
          ]
        : collapsed(1),
    );
    expect(result.ranges.inner).toStrictEqual(
      keep && control === "direct"
        ? [
            ["li", 0],
            ["li", result.childCount],
          ]
        : collapsed(keep ? 3 : 1),
    );
    expect(result.ranges.around).toStrictEqual(
      keep && control === "direct"
        ? [
            ["list", 2],
            ["list", 3],
          ]
        : collapsed(keep ? 3 : 1),
    );

    if (eligible)
      expect(result.second).toStrictEqual(
        records(keep && control !== "changed sibling" ? [] : [1, 0, 2]),
      );

    if (control === "closed shadow" || result.customized) {
      expect(result.second).toStrictEqual(records([1, 0, 2]));

      // Each update moves both the outer compiled entry and the inner row.
      const cycle = ["disconnect", "connect"];

      expect(result.afterLift).toStrictEqual(["connect", ...cycle, ...cycle]);
      expect(result.calls).toStrictEqual([...result.afterLift, ...cycle, ...cycle]);
    }
  });
}

for (const wrappedFirst of [false, true]) {
  const method = wrappedFirst ? "wrapper first" : "native first";

  test(`keyed row creation calls one createElement getter result: ${method}`, async ({ page }) => {
    await page.goto("/structure");
    await expect(page.locator("html")).toHaveAttribute("data-ready", "true");

    const actual = await page.evaluate((first) => {
      const fixture = (globalThis as unknown as { structureFixture: StructureFixture })
        .structureFixture;

      return fixture.probeListCreator(first);
    }, wrappedFirst);

    const keep = actual.capable && !wrappedFirst;

    expect(actual.reads).toBe(1);
    expect(actual.wrapperCalls).toBe(wrappedFirst ? 1 : 0);
    expect(actual.receiver).toBe(wrappedFirst);
    expect(actual.customized).toBe(actual.supported && wrappedFirst);
    expect(actual.masked).toBe(actual.customized);
    expect(actual.markerIsComment).toBe(true);
    expect(actual.markerPreserved).toBe(keep);
    expect(actual.innerPreserved).toBe(keep);
    expect(actual.order).toStrictEqual([2, 0, 1]);
    expect(actual.preserved).toBe(true);
    expect(actual.beforeDisposal).toBe(0);
    expect(actual.cleanups).toBe(3);
    expect(actual.empty).toBe(true);
    expect(actual.afterLift).toStrictEqual(
      actual.customized ? ["connect", "disconnect", "connect"] : [],
    );
    expect(actual.callbacks).toStrictEqual(
      actual.customized ? ["connect", "disconnect", "connect", "disconnect"] : [],
    );
  });
}
