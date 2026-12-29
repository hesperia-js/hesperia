import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import {
  createGeneratedAssetHost,
  createHost,
  type CapturedBrowserBuild,
  type CapturedPublicBuild,
  type HostingAssetRecord,
  type HostingRecordV2,
  type HostingRecordV1,
  type HostSelection,
} from "../../packages/hosting/src/index.ts";
import {
  classifyBrowserStaticPath,
  snapshotBrowserStaticRouting,
} from "../../packages/hosting/src/internal/index.ts";

interface Fixture {
  readonly build: CapturedBrowserBuild;
  readonly sources: ReadonlyMap<string, string>;
}

const sources = new Map([
  [
    "/assets/nested/start.js",
    "export async function start(mount) { document.documentElement.dataset.mount = mount; }",
  ],
  ["/assets/runtime/chunk.js", "export const answer = 42;"],
  ["/assets/styles/app.css", "body { color: rebeccapurple; }"],
]);

async function sha256Hex(value: string): Promise<string> {
  const bytes = await new Blob([value]).arrayBuffer();
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fixture(mount = "/source"): Promise<Fixture> {
  const assets: HostingAssetRecord[] = [];
  const files = new Map<string, Blob>();

  for (const [path, source] of sources) {
    const contentType = path.endsWith(".css")
      ? "text/css; charset=utf-8"
      : "text/javascript; charset=utf-8";

    assets.push({ path, sha256: await sha256Hex(source), contentType });

    files.set(path, new Blob([source], { type: contentType }));
  }

  const hosting: HostingRecordV1 = {
    version: 1,
    mode: "production",
    standaloneMountURL: mount,
    startupAsset: "/assets/nested/start.js",
    assets,
  };

  return { build: { hosting, files }, sources };
}

async function publicFixture(
  mount = "/source",
  relativePath = "assets/published.txt",
): Promise<{
  readonly build: CapturedPublicBuild;
  readonly content: string;
}> {
  const { build } = await fixture(mount);
  const urlPath = `/${relativePath}`;
  const content = "captured public bytes";
  const contentType = "text/plain; charset=utf-8";
  const hosting: HostingRecordV2 = {
    version: 2,
    mode: build.hosting.mode,
    standaloneMountURL: build.hosting.standaloneMountURL,
    startupAsset: build.hosting.startupAsset,
    assets: build.hosting.assets,
    publicFiles: [
      {
        relativePath,
        urlPath,
        sha256: await sha256Hex(content),
        contentType,
      },
    ],
  };

  return {
    build: {
      hosting,
      files: build.files,
      publicFiles: new Map([[urlPath, new Blob([content], { type: contentType })]]),
    },
    content,
  };
}

function request(path: string, init?: RequestInit): Request {
  return new Request(`https://example.test${path}`, init);
}

test("static routing gives exact public paths priority on each captured inventory", () => {
  const publicFiles = ["/z.txt", "/file%20one", "/A.txt", "/file"];
  const policy = {
    version: 1,
    kind: "browser-static-routing",
    mountURL: "/app",
    pages: [{ id: "item", pattern: "/:id", segments: [{ kind: "param", value: "id" }] }],
    publicFiles,
    outcomes: { page: 200, missingPage: 404, missingManaged: 404 },
  } as const;
  const saved = snapshotBrowserStaticRouting(policy);

  expect(saved.publicFiles).toStrictEqual(["/A.txt", "/file", "/file%20one", "/z.txt"]);

  for (const urlPath of publicFiles) {
    const url = new URL(`https://example.test/app${urlPath}?v=2`);

    expect(classifyBrowserStaticPath(saved, url)).toStrictEqual({ kind: "public", urlPath });
  }

  const url = new URL("https://example.test/app/file2");

  expect(classifyBrowserStaticPath(policy, url)).toStrictEqual({
    kind: "page",
    routeId: "item",
    status: 200,
  });

  publicFiles.push("/file2");

  expect(classifyBrowserStaticPath(policy, url)).toStrictEqual({
    kind: "public",
    urlPath: "/file2",
  });
  expect(classifyBrowserStaticPath(saved, url).kind).toBe("page");
});

describe("createHost", () => {
  test("serves a legacy static-routing asset as captured bytes", async () => {
    const { build } = await publicFixture();
    const path = "/assets/static-routing.json";
    const content = '{"label":"ordinary asset"}';
    const contentType = "application/json";
    const legacy: CapturedPublicBuild = {
      ...build,
      hosting: {
        ...build.hosting,
        assets: [...build.hosting.assets, { path, sha256: await sha256Hex(content), contentType }],
      },
      files: new Map([...build.files, [path, new Blob([content], { type: contentType })]]),
    };

    for (const create of [createHost, createGeneratedAssetHost]) {
      const host = await create(legacy);
      const response = host.handle(request(`/source/_hesperia${path}`));

      expect(response?.status).toBe(200);
      expect(await response?.text()).toBe(content);
    }
  });

  test("rejects unknown fields in a direct version 2 public-file record", async () => {
    const { build } = await publicFixture();
    const record = build.hosting.publicFiles[0]! as unknown as { debug?: boolean };

    record.debug = true;

    await expect(createHost(build)).rejects.toThrow("unexpected fields");
  });

  test("rejects unsafe direct public-file inputs before hosting them", async () => {
    const cases: readonly {
      readonly message: string;
      readonly mutate: (build: CapturedPublicBuild) => void;
    }[] = [
      {
        message: "public file URL path does not match its storage path",
        mutate(build) {
          (build.hosting.publicFiles[0] as { relativePath: string }).relativePath =
            "assets/other.txt";
        },
      },
      {
        message: "public file urlPath is reserved by /_hesperia",
        mutate(build) {
          const record = build.hosting.publicFiles[0] as {
            relativePath: string;
            urlPath: string;
          };
          const blob = build.publicFiles.get(record.urlPath)!;

          record.relativePath = "_hesperia/private.txt";
          record.urlPath = "/_hesperia/private.txt";
          (build.publicFiles as Map<string, Blob>).delete("/assets/published.txt");
          (build.publicFiles as Map<string, Blob>).set(record.urlPath, blob);
        },
      },
      {
        message: "public file inventory and file map do not match",
        mutate(build) {
          (build.publicFiles as Map<string, Blob>).delete("/assets/published.txt");
        },
      },
      {
        message: "public file digest mismatch: /assets/published.txt",
        mutate(build) {
          (build.hosting.publicFiles[0] as { sha256: string }).sha256 = "0".repeat(64);
        },
      },
    ];

    for (const scenario of cases) {
      const { build } = await publicFixture();

      scenario.mutate(build);

      await expect(createHost(build)).rejects.toThrow(scenario.message);
    }
  });

  test("accepts an explicit empty version 2 public inventory", async () => {
    const { build, sources } = await fixture();
    const publicBuild: CapturedPublicBuild = {
      hosting: { ...build.hosting, version: 2, publicFiles: [] },
      files: build.files,
      publicFiles: new Map(),
    };
    const host = await createHost(publicBuild);
    const managed = host.handle(request("/source/_hesperia/assets/nested/start.js"));

    expect(managed?.status).toBe(200);
    expect(await managed?.text()).toBe(sources.get("/assets/nested/start.js"));
  });

  test("captures public records and bytes before its first asynchronous digest", async () => {
    const { build, content } = await publicFixture();
    const mutableHosting = build.hosting as unknown as {
      publicFiles: {
        relativePath: string;
        urlPath: string;
        sha256: string;
        contentType: string;
      }[];
    };
    const mutableFiles = build.publicFiles as Map<string, Blob>;
    const pending = createHost(build, { mountURL: "/dashboard" });

    mutableHosting.publicFiles[0] = {
      relativePath: "elsewhere/changed.txt",
      urlPath: "/changed.txt",
      sha256: "0".repeat(64),
      contentType: "text/plain",
    };
    mutableFiles.set("/assets/published.txt", new Blob(["replacement bytes"]));
    mutableFiles.set("/changed.txt", new Blob(["changed path"]));

    const host = await pending;
    const response = host.handle(
      request("/dashboard/assets/published.txt", {
        headers: { accept: "application/octet-stream" },
      }),
    );

    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await response?.text()).toBe(content);
    expect(
      host.handle(
        request("/dashboard/changed.txt", { headers: { accept: "application/octet-stream" } }),
      ),
    ).toBeUndefined();
  });

  test("preserves ampersands when a browser parses the transport document", async () => {
    const { build } = await fixture("/&copy;");
    const host = await createHost(build);
    const response = host.handle(request("/&copy;/page", { headers: { accept: "text/html" } }));
    const window = new Window({ url: "https://example.test/&copy;/page" });

    try {
      window.document.write(await response!.text());

      expect(window.document.querySelector("script")?.getAttribute("src")).toBe(
        "/&copy;/_hesperia/startup.js",
      );
    } finally {
      await window.happyDOM.close();
    }
  });

  test("serves browser path punctuation in mounts and captured asset keys", async () => {
    const { build } = await fixture("/@team/:scope+a");
    const path = "/assets/@team/start+a.js";
    const source = "export async function start() {}";
    const captured: CapturedBrowserBuild = {
      hosting: {
        ...build.hosting,
        startupAsset: path,
        assets: [{ path, sha256: await sha256Hex(source), contentType: "text/javascript" }],
      },
      files: new Map([[path, new Blob([source])]]),
    };
    const host = await createHost(captured);
    const document = host.handle(
      request("/@team/:scope+a/page", { headers: { accept: "text/html" } }),
    );

    expect(document?.status).toBe(200);

    expect(await document?.text()).toContain('src="/@team/:scope+a/_hesperia/startup.js"');

    expect(
      await host.handle(request("/@team/:scope+a/_hesperia/assets/@team/start+a.js"))?.text(),
    ).toBe(source);
  });

  test("serves the same captured nested assets below root and a selected mount", async () => {
    const { build, content } = await publicFixture("/");
    const host = await createHost(build, {
      mountURL: "/dashboard/",
      generatedAssets: {
        baseURL: "/generated/startup/",
        moduleCredentials: "use-credentials",
      },
    });

    expect(host.mount).toEqual({ pathname: "/dashboard", assetPath: "/dashboard/_hesperia" });
    expect(host.generatedAssets).toEqual({
      root: { kind: "path", pathname: "/generated/startup/" },
      moduleCredentials: "use-credentials",
      credentials: "include",
    });

    const shell = host.handle(
      request("/dashboard/projects/42", { headers: { accept: "text/html" } }),
    );

    expect(shell).toBeInstanceOf(Response);
    expect(shell?.headers.get("content-type")).toBe("text/html; charset=utf-8");

    const window = new Window({ url: "https://example.test/dashboard/projects/42" });

    try {
      window.document.write(await shell!.text());

      const startup = window.document.querySelector('script[type="module"]');

      expect(startup?.getAttribute("src")).toBe("/generated/startup/startup.js");
      expect(startup?.getAttribute("crossorigin")).toBe("use-credentials");
    } finally {
      await window.happyDOM.close();
    }

    expect(host.handle(request("/dashboard/_hesperia/startup.js"))?.status).toBe(404);
    expect(host.handle(request("/dashboard/_hesperia/assets/nested/start.js"))?.status).toBe(404);
    const wrapper = host.handle(request("/generated/startup/startup.js"));

    expect(wrapper?.headers.get("content-type")).toBe("text/javascript; charset=utf-8");

    const wrapperSource = await wrapper?.text();

    expect(wrapperSource).toContain('import { start } from "./assets/nested/start.js";');

    expect(wrapperSource).toContain(
      `await start("/dashboard", ${JSON.stringify(host.generatedAssets)});`,
    );

    for (const [path, source] of sources) {
      const relative = path.slice("/assets/".length);
      const response = host.handle(request(`/generated/startup/assets/${relative}`));

      expect(response?.status).toBe(200);

      expect(await response?.text()).toBe(source);
    }

    const publicFile = host.handle(request("/dashboard/assets/published.txt"));

    expect(publicFile?.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await publicFile?.text()).toBe(content);

    const rootHost = await createHost(build);
    const rootAsset = rootHost.handle(request("/_hesperia/assets/nested/start.js"));

    expect(rootHost.mount).toEqual({ pathname: "/", assetPath: "/_hesperia" });

    expect(await rootAsset?.text()).toBe(sources.get("/assets/nested/start.js"));
  });

  test.each(["startup.js", "assets/nested/start.js"])(
    "rejects the generated resource collision with retained public %s",
    async (relativePath) => {
      const { build } = await publicFixture("/dashboard", relativePath);

      await expect(
        createHost(build, { generatedAssets: { baseURL: "/dashboard/" } }),
      ).rejects.toThrow(
        `Generated resource collides with captured public file: /dashboard/${relativePath}`,
      );
    },
  );

  test("selects a separate origin for captured generated resources and leaves the app mount intact", async () => {
    const { build } = await fixture("/");
    const selection = {
      baseURL: "https://static.example.test/deploy",
      moduleCredentials: "use-credentials",
    } as const;
    const host = await createHost(build, { mountURL: "/app", generatedAssets: selection });
    const document = host.handle(
      new Request("https://app.example.test/app/page", {
        headers: { accept: "text/html" },
      }),
    );

    expect(await document?.text()).toContain(
      '<script type="module" crossorigin="use-credentials" src="https://static.example.test/deploy/startup.js">',
    );

    const wrapper = host.handle(new Request("https://static.example.test/deploy/startup.js"));

    expect(await wrapper?.text()).toContain(
      'await start("/app", {"root":{"kind":"url","href":"https://static.example.test/deploy/"},"moduleCredentials":"use-credentials","credentials":"include"});',
    );

    const asset = host.handle(
      new Request("https://static.example.test/deploy/assets/runtime/chunk.js"),
    );

    expect(await asset?.text()).toBe(sources.get("/assets/runtime/chunk.js"));

    expect(
      host.handle(new Request("https://app.example.test/deploy/assets/runtime/chunk.js")),
    ).toBeUndefined();
    expect(
      host.handle(new Request("https://app.example.test/app/_hesperia/assets/runtime/chunk.js"))
        ?.status,
    ).toBe(404);
  });

  test("captures record, map and selection before its first asynchronous digest", async () => {
    const { build } = await fixture("/caf%C3%A9");
    const originalHosting = build.hosting;
    const mutableHosting = build.hosting as unknown as {
      standaloneMountURL: string;
      startupAsset: string;
      assets: { path: string; sha256: string; contentType: string }[];
    };
    const mutableFiles = build.files as Map<string, Blob>;
    const generatedSelection: {
      baseURL: string;
      moduleCredentials: "anonymous" | "use-credentials";
    } = {
      baseURL: "/generated/selected/",
      moduleCredentials: "use-credentials",
    };
    const selection = { mountURL: "/café/", generatedAssets: generatedSelection };
    const originalSource = sources.get("/assets/nested/start.js")!;
    const startupBlob = mutableFiles.get("/assets/nested/start.js")!;
    const readStartupBytes = startupBlob.arrayBuffer.bind(startupBlob);
    let hostingReads = 0;
    let startupByteReads = 0;

    Object.defineProperty(build, "hosting", {
      configurable: true,
      get() {
        hostingReads += 1;
        generatedSelection.baseURL = "/generated/changed-by-build-getter/";
        generatedSelection.moduleCredentials = "anonymous";

        return originalHosting;
      },
    });
    Object.defineProperty(startupBlob, "arrayBuffer", {
      configurable: true,
      value: async () => {
        startupByteReads += 1;
        generatedSelection.baseURL = "/generated/changed-during-byte-read/";

        return readStartupBytes();
      },
    });

    const pending = createHost(build, selection);

    mutableHosting.standaloneMountURL = "/mutated";
    mutableHosting.startupAsset = "/assets/runtime/chunk.js";
    mutableHosting.assets[0] = {
      path: "/assets/nested/start.js",
      sha256: "0".repeat(64),
      contentType: "text/plain",
    };

    mutableFiles.set("/assets/nested/start.js", new Blob(["replaced"]));

    selection.mountURL = "/mutated-selection";
    generatedSelection.baseURL = "/generated/changed-after-call/";

    const host = await pending;

    expect(host.mount.pathname).toBe("/caf%C3%A9");
    expect(hostingReads).toBeGreaterThan(0);
    expect(startupByteReads).toBeGreaterThan(0);
    expect(host.generatedAssets).toEqual({
      root: { kind: "path", pathname: "/generated/selected/" },
      moduleCredentials: "use-credentials",
      credentials: "include",
    });

    const response = host.handle(request("/generated/selected/assets/nested/start.js"));

    expect(response?.status).toBe(200);
    expect(await response?.text()).toBe(originalSource);
    expect(host.handle(request("/caf%C3%A9/_hesperia/assets/nested/start.js"))?.status).toBe(404);
  });

  test("canonicalizes a raw Unicode override before saving it on the host", async () => {
    const { build } = await fixture("/saved");
    const host = await createHost(build, { mountURL: "/東京/café/" });

    expect(host.mount.pathname).toBe("/%E6%9D%B1%E4%BA%AC/caf%C3%A9");

    expect(host.mount.assetPath).toBe("/%E6%9D%B1%E4%BA%AC/caf%C3%A9/_hesperia");
  });

  test("treats omitted optional selection, empty selection and undefined mount as equivalent", async () => {
    const { build } = await fixture("/saved");
    const [omitted, empty, undefinedMount] = await Promise.all([
      createHost(build),
      createHost(build, {}),
      createHost(build, { mountURL: undefined }),
    ]);

    expect(empty.mount).toEqual(omitted.mount);

    expect(undefinedMount.mount).toEqual(omitted.mount);

    const unknownField = { mountURL: undefined, other: true } as unknown as { mountURL?: string };

    await expect(createHost(build, unknownField)).rejects.toThrow("unexpected fields");
  });

  test("rejects nested generated asset accessors and unknown fields before build reads", async () => {
    const { build } = await fixture();
    const hosting = build.hosting;
    let hostingReads = 0;
    let assetByteReads = 0;
    let baseURLReads = 0;

    Object.defineProperty(build, "hosting", {
      configurable: true,
      get() {
        hostingReads += 1;

        return hosting;
      },
    });

    for (const blob of build.files.values()) {
      const readBytes = blob.arrayBuffer.bind(blob);

      Object.defineProperty(blob, "arrayBuffer", {
        configurable: true,
        value: async () => {
          assetByteReads += 1;

          return readBytes();
        },
      });
    }

    const accessorSettings = Object.defineProperty({}, "baseURL", {
      get() {
        baseURLReads += 1;

        return "/generated/accessor/";
      },
    });
    const accessorSelection = { generatedAssets: accessorSettings } as unknown as HostSelection;

    await expect(createHost(build, accessorSelection)).rejects.toThrow("own data fields");

    const unknownSelection = {
      generatedAssets: { baseURL: "/generated/unknown/", unsupported: true },
    } as unknown as HostSelection;

    await expect(createHost(build, unknownSelection)).rejects.toThrow("unexpected fields");

    expect(baseURLReads).toBe(0);
    expect(hostingReads).toBe(0);
    expect(assetByteReads).toBe(0);
  });

  test("uses GET and HEAD document classification and preserves backend fallthrough", async () => {
    const { build } = await fixture("/dashboard");
    const host = await createHost(build);

    const head = host.handle(
      request("/dashboard/settings", { method: "HEAD", headers: { accept: "text/html" } }),
    );

    expect(head?.status).toBe(200);

    expect(head?.headers.get("content-type")).toBe("text/html; charset=utf-8");

    expect(head?.body).toBeNull();

    expect(
      host.handle(request("/dashboard/settings", { headers: { accept: "text/html;q=0" } })),
    ).toBeUndefined();

    expect(
      host.handle(
        request("/dashboard/api/data", { method: "POST", headers: { accept: "text/html" } }),
      ),
    ).toBeUndefined();

    expect(
      host.handle(request("/dashboard/api/data", { headers: { accept: "application/json" } })),
    ).toBeUndefined();

    expect(
      host.handle(request("/dashboardish/page", { headers: { accept: "text/html" } })),
    ).toBeUndefined();

    expect(
      host.handle(request("/outside/page", { headers: { accept: "text/html" } })),
    ).toBeUndefined();
  });

  test("requires an application origin for an ambiguous absolute public destination", async () => {
    const { build, content } = await publicFixture("/source", "deploy/startup.js");
    const sameOrigin = { baseURL: "https://example.test/source/deploy/" };

    await expect(createHost(build, { generatedAssets: sameOrigin })).rejects.toThrow(
      "applicationOrigin",
    );
    await expect(
      createHost(build, {
        generatedAssets: sameOrigin,
        applicationOrigin: "https://example.test",
      }),
    ).rejects.toThrow("collides");

    const host = await createHost(build, {
      generatedAssets: { baseURL: "https://static.example.test/source/deploy/" },
      applicationOrigin: "https://example.test",
    });
    const publicFile = host.handle(request("/source/deploy/startup.js"));
    const startup = host.handle(
      new Request("https://static.example.test/source/deploy/startup.js"),
    );

    expect(publicFile?.status).toBe(200);
    expect(await publicFile?.text()).toBe(content);
    expect(startup?.status).toBe(200);
    expect(await startup?.text()).toContain("start(");
    const head = host.handle(request("/source/deploy/startup.js", { method: "HEAD" }));

    expect(head?.status).toBe(200);
    expect(head?.body).toBeNull();
    expect(
      host.handle(new Request("https://wrong.example.test/source/deploy/startup.js")),
    ).toBeUndefined();
    expect(
      host.handle(new Request("https://static.example.test/source/deploy/assets/missing.js"))
        ?.status,
    ).toBe(404);
    expect(host.handle(request("/source/deploy/startup.js", { method: "POST" }))).toBeUndefined();
    expect(
      host.handle(
        new Request("https://static.example.test/source/deploy/startup.js", { method: "POST" }),
      )?.status,
    ).toBe(405);
  });

  test("serves a public file beneath an unowned custom generated assets path", async () => {
    const { build, content } = await publicFixture();
    const host = await createHost(build, { generatedAssets: { baseURL: "/source/" } });
    const publicFile = host.handle(request("/source/assets/published.txt"));

    expect(publicFile?.status).toBe(200);
    expect(await publicFile?.text()).toBe(content);
    expect(
      host.handle(request("/source/assets/published.txt", { method: "POST" })),
    ).toBeUndefined();
    expect(host.handle(request("/source/assets/missing.js"))?.status).toBe(404);
    expect(host.handle(request("/source/assets/%2Fsecret.js"))?.status).toBe(404);
    expect(host.handle(request("/source/assets/nested/start.js", { method: "POST" }))?.status).toBe(
      405,
    );
    expect(host.handle(request("/source/_hesperia/assets/missing.js"))?.status).toBe(404);
  });

  test("returns 404 for misses and malformed keys inside the managed namespace", async () => {
    const { build } = await fixture("/dashboard");
    const host = await createHost(build);

    const missing = host.handle(
      request("/dashboard/_hesperia/assets/missing.js", { headers: { accept: "text/html" } }),
    );

    expect(missing?.status).toBe(404);

    expect(missing?.headers.get("content-type")).toBeNull();

    const encodedSeparator = host.handle(request("/dashboard/_hesperia/assets/%2Fsecret.js"));

    expect(encodedSeparator?.status).toBe(404);

    expect(
      host.handle(request("/dashboard/_hesperia/unknown", { headers: { accept: "text/html" } }))
        ?.status,
    ).toBe(404);
  });

  test("applies ordinary document fallback after Fetch erases encoded dot-segment provenance", async () => {
    const { build } = await fixture("/dashboard");
    const host = await createHost(build);
    const normalized = request("/dashboard/_hesperia/%2E%2E/secret", {
      headers: { accept: "text/html" },
    });

    expect(new URL(normalized.url).pathname).toBe("/dashboard/secret");

    expect(host.handle(normalized)?.status).toBe(200);

    expect(host.handle(request("/dashboard/_hesperia/%2E%2E/secret"))).toBeUndefined();
  });

  test("rejects malformed records, mismatched maps, invalid digests and unsafe inventory paths", async () => {
    const badVersion = await fixture();

    (badVersion.build.hosting as unknown as { version: number }).version = 4;

    await expect(createHost(badVersion.build)).rejects.toThrow("version");

    const badMode = await fixture();

    (badMode.build.hosting as unknown as { mode: string }).mode = "preview";

    await expect(createHost(badMode.build)).rejects.toThrow("mode");

    const unexpectedField = await fixture();

    (unexpectedField.build.hosting as unknown as { debug: boolean }).debug = true;

    await expect(createHost(unexpectedField.build)).rejects.toThrow("unexpected fields");

    const nonCanonicalMount = await fixture("/saved/");

    await expect(createHost(nonCanonicalMount.build)).rejects.toThrow("canonical");

    const unknownFile = await fixture();

    (unknownFile.build.files as Map<string, Blob>).set("/assets/extra.js", new Blob(["extra"]));

    await expect(createHost(unknownFile.build)).rejects.toThrow("do not match");

    const wrongDigest = await fixture();

    (wrongDigest.build.hosting.assets[0] as { sha256: string }).sha256 = "f".repeat(64);

    await expect(createHost(wrongDigest.build)).rejects.toThrow("digest mismatch");

    const unsafeContentType = await fixture();

    (unsafeContentType.build.hosting.assets[0] as { contentType: string }).contentType =
      "text/javascript\r";

    await expect(createHost(unsafeContentType.build)).rejects.toThrow("contentType");

    for (const path of [
      "/assets/../private.js",
      "/assets/%2E%2E/private.js",
      "/assets/%2Fprivate.js",
      "/assets/%5Cprivate.js",
      "/assets/%00private.js",
      "/assets/bad%",
      "/assets//private.js",
      "/assets/private.js?query",
      "/assets/private.js#fragment",
    ]) {
      const unsafePath = await fixture();
      const assets = unsafePath.build.hosting.assets as unknown as { path: string }[];
      const files = unsafePath.build.files as Map<string, Blob>;
      const unsafeBlob = files.get(assets[0]!.path)!;

      files.delete(assets[0]!.path);

      assets[0]!.path = path;

      files.set(path, unsafeBlob);

      await expect(createHost(unsafePath.build)).rejects.toThrow("canonical path");
    }

    const missingStartup = await fixture();

    (missingStartup.build.hosting as unknown as { startupAsset: string }).startupAsset =
      "/assets/not-present.js";

    await expect(createHost(missingStartup.build)).rejects.toThrow("startupAsset");
  });
});
