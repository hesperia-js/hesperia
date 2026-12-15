import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  checkSources,
  initProject,
  prepareBuild,
  ProjectError,
  readProject,
  writeBuild,
} from "../../packages/tooling/src/project.ts";
import { devProject, previewProject } from "../../packages/tooling/src/server.ts";
import {
  createGeneratedAssetHost,
  createHost,
  createTargetedHost,
  readTargetedBuild,
} from "../../packages/hosting/src/index.ts";
import { readRetainedManagedBuild } from "../../packages/hosting/src/internal/index.ts";
import {
  classifyBrowserStaticPath,
  readBrowserStaticRouting,
} from "../../packages/hosting/src/static-routing.ts";
import { startProcessDiagnostics } from "./fixtures/drivers/process-diagnostics.mjs";
import { captureRejection } from "./capture-rejection.ts";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "./fixture-dependencies.ts";
import { identityMappings, pluginSourceMap } from "./plugin-source-map-fixture.ts";
import type { Plugin } from "../../packages/tooling/src/plugins.ts";

const roots: string[] = [];

async function writeBrowserStaticPolicy(root: string): Promise<void> {
  await writeFile(
    join(root, "src/routes/+route.ts"),
    `import { route } from "hesperia/routing";
export default route({ render: {
  clientRender: "required", ssr: "forbidden", stream: "forbidden",
  ssg: "forbidden", hydration: "forbidden",
} });`,
  );
}

async function temporaryProject(linkPackages = true): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "hesperia-tooling-"));

  if (linkPackages) await linkFrameworkPackages(root);

  roots.push(root);

  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await unlinkFrameworkPackages(root);

    await rm(root, { recursive: true, force: true });
  }
});

describe("project commands", () => {
  test.each([
    ["hesperia.config.json", "{}"],
    ["hesperia.config.ts", "export default {};"],
  ])("targetless production rejects %s before touching a capture", async (filename, config) => {
    const root = await temporaryProject();
    const output = join(root, ".hesperia", "build");
    const capture = "33333333-3333-3333-3333-333333333333";
    const assets = join(output, ".captures", capture, "assets");
    const asset = join(assets, "retained.bin");
    const retained = new Uint8Array([0, 255, 13, 10, 42]);

    await mkdir(assets, { recursive: true });
    await writeFile(asset, retained);
    await writeFile(join(root, filename), config);

    const error = await captureRejection(prepareBuild(root));

    expect(error).toBeInstanceOf(ProjectError);
    expect((error as ProjectError).message).toContain(
      "Production builds require an explicit target",
    );
    expect(new Uint8Array(await readFile(asset))).toStrictEqual(retained);
    expect(existsSync(join(output, "hesperia-build.json"))).toBe(false);
  });

  test("browser/static app-only refusal preserves retained capture bytes", async () => {
    const root = await temporaryProject();
    const output = join(root, ".hesperia", "build");
    const capture = "33333333-3333-3333-3333-333333333333";
    const assets = join(output, ".captures", capture, "assets");
    const retained = new Uint8Array([0, 255, 13, 10, 42]);

    await mkdir(assets, { recursive: true });
    await mkdir(join(root, "src/routes"), { recursive: true });
    await writeFile(join(assets, "retained.bin"), retained);
    await writeBrowserStaticPolicy(root);
    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );
    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body>App only</body></html>; }",
    );

    const failure = await captureRejection(prepareBuild(root));

    expect(failure).toBeInstanceOf(ProjectError);
    expect((failure as ProjectError).diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "HES-ROUTE-PLAN",
          filename: join(root, "app.tsx"),
          message: expect.stringContaining("app-only document routing is not implemented"),
        }),
      ]),
    );
    expect(new Uint8Array(await readFile(join(assets, "retained.bin")))).toStrictEqual(retained);
    expect(await readdir(join(output, ".captures"))).toStrictEqual([capture]);
    expect(existsSync(join(output, "hesperia-build.json"))).toBe(false);
  });

  test("browser/static admission rejects missing, unsupported, and request-only route policies", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src/routes"), { recursive: true });
    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );
    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body></body></html>; }",
    );
    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Page</main>; }",
    );

    const missing = await captureRejection(prepareBuild(root));

    expect(missing).toBeInstanceOf(ProjectError);
    expect(
      (missing as ProjectError).diagnostics.some((item) => item.code === "HES-ROUTE-PLAN"),
    ).toBe(true);

    await writeFile(
      join(root, "src/routes/+route.ts"),
      `import { route } from "hesperia/routing";
export default route({ render: {
  clientRender: "required", ssr: "forbidden", stream: "forbidden",
  ssg: "required", hydration: "forbidden",
} });`,
    );

    const unsupported = await captureRejection(prepareBuild(root));

    expect(unsupported).toBeInstanceOf(ProjectError);
    expect(
      (unsupported as ProjectError).diagnostics.some((item) => item.code === "HES-ROUTE-PLAN"),
    ).toBe(true);

    await writeFile(
      join(root, "src/routes/+route.ts"),
      `import { route } from "hesperia/routing";
export default route({ load: () => "server", render: {
  clientRender: "required", ssr: "forbidden", stream: "forbidden",
  ssg: "forbidden", hydration: "forbidden",
} });`,
    );

    const request = await captureRejection(prepareBuild(root));

    expect(request).toBeInstanceOf(ProjectError);
    expect(
      (request as ProjectError).diagnostics.some((item) => item.code === "HES-STATIC-REQUEST"),
    ).toBe(true);
  });

  test("browser/static admission rejects conflicting inherited route constraints", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src/routes/child"), { recursive: true });
    await writeBrowserStaticPolicy(root);
    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );
    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body></body></html>; }",
    );
    await writeFile(
      join(root, "src/routes/child/+page.tsx"),
      "export default function Page() { return <main>Child</main>; }",
    );
    await writeFile(
      join(root, "src/routes/child/+route.ts"),
      `import { route } from "hesperia/routing"; export default route({ render: { clientRender: "forbidden" } });`,
    );

    const failure = await captureRejection(prepareBuild(root));

    expect(failure).toBeInstanceOf(ProjectError);
    expect((failure as ProjectError).diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "HES-ROUTE-PLAN",
          message: expect.stringContaining("required-forbidden-conflict"),
        }),
      ]),
    );
    const conflict = (failure as ProjectError).diagnostics.find(
      (item) => item.code === "HES-ROUTE-PLAN",
    );

    expect(conflict?.message).toContain(`required at ${join(root, "src/routes/+route.ts")}:`);
    expect(conflict?.message).toContain(
      `forbidden at ${join(root, "src/routes/child/+route.ts")}:`,
    );
  });

  test.each([false, true])(
    "writes and serves a browser/static capture (public files: %s)",
    async (withPublic) => {
      const root = await temporaryProject();

      await mkdir(join(root, "src/routes/items/[id]"), { recursive: true });
      await writeBrowserStaticPolicy(root);
      if (withPublic) await mkdir(join(root, "public"));
      await writeFile(
        join(root, "hesperia.config.json"),
        JSON.stringify({
          mountURL: "/dashboard",
          target: { version: 1, runtime: "browser", profile: "static" },
        }),
      );
      await writeFile(
        join(root, "app.tsx"),
        "export default function App() { return <html><head></head><body></body></html>; }",
      );
      await writeFile(
        join(root, "src/routes/+page.tsx"),
        "export default function Page() { return <main>Home</main>; }",
      );
      await writeFile(
        join(root, "src/routes/items/[id]/+page.tsx"),
        "export default function Page() { return <main>Item</main>; }",
      );
      if (withPublic) await writeFile(join(root, "public/robots.txt"), "fixture public bytes");

      const built = await prepareBuild(root);
      const output = await writeBuild(root, built);
      const recordPath = join(output, "hesperia-build.json");
      const published = await readFile(recordPath);
      const captured = await readTargetedBuild(output);

      expect(captured.control).toMatchObject({
        version: 3,
        kind: "browser",
        productionTarget: { descriptorIdentity: "hesperia.target/browser-static/1" },
        hosting: { version: withPublic ? 2 : 1 },
      });

      const resource = await createTargetedHost(captured);

      if (resource.kind !== "browser") throw new Error("Expected a browser host");

      try {
        const page = resource.host.handle(
          new Request("http://localhost/dashboard/items/42", { headers: { accept: "text/html" } }),
        );

        await page?.text();

        const missing = resource.host.handle(
          new Request("http://localhost/dashboard/missing", { headers: { accept: "text/html" } }),
        );

        await missing?.text();

        const publicFile = withPublic
          ? resource.host.handle(new Request("http://localhost/dashboard/robots.txt"))
          : undefined;
        const publicText = await publicFile?.text();

        expect(page?.status).toBe(200);
        expect(missing?.status).toBe(404);
        if (withPublic) expect(publicText).toBe("fixture public bytes");
      } finally {
        await resource.close();
      }

      const preview = await previewProject(root, 0);

      try {
        const response = await fetch(new URL("/dashboard/items/42", preview.url), {
          headers: { accept: "text/html" },
        });

        expect(response.status).toBe(200);
        await response.text();
      } finally {
        await preview.close();
      }

      const damaged = { ...built, files: new Map(built.files) };

      damaged.files.set(
        "/assets/static-routing.json",
        new Blob(["changed"], { type: "application/json" }),
      );

      await expect(writeBuild(root, damaged)).rejects.toThrow();
      expect(await readFile(recordPath)).toEqual(published);
      expect((await readTargetedBuild(output)).control).toEqual(captured.control);

      if (withPublic) {
        const deployedOutput = await writeBuild(root, built, {
          mountURL: "/release",
          generatedAssets: {
            baseURL: "https://assets.example.test/release",
            moduleCredentials: "use-credentials",
          },
        });
        const deployed = await readTargetedBuild(deployedOutput);

        if (!("deployment" in deployed)) throw new Error("Expected a published deployment");

        expect(deployed.control).toEqual(captured.control);
        expect(deployed.deployment).toMatchObject({
          mountPathname: "/release",
          generatedAssets: {
            root: { kind: "url", href: "https://assets.example.test/release/" },
            moduleCredentials: "use-credentials",
            credentials: "include",
          },
        });

        const deployedPreview = await previewProject(root, 0, { mountURL: "/moved" });

        try {
          const html = await fetch(new URL("/moved/items/42", deployedPreview.url), {
            headers: { accept: "text/html" },
          });

          expect(html.status).toBe(200);
          const document = await html.text();

          expect(document).toContain(
            '<script type="module" crossorigin="use-credentials" src="https://assets.example.test/release/startup.js">',
          );

          const preloads = [
            ...document.matchAll(
              /<link rel="modulepreload" crossorigin="use-credentials" href="https:\/\/assets\.example\.test\/release(\/assets\/[^"]+)">/gu,
            ),
          ].map((link) => link[1]!);

          expect(preloads).toContain(deployed.inventory.hosting.startupAsset);
          expect(preloads.length).toBeGreaterThan(1);
          expect(preloads.every((path) => deployed.inventory.files.has(path))).toBe(true);
          expect(deployed.control.kind).toBe("browser");

          if (deployed.control.kind === "browser")
            expect(preloads).not.toContain(deployed.control.routeTable);

          const stored = JSON.parse(await readFile(recordPath, "utf8")) as {
            assetDirectory: string;
          };
          const staticDocument = await readFile(
            join(output, stored.assetDirectory, "..", "static", "index.html"),
            "utf8",
          );

          expect(staticDocument).toBe(document);
          expect(
            await (await fetch(new URL("/moved/robots.txt", deployedPreview.url))).text(),
          ).toBe("fixture public bytes");
        } finally {
          await deployedPreview.close();
        }

        const generated = await createGeneratedAssetHost(deployed, { mountURL: "/moved" });
        const wrapper = await generated
          .handle(new Request("https://assets.example.test/release/startup.js"))
          ?.text();

        expect(wrapper).toContain('await start("/moved",');

        const assetPath = deployed.inventory.hosting.startupAsset;
        const asset = generated.handle(
          new Request("https://assets.example.test/release" + assetPath),
        );

        expect(await asset?.arrayBuffer()).toEqual(await built.files.get(assetPath)!.arrayBuffer());
        expect(
          generated.handle(new Request("https://wrong.example.test/release" + assetPath)),
        ).toBeUndefined();

        const priorCaptureId = JSON.parse(published.toString("utf8")).assetDirectory.split("/")[1];
        const retained = await readRetainedManagedBuild(output, priorCaptureId);

        expect(await retained.files.get(assetPath)?.arrayBuffer()).toEqual(
          await built.files.get(assetPath)!.arrayBuffer(),
        );
        await writeBuild(root, built);
        const inherited = await readTargetedBuild(output);

        expect(inherited).toHaveProperty("deployment", deployed.deployment);

        await writeBuild(root, built, { applicationOrigin: "https://app.example.test" });
        const originBound = await readTargetedBuild(output);

        if (!("deployment" in originBound)) throw new Error("Expected origin-bound deployment");

        expect(originBound.deployment).toMatchObject({
          version: 2,
          applicationOrigin: "https://app.example.test",
        });
        const productionReceipt = await readFile(recordPath);
        const originPreview = await previewProject(root, 0, { mountURL: "/moved" });

        try {
          const response = await fetch(new URL("/moved/items/42", originPreview.url), {
            headers: { accept: "text/html" },
          });

          expect(response.status).toBe(200);
          expect(await response.text()).toContain("https://assets.example.test/release/startup.js");
          expect(await readFile(recordPath)).toEqual(productionReceipt);
        } finally {
          await originPreview.close();
        }

        const lastGood = await readFile(recordPath);

        await writeFile(
          join(root, "hesperia.config.json"),
          JSON.stringify({ target: { version: 1, runtime: "bun", profile: "hono" } }),
        );

        expect(await captureRejection(prepareBuild(root))).toMatchObject({
          message: expect.stringContaining("production-target-unavailable"),
        });
        expect(await readFile(recordPath)).toEqual(lastGood);
      }
    },
  );

  test("an unmarked V4 rebuild keeps its previous mount and asset binding", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src/routes"), { recursive: true });
    await writeBrowserStaticPolicy(root);
    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({
        mountURL: "/",
        target: { version: 1, runtime: "browser", profile: "static" },
      }),
    );
    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Legacy V4 binding</main>; }",
    );
    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body>Built once</body></html>; }",
    );

    const first = await prepareBuild(root);
    const output = await writeBuild(root, first);
    const recordPath = join(output, "hesperia-build.json");
    const legacyRecord = JSON.parse(await readFile(recordPath, "utf8")) as {
      control: { hosting: { standaloneMountURL: string } };
      deploymentOrigin?: unknown;
    };

    expect(legacyRecord.control.hosting.standaloneMountURL).toBe("/");
    expect(Object.hasOwn(legacyRecord, "deploymentOrigin")).toBe(true);

    // Keep the real V4 capture and remove only the additive key emitted by the newer writer.
    delete legacyRecord.deploymentOrigin;

    const legacyBytes = JSON.stringify(legacyRecord, null, 2) + "\n";

    await writeFile(recordPath, legacyBytes);

    const legacy = await readTargetedBuild(output);

    if (!("deployment" in legacy)) throw new Error("Expected unmarked V4 deployment");

    expect(await readFile(recordPath, "utf8")).toBe(legacyBytes);
    expect(Object.hasOwn(JSON.parse(legacyBytes), "deploymentOrigin")).toBe(false);
    expect(legacy.deployment.mountPathname).toBe("/");
    expect(legacy.deployment.generatedAssets.root).toEqual({
      kind: "path",
      pathname: "/_hesperia/",
    });
    const previousAssets = legacy.deployment.generatedAssets;

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({
        mountURL: "/dashboard",
        target: { version: 1, runtime: "browser", profile: "static" },
      }),
    );

    const second = await prepareBuild(root);

    expect(second.hosting.standaloneMountURL).toBe("/dashboard");
    await writeBuild(root, second);

    const rebuilt = await readTargetedBuild(output);

    if (!("deployment" in rebuilt)) throw new Error("Expected rebuilt V4 deployment");

    expect(rebuilt.control.hosting.standaloneMountURL).toBe("/dashboard");
    expect(rebuilt.deployment.mountPathname).toBe("/");
    expect(rebuilt.deployment.generatedAssets).toEqual(previousAssets);

    const preview = await previewProject(root, 0);

    try {
      const rootDocument = await fetch(new URL("/", preview.url), {
        headers: { accept: "text/html" },
      });

      expect(rootDocument.status).toBe(200);
      await rootDocument.arrayBuffer();

      const changedMount = await fetch(new URL("/dashboard", preview.url), {
        headers: { accept: "text/html" },
      });

      expect(changedMount.status).toBe(404);
      await changedMount.arrayBuffer();
    } finally {
      await preview.close();
    }

    const rebuiltRecord = JSON.parse(await readFile(recordPath, "utf8")) as {
      deploymentOrigin?: unknown;
    };

    expect(rebuiltRecord.deploymentOrigin).toEqual({
      mount: "unknown",
      generatedAssetRoot: "unknown",
    });
  });

  test("keeps public, routed and generated responses distinct at a shared pathname", async () => {
    const root = await temporaryProject();
    const route = join(root, "src", "routes", "[prefix]", "[file]");
    const output = join(root, ".hesperia", "build");
    const recordPath = join(output, "hesperia-build.json");
    const applicationOrigin = "https://app.example.test";
    const assetOrigin = "https://static.example.test";
    const pathname = "/shop/deploy/startup.js";
    const applicationURL = applicationOrigin + pathname;
    const startupURL = assetOrigin + pathname;
    const neighboringURL = applicationOrigin + "/shop/deploy/neighbor";
    const publicBytes = "// captured public startup file";

    await mkdir(route, { recursive: true });
    await mkdir(join(root, "public", "deploy"), { recursive: true });
    await writeFile(join(root, "public", "deploy", "startup.js"), publicBytes);
    await writeBrowserStaticPolicy(root);
    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({
        mountURL: "/shop",
        target: { version: 1, runtime: "browser", profile: "static" },
      }),
    );
    await writeFile(
      join(root, "app.tsx"),
      "export default function App(props: { children: () => unknown }) { return <html><head></head><body>{props.children()}</body></html>; }",
    );
    await writeFile(
      join(route, "+page.tsx"),
      "export default function Page() { return <main>Authored asset-like route</main>; }",
    );

    const built = await prepareBuild(root);

    await writeBuild(root, built);
    const previous = await readFile(recordPath);
    const overlapping = { baseURL: applicationOrigin + "/shop/deploy/" };

    await expect(writeBuild(root, built, { generatedAssets: overlapping })).rejects.toThrow(
      `applicationOrigin is required for ambiguous generated destination: ${pathname}`,
    );
    expect(await readFile(recordPath)).toEqual(previous);

    await expect(
      writeBuild(root, built, { applicationOrigin, generatedAssets: overlapping }),
    ).rejects.toThrow(`Generated resource collides with captured public file: ${pathname}`);
    expect(await readFile(recordPath)).toEqual(previous);

    await expect(
      writeBuild(root, built, {
        applicationOrigin,
        generatedAssets: { baseURL: applicationOrigin + "/shop/routes-only/" },
      }),
    ).rejects.toThrow(
      "Generated resource collides with captured page: /shop/routes-only/startup.js",
    );
    expect(await readFile(recordPath)).toEqual(previous);

    await writeBuild(root, built, {
      applicationOrigin,
      generatedAssets: { baseURL: assetOrigin + "/shop/deploy/" },
    });

    const captured = await readTargetedBuild(output);

    if (
      !("deployment" in captured) ||
      captured.control.kind !== "browser" ||
      "serverFiles" in captured.inventory
    ) {
      throw new Error("Expected a browser/static V4 deployment record");
    }

    expect(captured.deployment).toMatchObject({
      version: 2,
      applicationOrigin,
      mountPathname: "/shop",
    });
    const routing = await readBrowserStaticRouting(captured.inventory);

    expect(classifyBrowserStaticPath(routing, new URL(applicationURL))).toEqual({
      kind: "public",
      urlPath: "/deploy/startup.js",
    });
    expect(classifyBrowserStaticPath(routing, new URL(neighboringURL))).toEqual({
      kind: "page",
      routeId: "/[prefix]/[file]",
      status: 200,
    });

    const resource = await createTargetedHost(captured);

    try {
      const headers = { accept: "text/html" };
      const publicFile = await resource.host.handle(new Request(applicationURL, { headers }));
      const contents = await publicFile?.text();

      expect(publicFile?.status).toBe(200);
      expect(contents).toBe(publicBytes);

      const page = await resource.host.handle(new Request(neighboringURL, { headers }));
      const html = await page?.text();

      expect(page?.status).toBe(200);
      expect(page?.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(html).toContain(`src="${startupURL}"`);

      const startup = await resource.host.handle(new Request(startupURL, { headers }));
      const javascript = await startup?.text();

      expect(startup?.status).toBe(200);
      expect(startup?.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect(javascript).toContain('await start("/shop",');

      for (const [url, get] of [
        [applicationURL, publicFile],
        [neighboringURL, page],
        [startupURL, startup],
      ] as const) {
        const head = await resource.host.handle(new Request(url, { method: "HEAD", headers }));

        await head?.text();
        expect(head?.status).toBe(200);
        expect(head?.body).toBeNull();
        expect(head?.headers.get("content-type")).toBe(get?.headers.get("content-type"));
        expect(head?.headers.get("content-length")).toBe(get?.headers.get("content-length"));
      }
    } finally {
      await resource.close();
    }
  });

  test("browser preview serves retained assets at their published paths", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src/routes"), { recursive: true });
    await writeBrowserStaticPolicy(root);
    await mkdir(join(root, "public"));
    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );
    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body></body></html>; }",
    );
    const page = join(root, "src/routes/+page.tsx");
    const robots = join(root, "public/robots.txt");

    await writeFile(page, "export default function Page() { return <main>Original page</main>; }");
    await writeFile(robots, "original public file");

    const first = await prepareBuild(root);

    await writeBuild(root, first, { generatedAssets: { baseURL: "/first-assets" } });
    await writeFile(
      page,
      "export default function Page() { return <main>Replacement page</main>; }",
    );
    await writeFile(robots, "replacement public file");

    const second = await prepareBuild(root);
    const earlierModule = first.hosting.assets.find(
      ({ path }) => path.endsWith(".js") && !second.files.has(path),
    );

    if (!earlierModule) throw new Error("Expected a JavaScript module unique to the first build");

    const original = await previewProject(root, 0);
    const earlierPath = "/first-assets" + earlierModule.path;

    try {
      const response = await fetch(new URL(earlierPath, original.url));

      expect(response.status).toBe(200);
      expect(await response.arrayBuffer()).toEqual(
        await first.files.get(earlierModule.path)!.arrayBuffer(),
      );
    } finally {
      await original.close();
    }

    await writeBuild(root, second, { generatedAssets: { baseURL: "/second-assets" } });
    const replacement = await previewProject(root, 0);

    try {
      const response = await fetch(
        new URL("/second-assets" + second.hosting.startupAsset, replacement.url),
      );

      expect(response.status).toBe(200);
      expect(await response.arrayBuffer()).toEqual(
        await second.files.get(second.hosting.startupAsset)!.arrayBuffer(),
      );
      expect(await (await fetch(new URL("/robots.txt", replacement.url))).text()).toBe(
        "replacement public file",
      );
      expect((await fetch(new URL("/first-assets/startup.js", replacement.url))).status).toBe(404);
      expect(
        (await fetch(new URL("/second-assets" + earlierModule.path, replacement.url))).status,
      ).toBe(404);

      const retained = await fetch(new URL(earlierPath, replacement.url));
      const retainedBytes = await retained.arrayBuffer();

      expect(retained.status).toBe(200);
      expect(retained.headers.get("content-type")).toBe(earlierModule.contentType);
      expect(retainedBytes).toEqual(await first.files.get(earlierModule.path)!.arrayBuffer());
    } finally {
      await replacement.close();
    }

    const collidingRoute = join(root, "src/routes", earlierPath.slice(1));

    await mkdir(collidingRoute, { recursive: true });
    await writeFile(
      join(collidingRoute, "+page.tsx"),
      "export default function Page() { return <main>Authored route</main>; }",
    );
    const colliding = await prepareBuild(root);
    const recordPath = join(root, ".hesperia/build/hesperia-build.json");
    const previous = await readFile(recordPath);

    await expect(
      writeBuild(root, colliding, { generatedAssets: { baseURL: "/second-assets" } }),
    ).rejects.toThrow(`Retained generated asset collides with application path: ${earlierPath}`);
    expect(await readFile(recordPath)).toEqual(previous);

    const overlappingPreview = await captureRejection(
      previewProject(root, 0, { mountURL: earlierPath }).then((preview) => preview.close()),
    );

    expect(overlappingPreview).toMatchObject({
      message: `Retained generated asset collides with application path: ${earlierPath}`,
    });

    const retainedPreview = await previewProject(root, 0);

    try {
      const response = await fetch(new URL(earlierPath, retainedPreview.url));

      expect(response.status).toBe(200);
      expect(await response.arrayBuffer()).toEqual(
        await first.files.get(earlierModule.path)!.arrayBuffer(),
      );
    } finally {
      await retainedPreview.close();
    }

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );
    const sameMount = await prepareBuild(root);

    await expect(writeBuild(root, sameMount)).rejects.toThrow(
      "Retained generated asset collides with application path",
    );
    expect(await readFile(recordPath)).toEqual(previous);

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({
        mountURL: "/legacy-next",
        target: { version: 1, runtime: "browser", profile: "static" },
      }),
    );
    const movedMount = await prepareBuild(root);

    await writeBuild(root, movedMount);
    const movedPreview = await previewProject(root, 0);

    try {
      const page = await fetch(new URL("/legacy-next", movedPreview.url), {
        headers: { accept: "text/html" },
      });

      await page.text();
      expect(page.status).toBe(200);
      expect(page.headers.get("content-type")).toContain("text/html");

      const retained = await fetch(new URL(earlierPath, movedPreview.url));

      expect(retained.status).toBe(200);
      expect(await retained.arrayBuffer()).toEqual(
        await first.files.get(earlierModule.path)!.arrayBuffer(),
      );
    } finally {
      await movedPreview.close();
    }

    const overlappingLegacyPreview = await captureRejection(
      previewProject(root, 0, { mountURL: "/" }).then((preview) => preview.close()),
    );

    expect(overlappingLegacyPreview).toMatchObject({
      message: expect.stringContaining("Retained generated asset collides with application path"),
    });
  });

  test("checks imported modules outside src in the same source snapshot", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src/routes"), { recursive: true });

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      'import { api } from "../../api.ts"; export default function Page() { return <main>{api}</main>; }',
    );

    await writeFile(join(root, "api.ts"), 'export { api } from "./backend.ts";');

    await writeFile(join(root, "backend.ts"), "export const api: string = 42;");
    await writeBrowserStaticPolicy(root);

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    const sources = await readProject(root);

    expect(sources.get(join(root, "api.ts"))).toContain('"./backend.ts"');

    expect(sources.get(join(root, "backend.ts"))).toContain("42");

    const diagnostics = await checkSources(sources, root);

    expect(
      diagnostics.some(
        (item) => item.code === "TS2322" && item.filename === join(root, "backend.ts"),
      ),
    ).toBe(true);

    expect(await captureRejection(prepareBuild(root))).toMatchObject({
      message: expect.stringContaining("checking failed"),
    });
  });

  test("browser builds accept generic dynamic execution in an imported JavaScript module", async () => {
    const root = await temporaryProject();
    const helper = join(root, "ordinary.js");
    const helperSource = `const run = eval;
export const value = [
  eval('"d308-eval-value"'),
  Function('return "d308-function-value"')(),
  (0, eval)('"d308-sequence-value"'),
  eval?.('"d308-optional-value"'),
  run('"d308-alias-value"'),
  Function.call(null, 'return "d308-call-value"')(),
  Function.apply(null, ['return "d308-apply-value"'])(),
  Function.bind(null, 'return "d308-bind-value"')()(),
];`;
    const pageSource = `import { value } from "../../ordinary.js";
export default function Page() { return <main>{value.join(",")}</main>; }`;

    await mkdir(join(root, "src/routes"), { recursive: true });
    await writeBrowserStaticPolicy(root);
    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );
    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body></body></html>; }",
    );
    await writeFile(join(root, "src/routes/+page.tsx"), pageSource);
    await writeFile(helper, helperSource);
    await writeFile(join(root, "ordinary.d.ts"), "export declare const value: string[];");

    const built = await prepareBuild(root);
    const scripts = await Promise.all(
      [...built.files.entries()]
        .filter(([filename]) => filename.endsWith(".js"))
        .map(([, file]) => file.text()),
    );
    const emitted = scripts.join("\n");

    expect(emitted).toContain("d308-eval-value");
    expect(emitted).toContain("d308-function-value");
    expect(emitted).toContain("d308-sequence-value");
    expect(emitted).toContain("d308-optional-value");
    expect(emitted).toContain("d308-alias-value");
    expect(emitted).toContain("d308-call-value");
    expect(emitted).toContain("d308-apply-value");
    expect(emitted).toContain("d308-bind-value");
  });

  test("maps transformed diagnostics to the mapped source and its captured text", async () => {
    const root = await temporaryProject();
    const filename = join(root, "author.ts");
    const vendor = join(root, "vendor.ts");
    const authored = "export const authored: string = 1;\nexport const retained = true;";
    const injected = 'export const fromVendor: number = "wrong";';
    const authoredLines = authored.split("\n");
    const plugin: Plugin = {
      name: "mapped-diagnostic-fixture",

      transformSource(input) {
        if (input.filename !== filename) return undefined;

        return {
          code: `${injected}\n${input.current}`,
          map: pluginSourceMap(
            [
              { filename: vendor, content: injected },
              { filename, content: input.current },
            ],
            identityMappings([
              { generatedLine: 0, sourceIndex: 0, originalLine: 0, text: injected },
              ...authoredLines.map((text, originalLine) => ({
                generatedLine: originalLine + 1,
                sourceIndex: 1,
                originalLine,
                text,
              })),
            ]),
          ),
        };
      },
    };

    const diagnostics = await checkSources(new Map([[filename, authored]]), root, {
      allowUnsafeHTML: false,
      channelDefaults: { sendTimeoutMs: 10_000, maxPendingSends: 64 },
      mountURL: "/",
      resolutionOverrides: { browser: {} },
      plugins: [plugin],
    });
    const authorDiagnostics = diagnostics.filter(
      (item) => item.code === "TS2322" && item.filename === filename,
    );
    const vendorDiagnostic = diagnostics.find(
      (item) => item.code === "TS2322" && item.filename === vendor,
    );

    const authoredSpan = {
      start: authored.indexOf("authored"),
      end: authored.indexOf("authored") + "authored".length,
    };

    expect(authorDiagnostics).toHaveLength(1);

    expect(authorDiagnostics.map((item) => item.span)).toStrictEqual([authoredSpan]);

    expect(vendorDiagnostic?.span).toStrictEqual({
      start: injected.indexOf("fromVendor"),
      end: injected.indexOf("fromVendor") + "fromVendor".length,
    });
  });

  test("the emitted init command requires a completed build and invalid commands or ports fail", async () => {
    const root = await temporaryProject();
    const executable = resolve(import.meta.dir, "../../packages/tooling/dist/cli.js");

    const invoke = async (...arguments_: string[]) => {
      const child = Bun.spawn([process.execPath, executable, ...arguments_], {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);

      return { code, stdout, stderr };
    };

    const help = await invoke("--help");

    expect(help.code).toBe(0);

    expect(help.stdout).toContain("hesperia preview");

    const noBuild = await invoke("init");

    expect(noBuild.code).toBe(1);

    expect(noBuild.stderr).toContain("No completed browser build");

    const unknown = await invoke("invented-command");

    expect(unknown.code).toBe(1);

    expect(unknown.stderr).toContain("Unknown Hesperia command");

    for (const [command, port, diagnostic] of [
      ["preview", "65536", "Port must be between 0 and 65535"],
      ["dev", "12abc", "Usage: hesperia dev [--port <number>]"],
    ] as const) {
      const invalid = await invoke(command, "--port", port);

      expect(invalid.code).toBe(1);

      expect(invalid.stderr).toContain(diagnostic);

      expect(invalid.stdout).not.toContain(`Hesperia ${command}:`);
    }
  });

  test("the emitted build command reports retained warnings without running lint", async () => {
    const root = await temporaryProject();
    const image = join(root, "photo.jpg");
    const app = join(root, "app.tsx");

    await mkdir(join(root, "src"), { recursive: true });

    await mkdir(join(root, "src/routes"), { recursive: true });

    await writeBrowserStaticPolicy(root);

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>CLI warning build</main>; }",
    );

    await writeFile(image, new Uint8Array([0, 255, 1, 2]));

    await writeFile(
      app,
      `import photo from "./photo.jpg" with { type: "image/png" };
export default function App() {
  return <html><head></head><body><span>{photo.type}</span></body></html>;
}`,
    );

    const lintSource = join(root, "src", "lint-only.ts");
    const lintConfiguration = join(root, ".oxlintrc.json");

    await writeFile(lintSource, "const lintOnlyBuildProbe = 1;\n");

    await writeFile(
      lintConfiguration,
      JSON.stringify({ plugins: ["typescript"], rules: { "no-unused-vars": "error" } }),
    );

    const run = async (executable: string, arguments_: string[], cwd: string) => {
      const child = Bun.spawn([executable, ...arguments_], {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);

      return { code, stdout, stderr };
    };

    const built = await run(
      process.execPath,
      [resolve(import.meta.dir, "../../packages/tooling/dist/cli.js"), "build"],
      root,
    );

    expect(built.code).toBe(0);

    expect(built.stdout).toContain("Built browser application");

    expect(built.stderr).toContain(
      `${app}: HES-PLUGIN: Declared MIME type image/png differs from image/jpeg for ${image}; bytes are not converted.`,
    );

    expect(built.stderr).not.toContain("lint-only.ts");

    expect(built.stderr).not.toContain("lintOnlyBuildProbe");

    const linted = await run(
      process.execPath,
      ["run", "lint", "--", "--config", lintConfiguration, lintSource],
      resolve(import.meta.dir, "../.."),
    );

    expect(linted.code).toBe(1);

    expect(`${linted.stdout}\n${linted.stderr}`).toContain("lintOnlyBuildProbe");

    expect(`${linted.stdout}\n${linted.stderr}`).toContain("no-unused-vars");
  });

  test("creates the starter and refuses to overwrite a nonempty destination", async () => {
    const root = await temporaryProject(false);

    await initProject(root);

    const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));

    expect(manifest.scripts).toStrictEqual({
      dev: "hesperia dev",
      build: "hesperia build",
      preview: "hesperia preview",
      check: "hesperia check",
    });

    const sources = await readProject(root);

    expect(
      [...sources.keys()].map((path) => path.slice(root.length).replaceAll("\\", "/")),
    ).toStrictEqual(["/app.tsx", "/app.config.ts", "/src/routes/+page.tsx"]);

    await writeFile(join(root, "notes.txt"), "keep me");

    await expect(initProject(root)).rejects.toThrow("empty destination");

    expect(await readFile(join(root, "notes.txt"), "utf8")).toBe("keep me");
  });

  test("type failures prevent publishing any build, including unreachable author modules", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src"));
    await mkdir(join(root, "src/routes"), { recursive: true });

    await writeBrowserStaticPolicy(root);

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Targeted fixture</main>; }",
    );

    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src"] }),
    );

    await writeFile(
      join(root, "app.tsx"),
      'console.log("app"); export default function App() { return <html><head></head><body></body></html>; }',
    );

    await writeFile(join(root, "src/unreachable.ts"), "const value: string = 1;");

    const diagnostics = await checkSources(await readProject(root));

    expect(
      diagnostics.some(
        (item) => item.code === "TS2322" && item.filename.endsWith("unreachable.ts"),
      ),
    ).toBe(true);

    expect(await captureRejection(prepareBuild(root))).toMatchObject({
      message: expect.stringContaining("checking failed"),
    });

    expect(await readdir(root)).not.toContain(".hesperia");
  });

  test("project checking includes the root app shell and restricts document roots to that file", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src"));

    const shell = join(root, "app.tsx");
    const source =
      "export default function App() { return <html><head><title>Hesperia</title></head><body><main>Ready</main></body></html>; }";

    await writeFile(shell, source);

    const snapshot = await readProject(root);

    expect(snapshot.get(shell)).toBe(source);

    expect(await checkSources(snapshot, root)).toEqual([]);

    await writeFile(shell, source.replace("<head><title>Hesperia</title></head>", ""));

    expect(
      (await checkSources(await readProject(root), root)).some(
        (item) => item.filename === shell && item.severity === "error",
      ),
    ).toBe(true);

    expect(await checkSources(snapshot, root)).toEqual([]);

    await writeFile(shell, source);

    await writeFile(join(root, "src/nested.tsx"), source);

    expect(
      (await checkSources(await readProject(root), root)).some(
        (item) => item.filename.endsWith("nested.tsx") && item.severity === "error",
      ),
    ).toBe(true);
  });

  test("the check command rejects compiler-invalid unreachable TSX before a build", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src"));

    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body></body></html>; }",
    );

    await writeFile(
      join(root, "src/unreachable.tsx"),
      "export function Unreachable() { return <table><tr><td>invalid</td></tr></table>; }",
    );

    const child = Bun.spawn(
      [process.execPath, resolve(import.meta.dir, "../../packages/tooling/dist/cli.js"), "check"],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    );
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    expect(code).toBe(1);

    expect(stderr).toContain("unreachable.tsx: HES-HTML-CONTEXT:");

    expect(stdout).not.toContain("Hesperia checking passed");

    expect(await readdir(root)).not.toContain(".hesperia");
  });

  test("a missing root shell reports the required-shell build error", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src", "routes"), { recursive: true });

    await writeFile(
      join(root, "src", "routes", "+page.tsx"),
      "export default function Page() { return <h1>Page</h1>; }",
    );

    await writeBrowserStaticPolicy(root);

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    const error = await captureRejection(prepareBuild(root));

    expect(error).toBeInstanceOf(ProjectError);

    expect(error).toMatchObject({
      message: "The browser application requires a root app.tsx shell",
    });

    const child = Bun.spawn(
      [process.execPath, resolve(import.meta.dir, "../../packages/tooling/dist/cli.js"), "build"],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    );
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    expect(code).toBe(1);

    expect(stdout).not.toContain("Built browser application");

    expect(stderr).toContain("The browser application requires a root app.tsx shell");

    expect(stderr).not.toContain("Missing stylesheet entry");

    expect(existsSync(join(root, ".hesperia", "build"))).toBe(false);
  });

  test("route collisions fail the emitted check command and prevent browser build preparation", async () => {
    const root = await temporaryProject();

    for (const group of ["(first)", "(second)"]) {
      const directory = join(root, "src/routes", group);

      await mkdir(directory, { recursive: true });

      await writeFile(
        join(directory, "+page.tsx"),
        "export default function Page() { return <main>page</main>; }",
      );
    }

    await writeBrowserStaticPolicy(root);

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body></body></html>; }",
    );

    const child = Bun.spawn(
      [process.execPath, resolve(import.meta.dir, "../../packages/tooling/dist/cli.js"), "check"],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    );
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    expect(code).toBe(1);

    expect(stdout).not.toContain("Hesperia checking passed");

    expect(stderr.match(/HES-ROUTE-SCAN:/gu)).toHaveLength(2);

    expect(stderr).toContain("(first)");

    expect(stderr).toContain("(second)");

    expect(await captureRejection(prepareBuild(root))).toMatchObject({
      message: expect.stringContaining("checking failed"),
    });

    expect(await readdir(root)).not.toContain(".hesperia");
  });

  test("preview serves deep links as HTML while missing assets stay missing", async () => {
    const root = await temporaryProject();
    const startup = new Blob(["export async function start() {}"], {
      type: "text/javascript; charset=utf-8",
    });
    const hosting = {
      version: 1 as const,
      mode: "production" as const,
      standaloneMountURL: "/",
      startupAsset: "/assets/team%20docs/caf%C3%A9.js",
      assets: [
        {
          path: "/assets/team%20docs/caf%C3%A9.js",
          sha256: new Bun.CryptoHasher("sha256")
            .update(new Uint8Array(await startup.arrayBuffer()))
            .digest("hex"),
          contentType: startup.type,
        },
      ],
    };

    await writeBuild(root, {
      hosting,
      diagnostics: [],
      sources: [],
      files: new Map([
        ["/assets/team%20docs/caf%C3%A9.js", startup],
        ["/hesperia-build.json", new Blob([JSON.stringify({ hosting })])],
        ["/index.html", new Blob(["<!doctype html><title>Preview</title>"])],
      ]),
    });

    const server = await previewProject(root, 0);

    try {
      const page = await fetch(new URL("/people/42?tab=details", server.url), {
        headers: { accept: "text/html" },
      });

      expect(page.status).toBe(200);

      expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");

      expect(await page.text()).toContain(
        '<script type="module" crossorigin="anonymous" src="/_hesperia/startup.js">',
      );

      const script = await fetch(new URL("/_hesperia/assets/team%20docs/caf%C3%A9.js", server.url));

      expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");

      expect(await script.text()).toContain("function start");

      expect((await fetch(new URL("/_hesperia/assets/missing.js", server.url))).status).toBe(404);

      expect(
        (
          await fetch(new URL("/_hesperia/assets/team%20docs/caf%C3%A9.js", server.url), {
            method: "HEAD",
          })
        ).headers.get("content-type"),
      ).toBe("text/javascript; charset=utf-8");

      expect(
        (
          await fetch(new URL("/_hesperia/assets/team%20docs/caf%C3%A9.js", server.url), {
            method: "POST",
          })
        ).status,
      ).toBe(405);
    } finally {
      await server.close();
    }

    await mkdir(join(root, "src"));

    await mkdir(join(root, "src/routes"), { recursive: true });

    await writeBrowserStaticPolicy(root);

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({
        allowUnsafeHTML: true,
        target: { version: 1, runtime: "browser", profile: "static" },
      }),
    );

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Imported markup assets</main>; }",
    );

    await writeFile(
      join(root, "app.tsx"),
      'import Fragment from "./src/fragment.html" with { type: "html" }; export default function App() { return <html><head></head><body><Fragment /></body></html>; }',
    );

    await writeFile(
      join(root, "src", "fragment.html"),
      '<section><link rel="stylesheet" href="./native.css" referrerpolicy="no-referrer"><p>Native CSS filenames</p></section>',
    );

    await writeFile(
      join(root, "src", "native.css"),
      '.native { background-image: url("./native%20pic%20%23%25.png"); mask-image: url("./image%2520name.png"); }',
    );

    const image = new Uint8Array([1, 2, 3, 4]);

    await writeFile(join(root, "src", "native pic #%.png"), image);

    await writeFile(join(root, "src", "image%20name.png"), image);

    const built = await prepareBuild(root);
    const files = new Map(
      built.hosting.assets.map((asset) => [asset.path, built.files.get(asset.path)!]),
    );
    const captured =
      "publicFiles" in built
        ? { hosting: built.hosting, files, publicFiles: built.publicFiles }
        : { hosting: built.hosting, files };
    const imagePaths = ["native%20pic%20%23%25.png", "image%2520name.png"].map((name) => {
      const path = built.hosting.assets.find((asset) => asset.path.endsWith(`/${name}`))?.path;

      expect(path).toBeDefined();

      return path!;
    });
    const host = await createHost(captured);

    for (const path of imagePaths) {
      const response = host.handle(new Request(`https://fixture.invalid/_hesperia${path}`))!;

      expect(response.status).toBe(200);

      expect(new Uint8Array(await response.arrayBuffer())).toEqual(image);
    }

    await writeBuild(root, built);

    const loaded = await readTargetedBuild(join(root, ".hesperia", "build"));

    for (const path of imagePaths)
      expect(new Uint8Array(await loaded.inventory.files.get(path)!.arrayBuffer())).toEqual(image);

    const nativePreview = await previewProject(root, 0);

    try {
      for (const path of imagePaths) {
        const response = await fetch(new URL(`/_hesperia${path}`, nativePreview.url));

        expect(response.status).toBe(200);

        expect(new Uint8Array(await response.arrayBuffer())).toEqual(image);
      }
    } finally {
      await nativePreview.close();
    }
  });

  test("builds browser assets with maps and publishes the rewritten entry after checking", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src"));

    await mkdir(join(root, "src/routes"), { recursive: true });

    await writeBrowserStaticPolicy(root);

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Asset map application route</main>; }",
    );

    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src"] }),
    );

    await writeFile(
      join(root, "app.tsx"),
      'document.body.setAttribute("data-application", "ready"); export default function App() { return <html><head></head><body></body></html>; }',
    );

    const built = await prepareBuild(root);

    expect(built.diagnostics).toStrictEqual([]);

    const scriptPath = built.hosting.startupAsset;

    expect(scriptPath).toMatch(/^\/assets\/main-.*\.js$/);

    expect([...built.files.keys()].some((path) => path.endsWith(".js.map"))).toBe(true);

    expect(built.files.has("/index.html")).toBe(false);

    const scripts = await Promise.all(
      [...built.files].filter(([path]) => path.endsWith(".js")).map(([, file]) => file.text()),
    );

    expect(
      scripts.some((script) => script.includes('setAttribute("data-application", "ready")')),
    ).toBe(true);

    expect(scripts.some((script) => script.includes("oxc-parser"))).toBe(false);

    const record = JSON.parse(await built.files.get("/hesperia-build.json")!.text());

    expect(record.hosting).toStrictEqual(built.hosting);

    expect(built.hosting.assets.map((asset) => asset.path)).toStrictEqual(
      [...built.files.keys()].filter((path) => path.startsWith("/assets/")).sort(),
    );

    expect(record.routeTable).toMatch(/^\/assets\/route-table-.*\.js$/u);

    expect(await built.files.get(record.routeTable)!.text()).toContain("routeTable");

    await writeBuild(root, built);

    expect(existsSync(join(root, ".hesperia/build/index.html"))).toBe(false);
  });

  test("keeps the previous record-listed asset capture valid when later publication fails", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src"));

    await mkdir(join(root, "src/routes"), { recursive: true });

    await writeBrowserStaticPolicy(root);

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Record-listed capture</main>; }",
    );

    const source =
      "export default function App() { return <html><head></head><body>Hello</body></html>; }";

    await writeFile(join(root, "app.tsx"), source);

    const first = await prepareBuild(root);

    await writeBuild(root, first);

    const recordPath = join(root, ".hesperia/build/hesperia-build.json");
    const previousRecord = await readFile(recordPath);

    await writeFile(join(root, "app.tsx"), `${source}\n// only source-map metadata changes`);

    const second = await prepareBuild(root);
    const firstDigests = new Map(first.hosting.assets.map((asset) => [asset.path, asset.sha256]));
    const changedSharedMaps = second.hosting.assets.filter(
      (asset) => asset.path.endsWith(".map") && firstDigests.get(asset.path) !== asset.sha256,
    );

    expect(changedSharedMaps.length).toBeGreaterThan(0);

    class UnreadableBlob extends Blob {
      override async arrayBuffer(): Promise<ArrayBuffer> {
        throw new Error("fixture artifact unavailable");
      }
    }

    const failed = { ...second, files: new Map(second.files) };

    failed.files.set(second.hosting.startupAsset, new UnreadableBlob());

    await expect(writeBuild(root, failed)).rejects.toThrow("fixture artifact unavailable");

    expect(await readFile(recordPath)).toEqual(previousRecord);

    const previousCapture = await readTargetedBuild(join(root, ".hesperia/build"));

    expect(previousCapture.inventory.hosting).toStrictEqual(first.hosting);

    for (const asset of previousCapture.inventory.hosting.assets) {
      const file = previousCapture.inventory.files.get(asset.path)!;
      const digest = new Bun.CryptoHasher("sha256")
        .update(new Uint8Array(await file.arrayBuffer()))
        .digest("hex");

      expect(digest).toBe(asset.sha256);
    }
  });

  test("targeted production retains earlier and unknown captures without a retirement policy", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src/routes"), { recursive: true });
    await writeBrowserStaticPolicy(root);
    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );
    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Retained route</main>; }",
    );

    const app = join(root, "app.tsx");

    await writeFile(
      app,
      "export default function App() { return <html><head></head><body>Old</body></html>; }",
    );

    const first = await prepareBuild(root);
    const output = await writeBuild(root, first);
    const recordPath = join(output, "hesperia-build.json");
    const oldRecord = await readFile(recordPath, "utf8");
    const old = JSON.parse(oldRecord) as { assetDirectory: string };
    const oldCaptureId = old.assetDirectory.split("/")[1]!;
    const unknown = join(output, ".captures", "33333333-3333-3333-3333-333333333333");
    const unknownBytes = new Uint8Array([0, 255, 13, 10, 42]);

    await mkdir(join(unknown, "assets"), { recursive: true });
    await writeFile(join(unknown, "assets", "retained.bin"), unknownBytes);
    await writeFile(
      app,
      "export default function App() { const broken: string = 42; return <html><head></head><body>{broken}</body></html>; }",
    );

    expect(await captureRejection(prepareBuild(root))).toMatchObject({
      message: expect.stringContaining("checking failed"),
    });
    expect(await readFile(recordPath, "utf8")).toBe(oldRecord);
    expect(new Uint8Array(await readFile(join(unknown, "assets", "retained.bin")))).toStrictEqual(
      unknownBytes,
    );
    expect((await readTargetedBuild(output)).inventory.hosting).toStrictEqual(first.hosting);

    await writeFile(
      app,
      "export default function App() { return <html><head></head><body>New</body></html>; }",
    );

    const second = await prepareBuild(root);

    await writeBuild(root, second);

    const current = await readTargetedBuild(output);
    const retained = await readRetainedManagedBuild(output, oldCaptureId);

    expect(await readFile(recordPath, "utf8")).not.toBe(oldRecord);
    expect(current.inventory.hosting).toStrictEqual(second.hosting);
    expect(new Uint8Array(await readFile(join(unknown, "assets", "retained.bin")))).toStrictEqual(
      unknownBytes,
    );
    expect(
      await readFile(join(output, ".captures", oldCaptureId, "hesperia-build.json"), "utf8"),
    ).toBe(oldRecord);
    expect(await retained.files.get(first.hosting.startupAsset)?.arrayBuffer()).toEqual(
      await first.files.get(first.hosting.startupAsset)!.arrayBuffer(),
    );
  });

  test("disk hosting rejects a missing captured asset and preview rejects development builds", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src"));

    await mkdir(join(root, "src/routes"), { recursive: true });

    await writeBrowserStaticPolicy(root);

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );

    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Hosted asset integrity</main>; }",
    );

    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body>Hosted</body></html>; }",
    );

    const production = await prepareBuild(root);

    await writeBuild(root, production);

    const asset = production.hosting.assets[0]!;
    const record = JSON.parse(
      await readFile(join(root, ".hesperia", "build", "hesperia-build.json"), "utf8"),
    ) as { assetDirectory: string };
    const assetPath = join(
      root,
      ".hesperia",
      "build",
      ...record.assetDirectory.split("/"),
      asset.path.slice("/assets/".length),
    );
    const original = production.files.get(asset.path)!;

    await writeFile(
      assetPath,
      new Uint8Array(await original.arrayBuffer()).map((byte) => byte ^ 0xff),
    );

    expect(await captureRejection(previewProject(root, 0))).toMatchObject({
      message: expect.stringContaining("digest"),
    });

    await rm(assetPath);

    expect(await captureRejection(readTargetedBuild(join(root, ".hesperia/build")))).toMatchObject({
      message: expect.stringContaining("asset is missing"),
    });

    const developmentRoot = await temporaryProject();

    await mkdir(join(developmentRoot, "src"));

    await writeFile(
      join(developmentRoot, "app.tsx"),
      "export default function App() { return <html><head></head><body>Hosted</body></html>; }",
    );

    const development = await prepareBuild(developmentRoot, true);

    await writeBuild(developmentRoot, development);

    expect(await captureRejection(previewProject(developmentRoot, 0))).toMatchObject({
      message: expect.stringContaining("Cannot serve a development build as production"),
    });
  });

  test("development reload follows a successful rebuild and warnings reach its console", async () => {
    const tryDiagnostics = <T>(run: () => T): T | undefined => {
      try {
        return run();
      } catch {
        return undefined;
      }
    };
    const diagnostics = tryDiagnostics(() =>
      startProcessDiagnostics({
        directory: resolve(
          import.meta.dir,
          "../../.hesperia/browser-diagnostics",
          `project-development-reload-${randomUUID()}`,
        ),
        label: "bun-parent",
      }),
    );

    const mark = (phase: string, detail?: unknown): void => {
      tryDiagnostics(() => diagnostics?.mark(phase, detail));
    };

    mark("case-start");

    try {
      mark("fixture-start");

      const root = await temporaryProject();

      await mkdir(join(root, "src"));

      await writeFile(
        join(root, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, include: ["src"] }),
      );

      await writeFile(
        join(root, "app.tsx"),
        'document.body.setAttribute("data-version", "first"); export default function App() { return <html><head></head><body></body></html>; }',
      );

      mark("fixture-complete");

      const reports: string[] = [];

      mark("initial-build-start");

      const server = await devProject(root, {
        port: 0,
        report: (message) => reports.push(message),
      });

      mark("initial-build-complete");

      const abort = new AbortController();
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      const failures: unknown[] = [];

      try {
        mark("events-connect-start");

        const events = await fetch(new URL("/_hesperia/events", server.url), {
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]),
        });

        mark("events-connect-complete");

        reader = events.body!.getReader();

        mark("connected-read-start");

        expect(new TextDecoder().decode((await reader.read()).value)).toContain(": connected");

        mark("connected-read-complete");

        const waitForEvent = async (message: string) => {
          mark("event-wait-start", { message });

          let received = "";

          while (!received.includes(message)) {
            mark("event-read-start", { message });

            const next = await reader!.read();

            mark("event-read-complete", { message, done: next.done, bytes: next.value?.length });

            if (next.done) throw new Error("Reload stream ended before rebuild");

            received += new TextDecoder().decode(next.value);
          }

          mark("event-wait-complete", { message });
        };

        mark("edit-second-start");

        await writeFile(
          join(root, "app.tsx"),
          'document.body.setAttribute("data-version", "second"); export default function App() { return <html><head></head><body></body></html>; }',
        );

        mark("edit-second-complete");

        await waitForEvent('data: "reload"');

        mark("html-fetch-start");

        const html = await (await fetch(server.url, { headers: { accept: "text/html" } })).text();

        mark("html-fetch-complete");

        expect(html.indexOf("/_hesperia/client.js")).toBeLessThan(
          html.indexOf("/_hesperia/startup.js"),
        );

        const path = html.match(/src="(\/_hesperia\/startup\.js)"/)![1]!;
        const urls = new Set([new URL(path, server.url).href]);
        const scripts = new Map<string, string>();
        const scanner = new Bun.Transpiler({ loader: "js" });

        for (const url of urls) {
          mark("module-fetch-start", { url });

          const response = await fetch(url);

          expect(response.status).toBe(200);

          const source = await response.text();

          mark("module-fetch-complete", { url });

          scripts.set(url, source);

          for (const dependency of scanner.scanImports(source)) {
            const target = new URL(dependency.path, url);

            expect(target.origin).toBe(server.url.origin);

            urls.add(target.href);
          }
        }

        const shell = [...scripts].find(([, source]) =>
          source.includes('setAttribute("data-version", "second")'),
        );

        expect(shell).toBeDefined();

        if (!shell) throw new Error("The rebuilt shell was absent from the served module graph");

        mark("warnings-post-start");

        expect(
          (
            await fetch(new URL("/_hesperia/warnings", server.url), {
              method: "POST",
              headers: { origin: server.url.origin },
              body: "unsafeBind was used",
            })
          ).status,
        ).toBe(204);

        mark("warnings-post-complete");

        expect(reports).toStrictEqual(["unsafeBind was used"]);

        mark("edit-invalid-start");

        await writeFile(
          join(root, "app.tsx"),
          "export default function App() { return <html><body>missing head</body></html>; }",
        );

        mark("edit-invalid-complete");

        await waitForEvent("Hesperia checking failed");

        mark("retained-module-fetch-start");

        expect(await (await fetch(shell[0])).text()).toBe(shell[1]);

        mark("retained-module-fetch-complete");

        mark("edit-ready-start");

        await writeFile(
          join(root, "app.tsx"),
          "export default function App() { return <html><head><title>App</title></head><body>ready</body></html>; }",
        );

        mark("edit-ready-complete");

        await waitForEvent('data: "reload"');

        for (const path of ["/hesperia-build.json", "/src/app.tsx", "/package.json"]) {
          mark("private-path-fetch-start", { path });

          const response = await fetch(new URL(path, server.url), {
            headers: { accept: "application/json" },
          });

          expect(response.status).toBe(404);

          mark("private-path-fetch-complete", { path });
        }
      } catch (error) {
        failures.push(error);
      } finally {
        try {
          mark("abort-start");

          abort.abort();

          mark("abort-complete");
        } catch (error) {
          failures.push(error);
        }

        try {
          mark("reader-cancel-start");

          await reader?.cancel();

          mark("reader-cancel-complete");
        } catch (error) {
          mark("reader-cancel-rejected", { error });

          if (error !== abort.signal.reason && !failures.includes(error)) failures.push(error);
        } finally {
          try {
            mark("server-close-start");

            await server.close();

            mark("server-close-complete");
          } catch (error) {
            failures.push(error);
          }
        }
      }

      if (failures.length === 1) throw failures[0];

      if (failures.length > 1)
        throw new AggregateError(failures, "Development reload case and cleanup failed", {
          cause: failures[0],
        });

      mark("case-complete");
    } catch (error) {
      mark("case-failed", { error });

      throw error;
    } finally {
      tryDiagnostics(() => diagnostics?.dispose());
    }
  }, 20_000);

  test("development checks changes in imported backend modules outside src", async () => {
    const root = await temporaryProject();

    await mkdir(join(root, "src"));

    await mkdir(join(root, "backend"));

    await writeFile(
      join(root, "app.tsx"),
      'import { label } from "./api.ts"; export default function App() { return <html><head><title>{label}</title></head><body></body></html>; }',
    );

    await writeFile(join(root, "api.ts"), 'export { label } from "./backend/operation.ts";');

    const operation = join(root, "backend/operation.ts");

    await writeFile(operation, 'export const label: string = "Backend";');

    const server = await devProject(root, { port: 0, report: () => undefined });
    const abort = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const failures: unknown[] = [];

    try {
      const events = await fetch(new URL("/_hesperia/events", server.url), {
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
      });

      reader = events.body!.getReader();

      await reader.read();

      await writeFile(operation, "export const label: string = 42;");

      let received = "";

      while (!received.includes("Hesperia checking failed")) {
        const chunk = await reader.read();

        if (chunk.done)
          throw new Error("Development events ended before the dependency diagnostic");

        received += new TextDecoder().decode(chunk.value);
      }

      expect(received).toContain("Hesperia checking failed");
    } catch (error) {
      failures.push(error);
    } finally {
      try {
        abort.abort();
      } catch (error) {
        failures.push(error);
      }

      try {
        await reader?.cancel();
      } catch (error) {
        if (error !== abort.signal.reason && !failures.includes(error)) failures.push(error);
      } finally {
        try {
          await server.close();
        } catch (error) {
          failures.push(error);
        }
      }
    }

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Backend watch case and cleanup failed", {
        cause: failures[0],
      });
  }, 15000);
});
