import assert from "node:assert/strict";
import type { Browser, Route } from "playwright";

interface ChannelActivity {
  idlePolicy: "default" | "short";
  starts: number;
  stops: number;
  openings: boolean[];
  messages: string[];
  aborted: boolean;
  aborts: number;
  pendingReads: number;
  cleanupStarted: number;
  cleanups: string[];
  graphActive: boolean;
}

export async function verifyInstalledChannelResume(
  browser: Browser,
  origin: string,
  idlePolicy: ChannelActivity["idlePolicy"],
): Promise<void> {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const errors: Error[] = [];
  const page = await context.newPage();

  page.on("pageerror", (error) => errors.push(error));
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  const gate = async (route: Route): Promise<void> => {
    if (
      route.request().resourceType() === "script" &&
      new URL(route.request().url()).origin === new URL(origin).origin
    )
      await released;

    await route.continue();
  };

  try {
    await page.route("**/*", gate);
    const entryURL = new URL(origin);

    if (idlePolicy === "short") entryURL.searchParams.set("channel-idle", "short");
    const response = await page.goto(entryURL.href, { waitUntil: "commit", timeout: 15_000 });

    assert.ok(response);
    assert.equal(response.status(), 200);
    await page.waitForFunction(() => document.readyState !== "loading", null, { timeout: 15_000 });
    const captured = await page.evaluateHandle(() => {
      type Transfer = {
        channels: {
          ownerId: string;
          useId: string;
          memberName: string;
          opening?: unknown;
          storeSlot: string;
          graph: number;
        }[];
        image: { scopedStreams?: { slot: string; graph: number }[] };
      };
      const transfers: { transfer: Transfer; output: ParentNode }[] = [];
      const roots: ParentNode[] = [document];
      const addTransfer = (value: unknown, output: ParentNode): void => {
        if (!value || typeof value !== "object") return;
        const sidecar = value as Partial<Transfer>;

        if (sidecar.channels === undefined) return;

        if (!Array.isArray(sidecar.channels) || !sidecar.image || typeof sidecar.image !== "object")
          throw new Error("Invalid Channel transfer");

        transfers.push({ transfer: sidecar as Transfer, output });
      };
      const ordinary = document.querySelectorAll(
        'script[type="application/json"][data-hesperia-resume]',
      );
      const frames = document.querySelectorAll(
        'script[type="application/json"][data-hesperia-progressive-frame]',
      );

      if (ordinary.length === 1 && frames.length === 0) {
        const carrier = JSON.parse(ordinary[0]!.textContent ?? "");

        if (carrier.kind !== "hesperia-route-adoption" || !carrier.graph)
          throw new Error("Unexpected Page resume carrier");

        addTransfer(carrier.graph.requiredTransfer, document);
      } else if (ordinary.length === 0 && frames.length >= 2) {
        const response = frames[0]!.getAttribute("data-hesperia-progressive-response");

        if (!response) throw new Error("Missing progressive response identity");

        for (const [index, script] of Array.from(frames).entries()) {
          const frame = JSON.parse(script.textContent ?? "");
          let commit = script.nextElementSibling;
          let output: ParentNode = document;

          if (index === 0) {
            if (frame.kind !== "shell" || frame.version !== 2)
              throw new Error("Expected Page shell");
          } else if (index === frames.length - 1) {
            if (
              frame.kind !== "complete" ||
              Object.hasOwn(frame, "graphDelta") ||
              frame.version !== 1 ||
              frame.terminalCount !== index - 1 ||
              frame.fulfilledCount !== frame.terminalCount
            )
              throw new Error("Incomplete Page stream");
          } else {
            if (
              frame.kind !== "boundary-terminal" ||
              frame.version !== 1 ||
              frame.outcome !== "fulfilled" ||
              !(commit instanceof HTMLTemplateElement) ||
              commit.getAttribute("data-hesperia-progressive-region") !== frame.boundary.key ||
              commit.getAttribute("data-hesperia-progressive-response") !== response
            )
              throw new Error("Unexpected Page boundary output");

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
            throw new Error("Page frame lost its commit marker");

          addTransfer(frame.graphDelta?.requiredTransfer, output);
        }
      } else throw new Error("Expected a single Page resume delivery");

      const unique = (selector: string): Element => {
        const elements = roots.flatMap((root) => Array.from(root.querySelectorAll(selector)));

        if (elements.length !== 1) throw new Error("Expected one Page element for " + selector);
        return elements[0]!;
      };
      const entry = document.querySelector(
        'script[type="module"][data-hesperia-resume-entry][src]',
      );

      if (!(entry instanceof HTMLScriptElement)) throw new Error("Missing managed resume entry");
      const first = unique("#channel-first");
      const second = unique("#channel-second");
      const matching = transfers.filter(
        ({ output }) => first.getRootNode() === output && second.getRootNode() === output,
      );

      if (matching.length !== 1 || transfers.length !== 1)
        throw new Error("Page Channels and rendered output do not belong to one frame");

      if (document.documentElement.hasAttribute("data-channel-panel-installs"))
        throw new Error("Unexpected Channel Panel effect install before resume");

      if (document.documentElement.hasAttribute("data-channel-panel-disposals"))
        throw new Error("Unexpected Channel Panel effect disposal before resume");

      return {
        entry: entry.src,
        carrier: ordinary.length === 1 ? "ordinary" : "progressive",
        placement: matching[0]!.output === document ? "document" : "template",
        transfers: matching.map(({ transfer }) => transfer),
        first,
        second,
      };
    });
    const capture = await captured.evaluate(({ entry, transfers }) => ({ entry, transfers }));
    const rows = capture.transfers.flatMap((transfer) =>
      transfer.channels.map((row) => ({
        ownerId: row.ownerId,
        useId: row.useId,
        memberName: row.memberName,
        opening: row.opening,
        hasOpening: Object.hasOwn(row, "opening"),
        slot:
          transfer.image.scopedStreams?.some(
            (stream) => stream.slot === row.storeSlot && stream.graph === row.graph,
          ) ?? false,
        storeSlot: row.storeSlot,
      })),
    );

    assert.ok(rows.length >= 2, "Expected both checked Page Channel uses");

    for (const row of rows) {
      assert.equal(typeof row.ownerId, "string");
      assert.ok(row.ownerId);
      assert.equal(typeof row.useId, "string");
      assert.ok(row.useId);
      assert.equal(row.memberName, "chat");
      assert.equal(row.hasOpening, true);
      assert.deepEqual(row.opening, { type: "undefined" });
      assert.equal(row.slot, true);
    }

    assert.ok(new Set(rows.map((row) => row.ownerId)).size >= 2, "Expected sibling Channel Owners");
    assert.ok(
      new Set(rows.map((row) => JSON.stringify([row.ownerId, row.useId]))).size >= 2,
      "Expected distinct checked Channel uses",
    );
    assert.equal(
      new Set(rows.map((row) => row.storeSlot)).size,
      1,
      "Same-key views must share one Store",
    );
    const first = await captured.getProperty("first");
    const second = await captured.getProperty("second");

    assert.ok(first && second);
    release();
    await page.evaluate(async (entry) => {
      await import(entry);
    }, capture.entry);
    const adopted = await captured.evaluate(({ carrier, placement, first, second }) => {
      const panel = (node: Element, id: string) => ({
        same: node === document.getElementById(id),
        connected: node.isConnected,
        liveCount: document.querySelectorAll("#" + id).length,
      });

      const scope = document.documentElement.dataset.channelScope;

      return {
        carrier,
        placement,
        readyState: document.readyState,
        scope: scope === "attached" || scope === "revoked" ? scope : "other",
        first: panel(first, "channel-first"),
        second: panel(second, "channel-second"),
      };
    });

    if (
      process.platform === "linux" &&
      idlePolicy === "short" &&
      (!adopted.first.same || !adopted.second.same)
    ) {
      console.info("installed Channel Panel identity", {
        idlePolicy,
        ...adopted,
        pageErrorCount: Math.min(errors.length, 3),
      });
    }

    assert.equal(adopted.first.same, true);
    assert.equal(adopted.second.same, true);
    const inspect = async (expected: { starts: number; stops: number; messages: string[] }) => {
      await page.locator("#inspect-channel").click({ timeout: 15_000 });
      await page.waitForFunction(
        (expected) => {
          try {
            const activity = JSON.parse(
              document.getElementById("channel-activity")?.textContent ?? "null",
            );

            return (
              activity?.starts === expected.starts &&
              activity?.stops === expected.stops &&
              JSON.stringify(activity.messages) === JSON.stringify(expected.messages)
            );
          } catch {
            return false;
          }
        },
        expected,
        { timeout: 15_000 },
      );
      return JSON.parse(
        (await page.locator("#channel-activity").textContent()) ?? "null",
      ) as ChannelActivity;
    };
    const scopeState = () => page.locator("html").getAttribute("data-channel-scope");
    const assertPanelEffects = async (disposals: string[]): Promise<void> => {
      const effects = await page.evaluate(() => {
        const markers = document.documentElement.dataset;

        return {
          installs: markers.channelPanelInstalls?.split(",").filter(Boolean).sort() ?? [],
          disposals: markers.channelPanelDisposals?.split(",").filter(Boolean) ?? [],
        };
      });

      assert.deepEqual(effects.installs, ["first", "second"]);
      assert.deepEqual(effects.disposals, disposals);
    };
    const waitForCleanups = async (count: number): Promise<void> => {
      await page.waitForFunction(
        (count) => document.documentElement.dataset.channelViewCleanups === String(count),
        count,
        { timeout: 15_000 },
      );
    };
    const listenForRetirement = async (): Promise<void> => {
      await page.evaluate(() => {
        const markers = document.documentElement.dataset;

        for (const [event, marker] of [
          ["channel-transport-stopped", "channelTransportStopped"],
          ["channel-cleanup-started", "channelCleanupStarted"],
          ["channel-response-drained", "channelResponseDrained"],
        ] as const) {
          delete markers[marker];
          window.addEventListener(
            event,
            () => {
              markers[marker] = "true";
            },
            { once: true },
          );
        }
      });
    };
    const waitForReceipt = async (marker: string): Promise<void> => {
      await page.waitForFunction(
        (marker) => document.documentElement.dataset[marker] === "true",
        marker,
        { timeout: 15_000 },
      );
    };
    const recordLifetime = (phase: string, current: ChannelActivity): void => {
      console.info("installed Channel lifetime", {
        phase,
        idlePolicy: current.idlePolicy,
        cleanups: current.cleanups,
        pendingReads: current.pendingReads,
        aborts: current.aborts,
        stops: current.stops,
        cleanupStarted: current.cleanupStarted,
      });
    };
    const assertRunning = (current: ChannelActivity): void => {
      assert.equal(current.aborts, 0);
      assert.equal(current.pendingReads, 1, "The original transport must still be pulling");
      assert.equal(current.cleanupStarted, 0);
      assert.equal(current.graphActive, true);
    };
    const revokeScope = async (): Promise<void> => {
      await page.evaluate(() => window.dispatchEvent(new Event("channel-revoke-scope")));
      assert.equal(await scopeState(), "revoked");
    };
    const joinOriginal = async (messages: string[]): Promise<ChannelActivity> => {
      await waitForReceipt("channelTransportStopped");
      await waitForReceipt("channelResponseDrained");
      const closed = await inspect({ starts: 1, stops: 1, messages });

      recordLifetime("transport joined", closed);
      assert.equal(closed.aborted, true);
      assert.equal(closed.aborts, 1);
      assert.equal(closed.pendingReads, 0);
      assert.equal(closed.cleanupStarted, 1);
      assert.equal(closed.graphActive, true);

      return closed;
    };
    const initial = await inspect({ starts: 0, stops: 0, messages: [] });

    assert.equal(initial.starts, 0, "Page adoption opened the transport prematurely");
    assert.deepEqual(initial.cleanups, []);
    await assertPanelEffects([]);
    assert.equal(initial.idlePolicy, idlePolicy);
    assert.equal(await scopeState(), "attached");
    await page.locator("#send-first").click();
    await page.waitForFunction(
      () => document.getElementById("outcome-first")?.textContent === "sent",
      null,
      { timeout: 15_000 },
    );
    await page.waitForFunction(
      () => document.getElementById("value-second")?.textContent === "5",
      null,
      { timeout: 15_000 },
    );
    await assertPanelEffects([]);
    await page.locator("#remove-first").click();
    await page.locator("#channel-first").waitFor({ state: "detached", timeout: 15_000 });
    await waitForCleanups(1);
    await assertPanelEffects(["first"]);
    assert.equal(await first.evaluate((node) => node.isConnected), false);
    assert.equal(
      await second.evaluate((node) => node === document.getElementById("channel-second")),
      true,
    );
    await page.locator("#send-second").click();
    await page.waitForFunction(
      () => document.getElementById("outcome-second")?.textContent === "sent",
      null,
      { timeout: 15_000 },
    );
    await page.waitForFunction(
      () => document.getElementById("value-second")?.textContent === "6",
      null,
      { timeout: 15_000 },
    );
    const live = await inspect({ starts: 1, stops: 0, messages: ["first", "second"] });

    assert.equal(live.starts, 1);
    assert.deepEqual(live.openings, [true]);
    assert.deepEqual(live.messages, ["first", "second"]);
    assert.equal(live.stops, 0);
    assert.deepEqual(live.cleanups, ["first"]);
    assertRunning(live);
    assert.equal(
      await second.evaluate((node) => node === document.getElementById("channel-second")),
      true,
    );
    await listenForRetirement();
    await page.locator("#remove-second").click();
    await page.locator("#channel-second").waitFor({ state: "detached", timeout: 15_000 });
    await waitForCleanups(2);
    await assertPanelEffects(["first", "second"]);
    const messages = ["first", "second"];

    if (idlePolicy === "short") {
      try {
        await waitForReceipt("channelCleanupStarted");
        const collecting = await inspect({ starts: 1, stops: 0, messages });

        recordLifetime("idle cleanup held", collecting);
        assert.deepEqual(collecting.cleanups, messages);
        assert.equal(collecting.aborts, 1);
        assert.equal(collecting.cleanupStarted, 1);
        assert.equal(collecting.stops, 0);
        assert.equal(collecting.graphActive, true);
        assert.equal(await scopeState(), "attached");
      } finally {
        await page.evaluate(() => window.dispatchEvent(new Event("channel-release-cleanup")));
      }

      const collected = await joinOriginal(messages);

      assert.deepEqual(collected.cleanups, messages);
      assert.equal(await scopeState(), "attached");
      assert.deepEqual(errors, []);

      return;
    }

    const unobserved = await inspect({ starts: 1, stops: 0, messages });

    recordLifetime("default after last view", unobserved);
    assert.deepEqual(unobserved.cleanups, messages);
    assert.equal(await scopeState(), "attached");
    assertRunning(unobserved);
    await revokeScope();
    const closed = await joinOriginal(messages);

    assert.deepEqual(closed.cleanups, messages);

    const persistent = await page.goto(new URL("/persistent", origin).href, {
      waitUntil: "commit",
      timeout: 15_000,
    });

    assert.ok(persistent);
    assert.equal(persistent.status(), 200);
    await page.waitForFunction(() => document.readyState !== "loading", null, { timeout: 15_000 });
    await page.evaluate(async () => {
      const entry = document.querySelector(
        'script[type="module"][data-hesperia-resume-entry][src]',
      );

      if (!(entry instanceof HTMLScriptElement)) throw new Error("Missing managed resume entry");
      await import(entry.src);
    });
    const shell = await page.locator("#persistent-channel-shell").elementHandle();
    const layout = await page.locator("#persistent-channel-layout").elementHandle();
    const firstPage = await page.locator("#persistent-first-page").elementHandle();

    assert.ok(shell && layout && firstPage);
    const waitForValue = async (name: string, value: string): Promise<void> => {
      await page.waitForFunction(
        ({ name, value }) =>
          document.getElementById("persistent-value-" + name)?.textContent === value,
        { name, value },
        { timeout: 15_000 },
      );
    };
    const send = async (name: string, value: string): Promise<void> => {
      await page.locator("#persistent-send-" + name).click();
      await page.waitForFunction(
        (name) => document.getElementById("persistent-outcome-" + name)?.textContent === "sent",
        name,
        { timeout: 15_000 },
      );
      await waitForValue(name, value);
    };

    assert.equal((await inspect({ starts: 0, stops: 0, messages: [] })).starts, 0);
    await send("layout", "6");
    await waitForValue("first", "6");
    await send("first", "5");
    await waitForValue("layout", "5");
    await page.locator("#persistent-next").click();
    await page.locator("#persistent-next-page").waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(new URL(page.url()).pathname, "/persistent/next");
    assert.equal(
      await shell.evaluate((node) => node === document.getElementById("persistent-channel-shell")),
      true,
    );
    assert.equal(
      await layout.evaluate(
        (node) => node === document.getElementById("persistent-channel-layout"),
      ),
      true,
    );
    assert.equal(await firstPage.evaluate((node) => node.isConnected), false);
    await waitForValue("next", "5");
    await send("next", "4");
    await waitForValue("layout", "4");
    await send("layout", "6");
    await waitForValue("next", "6");
    const navigated = await inspect({
      starts: 1,
      stops: 0,
      messages: ["layout", "first", "next", "layout"],
    });

    assert.equal(navigated.starts, 1);
    assert.equal(navigated.stops, 0);
    assert.deepEqual(navigated.openings, [true]);
    assert.deepEqual(navigated.messages, ["layout", "first", "next", "layout"]);
    await listenForRetirement();
    await page.locator("#persistent-exit").click();
    await page.locator("#persistent-channel-shell").waitFor({ state: "detached", timeout: 15_000 });
    await page.locator("#channel-scope-exit").waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(new URL(page.url()).pathname, "/ended");
    const exitMessages = ["layout", "first", "next", "layout"];
    const beforeRevoke = await inspect({ starts: 1, stops: 0, messages: exitMessages });

    assert.equal(await scopeState(), "attached");
    assertRunning(beforeRevoke);
    await revokeScope();
    await joinOriginal(exitMessages);
    assert.deepEqual(errors, []);
  } finally {
    release();
    await context.close();
  }
}
