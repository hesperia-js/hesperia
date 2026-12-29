import { browserLaunchOptions } from "../../../support/browser-launch.mjs";
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";

const [playwrightModuleUrl, applicationUrl, scenario, resumeEntryURL, browserName] =
  process.argv.slice(2);

if (!playwrightModuleUrl || !applicationUrl)
  throw new Error("The browser driver requires its module and app URLs");

if (
  scenario === "native-standards" &&
  (!resumeEntryURL || !["chromium", "firefox", "webkit"].includes(browserName ?? ""))
)
  throw new Error("The native standards scenario requires its selected entry URL and engine");

if (["feed-template-native-handoff", "native-table-cancel"].includes(scenario) && !resumeEntryURL)
  throw new Error("The emitted-entry scenario requires its generated entry URL");

const commands = createInterface({ input: process.stdin });
const commandIterator = commands[Symbol.asyncIterator]();

/** @typedef {{key: string, start: Comment, end: Comment, parent: Node}} LayoutBoundaryCandidate */

/** @typedef {{kind?: unknown, sequence?: unknown, responseIdentity?: string, boundary?: {key?: unknown} | null, outcome?: unknown, graphDelta?: {objectStart: number, objects: ({type?: unknown, properties?: unknown} | null)[]}}} ProgressiveFrameObservation */
/** @typedef {{frame: ProgressiveFrameObservation, responseIdentity: string, sequence: number}} ProgressiveCarrierRecord */
/** @typedef {{responseIdentity: string, key: string, html: string}} ProgressiveRegionRecord */
/** @typedef {{responseIdentity: string, sequence: number, empty: boolean}} ProgressiveCommitRecord */
/** @typedef {"shared-a-definition" | "sibling-a-terminal"} ProgressiveSharedWaitKind */
/** @typedef {{kind: "fulfilled"} | {kind: "rejected", message: string}} ProgressiveEntryJoinOutcome */
/** @typedef {{responseIdentity: string, sequence: number, boundaryKey: string, regionKey: string, commitResponseIdentity: string, commitSequence: number, sharedDefinitionId: number | null, regionHasServerValue: true}} ProgressiveSharedTerminalResult */
/** @typedef {{responseIdentity: string, sequence: number, boundaryKey: string, regionKey: string, commitResponseIdentity: string, commitSequence: number, outcome: "fulfilled", regionHasExpectedValue: true}} ProgressiveBoundaryTerminalResult */
/** @typedef {{kind: ProgressiveSharedWaitKind, resolve: (result: ProgressiveSharedTerminalResult) => void, reject: (reason: unknown) => void} | {kind: "boundary-terminal", expectedValue: string, resolve: (result: ProgressiveBoundaryTerminalResult) => void, reject: (reason: unknown) => void}} ProgressiveCarrierWaiter */

/** @param {string} kind @param {Record<string, unknown>} [detail] */
function emit(kind, detail = {}) {
  process.stdout.write(JSON.stringify({ kind, ...detail }) + "\n");
}

/** @param {string} expected */
async function waitForCommand(expected) {
  const next = await commandIterator.next();

  if (next.done || next.value === undefined)
    throw new Error("The parent ended the browser command stream early");

  const value = JSON.parse(next.value);

  assert.equal(value.command, expected);
}

/** @param {import("playwright").Page} page @param {string} applicationUrl @param {string[]} errors @param {boolean} [checkD308] */
async function verifyRequiredTransfer(page, applicationUrl, errors, checkD308 = false) {
  const documentResponse = await page.goto(
    new URL("shared?phase=required-transfer", applicationUrl).href,
    { waitUntil: "load" },
  );

  assert.ok(documentResponse, "The required-transfer document response is missing");
  assert.equal(documentResponse.status(), 200);
  assert.equal(await documentResponse.finished(), null);

  await page.locator("#required-transfer").waitFor();

  const d308Value = checkD308
    ? (await page.locator("#d308-values").textContent())?.trim()
    : undefined;

  if (checkD308) assert.equal(d308Value, "d308-transfer-value");

  const requiredNode = await page.locator("#required-transfer-value").elementHandle();

  assert.ok(requiredNode, "The transferred output is missing");
  assert.equal((await requiredNode.textContent())?.trim(), "server:required-transfer");
  assert.equal((await page.locator("#required-transfer-alias").textContent())?.trim(), "same");
  assert.equal(
    (await page.locator("#required-transfer-undefined").textContent())?.trim(),
    "present",
  );
  assert.equal(
    (await page.locator("#required-transfer-optional").textContent())?.trim(),
    "skipped",
  );

  const callerStates = (await page.locator("#required-transfer-callers").textContent())
    ?.trim()
    .split(":");

  assert.ok(callerStates);
  assert.equal(callerStates.length, 3);
  assert.equal(callerStates[0], "ready");
  assert.ok(callerStates.slice(1).every((status) => status === "ready" || status === "stale"));

  await page.locator("#read-required-transfer").click();
  await page.waitForFunction(
    () =>
      document.querySelector("#required-transfer-observation")?.textContent?.trim() ===
      "server:required-transfer",
  );
  let d308BrowserValue;

  if (checkD308) {
    await page.waitForFunction(
      (expected) =>
        document.querySelector("#d308-browser-values")?.textContent?.trim() === expected,
      d308Value,
    );
    d308BrowserValue = (await page.locator("#d308-browser-values").textContent())?.trim();
    assert.equal(d308BrowserValue, "d308-transfer-value");
  }

  await page.locator("#read-required-transfer").click();

  const sameRequiredNode = await requiredNode.evaluate(
    (node) => node === document.querySelector("#required-transfer-value") && node.isConnected,
  );

  assert.equal(sameRequiredNode, true);
  assert.deepEqual(errors, []);

  return {
    value: (await page.locator("#required-transfer-value").textContent())?.trim(),
    observation: (await page.locator("#required-transfer-observation").textContent())?.trim(),
    d308Value,
    d308BrowserValue,
    sameRequiredNode,
  };
}

/**
 * @param {import("playwright").Page} page
 * @param {string} applicationUrl
 * @param {string} entryURL
 * @param {"chromium" | "firefox" | "webkit"} browserName
 * @param {string[]} errors
 */
async function verifyNativeStandardsSSR(page, applicationUrl, entryURL, browserName, errors) {
  const url = new URL("shared?phase=native-standards", applicationUrl).href;
  let requestCount = 0;

  /** @type {() => void} */
  let markEntryHeld = () => {};
  const entryHeld = new Promise((resolve) => {
    markEntryHeld = () => resolve(undefined);
  });

  /** @type {() => void} */
  let releaseEntry = () => {};
  const entryRelease = new Promise((resolve) => {
    releaseEntry = () => resolve(undefined);
  });

  /** @param {import("playwright").Route} route */
  const entryGate = async (route) => {
    requestCount += 1;
    assert.equal(route.request().url(), entryURL);
    markEntryHeld();
    await entryRelease;
    await route.continue();
  };

  await page.addInitScript(() => {
    customElements.define(
      "native-template-probe",
      class extends HTMLElement {
        connectedCallback() {
          this.setAttribute("data-connected", "true");
        }
      },
    );
    Reflect.set(window, "__hesperiaNativeMetadataCallbackRuns", 0);
    Reflect.set(window, "__hesperiaNativeConditionalMetadataCallbackRuns", 0);
    Reflect.set(window, "__hesperiaNativeActivationMetadataCallbackRuns", 0);
    Reflect.set(window, "__hesperiaNativeMetadataArgumentEvaluations", 0);
  });

  await page.route(entryURL, entryGate);

  try {
    const response = await page.goto(url, { waitUntil: "commit" });

    assert.ok(response, "The native server did not return the native standards document");
    assert.equal(response.status(), 200);

    await withFailureDeadline(
      entryHeld,
      "The browser did not request the generated resume entry selected by the document",
    );
    await page.locator("#native-standards-implied-row").waitFor();

    const selectedEntryURL = await managedResumeEntryURL(page);

    assert.equal(selectedEntryURL, entryURL);
    await page.locator("#native-standards-template").waitFor({ state: "attached" });
    await page.locator("#native-standards-table-template").waitFor({ state: "attached" });
    const nativeRoot = await page.locator("#native-standards").elementHandle();
    const nativeTemplate = await page.locator("#native-standards-template").elementHandle();

    assert.ok(nativeRoot, "The native standards root is missing before claim");
    assert.ok(nativeTemplate, "The native template is missing before claim");

    const templateContent = await nativeTemplate.evaluateHandle(
      (template) => /** @type {HTMLTemplateElement} */ (template).content,
    );

    emit("native-standards-shell-ready", {
      entryURL,
      entryRequestCount: requestCount,
      outerTemplatePresent: true,
      outerContentIsInert: await templateContent.evaluate(
        (content) => content.ownerDocument !== document,
      ),
    });
    await waitForCommand("release-native-standards-table");
    await withFailureDeadline(
      page.waitForFunction(() => {
        const template = document.querySelector("#native-standards-table-template");

        return (
          template instanceof HTMLTemplateElement &&
          template.content.querySelector("#native-standards-table-late-row") !== null
        );
      }),
      "The late native table row did not reach the actual template.content before claim",
    );
    const templateValue = await templateContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-template-value"),
    );
    const templateUpdate = await templateContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-template-update"),
    );
    const templateLate = await templateContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-template-late"),
    );
    const templateLoading = await templateContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-nested-template-loading"),
    );
    const templateProbe = await templateContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-custom-element"),
    );
    const templateScript = await templateContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-inert-script"),
    );
    const templateValueText = await templateValue.evaluateHandle((element) =>
      [...(element?.childNodes ?? [])].find((node) => node.nodeType === Node.TEXT_NODE),
    );
    const templateInitialValue = await templateValue.evaluate((element) => element?.textContent);
    const templateScriptType = await templateScript.evaluate((element) =>
      element?.getAttribute("type"),
    );
    const templateScriptData = await templateScript.evaluate((element) => element?.textContent);
    const templateLateBeforeClaim = await templateLate.evaluate((element) => element?.textContent);
    const templateLateTextNodesBeforeClaim = await templateLate.evaluate(
      (element) =>
        [...(element?.childNodes ?? [])].filter((node) => node.nodeType === Node.TEXT_NODE).length,
    );

    assert.ok(templateInitialValue, "The server did not emit the component-local template value");
    assert.equal(await templateValueText.evaluate((node) => node?.nodeType), 3);
    assert.equal(await templateUpdate.evaluate((element) => element?.localName), "button");
    assert.ok(await templateLoading.evaluate((element) => element !== null));
    assert.equal(
      await templateContent.evaluate(
        (content) => content.querySelector("#native-standards-nested-template") === null,
      ),
      true,
    );
    assert.equal(
      await templateProbe.evaluate((element) => element?.localName),
      "native-template-probe",
    );
    assert.equal(
      await templateProbe.evaluate((element) => element?.getAttribute("data-connected")),
      null,
    );
    assert.equal(await templateScript.evaluate((element) => element?.localName), "script");
    assert.equal(templateScriptType, "application/json");
    assert.equal(templateScriptData, "true");
    assert.equal(templateLateBeforeClaim, "");
    assert.equal(templateLateTextNodesBeforeClaim, 0);

    const stableRanges = await nativeRoot.evaluateHandle((root) => {
      /** @type {Node[]} */
      const pending = [root];
      /** @type {Map<string, Comment>} */
      const starts = new Map();
      /** @type {{kind: "text" | "child", start: Comment, end: Comment, parent: Node, inTemplateContent: boolean}[]} */
      const ranges = [];

      while (pending.length) {
        const node = pending.pop();

        if (!node) continue;

        if (node.nodeType === Node.COMMENT_NODE) {
          const comment = /** @type {Comment} */ (node);
          const value = comment.nodeValue ?? "";
          const isEnd = value.startsWith("/hesperia:");
          const key = isEnd ? value.slice(1) : value;
          const isText = key.startsWith("hesperia:text:");
          const isChild = key.startsWith("hesperia:child:");

          if (isText || isChild) {
            if (isEnd) {
              const start = starts.get(key);

              if (start?.parentNode && start.parentNode === comment.parentNode) {
                let inTemplateContent = false;

                for (
                  let parent = /** @type {Node | null} */ (start.parentNode);
                  parent;
                  parent = parent.parentNode
                )
                  if (parent.nodeType === Node.DOCUMENT_FRAGMENT_NODE) inTemplateContent = true;

                ranges.push({
                  kind: isText ? "text" : "child",
                  start,
                  end: comment,
                  parent: start.parentNode,
                  inTemplateContent,
                });
                starts.delete(key);
              }
            } else {
              starts.set(key, comment);
            }
          }
        }

        if (
          node.nodeType === Node.ELEMENT_NODE &&
          /** @type {Element} */ (node).namespaceURI === "http://www.w3.org/1999/xhtml" &&
          /** @type {Element} */ (node).localName === "template"
        )
          pending.push(/** @type {HTMLTemplateElement} */ (node).content);

        for (let index = node.childNodes.length - 1; index >= 0; index--) {
          const child = node.childNodes.item(index);

          if (child) pending.push(child);
        }
      }

      return ranges;
    });
    const rangeMarkerCount = await stableRanges.evaluate((ranges) => ranges.length);
    const rangeKinds = await stableRanges.evaluate((ranges) => ranges.map((range) => range.kind));
    const templateContentRangeCount = await stableRanges.evaluate(
      (ranges) => ranges.filter((range) => range.inTemplateContent).length,
    );

    assert.ok(rangeMarkerCount > 0, "The native standards subtree has no stable text/child ranges");
    assert.ok(templateContentRangeCount > 0, "The native template has no stable content ranges");

    const tableTemplate = await page.locator("#native-standards-table-template").elementHandle();

    assert.ok(tableTemplate, "The server did not emit the table template element");
    const tableTemplateContent = await tableTemplate.evaluateHandle(
      (template) => /** @type {HTMLTemplateElement} */ (template).content,
    );
    const nativeTable = await tableTemplateContent.evaluateHandle((content) => {
      const table = content.querySelector("#native-standards-table");

      if (!(table instanceof HTMLTableElement))
        throw new TypeError("The native standards table is not an HTML table");

      return table;
    });

    assert.ok(await nativeTable.evaluate((table) => table !== null));
    const nativeTableSnapshot = await nativeTable.evaluateHandle((value) => {
      const table = /** @type {HTMLTableElement} */ (value);

      const rows = [...table.querySelectorAll("tr")];

      return {
        table,
        groups: [...table.tBodies],
        rows,
        rowParents: rows.map((row) => row.parentNode),
        sourceCount:
          table.querySelector("#native-standards-table-source-count")?.textContent ?? null,
      };
    });
    const nativeTableInput = await nativeTable.evaluateHandle((table) => {
      const input = table.querySelector("#native-standards-table-input");

      if (!(input instanceof HTMLInputElement))
        throw new TypeError("The native standards table input is not an HTML input");

      return input;
    });

    assert.ok(await nativeTableInput.evaluate((input) => input !== null));
    await nativeTableInput.evaluate((input) => {
      input.value = "preclaim table edit";
      input.setSelectionRange(2, 9);
    });
    const nativeTableInputBefore = await nativeTableInput.evaluate((input) => ({
      value: input.value,
      selectionStart: input.selectionStart,
      selectionEnd: input.selectionEnd,
    }));
    const nativeTableRanges = await nativeTable.evaluateHandle((value) => {
      const table = /** @type {HTMLTableElement} */ (value);
      /** @type {Node[]} */
      const pending = [table];
      const starts = new Map();
      const ranges = [];

      while (pending.length) {
        const node = pending.pop();

        if (!node) continue;

        if (node.nodeType === Node.COMMENT_NODE) {
          const comment = /** @type {Comment} */ (node);
          const value = comment.nodeValue ?? "";
          const isEnd = value.startsWith("/hesperia:");
          const key = isEnd ? value.slice(1) : value;

          if (key.startsWith("hesperia:child:") || key.startsWith("hesperia:text:")) {
            if (isEnd) {
              const start = starts.get(key);

              if (start?.parentNode && start.parentNode === comment.parentNode)
                ranges.push({ key, start, end: comment, parent: start.parentNode });

              starts.delete(key);
            } else starts.set(key, comment);
          }
        }

        for (let index = node.childNodes.length - 1; index >= 0; index--) {
          const child = node.childNodes.item(index);

          if (child) pending.push(child);
        }
      }

      return ranges;
    });
    const nativeTableRangeCount = await nativeTableRanges.evaluate((ranges) => ranges.length);

    assert.ok(nativeTableRangeCount > 0, "The native table has no actual keyed child ranges");
    const nativeTableWriteObserver = await nativeTable.evaluateHandle((value) => {
      const table = /** @type {HTMLTableElement} */ (value);
      /** @type {MutationRecord[]} */
      const records = [];
      const observer = new MutationObserver((changes) => records.push(...changes));

      observer.observe(table, { childList: true, subtree: true, characterData: true });

      return { observer, records };
    });

    const scalarChildrenHaveNoMarkers = await page.evaluate(() =>
      [
        "#native-standards-title",
        "#native-standards-style",
        "#native-standards-json",
        "#native-standards-textarea",
        "#native-standards-text-content",
      ].every((selector) => {
        const element = document.querySelector(selector);

        return (
          element !== null &&
          [...element.childNodes].every((child) => child.nodeType === Node.TEXT_NODE)
        );
      }),
    );

    assert.equal(scalarChildrenHaveNoMarkers, true);

    const headTitle = await page.locator("#native-standards-title").elementHandle();
    const headStyle = await page.locator("#native-standards-style").elementHandle();
    const headScript = await page.locator("#native-standards-json").elementHandle();
    const aria = await page.locator("#native-standards-aria").elementHandle();
    const label = await page.locator("#native-standards-label").elementHandle();
    const outputElement = await page.locator("#native-standards-output").elementHandle();
    const textContent = await page.locator("#native-standards-text-content").elementHandle();
    const svg = await page.locator("#native-standards-svg").elementHandle();
    const svgTitle = await page.locator("#native-standards-svg-title").elementHandle();
    const textarea = await page.locator("#native-standards-textarea").elementHandle();
    const explicitTable = await page.locator("#native-standards-explicit-table").elementHandle();
    const explicitBody = await page.locator("#native-standards-explicit-body").elementHandle();
    const explicitRow = await page.locator("#native-standards-explicit-row").elementHandle();
    const impliedTable = await page.locator("#native-standards-implied-table").elementHandle();
    const impliedRow = await page.locator("#native-standards-implied-row").elementHandle();
    const impliedBody = await impliedRow?.evaluateHandle((row) => row.parentElement);

    assert.ok(headTitle, "The parser did not create the head title");
    assert.ok(headStyle, "The parser did not create the head style");
    assert.ok(headScript, "The parser did not create the inert JSON script");
    assert.ok(aria, "The parser did not create the ARIA element");
    assert.ok(label, "The parser did not create the native label");
    assert.ok(outputElement, "The parser did not create the native output");
    assert.ok(textContent, "The parser did not create the textContent element");
    assert.ok(svg, "The parser did not create the SVG element");
    assert.ok(svgTitle, "The parser did not create the SVG title");
    assert.ok(textarea, "The parser did not create the textarea");
    assert.ok(explicitTable, "The parser did not create the explicit table");
    assert.ok(explicitBody, "The parser did not create the explicit row group");
    assert.ok(explicitRow, "The parser did not create the explicit row");
    assert.ok(impliedTable, "The parser did not create the implied table");
    assert.ok(impliedRow, "The parser did not create the implied row");
    assert.ok(impliedBody, "The parser did not create the implied row group handle");
    assert.equal(await impliedBody.evaluate((body) => body?.localName), "tbody");

    const managedMetaNodes = await page
      .locator('meta[name="native-managed-direct-duplicate"]')
      .elementHandles();
    const managedLinkNode = await page.locator('link[href="/native-managed.json"]').elementHandle();
    const activationFixedMetaNodes = await page
      .locator('meta[name="native-managed-activation-fixed"]')
      .elementHandles();
    const activationReactiveMetaNodes = await page
      .locator('meta[name="native-managed-activation-reactive"]')
      .elementHandles();
    const sharedStateOutput = await page.locator("#native-standards-shared-state").elementHandle();
    const literalMetaNode = await page.locator("#native-literal-meta").elementHandle();
    const literalLinkNode = await page.locator("#native-literal-link").elementHandle();
    const headTitleTextNode = await headTitle.evaluateHandle((title) => title.firstChild);

    assert.equal(managedMetaNodes.length, 2);
    assert.ok(managedLinkNode, "The server did not project the direct metadata Link row");
    assert.equal(activationFixedMetaNodes.length, 2);
    assert.equal(activationReactiveMetaNodes.length, 2);
    assert.ok(sharedStateOutput, "The ordinary shared-state output is missing");
    assert.ok(literalMetaNode, "The literal shell Meta row is missing");
    assert.ok(literalLinkNode, "The literal shell Link row is missing");

    const nativeHeadBeforeClaim = await page.evaluate(() => ({
      title: document.title,
      titleText: document.querySelector("#native-standards-title")?.textContent,
      managedMeta: Array.from(
        document.querySelectorAll('meta[name="native-managed-direct-duplicate"]'),
        (element) => element.getAttribute("content"),
      ),
      managedLink: Array.from(
        document.querySelectorAll('link[href="/native-managed.json"]'),
        (element) => ({
          rel: element.getAttribute("rel"),
          href: element.getAttribute("href"),
          type: element.getAttribute("type"),
        }),
      ),
      conditionalMetaCount: document.querySelectorAll('meta[name="native-managed-conditional"]')
        .length,
      activationFixedMeta: Array.from(
        document.querySelectorAll('meta[name="native-managed-activation-fixed"]'),
        (element) => element.getAttribute("content"),
      ),
      activationReactiveMeta: Array.from(
        document.querySelectorAll('meta[name="native-managed-activation-reactive"]'),
        (element) => element.getAttribute("content"),
      ),
      sharedState: document.querySelector("#native-standards-shared-state")?.textContent,
      literalMeta: {
        id: document.querySelector("#native-literal-meta")?.getAttribute("id"),
        name: document.querySelector("#native-literal-meta")?.getAttribute("name"),
        content: document.querySelector("#native-literal-meta")?.getAttribute("content"),
      },
      literalLink: {
        id: document.querySelector("#native-literal-link")?.getAttribute("id"),
        rel: document.querySelector("#native-literal-link")?.getAttribute("rel"),
        href: document.querySelector("#native-literal-link")?.getAttribute("href"),
        type: document.querySelector("#native-literal-link")?.getAttribute("type"),
      },
    }));

    assert.deepEqual(nativeHeadBeforeClaim, {
      title: "Native managed <title> & initial",
      titleText: "Native managed <title> & initial",
      managedMeta: ["first", "second"],
      managedLink: [
        {
          rel: "alternate",
          href: "/native-managed.json",
          type: "application/json",
        },
      ],
      conditionalMetaCount: 0,
      activationFixedMeta: ["first-registered", "second-registered"],
      activationReactiveMeta: [
        "first: Native managed <title> & initial",
        "second: Native managed <title> & initial",
      ],
      sharedState: "Native managed <title> & initial",
      literalMeta: { id: "native-literal-meta", name: "native-literal", content: "preserved" },
      literalLink: {
        id: "native-literal-link",
        rel: "alternate",
        href: "/native-literal.json",
        type: "application/json",
      },
    });

    assert.equal(await textContent.textContent(), "server <native> & text");
    assert.equal(await textContent.getAttribute("textcontent"), null);
    await textContent.evaluate((element) => {
      element.textContent = "preclaim native edit";
    });
    const preclaimText = await textContent.textContent();

    assert.equal(preclaimText, "preclaim native edit");

    emit("native-standards-entry-ready", {
      entryURL: selectedEntryURL,
      entryRequestCount: requestCount,
      tableLateRowPresent: true,
    });
    await waitForCommand("release-native-standards-entry");
    releaseEntry();

    const entryJoined = await withFailureDeadline(
      page.evaluate(async (source) => {
        await import(source);

        return true;
      }, entryURL),
      "The generated resume entry did not complete the public claim",
    );

    assert.equal(entryJoined, true);
    const nativeTablePlacementMutationCount = await nativeTableWriteObserver.evaluate(
      ({ observer, records }) => {
        records.push(...observer.takeRecords());
        observer.disconnect();

        return records.length;
      },
    );
    const nativeTableIdentities = await nativeTable.evaluate((value, before) => {
      const table = /** @type {HTMLTableElement} */ (value);

      const groups = [...table.tBodies];
      const rows = [...table.querySelectorAll("tr")];

      return {
        table: table === before.table,
        groups:
          groups.length === before.groups.length &&
          groups.every((group, index) => group === before.groups[index]),
        rows:
          rows.length === before.rows.length &&
          rows.every(
            (row, index) =>
              row === before.rows[index] && row.parentNode === before.rowParents[index],
          ),
        sourceCountRetained:
          table.querySelector("#native-standards-table-source-count")?.textContent ===
          before.sourceCount,
      };
    }, nativeTableSnapshot);
    const nativeTableRangesRetained = await nativeTableRanges.evaluate((ranges, value) => {
      const table = /** @type {HTMLTableElement} */ (value);

      return ranges.every(
        ({ key, start, end, parent }) =>
          table.contains(start) &&
          table.contains(end) &&
          start.parentNode === parent &&
          end.parentNode === parent &&
          start.nodeValue === key &&
          end.nodeValue === "/" + key &&
          Boolean(start.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING),
      );
    }, nativeTable);
    const nativeTableInputAfter = await nativeTableInput.evaluate((input) => ({
      value: input.value,
      selectionStart: input.selectionStart,
      selectionEnd: input.selectionEnd,
    }));
    const stableRangesRetained = await stableRanges.evaluate((ranges) => {
      const root = document.querySelector("#native-standards");

      if (!root) return false;

      /** @param {Node} target */
      const containsThroughTemplateContent = (target) => {
        /** @type {Node[]} */
        const pending = [root];

        while (pending.length) {
          const node = pending.pop();

          if (!node) continue;
          if (node === target) return true;

          if (
            node.nodeType === Node.ELEMENT_NODE &&
            /** @type {Element} */ (node).namespaceURI === "http://www.w3.org/1999/xhtml" &&
            /** @type {Element} */ (node).localName === "template"
          )
            pending.push(/** @type {HTMLTemplateElement} */ (node).content);

          for (let index = node.childNodes.length - 1; index >= 0; index--) {
            const child = node.childNodes.item(index);

            if (child) pending.push(child);
          }
        }

        return false;
      };

      return ranges.every(
        ({ kind, start, end, parent, inTemplateContent }) =>
          start.isConnected === !inTemplateContent &&
          end.isConnected === !inTemplateContent &&
          start.parentNode === parent &&
          end.parentNode === parent &&
          containsThroughTemplateContent(parent) &&
          start.nodeValue?.startsWith("hesperia:" + kind + ":") === true &&
          end.nodeValue === "/" + start.nodeValue &&
          Boolean(start.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING),
      );
    });

    assert.equal(stableRangesRetained, true);

    const postclaimText = await textContent.textContent();

    assert.equal(postclaimText, preclaimText);

    const callbackRunsAfterClaim = await page.evaluate(() =>
      Reflect.get(window, "__hesperiaNativeMetadataCallbackRuns"),
    );
    const conditionalCallbackRunsAfterClaim = await page.evaluate(() =>
      Reflect.get(window, "__hesperiaNativeConditionalMetadataCallbackRuns"),
    );
    const activationCallbackRunsAfterClaim = await page.evaluate(() =>
      Reflect.get(window, "__hesperiaNativeActivationMetadataCallbackRuns"),
    );
    const metadataArgumentEvaluationsAfterClaim = await page.evaluate(() =>
      Reflect.get(window, "__hesperiaNativeMetadataArgumentEvaluations"),
    );

    assert.equal(callbackRunsAfterClaim, 0);
    assert.equal(conditionalCallbackRunsAfterClaim, 0);
    assert.equal(activationCallbackRunsAfterClaim, 0);
    assert.equal(metadataArgumentEvaluationsAfterClaim, 0);
    assert.equal(await page.title(), "Native managed <title> & initial");

    const outerClaimState = await nativeTemplate.evaluate(
      (element, content) => ({
        templateRetained: document.querySelector("#native-standards-template") === element,
        contentRetained: /** @type {HTMLTemplateElement} */ (element).content === content,
        nestedTemplateAbsent: content.querySelector("#native-standards-nested-template") === null,
      }),
      templateContent,
    );

    assert.deepEqual(outerClaimState, {
      templateRetained: true,
      contentRetained: true,
      nestedTemplateAbsent: true,
    });
    emit("native-standards-outer-claimed", {
      entryURL: selectedEntryURL,
      entryJoined,
      ...outerClaimState,
    });
    await waitForCommand("release-native-standards-template");
    await withFailureDeadline(
      page.waitForFunction(() => {
        const outer = document.querySelector("#native-standards-template");

        return (
          outer instanceof HTMLTemplateElement &&
          outer.content.querySelector("#native-standards-nested-template") instanceof
            HTMLTemplateElement
        );
      }),
      "The later inner template did not arrive beneath the claimed outer template",
    );

    const nestedTemplate = await templateContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-nested-template"),
    );
    const nestedTemplateContent = await nestedTemplate.evaluateHandle(
      (template) => /** @type {HTMLTemplateElement} */ (template).content,
    );
    const nestedTemplateValue = await nestedTemplateContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-nested-value"),
    );
    const nestedTemplateValueText = await nestedTemplateValue.evaluateHandle((element) =>
      [...(element?.childNodes ?? [])].find((node) => node.nodeType === Node.TEXT_NODE),
    );
    const nestedTemplateUpdate = await nestedTemplateContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-inner-update"),
    );
    const nestedTemplateLate = await nestedTemplateContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-inner-late"),
    );
    const showNestedRowButton = await nestedTemplateContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-show-nested-row"),
    );
    const hideNestedRowButton = await nestedTemplateContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-hide-nested-row"),
    );
    const showEmptyParentRowButton = await nestedTemplateContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-show-empty-parent-row"),
    );
    const hideEmptyParentRowButton = await nestedTemplateContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-hide-empty-parent-row"),
    );
    const reverseInnerGroupsButton = await nestedTemplateContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-reverse-inner-groups"),
    );
    const nestedTable = await nestedTemplateContent.evaluateHandle((content) => {
      const table = content.querySelector("#native-standards-inner-table");

      if (!(table instanceof HTMLTableElement))
        throw new TypeError("The observed nested table is not an HTML table");

      return table;
    });

    assert.equal(await nestedTemplate.evaluate((element) => element?.localName), "template");
    assert.equal(await nestedTemplateValue.evaluate((element) => element !== null), true);
    assert.equal(await nestedTemplateValueText.evaluate((node) => node?.nodeType), 3);
    assert.equal(await nestedTemplateUpdate.evaluate((element) => element?.localName), "button");
    assert.equal(await nestedTemplateLate.evaluate((element) => element?.textContent), "");
    assert.equal(
      await nestedTemplateLate.evaluate(
        (element) =>
          [...(element?.childNodes ?? [])].filter((node) => node.nodeType === Node.TEXT_NODE)
            .length,
      ),
      0,
    );
    assert.equal(await nestedTable.evaluate((table) => table instanceof HTMLTableElement), true);

    const nestedTableSnapshot = await nestedTable.evaluateHandle((value) => {
      const table = /** @type {HTMLTableElement} */ (value);
      const rows = [...table.querySelectorAll("tr")];
      /** @type {Node[]} */
      const pending = [table];
      const markers = [];

      while (pending.length) {
        const node = pending.pop();

        if (!node) continue;

        if (node.nodeType === Node.COMMENT_NODE)
          markers.push({ node, value: node.nodeValue, parent: node.parentNode });

        for (let index = node.childNodes.length - 1; index >= 0; index--) {
          const child = node.childNodes.item(index);

          if (child) pending.push(child);
        }
      }

      const starts = new Map();
      const childRanges = [];

      for (const marker of markers) {
        const isEnd = marker.value?.startsWith("/hesperia:") === true;
        const key = isEnd ? (marker.value ?? "").slice(1) : (marker.value ?? "");

        if (!key.startsWith("hesperia:child:")) continue;

        if (isEnd) {
          const start = starts.get(key);

          if (start?.parent === marker.parent)
            childRanges.push({ key, start: start.node, end: marker.node, parent: start.parent });

          starts.delete(key);
        } else starts.set(key, marker);
      }

      return {
        table,
        groups: [...table.tBodies],
        rows,
        rowIds: rows.map((row) => row.id),
        rowParents: rows.map((row) => row.parentNode),
        rowA: table.querySelector("#native-standards-inner-row-a"),
        rowB: table.querySelector("#native-standards-inner-row-b"),
        groupA: table.querySelector("#native-standards-group-a"),
        groupB: table.querySelector("#native-standards-group-b"),
        markers,
        childRanges,
        sourceCount:
          table.querySelector("#native-standards-inner-table-source-count")?.textContent ?? null,
      };
    });
    const nestedTableRangeProof = await nestedTable.evaluateHandle((value, before) => {
      const table = /** @type {HTMLTableElement} */ (value);
      const rowA = before.rowA;
      const rowB = before.rowB;
      const groupA = before.groupA;
      const rows = [...table.querySelectorAll("tr")];
      /** @param {Node | null | undefined} left @param {Node | null | undefined} right */
      const precedes = (left, right) => {
        if (left === null || right === null) return false;

        if (left === undefined || right === undefined)
          throw new TypeError("The observed range endpoint is undefined");

        return Boolean(left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING);
      };
      /** @param {{start: Node, end: Node} | undefined} range @param {Node | null | undefined} node */
      const containsNode = (range, node) =>
        range !== undefined && precedes(range.start, node) && precedes(node, range.end);
      /** @param {{start: Node, end: Node} | undefined} outer @param {{start: Node, end: Node} | undefined} inner */
      const containsRange = (outer, inner) =>
        outer !== undefined &&
        inner !== undefined &&
        precedes(outer.start, inner.start) &&
        precedes(inner.end, outer.end);
      /** @param {{start: Node, end: Node}} range */
      const spanSize = (range) =>
        before.markers.filter(
          (marker) => precedes(range.start, marker.node) && precedes(marker.node, range.end),
        ).length;
      /** @param {{start: Node, end: Node} | undefined} range */
      const isEmpty = (range) => !rows.some((row) => containsNode(range, row));

      const eCandidates = before.childRanges.filter(
        (range) => precedes(rowA, range.start) && precedes(range.end, rowB) && isEmpty(range),
      );
      const eRange = eCandidates.sort((left, right) => spanSize(left) - spanSize(right))[0];
      const rCandidates = before.childRanges.filter(
        (range) =>
          containsNode(range, rowA) && containsRange(range, eRange) && precedes(range.end, rowB),
      );
      const rRange = rCandidates.sort((left, right) => spanSize(left) - spanSize(right))[0];
      const parentCandidates = before.childRanges.filter(
        (range) => precedes(rowB, range.start) && precedes(range.end, groupA) && isEmpty(range),
      );
      const qRange = parentCandidates
        .filter((range) =>
          parentCandidates.some((parent) => parent !== range && containsRange(parent, range)),
        )
        .sort((left, right) => spanSize(left) - spanSize(right))[0];
      const pRange = parentCandidates
        .filter((range) => range !== qRange && containsRange(range, qRange))
        .sort((left, right) => spanSize(left) - spanSize(right))[0];
      const ancestorCandidates = before.childRanges.filter(
        (range) =>
          containsNode(range, rowB) &&
          containsRange(range, pRange) &&
          containsRange(range, qRange) &&
          precedes(range.end, groupA),
      );
      const nonemptyAncestorRange = ancestorCandidates.sort(
        (left, right) => spanSize(left) - spanSize(right),
      )[0];

      return {
        table,
        rowA,
        rowB,
        implicitBody: rowA?.parentNode,
        groupA,
        groupB: before.groupB,
        eRange,
        rRange,
        pRange,
        qRange,
        nonemptyAncestorRange,
        rows: before.rows,
        rowIds: before.rowIds,
        rowParents: before.rowParents,
        groups: before.groups,
        markers: before.markers,
        sourceCount: before.sourceCount,
      };
    }, nestedTableSnapshot);
    const nestedTableRangeInitial = await nestedTableRangeProof.evaluate((proof) => {
      const table = proof.table;
      const rows = [...table.querySelectorAll("tr")];
      /** @param {Node | null | undefined} left @param {Node | null | undefined} right */
      const precedes = (left, right) => {
        if (left === null || right === null) return false;

        if (left === undefined || right === undefined)
          throw new TypeError("The observed range endpoint is undefined");

        return Boolean(left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING);
      };
      /** @param {{start: Node, end: Node} | undefined} range @param {Node | null | undefined} node */
      const containsNode = (range, node) =>
        range !== undefined && precedes(range.start, node) && precedes(node, range.end);
      /** @param {{start: Node, end: Node} | undefined} outer @param {{start: Node, end: Node} | undefined} inner */
      const containsRange = (outer, inner) =>
        outer !== undefined &&
        inner !== undefined &&
        precedes(outer.start, inner.start) &&
        precedes(inner.end, outer.end);
      /** @param {{start: Node, end: Node} | undefined} range */
      const isEmpty = (range) => !rows.some((row) => containsNode(range, row));

      return {
        rowAAndBShareImplicitBody:
          proof.rowA?.parentNode === proof.rowB?.parentNode &&
          proof.rowA?.parentNode === proof.implicitBody &&
          proof.implicitBody instanceof HTMLTableSectionElement &&
          proof.implicitBody.localName === "tbody",
        rangeRContainsRowAAndE:
          containsNode(proof.rRange, proof.rowA) && containsRange(proof.rRange, proof.eRange),
        rangeRExcludesSiblingRowB:
          proof.rRange !== undefined && !containsNode(proof.rRange, proof.rowB),
        emptyEStartsBetweenAAndB:
          proof.eRange !== undefined &&
          precedes(proof.rowA, proof.eRange.start) &&
          precedes(proof.eRange.end, proof.rowB),
        emptyEHasNoRow: isEmpty(proof.eRange),
        emptyParentPContainsNestedQ: containsRange(proof.pRange, proof.qRange),
        emptyQHasNoRow: isEmpty(proof.qRange),
        nonemptyAncestorContainsRowBAndPAndQ:
          containsNode(proof.nonemptyAncestorRange, proof.rowB) &&
          containsRange(proof.nonemptyAncestorRange, proof.pRange) &&
          containsRange(proof.nonemptyAncestorRange, proof.qRange),
        nonemptyAncestorHasActualRow: rows.some((row) =>
          containsNode(proof.nonemptyAncestorRange, row),
        ),
        nonemptyAncestorPrecedesExplicitGroups:
          proof.nonemptyAncestorRange !== undefined &&
          precedes(proof.nonemptyAncestorRange.end, proof.groupA) &&
          precedes(proof.nonemptyAncestorRange.end, proof.groupB),
        nonemptyAncestorMarkersShareActualParent:
          proof.nonemptyAncestorRange !== undefined &&
          proof.nonemptyAncestorRange.start.parentNode === proof.nonemptyAncestorRange.parent &&
          proof.nonemptyAncestorRange.end.parentNode === proof.nonemptyAncestorRange.parent,
        emptyParentsUseRecursiveAncestorSegmentParent:
          proof.nonemptyAncestorRange !== undefined &&
          proof.pRange?.parent === proof.nonemptyAncestorRange.parent &&
          proof.qRange?.parent === proof.nonemptyAncestorRange.parent,
        emptyParentsEndBeforeRecursiveAncestorSegmentEnd:
          proof.nonemptyAncestorRange !== undefined &&
          precedes(proof.pRange?.end, proof.nonemptyAncestorRange.end) &&
          precedes(proof.qRange?.end, proof.nonemptyAncestorRange.end),
        rangeRAndEUseSameActualParent: proof.rRange?.parent === proof.eRange?.parent,
        emptyParentPrecedesExplicitGroups:
          proof.pRange !== undefined &&
          precedes(proof.rowB, proof.pRange.start) &&
          precedes(proof.pRange.end, proof.groupA) &&
          precedes(proof.pRange.end, proof.groupB),
        explicitGroupsAreActualTbodySiblings:
          proof.groupA instanceof HTMLTableSectionElement &&
          proof.groupB instanceof HTMLTableSectionElement &&
          proof.groupA.parentNode === table &&
          proof.groupB.parentNode === table,
      };
    });

    assert.deepEqual(nestedTableRangeInitial, {
      rowAAndBShareImplicitBody: true,
      rangeRContainsRowAAndE: true,
      rangeRExcludesSiblingRowB: true,
      emptyEStartsBetweenAAndB: true,
      emptyEHasNoRow: true,
      emptyParentPContainsNestedQ: true,
      emptyQHasNoRow: true,
      nonemptyAncestorContainsRowBAndPAndQ: true,
      nonemptyAncestorHasActualRow: true,
      nonemptyAncestorPrecedesExplicitGroups: true,
      nonemptyAncestorMarkersShareActualParent: true,
      emptyParentsUseRecursiveAncestorSegmentParent: true,
      emptyParentsEndBeforeRecursiveAncestorSegmentEnd: true,
      rangeRAndEUseSameActualParent: true,
      emptyParentPrecedesExplicitGroups: true,
      explicitGroupsAreActualTbodySiblings: true,
    });
    const responseFinished = await withFailureDeadline(
      response.finished(),
      "The later inner-template terminal did not finish the progressive document",
    );

    assert.equal(responseFinished, null);

    const announcementSnapshotBeforeMetadataUpdate = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll('[role="status"][aria-live="polite"]'),
        (region) => region.textContent,
      ),
    );

    await page.locator("#native-standards-update-metadata").click();
    await page.waitForFunction(() => {
      const reactive = Array.from(
        document.querySelectorAll('meta[name="native-managed-activation-reactive"]'),
        (element) => element.getAttribute("content"),
      );

      return (
        document.title === "Native managed <title> & updated" &&
        document.querySelector("#native-standards-shared-state")?.textContent ===
          "Native managed <title> & updated" &&
        JSON.stringify(reactive) ===
          JSON.stringify([
            "first: Native managed <title> & updated",
            "second: Native managed <title> & updated",
          ])
      );
    });
    const callbackRunsAfterUpdate = await page.evaluate(() =>
      Reflect.get(window, "__hesperiaNativeMetadataCallbackRuns"),
    );
    const conditionalCallbackRunsAfterUpdate = await page.evaluate(() =>
      Reflect.get(window, "__hesperiaNativeConditionalMetadataCallbackRuns"),
    );
    const activationCallbackRunsAfterUpdate = await page.evaluate(() =>
      Reflect.get(window, "__hesperiaNativeActivationMetadataCallbackRuns"),
    );
    const metadataArgumentEvaluationsAfterUpdate = await page.evaluate(() =>
      Reflect.get(window, "__hesperiaNativeMetadataArgumentEvaluations"),
    );

    assert.equal(callbackRunsAfterUpdate, 1);
    assert.equal(conditionalCallbackRunsAfterUpdate, 0);
    await page.locator("#native-standards-read-metadata-count").click();
    await page.waitForFunction(
      () => document.querySelector("#native-standards-metadata-count")?.textContent === "1",
    );

    const managedHeadAfterUpdate = await page.evaluate(() => ({
      title: document.title,
      titleText: document.querySelector("#native-standards-title")?.textContent,
      managedMeta: Array.from(
        document.querySelectorAll('meta[name="native-managed-direct-duplicate"]'),
        (element) => element.getAttribute("content"),
      ),
      managedLinkCount: document.querySelectorAll('link[href="/native-managed.json"]').length,
      activationFixedMeta: Array.from(
        document.querySelectorAll('meta[name="native-managed-activation-fixed"]'),
        (element) => element.getAttribute("content"),
      ),
      activationReactiveMeta: Array.from(
        document.querySelectorAll('meta[name="native-managed-activation-reactive"]'),
        (element) => element.getAttribute("content"),
      ),
      sharedState: document.querySelector("#native-standards-shared-state")?.textContent,
      conditionalMetaCount: document.querySelectorAll('meta[name="native-managed-conditional"]')
        .length,
      literalMeta: {
        id: document.querySelector("#native-literal-meta")?.getAttribute("id"),
        name: document.querySelector("#native-literal-meta")?.getAttribute("name"),
        content: document.querySelector("#native-literal-meta")?.getAttribute("content"),
      },
      literalLink: {
        id: document.querySelector("#native-literal-link")?.getAttribute("id"),
        rel: document.querySelector("#native-literal-link")?.getAttribute("rel"),
        href: document.querySelector("#native-literal-link")?.getAttribute("href"),
        type: document.querySelector("#native-literal-link")?.getAttribute("type"),
      },
      announcements: Array.from(
        document.querySelectorAll('[role="status"][aria-live="polite"]'),
        (region) => region.textContent,
      ),
    }));
    const managedNodeIdentityAfterUpdate = {
      title: await headTitle.evaluate(
        (title, anchor) => title.firstChild === anchor,
        headTitleTextNode,
      ),
      meta: await Promise.all(
        managedMetaNodes.map((node, index) =>
          node.evaluate(
            (element, position) =>
              document.querySelectorAll('meta[name="native-managed-direct-duplicate"]')[
                position
              ] === element,
            index,
          ),
        ),
      ),
      link: await managedLinkNode.evaluate(
        (element) => document.querySelector('link[href="/native-managed.json"]') === element,
      ),
      activationFixed: await Promise.all(
        activationFixedMetaNodes.map((node, index) =>
          node.evaluate(
            (element, position) =>
              document.querySelectorAll('meta[name="native-managed-activation-fixed"]')[
                position
              ] === element,
            index,
          ),
        ),
      ),
      activationReactive: await Promise.all(
        activationReactiveMetaNodes.map((node, index) =>
          node.evaluate(
            (element, position) =>
              document.querySelectorAll('meta[name="native-managed-activation-reactive"]')[
                position
              ] === element,
            index,
          ),
        ),
      ),
      sharedState: await sharedStateOutput.evaluate(
        (element) => document.querySelector("#native-standards-shared-state") === element,
      ),
      literalMeta: await literalMetaNode.evaluate(
        (element) => document.querySelector("#native-literal-meta") === element,
      ),
      literalLink: await literalLinkNode.evaluate(
        (element) => document.querySelector("#native-literal-link") === element,
      ),
    };

    assert.equal(managedHeadAfterUpdate.title, "Native managed <title> & updated");
    assert.equal(managedHeadAfterUpdate.titleText, "Native managed <title> & updated");
    assert.deepEqual(managedHeadAfterUpdate.managedMeta, ["first", "second"]);
    assert.equal(managedHeadAfterUpdate.managedLinkCount, 1);
    assert.deepEqual(managedHeadAfterUpdate.activationFixedMeta, [
      "first-registered",
      "second-registered",
    ]);
    assert.deepEqual(managedHeadAfterUpdate.activationReactiveMeta, [
      "first: Native managed <title> & updated",
      "second: Native managed <title> & updated",
    ]);
    assert.equal(managedHeadAfterUpdate.sharedState, "Native managed <title> & updated");
    assert.equal(managedHeadAfterUpdate.conditionalMetaCount, 0);
    assert.equal(activationCallbackRunsAfterUpdate, 2);
    assert.equal(metadataArgumentEvaluationsAfterUpdate, 0);
    assert.equal(managedHeadAfterUpdate.literalMeta, nativeHeadBeforeClaim.literalMeta);
    assert.equal(managedHeadAfterUpdate.literalLink, nativeHeadBeforeClaim.literalLink);
    assert.deepEqual(managedNodeIdentityAfterUpdate, {
      title: true,
      meta: [true, true],
      link: true,
      activationFixed: [true, true],
      activationReactive: [true, true],
      sharedState: true,
      literalMeta: true,
      literalLink: true,
    });
    assert.deepEqual(
      managedHeadAfterUpdate.announcements,
      announcementSnapshotBeforeMetadataUpdate,
    );

    await page.locator("#native-standards-update").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#native-standards-text-content")?.textContent ===
        "updated after claim",
    );
    const afterUpdate = await textContent.textContent();

    await templateUpdate.evaluate((button) => {
      if (!(button instanceof HTMLElement))
        throw new TypeError("The observed control is not an HTML element");

      button.click();
    });
    await page.waitForFunction(() => {
      const template = document.querySelector("#native-standards-template");

      if (!(template instanceof HTMLTemplateElement)) return false;
      const content = template.content;
      const value = content.querySelector("#native-standards-template-value");
      const late = content.querySelector("#native-standards-template-late");
      const nested = content.querySelector("#native-standards-nested-template");
      const nestedValue =
        nested instanceof HTMLTemplateElement
          ? nested.content.querySelector("#native-standards-nested-value")
          : undefined;

      return (
        value?.textContent === "updated template-local state" &&
        late?.textContent === "created after claim" &&
        nestedValue?.textContent === "updated template-local state"
      );
    });
    const templateLateText = await templateLate.evaluateHandle((element) =>
      [...(element?.childNodes ?? [])].find((node) => node.nodeType === Node.TEXT_NODE),
    );

    assert.equal(await templateLateText.evaluate((node) => node?.nodeType), 3);
    const templateValues = {
      initial: templateInitialValue,
      updated: await templateValue.evaluate((element) => element?.textContent),
      nestedUpdated: await nestedTemplateValue.evaluate((element) => element?.textContent),
      lateText: await templateLate.evaluate((element) => element?.textContent),
      lateTextOwnerDocumentMatches: await templateLateText.evaluate((text) => {
        const template = document.querySelector("#native-standards-template");
        const content = template instanceof HTMLTemplateElement ? template.content : undefined;

        return (
          content !== undefined &&
          text !== undefined &&
          text.ownerDocument === content.ownerDocument &&
          content.contains(text)
        );
      }),
      templateContentUsesInertDocument: await templateContent.evaluate(
        (content) => content.ownerDocument !== document,
      ),
    };

    assert.equal(templateValues.updated, "updated template-local state");
    assert.equal(templateValues.nestedUpdated, "updated template-local state");
    assert.equal(templateValues.lateText, "created after claim");
    assert.equal(templateValues.lateTextOwnerDocumentMatches, true);
    assert.equal(templateValues.templateContentUsesInertDocument, true);

    const cloneContent = await templateContent.evaluateHandle(
      (content) => /** @type {DocumentFragment} */ (content.cloneNode(true)),
    );
    const cloneValue = await cloneContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-template-value"),
    );
    const cloneUpdate = await cloneContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-template-update"),
    );
    const cloneProbe = await cloneContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-custom-element"),
    );
    const cloneScript = await cloneContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-inert-script"),
    );
    const importedContent = await templateContent.evaluateHandle(
      (content) => /** @type {DocumentFragment} */ (document.importNode(content, true)),
    );
    const importedValue = await importedContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-template-value"),
    );
    const importedUpdate = await importedContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-template-update"),
    );
    const importedProbe = await importedContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-custom-element"),
    );
    const importedScript = await importedContent.evaluateHandle((content) =>
      content.querySelector("#native-standards-inert-script"),
    );

    await cloneContent.evaluate((content) => {
      const host = document.querySelector("#native-standards-template-clone-host");

      if (!host) throw new Error("The clone host is missing");
      host.append(content);
    });
    await importedContent.evaluate((content) => {
      const host = document.querySelector("#native-standards-template-import-host");

      if (!host) throw new Error("The import host is missing");
      host.append(content);
    });
    await cloneUpdate.evaluate((button) => {
      if (!(button instanceof HTMLElement))
        throw new TypeError("The observed control is not an HTML element");

      button.click();
    });
    await importedUpdate.evaluate((button) => {
      if (!(button instanceof HTMLElement))
        throw new TypeError("The observed control is not an HTML element");

      button.click();
    });

    const templateIdentities = {
      template: await nativeTemplate.evaluate(
        (element) => element === document.querySelector("#native-standards-template"),
      ),
      content: await templateContent.evaluate(
        (content) =>
          content ===
          /** @param {Element | null} node */ ((node) =>
            node instanceof HTMLTemplateElement ? node.content : undefined)(
            document.querySelector("#native-standards-template"),
          ),
      ),
      value: await templateValue.evaluate(
        (element) =>
          element ===
          /** @param {Element | null} node */ ((node) =>
            node instanceof HTMLTemplateElement ? node.content : undefined)(
            document.querySelector("#native-standards-template"),
          )?.querySelector("#native-standards-template-value"),
      ),
      lateOutput: await templateLate.evaluate(
        (element) =>
          element ===
          /** @param {Element | null} node */ ((node) =>
            node instanceof HTMLTemplateElement ? node.content : undefined)(
            document.querySelector("#native-standards-template"),
          )?.querySelector("#native-standards-template-late"),
      ),
      lateText: await templateLateText.evaluate((text) => {
        const output = /** @param {Element | null} node */ ((node) =>
          node instanceof HTMLTemplateElement ? node.content : undefined)(
          document.querySelector("#native-standards-template"),
        )?.querySelector("#native-standards-template-late");

        return (
          output !== null &&
          output !== undefined &&
          text !== undefined &&
          text.parentNode === output &&
          [...output.childNodes].find((child) => child.nodeType === Node.TEXT_NODE) === text
        );
      }),
      updateButton: await templateUpdate.evaluate(
        (element) =>
          element ===
          /** @param {Element | null} node */ ((node) =>
            node instanceof HTMLTemplateElement ? node.content : undefined)(
            document.querySelector("#native-standards-template"),
          )?.querySelector("#native-standards-template-update"),
      ),
      nestedTemplate: await nestedTemplate.evaluate(
        (element) =>
          element ===
          /** @param {Element | null} node */ ((node) =>
            node instanceof HTMLTemplateElement ? node.content : undefined)(
            document.querySelector("#native-standards-template"),
          )?.querySelector("#native-standards-nested-template"),
      ),
      nestedContent: await nestedTemplateContent.evaluate(
        (content) =>
          content ===
          /** @param {Element | null | undefined} node */ ((node) =>
            node instanceof HTMLTemplateElement ? node.content : undefined)(
            /** @param {Element | null} node */ ((node) =>
              node instanceof HTMLTemplateElement ? node.content : undefined)(
              document.querySelector("#native-standards-template"),
            )?.querySelector("#native-standards-nested-template"),
          ),
      ),
      nestedValue: await nestedTemplateValue.evaluate(
        (element) =>
          element ===
          /** @param {Element | null | undefined} node */ ((node) =>
            node instanceof HTMLTemplateElement ? node.content : undefined)(
            /** @param {Element | null} node */ ((node) =>
              node instanceof HTMLTemplateElement ? node.content : undefined)(
              document.querySelector("#native-standards-template"),
            )?.querySelector("#native-standards-nested-template"),
          )?.querySelector("#native-standards-nested-value"),
      ),
      valueText: await templateValueText.evaluate((node) => {
        const value = /** @param {Element | null} node */ ((node) =>
          node instanceof HTMLTemplateElement ? node.content : undefined)(
          document.querySelector("#native-standards-template"),
        )?.querySelector("#native-standards-template-value");

        return (
          [...(value?.childNodes ?? [])].find((child) => child.nodeType === Node.TEXT_NODE) === node
        );
      }),
      nestedValueText: await nestedTemplateValueText.evaluate((node) => {
        const value = /** @param {Element | null | undefined} node */ ((node) =>
          node instanceof HTMLTemplateElement ? node.content : undefined)(
          /** @param {Element | null} node */ ((node) =>
            node instanceof HTMLTemplateElement ? node.content : undefined)(
            document.querySelector("#native-standards-template"),
          )?.querySelector("#native-standards-nested-template"),
        )?.querySelector("#native-standards-nested-value");

        return (
          [...(value?.childNodes ?? [])].find((child) => child.nodeType === Node.TEXT_NODE) === node
        );
      }),
      customElement: await templateProbe.evaluate(
        (element) =>
          element ===
          /** @param {Element | null} node */ ((node) =>
            node instanceof HTMLTemplateElement ? node.content : undefined)(
            document.querySelector("#native-standards-template"),
          )?.querySelector("#native-standards-custom-element"),
      ),
      inertScript: await templateScript.evaluate(
        (element) =>
          element ===
          /** @param {Element | null} node */ ((node) =>
            node instanceof HTMLTemplateElement ? node.content : undefined)(
            document.querySelector("#native-standards-template"),
          )?.querySelector("#native-standards-inert-script"),
      ),
      cloneIsDistinct: await cloneValue.evaluate(
        (element) =>
          element !==
            /** @param {Element | null} node */ ((node) =>
              node instanceof HTMLTemplateElement ? node.content : undefined)(
              document.querySelector("#native-standards-template"),
            )?.querySelector("#native-standards-template-value") &&
          document
            .querySelector("#native-standards-template-clone-host")
            ?.querySelector("#native-standards-template-value") === element,
      ),
      importIsDistinct: await importedValue.evaluate(
        (element) =>
          element !==
            /** @param {Element | null} node */ ((node) =>
              node instanceof HTMLTemplateElement ? node.content : undefined)(
              document.querySelector("#native-standards-template"),
            )?.querySelector("#native-standards-template-value") &&
          document
            .querySelector("#native-standards-template-import-host")
            ?.querySelector("#native-standards-template-value") === element,
      ),
      clonedNodesUseDocument: await cloneValue.evaluate(
        (element) => element !== null && element.ownerDocument === document,
      ),
      importedNodesUseDocument: await importedValue.evaluate(
        (element) => element !== null && element.ownerDocument === document,
      ),
      cloneProbeConnected: await cloneProbe.evaluate(
        (element) => element?.getAttribute("data-connected") ?? null,
      ),
      importProbeConnected: await importedProbe.evaluate(
        (element) => element?.getAttribute("data-connected") ?? null,
      ),
      originalProbeRemainsInert: await templateProbe.evaluate(
        (element) => element?.getAttribute("data-connected") ?? null,
      ),
      cloneScriptRetained: await cloneScript.evaluate((element) => element?.localName === "script"),
      importScriptRetained: await importedScript.evaluate(
        (element) => element?.localName === "script",
      ),
      cloneScriptData: await cloneScript.evaluate(
        (element) =>
          element?.getAttribute("type") === "application/json" && element.textContent === "true",
      ),
      importScriptData: await importedScript.evaluate(
        (element) =>
          element?.getAttribute("type") === "application/json" && element.textContent === "true",
      ),
    };

    assert.ok(
      [
        templateIdentities.template,
        templateIdentities.content,
        templateIdentities.value,
        templateIdentities.lateOutput,
        templateIdentities.lateText,
        templateIdentities.updateButton,
        templateIdentities.nestedTemplate,
        templateIdentities.nestedContent,
        templateIdentities.nestedValue,
        templateIdentities.valueText,
        templateIdentities.nestedValueText,
        templateIdentities.customElement,
        templateIdentities.inertScript,
        templateIdentities.cloneIsDistinct,
        templateIdentities.importIsDistinct,
        templateIdentities.clonedNodesUseDocument,
        templateIdentities.importedNodesUseDocument,
        templateIdentities.cloneScriptRetained,
        templateIdentities.importScriptRetained,
        templateIdentities.cloneScriptData,
        templateIdentities.importScriptData,
      ].every(Boolean),
    );
    assert.equal(templateIdentities.cloneProbeConnected, "true");
    assert.equal(templateIdentities.importProbeConnected, "true");
    assert.equal(templateIdentities.originalProbeRemainsInert, null);
    assert.equal(
      await templateLate.evaluate((element) => element?.textContent),
      "created after claim",
      "Cloned or imported template listeners must not invoke the original component handler",
    );

    const adoptedTemplateState = await nestedTemplate.evaluateHandle(
      (element, before) => {
        const template = /** @type {HTMLTemplateElement} */ (element);
        const adoptedDocument = document.implementation.createHTMLDocument(
          "native-standards-inner-template",
        );
        const adopted = adoptedDocument.adoptNode(template);

        adoptedDocument.body.append(adopted);

        return {
          adoptedDocument,
          template,
          templateOwnerDocumentBefore: before.templateOwnerDocument,
          content: template.content,
          outerContent: before.outerContent,
          table: before.table,
          rows: before.rows,
          rowParents: before.rowParents,
          sourceCount: before.sourceCount,
          sameTemplate: adopted === template,
        };
      },
      await nestedTemplate.evaluateHandle((element) => ({
        outerContent: /** @param {Element | null} node */ ((node) =>
          node instanceof HTMLTemplateElement ? node.content : undefined)(
          document.querySelector("#native-standards-template"),
        ),
        templateOwnerDocument: /** @type {HTMLTemplateElement} */ (element).ownerDocument,
        content: /** @type {HTMLTemplateElement} */ (element).content,
        table: /** @type {HTMLTemplateElement} */ (element).content.querySelector(
          "#native-standards-inner-table",
        ),
        rows: [
          .../** @type {HTMLTemplateElement} */ (element).content.querySelectorAll(
            "#native-standards-inner-table tr",
          ),
        ],
        rowParents: [
          .../** @type {HTMLTemplateElement} */ (element).content.querySelectorAll(
            "#native-standards-inner-table tr",
          ),
        ].map((row) => row.parentNode),
        sourceCount:
          /** @type {HTMLTemplateElement} */ (element).content.querySelector(
            "#native-standards-inner-table-source-count",
          )?.textContent ?? null,
      })),
    );
    const innerTemplateAdoption = await adoptedTemplateState.evaluate((state) => {
      const { adoptedDocument, template } = state;

      if (!state.outerContent) throw new Error("The retained outer template content is missing");
      const table = template.content.querySelector("#native-standards-inner-table");
      const rows = [...(table?.querySelectorAll("tr") ?? [])];

      return {
        sameTemplate: state.sameTemplate,
        adoptedAcrossDocuments: template.ownerDocument !== state.templateOwnerDocumentBefore,
        ownerDocumentIsCurrent: template.ownerDocument === adoptedDocument,
        contentRetained: template.content === state.content,
        outerContentRetained:
          /** @param {Element | null} node */ ((node) =>
            node instanceof HTMLTemplateElement ? node.content : undefined)(
            document.querySelector("#native-standards-template"),
          ) === state.outerContent,
        innerContentInert: template.content.ownerDocument !== adoptedDocument,
        innerContentOwnerDocumentDiffersFromOuter:
          template.content.ownerDocument !== state.outerContent.ownerDocument,
        tableRetained: table === state.table,
        rowsRetained:
          rows.length === state.rows.length &&
          rows.every(
            (row, index) => row === state.rows[index] && row.parentNode === state.rowParents[index],
          ),
        sourceCountRetained:
          table?.querySelector("#native-standards-inner-table-source-count")?.textContent ===
          state.sourceCount,
        adoptedDocumentContainsTemplate:
          adoptedDocument.body.querySelector("#native-standards-nested-template") === template,
        adoptedDocumentIsSeparate: adoptedDocument !== document,
      };
    });

    assert.deepEqual(innerTemplateAdoption, {
      sameTemplate: true,
      adoptedAcrossDocuments: true,
      ownerDocumentIsCurrent: true,
      contentRetained: true,
      outerContentRetained: true,
      innerContentInert: true,
      innerContentOwnerDocumentDiffersFromOuter: true,
      tableRetained: true,
      rowsRetained: true,
      sourceCountRetained: true,
      adoptedDocumentContainsTemplate: true,
      adoptedDocumentIsSeparate: true,
    });

    const nestedTableGroupsWatch = await nestedTable.evaluateHandle(
      (table, proof) => ({ table, proof }),
      nestedTableRangeProof,
    );
    const nativeCreationObserver = await page.evaluateHandle((adopted) => {
      const methods = ["createElementNS", "createElement", "createTextNode"];
      const descriptors = new Map();
      /** @type {Array<{method: string, receiver: Document, result: Node, ownerDocument: Document | null}>} */
      const calls = [];
      let restored = false;

      for (const method of methods) {
        const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, method);

        if (!descriptor || typeof descriptor.value !== "function")
          throw new Error(
            "The native Document method is not an own callable descriptor: " + method,
          );

        descriptors.set(method, descriptor);
        const original = descriptor.value;

        Object.defineProperty(Document.prototype, method, {
          ...descriptor,
          /** @this {Document} @param {...unknown} args */
          value: function (...args) {
            /** @type {Node} */
            const result = Reflect.apply(original, this, args);

            calls.push({
              method,
              receiver: this,
              result,
              ownerDocument: result.ownerDocument,
            });

            return result;
          },
        });
      }

      return {
        adopted,
        calls,
        restore() {
          if (restored) return;

          for (const [method, descriptor] of descriptors)
            Object.defineProperty(Document.prototype, method, descriptor);

          restored = true;
        },
        get restored() {
          return restored;
        },
      };
    }, adoptedTemplateState);
    let innerNativeCreation;
    let nestedRowEAllocation;
    let nestedEmptyParentRowAllocation;
    let nestedEmptyRangeTransitions;
    let nestedTableAfterUpdate;

    try {
      await nestedTemplateUpdate.evaluate((button) => {
        if (!(button instanceof HTMLElement))
          throw new TypeError("The observed control is not an HTML element");

        button.click();
      });
      await withFailureDeadline(
        page.waitForFunction(
          (observer) =>
            observer.adopted.template.content.querySelector("#native-standards-inner-late")
              ?.textContent === "created after adoption",
          nativeCreationObserver,
        ),
        "The authored inner-template state update did not create its new node",
      );

      await showNestedRowButton.evaluate((button) => {
        if (!(button instanceof HTMLElement))
          throw new TypeError("The observed control is not an HTML element");

        button.click();
      });
      await withFailureDeadline(
        page.waitForFunction(
          (observer) =>
            observer.adopted.template.content.querySelector("#native-standards-inner-row-e") !==
            null,
          nativeCreationObserver,
        ),
        "The public state update did not insert row E into the empty nested range",
      );
      nestedRowEAllocation = await nestedTable.evaluate((value, observer) => {
        const table = /** @type {HTMLTableElement} */ (value);
        const row = table.querySelector("#native-standards-inner-row-e");
        const rowA = table.querySelector("#native-standards-inner-row-a");
        const rowB = table.querySelector("#native-standards-inner-row-b");
        const contentDocument = observer.adopted.template.content.ownerDocument;
        const call = observer.calls.find(
          (candidate) =>
            candidate.result === row &&
            (candidate.method === "createElement" || candidate.method === "createElementNS"),
        );

        return {
          rowPresent: row instanceof HTMLTableRowElement,
          allocationObserved: call !== undefined,
          allocationReturnedFinalRow: call?.result === row,
          allocationMethod: call?.method,
          receiverMatchesContentDocument: call?.receiver === contentDocument,
          ownerDocumentMatchesContent: call?.ownerDocument === contentDocument,
          rowBetweenASiblingB:
            rowA !== null &&
            rowB !== null &&
            row?.parentNode === rowA.parentNode &&
            row?.parentNode === rowB.parentNode &&
            Boolean(rowA.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) &&
            Boolean(row.compareDocumentPosition(rowB) & Node.DOCUMENT_POSITION_FOLLOWING),
        };
      }, nativeCreationObserver);
      assert.deepEqual(nestedRowEAllocation, {
        rowPresent: true,
        allocationObserved: true,
        allocationReturnedFinalRow: true,
        allocationMethod: nestedRowEAllocation.allocationMethod,
        receiverMatchesContentDocument: true,
        ownerDocumentMatchesContent: true,
        rowBetweenASiblingB: true,
      });
      assert.ok(
        nestedRowEAllocation.allocationMethod === "createElement" ||
          nestedRowEAllocation.allocationMethod === "createElementNS",
      );

      await showEmptyParentRowButton.evaluate((button) => {
        if (!(button instanceof HTMLElement))
          throw new TypeError("The observed control is not an HTML element");

        button.click();
      });
      await withFailureDeadline(
        page.waitForFunction(
          (observer) =>
            observer.adopted.template.content.querySelector(
              "#native-standards-empty-parent-row",
            ) !== null,
          nativeCreationObserver,
        ),
        "The public state update did not insert row Q into its empty parent",
      );
      nestedEmptyParentRowAllocation = await nestedTable.evaluate((value, observer) => {
        const table = /** @type {HTMLTableElement} */ (value);
        const row = table.querySelector("#native-standards-empty-parent-row");
        const rowB = table.querySelector("#native-standards-inner-row-b");
        const groupA = table.querySelector("#native-standards-group-a");
        const contentDocument = observer.adopted.template.content.ownerDocument;
        const call = observer.calls.find(
          (candidate) =>
            candidate.result === row &&
            (candidate.method === "createElement" || candidate.method === "createElementNS"),
        );

        return {
          rowPresent: row instanceof HTMLTableRowElement,
          allocationObserved: call !== undefined,
          allocationReturnedFinalRow: call?.result === row,
          allocationMethod: call?.method,
          receiverMatchesContentDocument: call?.receiver === contentDocument,
          ownerDocumentMatchesContent: call?.ownerDocument === contentDocument,
          rowAfterSiblingBeforeExplicitGroup:
            rowB !== null &&
            groupA !== null &&
            row?.parentNode === rowB.parentNode &&
            Boolean(rowB.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING) &&
            Boolean(row.compareDocumentPosition(groupA) & Node.DOCUMENT_POSITION_FOLLOWING),
        };
      }, nativeCreationObserver);
      assert.deepEqual(nestedEmptyParentRowAllocation, {
        rowPresent: true,
        allocationObserved: true,
        allocationReturnedFinalRow: true,
        allocationMethod: nestedEmptyParentRowAllocation.allocationMethod,
        receiverMatchesContentDocument: true,
        ownerDocumentMatchesContent: true,
        rowAfterSiblingBeforeExplicitGroup: true,
      });
      assert.ok(
        nestedEmptyParentRowAllocation.allocationMethod === "createElement" ||
          nestedEmptyParentRowAllocation.allocationMethod === "createElementNS",
      );

      await hideNestedRowButton.evaluate((button) => {
        if (!(button instanceof HTMLElement))
          throw new TypeError("The observed control is not an HTML element");

        button.click();
      });
      await withFailureDeadline(
        page.waitForFunction(
          (observer) =>
            observer.adopted.template.content.querySelector("#native-standards-inner-row-e") ===
            null,
          nativeCreationObserver,
        ),
        "The public state update did not return E to its empty nested range",
      );
      await hideEmptyParentRowButton.evaluate((button) => {
        if (!(button instanceof HTMLElement))
          throw new TypeError("The observed control is not an HTML element");

        button.click();
      });
      await withFailureDeadline(
        page.waitForFunction(
          (observer) =>
            observer.adopted.template.content.querySelector(
              "#native-standards-empty-parent-row",
            ) === null,
          nativeCreationObserver,
        ),
        "The public state update did not return Q to its empty parent",
      );

      await reverseInnerGroupsButton.evaluate((button) => {
        if (!(button instanceof HTMLElement))
          throw new TypeError("The observed control is not an HTML element");

        button.click();
      });
      await withFailureDeadline(
        page.waitForFunction((watch) => {
          const groups = [...watch.table.tBodies];

          return (
            groups.length === 3 &&
            groups[0] === watch.proof.implicitBody &&
            groups[1] === watch.proof.groupB &&
            groups[2] === watch.proof.groupA
          );
        }, nestedTableGroupsWatch),
        "The keyed native table groups did not reverse across the group boundary",
      );

      innerNativeCreation = await nestedTemplateLate.evaluate((element, observer) => {
        const { adoptedDocument, template } = observer.adopted;
        const content = template.content;
        const node = [...(element?.childNodes ?? [])].find(
          (child) => child.nodeType === Node.TEXT_NODE,
        );
        const allocation = observer.calls.find(
          (call) => call.method === "createTextNode" && call.result === node,
        );

        return {
          nodePresent: node?.nodeType === Node.TEXT_NODE,
          value: node?.nodeValue,
          allocationObserved: allocation !== undefined,
          allocationReturnedFinalNode: allocation?.result === node,
          allocationReceiverMatchesContentDocument: allocation?.receiver === content?.ownerDocument,
          allocationOwnerDocumentMatchesContent:
            allocation?.ownerDocument === content?.ownerDocument,
          allAllocationsUseContentDocument:
            observer.calls.length > 0 &&
            observer.calls.every(
              (call) =>
                call.receiver === content?.ownerDocument &&
                call.ownerDocument === content?.ownerDocument,
            ),
          allocationCount: observer.calls.length,
          finalOwnerDocumentMatchesContent: node?.ownerDocument === content?.ownerDocument,
          contentIsInert: content?.ownerDocument !== adoptedDocument,
          methodsObserved: [...new Set(observer.calls.map((call) => call.method))].sort(),
        };
      }, nativeCreationObserver);
    } finally {
      await nativeCreationObserver.evaluate((observer) => observer.restore());
    }

    Object.assign(innerNativeCreation, {
      restored: await nativeCreationObserver.evaluate((observer) => observer.restored),
    });
    const { allocationCount, methodsObserved, ...innerNativeCreationEvidence } =
      innerNativeCreation;

    assert.deepEqual(innerNativeCreationEvidence, {
      nodePresent: true,
      value: "created after adoption",
      allocationObserved: true,
      allocationReturnedFinalNode: true,
      allocationReceiverMatchesContentDocument: true,
      allocationOwnerDocumentMatchesContent: true,
      allAllocationsUseContentDocument: true,
      finalOwnerDocumentMatchesContent: true,
      contentIsInert: true,
      restored: true,
    });
    assert.equal(Array.isArray(methodsObserved), true);
    assert.ok(Number.isSafeInteger(allocationCount));
    assert.ok(allocationCount > 0);
    assert.ok(methodsObserved.includes("createTextNode"));
    assert.ok(methodsObserved.includes(nestedRowEAllocation.allocationMethod));
    assert.ok(methodsObserved.includes(nestedEmptyParentRowAllocation.allocationMethod));

    nestedEmptyRangeTransitions = await nestedTableRangeProof.evaluate((proof) => {
      if (!proof.rowA || !proof.rowB) throw new Error("The retained nested table rows are missing");
      const table = proof.table;
      const rows = [...table.querySelectorAll("tr")];
      /** @param {Node | null | undefined} left @param {Node | null | undefined} right */
      const precedes = (left, right) => {
        if (left === null || right === null) return false;

        if (left === undefined || right === undefined)
          throw new TypeError("The observed range endpoint is undefined");

        return Boolean(left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING);
      };
      /** @param {{start: Node, end: Node} | undefined} range @param {Node | null | undefined} node */
      const containsNode = (range, node) =>
        range !== undefined && precedes(range.start, node) && precedes(node, range.end);
      /** @param {{start: Node, end: Node} | undefined} outer @param {{start: Node, end: Node} | undefined} inner */
      const containsRange = (outer, inner) =>
        outer !== undefined &&
        inner !== undefined &&
        precedes(outer.start, inner.start) &&
        precedes(inner.end, outer.end);
      /** @param {{start: Node, end: Node} | undefined} range */
      const isEmpty = (range) => !rows.some((row) => containsNode(range, row));
      /** @param {{start: Node, end: Node, parent: Node | null} | undefined} range */
      const retained = (range) =>
        range !== undefined &&
        table.contains(range.start) &&
        table.contains(range.end) &&
        range.start.parentNode === range.parent &&
        range.end.parentNode === range.parent &&
        Boolean(range.start.compareDocumentPosition(range.end) & Node.DOCUMENT_POSITION_FOLLOWING);

      return {
        rowERemoved: table.querySelector("#native-standards-inner-row-e") === null,
        rowQRemoved: table.querySelector("#native-standards-empty-parent-row") === null,
        eRangeRetainedAndEmpty: retained(proof.eRange) && isEmpty(proof.eRange),
        rRangeRetainsAAndNestedE:
          retained(proof.rRange) &&
          containsNode(proof.rRange, proof.rowA) &&
          containsRange(proof.rRange, proof.eRange) &&
          !containsNode(proof.rRange, proof.rowB),
        pRangeRetainsNestedQ: retained(proof.pRange) && containsRange(proof.pRange, proof.qRange),
        nonemptyAncestorRetainsRowBAndEmptyParent:
          retained(proof.nonemptyAncestorRange) &&
          containsNode(proof.nonemptyAncestorRange, proof.rowB) &&
          containsRange(proof.nonemptyAncestorRange, proof.pRange) &&
          containsRange(proof.nonemptyAncestorRange, proof.qRange) &&
          proof.pRange?.parent === proof.nonemptyAncestorRange.parent &&
          proof.qRange?.parent === proof.nonemptyAncestorRange.parent &&
          precedes(proof.pRange?.end, proof.nonemptyAncestorRange.end) &&
          precedes(proof.qRange?.end, proof.nonemptyAncestorRange.end),
        qRangeRetainedAndEmpty: retained(proof.qRange) && isEmpty(proof.qRange),
        rowAAndBShareOriginalImplicitBody:
          proof.rowA.parentNode === proof.rowB.parentNode &&
          proof.rowA.parentNode === proof.implicitBody,
        emptyParentStillBeforeBothExplicitGroups:
          precedes(proof.pRange?.end, proof.groupB) && precedes(proof.pRange?.end, proof.groupA),
      };
    });
    assert.deepEqual(nestedEmptyRangeTransitions, {
      rowERemoved: true,
      rowQRemoved: true,
      eRangeRetainedAndEmpty: true,
      rRangeRetainsAAndNestedE: true,
      pRangeRetainsNestedQ: true,
      nonemptyAncestorRetainsRowBAndEmptyParent: true,
      qRangeRetainedAndEmpty: true,
      rowAAndBShareOriginalImplicitBody: true,
      emptyParentStillBeforeBothExplicitGroups: true,
    });

    nestedTableAfterUpdate = await nestedTable.evaluate((value, before) => {
      const table = /** @type {HTMLTableElement} */ (value);
      const rows = [...table.querySelectorAll("tr")];
      const groups = [...table.tBodies];
      const markers = [];
      /** @type {Node[]} */
      const pending = [table];

      while (pending.length) {
        const node = pending.pop();

        if (!node) continue;

        if (node.nodeType === Node.COMMENT_NODE)
          markers.push({ node, value: node.nodeValue, parent: node.parentNode });

        for (let index = node.childNodes.length - 1; index >= 0; index--) {
          const child = node.childNodes.item(index);

          if (child) pending.push(child);
        }
      }

      const markersByNode = new Map(markers.map((marker) => [marker.node, marker]));

      return {
        tableRetained: table === before.table,
        groupsRetained:
          groups.length === before.groups.length &&
          before.groups.every((group) => groups.includes(group)),
        groupOrderReversed:
          groups.length === 3 &&
          groups[0] === before.groups[0] &&
          groups[1] === before.groupB &&
          groups[2] === before.groupA,
        rowsRetained:
          rows.length === before.rows.length &&
          before.rows.every(
            (row, index) =>
              rows.find((candidate) => candidate.id === before.rowIds[index]) === row &&
              row.parentNode === before.rowParents[index],
          ),
        sourceCountRetained:
          table.querySelector("#native-standards-inner-table-source-count")?.textContent ===
          before.sourceCount,
        markersRetained:
          markers.length === before.markers.length &&
          before.markers.every((marker) => {
            const current = markersByNode.get(marker.node);

            return (
              current?.value === marker.value &&
              current?.parent === marker.parent &&
              marker.node.parentNode === marker.parent &&
              marker.node.nodeValue === marker.value
            );
          }),
      };
    }, nestedTableSnapshot);
    assert.deepEqual(nestedTableAfterUpdate, {
      tableRetained: true,
      groupsRetained: true,
      groupOrderReversed: true,
      rowsRetained: true,
      sourceCountRetained: true,
      markersRetained: true,
    });

    const identities = {
      nativeRoot: await nativeRoot.evaluate(
        (element) => element === document.querySelector("#native-standards"),
      ),
      headTitle: await headTitle.evaluate(
        (element) => element === document.querySelector("#native-standards-title"),
      ),
      headStyle: await headStyle.evaluate(
        (element) => element === document.querySelector("#native-standards-style"),
      ),
      headScript: await headScript.evaluate(
        (element) => element === document.querySelector("#native-standards-json"),
      ),
      aria: await aria.evaluate(
        (element) => element === document.querySelector("#native-standards-aria"),
      ),
      label: await label.evaluate(
        (element) => element === document.querySelector("#native-standards-label"),
      ),
      output: await outputElement.evaluate(
        (element) => element === document.querySelector("#native-standards-output"),
      ),
      textContent: await textContent.evaluate(
        (element) => element === document.querySelector("#native-standards-text-content"),
      ),
      svg: await svg.evaluate(
        (element) => element === document.querySelector("#native-standards-svg"),
      ),
      svgTitle: await svgTitle.evaluate(
        (element) => element === document.querySelector("#native-standards-svg-title"),
      ),
      textarea: await textarea.evaluate(
        (element) => element === document.querySelector("#native-standards-textarea"),
      ),
      explicitTable: await explicitTable.evaluate(
        (element) => element === document.querySelector("#native-standards-explicit-table"),
      ),
      explicitBody: await explicitBody.evaluate(
        (element) => element === document.querySelector("#native-standards-explicit-body"),
      ),
      explicitRow: await explicitRow.evaluate(
        (element) => element === document.querySelector("#native-standards-explicit-row"),
      ),
      impliedTable: await impliedTable.evaluate(
        (element) => element === document.querySelector("#native-standards-implied-table"),
      ),
      impliedBody: await impliedBody.evaluate(
        (element) =>
          element === document.querySelector("#native-standards-implied-row")?.parentElement,
      ),
      impliedRow: await impliedRow.evaluate(
        (element) => element === document.querySelector("#native-standards-implied-row"),
      ),
    };

    assert.ok(Object.values(identities).every(Boolean));

    const ariaValues = await aria.evaluate((element) => ({
      hidden: element.getAttribute("aria-hidden"),
      busy: element.getAttribute("aria-busy"),
      labelPresent: element.hasAttribute("aria-label"),
    }));

    assert.deepEqual(ariaValues, { hidden: "false", busy: "true", labelPresent: false });

    const labelValues = await label.evaluate((element) => {
      if (!(element instanceof HTMLLabelElement))
        throw new TypeError("The native standards label is not an HTML label");

      return {
        for: element.getAttribute("for"),
        htmlFor: element.htmlFor,
      };
    });

    assert.deepEqual(labelValues, {
      for: "native-standards-input",
      htmlFor: "native-standards-input",
    });

    const outputValues = await outputElement.evaluate((element) => ({
      for: element.getAttribute("for"),
      htmlFor: /** @type {HTMLOutputElement} */ (element).htmlFor.value,
    }));

    assert.deepEqual(outputValues, {
      for: "native-standards-input",
      htmlFor: "native-standards-input",
    });

    await page.locator("#native-standards-clear-metadata-title").click();
    await page.waitForFunction(() => {
      const reactive = Array.from(
        document.querySelectorAll('meta[name="native-managed-activation-reactive"]'),
        (element) => element.getAttribute("content"),
      );

      return (
        document.title === "Authored prefix:Progressive <route> & adoption" &&
        document.querySelector("#native-standards-shared-state")?.textContent === "withdrawn" &&
        JSON.stringify(reactive) === JSON.stringify(["first: withdrawn", "second: withdrawn"])
      );
    });
    const titleText = await headTitle.textContent();

    assert.equal(titleText, "Authored prefix:Progressive <route> & adoption");
    assert.equal(await page.title(), titleText);

    const callbackRunsAfterWithdrawal = await page.evaluate(() =>
      Reflect.get(window, "__hesperiaNativeMetadataCallbackRuns"),
    );
    const conditionalCallbackRunsAfterWithdrawal = await page.evaluate(() =>
      Reflect.get(window, "__hesperiaNativeConditionalMetadataCallbackRuns"),
    );
    const activationCallbackRunsAfterWithdrawal = await page.evaluate(() =>
      Reflect.get(window, "__hesperiaNativeActivationMetadataCallbackRuns"),
    );
    const metadataArgumentEvaluationsAfterWithdrawal = await page.evaluate(() =>
      Reflect.get(window, "__hesperiaNativeMetadataArgumentEvaluations"),
    );

    await page.locator("#native-standards-read-metadata-count").click();
    await page.waitForFunction(
      () => document.querySelector("#native-standards-metadata-count")?.textContent === "2",
    );
    const titleAnchorRetainedAfterWithdrawal = await headTitle.evaluate(
      (title, anchor) => title.firstChild === anchor,
      headTitleTextNode,
    );
    const announcementsAfterTitleWithdrawal = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll('[role="status"][aria-live="polite"]'),
        (region) => region.textContent,
      ),
    );

    assert.deepEqual(announcementsAfterTitleWithdrawal, managedHeadAfterUpdate.announcements);
    assert.equal(callbackRunsAfterWithdrawal, 2);
    assert.equal(conditionalCallbackRunsAfterWithdrawal, 0);
    assert.equal(activationCallbackRunsAfterWithdrawal, 4);
    assert.equal(metadataArgumentEvaluationsAfterWithdrawal, 0);
    assert.equal(titleAnchorRetainedAfterWithdrawal, true);

    const styleText = await headStyle.textContent();

    assert.equal(styleText, "#native-standards { --source: <style>&native; }");

    const jsonText = await headScript.textContent();

    assert.equal(await headScript.getAttribute("type"), "application/json");
    assert.equal(jsonText, '{"payload":"<script>&native"}');

    const textareaText = await textarea.textContent();

    assert.equal(textareaText, "\n<initial>&tail");

    const rowParents = await page.evaluate(() => ({
      explicit: document.querySelector("#native-standards-explicit-row")?.parentElement?.tagName,
      implied: document.querySelector("#native-standards-implied-row")?.parentElement?.tagName,
    }));

    assert.deepEqual(rowParents, { explicit: "TBODY", implied: "TBODY" });

    const svgNamespace = await svg.evaluate((element) => element.namespaceURI);
    const svgClass = await svg.evaluate((element) => element.getAttribute("class"));
    const svgTitleText = await svgTitle.textContent();

    assert.equal(svgNamespace, "http://www.w3.org/2000/svg");
    assert.equal(svgClass, "native-svg-class");
    assert.equal(svgTitleText, "SVG <title> & marker");
    assert.equal(requestCount, 1);
    assert.deepEqual(errors, []);

    emit("native-standards-claimed", {
      browser: browserName,
      nativeTableRangeCount,
      nativeTablePlacementMutationCount,
      nativeTableRangesRetained,
      nativeTableIdentities,
      nativeTableInputBefore: nativeTableInputBefore,
      nativeTableInputAfter,
      documentStatus: response.status(),
      entryURL: selectedEntryURL,
      entryRequestCount: requestCount,
      rangeMarkerCount,
      rangeKinds,
      templateContentRangeCount,
      stableRangesRetained,
      scalarChildrenHaveNoMarkers,
      preclaimText,
      postclaimText,
      textContentAttribute: await textContent.getAttribute("textcontent"),
      afterUpdate,
      nativeHeadBeforeClaim,
      callbackRunsAfterClaim,
      conditionalCallbackRunsAfterClaim,
      activationCallbackRunsAfterClaim,
      metadataArgumentEvaluationsAfterClaim,
      callbackRunsAfterUpdate,
      conditionalCallbackRunsAfterUpdate,
      activationCallbackRunsAfterUpdate,
      metadataArgumentEvaluationsAfterUpdate,
      callbackRunsAfterWithdrawal,
      conditionalCallbackRunsAfterWithdrawal,
      activationCallbackRunsAfterWithdrawal,
      metadataArgumentEvaluationsAfterWithdrawal,
      titleAnchorRetainedAfterWithdrawal,
      announcementsAfterTitleWithdrawal,
      managedHeadAfterUpdate,
      managedNodeIdentityAfterUpdate,
      templateValues,
      templateIdentities,
      innerTemplateAdoption,
      innerNativeCreation,
      nestedTableRangeInitial,
      nestedRowEAllocation,
      nestedEmptyParentRowAllocation,
      nestedEmptyRangeTransitions,
      nestedTableAfterUpdate,
      identities,
      aria: ariaValues,
      label: labelValues,
      output: outputValues,
      title: titleText,
      styleText,
      jsonText,
      textareaText,
      rowParents,
      svgNamespace,
      svgClass,
      svgTitleText,
    });
  } finally {
    releaseEntry();

    try {
      await page.unroute(entryURL, entryGate);
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }
}

/** @param {import("playwright").Page} page @param {string} [expectedOwnMarker] */
async function readRouteDataView(page, expectedOwnMarker) {
  if (expectedOwnMarker === undefined) {
    await page.locator("#read-route-data").click();
    await page.locator("#read-layout-route-data").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#route-data-observation")?.getAttribute("data-checked") ===
          "true" &&
        document.querySelector("#layout-route-data-observation")?.getAttribute("data-checked") ===
          "true",
    );
  } else {
    await page.waitForFunction((expectedMarker) => {
      const pageReader = document.querySelector("#read-route-data");
      const layoutReader = document.querySelector("#read-layout-route-data");

      if (
        !(pageReader instanceof HTMLButtonElement) ||
        !(layoutReader instanceof HTMLButtonElement)
      )
        return false;

      pageReader.click();
      layoutReader.click();

      const pageObservation = document.querySelector("#route-data-observation");
      const layoutObservation = document.querySelector("#layout-route-data-observation");

      if (!pageObservation || !layoutObservation) return false;

      return (
        pageObservation.getAttribute("data-checked") === "true" &&
        pageObservation.getAttribute("data-own-marker") === expectedMarker &&
        layoutObservation.getAttribute("data-checked") === "true" &&
        layoutObservation.getAttribute("data-own-marker") === expectedMarker
      );
    }, expectedOwnMarker);
  }

  return page.evaluate(() => {
    /** @param {string} selector */
    const read = (selector) => {
      const element = document.querySelector(selector);

      if (!element) throw new Error("The retained route-data observation is missing: " + selector);

      return {
        rootReaderIdentity: element.getAttribute("data-root-reader-identity"),
        ownReaderIdentity: element.getAttribute("data-own-reader-identity"),
        rootMarker: element.getAttribute("data-root-marker"),
        rootUnused: element.getAttribute("data-root-unused"),
        rootUndefinedMember: element.getAttribute("data-root-undefined-member"),
        rootCycle: element.getAttribute("data-root-cycle"),
        ownAvailable: element.getAttribute("data-own-available"),
        ownMarker: element.getAttribute("data-own-marker"),
        ownUnused: element.getAttribute("data-own-unused"),
        ownUndefinedMember: element.getAttribute("data-own-undefined-member"),
        sharedAlias: element.getAttribute("data-shared-alias"),
      };
    };
    const localState = document.querySelector("#route-data-local-state");

    if (!localState) throw new Error("The retained route-data local state is missing");

    return {
      page: read("#route-data-observation"),
      layout: read("#layout-route-data-observation"),
      localStateCount: localState.textContent?.trim(),
    };
  });
}

/** @param {import("playwright").Page} page @param {string} applicationUrl @param {string} mode @param {string[]} errors */
async function verifyRouteOutcomeView(page, applicationUrl, mode, errors) {
  const notFound = mode === "not-found";
  const url = notFound
    ? new URL("pending/route-outcome/extra?mode=not-found&term=kept", applicationUrl)
    : new URL(
        "pending/route-outcome?mode=" +
          encodeURIComponent(mode) +
          "&term=kept" +
          (mode === "nearest" ? "&root=undefined" : ""),
        applicationUrl,
      );
  const response = await page.goto(url.href, { waitUntil: "load" });

  assert.ok(response, "The route outcome document response is missing");
  assert.equal(response.status(), notFound ? 404 : 500);
  assert.equal(await response.finished(), null);
  assert.equal(
    await page.evaluate(() => location.pathname + location.search),
    url.pathname + url.search,
  );

  const rootLayoutCount = await page.locator("#outcome-root-layout").count();
  const childLayoutCount = await page.locator("#pending-layout").count();
  const childErrorCount = await page.locator("#outcome-child-error").count();
  const pendingErrorCount = await page.locator("#outcome-pending-error").count();
  const rootErrorCount = await page.locator("#outcome-root-error").count();
  const notFoundCount = await page.locator("#outcome-not-found").count();

  if (mode === "nearest") {
    assert.equal(rootLayoutCount, 1);
    assert.equal(childLayoutCount, 0);
    assert.equal(childErrorCount, 1);
    assert.equal(pendingErrorCount, 0);
    assert.equal(rootErrorCount, 0);
  } else if (mode === "empty") {
    assert.equal(rootLayoutCount, 1);
    assert.equal(childLayoutCount, 0);
    assert.equal(childErrorCount, 0);
    assert.equal(pendingErrorCount, 0);
    assert.equal(rootErrorCount, 0);
  } else if (mode === "outer") {
    assert.equal(rootLayoutCount, 1);
    assert.equal(childLayoutCount, 0);
    assert.equal(childErrorCount, 0);
    assert.equal(pendingErrorCount, 1);
    assert.equal(rootErrorCount, 0);
  } else if (mode === "default") {
    assert.equal(rootLayoutCount, 0);
    assert.equal(childLayoutCount, 0);
    assert.equal(childErrorCount, 0);
    assert.equal(pendingErrorCount, 0);
    assert.equal(rootErrorCount, 1);
  } else {
    assert.equal(rootLayoutCount, 1);
    assert.equal(childLayoutCount, 1);
    assert.equal(childErrorCount, 0);
    assert.equal(pendingErrorCount, 0);
    assert.equal(rootErrorCount, 0);
    assert.equal(notFoundCount, 1);
    assert.equal(
      await page.locator("#outcome-not-found").getAttribute("data-route-param"),
      "route-outcome",
    );
  }

  const metadataHead = await page.evaluate(() => ({
    title: document.title,
    selectedErrorMeta:
      document.querySelector('meta[name="route-outcome-selection"]')?.getAttribute("content") ??
      null,
    selectedErrorMetaCount: document.querySelectorAll('meta[name="route-outcome-selection"]')
      .length,
    pageMeta:
      document.querySelector('meta[name="pending-page-owner"]')?.getAttribute("content") ?? null,
  }));

  if (mode === "nearest") {
    assert.deepEqual(metadataHead, {
      title: "Route outcome child Error: route-outcome | kept",
      selectedErrorMeta: "child-error",
      selectedErrorMetaCount: 1,
      pageMeta: null,
    });
  } else {
    assert.equal(metadataHead.selectedErrorMetaCount, 0);
  }

  let observation;

  if (mode !== "empty") {
    await page.locator("#outcome-read").click();
    await page.waitForFunction(
      () => document.querySelector("#outcome-observation")?.getAttribute("data-checked") === "true",
    );
    observation = await page.locator("#outcome-observation").evaluate((element) => ({
      rootPresent: element.getAttribute("data-root-present"),
      rootReaderIdentity: element.getAttribute("data-root-reader-identity"),
      rootWholeUndefined: element.getAttribute("data-root-whole-undefined"),
      ownPresent: element.getAttribute("data-own-present"),
      ownReaderIdentity: element.getAttribute("data-own-reader-identity"),
      ownMarker: element.getAttribute("data-own-marker"),
      sharedAlias: element.getAttribute("data-shared-alias"),
      routeParam: element.getAttribute("data-route-param"),
      term: element.getAttribute("data-term"),
    }));
    assert.equal(observation.rootPresent, "true");
    assert.equal(observation.rootReaderIdentity, "true");
    assert.equal(observation.term, "kept");
  }

  if (mode === "nearest") {
    assert.deepEqual(observation, {
      rootPresent: "true",
      rootReaderIdentity: "true",
      rootWholeUndefined: "true",
      ownPresent: "false",
      ownReaderIdentity: "false",
      ownMarker: "missing",
      sharedAlias: "false",
      routeParam: "route-outcome",
      term: "kept",
    });
  } else if (mode === "outer" || mode === "default") {
    const checkedObservation = /** @type {NonNullable<typeof observation>} */ (observation);

    assert.equal(checkedObservation.rootPresent, "true");
    assert.equal(checkedObservation.rootReaderIdentity, "true");
    assert.equal(checkedObservation.rootWholeUndefined, "false");
    assert.equal(checkedObservation.term, "kept");
  } else if (mode === "not-found") {
    assert.deepEqual(observation, {
      rootPresent: "true",
      rootReaderIdentity: "true",
      rootWholeUndefined: "false",
      ownPresent: "true",
      ownReaderIdentity: "true",
      ownMarker: "route-outcome-own",
      sharedAlias: "true",
      routeParam: "route-outcome",
      term: "kept",
    });
  }

  assert.deepEqual(errors, []);
  emit("route-outcome-observed", {
    mode,
    status: response.status(),
    rootLayoutCount,
    childLayoutCount,
    childErrorCount,
    pendingErrorCount,
    rootErrorCount,
    notFoundCount,
    metadataHead,
    observation,
  });
}

/** @param {string} body @param {"declaration" | "boundary" | "query"} refusal */
function rewriteRouteOutcomeShell(body, refusal) {
  const framePattern =
    /(<script type="application\/json" data-hesperia-progressive-frame="0" data-hesperia-progressive-response="[^"]+">)([\s\S]*?)(<\/script>)/u;
  const match = framePattern.exec(body);

  assert.ok(match, "The intercepted route outcome has no actual progressive shell frame");
  const frame = JSON.parse(match[2]);

  assert.equal(frame.kind, "shell");
  const graph = frame.graphDelta;

  assert.equal(graph.objectStart, 0);

  /** @param {{type?: unknown, value: number} | null | undefined} token @returns {unknown} */
  const graphRecord = (token) => {
    assert.equal(token?.type, "reference");
    const index = /** @type {{value: number}} */ (token).value - graph.objectStart;

    assert.ok(Number.isSafeInteger(index) && index >= 0 && index < graph.objects.length);
    const record = graph.objects[index];

    assert.ok(record && typeof record === "object");
    return record;
  };
  /** @param {{properties?: unknown} | null | undefined} record @param {string} key */
  const graphField = (record, key) => {
    assert.ok(record && typeof record === "object" && Array.isArray(record.properties));
    const property = /** @type {{key: unknown, value?: unknown}[]} */ (record.properties).find(
      (entry) => entry.key === key,
    );

    assert.ok(property, "The progressive route graph omitted " + key);
    return property;
  };
  /** @param {unknown} record @param {string} key @returns {unknown} */
  const graphValue = (record, key) => {
    const token = graphField(/** @type {{properties?: unknown}} */ (record), key).value;

    return token &&
      typeof token === "object" &&
      /** @type {{type?: unknown}} */ (token).type === "reference"
      ? graphRecord(/** @type {{type?: unknown, value: number}} */ (token))
      : token;
  };
  /** @param {unknown} record @returns {unknown[]} */
  const graphArrayItems = (record) =>
    /** @type {{properties: {key: unknown, value?: unknown}[]}} */ (record).properties
      .filter((property) => /^(0|[1-9][0-9]*)$/u.test(/** @type {string} */ (property.key)))
      .sort((left, right) => Number(left.key) - Number(right.key))
      .map((property) => {
        const token = property.value;

        return token &&
          typeof token === "object" &&
          /** @type {{type?: unknown}} */ (token).type === "reference"
          ? graphRecord(/** @type {{type?: unknown, value: number}} */ (token))
          : token;
      });

  const envelope = graphRecord(graph.root);
  const routeRoot = graphValue(envelope, "root");
  const routeRows = graphArrayItems(graphValue(routeRoot, "routeNodes"));
  const selectedError = routeRows.find((row) => graphValue(row, "role") === "error");

  assert.ok(selectedError, "The route outcome shell has no actual selected error declaration");
  assert.equal(routeRows.filter((row) => graphValue(row, "role") === "error").length, 1);

  if (refusal === "declaration") {
    graphField(selectedError, "routeNodeId").value = "/";
  } else if (refusal === "boundary") {
    const parentOwner = graphField(selectedError, "parentOwnerId").value;

    assert.equal(typeof parentOwner, "string");
    graphField(selectedError, "errorBoundaryOwnerId").value = parentOwner;
  } else if (refusal === "query") {
    const request = graphValue(routeRoot, "request");

    graphField(/** @type {{properties?: unknown}} */ (request), "querySearch").value =
      "?mode=nearest&term=crossed&root=undefined";
  } else {
    throw new Error("Unknown route outcome refusal: " + refusal);
  }

  return (
    body.slice(0, match.index) +
    match[1] +
    JSON.stringify(frame) +
    match[3] +
    body.slice(match.index + match[0].length)
  );
}

/** @param {import("playwright").Page} page @param {string} applicationUrl @param {"declaration" | "boundary" | "query"} refusal @param {string[]} errors */
async function verifyRouteOutcomeRefusal(page, applicationUrl, refusal, errors) {
  const url = new URL(
    "pending/route-outcome?mode=nearest&term=kept&root=undefined",
    applicationUrl,
  );
  const expectedMessages = {
    declaration: "The selected terminal error is not a checked composition declaration",
    boundary: "A progressive Owner has another actual parent",
    query: "The progressive shell graph does not match its admitted request identity",
  };
  const errorCount = errors.length;
  const reportedFailure = withFailureDeadline(
    new Promise((resolve) => page.once("pageerror", (error) => resolve(error.message))),
    "The actual route resume consumer accepted a crossed " + refusal + " authority",
  );
  /** @param {import("playwright").Route} route */
  const handler = async (route) => {
    const response = await route.fetch();
    const body = rewriteRouteOutcomeShell(await response.text(), refusal);
    const headers = { ...response.headers() };

    delete headers["content-encoding"];
    delete headers["content-length"];
    delete headers["transfer-encoding"];
    headers["content-length"] = String(Buffer.byteLength(body));
    await route.fulfill({ response, body, headers });
  };

  await page.route(url.href, handler);
  let response;

  try {
    response = await page.goto(url.href, { waitUntil: "load" });
  } finally {
    await page.unroute(url.href, handler);
  }

  assert.ok(response, "The crossed route authority response is missing");
  assert.equal(response.status(), 500);
  assert.equal(await response.finished(), null);
  const message = await reportedFailure;

  assert.equal(message, expectedMessages[refusal]);
  assert.equal(errors.length, errorCount + 1);
  assert.equal(errors.at(-1), message);
  errors.splice(errorCount, 1);
  const pageUrl = await page.evaluate(() => location.pathname + location.search);

  assert.equal(pageUrl, url.pathname + url.search);
  const errorsBeforeRead = errors.length;

  await page.locator("#outcome-read").click();
  assert.equal(await page.locator("#outcome-observation").getAttribute("data-checked"), "false");
  assert.equal(errors.length, errorsBeforeRead);
  emit("route-outcome-refused", { refusal, status: response.status(), message, pageUrl });
}

/** @param {import("playwright").Page} page @param {string} applicationUrl @param {string[]} errors */
async function verifyRouteOutcomePageRefresh(page, applicationUrl, errors) {
  await waitForCommand("route-outcome-refresh-page");

  const initialError = await page.locator("#outcome-child-error").elementHandle();
  const initialLayout = await page.locator("#outcome-root-layout").elementHandle();
  const initialNavigation = await page.locator("nav").elementHandle();
  const initialErrorMetadataNode = await page
    .locator('meta[name="route-outcome-selection"]')
    .elementHandle();
  const titleElement = await page.locator("#native-standards-title").elementHandle();
  const initialTitleTextAnchor = titleElement
    ? await titleElement.evaluateHandle((node) => node.firstChild)
    : undefined;

  assert.ok(initialError, "The selected child Error view is missing before refresh");
  assert.ok(initialLayout, "The selected Error route has no actual retained layout");
  assert.ok(initialNavigation, "The Error route has no actual application navigation");
  assert.ok(initialErrorMetadataNode, "The selected Error metadata row is missing");
  assert.ok(titleElement, "The actual authored root title sink is missing");
  assert.equal(await page.title(), "Route outcome child Error: route-outcome | kept");
  await page.locator("#route-outcome-local-state").click();

  const localStateCount = (await page.locator("#route-outcome-local-state").textContent())?.trim();
  const target = new URL("pending/route-outcome?mode=page&term=kept", applicationUrl).href;
  const dataRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());

    return (
      url.href === target &&
      request.headers()["accept"] === "application/vnd.hesperia.route-data+json;version=1"
    );
  });
  const dataResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());

    return (
      url.href === target &&
      response.request().headers()["accept"] ===
        "application/vnd.hesperia.route-data+json;version=1"
    );
  });

  await page.evaluate(() => {
    /** @type {string[]} */
    const events = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        const target =
          record.target instanceof Element ? record.target : record.target.parentElement;

        if (!target) continue;
        if (target.closest("title")) events.push("title");
        if (target.closest('[role="status"][aria-live="polite"]')) events.push("announcement");
      }
    });

    observer.observe(document, { subtree: true, childList: true, characterData: true });
    Reflect.set(window, "__hesperiaRouteMetadataPresentationTrace", { events, observer });
  });

  await page.locator("#route-outcome-page-link").click();
  await page.waitForURL((url) => url.href === target);
  await withFailureDeadline(
    dataRequest,
    "The Error-to-Page same-program navigation did not issue its real route-data Fetch",
  );

  await page.locator("#outcome-read").click();
  const staleObservation = await page.locator("#outcome-observation").evaluate((element) => ({
    rootPresent: element.getAttribute("data-root-present"),
    rootReaderIdentity: element.getAttribute("data-root-reader-identity"),
    rootWholeUndefined: element.getAttribute("data-root-whole-undefined"),
    ownPresent: element.getAttribute("data-own-present"),
    ownReaderIdentity: element.getAttribute("data-own-reader-identity"),
    ownMarker: element.getAttribute("data-own-marker"),
    sharedAlias: element.getAttribute("data-shared-alias"),
    routeParam: element.getAttribute("data-route-param"),
    term: element.getAttribute("data-term"),
  }));
  const staleIdentity = await Promise.all([
    initialError.evaluate(
      (node) => node === document.querySelector("#outcome-child-error") && node.isConnected,
    ),
    initialLayout.evaluate(
      (node) => node === document.querySelector("#outcome-root-layout") && node.isConnected,
    ),
    initialNavigation.evaluate(
      (node) => node === document.querySelector("nav") && node.isConnected,
    ),
  ]);
  const stalePageCount = await page.locator("#pending-result").count();
  const staleMetadata = await page.evaluate(() => ({
    title: document.title,
    selectedErrorMeta:
      document.querySelector('meta[name="route-outcome-selection"]')?.getAttribute("content") ??
      null,
    pageMeta:
      document.querySelector('meta[name="pending-page-owner"]')?.getAttribute("content") ?? null,
  }));

  assert.deepEqual(staleMetadata, {
    title: "Route outcome child Error: route-outcome | kept",
    selectedErrorMeta: "child-error",
    pageMeta: null,
  });
  assert.deepEqual(staleIdentity, [true, true, true]);
  assert.equal(stalePageCount, 0);
  assert.equal(staleObservation.rootPresent, "true");
  assert.equal(staleObservation.rootReaderIdentity, "true");
  assert.equal(staleObservation.rootWholeUndefined, "true");
  assert.equal(staleObservation.ownPresent, "false");
  assert.equal(staleObservation.ownMarker, "missing");
  assert.equal(localStateCount, "1");
  emit("route-outcome-refresh-stale", {
    url: page.url(),
    sameErrorNode: staleIdentity[0],
    errorConnected: staleIdentity[0],
    sameLayoutNode: staleIdentity[1],
    sameNavigationNode: staleIdentity[2],
    pageCount: stalePageCount,
    metadata: staleMetadata,
    localStateCount,
    ...staleObservation,
    rootWholeUndefined: staleObservation.rootWholeUndefined === "true",
    ownPresent: false,
    observation: staleObservation,
  });

  const response = await withFailureDeadline(
    dataResponse,
    "The Error-to-Page route-data Fetch did not complete",
  );

  assert.equal(response.status(), 200);
  assert.equal(
    response.headers()["content-type"],
    "application/vnd.hesperia.route-data+json;version=1",
  );
  assert.equal(await response.finished(), null);
  await waitForCommand("inspect-route-outcome-page-metadata-pending");
  const pendingPageMetadata = await page.evaluate(() => ({
    title: document.title,
    loadingCount: document.querySelectorAll("#pending-loading").length,
    pageCount: document.querySelectorAll("#pending-result").length,
    layoutMeta:
      document.querySelector('meta[name="pending-layout-owner"]')?.getAttribute("content") ?? null,
    pageMeta:
      document.querySelector('meta[name="pending-page-owner"]')?.getAttribute("content") ?? null,
    errorMeta:
      document.querySelector('meta[name="route-outcome-selection"]')?.getAttribute("content") ??
      null,
    layoutLinkCount: document.querySelectorAll('link[href="/pending/layout.json"]').length,
    pageLinkCount: document.querySelectorAll('link[href="/pending/route-outcome.json"]').length,
    announcements: Array.from(
      document.querySelectorAll('[role="status"][aria-live="polite"]'),
      (region) => region.textContent,
    ),
  }));

  assert.deepEqual(pendingPageMetadata, {
    title: "Pending layout <route> & waiting",
    loadingCount: 1,
    pageCount: 0,
    layoutMeta: "route-outcome",
    pageMeta: null,
    errorMeta: null,
    layoutLinkCount: 1,
    pageLinkCount: 0,
    announcements: ["Pending layout <route> & waiting"],
  });
  const layoutMetadataNode = await page
    .locator('meta[name="pending-layout-owner"]')
    .elementHandle();

  assert.ok(layoutMetadataNode, "The selected layout metadata row is missing");
  emit("route-outcome-page-metadata-pending", pendingPageMetadata);
  await waitForCommand("release-route-outcome-page-query");

  await page.locator("#pending-result").waitFor({ timeout: 20_000 });
  await withFailureDeadline(
    page.waitForFunction(
      () =>
        document.title === "Pending Page: route-outcome | kept" &&
        document.querySelector('meta[name="pending-page-owner"]')?.getAttribute("content") ===
          "route-outcome" &&
        document.querySelector('meta[name="route-outcome-selection"]') === null,
    ),
    "The completed Page metadata did not replace the selected Error head",
  );

  const pageMetadataNode = await page.locator('meta[name="pending-page-owner"]').elementHandle();
  const pageMetadataLink = await page
    .locator('link[href="/pending/route-outcome.json"]')
    .elementHandle();
  const sameTitleTextAnchorDuringPage = initialTitleTextAnchor
    ? await titleElement.evaluate(
        (node, anchor) => node.firstChild === anchor,
        initialTitleTextAnchor,
      )
    : false;

  assert.equal(sameTitleTextAnchorDuringPage, true);
  const sameLayoutMetadataNodeAfterPage = await layoutMetadataNode.evaluate(
    (node) =>
      node === document.querySelector('meta[name="pending-layout-owner"]') && node.isConnected,
  );

  assert.equal(sameLayoutMetadataNodeAfterPage, true);
  assert.ok(pageMetadataNode, "The completed Page metadata row is missing");
  assert.ok(pageMetadataLink, "The completed Page metadata Link row is missing");
  const presentationOrder = await page.evaluate(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const trace = Reflect.get(window, "__hesperiaRouteMetadataPresentationTrace");

    if (!trace) return [];
    trace.observer.disconnect();
    return [...trace.events];
  });
  const titleMutationIndex = presentationOrder.indexOf("title");
  const announcementMutationIndex = presentationOrder.indexOf("announcement");

  assert.ok(titleMutationIndex >= 0, "The terminal route title did not change during presentation");
  assert.ok(
    announcementMutationIndex >= 0,
    "The terminal route did not announce its selected Page title",
  );
  assert.ok(
    titleMutationIndex < announcementMutationIndex,
    "The selected route title must be written before its live announcement",
  );
  assert.equal(
    presentationOrder.filter((entry) => entry === "announcement").length,
    1,
    "The late Page metadata update must not repeat the route announcement",
  );
  const announcementsAfterPageMetadata = await page.evaluate(() =>
    Array.from(
      document.querySelectorAll('[role="status"][aria-live="polite"]'),
      (region) => region.textContent,
    ),
  );

  assert.deepEqual(announcementsAfterPageMetadata, pendingPageMetadata.announcements);

  const routeData = await readRouteDataView(page, "route-outcome-page");
  const pageCount = await page.locator("#pending-result").count();
  const layoutCount = await page.locator("#pending-layout").count();
  const childErrorCount = await page.locator("#outcome-child-error").count();
  const pendingErrorCount = await page.locator("#outcome-pending-error").count();
  const rootErrorCount = await page.locator("#outcome-root-error").count();

  assert.equal(pageCount, 1);
  assert.equal(layoutCount, 1);
  assert.equal(childErrorCount, 0);
  assert.equal(pendingErrorCount, 0);
  assert.equal(rootErrorCount, 0);
  assert.equal(routeData.page.rootReaderIdentity, "true");
  assert.equal(routeData.page.ownReaderIdentity, "true");
  assert.equal(routeData.page.ownAvailable, "true");
  assert.equal(routeData.page.rootMarker, "route-data-root");
  assert.equal(routeData.page.ownMarker, "route-outcome-page");
  assert.equal(routeData.page.sharedAlias, "true");
  assert.deepEqual(routeData.layout, routeData.page);
  assert.deepEqual(errors, []);

  emit("route-outcome-observed", {
    mode: "page",
    status: response.status(),
    contentType: response.headers()["content-type"],
    url: page.url(),
    rootLayoutCount: 1,
    childLayoutCount: layoutCount,
    childErrorCount,
    pendingErrorCount,
    rootErrorCount,
    notFoundCount: 0,
    pageCount,
    layoutCount,
    errorCount: childErrorCount + pendingErrorCount + rootErrorCount,
    pageValue: (await page.locator("#pending-value").textContent())?.trim(),
    localStateCount: routeData.localStateCount,
    metadata: {
      title: await page.title(),
      selectedErrorMetaCount: await page.locator('meta[name="route-outcome-selection"]').count(),
      layoutMeta: await layoutMetadataNode.getAttribute("content"),
      layoutMetaCount: await page.locator('meta[name="pending-layout-owner"]').count(),
      sameLayoutMetadataNodeAfterPage,
      pageMeta: await pageMetadataNode.getAttribute("content"),
      pageLink: await pageMetadataLink.getAttribute("href"),
      sameTitleTextAnchorDuringPage,
      announcements: announcementsAfterPageMetadata,
      presentationOrder,
    },
    page: routeData.page,
    layout: routeData.layout,
  });

  await page.locator("#pending-layout-metadata-update").click();
  await withFailureDeadline(
    page.waitForFunction(
      () =>
        document.querySelector('meta[name="pending-layout-owner"]')?.getAttribute("content") ===
        "route-outcome-updated",
    ),
    "The retained layout metadata source stopped updating after the Page source joined",
  );
  const layoutMetadataUpdate = {
    title: await page.title(),
    layoutMeta: await layoutMetadataNode.getAttribute("content"),
    layoutMetaCount: await page.locator('meta[name="pending-layout-owner"]').count(),
    pageMeta: await pageMetadataNode.getAttribute("content"),
    pageMetaCount: await page.locator('meta[name="pending-page-owner"]').count(),
    pageLink: await pageMetadataLink.getAttribute("href"),
    pageLinkCount: await page.locator('link[href="/pending/route-outcome.json"]').count(),
    sameLayoutMetadataNode: await layoutMetadataNode.evaluate(
      (node) =>
        node === document.querySelector('meta[name="pending-layout-owner"]') && node.isConnected,
    ),
    samePageMetadataNode: await pageMetadataNode.evaluate(
      (node) =>
        node === document.querySelector('meta[name="pending-page-owner"]') && node.isConnected,
    ),
    samePageMetadataLink: await pageMetadataLink.evaluate(
      (node) =>
        node === document.querySelector('link[href="/pending/route-outcome.json"]') &&
        node.isConnected,
    ),
  };

  assert.deepEqual(layoutMetadataUpdate, {
    title: "Pending Page: route-outcome | kept",
    layoutMeta: "route-outcome-updated",
    layoutMetaCount: 1,
    pageMeta: "route-outcome",
    pageMetaCount: 1,
    pageLink: "/pending/route-outcome.json",
    pageLinkCount: 1,
    sameLayoutMetadataNode: true,
    samePageMetadataNode: true,
    samePageMetadataLink: true,
  });

  await page.locator("#pending-metadata-update").click();
  await withFailureDeadline(
    page.waitForFunction(() => document.title === "Pending Page: route-outcome | kept updated"),
    "The committed Page metadata State stopped updating after its source joined",
  );
  const pageMetadataUpdate = {
    title: await page.title(),
    layoutMeta: await layoutMetadataNode.getAttribute("content"),
    layoutMetaCount: await page.locator('meta[name="pending-layout-owner"]').count(),
    pageMeta: await pageMetadataNode.getAttribute("content"),
    pageMetaCount: await page.locator('meta[name="pending-page-owner"]').count(),
    pageLink: await pageMetadataLink.getAttribute("href"),
    pageLinkCount: await page.locator('link[href="/pending/route-outcome.json"]').count(),
    sameLayoutMetadataNode: await layoutMetadataNode.evaluate(
      (node) =>
        node === document.querySelector('meta[name="pending-layout-owner"]') && node.isConnected,
    ),
    samePageMetadataNode: await pageMetadataNode.evaluate(
      (node) =>
        node === document.querySelector('meta[name="pending-page-owner"]') && node.isConnected,
    ),
    samePageMetadataLink: await pageMetadataLink.evaluate(
      (node) =>
        node === document.querySelector('link[href="/pending/route-outcome.json"]') &&
        node.isConnected,
    ),
    sameTitleElement: await titleElement.evaluate(
      (node) => node === document.querySelector("#native-standards-title") && node.isConnected,
    ),
    sameTitleTextAnchor: initialTitleTextAnchor
      ? await titleElement.evaluate(
          (node, anchor) => node.firstChild === anchor,
          initialTitleTextAnchor,
        )
      : false,
    announcements: await page.evaluate(() =>
      Array.from(
        document.querySelectorAll('[role="status"][aria-live="polite"]'),
        (region) => region.textContent,
      ),
    ),
  };

  assert.deepEqual(pageMetadataUpdate, {
    title: "Pending Page: route-outcome | kept updated",
    layoutMeta: "route-outcome-updated",
    layoutMetaCount: 1,
    pageMeta: "route-outcome",
    pageMetaCount: 1,
    pageLink: "/pending/route-outcome.json",
    pageLinkCount: 1,
    sameLayoutMetadataNode: true,
    samePageMetadataNode: true,
    samePageMetadataLink: true,
    sameTitleElement: true,
    sameTitleTextAnchor: true,
    announcements: announcementsAfterPageMetadata,
  });
  emit("route-outcome-page-metadata-updated", pageMetadataUpdate);

  await page.goBack({ waitUntil: "commit" });
  await page.waitForURL((url) => url.searchParams.get("mode") === "nearest");
  await page.locator("#outcome-child-error").waitFor();
  await withFailureDeadline(
    page.waitForFunction(
      () =>
        document.title === "Route outcome child Error: route-outcome | kept" &&
        document.querySelector('meta[name="route-outcome-selection"]')?.getAttribute("content") ===
          "child-error" &&
        document.querySelector('meta[name="pending-page-owner"]') === null,
    ),
    "The browser history restore did not restore the prior Error head selection",
  );
  const historyRestored = {
    title: await page.title(),
    selectedErrorMetaCount: await page.locator('meta[name="route-outcome-selection"]').count(),
    sameErrorMetadataNode: await initialErrorMetadataNode.evaluate(
      (node) => document.querySelector('meta[name="route-outcome-selection"]') === node,
    ),
    sameTitleElement: await titleElement.evaluate(
      (node) => document.querySelector("#native-standards-title") === node,
    ),
    sameTitleTextAnchor: initialTitleTextAnchor
      ? await titleElement.evaluate(
          (node, anchor) => node.firstChild === anchor,
          initialTitleTextAnchor,
        )
      : false,
    pageMetadataNodeDisconnected: await pageMetadataNode.evaluate((node) => !node.isConnected),
    pageMetadataLinkDisconnected: await pageMetadataLink.evaluate((node) => !node.isConnected),
  };

  assert.deepEqual(historyRestored, {
    title: "Route outcome child Error: route-outcome | kept",
    selectedErrorMetaCount: 1,
    sameErrorMetadataNode: true,
    sameTitleElement: true,
    sameTitleTextAnchor: true,
    pageMetadataNodeDisconnected: true,
    pageMetadataLinkDisconnected: true,
  });
  emit("route-outcome-history-restored", historyRestored);

  await waitForCommand("route-outcome-metadata-read-failure");
  await page.evaluate(() => {
    /** @type {string[]} */
    const events = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        const target =
          record.target instanceof Element ? record.target : record.target.parentElement;

        if (!target) continue;
        if (target.closest("title")) events.push("title");
        if (target.closest('[role="status"][aria-live="polite"]')) events.push("announcement");
      }
    });

    observer.observe(document, { subtree: true, childList: true, characterData: true });
    Reflect.set(window, "__hesperiaMetadataErrorPresentationTrace", { events, observer });
    const link = document.querySelector("#route-outcome-page-link");

    if (!(link instanceof HTMLAnchorElement))
      throw new Error("The restored Error route has no Page continuation link");

    link.setAttribute("href", "/pending/route-outcome?mode=page&term=metadata-error");
    link.click();
  });
  await page.waitForURL(
    (url) =>
      url.searchParams.get("mode") === "page" && url.searchParams.get("term") === "metadata-error",
  );
  await withFailureDeadline(
    page.waitForFunction(
      () =>
        document.title === "Route outcome child Error: route-outcome | metadata-error" &&
        document.querySelector("#outcome-child-error")?.getAttribute("data-route-term") ===
          "metadata-error" &&
        document.querySelector('meta[name="route-outcome-selection"]')?.getAttribute("content") ===
          "child-error" &&
        document.querySelector('meta[name="pending-page-owner"]') === null &&
        document.querySelector("#pending-result") === null,
    ),
    "The metadata source failure did not select its Error boundary before presentation",
  );
  const metadataErrorPresentation = await page.evaluate(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const trace = Reflect.get(window, "__hesperiaMetadataErrorPresentationTrace");

    if (!trace) return { order: [], announcements: [] };
    trace.observer.disconnect();
    return {
      order: [...trace.events],
      announcements: Array.from(
        document.querySelectorAll('[role="status"][aria-live="polite"]'),
        (region) => region.textContent,
      ),
    };
  });
  const metadataErrorTitleIndex = metadataErrorPresentation.order.indexOf("title");
  const metadataErrorAnnouncementIndex = metadataErrorPresentation.order.indexOf("announcement");

  assert.ok(metadataErrorTitleIndex >= 0);
  assert.ok(metadataErrorAnnouncementIndex >= 0);
  assert.ok(metadataErrorTitleIndex < metadataErrorAnnouncementIndex);
  assert.deepEqual(metadataErrorPresentation.announcements, [
    "Route outcome child Error: route-outcome | metadata-error",
  ]);
  emit("route-outcome-metadata-read-failed", {
    title: await page.title(),
    routeTerm: await page.locator("#outcome-child-error").getAttribute("data-route-term"),
    selectedErrorMeta: await page
      .locator('meta[name="route-outcome-selection"]')
      .getAttribute("content"),
    pageMetaCount: await page.locator('meta[name="pending-page-owner"]').count(),
    presentation: metadataErrorPresentation,
  });

  await waitForCommand("route-outcome-cancel-page-metadata");
  await page.evaluate(() => {
    window.name = "";
    const link = document.querySelector("#route-outcome-page-link");

    if (!(link instanceof HTMLAnchorElement))
      throw new Error("The restored Error route has no Page continuation link");

    link.setAttribute("href", "/pending/route-outcome?mode=page&term=cancel");
    link.click();
  });
  await page.waitForURL(
    (url) => url.searchParams.get("mode") === "page" && url.searchParams.get("term") === "cancel",
  );
  await withFailureDeadline(
    page.waitForFunction(
      () =>
        document.querySelector("#pending-loading") !== null &&
        document.querySelector('meta[name="pending-layout-owner"]')?.getAttribute("content") ===
          "route-outcome" &&
        document.querySelector('meta[name="pending-page-owner"]') === null,
    ),
    "The metadata Page did not expose its selected layout-only loading view",
  );
  const cancelledPagePendingHead = await page.evaluate(() => ({
    title: document.title,
    loadingCount: document.querySelectorAll("#pending-loading").length,
    layoutMeta:
      document.querySelector('meta[name="pending-layout-owner"]')?.getAttribute("content") ?? null,
    pageMeta:
      document.querySelector('meta[name="pending-page-owner"]')?.getAttribute("content") ?? null,
    errorMeta:
      document.querySelector('meta[name="route-outcome-selection"]')?.getAttribute("content") ??
      null,
    layoutLinkCount: document.querySelectorAll('link[href="/pending/layout.json"]').length,
    pageLinkCount: document.querySelectorAll('link[href="/pending/route-outcome.json"]').length,
  }));

  assert.deepEqual(cancelledPagePendingHead, {
    title: "Pending layout <route> & waiting",
    loadingCount: 1,
    layoutMeta: "route-outcome",
    pageMeta: null,
    errorMeta: null,
    layoutLinkCount: 1,
    pageLinkCount: 0,
  });
  emit("route-outcome-page-metadata-cancel-pending", cancelledPagePendingHead);
  await waitForCommand("cancel-route-outcome-page-metadata");
  const cancelLink = await page.locator("#shared-link").elementHandle();

  assert.ok(cancelLink, "The actual App route cancellation link is missing");
  await cancelLink.evaluate((link) => {
    if (!(link instanceof HTMLAnchorElement))
      throw new TypeError("The actual route cancellation link is not an HTML anchor");

    link.setAttribute("href", "/shared?phase=feed-live-negative");
    link.click();
  });
  await page.waitForURL(
    (url) => url.pathname === "/shared" && url.searchParams.get("phase") === "feed-live-negative",
  );
  await page.locator("#shared-page").waitFor();
  await withFailureDeadline(
    page.waitForFunction(
      () =>
        document.title === "Authored prefix:Progressive <route> & adoption" &&
        document.querySelector('meta[name="pending-layout-owner"]') === null &&
        document.querySelector('meta[name="pending-page-owner"]') === null &&
        document.querySelector('meta[name="route-outcome-selection"]') === null &&
        document.querySelector('link[href="/pending/layout.json"]') === null &&
        document.querySelector('link[href="/pending/route-outcome.json"]') === null &&
        window.name.includes("|pending-metadata-disposed"),
    ),
    "Cancelling the late metadata Page did not dispose its real Owner and head rows",
  );
  const cancelledPageHead = await page.evaluate(() => ({
    title: document.title,
    pendingLayoutMeta: document.querySelectorAll('meta[name="pending-layout-owner"]').length,
    pendingPageMeta: document.querySelectorAll('meta[name="pending-page-owner"]').length,
    errorMeta: document.querySelectorAll('meta[name="route-outcome-selection"]').length,
    pendingLayoutLinks: document.querySelectorAll('link[href="/pending/layout.json"]').length,
    pendingPageLinks: document.querySelectorAll('link[href="/pending/route-outcome.json"]').length,
    cleanup: window.name,
  }));

  assert.deepEqual(cancelledPageHead, {
    title: "Authored prefix:Progressive <route> & adoption",
    pendingLayoutMeta: 0,
    pendingPageMeta: 0,
    errorMeta: 0,
    pendingLayoutLinks: 0,
    pendingPageLinks: 0,
    cleanup: "|child:/pending/route-outcome|pending-metadata-disposed",
  });
  emit("route-outcome-page-metadata-cancelled", cancelledPageHead);

  await waitForCommand("route-outcome-cancel-after-metadata-registration");
  await page.evaluate(() => {
    window.name = "";
    const link = document.querySelector("#pending-link");

    if (!(link instanceof HTMLAnchorElement))
      throw new Error("The actual App route link is missing");

    link.setAttribute("href", "/pending/route-outcome?mode=page&term=cancel-registered");
    link.click();
  });
  await page.waitForURL(
    (url) =>
      url.pathname === "/pending/route-outcome" &&
      url.searchParams.get("mode") === "page" &&
      url.searchParams.get("term") === "cancel-registered",
  );
  await withFailureDeadline(
    page.waitForFunction(
      () =>
        document.querySelector("#pending-loading") !== null &&
        document.querySelector('meta[name="pending-layout-owner"]')?.getAttribute("content") ===
          "route-outcome" &&
        document.querySelector('meta[name="pending-page-owner"]') === null,
    ),
    "The post-registration Page did not keep the selected layout-only Loading view",
  );

  await waitForCommand("inspect-route-outcome-page-metadata-registered-pending");
  const registeredPendingMetadata = await page.evaluate(() => ({
    title: document.title,
    loadingCount: document.querySelectorAll("#pending-loading").length,
    pageCount: document.querySelectorAll("#pending-result").length,
    layoutMeta:
      document.querySelector('meta[name="pending-layout-owner"]')?.getAttribute("content") ?? null,
    pageMeta:
      document.querySelector('meta[name="pending-page-owner"]')?.getAttribute("content") ?? null,
    errorMeta:
      document.querySelector('meta[name="route-outcome-selection"]')?.getAttribute("content") ??
      null,
    layoutLinkCount: document.querySelectorAll('link[href="/pending/layout.json"]').length,
    pageLinkCount: document.querySelectorAll('link[href="/pending/route-outcome.json"]').length,
  }));

  assert.deepEqual(registeredPendingMetadata, {
    title: "Pending layout <route> & waiting",
    loadingCount: 1,
    pageCount: 0,
    layoutMeta: "route-outcome",
    pageMeta: null,
    errorMeta: null,
    layoutLinkCount: 1,
    pageLinkCount: 0,
  });
  emit("route-outcome-page-metadata-registered-pending", registeredPendingMetadata);

  await waitForCommand("cancel-route-outcome-page-metadata-after-registration");
  const registeredCancelLink = await page.locator("#shared-link").elementHandle();

  assert.ok(registeredCancelLink, "The App route cancellation link is missing");
  await registeredCancelLink.evaluate((link) => {
    if (!(link instanceof HTMLAnchorElement))
      throw new TypeError("The actual route cancellation link is not an HTML anchor");

    link.setAttribute("href", "/shared?phase=feed-live-negative");
    link.click();
  });
  await page.waitForURL(
    (url) => url.pathname === "/shared" && url.searchParams.get("phase") === "feed-live-negative",
  );
  await page.locator("#shared-page").waitFor();
  await withFailureDeadline(
    page.waitForFunction(
      () =>
        document.title === "Authored prefix:Progressive <route> & adoption" &&
        document.querySelector('meta[name="pending-layout-owner"]') === null &&
        document.querySelector('meta[name="pending-page-owner"]') === null &&
        document.querySelector('meta[name="route-outcome-selection"]') === null &&
        document.querySelector('link[href="/pending/layout.json"]') === null &&
        document.querySelector('link[href="/pending/route-outcome.json"]') === null &&
        window.name.includes("|pending-metadata-disposed"),
    ),
    "Cancelling the registered metadata Page left stale head rows",
  );
  const registeredPageCancelledHead = await page.evaluate(() => ({
    title: document.title,
    pendingLayoutMeta: document.querySelectorAll('meta[name="pending-layout-owner"]').length,
    pendingPageMeta: document.querySelectorAll('meta[name="pending-page-owner"]').length,
    errorMeta: document.querySelectorAll('meta[name="route-outcome-selection"]').length,
    pendingLayoutLinks: document.querySelectorAll('link[href="/pending/layout.json"]').length,
    pendingPageLinks: document.querySelectorAll('link[href="/pending/route-outcome.json"]').length,
    cleanup: window.name,
  }));

  assert.deepEqual(registeredPageCancelledHead, {
    title: "Authored prefix:Progressive <route> & adoption",
    pendingLayoutMeta: 0,
    pendingPageMeta: 0,
    errorMeta: 0,
    pendingLayoutLinks: 0,
    pendingPageLinks: 0,
    cleanup: "|child:/pending/route-outcome|pending-metadata-disposed",
  });
  emit("route-outcome-page-metadata-aborted-after-registration", registeredPageCancelledHead);

  await initialErrorMetadataNode.dispose();
  await pageMetadataNode.dispose();
  await pageMetadataLink.dispose();
  await layoutMetadataNode.dispose();
  await initialTitleTextAnchor?.dispose();
  await titleElement.dispose();
  await initialError.dispose();
  await initialLayout.dispose();
  await initialNavigation.dispose();
}

/** @param {import("playwright").Page} page @param {string} applicationUrl @param {string[]} errors */
async function verifyRouteOutcomes(page, applicationUrl, errors) {
  for (const mode of ["nearest", "empty", "outer", "default", "not-found"]) {
    await waitForCommand("route-outcome-" + mode);
    await verifyRouteOutcomeView(page, applicationUrl, mode, errors);
    if (mode === "nearest") await verifyRouteOutcomePageRefresh(page, applicationUrl, errors);
  }

  for (const refusal of /** @type {const} */ (["declaration", "boundary", "query"])) {
    await waitForCommand("route-outcome-refuse-" + refusal);
    await verifyRouteOutcomeRefusal(page, applicationUrl, refusal, errors);
  }

  await waitForCommand("route-outcome-cancel");
  const pendingResponse = page
    .goto(new URL("pending/route-outcome?mode=cancel&term=held", applicationUrl).href, {
      waitUntil: "commit",
    })
    .catch(() => undefined);

  await waitForCommand("cancel-route-outcome-request");
  const replacement = await page.goto(
    new URL("shared?phase=feed-live-negative", applicationUrl).href,
    { waitUntil: "load" },
  );

  assert.ok(replacement, "The replacement document did not arrive after route cancellation");
  assert.equal(replacement.status(), 200);
  await pendingResponse;
  await page.locator("#shared-page").waitFor();
  const cancelledHead = await page.evaluate(() => ({
    title: document.title,
    pendingLayoutMeta: document.querySelectorAll('meta[name="pending-layout-owner"]').length,
    pendingPageMeta: document.querySelectorAll('meta[name="pending-page-owner"]').length,
    errorMeta: document.querySelectorAll('meta[name="route-outcome-selection"]').length,
    pendingLayoutLinks: document.querySelectorAll('link[href="/pending/layout.json"]').length,
    pendingPageLinks: document.querySelectorAll('link[href="/pending/route-outcome.json"]').length,
  }));

  assert.deepEqual(cancelledHead, {
    title: "Authored prefix:Progressive <route> & adoption",
    pendingLayoutMeta: 0,
    pendingPageMeta: 0,
    errorMeta: 0,
    pendingLayoutLinks: 0,
    pendingPageLinks: 0,
  });
  assert.deepEqual(errors, []);
  emit("route-outcome-cancelled", {
    status: replacement.status(),
    pathname: await page.evaluate(() => location.pathname + location.search),
    head: cancelledHead,
  });
}

/** @param {import("playwright").Page} page @param {string} applicationUrl */
async function verifyMissingFeedHook(page, applicationUrl) {
  const reportedFailure = withFailureDeadline(
    new Promise((resolve) => page.once("pageerror", (error) => resolve(error.message))),
    "The required Feed failure was not reported by the public browser owner",
  );
  const response = await page.goto(new URL("shared?phase=feed-missing-hook", applicationUrl).href, {
    waitUntil: "commit",
  });

  assert.ok(response, "The missing-hook document response is missing");
  assert.equal(response.status(), 200);
  await page.locator("#positioned-feed-loading").waitFor();
  emit("feed-route-shell");
  await waitForCommand("release-feed-terminal");

  const message = await reportedFailure;

  assert.ok(
    String(message).includes("Required automatic Feed resumption needs acquireReader"),
    "The public route did not report the missing reader hook before opening",
  );
  emit("feed-missing-hook", { message: String(message) });
}

/** @param {import("playwright").Page} page @param {string} applicationUrl */
async function verifyLateFeedCancellation(page, applicationUrl) {
  const response = await page.goto(new URL("shared?phase=feed-late", applicationUrl).href, {
    waitUntil: "commit",
  });

  assert.ok(response, "The late-acquisition document response is missing");
  assert.equal(response.status(), 200);
  await page.locator("#positioned-feed-loading").waitFor();
  emit("feed-route-shell");
  await waitForCommand("release-feed-terminal");
  await waitForCommand("cancel-positioned-feed");
  await page.locator("#cancel-positioned-feed").click();
  await page.locator("#feed-cancelled").waitFor();
  assert.equal(await page.locator("#positioned-feed-content").count(), 0);
  emit("feed-candidate-cancelled");

  const releaseResponse = await withFailureDeadline(
    page.waitForResponse(
      (value) => new URL(value.url()).pathname === "/api/positioned-feed/release",
    ),
    "The late reader release request did not settle",
  );

  assert.equal(releaseResponse.status(), 204);
  emit("feed-late-release-settled");
}

/** @param {import("playwright").Page} page @param {string} applicationUrl @param {string[]} errors */
async function verifyNativeFeedHandoff(page, applicationUrl, errors) {
  const expectedUrl = new URL("shared?phase=feed-handoff", applicationUrl).href;

  observedGraphQLObserver = await observedGraphQLObserverFactory(page, {
    expectedUrl,
    cancelSelector: "#cancel-positioned-feed",
  });
  await observedGraphQLObserver.beforeGoto(expectedUrl);
  await observedGraphQLObserver.armBootstrapApplicationCapture();
  const response = await page.goto(expectedUrl, {
    waitUntil: "commit",
  });

  assert.ok(response, "The native-handoff document response is missing");
  assert.equal(response.status(), 200);
  await withFailureDeadline(
    observedGraphQLObserver.waitForBootstrapApplication(),
    "The generated bootstrap did not expose its actual progressive application before the normal route shell",
  );
  await page.locator("#positioned-feed-loading").waitFor();
  emit("feed-route-shell");
  await waitForCommand("release-feed-terminal");
  await page.waitForFunction(
    () =>
      document.querySelector("#positioned-feed-value")?.textContent?.trim() ===
      "browser:handoff-feed",
  );
  const value = (await page.locator("#positioned-feed-value").textContent())?.trim();

  assert.equal(value, "browser:handoff-feed");
  const responseFinished = await withFailureDeadline(
    response.finished(),
    "The progressive response did not finish its normal MountedApplication bootstrap wait",
  );

  assert.equal(responseFinished, null);
  const entryURL = await managedResumeEntryURL(page);

  await withFailureDeadline(
    page.evaluate(async (source) => {
      await import(source);
    }, entryURL),
    "The same managed entry did not finish its normal response wait",
  );
  assert.deepEqual(errors, []);
  emit("feed-native-handoff-ready", { value, responseFinished: true, entryJoined: true });
  await waitForCommand("dispose-positioned-feed");

  const releaseResponse = page.waitForResponse(
    (item) => new URL(item.url()).pathname === "/api/positioned-feed/release",
  );

  await page.locator("#cancel-positioned-feed").click();
  await page.locator("#feed-cancelled").waitFor();
  assert.equal(await page.locator("#positioned-feed-content").count(), 0);
  emit("feed-owner-disposed");
  await waitForCommand("inspect-application-disposal-while-release-held");

  const disposal = await observedGraphQLObserver.startCapturedApplicationDisposal();

  assert.deepEqual(errors, []);
  emit("feed-application-disposal-started", {
    applicationObjectId: disposal.applicationObjectId,
    disposePromiseObjectId: disposal.disposePromiseObjectId,
    bootstrapSource: disposal.bootstrapSource,
    feedRemoved: true,
  });

  const pending = await observedGraphQLObserver.assertCapturedApplicationDisposalPending();

  emit("feed-application-disposal-pending", pending);
  await waitForCommand("release-feed-provider");
  const released = await withFailureDeadline(
    releaseResponse,
    "The actual provider release response did not settle",
  );

  assert.equal(released.status(), 204);
  assert.deepEqual(errors, []);
  emit("feed-release-settled");
  const settled = await observedGraphQLObserver.waitForCapturedApplicationDisposal();

  assert.deepEqual(errors, []);
  emit("feed-application-disposal-settled", settled);
}

/**
 * @param {import("playwright").Page} page
 * @param {string} applicationUrl
 * @param {string} entryURL
 * @param {string[]} errors
 */
async function verifyNativeTemplateFeedHandoff(page, applicationUrl, entryURL, errors) {
  const expectedUrl = new URL("shared?phase=feed-template-handoff", applicationUrl).href;
  let requestCount = 0;

  /** @type {() => void} */
  let markEntryHeld = () => {};
  const entryHeld = new Promise((resolve) => {
    markEntryHeld = () => resolve(undefined);
  });

  /** @type {() => void} */
  let releaseEntry = () => {};
  const entryRelease = new Promise((resolve) => {
    releaseEntry = () => resolve(undefined);
  });

  /** @param {import("playwright").Route} route */
  const entryGate = async (route) => {
    requestCount += 1;
    assert.equal(route.request().url(), entryURL);
    markEntryHeld();
    await entryRelease;
    await route.continue();
  };

  observedGraphQLObserver = await observedGraphQLObserverFactory(page, { expectedUrl });
  await observedGraphQLObserver.beforeGoto(expectedUrl);
  await observedGraphQLObserver.armBootstrapApplicationCapture();
  await page.route(entryURL, entryGate);

  try {
    const response = await page.goto(expectedUrl, { waitUntil: "commit" });

    assert.ok(response, "The native server did not return the template Feed document");
    assert.equal(response.status(), 200);
    await withFailureDeadline(
      entryHeld,
      "The browser did not request the generated template Feed resume entry",
    );

    const selectedEntryURL = await managedResumeEntryURL(page);

    assert.equal(selectedEntryURL, entryURL);
    await page.locator("#positioned-feed-template").waitFor({ state: "attached" });

    const template = await page.locator("#positioned-feed-template").elementHandle();

    assert.ok(template, "The server did not emit the native template element");
    const templateContent = await template.evaluateHandle(
      (element) => /** @type {HTMLTemplateElement} */ (element).content,
    );
    const templateHost = await templateContent.evaluateHandle((content) =>
      content.querySelector("#positioned-feed-template-host"),
    );

    assert.equal(await templateHost.evaluate((element) => element?.localName), "section");
    const nativeTable = await templateContent.evaluateHandle(
      (content) =>
        /** @type {HTMLTableElement | null} */ (
          content.querySelector("#positioned-feed-template-table")
        ),
    );

    assert.equal(await nativeTable.evaluate((table) => table !== null), true);
    const nativeTableShell = await nativeTable.evaluateHandle((value) => {
      const table = /** @type {HTMLTableElement} */ (value);

      const rows = [
        table.querySelector("#positioned-feed-template-slot-row-a"),
        table.querySelector("#positioned-feed-template-slot-row-b"),
        table.querySelector("#positioned-feed-template-slot-row-c"),
      ];

      return {
        table,
        groups: [...table.tBodies],
        rows,
        rowParents: rows.map((row) => row?.parentNode ?? null),
        sourceCount:
          table.querySelector("#positioned-feed-template-source-count")?.textContent ?? null,
      };
    });
    const tableContentIsInert = await templateContent.evaluate(
      (content) => content.ownerDocument !== document,
    );

    emit("feed-template-shell", {
      entryURL,
      entryRequestCount: requestCount,
      tablePresent: true,
      tableContentIsInert,
    });

    await waitForCommand("release-template-table-terminal");
    await withFailureDeadline(
      page.waitForFunction(() => {
        const template = document.querySelector("#positioned-feed-template");

        if (!(template instanceof HTMLTemplateElement)) return false;

        return template.content.querySelector("#positioned-feed-template-late-row") !== null;
      }),
      "The same-source async body did not deliver its late table row into template.content",
    );
    const tableLateState = await nativeTable.evaluate((value, before) => {
      const table = /** @type {HTMLTableElement} */ (value);
      const groups = [...table.tBodies];

      return {
        tableRetained: table === before.table,
        groupsRetained:
          groups.length === before.groups.length &&
          groups.every((group, index) => group === before.groups[index]),
        slotRowsRetained: before.rows.every(
          (row, index) =>
            row !== null && table.contains(row) && row.parentNode === before.rowParents[index],
        ),
        sourceCountRetained:
          table.querySelector("#positioned-feed-template-source-count")?.textContent ===
          before.sourceCount,
        lateRowPresent: table.querySelector("#positioned-feed-template-late-row") !== null,
      };
    }, nativeTableShell);

    assert.deepEqual(tableLateState, {
      tableRetained: true,
      groupsRetained: true,
      slotRowsRetained: true,
      sourceCountRetained: true,
      lateRowPresent: true,
    });
    emit("feed-template-table-preclaim", {
      entryURL,
      entryRequestCount: requestCount,
      tableLateRowPresent: tableLateState.lateRowPresent,
      tableContentIsInert,
      tableGroupsRetained: tableLateState.groupsRetained,
      slotRowsRetained: tableLateState.slotRowsRetained,
      sourceCountRetained: tableLateState.sourceCountRetained,
    });

    await waitForCommand("release-feed-template-terminal");
    await withFailureDeadline(
      page.waitForFunction(() => {
        const element = document.querySelector("#positioned-feed-template");

        if (!(element instanceof HTMLTemplateElement)) return false;

        const section = element.content.querySelector("#positioned-feed-content");
        const terminal = section?.querySelector("#positioned-feed-terminal");

        return section instanceof HTMLElement && (terminal?.textContent?.trim().length ?? 0) > 0;
      }),
      "The server-rendered Feed descendant did not arrive inside template.content",
    );

    const feedSection = await templateContent.evaluateHandle((content) =>
      content.querySelector("#positioned-feed-content"),
    );
    const feedTerminal = await templateContent.evaluateHandle((content) =>
      content.querySelector("#positioned-feed-terminal"),
    );

    assert.equal(await feedSection.evaluate((element) => element?.localName), "section");
    const terminalText = await feedTerminal.evaluate((element) => element?.textContent?.trim());

    assert.ok(terminalText, "The server-rendered template Feed has no terminal node");

    assert.equal(requestCount, 1);
    emit("feed-template-preclaim", {
      entryURL,
      entryRequestCount: requestCount,
      serverTerminalPresent: true,
    });

    releaseEntry();
    const entryJoined = await withFailureDeadline(
      page.evaluate(async (source) => {
        await import(source);

        return true;
      }, entryURL),
      "The generated resume entry did not complete the template Feed claim",
    );

    assert.equal(entryJoined, true);
    await withFailureDeadline(
      observedGraphQLObserver.waitForBootstrapApplication(),
      "The generated bootstrap did not expose its actual progressive application",
    );
    const responseFinished = await withFailureDeadline(
      response.finished(),
      "The progressive template Feed document did not finish after its server terminal",
    );

    assert.equal(responseFinished, null);

    await withFailureDeadline(
      page.waitForFunction(() => {
        const element = document.querySelector("#positioned-feed-template");

        if (!(element instanceof HTMLTemplateElement)) return false;

        return (
          element.content.querySelector("#positioned-feed-value")?.textContent?.trim() ===
          "browser:template-handoff-feed"
        );
      }),
      "The resumed template Feed did not receive its real browser event",
    );

    const value = await templateContent.evaluate((content) =>
      content.querySelector("#positioned-feed-value")?.textContent?.trim(),
    );

    assert.equal(value, "browser:template-handoff-feed");

    const identities = {
      template: await template.evaluate(
        (element) => element === document.querySelector("#positioned-feed-template"),
      ),
      content: await template.evaluate(
        (element, captured) => /** @type {HTMLTemplateElement} */ (element).content === captured,
        templateContent,
      ),
      host: await templateContent.evaluate(
        (content, captured) => content.querySelector("#positioned-feed-template-host") === captured,
        templateHost,
      ),
      feedSection: await templateContent.evaluate(
        (content, captured) => content.querySelector("#positioned-feed-content") === captured,
        feedSection,
      ),
    };

    assert.deepEqual(identities, {
      template: true,
      content: true,
      host: true,
      feedSection: true,
    });
    assert.deepEqual(errors, []);
    emit("feed-template-native-handoff-ready", {
      value,
      responseFinished: responseFinished === null,
      entryJoined,
      entryRequestCount: requestCount,
      templateIdentities: identities,
    });
    await waitForCommand("dispose-template-feed");

    const releaseResponse = page.waitForResponse(
      (item) => new URL(item.url()).pathname === "/api/positioned-feed/release",
    );
    const disposal = await observedGraphQLObserver.startCapturedApplicationDisposal();

    assert.deepEqual(errors, []);
    emit("feed-template-application-disposal-started", {
      applicationObjectId: disposal.applicationObjectId,
      disposePromiseObjectId: disposal.disposePromiseObjectId,
      bootstrapSource: disposal.bootstrapSource,
    });

    await waitForCommand("inspect-application-disposal-while-release-held");

    const pending = await observedGraphQLObserver.assertCapturedApplicationDisposalPending();

    emit("feed-template-application-disposal-pending", pending);
    await waitForCommand("release-template-feed-provider");
    const released = await withFailureDeadline(
      releaseResponse,
      "The actual template Feed provider release response did not settle",
    );

    assert.equal(released.status(), 204);
    assert.deepEqual(errors, []);
    emit("feed-template-release-settled");
    const settled = await observedGraphQLObserver.waitForCapturedApplicationDisposal();

    assert.deepEqual(errors, []);
    emit("feed-template-application-disposal-settled", settled);
  } finally {
    releaseEntry();

    try {
      await page.unroute(entryURL, entryGate);
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }
}

/**
 * @param {import("playwright").Page} page
 * @param {string} applicationUrl
 * @param {string} entryURL
 * @param {string[]} errors
 */
async function verifyNativeTableCancellation(page, applicationUrl, entryURL, errors) {
  const expectedUrl = new URL("shared?phase=native-table-cancel", applicationUrl).href;
  let requestCount = 0;

  /** @type {() => void} */
  let markEntryHeld = () => {};
  const entryHeld = new Promise((resolve) => {
    markEntryHeld = () => resolve(undefined);
  });

  /** @type {() => void} */
  let releaseEntry = () => {};
  const entryRelease = new Promise((resolve) => {
    releaseEntry = () => resolve(undefined);
  });

  /** @param {import("playwright").Route} route */
  const entryGate = async (route) => {
    requestCount += 1;
    assert.equal(route.request().url(), entryURL);
    markEntryHeld();
    await entryRelease;
    await route.continue();
  };

  await page.route(entryURL, entryGate);

  try {
    const response = await page.goto(expectedUrl, { waitUntil: "commit" });

    assert.ok(response, "The server did not return the native table cancellation document");
    assert.equal(response.status(), 200);
    await withFailureDeadline(
      entryHeld,
      "The browser did not request the exact generated native table entry",
    );
    assert.equal(await managedResumeEntryURL(page), entryURL);
    await page.locator("#native-table-cancel-template").waitFor({ state: "attached" });

    const template = await page.locator("#native-table-cancel-template").elementHandle();

    assert.ok(template, "The server did not emit the cancelable native table template");
    const templateSnapshot = await template.evaluateHandle((element) => {
      const template = /** @type {HTMLTemplateElement} */ (element);
      const content = template.content;
      const table = content.querySelector("#native-table-cancel-table");

      if (!(table instanceof HTMLTableElement))
        throw new Error("The native table is missing from template.content");

      const staticRow = table.querySelector("#native-table-cancel-slot-row");

      if (!(staticRow instanceof HTMLTableRowElement))
        throw new Error("The authored native table row is missing from template.content");

      return {
        content,
        table,
        groups: [...table.tBodies],
        staticRow,
      };
    });
    const shellState = await template.evaluate((element, before) => {
      const template = /** @type {HTMLTemplateElement} */ (element);
      const table = template.content.querySelector("#native-table-cancel-table");

      return {
        templatePresent: document.querySelector("#native-table-cancel-template") === template,
        contentInert: template.content.ownerDocument !== document,
        tablePresent: table !== null,
        staticRowPresent:
          table?.querySelector("#native-table-cancel-slot-row") === before.staticRow,
        fallbackPresent: table?.querySelector("#native-table-cancel-loading-row") !== null,
      };
    }, templateSnapshot);

    assert.deepEqual(shellState, {
      templatePresent: true,
      contentInert: true,
      tablePresent: true,
      staticRowPresent: true,
      fallbackPresent: true,
    });
    assert.equal(requestCount, 1);
    emit("native-table-cancel-shell", {
      entryURL,
      entryRequestCount: requestCount,
      tablePresent: shellState.tablePresent,
    });

    await waitForCommand("release-native-table-entry");
    releaseEntry();
    const entryJoined = await withFailureDeadline(
      page.evaluate(async (source) => {
        await import(source);

        return true;
      }, entryURL),
      "The exact generated native table entry did not finish its public claim",
    );

    assert.equal(entryJoined, true);
    emit("native-table-cancel-entry-claimed", {
      entryURL,
      entryJoined,
      entryRequestCount: requestCount,
    });

    await waitForCommand("cancel-native-table");
    await page.locator("#cancel-native-table").click();
    await page.locator("#native-table-cancelled").waitFor();
    const removedState = await template.evaluate((element, before) => {
      const template = /** @type {HTMLTemplateElement} */ (element);
      const table = template.content.querySelector("#native-table-cancel-table");

      return {
        templateRemoved: document.querySelector("#native-table-cancel-template") === null,
        contentRetained: template.content === before.content,
        tableRetained: table === before.table,
        groupsRetained:
          table instanceof HTMLTableElement &&
          [...table.tBodies].length === before.groups.length &&
          [...table.tBodies].every((group, index) => group === before.groups[index]),
        staticRowRetained:
          table?.querySelector("#native-table-cancel-slot-row") === before.staticRow,
        lateRowPresent: template.content.querySelector("#native-table-cancel-late-row") !== null,
        cancelledOutputPresent:
          document.querySelector("#native-table-cancelled")?.textContent?.trim() ===
          "The pending table was removed",
      };
    }, templateSnapshot);

    assert.deepEqual(removedState, {
      templateRemoved: true,
      contentRetained: true,
      tableRetained: true,
      groupsRetained: true,
      staticRowRetained: true,
      lateRowPresent: false,
      cancelledOutputPresent: true,
    });
    emit("native-table-cancelled", {
      entryJoined,
      entryRequestCount: requestCount,
      templateRemoved: removedState.templateRemoved,
      lateRowPresent: removedState.lateRowPresent,
      staticRowRetained: removedState.staticRowRetained,
    });

    const responseFinished = await withFailureDeadline(
      response.finished(),
      "The native table response did not settle after the gated source and entry were released",
    );

    assert.equal(responseFinished, null);

    const terminalState = await template.evaluate((element, before) => {
      const template = /** @type {HTMLTemplateElement} */ (element);
      const table = template.content.querySelector("#native-table-cancel-table");

      return {
        templateRemoved: document.querySelector("#native-table-cancel-template") === null,
        templateDisconnected: !template.isConnected,
        contentRetained: template.content === before.content,
        tableRetained: table === before.table,
        groupsRetained:
          table instanceof HTMLTableElement &&
          [...table.tBodies].length === before.groups.length &&
          [...table.tBodies].every((group, index) => group === before.groups[index]),
        staticRowRetained:
          table?.querySelector("#native-table-cancel-slot-row") === before.staticRow,
        lateRowPresent: template.content.querySelector("#native-table-cancel-late-row") !== null,
        cancelledOutputPresent:
          document.querySelector("#native-table-cancelled")?.textContent?.trim() ===
          "The pending table was removed",
      };
    }, templateSnapshot);

    assert.deepEqual(terminalState, {
      templateRemoved: true,
      templateDisconnected: true,
      contentRetained: true,
      tableRetained: true,
      groupsRetained: true,
      staticRowRetained: true,
      lateRowPresent: false,
      cancelledOutputPresent: true,
    });
    assert.deepEqual(errors, []);
    emit("native-table-cancel-terminal-ignored", {
      entryRequestCount: requestCount,
      responseFinished: responseFinished === null,
      templateRemoved: terminalState.templateRemoved,
      lateRowPresent: terminalState.lateRowPresent,
      staticRowRetained: terminalState.staticRowRetained,
    });
  } finally {
    releaseEntry();

    try {
      await page.unroute(entryURL, entryGate);
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }
}

/** @param {import("playwright").Page} page @param {string} applicationUrl @param {string[]} errors */
async function verifyOrdinaryLiveFeed(page, applicationUrl, errors) {
  const response = await page.goto(
    new URL("shared?phase=feed-live-negative", applicationUrl).href,
    {
      waitUntil: "commit",
    },
  );

  assert.ok(response, "The ordinary-live document response is missing");
  assert.equal(response.status(), 200);
  await page.locator("#start-ordinary-live-feed").click();
  await page.waitForFunction(
    () =>
      document.querySelector("#ordinary-live-feed-value")?.textContent?.trim() ===
      "browser:ordinary-live",
  );
  const value = (await page.locator("#ordinary-live-feed-value").textContent())?.trim();

  assert.equal(value, "browser:ordinary-live");
  assert.deepEqual(errors, []);
  emit("feed-live-ready", { value });
}

/** @typedef {{ beforeGoto(expectedUrl: string): Promise<void>, armBootstrapApplicationCapture(): Promise<void>, waitForBootstrapApplication(): Promise<void>, startCapturedApplicationDisposal(): Promise<{applicationObjectId:string, disposePromiseObjectId:string, bootstrapSource:Record<string, unknown>}>, assertCapturedApplicationDisposalPending(): Promise<{state:string, disposePromiseObjectId:string}>, waitForCapturedApplicationDisposal(): Promise<{state:string, disposePromiseObjectId:string}>, armB(): Promise<void>, waitForBPrepared(): Promise<void>, waitForBCompletionCaptured(): Promise<void>, armA(): Promise<void>, waitForACancelled(): Promise<void>, assertResourcePending(): Promise<void>, waitForResourceCompletion(): Promise<void>, armGuardNavigation(): Promise<void>, setGuardPhase(phase:string,target:string): void, clearGuardPhase(phase:string): void, awaitGuardOperation(phase:string,status:string,expectedUrl?:string): Promise<OGGuardObservation>, captureGuardOperation(phase:string): Promise<OGGuardOperation>, assertGuardOperationPending(operation:OGGuardOperation): Promise<void>, assertGuardChildPending(phase:string): Promise<void>, awaitGuardChild(phase:string): Promise<{state:string,result:true,objectId:string}>, finish(): Promise<Record<string, unknown>>, close(): Promise<void> }} ObservedGraphQLObserver */

const observedGraphQLObserverFactory = createObservedGraphQLObserver;

/** @typedef {{objectId?:string,type:string,subtype?:string,value?:unknown,description?:string}} OGRemote */
/** @typedef {{scriptId:string,lineNumber:number,columnNumber?:number}} OGLocation */
/** @typedef {{scriptId:string,url:string,executionContextId:number,hash?:string}} OGScript */
/** @typedef {{callFrameId:string,location:OGLocation,functionLocation?:OGLocation,returnValue?:OGRemote,scopeChain?:{type:string,object:OGRemote}[]}} OGFrame */
/** @typedef {{callFrames:OGFrame[],hitBreakpoints?:string[],reason?:string}} OGPause */
/** @typedef {{id:number,origin:string,auxData?:{frameId?:string,isDefault?:boolean}}} OGContext */
/** @typedef {{row:OGScript,source:string,sha256:string,bytes:number,v8Hash:string}} OGQualified */
/** @typedef {{phase:string,mode:string,target:string,promise:OGRemote,router:OGRemote,script:OGQualified,location:OGLocation,callerScript:OGQualified,callerLocation:OGLocation,sourceKind:string,invocation:Record<string,unknown>,entryScript:OGQualified,entryLocation:OGLocation,entryMode:string,result?:{status:string,url:string}}} OGGuardOperation */
/** @typedef {Record<string,unknown> & {result:{status:string,url:string}}} OGGuardObservation */
/** @typedef {{phase:string,target:string,router:OGRemote,script:OGQualified,location:OGLocation,callerScript:OGQualified,callerLocation:OGLocation,invocation:Record<string,unknown>} & ({mode:"navigation-api",event:OGRemote,afterCommit:OGRemote} | {mode:"fallback-link",targetArg:OGRemote,optionsArg:OGRemote,onCommitArg:OGRemote} | {mode:"history-adapter",entry:OGRemote,signal:OGRemote})} OGGuardEntry */
/** @typedef {{stage:OGRemote,participant:OGRemote,native:OGRemote,claimRetired:OGRemote,resource:OGRemote,callback:OGRemote,cohort:OGRemote,lease:OGRemote,owner:OGRemote,membership:OGRemote}} OGStage */

/**
 * Inspect existing objects at the actual observation preparation and retirement calls.
 * No lazy completion getter, query evaluator or private cancellation method is invoked.
 * @param {import("playwright").Page} page
 * @param {{expectedUrl:string,cancelSelector?:string,mode?:"graphql"|"guard-navigation"}} options
 * @returns {Promise<ObservedGraphQLObserver>}
 */
async function createObservedGraphQLObserver(page, options) {
  const session = await page.context().newCDPSession(page);
  const guardNavigationMode = options.mode === "guard-navigation";
  const objectGroup = guardNavigationMode
    ? "guard-navigation-originals"
    : "required-observed-graphql";
  /** @type {Map<number,OGContext>} */
  const contexts = new Map();
  /** @type {Map<string,OGScript>} */
  const scripts = new Map();
  /** @type {Map<string,Array<{status:number,bytes:Uint8Array}>>} */
  const responses = new Map();
  /** @type {Map<string,OGQualified>} */
  const qualified = new Map();
  /** @type {Map<string,OGQualified>} */
  const usedScripts = new Map();
  /** @type {Set<Promise<unknown>>} */
  const originals = new Set();
  /** @type {Set<Promise<void>>} */
  const pauseTasks = new Set();
  /** @type {Set<Promise<void>>} */
  const responseTasks = new Set();
  /** @type {Array<{value:unknown,reported:boolean}>} */
  const failures = [];
  /** @type {Set<string>} */
  const breakpointIds = new Set();
  /** @type {Array<{phase:string,scriptId:string,lineNumber:number,columnNumber:number}>} */
  const locations = [];
  /** @type {Map<string,PromiseWithResolvers<OGGuardOperation>>} */
  const guardOperationSignals = new Map();
  /** @type {Map<string,OGGuardOperation>} */
  const guardOperations = new Map();
  /** @type {Map<string,OGGuardOperation>} */
  const guardProvisionalOperations = new Map();
  /** @type {Set<string>} */
  const guardOperationSignaled = new Set();
  /** @type {Map<string,OGGuardEntry>} */
  const guardEntryOperations = new Map();
  /** @type {Map<string,{router:OGRemote,entry:OGRemote,signal:OGRemote,target:string,script:OGQualified,location:OGLocation,callerScript:OGQualified,callerLocation:OGLocation}>} */
  const guardInnerHistory = new Map();
  /** @type {Map<string,Array<{kind:string,target:string,valueType:string,value?:unknown,promise?:OGRemote,guardSource:OGQualified,guardLocation:OGLocation,loopSource:OGQualified,loopLocation:OGLocation,waitSource:OGQualified,waitLocation:OGLocation,router:OGRemote,controller:OGRemote}>>} */
  const guardWaitCalls = new Map();
  /** @type {Map<string,OGQualified>} */
  const guardScripts = new Map();
  /** @type {Map<string,string>} */
  const guardBreakpoints = new Map();
  /** @type {Map<string,{record:OGQualified,offset:number,location:OGLocation,match:string[],awaitOffset?:number}>} */
  const guardAnchors = new Map();
  /** @type {OGRemote|undefined} */
  let guardRouter;
  /** @type {OGRemote|undefined} */
  let guardController;
  /** @type {OGRemote|undefined} */
  let guardChildPromise;
  /** @type {string|undefined} */
  let guardPhase;
  /** @type {string|undefined} */
  let guardTarget;
  /** @type {PromiseWithResolvers<void>} */
  const bPrepared = Promise.withResolvers();
  /** @type {PromiseWithResolvers<void>} */
  const bCompletionCaptured = Promise.withResolvers();
  /** @type {PromiseWithResolvers<void>} */
  const aCancelled = Promise.withResolvers();
  /** @type {PromiseWithResolvers<void>} */
  const bootstrapApplicationCaptured = Promise.withResolvers();

  for (const gate of [bPrepared, bCompletionCaptured, aCancelled, bootstrapApplicationCaptured])
    void gate.promise.catch(() => undefined);

  let started = false;
  let closed = false;
  let invalidContext = false;
  /** @type {string|undefined} */
  let mainFrameId;
  /** @type {number|undefined} */
  let contextId;
  /** @type {string|undefined} */
  let stageBreakpoint;
  /** @type {string|undefined} */
  let callbackBreakpoint;
  /** @type {string | undefined} */
  let bootstrapInstrumentationBreakpoint;
  /** @type {string | undefined} */
  let bootstrapApplicationBreakpoint;
  let bootstrapCaptureResumePending = false;
  /** @type {OGRemote|undefined} */
  let bootstrapApplication;
  /** @type {OGRemote|undefined} */
  let bootstrapDisposeMethod;
  /** @type {OGRemote|undefined} */
  let bootstrapDisposePromise;
  /** @type {OGQualified|undefined} */
  let bootstrapApplicationSource;
  /** @type {OGLocation|undefined} */
  let bootstrapApplicationLocation;
  /** @type {{record:OGQualified,stageName:string,participantName:string,location:OGLocation}|undefined} */
  let selected;
  /** @type {OGStage|undefined} */
  let b;
  /** @type {OGStage|undefined} */
  let a;
  /** @type {OGRemote|undefined} */
  let resourceCompletion;
  let callbackSource = "";
  let callbackParameter = "";
  /** @type {"B"|"waiting-A"|"A"|"done"} */
  let phase = "B";
  /** @type {{resume?:Promise<unknown>}|undefined} */
  let activePause;
  /** @type {Promise<void>|undefined} */
  let closePromise;
  const facts = {
    nativeRetiredIdentity: false,
    resourceCompletionIdentity: false,
    resourcePendingWhileBActive: false,
    resourceSettledAfterBRemoval: false,
    aRevokedBeforePublication: false,
    independentCandidateCohort: false,
    sharedPublishedResource: false,
    aClaimRetiredAfterDiscard: false,
    bClaimRetiredAfterPublication: false,
    bDormantAtPreparation: false,
  };

  /** @template T @param {Promise<T>} original @returns {Promise<T>} */
  function own(original) {
    originals.add(original);
    void original.then(
      () => {
        originals.delete(original);
      },
      () => {
        originals.delete(original);
      },
    );

    return original;
  }

  /** @param {unknown} reason */
  function fail(reason) {
    failures.push({ value: reason, reported: false });
    bPrepared.reject(reason);
    bCompletionCaptured.reject(reason);
    aCancelled.reject(reason);
    bootstrapApplicationCaptured.reject(reason);

    const guardSignal = guardPhase ? guardOperationSignals.get(guardPhase) : undefined;

    guardSignal?.reject(reason);
  }

  function assertCurrent() {
    assert.equal(closed, false);
    assert.equal(invalidContext, false, "The observed default realm was replaced");

    if (typeof contextId !== "number") throw new Error("No actual default realm was bound");

    const context = contexts.get(contextId);

    assert.ok(
      context && context.auxData?.isDefault === true && context.auxData.frameId === mainFrameId,
    );
    assert.equal(context.origin, new URL(options.expectedUrl).origin);
  }

  /** @template T @param {Promise<T>} operation @param {string} label @returns {Promise<T>} */
  async function checkpoint(operation, label) {
    try {
      return await withFailureDeadline(operation, label);
    } catch (reason) {
      const failure = failures.find((item) => !item.reported && item.value === reason);

      if (failure) failure.reported = true;

      throw reason;
    }
  }

  /** @param {OGRemote} remote */
  function objectId(remote) {
    if (typeof remote.objectId !== "string")
      throw new Error("The actual paused path did not expose the required object reference");

    return remote.objectId;
  }

  /** @param {OGRemote} remote */
  async function properties(remote) {
    const result = await own(
      session.send("Runtime.getProperties", {
        objectId: objectId(remote),
        ownProperties: true,
        generatePreview: false,
      }),
    );

    if (result.exceptionDetails)
      throw new Error("Actual object descriptor inspection failed", {
        cause: result.exceptionDetails,
      });

    return result;
  }

  /** @param {OGRemote} remote @param {string} name @returns {Promise<OGRemote>} */
  async function data(remote, name) {
    const result = await properties(remote);
    const field = result.result.find((property) => property.name === name);

    if (!field || field.get || field.set || !field.value)
      throw new Error("Expected existing own data field " + name);

    return field.value;
  }

  /** @param {OGRemote} remote @param {string} name */
  async function absent(remote, name) {
    const result = await properties(remote);
    const field = result.result.find((property) => property.name === name);

    return !field || (!field.get && !field.set && field.value?.type === "undefined");
  }

  /** @param {OGRemote} left @param {OGRemote} right */
  async function same(left, right) {
    const result = await own(
      session.send("Runtime.callFunctionOn", {
        objectId: objectId(left),
        functionDeclaration: "function(other) { return this === other; }",
        arguments: [{ objectId: objectId(right) }],
        returnByValue: true,
        awaitPromise: false,
        objectGroup,
      }),
    );

    if (result.exceptionDetails)
      throw new Error("Same-realm object comparison failed", { cause: result.exceptionDetails });

    return result.result.value === true;
  }

  /** @param {OGRemote} remote */
  async function promiseState(remote) {
    assert.equal(
      remote.subtype,
      "promise",
      "An original retirement value must be an actual Promise",
    );
    const result = await properties(remote);
    const state = result.internalProperties?.find((item) => item.name === "[[PromiseState]]")?.value
      ?.value;

    if (state !== "pending" && state !== "fulfilled" && state !== "rejected")
      throw new Error("The actual Promise internal state is unavailable");

    return state;
  }

  /** @param {OGFrame} frame @param {string} expression @returns {Promise<OGRemote>} */
  async function local(frame, expression) {
    const result = await own(
      session.send("Debugger.evaluateOnCallFrame", {
        callFrameId: frame.callFrameId,
        expression,
        objectGroup,
        returnByValue: false,
        generatePreview: false,
        silent: true,
      }),
    );

    if (result.exceptionDetails)
      throw new Error("The qualified frame did not expose its actual local", {
        cause: result.exceptionDetails,
      });

    return result.result;
  }

  /** @param {OGFrame} frame @param {string} name @returns {Promise<OGRemote>} */
  async function exactFrameValue(frame, name) {
    const scopes = frame.scopeChain;

    if (!Array.isArray(scopes))
      throw new Error("The paused source frame has no lexical scope chain");

    const matches = [];

    for (const scope of scopes) {
      if (scope.type !== "local" && scope.type !== "block" && scope.type !== "closure") continue;

      const descriptors = await properties(scope.object);
      const field = descriptors.result.find((property) => property.name === name);

      if (!field || field.get || field.set || !field.value) continue;

      matches.push(field.value);
    }

    if (matches.length !== 1)
      throw new Error("The actual lexical binding is missing or ambiguous in the paused scopes");

    const evaluated = await local(frame, name);
    const descriptor = matches[0];

    const evaluatedObject = typeof evaluated.objectId === "string";
    const descriptorObject = typeof descriptor.objectId === "string";

    if (evaluatedObject || descriptorObject) {
      if (!evaluatedObject || !descriptorObject || !(await same(evaluated, descriptor)))
        throw new Error("The evaluated object did not match its exact lexical data binding");
    } else if (
      evaluated.type !== descriptor.type ||
      evaluated.subtype !== descriptor.subtype ||
      !Object.is(evaluated.value, descriptor.value)
    ) {
      throw new Error("The evaluated primitive did not match its exact lexical data binding");
    }

    return descriptor;
  }

  /** @param {OGFrame} frame @param {string} name @returns {Promise<OGRemote>} */
  async function exactFrameBinding(frame, name) {
    const value = await exactFrameValue(frame, name);

    if (typeof value.objectId !== "string")
      throw new Error("The actual lexical binding is not an object reference");

    return value;
  }

  /** @param {OGScript} row @param {string} [loadedSource] @returns {Promise<OGQualified>} */
  async function qualify(row, loadedSource) {
    assertCurrent();
    assert.equal(row.executionContextId, contextId);
    const cached = qualified.get(row.scriptId);

    if (cached) return cached;

    const source =
      loadedSource ??
      (await own(session.send("Debugger.getScriptSource", { scriptId: row.scriptId })))
        .scriptSource;
    const response = (responses.get(row.url) ?? []).find(
      (entry) =>
        entry.status >= 200 &&
        entry.status < 300 &&
        Buffer.from(source, "utf8").equals(entry.bytes),
    );

    assert.ok(
      response,
      "No successful renderer response exactly matches getScriptSource: " + row.url,
    );
    const v8Hash = row.hash;

    if (typeof v8Hash !== "string" || v8Hash.length === 0)
      throw new Error("The actual script has no V8 hash");

    const sha256 = createHash("sha256").update(source, "utf8").digest("hex");

    assert.equal(sha256, createHash("sha256").update(response.bytes).digest("hex"));
    const record = { row, source, sha256, bytes: response.bytes.byteLength, v8Hash };

    qualified.set(row.scriptId, record);

    return record;
  }

  /** @param {string} source @param {number} offset @param {string} scriptId */
  function locationAt(source, offset, scriptId) {
    const prefix = source.slice(0, offset);

    return {
      scriptId,
      lineNumber: prefix.split("\n").length - 1,
      columnNumber: offset - prefix.lastIndexOf("\n") - 1,
    };
  }

  /** @param {string} source @param {OGLocation} location */
  function offsetAt(source, location) {
    const lines = source.split("\n");
    let offset = 0;

    for (let index = 0; index < location.lineNumber; index++) {
      const line = lines[index];

      if (line === undefined)
        throw new Error("The paused source line is outside its loaded script");

      offset += line.length + 1;
    }

    return offset + (location.columnNumber ?? 0);
  }

  /** @param {string} source @param {number} offset @param {RegExpMatchArray} match @param {number} [after] */
  function callsiteContainsOffset(source, offset, match, after = 16) {
    assert.equal(typeof match.index, "number");
    const lineStart = source.lastIndexOf("\n", match.index) + 1;

    return (
      offset >= lineStart && offset <= /** @type {number} */ (match.index) + match[0].length + after
    );
  }

  /** @param {OGLocation} location @param {number} width */
  async function executable(location, width) {
    const possible = await own(
      session.send("Debugger.getPossibleBreakpoints", {
        start: { ...location, columnNumber: location.columnNumber ?? 0 },
        end: { ...location, columnNumber: (location.columnNumber ?? 0) + width },
        restrictToFunction: false,
      }),
    );

    assert.ok(
      possible.locations.some(
        (item) =>
          item.scriptId === location.scriptId &&
          item.lineNumber === location.lineNumber &&
          item.columnNumber === (location.columnNumber ?? 0),
      ),
      "The selected byte column is not an actual executable breakpoint",
    );
  }

  /** @param {string} name @param {OGLocation} location */
  function rememberLocation(name, location) {
    assert.equal(
      locations.some((item) => item.phase === name),
      false,
    );
    locations.push({
      phase: name,
      scriptId: location.scriptId,
      lineNumber: location.lineNumber,
      columnNumber: location.columnNumber ?? 0,
    });
  }

  /** @param {OGQualified[]} records @param {RegExp} expression */
  function sourceMatches(records, expression) {
    /** @type {Array<{record:OGQualified,match:RegExpMatchArray}>} */
    const matches = [];

    for (const record of records) {
      for (const match of record.source.matchAll(expression)) matches.push({ record, match });
    }

    return matches;
  }

  /** @param {OGQualified} record @param {string} name @param {number} offset */
  async function setGuardBreakpoint(name, record, offset) {
    const location = locationAt(record.source, offset, record.row.scriptId);

    await executable(location, 1);

    const result = await own(
      session.send("Debugger.setBreakpoint", {
        location: { ...location, columnNumber: location.columnNumber ?? 0 },
      }),
    );

    assert.deepEqual(result.actualLocation, location);
    guardBreakpoints.set(name, result.breakpointId);
    breakpointIds.add(result.breakpointId);
    guardScripts.set(record.row.scriptId, record);
    rememberLocation(name, location);
    const existing = guardAnchors.get(name);

    guardAnchors.set(
      name,
      existing ?? {
        record,
        offset,
        location,
        match: [],
      },
    );
  }

  /** @param {string} name @param {OGQualified} record @param {number} startOffset @param {number} endOffset */
  async function setGuardReturnBreakpoint(name, record, startOffset, endOffset) {
    const start = locationAt(record.source, startOffset, record.row.scriptId);
    const end = locationAt(record.source, endOffset, record.row.scriptId);
    const possible = await own(
      session.send("Debugger.getPossibleBreakpoints", {
        start: { ...start, columnNumber: start.columnNumber ?? 0 },
        end: { ...end, columnNumber: end.columnNumber ?? 0 },
        restrictToFunction: true,
      }),
    );
    const returns = possible.locations.filter(
      (location) => location.scriptId === record.row.scriptId && location.type === "return",
    );

    if (returns.length !== 1)
      throw new Error(
        "The source-qualified method has no unique executable normal return location",
      );

    const location = {
      scriptId: returns[0].scriptId,
      lineNumber: returns[0].lineNumber,
      columnNumber: returns[0].columnNumber,
    };
    const result = await own(
      session.send("Debugger.setBreakpoint", {
        location: { ...location, columnNumber: location.columnNumber ?? 0 },
      }),
    );

    assert.deepEqual(result.actualLocation, location);
    guardBreakpoints.set(name, result.breakpointId);
    breakpointIds.add(result.breakpointId);
    guardScripts.set(record.row.scriptId, record);
    rememberLocation(name, location);
    const existing = guardAnchors.get(name);

    guardAnchors.set(
      name,
      existing ?? {
        record,
        offset: startOffset,
        location,
        match: [],
      },
    );
  }

  async function qualifiedGuardScripts() {
    assertCurrent();

    while (responseTasks.size)
      await withFailureDeadline(
        // oxlint-disable-next-line unicorn/no-useless-spread -- This response-task batch is joined before qualification rechecks the live set.
        Promise.all([...responseTasks]),
        "Loaded application script responses did not finish",
        5_000,
      );

    /** @type {OGQualified[]} */
    const records = [];
    const origin = new URL(options.expectedUrl).origin;

    for (const row of scripts.values()) {
      if (row.executionContextId !== contextId || !row.url.startsWith(origin + "/")) continue;

      const loaded = await own(
        session.send("Debugger.getScriptSource", { scriptId: row.scriptId }),
      );
      const relevant =
        /\b(?:const|let)\s+[A-Za-z_$][\w$]*\s*=\s*async\s*(?:\(\s*value\s*\)|value)\s*=>\s*\{\s*(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*await\s+Promise\.race\s*\(/.test(
          loaded.scriptSource,
        ) ||
        /\bfor\s*\(\s*const\s+guard\s+of\s+guards\s*\)\s*\{\s*const\s+decision\s*=\s*await\s+wait\s*\(\s*guard\s*\(\s*context\s*\(\s*\)\s*\)\s*\)/.test(
          loaded.scriptSource,
        ) ||
        /\bconst\s+[A-Za-z_$][\w$]*\s*=\s*[A-Za-z_$][\w$]*\s*\.\s*handleNavigationEvent\s*\(/.test(
          loaded.scriptSource,
        ) ||
        /\bnavigateWithCommit\s*\([^)]{0,120}return\s+this\.trackDevelopmentNavigation/.test(
          loaded.scriptSource,
        ) ||
        /\bnavigateFromHistory\s*\([^)]{0,120}return\s+this\.trackDevelopmentNavigation/.test(
          loaded.scriptSource,
        );

      if (!relevant) continue;

      const record = await qualify(row, loaded.scriptSource);

      records.push(record);
      guardScripts.set(row.scriptId, record);
    }

    return records;
  }

  /** @param {string} name @param {string} target */
  function setGuardPhase(name, target) {
    if (!guardNavigationMode) throw new Error("The guard-navigation observer mode is not active");
    assertCurrent();
    assert.equal(guardPhase, undefined, "A guard navigation phase is already active");
    assert.equal(guardOperations.has(name), false);
    assert.equal(guardEntryOperations.has(name), false);
    assert.equal(guardInnerHistory.has(name), false);
    assert.equal(guardProvisionalOperations.has(name), false);
    assert.equal(guardOperationSignaled.has(name), false);
    assert.equal(guardEntryOperations.has(name), false);
    guardPhase = name;
    guardTarget = new URL(target, options.expectedUrl).href;
    guardController = undefined;
    guardWaitCalls.set(name, []);
    /** @type {PromiseWithResolvers<OGGuardOperation>} */
    const signal = Promise.withResolvers();

    void signal.promise.catch(() => undefined);
    guardOperationSignals.set(name, signal);
  }

  /** @param {string} name */
  function clearGuardPhase(name) {
    assert.equal(guardPhase, name);
    guardPhase = undefined;
    guardTarget = undefined;
  }

  /** @param {OGFrame} frame */
  async function qualifiedGuardFrame(frame) {
    const row = scripts.get(frame.location.scriptId);

    if (!row || row.executionContextId !== contextId)
      throw new Error("The paused guard-navigation frame is outside the selected default realm");

    let record = guardScripts.get(row.scriptId);

    if (!record) {
      const loaded = await own(
        session.send("Debugger.getScriptSource", { scriptId: row.scriptId }),
      );

      record = await qualify(row, loaded.scriptSource);
      guardScripts.set(row.scriptId, record);
    }

    return record;
  }

  /** @param {OGRemote} remote @param {string} name */
  async function remoteText(remote, name) {
    if (remote.type === "string" && typeof remote.value === "string") return remote.value;

    if (typeof remote.objectId !== "string")
      throw new Error(name + " is not an inspectable object or string");

    const result = await own(
      session.send("Runtime.callFunctionOn", {
        objectId: remote.objectId,
        functionDeclaration: "function() { return this.href; }",
        returnByValue: true,
        awaitPromise: false,
        objectGroup,
      }),
    );

    if (result.exceptionDetails || typeof result.result.value !== "string")
      throw new Error(name + " did not expose its actual URL", { cause: result.exceptionDetails });

    return result.result.value;
  }

  /** @param {OGRemote} event */
  async function nativeDestinationUrl(event) {
    if (typeof event.objectId !== "string")
      throw new Error("The original NavigationEvent object was not retained");

    const result = await own(
      session.send("Runtime.callFunctionOn", {
        objectId: event.objectId,
        functionDeclaration: "function() { return this.destination.url; }",
        returnByValue: true,
        awaitPromise: false,
        objectGroup,
      }),
    );

    if (result.exceptionDetails || typeof result.result.value !== "string")
      throw new Error("The actual NavigationEvent destination URL is unavailable", {
        cause: result.exceptionDetails,
      });

    return result.result.value;
  }

  /** @param {OGRemote} event */
  async function nativeEventSignal(event) {
    if (typeof event.objectId !== "string")
      throw new Error("The original NavigationEvent object was not retained");

    const result = await own(
      session.send("Runtime.callFunctionOn", {
        objectId: event.objectId,
        functionDeclaration: "function() { return this.signal; }",
        returnByValue: false,
        awaitPromise: false,
        objectGroup,
      }),
    );

    if (result.exceptionDetails || typeof result.result.objectId !== "string")
      throw new Error("The actual NavigationEvent signal is unavailable", {
        cause: result.exceptionDetails,
      });

    return result.result;
  }

  /** @param {OGRemote} callback */
  async function functionSource(callback) {
    if (callback.type !== "function" || typeof callback.objectId !== "string")
      throw new Error("The actual route guard function binding is unavailable");

    const result = await own(
      session.send("Runtime.callFunctionOn", {
        objectId: callback.objectId,
        functionDeclaration: "function() { return Function.prototype.toString.call(this); }",
        returnByValue: true,
        awaitPromise: false,
        objectGroup,
      }),
    );

    if (result.exceptionDetails || typeof result.result.value !== "string")
      throw new Error("The actual route guard source is unavailable", {
        cause: result.exceptionDetails,
      });

    return result.result.value.trim();
  }

  /** @param {string} source */
  async function qualifyGuardFunction(source) {
    while (responseTasks.size)
      await withFailureDeadline(
        // oxlint-disable-next-line unicorn/no-useless-spread -- This response-task batch is joined before qualification rechecks the live set.
        Promise.all([...responseTasks]),
        "The actual guard script response did not finish",
        5_000,
      );

    /** @type {Array<{record:OGQualified,offset:number}>} */
    const matches = [];
    const origin = new URL(options.expectedUrl).origin;

    for (const row of scripts.values()) {
      if (row.executionContextId !== contextId || !row.url.startsWith(origin + "/")) continue;

      const cached = guardScripts.get(row.scriptId);
      const loaded = cached
        ? { scriptSource: cached.source }
        : await own(session.send("Debugger.getScriptSource", { scriptId: row.scriptId }));
      const offset = loaded.scriptSource.indexOf(source);

      if (offset < 0) continue;

      if (loaded.scriptSource.indexOf(source, offset + source.length) >= 0)
        throw new Error("The actual route guard occurs more than once in one emitted script");

      const record = cached ?? (await qualify(row, loaded.scriptSource));

      guardScripts.set(row.scriptId, record);
      matches.push({ record, offset });
    }

    if (matches.length !== 1)
      throw new Error(
        "The actual route guard source has no unique successful-response-qualified script",
      );

    return matches[0];
  }

  /** @param {string} name @param {OGQualified} record @param {number} offset @param {string[]} match */
  function rememberGuardAnchor(name, record, offset, match) {
    const location = locationAt(record.source, offset, record.row.scriptId);

    guardAnchors.set(name, { record, offset, location, match });
  }

  async function armGuardNavigation() {
    if (!guardNavigationMode) throw new Error("The guard-navigation observer mode is not active");
    assert.equal(started, true);
    assert.equal(guardBreakpoints.size, 0);
    assert.equal(page.url(), options.expectedUrl);
    const tree = await own(session.send("Page.getFrameTree"));

    assert.equal(tree.frameTree.frame.id, mainFrameId);
    assert.equal(tree.frameTree.frame.url, options.expectedUrl);

    const defaults = [...contexts.values()].filter(
      (context) =>
        context.auxData?.frameId === mainFrameId &&
        context.auxData?.isDefault === true &&
        context.origin === new URL(options.expectedUrl).origin,
    );
    const context = defaults.length === 1 ? defaults[0] : undefined;

    assert.ok(context, "There must be one actual main-frame default realm for the guard journey");
    contextId = context.id;

    const records = await qualifiedGuardScripts();
    const waits = sourceMatches(
      records,
      /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*async\s*(?:\(\s*([A-Za-z_$][\w$]*)\s*\)|([A-Za-z_$][\w$]*))\s*=>\s*\{\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*await\s+Promise\.race\s*\(/g,
    );
    const loops = sourceMatches(
      records,
      /\bfor\s*\(\s*const\s+([A-Za-z_$][\w$]*)\s+of\s+([A-Za-z_$][\w$]*)\s*\)\s*\{\s*const\s+([A-Za-z_$][\w$]*)\s*=\s*await\s+([A-Za-z_$][\w$]*)\s*\(\s*\1\s*\(\s*context\s*\(\s*\)\s*\)\s*\)\s*;/g,
    );

    if (waits.length !== 1 || loops.length !== 1)
      throw new Error(
        "The emitted guard wait and actual guard-loop callsites are missing or ambiguous",
      );

    const wait = waits[0].match;

    assert.equal(typeof wait.index, "number");
    const waitValueName = wait[2] ?? wait[3];
    const firstWaitStatement =
      /\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*await\s+Promise\.race\s*\(/.exec(wait[0]);
    const waitBodyOffset = firstWaitStatement
      ? /** @type {number} */ (wait.index) + firstWaitStatement.index
      : -1;

    if (!waitValueName || waitBodyOffset < 0)
      throw new Error(
        "The emitted guard wait has no unique value parameter and pre-resolution entry",
      );

    const waitRecord = waits[0].record;

    rememberGuardAnchor("guard-wait", waitRecord, waitBodyOffset, wait);
    await setGuardBreakpoint("guard-wait", waitRecord, waitBodyOffset);

    const loop = loops[0];

    assert.equal(typeof loop.match.index, "number");
    const loopRecord = loop.record;

    rememberGuardAnchor(
      "guard-loop",
      loopRecord,
      /** @type {number} */ (loop.match.index),
      loop.match,
    );

    const nativeEntries = sourceMatches(
      records,
      /\basync\s+handleNavigationEvent\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*\)\s*\{\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\1\.destination\s*;/g,
    );
    const fallbackEntries = sourceMatches(
      records,
      /\bnavigateWithCommit\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*,[^{}]*\)\s*\{\s*try\s*\{\s*return\s+this\.trackDevelopmentNavigation\s*\(/g,
    );
    const historyEntries = sourceMatches(
      records,
      /\bnavigateFromHistory\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*\)\s*\{\s*try\s*\{\s*return\s+this\.trackDevelopmentNavigation\s*\(/g,
    );

    if (nativeEntries.length > 1 || fallbackEntries.length > 1 || historyEntries.length > 1)
      throw new Error("An actual Router method entry source is ambiguous");

    if (nativeEntries.length === 1) {
      const candidate = nativeEntries[0];

      assert.equal(typeof candidate.match.index, "number");
      const declaration = /\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=/.exec(candidate.match[0]);

      if (!declaration)
        throw new Error("The Navigation API method entry has no executable first statement");

      const offset = /** @type {number} */ (candidate.match.index) + declaration.index;

      rememberGuardAnchor("navigation-api-entry", candidate.record, offset, candidate.match);
      await setGuardBreakpoint("navigation-api-entry", candidate.record, offset);
    }

    if (fallbackEntries.length === 1) {
      const candidate = fallbackEntries[0];

      assert.equal(typeof candidate.match.index, "number");
      const offset =
        /** @type {number} */ (candidate.match.index) + candidate.match[0].lastIndexOf("return");

      rememberGuardAnchor("fallback-link-entry", candidate.record, offset, candidate.match);
      await setGuardBreakpoint("fallback-link-entry", candidate.record, offset);
    }

    if (historyEntries.length === 1) {
      const candidate = historyEntries[0];

      assert.equal(typeof candidate.match.index, "number");
      const offset =
        /** @type {number} */ (candidate.match.index) + candidate.match[0].lastIndexOf("return");

      rememberGuardAnchor("history-adapter-entry", candidate.record, offset, candidate.match);
      await setGuardBreakpoint("history-adapter-entry", candidate.record, offset);
    }

    /** @type {Array<{record:OGQualified,match:RegExpMatchArray,offset:number,workName:string,routerName:string,eventName:string,awaitOffset:number}>} */
    const nativeCandidates = [];

    for (const record of records) {
      const calls = [
        ...record.source.matchAll(
          /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*\.\s*handleNavigationEvent\s*\(\s*([A-Za-z_$][\w$]*)\s*,/g,
        ),
      ];
      const afters = [
        ...record.source.matchAll(
          /\bif\s*\(\s*this\.startup\s*\)\s*this\.latestStartup\s*=\s*([A-Za-z_$][\w$]*)\s*;/g,
        ),
      ];
      const awaits = [...record.source.matchAll(/\boutcome\s*=\s*await\s+([A-Za-z_$][\w$]*)\s*;/g)];

      for (const call of calls) {
        const workName = call[1];
        const routerName = call[2];
        const eventName = call[3];

        if (!workName || !routerName || !eventName) continue;

        const afterMatches = afters.filter(
          (after) =>
            after[1] === workName && after.index > call.index && after.index - call.index < 2_048,
        );
        const awaitMatches = awaits.filter(
          (awaited) =>
            awaited[1] === workName &&
            awaited.index > call.index &&
            awaited.index - call.index < 2_048,
        );

        if (afterMatches.length !== 1 || awaitMatches.length !== 1) continue;

        nativeCandidates.push({
          record,
          match: call,
          offset: afterMatches[0].index,
          workName,
          routerName,
          eventName,
          awaitOffset: awaitMatches[0].index,
        });
      }
    }

    if (nativeCandidates.length > 1)
      throw new Error("The emitted Navigation API owner work binding is ambiguous");

    if (nativeCandidates.length === 1) {
      const candidate = nativeCandidates[0];

      rememberGuardAnchor(
        "navigation-api-owner",
        candidate.record,
        candidate.offset,
        candidate.match,
      );
      await setGuardBreakpoint("navigation-api-owner", candidate.record, candidate.offset);
      guardAnchors.set("navigation-api-owner", {
        record: candidate.record,
        offset: candidate.offset,
        location: locationAt(
          candidate.record.source,
          candidate.offset,
          candidate.record.row.scriptId,
        ),
        match: candidate.match,
        awaitOffset: candidate.awaitOffset,
      });
    }

    /** @param {string} methodName @param {string} coreName @returns {Array<{record:OGQualified,start:number,end:number}>} */
    const returnCandidates = (methodName, coreName) => {
      /** @type {Array<{record:OGQualified,start:number,end:number}>} */
      const matches = [];

      for (const record of records) {
        const methods = [
          ...record.source.matchAll(new RegExp("\\b" + methodName + "\\s*\\(", "g")),
        ];

        for (const method of methods) {
          const nextMethod = record.source
            .slice(method.index + method[0].length)
            .search(
              /\b(?:navigateWithCommit|navigateFromHistory|navigateFromHistoryCore|handleNavigationEvent|observeHistory)\s*\(/,
            );
          const bodyEnd =
            nextMethod < 0 ? record.source.length : method.index + method[0].length + nextMethod;
          const body = record.source.slice(method.index, bodyEnd);
          const expression = new RegExp(
            "\\breturn\\s+this\\.trackDevelopmentNavigation\\s*\\(\\s*\\(\\)\\s*=>\\s*this\\." +
              coreName +
              "\\s*\\(",
          );
          const returned = expression.exec(body);

          if (!returned) continue;

          const start = method.index + returned.index;
          const catchOffset = record.source.indexOf("catch", start + returned[0].length);

          if (catchOffset < 0 || catchOffset > bodyEnd)
            throw new Error("The source-qualified owner return has no bounded synchronous catch");

          matches.push({ record, start, end: catchOffset });
        }
      }

      return matches;
    };

    const fallbackReturns = returnCandidates("navigateWithCommit", "navigateCore");
    const historyReturns = returnCandidates("navigateFromHistory", "navigateFromHistoryCore");

    if (fallbackReturns.length > 1 || historyReturns.length > 1)
      throw new Error("The emitted fallback or history owner return is ambiguous");

    if (fallbackReturns.length === 1) {
      const candidate = fallbackReturns[0];

      rememberGuardAnchor("fallback-link-owner", candidate.record, candidate.start, []);
      await setGuardReturnBreakpoint(
        "fallback-link-owner",
        candidate.record,
        candidate.start,
        candidate.end,
      );
    }

    if (historyReturns.length === 1) {
      const candidate = historyReturns[0];

      rememberGuardAnchor("history-adapter-owner", candidate.record, candidate.start, []);
      await setGuardReturnBreakpoint(
        "history-adapter-owner",
        candidate.record,
        candidate.start,
        candidate.end,
      );
    }

    if (
      !guardBreakpoints.has("navigation-api-entry") &&
      !guardBreakpoints.has("fallback-link-entry")
    )
      throw new Error("No source-qualified Router method entry can observe the selected link path");

    if (
      !guardBreakpoints.has("navigation-api-owner") &&
      !guardBreakpoints.has("fallback-link-owner") &&
      !guardBreakpoints.has("history-adapter-owner")
    )
      throw new Error("No actual original guard-navigation owner operation can be observed");
  }

  /** @param {OGGuardEntry} entry */
  async function retainGuardEntry(entry) {
    if (guardEntryOperations.has(entry.phase))
      throw new Error("More than one actual Router method entry matched the active phase");

    if (guardRouter) assert.equal(await same(guardRouter, entry.router), true);
    else guardRouter = entry.router;

    guardEntryOperations.set(entry.phase, entry);
  }

  /** @param {string} phase @returns {number} */
  function requiredGuardCalls(phase) {
    if (phase === "parent-denial" || phase === "redirect") return 1;

    if (phase === "allowed-page" || phase === "cached-back-denial" || phase === "supersession")
      return 2;

    throw new Error("The guard operation phase has no independent loop-call contract");
  }

  /** @param {string} phase */
  async function publishGuardOperation(phase) {
    const provisional = guardProvisionalOperations.get(phase);
    const waits = guardWaitCalls.get(phase);

    if (!provisional || !waits || waits.length < requiredGuardCalls(phase)) return;
    if (phase === "supersession" && !guardChildPromise) return;

    const entry = guardEntryOperations.get(phase);

    if (!entry) throw new Error("The provisional owner lost its source-linked method entry");

    assert.equal(await same(provisional.router, entry.router), true);
    assert.equal(provisional.target, entry.target);
    const firstController = waits[0]?.controller;

    if (!firstController)
      throw new Error("The actual guard loop has no navigation controller binding");

    for (const wait of waits) {
      assert.equal(wait.target, provisional.target);
      assert.equal(await same(wait.router, provisional.router), true);
      assert.equal(await same(wait.controller, firstController), true);
    }

    guardOperations.set(phase, provisional);
    guardProvisionalOperations.delete(phase);
  }

  /** @param {OGPause} params */
  async function inspectGuardEntry(params) {
    const frame = params.callFrames[0];

    if (!frame || !guardPhase || !guardTarget)
      throw new Error("A Router method entry arrived without an active guard phase");

    const hit = params.hitBreakpoints ?? [];
    const roles = [...guardBreakpoints.entries()].filter(
      ([name, breakpoint]) => name.endsWith("-entry") && hit.includes(breakpoint),
    );

    if (roles.length !== 1)
      throw new Error("The Router method entry pause is missing or ambiguous");

    const role = roles[0][0];

    const anchor = guardAnchors.get(role);

    assert.ok(anchor);
    assert.equal(frame.location.scriptId, anchor.record.row.scriptId);

    const router = await local(frame, "this");

    if (typeof router.objectId !== "string")
      throw new Error("The actual Router method receiver is unavailable");

    if (role === "navigation-api-entry") {
      const eventName = anchor.match[1];
      const callbackName = anchor.match[2];

      if (!eventName || !callbackName)
        throw new Error("The actual Navigation API method parameter names are unavailable");

      const event = await exactFrameBinding(frame, eventName);
      const afterCommit = await exactFrameBinding(frame, callbackName);

      if (afterCommit.type !== "function")
        throw new Error("The actual Navigation API after-commit argument is not a function");

      const caller = params.callFrames[1];

      if (!caller) throw new Error("The Navigation API method entry has no callsite frame");

      const callerRecord = await qualifiedGuardFrame(caller);
      const callsites = [
        ...callerRecord.source.matchAll(
          /\b([A-Za-z_$][\w$]*)\s*\.\s*handleNavigationEvent\s*\(\s*([A-Za-z_$][\w$]*)\s*,/g,
        ),
      ];
      const callerOffset = offsetAt(callerRecord.source, caller.location);
      const calls = callsites.filter((match) =>
        callsiteContainsOffset(callerRecord.source, callerOffset, match),
      );

      if (calls.length !== 1)
        throw new Error(
          "The actual Navigation API caller, receiver, or event argument is ambiguous",
        );

      const routerName = calls[0][1];
      const callerEventName = calls[0][2];

      if (!routerName || !callerEventName)
        throw new Error("The actual Navigation API caller bindings are unavailable");

      const callerRouter = await exactFrameBinding(caller, routerName);
      const callerEvent = await exactFrameBinding(caller, callerEventName);

      assert.equal(await same(router, callerRouter), true);
      assert.equal(await same(event, callerEvent), true);

      const targetHref = new URL(await nativeDestinationUrl(event), options.expectedUrl).href;

      assert.equal(targetHref, guardTarget);

      const invocation = {
        receiverObjectId: objectId(router),
        routerIdentityMatched: true,
        eventObjectId: objectId(event),
        afterCommitObjectId: objectId(afterCommit),
        target: targetHref,
      };

      await retainGuardEntry({
        phase: guardPhase,
        mode: "navigation-api",
        target: targetHref,
        router,
        event,
        afterCommit,
        script: anchor.record,
        location: frame.location,
        callerScript: callerRecord,
        callerLocation: caller.location,
        invocation,
      });

      return;
    }

    if (role === "fallback-link-entry") {
      const targetName = anchor.match[1];
      const optionsName = anchor.match[2];
      const onCommitName = anchor.match[3];

      if (!targetName || !optionsName || !onCommitName)
        throw new Error("The actual navigateWithCommit parameter names are unavailable");

      const targetArg = await exactFrameBinding(frame, targetName);
      const optionsArg = await exactFrameBinding(frame, optionsName);
      const onCommitArg = await exactFrameBinding(frame, onCommitName);

      if (optionsArg.type !== "object" || onCommitArg.type !== "function")
        throw new Error(
          "The actual navigateWithCommit options or callback argument is unavailable",
        );

      const caller = params.callFrames[1];

      if (!caller) throw new Error("The fallback method entry has no runFallback callsite");

      const callerRecord = await qualifiedGuardFrame(caller);
      const calls = [
        ...callerRecord.source.matchAll(
          /\b([A-Za-z_$][\w$]*)\s*\.\s*navigateWithCommit\s*\(\s*([A-Za-z_$][\w$]*)\s*\.\s*target\s*,\s*\{\s*history\s*:\s*\2\s*\.\s*history\s*,\s*state\s*:\s*null\s*\}\s*,/g,
        ),
      ];
      const callerOffset = offsetAt(callerRecord.source, caller.location);
      const matchingCalls = calls.filter((match) =>
        callsiteContainsOffset(callerRecord.source, callerOffset, match, 28),
      );

      if (matchingCalls.length !== 1)
        throw new Error("The actual runFallback navigateWithCommit callsite is ambiguous");

      const routerName = matchingCalls[0][1];
      const callName = matchingCalls[0][2];

      if (!routerName || !callName)
        throw new Error("The actual fallback caller bindings are incomplete");

      const callerRouter = await exactFrameBinding(caller, routerName);
      const call = await exactFrameBinding(caller, callName);
      const callTarget = await data(call, "target");

      assert.equal(await same(router, callerRouter), true);
      assert.equal(await same(targetArg, callTarget), true);

      const targetHref = new URL(
        await remoteText(targetArg, "The actual navigateWithCommit target"),
        options.expectedUrl,
      ).href;

      assert.equal(targetHref, guardTarget);

      const history = await data(optionsArg, "history");
      const state = await data(optionsArg, "state");

      assert.equal(history.value, (await data(call, "history")).value);
      assert.equal(state.value, null);

      const invocation = {
        receiverObjectId: objectId(router),
        routerIdentityMatched: true,
        callerRouterObjectId: objectId(callerRouter),
        targetArgumentObjectId: objectId(targetArg),
        callerTargetObjectId: objectId(callTarget),
        optionsObjectId: objectId(optionsArg),
        onCommitObjectId: objectId(onCommitArg),
        history: history.value,
        state: state.value,
        target: targetHref,
      };

      await retainGuardEntry({
        phase: guardPhase,
        mode: "fallback-link",
        target: targetHref,
        router,
        targetArg,
        optionsArg,
        onCommitArg,
        script: anchor.record,
        location: frame.location,
        callerScript: callerRecord,
        callerLocation: caller.location,
        invocation,
      });

      return;
    }

    if (role !== "history-adapter-entry") throw new Error("The method entry role is unsupported");

    const entryName = anchor.match[1];
    const signalName = anchor.match[2];

    if (!entryName || !signalName)
      throw new Error("The actual navigateFromHistory parameter names are unavailable");

    const entry = await exactFrameBinding(frame, entryName);
    const signal = await exactFrameBinding(frame, signalName);
    const entryUrl = await data(entry, "url");

    if (typeof entryUrl.value !== "string")
      throw new Error("The actual history traversal entry has no string URL");

    const targetHref = new URL(entryUrl.value, options.expectedUrl).href;

    assert.equal(targetHref, guardTarget);

    const caller = params.callFrames[1];

    if (!caller) throw new Error("The history method entry has no actual caller");

    const callerRecord = await qualifiedGuardFrame(caller);
    const traverseCalls = [
      ...callerRecord.source.matchAll(
        /\bonTraverse\s*:\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*\)\s*=>\s*this\.navigateFromHistory\s*\(\s*\1\s*,\s*\2\s*\)/g,
      ),
    ];
    const callerOffset = offsetAt(callerRecord.source, caller.location);
    const traversals = traverseCalls.filter((match) =>
      callsiteContainsOffset(callerRecord.source, callerOffset, match),
    );

    if (traversals.length === 0) {
      const nativeEntry = guardEntryOperations.get(guardPhase);
      const methods = [
        ...callerRecord.source.matchAll(
          /\basync\s+handleNavigationEvent\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*\)/g,
        ),
      ];
      const functionOffset = caller.functionLocation
        ? offsetAt(callerRecord.source, caller.functionLocation)
        : -1;
      const ownerMethods = methods.filter((match) => {
        const nextMethod = callerRecord.source.indexOf("observeHistory(", match.index);
        const endOffset = nextMethod < 0 ? callerRecord.source.length : nextMethod;

        return functionOffset >= match.index && functionOffset < endOffset;
      });

      if (ownerMethods.length !== 1 || nativeEntry?.mode !== "navigation-api" || !nativeEntry.event)
        throw new Error(
          "The history method was not entered through a qualified onTraverse or Navigation API caller",
        );

      const eventName = ownerMethods[0][1];

      if (!eventName) throw new Error("The actual NavigationEvent binding is unavailable");

      const historyCallSites = [
        ...callerRecord.source.matchAll(/\bthis\s*\.\s*navigateFromHistory\s*\(\s*\{/g),
      ].filter((match) => callsiteContainsOffset(callerRecord.source, callerOffset, match));

      if (historyCallSites.length !== 1)
        throw new Error("The actual handleNavigationEvent history callsite is ambiguous");

      const callerEvent = await exactFrameBinding(caller, eventName);
      const eventSignal = await nativeEventSignal(nativeEntry.event);

      assert.equal(await same(router, nativeEntry.router), true);
      assert.equal(await same(callerEvent, nativeEntry.event), true);
      assert.equal(await same(signal, eventSignal), true);
      assert.equal(targetHref, nativeEntry.target);

      if (guardInnerHistory.has(guardPhase))
        throw new Error("More than one inner history invocation matched the native phase");

      guardInnerHistory.set(guardPhase, {
        router,
        entry,
        signal,
        target: targetHref,
        script: anchor.record,
        location: frame.location,
        callerScript: callerRecord,
        callerLocation: caller.location,
      });

      return;
    }

    if (traversals.length !== 1)
      throw new Error("The actual BrowserHistoryAdapter onTraverse caller is ambiguous");

    const callerEntry = await exactFrameBinding(caller, traversals[0][1]);
    const callerSignal = await exactFrameBinding(caller, traversals[0][2]);
    const callerRouter = await local(caller, "this");

    assert.equal(await same(router, callerRouter), true);
    assert.equal(await same(entry, callerEntry), true);
    assert.equal(await same(signal, callerSignal), true);

    const invocation = {
      receiverObjectId: objectId(router),
      routerIdentityMatched: true,
      callerRouterObjectId: objectId(callerRouter),
      entryObjectId: objectId(entry),
      callerEntryObjectId: objectId(callerEntry),
      signalObjectId: objectId(signal),
      callerSignalObjectId: objectId(callerSignal),
      target: targetHref,
    };

    await retainGuardEntry({
      phase: guardPhase,
      mode: "history-adapter",
      target: targetHref,
      router,
      entry,
      signal,
      script: anchor.record,
      location: frame.location,
      callerScript: callerRecord,
      callerLocation: caller.location,
      invocation,
    });
  }

  /** @param {OGPause} params */
  async function inspectGuardWait(params) {
    const frame = params.callFrames[0];

    if (!frame) throw new Error("The actual guard wait pause has no frame");

    const caller = params.callFrames[1];

    if (!caller) throw new Error("The actual guard wait pause has no guard-loop caller");

    const waitAnchor = guardAnchors.get("guard-wait");

    assert.ok(waitAnchor);
    assert.equal(frame.location.scriptId, waitAnchor.record.row.scriptId);
    const waitBinding = waitAnchor.match[2] ?? waitAnchor.match[3];

    if (typeof waitBinding !== "string")
      throw new Error("The original guard wait parameter name is unavailable");

    const loopRecord = await qualifiedGuardFrame(caller);
    const loopMatches = [
      ...loopRecord.source.matchAll(
        /\bfor\s*\(\s*const\s+([A-Za-z_$][\w$]*)\s+of\s+([A-Za-z_$][\w$]*)\s*\)\s*\{\s*const\s+([A-Za-z_$][\w$]*)\s*=\s*await\s+([A-Za-z_$][\w$]*)\s*\(\s*\1\s*\(\s*context\s*\(\s*\)\s*\)\s*\)\s*;/g,
      ),
    ];
    const callerOffset = offsetAt(loopRecord.source, caller.location);
    const callsites = loopMatches.filter((match) =>
      callsiteContainsOffset(loopRecord.source, callerOffset, match),
    );

    if (callsites.length === 0)
      throw new Error("The paused guard wait has no source-linked guard-loop callsite");

    if (callsites.length !== 1) throw new Error("The paused guard-loop callsite is ambiguous");

    const callsite = callsites[0];
    const guardName = callsite[1];

    if (!guardName) throw new Error("The actual guard-loop callback name is unavailable");

    const selectedRemote = await local(caller, "selected");
    const selectedText = await remoteText(selectedRemote, "The selected route URL");
    const selectedUrl = new URL(selectedText, options.expectedUrl).href;

    if (selectedUrl !== guardTarget)
      throw new Error("The actual guard wait belongs to a different selected navigation target");

    const guard = await exactFrameBinding(caller, guardName);
    const source = await functionSource(guard);
    let kind;

    if (
      source.includes("guard-hold-child") &&
      source.includes("hesperia-guard-release") &&
      source.includes("child-aborted") &&
      source.includes("child-released")
    ) {
      kind = "child";
    } else if (
      source.includes("guard-parent-deny") &&
      source.includes("guard-redirect-root") &&
      source.includes("|root:")
    ) {
      kind = "root";
    } else {
      throw new Error(
        "The actual guard-loop callback is not the byte-qualified fixture root or child guard",
      );
    }

    const qualified = await qualifyGuardFunction(source);
    const value = await exactFrameValue(frame, waitBinding);
    const router = await local(caller, "this");
    const controller = await exactFrameBinding(caller, "controller");

    if (typeof router.objectId !== "string")
      throw new Error("The actual guard-loop Router receiver is unavailable");

    const targetPhase = guardPhase;

    if (!targetPhase) throw new Error("The guard phase closed while its guard call was paused");

    const ownerEntry = guardEntryOperations.get(targetPhase);

    if (!guardRouter || !ownerEntry)
      throw new Error("The guard loop ran before its original Router method entry was retained");

    assert.equal(await same(guardRouter, router), true);
    assert.equal(await same(ownerEntry.router, router), true);

    if (guardController) assert.equal(await same(guardController, controller), true);
    else guardController = controller;

    assert.equal(ownerEntry.target, selectedUrl);

    const observations = guardWaitCalls.get(targetPhase);

    if (!observations) throw new Error("The active guard phase has no call record");

    const valueType = value.subtype === "promise" ? "promise" : value.type;
    const observation = {
      kind,
      target: selectedUrl,
      valueType,
      value: value.type === "boolean" ? value.value : undefined,
      promise: value.subtype === "promise" ? value : undefined,
      guardSource: qualified.record,
      guardLocation: locationAt(
        qualified.record.source,
        qualified.offset,
        qualified.record.row.scriptId,
      ),
      loopSource: loopRecord,
      loopLocation: caller.location,
      waitSource: waitAnchor.record,
      waitLocation: frame.location,
      router,
      controller,
    };

    observations.push(observation);

    if (targetPhase === "supersession" && kind === "child" && value.subtype === "promise") {
      if (guardChildPromise)
        throw new Error(
          "More than one original held child-guard Promise matched the supersession phase",
        );

      guardChildPromise = value;
    }

    await publishGuardOperation(targetPhase);
  }

  /** @param {OGRemote} returned */
  async function retainReturnedPromise(returned) {
    if (returned.subtype !== "promise")
      throw new Error("The original owner normal return is not a Promise");

    const retained = await own(
      session.send("Runtime.callFunctionOn", {
        objectId: objectId(returned),
        functionDeclaration: "function() { return this; }",
        returnByValue: false,
        awaitPromise: false,
        objectGroup,
      }),
    );

    if (retained.exceptionDetails || retained.result.subtype !== "promise")
      throw new Error("The original returned Promise could not be retained", {
        cause: retained.exceptionDetails,
      });

    assert.equal(await same(returned, retained.result), true);

    return retained.result;
  }

  /** @param {OGPause} params */
  async function inspectGuardOwner(params) {
    const frame = params.callFrames[0];

    if (!frame || !guardPhase || !guardTarget)
      throw new Error("An owner-operation breakpoint arrived without an active guard phase");

    const row = scripts.get(frame.location.scriptId);

    if (!row || row.executionContextId !== contextId)
      throw new Error("The owner-operation pause is outside the selected default realm");

    const hit = params.hitBreakpoints ?? [];
    let mode;
    let promise;
    let router;
    let target;
    let callerRecord;
    let callerLocation;
    let ownerRecord;
    let invocation;

    if (
      guardBreakpoints.get("navigation-api-owner") &&
      hit.includes(/** @type {string} */ (guardBreakpoints.get("navigation-api-owner")))
    ) {
      const anchor = guardAnchors.get("navigation-api-owner");
      const entry = guardEntryOperations.get(guardPhase);

      assert.ok(anchor);

      if (!entry || entry.mode !== "navigation-api")
        throw new Error("The native work cut has no matching original handleNavigationEvent entry");

      assert.equal(frame.location.scriptId, anchor.record.row.scriptId);
      const match = anchor.match;
      const workName = match[1];
      const routerName = match[2];
      const eventName = match[3];

      if (!workName || !routerName || !eventName)
        throw new Error("The actual Navigation API owner lexical names are unavailable");

      const nativeCall = sourceMatches(
        [anchor.record],
        /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*\.\s*handleNavigationEvent\s*\(\s*([A-Za-z_$][\w$]*)\s*,/g,
      ).filter(
        (candidate) =>
          candidate.match[1] === workName &&
          candidate.match[2] === routerName &&
          candidate.match[3] === eventName,
      );

      if (nativeCall.length !== 1)
        throw new Error("The actual Navigation API owner callsite is missing or ambiguous");

      const actualOffset = offsetAt(anchor.record.source, frame.location);

      assert.equal(typeof nativeCall[0].match.index, "number");

      if (
        !(
          /** @type {number} */ (nativeCall[0].match.index) < actualOffset &&
          typeof anchor.awaitOffset === "number" &&
          actualOffset < anchor.awaitOffset
        )
      )
        throw new Error(
          "The native original work pause is outside the actual call-before-await cut",
        );

      router = await exactFrameBinding(frame, routerName);
      promise = await exactFrameBinding(frame, workName);
      const event = await exactFrameBinding(frame, eventName);
      const targetHref = new URL(await nativeDestinationUrl(event), options.expectedUrl).href;

      assert.equal(await same(router, entry.router), true);
      assert.equal(await same(event, entry.event), true);

      if (!guardRouter)
        throw new Error("The original operation has no same-session method-entry Router identity");

      assert.equal(await same(router, guardRouter), true);
      assert.equal(targetHref, entry.target);
      assert.equal(targetHref, guardTarget);

      mode = entry.mode;
      target = targetHref;
      callerRecord = entry.callerScript;
      callerLocation = entry.callerLocation;
      ownerRecord = anchor.record;
      invocation = entry.invocation;
    } else if (
      guardBreakpoints.get("fallback-link-owner") &&
      hit.includes(/** @type {string} */ (guardBreakpoints.get("fallback-link-owner")))
    ) {
      const anchor = guardAnchors.get("fallback-link-owner");
      const entry = guardEntryOperations.get(guardPhase);

      assert.ok(anchor);

      if (!entry || entry.mode !== "fallback-link")
        throw new Error("The fallback RETURN has no matching original navigateWithCommit entry");

      assert.equal(frame.location.scriptId, anchor.location.scriptId);

      if (!frame.returnValue)
        throw new Error("The fallback owner RETURN did not expose CallFrame.returnValue");

      promise = await retainReturnedPromise(frame.returnValue);
      router = await local(frame, "this");
      const targetArg = await local(frame, "target");
      const optionsArg = await local(frame, "options");
      const onCommitArg = await local(frame, "onCommit");

      assert.equal(await same(router, entry.router), true);
      assert.equal(await same(targetArg, entry.targetArg), true);
      assert.equal(await same(optionsArg, entry.optionsArg), true);
      assert.equal(await same(onCommitArg, entry.onCommitArg), true);

      if (!guardRouter)
        throw new Error("The original operation has no same-session method-entry Router identity");

      assert.equal(await same(router, guardRouter), true);

      const targetHref = new URL(
        await remoteText(targetArg, "The actual navigateWithCommit target"),
        options.expectedUrl,
      ).href;

      assert.equal(targetHref, entry.target);
      assert.equal(targetHref, guardTarget);

      mode = entry.mode;
      target = targetHref;
      callerRecord = entry.callerScript;
      callerLocation = entry.callerLocation;
      ownerRecord = anchor.record;
      invocation = entry.invocation;
    } else if (
      guardBreakpoints.get("history-adapter-owner") &&
      hit.includes(/** @type {string} */ (guardBreakpoints.get("history-adapter-owner")))
    ) {
      const anchor = guardAnchors.get("history-adapter-owner");

      assert.ok(anchor);

      if (!frame.returnValue)
        throw new Error("The history owner RETURN did not expose CallFrame.returnValue");

      const caller = params.callFrames[1];

      if (!caller) throw new Error("The history owner has no actual traversal caller");

      const callerRecordAtReturn = await qualifiedGuardFrame(caller);
      const callerOffset = offsetAt(callerRecordAtReturn.source, caller.location);
      const traverseCalls = [
        ...callerRecordAtReturn.source.matchAll(
          /\bonTraverse\s*:\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*\)\s*=>\s*this\.navigateFromHistory\s*\(\s*\1\s*,\s*\2\s*\)/g,
        ),
      ].filter((candidate) =>
        callsiteContainsOffset(callerRecordAtReturn.source, callerOffset, candidate),
      );

      if (traverseCalls.length === 0) {
        const entry = guardEntryOperations.get(guardPhase);
        const innerHistory = guardInnerHistory.get(guardPhase);
        const methods = [
          ...callerRecordAtReturn.source.matchAll(
            /\basync\s+handleNavigationEvent\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*\)/g,
          ),
        ];
        const functionOffset = caller.functionLocation
          ? offsetAt(callerRecordAtReturn.source, caller.functionLocation)
          : -1;
        const ownerMethods = methods.filter((candidate) => {
          const nextMethod = callerRecordAtReturn.source.indexOf(
            "observeHistory(",
            candidate.index,
          );
          const endOffset = nextMethod < 0 ? callerRecordAtReturn.source.length : nextMethod;

          return functionOffset >= candidate.index && functionOffset < endOffset;
        });

        if (ownerMethods.length !== 1 || entry?.mode !== "navigation-api" || !innerHistory)
          throw new Error(
            "The history return was not reached through its retained Navigation API entry",
          );

        router = await local(frame, "this");
        const historyEntry = await exactFrameBinding(frame, "entry");
        const signal = await exactFrameBinding(frame, "signal");
        const entryUrl = await data(historyEntry, "url");

        if (typeof entryUrl.value !== "string")
          throw new Error("The original native history result has no traversal URL");

        target = new URL(entryUrl.value, options.expectedUrl).href;
        assert.equal(await same(router, entry.router), true);
        assert.equal(await same(router, innerHistory.router), true);
        assert.equal(await same(historyEntry, innerHistory.entry), true);
        assert.equal(await same(signal, innerHistory.signal), true);
        assert.equal(target, entry.target);
        assert.equal(target, innerHistory.target);
        assert.equal(target, guardTarget);
        assert.equal(callerRecordAtReturn.row.scriptId, innerHistory.callerScript.row.scriptId);

        await retainReturnedPromise(frame.returnValue);

        return;
      }

      if (traverseCalls.length !== 1)
        throw new Error("The actual onTraverse return caller is ambiguous");

      const entry = guardEntryOperations.get(guardPhase);

      if (!entry || entry.mode !== "history-adapter")
        throw new Error("The onTraverse RETURN has no matching original navigateFromHistory entry");

      if (callerRecordAtReturn.row.scriptId !== entry.callerScript.row.scriptId)
        throw new Error(
          "The onTraverse return caller differs from its original method-entry caller",
        );

      promise = await retainReturnedPromise(frame.returnValue);
      router = await local(frame, "this");
      const historyEntry = await exactFrameBinding(frame, "entry");
      const signal = await exactFrameBinding(frame, "signal");

      assert.equal(await same(router, entry.router), true);
      assert.equal(await same(historyEntry, entry.entry), true);
      assert.equal(await same(signal, entry.signal), true);

      if (!guardRouter)
        throw new Error("The original operation has no same-session method-entry Router identity");

      assert.equal(await same(router, guardRouter), true);

      const entryUrl = await data(historyEntry, "url");

      if (typeof entryUrl.value !== "string")
        throw new Error("The actual history result has no traversal URL");

      target = new URL(entryUrl.value, options.expectedUrl).href;
      assert.equal(target, entry.target);
      assert.equal(target, guardTarget);

      mode = entry.mode;
      callerRecord = entry.callerScript;
      callerLocation = entry.callerLocation;
      ownerRecord = anchor.record;
      invocation = entry.invocation;
    } else {
      throw new Error("The actual owner pause did not match a selected guard-navigation operation");
    }

    if (
      !mode ||
      typeof target !== "string" ||
      !invocation ||
      !promise ||
      promise.subtype !== "promise" ||
      !router ||
      !callerRecord ||
      !callerLocation ||
      !ownerRecord
    )
      throw new Error(
        "The original owner operation did not retain its Promise, Router, caller, arguments and source",
      );

    if (guardOperations.has(guardPhase) || guardProvisionalOperations.has(guardPhase))
      throw new Error("More than one original owner operation matched the active phase");

    if (!guardRouter)
      throw new Error("The original operation has no same-session method-entry Router identity");

    assert.equal(await same(guardRouter, router), true);
    const methodEntry = guardEntryOperations.get(guardPhase);

    if (!methodEntry || methodEntry.mode !== mode || methodEntry.target !== target)
      throw new Error("The owner result has no matching source-linked actual method entry");

    assert.equal(await same(methodEntry.router, router), true);

    const operation = {
      phase: guardPhase,
      mode,
      target,
      promise,
      router,
      script: ownerRecord,
      location: frame.location,
      callerScript: callerRecord,
      callerLocation,
      sourceKind: mode,
      invocation,
      entryScript: methodEntry.script,
      entryLocation: methodEntry.location,
      entryMode: methodEntry.mode,
    };

    guardProvisionalOperations.set(guardPhase, operation);
    await publishGuardOperation(guardPhase);
  }

  /** @param {string} phase */
  async function captureGuardOperation(phase) {
    const signal = guardOperationSignals.get(phase);

    if (!signal) throw new Error("The guard phase was not armed: " + phase);

    return await checkpoint(
      signal.promise,
      "No original source-qualified owner operation was captured for " + phase,
    );
  }

  /** @param {OGGuardOperation} operation */
  async function assertGuardOperationPending(operation) {
    const promise = operation.promise;

    if (!promise || typeof promise !== "object")
      throw new Error("The captured guard owner has no original Promise");

    assert.equal(await promiseState(/** @type {OGRemote} */ (promise)), "pending");
  }

  /** @param {string} phase */
  async function assertGuardChildPending(phase) {
    if (phase !== "supersession" || !guardChildPromise)
      throw new Error("The original held child guard Promise was not captured");

    assert.equal(await promiseState(guardChildPromise), "pending");
  }

  /** @param {string} phase */
  async function settleGuardOperation(phase) {
    const operation = guardOperations.get(phase);

    if (!operation) throw new Error("The original owner operation was not captured for " + phase);

    const promise = operation.promise;

    assert.notEqual(await promiseState(promise), "rejected");

    const settled = await withFailureDeadline(
      own(
        session.send("Runtime.awaitPromise", {
          promiseObjectId: objectId(promise),
          returnByValue: false,
        }),
      ),
      "The original " + phase + " owner Promise did not settle",
    );

    if (settled.exceptionDetails)
      throw new Error("The original " + phase + " owner Promise rejected", {
        cause: settled.exceptionDetails,
      });

    const state = await promiseState(promise);

    assert.equal(
      state,
      "fulfilled",
      "The original owner operation must fulfill its navigation result",
    );

    if (
      !settled.result ||
      settled.result.type !== "object" ||
      typeof settled.result.objectId !== "string"
    )
      throw new Error(
        "The original owner operation did not fulfill with an inspectable NavigationResult",
      );

    const retainedResult = await own(
      session.send("Runtime.callFunctionOn", {
        objectId: settled.result.objectId,
        functionDeclaration: "function() { return this; }",
        returnByValue: false,
        awaitPromise: false,
        objectGroup,
      }),
    );

    if (retainedResult.exceptionDetails || retainedResult.result.type !== "object")
      throw new Error("The original owner result could not be retained", {
        cause: retainedResult.exceptionDetails,
      });

    assert.equal(await same(settled.result, retainedResult.result), true);
    const status = await data(retainedResult.result, "status");
    const url = await data(retainedResult.result, "url");

    if (typeof status.value !== "string" || typeof url.value !== "string")
      throw new Error("The original NavigationResult has no own string status and URL fields");

    const record = { status: status.value, url: url.value };

    operation.result = record;
    guardOperations.set(phase, operation);

    return { operation, result: record, state };
  }

  /** @param {string} phase @param {string} status @param {string} [expectedUrl] */
  async function awaitGuardOperation(phase, status, expectedUrl) {
    const operation = await captureGuardOperation(phase);
    const settled = await settleGuardOperation(phase);
    const resultUrl = settled.result.url;

    assert.equal(settled.result.status, status);
    assert.equal(typeof resultUrl, "string");

    const captured = guardOperations.get(phase);

    if (!captured) throw new Error("The original owner operation disappeared for " + phase);

    const expected = expectedUrl ?? captured.target;

    if (phase !== "redirect") assert.equal(resultUrl, expected);

    const waits = guardWaitCalls.get(phase) ?? [];

    if (phase === "parent-denial") {
      assert.equal(waits.length, 1);
      assert.equal(waits[0].kind, "root");
      assert.equal(waits[0].valueType, "boolean");
      assert.equal(waits[0].value, false);
    } else if (phase === "allowed-page") {
      assert.equal(waits.length, 2);
      assert.equal(waits[0].kind, "root");
      assert.equal(waits[0].value, true);
      assert.equal(waits[1].kind, "child");
      assert.equal(waits[1].value, true);
    } else if (phase === "cached-back-denial") {
      assert.equal(waits.length, 2);
      assert.equal(waits[0].kind, "root");
      assert.equal(waits[0].value, true);
      assert.equal(waits[1].kind, "child");
      assert.equal(waits[1].value, false);
    } else if (phase === "supersession") {
      assert.equal(waits.length, 2);
      assert.equal(waits[0].kind, "root");
      assert.equal(waits[0].value, true);
      assert.equal(waits[1].kind, "child");
      assert.equal(waits[1].valueType, "promise");
      assert.equal(waits[1].promise?.objectId, guardChildPromise?.objectId);
      assert.equal(await promiseState(/** @type {OGRemote} */ (operation.promise)), "fulfilled");
      assert.equal(await promiseState(/** @type {OGRemote} */ (guardChildPromise)), "pending");
    } else if (phase === "redirect") {
      assert.ok(waits.length >= 1);
      assert.equal(waits[0].kind, "root");
      assert.equal(waits[0].target, operation.target);
    }

    return {
      phase,
      mode: operation.mode,
      target: operation.target,
      result: { status: settled.result.status, url: resultUrl },
      owner: {
        url: operation.script.row.url,
        scriptId: operation.script.row.scriptId,
        sha256: operation.script.sha256,
        bytes: operation.script.bytes,
        v8Hash: operation.script.v8Hash,
        lineNumber: operation.location.lineNumber,
        columnNumber: operation.location.columnNumber ?? 0,
      },
      caller: {
        url: operation.callerScript.row.url,
        scriptId: operation.callerScript.row.scriptId,
        sha256: operation.callerScript.sha256,
        bytes: operation.callerScript.bytes,
        v8Hash: operation.callerScript.v8Hash,
        lineNumber: operation.callerLocation.lineNumber,
        columnNumber: operation.callerLocation.columnNumber ?? 0,
      },
      promiseObjectId: objectId(operation.promise),
      routerIdentityMatched: true,
      methodEntry: {
        method:
          operation.entryMode === "navigation-api"
            ? "handleNavigationEvent"
            : operation.entryMode === "fallback-link"
              ? "navigateWithCommit"
              : "navigateFromHistory",
        mode: operation.entryMode,
        target: operation.target,
        url: operation.entryScript.row.url,
        scriptId: operation.entryScript.row.scriptId,
        sha256: operation.entryScript.sha256,
        bytes: operation.entryScript.bytes,
        v8Hash: operation.entryScript.v8Hash,
        lineNumber: operation.entryLocation.lineNumber,
        columnNumber: operation.entryLocation.columnNumber ?? 0,
      },
      invocation: operation.invocation,
      guardCalls: waits.map((item) => ({
        kind: item.kind,
        target: item.target,
        valueType: item.valueType,
        value: item.value,
        promiseObjectId: item.promise ? objectId(item.promise) : undefined,
        controllerObjectId: objectId(item.controller),
        scriptId: item.guardSource.row.scriptId,
        url: item.guardSource.row.url,
        sha256: item.guardSource.sha256,
        bytes: item.guardSource.bytes,
        v8Hash: item.guardSource.v8Hash,
        lineNumber: item.guardLocation.lineNumber,
        columnNumber: item.guardLocation.columnNumber ?? 0,
        guardLoop: {
          url: item.loopSource.row.url,
          scriptId: item.loopSource.row.scriptId,
          sha256: item.loopSource.sha256,
          bytes: item.loopSource.bytes,
          v8Hash: item.loopSource.v8Hash,
          lineNumber: item.loopLocation.lineNumber,
          columnNumber: item.loopLocation.columnNumber ?? 0,
        },
        wait: {
          url: item.waitSource.row.url,
          scriptId: item.waitSource.row.scriptId,
          sha256: item.waitSource.sha256,
          bytes: item.waitSource.bytes,
          v8Hash: item.waitSource.v8Hash,
          lineNumber: item.waitLocation.lineNumber,
          columnNumber: item.waitLocation.columnNumber ?? 0,
        },
      })),
    };
  }

  /** @param {string} phase @returns {Promise<{state:string,result:true,objectId:string}>} */
  async function awaitGuardChild(phase) {
    if (phase !== "supersession" || !guardChildPromise)
      throw new Error("The actual held child-guard Promise is unavailable");

    const result = await withFailureDeadline(
      own(
        session.send("Runtime.awaitPromise", {
          promiseObjectId: objectId(guardChildPromise),
          returnByValue: true,
        }),
      ),
      "The original held child-guard Promise did not settle after its fixture release",
    );

    if (result.exceptionDetails)
      throw new Error("The original held child-guard Promise rejected", {
        cause: result.exceptionDetails,
      });

    assert.equal(await promiseState(guardChildPromise), "fulfilled");
    assert.equal(result.result.value, true);

    return { state: "fulfilled", result: true, objectId: objectId(guardChildPromise) };
  }

  async function armBootstrapApplicationCapture() {
    assert.equal(started, true);
    assert.equal(bootstrapInstrumentationBreakpoint, undefined);
    const result = await own(
      session.send("Debugger.setInstrumentationBreakpoint", {
        instrumentation: "beforeScriptExecution",
      }),
    );

    bootstrapInstrumentationBreakpoint = result.breakpointId;
    breakpointIds.add(bootstrapInstrumentationBreakpoint);
  }

  /** @param {OGFrame} frame */
  async function inspectBootstrapProbe(frame) {
    const row = scripts.get(frame.location.scriptId);

    if (!row || !row.url.startsWith(new URL(options.expectedUrl).origin + "/")) return;

    const loaded = await own(session.send("Debugger.getScriptSource", { scriptId: row.scriptId }));
    const source = loaded.scriptSource;
    const assigned = [
      ...source.matchAll(
        /(?:const|let|var)\s+result\s*=\s*await\s+startFilesystemResume\(\s*window\s*,\s*input\s*,\s*true\s*\)\s*;/gu,
      ),
    ];
    const waited = [
      ...source.matchAll(
        /if\s*\(\s*result\.kind\s*===\s*["']progressive["']\s*\)\s*await\s+result\.waitForResponse\(\s*\)\s*;/gu,
      ),
    ];

    if (assigned.length === 0 && waited.length === 0) return;

    if (assigned.length !== 1 || waited.length !== 1 || assigned[0].index >= waited[0].index)
      throw new Error("The loaded bootstrap does not have one unambiguous result-before-wait cut");

    const entryName = source.lastIndexOf("bootstrapFilesystemResumeEntry", assigned[0].index);

    if (entryName < 0 || assigned[0].index - entryName > 512)
      throw new Error("The captured result is not inside the named generated-entry bootstrap");

    const scriptContext = contexts.get(row.executionContextId);

    assert.ok(scriptContext?.auxData?.isDefault === true);
    assert.equal(scriptContext.auxData.frameId, mainFrameId);
    assert.equal(scriptContext.origin, new URL(options.expectedUrl).origin);
    contextId = row.executionContextId;
    assertCurrent();

    // oxlint-disable-next-line unicorn/no-useless-spread -- This response-task batch is joined before bootstrap qualification continues.
    while (responseTasks.size) await Promise.all([...responseTasks]);

    const record = await qualify(row, source);
    const offset = waited[0].index;
    const location = locationAt(record.source, offset, row.scriptId);

    await executable(location, 1);
    const breakpoint = await own(
      session.send("Debugger.setBreakpoint", {
        location: { ...location, columnNumber: location.columnNumber ?? 0 },
      }),
    );

    assert.deepEqual(breakpoint.actualLocation, location);
    const assignmentEnd = assigned[0].index + assigned[0][0].length;
    const firstResponseWait = source.indexOf("await result.waitForResponse", waited[0].index);
    const actualOffset = offsetAt(record.source, breakpoint.actualLocation);

    if (firstResponseWait < 0 || actualOffset <= assignmentEnd || actualOffset >= firstResponseWait)
      throw new Error("V8 moved the bootstrap pause outside the assigned-result, pre-wait range");

    bootstrapApplicationBreakpoint = breakpoint.breakpointId;
    breakpointIds.add(bootstrapApplicationBreakpoint);
    usedScripts.set(record.row.scriptId, record);
    bootstrapApplicationSource = record;
    bootstrapApplicationLocation = location;
    rememberLocation("BOOTSTRAP-APPLICATION", location);

    const instrumentation = bootstrapInstrumentationBreakpoint;

    if (typeof instrumentation !== "string")
      throw new Error("The bootstrap instrumentation breakpoint was lost before result capture");

    await own(session.send("Debugger.removeBreakpoint", { breakpointId: instrumentation }));
    breakpointIds.delete(instrumentation);
    bootstrapInstrumentationBreakpoint = undefined;
  }

  /** @param {OGFrame} frame */
  async function inspectBootstrapApplication(frame) {
    assertCurrent();
    assert.ok(bootstrapApplicationBreakpoint);

    const result = await exactFrameBinding(frame, "result");
    const kind = await data(result, "kind");

    assert.equal(kind.value, "progressive");

    const application = await data(result, "application");
    const waitForResponse = await data(result, "waitForResponse");
    const dispose = await data(application, "dispose");

    assert.equal(typeof waitForResponse.objectId, "string");
    assert.equal(dispose.type, "function");
    bootstrapApplication = application;
    bootstrapDisposeMethod = dispose;

    const breakpointId = bootstrapApplicationBreakpoint;

    if (typeof breakpointId !== "string")
      throw new Error("The result assignment breakpoint was lost before application capture");

    await own(session.send("Debugger.removeBreakpoint", { breakpointId }));
    breakpointIds.delete(breakpointId);
    bootstrapApplicationBreakpoint = undefined;
    bootstrapCaptureResumePending = true;
  }

  async function startCapturedApplicationDisposal() {
    assertCurrent();
    await checkpoint(
      bootstrapApplicationCaptured.promise,
      "The generated bootstrap did not expose its actual MountedApplication",
    );
    assert.ok(bootstrapApplication);
    assert.ok(bootstrapDisposeMethod);
    assert.equal(
      await same(await data(bootstrapApplication, "dispose"), bootstrapDisposeMethod),
      true,
    );
    assert.equal(bootstrapDisposePromise, undefined);

    const result = await own(
      session.send("Runtime.callFunctionOn", {
        objectId: objectId(bootstrapApplication),
        functionDeclaration: "function() { return this.dispose(); }",
        objectGroup,
        returnByValue: false,
        awaitPromise: false,
      }),
    );

    if (result.exceptionDetails)
      throw new Error("The captured MountedApplication.dispose call failed", {
        cause: result.exceptionDetails,
      });

    assert.equal(
      result.result.subtype,
      "promise",
      "MountedApplication.dispose did not return its original native Promise",
    );
    bootstrapDisposePromise = result.result;
    const source = bootstrapApplicationSource;
    const location = bootstrapApplicationLocation;

    assert.ok(source && location);

    return {
      applicationObjectId: objectId(bootstrapApplication),
      disposePromiseObjectId: objectId(bootstrapDisposePromise),
      bootstrapSource: {
        url: source.row.url,
        scriptId: source.row.scriptId,
        sha256: source.sha256,
        bytes: source.bytes,
        v8Hash: source.v8Hash,
        lineNumber: location.lineNumber,
        columnNumber: location.columnNumber ?? 0,
      },
    };
  }

  async function assertCapturedApplicationDisposalPending() {
    assertCurrent();
    assert.ok(bootstrapDisposePromise);

    const state = await promiseState(bootstrapDisposePromise);

    assert.equal(
      state,
      "pending",
      "Application disposal settled while the provider release request was held",
    );

    return { state, disposePromiseObjectId: objectId(bootstrapDisposePromise) };
  }

  async function waitForCapturedApplicationDisposal() {
    assertCurrent();
    assert.ok(bootstrapDisposePromise);

    const result = await own(
      session.send("Runtime.awaitPromise", {
        promiseObjectId: objectId(bootstrapDisposePromise),
        returnByValue: true,
      }),
    );

    if (result.exceptionDetails)
      throw new Error("The actual MountedApplication disposal Promise rejected", {
        cause: result.exceptionDetails,
      });

    const state = await promiseState(bootstrapDisposePromise);

    assert.equal(
      state,
      "fulfilled",
      "The same MountedApplication.dispose Promise did not settle after provider release",
    );

    return { state, disposePromiseObjectId: objectId(bootstrapDisposePromise) };
  }

  /** @param {OGFrame} frame @returns {Promise<OGStage>} */
  async function readStage(frame) {
    const cut = selected;

    assert.ok(cut);
    assert.equal(frame.location.scriptId, cut.record.row.scriptId);
    const stage = await local(frame, cut.stageName);
    const participant = await local(frame, cut.participantName);

    assert.equal(await same(await data(stage, "handle"), participant), true);
    const native = await data(stage, "native");
    const claimRetired = await data(stage, "claimRetired");

    assert.equal(await same(await data(native, "retired"), claimRetired), true);
    assert.equal(await same(await data(participant, "retired"), claimRetired), true);
    const resource = await data(stage, "resource");
    const membershipOperations = await data(stage, "membership");
    const membership = await data(membershipOperations, "membership");

    assert.equal((await data(stage, "published")).value, false);
    assert.equal((await data(stage, "activated")).value, false);
    assert.equal((await data(stage, "discarded")).value, false);

    return {
      stage,
      participant,
      native,
      claimRetired,
      resource,
      membership,
      callback: await data(stage, "trackRetirement"),
      cohort: await data(stage, "cohort"),
      lease: await data(native, "lease"),
      owner: await data(membership, "owner"),
    };
  }

  /** @param {{resume?:Promise<unknown>}} pause */
  async function resume(pause) {
    if (pause.resume) return pause.resume;
    if (activePause !== pause) return;

    pause.resume = own(session.send("Debugger.resume")).finally(() => {
      if (activePause === pause) activePause = undefined;
    });

    return pause.resume;
  }

  /** @param {OGPause} params */
  async function inspect(params) {
    const frame = params.callFrames[0];

    assert.ok(frame);
    const hits = params.hitBreakpoints ?? [];

    if (
      bootstrapInstrumentationBreakpoint &&
      (params.reason === "instrumentation" || hits.includes(bootstrapInstrumentationBreakpoint))
    ) {
      await inspectBootstrapProbe(frame);
      return;
    }

    if (bootstrapApplicationBreakpoint && hits.includes(bootstrapApplicationBreakpoint)) {
      await inspectBootstrapApplication(frame);
      return;
    }

    assertCurrent();

    if (guardNavigationMode) {
      if (!guardPhase) return;

      const waitBreakpoint = guardBreakpoints.get("guard-wait");

      if (waitBreakpoint && hits.includes(waitBreakpoint)) {
        await inspectGuardWait(params);

        return;
      }

      if (
        ["navigation-api-entry", "fallback-link-entry", "history-adapter-entry"].some((name) => {
          const breakpoint = guardBreakpoints.get(name);

          return breakpoint !== undefined && hits.includes(breakpoint);
        })
      ) {
        await inspectGuardEntry(params);

        return;
      }

      if ([...guardBreakpoints.values()].some((breakpoint) => hits.includes(breakpoint))) {
        await inspectGuardOwner(params);

        return;
      }

      return;
    }

    if (stageBreakpoint && hits.includes(stageBreakpoint)) {
      const snapshot = await readStage(frame);

      if (phase === "B") {
        b = snapshot;
        assert.equal(await absent(snapshot.resource, "activation"), true);
        assert.equal((await data(snapshot.membership, "active")).value, false);
        assert.equal((await data(snapshot.resource, "retired")).value, false);
        facts.bDormantAtPreparation = true;
        assert.equal(snapshot.callback.type, "function");
        const result = await own(
          session.send("Runtime.callFunctionOn", {
            objectId: objectId(snapshot.callback),
            functionDeclaration: "function() { return Function.prototype.toString.call(this); }",
            returnByValue: true,
            awaitPromise: false,
            objectGroup,
          }),
        );

        if (result.exceptionDetails || typeof result.result.value !== "string")
          throw new Error("The actual callback source is unavailable", {
            cause: result.exceptionDetails,
          });

        callbackSource = result.result.value.trim();
        const parameter =
          /^(?:async\s+)?(?:\(?\s*([A-Za-z_$][\w$]*)\s*\)?\s*=>|function(?:\s+[\w$]+)?\s*\(\s*([A-Za-z_$][\w$]*)\s*\))/.exec(
            callbackSource,
          );
        const name = parameter?.[1] ?? parameter?.[2];

        if (typeof name !== "string")
          throw new Error("The actual callback has no qualified single argument");

        callbackParameter = name;
        const breakpoint = await own(
          session.send("Debugger.setBreakpointOnFunctionCall", {
            objectId: objectId(snapshot.callback),
          }),
        );

        callbackBreakpoint = breakpoint.breakpointId;
        breakpointIds.add(callbackBreakpoint);
        rememberLocation("F1B", frame.location);
        phase = "waiting-A";
        bPrepared.resolve();

        return;
      }

      assert.equal(phase, "A", "An unselected observation stage reached the cut");
      const committed = b;

      assert.ok(committed);
      a = snapshot;
      assert.equal(await same(snapshot.cohort, committed.cohort), false);
      facts.independentCandidateCohort = true;
      assert.equal(await same(snapshot.resource, committed.resource), true);
      assert.equal(await same(snapshot.lease, committed.lease), true);
      assert.equal(await same(await data(snapshot.stage, "existing"), committed.resource), true);
      facts.sharedPublishedResource = true;
      assert.equal(await same(snapshot.claimRetired, committed.claimRetired), false);
      facts.nativeRetiredIdentity = true;
      rememberLocation("F1A", frame.location);

      if (typeof options.cancelSelector !== "string")
        throw new Error("The observed GraphQL cancellation requires its public control selector");

      const action = await own(
        session.send("Debugger.evaluateOnCallFrame", {
          callFrameId: frame.callFrameId,
          expression:
            "(() => { const button = document.querySelector(" +
            JSON.stringify(options.cancelSelector) +
            "); if (!(button instanceof HTMLButtonElement)) throw new Error('The committed public cancellation button is missing'); button.click(); })()",
          returnByValue: true,
          silent: true,
        }),
      );

      if (action.exceptionDetails)
        throw new Error("The real public cancellation was illegal at the prepared cut", {
          cause: action.exceptionDetails,
        });

      phase = "done";
      aCancelled.resolve();

      return;
    }

    assert.ok(
      callbackBreakpoint && hits.includes(callbackBreakpoint),
      "Pause did not match an owned qualified breakpoint",
    );
    const committed = b;

    assert.ok(committed);
    const row = scripts.get(frame.location.scriptId);

    assert.ok(row);
    const record = await qualify(row);
    const offset = offsetAt(record.source, frame.functionLocation ?? frame.location);
    const ranges = [];

    for (
      let index = record.source.indexOf(callbackSource);
      index >= 0;
      index = record.source.indexOf(callbackSource, index + 1)
    )
      ranges.push({ start: index, end: index + callbackSource.length });

    assert.equal(
      ranges.filter((range) => range.start <= offset && offset < range.end).length,
      1,
      "The callback frame does not bind to its exact loaded function bytes",
    );
    let callerMatched = false;

    for (const caller of params.callFrames.slice(1)) {
      const callerRow = scripts.get(caller.location.scriptId);

      if (!callerRow || callerRow.executionContextId !== contextId) continue;
      const callerLoaded = await own(
        session.send("Debugger.getScriptSource", { scriptId: callerRow.scriptId }),
      );
      const expression =
        /\b([A-Za-z_$][\w$]*)\.trackRetirement\?\.\(\s*\1\.resource\.closeCompletion\s*\)/g;
      const callerOffset = offsetAt(callerLoaded.scriptSource, caller.location);
      const candidates = [...callerLoaded.scriptSource.matchAll(expression)].filter(
        (match) => match.index <= callerOffset && callerOffset <= match.index + match[0].length + 2,
      );
      const candidate = candidates.length === 1 ? candidates[0] : undefined;

      if (!candidate || typeof candidate[1] !== "string") continue;
      const callerRecord = await qualify(callerRow, callerLoaded.scriptSource);
      const actualStage = await local(caller, candidate[1]);

      assert.equal(await same(actualStage, committed.stage), true);
      assert.equal(
        await same(await data(actualStage, "trackRetirement"), committed.callback),
        true,
      );
      callerMatched = true;
      usedScripts.set(callerRecord.row.scriptId, callerRecord);
      break;
    }

    assert.equal(
      callerMatched,
      true,
      "The actual caller did not pass the production Resource completion",
    );
    const completion = await local(frame, callbackParameter);

    resourceCompletion = completion;
    assert.equal(await same(completion, await data(committed.resource, "closeCompletion")), true);
    assert.equal(await same(completion, committed.claimRetired), false);
    assert.equal(await promiseState(completion), "pending");
    facts.resourceCompletionIdentity = true;
    usedScripts.set(record.row.scriptId, record);
    await executable(frame.location, 1);
    rememberLocation("F2B", frame.location);
    const id = callbackBreakpoint;

    assert.ok(id);
    await own(session.send("Debugger.removeBreakpoint", { breakpointId: id }));
    breakpointIds.delete(id);
    callbackBreakpoint = undefined;
    bCompletionCaptured.resolve();
  }

  /** @param {OGPause} params */
  function onPause(params) {
    if (guardNavigationMode) {
      const hit = params.hitBreakpoints ?? [];
      const owned = hit.some(
        (breakpoint) =>
          breakpointIds.has(breakpoint) || [...guardBreakpoints.values()].includes(breakpoint),
      );

      if (!owned) {
        fail(
          new Error(
            "The guard-navigation observer received an unowned debugger pause (" +
              (params.reason ?? "unknown") +
              "); refusing to resume it",
          ),
        );
        return;
      }
    }

    /** @type {{resume?:Promise<unknown>}} */
    const pause = {};

    activePause = pause;
    const task = (async () => {
      const errors = [];

      try {
        if (!closed) await inspect(params);
      } catch (reason) {
        errors.push(reason);
      } finally {
        try {
          await resume(pause);
        } catch (reason) {
          errors.push(reason);
        }
      }

      if (
        !errors.length &&
        !closed &&
        guardNavigationMode &&
        guardPhase &&
        !guardOperationSignaled.has(guardPhase)
      ) {
        const operation = guardOperations.get(guardPhase);
        const signal = guardOperationSignals.get(guardPhase);

        if (operation && signal) {
          guardOperationSignaled.add(guardPhase);
          signal.resolve(operation);
        }
      }

      if (!errors.length && bootstrapCaptureResumePending) {
        bootstrapCaptureResumePending = false;
        bootstrapApplicationCaptured.resolve();
      }

      if (errors.length === 1) fail(errors[0]);
      else if (errors.length > 1)
        fail(
          new AggregateError(errors, "Inspection and original debugger resume failed", {
            cause: errors[0],
          }),
        );
    })().finally(() => {
      pauseTasks.delete(task);
    });

    pauseTasks.add(task);
  }

  /** @param {OGScript} row */
  function onScript(row) {
    scripts.set(row.scriptId, row);
  }
  /** @param {{context:OGContext}} event */
  function onContext(event) {
    contexts.set(event.context.id, event.context);
  }
  /** @param {{executionContextId:number}} event */
  function onDestroyed(event) {
    contexts.delete(event.executionContextId);

    if (!closed && contextId === event.executionContextId) {
      invalidContext = true;
      fail(new Error("The selected default realm was destroyed"));
    }
  }
  function onCleared() {
    contexts.clear();

    if (!closed && contextId !== undefined) {
      invalidContext = true;
      fail(new Error("The selected default realm was cleared"));
    }
  }
  /** @param {import("playwright").Response} response */
  function onResponse(response) {
    if (closed || response.request().resourceType() !== "script") return;
    const original = response.body();

    originals.add(original);
    const task = original
      .then(
        (bytes) => {
          const rows = responses.get(response.url()) ?? [];

          rows.push({ status: response.status(), bytes: new Uint8Array(bytes) });
          responses.set(response.url(), rows);
        },
        (reason) => {
          fail(reason);
        },
      )
      .finally(() => {
        originals.delete(original);
        responseTasks.delete(task);
      });

    responseTasks.add(task);
  }

  session.on("Debugger.paused", onPause);
  session.on("Debugger.scriptParsed", onScript);
  session.on("Runtime.executionContextCreated", onContext);
  session.on("Runtime.executionContextDestroyed", onDestroyed);
  session.on("Runtime.executionContextsCleared", onCleared);
  page.on("response", onResponse);

  /** @param {string} expectedUrl */
  async function beforeGoto(expectedUrl) {
    assert.equal(started, false);
    assert.equal(expectedUrl, options.expectedUrl);
    started = true;
    await own(session.send("Page.enable"));
    const tree = await own(session.send("Page.getFrameTree"));

    mainFrameId = tree.frameTree.frame.id;
    await own(session.send("Runtime.enable"));
    await own(session.send("Debugger.enable"));
  }

  async function armB() {
    assert.equal(started, true);
    assert.equal(contextId, undefined);
    assert.equal(page.url(), options.expectedUrl);
    const tree = await own(session.send("Page.getFrameTree"));

    assert.equal(tree.frameTree.frame.id, mainFrameId);
    assert.equal(tree.frameTree.frame.url, options.expectedUrl);
    const defaults = [...contexts.values()].filter(
      (context) =>
        context.auxData?.frameId === mainFrameId &&
        context.auxData?.isDefault === true &&
        context.origin === new URL(options.expectedUrl).origin,
    );
    const context = defaults.length === 1 ? defaults[0] : undefined;

    assert.ok(context, "There must be one actual main-frame default realm");
    contextId = context.id;

    // oxlint-disable-next-line unicorn/no-useless-spread -- This response-task batch is joined before B script matching continues.
    while (responseTasks.size) await Promise.all([...responseTasks]);

    /** @type {Array<{record:OGQualified,stageName:string,participantName:string,location:OGLocation}>} */
    const matches = [];

    for (const row of scripts.values()) {
      if (
        row.executionContextId !== contextId ||
        !row.url.startsWith(new URL(options.expectedUrl).origin + "/")
      )
        continue;

      const loaded = await own(
        session.send("Debugger.getScriptSource", { scriptId: row.scriptId }),
      );
      const anchor =
        /\bpassiveObservationStages(?:_[0-9]+|[0-9]+)?\.set\(\s*([A-Za-z_$][\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*\)\s*;\s*try\s*\{\s*([A-Za-z_$][\w$]*)\s*\(/g;

      const found = [...loaded.scriptSource.matchAll(anchor)];

      if (found.length === 0) continue;
      const record = await qualify(row, loaded.scriptSource);

      for (const match of found) {
        const participantName = match[1];
        const stageName = match[2];
        const recheckName = match[3];

        if (
          typeof participantName !== "string" ||
          typeof stageName !== "string" ||
          typeof recheckName !== "string"
        )
          throw new Error("The actual stage byte anchor is incomplete");

        const offset = match.index + match[0].lastIndexOf(recheckName);

        matches.push({
          record,
          participantName,
          stageName,
          location: locationAt(record.source, offset, row.scriptId),
        });
      }
    }

    const cut = matches.length === 1 ? matches[0] : undefined;

    assert.ok(
      cut,
      "No unambiguous loaded byte-qualified stage cut is available; this private criterion is unproved",
    );
    selected = cut;
    await executable(cut.location, 1);
    const result = await own(
      session.send("Debugger.setBreakpoint", {
        location: { ...cut.location, columnNumber: cut.location.columnNumber ?? 0 },
      }),
    );

    assert.deepEqual(result.actualLocation, cut.location);
    stageBreakpoint = result.breakpointId;
    breakpointIds.add(stageBreakpoint);
    usedScripts.set(cut.record.row.scriptId, cut.record);
  }

  async function assertResourcePending() {
    assertCurrent();
    const committed = b;
    const completion = resourceCompletion;

    assert.ok(committed && completion);
    const stats = await readObservedStats(page);

    assert.equal(stats.active, 1);
    assert.equal((await data(committed.resource, "retired")).value, false);
    assert.equal(await promiseState(completion), "pending");
    assert.equal(await promiseState(committed.claimRetired), "fulfilled");
    facts.resourcePendingWhileBActive = true;
    facts.bClaimRetiredAfterPublication = true;
  }

  async function waitForACancelled() {
    await checkpoint(
      aCancelled.promise,
      "The public A action did not revoke its prepared candidate",
    );
    const cancelled = a;

    assert.ok(cancelled);
    await page.waitForFunction(
      () =>
        document.querySelector("#observed-a-value") === null &&
        document.querySelector("#observed-a-loading") === null,
    );
    assert.equal((await data(cancelled.owner, "state")).value, "destroyed");
    assert.equal(
      (await data(cancelled.stage, "published")).value,
      false,
      "The cancelled A stage published before its public removal",
    );
    assert.equal((await data(cancelled.stage, "activated")).value, false);
    assert.equal((await data(cancelled.stage, "discarded")).value, true);
    assert.equal((await data(cancelled.membership, "released")).value, true);
    const committed = b;

    assert.ok(committed);
    assert.equal((await data(committed.resource, "retired")).value, false);
    facts.aRevokedBeforePublication = true;
    await readObservedStats(page);
    assert.equal(await promiseState(cancelled.claimRetired), "fulfilled");
    facts.aClaimRetiredAfterDiscard = true;
  }

  async function waitForResourceCompletion() {
    assertCurrent();
    const completion = resourceCompletion;

    assert.ok(completion);
    const stats = await readObservedStats(page);

    assert.equal(stats.active, 0);
    assert.equal(stats.stops, 1);
    assert.equal(
      await promiseState(completion),
      "fulfilled",
      "The original Resource completion did not settle after real provider stop",
    );
    facts.resourceSettledAfterBRemoval = true;
  }

  async function finish() {
    assertCurrent();
    assert.deepEqual(locations.map((item) => item.phase).sort(), ["F1A", "F1B", "F2B"]);
    assert.equal(
      Object.values(facts).every((value) => value === true),
      true,
    );
    const context = contextId === undefined ? undefined : contexts.get(contextId);

    return {
      defaultRealm:
        context?.auxData?.isDefault === true && context?.auxData?.frameId === mainFrameId,
      contextId,
      scripts: [...usedScripts.values()].map((record) => ({
        url: record.row.url,
        scriptId: record.row.scriptId,
        sha256: record.sha256,
        v8Hash: record.v8Hash,
        bytes: record.bytes,
      })),
      locations: [...locations],
      ...facts,
    };
  }

  function close() {
    if (guardNavigationMode) return closeGuardNavigation();
    if (closePromise) return closePromise;
    closed = true;
    closePromise = (async () => {
      const errors = [];

      try {
        await own(session.send("Debugger.setBreakpointsActive", { active: false }));
      } catch (reason) {
        errors.push(reason);
      }

      if (activePause) {
        try {
          await resume(activePause);
        } catch (reason) {
          errors.push(reason);
        }
      }

      while (pauseTasks.size) {
        // oxlint-disable-next-line unicorn/no-useless-spread -- Pause handlers retire from a live set; join this batch before the next drain pass.
        const outcomes = await Promise.allSettled([...pauseTasks]);

        for (const outcome of outcomes)
          if (outcome.status === "rejected") errors.push(outcome.reason);
      }

      for (const breakpointId of breakpointIds) {
        try {
          await own(session.send("Debugger.removeBreakpoint", { breakpointId }));
        } catch (reason) {
          errors.push(reason);
        }
      }

      breakpointIds.clear();

      while (responseTasks.size) {
        // oxlint-disable-next-line unicorn/no-useless-spread -- Response handlers retire from a live set; join this batch before teardown continues.
        const outcomes = await Promise.allSettled([...responseTasks]);

        for (const outcome of outcomes)
          if (outcome.status === "rejected") errors.push(outcome.reason);
      }

      while (originals.size) await Promise.allSettled(originals);

      const removeListeners = [
        () => session.off("Debugger.paused", onPause),
        () => session.off("Debugger.scriptParsed", onScript),
        () => session.off("Runtime.executionContextCreated", onContext),
        () => session.off("Runtime.executionContextDestroyed", onDestroyed),
        () => session.off("Runtime.executionContextsCleared", onCleared),
        () => page.off("response", onResponse),
      ];

      for (const removeListener of removeListeners) {
        try {
          removeListener();
        } catch (reason) {
          errors.push(reason);
        }
      }

      try {
        await own(session.send("Runtime.releaseObjectGroup", { objectGroup }));
      } catch (reason) {
        errors.push(reason);
      }

      try {
        await session.detach();
      } catch (reason) {
        errors.push(reason);
      }

      for (const failure of failures) {
        if (!failure.reported) errors.push(failure.value);
        failure.reported = true;
      }

      if (errors.length === 1) throw errors[0];

      if (errors.length > 1)
        throw new AggregateError(errors, "Observed GraphQL debugger cleanup failed", {
          cause: errors[0],
        });
    })();

    return closePromise;
  }

  function closeGuardNavigation() {
    if (closePromise) return closePromise;
    closed = true;
    closePromise = (async () => {
      const errors = [];

      /** @template T @param {Promise<T>} request @param {string} label */
      const cleanupRequest = async (request, label) => {
        try {
          await withFailureDeadline(own(request), label, 5_000);
        } catch (reason) {
          errors.push(reason);
        }
      };

      /** @param {Set<Promise<unknown>>} tasks @param {string} label */
      const drain = async (tasks, label) => {
        while (tasks.size) {
          let outcomes;

          try {
            // oxlint-disable-next-line unicorn/no-useless-spread -- Each bounded drain pass joins its captured batch before checking the live set again.
            outcomes = await withFailureDeadline(Promise.allSettled([...tasks]), label, 5_000);
          } catch (reason) {
            errors.push(reason);

            return;
          }

          for (const outcome of outcomes)
            if (outcome.status === "rejected") errors.push(outcome.reason);
        }
      };

      if (!guardNavigationMode)
        await cleanupRequest(
          session.send("Debugger.setBreakpointsActive", { active: false }),
          "The CDP observer could not disable its breakpoints",
        );

      for (const breakpointId of breakpointIds)
        await cleanupRequest(
          session.send("Debugger.removeBreakpoint", { breakpointId }),
          "The CDP observer could not remove an owned breakpoint",
        );

      breakpointIds.clear();

      if (activePause) {
        try {
          await withFailureDeadline(
            resume(activePause),
            "The owned debugger pause did not resume",
            5_000,
          );
        } catch (reason) {
          errors.push(reason);
        }
      }

      await drain(pauseTasks, "The CDP observer pause inspectors did not drain");

      const removeListeners = [
        () => session.off("Debugger.paused", onPause),
        () => session.off("Debugger.scriptParsed", onScript),
        () => session.off("Runtime.executionContextCreated", onContext),
        () => session.off("Runtime.executionContextDestroyed", onDestroyed),
        () => session.off("Runtime.executionContextsCleared", onCleared),
        () => page.off("response", onResponse),
      ];

      for (const removeListener of removeListeners) {
        try {
          removeListener();
        } catch (reason) {
          errors.push(reason);
        }
      }

      await cleanupRequest(
        session.send("Runtime.releaseObjectGroup", { objectGroup }),
        "The CDP observer could not release its retained objects",
      );

      try {
        await withFailureDeadline(
          session.detach(),
          "The CDP observer session did not detach",
          5_000,
        );
      } catch (reason) {
        errors.push(reason);
      }

      await drain(responseTasks, "The CDP observer script responses did not drain after detach");
      await drain(originals, "The CDP observer protocol requests did not drain after detach");

      for (const failure of failures) {
        if (!failure.reported) errors.push(failure.value);
        failure.reported = true;
      }

      if (errors.length === 1) throw errors[0];

      if (errors.length > 1)
        throw new AggregateError(errors, "CDP observer cleanup failed", { cause: errors[0] });
    })();

    return closePromise;
  }

  return {
    beforeGoto,
    armBootstrapApplicationCapture,
    waitForBootstrapApplication: () =>
      checkpoint(
        bootstrapApplicationCaptured.promise,
        "The actual progressive bootstrap application was not retained",
      ),
    startCapturedApplicationDisposal,
    assertCapturedApplicationDisposalPending,
    waitForCapturedApplicationDisposal,
    armB,
    waitForBPrepared: () =>
      checkpoint(bPrepared.promise, "B did not reach actual observation preparation"),
    waitForBCompletionCaptured: () =>
      checkpoint(
        bCompletionCaptured.promise,
        "Production did not pass B's original Resource completion",
      ),
    armA: async () => {
      await assertResourcePending();
      assert.equal(phase, "waiting-A");
      phase = "A";
    },
    waitForACancelled,
    assertResourcePending,
    waitForResourceCompletion,
    armGuardNavigation,
    setGuardPhase,
    clearGuardPhase,
    awaitGuardOperation,
    captureGuardOperation,
    assertGuardOperationPending,
    assertGuardChildPending,
    awaitGuardChild,
    finish,
    close,
  };
}

/** @param {import("playwright").Page} page */
async function readObservedStats(page) {
  await page.locator("#observed-refresh-stats").click();
  const text = await page.locator("#observed-stats").textContent();

  assert.ok(text, "The actual observed cache statistics are missing");

  return JSON.parse(text);
}

/** @param {unknown} value @param {number} identity @param {Set<object>} [seen] @returns {boolean} */
function containsReference(value, identity, seen = new Set()) {
  if (value === null || typeof value !== "object") return false;
  if (seen.has(value)) return false;

  seen.add(value);

  const record = /** @type {Record<string, unknown>} */ (value);

  if (record.type === "reference" && record.value === identity) return true;

  return Object.values(record).some((child) => containsReference(child, identity, seen));
}

/** @param {unknown} definition */
function isSharedObjectDefinition(definition) {
  if (!definition || typeof definition !== "object") return false;

  const record = /** @type {Record<string, unknown>} */ (definition);

  if (record.type !== "object" || !Array.isArray(record.properties)) return false;

  return record.properties.some((value) => {
    if (!value || typeof value !== "object") return false;

    const property = /** @type {Record<string, unknown>} */ (value);

    return property.key === "marker" && property.value === "shared-O";
  });
}

/** @param {any} frame */
function sharedDefinitionId(frame) {
  const delta = frame?.graphDelta;

  if (!delta || !Array.isArray(delta.objects) || !Number.isSafeInteger(delta.objectStart))
    return undefined;

  const offset = delta.objects.findIndex(isSharedObjectDefinition);

  return offset < 0 ? undefined : delta.objectStart + offset;
}

/** @template T @param {Promise<T>} operation @param {string} message @param {number} [timeoutMs] @returns {Promise<T>} */
async function withFailureDeadline(operation, message, timeoutMs = 20_000) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timeout;

  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

/** @param {import("playwright").Page} page @param {string} staleServerValue @param {{pageRootSelector?: string, resultSelector?: string}} [selectors] */
async function installStaleAPublicationWatch(page, staleServerValue, selectors = {}) {
  return page.evaluateHandle(
    (options) => {
      const { staleServerValue: expected, pageRootSelector, resultSelector } = options;
      const pageRoot = document.querySelector(pageRootSelector);

      if (!pageRoot) throw new Error("The shared Page root is missing");

      let staleServerAPublished = false;
      let stopped = false;

      /** @param {Node} node */
      const containsStaleServerA = (node) => {
        if (node.nodeType === Node.TEXT_NODE) {
          const result = node.parentElement?.closest(resultSelector);

          return Boolean(result) && (node.nodeValue ?? "").includes(expected);
        }

        if (node.nodeType !== Node.ELEMENT_NODE) return false;

        const element = /** @type {Element} */ (node);
        const result = element.matches(resultSelector)
          ? element
          : element.querySelector(resultSelector);

        return result?.textContent?.includes(expected) === true;
      };

      /** @param {MutationRecord[]} records */
      const inspect = (records) => {
        for (const record of records) {
          if (
            record.type === "characterData" &&
            (record.oldValue ?? "").includes(expected) &&
            record.target.parentElement?.closest(resultSelector)
          )
            staleServerAPublished = true;

          for (const node of record.addedNodes) {
            if (containsStaleServerA(node)) staleServerAPublished = true;
          }

          for (const node of record.removedNodes) {
            if (containsStaleServerA(node)) staleServerAPublished = true;
          }

          if (containsStaleServerA(record.target)) staleServerAPublished = true;
        }

        if (containsStaleServerA(pageRoot)) staleServerAPublished = true;
      };

      const observer = new MutationObserver(inspect);

      observer.observe(pageRoot, {
        childList: true,
        subtree: true,
        characterData: true,
        characterDataOldValue: true,
      });

      return {
        read() {
          inspect(observer.takeRecords());

          return staleServerAPublished;
        },
        stop() {
          if (!stopped) {
            inspect(observer.takeRecords());
            observer.disconnect();
            stopped = true;
          }

          return staleServerAPublished || containsStaleServerA(pageRoot);
        },
      };
    },
    {
      staleServerValue,
      pageRootSelector: selectors.pageRootSelector ?? "#shared-page",
      resultSelector: selectors.resultSelector ?? "#result-a",
    },
  );
}

/** @param {import("playwright").Page} page */
async function installProgressiveCarrierWatch(page) {
  return page.evaluateHandle(() => {
    const frameAttribute = "data-hesperia-progressive-frame";
    const regionAttribute = "data-hesperia-progressive-region";
    const commitAttribute = "data-hesperia-progressive-commit";
    const responseAttribute = "data-hesperia-progressive-response";
    const carrierSelector =
      "script[" +
      frameAttribute +
      "],template[" +
      regionAttribute +
      "],template[" +
      commitAttribute +
      "]";
    /** @type {Map<string, ProgressiveCarrierRecord>} */
    const frames = new Map();
    /** @type {Map<string, ProgressiveRegionRecord>} */
    const regions = new Map();
    /** @type {Map<string, ProgressiveCommitRecord>} */
    const commits = new Map();
    /** @type {ProgressiveCarrierWaiter[]} */
    const waiters = [];

    /** @param {string} response @param {string | number} identity @returns {string} */
    const pairKey = (response, identity) => JSON.stringify([response, identity]);

    /** @param {Node} observedNode */
    const capture = (observedNode) => {
      const root =
        observedNode.nodeType === Node.TEXT_NODE ? observedNode.parentElement : observedNode;

      if (
        !(root instanceof Document) &&
        !(root instanceof DocumentFragment) &&
        !(root instanceof Element)
      )
        return;

      /** @type {Element[]} */
      const elements = [];

      if (root instanceof Element && root.matches(carrierSelector)) elements.push(root);

      for (const element of root.querySelectorAll(carrierSelector)) elements.push(element);

      for (const element of elements) {
        const responseIdentity = element.getAttribute(responseAttribute);

        if (!responseIdentity) continue;

        if (element.localName === "script") {
          const textSequence = element.getAttribute(frameAttribute);

          if (textSequence === null || !/^(?:0|[1-9]\d*)$/.test(textSequence)) continue;

          const sequence = Number(textSequence);

          if (
            !Number.isSafeInteger(sequence) ||
            !("type" in element) ||
            element.type !== "application/json"
          )
            continue;

          let frame;

          try {
            frame = JSON.parse(element.textContent ?? "");
          } catch {
            continue;
          }

          if (frame?.sequence !== sequence || frame.responseIdentity !== responseIdentity) continue;

          frames.set(pairKey(responseIdentity, sequence), { frame, responseIdentity, sequence });
        } else if (element.hasAttribute(regionAttribute)) {
          const key = element.getAttribute(regionAttribute);

          if (key)
            regions.set(pairKey(responseIdentity, key), {
              responseIdentity,
              key,
              html: element.innerHTML,
            });
        } else if (element.hasAttribute(commitAttribute)) {
          const textSequence = element.getAttribute(commitAttribute);

          if (textSequence === null || !/^(?:0|[1-9]\d*)$/.test(textSequence)) continue;

          const sequence = Number(textSequence);

          if (Number.isSafeInteger(sequence))
            commits.set(pairKey(responseIdentity, sequence), {
              responseIdentity,
              sequence,
              empty: element.innerHTML === "",
            });
        }
      }
    };

    /** @param {ProgressiveFrameObservation} frame @returns {number | undefined} */
    const sharedDefinitionId = (frame) => {
      const delta = frame.graphDelta;

      if (!delta || !Array.isArray(delta.objects) || !Number.isSafeInteger(delta.objectStart))
        return undefined;

      const offset = delta.objects.findIndex(
        /** @param {{type?: unknown, properties?: unknown} | null | undefined} definition */
        (definition) =>
          definition?.type === "object" &&
          Array.isArray(definition.properties) &&
          definition.properties.some(
            /** @param {{key?: unknown, value?: unknown} | null | undefined} property */
            (property) => property?.key === "marker" && property.value === "shared-O",
          ),
      );

      return offset < 0 ? undefined : delta.objectStart + offset;
    };

    /** @param {ProgressiveSharedWaitKind} kind @param {ProgressiveCarrierRecord} record @returns {ProgressiveSharedTerminalResult | undefined} */
    const resultFor = (kind, record) => {
      const { frame, responseIdentity, sequence } = record;
      const boundaryKey = frame.boundary?.key;

      if (
        frame.kind !== "boundary-terminal" ||
        frame.outcome !== "fulfilled" ||
        typeof boundaryKey !== "string"
      )
        return undefined;

      const region = regions.get(pairKey(responseIdentity, boundaryKey));
      const commit = commits.get(pairKey(responseIdentity, sequence));

      if (
        region?.responseIdentity !== responseIdentity ||
        region.key !== boundaryKey ||
        commit?.responseIdentity !== responseIdentity ||
        commit.sequence !== sequence ||
        !commit.empty
      )
        return undefined;

      const sharedId = kind === "shared-a-definition" ? sharedDefinitionId(frame) : undefined;
      const serverValue = kind === "shared-a-definition" ? "server:shared-a" : "server:sibling-a";

      if (!region.html.includes(serverValue)) return undefined;

      if (
        kind === "shared-a-definition" &&
        (!region.html.includes("shared-O") || sharedId === undefined)
      )
        return undefined;

      return {
        responseIdentity,
        sequence,
        boundaryKey,
        regionKey: region.key,
        commitResponseIdentity: commit.responseIdentity,
        commitSequence: commit.sequence,
        sharedDefinitionId: sharedId ?? null,
        regionHasServerValue: true,
      };
    };

    /** @param {ProgressiveCarrierRecord} record @param {string} expectedValue @returns {ProgressiveBoundaryTerminalResult | undefined} */
    const resultForBoundaryTerminal = (record, expectedValue) => {
      const { frame, responseIdentity, sequence } = record;
      const boundaryKey = frame.boundary?.key;

      if (
        frame.kind !== "boundary-terminal" ||
        frame.outcome !== "fulfilled" ||
        typeof boundaryKey !== "string"
      )
        return undefined;

      const region = regions.get(pairKey(responseIdentity, boundaryKey));
      const commit = commits.get(pairKey(responseIdentity, sequence));

      if (
        region?.responseIdentity !== responseIdentity ||
        region.key !== boundaryKey ||
        commit?.responseIdentity !== responseIdentity ||
        commit.sequence !== sequence ||
        !commit.empty ||
        !region.html.includes(expectedValue)
      )
        return undefined;

      return {
        responseIdentity,
        sequence,
        boundaryKey,
        regionKey: region.key,
        commitResponseIdentity: commit.responseIdentity,
        commitSequence: commit.sequence,
        outcome: frame.outcome,
        regionHasExpectedValue: true,
      };
    };

    const notify = () => {
      for (const record of frames.values()) {
        for (let index = waiters.length - 1; index >= 0; index--) {
          const waiter = waiters[index];

          if (waiter?.kind === "boundary-terminal") {
            const result = resultForBoundaryTerminal(record, waiter.expectedValue);

            if (result) {
              waiter.resolve(result);
              waiters.splice(index, 1);
            }
          } else if (waiter) {
            const result = resultFor(waiter.kind, record);

            if (result) {
              waiter.resolve(result);
              waiters.splice(index, 1);
            }
          }
        }
      }
    };

    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "childList") {
          for (const node of record.addedNodes) capture(node);
          for (const node of record.removedNodes) capture(node);
        } else capture(record.target);
      }

      notify();
    });

    observer.observe(document, { childList: true, subtree: true, characterData: true });
    capture(document);

    /** @param {ProgressiveSharedWaitKind} kind @returns {Promise<ProgressiveSharedTerminalResult>} */
    const waitFor = (kind) =>
      new Promise((resolve, reject) => {
        waiters.push({ kind, resolve, reject });
        notify();
      });

    /** @param {string} expectedValue @returns {Promise<ProgressiveBoundaryTerminalResult>} */
    const waitForBoundaryTerminal = (expectedValue) =>
      new Promise((resolve, reject) => {
        waiters.push({ kind: "boundary-terminal", expectedValue, resolve, reject });
        notify();
      });

    return {
      waitForSharedADefinition: () => waitFor("shared-a-definition"),
      waitForSiblingATerminal: () => waitFor("sibling-a-terminal"),
      waitForBoundaryTerminal,
      stop() {
        observer.disconnect();

        for (const waiter of waiters)
          waiter.reject(
            new Error("The progressive carrier observer stopped before its frame arrived"),
          );

        waiters.length = 0;
        frames.clear();
        regions.clear();
        commits.clear();
      },
    };
  });
}

/** @param {import("playwright").Page} page @returns {Promise<string>} */
async function managedResumeEntryURL(page) {
  return page.evaluate(() => {
    if (document.querySelector('script[type="importmap"]'))
      throw new Error("The progressive fixture document must not remap its native modules");

    const entries = document.querySelectorAll(
      'script[type="module"][data-hesperia-resume-entry][src]',
    );

    if (entries.length !== 1)
      throw new Error("The document needs its one actual managed resume entry");

    return /** @type {HTMLScriptElement} */ (entries[0]).src;
  });
}

/**
 * @param {import("playwright").Page} page
 * @returns {Promise<import("playwright").JSHandle<LayoutBoundaryCandidate[]>>}
 */
async function captureLayoutBoundaryRanges(page) {
  return page.evaluateHandle(() => {
    const loading = document.querySelector("#layout-pending-loading");

    if (!loading) throw new Error("The pending layout loading view is missing");

    const walker = document.createTreeWalker(document, NodeFilter.SHOW_COMMENT);
    /** @type {{key: string, node: Comment}[]} */
    const starts = [];
    /** @type {{key: string, node: Comment}[]} */
    const ends = [];

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const comment = /** @type {Comment} */ (node);
      const opening = /^hesperia:child:(.+)$/su.exec(comment.data);
      const closing = /^\/hesperia:child:(.+)$/su.exec(comment.data);

      if (opening?.[1]) starts.push({ key: opening[1], node: comment });
      if (closing?.[1]) ends.push({ key: closing[1], node: comment });
    }

    /** @type {LayoutBoundaryCandidate[]} */
    const candidates = [];

    for (const start of starts) {
      for (const end of ends) {
        if (
          start.key !== end.key ||
          start.node.parentNode === null ||
          start.node.parentNode !== end.node.parentNode
        )
          continue;

        const range = document.createRange();

        range.setStartAfter(start.node);
        range.setEndBefore(end.node);

        if (range.intersectsNode(loading))
          candidates.push({
            key: start.key,
            start: start.node,
            end: end.node,
            parent: start.node.parentNode,
          });
      }
    }

    if (!candidates.length)
      throw new Error("The pending layout has no actual keyed native child range");

    return candidates;
  });
}

/**
 * @param {import("playwright").JSHandle<LayoutBoundaryCandidate[]>} ranges
 * @param {string} key
 * @param {string} contentSelector
 * @returns {Promise<{key: string, connected: boolean, markersMatch: boolean, sameParent: boolean, ordered: boolean, containsCurrentView: boolean}>}
 */
async function readLayoutBoundaryRange(ranges, key, contentSelector) {
  return ranges.evaluate(
    (candidates, expected) => {
      const matches = candidates.filter((candidate) => candidate.key === expected.key);

      if (matches.length !== 1)
        throw new Error("The terminal did not identify one captured layout child range");

      const candidate = matches[0];

      if (!candidate) throw new Error("The captured layout child range was not available");

      const { start, end } = candidate;
      const range = document.createRange();

      range.setStartAfter(start);
      range.setEndBefore(end);

      const content = document.querySelector(expected.contentSelector);

      return {
        key: candidate.key,
        connected: start.isConnected && end.isConnected,
        markersMatch:
          start.data === `hesperia:child:${candidate.key}` &&
          end.data === `/hesperia:child:${candidate.key}`,
        sameParent: start.parentNode === candidate.parent && end.parentNode === candidate.parent,
        ordered: Boolean(start.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING),
        containsCurrentView: content !== null && range.intersectsNode(content),
      };
    },
    { key, contentSelector },
  );
}

/** @param {import("playwright").Page} page @param {number} previousCount */
async function waitForLayoutContentEffect(page, previousCount) {
  if (layoutContentEffectCount > previousCount) return;

  await withFailureDeadline(
    page.waitForEvent("console", {
      predicate: (message) => message.text() === "layout-pending-content-effect",
    }),
    "The current layout generation did not run its actual effect",
  );

  if (layoutContentEffectCount <= previousCount)
    throw new Error("The layout effect event was not recorded by the driver");
}

/** @type {import("playwright").Browser | undefined} */
let browser;
/** @type {import("playwright").JSHandle | undefined} */
let staleAPublicationWatch;
/** @type {import("playwright").JSHandle | undefined} */
let progressiveCarrierWatch;
/** @type {import("playwright").ElementHandle | undefined} */
let pendingLayoutHandle;
/** @type {import("playwright").ElementHandle | undefined} */
let pendingLoadingHandle;
/** @type {import("playwright").ElementHandle | undefined} */
let pendingNavigationHandle;
/** @type {import("playwright").JSHandle<LayoutBoundaryCandidate[]> | undefined} */
let layoutBoundaryRanges;
/** @type {import("playwright").ElementHandle | undefined} */
let layoutNavigationHandle;
/** @type {import("playwright").ElementHandle | undefined} */
let firstLayoutGenerationHandle;
/** @type {import("playwright").ElementHandle | undefined} */
let observedBHandle;
/** @type {ObservedGraphQLObserver | undefined} */
let observedGraphQLObserver;
let pendingLayoutCleanupCount = 0;
let layoutContentEffectCount = 0;
let layoutContentCleanupCount = 0;
/** @type {{value: unknown} | undefined} */
let failure;
/** @type {unknown[]} */
const cleanupFailures = [];

try {
  const { chromium, firefox, webkit } = /** @type {typeof import("playwright")} */ (
    await import(playwrightModuleUrl)
  );
  const selectedBrowserType =
    scenario === "native-standards" && browserName === "firefox"
      ? firefox
      : scenario === "native-standards" && browserName === "webkit"
        ? webkit
        : chromium;

  browser = await selectedBrowserType.launch(browserLaunchOptions(selectedBrowserType.name()));
  const page = await browser.newPage();
  /** @type {string[]} */
  const errors = [];

  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.text() === "pending-route-layout-disposed") pendingLayoutCleanupCount++;
    if (message.text() === "layout-pending-content-effect") layoutContentEffectCount++;
    if (message.text() === "layout-pending-content-disposed") layoutContentCleanupCount++;
  });

  if (scenario === "native-standards") {
    if (!resumeEntryURL || !["chromium", "firefox", "webkit"].includes(browserName ?? ""))
      throw new Error("The native standards scenario lost its generated entry or engine");

    await verifyNativeStandardsSSR(
      page,
      applicationUrl,
      resumeEntryURL,
      /** @type {"chromium" | "firefox" | "webkit"} */ (browserName),
      errors,
    );
  } else if (scenario === "native-table-cancel") {
    if (!resumeEntryURL)
      throw new Error("The native table cancellation scenario lost its generated entry URL");

    await verifyNativeTableCancellation(page, applicationUrl, resumeEntryURL, errors);
  } else if (scenario === "route-outcomes") {
    await verifyRouteOutcomes(page, applicationUrl, errors);
  } else if (scenario === "required-transfer-only") {
    emit(
      "required-transfer-observed",
      await verifyRequiredTransfer(page, applicationUrl, errors, true),
    );
  } else if (scenario === "guard-complete-delivery") {
    await page.addInitScript(() => {
      window.name = "guard-initial-deny";
    });
    const response = await page.goto(
      new URL("pending/route-data?routeData=complete&term=retained", applicationUrl).href,
      { waitUntil: "load" },
    );

    assert.ok(response, "The native server did not return the complete guarded document");
    assert.equal(response.status(), 200);
    await page.locator("#read-route-data").click();
    await page.locator("#read-layout-route-data").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#route-data-observation")?.getAttribute("data-checked") ===
          "true" &&
        document.querySelector("#layout-route-data-observation")?.getAttribute("data-checked") ===
          "true",
    );

    const observation = await page.evaluate(() => ({
      pageChecked: document.querySelector("#route-data-observation")?.getAttribute("data-checked"),
      pageRootReaderIdentity: document
        .querySelector("#route-data-observation")
        ?.getAttribute("data-root-reader-identity"),
      pageOwnReaderIdentity: document
        .querySelector("#route-data-observation")
        ?.getAttribute("data-own-reader-identity"),
      layoutChecked: document
        .querySelector("#layout-route-data-observation")
        ?.getAttribute("data-checked"),
      layoutRootReaderIdentity: document
        .querySelector("#layout-route-data-observation")
        ?.getAttribute("data-root-reader-identity"),
      layoutOwnReaderIdentity: document
        .querySelector("#layout-route-data-observation")
        ?.getAttribute("data-own-reader-identity"),
      guardTrace: window.name,
    }));

    assert.equal(await response.finished(), null);
    assert.equal(observation.guardTrace, "guard-initial-deny");
    assert.equal(observation.pageChecked, "true");
    assert.equal(observation.pageRootReaderIdentity, "true");
    assert.equal(observation.pageOwnReaderIdentity, "true");
    assert.equal(observation.layoutChecked, "true");
    assert.equal(observation.layoutRootReaderIdentity, "true");
    assert.equal(observation.layoutOwnReaderIdentity, "true");
    emit("guard-complete-adopted", {
      status: response.status(),
      rootHeader: response.headers()["x-route-root"],
      childHeader: response.headers()["x-route-child"],
      ...observation,
    });

    await waitForCommand("guard-complete-initial-undefined");
    const undefinedResponse = await page.goto(
      new URL("pending/route-data?routeData=undefined&term=retained", applicationUrl).href,
      { waitUntil: "load" },
    );

    assert.ok(undefinedResponse, "The native server did not return the initial undefined carrier");
    assert.equal(undefinedResponse.status(), 200);
    assert.equal(await page.evaluate(() => window.name), "guard-initial-deny");
    assert.equal(await undefinedResponse.finished(), null);

    const undefinedData = await readRouteDataView(page);

    assert.equal(undefinedData.page.rootReaderIdentity, "true");
    assert.equal(undefinedData.page.ownReaderIdentity, "true");
    assert.equal(undefinedData.page.ownAvailable, "true");
    assert.equal(undefinedData.page.ownMarker, "whole-undefined");
    assert.equal(undefinedData.layout.rootReaderIdentity, "true");
    assert.equal(undefinedData.layout.ownReaderIdentity, "true");
    assert.equal(undefinedData.layout.ownAvailable, "true");
    assert.equal(undefinedData.layout.ownMarker, "whole-undefined");

    const undefinedInitial = {
      status: undefinedResponse.status(),
      rootHeader: undefinedResponse.headers()["x-route-root"],
      childHeader: undefinedResponse.headers()["x-route-child"],
      guardTrace: await page.evaluate(() => window.name),
      ...undefinedData,
    };

    emit("guard-complete-initial-undefined", undefinedInitial);

    await waitForCommand("guard-complete-revalidate");
    await page.locator("#route-data-local-state").click();
    const localStateCount = (await page.locator("#route-data-local-state").textContent())?.trim();

    await page.evaluate(() => {
      window.name = "guard-revalidation";
    });
    const target = new URL(
      "pending/route-data?routeData=complete&term=guard-refresh",
      applicationUrl,
    ).href;
    const retainedRouteNodes = await page.evaluateHandle(() => {
      const page = document.querySelector("#pending-result");
      const layout = document.querySelector("#pending-layout");
      const navigation = document.querySelector("nav");

      if (!page || !layout || !navigation)
        throw new Error(
          "The retained route is missing its actual Page, layout, or navigation node",
        );

      return { page, layout, navigation };
    });
    const dataRequest = page.waitForRequest((request) => {
      const url = new URL(request.url());

      return (
        url.href === target &&
        request.headers()["accept"] === "application/vnd.hesperia.route-data+json;version=1"
      );
    });
    const dataResponse = page.waitForResponse((candidate) => {
      const url = new URL(candidate.url());

      return (
        url.href === target &&
        candidate.request().headers()["accept"] ===
          "application/vnd.hesperia.route-data+json;version=1"
      );
    });

    await page.locator("#pending-link").evaluate((link, href) => {
      link.setAttribute("href", href);
    }, target);
    await page.locator("#pending-link").click();
    await page.waitForURL((url) => url.href === target);
    await withFailureDeadline(
      dataRequest,
      "The guarded route-data refresh did not issue its real Fetch",
    );

    const staleData = await readRouteDataView(page);
    const staleIdentity = await retainedRouteNodes.evaluate((nodes) => ({
      samePageNode: nodes.page === document.querySelector("#pending-result"),
      sameLayoutNode: nodes.layout === document.querySelector("#pending-layout"),
      sameNavigationNode: nodes.navigation === document.querySelector("nav"),
    }));

    assert.equal(staleIdentity.samePageNode, true);
    assert.equal(staleIdentity.sameLayoutNode, true);
    assert.equal(staleIdentity.sameNavigationNode, true);
    assert.equal(staleData.page.rootReaderIdentity, "true");
    assert.equal(staleData.page.ownReaderIdentity, "true");
    assert.equal(staleData.page.ownAvailable, "true");
    assert.equal(staleData.page.ownMarker, "whole-undefined");
    assert.equal(staleData.layout.rootReaderIdentity, "true");
    assert.equal(staleData.layout.ownReaderIdentity, "true");
    assert.equal(staleData.layout.ownAvailable, "true");
    assert.equal(staleData.layout.ownMarker, "whole-undefined");
    assert.equal(staleData.localStateCount, localStateCount);
    emit("guard-complete-refresh-stale", {
      url: page.url(),
      retainedIdentity: staleIdentity,
      ...staleData,
    });

    const refreshedResponse = await withFailureDeadline(
      dataResponse,
      "The guarded route-data refresh did not finish its native Fetch",
    );

    assert.equal(refreshedResponse.status(), 200);
    assert.equal(
      refreshedResponse.headers()["content-type"],
      "application/vnd.hesperia.route-data+json;version=1",
    );
    assert.equal(await refreshedResponse.finished(), null);

    const refreshedData = await readRouteDataView(page, "route-data-own");
    const refreshedIdentity = await retainedRouteNodes.evaluate((nodes) => ({
      samePageNode: nodes.page === document.querySelector("#pending-result"),
      sameLayoutNode: nodes.layout === document.querySelector("#pending-layout"),
      sameNavigationNode: nodes.navigation === document.querySelector("nav"),
    }));

    assert.deepEqual(refreshedIdentity, staleIdentity);
    assert.equal(refreshedData.page.ownAvailable, "true");
    assert.equal(refreshedData.page.ownMarker, "route-data-own");
    assert.equal(refreshedData.layout.ownAvailable, "true");
    assert.equal(refreshedData.layout.ownMarker, "route-data-own");
    assert.equal(refreshedData.localStateCount, localStateCount);
    emit("guard-complete-revalidated", {
      status: refreshedResponse.status(),
      contentType: refreshedResponse.headers()["content-type"],
      url: page.url(),
      retainedIdentity: refreshedIdentity,
      ...refreshedData,
    });
    await retainedRouteNodes.dispose();
  } else if (scenario === "feed-missing-hook") {
    await verifyMissingFeedHook(page, applicationUrl);
  } else if (scenario === "feed-late-cancel") {
    await verifyLateFeedCancellation(page, applicationUrl);
  } else if (scenario === "feed-native-handoff") {
    await verifyNativeFeedHandoff(page, applicationUrl, errors);
  } else if (scenario === "feed-template-native-handoff") {
    if (!resumeEntryURL) throw new Error("The template Feed scenario lost its generated entry URL");
    await verifyNativeTemplateFeedHandoff(page, applicationUrl, resumeEntryURL, errors);
  } else if (scenario === "feed-live-negative") {
    await verifyOrdinaryLiveFeed(page, applicationUrl, errors);
  } else {
    let documentResponse = await page.goto(new URL("shared", applicationUrl).href, {
      waitUntil: "commit",
    });

    assert.ok(documentResponse, "The native server did not return the document response");

    await page.locator("#shared-page").waitFor();
    assert.equal(
      await page.evaluate(() => window.name),
      "",
      "Initial browser adoption invoked the root route guard",
    );
    await page.locator("#loading-a").waitFor();
    await page.locator("#loading-b").waitFor();
    staleAPublicationWatch = await installStaleAPublicationWatch(page, "server:shared-a");
    progressiveCarrierWatch = await installProgressiveCarrierWatch(page);

    emit("shared-shell");

    await waitForCommand("reset-shared-a");
    await page.locator("#reset-a").click();

    emit("shared-reset");

    const sharedADefinition = await withFailureDeadline(
      progressiveCarrierWatch.evaluate((watch) => watch.waitForSharedADefinition()),
      "The committed A terminal did not carry the shared object definition",
    );

    assert.equal(sharedADefinition.regionHasServerValue, true);
    assert.ok(sharedADefinition.sharedDefinitionId !== null);
    assert.equal(sharedADefinition.responseIdentity, sharedADefinition.commitResponseIdentity);
    assert.equal(sharedADefinition.sequence, sharedADefinition.commitSequence);
    assert.equal(sharedADefinition.boundaryKey, sharedADefinition.regionKey);

    emit("shared-a-definition-delivered", sharedADefinition);

    await waitForCommand("release-shared-b");
    await page.locator("#result-b").waitFor({ timeout: 20_000 });

    const resultB = await page.locator("#result-b").textContent();
    const oldServerAPublished = await staleAPublicationWatch.evaluate((watch) => watch.read());
    const finishError = await documentResponse.finished();

    assert.equal(finishError, null);
    assert.deepEqual(errors, []);

    const source = (await documentResponse.body()).toString("utf8");
    const frames = [
      ...source.matchAll(
        /<script type="application\/json" data-hesperia-progressive-frame="([0-9]+)" data-hesperia-progressive-response="([^"]+)">([\s\S]*?)<\/script>/gu,
      ),
    ].map((match) => ({
      sequence: Number(match[1]),
      responseIdentity: match[2],
      frame: JSON.parse(match[3]),
    }));
    const regions = new Map(
      [
        ...source.matchAll(
          /<template data-hesperia-progressive-region="([^"]+)" data-hesperia-progressive-response="([^"]+)">([\s\S]*?)<\/template>/gu,
        ),
      ].map((match) => [`${match[2]}:${match[1]}`, match[3]]),
    );
    const shellFrame = frames.find(({ frame }) => frame.kind === "shell");

    assert.ok(shellFrame, "The actual document bytes have no progressive shell frame");

    const shellBoundaries = shellFrame.frame.boundaries;

    assert.ok(Array.isArray(shellBoundaries), "The shell has no declared boundary inventory");

    const declaredBoundaryKeys = new Set(
      shellBoundaries.flatMap((boundary) =>
        boundary && typeof boundary.key === "string" ? [boundary.key] : [],
      ),
    );

    /** @type {{key: string, html: string}[]} */
    const childRanges = [];
    /** @type {{key: string, contentStart: number}[]} */
    const childRangeStack = [];

    for (const match of source.matchAll(/<!--(\/?)hesperia:child:([^>]+)-->/gu)) {
      if (match.index === undefined) throw new Error("A child-range marker has no source offset");

      if (match[1]) {
        const opened = childRangeStack.pop();

        if (!opened || opened.key !== match[2])
          throw new Error("The document child ranges are not balanced");

        childRanges.push({
          key: opened.key,
          html: source.slice(opened.contentStart, match.index),
        });
      } else {
        childRangeStack.push({ key: match[2], contentStart: match.index + match[0].length });
      }
    }

    /** @param {string} label @returns {string | undefined} */
    const boundaryKeyFor = (label) => {
      const matches = childRanges.filter(
        ({ key, html }) => declaredBoundaryKeys.has(key) && html.includes(`id="${label}"`),
      );

      assert.equal(matches.length, 1, `Expected exactly one shell boundary range for ${label}`);

      return matches[0]?.key;
    };

    const aBoundaryKey = boundaryKeyFor("loading-a");
    const bBoundaryKey = boundaryKeyFor("loading-b");
    /** @param {ProgressiveFrameObservation} frame @returns {string | undefined} */
    const regionFor = (frame) =>
      frame.boundary ? regions.get(`${frame.responseIdentity}:${frame.boundary.key}`) : undefined;
    const terminals = frames.filter(({ frame }) => frame.kind === "boundary-terminal");
    const aTerminals = terminals.filter(({ frame }) => frame.boundary?.key === aBoundaryKey);
    const bTerminals = terminals.filter(({ frame }) => frame.boundary?.key === bBoundaryKey);

    assert.equal(aTerminals.length, 1, "The actual document bytes need exactly one A terminal");
    assert.equal(bTerminals.length, 1, "The actual document bytes need exactly one B terminal");

    const aTerminal = aTerminals[0];
    const bTerminal = bTerminals[0];
    const aIdentity = aTerminal ? sharedDefinitionId(aTerminal.frame) : undefined;
    const definitionsBeforeA = aTerminal
      ? frames
          .filter(({ sequence }) => sequence < aTerminal.sequence)
          .some(({ frame }) => sharedDefinitionId(frame) !== undefined)
      : true;

    assert.ok(aBoundaryKey, "The actual shell has no A boundary range");
    assert.ok(bBoundaryKey, "The actual shell has no B boundary range");
    assert.ok(aTerminal, "The original A terminal is absent from the actual document bytes");
    assert.ok(bTerminal, "The B terminal is absent from the actual document bytes");
    assert.ok(
      shellFrame.frame.boundaries.some(
        /** @param {{key: string}} boundary */
        (boundary) => boundary.key === aBoundaryKey,
      ),
      "A's loading range is not an actual declared shell boundary",
    );
    assert.ok(
      shellFrame.frame.boundaries.some(
        /** @param {{key: string}} boundary */
        (boundary) => boundary.key === bBoundaryKey,
      ),
      "B's loading range is not an actual declared shell boundary",
    );
    assert.ok(aIdentity !== undefined, "A did not carry the shared Page-local object definition");

    emit("shared-old-terminals", {
      resultB,
      oldServerAPublished,
      aRegionHasServerValue: regionFor(aTerminal.frame)?.includes("server:shared-a") ?? false,
      aRegionHasSharedMarker: regionFor(aTerminal.frame)?.includes("shared-O") ?? false,
      bRegionHasServerValue: regionFor(bTerminal.frame)?.includes("server:shared-b") ?? false,
      aSequence: aTerminal.sequence,
      bSequence: bTerminal.sequence,
      sharedDefinitionStartsInA: !definitionsBeforeA,
      bReferencesAdefinition: containsReference(bTerminal.frame.graphDelta, aIdentity),
      bRedefinesSharedValue: (bTerminal.frame.graphDelta?.objects ?? []).some(
        isSharedObjectDefinition,
      ),
      wireCompleteFramePresent: frames.some(({ frame }) => frame.kind === "complete"),
    });

    await waitForCommand("release-browser-recovery");
    await page.locator("#result-a").waitFor();

    const oldServerAPublishedThroughRecovery = await staleAPublicationWatch.evaluate((watch) =>
      watch.stop(),
    );

    emit("shared-recovered", {
      resultA: await page.locator("#result-a").textContent(),
      resultB: await page.locator("#result-b").textContent(),
      oldServerAPublishedThroughRecovery,
    });

    await staleAPublicationWatch.evaluate((watch) => watch.stop());
    await staleAPublicationWatch.dispose();
    staleAPublicationWatch = undefined;
    await progressiveCarrierWatch.evaluate((watch) => watch.stop());
    await progressiveCarrierWatch.dispose();
    progressiveCarrierWatch = undefined;

    await waitForCommand("start-sibling-liveness");
    documentResponse = await page.goto(
      new URL("shared?phase=sibling-liveness", applicationUrl).href,
      { waitUntil: "commit" },
    );

    assert.ok(documentResponse, "The native server did not return the sibling liveness document");
    await page.locator("#shared-page").waitFor();
    await page.locator("#loading-a").waitFor();
    await page.locator("#loading-b").waitFor();
    staleAPublicationWatch = await installStaleAPublicationWatch(page, "server:sibling-a");
    progressiveCarrierWatch = await installProgressiveCarrierWatch(page);
    emit("sibling-shell");

    await waitForCommand("reset-sibling-a");
    await page.locator("#reset-a").click();
    emit("sibling-reset");

    await page.locator("#result-b").waitFor({ timeout: 20_000 });

    const siblingBVisibleResult = await page.locator("#result-b").textContent();
    const siblingAVisibleBeforeRelease = (await page.locator("#result-a").count()) !== 0;
    const siblingOldAPublishedBeforeRelease = await staleAPublicationWatch.evaluate((watch) =>
      watch.read(),
    );

    emit("sibling-b-before-a", {
      resultB: siblingBVisibleResult,
      resultAVisible: siblingAVisibleBeforeRelease,
      oldServerAPublished: siblingOldAPublishedBeforeRelease,
    });

    await waitForCommand("release-sibling-a-terminal");

    const siblingATerminal = await withFailureDeadline(
      progressiveCarrierWatch.evaluate((watch) => watch.waitForSiblingATerminal()),
      "The committed sibling A terminal did not arrive",
    );
    const siblingEntryURL = await managedResumeEntryURL(page);
    const siblingEntryJoined = await withFailureDeadline(
      page.evaluate(async (source) => {
        await import(source);

        return true;
      }, siblingEntryURL),
      "The managed resume entry did not consume the sibling response",
    );

    assert.equal(siblingEntryJoined, true);

    const siblingOldAPublishedAfterTerminal = await staleAPublicationWatch.evaluate((watch) =>
      watch.read(),
    );

    emit("sibling-a-terminal-delivered", {
      ...siblingATerminal,
      resumeEntryJoined: siblingEntryJoined,
      oldServerAPublished: siblingOldAPublishedAfterTerminal,
      resultAVisible: (await page.locator("#result-a").count()) !== 0,
    });

    await waitForCommand("release-sibling-browser-recovery");
    await page.locator("#result-a").waitFor({ timeout: 20_000 });

    const siblingOldAPublishedThroughRecovery = await staleAPublicationWatch.evaluate((watch) =>
      watch.stop(),
    );

    emit("sibling-recovered", {
      resultA: await page.locator("#result-a").textContent(),
      resultB: await page.locator("#result-b").textContent(),
      oldServerAPublishedThroughRecovery: siblingOldAPublishedThroughRecovery,
    });

    await staleAPublicationWatch.dispose();
    staleAPublicationWatch = undefined;
    await progressiveCarrierWatch.evaluate((watch) => watch.stop());
    await progressiveCarrierWatch.dispose();
    progressiveCarrierWatch = undefined;

    const siblingFinishError = await withFailureDeadline(
      documentResponse.finished(),
      "The sibling liveness document did not finish its native response",
    );

    assert.equal(siblingFinishError, null);

    await waitForCommand("start-layout");

    documentResponse = await page.goto(
      new URL("layout-pending/route-73?term=kept", applicationUrl).href,
      { waitUntil: "commit" },
    );

    assert.ok(documentResponse, "The native server did not return the pending layout document");
    await page.locator("#layout-pending-loading").waitFor({ timeout: 20_000 });
    layoutBoundaryRanges = await captureLayoutBoundaryRanges(page);
    layoutNavigationHandle = await page.locator("nav").elementHandle();
    assert.ok(
      layoutNavigationHandle,
      "The pending layout document has no actual navigation element",
    );
    staleAPublicationWatch = await installStaleAPublicationWatch(page, "server:layout-content", {
      pageRootSelector: "html",
      resultSelector: "#layout-pending-value",
    });
    progressiveCarrierWatch = await installProgressiveCarrierWatch(page);

    emit("layout-shell", {
      layoutRangeCandidates: await layoutBoundaryRanges.evaluate((candidates) => candidates.length),
      applicationOrigin: await page.locator("#application-render-origin").textContent(),
      pendingUrl: await page.evaluate(() => location.pathname + location.search),
    });

    const layoutEffectsBeforeFirstReset = layoutContentEffectCount;

    await waitForCommand("reset-layout-first");
    await page.locator("#layout-pending-reset-first").click();
    emit("layout-first-reset");

    await page.locator("#layout-sibling-result").waitFor({ timeout: 20_000 });

    const layoutSiblingResult = (
      await page.locator("#layout-sibling-result").textContent()
    )?.trim();
    const layoutRangeCandidatesRetained = await layoutBoundaryRanges.evaluate((candidates) =>
      candidates.every(({ start, end, parent }) => {
        return (
          start.isConnected &&
          end.isConnected &&
          start.parentNode === parent &&
          end.parentNode === parent &&
          Boolean(start.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING)
        );
      }),
    );
    const oldServerLayoutPublishedBeforeTerminal = await staleAPublicationWatch.evaluate((watch) =>
      watch.read(),
    );

    emit("layout-sibling-before-a", {
      result: layoutSiblingResult,
      layoutLoadingVisible: (await page.locator("#layout-pending-loading").count()) !== 0,
      layoutRangeCandidatesRetained,
      oldServerLayoutPublished: oldServerLayoutPublishedBeforeTerminal,
    });

    await waitForCommand("release-layout-a-terminal");

    const layoutOldTerminal = await withFailureDeadline(
      progressiveCarrierWatch.evaluate((watch) =>
        watch.waitForBoundaryTerminal("server:layout-content"),
      ),
      "The committed layout A terminal did not arrive",
    );
    const layoutEntryURL = await managedResumeEntryURL(page);
    const layoutEntryJoined = await withFailureDeadline(
      page.evaluate(async (source) => {
        await import(source);

        return true;
      }, layoutEntryURL),
      "The managed resume entry did not consume the layout response",
    );

    assert.equal(layoutEntryJoined, true);

    const layoutOldRange = await readLayoutBoundaryRange(
      layoutBoundaryRanges,
      layoutOldTerminal.boundaryKey,
      "#layout-pending-loading",
    );
    const oldServerLayoutPublished = await staleAPublicationWatch.evaluate((watch) => watch.read());

    emit("layout-old-terminal-consumed", {
      ...layoutOldTerminal,
      resumeEntryJoined: layoutEntryJoined,
      rangeKey: layoutOldRange.key,
      rangeRetained:
        layoutOldRange.connected &&
        layoutOldRange.markersMatch &&
        layoutOldRange.sameParent &&
        layoutOldRange.ordered &&
        layoutOldRange.containsCurrentView,
      oldServerLayoutPublished,
      layoutContentVisible: (await page.locator("#layout-pending-value").count()) !== 0,
      layoutLoadingVisible: (await page.locator("#layout-pending-loading").count()) !== 0,
    });

    await waitForCommand("release-layout-first-browser");
    await page.locator("#layout-pending-value").waitFor({ timeout: 20_000 });
    await waitForLayoutContentEffect(page, layoutEffectsBeforeFirstReset);

    firstLayoutGenerationHandle = await page.locator("#layout-pending-layout").elementHandle();
    assert.ok(
      firstLayoutGenerationHandle,
      "The first layout generation has no actual layout element",
    );

    const firstLayoutValue = (await page.locator("#layout-pending-value").textContent())?.trim();
    const firstLayoutPage = (await page.locator("#layout-pending-page").textContent())?.trim();
    const firstLayoutRange = await readLayoutBoundaryRange(
      layoutBoundaryRanges,
      layoutOldTerminal.boundaryKey,
      "#layout-pending-layout",
    );
    const firstLayoutNavigationRetained = await layoutNavigationHandle.evaluate(
      (navigation) => navigation === document.querySelector("nav") && navigation.isConnected,
    );
    const firstOldServerLayoutPublished = await staleAPublicationWatch.evaluate((watch) =>
      watch.read(),
    );

    assert.equal(await page.locator("#layout-pending-layout").count(), 1);
    assert.equal(await page.locator("#layout-pending-page").count(), 1);
    assert.equal(firstLayoutRange.connected, true);
    assert.equal(firstLayoutRange.markersMatch, true);
    assert.equal(firstLayoutRange.sameParent, true);
    assert.equal(firstLayoutRange.ordered, true);
    assert.equal(firstLayoutRange.containsCurrentView, true);
    assert.equal(firstLayoutNavigationRetained, true);
    assert.equal(firstOldServerLayoutPublished, false);
    assert.deepEqual(errors, []);

    emit("layout-first-recovered", {
      value: firstLayoutValue,
      page: firstLayoutPage,
      url: await page.evaluate(() => location.pathname + location.search),
      layoutCount: await page.locator("#layout-pending-layout").count(),
      pageCount: await page.locator("#layout-pending-page").count(),
      navigationRetained: firstLayoutNavigationRetained,
      rangeRetained:
        firstLayoutRange.connected &&
        firstLayoutRange.markersMatch &&
        firstLayoutRange.sameParent &&
        firstLayoutRange.ordered &&
        firstLayoutRange.containsCurrentView,
      oldServerLayoutPublished: firstOldServerLayoutPublished,
      contentEffectCount: layoutContentEffectCount,
      pageErrors: [...errors],
    });

    const layoutEffectsBeforeSecondReset = layoutContentEffectCount;
    const layoutCleanupsBeforeSecondReset = layoutContentCleanupCount;

    await waitForCommand("reset-layout-second");
    await page.locator("#layout-pending-reset-second").click();
    await page.locator("#layout-pending-loading").waitFor({
      state: "visible",
      timeout: 20_000,
    });

    emit("layout-second-reset", {
      layoutLoadingVisible: (await page.locator("#layout-pending-loading").count()) === 1,
      layoutContentVisible: (await page.locator("#layout-pending-value").count()) !== 0,
    });

    await waitForCommand("release-layout-second-content");
    await page.locator("#layout-pending-value").waitFor({ timeout: 20_000 });
    await waitForLayoutContentEffect(page, layoutEffectsBeforeSecondReset);

    if (layoutContentCleanupCount <= layoutCleanupsBeforeSecondReset)
      await withFailureDeadline(
        page.waitForEvent("console", {
          predicate: (message) => message.text() === "layout-pending-content-disposed",
        }),
        "Replacing the first layout generation did not run its content cleanup",
      );

    assert.ok(firstLayoutGenerationHandle, "The first layout element handle was not retained");

    const firstLayoutDisconnected = await firstLayoutGenerationHandle.evaluate(
      (layout) => !layout.isConnected,
    );
    const layoutNodeReplaced = await firstLayoutGenerationHandle.evaluate((layout) => {
      const current = document.querySelector("#layout-pending-layout");

      return current !== null && current !== layout && current.isConnected;
    });

    const secondLayoutValue = (await page.locator("#layout-pending-value").textContent())?.trim();
    const secondLayoutPage = (await page.locator("#layout-pending-page").textContent())?.trim();
    const secondLayoutRange = await readLayoutBoundaryRange(
      layoutBoundaryRanges,
      layoutOldTerminal.boundaryKey,
      "#layout-pending-layout",
    );
    const secondLayoutNavigationRetained = await layoutNavigationHandle.evaluate(
      (navigation) => navigation === document.querySelector("nav") && navigation.isConnected,
    );
    const oldServerLayoutPublishedThroughRecovery = await staleAPublicationWatch.evaluate((watch) =>
      watch.stop(),
    );

    assert.equal(await page.locator("#layout-pending-layout").count(), 1);
    assert.equal(await page.locator("#layout-pending-page").count(), 1);
    assert.equal(secondLayoutRange.connected, true);
    assert.equal(secondLayoutRange.markersMatch, true);
    assert.equal(secondLayoutRange.sameParent, true);
    assert.equal(secondLayoutRange.ordered, true);
    assert.equal(secondLayoutRange.containsCurrentView, true);
    assert.equal(secondLayoutNavigationRetained, true);
    assert.equal(oldServerLayoutPublishedThroughRecovery, false);
    assert.ok(layoutContentEffectCount > 1);
    assert.ok(layoutContentCleanupCount > 0);
    assert.deepEqual(errors, []);

    emit("layout-second-recovered", {
      value: secondLayoutValue,
      page: secondLayoutPage,
      url: await page.evaluate(() => location.pathname + location.search),
      layoutCount: await page.locator("#layout-pending-layout").count(),
      pageCount: await page.locator("#layout-pending-page").count(),
      navigationRetained: secondLayoutNavigationRetained,
      rangeRetained:
        secondLayoutRange.connected &&
        secondLayoutRange.markersMatch &&
        secondLayoutRange.sameParent &&
        secondLayoutRange.ordered &&
        secondLayoutRange.containsCurrentView,
      firstLayoutDisconnected,
      layoutNodeReplaced,
      oldServerLayoutPublished: oldServerLayoutPublishedThroughRecovery,
      contentEffectCount: layoutContentEffectCount,
      contentCleanupCount: layoutContentCleanupCount,
      pageErrors: [...errors],
    });

    await firstLayoutGenerationHandle.dispose();
    firstLayoutGenerationHandle = undefined;

    await staleAPublicationWatch.dispose();
    staleAPublicationWatch = undefined;
    await progressiveCarrierWatch.evaluate((watch) => watch.stop());
    await progressiveCarrierWatch.dispose();
    progressiveCarrierWatch = undefined;
    await layoutBoundaryRanges.dispose();
    layoutBoundaryRanges = undefined;
    await layoutNavigationHandle.dispose();
    layoutNavigationHandle = undefined;

    const layoutFinishError = await withFailureDeadline(
      documentResponse.finished(),
      "The pending layout document did not finish its native response",
    );

    assert.equal(layoutFinishError, null);

    const layoutSource = (await documentResponse.body()).toString("utf8");
    const layoutFrames = [
      ...layoutSource.matchAll(
        /<script type="application\/json" data-hesperia-progressive-frame="([0-9]+)" data-hesperia-progressive-response="([^"]+)">([\s\S]*?)<\/script>/gu,
      ),
    ].map((match) => ({
      sequence: Number(match[1]),
      responseIdentity: match[2],
      frame: JSON.parse(match[3]),
    }));
    const layoutShellFrame = layoutFrames.find(({ frame }) => frame.kind === "shell");

    assert.ok(layoutShellFrame, "The pending layout response has no actual shell frame");

    const shellDeclaresLayoutBoundary = layoutShellFrame.frame.boundaries.some(
      /** @param {{key: string}} boundary */
      (boundary) => boundary.key === layoutOldTerminal.boundaryKey,
    );
    const shellListsLayoutHost = layoutShellFrame.frame.asyncBoundaries.some(
      /** @param {{boundary: {key: string}}} entry */
      (entry) => entry.boundary.key === layoutOldTerminal.boundaryKey,
    );

    emit("layout-shell-key-confirmed", {
      shellResponseIdentity: layoutShellFrame.responseIdentity,
      shellSequence: layoutShellFrame.sequence,
      terminalResponseIdentity: layoutOldTerminal.responseIdentity,
      terminalSequence: layoutOldTerminal.sequence,
      shellDeclaresLayoutBoundary,
      shellListsLayoutHost,
    });

    await waitForCommand("start-pending");

    const pendingDocumentURL = new URL("pending/route-42?term=retained", applicationUrl).href;

    documentResponse = await page.goto(pendingDocumentURL, { waitUntil: "commit" });

    assert.ok(documentResponse, "The native server did not return the pending route document");
    await page.locator("#pending-layout").waitFor();
    await page.locator("#pending-loading").waitFor();
    await page.locator("#pending-reset").waitFor();
    assert.equal(await page.locator("#application-render-origin").textContent(), "server");
    assert.equal(
      await page.locator("#pending-layout").getAttribute("data-render-origin"),
      "server",
    );

    const entryURL = await managedResumeEntryURL(page);

    pendingLayoutHandle = await page.locator("#pending-layout").elementHandle();
    pendingLoadingHandle = await page.locator("#pending-loading").elementHandle();
    pendingNavigationHandle = await page.locator("nav").elementHandle();
    assert.ok(pendingLayoutHandle, "The pending route has no actual layout element");
    assert.ok(pendingLoadingHandle, "The pending route has no actual loading element");
    assert.ok(pendingNavigationHandle, "The application shell has no actual navigation element");
    const pendingRouteDataObservationAbsent =
      (await page.locator("#route-data-observation").count()) === 0;
    const pendingRouteDataLocalStateAbsent =
      (await page.locator("#route-data-local-state").count()) === 0;

    assert.equal(pendingRouteDataObservationAbsent, true);
    assert.equal(pendingRouteDataLocalStateAbsent, true);
    emit("pending-shell", {
      routeDataObservationAbsent: pendingRouteDataObservationAbsent,
      routeDataLocalStateAbsent: pendingRouteDataLocalStateAbsent,
    });

    await page.waitForFunction(
      () => document.querySelector("#pending-observer-status")?.textContent?.trim() === "ready",
    );
    emit("pending-ui-ready");

    await waitForCommand("reset-pending");
    await page.locator("#pending-reset").click();
    emit("pending-reset");

    /** @type {Promise<ProgressiveEntryJoinOutcome>} */
    const entryJoin = page
      .evaluate(async (source) => {
        await import(source);
      }, entryURL)
      .then(
        /** @returns {{kind: "fulfilled"}} */
        () => ({ kind: "fulfilled" }),
        /** @param {unknown} cause @returns {{kind: "rejected", message: string}} */
        (cause) => ({ kind: "rejected", message: String(cause) }),
      );

    emit("pending-entry-join-queued");

    const releaseDecision = await Promise.race([
      entryJoin.then((outcome) => ({ kind: "entry", outcome })),
      waitForCommand("release-pending-server").then(() => ({ kind: "release" })),
    ]);

    if (releaseDecision.kind !== "release")
      throw new Error(
        "The managed entry completed before its held server Page request was released",
      );

    const entryOutcome = await entryJoin;

    assert.equal(
      entryOutcome.kind,
      "fulfilled",
      entryOutcome.kind === "rejected" ? entryOutcome.message : undefined,
    );

    const pendingFinishError = await documentResponse.finished();

    assert.equal(pendingFinishError, null);

    const pendingSource = (await documentResponse.body()).toString("utf8");
    const pendingFrames = [
      ...pendingSource.matchAll(
        /<script type="application\/json" data-hesperia-progressive-frame="([0-9]+)" data-hesperia-progressive-response="([^"]+)">([\s\S]*?)<\/script>/gu,
      ),
    ].map((match) => ({
      sequence: Number(match[1]),
      responseIdentity: match[2],
      frame: JSON.parse(match[3]),
    }));
    const pendingRegions = new Map(
      [
        ...pendingSource.matchAll(
          /<template data-hesperia-progressive-region="([^"]+)" data-hesperia-progressive-response="([^"]+)">([\s\S]*?)<\/template>/gu,
        ),
      ].map((match) => [`${match[2]}:${match[1]}`, match[3]]),
    );
    const pendingShellFrame = pendingFrames.find(({ frame }) => frame.kind === "shell");

    assert.ok(pendingShellFrame, "The pending document bytes have no progressive shell frame");

    /** @type {{key: string, contentStart: number}[]} */
    const pendingRangeStack = [];
    /** @type {{key: string, html: string}[]} */
    const pendingChildRanges = [];

    for (const match of pendingSource.matchAll(/<!--(\/?)hesperia:child:([^>]+)-->/gu)) {
      if (match.index === undefined)
        throw new Error("A pending child-range marker has no source offset");

      if (match[1]) {
        const opened = pendingRangeStack.pop();

        if (!opened || opened.key !== match[2])
          throw new Error("The pending document child ranges are not balanced");

        pendingChildRanges.push({
          key: opened.key,
          html: pendingSource.slice(opened.contentStart, match.index),
        });
      } else {
        pendingRangeStack.push({ key: match[2], contentStart: match.index + match[0].length });
      }
    }

    assert.equal(pendingRangeStack.length, 0, "The pending document has an unclosed child range");

    const declaredPendingBoundaryKeys = new Set(
      pendingShellFrame.frame.boundaries.map(
        /** @param {{key: string}} boundary */
        (boundary) => boundary.key,
      ),
    );
    const loadingRanges = pendingChildRanges.filter(
      ({ key, html }) =>
        declaredPendingBoundaryKeys.has(key) && html.includes('id="pending-loading"'),
    );

    assert.equal(loadingRanges.length, 1, "The pending shell has no unique actual loading range");

    const pendingBoundary = pendingShellFrame.frame.boundaries.find(
      /** @param {{key: string}} boundary */
      (boundary) => boundary.key === loadingRanges[0]?.key,
    );

    assert.ok(pendingBoundary, "The pending loading range is not a declared shell boundary");

    const pendingTerminals = pendingFrames.filter(
      ({ frame }) =>
        frame.kind === "boundary-terminal" && frame.boundary?.key === pendingBoundary.key,
    );

    assert.equal(
      pendingTerminals.length,
      1,
      "The pending loading boundary has no unique server terminal",
    );

    const pendingTerminal = pendingTerminals[0];
    const pendingTerminalHTML = pendingRegions.get(
      `${pendingTerminal.responseIdentity}:${pendingTerminal.frame.boundary.key}`,
    );
    const pendingCompleteFrame = pendingFrames.find(({ frame }) => frame.kind === "complete");

    assert.ok(pendingShellFrame.sequence < pendingTerminal.sequence);
    assert.ok(pendingCompleteFrame);
    assert.ok(pendingTerminal.sequence < pendingCompleteFrame.sequence);
    assert.equal(pendingTerminal.frame.outcome, "fulfilled");
    assert.ok(
      pendingTerminalHTML?.includes("server:pending:route-42:retained"),
      "The actual old Page terminal has no original server value",
    );

    const retainedIdentity = await page.evaluate(() => ({
      applicationOrigin: document.querySelector("#application-render-origin")?.textContent?.trim(),
      layoutOrigin: document.querySelector("#pending-layout")?.getAttribute("data-render-origin"),
      pendingResultVisible: document.querySelector("#pending-result") !== null,
      pendingUrl: location.pathname + location.search,
    }));
    const sameLayoutNode = await pendingLayoutHandle.evaluate(
      (layout) => layout === document.querySelector("#pending-layout") && layout.isConnected,
    );
    const sameLoadingNode = await pendingLoadingHandle.evaluate(
      (loading) => loading === document.querySelector("#pending-loading") && loading.isConnected,
    );
    const sameNavigationNode = await pendingNavigationHandle.evaluate(
      (navigation) => navigation === document.querySelector("nav") && navigation.isConnected,
    );

    assert.equal(retainedIdentity.pendingUrl, "/pending/route-42?term=retained");
    assert.equal(retainedIdentity.applicationOrigin, "server");
    assert.equal(retainedIdentity.layoutOrigin, "server");
    assert.equal(sameLayoutNode, true);
    assert.equal(sameLoadingNode, true);
    assert.equal(sameNavigationNode, true);
    assert.equal(retainedIdentity.pendingResultVisible, false);
    assert.equal(pendingLayoutCleanupCount, 0);
    assert.deepEqual(errors, []);

    emit("pending-old-terminal-consumed", {
      oldTerminalOutcome: pendingTerminal.frame.outcome,
      oldTerminalHasServerValue:
        pendingTerminalHTML?.includes("server:pending:route-42:retained") ?? false,
      wireCompleteFramePresent: pendingCompleteFrame !== undefined,
      applicationOrigin: retainedIdentity.applicationOrigin,
      layoutOrigin: retainedIdentity.layoutOrigin,
      sameNavigationNode,
      sameLayoutNode,
      sameLoadingNode,
      pendingLayoutCleanupCount,
      pendingResultVisible: retainedIdentity.pendingResultVisible,
    });

    await waitForCommand("release-pending-observer");
    await page.locator("#pending-result").waitFor();

    const pendingValue = await page.locator("#pending-value").textContent();
    const finalIdentity = await page.evaluate(() => ({
      applicationOrigin: document.querySelector("#application-render-origin")?.textContent?.trim(),
      pendingUrl: location.pathname + location.search,
    }));
    const sameLayoutNodeAfterRecovery = await pendingLayoutHandle.evaluate(
      (layout) => layout === document.querySelector("#pending-layout") && layout.isConnected,
    );
    const sameNavigationNodeAfterRecovery = await pendingNavigationHandle.evaluate(
      (navigation) => navigation === document.querySelector("nav") && navigation.isConnected,
    );

    assert.deepEqual(errors, []);

    emit("pending-recovered", {
      value: pendingValue?.trim(),
      applicationOrigin: finalIdentity.applicationOrigin,
      sameNavigationNode: sameNavigationNodeAfterRecovery,
      sameLayoutNode: sameLayoutNodeAfterRecovery,
      pendingLayoutCleanupCount,
      pendingUrl: finalIdentity.pendingUrl,
    });

    const route42Nodes = await page.evaluateHandle(() => {
      const page = document.querySelector("#pending-result");
      const layout = document.querySelector("#pending-layout");
      const navigation = document.querySelector("nav");

      if (!page || !layout || !navigation)
        throw new Error(
          "The retained route is missing its actual Page, layout, or navigation node",
        );

      return { page, layout, navigation };
    });

    assert.ok(
      (await page.locator("#pending-loading").count()) === 0,
      "The retained route-42 Page is still in its Loading selection",
    );
    await page.locator("#route-data-local-state").click();
    const route42Initial = await readRouteDataView(page);

    assert.equal(route42Initial.page.rootReaderIdentity, "true");
    assert.equal(route42Initial.page.rootMarker, "missing");
    assert.equal(route42Initial.layout.rootReaderIdentity, "true");
    assert.equal(route42Initial.layout.rootMarker, "missing");
    assert.equal(route42Initial.page.ownAvailable, "true");
    assert.equal(route42Initial.page.ownMarker, "whole-undefined");
    assert.equal(route42Initial.layout.ownAvailable, "true");
    assert.equal(route42Initial.layout.ownMarker, "whole-undefined");

    await waitForCommand("route-42-refresh");
    const route42Target = new URL("pending/route-42?term=refresh", applicationUrl).href;
    const route42RequestPromise = page.waitForRequest((request) => {
      const url = new URL(request.url());

      return (
        url.href === route42Target &&
        request.headers()["accept"] === "application/vnd.hesperia.route-data+json;version=1"
      );
    });
    const route42ResponsePromise = page.waitForResponse((response) => {
      const url = new URL(response.url());

      return (
        url.href === route42Target &&
        response.request().headers()["accept"] ===
          "application/vnd.hesperia.route-data+json;version=1"
      );
    });

    await page.locator("#pending-link").evaluate((link, href) => {
      link.setAttribute("href", href);
    }, route42Target);
    await page.locator("#pending-link").click();
    await page.waitForURL((url) => url.href === route42Target);
    await withFailureDeadline(
      route42RequestPromise,
      "The route-42 refresh did not issue its real route-data Fetch",
    );

    const route42Stale = await readRouteDataView(page);
    const route42StaleIdentity = await route42Nodes.evaluate((nodes) => ({
      samePageNode: nodes.page === document.querySelector("#pending-result"),
      sameLayoutNode: nodes.layout === document.querySelector("#pending-layout"),
      sameNavigationNode: nodes.navigation === document.querySelector("nav"),
    }));
    const route42LoadingVisible = (await page.locator("#pending-loading").count()) !== 0;

    assert.deepEqual(route42StaleIdentity, {
      samePageNode: true,
      sameLayoutNode: true,
      sameNavigationNode: true,
    });
    assert.equal(route42LoadingVisible, false);
    assert.equal(route42Stale.page.rootReaderIdentity, "true");
    assert.equal(route42Stale.page.rootMarker, "missing");
    assert.equal(route42Stale.layout.rootReaderIdentity, "true");
    assert.equal(route42Stale.layout.rootMarker, "missing");
    assert.equal(route42Stale.page.ownAvailable, "true");
    assert.equal(route42Stale.page.ownMarker, "whole-undefined");
    assert.equal(route42Stale.layout.ownAvailable, "true");
    assert.equal(route42Stale.layout.ownMarker, "whole-undefined");
    assert.equal(route42Stale.localStateCount, route42Initial.localStateCount);
    emit("route-42-refresh-stale", {
      url: page.url(),
      retainedIdentity: route42StaleIdentity,
      pendingLoadingVisible: route42LoadingVisible,
      ...route42Stale,
    });

    const route42Response = await withFailureDeadline(
      route42ResponsePromise,
      "The route-42 loader refresh did not finish its native Fetch",
    );

    assert.equal(route42Response.status(), 200);
    assert.equal(
      route42Response.headers()["content-type"],
      "application/vnd.hesperia.route-data+json;version=1",
    );
    assert.equal(await route42Response.finished(), null);

    const route42Refreshed = await readRouteDataView(page, "route-42-own");
    const route42RefreshedIdentity = await route42Nodes.evaluate((nodes) => ({
      samePageNode: nodes.page === document.querySelector("#pending-result"),
      sameLayoutNode: nodes.layout === document.querySelector("#pending-layout"),
      sameNavigationNode: nodes.navigation === document.querySelector("nav"),
    }));
    const route42RefreshedLoadingVisible = (await page.locator("#pending-loading").count()) !== 0;

    assert.deepEqual(route42RefreshedIdentity, route42StaleIdentity);
    assert.equal(route42RefreshedLoadingVisible, false);
    assert.equal(route42Refreshed.page.ownAvailable, "true");
    assert.equal(route42Refreshed.page.ownMarker, "route-42-own");
    assert.equal(route42Refreshed.layout.ownAvailable, "true");
    assert.equal(route42Refreshed.layout.ownMarker, route42Refreshed.page.ownMarker);
    assert.equal(route42Refreshed.localStateCount, route42Initial.localStateCount);
    emit("route-42-revalidated", {
      status: route42Response.status(),
      contentType: route42Response.headers()["content-type"],
      url: page.url(),
      retainedIdentity: route42RefreshedIdentity,
      pendingLoadingVisible: route42RefreshedLoadingVisible,
      ...route42Refreshed,
    });
    await route42Nodes.dispose();

    for (const scenario of ["complete", "undefined", "complete-refresh"]) {
      await waitForCommand("route-data-" + scenario);

      const targetData = scenario === "undefined" ? "undefined" : "complete";
      let retainedRouteNodes;

      if (scenario === "complete") {
        documentResponse = await page.goto(
          new URL("pending/route-data?routeData=complete&term=retained", applicationUrl).href,
          { waitUntil: "load" },
        );
        assert.ok(
          documentResponse,
          "The native server did not return the initial route-data document",
        );
        assert.equal(
          await page.evaluate(() => window.name),
          "",
          "Initial adoption invoked a route guard",
        );
      } else {
        retainedRouteNodes = await page.evaluateHandle(() => ({
          page: document.querySelector("#pending-result"),
          layout: document.querySelector("#pending-layout"),
          navigation: document.querySelector("nav"),
        }));
        const dataResponse = page.waitForResponse((response) => {
          const url = new URL(response.url());

          return (
            url.pathname === "/pending/route-data" &&
            url.searchParams.get("routeData") === targetData &&
            response.request().headers()["accept"] ===
              "application/vnd.hesperia.route-data+json;version=1"
          );
        });

        await page.locator("#pending-link").evaluate((link, mode) => {
          link.setAttribute("href", "/pending/route-data?routeData=" + mode + "&term=retained");
        }, targetData);
        await page.locator("#pending-link").click();
        await page.waitForURL((url) => url.searchParams.get("routeData") === targetData);
        await page.locator("#read-route-data").click();
        await page.locator("#read-layout-route-data").click();
        const stale = await retainedRouteNodes.evaluate((nodes) => ({
          samePageNode: nodes.page === document.querySelector("#pending-result"),
          sameLayoutNode: nodes.layout === document.querySelector("#pending-layout"),
          sameNavigationNode: nodes.navigation === document.querySelector("nav"),
          pageMarker: document
            .querySelector("#route-data-observation")
            ?.getAttribute("data-own-marker"),
          layoutMarker: document
            .querySelector("#layout-route-data-observation")
            ?.getAttribute("data-own-marker"),
          sharedAlias: document
            .querySelector("#route-data-observation")
            ?.getAttribute("data-shared-alias"),
        }));
        const staleMarker = scenario === "undefined" ? "route-data-own" : "whole-undefined";

        assert.equal(stale.pageMarker, staleMarker);
        assert.equal(stale.layoutMarker, staleMarker);
        assert.equal(stale.sharedAlias, scenario === "undefined" ? "true" : "false");
        assert.equal(stale.samePageNode, true);
        assert.equal(stale.sameLayoutNode, true);
        assert.equal(stale.sameNavigationNode, true);
        emit("route-data-refresh-stale", stale);
        documentResponse = await dataResponse;
      }

      assert.ok(documentResponse, "The native server did not return route data");
      assert.equal(documentResponse.status(), 200);
      assert.equal(await documentResponse.finished(), null);

      if (scenario !== "complete") {
        assert.equal(
          documentResponse.headers()["content-type"],
          "application/vnd.hesperia.route-data+json;version=1",
        );
        await page.waitForFunction((mode) => {
          document.getElementById("read-route-data")?.click();
          document.getElementById("read-layout-route-data")?.click();
          const marker = mode === "undefined" ? "whole-undefined" : "route-data-own";

          return (
            document.querySelector("#route-data-observation")?.getAttribute("data-own-marker") ===
              marker &&
            document
              .querySelector("#layout-route-data-observation")
              ?.getAttribute("data-own-marker") === marker
          );
        }, targetData);
      }

      await page.locator("#read-route-data").click();
      await page.locator("#read-layout-route-data").click();
      await page.waitForFunction(
        () =>
          document.querySelector("#route-data-observation")?.getAttribute("data-checked") ===
            "true" &&
          document.querySelector("#layout-route-data-observation")?.getAttribute("data-checked") ===
            "true",
      );

      const pageData = await page.locator("#route-data-observation").evaluate((element) => ({
        rootReaderIdentity: element.getAttribute("data-root-reader-identity"),
        ownReaderIdentity: element.getAttribute("data-own-reader-identity"),
        rootMarker: element.getAttribute("data-root-marker"),
        rootUnused: element.getAttribute("data-root-unused"),
        rootUndefinedMember: element.getAttribute("data-root-undefined-member"),
        rootCycle: element.getAttribute("data-root-cycle"),
        ownAvailable: element.getAttribute("data-own-available"),
        ownMarker: element.getAttribute("data-own-marker"),
        ownUnused: element.getAttribute("data-own-unused"),
        ownUndefinedMember: element.getAttribute("data-own-undefined-member"),
        sharedAlias: element.getAttribute("data-shared-alias"),
      }));
      const layoutData = await page
        .locator("#layout-route-data-observation")
        .evaluate((element) => ({
          rootReaderIdentity: element.getAttribute("data-root-reader-identity"),
          ownReaderIdentity: element.getAttribute("data-own-reader-identity"),
          rootMarker: element.getAttribute("data-root-marker"),
          rootUnused: element.getAttribute("data-root-unused"),
          rootUndefinedMember: element.getAttribute("data-root-undefined-member"),
          rootCycle: element.getAttribute("data-root-cycle"),
          ownAvailable: element.getAttribute("data-own-available"),
          ownMarker: element.getAttribute("data-own-marker"),
          ownUnused: element.getAttribute("data-own-unused"),
          ownUndefinedMember: element.getAttribute("data-own-undefined-member"),
          sharedAlias: element.getAttribute("data-shared-alias"),
        }));

      assert.deepEqual(errors, []);
      /** @type {{samePageNode: boolean, sameLayoutNode: boolean, sameNavigationNode: boolean} | undefined} */
      const retainedIdentity = retainedRouteNodes
        ? await retainedRouteNodes.evaluate((nodes) => ({
            samePageNode: nodes.page === document.querySelector("#pending-result"),
            sameLayoutNode: nodes.layout === document.querySelector("#pending-layout"),
            sameNavigationNode: nodes.navigation === document.querySelector("nav"),
          }))
        : undefined;

      if (retainedIdentity) {
        assert.equal(retainedIdentity.samePageNode, true);
        assert.equal(retainedIdentity.sameLayoutNode, true);
        assert.equal(retainedIdentity.sameNavigationNode, true);
      }

      emit("route-data-observed", {
        scenario,
        page: pageData,
        layout: layoutData,
        retainedIdentity,
      });
      await retainedRouteNodes?.dispose();
    }

    await waitForCommand("route-data-cache-start");

    /** @param {string} key */
    const cacheURL = (key) =>
      new URL("cached/route-data?routeData=cache&term=retained&cacheKey=" + key, applicationUrl)
        .href;
    /** @param {string} key */
    const readCacheData = async (key) => {
      await page.waitForFunction((selectedKey) => {
        document.getElementById("read-route-data")?.click();
        document.getElementById("read-layout-route-data")?.click();
        return (
          document.querySelector("#route-data-observation")?.getAttribute("data-own-marker") ===
            "route-data-own-" + selectedKey &&
          document
            .querySelector("#layout-route-data-observation")
            ?.getAttribute("data-own-marker") ===
            "route-data-own-" + selectedKey
        );
      }, key);

      return page.locator("#route-data-observation").evaluate((element) => ({
        ownMarker: element.getAttribute("data-own-marker"),
        sharedAlias: element.getAttribute("data-shared-alias"),
        rootCycle: element.getAttribute("data-root-cycle"),
        rootReaderIdentity: element.getAttribute("data-root-reader-identity"),
        ownReaderIdentity: element.getAttribute("data-own-reader-identity"),
      }));
    };
    const cacheDocument = await page.goto(cacheURL("a"), { waitUntil: "load" });

    assert.ok(cacheDocument, "The native server did not return the cache fixture document");
    assert.equal(cacheDocument.status(), 200);
    assert.equal(await cacheDocument.finished(), null);
    assert.equal(cacheDocument.headers()["cache-control"], "public,max-age=600");
    assert.ok(
      (cacheDocument.headers()["vary"] ?? "")
        .toLowerCase()
        .split(/\s*,\s*/u)
        .includes("accept"),
    );
    assert.ok(
      (cacheDocument.headers()["vary"] ?? "")
        .toLowerCase()
        .split(/\s*,\s*/u)
        .includes("accept-language"),
    );
    const cachedInitialData = await readCacheData("a");
    const retainedCacheNodes = await page.evaluateHandle(() => {
      const nodes = {
        page: document.querySelector("#pending-result"),
        layout: document.querySelector("#pending-layout"),
        navigation: document.querySelector("nav"),
      };

      if (!nodes.page || !nodes.layout || !nodes.navigation)
        throw new Error(
          "The actual cache fixture has no retained Page, layout, or navigation node",
        );

      return nodes;
    });

    emit("route-data-cache-ready", cachedInitialData);

    for (const step of [
      { phase: "warm-b", key: "b" },
      { phase: "warm-c", key: "c" },
      { phase: "reuse-b", key: "b" },
    ]) {
      await waitForCommand("route-data-cache-" + step.phase);

      const target = cacheURL(step.key);
      const dataResponse = page.waitForResponse(
        (response) =>
          response.url() === target &&
          response.request().headers()["accept"] ===
            "application/vnd.hesperia.route-data+json;version=1",
      );

      const fetchStarted = await page.evaluate(() => {
        performance.clearResourceTimings();
        return performance.now();
      });

      await page.locator("#pending-link").evaluate((link, href) => {
        link.setAttribute("href", href);
      }, target);
      await page.locator("#pending-link").click();
      await page.waitForURL((url) => url.href === target);

      const response = await dataResponse;

      assert.equal(response.status(), 200);
      assert.equal(await response.finished(), null);
      assert.equal(
        response.headers()["content-type"],
        "application/vnd.hesperia.route-data+json;version=1",
      );
      assert.equal(response.headers()["cache-control"], "public,max-age=600");
      assert.ok(
        (response.headers()["vary"] ?? "")
          .toLowerCase()
          .split(/\s*,\s*/u)
          .includes("accept"),
      );
      assert.ok(
        (response.headers()["vary"] ?? "")
          .toLowerCase()
          .split(/\s*,\s*/u)
          .includes("accept-language"),
      );

      const observation = await readCacheData(step.key);
      const retainedIdentity = await retainedCacheNodes.evaluate((nodes) => ({
        samePageNode: nodes.page === document.querySelector("#pending-result"),
        sameLayoutNode: nodes.layout === document.querySelector("#pending-layout"),
        sameNavigationNode: nodes.navigation === document.querySelector("nav"),
      }));
      const timing = await page.evaluate((href) => {
        const entries = performance.getEntriesByName(href, "resource");
        const entry = entries.at(-1);

        if (!(entry instanceof PerformanceResourceTiming))
          throw new Error("The actual data Fetch has no native resource timing");

        return {
          name: entry.name,
          startTime: entry.startTime,
          entryCount: entries.length,
          transferSize: entry.transferSize,
          encodedBodySize: entry.encodedBodySize,
          decodedBodySize: entry.decodedBodySize,
          initiatorType: entry.initiatorType,
        };
      }, target);

      assert.equal(timing.name, target);
      assert.equal(timing.entryCount, 1);
      assert.ok(timing.startTime >= fetchStarted);
      assert.ok(timing.decodedBodySize > 0);
      assert.equal(timing.initiatorType, "fetch");
      assert.equal(response.fromServiceWorker(), false);

      if (step.phase === "reuse-b") assert.equal(timing.transferSize, 0);
      else assert.ok(timing.transferSize > 0);

      assert.deepEqual(errors, []);
      emit("route-data-cache-observed", {
        phase: step.phase,
        observation,
        retainedIdentity,
        timing,
        fetchStarted,
        etag: response.headers()["etag"],
      });
    }

    await retainedCacheNodes.dispose();

    await waitForCommand("required-transfer");

    emit("required-transfer-observed", await verifyRequiredTransfer(page, applicationUrl, errors));

    await waitForCommand("start-observed-graphql");

    const observedURL = new URL("shared?phase=observed-graphql", applicationUrl).href;

    observedGraphQLObserver = await observedGraphQLObserverFactory(page, {
      expectedUrl: observedURL,
      cancelSelector: "#observed-cancel-a",
    });
    await observedGraphQLObserver.beforeGoto(observedURL);
    documentResponse = await page.goto(observedURL, { waitUntil: "commit" });

    assert.ok(documentResponse, "The observed GraphQL document response is missing");
    assert.equal(documentResponse.status(), 200);
    await page.locator("#observed-cancel-a").waitFor();
    await page.locator("#observed-remove-b").waitFor();
    await page.locator("#observed-a-loading").waitFor();
    await page.locator("#observed-b-loading").waitFor();
    staleAPublicationWatch = await installStaleAPublicationWatch(page, "server:observed-shared", {
      pageRootSelector: "#observed-graphql",
      resultSelector: "#observed-a-value",
    });
    progressiveCarrierWatch = await installProgressiveCarrierWatch(page);
    await observedGraphQLObserver.armB();
    emit("observed-graphql-shell");

    await page.locator("#observed-b-value").waitFor({ timeout: 20_000 });
    await observedGraphQLObserver.waitForBPrepared();
    await observedGraphQLObserver.waitForBCompletionCaptured();
    observedBHandle = await page.locator("#observed-b-value").elementHandle();

    assert.ok(observedBHandle, "The adopted observed B output has no actual native node");

    const observedInitial = await observedBHandle.textContent();
    const observedInitialStats = await readObservedStats(page);

    assert.equal(observedInitial?.trim(), "server:observed-shared");
    assert.deepEqual(observedInitialStats, { starts: 1, active: 1, stops: 0, coldCache: true });
    assert.equal(await page.locator("#observed-a-loading").count(), 1);
    await observedGraphQLObserver.assertResourcePending();
    emit("observed-graphql-b-adopted", {
      value: observedInitial?.trim(),
      stats: observedInitialStats,
      aLoadingVisible: true,
    });

    await waitForCommand("write-observed-before");
    await page.locator("#observed-write-before").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#observed-b-value")?.textContent?.trim() ===
        "browser:observed-before-cancel",
    );

    const sameObservedB = await observedBHandle.evaluate(
      (node) => node === document.querySelector("#observed-b-value") && node.isConnected,
    );

    assert.equal(sameObservedB, true);
    await observedGraphQLObserver.assertResourcePending();
    emit("observed-graphql-before-cancel", {
      value: (await observedBHandle.textContent())?.trim(),
      sameBNode: sameObservedB,
      stats: await readObservedStats(page),
    });

    await waitForCommand("prepare-observed-a");
    await observedGraphQLObserver.armA();
    emit("observed-graphql-a-armed");

    const [observedATerminal] = await Promise.all([
      withFailureDeadline(
        progressiveCarrierWatch.evaluate((watch) =>
          watch.waitForBoundaryTerminal('id="observed-a-value"'),
        ),
        "The actual observed A terminal did not arrive",
      ),
      observedGraphQLObserver.waitForACancelled(),
    ]);
    const observedFinishError = await documentResponse.finished();

    assert.equal(observedFinishError, null);

    const observedEntryURL = await managedResumeEntryURL(page);

    await withFailureDeadline(
      page.evaluate(async (source) => {
        await import(source);
      }, observedEntryURL),
      "The managed entry did not consume the actual observed A terminal",
    );
    await page.waitForFunction(
      () =>
        document.querySelector("#observed-a-value") === null &&
        document.querySelector("#observed-a-loading") === null,
    );

    const observedAStale = await staleAPublicationWatch.evaluate((watch) => watch.read());
    const observedBSurvived = await observedBHandle.evaluate(
      (node) => node === document.querySelector("#observed-b-value") && node.isConnected,
    );

    assert.equal(observedAStale, false);
    assert.equal(observedBSurvived, true);
    await observedGraphQLObserver.assertResourcePending();
    emit("observed-graphql-a-cancelled", {
      ...observedATerminal,
      resumeEntryJoined: true,
      aVisible: (await page.locator("#observed-a-value").count()) !== 0,
      aLoadingVisible: (await page.locator("#observed-a-loading").count()) !== 0,
      staleAPublished: observedAStale,
      sameBNode: observedBSurvived,
      value: (await observedBHandle.textContent())?.trim(),
      stats: await readObservedStats(page),
    });

    await waitForCommand("write-observed-after");
    await page.locator("#observed-write-after").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#observed-b-value")?.textContent?.trim() ===
        "browser:observed-after-cancel",
    );

    const observedBAfter = await observedBHandle.evaluate(
      (node) => node === document.querySelector("#observed-b-value") && node.isConnected,
    );
    const observedAStaleAfter = await staleAPublicationWatch.evaluate((watch) => watch.read());

    assert.equal(observedBAfter, true);
    assert.equal(observedAStaleAfter, false);
    await observedGraphQLObserver.assertResourcePending();
    emit("observed-graphql-after-cancel", {
      value: (await observedBHandle.textContent())?.trim(),
      sameBNode: observedBAfter,
      staleAPublished: observedAStaleAfter,
      stats: await readObservedStats(page),
    });

    await waitForCommand("remove-observed-b");
    await page.locator("#observed-remove-b").click();
    await page.waitForFunction(() => document.querySelector("#observed-b-value") === null);
    await observedGraphQLObserver.waitForResourceCompletion();
    const observedPrivateProof = await observedGraphQLObserver.finish();

    const observedFinalStats = await readObservedStats(page);
    const observedBDisconnected = await observedBHandle.evaluate((node) => !node.isConnected);
    const observedAStaleFinal = await staleAPublicationWatch.evaluate((watch) => watch.stop());

    assert.deepEqual(observedFinalStats, { starts: 1, active: 0, stops: 1, coldCache: false });
    assert.equal(observedBDisconnected, true);
    assert.equal(observedAStaleFinal, false);
    assert.deepEqual(errors, []);
    emit("observed-graphql-disposed", {
      privateProof: observedPrivateProof,
      stats: observedFinalStats,
      bDisconnected: observedBDisconnected,
      aVisible: (await page.locator("#observed-a-value").count()) !== 0,
      staleAPublished: observedAStaleFinal,
    });

    await staleAPublicationWatch.dispose();
    staleAPublicationWatch = undefined;
    await progressiveCarrierWatch.evaluate((watch) => watch.stop());
    await progressiveCarrierWatch.dispose();
    progressiveCarrierWatch = undefined;

    if (!observedGraphQLObserver)
      throw new Error("The original CDP observer was lost before the guard journey");

    await observedGraphQLObserver.close();
    observedGraphQLObserver = undefined;
    await waitForCommand("generated-guard-navigation");

    const readerURL = new URL(
      "pending/route-data?routeData=complete&term=guard-reader",
      applicationUrl,
    ).href;
    const guardObserver = await observedGraphQLObserverFactory(page, {
      expectedUrl: readerURL,
      cancelSelector: "#pending-link",
      mode: "guard-navigation",
    });

    observedGraphQLObserver = guardObserver;
    await guardObserver.beforeGoto(readerURL);
    await page.evaluate(() => {
      window.name = "guard-initial-deny";
    });

    const readerResponse = await page.goto(readerURL, { waitUntil: "load" });

    assert.ok(readerResponse, "The native server did not return the guard Reader document");
    assert.equal(readerResponse.status(), 200);
    assert.equal(await readerResponse.finished(), null);
    assert.equal(await page.evaluate(() => window.name), "guard-initial-deny");
    await page.locator("#read-route-data").click();
    await page.locator("#read-layout-route-data").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#route-data-observation")?.getAttribute("data-checked") ===
          "true" &&
        document.querySelector("#layout-route-data-observation")?.getAttribute("data-checked") ===
          "true",
    );

    const readRouteData = async () =>
      page.evaluate(() => {
        /** @param {string} selector */
        const read = (selector) => {
          const element = document.querySelector(selector);

          if (!element) throw new Error("The route-data Reader output is missing");

          return Object.fromEntries(
            Array.from(element.attributes)
              .filter((attribute) => attribute.name.startsWith("data-"))
              .map((attribute) => [attribute.name, attribute.value]),
          );
        };

        return {
          page: read("#route-data-observation"),
          layout: read("#layout-route-data-observation"),
        };
      });
    const initialGuardTrace = await page.evaluate(() => window.name);
    const readerUrl = page.url();
    const readerHistoryLength = await page.evaluate(() => history.length);
    const readerMain = await page.locator("#pending-result").elementHandle();
    const readerLayout = await page.locator("#pending-layout").elementHandle();

    assert.ok(readerMain, "The guard Reader page has no actual DOM node");
    assert.ok(readerLayout, "The guard Reader layout has no actual DOM node");

    const readersBeforeDenial = await readRouteData();
    const pendingHref = await page.locator("#pending-link").evaluate((element) =>
      element instanceof HTMLAnchorElement
        ? element.href
        : (() => {
            throw new Error("The pending route control is not an anchor");
          })(),
    );

    await guardObserver.armGuardNavigation();
    await page.evaluate(() => {
      window.name = "guard-parent-deny";
    });
    guardObserver.setGuardPhase("parent-denial", pendingHref);
    emit("guard-parent-denial-ready");
    await waitForCommand("guard-parent-denial-go");
    await page.locator("#pending-link").click();

    const parentOwner = await guardObserver.awaitGuardOperation("parent-denial", "denied");

    await page.waitForFunction(() => window.name.endsWith("|root:/pending/route-42"));

    const parentDeniedTrace = await page.evaluate(() => window.name);
    const parentDeniedPagePreserved = await readerMain.evaluate(
      (node) => node === document.querySelector("#pending-result") && node.isConnected,
    );
    const parentDeniedLayoutPreserved = await readerLayout.evaluate(
      (node) => node === document.querySelector("#pending-layout") && node.isConnected,
    );
    const parentDeniedUrlPreserved = page.url() === readerUrl;
    const parentDeniedHistoryPreserved =
      (await page.evaluate(() => history.length)) === readerHistoryLength;

    assert.equal(initialGuardTrace, "guard-initial-deny");
    assert.equal(parentDeniedTrace, "guard-parent-deny|root:/pending/route-42");
    assert.equal(parentDeniedPagePreserved, true);
    assert.equal(parentDeniedLayoutPreserved, true);
    assert.equal(parentDeniedUrlPreserved, true);
    assert.equal(parentDeniedHistoryPreserved, true);

    await page.evaluate(() => {
      for (const selector of ["#route-data-observation", "#layout-route-data-observation"]) {
        const output = document.querySelector(selector);

        if (!output) throw new Error("A route-data Reader output is missing before its fresh read");

        output.setAttribute("data-checked", "false");
      }
    });
    await page.locator("#read-route-data").click();
    await page.locator("#read-layout-route-data").click();
    await page.waitForFunction(
      () =>
        document.querySelector("#route-data-observation")?.getAttribute("data-checked") ===
          "true" &&
        document.querySelector("#layout-route-data-observation")?.getAttribute("data-checked") ===
          "true",
    );

    const parentDeniedReaderData = await readRouteData();

    const parentDeniedReadersPreserved =
      Object.keys(parentDeniedReaderData.page).length ===
        Object.keys(readersBeforeDenial.page).length &&
      Object.entries(readersBeforeDenial.page).every(
        ([name, value]) => parentDeniedReaderData.page[name] === value,
      ) &&
      Object.keys(parentDeniedReaderData.layout).length ===
        Object.keys(readersBeforeDenial.layout).length &&
      Object.entries(readersBeforeDenial.layout).every(
        ([name, value]) => parentDeniedReaderData.layout[name] === value,
      ) &&
      parentDeniedReaderData.page["data-root-reader-identity"] === "true" &&
      parentDeniedReaderData.page["data-own-reader-identity"] === "true" &&
      parentDeniedReaderData.layout["data-root-reader-identity"] === "true" &&
      parentDeniedReaderData.layout["data-own-reader-identity"] === "true";

    assert.equal(parentDeniedReadersPreserved, true);
    assert.equal(parentDeniedReaderData.page["data-root-undefined-member"], "true");
    assert.equal(parentDeniedReaderData.page["data-root-cycle"], "true");
    assert.equal(parentDeniedReaderData.page["data-shared-alias"], "true");
    const parentDenied = {
      trace: parentDeniedTrace,
      pagePreserved: parentDeniedPagePreserved,
      layoutPreserved: parentDeniedLayoutPreserved,
      readersPreserved: parentDeniedReadersPreserved,
      readerData: parentDeniedReaderData,
      urlPreserved: parentDeniedUrlPreserved,
      historyPreserved: parentDeniedHistoryPreserved,
      owner: parentOwner,
    };

    guardObserver.clearGuardPhase("parent-denial");
    emit("guard-parent-denial-done", { parentDenied, owner: parentOwner });
    await waitForCommand("guard-parent-denial-continue");

    await page.evaluate(() => {
      window.name = "guard-redirect-root";
    });
    guardObserver.setGuardPhase("redirect", pendingHref);
    await page.locator("#pending-link").click();
    const redirectOwner = await guardObserver.awaitGuardOperation("redirect", "committed");

    await page.waitForFunction(
      () =>
        location.pathname === "/shared" &&
        new URLSearchParams(location.search).get("guard-redirect") === "1",
    );
    await page.locator("#positioned-feed-live").waitFor();

    const redirectedTrace = await page.evaluate(() => window.name);
    const redirectedUrl = page.url();

    assert.equal(redirectedTrace, "guard-redirect-root|root:/pending/route-42|root:/shared");
    assert.equal(redirectOwner.result.url, redirectedUrl);
    guardObserver.clearGuardPhase("redirect");

    await page.evaluate(() => {
      window.name = "guard-allow-child";
    });
    guardObserver.setGuardPhase("allowed-page", pendingHref);
    emit("guard-allowed-page-ready");
    await waitForCommand("guard-allowed-page-go");
    await page.locator("#pending-link").click();

    const allowedOwner = await guardObserver.awaitGuardOperation("allowed-page", "committed");

    await page.waitForFunction(
      () =>
        location.pathname === "/pending/route-42" &&
        document.querySelector("#pending-result") !== null,
    );
    await page.waitForFunction(
      () =>
        document.querySelector("#pending-value")?.textContent?.trim() ===
        "route-42|retained|browser:pending:route-42:retained",
    );

    const allowedChildTrace = await page.evaluate(() => window.name);
    const allowedPageValue = (await page.locator("#pending-value").textContent())?.trim();
    const pendingMain = await page.locator("#pending-result").elementHandle();

    assert.ok(pendingMain, "The allowed guarded route has no actual Page node");
    assert.equal(
      allowedChildTrace,
      "guard-allow-child|root:/pending/route-42|child:/pending/route-42",
    );
    assert.equal(allowedPageValue, "route-42|retained|browser:pending:route-42:retained");
    assert.equal(allowedOwner.result.url, pendingHref);
    guardObserver.clearGuardPhase("allowed-page");
    emit("guard-allowed-page-done", { owner: allowedOwner, value: allowedPageValue });
    await waitForCommand("guard-allowed-page-continue");

    await page.evaluate(() => {
      window.name = "guard-allow-shared";
    });
    await page.locator("#shared-link").click();
    await page.waitForFunction(
      () =>
        location.pathname === "/shared" &&
        location.search === "" &&
        document.querySelector("#shared-page") !== null,
    );

    const sharedUrl = page.url();
    const sharedHistoryLength = await page.evaluate(() => history.length);
    const sharedMain = await page.locator("#shared-page").elementHandle();

    assert.ok(sharedMain, "The allowed shared route has no actual Page node");

    await page.evaluate(() => {
      window.name = "guard-deny-child";
    });
    guardObserver.setGuardPhase("cached-back-denial", pendingHref);
    emit("guard-cached-back-ready");
    await waitForCommand("guard-cached-back-go");
    await page.evaluate(() => {
      history.back();
    });

    const cachedOwner = await guardObserver.awaitGuardOperation(
      "cached-back-denial",
      "denied",
      pendingHref,
    );

    await page.waitForFunction(() =>
      window.name.endsWith("|root:/pending/route-42|child:/pending/route-42"),
    );
    await page.waitForFunction((expected) => location.href === expected, sharedUrl);

    const cachedDeniedTrace = await page.evaluate(() => window.name);
    const cachedDeniedUrlPreserved = page.url() === sharedUrl;
    const cachedDeniedHistoryPreserved =
      (await page.evaluate(() => history.length)) === sharedHistoryLength;
    const cachedDeniedSharedPagePreserved = await sharedMain.evaluate(
      (node) => node === document.querySelector("#shared-page") && node.isConnected,
    );
    const cachedDeniedPageNotRestored = await pendingMain.evaluate((node) => !node.isConnected);

    assert.equal(
      cachedDeniedTrace,
      "guard-deny-child|root:/pending/route-42|child:/pending/route-42",
    );
    assert.equal(cachedDeniedUrlPreserved, true);
    assert.equal(cachedDeniedHistoryPreserved, true);
    assert.equal(cachedDeniedSharedPagePreserved, true);
    assert.equal(cachedDeniedPageNotRestored, true);
    guardObserver.clearGuardPhase("cached-back-denial");
    const cachedDenied = {
      trace: cachedDeniedTrace,
      currentUrlPreserved: cachedDeniedUrlPreserved,
      historyPreserved: cachedDeniedHistoryPreserved,
      currentPagePreserved: cachedDeniedSharedPagePreserved,
      cachedPageNotRestored: cachedDeniedPageNotRestored,
      owner: cachedOwner,
    };

    emit("guard-cached-back-done", { cachedDenied });
    await waitForCommand("guard-cached-back-continue");

    await page.evaluate(() => {
      window.name = "guard-hold-child";
    });
    guardObserver.setGuardPhase("supersession", pendingHref);
    await page.locator("#pending-link").click({ noWaitAfter: true });
    await page.waitForFunction(() => window.name.endsWith("|child-pending"));

    const heldSupersededOwner = await guardObserver.captureGuardOperation("supersession");

    await guardObserver.assertGuardOperationPending(heldSupersededOwner);
    await guardObserver.assertGuardChildPending("supersession");

    await page.evaluate(() => {
      window.name += "|guard-supersede";
    });
    guardObserver.clearGuardPhase("supersession");
    await page.locator("#layout-pending-link").click({ noWaitAfter: true });
    await page.waitForFunction(() => location.pathname === "/layout-pending/route-73");
    await page.locator("#layout-pending-value").waitFor();
    await page.waitForFunction(() => window.name.includes("|child-aborted"));
    await guardObserver.assertGuardChildPending("supersession");

    const supersessionOwner = await guardObserver.awaitGuardOperation(
      "supersession",
      "cancelled",
      pendingHref,
    );

    await guardObserver.assertGuardChildPending("supersession");
    const layoutValue = await page.locator("#layout-pending-value").elementHandle();

    assert.ok(layoutValue, "The superseding layout route has no actual content node");

    await page.evaluate(() => {
      window.dispatchEvent(new Event("hesperia-guard-release"));
    });

    const childGuardPromise = await guardObserver.awaitGuardChild("supersession");

    await page.waitForFunction(() => window.name.includes("|child-released"));
    await page.waitForFunction(
      () =>
        location.pathname === "/layout-pending/route-73" &&
        document.querySelector("#pending-result") === null,
    );

    const supersededTrace = await page.evaluate(() => window.name);
    const latePendingInstalled = (await page.locator("#pending-result").count()) !== 0;
    const latestUrl = page.url();
    const latestPagePreserved = await layoutValue.evaluate(
      (node) => node === document.querySelector("#layout-pending-value") && node.isConnected,
    );

    assert.equal(latestUrl.includes("/layout-pending/route-73"), true);
    assert.equal(latestPagePreserved, true);
    assert.equal(latePendingInstalled, false);
    assert.ok(supersededTrace.includes("|child-aborted"));
    assert.ok(supersededTrace.includes("|child-released"));
    assert.deepEqual(errors, []);
    emit("generated-guard-navigation", {
      initialGuardTrace,
      parentDenied,
      redirected: {
        trace: redirectedTrace,
        url: redirectedUrl,
        owner: redirectOwner,
      },
      allowedPage: {
        trace: allowedChildTrace,
        value: allowedPageValue,
        owner: allowedOwner,
      },
      cachedDenied,
      supersession: {
        trace: supersededTrace,
        owner: supersessionOwner,
        childGuardPromise,
        aborted: supersededTrace.includes("|child-aborted"),
        releasedLateGuard: supersededTrace.includes("|child-released"),
        latestUrl,
        latestPagePreserved,
        latePendingInstalled,
      },
    });

    for (const handle of [readerMain, readerLayout, pendingMain, sharedMain, layoutValue])
      await handle.dispose();
  }
} catch (cause) {
  failure = { value: cause };
} finally {
  try {
    commands.close();
  } catch (cause) {
    cleanupFailures.push(cause);
  }

  if (observedGraphQLObserver) {
    try {
      await observedGraphQLObserver.close();
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  if (staleAPublicationWatch) {
    try {
      await staleAPublicationWatch.evaluate((watch) => watch.stop());
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    try {
      await staleAPublicationWatch.dispose();
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  if (progressiveCarrierWatch) {
    try {
      await progressiveCarrierWatch.evaluate((watch) => watch.stop());
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    try {
      await progressiveCarrierWatch.dispose();
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  for (const handle of [
    pendingLoadingHandle,
    pendingLayoutHandle,
    pendingNavigationHandle,
    layoutBoundaryRanges,
    layoutNavigationHandle,
    firstLayoutGenerationHandle,
    observedBHandle,
  ]) {
    if (!handle) continue;

    try {
      await handle.dispose();
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  if (browser) {
    try {
      await browser.close();
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }
}

if (failure && cleanupFailures.length)
  throw new AggregateError(
    [failure.value, ...cleanupFailures],
    "The browser scenario failed and cleanup also failed",
    { cause: failure.value },
  );

if (failure) throw failure.value;

if (cleanupFailures.length)
  throw new AggregateError(cleanupFailures, "The browser scenario cleanup failed");
