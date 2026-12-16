import { expect, test } from "bun:test";
import { chromium } from "playwright";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createBunHostServer } from "../../packages/hosting/src/adapters/bun.ts";
import { createTargetedHost, readTargetedBuild } from "../../packages/hosting/src/index.ts";
import { prepareBuild, writeBuild } from "../../packages/tooling/src/project.ts";
import { browserLaunchOptions } from "../support/browser-launch.mjs";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "./fixture-dependencies.ts";

function isInProcessTargetedCapture(
  capture: Awaited<ReturnType<typeof readTargetedBuild>>,
): capture is Exclude<
  Awaited<ReturnType<typeof readTargetedBuild>>,
  { readonly control: { readonly version: 1 } }
> {
  return capture.control.version === 3;
}

test("buffered resume preserves one shared rendered array and its native elements", async () => {
  const parent = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(parent, { recursive: true });

  const root = await mkdtemp(join(parent, "buffered-shared-array-"));
  let resource: Awaited<ReturnType<typeof createTargetedHost>> | undefined;
  let server: Awaited<ReturnType<typeof createBunHostServer>> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

  try {
    await linkFrameworkPackages(root, { hosting: true });
    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "bun", profile: "hono" } }),
    );
    await writeFile(
      join(root, "app.tsx"),
      await readFile(
        join(import.meta.dir, "fixtures/applications/development-native-ssr/app.tsx"),
        "utf8",
      ),
    );

    const directory = join(root, "src/routes/shared-array");

    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "+route.ts"),
      [
        'import { route } from "hesperia/routing";',
        'export default route({ render: { clientRender: "required", ssr: "required",',
        'stream: "forbidden", ssg: "forbidden", hydration: "required" } });',
      ].join("\n"),
    );
    await writeFile(
      join(directory, "+page.tsx"),
      await readFile(
        join(
          import.meta.dir,
          "fixtures/applications/buffered-shared-array/src/routes/shared-array/+page.tsx",
        ),
        "utf8",
      ),
    );

    const build = await prepareBuild(root);
    const capture = await readTargetedBuild(await writeBuild(root, build));

    if (!isInProcessTargetedCapture(capture))
      throw new TypeError("The shared-array fixture requires an in-process native build");

    resource = await createTargetedHost(capture);

    if (resource.kind !== "server")
      throw new TypeError("The shared-array fixture requires a server host");

    server = await createBunHostServer(resource, { hostname: "127.0.0.1", port: 0 });
    browser = await chromium.launch(browserLaunchOptions("chromium"));
    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    const gate = Promise.withResolvers<void>();
    const errors: string[] = [];
    const failedRequests: string[] = [];
    const documentRequests: string[] = [];
    const entryRequests: string[] = [];
    const origin = server.server.url.origin;

    try {
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      page.on("requestfailed", (request) => failedRequests.push(request.url()));
      page.on("request", (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame())
          documentRequests.push(request.url());
      });
      await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());

        if (url.origin !== origin) {
          await route.abort();
          return;
        }

        if (/\/assets\/resume-[^/]+\.mjs$/u.test(url.pathname)) {
          entryRequests.push(url.href);
          await gate.promise;
        }

        await route.continue();
      });

      const entryRequest = page.waitForRequest(
        (request) => /\/assets\/resume-[^/]+\.mjs$/u.test(new URL(request.url()).pathname),
        { timeout: 20_000 },
      );
      const address = new URL("/shared-array", server.server.url).href;
      const response = await page.goto(address, { waitUntil: "commit", timeout: 20_000 });

      expect(response?.status()).toBe(200);
      await page.locator("#shared-array-second").waitFor({ state: "attached", timeout: 20_000 });

      const saved = await page.evaluateHandle(() => ({
        first: document.getElementById("shared-array-first"),
        second: document.getElementById("shared-array-second"),
        parent: document.getElementById("shared-array-content"),
      }));

      expect(
        await saved.evaluate(
          ({ first, second, parent }) =>
            Boolean(first && second && parent) &&
            first?.parentNode === parent &&
            second?.parentNode === parent &&
            first?.textContent === "first" &&
            second?.textContent === "second",
        ),
      ).toBe(true);

      const requested = await entryRequest;
      const entrySource = await page
        .locator("script[data-hesperia-resume-entry]")
        .getAttribute("src");

      if (!entrySource) throw new Error("The buffered document omitted its resume entry");

      const entry = new URL(entrySource, address).href;

      expect(requested.url()).toBe(entry);

      gate.resolve();
      await page.evaluate(async (url) => {
        await import(url);
      }, entry);
      await page.locator("#check-shared-array").click();

      expect(await page.locator("#shared-array-status").textContent()).toBe(
        "same array, same nodes",
      );
      expect(
        await saved.evaluate(
          ({ first, second, parent }) =>
            Boolean(first?.isConnected && second?.isConnected && parent?.isConnected) &&
            document.getElementById("shared-array-first") === first &&
            document.getElementById("shared-array-second") === second &&
            first?.parentNode === parent &&
            second?.parentNode === parent &&
            first?.textContent === "first" &&
            second?.textContent === "second",
        ),
      ).toBe(true);
      expect(documentRequests).toEqual([address]);
      expect(entryRequests).toEqual([entry]);
      expect(errors).toEqual([]);
      expect(failedRequests).toEqual([]);
    } finally {
      gate.resolve();
      await context.close();
    }
  } finally {
    try {
      await browser?.close();
    } finally {
      try {
        if (server) await server.close();
        else await resource?.close();
      } finally {
        await unlinkFrameworkPackages(root);
        await rm(root, { recursive: true, force: true });
      }
    }
  }
}, 240_000);
