import { browserLaunchOptions } from "../support/browser-launch.mjs";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, firefox, webkit } from "playwright";
import { appendFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { resolve } from "node:path";
import type { Router } from "../../packages/hesperia/src/routing/index.ts";
import { startBrowserDiagnostics } from "../tooling/fixtures/drivers/browser-diagnostics.mjs";
import { startProcessDiagnostics } from "../tooling/fixtures/drivers/process-diagnostics.mjs";
import { observeFetch } from "../tooling/server-diagnostics.ts";

let server: ReturnType<typeof Bun.serve>;
let serverDiagnostics: ReturnType<typeof startProcessDiagnostics> | undefined;

beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "browser.fixture.ts")],
    target: "browser",
    format: "esm",
  });

  if (!build.success)
    throw new AggregateError(build.logs, "Routing browser fixture did not bundle");

  const script = await build.outputs[0]!.text();

  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,

    fetch: observeFetch(
      (request: Request) => {
        if (new URL(request.url).pathname === "/entry.js")
          return new Response(script, { headers: { "content-type": "text/javascript" } });

        return new Response(
          '<!doctype html><title>routing</title><a id="next" href="/next"><span>Next</span></a><a id="probe" href="/probe">Probe</a><div id="route"></div><div id="scroll-space" style="height:2400px"></div><script type="module" src="/entry.js"></script>',
          { headers: { "content-type": "text/html" } },
        );
      },
      (kind, detail) => serverDiagnostics?.mark(kind, detail),
    ),
  });
});

afterAll(() => {
  server?.stop(true);
});

for (const engine of [chromium, firefox, webkit]) {
  for (const legacy of [false, true]) {
    test(`${engine.name()} ${legacy ? "legacy" : "native"}: fragment navigation preserves the page and restores presentation on Back`, async () => {
      const browser = await engine.launch(browserLaunchOptions(engine.name()));

      try {
        const page = await browser.newPage();

        if (legacy)
          await page.addInitScript(() => {
            Object.defineProperty(window, "navigation", { configurable: true, value: undefined });
          });

        await page.goto(`http://127.0.0.1:${server.port}/`);

        await page.waitForFunction(
          () => (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
        );

        const moved = await page.evaluate(async () => {
          const fixture = (
            window as unknown as { routingFixture: { router: Router; events: string[] } }
          ).routingFixture;
          const main = document.querySelector("main")!;
          const heading = document.createElement("h2");

          heading.id = "detail";
          heading.textContent = "Details";
          heading.style.marginTop = "1000px";

          main.append(heading);

          main.dataset.retained = "true";

          document.getElementById("route-focus")!.focus({ preventScroll: true });

          window.scrollTo(0, 120);

          const length = history.length;

          await fixture.router.navigate("/#detail", { history: "push" });

          return {
            sameNode: document.querySelector("main") === main,
            focused: document.activeElement === heading,
            scrolled: window.scrollY > 500,
            extraEntries: history.length - length,
            installs: fixture.events.filter((item) => item.startsWith("install:")),
          };
        });

        expect(moved).toStrictEqual({
          sameNode: true,
          focused: true,
          scrolled: true,
          extraEntries: 1,
          installs: ["install:/"],
        });

        await page.evaluate(async () => {
          const fixture = (window as unknown as { routingFixture: { router: Router } })
            .routingFixture;
          const heading = document.createElement("h2");

          heading.id = "other";
          heading.textContent = "Other details";
          heading.style.marginTop = "700px";

          document.querySelector("main")!.append(heading);

          document.getElementById("route-focus")!.focus({ preventScroll: true });

          window.scrollTo(0, 240);

          await fixture.router.navigate("/#other", { history: "push" });
        });

        await page.evaluate(() => {
          const fixture = (
            window as unknown as {
              routingFixture: {
                guardPending: boolean;
                guardStarted: boolean;
                hashSettled?: boolean;
              };
            }
          ).routingFixture;

          fixture.guardPending = true;
          fixture.guardStarted = false;
          fixture.hashSettled = false;

          window.addEventListener(
            "hashchange",
            () => {
              fixture.hashSettled = true;
            },
            { once: true },
          );

          history.back();
        });

        await page.waitForFunction(
          () =>
            (
              window as unknown as {
                routingFixture: { guardStarted: boolean };
              }
            ).routingFixture.guardStarted,
        );

        if (legacy)
          await page.waitForFunction(
            () =>
              (
                window as unknown as {
                  routingFixture: { hashSettled: boolean };
                }
              ).routingFixture.hashSettled,
          );

        await page.evaluate(() => {
          const fixture = (
            window as unknown as {
              routingFixture: { guardPending: boolean; releaseGuard: (allow: boolean) => void };
            }
          ).routingFixture;

          fixture.guardPending = false;

          fixture.releaseGuard(true);
        });

        await page
          .waitForFunction(
            () =>
              location.hash === "#detail" &&
              document.activeElement?.id === "route-focus" &&
              window.scrollY === 240,
            undefined,
            { timeout: 10_000 },
          )
          .catch(async (cause) => {
            const state = await page.evaluate(() => ({
              url: location.href,
              focus: document.activeElement?.id,
              scroll: window.scrollY,
              events: (window as unknown as { routingFixture: { events: string[] } }).routingFixture
                .events,
            }));

            throw new Error(`Fragment history restoration failed: ${JSON.stringify(state)}`, {
              cause,
            });
          });

        await page.evaluate(() => history.back());

        await page.waitForFunction(
          () =>
            location.hash === "" &&
            document.activeElement?.id === "route-focus" &&
            window.scrollY === 120,
          undefined,
          { timeout: 10_000 },
        );

        expect(await page.locator("main").getAttribute("data-retained")).toBe("true");
      } finally {
        await browser.close();
      }
    }, 30_000);
  }

  test(`${engine.name()}: history tracking preserves native calls and distinct entries during nested writes`, async () => {
    const browser = await engine.launch(browserLaunchOptions(engine.name()));

    try {
      const page = await browser.newPage();

      await page.goto(`http://127.0.0.1:${server.port}/`);

      await page.waitForFunction(
        () => (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
      );

      const result = await page.evaluate(() => {
        const before = { length: history.length, url: location.href };
        let conversions = 0;
        const url = {
          toString() {
            conversions++;
            return "/converted";
          },
        };
        let receiverError: string | undefined;

        try {
          Reflect.apply(history.pushState, {}, [null, "", url]);
        } catch (error) {
          receiverError = (error as Error).name;
        }

        const invalidReceiverConversions = conversions;
        let argumentError: string | undefined;

        try {
          Reflect.apply(history.pushState, history, [null]);
        } catch (error) {
          argumentError = (error as Error).name;
        }

        const preserved = history.length === before.length && location.href === before.url;

        Reflect.apply(history.pushState, history, [{ value: 1 }, "", url]);

        return {
          receiverError,
          argumentError,
          invalidReceiverConversions,
          preserved,
          conversions,
          path: location.pathname,
          extraEntries: history.length - before.length,
        };
      });

      expect(result).toStrictEqual({
        receiverError: "TypeError",
        argumentError: "TypeError",
        invalidReceiverConversions: 0,
        preserved: true,
        conversions: 1,
        path: "/converted",
        extraEntries: 1,
      });

      const nested = await page.evaluate(() => {
        type Entry = { trackerId: string; id: number; position: number };

        const nativeHistoryState = () => {
          let prototype = Object.getPrototypeOf(history) as object | null;

          while (prototype) {
            const getter = Object.getOwnPropertyDescriptor(prototype, "state")?.get;

            if (getter) return Reflect.apply(getter, history, []);

            prototype = Object.getPrototypeOf(prototype);
          }

          throw new Error("History has no native state getter");
        };

        let inner!: Entry;
        const length = history.length;

        history.pushState(
          {
            get value() {
              history.pushState({ inner: true }, "", "/inner");

              inner = (nativeHistoryState() as { __hesperiaHistory: Entry }).__hesperiaHistory;
              return "outer";
            },
          },
          "",
          "/outer",
        );

        const outer = (nativeHistoryState() as { __hesperiaHistory: Entry }).__hesperiaHistory;

        return {
          distinct: outer.trackerId !== inner.trackerId || outer.id !== inner.id,
          consecutive: outer.position === inner.position + 1,
          entries: history.length - length,
          path: location.pathname,
        };
      });

      expect(nested).toStrictEqual({
        distinct: true,
        consecutive: true,
        entries: 2,
        path: "/outer",
      });
    } finally {
      await browser.close();
    }
  }, 20_000);

  test(`${engine.name()}: direct history writes retain author state across router adoption and native traversal`, async () => {
    const mark = (phase: string) => console.info(`[direct-history:${engine.name()}] ${phase}`);

    mark("launch");

    const browser = await engine.launch(browserLaunchOptions(engine.name()));

    try {
      mark("new-page");

      const page = await browser.newPage();
      const errors: string[] = [];

      page.on("pageerror", (error) => errors.push(error.message));

      page.on("console", (message) => {
        const step = message.text();
        const phase =
          /^history:(?:push|replace|null|branch|back-one|back-two|forward|adopted|adopt-(?:direct|replace|null|branch|one|two|forward))$/;

        if (phase.test(step)) mark(step);
      });

      mark("goto");

      await page.goto(`http://127.0.0.1:${server.port}/`);

      mark("ready");

      await page.waitForFunction(
        () => (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
      );

      mark("writes");

      const writes = await page.evaluate(async () => {
        const fixture = (
          window as unknown as { routingFixture: { router: Router; events: string[] } }
        ).routingFixture;
        const length = history.length;
        const author = { selection: { tab: "details" } };

        console.debug("history:push");

        history.pushState(author, "", "/direct");

        author.selection.tab = "changed after push";
        const unchanged = document.querySelector("main")?.textContent;

        console.debug("history:adopt-direct");

        await fixture.router.navigate(location.href, { history: "none" });

        const pushed = fixture.router.state;

        console.debug("history:replace");

        history.replaceState(undefined, "", "/replaced");

        console.debug("history:adopt-replace");

        await fixture.router.navigate(location.href, { history: "none" });

        const replacedUndefined = fixture.router.state === undefined;

        console.debug("history:null");

        history.pushState(null, "", "/null");

        console.debug("history:adopt-null");

        await fixture.router.navigate(location.href, { history: "none" });

        const pushedNull = fixture.router.state === null;
        const beforeFailure = location.href;
        let cloneError: string | undefined;

        try {
          history.pushState(() => undefined, "", "/must-not-exist");
        } catch (error) {
          cloneError = (error as DOMException).name;
        }

        let originError: string | undefined;

        try {
          history.replaceState({ invalid: true }, "", "https://example.com/foreign");
        } catch (error) {
          originError = (error as DOMException).name;
        }

        return {
          unchanged,
          pushed,
          replacedUndefined,
          pushedNull,
          extraEntries: history.length - length,
          cloneError,
          originError,
          addressPreserved: location.href === beforeFailure,
          statePreserved: fixture.router.state === null,
          events: fixture.events,
        };
      });

      mark("writes-returned");

      expect(writes).toStrictEqual({
        unchanged: "/",
        pushed: { selection: { tab: "details" } },
        replacedUndefined: true,
        pushedNull: true,
        extraEntries: 2,
        cloneError: "DataCloneError",
        originError: "SecurityError",
        addressPreserved: true,
        statePreserved: true,
        events: ["install:/", "install:/direct", "install:/replaced", "install:/null"],
      });

      mark("traversal");

      const traversal = await page.evaluate(async () => {
        const { router } = (window as unknown as { routingFixture: { router: Router } })
          .routingFixture;

        const traverse = (delta: number) =>
          new Promise<void>((resolve) => {
            window.addEventListener("popstate", () => resolve(), { once: true });

            history.go(delta);
          });

        console.debug("history:back-one");

        await traverse(-1);

        console.debug("history:adopt-one");

        await router.navigate(location.href, { history: "none" });

        const replaced = { path: location.pathname, undefinedState: router.state === undefined };

        console.debug("history:branch");

        history.pushState({ branch: "new" }, "", "/branch");

        console.debug("history:adopt-branch");

        await router.navigate(location.href, { history: "none" });

        console.debug("history:back-two");

        await traverse(-1);

        console.debug("history:adopt-two");

        await router.navigate(location.href, { history: "none" });

        console.debug("history:forward");

        await traverse(1);

        console.debug("history:adopt-forward");

        await router.navigate(location.href, { history: "none" });

        console.debug("history:adopted");

        return { replaced, path: location.pathname, state: router.state };
      });

      mark("traversal-returned");

      expect(traversal).toStrictEqual({
        replaced: { path: "/replaced", undefinedState: true },
        path: "/branch",
        state: { branch: "new" },
      });

      expect(errors).toStrictEqual([]);
    } finally {
      mark("close");

      await browser.close();

      mark("closed");
    }
  }, 20_000);

  test(`${engine.name()}: native links navigate once and preserve modified/download/target/platform behavior`, async () => {
    const browser = await engine.launch(browserLaunchOptions(engine.name()));

    try {
      const page = await browser.newPage();

      await page.goto(`http://127.0.0.1:${server.port}/`);

      await page.waitForFunction(
        () => (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
      );

      const length = await page.evaluate(() => history.length);

      await page.locator("#next span").click();

      await page.waitForFunction(() => document.querySelector("main")?.textContent === "/next");

      expect(await page.evaluate(() => history.length)).toBe(length + 1);

      expect(await page.title()).toBe("/next");

      const outcomes = await page.evaluate(() => {
        const anchor = document.getElementById("probe")!;
        const prevented: boolean[] = [];

        const preserveNative = (event: MouseEvent) => {
          prevented.push(event.defaultPrevented);

          event.preventDefault();
        };

        document.addEventListener("click", preserveNative);

        const dispatch = (options: MouseEventInit = {}) =>
          anchor.dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              cancelable: true,
              composed: true,
              button: 0,
              ...options,
            }),
          );

        dispatch({ ctrlKey: true });

        dispatch({ metaKey: true });

        dispatch({ shiftKey: true });

        dispatch({ altKey: true });

        dispatch({ button: 1 });

        anchor.setAttribute("download", "file");

        dispatch();

        anchor.removeAttribute("download");

        anchor.setAttribute("target", "_blank");

        dispatch();

        anchor.removeAttribute("target");

        anchor.setAttribute("href", "https://example.com/");

        dispatch();

        anchor.setAttribute("href", "mailto:test@example.com");

        dispatch();

        anchor.setAttribute("href", "/probe");

        document.removeEventListener("click", preserveNative);

        return prevented;
      });

      expect(outcomes).toStrictEqual(Array(9).fill(false));

      expect(await page.locator("main").textContent()).toBe("/next");

      expect(
        await page.evaluate(() =>
          (
            window as unknown as { routingFixture: { events: string[] } }
          ).routingFixture.events.filter((event) => event.startsWith("install")),
        ),
      ).toStrictEqual(["install:/", "install:/next"]);
    } finally {
      await browser.close();
    }
  }, 20_000);

  test(`${engine.name()}: browser Back restores a route through the history adapter`, async () => {
    const browser = await engine.launch(browserLaunchOptions(engine.name()));

    try {
      const page = await browser.newPage();

      await page.goto(`http://127.0.0.1:${server.port}/`);

      await page.waitForFunction(
        () => (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
      );

      await page.evaluate(() => {
        const fixture = (
          window as unknown as {
            routingFixture: { beforeBackNode?: HTMLElement };
          }
        ).routingFixture;

        fixture.beforeBackNode = document.querySelector("main")!;

        document.querySelector<HTMLButtonElement>("#route-focus")!.focus();

        window.scrollTo(0, 640);
      });

      await page.waitForFunction(
        () => document.activeElement?.id === "route-focus" && window.scrollY >= 640,
      );

      await page.evaluate(async () => {
        const router = (window as unknown as { routingFixture: { router: Router } }).routingFixture
          .router;

        await router.navigate("/next", { history: "push" });
      });

      await page.waitForFunction(() => document.querySelector("main")?.textContent === "/next");

      await page.evaluate(() => history.back());

      await page.waitForFunction(() => document.querySelector("main")?.textContent === "/");

      expect(await page.evaluate(() => location.pathname)).toBe("/");

      expect(
        await page.evaluate(() => {
          const fixture = (
            window as unknown as {
              routingFixture: { beforeBackNode?: HTMLElement };
            }
          ).routingFixture;

          return {
            recreated: fixture.beforeBackNode !== document.querySelector("main"),
            focus: document.activeElement?.id,
            scrollY: window.scrollY,
          };
        }),
      ).toStrictEqual({ recreated: true, focus: "route-focus", scrollY: 640 });

      expect(
        await page.evaluate(
          () =>
            (window as unknown as { routingFixture: { router: Router } }).routingFixture.router
              .state,
        ),
      ).toStrictEqual({ entry: "root" });
    } finally {
      await browser.close();
    }
  }, 20_000);

  test(`${engine.name()}: native Back redirects without leaving the physical history entry behind`, async () => {
    const browser = await engine.launch(browserLaunchOptions(engine.name()));

    try {
      const page = await browser.newPage();

      await page.goto(`http://127.0.0.1:${server.port}/`);

      await page.waitForFunction(
        () => (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
      );

      await page.locator("#next").click();

      await page.waitForFunction(() => document.querySelector("main")?.textContent === "/next");

      const length = await page.evaluate(() => history.length);

      await page.evaluate(
        () =>
          ((
            window as unknown as { routingFixture: { redirectBack: boolean } }
          ).routingFixture.redirectBack = true),
      );

      await page.evaluate(() => history.back());

      await page.waitForFunction(
        () => document.querySelector("main")?.textContent === "/redirected",
      );

      await page.waitForURL("**/redirected");

      expect(await page.evaluate(() => location.pathname)).toBe("/redirected");

      expect(await page.evaluate(() => history.length)).toBe(length);

      expect(
        await page.evaluate(
          () =>
            (window as unknown as { routingFixture: { router: Router } }).routingFixture.router
              .state,
        ),
      ).toStrictEqual({ entry: "root" });
    } finally {
      await browser.close();
    }
  }, 20_000);

  test(`${engine.name()}: a Back veto restores the exact committed browser entry`, async () => {
    const browser = await engine.launch(browserLaunchOptions(engine.name()));

    try {
      const page = await browser.newPage();

      await page.goto(`http://127.0.0.1:${server.port}/`);

      await page.waitForFunction(
        () => (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
      );

      await page.locator("#next").click();

      await page.waitForFunction(() => document.querySelector("main")?.textContent === "/next");

      const guardVetoes = await page.evaluate(
        () =>
          (window as unknown as { routingFixture: { guardVetoes: number } }).routingFixture
            .guardVetoes,
      );

      await page.evaluate(
        () =>
          ((
            window as unknown as { routingFixture: { denyBack: boolean } }
          ).routingFixture.denyBack = true),
      );

      await page.evaluate(() => history.back());

      await page.waitForFunction(
        (before) =>
          (window as unknown as { routingFixture: { guardVetoes: number } }).routingFixture
            .guardVetoes > before,
        guardVetoes,
      );

      await page.waitForFunction(() => location.pathname === "/next");

      expect(await page.locator("main").textContent()).toBe("/next");
    } finally {
      await browser.close();
    }
  }, 20_000);

  test(`${engine.name()}: fallback Back keeps the outgoing native page during an async veto`, async () => {
    const browser = await engine.launch(browserLaunchOptions(engine.name()));

    try {
      const page = await browser.newPage();

      await page.addInitScript(() => {
        Object.defineProperty(window, "navigation", {
          configurable: true,
          value: undefined,
        });
      });

      await page.goto(`http://127.0.0.1:${server.port}/`);

      await page.waitForFunction(
        () => (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
      );

      await page.locator("#next").click();

      await page.waitForFunction(() => document.querySelector("main")?.textContent === "/next");

      const historyLength = await page.evaluate(() => history.length);

      await page.evaluate(() => {
        const fixture = (window as unknown as { routingFixture: { guardPending: boolean } })
          .routingFixture;

        fixture.guardPending = true;

        history.back();
      });

      await page.waitForFunction(
        () =>
          (window as unknown as { routingFixture: { guardStarted: boolean } }).routingFixture
            .guardStarted,
      );

      expect(
        await page.evaluate(() => {
          const fixture = window as unknown as {
            routingFixture: { lastNode?: Node };
          };

          return {
            sameNode: fixture.routingFixture.lastNode === document.querySelector("main"),
            text: document.querySelector("main")?.textContent,
          };
        }),
      ).toStrictEqual({ sameNode: true, text: "/next" });

      await page.evaluate(() => {
        const fixture = window as unknown as {
          routingFixture: { releaseGuard?: (decision: boolean) => void };
        };

        fixture.routingFixture.releaseGuard?.(false);
      });

      await page.waitForFunction(() => location.pathname === "/next");

      expect(await page.evaluate(() => history.length)).toBe(historyLength);

      expect(await page.locator("main").textContent()).toBe("/next");

      await page.evaluate(() => {
        const fixture = (window as unknown as { routingFixture: { guardPending: boolean } })
          .routingFixture;

        fixture.guardPending = false;

        history.back();
      });

      await page.waitForFunction(() => document.querySelector("main")?.textContent === "/");

      expect(
        await page.evaluate(
          () =>
            (window as unknown as { routingFixture: { router: Router } }).routingFixture.router
              .state,
        ),
      ).toStrictEqual({ entry: "root" });

      expect(await page.evaluate(() => history.length)).toBe(historyLength);
    } finally {
      await browser.close();
    }
  }, 20_000);

  const modes =
    engine.name() === "webkit" ? (["legacy"] as const) : (["native", "legacy"] as const);

  for (const mode of modes) {
    test(`${engine.name()} ${mode}: retained popstate projects author state once at delivery`, async () => {
      const browser = await engine.launch(browserLaunchOptions(engine.name()));

      try {
        const page = await browser.newPage();

        await page.addInitScript((legacy) => {
          if (legacy)
            Object.defineProperty(window, "navigation", { configurable: true, value: undefined });

          // This capture listener predates the routing fixture. It reads only
          // the first Back event, through the accessor installed by delivery.
          let first: PopStateEvent | undefined;
          let observed: unknown;

          window.addEventListener(
            "popstate",
            (event) => {
              if (!first && event.isTrusted && location.pathname === "/early") {
                first = event;

                observed = event.state;
              }
            },
            true,
          );

          // Save the browser accessor before the fixture installs the public projection.
          const getter = Object.getOwnPropertyDescriptor(PopStateEvent.prototype, "state")?.get;

          Object.assign(window, {
            beforeTracker(event: PopStateEvent, state: unknown) {
              return first === event && observed === state;
            },

            physicalEventState(event: PopStateEvent) {
              if (!getter) throw new Error("Missing native PopStateEvent.state getter");

              return Reflect.apply(getter, event, []);
            },
          });
        }, mode === "legacy");

        await page.goto(`http://127.0.0.1:${server.port}/`);

        await page.waitForFunction(
          () => (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
        );

        const selectedNativePath = await page.evaluate(() => {
          const candidate = window as unknown as {
            navigation?: {
              currentEntry?: unknown;
              addEventListener?: unknown;
              back?: unknown;
            };
            NavigateEvent?: { prototype?: { intercept?: unknown } };
            NavigationPrecommitController?: unknown;
          };

          return (
            candidate.navigation !== undefined &&
            typeof candidate.NavigateEvent?.prototype?.intercept === "function" &&
            typeof candidate.NavigationPrecommitController === "function" &&
            candidate.navigation.currentEntry !== undefined &&
            typeof candidate.navigation.addEventListener === "function" &&
            typeof candidate.navigation.back === "function"
          );
        });

        expect(selectedNativePath).toBe(mode === "native");

        await page.locator("#route-focus").click();

        const probe = await page.evaluateHandle(async () => {
          const { router } = (window as unknown as { routingFixture: { router: Router } })
            .routingFixture;
          const { physicalEventState, beforeTracker } = window as unknown as {
            physicalEventState(event: PopStateEvent): unknown;
            beforeTracker(event: PopStateEvent, state: unknown): boolean;
          };
          const nativeState = Object.getOwnPropertyDescriptor(History.prototype, "state")?.get;

          if (!nativeState) throw new Error("Missing native History.state getter");

          history.pushState({ tab: "late" }, "", "/late");

          history.pushState({ tab: "early" }, "", "/early");

          history.pushState({ tab: "nested" }, "", "/nested");

          // A genuine, valid same-URL envelope is itself the next author payload.
          const author: unknown = Reflect.apply(nativeState, history, []);

          history.replaceState(author, "", "/nested");

          const outer: unknown = Reflect.apply(nativeState, history, []);

          await router.navigate(location.href, { history: "none" });

          const events: PopStateEvent[] = [];
          const paths: string[] = [];
          let early: unknown;
          let atDelivery: unknown;
          let nested: unknown;
          let physical: unknown;

          window.addEventListener("popstate", (event) => {
            events.push(event);

            paths.push(location.pathname);

            if (events.length === 1) {
              physical = physicalEventState(event);

              early = event.state;

              atDelivery = structuredClone(early);
            }

            // The second Back event is deliberately untouched until both Forwards.
            if (events.length === 4) nested = event.state;
          });

          return {
            paths,

            read() {
              return {
                trusted: events.map((event) => event.isTrusted),
                paths,
                physical,
                atDelivery,
                priorCapture: beforeTracker(events[0]!, early),
                retained: events[0]!.state,
                same: events[0]!.state === early,
                late: events[1]!.state,
                nested,
                author,
                outer,
                current: history.state,
              };
            },
          };
        });

        const traverse = async (direction: "back" | "forward", path: string, count: number) => {
          await page.evaluate((method) => history[method](), direction);

          await page.waitForFunction(
            ({ probe, path, count }) =>
              probe.paths.length === count &&
              location.pathname === path &&
              document.querySelector("main")?.textContent === path,
            { probe, path, count },
          );
        };

        await traverse("back", "/early", 1);

        await traverse("back", "/late", 2);

        await traverse("forward", "/early", 3);

        await traverse("forward", "/nested", 4);

        const result = await probe.evaluate((stored) => stored.read());

        expect(result.trusted).toStrictEqual([true, true, true, true]);

        expect(result.paths).toStrictEqual(["/early", "/late", "/early", "/nested"]);

        expect(result.physical).toMatchObject({
          __hesperiaHistory: { version: 2, url: `http://127.0.0.1:${server.port}/early` },
          state: { tab: "early" },
        });

        expect(result.author).toMatchObject({
          __hesperiaHistory: { version: 2, url: `http://127.0.0.1:${server.port}/nested` },
          state: { tab: "nested" },
        });

        expect(result.atDelivery).toStrictEqual({ tab: "early" });

        expect(result.priorCapture).toBe(true);

        expect(result.retained).toStrictEqual({ tab: "early" });

        expect(result.same).toBe(true);

        expect(result.late).toStrictEqual({ tab: "late" });

        expect(result.outer).toMatchObject({ state: result.author });

        expect(result.current).toStrictEqual(result.author);

        expect(result.nested).toStrictEqual(result.author);

        const synthetic = await page.evaluate(() => {
          const { router } = (window as unknown as { routingFixture: { router: Router } })
            .routingFixture;
          const getter = Object.getOwnPropertyDescriptor(History.prototype, "state")?.get;

          if (!getter) throw new Error("Missing native History.state getter");

          const input = Reflect.apply(getter, history, []) as { state: unknown };
          const event = new PopStateEvent("popstate", { state: input });
          const before = event.state === input;
          const observed: unknown[] = [];

          router.dispose();

          window.addEventListener("popstate", (incoming) => {
            if (incoming === event) observed.push(incoming.state);
          });

          window.dispatchEvent(event);

          history.replaceState(input, "", "/moved");

          const retained = event.state === input.state;

          window.dispatchEvent(event);

          history.replaceState(null, "", "/nested");

          const refused = event.state === input;

          window.dispatchEvent(event);

          return {
            before,
            retained,
            refused,
            acceptedAgain: event.state === input.state,
            observations: observed.map((value) => value === input.state),
            count: observed.length,
            rejectedInput: observed[1] === input,
          };
        });

        expect(synthetic).toStrictEqual({
          before: true,
          retained: true,
          refused: true,
          acceptedAgain: true,
          observations: [true, false, true],
          count: 3,
          rejectedInput: true,
        });
      } finally {
        await browser.close();
      }
    }, 20_000);

    const actions = ["normalize", "stop", "replace", "copy", "update", "rename"] as const;

    for (const action of actions) {
      test(`${engine.name()} ${mode}: unread trusted Back after ${action} capture`, async () => {
        const browser = await engine.launch(browserLaunchOptions(engine.name()));

        try {
          const page = await browser.newPage();

          await page.addInitScript(
            ({ legacy, action }) => {
              if (legacy)
                Object.defineProperty(window, "navigation", {
                  configurable: true,
                  value: undefined,
                });

              const getter = Object.getOwnPropertyDescriptor(PopStateEvent.prototype, "state")?.get;
              const events: PopStateEvent[] = [];
              const paths: string[] = [];
              let copy: unknown;

              // Registered before application startup. Keep the Back event without
              // reading its state. Only the live History entry is read to normalize its URL.
              window.addEventListener(
                "popstate",
                (event) => {
                  if (!event.isTrusted) return;

                  if (!events.length && location.pathname === "/early") {
                    events.push(event);

                    paths.push(location.pathname + location.search);

                    if (action === "normalize")
                      history.replaceState(history.state, "", "/early?normalized=1");
                    else if (action === "stop") event.stopImmediatePropagation();
                    else if (action === "replace")
                      history.replaceState({ tab: "replacement" }, "", "/early?normalized=1");
                    else if (action === "copy")
                      History.prototype.replaceState.call(history, copy, "", "/early?normalized=1");
                    else {
                      history.replaceState(history.state, "", "/early?normalized=1");

                      paths.push(location.pathname + location.search);

                      if (action === "update") history.replaceState({ tab: "final" }, "");
                      else history.replaceState({ tab: "final" }, "", "/early?normalized=2");
                    }

                    paths.push(location.pathname + location.search);
                  } else if (events.length === 1 && location.pathname === "/away") {
                    events.push(event);
                  }
                },
                true,
              );

              Object.assign(window, {
                unreadBack: {
                  paths,
                  events,

                  prepare() {
                    if (action !== "copy") return;

                    // Author writes outside tracking can reuse the same identifiers.
                    // Neither matching IDs nor a trusted traversal proves the old URL.
                    const get = Object.getOwnPropertyDescriptor(History.prototype, "state")?.get;

                    if (!get) throw new Error("Missing native History.state getter");

                    const input = Reflect.apply(get, history, []) as {
                      __hesperiaHistory: { url: string };
                    };
                    const metadata = input.__hesperiaHistory;
                    const authored = {
                      ...input,
                      __hesperiaHistory: { ...metadata, url: location.href + "?authored=1" },
                    };

                    copy = {
                      state: { tab: "replacement" },
                      __hesperiaHistory: { ...metadata, url: location.href + "?normalized=1" },
                    };

                    History.prototype.replaceState.call(history, authored, "", location.href);
                  },

                  physical(event: PopStateEvent) {
                    if (!getter) throw new Error("Missing native PopStateEvent.state getter");

                    return Reflect.apply(getter, event, []);
                  },
                },
              });
            },
            { legacy: mode === "legacy", action },
          );

          await page.goto(`http://127.0.0.1:${server.port}/`);

          await page.waitForFunction(
            () =>
              (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
          );

          const selectedNativePath = await page.evaluate(() => {
            const candidate = window as unknown as {
              navigation?: {
                currentEntry?: unknown;
                addEventListener?: unknown;
                back?: unknown;
              };
              NavigateEvent?: { prototype?: { intercept?: unknown } };
              NavigationPrecommitController?: unknown;
            };

            return (
              candidate.navigation !== undefined &&
              typeof candidate.NavigateEvent?.prototype?.intercept === "function" &&
              typeof candidate.NavigationPrecommitController === "function" &&
              candidate.navigation.currentEntry !== undefined &&
              typeof candidate.navigation.addEventListener === "function" &&
              typeof candidate.navigation.back === "function"
            );
          });

          expect(selectedNativePath).toBe(mode === "native");

          await page.locator("#route-focus").click();

          const probe = await page.evaluateHandle(async () => {
            const { routingFixture, unreadBack } = window as unknown as {
              routingFixture: { router: Router };
              unreadBack: {
                prepare(): void;
                paths: string[];
                events: PopStateEvent[];
                physical(event: PopStateEvent): unknown;
              };
            };
            const { events, paths, physical } = unreadBack;
            let downstream = 0;
            let first: unknown;

            history.pushState({ tab: "early" }, "", "/early");

            unreadBack.prepare();

            history.pushState({ tab: "away" }, "", "/away");

            await routingFixture.router.navigate(location.href, { history: "none" });

            window.addEventListener(
              "popstate",
              (event) => {
                if (event === events[0]) downstream++;
              },
              true,
            );

            return {
              done(index: number) {
                const event = events[index];

                return event?.currentTarget === null && event.eventPhase === Event.NONE;
              },

              delayed() {
                const event = events[0]!;

                first = event.state;

                return {
                  trusted: event.isTrusted,
                  paths,
                  downstream,
                  raw: physical(event),
                  author: structuredClone(first),
                  current: history.state,
                };
              },

              retained() {
                return {
                  trusted: events.map((event) => event.isTrusted),
                  path: location.pathname,
                  current: history.state,
                  author: events[0]!.state,
                  same: events[0]!.state === first,
                };
              },
            };
          });

          await page.evaluate(() => history.back());

          await page.waitForFunction((probe) => probe.done(0), probe);

          const delayed = await probe.evaluate((stored) => stored.delayed());

          await page.evaluate(() => history.forward());

          await page.waitForFunction((probe) => probe.done(1), probe);

          const retained = await probe.evaluate((stored) => stored.retained());

          expect(delayed.trusted).toBe(true);

          if (action === "update" || action === "rename")
            expect(delayed.paths).toStrictEqual([
              "/early",
              "/early?normalized=1",
              action === "update" ? "/early?normalized=1" : "/early?normalized=2",
            ]);
          else
            expect(delayed.paths).toStrictEqual([
              "/early",
              action === "stop" ? "/early" : "/early?normalized=1",
            ]);

          expect(delayed.downstream).toBe(action === "stop" ? 0 : 1);

          expect(delayed.raw).toMatchObject({
            __hesperiaHistory: {
              version: 2,
              url: `http://127.0.0.1:${server.port}/early${action === "copy" ? "?authored=1" : ""}`,
            },
            state: { tab: "early" },
          });

          if (action === "update" || action === "rename")
            expect(delayed.current).toStrictEqual({ tab: "final" });
          else if (action === "replace" || action === "copy")
            expect(delayed.current).toStrictEqual({ tab: "replacement" });
          else expect(delayed.current).toStrictEqual({ tab: "early" });

          expect(retained.trusted).toStrictEqual([true, true]);

          expect(retained.path).toBe("/away");

          expect(retained.current).toStrictEqual({ tab: "away" });

          const expected = action === "copy" ? delayed.raw : { tab: "early" };

          expect([delayed.author, retained.author, retained.same]).toStrictEqual([
            expected,
            expected,
            true,
          ]);
        } finally {
          await browser.close();
        }
      }, 20_000);
    }

    test(`${engine.name()} ${mode}: popstate reuse across independent applications`, async () => {
      const browser = await engine.launch(browserLaunchOptions(engine.name()));

      try {
        const page = await browser.newPage();

        type Application = Window &
          typeof globalThis & {
            routingFixture: { ready: boolean; router: Router };
          };

        if (mode === "legacy")
          await page.addInitScript(() => {
            Object.defineProperty(window, "navigation", { configurable: true, value: undefined });
          });

        await page.goto(`http://127.0.0.1:${server.port}/`);

        await page.waitForFunction(() => (window as Application).routingFixture?.ready);

        await page.locator("#route-focus").click();

        const retained = await page.evaluateHandle(async () => {
          const { router } = (window as Application).routingFixture;
          const back: { event?: PopStateEvent; author?: unknown; active: boolean } = {
            active: false,
          };

          history.pushState({ tab: "early" }, "", "/early");

          history.pushState({ tab: "away" }, "", "/away");

          await router.navigate(location.href, { history: "none" });

          window.addEventListener(
            "popstate",
            (event) => {
              back.event = event;
              back.author = event.state;
              back.active =
                event.isTrusted &&
                event.currentTarget === window &&
                event.target === window &&
                event.eventPhase === Event.AT_TARGET;
            },
            { capture: true, once: true },
          );

          history.back();

          return back;
        });

        await page.waitForFunction(
          ({ event }) =>
            event?.currentTarget === null &&
            event.eventPhase === Event.NONE &&
            document.querySelector("main")?.textContent === "/early",
          retained,
        );

        const peerFrame = await page.evaluateHandle(() => {
          const frame = document.createElement("iframe");

          frame.src = "/early";

          document.body.append(frame);

          return frame;
        });

        await page.waitForFunction(
          (frame) => (frame.contentWindow as Application).routingFixture?.ready,
          peerFrame,
        );

        const result = await retained.evaluate(({ event, active, author }, frame) => {
          if (!event) throw new Error("Missing Back event");

          const peer = frame.contentWindow as Application;
          const local = (window as Application).routingFixture.router;
          const remote = peer.routingFixture.router;
          const blank = document.createElement("iframe");

          document.body.append(blank);

          const plain = blank.contentWindow as Window & typeof globalThis;
          const get = Object.getOwnPropertyDescriptor(plain.PopStateEvent.prototype, "state")?.get;

          if (!get || "routingFixture" in plain) throw new Error("Expected an untracked Window");

          const raw = Reflect.apply(get, event, []) as { state: unknown };
          const label = (value: unknown) =>
            value === raw ? "physical" : value === raw.state ? "author" : "unexpected";
          const move = (path: string) => {
            peer.history.replaceState({ tab: "peer" }, "", path);

            if (peer.location.href !== new URL(path, location.href).href)
              throw new Error("Unexpected receiving URL");
          };

          const deliver = (target: Window, input: PopStateEvent, unread = false) => {
            const during: string[] = [];
            const receive = (incoming: PopStateEvent) => {
              if (
                incoming !== input ||
                incoming.isTrusted ||
                incoming.target !== target ||
                incoming.currentTarget !== target ||
                incoming.eventPhase !== Event.AT_TARGET
              ) {
                during.push("unexpected");
                return;
              }

              during.push(unread ? "unread" : label(incoming.state));
            };

            target.addEventListener("popstate", receive, true);

            const returned = target.dispatchEvent(input);

            target.removeEventListener("popstate", receive, true);

            if (!returned || input.currentTarget !== null || input.eventPhase !== Event.NONE)
              throw new Error("Manual delivery did not finish");

            // Move before the first application read of this delivery.
            if (unread) move("/early");

            return { during, saved: label(input.state) };
          };

          const exercise = (input: PopStateEvent, first: Window) => {
            const match = deliver(first, input);

            move("/early?peer=1");

            const prior = label(input.state);
            const unread = deliver(peer, input, true);
            const again = deliver(peer, input);

            move("/early?peer=1");

            const mismatch = deliver(peer, input);
            const repeat = deliver(peer, input);
            const home = deliver(window, input);

            move("/early");

            return { match, prior, unread, again, mismatch, repeat, home };
          };

          try {
            move("/early");

            const control = new peer.PopStateEvent("popstate", { state: raw });
            const fresh = new PopStateEvent("popstate", { state: raw });
            const foreign = new plain.PopStateEvent("popstate", { state: raw });
            const fixed = Object.preventExtensions(new PopStateEvent("popstate", { state: raw }));
            const custom = new plain.PopStateEvent("popstate", { state: raw });
            let reads = 0;

            Object.setPrototypeOf(
              custom,
              Object.create(plain.PopStateEvent.prototype, {
                state: {
                  get() {
                    reads++;
                    return raw;
                  },
                },
              }),
            );

            peer.dispatchEvent(custom);

            const untouched = reads;

            return {
              independent: local.constructor !== remote.constructor,
              back: { active, author, saved: event.state === author && author === raw.state, raw },
              before: [label(control.state), label(fresh.state), label(foreign.state)],
              control: deliver(peer, control),
              retained: exercise(event, peer),
              synthetic: exercise(fresh, peer),
              untracked: exercise(foreign, window),
              fixed: exercise(fixed, peer),
              custom: deliver(peer, custom),
              untouched,
              reads,
              shadowed: Object.hasOwn(custom, "state"),
            };
          } finally {
            remote.dispose();

            local.dispose();
          }
        }, peerFrame);

        const author = { during: ["author"], saved: "author" };
        const physical = { during: ["physical"], saved: "physical" };
        const expected = {
          match: author,
          prior: "author",
          unread: { during: ["unread"], saved: "physical" },
          again: author,
          mismatch: physical,
          repeat: physical,
          home: author,
        };

        expect(result.independent).toBe(true);

        expect(result.back).toMatchObject({
          active: true,
          author: { tab: "early" },
          saved: true,
          raw: {
            __hesperiaHistory: { version: 2, url: `http://127.0.0.1:${server.port}/early` },
            state: { tab: "early" },
          },
        });

        expect(result.before).toStrictEqual(["physical", "physical", "physical"]);

        expect(result.control).toStrictEqual(author);

        const { retained: back, synthetic, untracked } = result;

        expect({ back, synthetic, untracked }).toStrictEqual({
          back: expected,
          synthetic: expected,
          untracked: expected,
        });

        expect(result.fixed).toStrictEqual(expected);
        expect(result.custom).toStrictEqual(physical);
        expect(result.untouched).toBe(0);
        expect(result.reads).toBe(2);
        expect(result.shadowed).toBe(false);

        const handoff = await peerFrame.evaluate(async (frame) => {
          const peer = frame.contentWindow as Application;
          const Local = (window as Application).routingFixture.router.constructor as typeof Router;
          const Remote = peer.routingFixture.router.constructor as typeof Router;
          const native = Object.getOwnPropertyDescriptor(peer.History.prototype, "state")?.get;
          const push = peer.history.pushState;
          const replace = peer.history.replaceState;
          const stop = peer.PopStateEvent.prototype.stopImmediatePropagation;

          if (!native) throw new Error("Missing native History.state getter");

          const open = (Constructor: typeof Router) =>
            new Constructor({
              window: peer,

              resolve() {
                throw new Error("Unexpected route resolution");
              },
            });

          const router = open(Local);
          const tracked = peer.history.pushState;
          const joined = open(Remote);
          const shared = tracked !== push && peer.history.pushState === tracked;

          joined.dispose();

          const retained = peer.history.pushState === tracked;
          const move = (path: string) => peer.history.replaceState({ tab: path }, "", path);

          try {
            move("/early");

            const physical: unknown = Reflect.apply(native, peer.history, []);
            const author = peer.history.state;
            const first = new peer.PopStateEvent("popstate", { state: physical });
            const second = new peer.PopStateEvent("popstate", { state: physical });

            const deliver = (event: PopStateEvent, expected: unknown) => {
              let observed = false;

              peer.addEventListener(
                "popstate",
                (received) => {
                  observed = received === event && received.state === expected;
                },
                { once: true, capture: true },
              );

              peer.dispatchEvent(event);

              return observed && event.state === expected;
            };

            const match = deliver(first, author);

            move("/other");

            const refuse = deliver(first, physical);
            const mismatch = deliver(second, physical);

            move("/early");

            const accept = deliver(second, author);

            peer.history.pushState({ tab: "nested" }, "", "/nested");

            const inner: unknown = Reflect.apply(native, peer.history, []);

            peer.history.replaceState(inner, "", "/nested");
            peer.history.pushState({ tab: "away" }, "", "/away");

            const back = new Promise<PopStateEvent>((resolve) =>
              peer.addEventListener("popstate", resolve, { once: true, capture: true }),
            );

            peer.history.back();

            const incoming = await back;
            const value: unknown = incoming.state;

            router.dispose();

            return {
              shared,
              retained,
              wrapped: physical !== author,
              deliveries: [match, refuse, mismatch, accept],
              trusted: incoming.isTrusted,
              url: peer.location.pathname,
              current: peer.history.state,
              value,
              saved: incoming.state === value,
              released:
                peer.history.pushState === push &&
                peer.history.replaceState === replace &&
                peer.PopStateEvent.prototype.stopImmediatePropagation === stop,
            };
          } finally {
            router.dispose();
          }
        });

        const nested = {
          __hesperiaHistory: { version: 2, url: `http://127.0.0.1:${server.port}/nested` },
          state: { tab: "nested" },
        };

        expect(handoff).toMatchObject({
          shared: true,
          retained: true,
          wrapped: true,
          deliveries: [true, true, true, true],
          trusted: true,
          url: "/nested",
          current: nested,
          value: nested,
          saved: true,
          released: true,
        });
      } finally {
        await browser.close();
      }
    }, 20_000);

    test(`${engine.name()} ${mode}: stopped popstate crosses two receivers`, async () => {
      const browser = await engine.launch(browserLaunchOptions(engine.name()));

      try {
        const page = await browser.newPage();

        await page.addInitScript((legacy) => {
          if (legacy)
            Object.defineProperty(window, "navigation", { configurable: true, value: undefined });
        }, mode === "legacy");

        await page.route("**/delivery/*", (route) =>
          route.fulfill({ contentType: "text/html", body: "<!doctype html><title>owner</title>" }),
        );

        await page.goto(`http://127.0.0.1:${server.port}/`);

        await page.waitForFunction(
          () => (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
        );

        const result = await page.evaluate(async () => {
          const { routingFixture } = window as unknown as { routingFixture: { router: Router } };
          const Constructor = routingFixture.router.constructor as typeof Router;

          // Each receiver starts with a separate, script-free same-origin realm.
          const owner = async (path: string) => {
            const frame = document.createElement("iframe");

            frame.src = path;

            const loaded = new Promise<void>((resolve) => {
              frame.addEventListener("load", () => resolve(), { once: true });
            });

            document.body.append(frame);

            await loaded;

            const target = frame.contentWindow;

            if (!target || "routingFixture" in target || target.location.pathname !== path)
              throw new Error("Expected a clean receiving Window");

            return target as Window & typeof globalThis;
          };

          const track = (target: Window) =>
            new Constructor({
              window: target,

              resolve() {
                throw new Error("No route should render during synthetic delivery");
              },
            });

          const deliver = async (copy?: { state: unknown }) => {
            const first = await owner("/delivery/first");
            const second = await owner("/delivery/second");
            const native = Object.getOwnPropertyDescriptor(first.History.prototype, "state")?.get;

            if (!native) throw new Error("Missing native History state");

            let suppress = true;
            let active: PopStateEvent;
            let callbacks: string[] = [];

            const receiver = (incoming: PopStateEvent) => {
              if (
                incoming !== active ||
                incoming.isTrusted ||
                incoming.currentTarget !== incoming.target
              )
                return "unexpected";

              if (incoming.currentTarget === first) return "first";
              if (incoming.currentTarget === second) return "second";

              return "unexpected";
            };

            first.addEventListener(
              "popstate",
              (event) => {
                callbacks.push(`${receiver(event)}:early`);

                if (suppress) event.stopImmediatePropagation();
              },
              true,
            );

            const left = copy ? undefined : track(first);
            const right = copy ? undefined : track(second);
            const exercise = () => {
              first.history.replaceState(copy ?? { tab: "author" }, "", "/entry");

              second.history.replaceState({ tab: "peer" }, "", "/other");

              const entry = Reflect.apply(native, first.history, []) as { state: unknown };
              const original = copy ?? entry;

              const identify = (value: unknown) => {
                if (value === original) return "physical";
                if (value === original.state) return "author";

                return "unexpected";
              };

              const receive = (incoming: PopStateEvent) => {
                callbacks.push(`${receiver(incoming)}:${identify(incoming.state)}`);
              };

              first.addEventListener("popstate", receive);

              second.addEventListener("popstate", receive);

              const dispatch = (target: Window, event: PopStateEvent) => {
                active = event;
                callbacks = [];

                const returned = target.dispatchEvent(event);

                return { returned, callbacks, state: identify(event.state) };
              };

              const traverse = (event: PopStateEvent) => [
                dispatch(first, event),
                dispatch(second, event),
                dispatch(first, event),
              ];

              const retained = new first.PopStateEvent("popstate", { state: original });
              const stopped = dispatch(first, retained);

              suppress = false;

              const replay = traverse(retained);
              const fresh = new first.PopStateEvent("popstate", { state: original });
              const independent = traverse(fresh);

              return {
                entry,
                original,
                trace: { distinct: fresh !== retained, stopped, replay, independent },
                after: () => [identify(retained.state), identify(fresh.state)],
              };
            };

            try {
              return exercise();
            } finally {
              right?.dispose();

              left?.dispose();
            }
          };

          const tracked = await deliver();

          // Replay the same physical object in two fresh, untracked Windows.
          const plain = await deliver(tracked.original);
          const report = ({ trace, after }: typeof tracked) => ({
            ...trace,
            disposed: after(),
          });

          return {
            tracked: report(tracked),
            plain: report(plain),
            sameInput: plain.original === tracked.original,
            entry: tracked.entry,
            copy: plain.entry,
          };
        });

        const { plain, tracked } = result;

        console.info(
          `[popstate pair ${engine.name()} ${mode}]`,
          JSON.stringify({ plain, tracked, sameInput: result.sameInput }),
        );

        expect(result.sameInput).toBe(true);

        expect(result.copy).toStrictEqual(result.entry);

        expect(result.entry).toMatchObject({
          __hesperiaHistory: { version: 2, url: `http://127.0.0.1:${server.port}/entry` },
          state: { tab: "author" },
        });

        const stopped = { returned: true, callbacks: ["first:early"], state: "physical" };
        const deliveries = (state: string) => [
          { returned: true, callbacks: ["first:early", `first:${state}`], state },
          { returned: true, callbacks: ["second:physical"], state: "physical" },
          { returned: true, callbacks: ["first:early", `first:${state}`], state },
        ];

        // Direct Window dispatch can keep an immediate stop on that object.
        // The untracked pair alone selects the profile. Require the entire
        // sequence on both sides and a fully delivered independent event.
        const silent = plain.replay.every((step) => step.callbacks.length === 0);
        const skipped = { returned: true, callbacks: [], state: "physical" };
        const expected = (state: string) => ({
          distinct: true,
          stopped,
          replay: silent ? [skipped, skipped, skipped] : deliveries(state),
          independent: deliveries(state),
          disposed: [silent ? "physical" : state, state],
        });

        expect(plain).toStrictEqual(expected("physical"));

        expect(tracked).toStrictEqual(expected("author"));
      } finally {
        await browser.close();
      }
    }, 20_000);

    test(`${engine.name()} ${mode}: native Back identity on first read after push`, async () => {
      const browser = await engine.launch(browserLaunchOptions(engine.name()));

      try {
        const page = await browser.newPage();

        // No routing code, projected accessor or tracked write can touch this event.
        await page.route("**/entry.js", (route) =>
          route.fulfill({ contentType: "text/javascript", body: "" }),
        );

        if (mode === "legacy")
          await page.addInitScript(() => {
            Object.defineProperty(window, "navigation", { configurable: true, value: undefined });
          });

        await page.goto(`http://127.0.0.1:${server.port}/`);

        await page.locator("#probe").click();

        const result = await page.evaluate(() => {
          const get = Object.getOwnPropertyDescriptor(PopStateEvent.prototype, "state")?.get;

          if (!get) throw new Error("Missing native PopStateEvent getter");

          history.pushState({ tab: "early" }, "", "/early");

          history.pushState({ tab: "away" }, "", "/away");

          return new Promise<{
            trusted: boolean;
            receiving: boolean;
            current: boolean;
            before: string;
            after: string;
            physical: unknown;
            delayed: unknown;
            identical: boolean;
          }>((resolve) => {
            window.addEventListener(
              "popstate",
              (event) => {
                const before = location.pathname;
                const physical = history.state;
                const current = Reflect.get(window, "event") === event;

                history.pushState({ tab: "new" }, "", "/new");

                const delayed: unknown = Reflect.apply(get, event, []);

                resolve({
                  trusted: event.isTrusted,
                  receiving: event.currentTarget === window && event.target === window,
                  current,
                  before,
                  after: location.pathname,
                  physical,
                  delayed,
                  identical: delayed === physical,
                });
              },
              { capture: true, once: true },
            );

            history.back();
          });
        });

        // Native object sharing is an observation, not a browser API guarantee.
        console.info(`[native Back ${engine.name()} ${mode}]`, {
          current: result.current,
          identical: result.identical,
        });

        expect(result.trusted).toBe(true);

        expect(result.receiving).toBe(true);

        expect(result.before).toBe("/early");

        expect(result.after).toBe("/new");

        expect(result.physical).toStrictEqual({ tab: "early" });

        expect(result.delayed).toStrictEqual({ tab: "early" });
      } finally {
        await browser.close();
      }
    }, 20_000);

    for (const kind of ["bound", "proxy"] as const) {
      test(`${engine.name()} ${mode}: pre-start ${kind} event getter stays idle`, async () => {
        const mark = (phase: string) =>
          console.info(`[event-getter:${engine.name()} ${mode} ${kind}] ${phase}`);

        mark("launch");

        const browser = await engine.launch(browserLaunchOptions(engine.name()));

        try {
          mark("new-page");

          const page = await browser.newPage();

          mark("init");

          await page.addInitScript(
            ({ legacy, kind }) => {
              if (legacy)
                Object.defineProperty(window, "navigation", {
                  configurable: true,
                  value: undefined,
                });

              const push = history.pushState;
              let calls = 0;

              function applicationGetter() {
                calls++;
                throw new Error("Unexpected pre-start getter");
              }

              const get =
                kind === "bound"
                  ? applicationGetter.bind(window)
                  : new Proxy(applicationGetter, {});

              Object.defineProperty(get, "name", { value: "get event" });

              Object.defineProperty(window, "event", {
                configurable: true,
                enumerable: true,
                get,
              });

              Object.assign(window, {
                checkWrite() {
                  if (history.pushState === push) throw new Error("Missing tracked push");

                  history.pushState({ tab: "new" }, "", "/new");

                  return {
                    calls,
                    intact: Object.getOwnPropertyDescriptor(window, "event")?.get === get,
                    path: location.pathname,
                    current: history.state,
                  };
                },
              });
            },
            { legacy: mode === "legacy", kind },
          );

          mark("goto");

          await page.goto(`http://127.0.0.1:${server.port}/`);

          mark("ready");

          await page.waitForFunction(
            () =>
              (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
          );

          mark("write");

          const result = await page.evaluate(() =>
            (window as unknown as { checkWrite(): unknown }).checkWrite(),
          );

          mark("result");

          expect(result).toStrictEqual({
            calls: 0,
            intact: true,
            path: "/new",
            current: { tab: "new" },
          });
        } finally {
          mark("close");

          await browser.close();

          mark("closed");
        }
      }, 20_000);
    }

    const departures = [
      ["absent", "unread"],
      ["shadowed", "unread"],
      ["reassigned", "unread"],
      ["nested", "unread"],
      ["nested", "read-first"],
      ["nested", "tracker-first"],
      ["wrong-url", "unread"],
      ["wrong-url", "direct"],
      ["absent", "read-first"],
      ["absent", "tracker-first"],
      ["shadowed", "read-first"],
      ["shadowed", "tracker-first"],
      ["reassigned", "read-first"],
      ["reassigned", "tracker-first"],
      ["absent", "ordinary"],
      ["regular", "ordinary"],
      ["nested", "ordinary"],
      ["nested", "ordinary-read-first"],
      ["nested", "ordinary-tracker-first"],
      ["absent", "ordinary-read-first"],
      ["absent", "ordinary-tracker-first"],
      ["shadowed", "ordinary"],
      ["reassigned", "ordinary"],
      // The /early copy arrives at /wrong. Only the subsequent push matches its URL.
      ["wrong-url", "direct", "/early"],
      ["wrong-url", "read-first", "/early"],
      ["wrong-url", "tracker-first", "/early"],
      ["wrong-url", "direct", "/early", "replace"],
      ["wrong-url", "ordinary", "/early", "replace"],
      ["wrong-url", "direct", "/early", "replace-stop"],
      ["wrong-url", "ordinary", "/early", "replace-stop"],
      ["wrong-url", "direct", "/early", "replace", true],
      ["wrong-url", "ordinary", "/early", "replace", true],
      ["wrong-url", "direct", "/early", "replace-stop", true],
      ["wrong-url", "ordinary", "/early", "replace-stop", true],
      ["wrong-url", "read-first", "/early", "replace", true],
      ["wrong-url", "tracker-first", "/early", "replace", true],
      ["regular", "direct", "/new", "replace-push"],
      ["regular", "ordinary", "/new", "replace-push"],
      ["regular", "direct", "/new", "replace-push", true],
      ["regular", "ordinary", "/new", "replace-push", true],
      ["regular", "read-first", "/new", "replace-push", true],
      ["regular", "tracker-first", "/new", "replace-push", true],
      ["wrong-url", "direct", "/early", "wrong-replace"],
      ["wrong-url", "ordinary", "/early", "wrong-replace"],
      ["wrong-url", "direct", "/early", "wrong-replace", true],
      ["wrong-url", "ordinary", "/early", "wrong-replace", true],
      ["wrong-url", "direct", "/early", "wrong-replace-stop", true],
      ["wrong-url", "direct", "/early", "wrong-replace-same", true],
      ["wrong-url", "direct", "/early", "wrong-replace-push"],
      ["wrong-url", "ordinary", "/early", "wrong-replace-push"],
      ["wrong-url", "direct", "/early", "replace-collision", true],
    ] as const;

    type PhysicalEntry = {
      state: unknown;
      __hesperiaHistory: { trackerId: string; id: number; position: number };
    };

    type ReplacementVisit = {
      path: string;
      value: unknown;
      current: unknown;
      physical: PhysicalEntry;
      trusted: boolean;
      separate: boolean;
      projected: boolean;
      originalRaw: boolean;
    };

    for (const [source, order, destination = "/new", operation, masked = false] of departures) {
      let label: string = source;

      if (order !== "unread") label = source === "nested" ? order : `${source} ${order}`;

      if (destination === "/early") label += " to /early";

      if (operation) label = `write order ${operation} ${order} ${masked ? "masked" : "native"}`;

      const nested =
        !operation && (source === "nested" || (source === "wrong-url" && order !== "direct"));
      const stopped = operation === "replace-stop" || operation === "wrong-replace-stop";
      const revisit = source === "wrong-url" && operation !== undefined;
      const collision = operation === "replace-collision";
      const probeEvent = source === "regular" || source === "nested" || destination === "/early";
      const ordinary = order.startsWith("ordinary");
      const readFirst = order.endsWith("read-first");
      const trackerFirst = order.endsWith("tracker-first");

      test(`${engine.name()} ${mode}: Back departure fallback (${label})`, async () => {
        const phaseLabel =
          process.platform === "win32" && engine === firefox && mode === "native"
            ? `[departure phase firefox native ${label}]`
            : undefined;

        let phase = "launch";

        const markPhase = (next: string, previous?: string) => {
          phase = next;

          if (phaseLabel)
            console.info(`${phaseLabel} ${next}${previous ? ` after ${previous}` : ""}`);
        };

        markPhase("launch");

        const browser = await engine.launch(browserLaunchOptions(engine.name()));

        try {
          markPhase("page-init");

          const page = await browser.newPage();

          await page.addInitScript(
            ({ legacy, source, order, destination, nested, probeEvent, operation, masked }) => {
              if (legacy)
                Object.defineProperty(window, "navigation", {
                  configurable: true,
                  value: undefined,
                });

              const live = Object.getOwnPropertyDescriptor(History.prototype, "state")?.get;
              const raw = Object.getOwnPropertyDescriptor(PopStateEvent.prototype, "state")?.get;

              if (!raw || !live) throw new Error("Missing browser History getters");

              if (source === "absent" || masked)
                Object.defineProperty(window, "event", { configurable: true, value: undefined });

              let calls = 0;
              let departing: unknown;
              let retained: PopStateEvent | undefined;
              let first: unknown;
              let copy: unknown;
              let ambient: string | undefined;
              let outer: boolean | undefined;
              let normalized: { path: string; state: unknown } | undefined;
              const downstream: unknown[] = [];

              const traces = new WeakMap<PopStateEvent, string[]>();

              // These two Window capture listeners bracket the real tracker.
              // Never read the event payload or change registration in flight.
              const mark = (event: PopStateEvent, step: string) => {
                if (!event.isTrusted || event.currentTarget !== window || event.target !== window)
                  return;

                const trace = traces.get(event) ?? [];

                trace.push(`${step}:${location.pathname}`);

                traces.set(event, trace);
              };

              if (source === "wrong-url" && location.pathname === "/early") {
                // Reload a genuine tracked entry. Move its bytes to the wrong
                // URL and leave it behind before this document starts tracking.
                copy = Reflect.apply(live, history, []);

                History.prototype.replaceState.call(history, copy, "", "/wrong");

                History.prototype.pushState.call(history, null, "", "/away");
              }

              const receive = (event: PopStateEvent) => {
                const expected = source === "wrong-url" ? "/wrong" : "/early";

                if (retained || !event.isTrusted || location.pathname !== expected) return;

                retained = event;
                mark(event, "listen");
                departing = Reflect.apply(live, history, []);

                if (order.endsWith("read-first")) first = event.state;

                const original = Object.getOwnPropertyDescriptor(window, "event");

                if (source === "shadowed")
                  Object.defineProperty(window, "event", {
                    configurable: true,

                    get() {
                      calls++;
                      throw new Error("Unexpected application getter");
                    },
                  });

                if (source === "reassigned")
                  Object.defineProperty(window, "event", {
                    configurable: true,
                    value: new PopStateEvent("popstate", { state: departing }),
                  });

                const move = () => {
                  if (probeEvent) {
                    const active = Reflect.get(window, "event") as Event | undefined;

                    ambient = active?.type;
                    outer = active === event;
                  }

                  mark(event, "write");

                  if (operation === "replace-push") {
                    history.replaceState({ tab: "replacement" }, "", "/early?normalized=1");

                    normalized = {
                      path: location.pathname + location.search,
                      state: history.state,
                    };
                  }

                  if (operation?.startsWith("wrong-replace")) {
                    history.replaceState({ tab: "replacement" }, "", "/middle");

                    normalized = { path: location.pathname, state: history.state };

                    mark(event, "intermediate");

                    if (operation === "wrong-replace-same") {
                      history.replaceState({ tab: "same URL" }, "", "/middle");
                      mark(event, "same");
                    }
                  }

                  if (
                    operation === "replace" ||
                    operation === "replace-stop" ||
                    operation === "replace-collision" ||
                    operation === "wrong-replace" ||
                    operation === "wrong-replace-stop" ||
                    operation === "wrong-replace-same"
                  )
                    history.replaceState({ tab: "new" }, "", destination);
                  else history.pushState({ tab: "new" }, "", destination);

                  mark(event, "moved");
                };

                if (nested) {
                  window.addEventListener("nested-write", move, { once: true });

                  window.dispatchEvent(new Event("nested-write"));
                } else move();

                if (operation === "replace-stop" || operation === "wrong-replace-stop")
                  event.stopImmediatePropagation();

                if (source === "shadowed" || source === "reassigned") {
                  if (original) Object.defineProperty(window, "event", original);
                  else Reflect.deleteProperty(window, "event");
                }
              };

              const listen = () =>
                window.addEventListener("popstate", receive, !order.startsWith("ordinary"));

              if (!order.endsWith("tracker-first")) listen();

              window.addEventListener("popstate", (event) => mark(event, "before"), true);

              Object.assign(window, {
                listenAfterTracking() {
                  window.addEventListener("popstate", (event) => mark(event, "after"), true);

                  if (order.endsWith("tracker-first")) listen();

                  if (operation)
                    window.addEventListener("popstate", (event) => {
                      if (event === retained) downstream.push(event.state);
                    });
                },

                departed: () => retained?.currentTarget === null,

                revisitReplacement() {
                  if (!retained) throw new Error("Back was not delivered");

                  const original = retained;
                  const originalValue: unknown = original.state;

                  if (operation !== "wrong-replace-push")
                    history.pushState({ tab: "away again" }, "", "/visit-away");

                  return new Promise<ReplacementVisit>((resolve) => {
                    window.addEventListener(
                      "popstate",
                      (event) => {
                        const physical = Reflect.apply(raw, event, []) as PhysicalEntry;
                        const value: unknown = event.state;

                        resolve({
                          path: location.pathname,
                          value,
                          current: history.state,
                          physical,
                          trusted: event.isTrusted,
                          separate: event !== original,
                          projected: value === physical.state,
                          originalRaw:
                            original.state === originalValue &&
                            original.state === Reflect.apply(raw, original, []),
                        });
                      },
                      { once: true },
                    );

                    history.back();
                  });
                },

                observeDeparture() {
                  if (!retained) throw new Error("Back was not delivered");

                  const physical: unknown = Reflect.apply(raw, retained, []);

                  const keptState: unknown = retained.state;

                  return {
                    trusted: retained.isTrusted,
                    normalized,
                    downstream: downstream.length,
                    sameDownstream: downstream.length === 1 && downstream[0] === keptState,
                    stable: keptState === retained.state,
                    trace: traces.get(retained) ?? [],
                    ambient,
                    outer,
                    path: location.pathname,
                    current: history.state,
                    calls,
                    physical,
                    copy,
                    first,
                    kept: first === retained.state,
                    shared: physical === departing,
                    projected: retained.state === (physical as { state: unknown }).state,
                    unchanged: retained.state === physical,
                  };
                },
              });
            },
            {
              legacy: mode === "legacy",
              source,
              order,
              destination,
              nested,
              probeEvent,
              operation,
              masked,
            },
          );

          markPhase("initial-load");

          await page.goto(`http://127.0.0.1:${server.port}/`);

          markPhase("fixture-ready-wait");

          await page.waitForFunction(
            () =>
              (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
          );

          if (source === "wrong-url" && !collision)
            await page.evaluate(() => history.replaceState({ tab: "early" }, "", "/early"));

          const allocations = collision
            ? await page.evaluate(() => {
                const live = Object.getOwnPropertyDescriptor(History.prototype, "state")?.get;

                if (!live) throw new Error("Missing browser History getter");

                history.replaceState({ tab: "away" }, "", "/away");

                const baseline = Reflect.apply(live, history, []) as PhysicalEntry;

                // Allocate a later position-zero entry with the same tracker.
                History.prototype.pushState.call(history, null, "", "/early");

                history.replaceState({ tab: "early" }, "", "/early");

                const rejected = Reflect.apply(live, history, []) as PhysicalEntry;

                History.prototype.replaceState.call(history, rejected, "", "/wrong");

                // The reload adopts the original lower ID and leaves the
                // untouched later record at the wrong URL one Back away.
                History.prototype.pushState.call(history, baseline, "", "/away");

                return { baseline, rejected };
              })
            : undefined;

          if (source === "wrong-url") {
            markPhase("reload");

            await page.reload();

            await page.waitForFunction(
              () =>
                (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
            );
          }

          if (allocations) {
            const adopted = await page.evaluate(() => {
              const live = Object.getOwnPropertyDescriptor(History.prototype, "state")?.get;

              if (!live) throw new Error("Missing browser History getter");

              return (Reflect.apply(live, history, []) as PhysicalEntry).__hesperiaHistory;
            });

            const { trackerId, id, position } = allocations.baseline.__hesperiaHistory;

            expect(adopted).toMatchObject({ trackerId, id, position });
          }

          markPhase("prepare-back");

          await page.locator("#route-focus").click();

          await page.evaluate(
            async ({ source }) => {
              const { routingFixture } = window as unknown as {
                routingFixture: { router: Router };
              };

              (window as unknown as { listenAfterTracking(): void }).listenAfterTracking();

              if (source !== "wrong-url") {
                history.pushState({ tab: "early" }, "", "/early");

                history.pushState({ tab: "away" }, "", "/away");
              }

              await routingFixture.router.navigate(location.href, { history: "none" });

              history.back();
            },
            { source, order },
          );

          markPhase("native-popstate-wait");

          await page.waitForFunction(() =>
            (window as unknown as { departed(): boolean }).departed(),
          );

          markPhase("native-popstate-observed");

          const result = await page.evaluate(() => {
            const { observeDeparture, routingFixture } = window as unknown as {
              routingFixture: { router: Router };
              observeDeparture(): {
                trusted: boolean;
                normalized: { path: string; state: unknown } | undefined;
                downstream: number;
                sameDownstream: boolean;
                stable: boolean;
                trace: string[];
                ambient: string | undefined;
                outer: boolean | undefined;
                path: string;
                current: unknown;
                calls: number;
                physical: unknown;
                copy: unknown;
                first: unknown;
                kept: boolean;
                shared: boolean;
                projected: boolean;
                unchanged: boolean;
              };
            };

            routingFixture.router.dispose();

            return observeDeparture();
          });

          const from = source === "wrong-url" ? "/wrong" : "/early";
          const intermediate: string[] = [];

          if (operation?.startsWith("wrong-replace")) intermediate.push("intermediate:/middle");

          if (operation === "wrong-replace-same") intermediate.push("same:/middle");

          const write = [
            `listen:${from}`,
            `write:${from}`,
            ...intermediate,
            `moved:${destination}`,
          ];
          const early = stopped
            ? write
            : [...write, `before:${destination}`, `after:${destination}`];
          const tracked = [`before:${from}`, `after:${from}`, ...write];
          const movedFirst = result.trace[0] === write[0];

          markPhase("departure-assertions");

          // At Window, an older ordinary listener can run on either side of
          // capture. Require both markers on the very same trusted delivery.
          if (trackerFirst) expect(result.trace).toStrictEqual(tracked);
          else if (!ordinary) expect(result.trace).toStrictEqual(early);
          else expect(result.trace).toStrictEqual(movedFirst ? early : tracked);

          const orderingDiagnostic =
            movedFirst && !readFirst && (source === "nested" || source === "absent");

          if (operation)
            console.info(`[write order ${engine.name()} ${mode} ${label}]`, {
              trace: result.trace,
              masked,
              movedFirst,
              ambient: result.ambient,
              downstream: result.downstream,
              normalized: result.normalized,
              shared: result.shared,
              projected: result.projected,
              unchanged: result.unchanged,
              stable: result.stable,
            });

          console.info(`[departure ${engine.name()} ${mode} ${label}]`, {
            trace: result.trace,
            orderingDiagnostic,
            shared: result.shared,
            projected: result.projected,
          });

          expect(result.trusted).toBe(true);

          expect(result.path).toBe(destination);

          expect(result.current).toStrictEqual({ tab: "new" });

          expect(result.calls).toBe(0);

          expect(result.physical).toMatchObject({
            __hesperiaHistory: { version: 2, url: `http://127.0.0.1:${server.port}/early` },
            state: { tab: "early" },
          });

          if (probeEvent) {
            expect(result.outer).toBe(!masked && !nested);

            expect(result.ambient).toBe(masked ? undefined : nested ? "nested-write" : "popstate");
          }

          if (operation) {
            expect(result.stable).toBe(true);

            expect(result.downstream).toBe(stopped ? 0 : 1);

            expect(result.sameDownstream).toBe(!stopped);
          }

          if (operation === "replace-push")
            expect(result.normalized).toStrictEqual({
              path: "/early?normalized=1",
              state: { tab: "replacement" },
            });

          if (operation?.startsWith("wrong-replace"))
            expect(result.normalized).toStrictEqual({
              path: "/middle",
              state: { tab: "replacement" },
            });

          if (readFirst) {
            const expected = source === "wrong-url" ? result.copy : { tab: "early" };

            expect(result.first).toStrictEqual(expected);

            expect(result.kept).toBe(true);
          }

          if (source === "wrong-url") {
            expect(result.physical).toStrictEqual(allocations?.rejected ?? result.copy);

            expect(result.projected).toBe(false);

            expect(result.unchanged).toBe(true);
          }

          if (revisit) markPhase("trusted-revisit-wait");

          const later = revisit
            ? await page.evaluate(() => {
                const fixture = window as unknown as {
                  revisitReplacement(): Promise<ReplacementVisit>;
                };

                return fixture.revisitReplacement();
              })
            : undefined;

          if (later) {
            console.info(`[replacement visit ${engine.name()} ${mode} ${label}]`, {
              path: later.path,
              trusted: later.trusted,
              separate: later.separate,
              projected: later.projected,
              originalRaw: later.originalRaw,
            });

            markPhase("trusted-revisit-assertions");

            const expected = operation === "wrong-replace-push" ? "replacement" : "new";

            expect(later.path).toBe(operation === "wrong-replace-push" ? "/middle" : "/early");

            expect(later.trusted).toBe(true);

            expect(later.separate).toBe(true);

            expect(later.projected).toBe(true);

            expect(later.value).toStrictEqual({ tab: expected });

            expect(later.current).toStrictEqual({ tab: expected });

            expect(later.originalRaw).toBe(true);
          }

          if (allocations && later) {
            const baseline = allocations.baseline.__hesperiaHistory;
            const rejected = allocations.rejected.__hesperiaHistory;
            const installed = later.physical.__hesperiaHistory;

            expect(rejected).toMatchObject({
              trackerId: baseline.trackerId,
              id: baseline.id + 1,
              position: 0,
            });

            expect(installed).toMatchObject({
              trackerId: baseline.trackerId,
              id: rejected.id + 1,
              position: 0,
            });
          }

          if (source === "wrong-url") return;

          if (operation === "replace-push" && masked && movedFirst && !readFirst) {
            // The direct push is outside the unread guarantee with the getter masked.
            // Still require exactly one of the two distinct, stable identities.
            expect(result.projected).not.toBe(result.unchanged);
          } else if (orderingDiagnostic && !result.shared) {
            // Outside the required ordering, a separate native copy has no
            // delivery URL. Record the refusal without matching by content.
            expect(result.projected).toBe(false);

            expect(result.unchanged).toBe(true);
          } else {
            expect(result.projected).toBe(true);

            expect(result.unchanged).toBe(false);
          }
        } catch (error) {
          markPhase("body-rejected", phase);

          throw error;
        } finally {
          markPhase(phase === "body-rejected" ? "close-after-rejection" : "close-after-checks");

          await browser.close();

          markPhase("closed");
        }
      }, 20_000);
    }

    for (const [scenario, order] of [
      ["replay", "tracker first"],
      ["one delivery", "tracker first"],
      ["replay", "application first"],
      ["one delivery", "application first"],
      ["early stop", "application first"],
    ] as const) {
      const trackerFirst = order === "tracker first";
      const label = `${scenario}, ${order}`;

      test(`${engine.name()} ${mode}: synthetic Window boundary (${label})`, async () => {
        const browser = await engine.launch(browserLaunchOptions(engine.name()));

        try {
          const page = await browser.newPage();

          await page.addInitScript(
            ({ legacy, scenario, trackerFirst }) => {
              if (legacy)
                Object.defineProperty(window, "navigation", {
                  configurable: true,
                  value: undefined,
                });

              let event: PopStateEvent | undefined;
              const early: string[] = [];
              const downstream: string[] = [];
              let stops = 0;

              const receive = (incoming: PopStateEvent) => {
                if (incoming !== event) return;

                if (scenario === "early stop") {
                  stops++;

                  incoming.stopImmediatePropagation();

                  return;
                }

                early.push(observe(incoming));

                if (scenario === "one delivery") {
                  history.replaceState(null, "", "/moved");

                  early.push(observe(incoming));
                }
              };

              if (!trackerFirst) window.addEventListener("popstate", receive, true);

              let physical: { state: unknown };

              function observe(incoming: PopStateEvent) {
                const state: unknown = incoming.state;
                const value =
                  state === physical ? "physical" : state === physical.state ? "author" : "other";

                return `${location.pathname}:${value}`;
              }

              Object.assign(window, {
                observeSyntheticBoundary() {
                  const { routingFixture } = window as unknown as {
                    routingFixture: { router: Router };
                  };
                  const native = Object.getOwnPropertyDescriptor(History.prototype, "state")?.get;

                  if (!native) throw new Error("Missing native History.state getter");

                  history.replaceState({ tab: "author" }, "", "/nested");

                  physical = Reflect.apply(native, history, []) as { state: unknown };
                  event = new PopStateEvent("popstate", { state: physical });

                  const real = event;
                  const before = real.state === physical;
                  const retained: string[] = [];

                  if (trackerFirst) window.addEventListener("popstate", receive, true);

                  window.addEventListener("popstate", (incoming) => {
                    if (incoming === real) downstream.push(observe(incoming));
                  });

                  window.dispatchEvent(real);

                  if (scenario === "replay") {
                    retained.push(observe(real));

                    history.replaceState(null, "", "/moved");

                    retained.push(observe(real));

                    window.dispatchEvent(real);

                    retained.push(observe(real));

                    history.replaceState(null, "", "/nested");

                    retained.push(observe(real));

                    window.dispatchEvent(real);
                  } else if (scenario === "early stop") {
                    history.replaceState(null, "", "/moved");
                  }

                  routingFixture.router.dispose();

                  retained.push(observe(real));

                  return { before, trusted: real.isTrusted, early, downstream, stops, retained };
                },
              });
            },
            { legacy: mode === "legacy", scenario, trackerFirst },
          );

          await page.goto(`http://127.0.0.1:${server.port}/`);

          await page.waitForFunction(
            () =>
              (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
          );

          const result = await page.evaluate(() =>
            (
              window as unknown as { observeSyntheticBoundary(): unknown }
            ).observeSyntheticBoundary(),
          );

          console.info(`[synthetic Window ${engine.name()} ${mode} ${label}]`, result);

          if (scenario === "replay") {
            expect(result).toStrictEqual({
              before: true,
              trusted: false,
              early: trackerFirst
                ? ["/nested:author", "/moved:physical", "/nested:author"]
                : ["/nested:author", "/moved:author", "/nested:physical"],
              downstream: ["/nested:author", "/moved:physical", "/nested:author"],
              stops: 0,
              retained: [
                "/nested:author",
                "/moved:author",
                "/moved:physical",
                "/nested:physical",
                "/nested:author",
              ],
            });
          } else if (scenario === "one delivery") {
            const captured = trackerFirst ? "/moved:author" : "/moved:physical";

            expect(result).toStrictEqual({
              before: true,
              trusted: false,
              early: ["/nested:author", "/moved:author"],
              downstream: [captured],
              stops: 0,
              retained: [captured],
            });
          } else {
            expect(result).toStrictEqual({
              before: true,
              trusted: false,
              early: [],
              downstream: [],
              stops: 1,
              retained: ["/moved:physical"],
            });
          }
        } finally {
          await browser.close();
        }
      }, 20_000);
    }

    const deliveries = ["forward", "push", "alias", "identity", "downstream", "saved"] as const;

    for (const delivery of deliveries) {
      test(`${engine.name()} ${mode}: deferred Back with ${delivery} witness`, async () => {
        const browser = await engine.launch(browserLaunchOptions(engine.name()));

        try {
          const page = await browser.newPage();

          await page.addInitScript(
            ({ legacy, delivery }) => {
              if (legacy)
                Object.defineProperty(window, "navigation", {
                  configurable: true,
                  value: undefined,
                });

              const replace = History.prototype.replaceState;
              const push = history.pushState;
              const stop = PopStateEvent.prototype.stopImmediatePropagation;
              const baseStop = Event.prototype.stopImmediatePropagation;
              const dispatch = EventTarget.prototype.dispatchEvent;
              const state = Object.getOwnPropertyDescriptor(History.prototype, "state")?.get;
              const getter = Object.getOwnPropertyDescriptor(PopStateEvent.prototype, "state")?.get;

              if (!state || !getter) throw new Error("Missing native state getter");

              const events: PopStateEvent[] = [];
              const paths: string[] = [];
              const targets: boolean[] = [];
              let identical: boolean | undefined;
              let savedRead: unknown;

              // Capture before startup. The identity probe samples both native
              // getters. Only the saved-method control reads Back before Forward.
              window.addEventListener(
                "popstate",
                (event) => {
                  if (!event.isTrusted) return;

                  events.push(event);

                  paths.push(location.pathname);

                  targets.push(event.target === window && event.currentTarget === window);

                  if (events.length !== 1) return;

                  if (delivery === "forward" || delivery === "alias") {
                    event.stopImmediatePropagation();

                    return;
                  }

                  if (delivery === "saved") {
                    Reflect.apply(stop, event, []);

                    // This escape skips our stop observer. Read while the
                    // receiving URL is still available, as documented.
                    savedRead = event.state;

                    return;
                  }

                  if (delivery === "identity") {
                    const original: unknown = Reflect.apply(getter, event, []);

                    identical = original === Reflect.apply(state, history, []);
                  }

                  history.pushState({ tab: "new" }, "", "/new");

                  if (delivery === "downstream") {
                    // Move again before tracking sees Back. A single latest
                    // departure would now describe /new, not /early.
                    history.pushState({ tab: "new" }, "", "/new");
                  }

                  paths.push(location.pathname);
                },
                true,
              );

              Object.assign(window, {
                deferredBack: {
                  events,
                  paths,
                  targets,

                  prepare() {
                    if (
                      Event.prototype.stopImmediatePropagation !== baseStop ||
                      EventTarget.prototype.dispatchEvent !== dispatch
                    )
                      throw new Error("Unrelated event methods changed");

                    if (delivery === "saved") {
                      const active = PopStateEvent.prototype.stopImmediatePropagation;

                      try {
                        Reflect.apply(active, {}, []);
                      } catch (error) {
                        if (error instanceof TypeError) return;

                        throw error;
                      }

                      throw new Error("Invalid event receiver accepted");
                    }

                    if (delivery !== "alias") return;

                    // Place a genuine /away record verbatim at /early outside
                    // tracking. Its URL will match only at the late read.
                    const copy: unknown = Reflect.apply(state, history, []);

                    Reflect.apply(replace, history, [copy, "", "/early"]);

                    return copy;
                  },

                  physical(event: PopStateEvent): unknown {
                    return Reflect.apply(getter, event, []);
                  },

                  live: (): unknown => Reflect.apply(state, history, []),
                  installed: () => history.pushState !== push && history.replaceState !== replace,
                  released: () => history.pushState === push && history.replaceState === replace,
                  identical: () => identical,
                  savedRead: () => savedRead,
                  restored: () => PopStateEvent.prototype.stopImmediatePropagation === stop,
                },
              });
            },
            { legacy: mode === "legacy", delivery },
          );

          await page.goto(`http://127.0.0.1:${server.port}/`);

          await page.waitForFunction(
            () =>
              (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
          );

          const selectedNativePath = await page.evaluate(() => {
            const candidate = window as unknown as {
              navigation?: {
                currentEntry?: unknown;
                addEventListener?: unknown;
                back?: unknown;
              };
              NavigateEvent?: { prototype?: { intercept?: unknown } };
              NavigationPrecommitController?: unknown;
            };

            return (
              candidate.navigation !== undefined &&
              typeof candidate.NavigateEvent?.prototype?.intercept === "function" &&
              typeof candidate.NavigationPrecommitController === "function" &&
              candidate.navigation.currentEntry !== undefined &&
              typeof candidate.navigation.addEventListener === "function" &&
              typeof candidate.navigation.back === "function"
            );
          });

          expect(selectedNativePath).toBe(mode === "native");

          await page.locator("#route-focus").click();

          const probe = await page.evaluateHandle(async (scenario) => {
            const { routingFixture, deferredBack } = window as unknown as {
              routingFixture: { router: Router };
              deferredBack: {
                events: PopStateEvent[];
                paths: string[];
                targets: boolean[];
                prepare(): unknown;
                physical(event: PopStateEvent): unknown;
                live(): unknown;
                installed(): boolean;
                released(): boolean;
                identical(): boolean | undefined;
                savedRead(): unknown;
                restored(): boolean;
              };
            };
            const { events, paths, targets } = deferredBack;
            const downstream: number[] = [];

            if (!deferredBack.installed()) throw new Error("Missing tracked History methods");

            if (deferredBack.restored()) throw new Error("Missing PopStateEvent stop observer");

            history.pushState({ tab: "early" }, "", scenario === "alias" ? "/away" : "/early");

            const copy = deferredBack.prepare();

            history.pushState({ tab: "away" }, "", "/away");

            await routingFixture.router.navigate(location.href, { history: "none" });

            window.addEventListener(
              "popstate",
              (event) => {
                if (event.isTrusted) downstream.push(events.indexOf(event));
              },
              true,
            );

            let during: unknown;
            let observed: unknown;

            if (scenario === "downstream") {
              window.addEventListener("popstate", (event) => {
                if (event !== events[0]) return;

                observed = event.state;
                during = {
                  trusted: event.isTrusted,
                  active: event.currentTarget === window && event.eventPhase === Event.AT_TARGET,
                  path: location.pathname,
                  current: history.state,
                  author: structuredClone(observed),
                };

                if (typeof observed === "object" && observed !== null)
                  Reflect.set(observed, "seen", true);
              });
            }

            return {
              done(index: number) {
                const event = events[index];

                return event?.currentTarget === null && event.eventPhase === Event.NONE;
              },

              delivery() {
                return {
                  paths,
                  targets,
                  downstream,
                  trusted: events.map((event) => event.isTrusted),
                  path: location.pathname,
                };
              },

              read() {
                routingFixture.router.dispose();

                if (!deferredBack.released()) throw new Error("History methods still patched");

                const event = events[0]!;
                const author = event.state;

                return {
                  author,
                  during,
                  retained: author === observed,
                  saved: author === deferredBack.savedRead(),
                  restored: deferredBack.restored(),
                  same: event.state === author,
                  raw: deferredBack.physical(event),
                  copy,
                  current: history.state,
                  live: deferredBack.live(),
                  identical: deferredBack.identical(),
                };
              },
            };
          }, delivery);

          await page.evaluate(() => history.back());

          await page.waitForFunction((probe) => probe.done(0), probe);

          const back = await probe.evaluate((stored) => stored.delivery());
          const stopped = delivery === "forward" || delivery === "alias" || delivery === "saved";

          expect(back).toStrictEqual({
            paths: stopped ? ["/early"] : ["/early", "/new"],
            targets: [true],
            downstream: stopped ? [] : [0],
            trusted: [true],
            path: stopped ? "/early" : "/new",
          });

          if (stopped) {
            await page.evaluate(() => history.forward());

            await page.waitForFunction((probe) => probe.done(1), probe);

            expect(await probe.evaluate((stored) => stored.delivery())).toStrictEqual({
              paths: ["/early", "/away"],
              targets: [true, true],
              downstream: [1],
              trusted: [true, true],
              path: "/away",
            });
          }

          const result = await probe.evaluate((stored) => stored.read());

          expect(result.raw).toMatchObject({
            __hesperiaHistory: {
              version: 2,
              url: `http://127.0.0.1:${server.port}/${delivery === "alias" ? "away" : "early"}`,
            },
            state: { tab: "early" },
          });

          expect(result.same).toBe(true);

          const destination = stopped ? "away" : "new";

          expect(result.current).toStrictEqual({ tab: destination });

          expect(result.live).toMatchObject({
            __hesperiaHistory: {
              version: 2,
              url: `http://127.0.0.1:${server.port}/${destination}`,
            },
            state: { tab: destination },
          });

          expect(result.restored).toBe(true);

          if (delivery === "saved") expect(result.saved).toBe(true);

          if (delivery === "identity") expect(result.identical).toBe(true);

          if (delivery === "downstream") {
            expect(result.during).toStrictEqual({
              trusted: true,
              active: true,
              path: "/new",
              current: { tab: "new" },
              author: { tab: "early" },
            });

            expect(result.retained).toBe(true);

            expect(result.author).toStrictEqual({ tab: "early", seen: true });
          } else if (delivery === "alias") {
            expect(result.raw).toStrictEqual(result.copy);

            expect(result.author).toStrictEqual(result.raw);
          } else expect(result.author).toStrictEqual({ tab: "early" });
        } finally {
          await browser.close();
        }
      }, 20_000);
    }

    test(`${engine.name()} ${mode}: a newer programmatic route wins over a pending traversal`, async () => {
      const diagnosticsRoot = resolve(import.meta.dir, "../../.hesperia/browser-diagnostics");

      mkdirSync(diagnosticsRoot, { recursive: true });

      const directory = mkdtempSync(resolve(diagnosticsRoot, "pending-traversal-"));
      const label = `${engine.name()}-${mode}`;
      const driver = startProcessDiagnostics({ directory, label: "bun-driver" });

      serverDiagnostics = driver;
      const started = Date.now();
      let browser: Awaited<ReturnType<typeof engine.launch>> | undefined;
      let diagnostics: Awaited<ReturnType<typeof startBrowserDiagnostics>> | undefined;
      let failed = false;

      function mark(step: string, detail?: unknown) {
        driver.mark(step, detail);

        try {
          // Bun's outer deadline can bypass capture and dispose the browser.
          appendFileSync(
            resolve(directory, "checkpoints.jsonl"),
            JSON.stringify({ label, elapsedMs: Date.now() - started, step, detail }) + "\n",
          );
        } catch (error) {
          console.error(`[browser diagnostics] ${label} checkpoint: ${String(error)}`);
        }

        diagnostics?.mark(step, detail);
      }

      try {
        mark("browser-launch");

        browser = await engine.launch(browserLaunchOptions(engine.name()));

        browser.on("disconnected", () => mark("browser-disconnected"));

        mark("browser-launched");

        mark("page-create");

        const page = await browser.newPage();

        mark("page-created");

        diagnostics = await startBrowserDiagnostics(page, { directory, label });

        mark("diagnostics-started");

        if (mode === "legacy")
          await page.addInitScript(() => {
            Object.defineProperty(window, "navigation", {
              configurable: true,
              value: undefined,
            });
          });

        mark("document-navigation");

        await page.goto(`http://127.0.0.1:${server.port}/`);

        mark("document-loaded");

        await page.waitForFunction(
          () => (window as unknown as { routingFixture: { ready: boolean } }).routingFixture.ready,
        );

        mark("fixture-ready");

        const selectedNativePath = await page.evaluate(() => {
          const candidate = window as unknown as {
            navigation?: {
              currentEntry?: unknown;
              addEventListener?: unknown;
              back?: unknown;
            };
            NavigateEvent?: { prototype?: { intercept?: unknown } };
            NavigationPrecommitController?: unknown;
          };

          return (
            candidate.navigation !== undefined &&
            typeof candidate.NavigateEvent?.prototype?.intercept === "function" &&
            typeof candidate.NavigationPrecommitController === "function" &&
            candidate.navigation.currentEntry !== undefined &&
            typeof candidate.navigation.addEventListener === "function" &&
            typeof candidate.navigation.back === "function"
          );
        });

        mark("native-path-selected", selectedNativePath);

        expect(selectedNativePath).toBe(mode === "native");

        mark("next-click");

        await page.locator("#next").click();

        mark("next-click-completed");

        await page.waitForFunction(() => document.querySelector("main")?.textContent === "/next");

        mark("next-visible");

        mark("traversal-start");

        const traversal = page.evaluate(async (native) => {
          const candidate = window as unknown as {
            navigation?: { back: () => { finished: Promise<unknown> } };
            routingFixture: {
              guardPending: boolean;
              guardStarted: boolean;
            };
          };
          const fixture = candidate.routingFixture;

          fixture.guardPending = true;
          fixture.guardStarted = false;

          if (native) {
            const navigation = candidate.navigation;

            if (!navigation) throw new Error("Native navigation disappeared before Back");

            try {
              await navigation.back().finished;
              return { status: "fulfilled" };
            } catch (error: unknown) {
              return {
                status: "rejected",
                name:
                  typeof error === "object" && error !== null && "name" in error
                    ? String(error.name)
                    : String(error),
              };
            }
          } else {
            history.back();

            return null;
          }
        }, mode === "native");

        mark("guard-wait");

        await page.waitForFunction(
          () =>
            (window as unknown as { routingFixture: { guardStarted: boolean } }).routingFixture
              .guardStarted,
        );

        mark("guard-started");

        mark("programmatic-navigation");

        const result = await page.evaluate(async () => {
          const router = (window as unknown as { routingFixture: { router: Router } })
            .routingFixture.router;

          return router.navigate("/programmatic", {
            history: "push",
            state: { entry: "programmatic" },
          });
        });

        mark("programmatic-navigation-finished", result);

        expect(result.status).toBe("committed");

        await page.waitForFunction(
          () => document.querySelector("main")?.textContent === "/programmatic",
        );

        mark("programmatic-visible");

        mark("guard-release");

        const released = await page.evaluate(() => {
          const fixture = (
            window as unknown as {
              routingFixture: { releaseGuard?: (decision: boolean) => void };
            }
          ).routingFixture;

          if (!fixture.releaseGuard) return false;

          fixture.releaseGuard(true);

          return true;
        });

        mark("guard-released", released);

        expect(released).toBe(true);

        mark("traversal-outcome-wait");

        const traversalOutcome = await traversal;

        mark("traversal-outcome", traversalOutcome);

        if (mode === "native") {
          expect(traversalOutcome).toStrictEqual({ status: "rejected", name: "AbortError" });
        }

        mark("final-route-read");

        const finalRoute = await page.evaluate(() => {
          const router = (window as unknown as { routingFixture: { router: Router } })
            .routingFixture.router;

          return {
            pathname: location.pathname,
            content: document.querySelector("main")?.textContent,
            state: router.state,
          };
        });

        mark("final-route", finalRoute);

        expect(finalRoute).toStrictEqual({
          pathname: "/programmatic",
          content: "/programmatic",
          state: { entry: "programmatic" },
        });

        mark("assertions-completed");
      } catch (error) {
        failed = true;

        mark("failure", String(error));

        await diagnostics?.capture(error);

        console.error(`[browser diagnostics] ${label}: ${directory}`);

        throw error;
      } finally {
        try {
          mark("diagnostics-dispose");

          await diagnostics?.dispose().catch((error) => {
            if (!failed) throw error;
          });
        } finally {
          diagnostics = undefined;

          mark("browser-close");

          try {
            await browser?.close().then(
              () => mark("browser-closed"),
              (error) => {
                mark("browser-close-failed", String(error));

                if (!failed) throw error;
              },
            );
          } finally {
            if (serverDiagnostics === driver) serverDiagnostics = undefined;

            driver.dispose();
          }
        }
      }
    }, 20_000);
  }
}
