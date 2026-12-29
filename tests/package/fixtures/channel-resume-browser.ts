import assert from "node:assert/strict";
import type { Browser, Route } from "playwright";

export async function verifyInstalledChannelResume(
  browser: Browser,
  origin: string,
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
    const response = await page.goto(origin, { waitUntil: "commit", timeout: 15_000 });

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

      return {
        entry: entry.src,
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
    assert.equal(
      await first.evaluate((node) => node === document.getElementById("channel-first")),
      true,
    );
    assert.equal(
      await second.evaluate((node) => node === document.getElementById("channel-second")),
      true,
    );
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
      return JSON.parse((await page.locator("#channel-activity").textContent()) ?? "null") as {
        starts: number;
        stops: number;
        openings: boolean[];
        messages: string[];
        aborted: boolean;
      };
    };
    const initial = await inspect({ starts: 0, stops: 0, messages: [] });

    assert.equal(initial.starts, 0, "Page adoption opened the transport prematurely");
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
    await page.locator("#remove-first").click();
    await page.locator("#channel-first").waitFor({ state: "detached", timeout: 15_000 });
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
    assert.equal(
      await second.evaluate((node) => node === document.getElementById("channel-second")),
      true,
    );
    await page.evaluate(() => {
      window.addEventListener(
        "channel-transport-stopped",
        () => {
          document.documentElement.dataset.channelTransportStopped = "true";
        },
        { once: true },
      );
    });
    await page.locator("#remove-second").click();
    await page.locator("#channel-second").waitFor({ state: "detached", timeout: 15_000 });
    await page.waitForFunction(
      () => document.documentElement.dataset.channelTransportStopped === "true",
      null,
      { timeout: 15_000 },
    );
    const closed = await inspect({ starts: 1, stops: 1, messages: ["first", "second"] });

    assert.equal(closed.stops, 1);
    assert.equal(closed.starts, 1);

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
    await page.evaluate(() => {
      window.addEventListener(
        "channel-transport-stopped",
        () => {
          document.documentElement.dataset.channelTransportStopped = "true";
        },
        { once: true },
      );
    });
    await page.locator("#persistent-exit").click();
    await page.locator("#persistent-channel-shell").waitFor({ state: "detached", timeout: 15_000 });
    await page.waitForFunction(
      () => document.documentElement.dataset.channelTransportStopped === "true",
      null,
      { timeout: 15_000 },
    );
    assert.equal(new URL(page.url()).pathname, "/");
    const exited = await inspect({
      starts: 1,
      stops: 1,
      messages: ["layout", "first", "next", "layout"],
    });

    assert.equal(exited.starts, 1);
    assert.equal(exited.stops, 1);
    assert.deepEqual(errors, []);
  } finally {
    release();
    await context.close();
  }
}
