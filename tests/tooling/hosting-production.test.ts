import { browserLaunchOptions } from "../support/browser-launch.mjs";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import {
  chromium,
  firefox,
  webkit,
  type Browser,
  type Page,
  type Response as BrowserResponse,
} from "playwright";
import { randomUUID } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { moduleImportCoverage } from "../../packages/compiler/src/native-module-imports.ts";
import { prepareBuild, writeBuild } from "../../packages/tooling/src/project.ts";
import { previewProject, type ProjectServer } from "../../packages/tooling/src/server.ts";
import { createHost, readBuild, readTargetedBuild } from "../../packages/hosting/src/index.ts";
import {
  WORKERD_OUTPUT_ARTIFACT_PATH,
  WORKERD_OUTPUT_COHORT,
  encodeWorkerdOutputRecord,
  readCompletedBuildDirectory,
  readManagedBuildRecord,
  snapshotTargetedControl,
} from "../../packages/hosting/src/internal/index.ts";
import type {
  HostingRecordV3,
  InProcessTargetedDeploymentCapturedBuildV4,
  TargetedDeploymentCapturedBuildV4,
} from "../../packages/hosting/src/index.ts";
import type { WorkerdOutputRecordV1 } from "../../packages/hosting/src/internal/index.ts";
import {
  snapshotNativeSourceEmission,
  type GeneratedNativeArtifactV1,
  type NativeCompilerModuleV1,
} from "../../packages/hosting/src/native-closure-output.ts";
import {
  acquireWorkerdPackageForPreview,
  prepareCloudflareWranglerGraph,
  prepareWorkerdPackage,
} from "../../packages/tooling/src/workerd-package.ts";
import {
  loadBrowserPageCoverage,
  type BrowserPageCoverageSuite,
} from "../routing/browser-page-coverage.ts";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "./fixture-dependencies.ts";
import {
  createGeneratedAssetProviderFixture,
  type GeneratedAssetProviderEvent,
  type GeneratedAssetScenario,
  type GeneratedAssetScenarioInput,
} from "./fixtures/generated-assets-browser.ts";

import {
  copyWorkerdApplicationBase,
  verifyWorkerdPreviewJourney,
  writeWorkerdApplication,
} from "./fixtures/workerd-preview-journey.ts";

const roots: string[] = [];

let browserPageCoverage: BrowserPageCoverageSuite | undefined;

beforeAll(async () => {
  browserPageCoverage = await loadBrowserPageCoverage("tests/tooling/hosting-production.test.ts");
});

afterAll(async () => {
  await browserPageCoverage?.finish();
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await unlinkWorkerdPackages(root);
    await unlinkFrameworkPackages(root);

    await rm(root, { recursive: true, force: true });
  }
});

function sha256(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

test("one historical V1 capture serves root and nested HTTP hosts without changing its assets", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-hosting-production-"));

  roots.push(root);

  await linkFrameworkPackages(root);

  await mkdir(join(root, "src", "routes", "early"), { recursive: true });

  await writeFile(join(root, "hesperia.config.json"), JSON.stringify({ mountURL: "/dashboard" }));

  const fixture = join(import.meta.dir, "../package/fixtures/applications/hosting");

  for (const path of [
    "app.tsx",
    "app.css",
    "src/routes/+route.ts",
    "src/routes/+page.tsx",
    "src/routes/home.css",
    "src/routes/early/+page.tsx",
    "src/routes/early/early.css",
  ]) {
    await writeFile(join(root, path), await readFile(join(fixture, path)));
  }

  const buildDirectory = join(root, ".hesperia", "build");

  await cp(join(fixture, "v1-capture-browser"), buildDirectory, { recursive: true });

  const build = await readBuild(buildDirectory);

  expect(build.hosting.version).toBe(1);
  expect(build.hosting.mode).toBe("production");
  expect(build.hosting.standaloneMountURL).toBe("/dashboard");

  const record = JSON.parse(
    await readFile(join(buildDirectory, "hesperia-build.json"), "utf8"),
  ) as {
    readonly version: 1;
    readonly routeGuards: Readonly<Record<string, string>>;
    readonly routeTable: string;
    readonly hosting: typeof build.hosting;
  };

  expect(record.version).toBe(1);
  expect(Object.hasOwn(record.hosting, "publicFiles")).toBe(false);

  expect(record.hosting).toStrictEqual(build.hosting);

  const stylesheetAssets = build.hosting.assets.filter((asset) =>
    asset.contentType.startsWith("text/css"),
  );

  expect(stylesheetAssets.length).toBeGreaterThanOrEqual(2);

  const guardPath = record.routeGuards["src/routes/+route.ts"];

  expect(guardPath).toMatch(/^\/assets\/routes\/guard-.*\.js$/u);

  const routeTable = await build.files.get(record.routeTable)!.text();

  expect(routeTable).toContain('import("./routes/guard-');

  expect(routeTable).not.toContain('import("/assets/routes/guard-');

  const emittedJavaScript = (
    await Promise.all(
      [...build.files].filter(([path]) => path.endsWith(".js")).map(([, file]) => file.text()),
    )
  ).join("\n");

  expect(emittedJavaScript).not.toContain("INSTALLED_SERVER_ROUTE_MARKER");

  const openHost = async (mountURL: string): Promise<ProjectServer> => {
    const host = await createHost(build, { mountURL });
    const listener = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        return host.handle(request) ?? new Response(null, { status: 404 });
      },
    });

    return {
      url: listener.url,
      async close() {
        await listener.stop(true);
      },
    };
  };

  let rootServer: ProjectServer | undefined;

  let dashboardServer: ProjectServer | undefined;

  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

  try {
    rootServer = await openHost("/");

    dashboardServer = await openHost("/dashboard");

    const mounts = [
      { name: "root", server: rootServer, mount: "", path: "/early" },
      {
        name: "dashboard",
        server: dashboardServer,
        mount: "/dashboard",
        path: "/dashboard/early",
      },
    ];

    for (const fixture of mounts) {
      const assetBase = fixture.mount + "/_hesperia";

      const document = await fetch(new URL(fixture.path, fixture.server.url), {
        headers: { accept: "text/html" },
      });

      expect(document.status).toBe(200);

      expect(await document.text()).toContain(
        '<script type="module" crossorigin="anonymous" src="' + assetBase + '/startup.js">',
      );

      const wrapper = await fetch(new URL(assetBase + "/startup.js", fixture.server.url));

      const expectedGeneratedAssets = JSON.stringify({
        root: { kind: "path", pathname: `${assetBase}/` },
        moduleCredentials: "anonymous",
        credentials: "same-origin",
      });

      expect(await wrapper.text()).toContain(
        `await start(${JSON.stringify(fixture.mount || "/")}, ${expectedGeneratedAssets});`,
      );

      for (const asset of build.hosting.assets) {
        const response = await fetch(new URL(assetBase + asset.path, fixture.server.url));

        expect(response.status).toBe(200);

        expect(response.headers.get("content-type")).toBe(asset.contentType);

        expect(sha256(new Uint8Array(await response.arrayBuffer()))).toBe(asset.sha256);
      }

      for (const asset of build.hosting.assets.filter((item) =>
        item.contentType.startsWith("text/javascript"),
      )) {
        const source = await build.files.get(asset.path)!.text();

        const moduleUrl = new URL(assetBase + asset.path, fixture.server.url);

        const specifiers = [
          ...source.matchAll(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["'](\.{1,2}\/[^"']+)["']/gu),
        ].map((match) => match[1]!);

        for (const specifier of specifiers) {
          const importedUrl = new URL(specifier, moduleUrl);

          expect(importedUrl.pathname.startsWith(assetBase + "/assets/")).toBe(true);

          expect(importedUrl.pathname).not.toContain("/assets/assets/");

          expect((await fetch(importedUrl)).status).toBe(200);
        }
      }

      expect(
        (await fetch(new URL(assetBase + "/assets/missing.js", fixture.server.url))).status,
      ).toBe(404);

      for (const path of ["/hesperia-build.json", "/src/routes/+route.ts", "/package.json"]) {
        const response = await fetch(new URL(path, fixture.server.url), {
          headers: { accept: "application/json" },
        });

        expect(response.status).toBe(404);
      }

      if (fixture.mount) {
        for (const path of [
          "/hesperia-build.json",
          "/src/routes/+route.ts",
          "/package.json",
          "/.hesperia/build/hesperia-build.json",
        ]) {
          const response = await fetch(new URL(fixture.mount + path, fixture.server.url), {
            headers: { accept: "application/json" },
          });

          expect(response.status).toBe(404);
        }
      }
    }

    const guardPath = record.routeGuards["src/routes/+route.ts"]!;

    const guardAsset = build.hosting.assets.find((asset) => asset.path === guardPath)!;

    expect(guardAsset).toBeDefined();

    for (const fixture of mounts) {
      const response = await fetch(
        new URL(fixture.mount + "/_hesperia" + guardPath, fixture.server.url),
      );

      expect(response.status).toBe(200);

      expect(await response.text()).not.toContain("INSTALLED_SERVER_ROUTE_MARKER");
    }

    const earlyStyle = stylesheetAssets.find((asset) => asset.path.includes("early"));

    expect(earlyStyle).toBeDefined();

    browser = await chromium.launch(browserLaunchOptions("chromium"));

    for (const fixture of mounts) {
      const page = await browser.newPage();

      const errors: string[] = [];

      const consoleErrors: {
        text: string;
        location: ReturnType<import("playwright").ConsoleMessage["location"]>;
      }[] = [];

      const requests: string[] = [];

      const responses: { path: string; status: number }[] = [];

      const failedRequests: { path: string; failure: string | undefined }[] = [];

      page.on("pageerror", (error) => errors.push(error.message));

      page.on("console", (message) => {
        if (message.type() === "error") {
          errors.push(`console: ${message.text()}`);
          consoleErrors.push({ text: message.text(), location: message.location() });
        }
      });

      page.on("request", (request) => requests.push(new URL(request.url()).pathname));

      page.on("requestfailed", (request) =>
        failedRequests.push({
          path: new URL(request.url()).pathname,
          failure: request.failure()?.errorText,
        }),
      );

      page.on("response", (response) =>
        responses.push({ path: new URL(response.url()).pathname, status: response.status() }),
      );

      await page.addInitScript(() => {
        const observed = window as unknown as {
          __historicalV1FirstRender?: { color: string; sheets: { href: string; ready: boolean }[] };
        };

        const observer = new MutationObserver(() => {
          if (observed.__historicalV1FirstRender || !document.querySelector(".early-proof")) return;

          const sheets = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];

          observed.__historicalV1FirstRender = {
            color: getComputedStyle(document.querySelector(".early-proof")!).color,
            sheets: sheets.map((link) => ({ href: link.href, ready: Boolean(link.sheet) })),
          };
        });

        observer.observe(document, { childList: true, subtree: true });
      });

      await page
        .goto(new URL(fixture.path, fixture.server.url).href, {
          waitUntil: "domcontentloaded",
          timeout: 5_000,
        })
        .catch(async (error: unknown) => {
          throw new Error(
            `Document did not load at ${fixture.path}; page URL: ${page.url()}; page errors: ${JSON.stringify(errors)}; failed requests: ${JSON.stringify(failedRequests)}; responses: ${JSON.stringify(responses)}; body: ${await page.locator("body").innerText().catch(String)}`,
            { cause: error },
          );
        });

      await page
        .waitForFunction(
          () => document.querySelector(".early-proof")?.textContent === "Installed early route",
          null,
          { timeout: 10_000 },
        )
        .catch(async (error: unknown) => {
          throw new Error(
            `Mounted route did not render at ${fixture.path}; page URL: ${page.url()}; page errors: ${JSON.stringify(errors)}; failed requests: ${JSON.stringify(failedRequests)}; responses: ${JSON.stringify(responses)}; body: ${await page.locator("body").innerText().catch(String)}`,
            { cause: error },
          );
        });

      expect(new URL(page.url()).pathname).toBe(fixture.path);

      expect(
        await page.locator(".early-proof").evaluate((node) => getComputedStyle(node).color),
      ).toBe("rgb(17, 34, 51)");

      const firstRender = await page.evaluate(
        () =>
          (
            window as unknown as {
              __historicalV1FirstRender?: {
                color: string;
                sheets: { href: string; ready: boolean }[];
              };
            }
          ).__historicalV1FirstRender,
      );

      expect(firstRender?.color).toBe("rgb(17, 34, 51)");

      expect(
        firstRender?.sheets.some(
          (sheet) => sheet.href.includes(earlyStyle!.path.slice(1)) && sheet.ready,
        ),
      ).toBe(true);

      expect(
        requests.some(
          (path) => path.includes("/_hesperia/assets/routes/guard-") && path.endsWith(".js"),
        ),
      ).toBe(true);

      expect(
        requests.some((path) => path.includes("/_hesperia/assets/") && path.endsWith(".css")),
      ).toBe(true);

      if (errors.length > 0) {
        console.error(
          "Production hosting browser errors: " +
            JSON.stringify({
              fixture: fixture.name,
              pageURL: page.url(),
              browserVersion: browser.version(),
              consoleErrors,
              responses: responses.filter((response) => response.status >= 400),
              failedRequests,
            }),
        );
      }

      expect(errors).toStrictEqual([]);

      await page.close();
    }
  } finally {
    await browser?.close();

    await dashboardServer?.close();

    await rootServer?.close();
  }
}, 45_000);

test("standalone static entries retain requestless loader results and terminal responses", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-static-load-"));

  roots.push(root);
  await linkFrameworkPackages(root, { hosting: true });
  await mkdir(join(root, "src/routes/articles/[slug]"), { recursive: true });
  await writeFile(
    join(root, "hesperia.config.json"),
    JSON.stringify({ target: { version: 1, runtime: "bun", profile: "hono" } }),
  );
  await writeFile(
    join(root, "app.tsx"),
    "export default function App(props: { children: () => unknown }) { return <html><head /><body>{props.children()}</body></html>; }\n",
  );
  await writeFile(
    join(root, "src/routes/+route.ts"),
    [
      'import { route } from "hesperia/routing";',
      'import { appendFile } from "node:fs/promises";',
      "export default route({",
      '  tags: ["root", "shared"],',
      "  async load(context) {",
      '    if (context.request !== undefined || Object.hasOwn(context, "querySearch")) throw new Error("static load received a request");',
      '    context.tags.set(["root-dynamic", "shared"]);',
      "    await appendFile(" +
        JSON.stringify(join(root, "loader-events.txt")) +
        ', "root:" + context.params.slug + "\\n");',
      '    return { label: "root:" + context.params.slug };',
      "  },",
      "});",
      "",
    ].join("\n"),
  );
  await writeFile(
    join(root, "src/routes/articles/+route.ts"),
    'import { route } from "hesperia/routing"; const section = "section"; export default route({ tags: [section, "shared"] });\n',
  );
  await writeFile(
    join(root, "src/routes/articles/[slug]/+route.ts"),
    [
      'import { route } from "hesperia/routing";',
      'import { appendFile } from "node:fs/promises";',
      'export default route<"/articles/[slug]">({',
      '  tags: ["leaf", "shared"],',
      '  render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "required", hydration: "required" },',
      '  inputs: { locale: { query: "locale" } },',
      '  entries: async () => ["hello", "blocked"].map((slug) => ({ params: { slug }, search: { locale: "en" }, inputs: { locale: "en" } })),',
      "  async load(context) {",
      '    if (context.request !== undefined || Object.hasOwn(context, "querySearch")) throw new Error("static load received a request");',
      '    context.tags.set(["cleared-leaf"]);',
      "    context.tags.set([]);",
      "    await appendFile(" +
        JSON.stringify(join(root, "loader-events.txt")) +
        ', "leaf:" + context.params.slug + "\\n");',
      '    if (context.params.slug === "blocked") {',
      '      const headers = new Headers({ "content-type": "application/octet-stream", "x-static-terminal": "retained", vary: "X-Caller", "cache-control": "public, max-age=60" });',
      '      headers.append("set-cookie", "first=1; Path=/");',
      '      headers.append("set-cookie", "second=2; Path=/");',
      '      return new Response(new Uint8Array([0, 255, 65]), { status: 403, statusText: "Forbidden Here", headers });',
      "    }",
      '    return { label: "leaf:" + context.params.slug + ":" + context.inputs.locale };',
      "  },",
      "});",
      "",
    ].join("\n"),
  );
  await writeFile(
    join(root, "src/routes/articles/[slug]/+page.tsx"),
    [
      'import * as client from "hesperia/client";',
      'import type { StaticPage } from "hesperia";',
      'export default function Article(props: StaticPage.Props<"/articles/[slug]", { locale: string }>) {',
      "  const count = client.state(0);",
      '  const root = props.routeData["/"]();',
      '  const leaf = props.routeData["/articles/[slug]"]();',
      '  return <main><output id="root-data">{root.label}</output><output id="leaf-data">{leaf.label}</output><button id="loaded-count" on:click={() => count.update((value) => value + 1)}>{count()}</button></main>;',
      "}",
      "",
    ].join("\n"),
  );

  const prepared = await prepareBuild(root);

  if (prepared.buildKind !== "production-static-v1")
    throw new Error("The requestless loader fixture must produce a standalone static build");

  const directory = await writeBuild(root, prepared);
  const captured = await readTargetedBuild(directory);

  if (!("staticFiles" in captured.inventory))
    throw new Error("Static page bytes were not read back");

  const pageRecord = captured.inventory.hosting.staticPages.find(
    (page) => page.logicalPathname === "/articles/hello",
  );

  if (!pageRecord) throw new Error("The ordinary loader result has no generated page");

  expect(pageRecord.tags).toHaveLength(5);
  expect(new Set(pageRecord.tags)).toEqual(
    new Set(["root", "shared", "section", "leaf", "root-dynamic"]),
  );

  const terminalRecord = captured.inventory.hosting.staticPages.find(
    (page) => page.logicalPathname === "/articles/blocked",
  );

  if (!terminalRecord) throw new Error("The terminal loader result has no generated page");
  expect(terminalRecord.tags).toHaveLength(5);
  expect(new Set(terminalRecord.tags)).toEqual(
    new Set(["root", "shared", "section", "leaf", "root-dynamic"]),
  );

  const pageFile = captured.inventory.staticFiles.get(pageRecord.path);

  if (!pageFile) throw new Error("The ordinary loader result has no generated page file");

  const body = await pageFile.text();

  expect(body).toContain("root:hello");
  expect(body).toContain("leaf:hello:en");
  const events = (await readFile(join(root, "loader-events.txt"), "utf8")).trim().split("\n");

  expect(events).toHaveLength(4);

  for (const slug of ["hello", "blocked"]) {
    expect(events.filter((event) => event === "root:" + slug)).toHaveLength(1);
    expect(events.filter((event) => event === "leaf:" + slug)).toHaveLength(1);
    expect(events.indexOf("root:" + slug)).toBeLessThan(events.indexOf("leaf:" + slug));
  }

  let server: ProjectServer | undefined;
  let browser: Browser | undefined;

  try {
    server = await previewProject(root, 0);
    const terminal = await fetch(new URL("/articles/blocked?locale=en", server.url), {
      headers: { accept: "application/octet-stream" },
    });

    expect(terminal.status).toBe(403);
    expect(terminal.statusText).toBe("Forbidden Here");
    expect(terminal.headers.get("content-type")).toBe("application/octet-stream");
    expect(terminal.headers.get("x-static-terminal")).toBe("retained");
    expect(terminal.headers.get("vary")).toBe("X-Caller");
    expect(terminal.headers.get("cache-control")).toBe("public, max-age=60");
    expect(terminal.headers.getSetCookie()).toStrictEqual(["first=1; Path=/", "second=2; Path=/"]);
    expect(new Uint8Array(await terminal.arrayBuffer())).toEqual(new Uint8Array([0, 255, 65]));
    const terminalHead = await fetch(new URL("/articles/blocked?locale=en", server.url), {
      method: "HEAD",
      headers: { accept: "application/octet-stream" },
    });

    expect(terminalHead.status).toBe(403);
    expect(terminalHead.headers.get("vary")).toBe("X-Caller");
    expect(await terminalHead.arrayBuffer()).toHaveProperty("byteLength", 0);
    expect((await readFile(join(root, "loader-events.txt"), "utf8")).trim().split("\n")).toEqual(
      events,
    );

    browser = await chromium.launch(browserLaunchOptions("chromium"));
    const page = await browser.newPage();
    const errors: string[] = [];

    page.on("pageerror", (error) => errors.push(error.message));
    const response = await page.goto(new URL("/articles/hello?locale=en", server.url).href);

    if (!response) throw new Error("The generated page returned no response");

    expect(response.status()).toBe(200);
    expect(await response.text()).toBe(body);
    expect(await page.locator("#root-data").textContent()).toBe("root:hello");
    expect(await page.locator("#leaf-data").textContent()).toBe("leaf:hello:en");
    expect((await readFile(join(root, "loader-events.txt"), "utf8")).trim().split("\n")).toEqual(
      events,
    );
    await page.locator("#loaded-count").click();
    await page.waitForFunction(() => document.querySelector("#loaded-count")?.textContent === "1");
    expect(errors).toStrictEqual([]);
    expect((await readFile(join(root, "loader-events.txt"), "utf8")).trim().split("\n")).toEqual(
      events,
    );
    await page.close();
  } finally {
    await browser?.close();
    await server?.close();
  }
}, 240_000);

function expectVaryDimensions(value: string | null): void {
  const fields = (value ?? "").split(",").map((item) => item.trim().toLowerCase());
  const dimensions = new Set(fields);

  expect(dimensions.has("accept")).toBe(true);
  expect(dimensions.has("accept-language")).toBe(true);
  expect(dimensions.has("cookie")).toBe(true);
  expect(fields.filter((field) => field === "accept-language")).toHaveLength(1);
}

test("a hydrated standalone SSG build selects bound variants and restores the live query reader", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-hydrated-static-"));

  roots.push(root);

  await linkFrameworkPackages(root, { hosting: true });

  await mkdir(join(root, "src", "routes", "catalog"), { recursive: true });

  await writeFile(
    join(root, "hesperia.config.json"),
    JSON.stringify({ target: { version: 1, runtime: "bun", profile: "hono" } }),
  );

  await writeFile(
    join(root, "app.tsx"),
    [
      "export default function App(props: { children: () => unknown }) {",
      "  return (",
      "    <html>",
      "      <head><title>Hydrated static page</title></head>",
      "      <body>{props.children()}</body>",
      "    </html>",
      "  );",
      "}",
      "",
    ].join("\n"),
  );

  await writeFile(
    join(root, "src/routes/+layout.tsx"),
    [
      'import * as client from "hesperia/client";',
      'import type { Page, Rendered } from "hesperia";',
      "",
      "export default function Layout(",
      "  props: Page.Props<{ queryParams: { tracking?: string }; children: Rendered }>,",
      ") {",
      '  const tracking = client.state("unread");',
      "",
      "  return (",
      '    <section id="static-adoption-layout">',
      '      <output id="static-adoption-query">{tracking()}</output>',
      '      <button id="static-adoption-query-read"',
      "        on:click={() => tracking.update(() =>",
      '          props.queryParams().get("tracking") ?? "missing")}',
      "      >",
      "        Read tracking",
      "      </button>",
      "      {props.children()}",
      "    </section>",
      "  );",
      "}",
      "",
    ].join("\n"),
  );

  await writeFile(
    join(root, "src/routes/+route.ts"),
    [
      'import { route } from "hesperia/routing";',
      'export default route({ headers: { "Cache-Control": "public, max-age=120", Vary: "ACCEPT-LANGUAGE", "X-Layer": "root" } });',
      "",
    ].join("\n"),
  );

  await writeFile(
    join(root, "src/routes/catalog/+route.ts"),
    [
      'import { route } from "hesperia/routing";',
      "",
      "export default route({",
      "  render: {",
      '    clientRender: "required",',
      '    ssr: "forbidden",',
      '    stream: "forbidden",',
      '    ssg: "required",',
      '    hydration: "required",',
      "  },",
      '  headers: { "cache-control": "public, max-age=60", "x-layer": "leaf" },',
      "  inputs: {",
      '    locale: { query: "locale" },',
      '    language: { header: "Accept-Language" },',
      '    theme: { cookie: "theme" },',
      "    $schema: {",
      '      "~standard": {',
      "        version: 1,",
      '        vendor: "static-continuity-browser-test",',
      "        validate(value) {",
      "          const input = value as { readonly locale?: unknown; readonly language?: unknown; readonly theme?: unknown };",
      '          if (typeof input.locale !== "string" || typeof input.language !== "string" || typeof input.theme !== "string")',
      '            return { issues: [{ message: "locale, language, and theme are required" }] };',
      "          return {",
      "            value: {",
      "              locale: input.locale.toLowerCase(),",
      "              language: input.language.toLowerCase(),",
      "              theme: input.theme.toLowerCase(),",
      "            },",
      "          };",
      "        },",
      "      },",
      "    },",
      "  },",
      "  entries: async () => [",
      '    { params: {}, search: { locale: "en" }, inputs: { locale: "en", language: "en", theme: "light" } },',
      '    { params: {}, search: { locale: "en" }, inputs: { locale: "en", language: "pt", theme: "light" } },',
      '    { params: {}, search: { locale: "en" }, inputs: { locale: "en", language: "en", theme: "dark" } },',
      "  ],",
      "});",
      "",
    ].join("\n"),
  );

  await writeFile(
    join(root, "src/routes/catalog/+page.tsx"),
    [
      'import * as client from "hesperia/client";',
      'import type { StaticPage } from "hesperia";',
      "",
      'export default function Page(props: StaticPage.Props<"/catalog", { locale: string; language: string; theme: string }>) {',
      "  const count = client.state(0);",
      "",
      "  return (",
      '    <main id="static-adoption-page">',
      '      <output id="static-adoption-language">{props.inputs.language}</output>',
      '      <output id="static-adoption-theme">{props.inputs.theme}</output>',
      '      <span id="static-adoption-count">{count()}</span>',
      '      <button id="static-adoption-increment" on:click={() => count.update((value) => value + 1)}>',
      "        Increment",
      "      </button>",
      "    </main>",
      "  );",
      "}",
      "",
    ].join("\n"),
  );

  const prepared = await prepareBuild(root);

  if (prepared.buildKind !== "production-static-v1")
    throw new Error("The hydrated Bun/Hono SSG fixture must produce a standalone static build");

  const preparedPages = prepared.hosting.staticPages;

  expect(preparedPages).toHaveLength(3);
  expect(new Set(preparedPages.map((item) => item.routeId)).size).toBe(1);
  expect(preparedPages.every((item) => item.logicalPathname === "/catalog")).toBe(true);
  expect(new Set(preparedPages.map((item) => item.variantId)).size).toBe(3);

  for (const item of preparedPages) {
    expect(item.variantId).toMatch(/^[a-f0-9]{64}$/u);
    expect(item.path).toBe("pages/" + item.variantId + ".html");
  }

  const publishedDirectory = await writeBuild(root, prepared);
  const captured = await readTargetedBuild(publishedDirectory);

  if (!("staticFiles" in captured.inventory))
    throw new Error("The public build reader did not return standalone static page bytes");

  expect(captured.inventory.hosting.staticPages).toStrictEqual(preparedPages);

  expect([...captured.inventory.staticFiles.keys()].sort()).toStrictEqual(
    preparedPages.map((item) => item.path).sort(),
  );

  const readbackPages = new Map<
    string,
    { readonly page: (typeof preparedPages)[number]; readonly bytes: Blob; readonly html: string }
  >();

  for (const pageRecord of captured.inventory.hosting.staticPages) {
    const bytes = captured.inventory.staticFiles.get(pageRecord.path);

    if (!bytes) throw new Error("The public build reader omitted a generated variant");

    const html = await bytes.text();
    const outputText = (id: string): string | undefined =>
      new RegExp(`<output\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)<\\/output>`, "u")
        .exec(html)?.[1]
        ?.replace(/<!--[\s\S]*?-->/gu, "")
        .trim();
    const language = outputText("static-adoption-language");
    const theme = outputText("static-adoption-theme");
    const key = language && theme ? `${language}/${theme}` : undefined;

    if (!key || readbackPages.has(key))
      throw new Error("The public build reader did not return each unique input variant");

    expect(pageRecord.sha256).toBe(sha256(new TextEncoder().encode(html)));
    expect(html).toContain('id="static-adoption-count"');
    readbackPages.set(key, { page: pageRecord, bytes, html });
  }

  expect([...readbackPages.keys()].sort()).toStrictEqual(["en/dark", "en/light", "pt/light"]);

  const english = readbackPages.get("en/light");
  const portuguese = readbackPages.get("pt/light");
  const dark = readbackPages.get("en/dark");

  if (!english || !portuguese || !dark)
    throw new Error("The public build reader omitted an expected input variant");

  expect(english.page.variantId).not.toBe(portuguese.page.variantId);
  expect(english.page.path).not.toBe(portuguese.page.path);
  expect(english.page.routeId).toBe(portuguese.page.routeId);
  expect(english.page.logicalPathname).toBe(portuguese.page.logicalPathname);
  expect(dark.page.variantId).not.toBe(english.page.variantId);

  const resumeAssetURL = (html: string): string => {
    const value = /<script type="module" src="([^"]+)"[^>]*data-hesperia-resume-entry=/u.exec(
      html,
    )?.[1];

    if (!value) throw new Error("A generated static page has no resume module URL");

    return value;
  };

  expect(resumeAssetURL(english.html)).not.toBe(resumeAssetURL(portuguese.html));
  expect(resumeAssetURL(english.html)).not.toBe(resumeAssetURL(dark.html));

  const staticCarrier = (html: string): string => {
    const value =
      /<script type="application\/json" data-hesperia-resume="">([\s\S]*?)<\/script>/u.exec(
        html,
      )?.[1];

    if (!value) throw new Error("A generated static page has no resume carrier");

    return value;
  };

  for (const page of [english, portuguese, dark]) {
    const carrier = JSON.parse(staticCarrier(page.html)) as {
      readonly kind: string;
      readonly version: number;
      readonly route: { readonly request: Record<string, unknown> };
    };

    expect(carrier.kind).toBe("hesperia-static-route-adoption");
    expect(carrier.version).toBe(2);
    expect(carrier.route.request.kind).toBe("static-variant");
    expect(carrier.route.request.variantId).toBe(page.page.variantId);
    expect(Object.hasOwn(carrier.route.request, "href")).toBe(false);
    expect(Object.hasOwn(carrier.route.request, "querySearch")).toBe(false);
  }

  let server: ProjectServer | undefined;
  let browser: Browser | undefined;

  try {
    server = await previewProject(root, 0);

    const head = await fetch(new URL("/catalog?locale=EN&tracking=head", server.url), {
      method: "HEAD",
      headers: { accept: "text/html", "accept-language": "EN", cookie: "theme=light" },
    });

    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(english.bytes.size));
    expectVaryDimensions(head.headers.get("vary"));
    expect(head.headers.get("cache-control")).toBe("public, max-age=60");
    expect(head.headers.get("x-layer")).toBe("leaf");
    expect(await head.text()).toBe("");

    const missing = await fetch(new URL("/missing", server.url), {
      headers: { accept: "text/html" },
    });

    expect(missing.status).toBe(404);

    const unbuilt = await fetch(new URL("/catalog?locale=en&tracking=unknown", server.url), {
      headers: {
        accept: "text/html",
        "accept-language": "DE",
        cookie: "theme=light",
      },
    });

    expect(unbuilt.status).toBe(404);
    expectVaryDimensions(unbuilt.headers.get("vary"));

    const missingCookie = await fetch(new URL("/catalog?locale=en", server.url), {
      headers: { accept: "text/html", "accept-language": "en" },
    });

    expect(missingCookie.status).toBe(404);
    expectVaryDimensions(missingCookie.headers.get("vary"));

    browser = await chromium.launch(browserLaunchOptions("chromium"));

    const page = await browser.newPage();
    const errors: string[] = [];

    page.on("pageerror", (error) => errors.push(error.message));

    await page.addInitScript(() => {
      const observed = window as Window & {
        __staticSsgOriginalButton?: HTMLButtonElement;
      };
      const capture = () => {
        const button = document.querySelector<HTMLButtonElement>("#static-adoption-increment");

        if (button && observed.__staticSsgOriginalButton === undefined)
          observed.__staticSsgOriginalButton = button;
      };

      new MutationObserver(capture).observe(document, { childList: true, subtree: true });
      capture();
    });

    const targets: readonly {
      readonly url: URL;
      readonly key: "en/light" | "pt/light" | "en/dark";
      readonly language: string;
      readonly theme: string;
    }[] = [
      {
        url: new URL("/catalog?locale=en&tracking=same#one", server.url),
        key: "en/light",
        language: "EN",
        theme: "light",
      },
      {
        url: new URL("/catalog/?locale=EN&tracking=b#two", server.url),
        key: "en/light",
        language: "en",
        theme: "light",
      },
      {
        url: new URL("/catalog?locale=en&tracking=same#three", server.url),
        key: "pt/light",
        language: "PT",
        theme: "light",
      },
      {
        url: new URL("/catalog?locale=en&tracking=same#four", server.url),
        key: "en/dark",
        language: "EN",
        theme: "dark",
      },
    ];
    const bodies: string[] = [];

    for (const target of targets) {
      const targetLanguage = target.key.split("/")[0];
      const targetTracking = target.url.searchParams.get("tracking");

      if (targetLanguage === undefined || targetTracking === null)
        throw new Error("The static adoption target lacks its language or tracking query");

      await page.setExtraHTTPHeaders({ "Accept-Language": target.language });
      await page
        .context()
        .addCookies([{ name: "theme", value: target.theme, url: server.url.toString() }]);

      const response = await page.goto(target.url.href, { waitUntil: "load", timeout: 10_000 });

      if (!response) throw new Error("The static document navigation returned no response");

      expect(response.status()).toBe(200);
      expectVaryDimensions(response.headers()["vary"] ?? null);
      expect(response.headers()["cache-control"]).toBe("public, max-age=60");
      expect(response.headers()["x-layer"]).toBe("leaf");

      const actualHtml = await response.text();
      const expectedPage = readbackPages.get(target.key);

      if (!expectedPage) throw new Error("The browser target has no readback variant");

      expect(actualHtml).toBe(expectedPage.html);
      bodies.push(actualHtml);

      expect(await page.evaluate(() => document.URL)).toBe(target.url.href);

      expect(
        await page.evaluate(() => ({
          search: window.location.search,
          hash: window.location.hash,
        })),
      ).toStrictEqual({
        search: target.url.search,
        hash: target.url.hash,
      });

      expect(
        await page.evaluate(() => {
          const observed = window as Window & {
            __staticSsgOriginalButton?: HTMLButtonElement;
          };

          return observed.__staticSsgOriginalButton !== undefined;
        }),
      ).toBe(true);

      expect(await page.locator("#static-adoption-language").textContent()).toBe(targetLanguage);
      expect(await page.locator("#static-adoption-theme").textContent()).toBe(target.theme);
      expect(await page.locator("#static-adoption-count").textContent()).toBe("0");
      expect(await page.locator("#static-adoption-query").textContent()).toBe("unread");
      expect(errors).toStrictEqual([]);

      await page.locator("#static-adoption-query-read").click();

      await page.waitForFunction(
        (expected) => document.querySelector("#static-adoption-query")?.textContent === expected,
        targetTracking,
        { timeout: 10_000 },
      );

      await page.locator("#static-adoption-increment").click();

      await page.waitForFunction(
        () => document.querySelector("#static-adoption-count")?.textContent === "1",
        null,
        { timeout: 10_000 },
      );

      const adoptedState = await page.evaluate(() => {
        const observed = window as Window & {
          __staticSsgOriginalButton?: HTMLButtonElement;
        };

        return {
          sameButton:
            observed.__staticSsgOriginalButton ===
            document.querySelector("#static-adoption-increment"),
          documentURL: document.URL,
          search: window.location.search,
          hash: window.location.hash,
          language: document.querySelector("#static-adoption-language")?.textContent,
          theme: document.querySelector("#static-adoption-theme")?.textContent,
          tracking: document.querySelector("#static-adoption-query")?.textContent,
          count: document.querySelector("#static-adoption-count")?.textContent,
        };
      });

      expect(adoptedState).toStrictEqual({
        sameButton: true,
        documentURL: target.url.href,
        search: target.url.search,
        hash: target.url.hash,
        language: targetLanguage,
        theme: target.theme,
        tracking: targetTracking,
        count: "1",
      });

      if (target.key === "pt/light") await page.goto("about:blank");
    }

    expect(bodies[0]).toBe(bodies[1]);
    expect(bodies[2]).not.toBe(bodies[0]);
    expect(bodies[3]).not.toBe(bodies[0]);
    expect(bodies).toStrictEqual(targets.map((target) => readbackPages.get(target.key)!.html));

    const assertCarrierRefusal = async (
      target: URL,
      replacementCarrier: string | undefined,
      wrongBuild: boolean,
      expectedMutation: "other-variant" | "wrong-build",
      expectedError: string,
    ): Promise<void> => {
      const refusalPage = await browser!.newPage();

      await refusalPage
        .context()
        .addCookies([{ name: "theme", value: "light", url: server!.url.toString() }]);
      const refusalErrors: string[] = [];

      refusalPage.on("pageerror", (error) => refusalErrors.push(error.message));

      await refusalPage.setExtraHTTPHeaders({ "Accept-Language": "en" });

      await refusalPage.addInitScript(
        (input: { readonly replacementCarrier: string | null; readonly wrongBuild: boolean }) => {
          const observed = window as Window & {
            __staticSsgOriginalButton?: HTMLButtonElement;
            __staticSsgCarrierMutation?: string;
            __staticSsgCarrierChanged?: boolean;
          };
          let changed = false;

          const capture = () => {
            const button = document.querySelector<HTMLButtonElement>("#static-adoption-increment");

            if (button && observed.__staticSsgOriginalButton === undefined)
              observed.__staticSsgOriginalButton = button;

            const carrier = document.querySelector<HTMLScriptElement>(
              'script[type="application/json"][data-hesperia-resume]',
            );

            if (!carrier || changed) return;

            if (input.wrongBuild) {
              const payload = JSON.parse(carrier.textContent ?? "null") as {
                route?: { buildIdentity?: string };
              } | null;

              if (!payload?.route) return;

              payload.route.buildIdentity = "deliberately-different-build";
              const replacement = JSON.stringify(payload);

              if (replacement === undefined) return;

              carrier.textContent = replacement;
              observed.__staticSsgCarrierMutation = "wrong-build";
            } else {
              if (!input.replacementCarrier) return;

              carrier.textContent = input.replacementCarrier;
              observed.__staticSsgCarrierMutation = "other-variant";
            }

            changed = true;
            observed.__staticSsgCarrierChanged = true;
          };

          new MutationObserver(capture).observe(document, { childList: true, subtree: true });
          capture();
        },
        { replacementCarrier: replacementCarrier ?? null, wrongBuild },
      );

      const refusal = refusalPage.waitForEvent("pageerror", { timeout: 10_000 });
      const response = await refusalPage.goto(target.href, { waitUntil: "load", timeout: 10_000 });

      if (!response) throw new Error("The static refusal navigation returned no response");

      expect(response.status()).toBe(200);
      expectVaryDimensions(response.headers()["vary"] ?? null);
      expect(await response.text()).toBe(english.html);

      const error = await refusal;

      expect(error.message).toContain(expectedError);
      expect(refusalErrors).toContain(error.message);

      const refusedState = await refusalPage.evaluate(() => {
        const observed = window as Window & {
          __staticSsgOriginalButton?: HTMLButtonElement;
          __staticSsgCarrierMutation?: string;
          __staticSsgCarrierChanged?: boolean;
        };

        return {
          sameButton:
            observed.__staticSsgOriginalButton ===
            document.querySelector("#static-adoption-increment"),
          documentURL: document.URL,
          search: window.location.search,
          hash: window.location.hash,
          language: document.querySelector("#static-adoption-language")?.textContent,
          theme: document.querySelector("#static-adoption-theme")?.textContent,
          tracking: document.querySelector("#static-adoption-query")?.textContent,
          count: document.querySelector("#static-adoption-count")?.textContent,
          carrierMutation: observed.__staticSsgCarrierMutation,
          carrierChanged: observed.__staticSsgCarrierChanged,
        };
      });

      expect(refusedState).toStrictEqual({
        sameButton: true,
        documentURL: target.href,
        search: target.search,
        hash: target.hash,
        language: "en",
        theme: "light",
        tracking: "unread",
        count: "0",
        carrierMutation: expectedMutation,
        carrierChanged: true,
      });

      await refusalPage.close();
    };

    await assertCarrierRefusal(
      new URL("/catalog?locale=en&tracking=variant-refusal#kept", server.url),
      staticCarrier(portuguese.html),
      false,
      "other-variant",
      "The static route binding differs from the generated variant",
    );

    await assertCarrierRefusal(
      new URL("/catalog?locale=en&tracking=build-refusal#kept", server.url),
      undefined,
      true,
      "wrong-build",
      "The carrier does not match the admitted build and render identity",
    );

    await page.close();
  } finally {
    await browser?.close();

    await server?.close();
  }
}, 240_000);

const workerdApplicationPrefix = "__hesperia_application__/";
const workerdVersion = WORKERD_OUTPUT_COHORT.platformVersion;
const workerdWorkspaceRoot = resolve(import.meta.dir, "../..");

type WorkerdServerCapturedBuildV4 = Extract<
  TargetedDeploymentCapturedBuildV4,
  { readonly control: { readonly kind: "server" } }
>;

interface WorkerdProjectFixture {
  readonly root: string;
  readonly output: string;
  readonly captured: WorkerdServerCapturedBuildV4;
}

interface WorkerdRecordRewriteOptions {
  readonly serverPages?: WorkerdServerCapturedBuildV4["control"]["hosting"]["serverPages"];
  readonly extraServerFiles?: readonly { readonly path: string; readonly source: string }[];
}

async function unlinkWorkerdPackages(root: string): Promise<void> {
  for (const name of [
    "workerd",
    "@cloudflare/workerd-windows-64",
    "@cloudflare/workerd-linux-64",
  ]) {
    try {
      await unlink(join(root, "node_modules", name));
    } catch (error) {
      if (
        !(typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
      )
        throw error;
    }
  }
}

async function linkWorkerdProfile(root: string): Promise<void> {
  const workspaceRequire = createRequire(join(workerdWorkspaceRoot, "package.json"));
  let wrapperManifestPath: string;

  try {
    wrapperManifestPath = workspaceRequire.resolve("workerd/package.json");
  } catch (cause) {
    throw new Error(
      "The Workerd preview owner requires workerd@" +
        workerdVersion +
        " and its matching platform package already installed in the test workspace",
      { cause },
    );
  }

  const wrapper = JSON.parse(await readFile(wrapperManifestPath, "utf8")) as {
    version?: unknown;
    optionalDependencies?: Record<string, unknown>;
  };

  if (wrapper.version !== workerdVersion)
    throw new Error("The Workerd test profile must use workerd@" + workerdVersion);

  const platformPackage =
    process.platform === "win32" && process.arch === "x64"
      ? "@cloudflare/workerd-windows-64"
      : process.platform === "linux" && process.arch === "x64"
        ? "@cloudflare/workerd-linux-64"
        : undefined;

  if (!platformPackage)
    throw new Error("The Workerd preview profile supports only win32/x64 and linux/x64");

  if (wrapper.optionalDependencies?.[platformPackage] !== workerdVersion)
    throw new Error("The Workerd test profile must pin " + platformPackage + "@" + workerdVersion);

  let platformManifestPath: string;

  try {
    platformManifestPath = createRequire(wrapperManifestPath).resolve(
      platformPackage + "/package.json",
    );
  } catch (cause) {
    throw new Error("The Workerd test profile is missing " + platformPackage, { cause });
  }

  const platform = JSON.parse(await readFile(platformManifestPath, "utf8")) as {
    version?: unknown;
    os?: unknown;
    cpu?: unknown;
  };
  const expectedOS = process.platform;
  const singlePlatform = (value: unknown, expected: string): boolean =>
    value === expected || (Array.isArray(value) && value.length === 1 && value[0] === expected);

  if (
    platform.version !== workerdVersion ||
    !singlePlatform(platform.os, expectedOS) ||
    !singlePlatform(platform.cpu, "x64")
  )
    throw new Error(
      "The Workerd platform profile must declare " +
        platformPackage +
        "@" +
        workerdVersion +
        " for " +
        expectedOS +
        "/x64",
    );

  const modules = join(root, "node_modules");
  const platformModules = join(modules, "@cloudflare");

  await mkdir(platformModules, { recursive: true });
  await symlink(dirname(wrapperManifestPath), join(modules, "workerd"), "junction");
  await symlink(
    dirname(platformManifestPath),
    join(platformModules, platformPackage.slice("@cloudflare/".length)),
    "junction",
  );
}

async function createWorkerdProjectRoot(includeCloudflareProvider = false): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "hesperia-workerd-compiler-owner-"));

  roots.push(root);

  await copyWorkerdApplicationBase(root);
  await linkFrameworkPackages(root, { hosting: true, cloudflare: includeCloudflareProvider });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify(
      {
        name: "hesperia-workerd-preview-fixture",
        ...(includeCloudflareProvider
          ? { dependencies: { "@hesperia/hosting-cloudflare": "*" } }
          : {}),
        private: true,
        type: "module",
        devDependencies: { workerd: workerdVersion },
      },
      null,
      2,
    ) + "\n",
  );
  await writeFile(
    join(root, "hesperia.config.json"),
    JSON.stringify({
      mountURL: "/dashboard",
      target: { version: 1, runtime: "workerd", profile: "module-worker" },
    }),
  );

  return root;
}

async function createWorkerdProjectFixture(
  includeRuntimeProfile: boolean,
): Promise<WorkerdProjectFixture> {
  const root = await createWorkerdProjectRoot();

  await writeWorkerdApplication(root);

  if (includeRuntimeProfile) await linkWorkerdProfile(root);

  const prepared = await prepareBuild(root).catch((error: unknown) => {
    if (typeof error === "object" && error !== null && "diagnostics" in error)
      throw new Error(
        "Workerd compiler fixture diagnostics: " + JSON.stringify(error.diagnostics),
        { cause: error },
      );

    throw error;
  });

  expect(prepared.diagnostics).toStrictEqual([]);

  if (
    !("control" in prepared) ||
    prepared.control.kind !== "server" ||
    prepared.control.productionTarget.declaration.runtime !== "workerd"
  )
    throw new Error("The Workerd fixture must produce a completed server build");

  const output = await writeBuild(root, prepared);
  const completed = await readCompletedBuildDirectory(output);

  if (
    !("deployment" in completed) ||
    completed.version !== 4 ||
    completed.control.kind !== "server" ||
    !("serverFiles" in completed.inventory) ||
    completed.control.productionTarget.declaration.runtime !== "workerd"
  )
    throw new Error("The Workerd fixture must publish a completed V4 server capture");

  const captured: WorkerdServerCapturedBuildV4 = {
    version: 4,
    control: completed.control,
    inventory: { ...completed.inventory, serverFiles: completed.inventory.serverFiles },
    deployment: completed.deployment,
  };

  return { root, output, captured };
}

test("the Cloudflare producer returns both checked Workerd roles with their actual staged bytes", async () => {
  const root = await createWorkerdProjectRoot(true);

  await unlink(join(root, "hesperia.config.json"));
  await writeFile(
    join(root, "hesperia.config.ts"),
    'export default { mountURL: "/dashboard", invalidation: { initialDeadlineMs: 12345, latestLookupGraceMs: 0 }, target: { version: 1, runtime: "workerd", profile: "module-worker" } };\n',
    { flag: "wx" },
  );

  const adapter = {
    version: 1,
    provider: "cloudflare",
    scope: { applicationId: "app", publicationId: "site", partitionId: "default" },
    resources: {
      accountId: "account",
      workerName: "worker",
      durableObjectNamespaceId: "namespace",
      r2BucketName: "bucket",
    },
  } as const;
  const prepared = await prepareBuild(root, { adapter });

  expect(prepared.diagnostics).toStrictEqual([]);

  if (
    prepared.buildKind !== "production-server-v3" ||
    prepared.control.productionTarget.declaration.runtime !== "workerd"
  )
    throw new Error(
      "The Cloudflare prepareBuild caller must return its ordinary Workerd server build",
    );

  const closureBlob = prepared.serverFiles.get("closure-evidence.json");

  if (!closureBlob) throw new Error("The ordinary server build omitted its closure evidence");

  const evidence = JSON.parse(await closureBlob.text()) as {
    readonly buildIdentity: string;
    readonly inputSelection: {
      readonly adapterBuildBinding: { readonly setup: unknown; readonly baseIdentity: string };
      readonly configuration: unknown;
      readonly invalidationPolicyResolution: unknown;
      readonly identityInput: {
        readonly configuration: unknown;
        readonly invalidationPolicyResolution: unknown;
      };
      readonly inputSelectionEvidence: { readonly invalidationPolicyResolution: unknown };
    };
    readonly targets: {
      readonly server: {
        readonly checked: {
          readonly nativeRequestGraph: {
            readonly invocation: {
              readonly requestRoots: readonly string[];
              readonly bootstrapRoots: readonly string[];
            };
          };
        };
        readonly delivered: { readonly invocation: { readonly entrypoints: readonly string[] } };
      };
    };
    readonly generatedNativeArtifactMap: readonly GeneratedNativeArtifactV1[];
    readonly rawNativeArtifactMap: {
      readonly internalArtifactPath: string;
      readonly sources: readonly {
        readonly filename: string;
        readonly packageName: string;
        readonly artifactPath: string;
        readonly sha256: string;
      }[];
      readonly manifests: readonly {
        readonly filename: string;
        readonly packageName: string;
        readonly artifactPath: string;
        readonly sha256: string;
      }[];
    };
    readonly outputCapture: {
      readonly native: {
        readonly bundle: { readonly sourceEmission: unknown };
        readonly compilerModules: readonly NativeCompilerModuleV1[];
        readonly stagedFiles: readonly {
          readonly sourceFilename: string;
          readonly artifactPath: string;
          readonly source: string;
          readonly sha256: string;
        }[];
      };
    };
  };
  const sourceEmission = snapshotNativeSourceEmission(
    evidence.outputCapture.native.bundle.sourceEmission,
  );
  const { census, final, invocation, selection } = sourceEmission;
  const entrypoints = invocation.entrypoints;
  const joint = final.joint;

  if (!selection || !entrypoints || !census.joint || !joint)
    throw new Error("The ordinary Workerd closure omitted its same-build paired emission");

  const buildIdentity = prepared.hosting.buildIdentity;

  if (!buildIdentity)
    throw new Error("The ordinary Workerd build omitted its production hosting identity");

  const [singleton, factory] = joint.roles;

  expect(selection.buildIdentity).toBe(buildIdentity);
  expect(evidence.buildIdentity).toBe(buildIdentity);
  expect(evidence.inputSelection.adapterBuildBinding.setup).toStrictEqual(adapter);
  expect(evidence.inputSelection.configuration).toMatchObject({
    invalidationBudgets: {
      initialDeadlineMs: 12345,
      recoveryAttemptMs: 30_000,
      recoveryAdmissionRetentionMs: 86_400_000,
      latestLookupGraceMs: 0,
    },
    invalidationFreshness: { mode: "revoke" },
  });
  expect(evidence.inputSelection.invalidationPolicyResolution).toMatchObject({
    version: 1,
    root,
    configurationKind: "typescript",
    authored: {
      invalidation: { initialDeadlineMs: 12345, latestLookupGraceMs: 0 },
      freshness: null,
    },
  });
  expect(evidence.inputSelection.identityInput.configuration).toStrictEqual(
    evidence.inputSelection.configuration,
  );
  expect(evidence.inputSelection.identityInput.invalidationPolicyResolution).toStrictEqual(
    evidence.inputSelection.invalidationPolicyResolution,
  );
  expect(evidence.inputSelection.inputSelectionEvidence.invalidationPolicyResolution).toStrictEqual(
    evidence.inputSelection.invalidationPolicyResolution,
  );
  expect(
    "sha256-" +
      new Bun.CryptoHasher("sha256")
        .update(JSON.stringify(evidence.inputSelection.identityInput))
        .digest("hex"),
  ).toBe(evidence.inputSelection.adapterBuildBinding.baseIdentity);
  expect(evidence.generatedNativeArtifactMap).toHaveLength(4);
  expect(invocation.external).toStrictEqual([
    "node:async_hooks",
    "node:util/types",
    "cloudflare:workers",
  ]);

  const bootstrapRoots =
    evidence.targets.server.checked.nativeRequestGraph.invocation.bootstrapRoots;
  const providerSources = evidence.rawNativeArtifactMap.sources.filter(
    (row) => row.packageName === "@hesperia/hosting-cloudflare",
  );
  const providerRoots = providerSources.filter((row) =>
    bootstrapRoots.some((filename) => resolve(root, filename) === resolve(root, row.filename)),
  );
  const providerManifest = evidence.rawNativeArtifactMap.manifests.find(
    (row) => row.packageName === "@hesperia/hosting-cloudflare",
  );

  expect(bootstrapRoots).toHaveLength(6);
  expect(providerRoots).toHaveLength(2);

  const outputRecordBlob = prepared.serverFiles.get(WORKERD_OUTPUT_ARTIFACT_PATH);
  const internalAnchor = evidence.rawNativeArtifactMap.sources.find(
    (row) => row.artifactPath === evidence.rawNativeArtifactMap.internalArtifactPath,
  );
  const anchorBlob = internalAnchor && prepared.serverFiles.get(internalAnchor.artifactPath);

  if (!outputRecordBlob || !internalAnchor || !anchorBlob)
    throw new Error("The Cloudflare build omitted its actual nonexecuted Hosting anchor");

  const outputRecord = JSON.parse(await outputRecordBlob.text()) as WorkerdOutputRecordV1;

  expect(outputRecord.artifacts.filter((row) => row.kind === "anchor")).toStrictEqual([
    {
      artifactPath: internalAnchor.artifactPath,
      kind: "anchor",
      moduleName: workerdApplicationPrefix + internalAnchor.artifactPath,
      imports: [],
    },
  ]);
  expect(Buffer.from(await anchorBlob.arrayBuffer())).toEqual(
    await readFile(resolve(root, internalAnchor.filename)),
  );
  expect(sha256(new Uint8Array(await anchorBlob.arrayBuffer()))).toBe(internalAnchor.sha256);

  if (!providerManifest)
    throw new Error(
      "The Cloudflare build omitted its actual provider bootstrap root and package manifest",
    );

  for (const artifact of [...providerSources, providerManifest]) {
    const blob = prepared.serverFiles.get(artifact.artifactPath);
    const staged = evidence.outputCapture.native.stagedFiles.find(
      (row) => row.artifactPath === artifact.artifactPath,
    );

    if (!blob || !staged)
      throw new Error("The Cloudflare provider has no captured staged artifact");

    expect(sha256(await readFile(resolve(root, artifact.filename)))).toBe(artifact.sha256);
    expect(resolve(root, staged.sourceFilename)).toBe(resolve(root, artifact.filename));
    expect(await blob.text()).toBe(staged.source);
    expect(sha256(new Uint8Array(await blob.arrayBuffer()))).toBe(staged.sha256);
  }

  expect(entrypoints).toStrictEqual([invocation.entrypoint, selection.factory.sourceFilename]);
  expect(evidence.targets.server.delivered.invocation.entrypoints).toStrictEqual(entrypoints);
  expect(evidence.targets.server.checked.nativeRequestGraph.invocation.requestRoots).toContain(
    factory.source,
  );
  expect(
    joint.roles.map(({ role, output, exportName }) => [role, output, exportName]),
  ).toStrictEqual([
    ["singleton", "entry.mjs", "default"],
    [
      "per-owner-input",
      "per-owner-entry-factory.mjs",
      "__hesperia_create_per_owner_entry_input_v1",
    ],
  ]);
  expect(joint.perOwnerOutputs).not.toContain(singleton.output);

  for (const phase of [census, final]) {
    const rootRequests = phase.requests.filter((row) => !row.importer);
    const roots = rootRequests.map((row) => resolve(root, row.specifier)).sort();

    expect(rootRequests.map((row) => row.kind)).toStrictEqual([
      "entry-point-build",
      "entry-point-build",
    ]);
    expect(roots).toStrictEqual(entrypoints.map((name) => resolve(root, name)).sort());
  }

  for (const role of joint.roles) {
    const generated = evidence.generatedNativeArtifactMap.find(
      (row) => row.artifactPath === role.output,
    );
    const output = final.outputs.find((row) => row.path === role.output);
    const blob = prepared.serverFiles.get(role.output);

    if (!generated || !output || !blob)
      throw new Error("Missing Workerd producer role: " + role.role);

    const staged = Buffer.from(await blob.arrayBuffer());
    const original = sourceEmission.originals.find(
      (row) => row.filename === generated.sourceFilename && row.origin === "compiler",
    );

    expect(original?.code).toBe(
      evidence.outputCapture.native.compilerModules.find(
        (row) => row.filename === generated.sourceFilename,
      )?.code,
    );
    expect(original).toBeDefined();
    expect(staged).toStrictEqual(Buffer.from(output.bytes, "base64"));
    expect(sha256(staged)).toBe(generated.sha256);
    expect(sha256(staged)).toBe(role.outputSha256);
  }

  await verifyCloudflareEntry(await writeBuild(root, prepared), root, "request");
}, 60_000);

async function verifyCloudflareEntry(
  output: string,
  root: string,
  expectedKind: "request" | "static-provider",
) {
  const completed = await readCompletedBuildDirectory(output);

  if (
    !("version" in completed) ||
    completed.version !== 4 ||
    !("control" in completed) ||
    completed.control.kind !== "server" ||
    completed.control.productionTarget.declaration.runtime !== "workerd" ||
    !("serverFiles" in completed.inventory)
  )
    throw new Error("The Cloudflare writer must retain its verified V4 Workerd server capture");

  const recordSource = await readFile(join(output, "hesperia-build.json"), "utf8");
  const managedBuild = await readManagedBuildRecord(output, recordSource);
  const captures = await readdir(join(output, ".captures"));

  expect(captures).toStrictEqual([managedBuild.captureId]);
  const directory = join(output, ".captures", managedBuild.captureId, "cloudflare");
  const wrangler = JSON.parse(await readFile(join(directory, "wrangler.json"), "utf8")) as {
    readonly main: string;
  };

  expect(wrangler).toMatchObject({
    main: "main.mjs",
    base_dir: ".",
    no_bundle: true,
    find_additional_modules: true,
    preserve_file_names: true,
    rules: [{ type: "ESModule", globs: ["**/*.js", "**/*.mjs"] }],
  });
  expect(await readdir(join(directory, "__hesperia_internal__"))).not.toContain("main.mjs");
  const filename = join(directory, wrangler.main);
  const mainBytes = await readFile(filename);
  const parsed = moduleImportCoverage(filename, mainBytes.toString("utf8"), true);

  expect(parsed.complete).toBe(true);
  const stagingParent = await mkdtemp(join(tmpdir(), "hesperia-cloudflare-verification-"));

  roots.push(stagingParent);
  const graph = await prepareCloudflareWranglerGraph(completed, stagingParent, root);

  expect(await readdir(stagingParent)).toStrictEqual([]);
  const { bootstrap } = graph;

  expect(bootstrap.kind).toBe(expectedKind);
  const owner = bootstrap.kind === "request" ? bootstrap.ownerPath : bootstrap.staticOwnerPath;
  const input =
    bootstrap.kind === "request" ? bootstrap.perOwnerInputPath : bootstrap.staticProviderInputPath;
  const capture = "__hesperia_internal__/capture-data.mjs";
  const application = "./" + workerdApplicationPrefix;

  expect(parsed.imports.map(({ kind, specifier }) => [kind, specifier])).toStrictEqual([
    ["static", "./" + capture],
    ["static", "./__hesperia_internal__/hosting/worker-runtime.js"],
    ["static", "node:async_hooks"],
    ["static", application + bootstrap.providerWorkerPath],
    ["re-export", application + bootstrap.providerWorkerPath],
    ["static", application + bootstrap.providerDurableObjectPath],
    ["dynamic", application + bootstrap.bridgeArtifactPath],
    ["dynamic", application + graph.entry.artifactPath],
    ["dynamic", application + owner],
    ["dynamic", application + input],
  ]);

  for (const { specifier } of parsed.imports) {
    if (specifier === "node:async_hooks") continue;

    expect(specifier.startsWith("./")).toBe(true);
    expect(specifier.split("/")).not.toContain("..");
    const path = specifier.slice(2);
    const expected =
      path === capture
        ? Buffer.from("export default " + JSON.stringify(graph.carrier) + ";\n")
        : graph.files.get(path)?.bytes;

    if (!expected) throw new Error("Missing verified Cloudflare module " + path);

    const staged = await readFile(resolve(dirname(filename), specifier));

    expect(staged.byteLength).toBeGreaterThan(0);
    expect(sha256(staged)).toBe(sha256(expected));
  }

  const localImports = new Set(
    parsed.imports.map(({ specifier }) => specifier).filter((path) => path.startsWith("./")),
  );

  return { mainBytes, localImports, cloudflareDirectory: directory };
}

async function verifyCloudflareStaticAgeCapture(
  regeneration: { readonly revalidateAfterMs: number | false } | undefined,
): Promise<void> {
  const root = await createWorkerdProjectRoot(true);

  await rm(join(root, "src/routes/+page.tsx"));
  await writeFile(
    join(root, "src/routes/early/+route.ts"),
    [
      'import { route } from "hesperia/routing";',
      "export default route({",
      '  render: { clientRender: "required", ssr: "required", stream: "forbidden", ssg: "forbidden", hydration: "required" },',
      "});",
      "",
    ].join("\n"),
  );
  await writeFile(
    join(root, "hesperia.config.json"),
    JSON.stringify({
      mountURL: "/dashboard",
      target: { version: 1, runtime: "workerd", profile: "module-worker" },
      ...(regeneration === undefined ? {} : { regeneration }),
    }),
  );
  const staticRoot = join(root, "src/routes/static");

  await mkdir(join(staticRoot, "present"), { recursive: true });
  await mkdir(join(staticRoot, "absent"), { recursive: true });
  await writeFile(
    join(root, "src/routes/+route.ts"),
    'import { route } from "hesperia/routing"; export default route({});\n',
  );
  await writeFile(
    join(staticRoot, "+route.ts"),
    [
      'import { route } from "hesperia/routing";',
      "export default route({",
      '  render: { clientRender: "forbidden", ssr: "forbidden", stream: "forbidden", ssg: "required", hydration: "forbidden" },',
      "});",
      "",
    ].join("\n"),
  );
  const routeFilename = join(staticRoot, "present/+route.ts");

  await writeFile(
    routeFilename,
    'import { route } from "hesperia/routing"; export default route({});\n',
  );

  for (const name of ["present", "absent"]) {
    const routeId = "/static/" + name;

    await writeFile(
      join(staticRoot, name, "+page.tsx"),
      [
        'import type { StaticPage } from "hesperia";',
        `export default function Page(_props: StaticPage.Props<${JSON.stringify(routeId)}, {}>) {`,
        `  return <main>${name}</main>;`,
        "}",
        "",
      ].join("\n"),
    );
  }

  const adapter = {
    version: 1,
    provider: "cloudflare",
    scope: { applicationId: "app", publicationId: "site", partitionId: "default" },
    resources: {
      accountId: "account",
      workerName: "worker",
      durableObjectNamespaceId: "namespace",
      r2BucketName: "bucket",
    },
  } as const;
  const prepared = await prepareBuild(root, { adapter });

  if (
    prepared.buildKind !== "production-server-v3" ||
    prepared.control.productionTarget.declaration.runtime !== "workerd"
  )
    throw new Error("The joint fixture must produce a Cloudflare Workerd server build");

  const closure = prepared.serverFiles.get("closure-evidence.json");

  if (!closure) throw new Error("The joint build omitted its closure evidence");
  const evidence = JSON.parse(await closure.text()) as {
    readonly inputSelection: {
      readonly regenerationBuildCapture: unknown;
      readonly inputSelectionEvidence: { readonly regenerationBuildCapture: unknown };
      readonly identityInput: { readonly regenerationBuildCapture: unknown };
    };
    readonly outputCapture: {
      readonly native: { readonly bundle: { readonly sourceEmission: unknown } };
    };
  };
  const selectedCapture = evidence.inputSelection.regenerationBuildCapture;

  expect(selectedCapture).toMatchObject({
    version: 2,
    configurationKind: "json",
    capture:
      regeneration === undefined ? { kind: "absent" } : { kind: "present", value: regeneration },
  });
  expect(evidence.inputSelection.inputSelectionEvidence.regenerationBuildCapture).toStrictEqual(
    selectedCapture,
  );
  expect(evidence.inputSelection.identityInput.regenerationBuildCapture).toStrictEqual(
    selectedCapture,
  );
  const emission = snapshotNativeSourceEmission(
    evidence.outputCapture.native.bundle.sourceEmission,
  );
  const role = emission.staticProviderRole;

  if (!emission.staticProvider || !role || !emission.final.joint)
    throw new Error("The joint build omitted its checked STATIC provider role");

  expect(emission.final.joint.roles.map((item) => item.role)).toStrictEqual([
    "worker-request",
    "static-provider-input",
  ]);

  for (const phase of [emission.census, emission.final]) {
    const rootRequests = phase.requests.filter((request) => !request.importer);

    expect(rootRequests).toHaveLength(2);

    for (const jointRole of emission.final.joint.roles) {
      const callbacks = rootRequests.filter(
        (request) => resolve(root, request.specifier) === resolve(root, jointRole.source),
      );

      expect(callbacks).toHaveLength(1);
      const callback = callbacks[0]!;

      expect(callback.kind).toBe("entry-point-build");
      expect(callback.selection).toBeNull();
      expect(resolve(root, callback.returned?.path ?? "")).toBe(resolve(root, jointRole.source));
      expect(callback.returned?.namespace).toBe(
        jointRole.role === "worker-request"
          ? "hesperia-native-request-generated"
          : "hesperia-native-static-generated",
      );
    }
  }

  const pages = role.staticPageInputs as readonly {
    readonly routeId: string;
    readonly declaration: { readonly kind: string };
  }[];

  expect(pages.map((page) => [page.routeId, page.declaration.kind]).sort()).toStrictEqual([
    ["/static/absent", "scanner-absent"],
    ["/static/present", "absent"],
  ]);
  expect(role.requestStaticPageInputs).toStrictEqual(role.staticPageInputs);
  const routeDigest = "sha256-" + sha256(await readFile(routeFilename));

  expect(
    emission.census.requests.some(
      (item) =>
        item.kind === "dynamic-import" &&
        resolve(root, item.importer) === resolve(root, emission.invocation.entrypoint) &&
        item.selection?.kind === "resolved" &&
        resolve(root, item.selection.filename) === resolve(routeFilename) &&
        item.selection.digest === routeDigest &&
        item.returned?.namespace?.startsWith("hesperia-native-request-") === true,
    ),
  ).toBe(true);

  const output = await writeBuild(root, prepared);
  const { mainBytes } = await verifyCloudflareEntry(output, root, "static-provider");
  const mainSource = mainBytes.toString("utf8");
  const readGeneratedJson = (prefix: string): unknown => {
    const matches = mainSource
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith(prefix));

    if (matches.length !== 1 || !matches[0]!.endsWith(";"))
      throw new Error("Generated Cloudflare startup has no unique " + prefix);

    return JSON.parse(matches[0]!.slice(prefix.length, -1));
  };
  const requestPolicy = readGeneratedJson("const requestPolicyBuild = ") as {
    readonly regenerationBuildObservation: unknown;
  };
  const authorityObservation = readGeneratedJson("const regenerationBuildObservation = ");
  const expectedObservation = {
    kind: "build-observed",
    version: 2,
    configurationKind: "json",
    configurationSourceDigest: sha256(await readFile(join(root, "hesperia.config.json"))),
    capture:
      regeneration === undefined ? { kind: "absent" } : { kind: "present", value: regeneration },
  };

  expect(requestPolicy.regenerationBuildObservation).toStrictEqual(expectedObservation);
  expect(authorityObservation).toStrictEqual(expectedObservation);
  console.log(
    "cloudflare-v2-startup-provenance " +
      JSON.stringify({
        case:
          regeneration === undefined
            ? "omitted"
            : regeneration.revalidateAfterMs === false
              ? "disabled"
              : "interval",
        mainSha256: sha256(mainBytes),
        observation: expectedObservation,
      }),
  );
}

test.each([
  { name: "omitted", regeneration: undefined },
  { name: "disabled", regeneration: { revalidateAfterMs: false as const } },
  { name: "interval", regeneration: { revalidateAfterMs: 2_000 } },
])(
  "the Cloudflare joint build verifies age capture: $name",
  async ({ regeneration }) => {
    await verifyCloudflareStaticAgeCapture(regeneration);
  },
  240_000,
);

async function resealWorkerdCapture(
  captured: WorkerdServerCapturedBuildV4,
  record: WorkerdOutputRecordV1,
  options: WorkerdRecordRewriteOptions = {},
): Promise<WorkerdServerCapturedBuildV4> {
  const recordSource = encodeWorkerdOutputRecord(record);
  const serverFiles = new Map(captured.inventory.serverFiles);

  serverFiles.set(WORKERD_OUTPUT_ARTIFACT_PATH, new Blob([recordSource]));

  for (const module of options.extraServerFiles ?? [])
    serverFiles.set(module.path, new Blob([module.source]));

  const serverArtifacts: { path: string; sha256: string }[] = [];

  for (const [path, file] of serverFiles) {
    serverArtifacts.push({
      path,
      sha256: sha256(new Uint8Array(await file.arrayBuffer())),
    });
  }

  serverArtifacts.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );

  const hosting: HostingRecordV3 = {
    ...captured.control.hosting,
    ...(options.serverPages ? { serverPages: options.serverPages } : {}),
    serverArtifacts,
  };
  const control = snapshotTargetedControl({
    version: 3,
    kind: "server",
    productionTarget: captured.control.productionTarget,
    hosting,
  });

  if (control.kind !== "server")
    throw new Error("The resealed Workerd negative control requires server hosting");

  const resealed: WorkerdServerCapturedBuildV4 = {
    version: 4,
    control,
    inventory: {
      ...captured.inventory,
      hosting: control.hosting,
      serverFiles,
    },
    deployment: captured.deployment,
  };

  return resealed;
}

function stagedModulePath(config: string, moduleName: string, kind: "esModule" | "json"): string {
  const row = config
    .split("\n")
    .find((line) => line.includes("(name = " + JSON.stringify(moduleName) + ","));
  const relativePath = row?.match(new RegExp("\\b" + kind + ' = embed "([^"]+)"', "u"))?.[1];

  if (!relativePath)
    throw new Error("Workerd config has no " + kind + " registration for " + moduleName);

  return relativePath;
}

test("Workerd package stages exact module bytes from a compiler-produced capture", async () => {
  const fixture = await createWorkerdProjectFixture(false);
  const stagingParent = await mkdtemp(join(tmpdir(), "hesperia-workerd-package-positive-"));

  roots.push(stagingParent);

  const outputRecordBlob = fixture.captured.inventory.serverFiles.get(WORKERD_OUTPUT_ARTIFACT_PATH);

  if (!outputRecordBlob)
    throw new Error("The compiler-produced Workerd capture has no output record");

  const outputRecordSource = await outputRecordBlob.text();
  const outputRecord = JSON.parse(outputRecordSource) as WorkerdOutputRecordV1;
  const recordArtifact = outputRecord.artifacts.find(
    (artifact) => artifact.artifactPath === WORKERD_OUTPUT_ARTIFACT_PATH,
  );

  expect(recordArtifact?.kind).toBe("json");
  expect(await readdir(stagingParent)).toStrictEqual([]);

  const pkg = await prepareWorkerdPackage(fixture.captured, stagingParent);
  let lease: Awaited<ReturnType<typeof acquireWorkerdPackageForPreview>> | undefined;

  try {
    lease = await acquireWorkerdPackageForPreview(pkg);

    const config = await readFile(lease.configPath, "utf8");
    const nested = "__hesperia_internal__/main.mjs";
    const main = stagedModulePath(config, nested, "esModule");

    expect(config).not.toContain('name = "main.mjs", esModule = embed');
    const bytes = await readFile(join(lease.directory, main), "utf8");
    const imports = moduleImportCoverage(nested, bytes, true);

    expect(imports.complete).toBe(true);
    const paths = imports.imports.map(({ specifier }) => specifier);

    expect(paths).toContain("./capture-data.mjs");
    expect(paths).toContain("./hosting/worker-runtime.js");
    expect(paths).toContain("../" + workerdApplicationPrefix + outputRecord.entry.artifactPath);

    for (const artifact of outputRecord.artifacts) {
      const original = fixture.captured.inventory.serverFiles.get(artifact.artifactPath);

      if (!original)
        throw new Error(
          "The compiler-produced Workerd artifact is missing: " + artifact.artifactPath,
        );

      if (artifact.kind === "anchor") {
        expect(config).not.toContain(
          JSON.stringify(workerdApplicationPrefix + artifact.artifactPath),
        );

        continue;
      }

      const kind = artifact.kind === "json" ? "json" : "esModule";
      const stagedPath = stagedModulePath(
        config,
        workerdApplicationPrefix + artifact.artifactPath,
        kind,
      );

      expect(await readFile(join(lease.directory, stagedPath))).toEqual(
        Buffer.from(await original.arrayBuffer()),
      );
    }
  } finally {
    await lease?.release();
  }

  expect(await readdir(stagingParent)).toStrictEqual([]);

  const closureBlob = fixture.captured.inventory.serverFiles.get("closure-evidence.json");

  if (!closureBlob)
    throw new Error("The compiler-produced Workerd capture has no closure evidence");

  const evidence = JSON.parse(await closureBlob.text()) as {
    readonly rawNativeArtifactMap: {
      readonly internalArtifactPath: string;
      readonly sources: readonly { readonly artifactPath: string }[];
    };
  };
  const executable = evidence.rawNativeArtifactMap.sources.find(
    (row) =>
      row.artifactPath !== evidence.rawNativeArtifactMap.internalArtifactPath &&
      outputRecord.artifacts.some(
        (artifact) => artifact.artifactPath === row.artifactPath && artifact.kind === "esModule",
      ),
  );
  const original =
    executable && fixture.captured.inventory.serverFiles.get(executable.artifactPath);

  if (!executable || !original)
    throw new Error("The compiler-produced Workerd capture has no installed executable source");

  const forged = await resealWorkerdCapture(fixture.captured, outputRecord, {
    extraServerFiles: [
      {
        path: executable.artifactPath,
        source: (await original.text()) + '\nthrow new Error("unapproved Workerd module body");\n',
      },
    ],
  });

  await expect(prepareWorkerdPackage(forged, stagingParent)).rejects.toThrow(
    "Staged native framework bytes differ from the installed package: " + executable.artifactPath,
  );
  expect(await readdir(stagingParent)).toStrictEqual([]);
}, 120_000);

test("Workerd package rejects an invented import absent from the compiled entry before staging", async () => {
  const fixture = await createWorkerdProjectFixture(false);
  const outputRecordBlob = fixture.captured.inventory.serverFiles.get(WORKERD_OUTPUT_ARTIFACT_PATH);

  if (!outputRecordBlob)
    throw new Error("The compiler-produced Workerd capture has no output record");

  const outputRecord = JSON.parse(await outputRecordBlob.text()) as WorkerdOutputRecordV1;
  const selectedEntry = outputRecord.artifacts.find(
    (artifact) => artifact.artifactPath === outputRecord.entry.artifactPath,
  );

  if (!selectedEntry)
    throw new Error("The compiler-produced Workerd capture has no selected entry module");

  const entryDirectory = selectedEntry.artifactPath.split("/").slice(0, -1).join("/");
  const extraName = "uncompiled-workerd-module.mjs";
  const extraPath = entryDirectory ? entryDirectory + "/" + extraName : extraName;
  const extraSpecifier = "./uncompiled-workerd-module.mjs";
  const extraImport: WorkerdOutputRecordV1["artifacts"][number]["imports"][number] = {
    kind: "module",
    specifier: extraSpecifier,
    artifactPath: extraPath,
  };
  const extraArtifact: WorkerdOutputRecordV1["artifacts"][number] = {
    artifactPath: extraPath,
    kind: "esModule",
    moduleName: workerdApplicationPrefix + extraPath,
    imports: [],
  };
  const rewrittenRecord: WorkerdOutputRecordV1 = {
    ...outputRecord,
    artifacts: [
      ...outputRecord.artifacts.map((artifact) =>
        artifact.artifactPath === selectedEntry.artifactPath
          ? {
              ...artifact,
              imports: [...artifact.imports, extraImport].sort((left, right) =>
                left.specifier < right.specifier ? -1 : left.specifier > right.specifier ? 1 : 0,
              ),
            }
          : artifact,
      ),
      extraArtifact,
    ].sort((left, right) =>
      left.artifactPath < right.artifactPath ? -1 : left.artifactPath > right.artifactPath ? 1 : 0,
    ),
  };
  const forged = await resealWorkerdCapture(fixture.captured, rewrittenRecord, {
    extraServerFiles: [{ path: extraPath, source: "export const uncompiledWorkerdModule = true;" }],
  });
  const stagingParent = await mkdtemp(join(tmpdir(), "hesperia-workerd-package-import-mismatch-"));

  roots.push(stagingParent);

  expect(await readdir(stagingParent)).toStrictEqual([]);
  await expect(prepareWorkerdPackage(forged, stagingParent)).rejects.toThrow(
    "Workerd application imports differ from the completed output record",
  );
  expect(await readdir(stagingParent)).toStrictEqual([]);
}, 120_000);

test("Workerd package rejects an actual module import of its packaging record", async () => {
  const fixture = await createWorkerdProjectFixture(false);
  const outputBlob = fixture.captured.inventory.serverFiles.get(WORKERD_OUTPUT_ARTIFACT_PATH);

  if (!outputBlob) throw new Error("The compiler-produced Workerd capture has no output record");

  const output = JSON.parse(await outputBlob.text()) as WorkerdOutputRecordV1;
  const entry = output.artifacts.find(
    (artifact) => artifact.artifactPath === output.entry.artifactPath,
  );
  const entryBlob = entry && fixture.captured.inventory.serverFiles.get(entry.artifactPath);

  if (!entry || !entryBlob) throw new Error("The compiler-produced Workerd capture has no entry");

  const directory = entry.artifactPath.split("/").slice(0, -1);
  const specifier = directory.length
    ? "../".repeat(directory.length) + WORKERD_OUTPUT_ARTIFACT_PATH
    : "./" + WORKERD_OUTPUT_ARTIFACT_PATH;
  const rewritten: WorkerdOutputRecordV1 = {
    ...output,
    artifacts: output.artifacts.map((artifact) =>
      artifact.artifactPath === entry.artifactPath
        ? {
            ...artifact,
            imports: [
              ...artifact.imports,
              { kind: "module" as const, specifier, artifactPath: WORKERD_OUTPUT_ARTIFACT_PATH },
            ].sort((left, right) =>
              left.specifier < right.specifier ? -1 : left.specifier > right.specifier ? 1 : 0,
            ),
          }
        : artifact,
    ),
  };
  const forged = await resealWorkerdCapture(fixture.captured, rewritten, {
    extraServerFiles: [
      {
        path: entry.artifactPath,
        source: (await entryBlob.text()) + "\nimport " + JSON.stringify(specifier) + ";\n",
      },
    ],
  });
  const stagingParent = await mkdtemp(join(tmpdir(), "hesperia-workerd-package-metadata-import-"));

  roots.push(stagingParent);
  expect(await readdir(stagingParent)).toStrictEqual([]);
  await expect(prepareWorkerdPackage(forged, stagingParent)).rejects.toThrow(
    "Workerd application modules cannot import the packaging record",
  );
  expect(await readdir(stagingParent)).toStrictEqual([]);
}, 120_000);

test("Workerd package rejects a missing export selected from a compiler-produced entry", async () => {
  const fixture = await createWorkerdProjectFixture(false);
  const outputRecordBlob = fixture.captured.inventory.serverFiles.get(WORKERD_OUTPUT_ARTIFACT_PATH);

  if (!outputRecordBlob)
    throw new Error("The compiler-produced Workerd capture has no output record");

  const outputRecord = JSON.parse(await outputRecordBlob.text()) as WorkerdOutputRecordV1;
  const missingExport = "missingWorkerdEntryExport";
  const rewrittenRecord: WorkerdOutputRecordV1 = {
    ...outputRecord,
    entry: { ...outputRecord.entry, exportName: missingExport },
  };
  const serverPages = fixture.captured.control.hosting.serverPages.map((page) => ({
    ...page,
    serverEntry: { ...page.serverEntry, exportName: missingExport },
  }));
  const forged = await resealWorkerdCapture(fixture.captured, rewrittenRecord, { serverPages });
  const stagingParent = await mkdtemp(join(tmpdir(), "hesperia-workerd-package-missing-export-"));

  roots.push(stagingParent);

  expect(await readdir(stagingParent)).toStrictEqual([]);
  await expect(prepareWorkerdPackage(forged, stagingParent)).rejects.toThrow(
    "Workerd selected entry does not name an exported ESM binding",
  );
  expect(await readdir(stagingParent)).toStrictEqual([]);
}, 120_000);

test("a real Workerd preview preserves SSR, request context, and response body ownership", async () => {
  const fixture = await createWorkerdProjectFixture(true);
  const preview = await previewProject(fixture.root, 0);

  try {
    await verifyWorkerdPreviewJourney(preview.url, fixture.captured.inventory);
  } finally {
    await preview.close();
  }
}, 180_000);

interface GeneratedAssetBrowserEvent {
  readonly kind:
    | "request"
    | "response"
    | "requestfailed"
    | "pageerror"
    | "console"
    | "observererror";
  readonly url?: string;
  readonly path?: string;
  readonly origin?: string;
  readonly method?: string;
  readonly resourceType?: string;
  readonly navigation?: boolean;
  readonly status?: number;
  readonly contentType?: string | null;
  readonly expectedContentType?: string | null;
  readonly allowOrigin?: string | null;
  readonly allowCredentials?: string | null;
  readonly vary?: string | null;
  readonly cacheControl?: string | null;
  readonly contentLength?: string | null;
  readonly bodyLength?: number | null;
  readonly contentSecurityPolicy?: string | null;
  readonly bodySha256?: string | null;
  readonly expectedSha256?: string | null;
  readonly bodyReadError?: string | null;
  readonly headersReadError?: string | null;
  readonly failure?: string | null;
  readonly message?: string;
}

interface GeneratedAssetPolicyViolation {
  readonly blockedURI: string;
  readonly effectiveDirective: string;
  readonly violatedDirective: string;
  readonly disposition: string;
}

interface GeneratedAssetModuleEvaluation {
  readonly kind: "static" | "dynamic";
  readonly url: string;
}

interface GeneratedAssetAuditState {
  readonly staticEvaluations: number;
  readonly dynamicEvaluations: number;
  readonly committedEffects: number;
}

interface GeneratedAssetStartupScriptError {
  readonly url: string;
  readonly crossOrigin: string | null;
}

interface GeneratedAssetBrowserAudit {
  readonly policyViolations: GeneratedAssetPolicyViolation[];
  readonly moduleEvaluations: GeneratedAssetModuleEvaluation[];
  readonly startupScriptErrors: GeneratedAssetStartupScriptError[];
}

interface GeneratedAssetDiagnosticRecorder {
  readonly events: GeneratedAssetBrowserEvent[];
  readonly overflow: () => boolean;
  originalDocument(): Promise<{
    readonly url: string;
    readonly status: number;
    readonly body: Uint8Array;
  }>;
  flush(): Promise<void>;
}

async function recordGeneratedAssetBrowserEvents(
  page: Page,
  scenario: GeneratedAssetScenario,
  capture: InProcessTargetedDeploymentCapturedBuildV4,
): Promise<GeneratedAssetDiagnosticRecorder> {
  const events: GeneratedAssetBrowserEvent[] = [];
  const responseTasks: Promise<void>[] = [];
  const responseTaskLimit = 512;
  const responseBodyLimit = 4 * 1024 * 1024;
  const assetPins = new Map<string, { readonly sha256: string; readonly contentType: string }>();
  const publicPins = new Map<string, { readonly sha256: string; readonly contentType: string }>();
  let bytes = 0;
  let didOverflow = false;
  let originalDocumentTask: Promise<void> | undefined;
  let originalDocument:
    | { readonly url: string; readonly status: number; readonly body: Uint8Array }
    | undefined;

  for (const asset of capture.inventory.hosting.assets)
    assetPins.set(new URL(asset.path.slice(1), scenario.assetRoot).href, {
      sha256: asset.sha256,
      contentType: asset.contentType,
    });

  if ("publicFiles" in capture.inventory.hosting)
    for (const file of capture.inventory.hosting.publicFiles)
      publicPins.set(new URL(file.urlPath, scenario.appOrigin).href, {
        sha256: file.sha256,
        contentType: file.contentType,
      });

  const append = (event: GeneratedAssetBrowserEvent): void => {
    const serialized = JSON.stringify(event);

    if (serialized === undefined) {
      didOverflow = true;

      return;
    }

    const size = new TextEncoder().encode(serialized).byteLength;

    if (events.length >= 512 || bytes + size > 512 * 1024) {
      didOverflow = true;

      return;
    }

    events.push(event);
    bytes += size;
  };

  page.on("request", (request) => {
    const url = new URL(request.url());

    append({
      kind: "request",
      url: url.href,
      path: url.pathname,
      origin: url.origin,
      method: request.method(),
      resourceType: request.resourceType(),
      navigation: request.isNavigationRequest(),
    });
  });

  page.on("response", (response: BrowserResponse) => {
    if (responseTasks.length >= responseTaskLimit) {
      didOverflow = true;
      append({
        kind: "observererror",
        message: "Generated-asset response observer reached its bounded task limit",
      });

      return;
    }

    const isOriginalDocument =
      originalDocumentTask === undefined &&
      response.url() === new URL("/", scenario.appOrigin).href &&
      response.request().isNavigationRequest() &&
      response.request().frame() === page.mainFrame();

    responseTasks.push(
      (async () => {
        try {
          const url = new URL(response.url());
          let headers: Record<string, string> = {};
          let headersReadError: string | null = null;

          try {
            headers = await response.allHeaders();
          } catch (error) {
            headersReadError = error instanceof Error ? error.message.slice(0, 500) : String(error);
          }

          const expected = assetPins.get(url.href) ?? publicPins.get(url.href);
          let bodySha256: string | null = null;
          let bodyLength: number | null = null;
          let bodyReadError: string | null = null;
          const declaredLength = Number(headers["content-length"]);

          if (Number.isFinite(declaredLength) && declaredLength > responseBodyLimit) {
            bodyReadError = `Response exceeds ${responseBodyLimit} byte diagnostic body limit`;
          } else {
            try {
              const body = new Uint8Array(await response.body());

              bodyLength = body.byteLength;
              bodySha256 = body.byteLength <= responseBodyLimit ? sha256(body) : null;

              if (isOriginalDocument && body.byteLength <= responseBodyLimit)
                originalDocument = { url: url.href, status: response.status(), body };

              if (body.byteLength > responseBodyLimit)
                bodyReadError = `Response exceeds ${responseBodyLimit} byte diagnostic body limit`;
            } catch (error) {
              bodyReadError = error instanceof Error ? error.message.slice(0, 500) : String(error);
            }
          }

          append({
            kind: "response",
            url: url.href,
            path: url.pathname,
            origin: url.origin,
            resourceType: response.request().resourceType(),
            status: response.status(),
            contentType: headers["content-type"] ?? null,
            expectedContentType: expected?.contentType ?? null,
            allowOrigin: headers["access-control-allow-origin"] ?? null,
            allowCredentials: headers["access-control-allow-credentials"] ?? null,
            vary: headers.vary ?? null,
            cacheControl: headers["cache-control"] ?? null,
            contentLength: headers["content-length"] ?? null,
            bodyLength,
            contentSecurityPolicy: headers["content-security-policy"] ?? null,
            bodySha256,
            expectedSha256: expected?.sha256 ?? null,
            headersReadError,
            bodyReadError,
          });
        } catch (error) {
          append({
            kind: "observererror",
            message: error instanceof Error ? error.message.slice(0, 1000) : String(error),
          });
        }
      })(),
    );

    if (isOriginalDocument) originalDocumentTask = responseTasks[responseTasks.length - 1];
  });

  page.on("requestfailed", (request) => {
    const url = new URL(request.url());

    append({
      kind: "requestfailed",
      url: url.href,
      path: url.pathname,
      origin: url.origin,
      method: request.method(),
      resourceType: request.resourceType(),
      failure: request.failure()?.errorText ?? null,
    });
  });

  page.on("pageerror", (error) => {
    append({ kind: "pageerror", message: error.message.slice(0, 1000) });
  });

  page.on("console", (message) => {
    if (message.type() === "error")
      append({ kind: "console", message: message.text().slice(0, 1000) });
  });

  return {
    events,
    overflow: () => didOverflow,
    async originalDocument() {
      if (!originalDocumentTask)
        throw new Error("Original application document response was not observed");

      let timeout: ReturnType<typeof setTimeout> | undefined;

      try {
        await Promise.race([
          originalDocumentTask,
          new Promise<never>((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error("Original application document observation timed out")),
              5_000,
            );
          }),
        ]);
      } finally {
        if (timeout !== undefined) clearTimeout(timeout);
      }

      if (!originalDocument)
        throw new Error("Original application document response body was unavailable");

      return originalDocument;
    },
    async flush() {
      await Promise.all(responseTasks);
    },
  };
}

async function installGeneratedAssetBrowserAudit(page: Page, startupURL: string): Promise<void> {
  await page.addInitScript((expectedStartupURL: string) => {
    const audited = window as typeof window & {
      __generatedAssetAudit?: GeneratedAssetAuditState;
      __generatedAssetBrowserAudit?: GeneratedAssetBrowserAudit;
    };

    audited.__generatedAssetAudit = {
      staticEvaluations: 0,
      dynamicEvaluations: 0,
      committedEffects: 0,
    };
    audited.__generatedAssetBrowserAudit = {
      policyViolations: [],
      moduleEvaluations: [],
      startupScriptErrors: [],
    };

    window.addEventListener(
      "error",
      (event) => {
        const target = event.target;

        if (
          event.isTrusted &&
          target instanceof HTMLScriptElement &&
          target.type === "module" &&
          target.src === expectedStartupURL
        )
          audited.__generatedAssetBrowserAudit?.startupScriptErrors.push({
            url: target.src,
            crossOrigin: target.getAttribute("crossorigin"),
          });
      },
      true,
    );

    window.addEventListener("securitypolicyviolation", (event) => {
      audited.__generatedAssetBrowserAudit?.policyViolations.push({
        blockedURI: event.blockedURI,
        effectiveDirective: event.effectiveDirective,
        violatedDirective: event.violatedDirective,
        disposition: event.disposition,
      });
    });

    window.addEventListener("hesperia:generated-asset-module", (event) => {
      const detail = (event as CustomEvent<GeneratedAssetModuleEvaluation>).detail;

      audited.__generatedAssetBrowserAudit?.moduleEvaluations.push({
        kind: detail.kind,
        url: detail.url,
      });
    });
  }, startupURL);
}

async function readGeneratedAssetBrowserState(page: Page): Promise<{
  readonly hasApplication: boolean;
  readonly visibleApplication: boolean;
  readonly staticEvaluations: number;
  readonly dynamicEvaluations: number;
  readonly committedEffects: number;
  readonly generatedStylesheets: readonly {
    readonly href: string;
    readonly hasSheet: boolean;
    readonly crossOrigin: string | null;
  }[];
  readonly color: string | null;
  readonly importedCssValue: string | null;
  readonly backgroundImage: string | null;
  readonly authoredStylesheet: {
    readonly href: string | null;
    readonly crossOrigin: string | null;
    readonly integrity: string | null;
    readonly decorationColor: string | null;
  } | null;
  readonly policyViolations: readonly GeneratedAssetPolicyViolation[];
  readonly moduleEvaluations: readonly GeneratedAssetModuleEvaluation[];
  readonly startupScriptErrors: readonly GeneratedAssetStartupScriptError[];
}> {
  return page.evaluate(() => {
    const audited = window as typeof window & {
      __generatedAssetAudit?: GeneratedAssetAuditState;
      __generatedAssetBrowserAudit?: GeneratedAssetBrowserAudit;
    };
    const application = document.querySelector<HTMLElement>("#asset-proof");
    const stylesheet = document.querySelector<HTMLLinkElement>(
      'link[rel="stylesheet"][href="/asset-controls.css"]',
    );
    const generatedStylesheets = [
      ...document.querySelectorAll<HTMLLinkElement>("link[data-hesperia-style-id]"),
    ].map((link) => ({
      href: link.href,
      hasSheet: link.sheet !== null,
      crossOrigin: link.getAttribute("crossorigin"),
    }));

    return {
      hasApplication: application !== null,
      visibleApplication: application !== null && application.getClientRects().length > 0,
      staticEvaluations: audited.__generatedAssetAudit?.staticEvaluations ?? 0,
      dynamicEvaluations: audited.__generatedAssetAudit?.dynamicEvaluations ?? 0,
      committedEffects: audited.__generatedAssetAudit?.committedEffects ?? 0,
      generatedStylesheets,
      color: application ? getComputedStyle(application).color : null,
      importedCssValue: application
        ? getComputedStyle(application).getPropertyValue("--generated-assets-import").trim()
        : null,
      backgroundImage: document.querySelector<HTMLElement>("#asset-image")
        ? getComputedStyle(document.querySelector<HTMLElement>("#asset-image")!).backgroundImage
        : null,
      authoredStylesheet: stylesheet
        ? {
            href: stylesheet.getAttribute("href"),
            crossOrigin: stylesheet.getAttribute("crossorigin"),
            integrity: stylesheet.integrity,
            decorationColor: application
              ? getComputedStyle(document.querySelector<HTMLElement>("#static-proof")!)
                  .textDecorationColor
              : null,
          }
        : null,
      policyViolations: audited.__generatedAssetBrowserAudit?.policyViolations ?? [],
      moduleEvaluations: audited.__generatedAssetBrowserAudit?.moduleEvaluations ?? [],
      startupScriptErrors: audited.__generatedAssetBrowserAudit?.startupScriptErrors ?? [],
    };
  });
}

interface NativeCredentialReferenceStage {
  readonly stage: "script" | "preload";
  readonly entryURL: string;
  readonly requests: GeneratedAssetProviderEvent[];
  readonly responses: Array<{
    readonly url: string;
    readonly status: number;
    readonly contentType: string | null;
    readonly allowOrigin: string | null;
    readonly allowCredentials: string | null;
    readonly vary: string | null;
    readonly cacheControl: string | null;
    readonly contentLength: string | null;
    readonly bodyLength: number;
    readonly bodySha256: string;
  }>;
  seed?: {
    readonly noPriorCookie: boolean;
    readonly responseMatches: boolean;
    readonly cookiePresent: boolean;
  };
  overflow?: boolean;
  state?: {
    readonly entry: boolean;
    readonly static: boolean;
    readonly dynamic: boolean;
    readonly complete: boolean;
    readonly scripts: Array<{ readonly src: string; readonly crossOrigin: string | null }>;
    readonly preloads: Array<{ readonly href: string; readonly crossOrigin: string | null }>;
  };
}

async function readNativeCredentialReference(
  browser: Browser,
  scenario: GeneratedAssetScenario,
  stages: NativeCredentialReferenceStage[],
): Promise<boolean> {
  const referenceSources = {
    "entry.mjs":
      'import "./static.mjs"; globalThis.__hesperiaNativeReferenceEntry = true; await import("./dynamic.mjs"); globalThis.__hesperiaNativeReferenceComplete = true;\n',
    "static.mjs": "globalThis.__hesperiaNativeReferenceStatic = true;\n",
    "dynamic.mjs": "globalThis.__hesperiaNativeReferenceDynamic = true;\n",
  } as const;

  for (const stage of ["script", "preload"] as const) {
    const entryURL = new URL(`__hesperia-native-reference/${stage}/entry.mjs`, scenario.assetRoot)
      .href;
    const record: NativeCredentialReferenceStage = { stage, entryURL, requests: [], responses: [] };
    const context = await browser.newContext();
    const requestStart = scenario.nativeReferenceEvents.length;
    let requestsCaptured = false;
    const failures: unknown[] = [];

    stages.push(record);

    try {
      const page = await context.newPage();
      const existingCookies = (await context.cookies(scenario.assetRoot)).filter(
        (cookie) => cookie.name === "hesperia-generated-assets",
      );

      const seed = await page.goto(scenario.cookieSeedURL, { waitUntil: "load", timeout: 20_000 });
      const seedHeaders = (await seed?.headersArray())?.filter(
        (header) => header.name.toLowerCase() === "set-cookie",
      );
      const expectedSeed = `hesperia-generated-assets=present; Path=${scenario.assetRootPath}; SameSite=Lax; HttpOnly`;

      const cookiePresent = (await context.cookies(scenario.assetRoot)).some(
        (cookie) =>
          cookie.name === "hesperia-generated-assets" &&
          cookie.value === "present" &&
          cookie.path === scenario.assetRootPath,
      );

      record.seed = {
        noPriorCookie: existingCookies.length === 0,
        responseMatches:
          seed?.status() === 200 &&
          seed.url() === scenario.cookieSeedURL &&
          seedHeaders?.length === 1 &&
          seedHeaders[0]?.value === expectedSeed,
        cookiePresent,
      };
      expect(record.seed).toStrictEqual({
        noPriorCookie: true,
        responseMatches: true,
        cookiePresent: true,
      });

      const responses: Array<Promise<void>> = [];
      let responseOverflow = false;
      const expectedURLs = new Map(
        Object.entries(referenceSources).map(
          ([name, source]) =>
            [new URL(name, entryURL).href, sha256(new TextEncoder().encode(source))] as const,
        ),
      );

      page.on("response", (response) => {
        if (!expectedURLs.has(response.url())) return;

        if (responses.length >= 16) {
          responseOverflow = true;

          return;
        }

        responses.push(
          (async () => {
            const headers = await response.allHeaders();
            const body = new Uint8Array(await response.body());

            record.responses.push({
              url: response.url(),
              status: response.status(),
              contentType: headers["content-type"] ?? null,
              allowOrigin: headers["access-control-allow-origin"] ?? null,
              allowCredentials: headers["access-control-allow-credentials"] ?? null,
              vary: headers.vary ?? null,
              cacheControl: headers["cache-control"] ?? null,
              contentLength: headers["content-length"] ?? null,
              bodyLength: body.byteLength,
              bodySha256: sha256(body),
            });
          })(),
        );
      });

      const entryResponse = page.waitForResponse((response) => response.url() === entryURL, {
        timeout: 20_000,
      });

      void entryResponse.catch(() => undefined);

      const documentResponse = await page.goto(scenario.nativeReferenceURL(stage), {
        waitUntil: "load",
        timeout: 30_000,
      });

      expect(documentResponse?.status()).toBe(200);
      expect((await entryResponse).status()).toBe(200);
      await page.waitForLoadState("networkidle", { timeout: 15_000 });

      record.state = await page.evaluate(() => ({
        entry: Reflect.get(globalThis, "__hesperiaNativeReferenceEntry") === true,
        static: Reflect.get(globalThis, "__hesperiaNativeReferenceStatic") === true,
        dynamic: Reflect.get(globalThis, "__hesperiaNativeReferenceDynamic") === true,
        complete: Reflect.get(globalThis, "__hesperiaNativeReferenceComplete") === true,
        scripts: [...document.querySelectorAll<HTMLScriptElement>('script[type="module"]')].map(
          (element) => ({ src: element.src, crossOrigin: element.crossOrigin }),
        ),
        preloads: [...document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]')].map(
          (element) => ({ href: element.href, crossOrigin: element.crossOrigin }),
        ),
      }));

      if (stage === "script") {
        expect(record.state).toMatchObject({
          entry: true,
          static: true,
          dynamic: true,
          complete: true,
        });
        expect(record.state.scripts).toStrictEqual([
          { src: entryURL, crossOrigin: scenario.credentials },
        ]);
        expect(record.state.preloads).toStrictEqual([]);
      } else {
        expect(record.state).toMatchObject({
          entry: false,
          static: false,
          dynamic: false,
          complete: false,
        });
        expect(record.state.scripts).toStrictEqual([]);
        expect(record.state.preloads).toStrictEqual([
          { href: entryURL, crossOrigin: scenario.credentials },
        ]);
      }

      let drainTimer: ReturnType<typeof setTimeout> | undefined;

      try {
        await Promise.race([
          Promise.all(responses),
          new Promise<never>((_, reject) => {
            drainTimer = setTimeout(
              () => reject(new Error("Native reference response drain timed out")),
              5_000,
            );
          }),
        ]);
      } finally {
        if (drainTimer !== undefined) clearTimeout(drainTimer);
      }

      record.requests.push(...scenario.nativeReferenceEvents.slice(requestStart));
      requestsCaptured = true;
      record.overflow = responseOverflow;
      expect(responseOverflow).toBe(false);
      expect(
        record.requests.every((event) =>
          expectedURLs.has(new URL(event.path, scenario.assetOrigin).href),
        ),
      ).toBe(true);

      const required = stage === "script" ? [...expectedURLs.keys()] : [entryURL];

      for (const url of expectedURLs.keys()) {
        const pathname = new URL(url).pathname;
        const requests = record.requests.filter((event) => event.path === pathname);
        const observed = record.responses.filter((response) => response.url === url);

        if (!required.includes(url) && requests.length === 0) {
          expect(observed).toHaveLength(0);

          continue;
        }

        expect(requests.length).toBeGreaterThan(0);
        expect(observed.length).toBeGreaterThan(0);
        expect(
          requests.every(
            (event) =>
              event.responseStatus === 200 &&
              event.origin === scenario.appOrigin &&
              event.allowOrigin === scenario.appOrigin &&
              event.allowCredentials === "true" &&
              (event.contentType ?? "").includes("javascript"),
          ),
        ).toBe(true);
        expect(
          observed.every(
            (response) =>
              response.status === 200 &&
              response.bodySha256 === expectedURLs.get(url) &&
              requests.every((event) => event.contentType === response.contentType) &&
              response.allowOrigin === scenario.appOrigin &&
              response.allowCredentials === "true" &&
              response.vary === "Origin" &&
              response.cacheControl === null &&
              response.contentLength === String(response.bodyLength),
          ),
        ).toBe(true);
      }
    } catch (error) {
      failures.push(error);
    } finally {
      if (!requestsCaptured)
        record.requests.push(...scenario.nativeReferenceEvents.slice(requestStart));

      try {
        await context.close();
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
    }

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Native reference and cleanup failed");
  }

  const requests = stages.flatMap((stage) => stage.requests);
  const cookie = requests[0]?.syntheticCookiePresent;

  if (cookie === undefined || !requests.every((event) => event.syntheticCookiePresent === cookie))
    throw new Error(
      "Native script and preload credentials are inconsistent; request attribution is unresolved",
    );

  return cookie;
}

test("one captured browser graph serves native generated resources at same-origin and external bases", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-generated-assets-browser-"));

  roots.push(root);

  const fixtureRoot = join(import.meta.dir, "fixtures/applications/generated-assets");

  await cp(fixtureRoot, root, { recursive: true });
  await linkFrameworkPackages(root);

  const prepared = await prepareBuild(root);
  const output = await writeBuild(root, prepared);
  const loaded = await readTargetedBuild(output);

  if (
    !("deployment" in loaded) ||
    loaded.version !== 4 ||
    loaded.control.kind !== "browser" ||
    "serverFiles" in loaded.inventory
  )
    throw new Error("The generated-assets fixture must publish a targeted V4 browser capture");

  const capture = loaded;
  const publicFiles =
    "publicFiles" in capture.inventory.hosting ? capture.inventory.hosting.publicFiles : [];
  const capturedAssetPins = [
    ...capture.inventory.hosting.assets.map((asset) => ({
      kind: "managed" as const,
      path: asset.path,
      sha256: asset.sha256,
      contentType: asset.contentType,
    })),
    ...publicFiles.map((file) => ({
      kind: "public" as const,
      path: file.urlPath,
      sha256: file.sha256,
      contentType: file.contentType,
    })),
  ];
  const svgSourceSha256 = sha256(
    new Uint8Array(await readFile(join(fixtureRoot, "assets/proof.svg"))),
  );
  const fontSourceBytes = new Uint8Array(await readFile(join(fixtureRoot, "assets/proof.ttf")));
  const fontSourceSha256 = sha256(fontSourceBytes);
  const svgAssetPins = capture.inventory.hosting.assets.filter(
    (asset) => asset.sha256 === svgSourceSha256 && asset.contentType.startsWith("image/svg+xml"),
  );
  const fontAssetPins = capture.inventory.hosting.assets.filter(
    (asset) => asset.sha256 === fontSourceSha256 && asset.contentType.startsWith("font/"),
  );

  expect(svgAssetPins).toHaveLength(1);
  expect(fontAssetPins).toHaveLength(1);

  const svgAssetPin = svgAssetPins[0]!;
  const fontAssetPin = fontAssetPins[0]!;
  const authoredStylesheetPin = publicFiles.find((file) => file.urlPath === "/asset-controls.css");

  expect(capture.control.hosting.mode).toBe("production");
  expect(authoredStylesheetPin).toBeDefined();

  const provider = await createGeneratedAssetProviderFixture(capture);

  try {
    const runId = randomUUID();
    const diagnosticsDirectory = resolve(
      import.meta.dir,
      "../../.hesperia/browser-diagnostics/generated-assets-browser",
    );
    const positiveInputs: readonly GeneratedAssetScenarioInput[] = [
      { id: "same-origin-default-anonymous", base: "same-origin", credentials: "anonymous" },
      { id: "same-origin-use-credentials", base: "same-origin", credentials: "use-credentials" },
      {
        id: "external-a-default-anonymous",
        base: "external-a",
        credentials: "anonymous",
        holdStylesheet: true,
      },
      { id: "external-a-use-credentials", base: "external-a", credentials: "use-credentials" },
      { id: "external-b-default-anonymous", base: "external-b", credentials: "anonymous" },
      { id: "external-b-use-credentials", base: "external-b", credentials: "use-credentials" },
    ];
    const validCorsSamples = new Map<string, GeneratedAssetProviderEvent>();

    await mkdir(diagnosticsDirectory, { recursive: true });

    expect(provider.externalAOrigin).not.toBe(provider.appOrigin);
    expect(provider.externalBOrigin).not.toBe(provider.appOrigin);
    expect(provider.externalAOrigin).not.toBe(provider.externalBOrigin);

    async function runBrowserScenario(
      engineName: string,
      browserVersion: string,
      browser: Browser,
      input: GeneratedAssetScenarioInput,
      mode: "positive" | "cors-denial" | "csp-denial",
      validCorsSample?: GeneratedAssetProviderEvent,
    ): Promise<readonly GeneratedAssetProviderEvent[]> {
      const scenario = await provider.configure(input);
      const context = await browser.newContext();
      let pageForDiagnostics: Page | undefined;
      let navigation: Promise<BrowserResponse | null> | undefined;
      let recorder: GeneratedAssetDiagnosticRecorder | undefined;
      let failure: string | null = null;
      let primaryError: unknown;
      let hasPrimaryError = false;
      let observations: Record<string, unknown> = {};
      let mainDocumentStatus: number | null = null;
      let mainDocumentPolicy: string | null = null;
      let generatedStylesheetURLs: readonly string[] = [];
      let generatedInitialPreloads: readonly {
        readonly href: string;
        readonly credentials: string | null;
      }[] = [];
      const cleanupErrors: string[] = [];
      const flushErrors: string[] = [];
      const finalizationCauses: unknown[] = [];

      try {
        const page = await context.newPage();

        pageForDiagnostics = page;
        const startupURL = new URL("startup.js", scenario.assetRoot).href;

        await installGeneratedAssetBrowserAudit(page, startupURL);

        const cookieSeed = await page.goto(scenario.cookieSeedURL, {
          waitUntil: "load",
          timeout: 20_000,
        });

        expect(cookieSeed?.status()).toBe(200);

        const seededCookie = (await context.cookies(scenario.assetRoot)).find(
          (cookie) =>
            cookie.name === "hesperia-generated-assets" &&
            cookie.value === "present" &&
            cookie.path === scenario.assetRootPath,
        );

        expect(seededCookie).toBeDefined();

        recorder = await recordGeneratedAssetBrowserEvents(page, scenario, capture);
        const svgURL = new URL(svgAssetPin.path.slice(1), scenario.assetRoot).href;
        const svgResponse =
          mode === "positive"
            ? page.waitForResponse((response) => response.url() === svgURL, { timeout: 0 })
            : undefined;

        void svgResponse?.catch(() => undefined);
        const applicationUrl = new URL("/", scenario.appOrigin).href;

        if (mode === "positive" && input.holdStylesheet) {
          navigation = page.goto(applicationUrl, { waitUntil: "load", timeout: 30_000 });
          void navigation.catch(() => undefined);
          await scenario.waitForStylesheetRequest();

          const held = await readGeneratedAssetBrowserState(page);
          const heldApplicationVisible = await page.locator("#asset-proof").isVisible();

          observations = { ...observations, heldStylesheetState: held, heldApplicationVisible };
          expect(heldApplicationVisible).toBe(false);
          expect(held.committedEffects).toBe(0);
          scenario.releaseStylesheet();
          const response = await navigation;

          mainDocumentStatus = response?.status() ?? null;
        } else {
          const response = await page.goto(applicationUrl, { waitUntil: "load", timeout: 30_000 });

          mainDocumentStatus = response?.status() ?? null;

          const headers = await response?.allHeaders();

          mainDocumentPolicy = headers?.["content-security-policy"] ?? null;
        }

        if (mode === "positive") {
          await page.locator("#asset-proof").waitFor({ state: "visible", timeout: 20_000 });

          const originalDocument = await recorder.originalDocument();
          const originalHTML = new TextDecoder("utf-8", { fatal: true }).decode(
            originalDocument.body,
          );
          const originalElements = await page.evaluate(
            ({ html, documentURL }) => {
              const document = new DOMParser().parseFromString(html, "text/html");

              return {
                modules: [
                  ...document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]'),
                ].map((script) => ({
                  src: new URL(script.getAttribute("src")!, documentURL).href,
                  credentials: script.getAttribute("crossorigin"),
                })),
                preloads: [
                  ...document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"][href]'),
                ].map((preload) => ({
                  href: new URL(preload.getAttribute("href")!, documentURL).href,
                  credentials: preload.getAttribute("crossorigin"),
                })),
              };
            },
            { html: originalHTML, documentURL: originalDocument.url },
          );
          const initialModules = originalElements.modules;
          const initialPreloads = await page
            .locator('link[rel="modulepreload"]')
            .evaluateAll((elements) =>
              elements.map((element) => {
                const preload = element as HTMLLinkElement;

                return { href: preload.href, credentials: preload.crossOrigin };
              }),
            );

          observations = {
            ...observations,
            initialModules,
            initialPreloads,
            originalDocument: {
              url: originalDocument.url,
              status: originalDocument.status,
              byteLength: originalDocument.body.byteLength,
              sha256: sha256(originalDocument.body),
              preloads: originalElements.preloads,
            },
          };
          generatedInitialPreloads = initialPreloads;
          expect(originalDocument.url).toBe(applicationUrl);
          expect(originalDocument.status).toBe(200);
          expect(initialModules).toStrictEqual([
            { src: startupURL, credentials: input.credentials },
          ]);

          for (const preload of [...originalElements.preloads, ...initialPreloads]) {
            expect(preload.href.startsWith(scenario.assetRoot + "assets/")).toBe(true);
            expect(preload.credentials).toBe(input.credentials);
          }

          const beforeDynamic = await readGeneratedAssetBrowserState(page);

          generatedStylesheetURLs = beforeDynamic.generatedStylesheets.map((link) => link.href);

          expect(beforeDynamic.staticEvaluations).toBe(1);
          expect(beforeDynamic.dynamicEvaluations).toBe(0);
          expect(beforeDynamic.committedEffects).toBeGreaterThan(0);
          expect(beforeDynamic.startupScriptErrors).toStrictEqual([]);
          expect(beforeDynamic.color).toBe("rgb(17, 34, 51)");
          expect(beforeDynamic.importedCssValue).toBe("loaded");
          expect(beforeDynamic.generatedStylesheets.length).toBeGreaterThan(0);
          expect(beforeDynamic.generatedStylesheets.every((link) => link.hasSheet)).toBe(true);
          const nativeMediaStyles = capture.inventory.hosting.assets.filter(
            (asset) =>
              asset.path.startsWith("/assets/native-css/") &&
              asset.path.endsWith("/native-media.css"),
          );

          expect(nativeMediaStyles).toHaveLength(1);
          const nativeMediaUrl = new URL(nativeMediaStyles[0]!.path.slice(1), scenario.assetRoot)
            .href;

          expect(
            beforeDynamic.generatedStylesheets.some((link) => link.href === nativeMediaUrl),
          ).toBe(true);
          expect(
            beforeDynamic.generatedStylesheets.every(
              (link) => link.crossOrigin === (link.href === nativeMediaUrl ? "anonymous" : null),
            ),
          ).toBe(true);
          expect(beforeDynamic.authoredStylesheet).toMatchObject({
            href: "/asset-controls.css",
            crossOrigin: "anonymous",
            integrity: "sha256-+8chqzQauzujwYKmYR0FNA5nwYVFTQ2VriPj6QW5qJ4=",
            decorationColor: "rgb(91, 37, 119)",
          });

          const initialRequests = recorder.events.filter((event) => event.kind === "request");
          const staticModule = beforeDynamic.moduleEvaluations.find(
            (module) => module.kind === "static",
          );

          expect(staticModule).toBeDefined();
          expect(new URL(staticModule!.url).origin).toBe(scenario.assetOrigin);
          expect(initialRequests.some((event) => event.url === staticModule!.url)).toBe(true);
          expect(
            recorder.events.some((event) => event.kind === "request" && event.url === startupURL),
          ).toBe(true);

          const activationEventStart = recorder.events.length;

          await page.locator("#load-dynamic").click();
          await page.waitForFunction(
            () =>
              document.querySelector("#dynamic-proof")?.textContent ===
              "DYNAMIC_MODULE_READY:STATIC_MODULE_READY:1",
            undefined,
            { timeout: 20_000 },
          );
          if (!svgResponse) throw new Error("The SVG response observer was not installed");

          let svgWaitTimedOut = false;
          let svgWaitTimer: ReturnType<typeof setTimeout> | undefined;

          try {
            const response = await Promise.race([
              svgResponse,
              new Promise<never>((_, reject) => {
                svgWaitTimer = setTimeout(() => {
                  svgWaitTimedOut = true;
                  reject(new Error(`Timed out after 20000ms waiting for SVG response: ${svgURL}`));
                }, 20_000);
              }),
            ]);

            expect(response.status()).toBe(200);
          } catch (waitError) {
            if (svgWaitTimedOut) {
              let timer: ReturnType<typeof setTimeout> | undefined;

              try {
                const resourceTiming = await Promise.race([
                  page.evaluate(
                    ({ expectedURL, origins }) => {
                      const resources = performance.getEntriesByType("resource").filter((entry) => {
                        try {
                          return origins.includes(new URL(entry.name).origin);
                        } catch {
                          return false;
                        }
                      });
                      const matches = resources.filter((entry) => entry.name === expectedURL);
                      const sample = resources.slice(-80).map((entry) => {
                        const resource = entry as PerformanceResourceTiming;

                        return {
                          name: resource.name,
                          initiatorType: resource.initiatorType,
                          startTime: resource.startTime,
                          duration: resource.duration,
                          responseEnd: resource.responseEnd,
                          transferSize: resource.transferSize,
                        };
                      });

                      return {
                        expectedURL,
                        documentURL: location.href,
                        isTopLevel: window.top === window,
                        timeOrigin: performance.timeOrigin,
                        fixtureOriginResourceCount: resources.length,
                        expectedNameMatchCount: matches.length,
                        expectedNameMatches: matches.slice(-80).map((entry) => entry.name),
                        sample,
                        truncated: resources.length > sample.length,
                      };
                    },
                    { expectedURL: svgURL, origins: [scenario.appOrigin, scenario.assetOrigin] },
                  ),
                  new Promise<never>((_, reject) => {
                    timer = setTimeout(
                      () => reject(new Error("Resource timing diagnostic timed out")),
                      3_000,
                    );
                  }),
                ]);

                observations = { ...observations, resourceTiming };
              } catch (error) {
                observations = { ...observations, resourceTiming: { error: String(error) } };
              } finally {
                if (timer !== undefined) clearTimeout(timer);
              }
            }

            throw waitError;
          } finally {
            if (svgWaitTimer !== undefined) clearTimeout(svgWaitTimer);
          }

          const finalState = await readGeneratedAssetBrowserState(page);
          const dynamicModule = finalState.moduleEvaluations.find(
            (module) => module.kind === "dynamic",
          );
          const activationRequests = recorder.events.slice(activationEventStart);

          expect(dynamicModule).toBeDefined();
          expect(new URL(dynamicModule!.url).origin).toBe(scenario.assetOrigin);
          expect(finalState.backgroundImage).toContain(svgURL);
          expect(
            activationRequests.some(
              (event) => event.kind === "request" && event.url === dynamicModule!.url,
            ),
          ).toBe(true);

          const fontState = await page.evaluate(async () => {
            const faces = await document.fonts.load('100px "HesperiaProof"', "\uE000");
            const canvas = document.createElement("canvas");
            const context = canvas.getContext("2d");

            if (!context) throw new Error("Canvas 2D text metrics are unavailable");

            context.font = '100px "HesperiaProof"';

            return {
              faceStatuses: faces.map((face) => face.status),
              check: document.fonts.check('100px "HesperiaProof"', "\uE000"),
              width: context.measureText("\uE000").width,
            };
          });
          const completedState = await readGeneratedAssetBrowserState(page);

          observations = { ...observations, fontState };

          let fontControlDeadline: ReturnType<typeof setTimeout> | undefined;

          try {
            const fontControlTimeout = new Promise<never>((_, reject) => {
              fontControlDeadline = setTimeout(
                () => reject(new Error("Independent font observation timed out")),
                5_000,
              );
            });
            const fontControlWork = page.evaluate(
              async ({ bytes, id, sourceSha256 }) => {
                const canvas = document.createElement("canvas");
                const context = canvas.getContext("2d");

                if (!context) throw new Error("Canvas 2D text metrics are unavailable");

                const missingFamily = `HesperiaMissing-${id}`;
                const controlFamily = `HesperiaControl-${id}`;

                context.font = `100px "${missingFamily}"`;
                const fallbackFont = context.font;
                const fallbackWidth = context.measureText("\uE000").width;

                context.font = "100px sans-serif";
                const genericWidth = context.measureText("\uE000").width;
                const result = {
                  sourceSha256,
                  fallbackFont,
                  fallbackWidth,
                  genericWidth,
                  controlStatus: null as string | null,
                  controlFont: null as string | null,
                  controlWidth: null as number | null,
                  error: null as string | null,
                  removed: null as boolean | null,
                };
                let control: FontFace | undefined;
                let timer: number | undefined;

                try {
                  if (
                    sourceSha256 !==
                    "82c7efe1d8d9f598644b92e8c03489a4240ce60586631f60eb9bfe844e8a9f7f"
                  )
                    throw new Error("Independent font source does not match the pinned fixture");

                  control = new FontFace(controlFamily, new Uint8Array(bytes).buffer, {
                    style: "normal",
                    weight: "400",
                  });
                  const loaded = await Promise.race([
                    control.load(),
                    new Promise<never>((_, reject) => {
                      timer = window.setTimeout(
                        () => reject(new Error("Independent font control timed out")),
                        3_000,
                      );
                    }),
                  ]);

                  document.fonts.add(loaded);
                  result.controlStatus = loaded.status;
                  context.font = `100px "${controlFamily}"`;
                  result.controlFont = context.font;
                  result.controlWidth = context.measureText("\uE000").width;
                } catch (error) {
                  result.error = String(error);
                } finally {
                  if (timer !== undefined) window.clearTimeout(timer);

                  if (control) {
                    try {
                      result.removed = document.fonts.delete(control);
                    } catch (error) {
                      result.error = [result.error, `Control cleanup: ${String(error)}`]
                        .filter(Boolean)
                        .join("; ");
                    }
                  }
                }

                return result;
              },
              { bytes: Array.from(fontSourceBytes), id: runId, sourceSha256: fontSourceSha256 },
            );
            const fontControl = await Promise.race([fontControlWork, fontControlTimeout]);

            observations = {
              ...observations,
              fontControl: {
                ...fontControl,
                generatedDifference:
                  fontControl.controlWidth === null
                    ? null
                    : fontState.width - fontControl.controlWidth,
                fallbackDifference:
                  fontControl.controlWidth === null
                    ? null
                    : fontControl.controlWidth - fontControl.fallbackWidth,
              },
            };
            expect(fontControl.error).toBeNull();
            expect(fontControl.controlStatus).toBe("loaded");
            expect(fontControl.removed).toBe(true);

            if (fontControl.controlWidth === null)
              throw new Error("The independent font control did not produce a width");

            expect(Math.abs(fontState.width - fontControl.controlWidth)).toBeLessThan(0.05);
            expect(Math.abs(fontControl.controlWidth - fontControl.fallbackWidth)).toBeGreaterThan(
              0.05,
            );
          } catch (error) {
            observations = { ...observations, fontControlFailure: String(error) };

            throw error;
          } finally {
            if (fontControlDeadline !== undefined) clearTimeout(fontControlDeadline);
          }

          expect(fontState.faceStatuses).toContain("loaded");
          expect(fontState.check).toBe(true);
          expect(completedState.dynamicEvaluations).toBe(1);

          const nextRouteLink = page.locator("#next-route-link");
          const authoredLiteralHref = await nextRouteLink.getAttribute("href");
          const preservedLiteralURL = await page.locator("#literal-url-proof").getAttribute("href");

          expect(authoredLiteralHref).toBe("/next");
          expect(preservedLiteralURL).toBe("https://literal.invalid/preserved?x=1");

          const earlierPreloads = await page
            .locator('link[rel="modulepreload"]')
            .evaluateAll((links) => links.map((link) => (link as HTMLLinkElement).href));

          await nextRouteLink.click();
          await page.locator("#next-proof").waitFor({ state: "visible", timeout: 20_000 });

          const routePreloads = (
            await page.locator('link[rel="modulepreload"]').evaluateAll((links) =>
              links.map((link) => {
                const preload = link as HTMLLinkElement;

                return { href: preload.href, credentials: preload.crossOrigin };
              }),
            )
          ).filter((preload) => !earlierPreloads.includes(preload.href));
          const nextRouteModules = await Promise.all(
            [...capture.inventory.files]
              .filter(([path]) => /\.m?js$/u.test(path))
              .map(async ([path, blob]) =>
                (await blob.text()).includes("GENERATED_ASSET_NEXT_ROUTE_READY")
                  ? new URL(path.slice(1), scenario.assetRoot).href
                  : undefined,
              ),
          );
          const nextRouteModule = nextRouteModules.find((path) => path !== undefined);

          expect(nextRouteModules.filter((path) => path !== undefined)).toHaveLength(1);
          if (!nextRouteModule) throw new Error("The next route module was not emitted");

          expect(earlierPreloads).not.toContain(nextRouteModule);
          expect(routePreloads).toContainEqual({
            href: nextRouteModule,
            credentials: input.credentials,
          });

          for (const preload of routePreloads) {
            expect(preload.href.startsWith(scenario.assetRoot + "assets/")).toBe(true);
            expect(preload.credentials).toBe(input.credentials);
          }

          const nextRouteURL = new URL(page.url());

          expect(nextRouteURL.origin).toBe(scenario.appOrigin);
          expect(nextRouteURL.pathname).toBe("/next");
          expect(await page.locator("#next-proof").textContent()).toBe(
            "GENERATED_ASSET_NEXT_ROUTE_READY",
          );

          observations = {
            ...observations,
            beforeDynamic,
            finalState: completedState,
            fontState,
            routeNavigation: {
              authoredLiteralHref,
              preservedLiteralURL,
              destinationOrigin: nextRouteURL.origin,
              destinationPath: nextRouteURL.pathname,
              destinationText: "GENERATED_ASSET_NEXT_ROUTE_READY",
            },
          };
        } else {
          const deniedState = await readGeneratedAssetBrowserState(page);

          observations = { ...observations, deniedState };
          expect(deniedState.hasApplication).toBe(false);
          expect(deniedState.staticEvaluations).toBe(0);
          expect(deniedState.dynamicEvaluations).toBe(0);
          expect(deniedState.committedEffects).toBe(0);
          expect(
            recorder.events.some(
              (event) =>
                event.kind === "request" &&
                event.origin === scenario.appOrigin &&
                event.path?.startsWith("/_hesperia/"),
            ),
          ).toBe(false);

          if (mode === "cors-denial") {
            const moduleResponses = scenario.providerEvents.filter(
              (event) => event.kind === "asset" && (event.contentType ?? "").includes("javascript"),
            );
            const failures = recorder.events.filter(
              (event) => event.kind === "requestfailed" && event.origin === scenario.assetOrigin,
            );

            observations = { ...observations, corsRequestFailures: failures };
            expect(moduleResponses.length).toBeGreaterThan(0);
            expect(
              moduleResponses.some(
                (event) =>
                  event.path === new URL(startupURL).pathname &&
                  event.origin === scenario.appOrigin &&
                  event.responseStatus === 200,
              ),
            ).toBe(true);
            expect(
              recorder.events.some(
                (event) =>
                  event.kind === "request" &&
                  event.url === startupURL &&
                  event.resourceType === "script",
              ),
            ).toBe(true);
            expect(deniedState.startupScriptErrors).toContainEqual({
              url: startupURL,
              crossOrigin: input.credentials,
            });

            if (input.corsPolicy === "wrong-origin")
              expect(
                moduleResponses.every(
                  (event) => event.allowOrigin === "https://wrong-origin.invalid",
                ),
              ).toBe(true);
            else {
              expect(
                moduleResponses.every((event) => event.allowOrigin === scenario.appOrigin),
              ).toBe(true);
              expect(moduleResponses.every((event) => event.allowCredentials === null)).toBe(true);
              expect(moduleResponses.every((event) => event.syntheticCookiePresent)).toBe(true);
            }

            expect(
              scenario.applicationEvents.some(
                (event) => event.kind === "unclaimed" && event.path.includes("_hesperia/assets"),
              ),
            ).toBe(false);
          } else {
            expect(mainDocumentPolicy).toContain("script-src 'self'");
            expect(scenario.providerEvents.some((event) => event.kind === "asset")).toBe(false);
            expect(deniedState.policyViolations.length).toBeGreaterThan(0);
            expect(
              deniedState.policyViolations.some((event) => {
                try {
                  return (
                    new URL(event.blockedURI, scenario.appOrigin).origin === scenario.assetOrigin &&
                    (event.effectiveDirective === "script-src-elem" ||
                      event.violatedDirective.startsWith("script-src"))
                  );
                } catch {
                  return false;
                }
              }),
            ).toBe(true);

            expect(validCorsSample).toMatchObject({
              origin: scenario.appOrigin,
              allowOrigin: scenario.appOrigin,
              allowCredentials: "true",
            });
          }
        }

        await recorder.flush();

        const responseRows = recorder.events.filter((event) => event.kind === "response");
        const bodyMismatches = responseRows.filter(
          (event) => event.expectedSha256 !== null && event.bodySha256 !== event.expectedSha256,
        );
        const responseReadErrors = responseRows.filter((event) => event.bodyReadError !== null);
        const headerReadErrors = responseRows.filter((event) => event.headersReadError !== null);

        if (mode === "positive") {
          const moduleEvents = scenario.providerEvents.filter(
            (event) =>
              event.kind === "asset" &&
              (event.contentType ?? "").includes("javascript") &&
              event.responseStatus === 200,
          );
          const nativeResources = scenario.providerEvents.filter(
            (event) =>
              event.kind === "asset" &&
              ((event.contentType ?? "").startsWith("text/css") ||
                (event.contentType ?? "").startsWith("font/") ||
                (event.contentType ?? "").startsWith("image/")),
          );
          const selectedRootRequests = recorder.events.filter(
            (event) => event.kind === "request" && event.origin === scenario.assetOrigin,
          );
          const pinnedManagedResponses = responseRows.filter(
            (event) => event.expectedSha256 !== null && event.origin === scenario.assetOrigin,
          );
          const javascriptResponses = pinnedManagedResponses.filter((event) =>
            event.expectedContentType?.includes("javascript"),
          );
          const stylesheetResponses = pinnedManagedResponses.filter((event) =>
            event.expectedContentType?.startsWith("text/css"),
          );
          const svgURL = new URL(svgAssetPin.path.slice(1), scenario.assetRoot).href;
          const fontURL = new URL(fontAssetPin.path.slice(1), scenario.assetRoot).href;
          const authoredStylesheetURL = new URL("/asset-controls.css", scenario.appOrigin).href;
          const svgResponses = pinnedManagedResponses.filter((event) => event.url === svgURL);
          const fontResponses = pinnedManagedResponses.filter((event) => event.url === fontURL);
          const authoredStylesheetResponses = responseRows.filter(
            (event) => event.url === authoredStylesheetURL,
          );

          expect(moduleEvents.length).toBeGreaterThan(0);

          if (scenario.sameOrigin || input.credentials === "use-credentials") {
            expect(moduleEvents.every((event) => event.syntheticCookiePresent)).toBe(true);
          } else {
            const nativeReference: NativeCredentialReferenceStage[] = [];

            observations = { ...observations, nativeCredentialReference: nativeReference };

            const expectedCookie = await readNativeCredentialReference(
              browser,
              scenario,
              nativeReference,
            );
            const startupResponses = responseRows.filter((event) => event.url === startupURL);
            const generatedPreloadResponses = responseRows.filter((event) =>
              generatedInitialPreloads.some((preload) => preload.href === event.url),
            );
            const scriptReference = nativeReference.find((stage) => stage.stage === "script");
            const preloadReference = nativeReference.find((stage) => stage.stage === "preload");
            const scriptEntries =
              scriptReference?.responses.filter(
                (response) => response.url === scriptReference.entryURL,
              ) ?? [];
            const preloadEntries =
              preloadReference?.responses.filter(
                (response) => response.url === preloadReference.entryURL,
              ) ?? [];

            expect(startupResponses.length).toBeGreaterThan(0);
            expect(generatedPreloadResponses.length).toBeGreaterThan(0);
            expect(scriptEntries.length).toBeGreaterThan(0);
            expect(preloadEntries.length).toBeGreaterThan(0);
            expect(
              startupResponses.every(
                (response) =>
                  response.status === 200 &&
                  response.contentLength === String(response.bodyLength) &&
                  scriptEntries.every(
                    (reference) =>
                      response.contentType === reference.contentType &&
                      response.allowOrigin === reference.allowOrigin &&
                      response.allowCredentials === reference.allowCredentials &&
                      response.vary === reference.vary &&
                      response.cacheControl === reference.cacheControl,
                  ),
              ),
            ).toBe(true);
            expect(
              generatedPreloadResponses.every(
                (response) =>
                  response.status === 200 &&
                  response.contentLength === String(response.bodyLength) &&
                  preloadEntries.every(
                    (reference) =>
                      response.contentType === reference.contentType &&
                      response.allowOrigin === reference.allowOrigin &&
                      response.allowCredentials === reference.allowCredentials &&
                      response.vary === reference.vary &&
                      response.cacheControl === reference.cacheControl,
                  ),
              ),
            ).toBe(true);
            expect(
              moduleEvents.every((event) => event.syntheticCookiePresent === expectedCookie),
            ).toBe(true);
          }

          expect(
            nativeResources.some((event) => (event.contentType ?? "").startsWith("text/css")),
          ).toBe(true);
          expect(
            nativeResources.some((event) => (event.contentType ?? "").startsWith("font/")),
          ).toBe(true);
          expect(
            nativeResources.some((event) => (event.contentType ?? "").startsWith("image/")),
          ).toBe(true);
          expect(javascriptResponses.length).toBeGreaterThan(0);
          expect(stylesheetResponses.length).toBeGreaterThan(0);
          expect(generatedStylesheetURLs.length).toBeGreaterThan(0);
          expect(svgResponses.length).toBeGreaterThan(0);
          expect(fontResponses.length).toBeGreaterThan(0);
          expect(selectedRootRequests.some((event) => event.url === svgURL)).toBe(true);
          expect(selectedRootRequests.some((event) => event.url === fontURL)).toBe(true);
          expect(
            recorder.events.some(
              (event) => event.kind === "request" && event.url === authoredStylesheetURL,
            ),
          ).toBe(true);
          expect(authoredStylesheetResponses.length).toBeGreaterThan(0);
          expect(
            authoredStylesheetResponses.every(
              (event) =>
                event.expectedSha256 === authoredStylesheetPin?.sha256 &&
                event.bodySha256 === authoredStylesheetPin?.sha256,
            ),
          ).toBe(true);
          expect(
            svgResponses.every(
              (event) =>
                event.status === 200 &&
                event.contentType === svgAssetPin.contentType &&
                event.expectedContentType === svgAssetPin.contentType &&
                event.bodySha256 === svgSourceSha256,
            ),
          ).toBe(true);
          expect(fontResponses.every((event) => event.bodySha256 === fontSourceSha256)).toBe(true);

          for (const stylesheetURL of generatedStylesheetURLs) {
            expect(new URL(stylesheetURL).origin).toBe(scenario.assetOrigin);
            expect(selectedRootRequests.some((event) => event.url === stylesheetURL)).toBe(true);
            expect(stylesheetResponses.some((event) => event.url === stylesheetURL)).toBe(true);
          }

          expect(
            pinnedManagedResponses.every(
              (event) => event.bodySha256 !== null && event.bodySha256 === event.expectedSha256,
            ),
          ).toBe(true);

          if (!scenario.sameOrigin) {
            expect(
              moduleEvents.every(
                (event) =>
                  event.origin === scenario.appOrigin &&
                  event.allowOrigin === scenario.appOrigin &&
                  event.allowCredentials === "true",
              ),
            ).toBe(true);
          }

          expect(bodyMismatches).toStrictEqual([]);
          expect(responseReadErrors).toStrictEqual([]);
          expect(headerReadErrors).toStrictEqual([]);
          expect(recorder.events.filter((event) => event.kind === "observererror")).toStrictEqual(
            [],
          );
          expect(
            scenario.providerEvents
              .filter((event) => event.kind === "asset")
              .every((event) => event.responseStatus === 200),
          ).toBe(true);
        }

        expect(mainDocumentStatus).toBe(200);
        expect(recorder.overflow()).toBe(false);
        expect(scenario.eventOverflow()).toBe(false);
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
        primaryError = error;
        hasPrimaryError = true;
      } finally {
        let finalState: Awaited<ReturnType<typeof readGeneratedAssetBrowserState>> | null = null;

        try {
          scenario.releaseStylesheet();
        } catch (error) {
          cleanupErrors.push(error instanceof Error ? error.message : String(error));
          finalizationCauses.push(error);
        }

        if (navigation) {
          const navigationResult = await Promise.allSettled([navigation]);

          if (navigationResult[0]?.status === "rejected") {
            const error = navigationResult[0].reason;

            cleanupErrors.push(error instanceof Error ? error.message : String(error));
            finalizationCauses.push(error);
          }
        }

        if (pageForDiagnostics) {
          try {
            finalState = await readGeneratedAssetBrowserState(pageForDiagnostics);
          } catch (error) {
            cleanupErrors.push(error instanceof Error ? error.message : String(error));
            finalizationCauses.push(error);
          }
        }

        try {
          await context.close();
        } catch (error) {
          cleanupErrors.push(error instanceof Error ? error.message : String(error));
          finalizationCauses.push(error);
        } finally {
          if (recorder) {
            try {
              await recorder.flush();
            } catch (error) {
              flushErrors.push(error instanceof Error ? error.message : String(error));
              finalizationCauses.push(error);
            }
          }

          const diagnostic = {
            kind: "generated-assets-browser-observation",
            version: 1,
            runId,
            scenario: {
              id: input.id,
              mode,
              base: input.base,
              resolvedModuleCredentials: input.credentials,
              corsPolicy: scenario.corsPolicy,
              appOrigin: scenario.appOrigin,
              assetOrigin: scenario.assetOrigin,
              assetRoot: scenario.assetRoot,
              sameOrigin: scenario.sameOrigin,
              cookiePath: scenario.assetRootPath,
            },
            browser: { engine: engineName, version: browserVersion },
            build: {
              completedRecordVersion: 4,
              captureMode: capture.inventory.hosting.mode,
              assetPins: capturedAssetPins,
            },
            observations: { ...observations, finalState },
            provider: {
              applicationEvents: scenario.applicationEvents,
              assetEvents: scenario.providerEvents,
              nativeReferenceEvents: scenario.nativeReferenceEvents,
              overflow: scenario.eventOverflow(),
            },
            browserEvents: recorder?.events ?? [],
            browserEventsOverflow: recorder?.overflow() ?? false,
            validCorsSample: validCorsSample ?? null,
            cleanupErrors,
            flushErrors,
            failure,
          };
          const safeName = `${runId}-${engineName}-${input.id.replace(/[^a-z0-9-]/giu, "-")}.json`;

          try {
            await writeFile(
              join(diagnosticsDirectory, safeName),
              JSON.stringify(diagnostic, null, 2) + "\n",
            );
          } catch (error) {
            cleanupErrors.push(error instanceof Error ? error.message : String(error));
            finalizationCauses.push(error);
          }
        }
      }

      if (hasPrimaryError) {
        if (finalizationCauses.length)
          throw new AggregateError(
            [primaryError, ...finalizationCauses],
            "Generated-asset browser scenario and evidence cleanup failed",
          );

        throw primaryError;
      }

      if (finalizationCauses.length)
        throw new AggregateError(
          finalizationCauses,
          "Generated-asset browser evidence cleanup failed",
        );

      return [...scenario.providerEvents];
    }

    for (const [engineName, engine] of [
      ["chromium", chromium],
      ["firefox", firefox],
      ["webkit", webkit],
    ] as const) {
      const browser = await engine.launch(browserLaunchOptions(engineName));

      try {
        const browserVersion = browser.version();

        for (const input of positiveInputs) {
          const events = await runBrowserScenario(
            engineName,
            browserVersion,
            browser,
            input,
            "positive",
          );

          if (input.id === "external-a-default-anonymous") {
            const sample = events.find(
              (event) =>
                event.kind === "asset" &&
                (event.contentType ?? "").includes("javascript") &&
                event.allowOrigin === provider.appOrigin &&
                event.allowCredentials === "true",
            );

            expect(sample).toBeDefined();

            if (sample) validCorsSamples.set(engineName, sample);
          }
        }

        await runBrowserScenario(
          engineName,
          browserVersion,
          browser,
          {
            id: "deny-wrong-cors-origin",
            base: "external-a",
            credentials: "anonymous",
            corsPolicy: "wrong-origin",
          },
          "cors-denial",
        );
        await runBrowserScenario(
          engineName,
          browserVersion,
          browser,
          {
            id: "deny-missing-allow-credentials",
            base: "external-a",
            credentials: "use-credentials",
            corsPolicy: "missing-credentials",
          },
          "cors-denial",
        );
        await runBrowserScenario(
          engineName,
          browserVersion,
          browser,
          {
            id: "deny-csp-script-source",
            base: "external-a",
            credentials: "anonymous",
            corsPolicy: "allow",
            denyAssetScripts: true,
          },
          "csp-denial",
          validCorsSamples.get(engineName),
        );
      } finally {
        await browser.close();
      }
    }
  } finally {
    await provider.close();
  }
}, 120_000);

test("the emitted entry reports the first import failure while native drain joins its held sibling", async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  const { fileURLToPath, pathToFileURL } = await import("node:url");
  const { createFilesystemServerEntrySource } =
    await import("../../packages/tooling/src/server-composition.ts");
  const root = await mkdtemp(join(tmpdir(), "hesperia-generated-import-retirement-"));

  roots.push(root);

  const generatedRoot = join(root, ".hesperia", "generated");
  const requestFile = join(generatedRoot, "fixture-request.ts");
  const plansFile = join(generatedRoot, "fixture-plans.ts");
  const runtimeFile = join(generatedRoot, "fixture-hosting.ts");
  const progressFile = join(generatedRoot, "fixture-progress.ts");
  const buildIdentity = "generated-import-retirement";
  const nativeOwnerURL = new URL(
    "../../packages/hesperia/src/runtime/native-owner.ts",
    import.meta.url,
  );
  const generated = createFilesystemServerEntrySource(
    root,
    requestFile,
    runtimeFile,
    "./__hesperia_native_bootstrap_v1/native-owner.ts",
    plansFile,
    buildIdentity,
    fileURLToPath(nativeOwnerURL),
  );
  const gate = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });

    return { promise, resolve };
  };
  const control = {
    requestStarted: gate(),
    plansStarted: gate(),
    runtimeStarted: gate(),
    rejectRequest: gate(),
    releasePlans: gate(),
    failure: new Error("selected request import failed"),
  };
  const controlKey = "__hesperiaImportRetirement_" + randomUUID();
  const controlAccess = "globalThis[" + JSON.stringify(controlKey) + "]";
  const globals = globalThis as unknown as Record<string, unknown>;

  globals[controlKey] = control;

  try {
    await mkdir(generatedRoot, { recursive: true });
    await writeFile(generated.filename, generated.source);
    await writeFile(generated.nativeOwnerBridge.filename, generated.nativeOwnerBridge.source);
    await writeFile(
      requestFile,
      [
        "const control = " + controlAccess + ";",
        "control.requestStarted.resolve();",
        "await control.rejectRequest.promise;",
        "throw control.failure;",
        "export function createEntryInput() { throw new Error('unexpected input'); }",
        "",
      ].join("\n"),
    );
    await writeFile(
      plansFile,
      [
        "const control = " + controlAccess + ";",
        "control.plansStarted.resolve();",
        "await control.releasePlans.promise;",
        "export const plans = Object.freeze([]);",
        "",
      ].join("\n"),
    );
    await writeFile(
      runtimeFile,
      [
        "const control = " + controlAccess + ";",
        "control.runtimeStarted.resolve();",
        "export function createFilesystemServerEntry() { throw new Error('unexpected entry'); }",
        "export function filesystemServerEntryOwner() { throw new Error('unexpected owner'); }",
        "",
      ].join("\n"),
    );
    await writeFile(progressFile, "export const completed = true;\n");

    const result = await Bun.build({
      entrypoints: [generated.filename],
      target: "bun",
      format: "esm",
      plugins: [
        {
          name: "retain-generated-fixture-imports",
          setup(builder) {
            builder.onResolve({ filter: /^\./ }, (args) =>
              resolve(args.importer) === resolve(generated.filename)
                ? { path: args.path, external: true }
                : undefined,
            );
          },
        },
      ],
    });

    if (!result.success) throw new Error("Could not emit the generated entry fixture");
    const output = result.outputs.find((item) => item.kind === "entry-point");

    if (!output) throw new Error("The generated entry fixture has no emitted entry");
    const entryFile = join(generatedRoot, "emitted-entry.mjs");

    await writeFile(entryFile, await output.text());

    const bridge = await import(pathToFileURL(generated.nativeOwnerBridge.filename).href);
    const requestScope = new AsyncLocalStorage<object>();
    const digest = "sha256-" + "0".repeat(64);

    bridge.admitRequestScope(() => requestScope);
    bridge.admitClosureBindings(
      Object.freeze({
        version: 1,
        buildIdentity,
        serverClosure: Object.freeze({
          version: 2,
          buildIdentity,
          target: "server",
          evidenceRef: "generated-import-server",
          resolverGraphDigest: digest,
        }),
        resumeClosure: Object.freeze({
          version: 2,
          buildIdentity,
          target: "resume",
          evidenceRef: "generated-import-resume",
          resolverGraphDigest: digest,
        }),
      }),
    );

    const owner = bridge.__hesperia_native_owner_v1;
    let drain: Promise<void> | undefined;
    const deadline = async <T>(promise: Promise<T>, label: string): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;

      try {
        return await Promise.race([
          promise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("Timed out: " + label)), 5_000);
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };
    const entryOutcome = import(pathToFileURL(entryFile).href).then(
      () => ({ kind: "fulfilled" as const }),
      (reason: unknown) => ({ kind: "rejected" as const, reason }),
    );

    try {
      await deadline(
        Promise.all([
          control.requestStarted.promise,
          control.plansStarted.promise,
          control.runtimeStarted.promise,
        ]),
        "all three selected imports to start",
      );
      const actualPlans = import(pathToFileURL(plansFile).href);

      owner.beginClose();
      const activeDrain: Promise<void> = owner.drain();

      drain = activeDrain;
      let drained = false;
      const drainOutcome = activeDrain.then(
        () => {
          drained = true;
          return { kind: "fulfilled" as const };
        },
        (reason: unknown) => {
          drained = true;
          return { kind: "rejected" as const, reason };
        },
      );

      control.rejectRequest.resolve();
      const entry = await deadline(entryOutcome, "original entry rejection");

      expect(entry.kind).toBe("rejected");
      if (entry.kind !== "rejected") throw new Error("The entry unexpectedly succeeded");
      expect(entry.reason).toBe(control.failure);

      await import(pathToFileURL(progressFile).href);
      expect(drained).toBe(false);

      control.releasePlans.resolve();
      await deadline(actualPlans, "actual plans module settlement");
      const closed = await deadline(drainOutcome, "native drain after actual plans settlement");

      expect(closed.kind).toBe("rejected");

      if (closed.kind !== "rejected")
        throw new Error("The failed construction unexpectedly retired successfully");

      const containsFailure = (value: unknown): boolean => {
        if (value === control.failure) return true;
        if (typeof value !== "object" || value === null) return false;
        const cause = Object.getOwnPropertyDescriptor(value, "cause");

        if (cause && "value" in cause && containsFailure(cause.value)) return true;
        return value instanceof AggregateError && value.errors.some(containsFailure);
      };

      expect(containsFailure(closed.reason)).toBe(true);
    } finally {
      control.rejectRequest.resolve();
      control.releasePlans.resolve();
      owner.beginClose();
      await deadline(entryOutcome, "entry cleanup");

      if (drain)
        await deadline(
          drain.catch(() => undefined),
          "native drain cleanup",
        );
    }
  } finally {
    delete globals[controlKey];
  }
}, 20_000);

async function writeMountedPublicBrowserCapture(
  root: string,
  build: Awaited<ReturnType<typeof prepareBuild>>,
): Promise<void> {
  const output = await writeBuild(root, build);
  const capture = await readTargetedBuild(output);

  if (
    !("version" in capture) ||
    capture.version !== 4 ||
    capture.control.kind !== "browser" ||
    !("publicFiles" in capture.inventory)
  )
    throw new Error("Expected the mounted public-file fixture's targeted V4 browser capture");

  expect(capture.control.productionTarget.descriptorIdentity).toBe(
    "hesperia.target/browser-static/1",
  );
  expect(capture.deployment.mountPathname).toBe("/shop");
  expect(capture.inventory.publicFiles.has("/objects/guide.html")).toBe(true);
}

test("mounted public HTML wins over a dynamic route during in-app navigation", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-public-navigation-"));

  roots.push(root);

  await cp(join(import.meta.dir, "fixtures/applications/generated-assets"), root, {
    recursive: true,
  });
  await linkFrameworkPackages(root);
  await writeFile(
    join(root, "hesperia.config.json"),
    JSON.stringify({
      mountURL: "/shop",
      target: { version: 1, runtime: "browser", profile: "static" },
    }),
  );
  await mkdir(join(root, "src/routes/objects/[name]"), { recursive: true });
  await mkdir(join(root, "public/objects"), { recursive: true });
  await writeFile(
    join(root, "src/routes/+page.tsx"),
    `import { navigation } from "hesperia/navigation";

type Cancellation = "stage" | "reload";

function observeCancellation(target: URL, info: object, cancellation: Cancellation) {
  const native = window.navigation;
  const physicalEntry = () => {
    const entry = native.currentEntry;

    return {
      url: location.href,
      state: history.state,
      length: history.length,
      key: entry?.key,
      id: entry?.id,
      index: entry?.index,
    };
  };

  let stageEvents = 0;
  let reloadEvents = 0;
  let action = null as ReturnType<typeof physicalEntry> | null;
  let stagesAtAction = 0;
  let reloadPrevented = false;

  const observe = (event: NavigateEvent) => {
    if (!event.isTrusted || event.destination.url !== target.href) return;

    if (event.navigationType === "push" && event.destination.sameDocument) {
      stageEvents++;

      if (cancellation === "stage" && stageEvents === 1) {
        history.pushState(null, "", target.href);
        action = physicalEntry();
        stagesAtAction = stageEvents;
      }

      return;
    }

    if (event.navigationType !== "reload") return;

    reloadEvents++;

    if (
      cancellation === "reload" &&
      reloadEvents === 1 &&
      !event.destination.sameDocument &&
      event.info === info
    ) {
      action = physicalEntry();
      stagesAtAction = stageEvents;
      event.preventDefault();
      reloadPrevented = event.defaultPrevented;
    }
  };

  native.addEventListener("navigate", observe);

  return (result: ReturnType<typeof navigation.navigate>) => {
    void Promise.allSettled([result.committed, result.finished]).then((outcomes) => {
      native.removeEventListener("navigate", observe);

      sessionStorage.setItem("public-fragment-cancellation", JSON.stringify({
        action,
        stageEvents,
        stagesAtAction,
        reloadEvents,
        reloadPrevented,
        outcomes: outcomes.map((outcome) => ({
          status: outcome.status,
          name: outcome.status === "rejected" && outcome.reason instanceof DOMException
            ? outcome.reason.name
            : null,
        })),
      }));
    });
  };
}

export default function Page() {
  const visit = (disposition: "push" | "replace", fragment: string, cancellation?: Cancellation) => {
    const info = { source: "public-fragment" };
    const target = new URL("/shop/objects/guide.html?sample=1" + fragment, window.location.origin);
    const state = { source: "navigation-state" };

    if (cancellation) {
      const record = observeCancellation(target, info, cancellation);

      record(navigation.navigate(target, { history: disposition, info, state }));

      return;
    }

    navigation.addEventListener("navigate", (event) => {
      if (event.navigationType !== "reload") return;

      sessionStorage.setItem("public-fragment-reload", JSON.stringify({
        infoMatches: event.info === info,
        state: event.destination.getState(),
        url: event.destination.url,
        sameDocument: event.destination.sameDocument,
      }));
    }, { once: false });

    const result = navigation.navigate(target, { history: disposition, info, state });

    void result.committed.catch(() => undefined);
    void result.finished.catch(() => undefined);
  };

  return <main><a id="public-link" href="/shop/objects/guide.html">Guide</a><a id="neighbor-link" href="/shop/objects/other">Other</a><a id="fragment-link" href="/shop/objects/guide.html?sample=1#next">Fragment</a><button id="fragment-push" on:click={() => visit("push", "#next")}>Push</button><button id="fragment-replace" on:click={() => visit("replace", "#")}>Replace</button><button id="fragment-cancel-stage" on:click={() => visit("push", "#next", "stage")}>Supersede stage</button><button id="fragment-cancel-reload" on:click={() => visit("push", "#next", "reload")}>Cancel reload</button></main>;
}
`,
  );
  await writeFile(
    join(root, "src/routes/objects/[name]/+page.tsx"),
    `export default function ObjectPage() { return <main id="dynamic-route">Dynamic route</main>; }
`,
  );
  const publicHTML =
    '<!doctype html><html><body><main id="public-guide">Public guide</main></body></html>\n';

  await writeFile(join(root, "public/objects/guide.html"), publicHTML);

  const build = browserPageCoverage
    ? await browserPageCoverage.buildProject(root, () => prepareBuild(root))
    : await prepareBuild(root);

  expect(build.diagnostics).toStrictEqual([]);
  await writeMountedPublicBrowserCapture(root, build);

  let server: ProjectServer | undefined;
  let browser: Browser | undefined;

  try {
    server = await previewProject(root, 0);
    const appURL = new URL("/shop", server.url);
    const publicURL = new URL("/shop/objects/guide.html", server.url);
    const neighborURL = new URL("/shop/objects/other", server.url);
    const direct = await fetch(publicURL, { headers: { accept: "text/html" } });

    expect(direct.status).toBe(200);
    expect(await direct.text()).toBe(publicHTML);

    browser = await chromium.launch(browserLaunchOptions("chromium"));
    const context = await browser.newContext();

    await context.addInitScript(() => {
      const key = "public-navigation-document-generation";

      sessionStorage.setItem(key, String(Number(sessionStorage.getItem(key) ?? 0) + 1));
    });

    const page = await context.newPage();
    const generation = () =>
      page.evaluate(() => Number(sessionStorage.getItem("public-navigation-document-generation")));

    await page.goto(appURL.href);
    await page.locator("#neighbor-link").waitFor();
    const neighborGeneration = await generation();

    await page.locator("#neighbor-link").click();
    await page.waitForURL(neighborURL.href);
    await page.locator("#dynamic-route").waitFor();
    expect(await generation()).toBe(neighborGeneration);

    await page.goto(appURL.href);
    await page.locator("#public-link").waitFor();
    const rawPublicRequests: string[] = [];

    page.on("request", (request) => {
      if (new URL(request.url()).pathname === publicURL.pathname)
        rawPublicRequests.push(request.url());
    });

    const rawURL = new URL(publicURL);

    rawURL.hash = "authored";
    const rawGeneration = await generation();

    await page.evaluate((href) => {
      Reflect.set(window, "__q11OriginalDocument", "retained");
      history.pushState({ source: "authored-history" }, "", href);
    }, rawURL.href);
    expect(page.url()).toBe(rawURL.href);
    expect(await page.evaluate(() => history.state)).toStrictEqual({ source: "authored-history" });
    expect(rawPublicRequests).toStrictEqual([]);

    const replacedURL = new URL(rawURL);

    replacedURL.hash = "replaced";
    const pushedLength = await page.evaluate(() => history.length);

    await page.evaluate((href) => {
      history.replaceState({ source: "authored-replacement" }, "", href);
    }, replacedURL.href);
    expect(page.url()).toBe(replacedURL.href);
    expect(await page.evaluate(() => history.state)).toStrictEqual({
      source: "authored-replacement",
    });
    expect(await page.evaluate(() => history.length)).toBe(pushedLength);
    expect(await generation()).toBe(rawGeneration);
    expect(await page.evaluate(() => Reflect.get(window, "__q11OriginalDocument"))).toBe(
      "retained",
    );
    expect(rawPublicRequests).toStrictEqual([]);

    await page.goBack();
    await page.waitForURL(appURL.href);
    expect(await generation()).toBe(rawGeneration);
    expect(await page.evaluate(() => Reflect.get(window, "__q11OriginalDocument"))).toBe(
      "retained",
    );
    expect(rawPublicRequests).toStrictEqual([]);

    await page.goForward();
    await page.waitForURL(replacedURL.href);
    expect(await generation()).toBe(rawGeneration);
    expect(await page.evaluate(() => Reflect.get(window, "__q11OriginalDocument"))).toBe(
      "retained",
    );
    expect(await page.evaluate(() => history.state)).toStrictEqual({
      source: "authored-replacement",
    });
    expect(rawPublicRequests).toStrictEqual([]);

    await page.goto(appURL.href);
    await page.locator("#public-link").waitFor();
    const publicGeneration = await generation();

    await page.locator("#public-link").click();
    await page.waitForURL(publicURL.href);
    await page.locator("#public-guide, #dynamic-route").first().waitFor();
    const observed = await page.evaluate(() => ({
      public: document.querySelectorAll("#public-guide").length,
      dynamic: document.querySelectorAll("#dynamic-route").length,
      generation: Number(sessionStorage.getItem("public-navigation-document-generation")),
    }));

    expect(observed).toStrictEqual({ public: 1, dynamic: 0, generation: publicGeneration + 1 });

    for (const scenario of [
      {
        selector: "#fragment-link",
        fragment: "#next",
        addedEntries: 1,
        facade: false,
        coverageCaseId: "public-fragment-link",
        publicFinal: true,
      },
      {
        selector: "#fragment-push",
        fragment: "#next",
        addedEntries: 1,
        facade: true,
        coverageCaseId: "public-fragment-push",
        publicFinal: true,
      },
      {
        selector: "#fragment-replace",
        fragment: "#",
        addedEntries: 0,
        facade: true,
        coverageCaseId: "public-fragment-replace",
        publicFinal: true,
      },
      {
        selector: "#fragment-cancel-stage",
        fragment: "#next",
        addedEntries: 1,
        facade: true,
        cancellation: "stage",
        coverageCaseId: "public-fragment-cancel-stage",
        publicFinal: false,
      },
      {
        selector: "#fragment-cancel-reload",
        fragment: "#next",
        addedEntries: 1,
        facade: true,
        cancellation: "reload",
        coverageCaseId: "public-fragment-cancel-reload",
        publicFinal: false,
      },
    ]) {
      const fragmentPage = await context.newPage();
      const capturePage = await browserPageCoverage?.preparePage(fragmentPage, browser.version(), {
        engine: "chromium",
        caseId: scenario.coverageCaseId,
        mode: "native",
        documents: scenario.publicFinal ? 2 : 1,
        ...(scenario.publicFinal
          ? {
              publicFinal: {
                pathname: publicURL.pathname,
                selector: "#public-guide",
                textContent: "Public guide",
              },
            }
          : {}),
      });
      const publicRequests: string[] = [];

      fragmentPage.on("request", (request) => {
        if (new URL(request.url()).pathname === publicURL.pathname)
          publicRequests.push(request.url());
      });

      await fragmentPage.goto(appURL.href);
      await fragmentPage.locator(scenario.selector).waitFor();
      const before = await fragmentPage.evaluate(() => {
        sessionStorage.removeItem("public-fragment-reload");
        sessionStorage.removeItem("public-fragment-cancellation");
        const target = new URL("/shop/objects/guide.html?sample=1#previous", location.origin);

        history.pushState({ source: "raw-history" }, "", target.href);
        return {
          url: location.href,
          state: history.state,
          length: history.length,
          generation: Number(sessionStorage.getItem("public-navigation-document-generation")),
          entryId: window.navigation.currentEntry?.id,
          entryKey: window.navigation.currentEntry?.key,
          entryIndex: window.navigation.currentEntry?.index,
        };
      });
      const stagedBase = new URL("/shop/objects/guide.html?sample=1", server.url).href;

      expect(before.url).toBe(stagedBase + "#previous");
      expect(before.state).toStrictEqual({ source: "raw-history" });
      expect(publicRequests).toStrictEqual([]);
      expect(await fragmentPage.locator(scenario.selector).count()).toBe(1);

      await fragmentPage.locator(scenario.selector).click();

      if (scenario.cancellation) {
        await fragmentPage.waitForFunction(
          () => sessionStorage.getItem("public-fragment-cancellation") !== null,
        );

        const after = await fragmentPage.evaluate(() => ({
          receipt: JSON.parse(sessionStorage.getItem("public-fragment-cancellation") ?? "null"),
          physical: {
            url: location.href,
            state: history.state,
            length: history.length,
            key: window.navigation.currentEntry?.key,
            id: window.navigation.currentEntry?.id,
            index: window.navigation.currentEntry?.index,
          },
          generation: Number(sessionStorage.getItem("public-navigation-document-generation")),
        }));
        const superseded = scenario.cancellation === "stage";

        expect(after.receipt).toMatchObject({
          stageEvents: superseded ? 2 : 1,
          stagesAtAction: superseded ? 2 : 1,
          reloadEvents: superseded ? 0 : 1,
          reloadPrevented: !superseded,
          outcomes: [
            { status: "rejected", name: "AbortError" },
            { status: "rejected", name: "AbortError" },
          ],
        });
        expect(before.entryId).toBeDefined();
        expect(before.entryKey).toBeDefined();
        expect(before.entryIndex).toBeDefined();
        expect(after.physical).toStrictEqual(after.receipt.action);
        expect(after.physical.url).toBe(stagedBase + scenario.fragment);
        expect(after.physical.state).toBeNull();
        expect(after.physical.length).toBe(before.length + scenario.addedEntries);
        expect(after.physical.id).toBeDefined();
        expect(after.physical.id).not.toBe(before.entryId);
        expect(after.physical.key).toBeDefined();
        expect(after.physical.key).not.toBe(before.entryKey);
        expect(after.physical.index).toBe(before.entryIndex! + scenario.addedEntries);
        expect(after.generation).toBe(before.generation);
        expect(await fragmentPage.locator(scenario.selector).count()).toBe(1);
        expect(await fragmentPage.locator("#public-guide, #dynamic-route").count()).toBe(0);
        expect(publicRequests).toStrictEqual([]);

        await capturePage?.();
        await fragmentPage.close();
        continue;
      }

      await fragmentPage.locator("#public-guide").waitFor();
      const after = await fragmentPage.evaluate(() => ({
        url: location.href,
        length: history.length,
        generation: Number(sessionStorage.getItem("public-navigation-document-generation")),
        reload: JSON.parse(sessionStorage.getItem("public-fragment-reload") ?? "null"),
      }));

      expect(after.url).toBe(stagedBase + scenario.fragment);
      expect(after.length).toBe(before.length + scenario.addedEntries);
      expect(after.generation).toBe(before.generation + 1);
      expect(publicRequests).toHaveLength(1);

      if (scenario.facade)
        expect(after.reload).toStrictEqual({
          infoMatches: true,
          state: { source: "navigation-state" },
          url: stagedBase + scenario.fragment,
          sameDocument: false,
        });

      await capturePage?.();
      await fragmentPage.close();
    }
  } finally {
    await browser?.close();
    await server?.close();
  }
}, 90_000);

async function createMountedHistoryFallbackFixture(
  coverage?: BrowserPageCoverageSuite,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "hesperia-public-fallback-"));

  roots.push(root);
  await cp(join(import.meta.dir, "fixtures/applications/generated-assets"), root, {
    recursive: true,
  });
  await linkFrameworkPackages(root);
  await writeFile(
    join(root, "hesperia.config.json"),
    JSON.stringify({
      mountURL: "/shop",
      target: { version: 1, runtime: "browser", profile: "static" },
    }),
  );
  await mkdir(join(root, "public/objects"), { recursive: true });
  await writeFile(
    join(root, "public/objects/guide.html"),
    '<!doctype html><main id="public-guide">Public guide</main>\n',
  );
  await writeFile(
    join(root, "src/routes/+page.tsx"),
    `import { beforeLeave, navigation } from "hesperia/navigation";
export default function Page() {
  type NativeHistory = {
    stateGetter: (this: History) => unknown;
    replaceState: (this: History, data: unknown, unused: string, url?: string | URL | null) => void;
  };
  const nativeHistory = (window as Window & { __fallbackNativeHistory?: NativeHistory }).__fallbackNativeHistory;
  let reentered = false;
  beforeLeave(() => sessionStorage.getItem("fallback-veto") !== "1");
  navigation.addEventListener("currententrychange", () => {
    sessionStorage.setItem("fallback-entry", JSON.stringify({ classic: history.state,
      navigation: navigation.currentEntry?.getState() }));
    if (sessionStorage.getItem("fallback-reenter") === "1" && !reentered) {
      if (!nativeHistory) throw new Error("Native History methods were not captured");
      reentered = true;
      const envelope = nativeHistory.stateGetter.call(history);
      const encoded = JSON.stringify(envelope);
      const target = location.href;
      nativeHistory.replaceState.call(history, structuredClone(envelope), "", target);
      const replayed = nativeHistory.stateGetter.call(history);
      sessionStorage.setItem("fallback-reentry", JSON.stringify({
        before: envelope,
        after: replayed,
        sameTarget: location.href === target,
        sameExpectedTarget: target === sessionStorage.getItem("fallback-reentry-target"),
        sameValues: JSON.stringify(replayed) === encoded,
        sameObject: replayed === envelope,
      }));
    }
  });
  const go = (mode: "push" | "replace", fragment: string) => {
    const result = navigation.navigate(new URL("/shop/objects/guide.html?case=1" + fragment, location.origin),
      { history: mode, info: { source: "fallback" }, state: { source: "api" } });
    sessionStorage.setItem("fallback-committed", "pending");
    sessionStorage.setItem("fallback-finished", "pending");
    void result.committed.then(() => sessionStorage.setItem("fallback-committed", "fulfilled"),
      (error) => sessionStorage.setItem("fallback-committed", "rejected:" + error.name));
    void result.finished.then(() => sessionStorage.setItem("fallback-finished", "fulfilled"),
      (error) => sessionStorage.setItem("fallback-finished", "rejected:" + error.name));
  };
  return <main><a id="link" href="/shop/objects/guide.html?case=1#link">Open guide</a>
    <button id="push" on:click={() => go("push", "#next")}>Push</button>
    <button id="replace" on:click={() => go("replace", "#")}>Replace</button></main>;
}
`,
  );
  const build = coverage
    ? await coverage.buildProject(root, () => prepareBuild(root))
    : await prepareBuild(root);

  expect(build.diagnostics).toStrictEqual([]);
  await writeMountedPublicBrowserCapture(root, build);

  return root;
}

test("mounted History fallback hands staged public fragments to the document", async () => {
  const root = await createMountedHistoryFallbackFixture(browserPageCoverage);
  let server: ProjectServer | undefined;
  let browser: Browser | undefined;

  try {
    server = await previewProject(root, 0);
    browser = await webkit.launch(browserLaunchOptions("webkit"));
    const context = await browser.newContext();

    await context.addInitScript(() => {
      if (location.protocol !== "http:" && location.protocol !== "https:") return;

      const candidate = window as Window & {
        navigation?: unknown;
        NavigationPrecommitController?: unknown;
        NavigateEvent?: { readonly prototype?: { readonly intercept?: unknown } };
      };
      const navigation = candidate.navigation;
      const intercept = candidate.NavigateEvent?.prototype?.intercept;

      Object.defineProperty(window, "NavigationPrecommitController", {
        configurable: true,
        value: undefined,
      });

      if (
        typeof navigation !== "object" ||
        navigation === null ||
        candidate.navigation !== navigation ||
        typeof intercept !== "function" ||
        typeof candidate.NavigateEvent?.prototype?.intercept !== "function" ||
        typeof candidate.NavigationPrecommitController === "function"
      )
        throw new Error(
          "The fallback fixture must retain Navigation and intercept while hiding precommit",
        );

      const key = "fallback-document-generation";

      sessionStorage.setItem(key, String(Number(sessionStorage.getItem(key) ?? 0) + 1));
    });

    for (const scenario of [
      {
        selector: "#push",
        fragment: "#next",
        added: 1,
        veto: false,
        coverageCaseId: "webkit-history-push",
      },
      {
        selector: "#replace",
        fragment: "#",
        added: 0,
        veto: false,
        coverageCaseId: "webkit-history-replace",
      },
      {
        selector: "#push",
        fragment: "#next",
        added: 1,
        veto: true,
        coverageCaseId: "webkit-history-veto",
      },
    ]) {
      const page = await context.newPage();
      const capturePage = await browserPageCoverage?.preparePage(page, browser.version(), {
        engine: "webkit",
        caseId: scenario.coverageCaseId,
        mode: "native",
        documents: scenario.veto ? 1 : 2,
        ...(!scenario.veto
          ? {
              publicFinal: {
                pathname: "/shop/objects/guide.html",
                selector: "#public-guide",
                textContent: "Public guide",
              },
            }
          : {}),
      });
      const requests: string[] = [];

      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/shop/objects/guide.html")
          requests.push(request.url());
      });
      await page.goto(new URL("/shop", server.url).href);
      await page.locator(scenario.selector).waitFor();
      const before = await page.evaluate((veto) => {
        const candidate = window as Window & {
          navigation?: unknown;
          NavigationPrecommitController?: unknown;
          NavigateEvent?: { readonly prototype?: { readonly intercept?: unknown } };
        };
        const underlying = typeof candidate.navigation === "object";
        const hasIntercept = typeof candidate.NavigateEvent?.prototype?.intercept === "function";
        const hasPrecommit = typeof candidate.NavigationPrecommitController === "function";
        const target = new URL("/shop/objects/guide.html?case=1#previous", location.origin);

        history.pushState({ source: "raw" }, "", target.href);
        sessionStorage.removeItem("fallback-entry");
        sessionStorage.setItem("fallback-veto", veto ? "1" : "0");
        return {
          underlying,
          hasIntercept,
          hasPrecommit,
          url: location.href,
          state: history.state,
          length: history.length,
          generation: Number(sessionStorage.getItem("fallback-document-generation")),
        };
      }, scenario.veto);
      const target = new URL("/shop/objects/guide.html?case=1", server.url).href;

      expect(before.underlying).toBe(true);
      expect(before.hasIntercept).toBe(true);
      expect(before.hasPrecommit).toBe(false);
      expect(before.url).toBe(target + "#previous");
      expect(before.state).toStrictEqual({ source: "raw" });
      expect(requests).toStrictEqual([]);
      await page.locator(scenario.selector).click();

      if (scenario.veto) {
        await page.waitForFunction(
          () =>
            sessionStorage.getItem("fallback-committed")?.startsWith("rejected:") &&
            sessionStorage.getItem("fallback-finished")?.startsWith("rejected:"),
        );
        const denied = await page.evaluate(() => ({
          url: location.href,
          state: history.state,
          length: history.length,
          generation: Number(sessionStorage.getItem("fallback-document-generation")),
          committed: sessionStorage.getItem("fallback-committed"),
          finished: sessionStorage.getItem("fallback-finished"),
        }));

        expect(denied).toStrictEqual({
          url: before.url,
          state: before.state,
          length: before.length,
          generation: before.generation,
          committed: "rejected:AbortError",
          finished: "rejected:AbortError",
        });
        expect(requests).toStrictEqual([]);
      } else {
        await page.locator("#public-guide").waitFor();
        const after = await page.evaluate(() => ({
          url: location.href,
          length: history.length,
          generation: Number(sessionStorage.getItem("fallback-document-generation")),
          entry: JSON.parse(sessionStorage.getItem("fallback-entry") ?? "null"),
          committed: sessionStorage.getItem("fallback-committed"),
          finished: sessionStorage.getItem("fallback-finished"),
        }));

        expect(after.url).toBe(target + scenario.fragment);
        expect(after.length).toBe(before.length + scenario.added);
        expect(after.generation).toBe(before.generation + 1);
        expect(after.entry).toStrictEqual({ classic: null, navigation: { source: "api" } });
        expect(after.committed).toBe("pending");
        expect(after.finished).toBe("pending");
        expect(requests).toHaveLength(1);
      }

      await capturePage?.();
      await page.close();
    }
  } finally {
    await browser?.close();
    await server?.close();
  }
}, 120_000);

test("Firefox History fallback survives raw same-target replacement without the Navigation API", async () => {
  const root = await createMountedHistoryFallbackFixture(browserPageCoverage);
  let server: ProjectServer | undefined;
  let browser: Browser | undefined;

  try {
    server = await previewProject(root, 0);
    browser = await firefox.launch({
      ...browserLaunchOptions("firefox"),
      firefoxUserPrefs: { "dom.navigation.webidl.enabled": false },
    });
    const context = await browser.newContext();

    await context.addInitScript(() => {
      const stateGetter = Object.getOwnPropertyDescriptor(History.prototype, "state")?.get;

      if (!stateGetter) throw new Error("The native History state getter is unavailable");
      Object.defineProperty(window, "__fallbackNativeHistory", {
        value: { stateGetter, replaceState: History.prototype.replaceState },
      });
      const key = "fallback-document-generation";

      sessionStorage.setItem(key, String(Number(sessionStorage.getItem(key) ?? 0) + 1));
    });

    {
      const page = await context.newPage();
      const capturePage = await browserPageCoverage?.preparePage(page, browser.version(), {
        engine: "firefox",
        caseId: "firefox-public-file-legacy-handoff",
        mode: "legacy",
        documents: 2,
        publicFinal: {
          pathname: "/shop/objects/guide.html",
          selector: "#public-guide",
          textContent: "Public guide",
        },
      });
      const requests: string[] = [];
      const target = new URL("/shop/objects/guide.html?case=1", server.url).href;

      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/shop/objects/guide.html")
          requests.push(request.url());
      });
      await page.goto(new URL("/shop", server.url).href);
      await page.locator("#link").waitFor();
      const before = await page.evaluate(() => {
        history.pushState(
          { source: "raw" },
          "",
          new URL("/shop/objects/guide.html?case=1#previous", location.origin),
        );
        return {
          navigationPresent: "navigation" in window,
          url: location.href,
          state: history.state,
          length: history.length,
          generation: Number(sessionStorage.getItem("fallback-document-generation")),
        };
      });
      const publicResponse = page.waitForResponse((response) => response.url() === target, {
        timeout: 10_000,
      });

      expect(before.navigationPresent).toBe(false);
      expect(before.url).toBe(target + "#previous");
      expect(before.state).toStrictEqual({ source: "raw" });
      expect(requests).toStrictEqual([]);
      await page.locator("#link").click();
      const response = await publicResponse;
      const body = await response.text();

      expect(response.status()).toBe(200);
      expect(body).toContain('id="public-guide"');
      await page.locator("#public-guide").waitFor({ timeout: 10_000 });
      const after = await page.evaluate(() => ({
        navigationPresent: "navigation" in window,
        url: location.href,
        length: history.length,
        generation: Number(sessionStorage.getItem("fallback-document-generation")),
      }));

      expect(after.navigationPresent).toBe(false);
      expect(after.url).toBe(target + "#link");
      expect(after.length).toBe(before.length + 1);
      expect(after.generation).toBe(before.generation + 1);
      expect(requests).toStrictEqual([target]);
      await capturePage?.();
      await page.close();
    }

    for (const scenario of [
      { selector: "#push", fragment: "#next", added: 1 },
      { selector: "#replace", fragment: "#", added: 0 },
    ]) {
      const page = await context.newPage();
      const requests: string[] = [];
      const target = new URL("/shop/objects/guide.html?case=1", server.url).href;

      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/shop/objects/guide.html")
          requests.push(request.url());
      });
      await page.goto(new URL("/shop", server.url).href);
      await page.locator(scenario.selector).waitFor();
      const before = await page.evaluate(() => {
        history.pushState(
          { source: "raw" },
          "",
          new URL("/shop/objects/guide.html?case=1#previous", location.origin),
        );
        sessionStorage.removeItem("fallback-entry");
        sessionStorage.setItem("fallback-veto", "0");
        return {
          navigationPresent: "navigation" in window,
          url: location.href,
          length: history.length,
          generation: Number(sessionStorage.getItem("fallback-document-generation")),
        };
      });
      const publicResponse = page.waitForResponse((response) => response.url() === target, {
        timeout: 10_000,
      });

      expect(before.navigationPresent).toBe(false);
      await page.locator(scenario.selector).click();
      const response = await publicResponse;
      const body = await response.text();

      expect(response.status()).toBe(200);
      expect(body).toContain('id="public-guide"');
      await page.locator("#public-guide").waitFor({ timeout: 10_000 });
      const after = await page.evaluate(() => ({
        navigationPresent: "navigation" in window,
        url: location.href,
        length: history.length,
        generation: Number(sessionStorage.getItem("fallback-document-generation")),
        entry: JSON.parse(sessionStorage.getItem("fallback-entry") ?? "null"),
        committed: sessionStorage.getItem("fallback-committed"),
        finished: sessionStorage.getItem("fallback-finished"),
      }));

      expect(after.navigationPresent).toBe(false);
      expect(after.url).toBe(target + scenario.fragment);
      expect(after.length).toBe(before.length + scenario.added);
      expect(after.generation).toBe(before.generation + 1);
      expect(after.entry).toStrictEqual({ classic: null, navigation: { source: "api" } });
      expect(after.committed).toBe("pending");
      expect(after.finished).toBe("pending");
      expect(requests).toStrictEqual([target]);
      await page.close();
    }

    {
      const page = await context.newPage();
      const requests: string[] = [];
      const target = new URL("/shop/objects/guide.html?case=1#next", server.url).href;

      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/shop/objects/guide.html")
          requests.push(request.url());
      });
      await page.goto(new URL("/shop", server.url).href);
      await page.locator("#push").waitFor();
      const before = await page.evaluate((reentryTarget) => {
        history.pushState(
          { source: "raw" },
          "",
          new URL("/shop/objects/guide.html?case=1#previous", location.origin),
        );
        sessionStorage.removeItem("fallback-entry");
        sessionStorage.setItem("fallback-veto", "0");
        sessionStorage.setItem("fallback-reenter", "1");
        sessionStorage.setItem("fallback-reentry-target", reentryTarget);
        return {
          navigationPresent: "navigation" in window,
          url: location.href,
          length: history.length,
          generation: Number(sessionStorage.getItem("fallback-document-generation")),
        };
      }, target);

      expect(before.navigationPresent).toBe(false);
      await page.locator("#push").click();
      await page.waitForFunction(
        () =>
          sessionStorage.getItem("fallback-reentry") !== null &&
          sessionStorage.getItem("fallback-committed") === "rejected:AbortError" &&
          sessionStorage.getItem("fallback-finished") === "rejected:AbortError",
        undefined,
        { timeout: 10_000 },
      );
      const after = await page.evaluate(() => ({
        navigationPresent: "navigation" in window,
        url: location.href,
        length: history.length,
        generation: Number(sessionStorage.getItem("fallback-document-generation")),
        mountedButton: document.querySelector("#push") !== null,
        publicGuide: document.querySelector("#public-guide") !== null,
        committed: sessionStorage.getItem("fallback-committed"),
        finished: sessionStorage.getItem("fallback-finished"),
        reentry: JSON.parse(sessionStorage.getItem("fallback-reentry") ?? "null"),
      }));

      expect(after.navigationPresent).toBe(false);
      expect(after.url).toBe(target);
      expect(after.length).toBe(before.length + 1);
      expect(after.generation).toBe(before.generation);
      expect(after.mountedButton).toBe(true);
      expect(after.publicGuide).toBe(false);
      expect(after.committed).toBe("rejected:AbortError");
      expect(after.finished).toBe("rejected:AbortError");
      expect(after.reentry.sameTarget).toBe(true);
      expect(after.reentry.sameExpectedTarget).toBe(true);
      expect(after.reentry.sameValues).toBe(true);
      expect(after.reentry.sameObject).toBe(false);
      expect(after.reentry.after).toStrictEqual(after.reentry.before);
      expect(requests).toStrictEqual([]);
      await page.close();
    }
  } finally {
    await browser?.close();
    await server?.close();
  }
}, 120_000);
