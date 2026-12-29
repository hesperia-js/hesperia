import { describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type AsyncServerApplicationHost,
  type BrowserControlV3,
  type BrowserStaticBinding,
  createHost,
  createTargetedHost,
  readServerBuild,
  type CapturedServerBuild,
  type HostingAssetRecord,
  type HostingPublicFileRecord,
  type HostingRecordV3,
  type HostingRecordV1,
  type HostingRecordV2,
  type HostingServerPagePlan,
  type ServerEntryExecutor,
  type ServerRequestEntry,
  type ServerRequestOutcome,
  type WorkerCaptureDataV2,
} from "../../packages/hosting/src/index.ts";
import {
  BROWSER_STATIC_ROUTING_ASSET,
  classifyBrowserStaticPath,
  createRetainedManagedHost,
  createTargetedClosureEvidenceBlob,
  decodeBrowserStaticRouting,
  decodeTargetedControlRecord,
  encodeBrowserStaticRouting,
  encodeTargetedControlRecord,
  readBrowserStaticRouting,
  readCompletedBuildDirectory,
  resolveNativeTargetPolicy,
  resolveProductionTarget,
  resolveRouteHeaders,
  snapshotBrowserStaticRouting,
  snapshotTargetedControl,
  validateTargetedCapturedBuild,
  type BrowserStaticRoutingV1,
  type ResolvedDeploymentV1,
  type ResolvedProgressivePolicyV1,
  type RouteHeaderProgramV1,
} from "../../packages/hosting/src/internal/index.ts";
import {
  createWorkerBrowserHost,
  createWorkerServerHost,
  decodeWorkerCaptureDataV2,
} from "../../packages/hosting/src/worker-runtime.ts";
import {
  component,
  createServerRenderSession,
  decodeResumeGraph,
  defineComponent,
  encodeResumeGraph,
  keyedText,
  projectServerError,
  RenderFault,
  validateServerRouteLoadValue,
} from "hesperia/runtime";
import type { ResumeGraph } from "hesperia/runtime";
import type { Route } from "hesperia/routing";
import {
  executeMatchedRouteLoadProgram,
  type MatchedRouteLoadActionV1,
} from "../../packages/hosting/src/route-load-program.ts";
import { previewProject } from "../../packages/tooling/src/server.ts";

test("Bun/H3 resolves to an available request-time server profile", () => {
  const target = resolveProductionTarget({ version: 1, runtime: "bun", profile: "h3" });

  if (target.kind !== "available") throw new Error("Bun/H3 must have an owned server profile");

  expect(target.binding).toMatchObject({
    declaration: { version: 1, runtime: "bun", profile: "h3" },
    descriptorIdentity: "hesperia.target/bun-h3/1",
    descriptorRevision: 1,
  });
  expect(target.moduleABI).toBe("bun-captured-esm-v1");
  expect(target.capabilities.supportedPlans.some((plan) => plan.producer === "ssr")).toBe(true);
});

const managedStartupPath = "/assets/startup.js";
const resumeAssetPath = "/assets/resume.js";
const emptyWorkerAssetPath = "/assets/empty.bin";
const publicPath = "/guide.txt";
const serverEntryPath = "server/dispatcher.mjs";
const serverBuildIdentity = "build-identity-1";
const serverSource = "export const dispatcher = true;";
const managedStartupSource = "export const startup = true;";
const resumeSource = "export const resume = true;";
const publicSource = "captured public bytes";

interface ServerFixture {
  readonly build: CapturedServerBuild;
  readonly managedStartupSource: string;
  readonly resumeSource: string;
  readonly publicSource: string;
}

type MutableProgressivePolicy = {
  -readonly [Field in keyof ResolvedProgressivePolicyV1]: ResolvedProgressivePolicyV1[Field];
};

async function sha256Hex(value: BlobPart): Promise<string> {
  const bytes = await new Blob([value]).arrayBuffer();
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function serverPage(
  overrides: {
    readonly routeId?: string;
    readonly buildIdentity?: string;
    readonly serverEntry?: HostingServerPagePlan["serverEntry"];
    readonly view?: "page" | "not-found";
  } = {},
): HostingServerPagePlan {
  return {
    version: 1,
    routeId: overrides.routeId ?? "home",
    ...(overrides.view === undefined ? {} : { view: overrides.view }),
    buildIdentity: overrides.buildIdentity ?? serverBuildIdentity,
    format: "document",
    serverEntry: overrides.serverEntry ?? { path: serverEntryPath, exportName: "entry" },
    projection: {
      producer: "ssr",
      activation: "hydrate",
      delivery: "complete",
      hydrationMismatch: "client-remount",
    },
    resumeAsset: resumeAssetPath,
  };
}

function progressiveServerPage(
  policy?: unknown,
  delivery: "complete" | "progressive" = "progressive",
): Record<string, unknown> {
  const page: Record<string, unknown> = {
    version: 2,
    routeId: "home",
    buildIdentity: serverBuildIdentity,
    format: "document",
    serverEntry: { path: serverEntryPath, exportName: "entry" },
    projection: {
      producer: "ssr",
      activation: "hydrate",
      delivery,
      hydrationMismatch: "client-remount",
    },
    resumeAsset: resumeAssetPath,
  };

  if (policy !== undefined) page.progressivePolicy = policy;

  return page;
}

function replaceServerPage(build: CapturedServerBuild, page: unknown): void {
  const pages = build.hosting.serverPages as unknown as unknown[];

  pages[0] = page;
}

async function serverFixture(
  serverPages: readonly HostingServerPagePlan[] = [serverPage()],
): Promise<ServerFixture> {
  const assets: HostingAssetRecord[] = [
    {
      path: managedStartupPath,
      sha256: await sha256Hex(managedStartupSource),
      contentType: "text/javascript; charset=utf-8",
    },
    {
      path: resumeAssetPath,
      sha256: await sha256Hex(resumeSource),
      contentType: "text/javascript; charset=utf-8",
    },
  ];
  const publicFiles: HostingPublicFileRecord[] = [
    {
      relativePath: "guide.txt",
      urlPath: publicPath,
      sha256: await sha256Hex(publicSource),
      contentType: "text/plain; charset=utf-8",
    },
  ];
  const serverArtifacts = [{ path: serverEntryPath, sha256: await sha256Hex(serverSource) }];
  const hosting: HostingRecordV3 = {
    version: 3,
    mode: "production",
    standaloneMountURL: "/dashboard",
    startupAsset: managedStartupPath,
    assets,
    publicFiles,
    serverPages,
    serverArtifacts,
  };

  return {
    build: {
      hosting,
      files: new Map([
        [managedStartupPath, new Blob([managedStartupSource], { type: assets[0]!.contentType })],
        [resumeAssetPath, new Blob([resumeSource], { type: assets[1]!.contentType })],
      ]),
      publicFiles: new Map([
        [publicPath, new Blob([publicSource], { type: publicFiles[0]!.contentType })],
      ]),
      serverFiles: new Map([[serverEntryPath, new Blob([serverSource])]]),
    },
    managedStartupSource,
    resumeSource,
    publicSource,
  };
}

function request(path: string, init?: RequestInit): Request {
  return new Request(`https://example.test${path}`, init);
}

function documentOutcome(routeId = "home"): ServerRequestOutcome {
  return {
    kind: "document",
    routeId,
    html: "<!doctype html><html><head></head><body>server document</body></html>",
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "x-rendered-by": "dispatcher" },
  };
}

function requestEntry(
  buildIdentity: string,
  renderRequest: ServerRequestEntry["renderRequest"],
): ServerRequestEntry {
  return { buildIdentity, renderRequest };
}

async function routeDataHost(
  renderRequest: ServerRequestEntry["renderRequest"],
): Promise<AsyncServerApplicationHost> {
  const { build } = await serverFixture([]);
  const hosting: HostingRecordV3 = {
    ...build.hosting,
    buildIdentity: serverBuildIdentity,
    routeData: {
      renderIdentity: "route-data-render-identity",
      serverEntry: { path: serverEntryPath, exportName: "default" },
    },
    routeLoadPrograms: [
      {
        view: "page",
        routeId: "home",
        actionRouteIds: ["layout:root", "layout:child", "home"],
      },
    ],
  };
  const dataBuild: CapturedServerBuild = { ...build, hosting };

  return createHost(dataBuild, undefined, async ({ entry }) => {
    if (entry.path !== serverEntryPath || entry.exportName !== "default")
      throw new Error("expected the captured route-data dispatcher");

    return requestEntry(serverBuildIdentity, renderRequest);
  });
}

function hasProductionMode<Hosting extends { readonly mode: "development" | "production" }>(
  hosting: Hosting,
): hosting is Hosting & { readonly mode: "production" } {
  return hosting.mode === "production";
}

function serverControl(hosting: HostingRecordV3, runtime: "node" | "bun" = "node") {
  if (!hasProductionMode(hosting)) throw new Error("Expected a production server hosting record");

  const productionTarget =
    runtime === "node"
      ? ({
          version: 1,
          declaration: { version: 1, runtime: "node", profile: "fetch" },
          descriptorIdentity: "hesperia.target/node-fetch/1",
          descriptorRevision: 1,
        } as const)
      : ({
          version: 1,
          declaration: { version: 1, runtime: "bun", profile: "hono" },
          descriptorIdentity: "hesperia.target/bun-hono/1",
          descriptorRevision: 1,
        } as const);

  return {
    version: 3,
    kind: "server",
    productionTarget,
    hosting,
  } as const;
}

function browserControl<Hosting extends HostingRecordV1 | HostingRecordV2>(
  hosting: Hosting & { readonly mode: "production" },
): BrowserControlV3<Hosting, BrowserStaticBinding> {
  return {
    version: 3,
    kind: "browser",
    productionTarget: {
      version: 1,
      declaration: { version: 1, runtime: "browser", profile: "static" },
      descriptorIdentity: "hesperia.target/browser-static/1",
      descriptorRevision: 1,
    },
    hosting,
    target: "browser",
    resolution: {
      mode: "production",
      activeConditions: ["browser", "production"],
      overrides: { browser: { "server-package": "./browser.ts" } },
      runtimeKeyRegistry: { source: "registry.ts", revision: "pinned", digest: "sha256-registry" },
      capturedSources: [{ filename: "C:/external/dependency.ts", digest: "sha256-source" }],
      capturedManifests: [{ filename: "package.json", digest: "sha256-manifest" }],
      edges: [
        {
          from: "app.tsx",
          specifier: "dependency",
          outcome: "resolved",
          conditionPath: ["browser"],
        },
      ],
      generatedSources: [
        { filename: "generated.ts", semantic: "routes", semanticHash: "routes-hash" },
      ],
    },
    checkingInputs: [{ filename: "app.tsx", digest: "sha256-checking" }],
    configuration: { plugins: ["styles"], public: { empty: null, enabled: true } },
    modules: [{ filename: "app.tsx", digest: "sha256-module" }],
    routeGuards: { "routes/index.tsx": "/assets/guard.js" },
    routeTable: "/assets/routes.js",
  } as const;
}

function workerDeployment(mountPathname = "/selected"): ResolvedDeploymentV1 {
  return {
    version: 1,
    mountPathname,
    generatedAssets: {
      root: { kind: "url", href: "https://assets.example.test/worker/" },
      moduleCredentials: "use-credentials",
      credentials: "include",
    },
  };
}

async function workerCarrier(
  hosting: WorkerCaptureDataV2["hosting"],
  files: ReadonlyMap<string, Blob>,
  publicFiles: ReadonlyMap<string, Blob> = new Map(),
): Promise<WorkerCaptureDataV2> {
  const managed = await Promise.all(
    hosting.assets.map(async (asset) => {
      const blob = files.get(asset.path);

      if (!blob) throw new Error(`Worker fixture omitted managed bytes: ${asset.path}`);

      return {
        path: asset.path,
        contentType: asset.contentType,
        sha256: asset.sha256,
        bytesBase64: Buffer.from(await blob.arrayBuffer()).toString("base64"),
      };
    }),
  );
  const publicRows =
    hosting.version === 1
      ? []
      : await Promise.all(
          hosting.publicFiles.map(async (file) => {
            const blob = publicFiles.get(file.urlPath);

            if (!blob) throw new Error(`Worker fixture omitted public bytes: ${file.urlPath}`);

            return {
              urlPath: file.urlPath,
              contentType: file.contentType,
              sha256: file.sha256,
              bytesBase64: Buffer.from(await blob.arrayBuffer()).toString("base64"),
            };
          }),
        );
  const serverModules =
    hosting.version === 3
      ? hosting.serverArtifacts.map((artifact) => ({
          path: artifact.path,
          moduleName: artifact.path,
          sha256: artifact.sha256,
        }))
      : [];

  return {
    version: 2,
    productionTarget: {
      version: 1,
      declaration: { version: 1, runtime: "workerd", profile: "module-worker" },
      descriptorIdentity: "hesperia.target/workerd-module-worker/1",
      descriptorRevision: 1,
    },
    hosting,
    deployment: workerDeployment(),
    managed,
    public: publicRows,
    serverModules,
  };
}

async function browserWorkerFixture(
  version: 1 | 2,
  options: {
    readonly includePublic?: boolean;
    readonly startupBytes?: Uint8Array<ArrayBuffer>;
    readonly publicBytes?: Uint8Array<ArrayBuffer>;
  } = {},
) {
  const startupBytes = options.startupBytes ?? Uint8Array.of(0, 128, 255);
  const emptyBytes = new Uint8Array();
  const contentType = "application/octet-stream";
  const files = new Map([
    [managedStartupPath, new Blob([startupBytes], { type: contentType })],
    [emptyWorkerAssetPath, new Blob([emptyBytes], { type: contentType })],
  ]);
  const assets = await Promise.all(
    [...files].map(async ([path, blob]) => ({
      path,
      sha256: await sha256Hex(blob),
      contentType,
    })),
  );
  const base = {
    mode: "production" as const,
    standaloneMountURL: "/saved",
    startupAsset: managedStartupPath,
    assets,
  };
  const publicBytes = options.includePublic
    ? (options.publicBytes ?? Uint8Array.of(0, 1))
    : undefined;
  const publicRecords: HostingPublicFileRecord[] = publicBytes
    ? [
        {
          relativePath: "guide.txt",
          urlPath: publicPath,
          sha256: await sha256Hex(publicBytes),
          contentType,
        },
      ]
    : [];
  const hosting: WorkerCaptureDataV2["hosting"] =
    version === 1 ? { version: 1, ...base } : { version: 2, ...base, publicFiles: publicRecords };
  const publicFiles = publicBytes
    ? new Map([[publicPath, new Blob([publicBytes], { type: contentType })]])
    : new Map<string, Blob>();

  return {
    carrier: await workerCarrier(hosting, files, publicFiles),
    startupBytes,
    emptyBytes,
    publicBytes,
  };
}

describe("WorkerCaptureDataV2 hosting", () => {
  test("owns binary assets and the resolved deployment across inner Hosting V1 and V2", async () => {
    for (const fixtureInput of [
      { version: 1, publicBytes: undefined },
      { version: 2, publicBytes: undefined },
      { version: 2, publicBytes: Uint8Array.of(0, 1) },
      { version: 2, publicBytes: new Uint8Array() },
    ] as const) {
      const fixture = await browserWorkerFixture(fixtureInput.version, {
        includePublic: fixtureInput.publicBytes !== undefined,
        publicBytes: fixtureInput.publicBytes,
      });
      const expectedDeployment: ResolvedDeploymentV1 = {
        version: 1,
        mountPathname: "/selected",
        generatedAssets: {
          root: { kind: "url", href: "https://assets.example.test/worker/" },
          moduleCredentials: "use-credentials",
          credentials: "include",
        },
      };
      const pending = decodeWorkerCaptureDataV2(fixture.carrier);

      Object.assign(fixture.carrier.managed[0]!, { bytesBase64: "/w==" });
      Object.assign(fixture.carrier.deployment, { mountPathname: "/changed-after-call" });
      Object.assign(fixture.carrier.deployment.generatedAssets.root, {
        href: "https://changed.example.test/",
      });
      Object.assign(fixture.carrier.deployment.generatedAssets, { credentials: "same-origin" });

      if (fixtureInput.publicBytes !== undefined)
        Object.assign(fixture.carrier.public[0]!, { bytesBase64: "AAI=" });

      const decoded = await pending;

      expect(decoded.hosting.version).toBe(fixtureInput.version);
      expect(Object.hasOwn(decoded, "publicFiles")).toBe(fixtureInput.version === 2);
      expect(decoded.publicFiles?.size).toBe(
        fixtureInput.version === 2 ? Number(fixtureInput.publicBytes !== undefined) : undefined,
      );
      expect(decoded.deployment).toEqual(expectedDeployment);
      expect(decoded.deployment.mountPathname).not.toBe(decoded.hosting.standaloneMountURL);
      const host = createWorkerBrowserHost(decoded);

      expect(host.mount.pathname).toBe(expectedDeployment.mountPathname);
      expect(host.generatedAssets).toEqual(expectedDeployment.generatedAssets);

      const documentResponse = host.handle(
        request(host.mount.pathname, { headers: { accept: "text/html" } }),
      );

      expect(documentResponse?.status).toBe(200);
      expect(await documentResponse!.text()).toContain(
        '<script type="module" crossorigin="use-credentials" src="https://assets.example.test/worker/startup.js">',
      );

      const wrapperResponse = host.handle(request(`${host.mount.assetPath}/startup.js`));

      expect(wrapperResponse?.status).toBe(200);
      expect(await wrapperResponse!.text()).toContain(
        `await start("/selected", ${JSON.stringify(expectedDeployment.generatedAssets)});`,
      );

      for (const [path, bytes] of [
        [managedStartupPath, fixture.startupBytes],
        [emptyWorkerAssetPath, fixture.emptyBytes],
      ] as const) {
        const response = host.handle(
          request(`${host.mount.assetPath}/assets/${path.slice("/assets/".length)}`),
        );

        expect(response?.status).toBe(200);
        expect(new Uint8Array(await response!.arrayBuffer())).toEqual(bytes);
      }

      if (fixture.publicBytes) {
        const response = host.handle(request(`${host.mount.pathname}${publicPath}`));

        expect(response?.status).toBe(200);
        expect(new Uint8Array(await response!.arrayBuffer())).toEqual(fixture.publicBytes);
      }

      expect(() => createWorkerServerHost(decoded, {})).toThrow(
        "Worker server hosting requires a Hosting V3 record",
      );
    }
  });

  test("rejects noncanonical padding and digest mismatches in the matching byte inventory", async () => {
    const invalidRows = [
      {
        inventory: "managed",
        bytesBase64: "/x==",
        message: "worker base64 is not canonical",
      },
      {
        inventory: "public",
        bytesBase64: "AAF=",
        message: "worker base64 is not canonical",
      },
      {
        inventory: "managed",
        bytesBase64: "/g==",
        message: "worker managed asset digest mismatch",
      },
      {
        inventory: "public",
        bytesBase64: "AAI=",
        message: "worker public file digest mismatch",
      },
    ] as const;

    for (const invalid of invalidRows) {
      const fixture = await browserWorkerFixture(2, {
        includePublic: true,
        startupBytes: Uint8Array.of(255),
        publicBytes: Uint8Array.of(0, 1),
      });
      const row =
        invalid.inventory === "managed" ? fixture.carrier.managed[0]! : fixture.carrier.public[0]!;

      Object.assign(row, { bytesBase64: invalid.bytesBase64 });

      await expect(decodeWorkerCaptureDataV2(fixture.carrier)).rejects.toThrow(invalid.message);
    }
  });

  test.each([
    {
      name: "noncanonical mount",
      mutate(carrier: WorkerCaptureDataV2) {
        Object.assign(carrier.deployment, { mountPathname: "/selected/" });
      },
      message: "deployment mountPathname must already be canonical",
    },
    {
      name: "inconsistent generated-assets credentials",
      mutate(carrier: WorkerCaptureDataV2) {
        Object.assign(carrier.deployment, {
          generatedAssets: {
            ...carrier.deployment.generatedAssets,
            credentials: "same-origin",
          },
        });
      },
      message: "deployment generatedAssets must be a resolved runtime binding",
    },
    {
      name: "unsupported outer carrier version",
      mutate(carrier: WorkerCaptureDataV2) {
        Object.assign(carrier, { version: 1 });
      },
      message: "unsupported WorkerCaptureDataV2 version",
    },
    {
      name: "supported non-Workerd captured target",
      mutate(carrier: WorkerCaptureDataV2) {
        Object.assign(carrier, {
          productionTarget: {
            version: 1,
            declaration: { version: 1, runtime: "node", profile: "fetch" },
            descriptorIdentity: "hesperia.target/node-fetch/1",
            descriptorRevision: 1,
          },
        });
      },
      message: "WorkerCaptureDataV2 requires the exact Workerd module-worker binding",
    },
  ])(
    "rejects malformed or unsupported WorkerCaptureDataV2 input: $name",
    async ({ mutate, message }) => {
      const fixture = await browserWorkerFixture(1);

      mutate(fixture.carrier);

      await expect(decodeWorkerCaptureDataV2(fixture.carrier)).rejects.toThrow(message);
    },
  );

  test("does not reinterpret the legacy outer carrier V1", async () => {
    const { carrier } = await browserWorkerFixture(1);
    const { version: _version, deployment, ...fields } = carrier;
    const legacy = {
      ...fields,
      version: 1,
      selectedMountPath: deployment.mountPathname,
    };

    await expect(decodeWorkerCaptureDataV2(legacy)).rejects.toThrow(
      "WorkerCaptureDataV2 has unexpected fields",
    );
  });

  test("rejects a server entry with a different captured identity before rendering", async () => {
    const { build } = await serverFixture();

    if (!hasProductionMode(build.hosting)) throw new Error("Expected a production server fixture");

    const decoded = await decodeWorkerCaptureDataV2(
      await workerCarrier(build.hosting, build.files, build.publicFiles),
    );

    // This direct argument exercises the low-level identity guard, not module provenance.
    let renderCalls = 0;
    const mismatchedEntry = {
      buildIdentity: "other-build",
      renderRequest: async () => {
        renderCalls += 1;
        return undefined;
      },
    };

    expect(() => createWorkerServerHost(decoded, mismatchedEntry)).toThrow(
      "Worker server entry build identity does not match the captured plan",
    );
    expect(renderCalls).toBe(0);
    expect(() => createWorkerBrowserHost(decoded)).toThrow(
      "Worker browser hosting does not accept server-page records",
    );
  });

  test("serves a captured static-only Worker response and removes its HEAD body", async () => {
    const { build } = await serverFixture([]);
    const hosting: HostingRecordV3 = {
      ...build.hosting,
      buildIdentity: serverBuildIdentity,
      staticServingPages: [
        {
          version: 1,
          routeId: "home",
          buildIdentity: serverBuildIdentity,
          renderIdentity: "render-identity",
          routeTreeIdentity: `sha256-${"a".repeat(64)}`,
          projection: {
            producer: "ssg",
            activation: "none",
            delivery: "complete",
            hydrationMismatch: "client-remount",
          },
          serverEntry: { path: serverEntryPath, exportName: "default" },
        },
      ],
    };

    if (!hasProductionMode(hosting))
      throw new Error("The static-only Worker fixture requires production hosting");

    const decoded = await decodeWorkerCaptureDataV2(
      await workerCarrier(hosting, build.files, build.publicFiles),
    );
    const host = createWorkerServerHost(
      decoded,
      requestEntry(serverBuildIdentity, async () => ({
        kind: "static-response",
        routeId: "home",
        view: "page",
        response: new Response("captured static page", {
          status: 200,
          headers: { "x-static": "yes" },
        }),
      })),
    );

    const response = await host.handle(
      request("/selected/home", { headers: { accept: "text/html" } }),
    );

    expect(response?.headers.get("x-static")).toBe("yes");
    expect(await response?.text()).toBe("captured static page");

    const head = await host.handle(
      request("/selected/home", {
        method: "HEAD",
        headers: { accept: "text/html" },
      }),
    );

    expect(head?.status).toBe(200);
    expect(head?.headers.get("x-static")).toBe("yes");
    expect(await head?.text()).toBe("");
  });
});

async function targetedBrowserFixture() {
  const { build } = await serverFixture();
  const bytes = Uint8Array.of(0, 255, 195, 169, 13, 10);
  const contentType = "application/octet-stream";
  const routing: BrowserStaticRoutingV1 = {
    version: 1,
    kind: "browser-static-routing",
    mountURL: build.hosting.standaloneMountURL,
    pages: [
      { id: "home", pattern: "/home", segments: [{ kind: "static", value: "home" }] },
      {
        id: "article",
        pattern: "/articles/[slug]",
        segments: [
          { kind: "static", value: "articles" },
          { kind: "param", value: "slug" },
        ],
      },
      { id: "guide", pattern: publicPath, segments: [{ kind: "static", value: "guide.txt" }] },
    ],
    publicFiles: [publicPath],
    outcomes: { page: 200, missingPage: 404, missingManaged: 404 },
  };
  const routingSource = encodeBrowserStaticRouting(routing);
  const hosting: HostingRecordV2 & { readonly mode: "production" } = {
    version: 2,
    mode: "production",
    standaloneMountURL: build.hosting.standaloneMountURL,
    startupAsset: build.hosting.startupAsset,
    assets: [
      ...build.hosting.assets,
      {
        path: BROWSER_STATIC_ROUTING_ASSET,
        sha256: await sha256Hex(routingSource),
        contentType: "application/json",
      },
    ],
    publicFiles: [
      {
        ...build.hosting.publicFiles[0]!,
        sha256: await sha256Hex(bytes),
        contentType,
      },
    ],
  };

  return {
    captured: {
      control: browserControl(hosting),
      inventory: {
        hosting,
        files: new Map(build.files).set(
          BROWSER_STATIC_ROUTING_ASSET,
          new Blob([routingSource], { type: "application/json" }),
        ),
        publicFiles: new Map([[publicPath, new Blob([bytes], { type: contentType })]]),
      },
    },
    bytes,
    routing,
  };
}

describe("targeted captured artifacts", () => {
  test("reads relocated private capture bytes and refuses preview before entry evaluation", async () => {
    const root = await mkdtemp(join(tmpdir(), "hesperia-targeted-private-"));
    const original = join(root, "original");
    const relocated = join(root, "relocated");
    const output = join(original, ".hesperia", "build");

    try {
      const { build } = await serverFixture();
      const source = `globalThis.q2PrivateEntryEvaluated = true;
throw new Error("private entry must not evaluate");
export const entry = { buildIdentity: ${JSON.stringify(serverBuildIdentity)}, renderRequest: () => ({ kind: "unclaimed" }) };`;

      (build.serverFiles as Map<string, Blob>).set(serverEntryPath, new Blob([source]));
      Object.assign(build.hosting.serverArtifacts[0]!, { sha256: await sha256Hex(source) });

      const control = snapshotTargetedControl(serverControl(build.hosting));
      const captureId = "77777777-7777-7777-7777-777777777777";
      const assetDirectory = `.captures/${captureId}/assets`;
      const publicDirectory = `.captures/${captureId}/public`;
      const serverDirectory = `.captures/${captureId}/server`;

      for (const [path, blob] of build.files) {
        const filename = join(output, assetDirectory, path.slice("/assets/".length));

        await mkdir(dirname(filename), { recursive: true });
        await writeFile(filename, new Uint8Array(await blob.arrayBuffer()));
      }

      for (const file of build.hosting.publicFiles) {
        const filename = join(output, publicDirectory, file.relativePath);

        await mkdir(dirname(filename), { recursive: true });
        await writeFile(
          filename,
          new Uint8Array(await build.publicFiles.get(file.urlPath)!.arrayBuffer()),
        );
      }

      const privatePath = join(output, serverDirectory, serverEntryPath);

      await mkdir(dirname(privatePath), { recursive: true });
      await writeFile(privatePath, source);
      await writeFile(
        join(output, "hesperia-build.json"),
        JSON.stringify(
          {
            ...control,
            assetDirectory,
            publicDirectory,
            serverDirectory,
          },
          null,
          2,
        ) + "\n",
      );
      await rename(original, relocated);

      const directory = join(relocated, ".hesperia", "build");
      const captured = await readCompletedBuildDirectory(directory);

      if (!("control" in captured) || !("serverFiles" in captured.inventory))
        throw new Error("Expected a targeted private capture");

      expect(captured.control.productionTarget.descriptorIdentity).toBe(
        "hesperia.target/node-fetch/1",
      );

      if (!hasProductionMode(captured.inventory.hosting))
        throw new Error("Expected production hosting inventory");

      expect(captured.control.hosting).toBe(captured.inventory.hosting);
      expect(await captured.inventory.serverFiles.get(serverEntryPath)!.text()).toBe(source);
      expect(await captured.inventory.publicFiles.get(publicPath)!.text()).toBe(publicSource);
      expect(Object.hasOwn(globalThis, "q2PrivateEntryEvaluated")).toBe(false);
      await expect(readServerBuild(directory)).rejects.toThrow("outer version 2");
      await expect(previewProject(relocated, 0)).rejects.toThrow(
        "production-target-unavailable: No owned preview implementation is available for hesperia.target/node-fetch/1",
      );
      expect(Object.hasOwn(globalThis, "q2PrivateEntryEvaluated")).toBe(false);

      const recordPath = join(directory, "hesperia-build.json");
      const sourceRecord = await readFile(recordPath, "utf8");
      const record = JSON.parse(sourceRecord);

      await writeFile(
        recordPath,
        JSON.stringify(
          {
            version: 2,
            hosting: build.hosting,
            assetDirectory,
            publicDirectory,
            serverDirectory,
          },
          null,
          2,
        ) + "\n",
      );

      const legacy = await readServerBuild(directory);

      expect(await legacy.serverFiles.get(serverEntryPath)!.text()).toBe(source);
      expect("control" in (await readCompletedBuildDirectory(directory))).toBe(false);
      await expect(previewProject(relocated, 0)).rejects.toThrow("missing-production-target");
      expect(Object.hasOwn(globalThis, "q2PrivateEntryEvaluated")).toBe(false);
      await writeFile(recordPath, sourceRecord);

      record.serverDirectory = ".captures/88888888-8888-8888-8888-888888888888/server";
      await writeFile(recordPath, JSON.stringify(record, null, 2) + "\n");
      await expect(readCompletedBuildDirectory(directory)).rejects.toThrow("share one capture");
      record.serverDirectory = serverDirectory;
      await writeFile(recordPath, JSON.stringify(record, null, 2) + "\n");
      await writeFile(join(directory, serverDirectory, serverEntryPath), "corrupt private bytes");
      await expect(readCompletedBuildDirectory(directory)).rejects.toThrow("digest mismatch");
      expect(Object.hasOwn(globalThis, "q2PrivateEntryEvaluated")).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("owns all V3 maps and the correlated control before byte work, then serves the owned capture", async () => {
    const { build } = await serverFixture();
    const control = serverControl(build.hosting);
    const inventory = {
      ...build,
      hosting: Object.fromEntries(Object.entries(build.hosting).reverse()),
    };
    const pending = validateTargetedCapturedBuild({ control, inventory });

    Object.assign(control.productionTarget, { descriptorIdentity: "changed-after-admission" });
    Object.assign(build.hosting, { standaloneMountURL: "/changed-after-admission" });
    Object.assign(build.hosting.serverPages[0]!.serverEntry, { path: "server/changed.mjs" });
    (build.files as Map<string, Blob>).clear();
    (build.publicFiles as Map<string, Blob>).clear();
    (build.serverFiles as Map<string, Blob>).clear();

    const captured = await pending;

    expect(captured.control.productionTarget.descriptorIdentity).toBe(
      "hesperia.target/node-fetch/1",
    );

    if (!hasProductionMode(captured.inventory.hosting))
      throw new Error("Expected production hosting inventory");

    expect(captured.control.hosting).toBe(captured.inventory.hosting);
    expect(Object.isFrozen(captured)).toBe(true);
    expect(Object.isFrozen(captured.control.hosting)).toBe(true);
    expect("set" in captured.inventory.files).toBe(false);

    captured.inventory.files.forEach((_value, _key, map) => {
      expect(map).toBe(captured.inventory.files);
      expect("set" in map).toBe(false);
    });

    if (!("serverFiles" in captured.inventory)) throw new Error("expected server inventory");

    const host = await createHost(
      captured.inventory,
      undefined,
      async ({ entry, verifiedServerFiles }) => {
        expect(entry.path).toBe(serverEntryPath);
        expect(await verifiedServerFiles.get(serverEntryPath)?.text()).toBe(serverSource);

        return requestEntry(serverBuildIdentity, async () => documentOutcome());
      },
    );

    expect(host.mount.pathname).toBe("/dashboard");
    expect(
      await (await host.handle(request("/dashboard/_hesperia/assets/startup.js")))?.text(),
    ).toBe(managedStartupSource);
    expect(await (await host.handle(request("/dashboard/guide.txt")))?.text()).toBe(publicSource);
    expect(
      (await host.handle(request("/dashboard/home", { headers: { accept: "text/html" } })))?.status,
    ).toBe(200);
  });

  test("verifies minted and supplied private closure evidence against the captured digest", async () => {
    const { build } = await serverFixture();
    const path = "closure-evidence.json";
    const source = '{"version":1}\n';
    const changedSource = '{"version":2}\n';
    const digest = await sha256Hex(source);
    const changedDigest = await sha256Hex(changedSource);
    const { blob, sha256 } = await createTargetedClosureEvidenceBlob(source);

    const verify = async (artifact: Blob, expectedDigest = digest) => {
      const hosting = {
        ...build.hosting,
        serverArtifacts: [{ path, sha256: expectedDigest }, ...build.hosting.serverArtifacts],
      };
      const serverFiles = new Map(build.serverFiles);

      serverFiles.set(path, artifact);

      const captured = await validateTargetedCapturedBuild({
        control: serverControl(hosting),
        inventory: { ...build, hosting, serverFiles },
      });

      if (!("serverFiles" in captured.inventory)) throw new Error("expected server inventory");

      return captured.inventory.serverFiles.get(path)!;
    };

    expect(blob.type).toBe(new Blob([source], { type: "application/json" }).type);
    expect(sha256).toBe(digest);

    const verified = await verify(blob);

    expect(verified.type).toBe("");
    expect(await verified.text()).toBe(source);
    await expect(verify(blob, changedDigest)).rejects.toThrow(
      "server artifact digest mismatch: closure-evidence.json",
    );

    const changedBytes = await new Blob([changedSource]).arrayBuffer();
    let suppliedBytes = await new Blob([source]).arrayBuffer();
    let reads = 0;
    const supplied = new (class extends Blob {
      override arrayBuffer(): Promise<ArrayBuffer> {
        reads += 1;

        return Promise.resolve(suppliedBytes);
      }
    })([changedSource], { type: blob.type });

    const verifiedSupplied = await verify(supplied);

    expect(reads).toBe(1);
    expect(await verifiedSupplied.text()).toBe(source);
    suppliedBytes = changedBytes;

    await expect(verify(supplied)).rejects.toThrow(
      "server artifact digest mismatch: closure-evidence.json",
    );
    expect(reads).toBe(2);
  });

  test("retains browser provenance and distinguishes V1 absence from an empty V2 public map", async () => {
    const { build } = await serverFixture();
    const base = {
      mode: "production" as const,
      standaloneMountURL: build.hosting.standaloneMountURL,
      startupAsset: build.hosting.startupAsset,
      assets: build.hosting.assets,
    };
    const v1 = { version: 1 as const, ...base };
    const v2 = { version: 2 as const, ...base, publicFiles: [] };

    const manifestRows = [
      { filename: "package.json", digest: "sha256-manifest" },
      {
        filename: "named/package.json",
        digest: "sha256-named",
        packageName: "named",
        exportsPresent: true,
        importsPresent: false,
      },
      {
        filename: "unnamed/package.json",
        digest: "sha256-unnamed",
        exportsPresent: false,
        importsPresent: true,
      },
    ];
    const controls = [browserControl(v1), browserControl(v2)].map((control) => ({
      ...control,
      resolution: { ...control.resolution, capturedManifests: manifestRows },
    }));

    for (const control of controls) {
      const hosting = control.hosting;
      const source = JSON.stringify(control, null, 2) + "\n";
      const decoded = decodeTargetedControlRecord(source);

      expect(encodeTargetedControlRecord(control)).toBe(source);
      expect(decoded).toStrictEqual(control);

      if (decoded.kind !== "browser") throw new Error("expected browser control");

      expect(decoded.target).toBe("browser");
      expect(decoded.resolution.capturedSources[0]!.filename).toBe("C:/external/dependency.ts");
      expect(Object.hasOwn(decoded.resolution.generatedSources[0]!, "digest")).toBe(false);

      const captured = await validateTargetedCapturedBuild({
        control: decoded,
        inventory:
          hosting.version === 1
            ? { hosting, files: build.files }
            : { hosting, files: build.files, publicFiles: new Map() },
      });

      expect("publicFiles" in captured.inventory).toBe(hosting.version === 2);
      expect("serverFiles" in captured.inventory).toBe(false);

      await expect(
        validateTargetedCapturedBuild({
          control: decoded,
          inventory:
            hosting.version === 1
              ? { hosting, files: build.files, publicFiles: new Map() }
              : { hosting, files: build.files },
        }),
      ).rejects.toThrow("targeted inventory");

      if ("serverFiles" in captured.inventory) throw new Error("expected browser inventory");

      const host = await createHost(captured.inventory);

      expect(await host.handle(request("/dashboard/_hesperia/assets/startup.js"))?.text()).toBe(
        managedStartupSource,
      );
    }

    const valid = controls[0]!;
    const invalidRows = [
      { filename: "package.json", digest: "sha256-manifest", exportsPresent: true },
      { filename: "package.json", digest: "sha256-manifest", importsPresent: false },
      { filename: "package.json", digest: "sha256-manifest", packageName: "named" },
      {
        filename: "package.json",
        digest: "sha256-manifest",
        exportsPresent: "yes",
        importsPresent: false,
      },
      {
        filename: "package.json",
        digest: "sha256-manifest",
        packageName: 1,
        exportsPresent: true,
        importsPresent: false,
      },
      {
        filename: "package.json",
        digest: "sha256-manifest",
        exportsPresent: true,
        importsPresent: false,
        extra: true,
      },
    ];

    for (const row of invalidRows) {
      const invalid = {
        ...valid,
        resolution: { ...valid.resolution, capturedManifests: [row] },
      };

      expect(() => decodeTargetedControlRecord(JSON.stringify(invalid, null, 2) + "\n")).toThrow(
        "resolution.capturedManifests",
      );
    }

    const invalidSource = {
      ...valid,
      resolution: {
        ...valid.resolution,
        capturedSources: [{ filename: "file.ts", digest: "sha256-source", exportsPresent: true }],
      },
    };

    expect(() =>
      decodeTargetedControlRecord(JSON.stringify(invalidSource, null, 2) + "\n"),
    ).toThrow("resolution.capturedSources");
  });

  test("rejects crossed controls, targets and map variants at the artifact boundary", async () => {
    const { build } = await serverFixture();
    const control = serverControl(build.hosting);
    const changedHosting = { ...build.hosting, standaloneMountURL: "/other-valid-mount" };
    const browserHosting = {
      version: 1 as const,
      mode: "production" as const,
      standaloneMountURL: "/",
      startupAsset: managedStartupPath,
      assets: build.hosting.assets,
    };
    const browser = browserControl(browserHosting);
    let getterCalls = 0;
    const accessorControl = { ...control };

    Object.defineProperty(accessorControl, "productionTarget", {
      get() {
        getterCalls += 1;

        return control.productionTarget;
      },
    });

    const duplicateFiles = {
      *[Symbol.iterator]() {
        yield* build.files;
        yield [...build.files][0]!;
      },
    };
    const invalid = [
      { control, inventory: { ...build, hosting: changedHosting } },
      { control: { ...browser, hosting: build.hosting }, inventory: build },
      { control: { ...control, productionTarget: browser.productionTarget }, inventory: build },
      {
        control: { ...control, assetDirectory: ".captures/not-an-in-memory-control/assets" },
        inventory: build,
      },
      { control: accessorControl, inventory: build },
      { control, inventory: { ...build, files: duplicateFiles } },
      {
        control,
        inventory: { hosting: build.hosting, files: build.files, serverFiles: build.serverFiles },
      },
      {
        control,
        inventory: {
          ...build,
          serverFiles: new Map([[serverEntryPath, new Blob(["corrupt private bytes"])]]),
        },
      },
      { control, inventory: build, productionTarget: control.productionTarget },
    ];

    for (const value of invalid)
      await expect(validateTargetedCapturedBuild(value)).rejects.toBeInstanceOf(TypeError);

    expect(getterCalls).toBe(0);

    const source = encodeTargetedControlRecord(control);

    expect(() => decodeTargetedControlRecord(source.trimEnd())).toThrow("canonical JSON");
    expect(() =>
      decodeTargetedControlRecord(source.replace('"version": 3,', '"version": 3, "version": 3,')),
    ).toThrow("canonical JSON");
    expect(() => snapshotTargetedControl({ ...control, version: 2 })).toThrow("version or kind");

    Object.defineProperty(browser.configuration.public, "enabled", {
      get() {
        getterCalls += 1;

        return true;
      },
    });

    expect(() => snapshotTargetedControl(browser)).toThrow("own data property");
    expect(getterCalls).toBe(0);
  });
});

describe("createHost with a captured server build", () => {
  test("passes verified bytes once, preserves request precedence, and leaves unclaimed requests open", async () => {
    const { build, managedStartupSource, publicSource } = await serverFixture();
    let loadCount = 0;
    let renderCount = 0;
    const executor: ServerEntryExecutor = async ({ entry, verifiedServerFiles }) => {
      loadCount += 1;
      expect(entry).toEqual({ path: serverEntryPath, exportName: "entry" });
      expect([...verifiedServerFiles.keys()]).toEqual([serverEntryPath]);
      expect(await verifiedServerFiles.get(serverEntryPath)?.text()).toBe(serverSource);

      return requestEntry(serverBuildIdentity, async (incoming, context) => {
        renderCount += 1;
        expect(context.mountPath).toBe("/dashboard");
        expect(context.generatedAssets).toBe(host.generatedAssets);
        expect(context.generatedAssets).toEqual({
          root: { kind: "url", href: "https://assets.example.test/release/" },
          moduleCredentials: "use-credentials",
          credentials: "include",
        });
        expect(context.serverPages.map((page) => page.routeId)).toEqual(["home"]);
        expect(context.serverPages[0]?.version).toBe(1);
        expect(context.serverPages[0]?.projection.delivery).toBe("complete");
        expect(context.serverPages[0]?.progressivePolicy).toBeUndefined();

        if (new URL(incoming.url).pathname === "/dashboard/unmatched") return undefined;

        return documentOutcome();
      });
    };
    const host = await createHost(
      build,
      {
        generatedAssets: {
          baseURL: "https://assets.example.test/release",
          moduleCredentials: "use-credentials",
        },
      },
      executor,
    );
    const initialRenderCount = renderCount;

    const managed = await host.handle(request("/dashboard/_hesperia/assets/startup.js"));

    expect(managed?.status).toBe(200);
    expect(await managed?.text()).toBe(managedStartupSource);
    expect(renderCount).toBe(initialRenderCount);

    const managedHead = await host.handle(
      request("/dashboard/_hesperia/assets/startup.js", { method: "HEAD" }),
    );

    expect(managedHead?.status).toBe(managed?.status);
    expect(managedHead?.headers.get("content-length")).toBe(managed?.headers.get("content-length"));
    expect(managedHead?.body).toBeNull();
    expect(renderCount).toBe(initialRenderCount);

    const publicFile = await host.handle(
      request("/dashboard/guide.txt", { headers: { accept: "text/html" } }),
    );

    expect(publicFile?.status).toBe(200);
    expect(publicFile?.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await publicFile?.text()).toBe(publicSource);
    expect(renderCount).toBe(initialRenderCount);

    const publicHead = await host.handle(
      request("/dashboard/guide.txt", { method: "HEAD", headers: { accept: "text/html" } }),
    );

    expect(publicHead?.status).toBe(publicFile?.status);
    expect(publicHead?.headers.get("content-length")).toBe(
      publicFile?.headers.get("content-length"),
    );
    expect(publicHead?.body).toBeNull();
    expect(renderCount).toBe(initialRenderCount);

    const privateArtifact = await host.handle(
      request("/dashboard/server/dispatcher.mjs", {
        headers: { accept: "application/javascript" },
      }),
    );

    expect(privateArtifact).toBeUndefined();
    expect(renderCount).toBe(initialRenderCount);

    const nonHtml = await host.handle(
      request("/dashboard/home", { headers: { accept: "application/json" } }),
    );

    expect(nonHtml).toBeUndefined();
    expect(renderCount).toBe(initialRenderCount);

    const unmatched = await host.handle(
      request("/dashboard/unmatched", { headers: { accept: "text/html" } }),
    );

    expect(unmatched).toBeUndefined();
    expect(renderCount).toBe(initialRenderCount + 1);

    const get = await host.handle(request("/dashboard/home", { headers: { accept: "text/html" } }));

    expect(get?.status).toBe(200);
    expect(get?.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(get?.headers.get("x-rendered-by")).toBe("dispatcher");
    expect(await get?.text()).toContain("server document");

    const head = await host.handle(
      request("/dashboard/home", { method: "HEAD", headers: { accept: "text/html" } }),
    );

    expect(head?.status).toBe(get?.status);
    expect(head?.headers.get("content-type")).toBe(get?.headers.get("content-type"));
    expect(head?.headers.get("content-length")).toBe(get?.headers.get("content-length"));
    expect(head?.headers.get("x-rendered-by")).toBe(get?.headers.get("x-rendered-by"));
    expect(head?.body).toBeNull();
    expect(loadCount).toBe(1);
    expect(renderCount).toBeGreaterThanOrEqual(2);
  });

  test("snapshots all V3 maps and nested plans before awaiting digest work", async () => {
    const { build, managedStartupSource, resumeSource, publicSource } = await serverFixture();
    const selection = { mountURL: "/selected" };
    let loadCount = 0;
    const pending = createHost(build, selection, async ({ entry, verifiedServerFiles }) => {
      loadCount += 1;
      expect(entry).toEqual({ path: serverEntryPath, exportName: "entry" });
      expect([...verifiedServerFiles.keys()]).toEqual([serverEntryPath]);
      expect(await verifiedServerFiles.get(serverEntryPath)?.text()).toBe(serverSource);

      return requestEntry(serverBuildIdentity, async (_incoming, context) => {
        expect(context.serverPages.map((page) => page.routeId)).toEqual(["home"]);
        expect(context.serverPages[0]?.buildIdentity).toBe(serverBuildIdentity);
        expect(context.serverPages[0]?.serverEntry.path).toBe(serverEntryPath);
        expect(context.serverPages[0]?.projection.delivery).toBe("complete");
        expect(context.serverPages[0]?.resumeAsset).toBe(resumeAssetPath);

        return documentOutcome();
      });
    });
    const mutableHosting = build.hosting as unknown as {
      standaloneMountURL: string;
      startupAsset: string;
      assets: { path: string; sha256: string; contentType: string }[];
      publicFiles: {
        relativePath: string;
        urlPath: string;
        sha256: string;
        contentType: string;
      }[];
      serverPages: {
        routeId: string;
        buildIdentity: string;
        serverEntry: { path: string; exportName: string };
        projection: {
          producer: "ssr";
          activation: "hydrate" | "none";
          delivery: "complete" | "progressive";
          hydrationMismatch: "client-remount" | "fatal";
        };
        resumeAsset: string;
      }[];
      serverArtifacts: { path: string; sha256: string }[];
    };

    mutableHosting.standaloneMountURL = "/mutated-build";
    mutableHosting.startupAsset = resumeAssetPath;
    mutableHosting.assets[0]!.sha256 = "0".repeat(64);
    mutableHosting.publicFiles[0]!.urlPath = "/changed.txt";
    mutableHosting.serverPages[0]!.routeId = "mutated-route";
    mutableHosting.serverPages[0]!.buildIdentity = "mutated-build";
    mutableHosting.serverPages[0]!.serverEntry.path = "../mutated.mjs";
    mutableHosting.serverPages[0]!.projection.delivery = "progressive";
    mutableHosting.serverPages[0]!.resumeAsset = "/assets/changed-resume.js";
    mutableHosting.serverArtifacts[0]!.path = "../mutated.mjs";
    selection.mountURL = "/mutated-selection";
    (build.files as Map<string, Blob>).clear();
    (build.publicFiles as Map<string, Blob>).clear();
    (build.serverFiles as Map<string, Blob>).clear();

    const host = await pending;

    expect(host.mount.pathname).toBe("/selected");

    const managed = await host.handle(request("/selected/_hesperia/assets/startup.js"));
    const resume = await host.handle(request("/selected/_hesperia/assets/resume.js"));
    const publicFile = await host.handle(request("/selected/guide.txt"));
    const document = await host.handle(
      request("/selected/home", { headers: { accept: "text/html" } }),
    );

    expect(await managed?.text()).toBe(managedStartupSource);
    expect(await resume?.text()).toBe(resumeSource);
    expect(await publicFile?.text()).toBe(publicSource);
    expect(document?.status).toBe(200);
    expect(loadCount).toBe(1);
  });

  test("snapshots a V2 progressive policy before digest work and passes it to the entry", async () => {
    const { build } = await serverFixture();
    const profilePolicy = resolveNativeTargetPolicy({
      version: 1,
      runtime: "node",
      profile: "fetch",
    }).progressivePolicy;
    const suppliedPolicy: MutableProgressivePolicy = { ...profilePolicy };

    replaceServerPage(build, progressiveServerPage(suppliedPolicy));

    let renderedPages: readonly HostingServerPagePlan[] | undefined;
    const pending = createHost(build, undefined, async ({ entry }) => {
      expect(entry).toEqual({ path: serverEntryPath, exportName: "entry" });

      return requestEntry(serverBuildIdentity, async (_incoming, context) => {
        renderedPages = context.serverPages;

        return undefined;
      });
    });

    suppliedPolicy.maxBoundaryCount = profilePolicy.maxBoundaryCount + 1;

    const host = await pending;
    const unclaimed = await host.handle(
      request("/dashboard/home", { headers: { accept: "text/html" } }),
    );

    expect(unclaimed).toBeUndefined();
    expect(renderedPages).toBeDefined();
    expect(Object.isFrozen(renderedPages)).toBe(true);

    const page = renderedPages?.[0];
    const capturedPolicy = page?.progressivePolicy;

    expect(page?.version).toBe(2);
    expect(page?.projection.delivery).toBe("progressive");
    expect(Object.isFrozen(page)).toBe(true);
    expect(capturedPolicy).toEqual(profilePolicy);
    expect(capturedPolicy?.version).toBe(1);
    expect(capturedPolicy?.identity).toBe("hesperia.progressive/native/1");
    expect(capturedPolicy?.revision).toBe(1);
    expect(Object.isFrozen(capturedPolicy)).toBe(true);
    expect(Object.keys(capturedPolicy ?? {}).sort()).toEqual([
      "identity",
      "maxBoundaryBytes",
      "maxBoundaryCount",
      "maxFrameBytes",
      "maxQueuedBytes",
      "maxQueuedEvents",
      "maxRegionNodes",
      "maxRegionTextBytes",
      "revision",
      "version",
    ]);
  });

  test("rejects invalid V3 admission before calling the executor", async () => {
    const secondServerSource = "export const secondDispatcher = true;";
    const secondServerDigest = await sha256Hex(secondServerSource);
    const profilePolicy = resolveNativeTargetPolicy({
      version: 1,
      runtime: "node",
      profile: "fetch",
    }).progressivePolicy;
    let accessorCalls = 0;
    const invalidCaptures: readonly {
      readonly name: string;
      readonly mutate: (build: CapturedServerBuild) => void;
      readonly expectedMessage?: string;
    }[] = [
      {
        name: "V1 progressive delivery",
        mutate(build) {
          const page = serverPage();

          replaceServerPage(build, {
            ...page,
            projection: { ...page.projection, delivery: "progressive" },
          });
        },
        expectedMessage: "hosting.serverPages[0] has an unsupported route projection",
      },
      {
        name: "V1 progressive policy field",
        mutate(build) {
          replaceServerPage(build, {
            ...serverPage(),
            progressivePolicy: profilePolicy,
          });
        },
        expectedMessage: "hosting.serverPages[0] has unexpected fields",
      },
      {
        name: "V2 complete delivery",
        mutate(build) {
          replaceServerPage(build, progressiveServerPage(profilePolicy, "complete"));
        },
        expectedMessage: "hosting.serverPages[0] has an unsupported route projection",
      },
      {
        name: "V2 missing progressive policy",
        mutate(build) {
          replaceServerPage(build, progressiveServerPage());
        },
        expectedMessage: "hosting.serverPages[0].progressivePolicy must be an own data field",
      },
      {
        name: "V2 malformed progressive policy",
        mutate(build) {
          replaceServerPage(
            build,
            progressiveServerPage({ ...profilePolicy, maxBoundaryCount: 0 }),
          );
        },
        expectedMessage: "progressivePolicy.maxBoundaryCount must be a positive safe integer",
      },
      {
        name: "V2 policy differs from the selected immutable profile",
        mutate(build) {
          replaceServerPage(
            build,
            progressiveServerPage({
              ...profilePolicy,
              maxBoundaryCount: profilePolicy.maxBoundaryCount + 1,
            }),
          );
        },
        expectedMessage: "progressivePolicy does not match the selected deployment profile",
      },
      {
        name: "V2 accessor policy property",
        mutate(build) {
          const page = progressiveServerPage(profilePolicy);

          Object.defineProperty(page, "progressivePolicy", {
            configurable: true,
            enumerable: true,
            get() {
              accessorCalls += 1;

              return profilePolicy;
            },
          });
          replaceServerPage(build, page);
        },
        expectedMessage: "hosting.serverPages[0].progressivePolicy must be an own data field",
      },
      {
        name: "V2 accessor progressive policy",
        mutate(build) {
          const accessorPolicy: MutableProgressivePolicy = { ...profilePolicy };

          Object.defineProperty(accessorPolicy, "maxQueuedBytes", {
            configurable: true,
            enumerable: true,
            get() {
              accessorCalls += 1;

              return profilePolicy.maxQueuedBytes;
            },
          });
          replaceServerPage(build, progressiveServerPage(accessorPolicy));
        },
        expectedMessage: "progressivePolicy must contain exactly its own data fields",
      },
      {
        name: "unsupported route view",
        mutate(build) {
          replaceServerPage(build, { ...serverPage(), view: "missing" });
        },
        expectedMessage: "hosting.serverPages[0].view is unsupported",
      },
      {
        name: "accessor route view",
        mutate(build) {
          const page = serverPage();

          Object.defineProperty(page, "view", {
            configurable: true,
            enumerable: true,
            get() {
              accessorCalls += 1;

              return "page";
            },
          });
          replaceServerPage(build, page);
        },
        expectedMessage: "hosting.serverPages[0].view must be an own data field",
      },
      {
        name: "unmatched server map",
        mutate(build) {
          (build.serverFiles as Map<string, Blob>).delete(serverEntryPath);
        },
      },
      {
        name: "unexpected V3 record field",
        mutate(build) {
          (build.hosting as unknown as { debug: boolean }).debug = true;
        },
      },
      {
        name: "server digest mismatch",
        mutate(build) {
          (build.hosting.serverArtifacts[0] as { sha256: string }).sha256 = "0".repeat(64);
        },
      },
      {
        name: "unsafe server path",
        mutate(build) {
          const serverFiles = build.serverFiles as Map<string, Blob>;
          const blob = serverFiles.get(serverEntryPath)!;

          serverFiles.delete(serverEntryPath);
          serverFiles.set("../outside.mjs", blob);
          (build.hosting.serverArtifacts[0] as { path: string }).path = "../outside.mjs";
          (
            build.hosting.serverPages[0] as unknown as { serverEntry: { path: string } }
          ).serverEntry.path = "../outside.mjs";
        },
      },
      {
        name: "Windows drive-absolute server path",
        mutate(build) {
          const serverFiles = build.serverFiles as Map<string, Blob>;
          const blob = serverFiles.get(serverEntryPath)!;

          serverFiles.delete(serverEntryPath);
          serverFiles.set("C:/outside.mjs", blob);
          (build.hosting.serverArtifacts[0] as { path: string }).path = "C:/outside.mjs";
          (
            build.hosting.serverPages[0] as unknown as { serverEntry: { path: string } }
          ).serverEntry.path = "C:/outside.mjs";
        },
      },
      {
        name: "backslash server path",
        mutate(build) {
          const serverFiles = build.serverFiles as Map<string, Blob>;
          const blob = serverFiles.get(serverEntryPath)!;

          serverFiles.delete(serverEntryPath);
          serverFiles.set("server\\dispatcher.mjs", blob);
          (build.hosting.serverArtifacts[0] as { path: string }).path = "server\\dispatcher.mjs";
          (
            build.hosting.serverPages[0] as unknown as { serverEntry: { path: string } }
          ).serverEntry.path = "server\\dispatcher.mjs";
        },
      },
      {
        name: "missing managed resume asset",
        mutate(build) {
          const page = build.hosting.serverPages[0] as { resumeAsset: string };

          page.resumeAsset = "/assets/not-captured.js";
        },
      },
      {
        name: "multiple generated dispatcher entries",
        mutate(build) {
          const serverFiles = build.serverFiles as Map<string, Blob>;
          const pages = build.hosting.serverPages as unknown as HostingServerPagePlan[];
          const artifacts = build.hosting.serverArtifacts as { path: string; sha256: string }[];
          const secondPath = "server/second-dispatcher.mjs";

          serverFiles.set(secondPath, new Blob([secondServerSource]));
          artifacts.push({ path: secondPath, sha256: secondServerDigest });
          pages.push(
            serverPage({
              routeId: "other",
              serverEntry: { path: secondPath, exportName: "entry" },
            }),
          );
        },
      },
      {
        name: "mixed route build identities",
        mutate(build) {
          const pages = build.hosting.serverPages as unknown as HostingServerPagePlan[];

          pages.push(serverPage({ routeId: "other", buildIdentity: "different-build" }));
        },
      },
    ];

    for (const scenario of invalidCaptures) {
      const { build } = await serverFixture();
      let executorCalls = 0;

      scenario.mutate(build);

      const executor: ServerEntryExecutor = async () => {
        executorCalls += 1;

        return requestEntry(serverBuildIdentity, async () => undefined);
      };

      const pending = createHost(build, undefined, executor);

      if (scenario.expectedMessage === undefined)
        await expect(pending).rejects.toBeInstanceOf(TypeError);
      else await expect(pending).rejects.toThrow(scenario.expectedMessage);

      expect(executorCalls).toBe(0);
    }

    expect(accessorCalls).toBe(0);
  });

  test("rejects an executor build-identity or returned route-identity mismatch", async () => {
    const wrongBuild = await serverFixture();

    await expect(
      (async () => {
        const host = await createHost(wrongBuild.build, undefined, async () =>
          requestEntry("another-build", async () => documentOutcome()),
        );

        return host.handle(request("/dashboard/home", { headers: { accept: "text/html" } }));
      })(),
    ).rejects.toBeInstanceOf(TypeError);

    const wrongRoute = await serverFixture();
    const host = await createHost(wrongRoute.build, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => documentOutcome("not-captured")),
    );

    await expect(
      host.handle(request("/dashboard/home", { headers: { accept: "text/html" } })),
    ).rejects.toBeInstanceOf(TypeError);
  });

  test("matches the captured not-found plan when a page shares its route ID", async () => {
    const policy = resolveNativeTargetPolicy({
      version: 1,
      runtime: "node",
      profile: "fetch",
    }).progressivePolicy;
    const notFoundPlan = {
      ...progressiveServerPage(policy),
      view: "not-found",
    } as unknown as HostingServerPagePlan;
    const pagePlan = serverPage({ view: "page" });
    const { build } = await serverFixture([notFoundPlan, pagePlan]);
    const responseBody = "captured not-found view";
    const host = await createHost(build, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => ({
        kind: "progressive-document",
        routeId: "home",
        view: "not-found",
        response: new Response(responseBody, { status: 404 }),
      })),
    );

    const response = await host.handle(
      request("/dashboard/home", { headers: { accept: "text/html" } }),
    );

    expect(response?.status).toBe(404);
    expect(await response?.text()).toBe(responseBody);
  });

  test("projects safe not-found and failure outcomes for GET and HEAD", async () => {
    const diagnostic = "</pre><script>alert(1)</script>&";
    const failure = new Error(diagnostic);
    const projection = projectServerError(failure);
    const serializedProjection = JSON.stringify(projection, null, 2);

    if (typeof serializedProjection !== "string")
      throw new Error("Expected a serializable public error projection");

    const escapedProjection = serializedProjection
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
    const cases: readonly {
      readonly outcome: ServerRequestOutcome;
      readonly status: number;
      readonly html: string;
    }[] = [
      {
        outcome: { kind: "not-found", routeId: "home" },
        status: 404,
        html: "<!doctype html><html><head></head><body><h1>Not Found</h1></body></html>",
      },
      {
        outcome: { kind: "failure", routeId: "home", error: failure },
        status: 500,
        html:
          "<!doctype html><html><head></head><body><h1>Internal Server Error</h1><pre>" +
          escapedProjection +
          "</pre></body></html>",
      },
    ];

    for (const { outcome, status, html } of cases) {
      const { build } = await serverFixture();
      const host = await createHost(build, undefined, async () =>
        requestEntry(serverBuildIdentity, async () => outcome),
      );

      for (const method of ["GET", "HEAD"]) {
        const response = await host.handle(
          request("/dashboard/home", { method, headers: { accept: "text/html" } }),
        );

        if (!response) throw new Error("Expected a terminal route response");

        expect(response.status).toBe(status);
        expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
        expect(response.headers.get("content-length")).toBe(
          String(Buffer.byteLength(html, "utf8")),
        );

        if (method === "HEAD") expect(response.body).toBeNull();
        else {
          const body = await response.text();

          expect(body).toBe(html);
          expect(body).not.toContain("</pre><script>");
        }
      }
    }
  });

  test("preserves selected failure headers and rejects malformed header metadata", async () => {
    const selectedHeaders = new Headers();

    selectedHeaders.set("x-selected-error-route", "root-boundary");
    selectedHeaders.append("set-cookie", "session=one; Path=/");
    selectedHeaders.append("set-cookie", "csrf=two; Path=/");
    const outcome: ServerRequestOutcome = {
      kind: "failure",
      routeId: "home",
      error: new Error("selected header failure"),
      headers: selectedHeaders,
    };
    const { build } = await serverFixture();
    const host = await createHost(build, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => outcome),
    );
    let getContentLength: string | null = null;

    for (const method of ["GET", "HEAD"]) {
      const response = await host.handle(
        request("/dashboard/home", { method, headers: { accept: "text/html" } }),
      );

      if (!response) throw new Error("Expected a terminal route response");

      expect(response.status).toBe(500);
      expect(response.headers.get("x-selected-error-route")).toBe("root-boundary");
      expect(response.headers.getSetCookie()).toStrictEqual([
        "session=one; Path=/",
        "csrf=two; Path=/",
      ]);
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(response.headers.get("content-length")).not.toBeNull();

      if (method === "HEAD") {
        expect(response.body).toBeNull();
        expect(response.headers.get("content-length")).toBe(getContentLength);
      } else {
        const body = await response.text();

        expect(body).toContain("<h1>Internal Server Error</h1>");
        getContentLength = String(Buffer.byteLength(body, "utf8"));
        expect(response.headers.get("content-length")).toBe(getContentLength);
      }
    }

    const accessorHeaders = {
      kind: "failure",
      routeId: "home",
      error: new Error("malformed header metadata"),
    } as unknown as ServerRequestOutcome;

    Object.defineProperty(accessorHeaders, "headers", {
      enumerable: true,
      get() {
        throw new Error("Failure headers must not be read through an accessor");
      },
    });
    const { build: accessorBuild } = await serverFixture();
    const accessorHost = await createHost(accessorBuild, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => accessorHeaders),
    );

    await expect(
      accessorHost.handle(request("/dashboard/home", { headers: { accept: "text/html" } })),
    ).rejects.toBeInstanceOf(TypeError);

    const nonEnumerableHeaders = {
      kind: "failure",
      routeId: "home",
      error: new Error("non-enumerable header metadata"),
    } as unknown as ServerRequestOutcome;

    Object.defineProperty(nonEnumerableHeaders, "headers", {
      value: selectedHeaders,
      enumerable: false,
    });
    const { build: nonEnumerableBuild } = await serverFixture();
    const nonEnumerableHost = await createHost(nonEnumerableBuild, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => nonEnumerableHeaders),
    );

    await expect(
      nonEnumerableHost.handle(request("/dashboard/home", { headers: { accept: "text/html" } })),
    ).rejects.toBeInstanceOf(TypeError);

    const inheritedHeaders = Object.assign(Object.create({ headers: selectedHeaders }), {
      kind: "failure",
      routeId: "home",
      error: new Error("inherited header metadata"),
    }) as unknown as ServerRequestOutcome;
    const { build: inheritedBuild } = await serverFixture();
    const inheritedHost = await createHost(inheritedBuild, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => inheritedHeaders),
    );

    await expect(
      inheritedHost.handle(request("/dashboard/home", { headers: { accept: "text/html" } })),
    ).rejects.toBeInstanceOf(TypeError);

    const notFoundWithHeaders = {
      kind: "not-found",
      routeId: "home",
      headers: selectedHeaders,
    } as unknown as ServerRequestOutcome;
    const { build: notFoundBuild } = await serverFixture();
    const notFoundHost = await createHost(notFoundBuild, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => notFoundWithHeaders),
    );

    await expect(
      notFoundHost.handle(request("/dashboard/home", { headers: { accept: "text/html" } })),
    ).rejects.toBeInstanceOf(TypeError);
  });

  test("uses buffered precommit status for page and not-found documents", async () => {
    const cases: readonly {
      readonly serverPages: readonly HostingServerPagePlan[];
      readonly outcome: ServerRequestOutcome;
      readonly status: number;
    }[] = [
      {
        serverPages: [serverPage()],
        outcome: { kind: "document", routeId: "home", html: "<p>page error</p>", status: 500 },
        status: 500,
      },
      {
        serverPages: [serverPage(), serverPage({ view: "not-found" })],
        outcome: {
          kind: "document",
          routeId: "home",
          view: "not-found",
          html: "<p>not found</p>",
          status: 404,
        },
        status: 404,
      },
      {
        serverPages: [serverPage()],
        outcome: { kind: "document", routeId: "home", html: "<p>custom status</p>", status: 418 },
        status: 418,
      },
    ];

    for (const { serverPages, outcome, status } of cases) {
      const { build } = await serverFixture(serverPages);
      const host = await createHost(build, undefined, async () =>
        requestEntry(serverBuildIdentity, async () => outcome),
      );

      for (const method of ["GET", "HEAD"]) {
        const response = await host.handle(
          request("/dashboard/home", { method, headers: { accept: "text/html" } }),
        );

        if (!response) throw new Error("Expected a document response");

        expect(response.status).toBe(status);
        if (method === "HEAD") expect(response.body).toBeNull();
      }
    }
  });

  test("rejects unknown and malformed terminal outcomes", async () => {
    const invalidOutcomes = [
      { kind: "unrecognized", routeId: "home" },
      {
        kind: "failure",
        routeId: "home",
        view: "page",
        error: new Error("private diagnostic"),
        extra: true,
      },
    ] as unknown as ServerRequestOutcome[];

    for (const outcome of invalidOutcomes) {
      const { build } = await serverFixture();
      const host = await createHost(build, undefined, async () =>
        requestEntry(serverBuildIdentity, async () => outcome),
      );

      await expect(
        host.handle(request("/dashboard/home", { headers: { accept: "text/html" } })),
      ).rejects.toBeInstanceOf(TypeError);
    }
  });

  test("projects layered route headers and separate cookies into GET and HEAD documents", async () => {
    const { build } = await serverFixture();
    const html = "<p>layered headers</p>";
    const program: RouteHeaderProgramV1 = {
      version: 1,
      layers: [
        [
          ["X-Theme", "root"],
          ["X-Root-Only", "retained"],
          ["Vary", "Accept-Encoding"],
          ["Set-Cookie", "root=one; Path=/; HttpOnly"],
          ["set-cookie", "shared=root; Path=/"],
        ],
        [],
        [
          ["x-theme", "leaf-first"],
          ["X-THEME", "leaf-final"],
          ["vary", "Accept-Language"],
          ["SET-COOKIE", "shared=leaf; Path=/dashboard"],
          ["Set-Cookie", "leaf=two; Expires=Wed, 21 Oct 2037 07:28:00 GMT; Path=/"],
        ],
      ],
    };
    const originalProgram = JSON.stringify(program);
    const host = await createHost(build, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => ({
        kind: "document",
        routeId: "home",
        html,
        headers: resolveRouteHeaders(program),
      })),
    );

    for (const method of ["GET", "HEAD"]) {
      const response = await host.handle(
        request("/dashboard/home", { method, headers: { accept: "text/html" } }),
      );

      if (!response) throw new Error("Expected a document response");

      expect(response.status).toBe(200);
      expect(response.headers.get("x-theme")).toBe("leaf-final");
      expect(response.headers.get("x-root-only")).toBe("retained");
      expect(response.headers.get("vary")).toBe("Accept-Language");
      expect(response.headers.getSetCookie()).toStrictEqual([
        "root=one; Path=/; HttpOnly",
        "shared=root; Path=/",
        "shared=leaf; Path=/dashboard",
        "leaf=two; Expires=Wed, 21 Oct 2037 07:28:00 GMT; Path=/",
      ]);

      if (method === "HEAD") expect(response.body).toBeNull();
      else expect(await response.text()).toBe(html);
    }

    expect(JSON.stringify(program)).toBe(originalProgram);
  });

  test("defaults document metadata from UTF-8 HTML bytes for GET and HEAD", async () => {
    const { build } = await serverFixture();
    const html = "<p>é漢</p>";
    const host = await createHost(build, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => ({ kind: "document", routeId: "home", html })),
    );

    const get = await host.handle(request("/dashboard/home", { headers: { accept: "text/html" } }));
    const head = await host.handle(
      request("/dashboard/home", { method: "HEAD", headers: { accept: "text/html" } }),
    );

    expect(get?.status).toBe(200);
    expect(get?.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(get?.headers.get("content-length")).toBe("12");
    expect(await get?.text()).toBe(html);
    expect(head?.status).toBe(get?.status);
    expect(head?.headers.get("content-type")).toBe(get?.headers.get("content-type"));
    expect(head?.headers.get("content-length")).toBe("12");
    expect(head?.body).toBeNull();
  });

  test("rejects a document status whose supplied value is not numeric", async () => {
    const { build } = await serverFixture();
    const outcome = {
      kind: "document",
      routeId: "home",
      html: "<p>not a fallback</p>",
      status: "200",
    } as unknown as ServerRequestOutcome;
    const host = await createHost(build, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => outcome),
    );

    await expect(
      host.handle(request("/dashboard/home", { headers: { accept: "text/html" } })),
    ).rejects.toBeInstanceOf(TypeError);
  });

  test("preserves generic page document and progressive response statuses", async () => {
    const { build } = await serverFixture();
    const documentHost = await createHost(build, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => ({
        kind: "document",
        routeId: "home",
        html: "<p>custom page status</p>",
        status: 418,
      })),
    );
    const document = await documentHost.handle(
      request("/dashboard/home", { headers: { accept: "text/html" } }),
    );

    expect(document?.status).toBe(418);

    const policy = resolveNativeTargetPolicy({
      version: 1,
      runtime: "node",
      profile: "fetch",
    }).progressivePolicy;
    const progressivePlan = progressiveServerPage(policy) as unknown as HostingServerPagePlan;
    const { build: progressiveBuild } = await serverFixture([progressivePlan]);
    const progressiveHost = await createHost(progressiveBuild, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => ({
        kind: "progressive-document",
        routeId: "home",
        response: new Response("<p>custom page status</p>", { status: 201 }),
      })),
    );
    const progressive = await progressiveHost.handle(
      request("/dashboard/home", { headers: { accept: "text/html" } }),
    );

    expect(progressive?.status).toBe(201);
  });

  test("rejects not-found documents and responses outside 404/500", async () => {
    const notFoundPages = [serverPage(), serverPage({ view: "not-found" })];
    const { build } = await serverFixture(notFoundPages);
    const documentHost = await createHost(build, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => ({
        kind: "document",
        routeId: "home",
        view: "not-found",
        html: "<p>not found</p>",
        status: 200,
      })),
    );

    await expect(
      documentHost.handle(request("/dashboard/home", { headers: { accept: "text/html" } })),
    ).rejects.toBeInstanceOf(TypeError);

    const policy = resolveNativeTargetPolicy({
      version: 1,
      runtime: "node",
      profile: "fetch",
    }).progressivePolicy;
    const progressivePages = [
      serverPage(),
      { ...progressiveServerPage(policy), view: "not-found" } as unknown as HostingServerPagePlan,
    ];
    const { build: progressiveBuild } = await serverFixture(progressivePages);
    const progressiveHost = await createHost(progressiveBuild, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => ({
        kind: "progressive-document",
        routeId: "home",
        view: "not-found",
        response: new Response("<p>not found</p>", { status: 200 }),
      })),
    );

    await expect(
      progressiveHost.handle(request("/dashboard/home", { headers: { accept: "text/html" } })),
    ).rejects.toBeInstanceOf(TypeError);
  });

  test("serves ordinary route data with the actual Host HTTP validators", async () => {
    const routePath = "/dashboard/home?view=one";
    let loaderValue = "hello";
    let authoredValidators = false;
    let loaderFailure = false;
    let cacheControl: string | undefined = "public, max-age=60";
    let sessionSequence = 0;
    const host = await routeDataHost(async (actualRequest, context) => {
      if (
        context.routeDataRequest?.mediaType !== "application/vnd.hesperia.route-data+json;version=1"
      )
        throw new Error("expected the Host-selected route-data request");

      const session = createServerRenderSession("route-data-test-" + sessionSequence++);

      try {
        const lookalike = { type: "text", value: loaderValue };
        const shared = { label: "one shared value" };
        const ordinary: Record<string, unknown> = {
          lookalike,
          shared,
          date: new Date("2020-01-02T00:00:00.000Z"),
          map: new Map([["shared", shared]]),
          set: new Set([shared]),
          bigint: 7n,
          notANumber: Number.NaN,
          negativeZero: -0,
        };

        ordinary.self = ordinary;
        const actions: MatchedRouteLoadActionV1[] = [
          { producingRouteId: "layout:root", load: () => lookalike },
          { producingRouteId: "layout:child", load: () => undefined },
          {
            producingRouteId: "home",
            load: () => {
              if (loaderFailure) throw new Error("actual route loader failure");

              return ordinary;
            },
          },
        ];
        const loadContext: Route.LoadContext = {
          request: actualRequest,
          canonicalMount: context.mountPath,
          routeId: "home",
          params: {},
          querySearch: new URL(actualRequest.url).search,
        };
        const loadOutcome = await executeMatchedRouteLoadProgram(
          { version: 1, actions },
          loadContext,
          (value) => validateServerRouteLoadValue(session.owner, value),
        );

        if (loadOutcome.kind !== "values" && loadOutcome.kind !== "failure")
          throw new Error("expected the ordinary route-loader outcome");

        const headers = new Headers({ vary: "Origin" });

        if (cacheControl !== undefined) headers.set("cache-control", cacheControl);

        if (authoredValidators) {
          headers.set("etag", String.fromCharCode(34) + "route-authored" + String.fromCharCode(34));
          headers.set("last-modified", "Wed, 21 Oct 2015 07:28:00 GMT");
        }

        return {
          kind: "route-data",
          buildIdentity: serverBuildIdentity,
          renderIdentity: "route-data-render-identity",
          view: "page",
          routeId: "home",
          params: {},
          querySearch: new URL(actualRequest.url).search,
          status: loadOutcome.kind === "failure" ? (500 as const) : (200 as const),
          transfer: { version: 1, graph: encodeResumeGraph(loadOutcome.values) },
          ...(loadOutcome.kind === "failure"
            ? {
                failure: {
                  producingRouteId: loadOutcome.producingRouteId,
                  error: projectServerError(loadOutcome.cause),
                },
              }
            : {}),
          headers,
        };
      } finally {
        await session.dispose();
      }
    });
    const get = await host.handle(
      request(routePath, {
        headers: { accept: "application/vnd.hesperia.route-data+json;version=1" },
      }),
    );

    if (!get) throw new Error("expected a route-data response");

    const body = await get.text();
    const envelope = JSON.parse(body) as {
      readonly transfer: { readonly version: number; readonly graph: ResumeGraph };
    };

    expect(get.status).toBe(200);
    expect(Object.keys(envelope.transfer).sort()).toEqual(["graph", "version"]);
    expect(envelope.transfer.version).toBe(1);
    expect(get.headers.get("content-type")).toBe(
      "application/vnd.hesperia.route-data+json;version=1",
    );
    expect(get.headers.get("vary")).toBe("Origin, Accept");
    expect(get.headers.get("cache-control")).toBe("public, max-age=60");
    expect(get.headers.get("content-length")).toBe(
      String(new TextEncoder().encode(body).byteLength),
    );
    const firstTag = get.headers.get("etag");

    if (!firstTag) throw new Error("expected a generated route-data ETag");

    expect(firstTag).toBe(
      String.fromCharCode(34) + (await sha256Hex(body)) + String.fromCharCode(34),
    );

    const decoded = decodeResumeGraph(envelope.transfer.graph);

    if (!Array.isArray(decoded)) throw new Error("expected the complete loader value population");

    const values = decoded as readonly {
      readonly producingRouteId: string;
      readonly value: unknown;
    }[];
    const lookalike = values[0]?.value as { readonly type: string; readonly value: string };
    const richValue = values[2]?.value as Record<string, unknown>;

    expect(values.map(({ producingRouteId }) => producingRouteId)).toEqual([
      "layout:root",
      "layout:child",
      "home",
    ]);
    expect(lookalike).toEqual({ type: "text", value: "hello" });
    expect(values[1]?.value).toBeUndefined();
    expect(richValue.lookalike).toBe(lookalike);
    expect(richValue.self).toBe(richValue);
    expect(richValue.date).toBeInstanceOf(Date);
    expect((richValue.map as Map<string, unknown>).get("shared")).toBe(richValue.shared);
    expect((richValue.set as Set<unknown>).has(richValue.shared)).toBe(true);
    expect(richValue.bigint).toBe(7n);
    expect(Number.isNaN(richValue.notANumber)).toBe(true);
    expect(Object.is(richValue.negativeZero, -0)).toBe(true);

    const html = await host.handle(request(routePath, { headers: { accept: "text/html" } }));

    if (!html) throw new Error("expected the HTML representation");

    expect(html.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(html.headers.get("vary")).toBe("Accept");
    expect(await html.text()).toContain("<!doctype html>");

    const htmlHead = await host.handle(
      request(routePath, {
        method: "HEAD",
        headers: { accept: "text/html" },
      }),
    );

    if (!htmlHead) throw new Error("expected the HTML HEAD representation");

    expect(htmlHead.status).toBe(html.status);
    expect(htmlHead.headers.get("content-type")).toBe(html.headers.get("content-type"));
    expect(htmlHead.headers.get("content-length")).toBe(html.headers.get("content-length"));
    expect(htmlHead.headers.get("vary")).toBe(html.headers.get("vary"));
    expect(htmlHead.body).toBeNull();

    const head = await host.handle(
      request(routePath, {
        method: "HEAD",
        headers: { accept: "application/vnd.hesperia.route-data+json;version=1" },
      }),
    );

    expect(head?.status).toBe(200);
    expect(head?.headers.get("content-length")).toBe(
      String(new TextEncoder().encode(body).byteLength),
    );
    expect(head?.headers.get("etag")).toBe(firstTag);
    expect(head?.body).toBeNull();

    const unchanged = await host.handle(
      request(routePath, {
        headers: {
          accept: "application/vnd.hesperia.route-data+json;version=1",
          "if-none-match": firstTag,
        },
      }),
    );

    expect(unchanged?.status).toBe(304);
    expect(unchanged?.headers.get("content-length")).toBeNull();
    expect(unchanged?.body).toBeNull();

    loaderValue = "changed loader data";
    const changed = await host.handle(
      request(routePath, {
        headers: { accept: "application/vnd.hesperia.route-data+json;version=1" },
      }),
    );

    if (!changed) throw new Error("expected changed route data");

    const changedBody = await changed.text();
    const changedTag = changed.headers.get("etag");

    expect(changed.status).toBe(200);
    expect(changedTag).not.toBe(firstTag);
    expect(changed.headers.get("content-length")).toBe(
      String(new TextEncoder().encode(changedBody).byteLength),
    );
    expect(changedTag).toBe(
      String.fromCharCode(34) + (await sha256Hex(changedBody)) + String.fromCharCode(34),
    );

    const stale = await host.handle(
      request(routePath, {
        headers: {
          accept: "application/vnd.hesperia.route-data+json;version=1",
          "if-none-match": firstTag,
        },
      }),
    );

    expect(stale?.status).toBe(200);
    await stale?.body?.cancel();

    cacheControl = undefined;
    const omittedDirective = await host.handle(
      request(routePath, {
        headers: { accept: "application/vnd.hesperia.route-data+json;version=1" },
      }),
    );

    expect(omittedDirective?.headers.get("cache-control")).toBeNull();
    await omittedDirective?.body?.cancel();

    cacheControl = "public, max-age=60";
    authoredValidators = true;
    loaderValue = "authored validator data";
    const authored = await host.handle(
      request(routePath, {
        headers: { accept: "application/vnd.hesperia.route-data+json;version=1" },
      }),
    );

    if (!authored) throw new Error("expected authored route validators");

    const authoredBody = await authored.text();
    const authoredTag = String.fromCharCode(34) + "route-authored" + String.fromCharCode(34);

    expect(authored.headers.get("etag")).toBe(authoredTag);
    expect(authored.headers.get("etag")).not.toBe(
      String.fromCharCode(34) + (await sha256Hex(authoredBody)) + String.fromCharCode(34),
    );
    expect(authored.headers.get("last-modified")).toBe("Wed, 21 Oct 2015 07:28:00 GMT");
    expect(authored.headers.get("cache-control")).toBe("public, max-age=60");

    const authoredNotModified = await host.handle(
      request(routePath, {
        headers: {
          accept: "application/vnd.hesperia.route-data+json;version=1",
          "if-none-match": authoredTag,
        },
      }),
    );

    expect(authoredNotModified?.status).toBe(304);
    expect(authoredNotModified?.headers.get("etag")).toBe(authoredTag);
    expect(authoredNotModified?.headers.get("content-length")).toBeNull();
    expect(authoredNotModified?.body).toBeNull();

    const authoredModified = await host.handle(
      request(routePath, {
        headers: {
          accept: "application/vnd.hesperia.route-data+json;version=1",
          "if-modified-since": "Wed, 21 Oct 2015 07:28:00 GMT",
        },
      }),
    );

    expect(authoredModified?.status).toBe(304);
    expect(authoredModified?.headers.get("last-modified")).toBe("Wed, 21 Oct 2015 07:28:00 GMT");

    const authoredFailed = await host.handle(
      request(routePath, {
        headers: {
          accept: "application/vnd.hesperia.route-data+json;version=1",
          "if-match": String.fromCharCode(34) + "other" + String.fromCharCode(34),
        },
      }),
    );

    expect(authoredFailed?.status).toBe(412);
    expect(authoredFailed?.headers.get("etag")).toBe(authoredTag);
    expect(authoredFailed?.headers.get("content-length")).toBeNull();
    expect(authoredFailed?.body).toBeNull();

    loaderFailure = true;
    const failed = await host.handle(
      request(routePath, {
        headers: {
          accept: "application/vnd.hesperia.route-data+json;version=1",
          "if-none-match": authoredTag,
        },
      }),
    );

    if (!failed) throw new Error("expected the actual loader failure response");

    expect(failed.status).toBe(500);
    expect(failed.headers.get("etag")).toBe(authoredTag);

    const failedEnvelope = JSON.parse(await failed.text()) as {
      readonly failure: { readonly producingRouteId: string };
      readonly transfer: { readonly graph: ResumeGraph };
    };

    expect(failedEnvelope.failure.producingRouteId).toBe("home");
    expect(decodeResumeGraph(failedEnvelope.transfer.graph)).toEqual([
      {
        producingRouteId: "layout:root",
        value: { type: "text", value: "authored validator data" },
      },
      { producingRouteId: "layout:child", value: undefined },
    ]);

    const failedHead = await host.handle(
      request(routePath, {
        method: "HEAD",
        headers: {
          accept: "application/vnd.hesperia.route-data+json;version=1",
          "if-match": String.fromCharCode(34) + "other" + String.fromCharCode(34),
        },
      }),
    );

    expect(failedHead?.status).toBe(500);
    expect(failedHead?.body).toBeNull();
  });

  test.each(["native-reference", "render-reference"] as const)(
    "rejects an actual %s result before the next loader",
    async (referenceType) => {
      let laterCalls = 0;
      let sessionSequence = 0;
      const host = await routeDataHost(async (actualRequest, context) => {
        if (
          context.routeDataRequest?.mediaType !==
          "application/vnd.hesperia.route-data+json;version=1"
        )
          throw new Error("expected the Host-selected route-data request");

        const session = createServerRenderSession("route-data-provenance-" + sessionSequence++);

        try {
          const renderedValue =
            referenceType === "native-reference"
              ? keyedText(session.owner, "loader-reference", () => "actual server text")
              : component(
                  session.owner,
                  defineComponent(() => "actual component output"),
                  {},
                  "loader-reference",
                );
          const graph = encodeResumeGraph(renderedValue);
          const root = graph.root;

          if (root === null || typeof root !== "object" || root.type !== "reference")
            throw new Error("The actual rendered result has no reference graph root");

          const reference = graph.objects[root.value];

          expect(reference).toMatchObject({ type: referenceType, response: session.identity });

          if (referenceType === "render-reference") {
            expect(reference).toMatchObject({
              owner: session.owner.identity,
              slot: "loader-reference",
              output: "actual component output",
            });
            expect(graph.objects.some((entry) => entry.type === "native-reference")).toBe(false);
          }

          const laterLoad: Route.Load = () => {
            laterCalls += 1;
            return "must not run";
          };
          const actions: MatchedRouteLoadActionV1[] = [
            { producingRouteId: "layout:root", load: () => renderedValue },
            { producingRouteId: "layout:child", load: laterLoad },
            { producingRouteId: "home", load: laterLoad },
          ];
          const loadContext: Route.LoadContext = {
            request: actualRequest,
            canonicalMount: context.mountPath,
            routeId: "home",
            params: {},
            querySearch: new URL(actualRequest.url).search,
          };
          const loadOutcome = await executeMatchedRouteLoadProgram(
            { version: 1, actions },
            loadContext,
            (value) => validateServerRouteLoadValue(session.owner, value),
          );

          if (loadOutcome.kind !== "failure")
            throw new Error("expected actual framework output to fail loader validation");

          expect(loadOutcome.cause).toBeInstanceOf(RenderFault);
          expect(loadOutcome.cause).toMatchObject({
            kind: "route-data",
            message: "A route loader result cannot contain rendered references",
          });

          return {
            kind: "route-data",
            buildIdentity: serverBuildIdentity,
            renderIdentity: "route-data-render-identity",
            view: "page",
            routeId: "home",
            params: {},
            querySearch: new URL(actualRequest.url).search,
            status: 500,
            transfer: { version: 1, graph: encodeResumeGraph(loadOutcome.values) },
            failure: {
              producingRouteId: loadOutcome.producingRouteId,
              error: projectServerError(loadOutcome.cause),
            },
          };
        } finally {
          await session.dispose();
        }
      });
      const response = await host.handle(
        request("/dashboard/home", {
          headers: { accept: "application/vnd.hesperia.route-data+json;version=1" },
        }),
      );

      if (!response) throw new Error("expected a failed route-data response");

      const envelope = JSON.parse(await response.text()) as {
        readonly transfer: { readonly version: number; readonly graph: ResumeGraph };
        readonly failure: { readonly producingRouteId: string; readonly error: unknown };
      };

      expect(response.status).toBe(500);
      expect(envelope.failure.producingRouteId).toBe("layout:root");
      expect(envelope.failure.error).toMatchObject({
        status: 500,
        message: "Internal Server Error",
      });
      expect(decodeResumeGraph(envelope.transfer.graph)).toEqual([]);
      expect(laterCalls).toBe(0);
    },
  );

  test("cancels a native raw response body for HEAD and preserves response metadata", async () => {
    const { build } = await serverFixture();
    let cancelCount = 0;
    const nativeResponse = new Response(
      new ReadableStream<Uint8Array>({
        cancel() {
          cancelCount += 1;
        },
      }),
      {
        status: 207,
        statusText: "Multi-Status",
        headers: { "content-type": "application/octet-stream", "x-native-response": "preserved" },
      },
    );
    const host = await createHost(build, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => ({
        kind: "raw-response",
        routeId: "home",
        response: nativeResponse,
      })),
    );

    const head = await host.handle(
      request("/dashboard/home", { method: "HEAD", headers: { accept: "text/html" } }),
    );

    expect(cancelCount).toBe(1);
    expect(head?.status).toBe(207);
    expect(head?.statusText).toBe("Multi-Status");
    expect(head?.headers.get("content-type")).toBe("application/octet-stream");
    expect(head?.headers.get("x-native-response")).toBe("preserved");
    expect(head?.body).toBeNull();
  });

  test("preserves native redirect locations and rejects invalid redirect statuses", async () => {
    const { build } = await serverFixture();
    const redirectHost = await createHost(build, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => ({
        kind: "redirect",
        routeId: "home",
        status: 302,
        location: "../account?continue=1#settings",
      })),
    );
    const redirect = await redirectHost.handle(
      request("/dashboard/home", { headers: { accept: "text/html" } }),
    );

    expect(redirect?.status).toBe(302);
    expect(redirect?.headers.get("location")).toBe("../account?continue=1#settings");
    expect(redirect?.body).toBeNull();

    const { build: invalidBuild } = await serverFixture();
    const invalidHost = await createHost(invalidBuild, undefined, async () =>
      requestEntry(serverBuildIdentity, async () => ({
        kind: "redirect",
        routeId: "home",
        status: 200,
        location: "/should-not-fallback",
      })),
    );

    await expect(
      invalidHost.handle(request("/dashboard/home", { headers: { accept: "text/html" } })),
    ).rejects.toThrow();
  });

  test("waits for a complete document and rejects renderer failure before returning a response", async () => {
    const { build } = await serverFixture();
    let releaseDocument!: () => void;
    let releaseFailure!: () => void;
    let beginDocument!: () => void;
    let beginFailure!: () => void;
    const documentGate = new Promise<void>((resolve) => {
      releaseDocument = resolve;
    });
    const failureGate = new Promise<void>((resolve) => {
      releaseFailure = resolve;
    });
    const documentStarted = new Promise<void>((resolve) => {
      beginDocument = resolve;
    });
    const failureStarted = new Promise<void>((resolve) => {
      beginFailure = resolve;
    });
    const failure = new Error("render failed before response commitment");
    const host = await createHost(build, undefined, async () =>
      requestEntry(serverBuildIdentity, async (incoming) => {
        const pathname = new URL(incoming.url).pathname;

        if (pathname === "/dashboard/slow") {
          beginDocument();
          await documentGate;

          return documentOutcome();
        }

        beginFailure();
        await failureGate;
        throw failure;
      }),
    );

    let documentSettled = false;
    const pendingDocument = host
      .handle(request("/dashboard/slow", { headers: { accept: "text/html" } }))
      .then((response) => {
        documentSettled = true;

        return response;
      });

    await documentStarted;
    expect(documentSettled).toBe(false);
    releaseDocument();
    expect((await pendingDocument)?.status).toBe(200);
    expect(documentSettled).toBe(true);

    let failureSettled = false;
    const pendingFailure = host
      .handle(request("/dashboard/failure", { headers: { accept: "text/html" } }))
      .then(
        (response) => {
          failureSettled = true;

          return { kind: "response" as const, response };
        },
        (error: unknown) => {
          failureSettled = true;

          return { kind: "rejection" as const, error };
        },
      );

    await failureStarted;
    expect(failureSettled).toBe(false);
    releaseFailure();
    const result = await pendingFailure;

    expect(result).toEqual({ kind: "rejection", error: failure });
    expect(failureSettled).toBe(true);
  });
});

test("retained managed hosting excludes old documents and drains its returned bytes", async () => {
  const { build, managedStartupSource } = await serverFixture();
  const resource = await createRetainedManagedHost(
    {
      hosting: {
        version: 1,
        mode: "production",
        standaloneMountURL: build.hosting.standaloneMountURL,
        startupAsset: build.hosting.startupAsset,
        assets: build.hosting.assets,
      },
      files: build.files,
    },
    { mountURL: "/retained" },
  );
  const handle = resource.host.handle;
  let response: Response | undefined;

  try {
    expect(handle(request("/retained/home", { headers: { accept: "text/html" } }))).toBeUndefined();
    expect(handle(request(`/retained${publicPath}`))).toBeUndefined();
    expect(handle(request(`/dashboard/_hesperia${managedStartupPath}`))).toBeUndefined();

    response = handle(request(`/retained/_hesperia${managedStartupPath}`));

    if (!response) throw new Error("Expected retained managed bytes");

    const closing = resource.close();
    let closed = false;

    void closing.then(() => {
      closed = true;
    });

    expect(resource.close()).toBe(closing);
    expect(() => handle(request(`/retained/_hesperia${managedStartupPath}`))).toThrow("closed");
    expect(closed).toBe(false);
    expect(await response.text()).toBe(managedStartupSource);

    await closing;

    expect(closed).toBe(true);
  } finally {
    if (response?.body && !response.bodyUsed) await response.body.cancel();

    await resource.close();
  }
});

describe("captured browser/static routing", () => {
  test("the captured classifier preserves mount, public and managed precedence with real page matches", async () => {
    const { captured } = await targetedBrowserFixture();
    const policy = await readBrowserStaticRouting(captured.inventory);
    const cases = [
      ["/dashboard/home?draft=1", { kind: "page", routeId: "home", status: 200 }],
      ["/dashboard/home/", { kind: "page", routeId: "home", status: 200 }],
      ["/dashboard/articles/hello%20world", { kind: "page", routeId: "article", status: 200 }],
      ["/dashboard/guide.txt", { kind: "public", urlPath: publicPath }],
      [
        "/dashboard/_hesperia/assets/missing.js",
        { kind: "managed", pathname: "/_hesperia/assets/missing.js" },
      ],
      ["/dashboard/home/index.html", { kind: "missing-page", status: 404 }],
      ["/dashboard/missing", { kind: "missing-page", status: 404 }],
      ["/dashboard/%", { kind: "missing-page", status: 404 }],
      ["/outside/home", { kind: "outside" }],
    ] as const;

    for (const [path, outcome] of cases)
      expect(classifyBrowserStaticPath(policy, new URL(`https://example.test${path}`))).toEqual(
        outcome,
      );

    expect(
      classifyBrowserStaticPath(policy, new URL("https://example.test/mounted/home"), "/mounted"),
    ).toEqual({ kind: "page", routeId: "home", status: 200 });
    expect(
      classifyBrowserStaticPath(policy, new URL("https://example.test/dashboard/home"), "/mounted"),
    ).toEqual({ kind: "outside" });
    expect(policy.mountURL).toBe("/dashboard");
    expect(policy.pages.map((page) => page.id)).toEqual(["article", "guide", "home"]);
  });

  test("routing admission checks actual digests, saved mount, public URLs and canonical text", async () => {
    const { captured, routing } = await targetedBrowserFixture();
    const inventory = captured.inventory;
    const cases = [
      {
        source: encodeBrowserStaticRouting({ ...routing, mountURL: "/different" }),
        message: "routing mount does not match",
      },
      {
        source: encodeBrowserStaticRouting({ ...routing, publicFiles: [] }),
        message: "routing public URLs do not match",
      },
      {
        source: encodeBrowserStaticRouting(routing).trimEnd(),
        message: "canonical JSON encoding",
      },
    ];

    for (const { source, message } of cases) {
      const digest = await sha256Hex(source);
      const hosting = {
        ...inventory.hosting,
        assets: inventory.hosting.assets.map((asset) =>
          asset.path === BROWSER_STATIC_ROUTING_ASSET ? { ...asset, sha256: digest } : asset,
        ),
      };
      const files = new Map(inventory.files).set(
        BROWSER_STATIC_ROUTING_ASSET,
        new Blob([source], { type: "application/json" }),
      );

      await expect(readBrowserStaticRouting({ ...inventory, hosting, files })).rejects.toThrow(
        message,
      );
    }

    const corrupt = new Map(inventory.files).set(
      BROWSER_STATIC_ROUTING_ASSET,
      new Blob([encodeBrowserStaticRouting(routing) + " "], { type: "application/json" }),
    );

    await expect(readBrowserStaticRouting({ ...inventory, files: corrupt })).rejects.toThrow(
      "asset digest mismatch",
    );

    const missingFiles = new Map(inventory.files);

    missingFiles.delete(BROWSER_STATIC_ROUTING_ASSET);

    await expect(
      readBrowserStaticRouting({
        ...inventory,
        hosting: {
          ...inventory.hosting,
          assets: inventory.hosting.assets.filter(
            (asset) => asset.path !== BROWSER_STATIC_ROUTING_ASSET,
          ),
        },
        files: missingFiles,
      }),
    ).rejects.toThrow("missing its static routing asset");
  });

  test("the closed routing snapshot rejects accessors, extra fields, sparse pages and unsupported outcomes", async () => {
    const { routing } = await targetedBrowserFixture();
    let reads = 0;
    const accessor = Object.defineProperty({ ...routing }, "pages", {
      get: () => {
        reads++;

        return routing.pages;
      },
    });

    expect(() => snapshotBrowserStaticRouting(accessor)).toThrow("own data field");
    expect(reads).toBe(0);
    expect(() => snapshotBrowserStaticRouting({ ...routing, sourceFiles: [] })).toThrow(
      "unexpected or missing fields",
    );

    const sparsePages: unknown[] = [];

    sparsePages.length = 1;

    expect(() => snapshotBrowserStaticRouting({ ...routing, pages: sparsePages })).toThrow(
      "dense array",
    );
    expect(() => snapshotBrowserStaticRouting({ ...routing, pages: [] })).toThrow(
      "at least one captured page",
    );
    expect(() =>
      snapshotBrowserStaticRouting({ ...routing, pages: [routing.pages[0], routing.pages[0]] }),
    ).toThrow("identities must be unique");
    expect(() =>
      snapshotBrowserStaticRouting({
        ...routing,
        outcomes: { ...routing.outcomes, missingPage: 200 },
      }),
    ).toThrow("unsupported browser/static HTTP outcomes");

    const source = encodeBrowserStaticRouting(routing);

    expect(() =>
      decodeBrowserStaticRouting(source.replace('"version": 1,', '"version": 1, "version": 1,')),
    ).toThrow("canonical JSON encoding");

    const snapshot = snapshotBrowserStaticRouting(routing);

    expect(Object.isFrozen(snapshot.pages[0]!.segments)).toBe(true);
    expect(Object.isFrozen(snapshot.publicFiles)).toBe(true);
  });
});

describe("createTargetedHost browser resource", () => {
  test("preserves persisted deployment values until an explicit setting replaces them", async () => {
    const { captured } = await targetedBrowserFixture();
    const persistedBinding = {
      root: { kind: "path", pathname: "/release/v4/" },
      moduleCredentials: "use-credentials",
      credentials: "include",
    } as const;
    const persistedDeployment = {
      version: 1 as const,
      mountPathname: "/dashboard",
      generatedAssets: persistedBinding,
    };
    const deployed = {
      version: 4 as const,
      ...captured,
      deployment: persistedDeployment,
    };
    const originalControl = deployed.control;
    const originalInventory = deployed.inventory;
    const originalHosting = deployed.inventory.hosting;
    const originalFiles = deployed.inventory.files;
    const originalPublicFiles = deployed.inventory.publicFiles;
    const controlBefore = JSON.stringify(originalControl);
    const filesBefore = [...originalFiles];
    const publicFilesBefore = [...originalPublicFiles];
    const expectedCases = [
      {
        selection: undefined,
        mountPathname: "/dashboard",
        binding: persistedBinding,
      },
      {
        selection: {},
        mountPathname: "/dashboard",
        binding: persistedBinding,
      },
      {
        selection: { mountURL: undefined, generatedAssets: undefined },
        mountPathname: "/dashboard",
        binding: persistedBinding,
      },
      {
        selection: { mountURL: "/mounted" },
        mountPathname: "/mounted",
        binding: persistedBinding,
      },
      {
        selection: { mountURL: "/rebased", generatedAssets: {} },
        mountPathname: "/rebased",
        binding: {
          root: { kind: "path", pathname: "/rebased/_hesperia/" },
          moduleCredentials: "anonymous",
          credentials: "same-origin",
        },
      },
      {
        selection: { generatedAssets: { moduleCredentials: "anonymous" } },
        mountPathname: "/dashboard",
        binding: {
          root: { kind: "path", pathname: "/dashboard/_hesperia/" },
          moduleCredentials: "anonymous",
          credentials: "same-origin",
        },
      },
    ] as const;

    for (const expected of expectedCases) {
      const resource = await createTargetedHost(deployed, expected.selection);
      let wrapper: Response | undefined;

      try {
        if (resource.kind !== "browser") throw new Error("expected a browser resource");

        expect(resource.host.mount.pathname).toBe(expected.mountPathname);
        expect(resource.host.generatedAssets).toEqual(expected.binding);

        const startup = `${expected.binding.root.pathname}startup.js`;

        wrapper = resource.host.handle(request(startup));

        expect(wrapper?.status).toBe(200);
        expect(await wrapper?.text()).toContain(
          `await start(${JSON.stringify(expected.mountPathname)}, ${JSON.stringify(expected.binding)});`,
        );

        const alias = `${expected.mountPathname}/_hesperia/startup.js`;

        if (alias !== startup) {
          const reserved = resource.host.handle(request(alias));

          if (reserved?.body) await reserved.body.cancel();

          expect(reserved?.status).toBe(404);
        }
      } finally {
        if (wrapper?.body && !wrapper.bodyUsed) await wrapper.body.cancel();

        await resource.close();
      }
    }

    expect(deployed.control).toBe(originalControl);
    expect(deployed.inventory).toBe(originalInventory);
    expect(deployed.inventory.hosting).toBe(originalHosting);
    expect(deployed.inventory.files).toBe(originalFiles);
    expect(deployed.inventory.publicFiles).toBe(originalPublicFiles);
    expect(JSON.stringify(originalControl)).toBe(controlBefore);
    expect([...originalFiles]).toEqual(filesBefore);
    expect([...originalPublicFiles]).toEqual(publicFilesBefore);
    expect(deployed.deployment).toBe(persistedDeployment);
    expect(deployed.deployment).toEqual({
      version: 1,
      mountPathname: "/dashboard",
      generatedAssets: persistedBinding,
    });
  });

  test("targeted document admission uses captured pages and 404 without changing legacy fallback", async () => {
    const { captured, bytes } = await targetedBrowserFixture();
    const resource = await createTargetedHost(captured);
    const responses: Response[] = [];

    try {
      if (resource.kind !== "browser") throw new Error("expected browser resource");

      for (const [path, status] of [
        ["/dashboard/home", 200],
        ["/dashboard/home/?draft=1", 200],
        ["/dashboard/articles/one", 200],
        ["/dashboard/home/index.html", 404],
        ["/dashboard/missing", 404],
      ] as const) {
        const response = resource.host.handle(request(path, { headers: { accept: "text/html" } }));

        if (!response) throw new Error("expected a targeted document outcome");

        responses.push(response);

        expect(response.status).toBe(status);
        expect(await response.text()).toContain("<!doctype html>");
      }

      const missingAsset = resource.host.handle(
        request("/dashboard/_hesperia/assets/missing.js", {
          headers: { accept: "text/html" },
        }),
      )!;

      responses.push(missingAsset);

      expect(missingAsset.status).toBe(404);
      expect(await missingAsset.text()).toBe("");

      const publicFile = resource.host.handle(
        request(`/dashboard${publicPath}`, {
          headers: { accept: "text/html" },
        }),
      )!;

      responses.push(publicFile);

      expect(publicFile.headers.get("content-type")).toBe("application/octet-stream");
      expect(new Uint8Array(await publicFile.arrayBuffer())).toEqual(bytes);
      expect(resource.host.handle(request("/dashboard/home", { method: "POST" }))).toBeUndefined();
      expect(
        resource.host.handle(request(`/dashboard${publicPath}`, { method: "POST" })),
      ).toBeUndefined();
      expect(resource.host.handle(request("/dashboard/home"))).toBeUndefined();

      const legacy = await createHost(captured.inventory);
      const legacyMiss = legacy.handle(
        request("/dashboard/missing", { headers: { accept: "text/html" } }),
      )!;

      expect(legacyMiss.status).toBe(200);
      await legacyMiss.body!.cancel();
    } finally {
      for (const response of responses) {
        if (response.body && !response.bodyUsed) await response.body.cancel();
      }

      await resource.close();
    }
  });

  test.each(["read", "cancel"] as const)(
    "close fences copied handlers and drains a returned binary body through %s",
    async (completion) => {
      const { captured, bytes } = await targetedBrowserFixture();
      const selection = { mountURL: "/mounted" };
      const pending = createTargetedHost(captured, selection);

      selection.mountURL = "/changed";
      const resource = await pending;
      const responses: Response[] = [];

      try {
        if (resource.kind !== "browser") throw new Error("expected browser resource");

        const handle = resource.host.handle;

        expect(resource.host.mount.pathname).toBe("/mounted");
        expect(resource.host.mount.assetPath).toBe("/mounted/_hesperia");
        expect(handle(request("/outside"))).toBeUndefined();

        const head = handle(request(`/mounted${publicPath}`, { method: "HEAD" }));
        const response = handle(request(`/mounted${publicPath}`));
        const wrapper = handle(request("/mounted/_hesperia/startup.js"));

        if (!head || !response || !wrapper) throw new Error("expected captured browser responses");

        responses.push(head, response, wrapper);

        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("application/octet-stream");
        expect(response.headers.get("content-length")).toBe(String(bytes.length));
        expect(head.body).toBeNull();

        let closed = false;
        const closing = resource.close();

        void closing.then(
          () => {
            closed = true;
          },
          () => {},
        );

        expect(resource.close()).toBe(closing);
        expect(() => handle(request(`/mounted${publicPath}`))).toThrow("targeted host is closed");
        expect(() => resource.host.handle(request("/outside"))).toThrow("targeted host is closed");
        expect(await head.text()).toBe("");
        expect(closed).toBe(false);

        if (completion === "read") {
          const reader = response.body!.getReader({ mode: "byob" });

          try {
            const chunk = await reader.read(new Uint8Array(bytes.length + 1));

            expect(chunk.done).toBe(false);
            expect(chunk.value).toEqual(bytes);
            expect((await reader.read(new Uint8Array(1))).done).toBe(true);
          } finally {
            try {
              await reader.cancel();
            } finally {
              reader.releaseLock();
            }
          }
        } else {
          await response.body!.cancel(new Error("consumer stopped"));
        }

        expect(closed).toBe(false);
        expect(await wrapper.text()).toContain(
          'await start("/mounted", {"root":{"kind":"path","pathname":"/mounted/_hesperia/"},"moduleCredentials":"anonymous","credentials":"same-origin"});',
        );

        await closing;

        expect(closed).toBe(true);
        expect(resource.close()).toBe(closing);
      } finally {
        for (const response of responses) {
          if (response.body && !response.bodyUsed) await response.body.cancel();
        }

        await resource.close();
      }
    },
  );

  test.each([
    ["activation", "node", "fetch"],
    ["activation", "bun", "hono"],
    ["activation", "bun", "elysia"],
    ["hydrationMismatch", "node", "fetch"],
    ["hydrationMismatch", "bun", "hono"],
    ["hydrationMismatch", "bun", "elysia"],
  ] as const)(
    "rejects unsupported %s projection plans for the %s/%s profile before loading entries",
    async (unsupportedField, runtime, profile) => {
      const { build } = await serverFixture();
      const routeId = "unsupported-later";
      const sentinel = `q2UnsupportedPlan_${runtime}_${profile}_${unsupportedField}`;
      const globals = globalThis as typeof globalThis & Record<string, unknown>;
      const source = `globalThis.${sentinel} = true;
throw new Error("unsupported captured entry evaluated");`;
      const unsupportedPage: HostingServerPagePlan =
        unsupportedField === "activation"
          ? {
              version: 1,
              routeId,
              buildIdentity: serverBuildIdentity,
              format: "document",
              serverEntry: { path: serverEntryPath, exportName: "entry" },
              projection: {
                producer: "ssr",
                activation: "none",
                delivery: "complete",
                hydrationMismatch: "client-remount",
              },
            }
          : {
              version: 1,
              routeId,
              buildIdentity: serverBuildIdentity,
              format: "document",
              serverEntry: { path: serverEntryPath, exportName: "entry" },
              projection: {
                producer: "ssr",
                activation: "hydrate",
                delivery: "complete",
                hydrationMismatch: "fatal",
              },
              resumeAsset: resumeAssetPath,
            };
      const hosting: HostingRecordV3 = {
        ...build.hosting,
        serverPages: [...build.hosting.serverPages, unsupportedPage],
        serverArtifacts: [{ path: serverEntryPath, sha256: await sha256Hex(source) }],
      };
      const serverFiles = new Map(build.serverFiles);

      serverFiles.set(serverEntryPath, new Blob([source]));

      const inventory = { ...build, hosting, serverFiles };
      const control =
        profile === "elysia"
          ? {
              ...serverControl(hosting, runtime),
              productionTarget: {
                version: 1,
                declaration: { version: 1, runtime: "bun", profile: "elysia" },
                descriptorIdentity: "hesperia.target/bun-elysia/1",
                descriptorRevision: 1,
              } as const,
            }
          : serverControl(hosting, runtime);
      const descriptorIdentity = control.productionTarget.descriptorIdentity;
      const unsupportedProjection =
        unsupportedField === "activation"
          ? "ssr/none/complete/client-remount"
          : "ssr/hydrate/complete/fatal";
      const captured = await validateTargetedCapturedBuild({ control, inventory });

      if (captured.control.kind !== "server") throw new Error("expected a server capture");

      if (!("serverFiles" in captured.inventory)) throw new Error("expected server artifact bytes");

      expect(captured.control.hosting.serverPages.map((page) => page.routeId)).toEqual([
        "home",
        routeId,
      ]);
      expect(await captured.inventory.serverFiles.get(serverEntryPath)!.text()).toBe(source);

      delete globals[sentinel];

      try {
        const expectedFailure =
          `production-target-plan-unavailable: ${descriptorIdentity}: ` +
          `route ${routeId} has unsupported ${unsupportedProjection} projection`;

        await expect(createTargetedHost({ control, inventory })).rejects.toThrow(expectedFailure);
        expect(globals[sentinel]).toBeUndefined();
      } finally {
        delete globals[sentinel];
      }
    },
  );
});

describe("native targeted artifact lifetime", () => {
  test.each(["bun", "node"] as const)(
    "real %s loading preserves native responses and retains unproved module use",
    async (runtime) => {
      const executable = runtime === "bun" ? process.execPath : Bun.which("node");

      if (!executable)
        throw new Error("The native artifact owner requires the pinned Node executable");

      const root = await mkdtemp(join(tmpdir(), "hesperia-native-host-owner-"));
      const staging = join(root, "native-staging");
      let child: Bun.PipedSubprocess | undefined;

      try {
        await mkdir(staging);

        child = Bun.spawn(
          [
            executable,
            join(import.meta.dir, "fixtures/native-target-host.fixture.mjs"),
            staging,
            runtime,
          ],
          {
            cwd: root,
            stdin: "pipe",
            stdout: "pipe",
            stderr: "pipe",
            timeout: 55_000,
            env: {
              ...process.env,
              TEMP: staging,
              TMP: staging,
              TMPDIR: staging,
              BUN_TMPDIR: staging,
            },
          },
        );

        const [status, output, errors] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);

        if (status !== 0)
          throw new Error(
            `Native ${runtime} artifact fixture failed (${status})\n${output}\n${errors}`,
          );

        console.log(output.trim());

        if (errors) console.error(errors);

        const receipt = JSON.parse(output) as {
          readonly runtime: "bun" | "node";
          readonly versions: { readonly node: string; readonly bun?: string };
          readonly completed: readonly string[];
          readonly retainedDirectories: readonly string[];
        };

        expect(receipt.runtime).toBe(runtime);

        if (runtime === "node") expect(receipt.versions.node).toBe("22.23.2");
        else expect(receipt.versions.bun).toBe("1.4.4");

        expect(receipt.completed).toContain("held-request-and-native-response-lifetime");
        expect(receipt.completed).toContain("invalid-native-owner-pairing");

        expect(receipt.retainedDirectories).toHaveLength(11);
      } finally {
        if (child && child.exitCode === null) {
          child.kill();

          await child.exited;
        }

        await rm(root, { recursive: true, force: true });
      }
    },
    60_000,
  );
});
