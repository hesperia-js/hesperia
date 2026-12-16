import { afterEach, expect, mock, test } from "bun:test";
import * as filesystem from "node:fs/promises";
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  encodeBrowserStaticRouting,
  encodeTargetedControlRecord,
  readCompletedBuildDirectory,
  resolveProductionTarget,
  snapshotTargetedControl,
} from "../../packages/hosting/src/internal/index.ts";
import {
  createStaticOutputLayout,
  publishTargetedBuild,
} from "../../packages/tooling/src/targeted-publication.ts";
import { readTargetedBuild } from "../../packages/hosting/src/index.ts";
import type { ResolvedStaticInstanceV1 } from "../../packages/tooling/src/static-instances.ts";
import { previewProject, type ProjectServer } from "../../packages/tooling/src/server.ts";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function projectRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "hesperia-targeted-publication-"));

  roots.push(root);

  return root;
}

function digest(bytes: string | Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

function isTargetedStaticCapture(
  capture: Awaited<ReturnType<typeof readTargetedBuild>>,
): capture is Extract<
  Awaited<ReturnType<typeof readTargetedBuild>>,
  { readonly control: { readonly version: 1 } }
> {
  return capture.control.version === 1 && capture.control.kind === "static";
}

function preparedBrowser(publicFiles: boolean, revision = "first", mountURL = "/") {
  const startup = `throw new Error("must not evaluate ${revision}");\n`;
  const binary = new Uint8Array([0, 255, 13, 10, 128, revision.length]);
  const publicPath = "/raw/caf%C3%A9%20%23%25.bin";
  const managedPath = "/assets/raw/caf%C3%A9%20%23%25.bin";
  const routing = encodeBrowserStaticRouting({
    version: 1,
    kind: "browser-static-routing",
    mountURL,
    pages: [
      { id: "/", pattern: "/", segments: [] },
      {
        id: "/items/[id]",
        pattern: "/items/[id]",
        segments: [
          { kind: "static", value: "items" },
          { kind: "param", value: "id" },
        ],
      },
    ],
    publicFiles: publicFiles ? ["/empty.bin", publicPath] : [],
    outcomes: { page: 200, missingPage: 404, missingManaged: 404 },
  });
  const hosting = {
    version: publicFiles ? 2 : 1,
    mode: "production",
    standaloneMountURL: mountURL,
    startupAsset: "/assets/startup.mjs",
    assets: [
      { path: "/assets/startup.mjs", sha256: digest(startup), contentType: "text/javascript" },
      {
        path: "/assets/static-routing.json",
        sha256: digest(routing),
        contentType: "application/json",
      },
      { path: managedPath, sha256: digest(binary), contentType: "application/octet-stream" },
    ],
    ...(publicFiles
      ? {
          publicFiles: [
            {
              relativePath: "raw/café #%.bin",
              urlPath: publicPath,
              sha256: digest(binary),
              contentType: "application/octet-stream",
            },
            {
              relativePath: "empty.bin",
              urlPath: "/empty.bin",
              sha256: digest(new Uint8Array()),
              contentType: "application/octet-stream",
            },
          ],
        }
      : {}),
  };
  const controlSource = encodeTargetedControlRecord({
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
      overrides: { browser: {} },
      runtimeKeyRegistry: {
        source: "fixture-registry.ts",
        revision: "fixture",
        digest: digest("fixture"),
      },
      capturedSources: [],
      capturedManifests: [],
      edges: [],
      generatedSources: [],
    },
    checkingInputs: [],
    configuration: { target: { version: 1, runtime: "browser", profile: "static" } },
    modules: [],
    routeGuards: {},
    routeTable: "/assets/startup.mjs",
  });
  const control = JSON.parse(controlSource);
  const build = {
    buildKind: publicFiles ? "production-browser-v2" : "production-browser-v1",
    control,
    hosting: control.hosting,
    files: new Map([
      ["/assets/startup.mjs", new Blob([startup], { type: "text/javascript" })],
      ["/assets/static-routing.json", new Blob([routing], { type: "application/json" })],
      [managedPath, new Blob([binary], { type: "application/octet-stream" })],
      ["/hesperia-build.json", new Blob([controlSource], { type: "application/json" })],
    ]),
    sources: [],
    diagnostics: [],
    ...(publicFiles
      ? {
          publicFiles: new Map([
            [publicPath, new Blob([binary], { type: "application/octet-stream" })],
            ["/empty.bin", new Blob([], { type: "application/octet-stream" })],
          ]),
        }
      : {}),
  };

  return { build, startup, binary, publicPath, managedPath };
}

function preparedStatic(
  serverSource = "export const serverQualification = true;",
  privateFiles: ReadonlyMap<string, string> = new Map(),
) {
  const variantId = "d".repeat(64);
  const pagePath = "pages/" + variantId + ".html";
  const html = "<!doctype html><html><body>generated static root</body></html>";
  const style = "body { color: navy; }";
  const publicTwin = "authored file in the sibling public directory";
  const resumeSource = "export const resumeQualification = true;";
  const serverPath = "static-qualification/server.mjs";
  const resumePath = "static-qualification/resume.mjs";
  const hosting = {
    version: 1,
    buildIdentity: "targeted-static-fixture",
    mode: "production",
    standaloneMountURL: "/",
    managedFiles: [],
    publicFiles: [
      {
        relativePath: "style.css",
        urlPath: "/style.css",
        sha256: digest(style),
        contentType: "text/css",
      },
      {
        relativePath: pagePath,
        urlPath: "/" + pagePath,
        sha256: digest(publicTwin),
        contentType: "text/plain",
      },
    ],
    staticPages: [
      {
        routeId: "/",
        variantId,
        logicalPathname: "/",
        path: pagePath,
        sha256: digest(html),
      },
    ],
    serverArtifacts: [
      { path: serverPath, sha256: digest(serverSource) },
      { path: resumePath, sha256: digest(resumeSource) },
      ...[...privateFiles].map(([path, source]) => ({ path, sha256: digest(source) })),
    ],
    privateQualification: {
      serverClosure: {
        target: "server",
        evidenceRef: serverPath,
        resolverGraphDigest: "sha256-" + digest("server graph"),
      },
      resumeClosure: {
        target: "resume",
        evidenceRef: resumePath,
        resolverGraphDigest: "sha256-" + digest("resume graph"),
      },
    },
  };
  const controlSource = encodeTargetedControlRecord({
    version: 1,
    kind: "static",
    productionTarget: {
      version: 1,
      declaration: { version: 1, runtime: "bun", profile: "hono" },
      descriptorIdentity: "hesperia.target/bun-hono/1",
      descriptorRevision: 1,
    },
    hosting,
  });
  const control = JSON.parse(controlSource);
  const build = {
    buildKind: "production-static-v1",
    control,
    hosting: control.hosting,
    files: new Map([
      ["/hesperia-build.json", new Blob([controlSource], { type: "application/json" })],
    ]),
    publicFiles: new Map([
      ["/style.css", new Blob([style], { type: "text/css" })],
      ["/" + pagePath, new Blob([publicTwin], { type: "text/plain" })],
    ]),
    serverFiles: new Map([
      [serverPath, new Blob([serverSource], { type: "text/javascript" })],
      [resumePath, new Blob([resumeSource], { type: "text/javascript" })],
      ...[...privateFiles].map(([path, source]) => [path, new Blob([source])] as const),
    ]),
    staticFiles: new Map([[pagePath, new Blob([html], { type: "text/html; charset=utf-8" })]]),
    sources: [],
    diagnostics: [],
  };

  return { build, html, pagePath, style, publicTwin, serverPath, resumePath };
}

async function addPublicFile(
  fixture: ReturnType<typeof preparedBrowser>,
  relativePath: string,
): Promise<void> {
  const { build } = fixture;
  const contents = "public collision fixture";
  const urlPath = `/${relativePath}`;

  build.control.hosting.publicFiles.push({
    relativePath,
    urlPath,
    sha256: digest(contents),
    contentType: "text/plain",
  });

  build.publicFiles!.set(urlPath, new Blob([contents]));

  const routing = JSON.parse(await build.files.get("/assets/static-routing.json")!.text());

  routing.publicFiles = build.control.hosting.publicFiles
    .map((file: { urlPath: string }) => file.urlPath)
    .sort();

  const source = encodeBrowserStaticRouting(routing);
  const asset = build.control.hosting.assets.find(
    (file: { path: string }) => file.path === "/assets/static-routing.json",
  );

  asset.sha256 = digest(source);

  build.files.set("/assets/static-routing.json", new Blob([source], { type: "application/json" }));

  build.files.set("/hesperia-build.json", new Blob([encodeTargetedControlRecord(build.control)]));
}

test("targeted publication reads back V1 and V2 bytes and preserves prior captures", async () => {
  const expectedGeneratedAssets = {
    root: { kind: "path", pathname: "/saved/_hesperia/" },
    moduleCredentials: "anonymous",
    credentials: "same-origin",
  };
  const expectedWrapper = [
    'import { start } from "./assets/startup.mjs";',
    `await start("/saved", ${JSON.stringify(expectedGeneratedAssets)});`,
    "",
  ].join("\n");

  for (const withPublic of [false, true]) {
    const root = await projectRoot();
    const first = preparedBrowser(withPublic, "first", "/saved");
    const output = await publishTargetedBuild(root, first.build);
    const firstSource = await readFile(join(output, "hesperia-build.json"), "utf8");
    const firstRecord = JSON.parse(firstSource);
    const firstReceipt = join(output, firstRecord.assetDirectory, "..", "hesperia-build.json");

    await expect(filesystem.lstat(firstReceipt)).rejects.toMatchObject({ code: "ENOENT" });
    const captured = await readCompletedBuildDirectory(output);

    if (!("control" in captured)) throw new Error("Publication must retain targeted control");

    expect(captured.control.version).toBe(3);

    expect(captured.control.hosting.version).toBe(withPublic ? 2 : 1);

    expect(captured.inventory.files.has("/hesperia-build.json")).toBe(false);

    expect(await captured.inventory.files.get("/assets/startup.mjs")!.text()).toBe(first.startup);

    expect("publicFiles" in captured.inventory).toBe(withPublic);

    expect(Object.hasOwn(firstRecord, "publicDirectory")).toBe(withPublic);

    const staticRoot = join(output, firstRecord.assetDirectory, "..", "static");

    expect(await readFile(join(staticRoot, "index.html"), "utf8")).toContain(
      '<script type="module" crossorigin="anonymous" src="/saved/_hesperia/startup.js"></script>',
    );

    expect(await readFile(join(staticRoot, "_hesperia", "startup.js"), "utf8")).toBe(
      expectedWrapper,
    );

    expect(await readFile(join(staticRoot, "_hesperia", "assets", "raw", "café #%.bin"))).toEqual(
      Buffer.from(first.binary),
    );

    expect(
      JSON.parse(
        await readFile(join(staticRoot, "_hesperia", "assets", "static-routing.json"), "utf8"),
      ),
    ).toMatchObject({
      mountURL: "/saved",
      outcomes: { page: 200, missingPage: 404, missingManaged: 404 },
    });

    if ("publicFiles" in captured.inventory) {
      expect(
        new Uint8Array(await captured.inventory.publicFiles.get(first.publicPath)!.arrayBuffer()),
      ).toEqual(first.binary);

      expect(captured.inventory.publicFiles.get("/empty.bin")!.size).toBe(0);

      expect(
        await readFile(join(output, firstRecord.publicDirectory, "raw", "café #%.bin")),
      ).toEqual(Buffer.from(first.binary));

      expect(await readFile(join(staticRoot, "raw", "café #%.bin"))).toEqual(
        Buffer.from(first.binary),
      );

      expect((await readFile(join(staticRoot, "empty.bin"))).byteLength).toBe(0);
    }

    const next = preparedBrowser(withPublic, "second");

    await publishTargetedBuild(root, next.build);

    const nextRecord = JSON.parse(await readFile(join(output, "hesperia-build.json"), "utf8"));

    expect(nextRecord.assetDirectory).not.toBe(firstRecord.assetDirectory);

    expect(await readFile(firstReceipt, "utf8")).toBe(firstSource);

    await expect(
      filesystem.lstat(join(output, nextRecord.assetDirectory, "..", "hesperia-build.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });

    expect(await readFile(join(output, firstRecord.assetDirectory, "startup.mjs"), "utf8")).toBe(
      first.startup,
    );

    expect(await readFile(join(staticRoot, "_hesperia", "startup.js"), "utf8")).toBe(
      expectedWrapper,
    );

    const current = await readCompletedBuildDirectory(output);

    if (!("control" in current)) throw new Error("The new capture must retain its control");

    expect(await current.inventory.files.get("/assets/startup.mjs")!.text()).toBe(next.startup);
  }
});

test("publication follows a recorded configuration default and rebases implicit generated assets", async () => {
  const root = await projectRoot();
  const output = await publishTargetedBuild(root, preparedBrowser(false, "first", "/").build);

  await publishTargetedBuild(root, preparedBrowser(false, "next", "/dashboard").build);

  const record = JSON.parse(await readFile(join(output, "hesperia-build.json"), "utf8"));

  expect(record.deployment.mountPathname).toBe("/dashboard");
  expect(record.deployment.generatedAssets.root).toEqual({
    kind: "path",
    pathname: "/dashboard/_hesperia/",
  });
  expect(record.deploymentOrigin).toEqual({
    mount: "configuration",
    generatedAssetRoot: "default",
  });
  const captured = await readCompletedBuildDirectory(output);

  if (!("deployment" in captured)) throw new Error("Expected a V4 deployment");
  expect(captured.deployment).toEqual(record.deployment);
  expect(captured).not.toHaveProperty("deploymentOrigin");
  const staticRoot = join(output, record.assetDirectory, "..", "static");

  expect(await readFile(join(staticRoot, "index.html"), "utf8")).toContain(
    "/dashboard/_hesperia/startup.js",
  );
});

test("explicit empty generated assets survive a configuration mount change", async () => {
  const root = await projectRoot();
  const output = await publishTargetedBuild(root, preparedBrowser(false, "first", "/").build, {
    generatedAssets: {},
  });

  await publishTargetedBuild(root, preparedBrowser(false, "next", "/dashboard").build);
  const record = JSON.parse(await readFile(join(output, "hesperia-build.json"), "utf8"));

  expect(record.deployment.mountPathname).toBe("/dashboard");
  expect(record.deployment.generatedAssets.root).toEqual({ kind: "path", pathname: "/_hesperia/" });
  expect(record.deploymentOrigin).toEqual({
    mount: "configuration",
    generatedAssetRoot: "explicit",
  });
  const captured = await readCompletedBuildDirectory(output);

  if (!("deployment" in captured)) throw new Error("Expected a V4 deployment");
  expect(captured.deployment).toEqual(record.deployment);
  expect(captured).not.toHaveProperty("deploymentOrigin");
});

test.each(["/explicit", "/"])(
  "mount-only publication at %s retains the previous asset binding",
  async (mountURL) => {
    const root = await projectRoot();
    const output = await publishTargetedBuild(root, preparedBrowser(false, "first", "/").build);

    await publishTargetedBuild(root, preparedBrowser(false, "next", "/dashboard").build, {
      mountURL,
    });
    const record = JSON.parse(await readFile(join(output, "hesperia-build.json"), "utf8"));

    expect(record.deployment.mountPathname).toBe(mountURL);
    expect(record.deployment.generatedAssets.root).toEqual({
      kind: "path",
      pathname: "/_hesperia/",
    });
    expect(record.deploymentOrigin).toEqual({ mount: "explicit", generatedAssetRoot: "explicit" });
    await publishTargetedBuild(root, preparedBrowser(false, "third", "/other").build);
    const captured = await readCompletedBuildDirectory(output);

    if (!("deployment" in captured)) throw new Error("Expected a V4 deployment");
    expect(captured.deployment).toEqual(record.deployment);
    expect(captured).not.toHaveProperty("deploymentOrigin");
  },
);

test("legacy V4 origin remains unknown even when its deployment matches its captured mount", async () => {
  const root = await projectRoot();
  const output = await publishTargetedBuild(root, preparedBrowser(false, "first", "/").build);
  const file = join(output, "hesperia-build.json");
  const legacy = JSON.parse(await readFile(file, "utf8"));

  delete legacy.deploymentOrigin;
  await writeFile(file, JSON.stringify(legacy, null, 2) + "\n");
  await publishTargetedBuild(root, preparedBrowser(false, "next", "/dashboard").build);
  const record = JSON.parse(await readFile(file, "utf8"));

  expect(record.deployment.mountPathname).toBe("/");
  expect(record.deployment.generatedAssets.root).toEqual({ kind: "path", pathname: "/_hesperia/" });
  expect(record.deploymentOrigin).toEqual({ mount: "unknown", generatedAssetRoot: "unknown" });
  const captured = await readCompletedBuildDirectory(output);

  if (!("deployment" in captured)) throw new Error("Expected a V4 deployment");
  expect(captured.deployment).toEqual(record.deployment);
  expect(captured).not.toHaveProperty("deploymentOrigin");
});

test("an invalid Workerd output record leaves the prior completed publication unchanged", async () => {
  const root = await projectRoot();
  const previous = preparedBrowser(true, "previous", "/saved");
  const output = await publishTargetedBuild(root, previous.build);
  const previousSource = await readFile(join(output, "hesperia-build.json"), "utf8");
  const previousRecord = JSON.parse(previousSource) as { assetDirectory: string };
  const startupPath = join(output, previousRecord.assetDirectory, "startup.mjs");
  const previousStartup = await readFile(startupPath, "utf8");
  const previousCaptures = (await readdir(join(output, ".captures"))).sort();
  const entrySource = "export const entry = true;\n";
  // This malformed prepared value exercises persistence validation, not Workerd compilation.
  const invalidOutput = {
    version: 1,
    buildIdentity: "workerd-publication-invalid",
    productionTarget: resolveProductionTarget({
      version: 1,
      runtime: "workerd",
      profile: "module-worker",
    }).binding,
    cohort: {
      platformVersion: "unsupported",
      compatibilityDate: "2026-10-24",
      compatibilityFlags: ["no_nodejs_compat_v2", "nodejs_als"],
      conditions: ["workerd", "worker", "browser", "import", "default"],
      nativeExternals: ["node:async_hooks", "node:util/types"],
    },
    entry: { artifactPath: "entry.mjs", exportName: "entry" },
    artifacts: [
      {
        artifactPath: "entry.mjs",
        kind: "esModule",
        moduleName: "__hesperia_application__/entry.mjs",
        imports: [],
      },
      {
        artifactPath: "workerd-output.json",
        kind: "json",
        moduleName: "__hesperia_application__/workerd-output.json",
        imports: [],
      },
    ],
  };
  const outputSource = `${JSON.stringify(invalidOutput, null, 2)}\n`;
  const hosting = {
    version: 3,
    mode: "production",
    standaloneMountURL: "/",
    startupAsset: "/assets/startup.mjs",
    assets: [
      {
        path: "/assets/startup.mjs",
        sha256: digest("export function start() {}\n"),
        contentType: "text/javascript",
      },
    ],
    publicFiles: [],
    serverPages: [
      {
        version: 1,
        routeId: "home",
        buildIdentity: "workerd-publication-invalid",
        format: "document",
        serverEntry: { path: "entry.mjs", exportName: "entry" },
        projection: {
          producer: "ssr",
          activation: "none",
          delivery: "complete",
          hydrationMismatch: "fatal",
        },
      },
    ],
    serverArtifacts: [
      { path: "entry.mjs", sha256: digest(entrySource) },
      { path: "workerd-output.json", sha256: digest(outputSource) },
    ],
  };
  const control = snapshotTargetedControl({
    version: 3,
    kind: "server",
    productionTarget: invalidOutput.productionTarget,
    hosting,
  });
  const controlSource = encodeTargetedControlRecord(control);
  const rejectedBuild = {
    buildKind: "production-server-v3",
    control,
    hosting: control.hosting,
    files: new Map([
      ["/assets/startup.mjs", new Blob(["export function start() {}\n"])],
      ["/hesperia-build.json", new Blob([controlSource])],
    ]),
    publicFiles: new Map<string, Blob>(),
    serverFiles: new Map([
      ["entry.mjs", new Blob([entrySource])],
      ["workerd-output.json", new Blob([outputSource])],
    ]),
    sources: [],
    diagnostics: [],
  };

  await expect(publishTargetedBuild(root, rejectedBuild)).rejects.toThrow(
    "Workerd output cohort does not match the supported platform profile",
  );

  expect(await readFile(join(output, "hesperia-build.json"), "utf8")).toBe(previousSource);
  expect(await readFile(startupPath, "utf8")).toBe(previousStartup);
  expect((await readdir(join(output, ".captures"))).sort()).toEqual(previousCaptures);

  const retained = await readCompletedBuildDirectory(output);

  if (!("control" in retained) || retained.control.kind !== "browser")
    throw new Error("Expected the previous browser build");

  expect(retained.control.hosting.version).toBe(2);
});

test("invalid targeted inputs cannot replace an existing published record", async () => {
  const root = await projectRoot();
  const output = await publishTargetedBuild(root, preparedBrowser(false).build);
  const recordPath = join(output, "hesperia-build.json");
  const previous = await readFile(recordPath);
  const captures = await readdir(join(output, ".captures"));

  const invalid = [
    () => {
      const { buildKind: _kind, control: _control, ...legacy } = preparedBrowser(false).build;

      return legacy;
    },
    () => ({ ...preparedBrowser(false).build, publicFiles: new Map() }),
    () => ({ ...preparedBrowser(true).build, publicFiles: undefined }),
    () => ({ ...preparedBrowser(false).build, buildKind: "production-server-v3" }),
    () => ({
      ...preparedBrowser(false).build,
      diagnostics: [{ severity: "error", message: "checking failed" }],
    }),
    () => {
      const { build } = preparedBrowser(false);

      build.control.resolution.mode = "development";
      build.files.set(
        "/hesperia-build.json",
        new Blob([encodeTargetedControlRecord(build.control)]),
      );

      return build;
    },
    () => {
      const { build } = preparedBrowser(false);

      build.files.set("/hesperia-build.json", new Blob(["{}\n"]));

      return build;
    },
    () => {
      const { build } = preparedBrowser(false);

      build.files.set("/extra.txt", new Blob(["undeclared"]));

      return build;
    },
    () => {
      const { build } = preparedBrowser(false);

      return Object.defineProperty(build, "control", {
        get() {
          throw new Error("control getter invoked");
        },
      });
    },
  ];

  for (const input of invalid) {
    await expect(publishTargetedBuild(root, input())).rejects.toBeInstanceOf(TypeError);

    expect(await readFile(recordPath)).toEqual(previous);

    expect(await readdir(join(output, ".captures"))).toStrictEqual(captures);
  }
});

test.each([
  { name: "compressible", stored: true, collision: false, bytes: "abc".repeat(1024) },
  { name: "small", stored: false, collision: false, bytes: "{}" },
  { name: "occupied name", stored: false, collision: true, bytes: "abc".repeat(1024) },
])(
  "static publication preserves $name private evidence and the public page",
  async ({ stored, collision, bytes }) => {
    const root = await projectRoot();
    const plain = "closure-evidence.json";
    const compressed = "closure-evidence.v1.json.br";
    const files = new Map([[plain, bytes]]);

    if (collision) files.set(compressed, "separate artifact");

    const fixture = preparedStatic(undefined, files);
    const output = await publishTargetedBuild(root, fixture.build);
    const record = JSON.parse(await readFile(join(output, "hesperia-build.json"), "utf8"));
    const directory = join(output, record.serverDirectory);
    const names = await readdir(directory);

    expect(names.includes(plain)).toBe(!stored);
    expect(names.includes(compressed)).toBe(stored || collision);

    const captured = await readTargetedBuild(output);

    if (!isTargetedStaticCapture(captured)) throw new Error("Expected a static capture");

    for (const [path, content] of files)
      expect(await captured.inventory.serverFiles.get(path)?.text()).toBe(content);

    expect(await captured.inventory.staticFiles.get(fixture.pagePath)?.text()).toBe(fixture.html);
    expect(await captured.inventory.publicFiles.get("/" + fixture.pagePath)?.text()).toBe(
      fixture.publicTwin,
    );
  },
);

test("targeted static publication stores generated pages separately and reads their bytes back", async () => {
  const root = await projectRoot();
  const serverSource =
    "export const serverQualification = true;\n/*" +
    "A".repeat(1024 * 1024) +
    "B".repeat(1024 * 1024) +
    "tail*/";
  const fixture = preparedStatic(serverSource);
  const output = await publishTargetedBuild(root, fixture.build);
  const completed = JSON.parse(await readFile(join(output, "hesperia-build.json"), "utf8"));

  expect(completed).toMatchObject({ version: 3, buildKind: "production-static-v1" });
  expect(typeof completed.staticDirectory).toBe("string");
  expect(completed.staticDirectory).toMatch(/^\.captures\/[0-9a-f-]+\/static$/u);
  expect(completed).not.toHaveProperty("deployment");

  const persistedPage = await readFile(
    join(output, completed.staticDirectory, fixture.pagePath),
    "utf8",
  );
  const persistedPublicTwin = await readFile(
    join(output, completed.publicDirectory, fixture.pagePath),
    "utf8",
  );

  expect(persistedPage).toBe(fixture.html);
  expect(persistedPublicTwin).toBe(fixture.publicTwin);

  const captured = await readTargetedBuild(output);

  expect(captured.control.kind).toBe("static");
  if (!isTargetedStaticCapture(captured)) throw new TypeError("Expected the static capture");

  const generated = captured.inventory.staticFiles.get(fixture.pagePath);
  const authoredTwin = captured.inventory.publicFiles.get("/" + fixture.pagePath);
  const authoredStyle = captured.inventory.publicFiles.get("/style.css");

  if (!generated || !authoredTwin || !authoredStyle)
    throw new TypeError("Static readback omitted a generated document or authored public file");

  expect(await generated.text()).toBe(fixture.html);
  expect(await authoredTwin.text()).toBe(fixture.publicTwin);
  expect(await authoredStyle.text()).toBe(fixture.style);
  expect(captured.inventory.files.size).toBe(0);
  expect(await captured.inventory.serverFiles.get(fixture.serverPath)?.text()).toBe(serverSource);
  expect(captured.inventory.serverFiles.has(fixture.resumePath)).toBe(true);

  const replacementOutput = await publishTargetedBuild(root, preparedBrowser(false).build);

  expect(replacementOutput).toBe(output);
  const replacement = await readTargetedBuild(replacementOutput);

  expect(replacement.control.kind).toBe("browser");
});

test("static logical root coexists with descendant public URLs in sibling storage", () => {
  const variantId = "a".repeat(64);
  const instance = {
    version: 1,
    route: { href: "/", mountPath: "/", routeId: "/", params: {}, querySearch: "" },
    inputs: {},
    variant: {
      pageId: "/",
      routeId: "/",
      variantId,
      renderTarget: {
        producer: "ssg",
        activation: "none",
        delivery: "complete",
        hydrationMismatch: "client-remount",
      },
    },
    scope: {
      kind: "standalone",
      buildIdentity: "build",
      partition: { kind: "private", partitionId: "standalone" },
    },
    routeNodeId: "/",
    routeAncestorIds: ["/"],
    routeTreeIdentity: "route-tree",
    buildIdentity: "build",
    destinationPath: "/",
  } satisfies ResolvedStaticInstanceV1;
  const publicFiles = [
    {
      relativePath: "style.css",
      urlPath: "/style.css",
      sha256: "b".repeat(64),
      contentType: "text/css",
    },
    {
      relativePath: "pages/" + variantId + ".html",
      urlPath: "/pages/" + variantId + ".html",
      sha256: "c".repeat(64),
      contentType: "text/html",
    },
  ];

  const secondVariantId = "b".repeat(64);
  const secondInstance: ResolvedStaticInstanceV1 = {
    ...instance,
    route: { ...instance.route, href: "/?lang=pt", querySearch: "?lang=pt" },
    inputs: { locale: "pt" },
    variant: { ...instance.variant, variantId: secondVariantId },
  };

  expect([...createStaticOutputLayout([instance, secondInstance], publicFiles)]).toStrictEqual([
    [variantId, "pages/" + variantId + ".html"],
    [secondVariantId, "pages/" + secondVariantId + ".html"],
  ]);
});

test("static file collisions reject before changing a published capture", async () => {
  const root = await projectRoot();
  const output = await publishTargetedBuild(root, preparedBrowser(true).build);
  const recordPath = join(output, "hesperia-build.json");
  const previous = await readFile(recordPath);
  const captures = await readdir(join(output, ".captures"));

  for (const path of ["index.html", "index.html/child.txt"]) {
    const fixture = preparedBrowser(true);

    await addPublicFile(fixture, path);

    await expect(publishTargetedBuild(root, fixture.build)).rejects.toThrow(
      "destination collision",
    );

    expect(await readFile(recordPath)).toEqual(previous);

    expect(await readdir(join(output, ".captures"))).toStrictEqual(captures);
  }
});

test("targeted publication snapshots control and maps before a byte read yields", async () => {
  const root = await projectRoot();
  const fixture = preparedBrowser(true);
  let release!: () => void;
  let observed!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    observed = resolve;
  });
  const original = fixture.build.files.get("/assets/startup.mjs")!;

  fixture.build.files.set(
    "/assets/startup.mjs",
    new (class extends Blob {
      override async arrayBuffer(): Promise<ArrayBuffer> {
        observed();

        await held;

        return super.arrayBuffer();
      }
    })([original]),
  );

  const publication = publishTargetedBuild(root, fixture.build);

  try {
    await Promise.race([
      started,
      publication.then(() => {
        throw new Error("The byte read must remain held");
      }),
    ]);

    fixture.build.control.hosting.standaloneMountURL = "/late";
    fixture.build.files.set("/assets/startup.mjs", new Blob(["changed after capture"]));
    fixture.build.publicFiles!.clear();
  } finally {
    release();
  }

  const output = await publication;
  const captured = await readCompletedBuildDirectory(output);

  if (!("control" in captured) || !("publicFiles" in captured.inventory))
    throw new Error("The captured public variant must survive input mutation");

  expect(captured.control.hosting.standaloneMountURL).toBe("/");

  expect(await captured.inventory.files.get("/assets/startup.mjs")!.text()).toBe(fixture.startup);

  expect(
    new Uint8Array(await captured.inventory.publicFiles.get(fixture.publicPath)!.arrayBuffer()),
  ).toEqual(fixture.binary);
});

test("failed static writes, archival and record replacement remove only new owned staging", async () => {
  const root = await projectRoot();
  const output = await publishTargetedBuild(root, preparedBrowser(true).build);
  const recordPath = join(output, "hesperia-build.json");
  const previous = await readFile(recordPath);
  const previousRecord = JSON.parse(previous.toString("utf8"));
  const previousCapture = join(output, previousRecord.assetDirectory, "..");
  const previousReceipt = join(previousCapture, "hesperia-build.json");
  const previousFiles = await readdir(previousCapture);
  const before = await readdir(output);
  const capturesBefore = await readdir(join(output, ".captures"));
  const native = { ...filesystem };

  for (const stage of ["artifact", "archive", "record"]) {
    const failure = new Error(`Controlled ${stage} publication failure`);
    let attempted = false;

    mock.module("node:fs/promises", () => ({
      ...native,
      async writeFile(...args: Parameters<typeof filesystem.writeFile>) {
        const path = args[0];

        if (
          stage === "artifact" &&
          typeof path === "string" &&
          path.startsWith(`${join(output, ".captures")}${sep}`) &&
          path.endsWith(join("static", "index.html"))
        ) {
          attempted = true;

          throw failure;
        }

        return native.writeFile(...args);
      },
      async rename(from: string, to: string) {
        if (
          (stage === "record" && to === recordPath) ||
          (stage === "archive" && to === previousReceipt)
        ) {
          attempted = true;

          throw failure;
        }

        return native.rename(from, to);
      },
    }));

    try {
      await expect(publishTargetedBuild(root, preparedBrowser(true, "next").build)).rejects.toBe(
        failure,
      );
    } finally {
      mock.module("node:fs/promises", () => native);
    }

    expect(attempted).toBe(true);

    expect(await readFile(recordPath)).toEqual(previous);

    expect(await readdir(output)).toStrictEqual(before);

    expect(await readdir(join(output, ".captures"))).toStrictEqual(capturesBefore);

    if (stage === "record") {
      expect(await readFile(previousReceipt)).toEqual(previous);

      expect((await readdir(previousCapture)).sort()).toStrictEqual(
        [...previousFiles, "hesperia-build.json"].sort(),
      );
    } else {
      expect(await readdir(previousCapture)).toStrictEqual(previousFiles);
    }

    expect("control" in (await readCompletedBuildDirectory(output))).toBe(true);
  }
});

test("targeted publication refuses a linked output directory before writing through it", async () => {
  const root = await projectRoot();
  const outside = await projectRoot();

  await writeFile(join(outside, "retained.bin"), "outside stays unchanged");

  await symlink(
    outside,
    join(root, ".hesperia"),
    process.platform === "win32" ? "junction" : "dir",
  );

  await expect(publishTargetedBuild(root, preparedBrowser(false).build)).rejects.toThrow(
    "real directory",
  );

  expect(await readdir(outside)).toStrictEqual(["retained.bin"]);

  expect(await readFile(join(outside, "retained.bin"), "utf8")).toBe("outside stays unchanged");
});

test("browser target preview serves source-free captures and closes its listener once", async () => {
  const root = await projectRoot();
  const fixture = preparedBrowser(true);
  const expectedGeneratedAssets = {
    root: { kind: "path", pathname: "/_hesperia/" },
    moduleCredentials: "anonymous",
    credentials: "same-origin",
  };
  const expectedWrapper = [
    'import { start } from "./assets/startup.mjs";',
    `await start("/shop", ${JSON.stringify(expectedGeneratedAssets)});`,
    "",
  ].join("\n");

  await publishTargetedBuild(root, fixture.build);

  let server: ProjectServer | undefined;

  try {
    server = await previewProject(root, 0, { mountURL: "/shop" });
    const response = await fetch(new URL(`/shop${fixture.publicPath}`, server.url));

    expect(response.status).toBe(200);

    expect(new Uint8Array(await response.arrayBuffer())).toEqual(fixture.binary);

    const head = await fetch(new URL(`/shop${fixture.publicPath}`, server.url), { method: "HEAD" });

    expect(head.status).toBe(200);

    expect((await head.arrayBuffer()).byteLength).toBe(0);

    const wrapper = await fetch(new URL("/shop/_hesperia/startup.js", server.url));

    expect(await wrapper.text()).toBe(expectedWrapper);

    const missing = await fetch(new URL("/shop/_hesperia/assets/missing.js", server.url));

    expect(missing.status).toBe(404);

    await missing.arrayBuffer();

    for (const [path, status] of [
      ["/shop/items/42?view=full", 200],
      ["/shop/unknown/path", 404],
    ] as const) {
      const document = await fetch(new URL(path, server.url), { headers: { accept: "text/html" } });

      expect(document.status).toBe(status);

      expect(await document.text()).toContain(
        '<script type="module" crossorigin="anonymous" src="/_hesperia/startup.js"></script>',
      );
    }

    const closing = server.close();

    expect(server.close()).toBe(closing);

    await closing;

    await expect(fetch(server.url)).rejects.toThrow();
  } finally {
    await server?.close();
  }
});
