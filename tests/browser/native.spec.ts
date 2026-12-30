import { expect, test, type Page } from "@playwright/test";

interface TextContentSnapshot {
  text: string | null;
  count: number;
  type: number | null;
  attribute: string | null;
}

interface AuthoredTitleSnapshot {
  replacedShell: boolean;
  installedHead: boolean;
  installedBody: boolean;
  authoredTitle: boolean;
  authoredText: boolean;
  titleCount: number;
  childCount: number;
  text: string;
  contents: string;
  browserTitle: string;
}

declare global {
  interface Window {
    nativeFixture: {
      events(): string[];

      optionEvents(): string[];

      probeTextContent(): Promise<{ runtime: TextContentSnapshot; direct: TextContentSnapshot }[]>;

      probeAuthoredTitle(conflict: boolean): Promise<{
        installed: AuthoredTitleSnapshot;
        reports: AuthoredTitleSnapshot[];
        settled: AuthoredTitleSnapshot;
        faults: (string | undefined)[];
      }>;

      firstFault():
        | {
            readonly message: string;
            readonly messageTruncated: boolean;
            readonly frames: readonly string[];
          }
        | undefined;

      dispose(): Promise<void>;
    };
    nativeTemplateOracle: HTMLTemplateElement;
    nativeTemplatePhase: string;
    nativeTemplateProbeEvents: {
      phase: string;
      type: "constructed" | "connected";
      node: HTMLElement;
      ownerDocument: Document;
      isConnected: boolean;
    }[];
    eventOptionRemovals: string[];
    eventOptionsCacheFixture: {
      calls(): string[];

      errors(): string[];

      goTwo(): Promise<string>;

      goBack(): Promise<void>;

      dispatchParked(): void;

      sameRestoredNode(): boolean;
    };
  }
}

test("an initial sibling title conflict leaves the authored browser title in place", async ({
  page,
}) => {
  await checkAuthoredTitle(page, true);
});

test("replacing the document shell preserves a literal title without metadata", async ({
  page,
}) => {
  await checkAuthoredTitle(page, false);
});

async function checkAuthoredTitle(page: Page, conflict: boolean) {
  const errors: string[] = [];

  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/native");
  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");
  await expect(page).toHaveTitle("Native binding fixture");

  const result = await page.evaluate(
    (value) => window.nativeFixture.probeAuthoredTitle(value),
    conflict,
  );
  const baseline = "literal title baseline";
  const authored = {
    replacedShell: true,
    installedHead: true,
    installedBody: true,
    authoredTitle: true,
    authoredText: true,
    titleCount: 1,
    childCount: 1,
    text: baseline,
    contents: baseline,
    browserTitle: baseline,
  };

  expect(result).toStrictEqual({
    installed: authored,
    reports: conflict ? [authored] : [],
    settled: authored,
    faults: conflict ? ["metadata-conflict"] : [],
  });
  expect(await page.evaluate(() => window.nativeFixture.firstFault())).toBeUndefined();
  expect(errors).toStrictEqual([]);
}

test("compiled browser constructors read native form state and release an abortable listener", async ({
  page,
}) => {
  const errors: string[] = [];

  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/native");

  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");

  const form = await page.locator("#constructor-form").elementHandle();
  const field = await page.locator("#constructor-name").elementHandle();

  if (!form || !field) throw new Error("The native form was not mounted");

  await expect(page.getByLabel("Name", { exact: true })).toHaveAttribute("id", "constructor-name");

  await page.locator("#constructor-name").fill("Grace Hopper");

  await page.locator("#constructor-submit").click();

  await expect(page.locator("#constructor-result")).toHaveText("/profile?name=Grace+Hopper");

  expect(await page.evaluate(() => window.nativeFixture.events())).toStrictEqual(["profile-ready"]);

  expect(await field.evaluate((node) => node === document.getElementById("constructor-name"))).toBe(
    true,
  );

  await page.locator("#constructor-name").fill("Ada");

  await page.locator("#constructor-submit").click();

  await expect(page.locator("#constructor-result")).toHaveText("/profile?name=Ada");

  expect(await page.evaluate(() => window.nativeFixture.events())).toStrictEqual([
    "profile-ready",
    "profile-ready",
  ]);

  await page.evaluate(() => window.nativeFixture.dispose());

  await expect(page.locator("#app")).toBeEmpty();

  await form.evaluate((node) => node.dispatchEvent(new CustomEvent("profile-ready")));

  expect(await page.evaluate(() => window.nativeFixture.events())).toStrictEqual([
    "profile-ready",
    "profile-ready",
  ]);

  expect(await page.locator("html").getAttribute("data-fault")).toBeNull();

  expect(errors).toStrictEqual([]);
});

test("compiled typed native bindings, namespaces, scalar attributes and events agree", async ({
  page,
}) => {
  const errors: string[] = [];

  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/native");

  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");

  await expect(page.locator("#binding-result")).toHaveText(
    "http://www.w3.org/2000/svg|3|http://www.w3.org/1999/xhtml|http://www.w3.org/1998/Math/MathML",
  );

  await expect(page.locator("#native")).toHaveCSS("color", "rgb(255, 0, 0)");

  await expect(page.locator("#native")).toHaveAttribute("aria-busy", "false");

  expect(await page.locator("#svg-link").evaluate((element) => element.namespaceURI)).toBe(
    "http://www.w3.org/2000/svg",
  );

  expect(await page.locator("#math-html").evaluate((element) => element.namespaceURI)).toBe(
    "http://www.w3.org/1999/xhtml",
  );

  const nativeText = page.locator("#native-text-content");

  await expect(nativeText).toHaveText("Prefix: child");

  expect(await nativeText.getAttribute("textcontent")).toBeNull();

  await page.locator("#native-text-content-replace").click();

  await expect(nativeText).toHaveText("Replaced");
  await expect(page.locator("#native-text-content-child")).toHaveCount(0);

  await page.locator("#native-text-content-clear").click();

  await expect(nativeText).toBeEmpty();

  const snapshots = await page.evaluate(() => window.nativeFixture.probeTextContent());

  expect(snapshots.map((pair) => pair.direct)).toStrictEqual([
    { text: "false", count: 1, type: 3, attribute: null },
    { text: "0", count: 1, type: 3, attribute: null },
    { text: "", count: 0, type: null, attribute: null },
  ]);

  for (const pair of snapshots) expect(pair.runtime).toStrictEqual(pair.direct);

  const standards = await page.locator("#standards-content").elementHandle();
  const row = await page.locator("#standards-row-a").elementHandle();
  const rowGroup = await page.locator("#standards-implied-body > tbody").elementHandle();

  if (!standards || !row || !rowGroup) throw new Error("Native standards nodes were not mounted");

  await expect(page.locator("#standards-content")).toHaveAttribute("aria-expanded", "false");

  await expect(page.locator("#standards-content")).toHaveText("first content");

  expect(await page.locator("#standards-content").getAttribute("textcontent")).toBeNull();

  await expect(page.locator("#standards-label")).toHaveAttribute("for", "standards-field-a");

  await expect(page.locator("#standards-output")).toHaveAttribute("for", "standards-field-a");

  expect(
    await page
      .locator("#standards-output")
      .evaluate((node) => (node instanceof HTMLOutputElement ? node.htmlFor.value : undefined)),
  ).toBe("standards-field-a");

  expect(
    await page
      .locator("#standards-label")
      .evaluate((node) => (node instanceof HTMLLabelElement ? node.control?.id : undefined)),
  ).toBe("standards-field-a");

  expect(await page.locator("#standards-svg-title").evaluate((node) => node.namespaceURI)).toBe(
    "http://www.w3.org/2000/svg",
  );

  await expect(page.locator("#standards-svg")).toHaveAttribute("class", "native-symbol");

  await expect(page.locator("#standards-svg-title")).toHaveText("First SVG title");

  expect(await page.locator("#standards-data").textContent()).toBe('{"message":"<ready>"}');

  const textarea = page.locator("#standards-textarea");

  expect(
    await textarea.evaluate((node: HTMLTextAreaElement) => ({
      value: node.value,
      defaultValue: node.defaultValue,
      childKinds: Array.from(node.childNodes, (child) => child.nodeType),
    })),
  ).toEqual({ value: "\nfirst & <second>", defaultValue: "\nfirst & <second>", childKinds: [3] });

  const originalTextarea = await textarea.elementHandle();

  expect(
    await page
      .locator("#standards-implied-body")
      .evaluate((node) =>
        node instanceof HTMLTableElement ? [node.tBodies.length, node.tBodies[0]?.rows.length] : [],
      ),
  ).toStrictEqual([1, 2]);

  await expect(page.locator("#standards-explicit-body > tbody > tr")).toHaveCount(1);

  const compareTableWithNativeOracle = async (
    edges: boolean,
    rows: readonly { readonly id: string; readonly label: string }[],
  ) => {
    const expectedRowIds = [
      ...(edges ? ["standards-table-row-edge-a"] : []),
      ...rows.map((row) => "standards-table-row-" + row.id),
      ...(edges ? ["standards-table-row-edge-b"] : []),
      "standards-table-explicit-row",
    ];

    await page.waitForFunction((expected: string[]) => {
      const fault = window.nativeFixture.firstFault();

      if (fault) throw new Error("Mixed table render failed " + JSON.stringify(fault));

      const table = document.querySelector<HTMLTableElement>("#standards-table-layout");

      return (
        table !== null &&
        [...table.querySelectorAll("tr")].map((row) => row.id).join("|") === expected.join("|")
      );
    }, expectedRowIds);

    const result = await page.evaluate(
      ({ edges, rows }) => {
        const actual = document.querySelector<HTMLTableElement>("#standards-table-layout");

        if (!actual) throw new Error("The generated mixed table is missing");
        const oracle = document.createElement("table");
        const rowMarkup = (id: string, label: string) =>
          '<tr id="standards-table-row-' + id + '"><td>' + label + "</td></tr>";
        const dynamicRows = rows.map((row) => rowMarkup(row.id, row.label)).join("");
        const leadingEdge = edges ? rowMarkup("edge-a", "Edge A") : "";
        const trailingEdge = edges ? rowMarkup("edge-b", "Edge B") : "";

        oracle.innerHTML =
          '<caption id="standards-table-caption">Mixed rows</caption>' +
          leadingEdge +
          dynamicRows +
          trailingEdge +
          '<script id="standards-table-json" type="application/json">{"rows":true}</script>' +
          '<style id="standards-table-style">#standards-table-layout{color:red}</style>' +
          '<template id="standards-table-template"><template id="standards-table-nested-template"><tr id="standards-table-template-row"><td>template row</td></tr></template></template>' +
          '<tbody id="standards-table-explicit"><tr id="standards-table-explicit-row"><td>Explicit row</td></tr></tbody>';
        const shape = (table: HTMLTableElement) =>
          Array.from(table.children).map((element) => ({
            tag: element.localName,
            id: element.id,
            children: [...element.children].map((child) => ({
              tag: child.localName,
              id: child.id,
            })),
            rows:
              element.localName === "tbody"
                ? Array.from((element as HTMLTableSectionElement).rows).map((row) => row.id)
                : [],
          }));
        const actualTemplate = actual.querySelector<HTMLTemplateElement>(
          "#standards-table-template",
        );
        const oracleTemplate = oracle.querySelector<HTMLTemplateElement>(
          "#standards-table-template",
        );
        const actualNested = actualTemplate?.content.querySelector<HTMLTemplateElement>(
          "#standards-table-nested-template",
        );
        const oracleNested = oracleTemplate?.content.querySelector<HTMLTemplateElement>(
          "#standards-table-nested-template",
        );

        if (!actualNested || !oracleNested) throw new Error("Missing nested table template");

        const rowShape = (template: HTMLTemplateElement) => {
          const row = template.content.querySelector<HTMLTableRowElement>(
            "#standards-table-template-row",
          );

          if (!row || row.parentNode !== template.content)
            throw new Error("Expected a row directly inside the nested template content");

          return {
            tag: row.localName,
            cells: Array.from(row.cells, (cell) => [cell.localName, cell.textContent]),
            owned: row.ownerDocument === template.content.ownerDocument,
            inert: !row.isConnected && row.ownerDocument !== document,
          };
        };

        return {
          actual: shape(actual),
          oracle: shape(oracle),
          templateRow: rowShape(actualNested),
          oracleRow: rowShape(oracleNested),
          nestedTemplateDocumentMatchesOracle:
            actualNested.content.ownerDocument === oracleNested.content.ownerDocument,
          jsonTextMatchesOracle:
            actual.querySelector("#standards-table-json")?.textContent ===
            oracle.querySelector("#standards-table-json")?.textContent,
        };
      },
      { edges, rows },
    );

    expect(result.actual).toStrictEqual(result.oracle);
    expect(result.templateRow).toStrictEqual(result.oracleRow);
    expect(result.templateRow).toStrictEqual({
      tag: "tr",
      cells: [["td", "template row"]],
      owned: true,
      inert: true,
    });
    expect(result.nestedTemplateDocumentMatchesOracle).toBe(true);
    expect(result.jsonTextMatchesOracle).toBe(true);
  };

  await compareTableWithNativeOracle(true, [
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ]);
  const generatedRowA = await page.locator("#standards-table-row-a").elementHandle();
  const generatedRowB = await page.locator("#standards-table-row-b").elementHandle();
  const generatedEdgeA = await page.locator("#standards-table-row-edge-a").elementHandle();
  const generatedEdgeB = await page.locator("#standards-table-row-edge-b").elementHandle();

  if (!generatedRowA || !generatedRowB || !generatedEdgeA || !generatedEdgeB)
    throw new Error("The mixed table components were not rendered");

  await page.locator("#standards-table-reorder").click();
  await compareTableWithNativeOracle(true, [
    { id: "b", label: "Bee" },
    { id: "a", label: "Aye" },
  ]);
  expect(await page.locator("body").getAttribute("data-native-table-cleanups")).toBeNull();

  for (const [handle, id] of [
    [generatedRowA, "standards-table-row-a"],
    [generatedRowB, "standards-table-row-b"],
    [generatedEdgeA, "standards-table-row-edge-a"],
    [generatedEdgeB, "standards-table-row-edge-b"],
  ] as const)
    expect(
      await handle.evaluate(
        (node, expectedId: string) => node === document.getElementById(expectedId),
        id,
      ),
    ).toBe(true);

  await page.locator("#standards-table-empty").click();
  await compareTableWithNativeOracle(false, []);
  await expect(page.locator("#standards-table-layout > tbody")).toHaveCount(1);
  await page.waitForFunction(
    () =>
      (document.body.getAttribute("data-native-table-cleanups") ?? "").split("|").filter(Boolean)
        .length >= 4,
  );
  expect(
    (await page.locator("body").getAttribute("data-native-table-cleanups"))
      ?.split("|")
      .filter(Boolean)
      .sort(),
  ).toStrictEqual(["a", "b", "edge-a", "edge-b"]);

  await page.locator("#standards-table-restore").click();
  await compareTableWithNativeOracle(true, [
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ]);
  expect(
    await generatedRowA.evaluate(
      (node) => node !== document.getElementById("standards-table-row-a"),
    ),
  ).toBe(true);
  expect(
    (await page.locator("body").getAttribute("data-native-table-cleanups"))
      ?.split("|")
      .filter(Boolean)
      .sort(),
  ).toStrictEqual(["a", "b", "edge-a", "edge-b"]);

  await page.locator("#standards-table-empty").click();
  await compareTableWithNativeOracle(false, []);
  await page.waitForFunction(
    () =>
      (document.body.getAttribute("data-native-table-cleanups") ?? "").split("|").filter(Boolean)
        .length >= 8,
  );
  expect(
    (await page.locator("body").getAttribute("data-native-table-cleanups"))
      ?.split("|")
      .filter(Boolean)
      .sort(),
  ).toStrictEqual(["a", "a", "b", "b", "edge-a", "edge-a", "edge-b", "edge-b"]);

  await textarea.fill("native edit");
  await textarea.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(2, 7));

  await page.locator("#standards-update").click();

  await expect(page.locator("#standards-content")).toHaveAttribute("aria-expanded", "true");

  await expect(page.locator("#standards-content")).toHaveText("second content");

  await expect(page.locator("#standards-label")).toHaveAttribute("for", "standards-field-b");

  await expect(page.locator("#standards-output")).toHaveAttribute("for", "standards-field-b");

  expect(
    await page
      .locator("#standards-output")
      .evaluate((node) => (node instanceof HTMLOutputElement ? node.htmlFor.value : undefined)),
  ).toBe("standards-field-b");

  expect(
    await page
      .locator("#standards-label")
      .evaluate((node) => (node instanceof HTMLLabelElement ? node.control?.id : undefined)),
  ).toBe("standards-field-b");

  await expect(page.locator("#standards-svg-title")).toHaveText("Second SVG title");

  expect(await page.locator("#standards-data").textContent()).toBe('{"message":"<updated>"}');

  expect(
    await textarea.evaluate(
      (node: HTMLTextAreaElement, original) => ({
        same: node === original,
        value: node.value,
        defaultValue: node.defaultValue,
        selection: [node.selectionStart, node.selectionEnd],
      }),
      originalTextarea,
    ),
  ).toEqual({
    same: true,
    value: "native edit",
    defaultValue: "second & <third>",
    selection: [2, 7],
  });

  await page.locator("#standards-textarea-reset").click();
  await expect(textarea).toHaveValue("second & <third>");

  expect(
    await standards.evaluate((node) => node === document.getElementById("standards-content")),
  ).toBe(true);

  expect(await row.evaluate((node) => node === document.getElementById("standards-row-a"))).toBe(
    true,
  );

  expect(
    await rowGroup.evaluate(
      (node) => node === document.querySelector("#standards-implied-body > tbody"),
    ),
  ).toBe(true);

  await page.locator("#standards-remove-aria").click();

  expect(await page.locator("#standards-content").getAttribute("aria-expanded")).toBeNull();

  await page.locator("#native-click").dispatchEvent("click", { clientX: 23 });

  await expect(page.locator("#event-result")).toHaveText("BUTTON:23");

  await page.locator("#native-input").dispatchEvent("keydown", { key: "Enter" });

  await expect(page.locator("#event-result")).toHaveText("Enter");

  expect(await page.locator("html").getAttribute("data-fault")).toBeNull();

  expect(errors).toStrictEqual([]);
});

test("compiled template content follows the browser document and retains its Owner", async ({
  page,
}) => {
  const errors: string[] = [];

  page.on("pageerror", (error) => errors.push(error.message));

  await page.addInitScript(() => {
    window.nativeTemplateProbeEvents = [];

    window.nativeTemplatePhase = "oracle";

    customElements.define(
      "x-hesperia-template-probe",
      class extends HTMLElement {
        constructor() {
          super();

          window.nativeTemplateProbeEvents.push({
            phase: window.nativeTemplatePhase,
            type: "constructed",
            node: this,
            ownerDocument: this.ownerDocument,
            isConnected: this.isConnected,
          });
        }

        connectedCallback() {
          window.nativeTemplateProbeEvents.push({
            phase: window.nativeTemplatePhase,
            type: "connected",
            node: this,
            ownerDocument: this.ownerDocument,
            isConnected: this.isConnected,
          });
        }
      },
    );

    const oracle = document.createElement("template");

    oracle.innerHTML =
      '<x-hesperia-template-probe id="oracle-template-probe">probe</x-hesperia-template-probe>' +
      '<script id="oracle-template-json" type="application/json">{"kind":"template"}</script>' +
      '<template id="oracle-nested-template">' +
      '<x-hesperia-template-probe id="oracle-template-nested-probe">' +
      "nested probe</x-hesperia-template-probe>" +
      '<span id="oracle-template-nested-reactive">initial</span>' +
      "</template>";

    window.nativeTemplateOracle = oracle;

    window.nativeTemplatePhase = "generated";
  });

  await page.goto("/native?template-dispose-gate=1");

  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");

  const requiredBindingState = "native-template-required|native-template-nested-required";
  const optionalBindingState =
    "native-template-move|native-template-inner-optional|native-template-nested-optional";

  await expect(page.locator("#native-template-required-bindings")).toHaveText(requiredBindingState);

  await expect(page.locator("#native-template-optional-bindings")).toHaveText(optionalBindingState);

  const construction = await page.evaluate(() => {
    const actual = document.querySelector<HTMLTemplateElement>("#native-template");

    const actualNested =
      actual?.content.querySelector<HTMLTemplateElement>("#native-nested-template");

    const actualProbe = actual?.content.querySelector("#native-template-probe");

    const actualNestedProbe = actualNested?.content.querySelector("#native-template-nested-probe");

    const actualDelayed = actual?.content.querySelector("#native-template-delayed");

    const actualJson = actual?.content.querySelector<HTMLScriptElement>("#native-template-json");

    const oracle = window.nativeTemplateOracle;

    const oracleNested =
      oracle.content.querySelector<HTMLTemplateElement>("#oracle-nested-template");

    const oracleProbe = oracle.content.querySelector("#oracle-template-probe");

    const oracleNestedProbe = oracleNested?.content.querySelector("#oracle-template-nested-probe");

    const oracleJson = oracle.content.querySelector<HTMLScriptElement>("#oracle-template-json");

    if (
      !actual ||
      !actualNested ||
      !actualProbe ||
      !actualNestedProbe ||
      !actualDelayed ||
      !actualJson ||
      !oracleNested ||
      !oracleProbe ||
      !oracleNestedProbe ||
      !oracleJson
    )
      throw new Error("The native template content was not created");

    const oracleDelayed = oracle.content.ownerDocument.createElement("span");

    oracleDelayed.id = "oracle-template-delayed";

    oracle.content.appendChild(oracleDelayed);

    const probeConstructor = customElements.get("x-hesperia-template-probe");

    if (!probeConstructor) throw new Error("The native custom element oracle is missing");

    const probeFacts = (
      phase: string,
      template: HTMLTemplateElement,
      nested: HTMLTemplateElement,
      probes: readonly Element[],
    ) =>
      probes.map((node, index) => {
        const expectedDocument =
          index === 0 ? template.content.ownerDocument : nested.content.ownerDocument;
        const creation = window.nativeTemplateProbeEvents.find(
          (event) => event.phase === phase && event.type === "constructed" && event.node === node,
        );

        return {
          ownerDocumentMatchesTemplateContent: node.ownerDocument === expectedDocument,
          constructorObserved: creation !== undefined,
          constructorDocumentMatchesTemplateContent: creation
            ? creation.ownerDocument === expectedDocument
            : null,
          connectedDuringConstruction: creation?.isConnected ?? null,
          upgraded: node instanceof probeConstructor,
        };
      });

    return {
      actualContentUsesOracleDocument:
        actual.content.ownerDocument === oracle.content.ownerDocument,
      actualNestedContentUsesOracleDocument:
        actualNested.content.ownerDocument === oracleNested.content.ownerDocument,
      actualProbes: probeFacts("generated", actual, actualNested, [actualProbe, actualNestedProbe]),
      oracleProbes: probeFacts("oracle", oracle, oracleNested, [oracleProbe, oracleNestedProbe]),
      delayedUsesOracleContentDocument:
        actualDelayed.ownerDocument === oracleDelayed.ownerDocument &&
        actualDelayed.ownerDocument === actual.content.ownerDocument,
      actualJson: [actualJson.type, actualJson.textContent],
      oracleJson: [oracleJson.type, oracleJson.textContent],
    };
  });

  expect(construction.actualContentUsesOracleDocument).toBe(true);

  expect(construction.actualNestedContentUsesOracleDocument).toBe(true);

  expect(construction.actualProbes).toStrictEqual(construction.oracleProbes);

  expect(construction.delayedUsesOracleContentDocument).toBe(true);

  expect(construction.actualJson).toStrictEqual(construction.oracleJson);

  expect(construction.actualJson).toStrictEqual(["application/json", '{"kind":"template"}']);

  const reactive = await page.evaluateHandle(() => {
    const node = document
      .querySelector<HTMLTemplateElement>("#native-template")
      ?.content.querySelector("#native-template-reactive");

    if (!node) throw new Error("The reactive template child was not created");

    return node;
  });

  const nestedReactive = await page.evaluateHandle(() => {
    const node = document
      .querySelector<HTMLTemplateElement>("#native-template")
      ?.content.querySelector<HTMLTemplateElement>("#native-nested-template")
      ?.content.querySelector("#native-template-nested-reactive");

    if (!node) throw new Error("The nested reactive template child was not created");

    return node;
  });

  await page.locator("#native-template-update").click();

  expect(await reactive.evaluate((node) => node.textContent)).toBe("updated");

  expect(await nestedReactive.evaluate((node) => node.textContent)).toBe("updated");

  expect(
    await reactive.evaluate(
      (node) =>
        node ===
        document
          .querySelector<HTMLTemplateElement>("#native-template")
          ?.content.querySelector("#native-template-reactive"),
    ),
  ).toBe(true);

  const cloneResult = await page.evaluate(() => {
    const template = document.querySelector<HTMLTemplateElement>("#native-template");

    const original = template?.content.querySelector<HTMLButtonElement>("#native-template-event");

    const count = document.querySelector("#native-template-events");

    if (!template || !original || !count)
      throw new Error("The template event fixture was not created");

    window.nativeTemplatePhase = "clone";

    const clone = template.content.cloneNode(true) as DocumentFragment;

    const imported = document.importNode(template.content, true);

    const clonedButton = clone.querySelector<HTMLButtonElement>("#native-template-event");

    const importedButton = imported.querySelector<HTMLButtonElement>("#native-template-event");

    if (!clonedButton || !importedButton)
      throw new Error("The native template copies were not created");

    original.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    clonedButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    importedButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    return {
      count: count.textContent,
      cloneIsDistinct: clonedButton !== original,
      importIsDistinct: importedButton !== original,
    };
  });

  expect(cloneResult).toStrictEqual({
    count: "1",
    cloneIsDistinct: true,
    importIsDistinct: true,
  });

  const templateHandle = await page.locator("#native-template").elementHandle();

  const targetHandle = await page.locator("#native-template-target").elementHandle();

  const eventNode = await page.evaluateHandle(() => {
    const node = document
      .querySelector<HTMLTemplateElement>("#native-template")
      ?.content.querySelector("#native-template-event");

    if (!node) throw new Error("The original template event node is missing");

    return node;
  });

  if (!templateHandle || !targetHandle)
    throw new Error("The native template adoption targets are missing");

  const adoption = await page.evaluate(() => {
    const actual = document.querySelector<HTMLTemplateElement>("#native-template");

    const actualTarget = document.querySelector("#native-template-target");

    const movable = actual?.content.querySelector("#native-template-move");

    const oracle = window.nativeTemplateOracle;

    const oracleTarget = document.createElement("div");

    oracleTarget.id = "oracle-template-target";

    document.body.appendChild(oracleTarget);

    if (!actual || !actualTarget || !movable)
      throw new Error("The template adoption targets are missing");

    const actualOuterContent = actual.content;
    const actualNested =
      actualOuterContent.querySelector<HTMLTemplateElement>("#native-nested-template");
    const actualInnerContent = actualNested?.content;
    const oracleOuterContent = oracle.content;
    const oracleNested =
      oracleOuterContent.querySelector<HTMLTemplateElement>("#oracle-nested-template");
    const oracleInnerContent = oracleNested?.content;
    const allocationButton = document.querySelector<HTMLButtonElement>(
      "#native-template-create-node",
    );

    if (
      !actualNested ||
      !actualInnerContent ||
      !oracleNested ||
      !oracleInnerContent ||
      !allocationButton
    )
      throw new Error("The nested template allocation controls are missing");

    const observeSpanAllocations = (run: () => void) => {
      const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, "createElement");

      if (!descriptor || typeof descriptor.value !== "function")
        throw new Error("The native createElement method cannot be observed");

      const original = descriptor.value as (...args: unknown[]) => Element;
      const calls: { receiver: Document; node: Element; ownerDocument: Document | null }[] = [];
      const observed = function (this: Document, ...args: unknown[]): Element {
        const node = Reflect.apply(original, this, args) as Element;

        if (String(args[0]).toLowerCase() === "span")
          calls.push({ receiver: this, node, ownerDocument: node.ownerDocument });

        return node;
      };

      Object.defineProperty(Document.prototype, "createElement", {
        ...descriptor,
        value: observed,
      });

      try {
        run();
      } finally {
        Object.defineProperty(Document.prototype, "createElement", descriptor);
      }

      return calls;
    };

    const actualInnerDocumentBeforeAdoption = actualInnerContent.ownerDocument;
    const oracleInnerDocumentBeforeAdoption = oracleInnerContent.ownerDocument;
    const oracleBefore = oracleInnerDocumentBeforeAdoption.createElement("span");

    oracleBefore.id = "native-template-before-adoption";

    oracleInnerContent.appendChild(oracleBefore);

    const beforeCalls = observeSpanAllocations(() => allocationButton.click());
    const actualBefore = actualInnerContent.querySelector<HTMLSpanElement>(
      "#native-template-before-adoption",
    );
    const beforeCall = beforeCalls.find((call) => call.node === actualBefore);

    if (!actualBefore) throw new Error("The pre-adoption template node was not created");

    window.nativeTemplatePhase = "oracle-adoption";

    document.adoptNode(oracleNested);
    oracleTarget.appendChild(oracleNested);
    oracleTarget.appendChild(oracleOuterContent);

    window.nativeTemplatePhase = "generated-adoption";

    document.adoptNode(actualNested);
    actualTarget.appendChild(actualNested);
    actualTarget.appendChild(movable);
    actualTarget.appendChild(actualOuterContent);

    const afterCalls = observeSpanAllocations(() => allocationButton.click());
    const actualAfter = actualInnerContent.querySelector<HTMLSpanElement>(
      "#native-template-after-adoption",
    );
    const afterCall = afterCalls.find((call) => call.node === actualAfter);
    const oracleAfter = oracleInnerContent.ownerDocument.createElement("span");

    oracleAfter.id = "native-template-after-adoption";

    oracleInnerContent.appendChild(oracleAfter);

    if (!actualAfter) throw new Error("The post-adoption template node was not created");

    const lifecycleFacts = (phase: string) =>
      window.nativeTemplateProbeEvents
        .filter((event) => event.phase === phase)
        .map((event) => ({
          type: event.type,
          ownerDocumentIsLive: event.ownerDocument === document,
          connectedDuringCallback: event.isConnected,
          stillConnected: event.node.isConnected,
        }));

    const actualJson = actualTarget.querySelector<HTMLScriptElement>("#native-template-json");

    const oracleJson = oracleTarget.querySelector<HTMLScriptElement>("#oracle-template-json");

    const actualDelayed = actualTarget.querySelector("#native-template-delayed");

    const oracleDelayed = oracleTarget.querySelector("#oracle-template-delayed");

    const actualNestedInTarget =
      actualTarget.querySelector<HTMLTemplateElement>("#native-nested-template");

    const oracleNestedInTarget =
      oracleTarget.querySelector<HTMLTemplateElement>("#oracle-nested-template");

    if (
      !actualJson ||
      !oracleJson ||
      !actualDelayed ||
      !oracleDelayed ||
      !actualNestedInTarget ||
      !oracleNestedInTarget
    )
      throw new Error("The adopted template content is incomplete");

    return {
      actualLifecycle: lifecycleFacts("generated-adoption"),
      oracleLifecycle: lifecycleFacts("oracle-adoption"),
      actualAdoptedDocument: actualDelayed.ownerDocument === document,
      oracleAdoptedDocument: oracleDelayed.ownerDocument === document,
      actualNestedDocumentMatchesOracle:
        actualNested.content.ownerDocument === oracleNested.content.ownerDocument,
      allocation: {
        templateIdentityRetained:
          actualTarget.querySelector("#native-nested-template") === actualNested,
        contentIdentityRetained: actualNested.content === actualInnerContent,
        outerContentIdentityRetained: actual.content === actualOuterContent,
        before: {
          receiverMatchesContentDocument:
            beforeCall?.receiver === actualInnerDocumentBeforeAdoption,
          creationDocumentMatchesOracle:
            beforeCall?.ownerDocument === oracleInnerDocumentBeforeAdoption,
          returnedNodeIdentityMatched: beforeCall?.node === actualBefore,
          nodeRemainsInOriginalContent:
            actualInnerContent.querySelector("#native-template-before-adoption") === actualBefore,
          finalDocumentMatchesOracle: actualBefore.ownerDocument === oracleBefore.ownerDocument,
        },
        after: {
          receiverMatchesContentDocument: afterCall?.receiver === actualInnerContent.ownerDocument,
          creationDocumentMatchesContent:
            afterCall?.ownerDocument === actualInnerContent.ownerDocument,
          creationDocumentMatchesOracle:
            afterCall?.ownerDocument === oracleInnerContent.ownerDocument,
          returnedNodeIdentityMatched: afterCall?.node === actualAfter,
          nodeRemainsInOriginalContent:
            actualInnerContent.querySelector("#native-template-after-adoption") === actualAfter,
          finalDocumentMatchesOracle: actualAfter.ownerDocument === oracleAfter.ownerDocument,
        },
      },
      actualJson: [actualJson.type, actualJson.textContent],
      oracleJson: [oracleJson.type, oracleJson.textContent],
    };
  });

  expect(adoption.actualLifecycle).toStrictEqual(adoption.oracleLifecycle);

  expect(adoption.actualAdoptedDocument).toBe(true);

  expect(adoption.oracleAdoptedDocument).toBe(true);

  expect(adoption.actualNestedDocumentMatchesOracle).toBe(true);

  expect(adoption.allocation).toStrictEqual({
    templateIdentityRetained: true,
    contentIdentityRetained: true,
    outerContentIdentityRetained: true,
    before: {
      receiverMatchesContentDocument: true,
      creationDocumentMatchesOracle: true,
      returnedNodeIdentityMatched: true,
      nodeRemainsInOriginalContent: true,
      finalDocumentMatchesOracle: true,
    },
    after: {
      receiverMatchesContentDocument: true,
      creationDocumentMatchesContent: true,
      creationDocumentMatchesOracle: true,
      returnedNodeIdentityMatched: true,
      nodeRemainsInOriginalContent: true,
      finalDocumentMatchesOracle: true,
    },
  });

  expect(adoption.actualJson).toStrictEqual(adoption.oracleJson);

  await expect(page.locator("#native-template-required-bindings")).toHaveText(requiredBindingState);

  await expect(page.locator("#native-template-optional-bindings")).toHaveText(optionalBindingState);

  expect(await page.locator("html").getAttribute("data-fault")).toBeNull();

  expect(
    await reactive.evaluate(
      (node) =>
        node ===
        document
          .querySelector("#native-template-target")
          ?.querySelector("#native-template-reactive"),
    ),
  ).toBe(true);

  await eventNode.evaluate((node) =>
    node.dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );

  expect(await page.locator("#native-template-events").textContent()).toBe("2");

  await page.locator("#native-template-update").click();

  expect(await reactive.evaluate((node) => node.textContent)).toBe("adopted update");

  expect(await nestedReactive.evaluate((node) => node.textContent)).toBe("adopted update");

  expect(
    await nestedReactive.evaluate(
      (node) =>
        node ===
        document
          .querySelector("#native-template-target")
          ?.querySelector<HTMLTemplateElement>("#native-nested-template")
          ?.content.querySelector("#native-template-nested-reactive"),
    ),
  ).toBe(true);

  const disposal = page.evaluate(() => window.nativeFixture.dispose());

  let disposalSettled = false;

  void disposal.then(
    () => {
      disposalSettled = true;
    },
    () => {
      disposalSettled = true;
    },
  );

  await expect(page.locator("#app")).toBeEmpty();

  expect(disposalSettled).toBe(false);

  await page.evaluate(() => window.dispatchEvent(new Event("hesperia-template-dispose-release")));

  await disposal;

  expect(
    await templateHandle.evaluate(
      (node) => (node as HTMLTemplateElement).content.childNodes.length,
    ),
  ).toBe(0);

  expect(await targetHandle.evaluate((node) => node.childNodes.length)).toBe(0);

  expect(await eventNode.evaluate((node) => node.parentNode)).toBeNull();

  await page.evaluate(() => document.querySelector("#oracle-template-target")?.remove());

  expect(await page.locator("html").getAttribute("data-fault")).toBeNull();

  expect(errors).toStrictEqual([]);
});

test("compiled async template bindings observe nested host removal after first commit", async ({
  page,
}) => {
  const errors: string[] = [];

  page.on("pageerror", (error) => errors.push(error.message));

  let joined = false;

  try {
    await page.goto("/native?template-first-commit=1", { waitUntil: "commit" });

    await page.waitForFunction(() => {
      const outer = document.querySelector<HTMLTemplateElement>("#native-template");

      return Boolean(outer?.content.querySelector("#native-template-pending"));
    });

    await page.evaluate(() => {
      window.dispatchEvent(new Event("hesperia-template-first-commit-release"));
    });

    await page.waitForFunction(() => {
      const outer = document.querySelector<HTMLTemplateElement>("#native-template");

      const status = outer?.content.querySelector("#native-template-first-commit-ready");

      return (
        status?.textContent === "native-template-first-commit-bound" &&
        document.documentElement.dataset.ready === "true"
      );
    });

    await page.evaluate(() => {
      const outer = document.querySelector<HTMLTemplateElement>("#native-template");

      const nested = outer?.content.querySelector<HTMLTemplateElement>(
        "#native-template-first-commit-nested",
      );

      if (!outer || !nested || nested.parentNode !== outer.content)
        throw new Error("The nested template host is missing from the outer content");

      nested.remove();
    });

    await page.waitForFunction(() => {
      const outer = document.querySelector<HTMLTemplateElement>("#native-template");

      const status = outer?.content.querySelector("#native-template-first-commit-ready");

      return (
        status?.textContent === "absent" &&
        document.documentElement.dataset.fault ===
          "A bound element was removed from its rendered tree"
      );
    });

    await page.evaluate(() => window.nativeFixture.dispose());

    joined = true;

    await expect(page.locator("#app")).toBeEmpty();

    expect(errors).toStrictEqual([]);
  } finally {
    if (!joined && !page.isClosed()) {
      await page.evaluate(async () => {
        window.dispatchEvent(new Event("hesperia-template-first-commit-release"));

        await window.nativeFixture?.dispose();
      });
    }
  }
});

test("compiled template bindings follow content and template membership", async ({ page }) => {
  const errors: string[] = [];

  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/native");

  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");

  const requiredBindingState = "native-template-required|native-template-nested-required";
  const initialOptionalBindingState =
    "native-template-move|native-template-inner-optional|native-template-nested-optional";

  await expect(page.locator("#native-template-required-bindings")).toHaveText(requiredBindingState);

  await expect(page.locator("#native-template-optional-bindings")).toHaveText(
    initialOptionalBindingState,
  );

  await page.evaluate(() => {
    const template = document.querySelector<HTMLTemplateElement>("#native-template");

    const target = document.querySelector("#native-template-target");

    const movable = template?.content.querySelector("#native-template-move");

    if (!target || !movable) throw new Error("The bound template move nodes are missing");

    target.appendChild(movable);
  });

  await expect(page.locator("#native-template-optional-bindings")).toHaveText(
    initialOptionalBindingState,
  );

  expect(await page.locator("html").getAttribute("data-fault")).toBeNull();

  await page.evaluate(() => {
    const movable = document
      .querySelector("#native-template-target")
      ?.querySelector("#native-template-move");

    if (!movable) throw new Error("The moved optional binding target is missing");

    document.body.appendChild(movable);
  });

  await expect(page.locator("#native-template-optional-bindings")).toHaveText(
    "absent|native-template-inner-optional|native-template-nested-optional",
  );

  await expect(page.locator("html")).toHaveAttribute(
    "data-fault",
    "A bound element was removed from its rendered tree",
  );

  await expect(page.locator("body #native-template-move")).toHaveCount(1);

  await page.evaluate(() => {
    const template = document.querySelector<HTMLTemplateElement>("#native-template");

    const removed = template?.content.querySelector("#native-template-inner-optional");

    if (!removed) throw new Error("The optional content binding target is missing");

    removed.remove();
  });

  await expect(page.locator("#native-template-optional-bindings")).toHaveText(
    "absent|absent|native-template-nested-optional",
  );

  await expect(page.locator("html")).toHaveAttribute(
    "data-fault",
    "A bound element was removed from its rendered tree",
  );

  await page.evaluate(() => {
    const template = document.querySelector<HTMLTemplateElement>("#native-template");

    if (!template) throw new Error("The containing template is missing");

    template.remove();
  });

  await expect(page.locator("#native-template-optional-bindings")).toHaveText(
    "absent|absent|absent",
  );

  await expect(page.locator("html")).toHaveAttribute(
    "data-fault",
    "A bound element was removed from its rendered tree",
  );

  await page.evaluate(() => window.nativeFixture.dispose());

  await expect(page.locator("#app")).toBeEmpty();

  await expect(page.locator("body #native-template-move")).toHaveCount(0);

  await expect(page.locator("body #native-template-inner-optional")).toHaveCount(0);

  expect(errors).toStrictEqual([]);
});

test("compiled event pairs retain native once, capture, passive, fault, and release behavior", async ({
  page,
}) => {
  const errors: string[] = [];

  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/native");

  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");

  await page.locator("#native-option-once-a").click();

  await page.locator("#native-option-once-a").click();

  await page.locator("#native-option-once-b").click();

  await page.locator("#native-option-once-b").click();

  // Adapted from WPT at 01591897eff8424a3ead6e79f5ee5d1c39fb1437:
  // dom/events/AddEventListenerOptions-once.any.js and
  // dom/events/AddEventListenerOptions-passive.any.js. Hesperia accepts boolean
  // options; the WPT getter and numeric-coercion cases are not adapted here.
  const nativeControl = await page.evaluate(() => {
    const onceTarget = document.createElement("button");
    let onceCalls = 0;

    onceTarget.addEventListener(
      "click",
      () => {
        onceCalls += 1;

        if (onceCalls === 1) onceTarget.dispatchEvent(new Event("click"));
      },
      { once: true },
    );
    onceTarget.dispatchEvent(new Event("click"));

    const results = [true, false].map((passive) => {
      const target = document.createElement("button");
      const event = new Event("click", { cancelable: true });

      target.addEventListener("click", (current) => (current.returnValue = false), { passive });
      const dispatched = target.dispatchEvent(event);

      return {
        dispatched,
        returnValue: event.returnValue,
        defaultPrevented: event.defaultPrevented,
      };
    });

    return { onceCalls, results };
  });

  expect(nativeControl).toStrictEqual({
    onceCalls: 1,
    results: [
      { dispatched: true, returnValue: true, defaultPrevented: false },
      { dispatched: false, returnValue: false, defaultPrevented: true },
    ],
  });

  await page.locator("#native-option-once-recursive").dispatchEvent("click");

  const passiveReturnDispatch = await page
    .locator("#native-option-passive-return")
    .evaluate((node) => node.dispatchEvent(new Event("click", { cancelable: true })));
  const ordinaryReturnDispatch = await page
    .locator("#native-option-ordinary-return")
    .evaluate((node) => node.dispatchEvent(new Event("click", { cancelable: true })));

  expect(passiveReturnDispatch).toBe(true);
  expect(ordinaryReturnDispatch).toBe(false);

  await page.locator("#native-option-capture-target").click();

  const passiveDispatch = await page
    .locator("#native-option-passive")
    .evaluate((node) => node.dispatchEvent(new Event("click", { cancelable: true })));
  const ordinaryDispatch = await page
    .locator("#native-option-ordinary")
    .evaluate((node) => node.dispatchEvent(new Event("click", { cancelable: true })));

  expect(passiveDispatch).toBe(true);

  expect(ordinaryDispatch).toBe(false);

  await page.locator("#native-option-fault").click();

  await expect(page.locator("html")).toHaveAttribute("data-fault", "native event pair failed");

  const expectedEvents = [
    "once:native-option-once-a:true",
    "once:native-option-once-b:true",
    "once-recursive:1",
    "passive-return:true:false",
    "ordinary-return:false:true",
    "capture",
    "target",
    "passive:false",
    "ordinary:true",
    "fault",
  ];

  expect(await page.evaluate(() => window.nativeFixture.optionEvents())).toStrictEqual(
    expectedEvents,
  );

  const capture = await page.locator("#native-option-capture").elementHandle();
  const ordinary = await page.locator("#native-option-ordinary").elementHandle();

  if (!capture || !ordinary) throw new Error("The native option listeners are missing");

  const removals: string[] = [];

  await capture.evaluate((node) => {
    window.eventOptionRemovals = [];
    const remove = node.removeEventListener.bind(node);

    node.removeEventListener = ((
      type: string,
      listener: EventListener | null,
      options?: boolean | EventListenerOptions,
    ) => {
      window.eventOptionRemovals.push(
        `${type}:${typeof options === "boolean" ? options : (options?.capture ?? false)}`,
      );

      Reflect.apply(remove, node, [type, listener, options]);
    }) as typeof node.removeEventListener;
  });

  await ordinary.evaluate((node) => {
    const remove = node.removeEventListener.bind(node);

    node.removeEventListener = ((
      type: string,
      listener: EventListener | null,
      options?: boolean | EventListenerOptions,
    ) => {
      window.eventOptionRemovals.push(
        `${type}:${typeof options === "boolean" ? options : (options?.capture ?? false)}`,
      );

      Reflect.apply(remove, node, [type, listener, options]);
    }) as typeof node.removeEventListener;
  });

  await page.evaluate(() => window.nativeFixture.dispose());

  await expect(page.locator("#app")).toBeEmpty();

  removals.push(...(await page.evaluate(() => window.eventOptionRemovals)));

  expect(removals).toContain("click:true");

  expect(removals).toContain("click:false");

  for (const handle of [capture, ordinary]) {
    const dispatched = await handle.evaluate((node) =>
      node.dispatchEvent(new Event("click", { cancelable: true })),
    );

    expect(dispatched).toBe(true);
  }

  expect(await page.evaluate(() => window.nativeFixture.optionEvents())).toStrictEqual(
    expectedEvents,
  );

  expect(errors).toStrictEqual([]);
});

test("compiled once state survives a cached route suspension and restoration", async ({ page }) => {
  const errors: string[] = [];

  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/event-options-cache");

  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");

  await page.locator("#event-cache-once-a").click();

  await page.locator("#event-cache-regular").click();

  expect(await page.evaluate(() => window.eventOptionsCacheFixture.calls())).toStrictEqual([
    "once:event-cache-once-a:true",
    "regular",
  ]);

  expect(await page.evaluate(() => window.eventOptionsCacheFixture.goTwo())).toBe("committed");

  await expect(page.locator("#event-cache-two")).toBeVisible();

  await expect(page.locator("#event-cache-one")).toHaveCount(0);

  await page.evaluate(() => window.eventOptionsCacheFixture.dispatchParked());

  expect(await page.evaluate(() => window.eventOptionsCacheFixture.calls())).toStrictEqual([
    "once:event-cache-once-a:true",
    "regular",
  ]);

  await page.evaluate(() => window.eventOptionsCacheFixture.goBack());

  await expect(page.locator("#event-cache-one")).toBeVisible();

  expect(await page.evaluate(() => window.eventOptionsCacheFixture.sameRestoredNode())).toBe(true);

  await page.locator("#event-cache-regular").click();

  await page.locator("#event-cache-once-a").click();

  await page.locator("#event-cache-once-b").click();

  expect(await page.evaluate(() => window.eventOptionsCacheFixture.calls())).toStrictEqual([
    "once:event-cache-once-a:true",
    "regular",
    "regular",
    "once:event-cache-once-b:true",
  ]);

  expect(await page.evaluate(() => window.eventOptionsCacheFixture.errors())).toStrictEqual([]);

  expect(errors).toStrictEqual([]);
});

test("an optional native binding preserves synchronous moves and publishes permanent removal", async ({
  page,
}) => {
  const errors: string[] = [];

  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/native");

  await expect(page.locator("html")).toHaveAttribute("data-ready", "true");

  await expect(page.locator("#optional-result")).toHaveText("present");

  const target = await page.locator("#optional-native").elementHandle();

  if (!target) throw new Error("Optional binding target was not rendered");

  await target.evaluate((element) => {
    element.remove();

    document.querySelector("#native")!.appendChild(element);
  });

  expect(
    await target.evaluate((element) => element === document.querySelector("#optional-native")),
  ).toBe(true);

  await expect(page.locator("#optional-result")).toHaveText("present");

  expect(await page.locator("html").getAttribute("data-fault")).toBeNull();

  await target.evaluate((element) => element.remove());

  await expect(page.locator("#optional-result")).toHaveText("absent");

  await expect(page.locator("html")).toHaveAttribute(
    "data-fault",
    "A bound element was removed from its rendered tree",
  );

  expect(errors).toStrictEqual([]);
});
