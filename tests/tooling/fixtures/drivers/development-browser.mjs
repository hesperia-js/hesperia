import { browserLaunchOptions } from "../../../support/browser-launch.mjs";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";

/** @typedef {import("playwright").Browser} Browser */
/** @typedef {import("playwright").Page} Page */
/** @typedef {import("playwright").Request} Request */

/**
 * @typedef {object} BrowserEntry
 * @property {Browser} browser
 * @property {string} name
 * @property {string[]} errors
 * @property {Page} [page]
 * @property {boolean} [hasNativeRouteInterception]
 * @property {number} [initialTimeOrigin]
 * @property {string} [eventStreamUrl]
 * @property {string[]} streamRequests
 * @property {Promise<Request>} [documentReload]
 */

const [playwrightModuleUrl, applicationUrl, routePath, secondPageSource, mode] =
  process.argv.slice(2);

const { chromium, firefox, webkit } = /** @type {typeof import("playwright")} */ (
  await import(playwrightModuleUrl)
);

/** @type {BrowserEntry[]} */
const opened = [];

const held = mode === "held";
const stream = new URL("/_hesperia/events", applicationUrl);
/** @type {ReturnType<typeof requestGate>[]} */
const gates = [];
/** @type {Set<string>} */
const connections = new Set();

/** @param {string} href */
function assertConnection(href) {
  const url = new URL(href);

  assert.equal(url.origin, stream.origin);
  assert.equal(url.pathname, stream.pathname);
  assert.deepEqual(url.searchParams.getAll("protocol"), ["5"]);
  assert.equal(url.searchParams.has("root"), false);
  const [id, ...extra] = url.searchParams.getAll("connection");

  assert.match(id ?? "", /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
  assert.deepEqual(extra, []);
  assert.equal(connections.has(id), false);
  connections.add(id);
}

/** @param {Page} page */
function currentPublication(page) {
  return page.evaluate(() => {
    const meta = document.querySelectorAll('meta[name="hesperia-development-publication"]');

    if (meta.length !== 1) throw new Error("Expected one document publication");

    return JSON.parse(meta[0].getAttribute("content") ?? "");
  });
}

/** @param {Page} page */
function nextDocument(page) {
  const reload = page.waitForRequest(
    (request) =>
      request.isNavigationRequest() &&
      request.resourceType() === "document" &&
      request.url() === applicationUrl,
    { timeout: 30_000 },
  );

  void reload.catch(() => {});
  return reload;
}

/** @param {Page} page @param {string} version */
async function rendered(page, version) {
  await page.waitForFunction(
    (expected) => document.querySelector("#version")?.textContent === expected,
    version,
    { timeout: 30_000 },
  );
}

/** @param {Page} page */
function firstResponse(page) {
  const response = page.waitForResponse(
    (reply) => {
      const url = new URL(reply.url());

      return url.origin === stream.origin && url.pathname === stream.pathname;
    },
    { timeout: 30_000 },
  );

  void response.catch(() => {});
  return response;
}

/** @param {Browser} browser @param {string[]} errors */
async function publishWhileHeld(browser, errors) {
  const observer = await browser.newPage();

  observer.on("pageerror", (error) => errors.push(error.message));
  const attached = firstResponse(observer);

  await observer.goto(applicationUrl);
  const connection = await attached;

  assert.equal(connection.status(), 200);
  assertConnection(connection.url());
  await rendered(observer, "first");
  const initial = await currentPublication(observer);
  const origin = await observer.evaluate(() => performance.timeOrigin);
  const diagnostic = "Route module src/routes/nested/+page.tsx must default-export a component";
  const rejected = observer.waitForEvent("console", {
    predicate: (message) => message.type() === "error" && message.text().endsWith(diagnostic),
    timeout: 30_000,
  });

  void rejected.catch(() => {});
  await writeFile(routePath, "");
  await rejected;

  const served = await observer.evaluate(async () => {
    const response = await fetch(location.href, {
      headers: { accept: "text/html" },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });

    if (response.status !== 200) throw new Error("Missing last good development document");
    const dom = new DOMParser().parseFromString(await response.text(), "text/html");

    return JSON.parse(
      dom.querySelector('meta[name="hesperia-development-publication"]')?.getAttribute("content") ??
        "",
    );
  });

  assert.deepEqual(served, initial);
  assert.equal(await observer.evaluate(() => performance.timeOrigin), origin);
  assert.equal(await observer.locator("#version").textContent(), "first");
  assert.deepEqual(errors, []);
  const reload = nextDocument(observer);

  await writeFile(routePath, secondPageSource);
  await reload;
  await rendered(observer, "second");
  const published = await currentPublication(observer);

  assert.notEqual(await observer.evaluate(() => performance.timeOrigin), origin);
  assert.equal(published.epoch, initial.epoch);
  assert.equal(published.sequence, initial.sequence + 1);
  assert.notEqual(published.buildIdentity, initial.buildIdentity);
  assert.deepEqual(errors, []);

  return { initial, published };
}

if (mode === "route-css") await runRouteCssNavigation();
else {
  /** @type {unknown[]} */
  const failures = [];

  try {
    for (const engine of [chromium, firefox, webkit]) {
      const browser = await engine.launch(browserLaunchOptions(engine.name()));

      /** @type {BrowserEntry} */
      const entry = { browser, name: engine.name(), errors: [], streamRequests: [] };

      opened.push(entry);

      const page = await browser.newPage();

      entry.page = page;

      page.on("pageerror", (error) => entry.errors.push(error.message));

      const gate = held ? requestGate(engine.name() + " EventSource") : undefined;

      if (gate) {
        gates.push(gate);
        await page.route(
          (url) => url.origin === stream.origin && url.pathname === stream.pathname,
          async (route) => {
            try {
              const href = route.request().url();

              entry.streamRequests.push(href);
              await gate.hold(href);
              await route.continue();
            } catch (error) {
              entry.errors.push(String(error));
            }
          },
        );
      }

      const warning = page.waitForEvent("console", {
        predicate: (message) =>
          message.type() === "warning" && message.text().includes("unsafeBind"),
      });
      const forwarded = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/_hesperia/warnings" &&
          response.request().method() === "POST" &&
          Boolean(response.request().postData()?.includes("unsafeBind")),
      );

      void warning.catch(() => {});
      void forwarded.catch(() => {});
      const connected = gate ? undefined : firstResponse(page);

      await page.goto(applicationUrl);

      if (gate) {
        entry.eventStreamUrl = await gate.waitForRequest();
        assertConnection(entry.eventStreamUrl);
      } else if (connected) {
        const response = await connected;

        assert.equal(
          response.status(),
          200,
          "Legacy authority accepted its EventSource connection",
        );
        assertConnection(response.url());
      }

      await rendered(page, "first");

      assert.match((await warning).text(), /unsafeBind/);

      const response = await forwarded;

      assert.equal(response.status(), 204, "Development server accepted the browser warning");

      assert.match(response.request().postData() ?? "", /unsafeBind/);

      await page.locator("#count").click();

      assert.equal(await page.locator("#count").textContent(), "1");

      await page.evaluate(() => {
        globalThis.beforeReloadMarker = true;
      });

      const hasNativeRouteInterception = await page.evaluate(
        () =>
          typeof window.navigation?.reload === "function" &&
          typeof window.NavigateEvent?.prototype?.intercept === "function" &&
          typeof window.NavigationPrecommitController === "function",
      );

      await page.evaluate(() => {
        window.sessionStorage.removeItem("hesperia-dev-reload-ack");

        window.addEventListener(
          "hesperia:dev-hard-reload",
          (event) => {
            window.sessionStorage.setItem(
              "hesperia-dev-reload-ack",
              String(event.defaultPrevented),
            );
          },
          { once: true },
        );
      });

      entry.hasNativeRouteInterception = hasNativeRouteInterception;
      entry.initialTimeOrigin = await page.evaluate(() => performance.timeOrigin);
    }

    const entries = /** @type {Required<BrowserEntry>[]} */ (opened);
    const change = held ? await publishWhileHeld(entries[0].browser, entries[0].errors) : undefined;
    const subscriptions = [];

    for (const entry of entries) {
      if (change) {
        assert.deepEqual(entry.streamRequests, [entry.eventStreamUrl]);
        assert.equal(
          await entry.page.evaluate(() => performance.timeOrigin),
          entry.initialTimeOrigin,
        );
        assert.equal(await entry.page.locator("#version").textContent(), "first");
        assert.equal(await entry.page.locator("#count").textContent(), "1");
        assert.deepEqual(await currentPublication(entry.page), change.initial);
        const response = entry.page.waitForResponse(
          (reply) => reply.url() === entry.eventStreamUrl,
          { timeout: 30_000 },
        );

        void response.catch(() => {});
        subscriptions.push(response);
      }

      entry.documentReload = nextDocument(entry.page);
    }

    if (change) {
      for (const gate of gates) gate.release();

      for (const subscription of subscriptions) assert.equal((await subscription).status(), 200);
    } else await writeFile(routePath, secondPageSource);

    for (const entry of entries) {
      const documentRequest = await entry.documentReload;

      await rendered(entry.page, "second");

      if (change) assert.deepEqual(await currentPublication(entry.page), change.published);

      assert.equal(
        documentRequest.isNavigationRequest(),
        true,
        "Reload issued a navigation request",
      );

      assert.equal(documentRequest.resourceType(), "document", "Reload requested a document");

      assert.equal(
        new URL(documentRequest.url()).pathname,
        "/nested",
        "Document request retained the deep URL",
      );

      assert.notEqual(
        await entry.page.evaluate(() => performance.timeOrigin),
        entry.initialTimeOrigin,
        "Reload created a new document performance context",
      );

      assert.equal(
        await entry.page.locator("#count").textContent(),
        "0",
        "Reload created fresh component state",
      );

      assert.equal(
        await entry.page.evaluate(() => globalThis.beforeReloadMarker),
        undefined,
        "Reload created a new document environment",
      );

      assert.equal(new URL(entry.page.url()).pathname, "/nested", "Reload retained the deep URL");

      assert.equal(
        await entry.page.evaluate(() => sessionStorage.getItem("hesperia-dev-reload-ack")),
        "false",
        "No listener canceled the root-bound reload before its final native request",
      );

      if (entry.name === "chromium")
        assert.equal(
          entry.hasNativeRouteInterception,
          true,
          "Chromium exercises the runtime bridge",
        );

      assert.deepEqual(entry.errors, []);

      console.log(
        entry.name +
          (held
            ? " held development subscription recovered"
            : " development warning and reload verified"),
      );
    }
  } catch (error) {
    failures.push(error);
  } finally {
    for (const gate of gates) gate.close();
    const closed = await Promise.allSettled(opened.map((entry) => entry.browser.close()));

    for (const result of closed) if (result.status === "rejected") failures.push(result.reason);
  }

  if (failures.length)
    throw new AggregateError(failures, "Development subscription failed: " + mode);
}

/** @typedef {typeof globalThis & { cssShell?: string[]; cssRouteEffects?: string[]; cssOutcomes?: { destination: string; values: { status: string; kind?: unknown; message?: string }[] }[]; cssRetainedShell?: Element | null; cssRetainedRoute?: Element | null; cssTimeOrigin?: number }} CssNavigationGlobals */

/**
 * @param {string} label
 * @returns {{ waitForRequest(): Promise<string>; hold(url: string): Promise<void>; release(): void; close(): void }}
 */
function requestGate(label) {
  /** @type {(url: string) => void} */
  let notify = () => {};
  /** @type {() => void} */
  let release = () => {};
  /** @type {Promise<void>} */
  const released = new Promise((resolve) => {
    release = resolve;
  });
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timeout;
  /** @type {Promise<string>} */
  const requested = new Promise((resolve) => {
    notify = resolve;
  });

  return {
    async waitForRequest() {
      try {
        /** @type {Promise<never>} */
        const expired = new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error(`No ${label} request`)), 30_000);
        });

        return await Promise.race([requested, expired]);
      } finally {
        clearTimeout(timeout);
      }
    },
    async hold(url) {
      clearTimeout(timeout);

      notify(url);

      await released;
    },
    release,
    close() {
      clearTimeout(timeout);

      release();
    },
  };
}

/** @param {Page} page @param {string} currentRoute */
async function assertReadyShell(page, currentRoute) {
  assert.equal(await page.locator("#layout-count").isVisible(), true);
  assert.equal(await page.locator("#layout-count").textContent(), "3");
  assert.equal(
    await page.locator("#layout-count").evaluate((node) => getComputedStyle(node).borderTopWidth),
    "5px",
  );
  assert.deepEqual(
    await page.evaluate(() => {
      const target = /** @type {CssNavigationGlobals} */ (globalThis);

      return {
        sameShell: document.querySelector("#layout-count") === target.cssRetainedShell,
        timeOrigin: performance.timeOrigin === target.cssTimeOrigin,
        effects: target.cssShell,
      };
    }),
    { sameShell: true, timeOrigin: true, effects: ["initialize", "connect"] },
  );
  assert.equal(new URL(page.url()).pathname, currentRoute);
}

async function runRouteCssNavigation() {
  for (const engine of [chromium, firefox, webkit]) {
    const browser = await engine.launch(browserLaunchOptions(engine.name()));
    const delayed = requestGate("delayed route CSS");
    const broken = requestGate("broken route CSS");

    try {
      const page = await browser.newPage();
      /** @type {string[]} */
      const errors = [];
      /** @type {Request[]} */
      const failedRequests = [];
      /** @type {Request | undefined} */
      let abortedRequest;
      /** @type {unknown[]} */
      const interceptionErrors = [];

      page.on("pageerror", (error) => errors.push(error.message));
      page.on("requestfailed", (request) => failedRequests.push(request));

      await page.route("**/*.css", async (route) => {
        try {
          const response = await route.fetch();
          const css = await response.text();

          assert.equal(response.status(), 200);

          if (css.includes("#delayed-route")) await delayed.hold(route.request().url());

          if (css.includes("#broken-route")) {
            await broken.hold(route.request().url());

            abortedRequest = route.request();

            await route.abort("failed");

            return;
          }

          await route.fulfill({ response });
        } catch (error) {
          interceptionErrors.push(error);

          await route.abort();
        }
      });

      await page.goto(applicationUrl);
      await page.waitForFunction(
        () =>
          document.querySelector("#nested-route") !== null &&
          /** @type {CssNavigationGlobals} */ (globalThis).cssRouteEffects?.join(",") ===
            "nested:connect",
      );

      for (let click = 0; click < 3; click++) await page.locator("#layout-count").click();

      await page.evaluate(() => {
        const target = /** @type {CssNavigationGlobals} */ (globalThis);

        target.cssRetainedShell = document.querySelector("#layout-count");
        target.cssRetainedRoute = document.querySelector("#nested-route");
        target.cssTimeOrigin = performance.timeOrigin;
      });

      await page.locator("#navigate-delayed").click();
      const delayedUrl = await delayed.waitForRequest();

      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
      await assertReadyShell(page, "/nested");

      assert.equal(await page.locator("#delayed-route").isVisible(), false);
      assert.equal(
        await page.evaluate(() =>
          /** @type {CssNavigationGlobals} */ (globalThis).cssRouteEffects?.includes(
            "delayed:connect",
          ),
        ),
        false,
      );
      assert.equal(await page.locator("#navigation-outcome").textContent(), "pending");

      delayed.release();

      await page.waitForFunction(
        () =>
          document.querySelector("#delayed-route") !== null &&
          document.querySelector("#navigation-outcome")?.textContent === "fulfilled:fulfilled",
      );
      await assertReadyShell(page, "/delayed");
      assert.equal(
        await page.evaluate(
          () =>
            /** @type {CssNavigationGlobals} */ (globalThis).cssRouteEffects?.filter(
              (event) => event === "delayed:connect",
            ).length,
        ),
        1,
      );
      assert.equal(
        await page.locator("#delayed-route").evaluate((node) => getComputedStyle(node).color),
        "rgb(20, 40, 210)",
      );
      assert.equal(
        await page.evaluate(
          (url) =>
            Array.from(document.head.querySelectorAll("link")).some(
              (link) =>
                link.href === url &&
                link.sheet !== null &&
                !link.disabled &&
                link.media !== "not all",
            ),
          delayedUrl,
        ),
        true,
      );

      await page.locator("#delayed-count").click();
      await page.locator("#delayed-count").click();
      await page.evaluate(() => {
        /** @type {CssNavigationGlobals} */ (globalThis).cssRetainedRoute =
          document.querySelector("#delayed-route");
      });

      const historyBefore = await page.evaluate(() => history.length);

      await page.locator("#navigate-broken").click();
      const brokenUrl = await broken.waitForRequest();

      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
      await assertReadyShell(page, "/delayed");
      assert.equal(await page.locator("#broken-route").isVisible(), false);

      assert.equal(
        await page.evaluate(() =>
          /** @type {CssNavigationGlobals} */ (globalThis).cssRouteEffects?.includes(
            "broken:connect",
          ),
        ),
        false,
      );

      const requestFailed = page.waitForEvent("requestfailed", {
        predicate: (request) => request.url() === brokenUrl,
      });

      void requestFailed.catch(() => {});

      broken.release();

      assert.equal(await requestFailed, abortedRequest);

      await page.waitForFunction(
        () => document.querySelector("#navigation-outcome")?.textContent === "rejected:rejected",
      );
      await assertReadyShell(page, "/delayed");

      assert.equal(await page.locator("#delayed-count").textContent(), "2");
      assert.equal(
        await page.locator("#delayed-route").evaluate((node) => getComputedStyle(node).color),
        "rgb(20, 40, 210)",
      );
      assert.equal(await page.locator("#broken-route").count(), 0);
      assert.equal(await page.evaluate(() => history.length), historyBefore);
      assert.equal(
        await page.evaluate(
          () =>
            document.querySelector("#delayed-route") ===
            /** @type {CssNavigationGlobals} */ (globalThis).cssRetainedRoute,
        ),
        true,
      );
      assert.equal(
        await page.evaluate(() =>
          /** @type {CssNavigationGlobals} */ (globalThis).cssRouteEffects?.includes(
            "broken:connect",
          ),
        ),
        false,
      );
      const rejected = await page.evaluate(() =>
        /** @type {CssNavigationGlobals} */ (globalThis).cssOutcomes?.at(-1),
      );

      assert.equal(rejected?.destination, "/broken");
      assert.equal(rejected?.values.length, 2);

      for (const value of rejected?.values ?? []) {
        assert.equal(value.status, "rejected");
        assert.equal(value.kind, "stylesheet-load");
        assert.match(value.message ?? "", /Stylesheet.*failed to load/u);
      }

      assert.equal(
        await page.evaluate(
          (url) =>
            Array.from(document.head.querySelectorAll("link")).filter((link) => link.href === url)
              .length,
          brokenUrl,
        ),
        0,
      );
      assert.ok(abortedRequest);

      await page.locator("#navigate-recovered").click();
      await page.waitForFunction(
        () =>
          document.querySelector("#recovered-route") !== null &&
          document.querySelector("#navigation-outcome")?.textContent === "fulfilled:fulfilled",
      );
      await assertReadyShell(page, "/recovered");
      assert.equal(
        await page.evaluate(
          () =>
            /** @type {CssNavigationGlobals} */ (globalThis).cssRouteEffects?.filter(
              (event) => event === "recovered:connect",
            ).length,
        ),
        1,
      );
      assert.equal(
        await page.evaluate(() =>
          /** @type {CssNavigationGlobals} */ (globalThis).cssRouteEffects?.includes(
            "broken:connect",
          ),
        ),
        false,
      );
      assert.equal(
        await page.locator("#recovered-route").evaluate((node) => getComputedStyle(node).color),
        "rgb(20, 150, 40)",
      );
      await page.locator("#layout-count").click();
      assert.equal(await page.locator("#layout-count").textContent(), "4");
      assert.deepEqual(failedRequests, [abortedRequest]);
      assert.deepEqual(errors, []);
      assert.deepEqual(interceptionErrors, []);

      console.log(engine.name() + " route CSS wait, failure and recovery verified");
    } finally {
      delayed.close();
      broken.close();

      await browser.close();
    }
  }
}
