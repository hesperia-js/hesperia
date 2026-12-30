import assert from "node:assert/strict";
import type { EncodedRequiredTransfer, RequiredTransferNode } from "aeolia";
import type { Browser, ConsoleMessage, Page, Route } from "playwright";

// Run before the response's async module is released. A fulfilled Page may
// still be in a template. Resume moves those very nodes into the live range.
function readServerQuery({ html, watched }: { html?: string; watched: boolean }) {
  const parsed = html === undefined ? document : new DOMParser().parseFromString(html, "text/html");
  const roots: ParentNode[] = [parsed];
  const frames = parsed.querySelectorAll(
    'script[type="application/json"][data-hesperia-progressive-frame]',
  );
  const transfers = [];
  const response = frames[0]?.getAttribute("data-hesperia-progressive-response");

  if (!response || frames.length < 2) throw new Error("Incomplete streamed Query response");

  for (const [index, script] of Array.from(frames).entries()) {
    const frame = JSON.parse(script.textContent ?? "");
    let commit = script.nextElementSibling;
    let output: ParentNode = parsed;

    if (index === 0) {
      if (frame.kind !== "shell" || frame.version !== 2) throw new Error("Expected a Query shell");
    } else if (index === frames.length - 1) {
      if (
        frame.kind !== "complete" ||
        Object.hasOwn(frame, "graphDelta") ||
        frame.version !== 1 ||
        frame.terminalCount !== index - 1 ||
        frame.fulfilledCount !== frame.terminalCount
      )
        throw new Error("Query stream did not complete");
    } else {
      if (
        frame.kind !== "boundary-terminal" ||
        frame.version !== 1 ||
        frame.outcome !== "fulfilled" ||
        !(commit instanceof HTMLTemplateElement) ||
        commit.getAttribute("data-hesperia-progressive-region") !== frame.boundary.key ||
        commit.getAttribute("data-hesperia-progressive-response") !== response
      )
        throw new Error("The Query boundary did not deliver its server output");

      output = commit.content;
      roots.push(output);
      commit = commit.nextElementSibling;
    }

    if (
      frame.responseIdentity !== response ||
      frame.sequence !== index ||
      script.getAttribute("data-hesperia-progressive-frame") !== String(index) ||
      script.getAttribute("data-hesperia-progressive-response") !== response ||
      !(commit instanceof HTMLTemplateElement) ||
      commit.getAttribute("data-hesperia-progressive-commit") !== String(index) ||
      commit.getAttribute("data-hesperia-progressive-response") !== response
    )
      throw new Error("A Query frame lost its commit marker");

    const transfer = frame.graphDelta?.requiredTransfer;

    if (transfer?.queries.length) transfers.push({ transfer, output });
  }

  const unique = (selector: string) => {
    const elements = roots.flatMap((root) => Array.from(root.querySelectorAll(selector)));

    if (elements.length !== 1) throw new Error("Expected one server element for " + selector);
    return elements[0]!;
  };

  const local = html !== undefined;
  const node = unique(local ? "#local-query" : "#q15-retained");
  const host = watched ? unique("#q15-watch-host") : null;
  const derived = watched ? unique("#q15-derived") : null;

  if (transfers.length !== 1) throw new Error("Expected one frame with a checked Query");
  const { transfer, output } = transfers[0]!;
  const { queries } = transfer;
  const image: EncodedRequiredTransfer = transfer.image;

  if (node.getRootNode() !== output || (derived && derived.getRootNode() !== output))
    throw new Error("Query output and transfer belong to different frames");

  if (local) {
    const notice = unique("#public-query");

    if (notice.getRootNode() !== output || notice.textContent !== "checked:published")
      throw new Error("The transferable sibling did not render in the same Query frame");
  }

  const keys = local ? ["local-only", "transferable"] : ["q15"];

  if (
    image.stores.length !== keys.length ||
    image.callers.length !== keys.length ||
    queries.length !== keys.length * 2
  )
    throw new Error("Unexpected number of raw Query Stores, callers or checked rows");

  const nodes = new Map<string, RequiredTransferNode>();
  const uses = new Set<string>();

  for (const entry of image.nodes) {
    if (typeof entry.slot !== "string" || nodes.has(entry.slot))
      throw new Error("The Query image has an invalid or repeated node slot");

    nodes.set(entry.slot, entry);
  }

  for (const key of keys) {
    const store = image.stores.find((entry) => entry.key === key);
    const caller = image.callers.find((entry) => entry.store === store?.slot);
    const transferable = key !== "local-only";

    if (
      !store ||
      !caller ||
      store.graph !== image.stores[0]?.graph ||
      image.graphs[store.graph] !== (local ? "local-query" : "q15-precommit") ||
      store.kind !== "query" ||
      store.bound !== false ||
      store.hasValue !== transferable ||
      Object.hasOwn(store, "value") !== transferable ||
      (key === "transferable" && store.value !== "published") ||
      typeof store.slot !== "string" ||
      typeof caller.slot !== "string"
    )
      throw new Error("The server transferred the wrong Query base or caller for " + key);

    const rootedFacet = (facet: "value" | "query-status") =>
      image.nodes.some(
        (row) =>
          row.kind === "native" &&
          row.facet === facet &&
          row.store === store.slot &&
          (facet === "value" || row.caller === caller.slot) &&
          image.roots.includes(row.slot),
      );

    if (!rootedFacet("value") || !rootedFacet("query-status"))
      throw new Error("Missing raw Query value or caller status root for " + key);

    const rows = queries.filter(
      (row: { storeSlot?: string; callerSlot?: string }) =>
        row.storeSlot === store.slot || row.callerSlot === caller.slot,
    );
    const [first] = rows;

    if (
      rows.length !== 2 ||
      rows.filter((row: { callerSlot?: string }) => row.callerSlot === caller.slot).length !== 1 ||
      typeof first.ownerId !== "string" ||
      typeof first.useId !== "string" ||
      uses.has(first.useId) ||
      first.ownerId !== queries[0].ownerId ||
      first.componentId !== queries[0].componentId ||
      (watched && (first.primaryWatch !== true || first.callerSlot !== caller.slot))
    )
      throw new Error("The Query did not retain its own checked use for " + key);

    uses.add(first.useId);

    for (const row of rows) {
      if (
        row.graph !== store.graph ||
        row.role !== "raw" ||
        row.phase !== "acquired" ||
        row.hasFailure !== false ||
        row.ownerId !== first.ownerId ||
        row.useId !== first.useId ||
        row.componentId !== first.componentId ||
        Object.hasOwn(row, "callerSlot") === Object.hasOwn(row, "storeSlot") ||
        (row.callerSlot !== undefined
          ? row.callerSlot !== caller.slot
          : row.storeSlot !== store.slot) ||
        Object.hasOwn(row, "primaryWatch") !== (watched && row === first) ||
        Object.hasOwn(row, "resultSlot") !== (transferable && row === first) ||
        (row !== first && Object.hasOwn(row, "phaseSlot")) ||
        ["callArguments", "argumentArity", "inputSupplied", "optionsSupplied"].some((field) =>
          Object.hasOwn(row, field),
        )
      )
        throw new Error("A route Query lost its checked source or sent ordinary replay arguments");
    }

    if (!transferable) continue;

    const result = nodes.get(first.resultSlot);

    if (
      result?.kind !== "computed" ||
      result.hasValue !== true ||
      !Object.hasOwn(result, "value") ||
      result.hasError !== false ||
      !image.roots.includes(result.slot) ||
      result.sources.length !== 2 ||
      !["available", "value"].every((facet) =>
        result.sources.some((slot) => {
          const source = nodes.get(slot);

          return source?.kind === "native" && source.store === store.slot && source.facet === facet;
        }),
      )
    )
      throw new Error("The transferred Query result lost its raw dependencies or root");
  }

  let repeatSamples = 0;
  let previousRepeatSample: string | undefined;
  const watchRepeat = (): boolean => {
    const retained = document.querySelector("#q15-retained");
    const live = document.querySelector("#q15-derived");
    const retainedText = retained?.textContent;
    const derivedText = live?.textContent;

    if (retainedText === "rechecked:server-A" && derivedText === "rechecked:server-A") return true;

    if (repeatSamples < 8) {
      try {
        const sample = JSON.stringify({
          retained: retainedText?.slice(0, 120) ?? null,
          derived: derivedText?.slice(0, 120) ?? null,
          sameRetained: retained === node,
          sameDerived: live !== null && live === derived,
          retainedConnected: node.isConnected,
          derivedConnected: derived?.isConnected ?? false,
        });

        if (sample !== previousRepeatSample) {
          previousRepeatSample = sample;
          repeatSamples++;
          console.debug("Q15_WATCH_REPEAT_DOM " + sample);
        }
      } catch {
        // A diagnostic must never change the wait predicate.
      }
    }

    return false;
  };

  return {
    node,
    host,
    derived,
    watchRepeat,
    counters: local ? null : unique("#q15-origin").textContent,
  };
}

export async function verifyInstalledQueryResult(
  browser: Browser,
  origin: string,
  watchCase = false,
): Promise<void> {
  const appOrigin = new URL(origin).origin;
  const watched = { query: "", value: "browser-watch", projected: "projected:browser-watch" };
  const cases = watchCase
    ? [
        { ...watched, mode: "watch" },
        { ...watched, mode: "validation" },
      ]
    : [
        { mode: "cold", query: "", value: "server-A", projected: "projected:server-A" },
        {
          mode: "winner",
          query: "?seed=winner",
          value: "browser-B",
          projected: "projected:browser-B",
        },
        { mode: "equal", query: "?seed=equal", value: "server-A", projected: "projected:server-A" },
        {
          mode: "undefined",
          query: "?seed=undefined",
          value: null,
          projected: "projected:undefined",
        },
      ];

  for (const item of cases) {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const errors: Error[] = [];
    let entryState = "held";
    let rootEvents: string[] = [];
    const failures: unknown[] = [];
    const { promise: released, resolve: release } = Promise.withResolvers<void>();
    const held = new Set<string>();
    let selectedEntry: string | undefined;
    const validating = item.mode === "validation";
    let workReleased = false;
    let page: Page | undefined;
    const { promise: entryRequested, resolve: signalEntryRequested } =
      Promise.withResolvers<void>();
    const gate = async (route: Route): Promise<void> => {
      const request = route.request();

      if (request.resourceType() !== "script" || new URL(request.url()).origin !== appOrigin) {
        await route.continue();
        return;
      }

      held.add(request.url());
      if (request.url() === selectedEntry) signalEntryRequested();

      await released;
      await route.continue();
    };

    try {
      page = await context.newPage();

      page.on("pageerror", (error) => errors.push(error));

      if (item.mode === "cold") {
        const local = await context.request.get(new URL("/local-only", origin).href, {
          headers: { accept: "text/html" },
          timeout: 15_000,
          maxRedirects: 0,
        });

        try {
          assert.equal(local.status(), 200);
          const html = await local.text();

          assert.ok(!html.includes("server-only-raw") && !html.includes("server-only-result"));
          const result = await page.evaluateHandle(readServerQuery, { html, watched: false });

          assert.equal(await result.evaluate(({ node }) => node.textContent), "checked:hello");
        } finally {
          await local.dispose();
        }
      }

      await page.route("**/*", gate);
      const response = await page.goto(new URL("/" + item.query, origin).href, {
        waitUntil: "commit",
        timeout: 15_000,
      });

      assert.ok(response, `${item.mode}: missing document response`);
      assert.equal(response.status(), 200);
      await page.waitForFunction(() => document.readyState !== "loading", null, {
        timeout: 15_000,
      });
      const server = await page.evaluateHandle(readServerQuery, { watched: watchCase });
      const node = await server.getProperty("node");
      const host = await server.getProperty("host");
      const derived = await server.getProperty("derived");

      if (watchCase) {
        assert.equal(
          await derived.evaluate((element) => element?.textContent),
          "projected:server-A",
        );
      }

      assert.equal(await node.evaluate((element) => element.textContent), "projected:server-A");
      const initialReceipt = await server.evaluate(({ counters }) => counters);

      assert.ok(initialReceipt, item.mode + ": server counters are missing");

      const originCounters = JSON.parse(initialReceipt);

      assert.ok(originCounters.providerCalls >= 1, `${item.mode}: server provider did not run`);
      assert.ok(originCounters.schemaCalls >= 1, `${item.mode}: server schema did not run`);
      const entry = await page.evaluate(() => {
        const entries = document.querySelectorAll(
          'script[type="module"][data-hesperia-resume-entry][src]',
        );

        if (entries.length !== 1) throw new Error("Expected one actual managed resume entry");
        const entry = entries[0];

        if (!(entry instanceof HTMLScriptElement)) throw new Error("Expected a real resume script");

        return entry.src;
      });
      // Wait for the actual document-selected module before releasing the startup requests.

      assert.equal(new URL(entry).origin, appOrigin);
      selectedEntry = entry;
      if (held.has(entry)) signalEntryRequested();

      let timeout: ReturnType<typeof setTimeout> | undefined;

      try {
        await Promise.race([
          entryRequested,
          new Promise((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error(item.mode + ": actual resume entry was not requested")),
              12_000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }

      const cold =
        item.mode === "cold"
          ? await server.evaluateHandle(({ node }) => {
              const root = node.getRootNode();
              const html = document.documentElement;
              const parent = node.parentNode;
              const key = node.getAttribute("data-hesperia-key");
              const inspect = parent?.querySelector("#q15-inspect");
              const initial = {
                inDocument: root === document,
                inShell: html.contains(node),
                connected: node.isConnected,
                keyed: Boolean(key),
              };

              return () => {
                const current = document.getElementById("q15-retained");

                return {
                  initial,
                  connected: node.isConnected,
                  originalRoot: node.getRootNode() === root,
                  sameShell: document.documentElement === html,
                  shellConnected: html.isConnected,
                  detachedWithShell: node.getRootNode() === html,
                  originalParent: node.parentNode === parent,
                  liveDocument: node.ownerDocument === document,
                  matches: document.querySelectorAll("#q15-retained").length,
                  sameNode: current === node,
                  sameKey: Boolean(key && current?.getAttribute("data-hesperia-key") === key),
                  sameInspect: Boolean(
                    inspect && document.getElementById("q15-inspect") === inspect,
                  ),
                };
              };
            })
          : undefined;

      release();
      // Importing the document's existing module URL joins its evaluation and public resume claim.
      entryState = "joining";
      rootEvents = await page.evaluate(async (source) => {
        await import(source);

        try {
          return performance
            .getEntriesByType("mark")
            .map((entry) => entry.name)
            .filter((name) =>
              /^q15-root-(?:[12]-(?:attached|reused|aborted|detached)|unavailable)$/u.test(name),
            )
            .slice(0, 8);
        } catch {
          return ["q15-root-unavailable"];
        }
      }, entry);
      entryState = "resolved";

      if (item.mode === "cold" || watchCase)
        assert.deepEqual(rootEvents, ["q15-root-1-attached"], item.mode + ": lost first root");

      if (watchCase) {
        // Observe both original nodes before a fresh ready read or different raw write.
        const handlerPrefix = "Q15_WATCH_REPEAT_HANDLER ";
        const domPrefix = "Q15_WATCH_REPEAT_DOM ";
        let handler: string | undefined;
        const dom: string[] = [];
        const consoleErrors: string[] = [];
        const observeRepeat = (message: ConsoleMessage): void => {
          const text = message.text();

          if (text.startsWith(handlerPrefix) && handler === undefined)
            handler = text.slice(handlerPrefix.length, 900);
          else if (text.startsWith(domPrefix) && dom.length < 8)
            dom.push(text.slice(domPrefix.length, 550));
          else if (message.type() === "error" && consoleErrors.length < 4)
            consoleErrors.push(text.slice(0, 250));
        };
        let stage = "click";

        page.on("console", observeRepeat);

        try {
          assert.equal(
            await node.evaluate((element) => element === document.getElementById("q15-retained")),
            true,
            item.mode + ": retained server node replaced before the first Watch repeat",
          );
          assert.equal(
            await derived.evaluate(
              (element) => element !== null && element === document.getElementById("q15-derived"),
            ),
            true,
            item.mode + ": derived server node replaced before the first Watch repeat",
          );
          await page.locator("#q15-watch-repeat").click({ timeout: 15_000 });
          stage = "predicate";
          await page.waitForFunction(({ watchRepeat }) => watchRepeat(), server, {
            timeout: 12_000,
          });
        } catch (cause) {
          try {
            console.error(
              "WS09_WATCH_REPEAT",
              JSON.stringify({
                mode: item.mode,
                stage,
                handler: handler ?? null,
                dom,
                consoleErrors,
                pageErrors: errors.slice(0, 4).map((error) => error.message.slice(0, 250)),
              }),
            );
          } catch {
            // Preserve the original click or wait error.
          }

          throw cause;
        } finally {
          page.off("console", observeRepeat);
        }

        assert.equal(
          await node.evaluate((element) => element === document.getElementById("q15-retained")),
          true,
        );
        assert.equal(
          await derived.evaluate(
            (element) => element !== null && element === document.getElementById("q15-derived"),
          ),
          true,
        );
        await page.locator("#q15-watch-update").click({ timeout: 15_000 });
        await page.waitForFunction(
          () =>
            document.querySelector("#q15-watch-counters")?.textContent?.startsWith("{") === true,
          null,
          { timeout: 12_000 },
        );
      }

      await page.waitForFunction(
        (expected) => document.querySelector("#q15-retained")?.textContent === expected,
        item.projected,
        { timeout: 15_000 },
      );

      if (watchCase) {
        await page.waitForFunction(
          (expected) => document.querySelector("#q15-derived")?.textContent === expected,
          item.projected,
          { timeout: 15_000 },
        );
        assert.equal(
          await derived.evaluate(
            (element) => element !== null && element === document.getElementById("q15-derived"),
          ),
          true,
        );
      }

      const initial = await page.evaluate(() => ({
        value: document.querySelector("#q15-observation")?.textContent,
        replays: performance.getEntriesByName("q15-initializer-replay", "mark").length,
      }));

      assert.equal(initial.value, "server initialized", item.mode + ": lost server State");
      assert.equal(initial.replays, 0, item.mode + ": initializer replayed before inspection");
      const beforeClick = cold ? await cold.evaluate((sample) => sample()) : undefined;

      await page.locator("#q15-inspect").click({ timeout: 15_000 });
      await page.waitForFunction(
        () => document.querySelector("#q15-observation")?.textContent?.startsWith("{") === true,
        null,
        { timeout: 12_000 },
      );
      const replays = await page.evaluate(
        () => performance.getEntriesByName("q15-initializer-replay", "mark").length,
      );

      assert.equal(replays, 0, item.mode + ": State initializer replayed during inspection");
      const browserReceipt = await page.locator("#q15-observation").textContent();

      assert.ok(browserReceipt, item.mode + ": browser receipt is missing");

      const observed = JSON.parse(browserReceipt);
      const watchReceipt = watchCase
        ? JSON.parse((await page.locator("#q15-watch-counters").textContent()) ?? "null")
        : undefined;

      try {
        assert.equal(
          await node.evaluate((element) => element === document.getElementById("q15-retained")),
          true,
          `${item.mode}: server node replaced`,
        );
      } catch (failure) {
        if (cold) {
          try {
            console.error(
              "WS02_COLD_IDENTITY",
              JSON.stringify({
                beforeClick,
                afterClick: await cold.evaluate((sample) => sample()),
                providerIdle: observed?.before?.providerCalls === 0,
                schemaIdle: observed?.before?.schemaCalls === 0,
                sourceGraph: observed?.sourceGraph === true,
                priorDom: observed?.before?.dom === item.projected,
                priorReady: observed?.before?.ready === item.projected,
                committed: observed?.after?.sourceValue === "q15-cross-handle-marker",
                pageErrors: errors.length,
              }),
            );
          } catch {
            // A lost browser context must not replace the original identity failure.
          }
        }

        throw failure;
      }

      assert.equal(observed.mode, watchCase ? "cold" : item.mode);
      assert.equal(observed.sourceGraph, true);
      assert.equal(observed.before.sourceAvailable, true);
      assert.equal(observed.before.sourceValue, item.value);
      assert.equal(observed.before.sourceUndefined, item.mode === "undefined");
      assert.equal(observed.before.projected, item.projected);
      assert.equal(observed.before.ready, item.projected);
      assert.equal(observed.before.dom, item.projected);
      assert.equal(
        observed.before.providerCalls,
        0,
        `${item.mode}: browser fetched before checked read`,
      );

      if (watchCase) {
        assert.ok(watchReceipt, "The actual Watch publication has no browser receipt");
        assert.equal(watchReceipt.starts, 1, "The resumed Query must start one actual Watch");
        assert.equal(watchReceipt.stops, 0, "The active Watch ended before publication");
        assert.equal(watchReceipt.providerCalls, 0, "The Watch caused a browser fetch");
        assert.equal(watchReceipt.ready, "rechecked:server-A");
        assert.equal(watchReceipt.schemaCalls, 1, "Repeated raw value needs one Watch validation");
        assert.equal(
          observed.before.schemaCalls,
          watchReceipt.schemaCalls + 1,
          "The Watch envelope must be validated exactly once",
        );
        assert.equal(observed.before.precommitAvailable, null);
      } else if (item.mode === "cold") {
        assert.equal(observed.before.schemaCalls, 0, "cold adoption reran the schema");
        assert.equal(observed.before.precommitAvailable, null);
      } else {
        assert.equal(observed.sameModule, true);
        assert.equal(observed.sameGraph, true);
        assert.equal(observed.sourceKey, observed.precommitKey);
        assert.equal(observed.callsBeforeAcquisition, 0);
        assert.equal(observed.callsAfterWrite, 0);
        assert.equal(observed.schemaBeforeAcquisition, 0);
        assert.equal(observed.schemaAfterWrite, 0);
        assert.equal(
          observed.before.schemaCalls,
          1,
          item.mode + ": browser base must be validated once",
        );
        assert.equal(observed.before.precommitAvailable, true);
        assert.equal(observed.before.precommitValue, item.value);
        assert.equal(observed.before.seedUndefined, item.mode === "undefined");
      }

      assert.equal(observed.after.sourceAvailable, true);
      assert.equal(observed.after.sourceValue, "q15-cross-handle-marker");

      if (item.mode !== "cold" && !watchCase) {
        assert.equal(observed.after.precommitAvailable, true);
        assert.equal(observed.after.precommitValue, "q15-cross-handle-marker");
      }

      await page.waitForFunction(
        () =>
          document.querySelector("#q15-retained")?.textContent ===
          "projected:q15-cross-handle-marker",
        null,
        { timeout: 15_000 },
      );
      assert.equal(
        await node.evaluate((element) => element === document.getElementById("q15-retained")),
        true,
      );

      if (watchCase) {
        await page
          .locator(validating ? "#q20-validate" : "#q20-revalidate")
          .click({ timeout: 15_000 });
        await page.waitForFunction(
          () => document.querySelector("#q20-refresh")?.textContent?.startsWith("{") === true,
          null,
          { timeout: 12_000 },
        );
        assert.deepEqual(
          JSON.parse((await page.locator("#q20-refresh").textContent()) ?? "null"),
          validating
            ? { raw: "validation-held", settled: false, validations: 1, calls: 0 }
            : { started: true, status: "revalidating", calls: 1 },
        );
        assert.equal(
          await node.evaluate((element) => element === document.getElementById("q15-retained")),
          true,
        );
        await page.locator("#q15-remove-query").click({ timeout: 15_000 });
        await page.waitForFunction(
          () => {
            const receipt = document.querySelector("#q15-watch-stop")?.textContent;

            return receipt ? JSON.parse(receipt).phase === "pending" : false;
          },
          null,
          { timeout: 12_000 },
        );
        assert.equal(await page.locator("#q15-retained").count(), 0);
        assert.equal(await page.locator("#q15-origin").count(), 0);
        assert.equal(await node.evaluate((element) => element.isConnected), false);
        assert.equal(
          await host.evaluate(
            (element) => element !== null && element === document.getElementById("q15-watch-host"),
          ),
          true,
          "The parent Page changed while removing its Query",
        );
        assert.equal(await page.locator("#q15-remove-query").count(), 1);
        assert.deepEqual(
          JSON.parse((await page.locator("#q15-watch-stop").textContent()) ?? "null"),
          {
            phase: "pending",
            starts: 1,
            stops: 1,
          },
        );

        await page.waitForFunction(
          () => document.querySelector("#q20-closed")?.textContent?.startsWith("{") === true,
          null,
          { timeout: 12_000 },
        );
        assert.deepEqual(
          JSON.parse((await page.locator("#q20-closed").textContent()) ?? "null"),
          validating
            ? {
                before: false,
                outcome: "AbortError",
                raw: "validation-held",
                released: false,
                calls: 0,
              }
            : {
                before: 0,
                results: ["AbortError", "AbortError"],
                siblingSettled: false,
                providerAborted: false,
                status: "revalidating",
                value: "q15-cross-handle-marker",
                calls: 1,
              },
        );
        await page.locator("#q20-release").click({ timeout: 15_000 });
        await page.waitForFunction(
          () => document.querySelector("#q20-survivor")?.textContent?.startsWith("{") === true,
          null,
          { timeout: 12_000 },
        );
        assert.deepEqual(
          JSON.parse((await page.locator("#q20-survivor").textContent()) ?? "null"),
          validating
            ? { value: "projected:validation-held", validations: 1, calls: 0 }
            : { ready: "survivor", current: "survivor", calls: 1 },
        );
        workReleased = true;
        assert.equal(await page.locator("#q15-retained").count(), 0);
        assert.equal(
          JSON.parse((await page.locator("#q15-watch-stop").textContent()) ?? "null").phase,
          "pending",
        );
        await page.locator("#q15-release-watch-stop").click({ timeout: 15_000 });
        await page.waitForFunction(
          () => {
            const receipt = document.querySelector("#q15-watch-stop")?.textContent;

            return receipt ? JSON.parse(receipt).phase === "settled" : false;
          },
          null,
          { timeout: 12_000 },
        );
        assert.deepEqual(
          JSON.parse((await page.locator("#q15-watch-stop").textContent()) ?? "null"),
          {
            phase: "settled",
            starts: 1,
            stops: 1,
          },
        );
        assert.equal(
          await host.evaluate(
            (element) => element !== null && element === document.getElementById("q15-watch-host"),
          ),
          true,
          "The parent Page changed while settling Watch cleanup",
        );

        if (validating) {
          assert.equal(await node.evaluate((element) => element.isConnected), false);
          assert.equal(await page.locator("#q15-derived").count(), 0);
          assert.equal(
            await page.getByText("projected:validation-held", { exact: true }).count(),
            0,
          );
        }

        assert.equal(await page.locator("#q15-retained").count(), 0);
      }

      assert.deepEqual(errors, []);
    } catch (cause) {
      failures.push(cause);

      try {
        console.error(
          "WS03_QUERY_ROOTS",
          JSON.stringify({ mode: item.mode, entryState, rootEvents }),
        );
      } catch {
        // Keep the original test failure and browser cleanup.
      }
    }

    if (watchCase && page && !page.isClosed()) {
      const releases = workReleased
        ? ["#q15-release-watch-stop"]
        : ["#q20-release", "#q15-release-watch-stop"];

      for (const selector of releases) {
        try {
          await page.locator(selector).click({ timeout: 2_000 });
        } catch (cleanup) {
          failures.push(cleanup);
        }
      }
    }

    release();

    try {
      await context.close();
    } catch (cleanup) {
      failures.push(cleanup);
    }

    if (failures.length > 1)
      throw new AggregateError(
        failures,
        item.mode + ": Query verification and browser context cleanup failed",
        {
          cause: failures[0],
        },
      );

    if (failures.length === 1) throw failures[0];
  }

  if (watchCase) await verifySavedQueryControls(browser, origin);
  else await verifyPageQueryRestore(browser, origin);
}

// Use a fresh document because resetting the graph would invalidate the earlier
// resumed Query and its independently checked cleanup.
async function verifySavedQueryControls(browser: Browser, origin: string): Promise<void> {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const errors: Error[] = [];
  const pairStages: string[] = [];
  const consoleErrors: string[] = [];
  const firstPageError = Promise.withResolvers<Error>();
  let page: Page | undefined;
  let pairStarted = false;
  let pairReleased = false;
  let watchStopArmed = false;
  let watchStopReleased = false;
  let savedControlsComplete = false;
  let savedCleanupRequested = false;
  let savedCleanupDeadline: number | undefined;
  const failures: unknown[] = [];

  const finishSavedControls = async () => {
    if (savedControlsComplete) return;
    if (!page || page.isClosed()) throw new Error("Saved Query page closed before control cleanup");
    savedCleanupDeadline ??= Date.now() + 2_000;
    const remaining = () => {
      const time = savedCleanupDeadline! - Date.now();

      if (time <= 0) throw new Error("Saved Query control cleanup exceeded its deadline");
      return time;
    };
    const result = page.locator("#q20-cleanup-saved-result");
    const initial = await result.textContent({ timeout: remaining() });

    if (!savedCleanupRequested) {
      assert.equal(initial, "idle", "Cleanup receipt is not fresh");
      savedCleanupRequested = true;
      await page.locator("#q20-cleanup-saved").click({ timeout: remaining() });
    } else if (initial === "idle") {
      throw new Error("Saved Query control cleanup was not dispatched");
    }

    await page.waitForFunction(
      () =>
        document.querySelector("#q20-cleanup-saved-result")?.textContent?.startsWith("{") === true,
      null,
      { timeout: remaining() },
    );
    const cleanup = JSON.parse((await result.textContent({ timeout: remaining() })) ?? "null");

    if (cleanup?.phase !== "done")
      throw new Error(
        "Saved Query control cleanup failed: " + String(cleanup?.message ?? cleanup?.phase),
      );

    savedControlsComplete = true;
  };

  try {
    page = await context.newPage();
    page.on("pageerror", (error) => {
      errors.push(error);
      firstPageError.resolve(error);
    });
    page.on("console", (message) => {
      const text = message.text();

      if (text.startsWith("Q20_PAIR_STAGE ") && pairStages.length < 12)
        pairStages.push(text.slice(0, 300));

      if (message.type() === "error" && consoleErrors.length < 6)
        consoleErrors.push(text.slice(0, 300));
    });
    const response = await page.goto(new URL("/", origin).href, {
      waitUntil: "domcontentloaded",
      timeout: 15_000,
    });

    assert.ok(response, "Missing saved Query document");
    assert.equal(response.status(), 200);
    assert.equal(
      await page.locator("#q20-saved-initial").textContent(),
      "projected:server-A",
      "The saved Derived must have an initial server value",
    );
    await page.evaluate(async () => {
      const entries = document.querySelectorAll(
        'script[type="module"][data-hesperia-resume-entry][src]',
      );

      if (entries.length !== 1 || !(entries[0] instanceof HTMLScriptElement))
        throw new Error("Expected one actual managed resume entry");

      await import(entries[0].src);
    });

    await page.locator("#q20-equal-refresh").click({ timeout: 15_000 });
    await Promise.race([
      page.waitForFunction(
        () => document.querySelector("#q20-equal")?.textContent?.startsWith("{") === true,
        null,
        { timeout: 12_000 },
      ),
      firstPageError.promise.then((error) => {
        throw error;
      }),
    ]);
    const equal = JSON.parse((await page.locator("#q20-equal").textContent()) ?? "null");

    assert.ok(equal, "Missing equal-refresh receipt");
    assert.equal(equal.derived, "equal-refreshed:server-A");
    assert.equal(equal.derivedValidations, 1, "The saved read must run the current validation");
    assert.equal(equal.direct, "equal-refreshed:server-A");
    assert.equal(equal.derived, equal.direct, "Saved Derived disagrees with the direct read");
    assert.equal(equal.validations, 1, "The current validation must run exactly once");
    assert.equal(equal.sameRaw, true, "The raw result must remain equal by identity");
    assert.equal(equal.starts, 0, "The saved Derived must not start an additional Watch");
    assert.equal(equal.stops, 0, "The saved Derived must not stop the active Watch");

    await page.locator("#q20-rejected-equal").click({ timeout: 15_000 });
    await Promise.race([
      page.waitForFunction(
        () =>
          document.querySelector("#q20-rejected-equal-result")?.textContent?.startsWith("{") ===
          true,
        null,
        { timeout: 12_000 },
      ),
      firstPageError.promise.then((error) => {
        throw error;
      }),
    ]);
    const rejectedEqual = JSON.parse(
      (await page.locator("#q20-rejected-equal-result").textContent()) ?? "null",
    );

    assert.ok(rejectedEqual, "Missing rejected equal-refresh receipt");
    assert.equal(typeof rejectedEqual.warm, "string", "The saved Derived must be warm");
    assert.equal(
      rejectedEqual.rejected.derivedUndefined,
      true,
      "The saved Derived retained a stale value",
    );
    assert.equal(
      rejectedEqual.rejected.directUndefined,
      true,
      "The direct checked view retained a stale value",
    );
    assert.equal(rejectedEqual.rejected.status, "failed");
    assert.equal(rejectedEqual.rejected.errorName, "OperationValidationError");
    assert.equal(rejectedEqual.rejected.issuesIdentical, true);
    assert.equal(rejectedEqual.rejected.derivedValidations, 1);
    assert.equal(rejectedEqual.rejected.validations, 1);
    assert.equal(rejectedEqual.rejected.sameRaw, true);
    assert.equal(
      rejectedEqual.rejected.available,
      true,
      "Checked failure must not mean raw absence",
    );
    assert.equal(rejectedEqual.recoveredDerived, "equal-refreshed:server-A");
    assert.equal(rejectedEqual.recoveredDirect, rejectedEqual.recoveredDerived);
    assert.equal(rejectedEqual.recoveredStatus, "ready");
    assert.equal(rejectedEqual.recoveredErrorUndefined, true);
    assert.equal(rejectedEqual.recoveredSameRaw, true);
    assert.equal(rejectedEqual.starts, 0);
    assert.equal(rejectedEqual.stops, 0);

    pairStarted = true;
    await page.locator("#q20-paired-start").click({ timeout: 15_000 });
    await Promise.race([
      page.waitForFunction(
        () => {
          const text = document.querySelector("#q20-paired")?.textContent;

          return text?.startsWith("{") === true && JSON.parse(text).phase === "first";
        },
        null,
        { timeout: 12_000 },
      ),
      firstPageError.promise.then((error) => {
        throw error;
      }),
    ]);
    const first = JSON.parse((await page.locator("#q20-paired").textContent()) ?? "null");

    assert.equal(first.calls, 1, "The first saved Watch must start its own request");
    assert.equal(first.watchActiveBeforeReset, true, "The paired Watch must start before reset");
    assert.equal(first.watchActiveAfterRecovery, true, "The paired Watch must recover after reset");
    assert.equal(first.originalUnchanged, true, "The original Watch must remain independent");
    assert.equal(first.distinctCallers, true, "The paired callers must be distinct");
    assert.equal(first.sharedSource, true, "The paired callers must share the same Query source");
    assert.ok(Number.isInteger(first.callsBeforeReset) && first.callsBeforeReset >= 0);
    assert.ok(Number.isInteger(first.callsDuringReset) && first.callsDuringReset >= 0);

    await page.locator("#q20-paired-sibling").click({ timeout: 15_000 });
    await Promise.race([
      page.waitForFunction(
        () => {
          const text = document.querySelector("#q20-paired")?.textContent;

          return text?.startsWith("{") === true && JSON.parse(text).phase === "second";
        },
        null,
        { timeout: 12_000 },
      ),
      firstPageError.promise.then((error) => {
        throw error;
      }),
    ]);
    const second = JSON.parse((await page.locator("#q20-paired").textContent()) ?? "null");

    assert.equal(second.calls, 2, "The sibling must start a separate request");
    assert.equal(second.firstPendingAtSecondStart, true, "The first request must still be pending");
    assert.equal(second.secondPendingAtStart, true, "The sibling must await its own response");
    assert.equal(second.originalUnchanged, true, "The original Watch must remain independent");
    assert.equal(second.callsBeforeReset, first.callsBeforeReset);
    assert.equal(second.callsDuringReset, first.callsDuringReset);
    assert.equal(second.second, "fulfilled", "The sibling request must complete");
    assert.equal(second.firstSettled, false, "The first request must still await its own response");

    await page.locator("#q20-paired-release").click({ timeout: 15_000 });
    await Promise.race([
      page.waitForFunction(
        () => {
          const text = document.querySelector("#q20-paired")?.textContent;

          return text?.startsWith("{") === true && JSON.parse(text).phase === "released";
        },
        null,
        { timeout: 12_000 },
      ),
      firstPageError.promise.then((error) => {
        throw error;
      }),
    ]);
    const released = JSON.parse((await page.locator("#q20-paired").textContent()) ?? "null");

    assert.equal(released.callsBeforeReset, first.callsBeforeReset);
    assert.equal(released.callsDuringReset, first.callsDuringReset);
    assert.equal(released.originalUnchanged, true, "The original Watch must remain independent");
    assert.equal(
      released.firstSettledBeforeRelease,
      false,
      "The first request must await its own response",
    );
    assert.equal(
      released.first,
      "fulfilled",
      "The first request must complete on its own response",
    );
    assert.equal(released.calls, 2, "Completing the first request must not start another");
    pairReleased = true;

    const waitPairPhase = async (phase: string) => {
      if (!page) throw new Error("Missing saved Query page");
      await Promise.race([
        page.waitForFunction(
          (expected) => {
            const text = document.querySelector("#q20-paired")?.textContent;

            return text?.startsWith("{") === true && JSON.parse(text).phase === expected;
          },
          phase,
          { timeout: 12_000 },
        ),
        firstPageError.promise.then((error) => {
          throw error;
        }),
      ]);
    };

    pairReleased = false;
    await page.locator("#q20-paired-start").click({ timeout: 15_000 });
    await waitPairPhase("first");
    const adverseFirst = JSON.parse((await page.locator("#q20-paired").textContent()) ?? "null");

    assert.equal(adverseFirst.calls, 1);
    assert.equal(adverseFirst.watchActiveAfterRecovery, true);
    assert.equal(adverseFirst.sharedSource, true);
    assert.equal(adverseFirst.originalUnchanged, true);
    await page.locator("#q20-paired-sibling").click({ timeout: 15_000 });
    await waitPairPhase("second");
    const adverseSecond = JSON.parse((await page.locator("#q20-paired").textContent()) ?? "null");

    assert.equal(adverseSecond.firstPendingAtSecondStart, true);
    assert.equal(adverseSecond.secondPendingAtStart, true);
    assert.equal(adverseSecond.firstSettled, false);
    assert.equal(adverseSecond.second, "fulfilled");
    assert.equal(adverseSecond.calls, 2);
    await page.locator("#q20-paired-reject").click({ timeout: 15_000 });
    await waitPairPhase("rejected-recovered");
    const adverse = JSON.parse((await page.locator("#q20-paired").textContent()) ?? "null");

    assert.equal(adverse.afterFailure.rejectedSentinel, true);
    assert.equal(adverse.afterFailure.first, "fulfilled");
    assert.equal(adverse.afterFailure.sameRaw, true);
    assert.equal(adverse.afterFailure.sameStatus, true);
    assert.equal(adverse.afterFailure.sameError, true);
    assert.equal(adverse.afterFailure.noPublishedError, true);
    assert.equal(adverse.afterFailure.view, "projected:second-response");
    assert.equal(adverse.afterFailure.sibling, "projected:second-response");
    assert.equal(adverse.recoveredView, "projected:third-response");
    assert.equal(adverse.recoveredSibling, "projected:third-response");
    assert.equal(adverse.recoveredRaw, "third-response");
    assert.equal(adverse.recoveredErrorUndefined, true);
    assert.equal(adverse.originalUnchanged, true);
    assert.equal(adverse.calls, 3);
    pairReleased = true;

    await finishSavedControls();
    watchStopArmed = true;
    await page.locator("#q15-remove-query").click({ timeout: 15_000 });
    await Promise.race([
      page.waitForFunction(
        () => {
          const text = document.querySelector("#q15-watch-stop")?.textContent;

          return text?.startsWith("{") === true && JSON.parse(text).phase === "pending";
        },
        null,
        { timeout: 12_000 },
      ),
      firstPageError.promise.then((error) => {
        throw error;
      }),
    ]);
    assert.equal(await page.locator("#q15-retained").count(), 0);
    await page.locator("#q20-release").click({ timeout: 15_000 });
    await Promise.race([
      page.waitForFunction(
        () => document.querySelector("#q20-survivor")?.textContent?.startsWith("{") === true,
        null,
        { timeout: 12_000 },
      ),
      firstPageError.promise.then((error) => {
        throw error;
      }),
    ]);
    const retired = JSON.parse((await page.locator("#q20-survivor").textContent()) ?? "null");

    assert.equal(retired.kind, "disposed", "The retired saved view must refuse revalidation");
    assert.equal(retired.callsUnchanged, true, "The retired view must not dispatch a provider");
    assert.equal(retired.watchStopped, true, "The paired Watch must stop with its Owner");
    await page.locator("#q15-release-watch-stop").click({ timeout: 15_000 });
    watchStopReleased = true;
    await Promise.race([
      page.waitForFunction(
        () => {
          const text = document.querySelector("#q15-watch-stop")?.textContent;

          return text?.startsWith("{") === true && JSON.parse(text).phase === "settled";
        },
        null,
        { timeout: 12_000 },
      ),
      firstPageError.promise.then((error) => {
        throw error;
      }),
    ]);
    assert.deepEqual(errors, []);
  } catch (cause) {
    failures.push(cause);

    try {
      console.error(
        "Q20_PAIR_FAILURE",
        JSON.stringify({
          pairStages,
          pairStarted,
          pairReleased,
          consoleErrors,
          pageClosed: page?.isClosed() ?? null,
          path: page?.url() ?? null,
          errors: errors.map((error) => ({
            name: error.name,
            message: error.message.slice(0, 300),
          })),
        }),
      );
    } catch {
      // Preserve the original failure if diagnostics cannot be reported.
    }
  }

  if (failures.length && watchStopArmed && !watchStopReleased && page) {
    try {
      if (page.isClosed()) throw new Error("Saved Query page closed before Watch stop release");
      await page.locator("#q15-release-watch-stop").click({ timeout: 2_000 });
      watchStopReleased = true;
    } catch (cleanup) {
      failures.push(cleanup);
    }
  }

  if (failures.length && !savedControlsComplete && page) {
    try {
      await finishSavedControls();
    } catch (cleanup) {
      failures.push(cleanup);
    }
  }

  try {
    await context.close();
  } catch (cleanup) {
    failures.push(cleanup);
  }

  if (failures.length > 1)
    throw new AggregateError(failures, "Saved Query controls and browser cleanup failed", {
      cause: failures[0],
    });

  if (failures.length === 1) throw failures[0];
}

async function verifyPageQueryRestore(browser: Browser, origin: string): Promise<void> {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const errors: Error[] = [];

  try {
    const page = await context.newPage();

    page.on("pageerror", (error) => errors.push(error));
    const response = await page.goto(new URL("/", origin).href, {
      waitUntil: "domcontentloaded",
      timeout: 15_000,
    });

    assert.ok(response);
    assert.equal(response.status(), 200);
    const originalPage = await page.evaluateHandle(() => {
      // The streamed Page can still be in its server template when the shell is ready.
      const roots: ParentNode[] = [document];
      const regions = document.querySelectorAll<HTMLTemplateElement>(
        "template[data-hesperia-progressive-region]",
      );

      for (const template of Array.from(regions)) roots.push(template.content);

      const selector = "#page-query-start";
      const controls = roots.flatMap((root) => Array.from(root.querySelectorAll(selector)));
      const start = controls[0];

      if (controls.length !== 1 || start?.localName !== "button")
        throw new Error("Expected one initial Page Query control across the shell and stream");

      const main = start.closest("main");

      if (!main) throw new Error("Missing initial Page Query main");

      return { start, main };
    });
    const assertInitialPage = async () => {
      assert.deepEqual(
        await originalPage.evaluate(({ start, main }) => {
          const controls = document.querySelectorAll("#page-query-start");

          return {
            root: location.pathname === "/",
            controls: controls.length,
            original: start.isConnected && start === controls[0],
            originalMain: main.isConnected && start.closest("main") === main,
            away: document.getElementById("page-query-return") !== null,
            observation: document.getElementById("q15-observation")?.textContent,
            replays: performance.getEntriesByName("q15-initializer-replay", "mark").length,
          };
        }),
        {
          root: true,
          controls: 1,
          original: true,
          originalMain: true,
          away: false,
          observation: "server initialized",
          replays: 0,
        },
      );
    };
    const assertParkedPage = async () => {
      assert.deepEqual(
        await originalPage.evaluate(({ start, main }) => ({
          controls: document.querySelectorAll("#page-query-start").length,
          startConnected: start.isConnected,
          mainConnected: main.isConnected,
        })),
        { controls: 0, startConnected: false, mainConnected: false },
      );
    };

    await page.evaluate(async () => {
      const entries = document.querySelectorAll(
        'script[type="module"][data-hesperia-resume-entry][src]',
      );

      if (entries.length !== 1 || !(entries[0] instanceof HTMLScriptElement))
        throw new Error("Expected one actual managed resume entry");

      await import(entries[0].src);
    });
    await page.locator("#page-query-start").click({ timeout: 15_000 });
    await assertInitialPage();
    await page.waitForFunction(
      () => document.querySelector("#page-query-value")?.textContent === "committed undefined",
      null,
      { timeout: 12_000 },
    );

    const prepared = JSON.parse(
      (await page.locator("#page-query-prepared").textContent()) ?? "null",
    );

    assert.deepEqual(prepared, {
      absent: { hasValue: false, valueUndefined: false },
      committed: { hasValue: true, valueUndefined: true },
      calls: 1,
    });

    const node = await page.locator("#page-query-owner").elementHandle();

    assert.ok(node);
    const inspect = async () => {
      await page.locator("#page-query-inspect").click({ timeout: 15_000 });

      return JSON.parse((await page.locator("#page-query-receipt").textContent()) ?? "null");
    };
    const initial = await inspect();

    assert.equal(initial.mounts, 1);
    assert.equal(initial.cleanups, 0);
    assert.ok(initial.effects >= 1);
    assert.equal(initial.calls, 1);
    assert.equal(initial.available, true);
    assert.deepEqual(initial.commit, { hasValue: true, valueUndefined: true });

    const entryProbe = await node.evaluateHandle((owner) => {
      const readEntry = () => {
        try {
          // The instance getter projects author state. Compare only the stored logical identity.
          const getState = Object.getOwnPropertyDescriptor(History.prototype, "state")?.get;
          const entry = getState?.call(history)?.__hesperiaHistory;

          if (
            entry?.version === 2 &&
            typeof entry.trackerId === "string" &&
            /^hesperia-history-v2:[a-f0-9]{32}$/.test(entry.trackerId) &&
            Number.isSafeInteger(entry.id) &&
            Number.isSafeInteger(entry.position) &&
            entry.position >= 0 &&
            entry.origin === location.origin &&
            entry.url === location.href
          )
            return { tracker: entry.trackerId, id: entry.id };
        } catch {
          return undefined;
        }
      };
      const original = readEntry();

      const physicalKey = (read: () => unknown) => {
        try {
          const key = read();

          return typeof key === "string" && key.length > 0 ? key : undefined;
        } catch {
          return undefined;
        }
      };
      const originalKey = physicalKey(() => {
        const browser = window as Window & { navigation?: { currentEntry?: { key: string } } };

        return browser.navigation?.currentEntry?.key;
      });
      const compareDestination = (event: Event) => {
        const key = physicalKey(
          () => (event as Event & { destination?: { key: string } }).destination?.key,
        );

        if (!originalKey || !key) return "unavailable";

        return originalKey === key ? "same" : "different";
      };
      const snapshot = () => {
        const destination = readEntry();

        return {
          sameStoredLogicalEntry:
            original && destination
              ? original.tracker === destination.tracker && original.id === destination.id
              : "unavailable",
          originalConnected: owner.isConnected,
          originalMounted: owner === document.getElementById("page-query-owner"),
        };
      };

      return { snapshot, compareDestination };
    });

    await page.locator("#page-query-away").click({ timeout: 15_000 });
    await page.locator("#page-query-return").waitFor({ timeout: 15_000 });
    assert.equal(await node.evaluate((element) => element.isConnected), false);
    await assertParkedPage();
    const navigationSignals = await entryProbe.evaluateHandle((probe) => {
      const browser = window as Window & {
        navigation?: EventTarget & { currentEntry?: unknown };
        NavigateEvent?: { prototype?: { intercept?: unknown } };
        NavigationPrecommitController?: unknown;
      };
      const navigation = browser.navigation;
      const currentEntryAvailable = Boolean(navigation?.currentEntry);
      const nativeHooks =
        navigation !== undefined &&
        typeof browser.NavigateEvent?.prototype?.intercept === "function" &&
        typeof browser.NavigationPrecommitController === "function";
      const events: Array<{
        kind: string;
        canIntercept?: boolean;
        defaultPrevented?: boolean;
        destinationKeyMatch?: string;
        failure?: string;
      }> = [];
      const record = (event: (typeof events)[number]) => {
        if (events.length < 12) events.push(event);
      };
      const onNavigate = (event: Event) => {
        const navigate = event as Event & { navigationType?: string; canIntercept?: boolean };

        if (navigate.navigationType === "traverse")
          record({
            kind: "traverse",
            canIntercept: navigate.canIntercept,
            defaultPrevented: event.defaultPrevented,
            destinationKeyMatch: probe.compareDestination(event),
          });
      };
      const onSuccess = () => record({ kind: "success" });
      const classify = (error: unknown) => {
        if (error instanceof DOMException) {
          if (error.name === "AbortError") {
            if (error.message === "Navigation superseded") return "superseded";
            if (error.message === "Navigation denied") return "denied";

            return "abort";
          }

          if (error.name === "HierarchyRequestError") return "hierarchy";
          if (error.name === "NotFoundError") return "missing-node";
          if (error.name === "InvalidStateError") return "invalid-state";
        }

        if (error instanceof AggregateError) {
          const rollback =
            "The cached route failed to restore and the outgoing route could not be restored";

          return error.message === rollback ? "restore-and-rollback" : "aggregate";
        }

        if (error instanceof Error && error.name === "RenderFault" && "kind" in error) {
          switch (error.kind) {
            case "native-range":
              if (error.message === "A native range segment lost its actual same-parent endpoints")
                return "range-parent";

              if (error.message === "A native range segment has no reachable final endpoint")
                return "range-end";

              if (error.message === "A native range cannot be inserted inside itself")
                return "range-self";

              return "native-range";
            case "route-adoption":
              return "route-adoption";
            case "owner-state":
              return "owner-state";
            case "disposed":
              return "disposed";
          }
        }

        return "unknown";
      };
      const onError = (event: Event) => {
        let failure = "unknown";

        try {
          failure = classify((event as ErrorEvent).error);
        } catch {
          // An opaque rejection must not mask the original return failure.
        }

        record({ kind: "error", failure });
      };
      const onEntryChange = () => record({ kind: "entrychange" });
      const onPopState = () => record({ kind: "popstate" });

      navigation?.addEventListener("navigate", onNavigate);
      navigation?.addEventListener("navigatesuccess", onSuccess);
      navigation?.addEventListener("navigateerror", onError);
      navigation?.addEventListener("currententrychange", onEntryChange);
      window.addEventListener("popstate", onPopState);
      return {
        snapshot: () => ({
          navigationAvailable: navigation !== undefined,
          nativeHooks,
          currentEntryAvailable,
          events: events.slice(),
        }),
        stop: () => {
          navigation?.removeEventListener("navigate", onNavigate);
          navigation?.removeEventListener("navigatesuccess", onSuccess);
          navigation?.removeEventListener("navigateerror", onError);
          navigation?.removeEventListener("currententrychange", onEntryChange);
          window.removeEventListener("popstate", onPopState);
        },
      };
    });

    try {
      await page.locator("#page-query-return").click({ timeout: 15_000 });
      await page.locator("#page-query-inspect").waitFor({ timeout: 15_000 });
    } catch (cause) {
      let observation: unknown = "unavailable";
      let sameDocument: boolean | "unavailable" = "unavailable";
      let signals: unknown = "unavailable";
      let entry: unknown = "unavailable";
      let lifecycle: unknown = "unavailable";

      try {
        observation = await page.evaluate(() => ({
          route:
            location.pathname === "/"
              ? "root"
              : location.pathname === "/local-only"
                ? "away"
                : "other",
          startPresent: document.querySelector("#page-query-start") !== null,
          returnPresent: document.querySelector("#page-query-return") !== null,
        }));
        sameDocument = await page.evaluate((original) => original.ownerDocument === document, node);
      } catch {
        // Navigation may have replaced the original document or its execution context.
      }

      try {
        signals = await navigationSignals.evaluate((probe) => probe.snapshot());
      } catch {
        // A replaced document may have invalidated the observer.
      }

      try {
        entry = await entryProbe.evaluate((probe) => probe.snapshot());
      } catch {
        // Traversal can invalidate the original entry handle.
      }

      try {
        lifecycle = await node.evaluate(() => {
          window.dispatchEvent(new Event("q15-page-snapshot"));

          const marks = performance.getEntriesByName("q15-page-lifecycle", "mark");
          const mark = marks.at(-1) as PerformanceMark | undefined;

          if (!mark) return "unavailable";

          const { calls, mounts, cleanups, effects, effectCleanups } = mark.detail;

          return { calls, mounts, cleanups, effects, effectCleanups };
        });
      } catch {
        // Only the original document can report its retained counters.
      }

      throw new Error(
        `Page Query return did not restore its inspector: ${JSON.stringify(observation)}; sameDocument=${sameDocument}; pageErrors=${errors.length}; navigation=${JSON.stringify(signals)}; entry=${JSON.stringify(entry)}; lifecycle=${JSON.stringify(lifecycle)}`,
        { cause },
      );
    } finally {
      try {
        await navigationSignals.evaluate((probe) => probe.stop());
      } catch {
        // A replaced document may have invalidated the observer.
      }

      await navigationSignals.dispose().catch(() => undefined);
      await entryProbe.dispose().catch(() => undefined);
    }

    await assertInitialPage();

    const fresh = await inspect();

    assert.equal(
      await node.evaluate((element) => element === document.getElementById("page-query-owner")),
      true,
    );
    assert.ok(fresh.effects > initial.effects);
    assert.ok(fresh.effectCleanups >= initial.effects);
    assert.equal(fresh.mounts, 1);
    assert.equal(fresh.cleanups, 0);
    assert.equal(fresh.calls, 1);
    assert.equal(fresh.available, true);
    assert.deepEqual(fresh.commit, { hasValue: true, valueUndefined: true });

    await page.locator("#page-query-away").click({ timeout: 15_000 });
    await page.locator("#page-query-invalidate").click({ timeout: 15_000 });
    await page.waitForFunction(
      () => document.querySelector("#page-query-parked")?.textContent?.startsWith("{") === true,
      null,
      { timeout: 12_000 },
    );
    const parked = JSON.parse((await page.locator("#page-query-parked").textContent()) ?? "null");

    assert.ok(parked.effectCleanups >= fresh.effects);
    assert.equal(parked.calls, 1);
    assert.equal(parked.mounts, 1);
    assert.equal(parked.cleanups, 0);
    assert.equal(parked.status, "stale");
    assert.equal(parked.available, true);
    assert.deepEqual(parked.commit, { hasValue: true, valueUndefined: true });
    assert.equal(parked.providerHeld, false);
    await assertParkedPage();

    await page.locator("#page-query-return").click({ timeout: 15_000 });
    await page.locator("#page-query-inspect").waitFor({ timeout: 15_000 });

    await assertInitialPage();
    await page.locator("#page-query-await-start").click({ timeout: 15_000 });
    await page.waitForFunction(
      () => {
        const text = document.querySelector("#page-query-receipt")?.textContent;

        return text?.startsWith("{") === true && JSON.parse(text).providerHeld === true;
      },
      null,
      { timeout: 12_000 },
    );
    const pending = JSON.parse((await page.locator("#page-query-receipt").textContent()) ?? "null");

    assert.equal(
      await node.evaluate((element) => element === document.getElementById("page-query-owner")),
      true,
    );
    assert.equal(pending.mounts, 1);
    assert.equal(pending.cleanups, 0);
    assert.equal(pending.calls, 2);
    assert.equal(pending.providerHeld, true);
    assert.equal(pending.available, true);
    assert.deepEqual(pending.commit, { hasValue: true, valueUndefined: true });
    assert.equal(await page.locator("#page-query-value").textContent(), "committed undefined");

    await page.locator("#page-query-release").click({ timeout: 15_000 });
    await page.waitForFunction(
      () => document.querySelector("#page-query-value")?.textContent === "page-refreshed",
      null,
      { timeout: 12_000 },
    );
    const complete = await inspect();

    assert.equal(complete.calls, 2);
    assert.equal(complete.mounts, 1);
    assert.equal(complete.cleanups, 0);
    assert.ok(complete.effects > initial.effects);
    assert.ok(complete.effectCleanups > initial.effectCleanups);
    assert.deepEqual(complete.commit, {
      hasValue: true,
      valueUndefined: false,
      value: { value: "page-refreshed" },
    });
    assert.equal(
      await node.evaluate((element) => element === document.getElementById("page-query-owner")),
      true,
    );
    await page.locator("#page-query-stop").click({ timeout: 15_000 });
    await page.locator("#page-query-owner").waitFor({ state: "detached", timeout: 15_000 });
    await page.locator("#page-query-final").click({ timeout: 15_000 });
    const retired = JSON.parse((await page.locator("#page-query-retired").textContent()) ?? "null");

    assert.equal(retired.mounts, 1);
    assert.equal(retired.cleanups, 1);
    assert.equal(retired.effectCleanups, retired.effects);
    assert.equal(retired.calls, 2);
    assert.deepEqual(errors, []);
    await node.dispose();
    await originalPage.dispose();
  } finally {
    await context.close();
  }
}
