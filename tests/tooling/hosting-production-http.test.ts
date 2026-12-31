import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { API } from "typescript/unstable/async";
import { chromium } from "playwright";
import { parse } from "parse5";
import { browserLaunchOptions } from "../support/browser-launch.mjs";
import { decodeDevelopmentAuthorityEventTextV5 } from "../../packages/hesperia/src/runtime/update-protocol.ts";
import { createBunHostServer } from "../../packages/hosting/src/adapters/bun.ts";
import { randomUUID } from "node:crypto";
import * as filesystem from "node:fs";
import * as filesystemPromises from "node:fs/promises";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  createTargetedHost,
  readTargetedBuild,
  type CapturedPublicBuild,
  type HostingRecordV3,
} from "../../packages/hosting/src/index.ts";
import {
  BROWSER_STATIC_ROUTING_ASSET,
  decodeBrowserStaticRouting,
  encodeBrowserStaticRouting,
  encodeTargetedControlRecord,
  readCompletedBuildDirectory,
  resolveProductionTarget,
  snapshotTargetedControl,
} from "../../packages/hosting/src/internal/index.ts";
import {
  prepareBuildLocal,
  prepareDevelopmentProjectLocal,
  prepareBuild,
  ProjectError,
  writeBuild,
  type DevelopmentBuild,
  type TargetedPreparedBuild,
} from "../../packages/tooling/src/project.ts";
import {
  devProject,
  previewProject,
  type ProjectServer,
} from "../../packages/tooling/src/server.ts";
import {
  developmentWorkerTest,
  retireDevelopmentServer,
  workerFixture,
} from "./development-worker-case.ts";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "./fixture-dependencies.ts";

const devTest = developmentWorkerTest(import.meta.path, test);

const toolingEntry = import.meta.resolve("@hesperia/tooling");
const workerServer: typeof import("../../packages/tooling/dist/server.js") = await import(
  new URL("server.js", toolingEntry).href
);

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await unlinkFrameworkPackages(root);

    await rm(root, { recursive: true, force: true });
  }
});

function sha256(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

function logServerLifecycle(label: string, server: ProjectServer, lifecycle: "open" | "closed") {
  console.log(
    `[hosting-production-http] ${JSON.stringify({
      label,
      pid: process.pid,
      url: server.url.href,
      lifecycle,
    })}`,
  );
}

async function closeServer(label: string, server: ProjectServer | undefined): Promise<void> {
  if (!server) return;

  await server.close();

  logServerLifecycle(label, server, "closed");
}

type ConfigurationFormat = "typescript" | "json";

const browserRouteSource = `import { route } from "hesperia/routing";
console.log("SERVER_ROUTE_MARKER");
const guard = () => true;
export default route({
  guard,
  render: { clientRender: "required", ssr: "forbidden", stream: "forbidden", ssg: "forbidden", hydration: "forbidden" },
});
`;

async function createProjectRoot(
  prefix: string,
  format: ConfigurationFormat,
  mountURL = "/",
  hosting = false,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));

  roots.push(root);

  await linkFrameworkPackages(root, { hosting });

  await mkdir(join(root, "src", "routes"), { recursive: true });

  await writeFile(
    join(root, "app.tsx"),
    `export default function App(props: { children: () => unknown }) {
  return <html><head></head><body>{props.children()}</body></html>;
}
`,
  );

  await writeFile(
    join(root, "src", "routes", "+page.tsx"),
    "export default function Home() { return <main>Public file host</main>; }\n",
  );

  await writeFile(join(root, "src", "routes", "+route.ts"), browserRouteSource);

  const configuration = {
    mountURL,
    target: { version: 1, runtime: "browser", profile: "static" },
  };

  if (format === "typescript") {
    await writeFile(
      join(root, "hesperia.config.ts"),
      `import { defineConfig } from "@hesperia/tooling";\nexport default defineConfig(${JSON.stringify(configuration)});\n`,
    );
  } else {
    await writeFile(join(root, "hesperia.config.json"), JSON.stringify(configuration));
  }

  return root;
}

async function writeRouteOutcomeFixture(
  root: string,
  options: {
    readonly errors: boolean;
    readonly stream: "required" | "forbidden";
    readonly apiOrigin: string;
  },
): Promise<void> {
  const write = async (relativePath: string, lines: readonly string[]) => {
    const target = join(root, relativePath);

    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, lines.join("\n") + "\n");
  };

  await writeFile(
    join(root, "hesperia.config.json"),
    JSON.stringify({ target: { version: 1, runtime: "bun", profile: "hono" } }),
  );
  await writeFile(
    join(root, "api-base.ts"),
    "export const apiOrigin = " + JSON.stringify(options.apiOrigin) + ";\n",
  );
  await write("src/routes/+route.ts", [
    'import { route, type Route } from "hesperia/routing";',
    'import { apiOrigin } from "../../api-base";',
    "",
    "const rootRequests = new WeakSet<Request>();",
    'export const rootValue = { marker: "root-value", undefinedMember: undefined };',
    "export function sameRootRequest(request: Request): boolean {",
    "  return rootRequests.has(request);",
    "}",
    "async function waitForOutcomeGate(request: Request, key: string): Promise<void> {",
    '  const response = await fetch(new URL("/outcome?key=" + encodeURIComponent(key), apiOrigin), {',
    "    signal: request.signal,",
    "  });",
    '  if (!response.ok) throw new Error("The route outcome gate failed");',
    "  await response.text();",
    "}",
    "async function loadRoot({ request }: Route.LoadContext) {",
    "  rootRequests.add(request);",
    "  const url = new URL(request.url);",
    '  const mode = url.searchParams.get("mode") ?? "success";',
    '  if (mode === "root-error") throw new Error("ROUTE_OUTCOME_PRIVATE_CAUSE_ROOT");',
    '  if (mode === "nearest" && url.searchParams.get("root") === "undefined") return undefined;',
    "  return rootValue;",
    "}",
    "",
    "export default route({",
    "  render: {",
    '    clientRender: "required",',
    '    ssr: "required",',
    '    stream: "' + options.stream + '",',
    '    ssg: "forbidden",',
    '    hydration: "required",',
    "  },",
    '  headers: { "x-route-outcome": "root", "set-cookie": "route-outcome=selected; Path=/; SameSite=Lax" },',
    "  load: loadRoot,",
    "});",
  ]);
  await write("src/routes/+page.tsx", [
    "export default function Home() {",
    '  return <main id="outcome-home">OUTCOME_HOME</main>;',
    "}",
  ]);
  await write("src/routes/+layout.tsx", [
    'import type { Page, Rendered } from "hesperia";',
    "",
    "export default function RootLayout(props: Page.Props<{ children: Rendered }>) {",
    '  return <section id="outcome-root-layout">{props.children()}</section>;',
    "}",
  ]);
  await write("src/routes/pending/[id]/+route.ts", [
    'import { route, type Route } from "hesperia/routing";',
    'import { apiOrigin } from "../../../../api-base";',
    'import { rootValue, sameRootRequest } from "../../+route.ts";',
    "",
    "async function waitForOutcomeGate(request: Request, key: string): Promise<void> {",
    '  const response = await fetch(new URL("/outcome?key=" + encodeURIComponent(key), apiOrigin), {',
    "    signal: request.signal,",
    "  });",
    '  if (!response.ok) throw new Error("The child outcome gate failed");',
    "  await response.text();",
    "}",
    "async function loadChild({ request, params }: Route.LoadContext) {",
    '  const mode = new URL(request.url).searchParams.get("mode") ?? "success";',
    "  if (!sameRootRequest(request)) {",
    '    await waitForOutcomeGate(request, "request-mismatch");',
    '    throw new Error("The root and child route loaders received different Request references");',
    "  }",
    '  if (mode === "raw-response")',
    '    return new Response("RAW_ROUTE_RESPONSE", {',
    "      status: 418,",
    '      headers: { "x-route-outcome": "raw" },',
    "    });",
    '  if (["nearest", "empty", "outer", "default", "loader-error", "exhausted"].includes(mode)) {',
    '    await waitForOutcomeGate(request, "child-" + mode);',
    '    throw new Error("ROUTE_OUTCOME_PRIVATE_CAUSE_CHILD:" + mode);',
    "  }",
    '  if (mode === "not-found" || mode === "late-page-error")',
    '    return { marker: "child-value", shared: rootValue };',
    '  return { marker: "child-value", shared: rootValue };',
    "}",
    "",
    "export default route({ load: loadChild });",
  ]);
  await write("src/routes/pending/[id]/+layout.tsx", [
    'import type { Page, Rendered } from "hesperia";',
    "",
    "export default function ChildLayout(",
    "  props: Page.Props<{ children: Rendered }>,",
    ") {",
    '  return <section id="outcome-child-layout" data-route-param={props.params.id}>{props.children()}</section>;',
    "}",
  ]);
  await write("src/routes/pending/[id]/+loading.tsx", [
    "export default function OutcomeLoading() {",
    '  return <output id="outcome-route-loading">OUTCOME_LOADING</output>;',
    "}",
  ]);
  await write("src/routes/pending/[id]/+page.tsx", [
    'import { AsyncBoundary } from "hesperia";',
    'import type { Page } from "hesperia";',
    'import { apiOrigin } from "../../../../api-base";',
    "",
    "async function LateOutcomePage() {",
    '  const response = await fetch(new URL("/outcome?key=late-page", apiOrigin));',
    "  await response.text();",
    '  throw new Error("ROUTE_OUTCOME_PRIVATE_CAUSE_LATE_PAGE");',
    "}",
    "",
    "export default function OutcomePage(",
    "  props: Page.Props<{ queryParams: { mode?: string; term?: string } }>,",
    ") {",
    '  if (props.queryParams().get("mode") === "late-page-error")',
    '    return <AsyncBoundary fallback={<output id="outcome-page-loading">OUTCOME_PAGE_LOADING</output>}><LateOutcomePage /></AsyncBoundary>;',
    '  return <main id="outcome-page">{props.params.id}|{props.queryParams().get("term") ?? "missing"}</main>;',
    "}",
  ]);

  if (!options.errors) return;

  await write("src/routes/+error.tsx", [
    'import type { Page } from "hesperia";',
    "",
    "export default function RootError(",
    "  props: Page.Props<{ queryParams: { mode?: string; term?: string }; error: unknown }>,",
    ") {",
    "  const projection = props.error as { readonly stack?: unknown };",
    '  const stack = typeof projection.stack === "string" ? projection.stack : "STACK_OMITTED";',
    '  if (props.queryParams().get("mode") === "exhausted") throw new Error("ROUTE_OUTCOME_PRIVATE_CAUSE_ROOT_VIEW");',
    '  return <main id="outcome-root-error">OUTCOME_ROOT_ERROR<output id="outcome-error-stack">{stack}</output></main>;',
    "}",
  ]);
  await write("src/routes/pending/+error.tsx", [
    'import type { Page } from "hesperia";',
    "",
    "export default function PendingError(",
    "  props: Page.Props<{ queryParams: { mode?: string }; error: unknown }>,",
    ") {",
    '  if (props.queryParams().get("mode") === "default" || props.queryParams().get("mode") === "exhausted")',
    '    throw new Error("ROUTE_OUTCOME_PRIVATE_CAUSE_PENDING_VIEW");',
    '  return <main id="outcome-pending-error">OUTCOME_PENDING_ERROR</main>;',
    "}",
  ]);
  await write("src/routes/pending/[id]/+error.tsx", [
    'import type { Page } from "hesperia";',
    "",
    "export default function ChildError(",
    "  props: Page.Props<{ queryParams: { mode?: string; term?: string }; error: unknown }>,",
    ") {",
    '  const mode = props.queryParams().get("mode");',
    '  if (mode === "empty") return null;',
    '  if (mode === "outer" || mode === "default" || mode === "exhausted")',
    '    throw new Error("ROUTE_OUTCOME_PRIVATE_CAUSE_CHILD_VIEW");',
    "  const stackValue = props.error as { readonly stack?: unknown };",
    '  const rootSlot = props.routeData["/"];',
    "  const root = rootSlot?.();",
    '  const ownSlot = props.routeData["/pending/[id]"];',
    "  const own = ownSlot?.();",
    '  const rootMarker = root === undefined ? "undefined" : root && typeof root === "object" && "marker" in root ? String(root.marker) : "missing";',
    '  const ownMarker = own === undefined ? "missing" : own && typeof own === "object" && "marker" in own ? String(own.marker) : "missing";',
    '  return <main id="outcome-child-error" data-route-param={props.params.id} data-term={props.queryParams().get("term") ?? "missing"}><output id="outcome-error-stack">{typeof stackValue.stack === "string" ? stackValue.stack : "STACK_OMITTED"}</output><output id="outcome-error-data">{typeof rootSlot}|{rootMarker}|{typeof ownSlot}|{ownMarker}</output></main>;',
    "}",
  ]);
  await write("src/routes/pending/[id]/+not-found.tsx", [
    'import type { Page } from "hesperia";',
    "",
    "export default function DynamicNotFound(",
    "  props: Page.Props<{ queryParams: { term?: string } }>,",
    ") {",
    '  const root = props.routeData["/"]();',
    '  const own = props.routeData["/pending/[id]"]();',
    '  const rootMarker = root && typeof root === "object" && "marker" in root ? String(root.marker) : "missing";',
    '  const ownMarker = own && typeof own === "object" && "marker" in own ? String(own.marker) : "missing";',
    '  const shared = own && typeof own === "object" && "shared" in own && own.shared === root;',
    '  return <main id="outcome-not-found">OUTCOME_NOT_FOUND|{props.params.id}|{props.queryParams().get("term") ?? "missing"}|{rootMarker}|{ownMarker}|{String(shared)}</main>;',
    "}",
  ]);
}

interface RouteOutcomeGate {
  readonly request: Request;
  release(): void;
}

interface RouteOutcomeGateServer {
  readonly origin: string;
  holdNext(key: string): void;
  waitForRequest(key: string): Promise<RouteOutcomeGate>;
  countRequests(key: string): number;
  releaseAll(): void;
  close(): Promise<void>;
}

function outcomeDeferred<T>(): {
  readonly promise: Promise<T>;
  resolve(value: T): void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });

  return { promise, resolve };
}

function createRouteOutcomeGateServer(): RouteOutcomeGateServer {
  const heldCounts = new Map<string, number>();
  const requestCounts = new Map<string, number>();
  const queued = new Map<string, RouteOutcomeGate[]>();
  const waiters = new Map<string, ((gate: RouteOutcomeGate) => void)[]>();
  const active = new Set<RouteOutcomeGate>();
  let releasedAll = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const key = new URL(request.url).searchParams.get("key");

      if (!key) return new Response("Missing outcome gate key", { status: 400 });
      requestCounts.set(key, (requestCounts.get(key) ?? 0) + 1);

      const remaining = heldCounts.get(key) ?? 0;

      if (!releasedAll && remaining > 0) {
        heldCounts.set(key, remaining - 1);
        const released = outcomeDeferred<void>();
        let isReleased = false;
        const gate: RouteOutcomeGate = {
          request,
          release() {
            if (isReleased) return;
            isReleased = true;
            active.delete(gate);
            released.resolve(undefined);
          },
        };

        active.add(gate);
        const pendingWaiters = waiters.get(key);

        if (pendingWaiters?.length) {
          const resolve = pendingWaiters.shift()!;

          if (!pendingWaiters.length) waiters.delete(key);
          resolve(gate);
        } else {
          const pending = queued.get(key) ?? [];

          pending.push(gate);
          queued.set(key, pending);
        }

        await released.promise;
      }

      return new Response("route-outcome-gate:" + key);
    },
  });

  return {
    origin: server.url.origin,
    holdNext(key) {
      heldCounts.set(key, (heldCounts.get(key) ?? 0) + 1);
    },
    waitForRequest(key) {
      const pending = queued.get(key) ?? [];

      if (pending.length) return Promise.resolve(pending.shift()!);

      return new Promise((resolve) => {
        const pendingWaiters = waiters.get(key) ?? [];

        pendingWaiters.push(resolve);
        waiters.set(key, pendingWaiters);
      });
    },
    countRequests(key) {
      return requestCounts.get(key) ?? 0;
    },
    releaseAll() {
      releasedAll = true;
      for (const gate of active) gate.release();
    },
    async close() {
      await server.stop(false);
    },
  };
}

function withRouteOutcomeDeadline<T>(
  operation: Promise<T>,
  message: string,
  timeoutMs = 20_000,
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;

  return Promise.race([
    operation,
    new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => {
    if (timeout !== undefined) clearTimeout(timeout);
  });
}

function isInProcessTargetedCapture(
  captured: Awaited<ReturnType<typeof readTargetedBuild>>,
): captured is Exclude<
  Awaited<ReturnType<typeof readTargetedBuild>>,
  { readonly control: { readonly version: 1 } }
> {
  return captured.control.version === 3;
}

async function readTargetedPublicCapture(buildDirectory: string): Promise<CapturedPublicBuild> {
  const completed = await readCompletedBuildDirectory(buildDirectory);

  if (
    !("control" in completed) ||
    completed.control.kind !== "browser" ||
    !("publicFiles" in completed.inventory) ||
    "serverFiles" in completed.inventory
  )
    throw new Error("The published fixture must be a targeted browser capture with public files");

  return completed.inventory;
}

async function readBrowserStaticV4Capture(buildDirectory: string, hostingVersion: 1 | 2) {
  const captured = await readTargetedBuild(buildDirectory);

  expect(captured).toMatchObject({
    version: 4,
    control: {
      kind: "browser",
      productionTarget: { descriptorIdentity: "hesperia.target/browser-static/1" },
      hosting: { version: hostingVersion, mode: "production" },
    },
  });

  return captured;
}

async function referencedDeferredAsset(build: TargetedPreparedBuild, marker: string) {
  if (build.buildKind !== "production-browser-v1" && build.buildKind !== "production-browser-v2")
    throw new Error("The retained graph fixture requires a normal browser build");

  const mount = build.hosting.standaloneMountURL;
  const managed = `${mount === "/" ? "" : mount}/_hesperia`;
  const tableURL = new URL(managed + build.control.routeTable, "https://hesperia.invalid");
  const table = await build.files.get(build.control.routeTable)!.text();
  const pending = [...table.matchAll(/\bimport\s*\(\s*["'](\.{1,2}\/[^"']+)["']/gu)].map(
    (match) => new URL(match[1]!, tableURL),
  );
  const visited = new Set<string>();

  while (pending.length) {
    const url = pending.shift()!;

    if (visited.has(url.pathname)) continue;

    visited.add(url.pathname);

    if (!url.pathname.startsWith(`${managed}/assets/`))
      throw new Error(
        `The generated deferred import escaped its managed namespace: ${url.pathname}`,
      );

    const path = url.pathname.slice(managed.length);
    const asset = build.hosting.assets.find((item) => item.path === path);
    const blob = build.files.get(path);

    if (!asset || !blob || !asset.contentType.startsWith("text/javascript"))
      throw new Error(`The generated deferred import has no JavaScript inventory entry: ${path}`);

    const source = await blob.text();

    if (source.includes(marker)) {
      const bytes = new Uint8Array(await blob.arrayBuffer());

      expect(sha256(bytes)).toBe(asset.sha256);

      return { path, requestPath: url.pathname, asset, bytes };
    }

    for (const match of source.matchAll(
      /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["'](\.{1,2}\/[^"']+)["']/gu,
    ))
      pending.push(new URL(match[1]!, url));
  }

  throw new Error(`No actual deferred graph resource contains ${marker}`);
}

interface PublicFileFixture {
  readonly relativePath: string;
  readonly urlPath: string;
  readonly bytes: Uint8Array;
  readonly contentType: string;
}

const publicFiles: readonly PublicFileFixture[] = [
  {
    relativePath: "_underscored.bin",
    urlPath: "/_underscored.bin",
    bytes: new Uint8Array([0x5f, 0x75, 0x6e, 0xff]),
    contentType: "application/octet-stream",
  },
  {
    relativePath: "assets/data.bin",
    urlPath: "/assets/data.bin",
    bytes: new Uint8Array([0x00, 0x01, 0x80, 0xff]),
    contentType: "application/octet-stream",
  },
  {
    relativePath: "assets/empty.bin",
    urlPath: "/assets/empty.bin",
    bytes: new Uint8Array(),
    contentType: "application/octet-stream",
  },
  {
    relativePath: "café #%.txt",
    urlPath: "/caf%C3%A9%20%23%25.txt",
    bytes: new TextEncoder().encode("public café bytes"),
    contentType: "text/plain;charset=utf-8",
  },
  {
    relativePath: "literal%20name.bin",
    urlPath: "/literal%2520name.bin",
    bytes: new Uint8Array([0x25, 0x32, 0x30]),
    contentType: "application/octet-stream",
  },
  {
    relativePath: "objects/data.bin",
    urlPath: "/objects/data.bin",
    bytes: new Uint8Array([0x6f, 0x62, 0x6a, 0x65, 0x63, 0x74, 0x73]),
    contentType: "application/octet-stream",
  },
];

async function writePublicFiles(root: string): Promise<void> {
  for (const file of publicFiles) {
    const filename = join(root, "public", ...file.relativePath.split("/"));

    await mkdir(dirname(filename), { recursive: true });

    await writeFile(filename, file.bytes);
  }
}

function expectedPublicRecords(files: readonly PublicFileFixture[] = publicFiles) {
  return files.map((file) => ({
    relativePath: file.relativePath,
    urlPath: file.urlPath,
    sha256: sha256(file.bytes),
    contentType: file.contentType,
  }));
}

async function writeLinkedPublicFiles(root: string): Promise<readonly PublicFileFixture[]> {
  const publicRoot = join(root, "public");
  const sourceRoot = join(root, "source-public");
  const targets = join(root, "source-files");
  const directoryLinkType = process.platform === "win32" ? "junction" : "dir";

  await mkdir(sourceRoot);

  await mkdir(targets);

  await symlink(sourceRoot, publicRoot, directoryLinkType);

  await writePublicFiles(root);

  await rename(join(sourceRoot, "assets"), join(targets, "assets"));

  await symlink(join(targets, "assets"), join(sourceRoot, "assets"), directoryLinkType);

  await symlink(join(targets, "assets"), join(sourceRoot, "mirrored-assets"), directoryLinkType);

  const original = publicFiles.find((file) => file.urlPath === "/objects/data.bin")!;
  const target = join(targets, "shared.bin");
  const chain = join(targets, "chain.bin");

  await writeFile(target, original.bytes);

  await unlink(join(publicRoot, "objects", "data.bin"));

  await symlink(target, join(publicRoot, "objects", "data.bin"), "file");

  await symlink(target, chain, "file");

  await symlink(chain, join(publicRoot, "objects", "alias.bin"), "file");

  const relativeBytes = new Uint8Array([0x72, 0x65, 0x6c]);

  await mkdir(join(targets, "branch", "deep"), { recursive: true });

  await writeFile(join(targets, "branch", "shared.bin"), relativeBytes);

  await symlink(join(targets, "branch", "deep"), join(targets, "through"), directoryLinkType);

  await symlink(
    "../../source-files/through/../shared.bin",
    join(publicRoot, "objects", "native-relative.bin"),
    "file",
  );

  return [
    ...publicFiles,
    { ...original, relativePath: "objects/alias.bin", urlPath: "/objects/alias.bin" },
    {
      relativePath: "objects/native-relative.bin",
      urlPath: "/objects/native-relative.bin",
      bytes: process.platform === "win32" ? original.bytes : relativeBytes,
      contentType: "application/octet-stream",
    },
    ...publicFiles
      .filter((file) => file.relativePath.startsWith("assets/"))
      .map((file) => ({
        ...file,
        relativePath: file.relativePath.replace("assets/", "mirrored-assets/"),
        urlPath: file.urlPath.replace("/assets/", "/mirrored-assets/"),
      })),
  ].sort((left, right) =>
    left.urlPath < right.urlPath ? -1 : left.urlPath > right.urlPath ? 1 : 0,
  );
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

function createDeadline(
  milliseconds: number,
  message = "Development public-file journey timed out",
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(message)), milliseconds);

  return { signal: controller.signal, close: () => clearTimeout(timer) };
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);

  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason ?? new Error("Development public-file journey timed out"));

    signal.addEventListener("abort", onAbort, { once: true });
  });

  return Promise.race([promise, aborted]).finally(() => {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  });
}

function watchEndpoint(base: URL): URL {
  const endpoint = new URL("/_hesperia/events", base);

  endpoint.searchParams.set("protocol", "5");
  endpoint.searchParams.set("connection", randomUUID());

  return endpoint;
}

async function expectInitialWatchEvents(next: () => Promise<string>): Promise<void> {
  expect(await next()).toBe(": connected");
  const initial = await next();

  expect(initial.startsWith("data: ")).toBe(true);
  expect(JSON.parse(initial.slice("data: ".length))).toMatchObject({
    protocolVersion: 5,
    kind: "resynchronize",
    current: { sequence: 0 },
  });
}

function nextDevelopmentEvent(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal | (() => AbortSignal),
) {
  const decoder = new TextDecoder();
  let pending = "";

  return async (): Promise<string> => {
    for (;;) {
      const boundary = pending.indexOf("\n\n");

      if (boundary >= 0) {
        const event = pending.slice(0, boundary);

        pending = pending.slice(boundary + 2);

        return event;
      }

      const chunk = await withAbort(
        reader.read(),
        typeof signal === "function" ? signal() : signal,
      );

      if (chunk.done) throw new Error("Development event stream closed before the expected event");

      pending += decoder.decode(chunk.value, { stream: true });
    }
  };
}

async function waitForPublicBytes(
  nextEvent: () => Promise<string>,
  url: URL,
  expected: Uint8Array,
  signal: AbortSignal,
): Promise<void> {
  for (;;) {
    const event = await nextEvent();

    if (!event.includes("data:")) continue;

    const response = await fetch(url, {
      headers: { accept: "application/octet-stream" },
      signal,
    });
    const actual = new Uint8Array(await response.arrayBuffer());

    if (response.status === 200 && sameBytes(actual, expected)) return;
  }
}

async function waitForPublicMiss(
  nextEvent: () => Promise<string>,
  url: URL,
  signal: AbortSignal,
): Promise<void> {
  for (;;) {
    const event = await nextEvent();

    if (!event.includes("data:")) continue;

    if (
      (
        await fetch(url, {
          headers: { accept: "application/octet-stream" },
          signal,
        })
      ).status === 404
    )
      return;
  }
}

async function buildFailure(root: string): Promise<string> {
  try {
    await prepareBuild(root);
  } catch (error) {
    const diagnostics =
      typeof error === "object" && error !== null && "diagnostics" in error
        ? JSON.stringify(error.diagnostics)
        : "";

    return `${String(error)} ${diagnostics}`.replaceAll("\\", "/");
  }

  throw new Error("Expected the invalid public-file build to fail");
}

function completion() {
  let resolve!: () => void;
  const promise = new Promise<void>((accept) => {
    resolve = accept;
  });

  return { promise, resolve };
}

interface ObservedWatch {
  readonly directory: string;
  closed: boolean;
  notify(filename: string | null): void;
  close(): void;
}

function observePublicWatches(root: string) {
  const native = { ...filesystem };
  const nativePromises = { ...filesystemPromises };
  const canonicalRoot = String(native.realpathSync(root));
  const records: ObservedWatch[] = [];
  const waiting: { directory: string; after: number; resolve(record: ObservedWatch): void }[] = [];
  let exactNativeHold: { target: string; onNotification(): boolean } | undefined;
  const heldNotifications = new Set<string>();
  let failDirectory: string | undefined;
  let earlyNotificationDirectory: string | undefined;
  let beforeRegistration: { directory: string; run(): void } | undefined;
  let afterRead: { filename: string; run(): void } | undefined;

  const afterSourceRead = (filename: unknown): void => {
    if (afterRead && filename === afterRead.filename) {
      const action = afterRead;

      afterRead = undefined;

      action.run();
    }
  };

  mock.module("node:fs/promises", () => ({
    ...nativePromises,
    async readFile(...args: unknown[]) {
      const bytes = await Reflect.apply(nativePromises.readFile, nativePromises, args);

      afterSourceRead(args[0]);

      return bytes;
    },
    async open(...args: unknown[]) {
      const handle = await Reflect.apply(nativePromises.open, nativePromises, args);
      const read = handle.readFile;

      handle.readFile = async (...readArguments: unknown[]) => {
        const bytes = await Reflect.apply(read, handle, readArguments);

        afterSourceRead(args[0]);

        return bytes;
      };

      return handle;
    },
  }));

  mock.module("node:fs", () => ({
    ...native,
    watch(...args: unknown[]) {
      const directory = typeof args[0] === "string" ? String(native.realpathSync(args[0])) : "";
      const path = relative(canonicalRoot, directory);
      const owned =
        directory === dirname(canonicalRoot) ||
        (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
      const callbackIndex = typeof args[1] === "function" ? 1 : 2;
      const callback = args[callbackIndex];

      if (!owned || typeof callback !== "function")
        return Reflect.apply(native.watch, native, args);

      if (directory === failDirectory)
        throw new Error(`Controlled Q10 watch registration failure: ${directory}`);

      if (beforeRegistration && directory === beforeRegistration.directory) {
        const action = beforeRegistration;

        beforeRegistration = undefined;

        action.run();
      }

      const registration = Reflect.apply(native.watch, native, [
        ...args.slice(0, callbackIndex),
        function (this: filesystem.FSWatcher, event: string, filename: string | Buffer | null) {
          if (
            filename === null &&
            exactNativeHold &&
            relative(directory, dirname(exactNativeHold.target)) === "" &&
            exactNativeHold.onNotification()
          )
            return;

          if (filename !== null) {
            const changed = resolve(directory, filename.toString());

            if (exactNativeHold && relative(exactNativeHold.target, changed) === "") {
              exactNativeHold.onNotification();

              return;
            }

            const controlled = [...heldNotifications].some((target) => {
              const fromTarget = relative(target, changed);
              const fromChange = relative(changed, target);

              return [fromTarget, fromChange].some(
                (path) => !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`),
              );
            });

            if (controlled) return;
          }

          Reflect.apply(callback, this, [event, filename]);
        },
      ]) as filesystem.FSWatcher;
      const close = registration.close.bind(registration);
      const record: ObservedWatch = {
        directory,
        closed: false,
        notify(filename) {
          Reflect.apply(callback, registration, ["change", filename]);
        },
        close() {
          registration.close();
        },
      };

      registration.close = () => {
        close();

        record.closed = true;
      };

      records.push(record);

      if (directory === earlyNotificationDirectory) record.notify(null);

      for (const waiter of waiting)
        if (waiter.directory === directory && records.length > waiter.after) waiter.resolve(record);

      return registration;
    },
  }));

  return {
    records,
    holdFileNotifications(filename: string, onNotification: () => boolean): void {
      const target = String(native.realpathSync(filename));
      const fromRoot = relative(canonicalRoot, target);

      if (
        !fromRoot ||
        isAbsolute(fromRoot) ||
        fromRoot === ".." ||
        fromRoot.startsWith(".." + sep) ||
        exactNativeHold
      )
        throw new Error("Expected one file inside the watcher fixture");

      exactNativeHold = { target, onNotification };
    },
    holdNotifications(...paths: string[]): void {
      for (const path of paths) heldNotifications.add(resolve(path));
    },
    registration(directory: string): ObservedWatch {
      const canonical = String(native.realpathSync(directory));
      const record = records.find((item) => !item.closed && item.directory === canonical);

      if (!record) throw new Error(`No active native watch registration for ${directory}`);

      return record;
    },
    waitFor(directory: string, after: number): Promise<ObservedWatch> {
      const canonical = String(native.realpathSync(directory));
      const found = records
        .slice(after)
        .find((item) => !item.closed && item.directory === canonical);

      if (found) return Promise.resolve(found);

      return new Promise((resolve) => waiting.push({ directory: canonical, after, resolve }));
    },
    failAt(directory?: string): void {
      failDirectory = directory === undefined ? undefined : String(native.realpathSync(directory));
    },
    notifyDuringRegistration(directory: string): void {
      earlyNotificationDirectory = String(native.realpathSync(directory));
    },
    beforeRegistration(directory: string, run: () => void): void {
      beforeRegistration = { directory: String(native.realpathSync(directory)), run };
    },
    afterRead(filename: string, run: () => void): void {
      afterRead = { filename: String(native.realpathSync(filename)), run };
    },
    restore(): void {
      try {
        for (const record of records) if (!record.closed) record.close();
      } finally {
        mock.module("node:fs", () => native);
        mock.module("node:fs/promises", () => nativePromises);
      }
    },
  };
}

test("one production capture serves exact assets at root and a nested mount", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-hosting-http-"));

  roots.push(root);

  await linkFrameworkPackages(root);

  await mkdir(join(root, "src/routes/early"), { recursive: true });

  await writeFile(
    join(root, "hesperia.config.json"),
    JSON.stringify({
      mountURL: "/dashboard",
      target: { version: 1, runtime: "browser", profile: "static" },
    }),
  );

  await writeFile(
    join(root, "app.tsx"),
    await readFile(join(import.meta.dir, "fixtures/applications/production-host/app.tsx"), "utf8"),
  );

  await writeFile(
    join(root, "app.css"),
    await readFile(join(import.meta.dir, "fixtures/applications/production-host/app.css"), "utf8"),
  );

  await writeFile(
    join(root, "src/routes/+route.ts"),
    await readFile(
      join(import.meta.dir, "fixtures/applications/production-host/src/routes/+route.ts"),
      "utf8",
    ),
  );

  await writeFile(
    join(root, "src/routes/+page.tsx"),
    await readFile(
      join(import.meta.dir, "fixtures/applications/production-host/src/routes/+page.tsx"),
      "utf8",
    ),
  );

  await writeFile(
    join(root, "src/routes/home.css"),
    await readFile(
      join(import.meta.dir, "fixtures/applications/production-host/src/routes/home.css"),
      "utf8",
    ),
  );

  await writeFile(
    join(root, "src/routes/early/+page.tsx"),
    await readFile(
      join(import.meta.dir, "fixtures/applications/production-host/src/routes/early/http-page.tsx"),
      "utf8",
    ),
  );

  await writeFile(
    join(root, "src/routes/early/early.css"),
    await readFile(
      join(
        import.meta.dir,
        "fixtures/applications/production-host/src/routes/early/http-early.css",
      ),
      "utf8",
    ),
  );

  const requestFailure = await buildFailure(root);

  expect(requestFailure).toContain("HES-STATIC-REQUEST");

  expect(requestFailure).toContain("load request declaration");

  expect(filesystem.existsSync(join(root, ".hesperia", "build", "hesperia-build.json"))).toBe(
    false,
  );

  await writeFile(join(root, "src/routes/+route.ts"), browserRouteSource);

  const build = await prepareBuild(root);

  expect(build.diagnostics).toStrictEqual([]);

  if (build.buildKind !== "production-browser-v1")
    throw new Error("The browser asset fixture requires a production-browser-v1 build");

  expect(build.hosting.version).toBe(1);

  expect(
    JSON.parse(await build.files.get("/hesperia-build.json")!.text()).hosting,
  ).not.toHaveProperty("publicFiles");

  expect(build.hosting.standaloneMountURL).toBe("/dashboard");

  const record = JSON.parse(await build.files.get("/hesperia-build.json")!.text()) as {
    readonly routeGuards: Readonly<Record<string, string>>;
    readonly routeTable: string;
  };

  const guardPath = record.routeGuards["src/routes/+route.ts"]!;

  expect(guardPath).toMatch(/^\/assets\/routes\/guard-.*\.js$/u);

  const routeTable = await build.files.get(record.routeTable)!.text();

  expect(routeTable).toContain('import("./routes/guard-');

  expect(routeTable).not.toContain('import("/assets/routes/guard-');

  const emittedJavaScript = (
    await Promise.all(
      [...build.files].filter(([path]) => path.endsWith(".js")).map(([, file]) => file.text()),
    )
  ).join("\n");

  expect(emittedJavaScript).not.toContain("SERVER_ROUTE_MARKER");

  await writeBuild(root, build);

  let rootServer: ProjectServer | undefined;

  let dashboardServer: ProjectServer | undefined;

  try {
    rootServer = await previewProject(root, 0, {
      mountURL: "/",
      generatedAssets: { baseURL: "/_hesperia/" },
    });
    logServerLifecycle("production-managed-root", rootServer, "open");

    dashboardServer = await previewProject(root, 0, { mountURL: "/dashboard" });
    logServerLifecycle("production-managed-dashboard", dashboardServer, "open");

    const mounts = [
      { server: rootServer, mount: "", path: "/early" },
      { server: dashboardServer, mount: "/dashboard", path: "/dashboard/early" },
    ];

    for (const fixture of mounts) {
      const assetBase = fixture.mount + "/_hesperia";

      const document = await fetch(new URL(fixture.path, fixture.server.url), {
        headers: { accept: "text/html" },
      });

      expect(document.status).toBe(200);

      expect(await document.text()).toContain(
        `<script type="module" crossorigin="anonymous" src="${assetBase}/startup.js">`,
      );

      const wrapper = await fetch(new URL(assetBase + "/startup.js", fixture.server.url));

      expect(wrapper.status).toBe(200);

      expect(await wrapper.text()).toContain(`await start("${fixture.mount || "/"}",`);

      for (const asset of build.hosting.assets) {
        expect(build.files.get(asset.path)).toBeInstanceOf(Blob);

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

      const guard = await fetch(new URL(assetBase + guardPath, fixture.server.url));

      expect(guard.status).toBe(200);

      expect(await guard.text()).not.toContain("SERVER_ROUTE_MARKER");

      expect(
        (await fetch(new URL(assetBase + "/assets/missing.js", fixture.server.url))).status,
      ).toBe(404);

      for (const path of [
        "/hesperia-build.json",
        "/src/routes/+route.ts",
        "/package.json",
        "/.hesperia/build/hesperia-build.json",
      ]) {
        const response = await fetch(new URL(path, fixture.server.url));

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
  } finally {
    await closeServer("production-managed-dashboard", dashboardServer);

    await closeServer("production-managed-root", rootServer);
  }
}, 45_000);

test("native HTTP refuses a changed callable from the loaded SERVER namespace", async () => {
  const root = await createProjectRoot("hesperia-native-source-mismatch-", "json", "/", true);
  const marker = "__HESPERIA_SOURCE_MISMATCH_PAGE_MUTATED__";
  const mutationGate = marker + "_ARMED";
  const nativeFixture = join(
    import.meta.dir,
    "fixtures/applications/development-native-ssr/app.tsx",
  );
  const pageSource = [
    'import * as self from "./+page.tsx";',
    'import { state } from "hesperia/client";',
    'import type { Rendered } from "hesperia";',
    "function isRecord(value: unknown): value is Record<string, unknown> {",
    '  return typeof value === "object" && value !== null && !Array.isArray(value);',
    "}",
    "function isDescriptorRow(value: unknown): value is Record<string, unknown> {",
    '  return isRecord(value) && typeof value.componentId === "string" && typeof value.resume === "function";',
    "}",
    "function changeOneLoadedContinuation(): void {",
    "  const rows = Object.values(self).flatMap((value) => Array.isArray(value) ? value.filter(isDescriptorRow) : []);",
    "  const source = rows.find((row) => Array.isArray(row.sourceUses) && row.sourceUses.length > 0);",
    '  const replacement = rows.find((row) => row !== source && typeof row.resume === "function");',
    '  if (!source || !replacement || typeof source.resume !== "function" || typeof replacement.resume !== "function") throw new Error("SELF_DESCRIPTOR_CONTROL_NOT_EXECUTED");',
    "  const original = source.resume;",
    "  const changed = replacement.resume;",
    "  source.resume = changed;",
    '  if (source.resume !== changed || source.resume === original) throw new Error("SELF_DESCRIPTOR_CONTROL_NOT_EXECUTED");',
    "  Reflect.set(globalThis, " + JSON.stringify(marker) + ", true);",
    "}",
    'function SourceBearingChild() { const value = state(7); return <span id="source-bearing-child">{value()}</span>; }',
    'function ReplacementChild() { return <i id="replacement-child">REPLACEMENT_CHILD</i>; }',
    "export default function Page(): Rendered {",
    "  if (Reflect.get(globalThis, " + JSON.stringify(mutationGate) + ") === true) {",
    "    changeOneLoadedContinuation();",
    "  }",
    '  return <main id="source-mismatch-body">SOURCE_MISMATCH_PAGE_BODY<SourceBearingChild /><ReplacementChild /></main>;',
    "}",
    "",
  ].join("\n");

  let nativeServer: Awaited<ReturnType<typeof createBunHostServer>> | undefined;

  try {
    Reflect.deleteProperty(globalThis, marker);
    Reflect.deleteProperty(globalThis, mutationGate);
    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "bun", profile: "hono" } }),
    );
    await writeFile(join(root, "app.tsx"), await readFile(nativeFixture, "utf8"));
    await writeFile(
      join(root, "src/routes/+route.ts"),
      [
        'import { route } from "hesperia/routing";',
        "",
        "export default route({",
        "  render: {",
        '    clientRender: "required",',
        '    ssr: "required",',
        '    stream: "forbidden",',
        '    ssg: "forbidden",',
        '    hydration: "required",',
        "  },",
        "});",
        "",
      ].join("\n"),
    );
    await writeFile(join(root, "src/routes/+page.tsx"), pageSource);

    const buildDirectory = await writeBuild(root, await prepareBuild(root));
    const captured = await readTargetedBuild(buildDirectory);

    if (!isInProcessTargetedCapture(captured))
      throw new TypeError("The native HTTP fixture requires an in-process version 3 capture");

    const resource = await createTargetedHost(captured);

    if (resource.kind !== "server")
      throw new Error("The selected native target did not return its owned server resource");

    nativeServer = await createBunHostServer(resource, {
      hostname: "127.0.0.1",
      port: 0,
    });

    const url = new URL("/", nativeServer.server.url);
    const ordinaryResponse = await fetch(url, {
      headers: { accept: "text/html" },
    });
    const ordinaryBody = await ordinaryResponse.text();

    expect(ordinaryResponse.status).toBe(200);
    expect(ordinaryBody).toContain("SOURCE_MISMATCH_PAGE_BODY");
    expect(ordinaryBody).toContain("data-hesperia-resume");
    expect(Reflect.get(globalThis, marker)).toBeUndefined();

    Reflect.set(globalThis, mutationGate, true);

    const response = await fetch(url, {
      headers: { accept: "text/html" },
    });
    const body = await response.text();

    expect(Reflect.get(globalThis, marker)).toBe(true);
    expect(response.status).toBe(500);
    expect(body).not.toContain("SOURCE_MISMATCH_PAGE_BODY");
    expect(body).not.toContain("data-hesperia-resume");
  } finally {
    try {
      await nativeServer?.close();
    } finally {
      Reflect.deleteProperty(globalThis, marker);
      Reflect.deleteProperty(globalThis, mutationGate);
    }
  }
}, 120_000);

test("native HTTP keeps lazy descriptor aliases on the original fulfilled import namespace", async () => {
  const root = await createProjectRoot("hesperia-native-lazy-source-", "json", "/", true);
  const marker = "__HESPERIA_LAZY_SOURCE_" + randomUUID().replaceAll("-", "_");
  const mutationGate = marker + "_MUTATE";
  const importPromiseKey = marker + "_IMPORT_PROMISE";
  const importNamespaceKey = marker + "_IMPORT_NAMESPACE";
  const importStartedKey = marker + "_IMPORT_STARTED_SIGNAL";
  const tlaStartedKey = marker + "_TLA_STARTED";
  const tlaReadyKey = marker + "_TLA_READY_SIGNAL";
  const tlaGateKey = marker + "_TLA_GATE";
  const tlaCompleteKey = marker + "_TLA_COMPLETE";
  const childContinuationKey = marker + "_CHILD_CONTINUATION";
  const childContinuationStartedKey = marker + "_CHILD_CONTINUATION_STARTED";
  const privateSourceSignalKey = marker + "_PRIVATE_SOURCE_SIGNAL";
  const privateSourceObservedKey = marker + "_PRIVATE_SOURCE_OBSERVED";
  const importStarted = completion();
  const tlaReady = completion();
  const tlaGate = completion();
  const firstPrivateSource = completion();
  let deadline: ReturnType<typeof createDeadline> | undefined;
  const nativeFixture = join(
    import.meta.dir,
    "fixtures/applications/development-native-ssr/app.tsx",
  );
  const pageFilename = join(root, "src/routes/+page.tsx");
  const routeFilename = join(root, "src/routes/+route.ts");
  const lazyBarrelFilename = join(root, "src/routes/lazy-barrel.mjs");
  const lazyBarrelTypesFilename = join(root, "src/routes/lazy-barrel.d.mts");
  const lazyCycleFilename = join(root, "src/routes/lazy-cycle-peer.mjs");
  const lazyCycleTypesFilename = join(root, "src/routes/lazy-cycle-peer.d.mts");
  const lazyChildFilename = join(root, "src/routes/lazy-child.tsx");
  const pageSource = [
    'import * as self from "./+page.tsx";',
    'import { AsyncBoundary, type Rendered } from "hesperia";',
    'import * as client from "hesperia/client";',
    "function isRecord(value: unknown): value is Record<string, unknown> {",
    '  return typeof value === "object" && value !== null && !Array.isArray(value);',
    "}",
    "function isDescriptorRow(value: unknown): value is Record<string, unknown> {",
    '  return isRecord(value) && typeof value.componentId === "string" && typeof value.resume === "function";',
    "}",
    "function descriptorRows(value: unknown): Record<string, unknown>[] {",
    "  return isRecord(value) ? Object.values(value).flatMap((item) => Array.isArray(item) ? item.filter(isDescriptorRow) : []) : [];",
    "}",
    "function changeLazyContinuation(): void {",
    "  const namespace = Reflect.get(globalThis, " + JSON.stringify(importNamespaceKey) + ");",
    "  const sourceRows = descriptorRows(namespace);",
    "  const pageRows = descriptorRows(self);",
    "  const source = sourceRows.find((row) => Array.isArray(row.sourceUses) && row.sourceUses.length > 0);",
    '  const replacement = pageRows.find((row) => row !== source && typeof row.resume === "function");',
    '  if (!source || !replacement || typeof source.resume !== "function" || typeof replacement.resume !== "function") throw new Error("LAZY_DESCRIPTOR_CONTROL_NOT_EXECUTED");',
    "  const original = source.resume;",
    "  const changed = replacement.resume;",
    "  source.resume = changed;",
    '  if (source.resume !== changed || source.resume === original) throw new Error("LAZY_DESCRIPTOR_CONTROL_NOT_EXECUTED");',
    "  Reflect.set(globalThis, " + JSON.stringify(marker) + ", true);",
    "}",
    "async function LazyContent(props: { readonly promise: Promise<{ readonly LazyChild: () => Rendered }> }) {",
    "  const namespace = await props.promise;",
    "  Reflect.set(globalThis, " + JSON.stringify(importNamespaceKey) + ", namespace);",
    "  const continuation = Reflect.get(globalThis, " + JSON.stringify(childContinuationKey) + ");",
    "  if (continuation instanceof Promise) {",
    "    const started = Reflect.get(globalThis, " +
      JSON.stringify(childContinuationStartedKey) +
      ");",
    '    if (typeof started === "function") started();',
    "    await continuation;",
    "  }",
    "  if (Reflect.get(globalThis, " + JSON.stringify(mutationGate) + ") === true) {",
    "    changeLazyContinuation();",
    "  }",
    "  return <namespace.LazyChild />;",
    "}",
    "function SourceBearingChild() {",
    "  const value = client.state(7);",
    "  client.effect(() => { void value(); });",
    '  return <span id="source-bearing-child">{value()}</span>;',
    "}",
    "function ReplacementChild() {",
    "  const value = client.state(1);",
    '  return <i id="replacement-child">{value()}</i>;',
    "}",
    "export default async function Page(): Promise<Rendered> {",
    '  const promise = import("./lazy-barrel.mjs");',
    "  Reflect.set(globalThis, " + JSON.stringify(importPromiseKey) + ", promise);",
    "  const announce = Reflect.get(globalThis, " + JSON.stringify(importStartedKey) + ");",
    '  if (typeof announce === "function") announce();',
    "  if (Reflect.get(globalThis, " + JSON.stringify(mutationGate) + ") === true) {",
    "    await promise;",
    "  }",
    '  return <main id="lazy-source-page">LAZY_SOURCE_PAGE_BODY<AsyncBoundary fallback={<span id="lazy-source-pending">LAZY_SOURCE_PENDING</span>}><LazyContent promise={promise} /></AsyncBoundary><SourceBearingChild /><ReplacementChild /></main>;',
    "}",
    "",
  ].join("\n");
  const lazyBarrelSource = [
    'import { readLazyCycle } from "./lazy-cycle-peer.mjs";',
    'export const lazyCycleSeed = "lazy-cycle";',
    "const gate = Reflect.get(globalThis, " + JSON.stringify(tlaGateKey) + ");",
    'if (!(gate instanceof Promise)) throw new Error("The fixture did not install its actual TLA gate");',
    "Reflect.set(globalThis, " + JSON.stringify(tlaStartedKey) + ", true);",
    "const ready = Reflect.get(globalThis, " + JSON.stringify(tlaReadyKey) + ");",
    'if (typeof ready === "function") ready();',
    "await gate;",
    "Reflect.set(globalThis, " + JSON.stringify(tlaCompleteKey) + ", true);",
    "export const cycleValue = readLazyCycle();",
    'export { LazyChild } from "./lazy-child.tsx";',
    "",
  ].join("\n");
  const lazyBarrelTypesSource = [
    'import type { Rendered } from "hesperia";',
    "export declare const lazyCycleSeed: string;",
    "export declare const cycleValue: string;",
    "export declare function LazyChild(): Rendered;",
    "",
  ].join("\n");
  const lazyCycleSource = [
    'import { lazyCycleSeed } from "./lazy-barrel.mjs";',
    'export function readLazyCycle() { return lazyCycleSeed + ":peer"; }',
    "",
  ].join("\n");
  const lazyCycleTypesSource = "export declare function readLazyCycle(): string;\n";
  const lazyChildSource = [
    'import * as client from "hesperia/client";',
    "function PrivateLazySource() {",
    "  const value = client.state(9);",
    "  client.effect(() => { void value(); });",
    "  Reflect.set(globalThis, " + JSON.stringify(privateSourceObservedKey) + ", true);",
    "  const started = Reflect.get(globalThis, " + JSON.stringify(privateSourceSignalKey) + ");",
    '  if (typeof started === "function") started();',
    '  return <strong id="lazy-tla-child">LAZY_TLA_CHILD_{value()}</strong>;',
    "}",
    "export function LazyChild() {",
    '  return <div id="lazy-child-wrapper"><PrivateLazySource /></div>;',
    "}",
    "",
  ].join("\n");

  let nativeServer: Awaited<ReturnType<typeof createBunHostServer>> | undefined;
  let responseReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let childContinuationRelease: (() => void) | undefined;
  let nativeCloseObserved = false;

  try {
    Reflect.set(globalThis, importStartedKey, importStarted.resolve);
    Reflect.set(globalThis, tlaReadyKey, tlaReady.resolve);
    Reflect.set(globalThis, tlaGateKey, tlaGate.promise);
    Reflect.set(globalThis, privateSourceSignalKey, firstPrivateSource.resolve);

    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "bun", profile: "hono" } }),
    );
    await writeFile(join(root, "app.tsx"), await readFile(nativeFixture, "utf8"));
    await writeFile(
      routeFilename,
      [
        'import { route } from "hesperia/routing";',
        "",
        "export default route({",
        "  render: {",
        '    clientRender: "required",',
        '    ssr: "required",',
        '    stream: "required",',
        '    ssg: "forbidden",',
        '    hydration: "required",',
        "  },",
        "});",
        "",
      ].join("\n"),
    );
    await writeFile(pageFilename, pageSource);
    await writeFile(lazyBarrelFilename, lazyBarrelSource);
    await writeFile(lazyBarrelTypesFilename, lazyBarrelTypesSource);
    await writeFile(lazyCycleFilename, lazyCycleSource);
    await writeFile(lazyCycleTypesFilename, lazyCycleTypesSource);
    await writeFile(lazyChildFilename, lazyChildSource);

    const buildDirectory = await writeBuild(root, await prepareBuild(root));
    const captured = await readTargetedBuild(buildDirectory);

    if (!isInProcessTargetedCapture(captured))
      throw new TypeError("The native HTTP fixture requires an in-process version 3 capture");

    const resource = await createTargetedHost(captured);

    if (resource.kind !== "server")
      throw new Error("The selected native target did not return its owned server resource");

    expect(Reflect.get(globalThis, tlaStartedKey)).toBeUndefined();

    nativeServer = await createBunHostServer(resource, {
      hostname: "127.0.0.1",
      port: 0,
    });

    deadline = createDeadline(20_000, "Lazy native HTTP request did not reach its TLA gate");
    const signal = deadline.signal;
    const response = await withAbort(
      fetch(new URL("/", nativeServer.server.url), {
        headers: { accept: "text/html" },
      }),
      signal,
    );

    expect(response.status).toBe(200);

    if (!response.body)
      throw new Error("The progressive native response must retain its original body stream");

    responseReader = response.body.getReader();
    const decoder = new TextDecoder();
    let body = "";

    while (!body.includes("LAZY_SOURCE_PAGE_BODY") || !body.includes("LAZY_SOURCE_PENDING")) {
      const shellChunk = await withAbort(responseReader.read(), signal);

      if (shellChunk.done)
        throw new Error("The native response closed before its progressive shell markers");

      body += decoder.decode(shellChunk.value, { stream: true });
    }

    expect(body).not.toContain("LAZY_TLA_CHILD");

    await withAbort(importStarted.promise, signal);
    await withAbort(tlaReady.promise, signal);

    const originalImport = Reflect.get(globalThis, importPromiseKey);

    if (!(originalImport instanceof Promise))
      throw new Error("The application must retain the original dynamic-import Promise");

    expect(Reflect.get(globalThis, tlaStartedKey)).toBe(true);
    expect(Reflect.get(globalThis, tlaCompleteKey)).toBeUndefined();

    tlaGate.resolve();

    const originalNamespace = await withAbort(originalImport, signal);

    if (typeof originalNamespace !== "object" || originalNamespace === null)
      throw new Error("The original dynamic import must fulfill with its actual module namespace");

    expect(Reflect.get(globalThis, importNamespaceKey)).toBe(originalNamespace);
    expect(Reflect.get(originalNamespace, "cycleValue")).toBe("lazy-cycle:peer");
    expect(Reflect.get(globalThis, tlaCompleteKey)).toBe(true);
    await withAbort(firstPrivateSource.promise, signal);
    expect(Reflect.get(globalThis, privateSourceObservedKey)).toBe(true);

    for (;;) {
      const next = await withAbort(responseReader.read(), signal);

      if (next.done) {
        body += decoder.decode();
        break;
      }

      body += decoder.decode(next.value, { stream: true });
    }

    responseReader.releaseLock();
    responseReader = undefined;

    expect(body).toContain("LAZY_TLA_CHILD");
    expect(body).toContain("data-hesperia-resume");
    expect(body).toContain("LAZY_SOURCE_PAGE_BODY");

    const secondContinuation = completion();
    const secondContinuationStarted = completion();
    const secondPrivateSource = completion();

    childContinuationRelease = secondContinuation.resolve;
    Reflect.set(globalThis, childContinuationKey, secondContinuation.promise);
    Reflect.set(globalThis, childContinuationStartedKey, secondContinuationStarted.resolve);
    Reflect.set(globalThis, privateSourceSignalKey, secondPrivateSource.resolve);
    Reflect.set(globalThis, privateSourceObservedKey, false);
    Reflect.set(globalThis, mutationGate, true);

    const changedResponse = await withAbort(
      fetch(new URL("/", nativeServer.server.url), {
        headers: { accept: "text/html" },
      }),
      signal,
    );

    expect(changedResponse.status).toBe(200);

    if (!changedResponse.body)
      throw new Error("The second progressive response must retain its actual body");

    responseReader = changedResponse.body.getReader();
    const changedDecoder = new TextDecoder();
    let changedShell = "";

    while (
      !changedShell.includes("LAZY_SOURCE_PAGE_BODY") ||
      !changedShell.includes("LAZY_SOURCE_PENDING")
    ) {
      const shellChunk = await withAbort(responseReader.read(), signal);

      if (shellChunk.done)
        throw new Error("The second response closed before its progressive shell markers");

      changedShell += changedDecoder.decode(shellChunk.value, { stream: true });
    }

    expect(changedShell).not.toContain("LAZY_TLA_CHILD");
    expect(Reflect.get(globalThis, marker)).toBeUndefined();
    expect(Reflect.get(globalThis, privateSourceObservedKey)).toBe(false);

    await withAbort(secondContinuationStarted.promise, signal);
    expect(Reflect.get(globalThis, marker)).toBeUndefined();
    expect(Reflect.get(globalThis, privateSourceObservedKey)).toBe(false);
    expect(Reflect.get(globalThis, importNamespaceKey)).toBe(originalNamespace);
    secondContinuation.resolve();
    await withAbort(secondPrivateSource.promise, signal);
    expect(Reflect.get(globalThis, marker)).toBe(true);
    expect(Reflect.get(globalThis, privateSourceObservedKey)).toBe(true);

    let bodyReadFailure: unknown;
    let timeoutFailure: unknown;

    try {
      for (;;) {
        const next = await withAbort(responseReader.read(), signal);

        if (next.done) {
          changedShell += changedDecoder.decode();
          break;
        }

        changedShell += changedDecoder.decode(next.value, { stream: true });
      }
    } catch (reason) {
      if (signal.aborted) {
        timeoutFailure = reason;

        try {
          await responseReader.cancel(signal.reason);
        } catch (cleanupFailure) {
          timeoutFailure = new AggregateError(
            [reason, cleanupFailure],
            "Progressive body timeout and cancellation both failed",
          );
        }
      } else bodyReadFailure = reason;
    }

    try {
      responseReader.releaseLock();
    } catch (cleanupFailure) {
      if (timeoutFailure !== undefined)
        timeoutFailure = new AggregateError(
          [timeoutFailure, cleanupFailure],
          "Progressive body timeout and reader release both failed",
        );
      else
        bodyReadFailure =
          bodyReadFailure === undefined
            ? cleanupFailure
            : new AggregateError(
                [bodyReadFailure, cleanupFailure],
                "Progressive body read and reader release both failed",
              );
    }

    responseReader = undefined;

    if (timeoutFailure !== undefined) throw timeoutFailure;

    expect(changedShell).not.toContain("LAZY_TLA_CHILD");

    const closePromise = nativeServer.close();

    nativeCloseObserved = true;
    let closeFailure: unknown;

    try {
      await closePromise;
    } catch (reason) {
      closeFailure = reason;
    }

    if (closeFailure === undefined)
      throw new Error(
        "The actual progressive source-population refusal must reach native close: " +
          (bodyReadFailure === undefined ? "body ended cleanly" : String(bodyReadFailure)),
      );

    const includesRuntimeFault = (
      value: unknown,
      kind: string,
      seen = new Set<object>(),
    ): boolean => {
      if ((typeof value !== "object" || value === null) && typeof value !== "function")
        return false;

      const object = value as object;

      if (seen.has(object)) return false;
      seen.add(object);

      if (Reflect.get(object, "kind") === kind) return true;

      const errors = Reflect.get(object, "errors");

      if (Array.isArray(errors) && errors.some((error) => includesRuntimeFault(error, kind, seen)))
        return true;

      return includesRuntimeFault(Reflect.get(object, "cause"), kind, seen);
    };

    expect(includesRuntimeFault(closeFailure, "resume-route")).toBe(true);
  } finally {
    tlaGate.resolve();
    childContinuationRelease?.();

    try {
      try {
        await responseReader?.cancel();
      } catch (cleanupFailure) {
        if (deadline?.signal.aborted)
          // oxlint-disable-next-line no-unsafe-finally -- Preserve timeout and cancellation failure precedence.
          throw new AggregateError(
            [deadline.signal.reason, cleanupFailure],
            "Progressive request timeout and body cancellation both failed",
          );

        // oxlint-disable-next-line no-unsafe-finally -- Preserve cancellation failure precedence.
        throw cleanupFailure;
      }
    } finally {
      try {
        if (!nativeCloseObserved) await nativeServer?.close();
      } finally {
        deadline?.close();

        for (const key of [
          marker,
          mutationGate,
          importPromiseKey,
          importNamespaceKey,
          importStartedKey,
          tlaStartedKey,
          tlaReadyKey,
          tlaGateKey,
          tlaCompleteKey,
          childContinuationKey,
          childContinuationStartedKey,
          privateSourceSignalKey,
          privateSourceObservedKey,
        ])
          Reflect.deleteProperty(globalThis, key);
      }
    }
  }
}, 120_000);

test("published graphs survive development replacement and concurrent publication in preview and static output", async () => {
  const root = await createProjectRoot("hesperia-published-deferred-", "json", "/shop");
  const later = join(root, "src", "routes", "later", "+page.tsx");

  await mkdir(dirname(later), { recursive: true });

  const page = (revision: string) =>
    `export default function Later() { return <main>retained-later-${revision}</main>; }\n`;

  await writeFile(later, page("A"));

  const first = await prepareBuild(root);
  const old = await referencedDeferredAsset(first, "retained-later-A");

  const buildDirectory = await writeBuild(root, first);
  const recordPath = join(buildDirectory, "hesperia-build.json");
  const firstSource = await readFile(recordPath);
  const firstRecord = JSON.parse(firstSource.toString("utf8"));

  const development = await prepareBuild(root, true);

  await writeBuild(root, development);

  const developmentSource = await readFile(recordPath);

  expect(JSON.parse(await readFile(recordPath, "utf8")).hosting.mode).toBe("development");

  expect(
    await readFile(join(buildDirectory, firstRecord.assetDirectory, "..", "hesperia-build.json")),
  ).toEqual(firstSource);

  await writeFile(later, page("B"));

  const second = await prepareBuild(root);

  if (second.buildKind !== "production-browser-v1" && second.buildKind !== "production-browser-v2")
    throw new Error("The retained graph fixture requires a normal browser build");

  const current = await referencedDeferredAsset(second, "retained-later-B");

  expect(current.path).not.toBe(old.path);

  expect(current.asset.sha256).not.toBe(old.asset.sha256);

  expect(second.files.has(old.path)).toBe(false);

  await writeFile(later, page("C"));

  const pending = await prepareBuild(root);

  if (
    pending.buildKind !== "production-browser-v1" &&
    pending.buildKind !== "production-browser-v2"
  )
    throw new Error("The retained graph fixture requires a normal browser build");

  const unpublished = await referencedDeferredAsset(pending, "retained-later-C");

  expect(first.files.has(unpublished.path)).toBe(false);

  expect(second.files.has(unpublished.path)).toBe(false);

  const native = { ...filesystemPromises };
  const entered = completion();
  const release = completion();
  const deadline = createDeadline(10_000);
  let held = false;

  mock.module("node:fs/promises", () => ({
    ...native,
    async rename(from: string, to: string) {
      if (!held && to === recordPath) {
        held = true;

        entered.resolve();

        await release.promise;
      }

      return native.rename(from, to);
    },
  }));

  const publication = writeBuild(root, second);

  try {
    await withAbort(
      Promise.race([
        entered.promise,
        publication.then(() => {
          throw new Error("The writer completed without reaching the held record replacement");
        }),
      ]),
      deadline.signal,
    );

    await expect(writeBuild(root, pending)).rejects.toThrow("publication is already admitted");

    await expect(writeBuild(root, development)).rejects.toThrow("publication is already admitted");

    expect(await readFile(recordPath)).toEqual(developmentSource);
  } finally {
    release.resolve();

    try {
      await publication;
    } finally {
      mock.module("node:fs/promises", () => native);

      deadline.close();
    }
  }

  expect(held).toBe(true);

  const publishedRecord = await readFile(recordPath);
  const record = JSON.parse(publishedRecord.toString("utf8"));

  expect(record.hosting.mode).toBe("production");

  expect(record.hosting.startupAsset).toBe(second.hosting.startupAsset);

  const orphanAssets = join(buildDirectory, ".captures", randomUUID(), "assets");

  for (const asset of pending.hosting.assets) {
    const destination = join(orphanAssets, ...asset.path.slice("/assets/".length).split("/"));

    await mkdir(dirname(destination), { recursive: true });

    await writeFile(
      destination,
      new Uint8Array(await pending.files.get(asset.path)!.arrayBuffer()),
    );
  }

  expect(await readFile(recordPath)).toEqual(publishedRecord);

  await rm(join(root, "src"), { recursive: true });

  await rm(join(root, "app.tsx"));

  await rm(join(root, "hesperia.config.json"));

  let server: ProjectServer | undefined;

  try {
    server = await previewProject(root, 0);

    logServerLifecycle("production-retained-deferred", server, "open");

    for (const resource of [old, current]) {
      const response = await fetch(new URL(resource.requestPath, server.url), {
        headers: { accept: "text/html" },
      });

      expect(response.status).toBe(200);

      expect(response.headers.get("content-type")).toBe(resource.asset.contentType);

      const bytes = new Uint8Array(await response.arrayBuffer());

      expect(bytes).toEqual(resource.bytes);

      expect(sha256(bytes)).toBe(resource.asset.sha256);

      const head = await fetch(new URL(resource.requestPath, server.url), { method: "HEAD" });

      expect(head.status).toBe(200);

      expect((await head.arrayBuffer()).byteLength).toBe(0);
    }

    const missing = await fetch(new URL(unpublished.requestPath, server.url));

    expect(missing.status).toBe(404);

    await missing.arrayBuffer();

    const wrapper = await fetch(new URL("/shop/_hesperia/startup.js", server.url));
    const wrapperSource = await wrapper.text();

    expect(wrapperSource).toContain('await start("/shop")');

    expect(wrapperSource).toContain(
      JSON.stringify(`./assets/${second.hosting.startupAsset.slice("/assets/".length)}`),
    );

    const staticRoot = join(
      buildDirectory,
      record.assetDirectory,
      "..",
      "static",
      "_hesperia",
      "assets",
    );

    for (const resource of [old, current]) {
      const storage = resource.path.slice("/assets/".length).split("/").map(decodeURIComponent);

      expect(new Uint8Array(await readFile(join(staticRoot, ...storage)))).toEqual(resource.bytes);
    }
  } finally {
    await closeServer("production-retained-deferred", server);
  }
}, 45_000);

test("production captures public bytes through worker and in-process builds", async () => {
  const projects = [
    { format: "typescript" as const, mountURL: "/shop", linked: false },
    { format: "json" as const, mountURL: "/shop", linked: false },
    { format: "typescript" as const, mountURL: "/shop", linked: true },
    { format: "json" as const, mountURL: "/shop", linked: true },
  ];

  for (const project of projects) {
    const label = `${project.format}${project.linked ? "-linked" : ""}`;
    const root = await createProjectRoot(
      `hesperia-public-${label}-`,
      project.format,
      project.mountURL,
    );
    const publicRoot = join(root, "public");

    const files = project.linked ? await writeLinkedPublicFiles(root) : publicFiles;

    if (!project.linked) await writePublicFiles(root);

    await mkdir(join(root, "src", "routes", "objects", "[name]"), { recursive: true });

    await writeFile(
      join(root, "src", "routes", "objects", "[name]", "+page.tsx"),
      "export default function ObjectPage() { return <main>Dynamic route</main>; }\n",
    );

    const projectApi =
      project.format === "typescript"
        ? await import("@hesperia/tooling")
        : { prepareBuild, writeBuild };
    const build = await projectApi.prepareBuild(root);

    expect(build.hosting.version).toBe(2);

    if (build.hosting.version !== 2 || !("publicFiles" in build))
      throw new Error("A nonempty public directory must produce a version 2 build");

    expect(build.hosting.publicFiles).toStrictEqual(expectedPublicRecords(files));

    expect([...build.publicFiles.keys()].sort()).toStrictEqual(
      files.map((file) => file.urlPath).sort(),
    );

    expect(build.files.has("/hesperia-build.json")).toBe(true);

    await writeFile(
      join(publicRoot, "assets", "data.bin"),
      new Uint8Array([0xde, 0xad, 0xbe, 0xef]),
    );

    await rm(publicRoot, { recursive: true, force: true });

    if (project.linked) {
      await rm(join(root, "source-public"), { recursive: true, force: true });

      await rm(join(root, "source-files"), { recursive: true, force: true });
    }

    const output = await projectApi.writeBuild(root, build);

    await rm(join(root, "src"), { recursive: true, force: true });

    await rm(join(root, "app.tsx"), { force: true });

    await rm(join(root, "hesperia.config.ts"), { force: true });

    await rm(join(root, "hesperia.config.json"), { force: true });

    await rm(join(root, "hesperia.d.ts"), { force: true });

    await readBrowserStaticV4Capture(output, 2);

    let rootServer: ProjectServer | undefined;

    let dashboardServer: ProjectServer | undefined;

    try {
      rootServer = await previewProject(root, 0, { mountURL: "/" });
      logServerLifecycle(`production-public-${label}-root`, rootServer, "open");

      dashboardServer = await previewProject(root, 0, { mountURL: "/shop" });
      logServerLifecycle(`production-public-${label}-shop`, dashboardServer, "open");

      for (const mount of [
        { server: rootServer, prefix: "" },
        { server: dashboardServer, prefix: "/shop" },
      ]) {
        for (const file of files) {
          const url = new URL(mount.prefix + file.urlPath, mount.server.url);
          const response = await fetch(url, {
            headers: {
              accept: file.urlPath === "/objects/data.bin" ? "text/html" : "application/json",
            },
          });

          expect(response.status).toBe(200);

          expect(response.headers.get("content-type")).toBe(file.contentType);

          expect([...new Uint8Array(await response.arrayBuffer())]).toStrictEqual([...file.bytes]);

          const head = await fetch(url, {
            method: "HEAD",
            headers: { accept: "text/html" },
          });

          expect(head.status).toBe(200);

          expect(head.headers.get("content-type")).toBe(file.contentType);

          expect(new Uint8Array(await head.arrayBuffer())).toHaveLength(0);
        }

        expect(
          (await fetch(new URL(mount.prefix + "/_hesperia/assets/data.bin", mount.server.url)))
            .status,
        ).toBe(404);
      }
    } finally {
      await closeServer(`production-public-${label}-shop`, dashboardServer);

      await closeServer(`production-public-${label}-root`, rootServer);
    }
  }
}, 150_000);

test("native HTTP preserves selected route error and default root outcomes across delivery modes", async () => {
  const gates = createRouteOutcomeGateServer();
  const nativeServers: Awaited<ReturnType<typeof createBunHostServer>>[] = [];
  const developmentServers: { readonly label: string; readonly server: ProjectServer }[] = [];
  let failure: { readonly value: unknown } | undefined;

  const startTargetedServer = async (root: string) => {
    const prepared = await prepareBuild(root).catch((cause: unknown) => {
      if (cause instanceof ProjectError)
        throw new Error(JSON.stringify(cause.diagnostics, null, 2), { cause });

      throw cause;
    });
    const buildDirectory = await writeBuild(root, prepared);
    const capture = await readTargetedBuild(buildDirectory);

    if (!isInProcessTargetedCapture(capture))
      throw new TypeError("The route outcome fixture requires an in-process version 3 capture");

    const resource = await createTargetedHost(capture);

    if (resource.kind !== "server")
      throw new TypeError("The route outcome fixture requires its selected server resource");

    const server = await createBunHostServer(resource, {
      hostname: "127.0.0.1",
      port: 0,
    });

    nativeServers.push(server);

    return { prepared, capture, server };
  };

  const requestDocument = async (
    server: Awaited<ReturnType<typeof createBunHostServer>>,
    pathname: string,
    method: "GET" | "HEAD" = "GET",
    signal?: AbortSignal,
  ) =>
    withRouteOutcomeDeadline(
      fetch(new URL(pathname, server.server.url), {
        method,
        headers: { accept: "text/html" },
        ...(signal ? { signal } : {}),
      }),
      "The route outcome HTTP request did not receive its response headers",
    );

  const assertRootResponseHeaders = (response: Response) => {
    expect(response.headers.get("x-route-outcome")).toBe("root");
    expect(response.headers.get("set-cookie")).toContain("route-outcome=selected");
  };

  const cleanupFailures: unknown[] = [];

  try {
    const authoredRoot = await createProjectRoot(
      "hesperia-route-outcome-authored-",
      "json",
      "/",
      true,
    );

    await writeRouteOutcomeFixture(authoredRoot, {
      errors: true,
      stream: "forbidden",
      apiOrigin: gates.origin,
    });
    const authored = await startTargetedServer(authoredRoot);

    expect(authored.capture.control.kind).toBe("server");

    gates.holdNext("child-nearest");
    const nearestRequest = requestDocument(
      authored.server,
      "/pending/route-outcome?mode=nearest&root=undefined&term=retained",
    );
    const nearestGate = await withRouteOutcomeDeadline(
      gates.waitForRequest("child-nearest"),
      "The nearest authored failure did not retain its original child loader request",
    );

    expect(new URL(nearestGate.request.url).searchParams.get("key")).toBe("child-nearest");
    expect(nearestGate.request.signal.aborted).toBe(false);
    nearestGate.release();

    const nearestResponse = await nearestRequest;
    const nearestBody = await withRouteOutcomeDeadline(
      nearestResponse.text(),
      "The nearest authored error response body did not finish",
    );

    expect(nearestResponse.status).toBe(500);
    assertRootResponseHeaders(nearestResponse);
    expect(nearestBody).toContain('id="outcome-child-error"');
    expect(nearestBody).toContain("function|undefined|undefined|missing");
    expect(nearestBody).toContain('id="outcome-root-layout"');
    expect(nearestBody).not.toContain('id="outcome-child-layout"');
    expect(nearestBody).not.toContain("OUTCOME_PENDING_ERROR");
    expect(nearestBody).not.toContain("ROUTE_OUTCOME_PRIVATE_CAUSE_CHILD:nearest");
    expect(nearestBody).toContain("STACK_OMITTED");
    expect(nearestBody).toContain("data-hesperia-resume");
    expect(gates.countRequests("child-nearest")).toBe(1);

    const emptyResponse = await requestDocument(
      authored.server,
      "/pending/route-outcome?mode=empty&term=retained",
    );
    const emptyBody = await withRouteOutcomeDeadline(
      emptyResponse.text(),
      "The empty authored error response body did not finish",
    );

    expect(emptyResponse.status).toBe(500);
    assertRootResponseHeaders(emptyResponse);
    expect(emptyBody).toContain('id="outcome-root-layout"');
    expect(emptyBody).not.toContain('id="outcome-child-layout"');
    expect(emptyBody).not.toContain('id="outcome-child-error"');
    expect(emptyBody).not.toContain("OUTCOME_PENDING_ERROR");
    expect(emptyBody).not.toContain("OUTCOME_ROOT_ERROR");

    const outerResponse = await requestDocument(
      authored.server,
      "/pending/route-outcome?mode=outer&term=retained",
    );
    const outerBody = await withRouteOutcomeDeadline(
      outerResponse.text(),
      "The outer authored error response body did not finish",
    );

    expect(outerResponse.status).toBe(500);
    assertRootResponseHeaders(outerResponse);
    expect(outerBody).toContain("OUTCOME_PENDING_ERROR");
    expect(outerBody).toContain('id="outcome-root-layout"');
    expect(outerBody).not.toContain('id="outcome-child-layout"');
    expect(outerBody).not.toContain("OUTCOME_ROOT_ERROR");

    const defaultResponse = await requestDocument(
      authored.server,
      "/pending/route-outcome?mode=default&term=retained",
    );
    const defaultBody = await withRouteOutcomeDeadline(
      defaultResponse.text(),
      "The root authored error response body did not finish",
    );

    expect(defaultResponse.status).toBe(500);
    assertRootResponseHeaders(defaultResponse);
    expect(defaultBody).toContain("OUTCOME_ROOT_ERROR");
    expect(defaultBody).not.toContain('id="outcome-root-layout"');
    expect(defaultBody).not.toContain('id="outcome-child-layout"');
    expect(defaultBody).not.toContain("ROUTE_OUTCOME_PRIVATE_CAUSE");
    expect(defaultBody).toContain("STACK_OMITTED");

    gates.holdNext("child-exhausted");
    const productionExhaustedRequest = requestDocument(
      authored.server,
      "/pending/route-outcome?mode=exhausted&term=original",
    );
    const productionExhaustedGate = await withRouteOutcomeDeadline(
      gates.waitForRequest("child-exhausted"),
      "The production exhausted-error path did not hold its original loader work",
    );

    expect(productionExhaustedGate.request.signal.aborted).toBe(false);
    productionExhaustedGate.release();
    const productionExhaustedResponse = await productionExhaustedRequest;
    const productionExhaustedBody = await withRouteOutcomeDeadline(
      productionExhaustedResponse.text(),
      "The production exhausted-error body did not finish",
    );

    expect(productionExhaustedResponse.status).toBe(500);
    assertRootResponseHeaders(productionExhaustedResponse);
    expect(productionExhaustedBody).toContain("Internal Server Error");
    expect(productionExhaustedBody).not.toContain("ROUTE_OUTCOME_PRIVATE_CAUSE_CHILD:exhausted");
    expect(productionExhaustedBody).not.toContain("ROUTE_OUTCOME_PRIVATE_CAUSE_ROOT_VIEW");
    expect(productionExhaustedBody).not.toContain("data-hesperia-resume");

    const notFoundResponse = await requestDocument(
      authored.server,
      "/pending/route-outcome/extra?mode=not-found&term=retained",
    );
    const notFoundBody = await withRouteOutcomeDeadline(
      notFoundResponse.text(),
      "The dynamic not-found response body did not finish",
    );

    expect(notFoundResponse.status).toBe(404);
    assertRootResponseHeaders(notFoundResponse);
    expect(notFoundBody).toContain("OUTCOME_NOT_FOUND");
    expect(notFoundBody).toContain(
      "OUTCOME_NOT_FOUND|route-outcome|retained|root-value|child-value|true",
    );

    const rawResponse = await requestDocument(
      authored.server,
      "/pending/route-outcome?mode=raw-response&term=retained",
    );

    expect(rawResponse.status).toBe(418);
    expect(rawResponse.headers.get("x-route-outcome")).toBe("raw");
    expect(await rawResponse.text()).toBe("RAW_ROUTE_RESPONSE");

    const rawHead = await requestDocument(
      authored.server,
      "/pending/route-outcome?mode=raw-response&term=retained",
      "HEAD",
    );

    expect(rawHead.status).toBe(418);
    expect(rawHead.headers.get("x-route-outcome")).toBe("raw");
    expect(new Uint8Array(await rawHead.arrayBuffer())).toHaveLength(0);

    const noErrorRoot = await createProjectRoot(
      "hesperia-route-outcome-default-",
      "json",
      "/",
      true,
    );

    await writeRouteOutcomeFixture(noErrorRoot, {
      errors: false,
      stream: "forbidden",
      apiOrigin: gates.origin,
    });
    const productionDefault = await startTargetedServer(noErrorRoot);

    if (!("serverFiles" in productionDefault.prepared))
      throw new TypeError("The no-error production fixture has no retained server closure");

    const productionSources = await Promise.all(
      [...productionDefault.prepared.serverFiles.entries()]
        .filter(([path]) => !path.endsWith(".map"))
        .map(([, blob]) => blob.text()),
    );
    const productionClosure = productionSources.join("\n");

    expect(productionClosure).not.toContain("server-error.development");
    expect(productionClosure).not.toContain("cause.stack");

    const standaloneResponse = await requestDocument(
      productionDefault.server,
      "/?mode=root-error&term=private",
    );
    const standaloneBody = await withRouteOutcomeDeadline(
      standaloneResponse.text(),
      "The standalone built-in error response body did not finish",
    );

    expect(standaloneResponse.status).toBe(500);
    assertRootResponseHeaders(standaloneResponse);
    expect(standaloneBody).toContain("Internal Server Error");
    expect(standaloneBody).not.toContain("ROUTE_OUTCOME_PRIVATE_CAUSE_ROOT");
    expect(standaloneBody).not.toContain("data-hesperia-resume");
    expect(standaloneBody).not.toContain('id="outcome-root-layout"');

    const containedResponse = await requestDocument(
      productionDefault.server,
      "/pending/route-outcome?mode=loader-error&term=private",
    );
    const containedBody = await withRouteOutcomeDeadline(
      containedResponse.text(),
      "The contained built-in error response body did not finish",
    );

    expect(containedResponse.status).toBe(500);
    assertRootResponseHeaders(containedResponse);
    expect(containedBody).toContain("Internal Server Error");
    expect(containedBody).not.toContain("ROUTE_OUTCOME_PRIVATE_CAUSE_CHILD:loader-error");
    expect(containedBody).not.toContain("data-hesperia-resume");
    expect(containedBody).not.toContain('id="outcome-root-layout"');

    gates.holdNext("child-loader-error");
    const cancelledController = new AbortController();
    const cancelledRequest = requestDocument(
      productionDefault.server,
      "/pending/route-outcome?mode=loader-error&term=cancel",
      "GET",
      cancelledController.signal,
    );
    const cancelledRequestOutcome = cancelledRequest.then(
      (response) => ({ kind: "response" as const, response }),
      (cause: unknown) => ({ kind: "rejection" as const, cause }),
    );
    const heldOriginalWork = await withRouteOutcomeDeadline(
      gates.waitForRequest("child-loader-error"),
      "The held loader work did not reach its original native request gate",
    );

    cancelledController.abort(new Error("cancel route outcome request"));
    const apiSignalAborted = heldOriginalWork.request.signal.aborted
      ? Promise.resolve()
      : new Promise<void>((resolveAbort) => {
          heldOriginalWork.request.signal.addEventListener("abort", () => resolveAbort(), {
            once: true,
          });
        });

    await withRouteOutcomeDeadline(
      apiSignalAborted,
      "The held original loader API request did not receive cancellation",
    );
    expect(heldOriginalWork.request.signal.aborted).toBe(true);
    heldOriginalWork.release();
    const cancelledOutcome = await withRouteOutcomeDeadline(
      cancelledRequestOutcome,
      "The cancelled native request did not settle",
    );

    expect(cancelledOutcome.kind).toBe("rejection");

    const developmentDefaultServer = await devProject(noErrorRoot, {
      port: 0,
    });

    developmentServers.push({
      label: "route-outcome-development-default",
      server: developmentDefaultServer,
    });
    logServerLifecycle("route-outcome-development-default", developmentDefaultServer, "open");
    const developmentResponse = await withRouteOutcomeDeadline(
      fetch(new URL("/?mode=root-error&term=private", developmentDefaultServer.url), {
        headers: { accept: "text/html" },
      }),
      "The development default error response did not arrive",
    );
    const developmentBody = await withRouteOutcomeDeadline(
      developmentResponse.text(),
      "The development default error body did not finish",
    );

    expect(developmentResponse.status).toBe(500);
    assertRootResponseHeaders(developmentResponse);
    expect(developmentBody).toContain("ROUTE_OUTCOME_PRIVATE_CAUSE_ROOT");
    expect(developmentBody).toContain("at loadRoot");
    expect(developmentBody).not.toContain("data-hesperia-resume");

    const developmentAuthoredServer = await devProject(authoredRoot, {
      port: 0,
    });

    developmentServers.push({
      label: "route-outcome-development-authored",
      server: developmentAuthoredServer,
    });
    logServerLifecycle("route-outcome-development-authored", developmentAuthoredServer, "open");
    gates.holdNext("child-nearest");
    const developmentNearestRequest = withRouteOutcomeDeadline(
      fetch(
        new URL(
          "/pending/route-outcome?mode=nearest&term=development",
          developmentAuthoredServer.url,
        ),
        {
          headers: { accept: "text/html" },
        },
      ),
      "The development authored error response did not arrive",
    );
    const developmentNearestGate = await withRouteOutcomeDeadline(
      gates.waitForRequest("child-nearest"),
      "The development authored error did not retain its original loader work",
    );

    developmentNearestGate.release();
    const developmentNearestResponse = await developmentNearestRequest;
    const developmentNearestBody = await withRouteOutcomeDeadline(
      developmentNearestResponse.text(),
      "The development authored error body did not finish",
    );

    expect(developmentNearestResponse.status).toBe(500);
    expect(developmentNearestBody).toContain("ROUTE_OUTCOME_PRIVATE_CAUSE_CHILD:nearest");
    expect(developmentNearestBody).toContain("at loadChild");
    gates.holdNext("child-exhausted");
    const developmentExhaustedRequest = withRouteOutcomeDeadline(
      fetch(
        new URL(
          "/pending/route-outcome?mode=exhausted&term=original",
          developmentAuthoredServer.url,
        ),
        {
          headers: { accept: "text/html" },
        },
      ),
      "The development exhausted-error response did not arrive",
    );
    const developmentExhaustedGate = await withRouteOutcomeDeadline(
      gates.waitForRequest("child-exhausted"),
      "The development exhausted-error path did not hold its original loader work",
    );

    expect(developmentExhaustedGate.request.signal.aborted).toBe(false);
    developmentExhaustedGate.release();
    const developmentExhaustedResponse = await developmentExhaustedRequest;
    const developmentExhaustedBody = await withRouteOutcomeDeadline(
      developmentExhaustedResponse.text(),
      "The development exhausted-error body did not finish",
    );

    expect(developmentExhaustedResponse.status).toBe(500);
    assertRootResponseHeaders(developmentExhaustedResponse);
    expect(developmentExhaustedBody).toContain("ROUTE_OUTCOME_PRIVATE_CAUSE_CHILD:exhausted");
    expect(developmentExhaustedBody).toContain("at loadChild");
    expect(developmentExhaustedBody).not.toContain("ROUTE_OUTCOME_PRIVATE_CAUSE_ROOT_VIEW");

    const progressiveRoot = await createProjectRoot(
      "hesperia-route-outcome-progressive-",
      "json",
      "/",
      true,
    );

    await writeRouteOutcomeFixture(progressiveRoot, {
      errors: true,
      stream: "required",
      apiOrigin: gates.origin,
    });
    const progressive = await startTargetedServer(progressiveRoot);

    const progressiveFailure = await requestDocument(
      progressive.server,
      "/pending/route-outcome?mode=nearest&term=progressive",
    );

    expect(progressiveFailure.status).toBe(500);
    assertRootResponseHeaders(progressiveFailure);
    expect(await progressiveFailure.text()).toContain('id="outcome-child-error"');

    gates.holdNext("late-page");
    const latePageResponsePromise = requestDocument(
      progressive.server,
      "/pending/route-outcome?mode=late-page-error&term=committed",
    );
    const latePageGate = await withRouteOutcomeDeadline(
      gates.waitForRequest("late-page"),
      "The progressive Page body did not start its held original work",
    );
    const latePageResponse = await latePageResponsePromise;

    expect(latePageResponse.status).toBe(200);
    assertRootResponseHeaders(latePageResponse);

    if (!latePageResponse.body)
      throw new Error("The progressive error response lost its original body stream");

    const reader = latePageResponse.body.getReader();
    const decoder = new TextDecoder();
    let latePageBody = "";
    let bodyFinished = false;

    while (!latePageBody.includes("OUTCOME_PAGE_LOADING")) {
      const next = await withRouteOutcomeDeadline(
        reader.read(),
        "The progressive loading shell was not committed before its Page failure",
      );

      if (next.done) {
        bodyFinished = true;
        break;
      }

      latePageBody += decoder.decode(next.value, { stream: true });
    }

    expect(bodyFinished).toBe(false);
    latePageGate.release();

    while (true) {
      const next = await withRouteOutcomeDeadline(
        reader.read(),
        "The committed progressive error body did not retire",
      );

      if (next.done) {
        latePageBody += decoder.decode();
        break;
      }

      latePageBody += decoder.decode(next.value, { stream: true });
    }

    reader.releaseLock();
    expect(latePageResponse.status).toBe(200);
    expect(latePageBody).toContain('id="outcome-child-error"');
    expect(latePageBody).not.toContain("ROUTE_OUTCOME_PRIVATE_CAUSE_LATE_PAGE");
  } catch (cause) {
    failure = { value: cause };
  } finally {
    try {
      gates.releaseAll();
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    for (const nativeServer of nativeServers) {
      try {
        await nativeServer.close();
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    for (const { label, server } of developmentServers) {
      try {
        await closeServer(label, server);
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    try {
      await gates.close();
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  if (failure && cleanupFailures.length)
    throw new AggregateError(
      [failure.value, ...cleanupFailures],
      "The route outcome HTTP journey and cleanup failed",
      { cause: failure.value },
    );

  if (cleanupFailures.length)
    throw new AggregateError(cleanupFailures, "The route outcome HTTP cleanup failed");

  if (failure) throw failure.value;
}, 240_000);

test("public collisions reject before replacing the last published build", async () => {
  const root = await createProjectRoot("hesperia-public-collision-", "json");
  const publicRoot = join(root, "public");
  const retained = new Uint8Array([0x6c, 0x61, 0x73, 0x74]);

  await mkdir(publicRoot, { recursive: true });

  await writeFile(join(publicRoot, "retained.bin"), retained);

  const output = await writeBuild(root, await prepareBuild(root));

  const recordPath = join(root, ".hesperia", "build", "hesperia-build.json");
  const publishedRecord = await readFile(recordPath);

  await readBrowserStaticV4Capture(output, 2);

  await mkdir(join(root, "src", "routes", "about"), { recursive: true });

  await writeFile(
    join(root, "src", "routes", "about", "+page.tsx"),
    "export default function About() { return <main>About route</main>; }\n",
  );

  await writeFile(join(publicRoot, "about"), "route collision");

  const exactCollision = await buildFailure(root);

  expect(exactCollision).toContain("public/about");

  expect(exactCollision).toContain("src/routes/about/+page.tsx");

  expect(await readFile(recordPath)).toEqual(publishedRecord);

  await rm(join(publicRoot, "about"), { force: true });

  await rm(join(root, "src", "routes", "about"), { recursive: true, force: true });

  await mkdir(join(publicRoot, "_hesperia"), { recursive: true });

  await writeFile(join(publicRoot, "_hesperia", "internal.bin"), "reserved");

  const reservedCollision = await buildFailure(root);

  expect(reservedCollision).toContain("public/_hesperia/internal.bin");

  expect(reservedCollision).toContain("/_hesperia");

  expect(await readFile(recordPath)).toEqual(publishedRecord);

  await rm(join(publicRoot, "_hesperia"), { recursive: true, force: true });

  const outside = await mkdtemp(`${root}-outside-`);

  roots.push(outside);

  await writeFile(join(outside, "secret.bin"), "outside project");

  const link = join(publicRoot, "link.bin");
  const hop = join(root, "hop.bin");
  const directoryLinkType = process.platform === "win32" ? "junction" : "dir";

  for (const kind of [
    "broken",
    "escape",
    "escape-and-return",
    "file-cycle",
    "directory-cycle",
  ] as const) {
    if (kind === "broken") await symlink(join(root, "missing.bin"), link, "file");
    else if (kind === "escape") await symlink(join(outside, "secret.bin"), link, "file");
    else if (kind === "escape-and-return") {
      await symlink(join(publicRoot, "retained.bin"), join(outside, "return.bin"), "file");

      await symlink(join(outside, "return.bin"), link, "file");
    } else if (kind === "file-cycle") {
      await symlink(link, hop, "file");

      await symlink(hop, link, "file");
    } else await symlink(publicRoot, link, directoryLinkType);

    try {
      const failure = await buildFailure(root);

      expect(failure).toContain("public/link.bin");

      expect(failure).toContain(
        kind === "escape" || kind === "escape-and-return"
          ? "escapes the project root"
          : kind === "directory-cycle" || kind === "file-cycle"
            ? "cycle"
            : "could not be resolved",
      );

      if (kind === "escape" || kind === "escape-and-return")
        expect(failure).toContain(outside.replaceAll("\\", "/"));

      expect(await readFile(recordPath)).toEqual(publishedRecord);
    } finally {
      await unlink(link);

      if (kind === "file-cycle") await unlink(hop);

      if (kind === "escape-and-return") await unlink(join(outside, "return.bin"));
    }
  }

  const savedPublic = join(root, "saved-public");

  await rename(publicRoot, savedPublic);

  await symlink(join(root, "missing-public"), publicRoot, directoryLinkType);

  try {
    expect(await buildFailure(root)).toContain("public source could not be resolved");

    expect(await readFile(recordPath)).toEqual(publishedRecord);
  } finally {
    await unlink(publicRoot);

    await rename(savedPublic, publicRoot);
  }

  let server: ProjectServer | undefined;

  try {
    server = await previewProject(root, 0);
    logServerLifecycle("production-public-collision", server, "open");

    const response = await fetch(new URL("/retained.bin", server.url), {
      headers: { accept: "text/html" },
    });

    expect(response.status).toBe(200);

    expect([...new Uint8Array(await response.arrayBuffer())]).toStrictEqual([...retained]);
  } finally {
    await closeServer("production-public-collision", server);
  }
}, 45_000);

test("targeted V3 artifact writer rejects undeclared complete-map entries without changing the published capture", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-server-map-storage-"));

  roots.push(root);

  const managedBytes = new Uint8Array([0x6d, 0x61, 0x6e, 0x61, 0x67, 0x65, 0x64]);
  const publicBytes = new Uint8Array([0x70, 0x75, 0x62, 0x6c, 0x69, 0x63]);
  const serverBytes = new Uint8Array([0x73, 0x65, 0x72, 0x76, 0x65, 0x72]);
  const startupPath = "/assets/startup.js";
  const serverPath = "server/dispatcher.mjs";
  const hosting: HostingRecordV3 = {
    version: 3,
    mode: "production",
    standaloneMountURL: "/",
    startupAsset: startupPath,
    assets: [
      {
        path: startupPath,
        sha256: sha256(managedBytes),
        contentType: "text/javascript; charset=utf-8",
      },
    ],
    publicFiles: [
      {
        relativePath: "known.bin",
        urlPath: "/known.bin",
        sha256: sha256(publicBytes),
        contentType: "application/octet-stream",
      },
    ],
    serverPages: [
      {
        version: 1,
        routeId: "home",
        view: "page",
        buildIdentity: "captured-writer-1",
        format: "document",
        serverEntry: { path: serverPath, exportName: "entry" },
        projection: {
          producer: "ssr",
          activation: "none",
          delivery: "complete",
          hydrationMismatch: "client-remount",
        },
      },
    ],
    serverArtifacts: [{ path: serverPath, sha256: sha256(serverBytes) }],
  };
  const control = snapshotTargetedControl({
    version: 3,
    kind: "server",
    productionTarget: resolveProductionTarget({ version: 1, runtime: "node", profile: "fetch" })
      .binding,
    hosting,
  });

  if (control.kind !== "server") throw new Error("The artifact fixture requires a server control");

  const files = new Map<string, Blob>([
    [startupPath, new Blob([managedBytes], { type: hosting.assets[0]!.contentType })],
    [
      "/hesperia-build.json",
      new Blob([encodeTargetedControlRecord(control)], { type: "application/json" }),
    ],
  ]);
  const build: Extract<TargetedPreparedBuild, { readonly buildKind: "production-server-v3" }> = {
    buildKind: "production-server-v3",
    control,
    hosting: control.hosting,
    files,
    sources: [],
    diagnostics: [],
    publicFiles: new Map([
      ["/known.bin", new Blob([publicBytes], { type: "application/octet-stream" })],
    ]),
    serverFiles: new Map([[serverPath, new Blob([serverBytes])]]),
  };
  const buildDirectory = await writeBuild(root, build);
  const recordPath = join(buildDirectory, "hesperia-build.json");
  const previousRecord = await readFile(recordPath);
  const previousPaths = (await readdir(buildDirectory, { recursive: true })).sort();
  const invalidFiles = new Map(files);

  invalidFiles.set("/extra-file", new Blob([new Uint8Array([0xff])]));

  await expect(writeBuild(root, { ...build, files: invalidFiles })).rejects.toThrow(
    "Prepared build contains an undeclared artifact: /extra-file",
  );

  expect(await readFile(recordPath)).toStrictEqual(previousRecord);

  expect((await readdir(buildDirectory, { recursive: true })).sort()).toStrictEqual(previousPaths);

  const completed = await readCompletedBuildDirectory(buildDirectory);

  if (
    !("control" in completed) ||
    completed.control.kind !== "server" ||
    !("serverFiles" in completed.inventory)
  )
    throw new Error("The artifact fixture must retain its targeted server inventory");

  const retained = completed.inventory;

  expect(retained.hosting).toStrictEqual(hosting);

  for (const [blob, expected] of [
    [retained.files.get(startupPath), managedBytes],
    [retained.publicFiles.get("/known.bin"), publicBytes],
    [retained.serverFiles.get(serverPath), serverBytes],
  ] as const) {
    expect(blob).toBeInstanceOf(Blob);

    expect(new Uint8Array(await blob!.arrayBuffer())).toStrictEqual(expected);
  }
});

test("public capture rejects sources replaced during resolution or the final byte open", async () => {
  const root = await createProjectRoot("hesperia-public-source-swap-", "json");
  const publicRoot = join(root, "public");
  const directory = join(publicRoot, "swap");
  const saved = join(root, "saved-source");
  const outside = await mkdtemp(`${root}-outside-`);

  roots.push(outside);

  await mkdir(publicRoot);

  await writeFile(join(publicRoot, "retained.bin"), "last successful bytes");

  await writeFile(join(outside, "contained.bin"), "outside bytes");

  await writeBuild(root, await prepareBuild(root));

  const recordPath = join(root, ".hesperia", "build", "hesperia-build.json");
  const published = await readFile(recordPath);

  await mkdir(directory);

  await writeFile(join(directory, "contained.bin"), "contained bytes");

  const native = { ...(await import("node:fs/promises")) };
  const outsideCanonical = await native.realpath(outside);
  let listed = false;
  let swapped = false;

  mock.module("node:fs/promises", () => ({
    ...native,
    async readdir(...args: unknown[]) {
      const children = await Reflect.apply(native.readdir, native, args);

      if (args[0] === directory) listed = true;

      return children;
    },
    async lstat(...args: unknown[]) {
      const info = await Reflect.apply(native.lstat, native, args);

      if (listed && !swapped && args[0] === directory) {
        swapped = true;

        await native.rename(directory, saved);

        await native.symlink(outside, directory, process.platform === "win32" ? "junction" : "dir");
      }

      return info;
    },
  }));

  let failure: unknown;

  try {
    try {
      await prepareBuild(root);
    } catch (error) {
      failure = error;
    }

    expect(swapped).toBe(true);

    expect(failure).toBeInstanceOf(ProjectError);

    if (!(failure instanceof ProjectError)) throw new Error("The source swap must fail the build");

    expect(failure.message).toContain("public source changed during capture");

    expect(failure.watch).toBeDefined();

    expect(
      failure.watch!.some((item) => {
        const path = item.kind === "file" ? item.file : item.dir;

        return path === outsideCanonical || path.startsWith(`${outsideCanonical}${sep}`);
      }),
    ).toBe(false);

    expect(await readFile(recordPath)).toEqual(published);
  } finally {
    mock.module("node:fs/promises", () => native);

    if (swapped) {
      await native.unlink(directory);

      await native.rename(saved, directory);
    }
  }

  const victim = await native.realpath(join(publicRoot, "retained.bin"));
  const savedFile = join(root, "saved-file.bin");
  let fileSwapped = false;
  let fileSaved = false;
  let fileLinked = false;
  let capturedBytes: string | undefined;
  let fileFailure: unknown;
  let server: ProjectServer | undefined;

  const replaceFile = async (path: unknown): Promise<void> => {
    if (fileSwapped || path !== victim) return;

    fileSwapped = true;

    await native.rename(victim, savedFile);
    fileSaved = true;

    await native.symlink(join(outside, "contained.bin"), victim, "file");
    fileLinked = true;
  };

  mock.module("node:fs/promises", () => ({
    ...native,
    async readFile(...args: unknown[]) {
      await replaceFile(args[0]);

      return Reflect.apply(native.readFile, native, args);
    },
    async open(...args: unknown[]) {
      await replaceFile(args[0]);

      return Reflect.apply(native.open, native, args);
    },
  }));

  try {
    try {
      const prepared = await prepareBuild(root);

      capturedBytes =
        prepared.buildKind === "production-browser-v2"
          ? await prepared.publicFiles.get("/retained.bin")!.text()
          : "unexpected prepared variant";
    } catch (error) {
      fileFailure = error;
    }

    expect(fileSwapped).toBe(true);

    expect(capturedBytes).toBeUndefined();

    expect(fileFailure).toBeInstanceOf(ProjectError);

    if (!(fileFailure instanceof ProjectError))
      throw new Error("The final byte-open replacement must fail preparation");

    expect(fileFailure.message).toContain("public source changed during capture");

    expect(await native.readFile(recordPath)).toEqual(published);

    server = await previewProject(root, 0);

    logServerLifecycle("production-public-final-open-swap", server, "open");

    const response = await fetch(new URL("/retained.bin", server.url));

    expect(response.status).toBe(200);

    expect(await response.text()).toBe("last successful bytes");
  } finally {
    mock.module("node:fs/promises", () => native);

    await closeServer("production-public-final-open-swap", server);

    if (fileLinked) await native.unlink(victim);

    if (fileSaved) await native.rename(savedFile, victim);
  }
}, 45_000);

test("writeBuild respects the destination filesystem for case-only public paths", async () => {
  const root = await createProjectRoot("hesperia-public-case-storage-", "json");
  const sourceBytes = new Uint8Array([0x6b, 0x6e, 0x6f, 0x77, 0x6e]);

  await mkdir(join(root, "public"), { recursive: true });

  await writeFile(join(root, "public", "known.bin"), sourceBytes);

  const prepared = await prepareBuild(root);

  if (prepared.buildKind !== "production-browser-v2")
    throw new Error("The known-good fixture must contain a version 2 public inventory");

  const buildDirectory = await writeBuild(root, prepared);
  const recordPath = join(buildDirectory, "hesperia-build.json");
  const previousRecord = await readFile(recordPath);
  const knownGood = await readTargetedPublicCapture(buildDirectory);

  expect([...knownGood.publicFiles.keys()]).toStrictEqual(["/known.bin"]);

  expect([
    ...new Uint8Array(await knownGood.publicFiles.get("/known.bin")!.arrayBuffer()),
  ]).toStrictEqual([...sourceBytes]);

  const probePath = join(root, "CaseProbe");
  const probeAlias = join(root, "caseprobe");

  await writeFile(probePath, new Uint8Array([0x70]));

  const caseSensitive = await readFile(probeAlias).then(
    () => false,
    (error: unknown) => {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
        return true;

      throw error;
    },
  );

  const aliases = [
    {
      relativePath: "Case.bin",
      urlPath: "/Case.bin",
      bytes: new Uint8Array([0xca, 0xfe]),
    },
    {
      relativePath: "case.bin",
      urlPath: "/case.bin",
      bytes: new Uint8Array([0xba, 0xbe]),
    },
  ];
  const publicRecords = aliases.map((file) => ({
    relativePath: file.relativePath,
    urlPath: file.urlPath,
    sha256: sha256(file.bytes),
    contentType: "application/octet-stream",
  }));
  // Both aliases cannot be authored on every source filesystem; this probes destination publication.
  const routing = decodeBrowserStaticRouting(
    await prepared.files.get(BROWSER_STATIC_ROUTING_ASSET)!.text(),
  );
  const routingBytes = new TextEncoder().encode(
    encodeBrowserStaticRouting({ ...routing, publicFiles: aliases.map((file) => file.urlPath) }),
  );
  const hosting = {
    ...prepared.hosting,
    publicFiles: publicRecords,
    assets: prepared.hosting.assets.map((asset) =>
      asset.path === BROWSER_STATIC_ROUTING_ASSET
        ? { ...asset, sha256: sha256(routingBytes) }
        : asset,
    ),
  };
  const control = { ...prepared.control, hosting };
  const files = new Map(prepared.files);

  files.set(BROWSER_STATIC_ROUTING_ASSET, new Blob([routingBytes], { type: "application/json" }));

  files.set(
    "/hesperia-build.json",
    new Blob([encodeTargetedControlRecord(control)], {
      type: "application/json",
    }),
  );

  const publicFiles = new Map(
    aliases.map((file) => [
      file.urlPath,
      new Blob([file.bytes], { type: "application/octet-stream" }),
    ]),
  );
  const directBuild: Extract<
    TargetedPreparedBuild,
    { readonly buildKind: "production-browser-v2" }
  > = {
    ...prepared,
    hosting,
    control,
    files,
    publicFiles,
  };

  console.log(
    `[hosting-production-http-storage] ${JSON.stringify({ pid: process.pid, caseSensitive })}`,
  );

  if (caseSensitive) {
    await writeBuild(root, directBuild);

    const captured = await readTargetedPublicCapture(buildDirectory);

    expect(captured.hosting.publicFiles).toStrictEqual(publicRecords);

    for (const file of aliases) {
      expect([
        ...new Uint8Array(await captured.publicFiles.get(file.urlPath)!.arrayBuffer()),
      ]).toStrictEqual([...file.bytes]);
    }
  } else {
    let failure: unknown;

    try {
      await writeBuild(root, directBuild);
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeDefined();

    const failureCode =
      typeof failure === "object" && failure !== null && "code" in failure
        ? failure.code
        : undefined;

    expect(failureCode).toBe("EEXIST");

    expect(await readFile(recordPath)).toEqual(previousRecord);

    const captured = await readTargetedPublicCapture(buildDirectory);

    expect(captured.hosting.publicFiles).toStrictEqual(knownGood.hosting.publicFiles);

    expect([...captured.publicFiles.keys()]).toStrictEqual(["/known.bin"]);

    expect([
      ...new Uint8Array(await captured.publicFiles.get("/known.bin")!.arrayBuffer()),
    ]).toStrictEqual([...sourceBytes]);
  }
}, 45_000);

const developmentPublicOperationTimeoutMs = 45_000;
const developmentPublicOperationCounts = { typescript: 24, json: 21 } as const;
const developmentPublicLifecycleReserves = 4; // Startup, final capture, close, and fixture cleanup per format.
const developmentPublicCaseTimeoutMs =
  (developmentPublicOperationCounts.typescript +
    developmentPublicOperationCounts.json +
    2 * developmentPublicLifecycleReserves) *
  developmentPublicOperationTimeoutMs;

test("failed development readiness requires retirement before fixture removal", async () => {
  const startup = new Error("readiness failed");
  const retirement = new Error("stderr still open");
  const steps: string[] = [];

  for (const phase of ["setup", "launch", "retired", "unconfirmed"] as const) {
    const fixture = workerFixture(phase, async (own) => {
      if (phase === "launch") throw startup;

      own(async () => {
        steps.push(`close:${phase}`);

        if (phase === "unconfirmed") throw retirement;
      });

      throw startup;
    });

    async function exercise() {
      if (phase === "setup") throw startup;

      await fixture.start();
    }

    async function remove() {
      steps.push(`remove:${phase}`);
    }

    const failure = await fixture.run(exercise, remove).catch((error: unknown) => error);

    if (phase === "setup" || phase === "retired") expect(failure).toBe(startup);
    else {
      if (!(failure instanceof AggregateError))
        throw new Error("Lost startup or retirement failure", { cause: failure });

      expect(failure.errors[0]).toBe(startup);

      if (phase === "unconfirmed") expect(failure.errors[1]).toBe(retirement);
      else expect(String(failure.errors[1])).toContain("shutdown handle");
    }
  }

  expect(steps).toStrictEqual([
    "remove:setup",
    "close:retired",
    "remove:retired",
    "close:unconfirmed",
  ]);
});

test("a pending event cancellation cannot block shutdown or lose either error", async () => {
  const assertion = new Error("event mismatch");
  const cancellation = new Error("event reader still active");
  const steps: string[] = [];
  const stopped = completion();
  const fixture = workerFixture("events", async (own) => {
    own(async () => {
      steps.push("close");

      stopped.resolve();
    });

    return new URL("http://localhost/");
  });

  async function exercise() {
    await fixture.start();

    throw assertion;
  }

  async function cancel() {
    steps.push("cancel");

    await stopped.promise;

    throw cancellation;
  }

  async function release() {
    steps.push("remove");
  }

  const failure = await fixture.run(exercise, release, cancel).catch((error: unknown) => error);

  if (!(failure instanceof AggregateError))
    throw new Error("Lost exercise or cancellation failure", { cause: failure });

  expect(failure.errors[0]).toBe(assertion);
  expect(failure.errors[1]).toBe(cancellation);
  expect(steps).toStrictEqual(["cancel", "close"]);
});

test("event cancellation and shutdown report independent failures", async () => {
  const cancellation = new Error("cancel failed");
  const shutdown = new Error("close failed");
  const failure = await retireDevelopmentServer(
    () => {
      throw cancellation;
    },
    async () => {
      throw shutdown;
    },
  ).catch((error: unknown) => error);

  if (!(failure instanceof AggregateError))
    throw new Error("Lost cancellation or shutdown failure", { cause: failure });

  expect(failure.errors).toStrictEqual([cancellation, shutdown]);
});

test("development preserves public HTML bytes while instrumenting the application document", async () => {
  const payload = new Uint8Array([
    ...new TextEncoder().encode(
      '<!doctype html><script type="module" src="/authored.js"></script>',
    ),
    0xff,
    0x80,
  ]);

  for (const format of ["json", "typescript"] as const) {
    const root = await createProjectRoot(`hesperia-public-html-${format}-`, format, "/shop");
    const publicRoot = join(root, "public");

    await mkdir(publicRoot);
    await writeFile(join(publicRoot, "café #%.html"), payload);

    const fixture = workerFixture(
      root,
      format === "json"
        ? async (own) => {
            const server = await devProject(root, { port: 0 });

            own(() => server.close());

            return server.url;
          }
        : undefined,
    );

    const index = roots.indexOf(root);

    if (index < 0) throw new Error(`Missing public HTML fixture: ${root}`);

    roots.splice(index, 1);

    async function exercise() {
      const base = await fixture.start();

      const document = await fetch(new URL("/shop/", base), {
        signal: AbortSignal.timeout(10_000),
        headers: { accept: "text/html" },
      });

      expect(document.status).toBe(200);
      const shell = await document.text();

      expect(shell).toContain('name="hesperia-development-publication"');
      expect(shell).toContain('name="hesperia-development-events"');
      expect(shell).toContain('<script type="module" src="/shop/_hesperia/client.js"></script>');

      const url = new URL("/shop/caf%C3%A9%20%23%25.html?request=one", base);
      const head = await fetch(url, {
        method: "HEAD",
        signal: AbortSignal.timeout(10_000),
        headers: { accept: "text/html" },
      });

      expect(head.status).toBe(200);
      expect(head.headers.get("content-type")?.startsWith("text/html")).toBe(true);
      expect(head.headers.get("content-length")).toBe(String(payload.length));
      expect(new Uint8Array(await head.arrayBuffer())).toHaveLength(0);

      const response = await fetch(url, {
        signal: AbortSignal.timeout(10_000),
        headers: { accept: "text/html" },
      });

      expect(response.status).toBe(200);
      expect([...new Uint8Array(await response.arrayBuffer())]).toStrictEqual([...payload]);
      expect(response.headers.get("content-type")).toBe(head.headers.get("content-type"));
      expect(response.headers.get("content-length")).toBe(head.headers.get("content-length"));

      const control = await fetch(new URL("/shop/hesperia-build.json", base), {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });

      expect(control.status).toBe(404);
      await control.arrayBuffer();
    }

    async function release() {
      await unlinkFrameworkPackages(root);

      await rm(root, { recursive: true, force: true });
    }

    await fixture.run(exercise, release);
  }
}, 120_000);

async function verifyDevelopmentPublicFiles(format: ConfigurationFormat): Promise<void> {
  const failures: unknown[] = [];
  let server: ProjectServer | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const startupDeadline = createDeadline(
    developmentPublicOperationTimeoutMs,
    `Development public-file ${format} startup timed out`,
  );
  let deadline = startupDeadline;
  let signal = startupDeadline.signal;
  let root: string;

  try {
    root = await createProjectRoot(`hesperia-public-dev-${format}-`, format);
  } catch (error) {
    startupDeadline.close();
    throw error;
  }

  try {
    const publicRoot = join(root, "public");
    const first = new Uint8Array([0x66, 0x69, 0x72, 0x73, 0x74]);
    const changed = new Uint8Array([0x63, 0x68, 0x61, 0x6e, 0x67, 0x65, 0x64]);
    const second = new Uint8Array([0x73, 0x65, 0x63, 0x6f, 0x6e, 0x64]);
    const reports: string[] = [];

    function beginOperation(label: string): void {
      signal.throwIfAborted();
      deadline.close();
      deadline = createDeadline(
        developmentPublicOperationTimeoutMs,
        `Development public-file ${format}: ${label} timed out`,
      );
      signal = deadline.signal;
    }

    signal.throwIfAborted();

    // JSON preparation is joined by server.close(); generic teardown must not remove its live root.
    roots.splice(roots.indexOf(root), 1);

    const start = format === "typescript" ? workerServer.devProject : devProject;

    server = await start(root, {
      port: 0,
      report: (message) => reports.push(message),
    });
    logServerLifecycle(`development-public-${format}`, server, "open");
    beginOperation("initial connection");
    const missingRootResponse = await fetch(new URL("/first.bin", server.url), { signal });

    expect(missingRootResponse.status).toBe(404);

    const events = await fetch(watchEndpoint(server.url), {
      signal,
    });

    expect(events.status).toBe(200);

    reader = events.body!.getReader();

    const nextEvent = nextDevelopmentEvent(reader, () => signal);

    await expectInitialWatchEvents(nextEvent);

    beginOperation("create first public file");

    await mkdir(publicRoot, { recursive: true });

    await writeFile(join(publicRoot, "first.bin"), first);

    await waitForPublicBytes(nextEvent, new URL("/first.bin", server.url), first, signal);

    beginOperation("edit first public file");

    await writeFile(join(publicRoot, "first.bin"), changed);

    await waitForPublicBytes(nextEvent, new URL("/first.bin", server.url), changed, signal);

    beginOperation("retain bytes after compilation failure");

    const reportsBeforeFailure = reports.length;

    await writeFile(join(root, "app.tsx"), "export default function App( {\n");

    let failureReport: string | undefined;

    for (;;) {
      const event = await nextEvent();
      const newReport = reports
        .slice(reportsBeforeFailure)
        .find((report) => event.includes(JSON.stringify(report)));

      if (newReport !== undefined) {
        failureReport = newReport;

        break;
      }
    }

    expect(failureReport).toBeDefined();

    expect(failureReport!.trim()).not.toBe("");

    const retained = await fetch(new URL("/first.bin", server.url), { signal });

    expect(retained.status).toBe(200);

    expect([...new Uint8Array(await retained.arrayBuffer())]).toStrictEqual([...changed]);

    beginOperation("recover compilation and publish second file");

    await writeFile(
      join(root, "app.tsx"),
      `export default function App(props: { children: () => unknown }) {\n  return <html><head></head><body>{props.children()}</body></html>;\n}\n`,
    );

    await writeFile(join(publicRoot, "second.bin"), second);

    await waitForPublicBytes(nextEvent, new URL("/second.bin", server.url), second, signal);

    beginOperation("remove first public file");

    await rm(join(publicRoot, "first.bin"), { force: true });

    await waitForPublicMiss(nextEvent, new URL("/first.bin", server.url), signal);

    const retainedSecond = await fetch(new URL("/second.bin", server.url), { signal });

    expect([...new Uint8Array(await retainedSecond.arrayBuffer())]).toStrictEqual([...second]);

    if (format === "typescript") {
      beginOperation("add route and publish route-ready bytes");

      await mkdir(join(root, "src", "routes", "about"), { recursive: true });

      await writeFile(
        join(root, "src", "routes", "about", "+page.tsx"),
        "export default function About() { return <main>About route</main>; }\n",
      );

      const routeReady = new TextEncoder().encode("route-ready");

      await writeFile(join(publicRoot, "second.bin"), routeReady);

      await waitForPublicBytes(nextEvent, new URL("/second.bin", server.url), routeReady, signal);

      beginOperation("retain bytes after route collision");

      const reportsBeforeCollision = reports.length;

      await writeFile(join(publicRoot, "about"), "literal page collision");

      let collisionReport: string | undefined;

      for (;;) {
        const event = await nextEvent();

        collisionReport = reports
          .slice(reportsBeforeCollision)
          .find((report) => event.includes(JSON.stringify(report)));

        if (collisionReport !== undefined) break;
      }

      const normalizedCollision = collisionReport!.replaceAll("\\", "/");

      expect(normalizedCollision).toContain("public/about");

      expect(normalizedCollision).toContain("src/routes/about/+page.tsx");

      const retainedAfterCollision = await fetch(new URL("/second.bin", server.url), { signal });

      expect(retainedAfterCollision.status).toBe(200);

      expect([...new Uint8Array(await retainedAfterCollision.arrayBuffer())]).toStrictEqual([
        ...routeReady,
      ]);

      beginOperation("recover route collision");

      await rm(join(publicRoot, "about"), { force: true });

      const recovered = new TextEncoder().encode("collision-recovered");

      await writeFile(join(publicRoot, "second.bin"), recovered);

      await waitForPublicBytes(nextEvent, new URL("/second.bin", server.url), recovered, signal);
    }

    beginOperation("create linked public directory");

    const target = join(root, "linked-source");
    const replacement = join(root, "linked-replacement");
    const removedTarget = join(root, "linked-replacement-away");
    const alias = join(publicRoot, "linked");
    const directoryLinkType = process.platform === "win32" ? "junction" : "dir";
    const linkedURL = new URL("/linked/live.bin", server.url);

    await mkdir(target);

    await mkdir(replacement);

    await writeFile(join(target, "live.bin"), first);

    await writeFile(join(replacement, "live.bin"), second);

    await symlink(target, alias, directoryLinkType);

    await waitForPublicBytes(nextEvent, linkedURL, first, signal);

    beginOperation("edit linked directory target");

    await writeFile(join(target, "live.bin"), changed);

    await waitForPublicBytes(nextEvent, linkedURL, changed, signal);

    beginOperation("retarget linked directory");

    await unlink(alias);

    await symlink(replacement, alias, directoryLinkType);

    await waitForPublicBytes(nextEvent, linkedURL, second, signal);

    beginOperation("retain bytes after linked target disappears");

    const reportsBeforeLinkFailure = reports.length;

    await rename(replacement, removedTarget);

    for (;;) {
      const event = await nextEvent();
      const failure = reports
        .slice(reportsBeforeLinkFailure)
        .find(
          (message) => message.includes("public source") && event.includes(JSON.stringify(message)),
        );

      if (failure !== undefined) break;
    }

    const lastGoodLinked = await fetch(linkedURL, { signal });

    expect(lastGoodLinked.status).toBe(200);

    expect([...new Uint8Array(await lastGoodLinked.arrayBuffer())]).toStrictEqual([...second]);

    beginOperation("restore linked target");

    await rename(removedTarget, replacement);

    await writeFile(join(replacement, "live.bin"), changed);

    await waitForPublicBytes(nextEvent, linkedURL, changed, signal);

    beginOperation("remove linked alias");

    await unlink(alias);

    await waitForPublicMiss(nextEvent, linkedURL, signal);

    const pendingTarget = join(root, "pending-source", "nested", "selected");
    const pendingAlias = join(publicRoot, "pending");

    beginOperation("retain bytes after missing target alias");

    const reportsBeforeMissingTarget = reports.length;

    await symlink(pendingTarget, pendingAlias, directoryLinkType);

    for (;;) {
      const event = await nextEvent();
      const failure = reports
        .slice(reportsBeforeMissingTarget)
        .find(
          (message) => message.includes("public source") && event.includes(JSON.stringify(message)),
        );

      if (failure !== undefined) break;
    }

    const lastGoodAfterNewLink = await fetch(new URL("/second.bin", server.url), { signal });

    expect(lastGoodAfterNewLink.status).toBe(200);

    expect([...new Uint8Array(await lastGoodAfterNewLink.arrayBuffer())]).toStrictEqual([
      ...(format === "typescript" ? new TextEncoder().encode("collision-recovered") : second),
    ]);

    beginOperation("create pending target");

    await mkdir(pendingTarget, { recursive: true });

    await writeFile(join(pendingTarget, "live.bin"), first);

    await waitForPublicBytes(nextEvent, new URL("/pending/live.bin", server.url), first, signal);

    beginOperation("remove pending alias");

    await unlink(pendingAlias);

    await waitForPublicMiss(nextEvent, new URL("/pending/live.bin", server.url), signal);

    beginOperation("create root file chain");

    const rootTarget = join(root, "root-linked.bin");
    const otherRootTarget = join(root, "other-root-linked.bin");
    const rootHop = join(root, "root-hop.bin");
    const rootAlias = join(publicRoot, "root-file.bin");
    const rootURL = new URL("/root-file.bin", server.url);

    await writeFile(rootTarget, first);

    await writeFile(otherRootTarget, second);

    await symlink(rootTarget, rootHop, "file");

    await symlink(rootHop, rootAlias, "file");

    await waitForPublicBytes(nextEvent, rootURL, first, signal);

    beginOperation("edit original root file target");

    await writeFile(rootTarget, changed);

    await waitForPublicBytes(nextEvent, rootURL, changed, signal);

    beginOperation("retarget root file hop");

    await unlink(rootHop);

    await symlink(otherRootTarget, rootHop, "file");

    await waitForPublicBytes(nextEvent, rootURL, second, signal);

    beginOperation("edit new root file target");

    await writeFile(otherRootTarget, changed);

    await waitForPublicBytes(nextEvent, rootURL, changed, signal);

    beginOperation("remove root file alias");

    await unlink(rootAlias);

    await waitForPublicMiss(nextEvent, rootURL, signal);

    beginOperation("remove final public file");

    await rm(join(publicRoot, "second.bin"), { force: true });

    await waitForPublicMiss(nextEvent, new URL("/second.bin", server.url), signal);

    signal.throwIfAborted();
  } catch (error) {
    failures.push(error);
  } finally {
    deadline.close();
  }

  const closeDeadline = createDeadline(
    developmentPublicOperationTimeoutMs,
    `Development public-file ${format} close timed out`,
  );
  let retired = false;

  try {
    if (server) {
      const active = server;

      await retireDevelopmentServer(
        () => (reader ? withAbort(reader.cancel(), closeDeadline.signal) : undefined),
        () => withAbort(closeServer(`development-public-${format}`, active), closeDeadline.signal),
      );

      retired = true;
    }
  } catch (error) {
    failures.push(error);
  } finally {
    closeDeadline.close();
  }

  if (retired) {
    if (failures.length === 0) {
      const captureDeadline = createDeadline(
        developmentPublicOperationTimeoutMs,
        "Development public-file " + format + " final empty capture timed out",
      );

      try {
        const projectApi =
          format === "typescript"
            ? await import("@hesperia/tooling")
            : { prepareBuild, writeBuild };
        const empty = await projectApi.prepareBuild(root);

        expect(empty.hosting.mode).toBe("production");

        expect(empty.hosting.version).toBe(1);

        expect("publicFiles" in empty).toBe(false);

        const output = await projectApi.writeBuild(root, empty);
        const captured = await readBrowserStaticV4Capture(output, 1);

        expect("publicFiles" in captured.inventory).toBe(false);

        captureDeadline.signal.throwIfAborted();
      } catch (error) {
        failures.push(error);
      } finally {
        captureDeadline.close();
      }
    }

    const cleanupDeadline = createDeadline(
      developmentPublicOperationTimeoutMs,
      `Development public-file ${format} fixture cleanup timed out`,
    );

    try {
      await unlinkFrameworkPackages(root);

      await rm(root, { recursive: true, force: true });
    } catch (error) {
      failures.push(error);
    } finally {
      cleanupDeadline.close();
    }

    if (cleanupDeadline.signal.aborted) failures.push(cleanupDeadline.signal.reason);
  }

  if (failures.length > 1)
    throw new AggregateError(
      failures,
      `Development public-file ${format} journey and cleanup failed`,
    );

  if (failures.length) throw failures[0];
}

devTest(
  "development updates public files through worker and in-process builds",
  verifyDevelopmentPublicFiles,
  developmentPublicCaseTimeoutMs,
  ["typescript", "json"],
);

async function withFixtureCleanup(
  body: () => Promise<void>,
  cleanup: readonly (() => void | Promise<void> | undefined)[],
): Promise<void> {
  let failed = false;
  let failure: unknown;

  try {
    await body();
  } catch (error) {
    failed = true;
    failure = error;
  }

  const errors: unknown[] = [];

  for (const action of cleanup) {
    try {
      await action();
    } catch (error) {
      errors.push(error);
    }
  }

  if (failed && errors.length)
    throw new AggregateError([failure, ...errors], "Fixture and cleanup failed");

  if (failed) throw failure;

  if (errors.length) throw new AggregateError(errors, "Fixture cleanup failed");
}

for (const mode of [
  "aborted",
  "live",
  "cleanup",
  "second",
  "fallback",
  "native",
  "shutdown",
] as const) {
  test(`local checking preserves ${mode} failure ownership`, async () => {
    const root = await mkdtemp(join(tmpdir(), "hesperia-local-checking-failure-"));
    const deadline = createDeadline(210_000, "Local development checking did not finish");
    const entered = completion();
    const release = completion();
    const cancellation = new AbortController();
    const abortReason = new Error("controlled cancellation reason");
    const checkingFailure = new Error("controlled late checking failure");
    const cleanupFailure = new Error("controlled cleanup failure after real close");
    let cleanup: ReturnType<typeof createDeadline> | undefined;
    let nativeCloseSpy: { mockRestore(): void } | undefined;
    let snapshotSpy: { mockRestore(): void } | undefined;
    const heldApis = new WeakSet<API>();
    let heldSnapshot: Awaited<ReturnType<API["updateSnapshot"]>> | undefined;
    let actualCloseReturned = false;
    let snapshots = 0;
    const native = mode === "native";
    const holdAt = mode === "second" || native ? 2 : 1;
    let server: ProjectServer | undefined;
    let startup: Promise<ProjectServer> | undefined;
    let fallbackClosing = false;
    const configPath = join(root, ".hesperia", "check.tsconfig.json");
    const closing = completion();
    const allowClose = completion();
    let bodyCompleted = false;
    let operation: Promise<{ ok: true } | { ok: false; error: unknown }> | undefined;
    let operationSettled = false;
    let linked = false;

    await withFixtureCleanup(async () => {
      await withAbort(linkFrameworkPackages(root, { hosting: native }), deadline.signal);
      linked = true;
      await withAbort(mkdir(join(root, "src", "routes"), { recursive: true }), deadline.signal);
      const fixture = join(import.meta.dir, "fixtures/applications/development-native-ssr");
      const policy = native
        ? await readFile(join(fixture, "src/routes/+route.ts"), "utf8")
        : browserRouteSource;

      await withAbort(writeFile(join(root, "src/routes/+route.ts"), policy), deadline.signal);

      const page = join(root, "src/routes/+page.tsx");

      await withAbort(
        writeFile(page, "export default function Page() { return <main>Checking</main>; }"),
        deadline.signal,
      );
      await withAbort(
        writeFile(join(root, "app.tsx"), await readFile(join(fixture, "app.tsx"), "utf8")),
        deadline.signal,
      );
      const target = native
        ? { version: 1, runtime: "bun", profile: "hono" }
        : { version: 1, runtime: "browser", profile: "static" };

      await withAbort(
        writeFile(join(root, "hesperia.config.json"), JSON.stringify({ target })),
        deadline.signal,
      );

      if (mode === "shutdown") {
        startup = devProject(root, { port: 0 });

        server = await withAbort(startup, deadline.signal);
      }

      const originalClose = API.prototype.close;

      nativeCloseSpy = spyOn(API.prototype, "close").mockImplementation(async function (
        this: API,
        ...args: Parameters<API["close"]>
      ) {
        await Reflect.apply(originalClose, this, args);

        if (heldApis.has(this)) {
          actualCloseReturned = true;
          closing.resolve();
          await allowClose.promise;
          if (mode === "cleanup" || mode === "shutdown") throw cleanupFailure;
        }
      });
      const originalSnapshot = API.prototype.updateSnapshot;

      snapshotSpy = spyOn(API.prototype, "updateSnapshot").mockImplementation(async function (
        this: API,
        ...args: Parameters<API["updateSnapshot"]>
      ) {
        const snapshot: Awaited<ReturnType<API["updateSnapshot"]>> = await Reflect.apply(
          originalSnapshot,
          this,
          args,
        );

        if (!args[0]?.openProjects?.includes(configPath)) return snapshot;
        snapshots++;
        if (snapshots !== holdAt) return snapshot;

        heldApis.add(this);
        heldSnapshot = snapshot;
        entered.resolve();
        await release.promise;
        if (mode === "second") return snapshot;
        throw checkingFailure;
      });

      if (server) {
        await withAbort(
          writeFile(page, "export default function Page() { return <main>Changed</main>; }"),
          deadline.signal,
        );
        await withAbort(entered.promise, deadline.signal);
      }

      const prepared = server
        ? server.close()
        : mode === "fallback"
          ? prepareBuildLocal(root, true, undefined, cancellation.signal)
          : prepareDevelopmentProjectLocal(
              root,
              {
                requestId: randomUUID(),
                async continueWithSelection() {
                  throw new Error("Checking continued beyond the controlled snapshot");
                },
              },
              cancellation.signal,
            );

      operation = prepared.then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      void operation.then(() => {
        operationSettled = true;
      });

      const waitWhilePending = async (gate: Promise<void>) => {
        await withAbort(
          Promise.race([
            gate,
            operation!.then((result) => {
              if (!result.ok) throw result.error;
              throw new Error("Development build returned before the checking gate");
            }),
          ]),
          deadline.signal,
        );
      };

      await waitWhilePending(entered.promise);
      if (mode !== "live" && !server) cancellation.abort(abortReason);
      release.resolve();
      await waitWhilePending(closing.promise);
      expect(operationSettled).toBe(false);
      allowClose.resolve();
      const outcome = await withAbort(operation, deadline.signal);

      expect(snapshots).toBe(holdAt);
      expect(actualCloseReturned).toBe(true);
      const actualSnapshot = heldSnapshot as Awaited<ReturnType<API["updateSnapshot"]>> | undefined;

      expect(actualSnapshot?.isDisposed()).toBe(true);
      if (outcome.ok) throw new Error("The controlled checking failure unexpectedly succeeded");

      if (mode === "cleanup" || mode === "shutdown") {
        let cause = outcome.error;

        if (mode === "shutdown") {
          expect(cause).toBeInstanceOf(AggregateError);
          const shutdown = cause as AggregateError;

          expect(shutdown.errors).toHaveLength(1);
          cause = shutdown.errors[0];
        }

        if (cause instanceof ProjectError) cause = cause.cause;

        expect(cause).toBeInstanceOf(AggregateError);
        const aggregate = cause as AggregateError;

        expect(aggregate.errors).toHaveLength(2);
        expect(aggregate.errors[0]).toBe(checkingFailure);
        expect(aggregate.errors[1]).toBe(cleanupFailure);
        expect(aggregate.cause).toBe(checkingFailure);
      } else {
        expect(outcome.error).toBe(mode === "live" ? checkingFailure : abortReason);
      }

      bodyCompleted = true;
    }, [
      () => {
        release.resolve();
        allowClose.resolve();
        deadline.close();
        cleanup = createDeadline(15_000);
      },
      async () => {
        if (startup && !operation) {
          const active = await withAbort(startup, cleanup!.signal);

          const retirement = active.close();

          fallbackClosing = true;
          await withAbort(
            retirement.finally(() => {
              fallbackClosing = false;
            }),
            cleanup!.signal,
          );
        }

        if (operation && !operationSettled) {
          await withAbort(operation, cleanup!.signal);
          operationSettled = true;
        }
      },
      () => {
        if (fallbackClosing || (operation && !operationSettled))
          throw new Error(`Retained native spies after uncertain retirement: ${root}`);

        snapshotSpy?.mockRestore();
        nativeCloseSpy?.mockRestore();
      },
      async () => {
        if (!bodyCompleted || (operation && !operationSettled) || cleanup!.signal.aborted)
          throw new Error(`Retained checking fixture after failure or unsettled work: ${root}`);

        if (linked) await withAbort(unlinkFrameworkPackages(root), cleanup!.signal);
        cleanup!.close();
        await rm(root, { recursive: true, force: true });
      },
      () => cleanup?.close(),
    ]);
  }, 240_000);
}

function eventPayload(event: string): string {
  const data = event.startsWith("id:\n") ? event.slice("id:\n".length) : event;

  if (!data.startsWith("data: ")) throw new Error("Expected a development data event");

  return data.slice("data: ".length);
}

function documentPublication(html: string): unknown {
  const element = parse(html).childNodes.find((node) => node.nodeName === "html");

  if (!element || !("childNodes" in element)) throw new Error("Missing document element");
  const head = element.childNodes.find((node) => node.nodeName === "head");

  if (!head || !("childNodes" in head)) throw new Error("Missing document head");
  const publications = head.childNodes.flatMap((node) => {
    if (!("tagName" in node) || node.tagName !== "meta") return [];

    if (
      !node.attrs.some(
        ({ name, value }) => name === "name" && value === "hesperia-development-publication",
      )
    )
      return [];

    return node.attrs.filter(({ name }) => name === "content").map(({ value }) => value);
  });

  if (publications.length !== 1) throw new Error("Expected one development publication");

  return JSON.parse(publications[0]!);
}

for (const [worker, completeRoute, managed] of [
  [false, false, false],
  [false, true, false],
  [true, false, false],
  [true, true, false],
  [false, true, true],
  [true, true, true],
] as const) {
  const register = managed && worker ? devTest : test;

  register(
    (completeRoute
      ? "development recovers a route changed after an empty capture"
      : "development retains the last good route when the empty capture is current") +
      (worker ? " through the project worker" : " in process") +
      (managed ? " with the default development server" : ""),
    async () => {
      const root = await mkdtemp(join(tmpdir(), "hesperia-stale-route-control-"));
      const route = join(root, "src/routes/nested/+page.tsx");
      const fixture = join(import.meta.dir, "fixtures/applications/development-browser");
      const pageSource = (version: string) => `import * as client from "hesperia/client";
export default function Page() {
  const count = client.state(0);
  const input = client.unsafeBind<HTMLInputElement>();
  return <main><span id="version">${version}</span><input bind={input} /><button id="count" on:click={() => count.update(value => value + 1)}>{count()}</button></main>;
}`;
      const routeDiagnostic =
        "Route module src/routes/nested/+page.tsx must default-export a component";
      const deadline = createDeadline(55_000, "Route capture and publication did not finish");
      const { signal } = deadline;
      const releaseSnapshot = completion();
      const snapshotHeld = completion();
      const completedNotice = completion();

      type Attempt = { readonly signal: AbortSignal | undefined; sawEmpty: boolean };
      let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
      let browserStarted: ReturnType<typeof chromium.launch> | undefined;
      let browserClosed = false;
      let readerClosed = false;
      let gate: ReturnType<typeof Bun.serve> | undefined;
      let preparationSpy: { mockRestore(): void } | undefined;
      let active: Attempt | undefined;
      let held: Attempt | undefined;
      let actual: "reload" | "route-diagnostic" | undefined;
      let server: ProjectServer | undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      let watches: ReturnType<typeof observePublicWatches> | undefined;
      let readSpy: { mockRestore(): void } | undefined;
      let snapshotSpy: { mockRestore(): void } | undefined;
      let cleanup: ReturnType<typeof createDeadline> | undefined;
      let ready: Promise<ProjectServer> | undefined;
      let armed = false;
      let closed = false;
      let sampled = false;
      let noticeFailure: string | undefined;
      const reports: string[] = [];
      const second = Buffer.from(pageSource("second"));

      async function closeBrowser() {
        if (browserStarted) browser ??= await withAbort(browserStarted, cleanup!.signal);
        if (!browser) return;

        await withAbort(browser.close(), cleanup!.signal);

        browserClosed = true;
      }

      async function closeControl() {
        const retirement = cleanup!.signal;

        await retireDevelopmentServer(
          () => (reader ? withAbort(reader.cancel(), retirement) : undefined),
          async () => {
            if (ready) server ??= await withAbort(ready, retirement);
            if (!server) return;

            await withAbort(server.close(), retirement);

            closed = true;
          },
        );

        readerClosed = true;
      }

      await withFixtureCleanup(async () => {
        await withAbort(linkFrameworkPackages(root), signal);
        await withAbort(mkdir(dirname(route), { recursive: true }), signal);
        await withAbort(
          filesystemPromises.copyFile(join(fixture, "app.tsx"), join(root, "app.tsx")),
          signal,
        );
        await withAbort(
          filesystemPromises.copyFile(
            join(fixture, "src/routes/+loading.tsx"),
            join(root, "src/routes/+loading.tsx"),
          ),
          signal,
        );
        await withAbort(writeFile(route, pageSource("first")), signal);
        await withAbort(writeFile(join(root, "src/routes/+route.ts"), browserRouteSource), signal);
        const observed = observePublicWatches(root);

        watches = observed;

        const holdRouteNotifications = () => {
          observed.holdFileNotifications(route, () => {
            try {
              if (filesystem.readFileSync(route).equals(second)) {
                completedNotice.resolve();
                return true;
              }
            } catch (error) {
              noticeFailure ??= String(error);
            }

            return false;
          });
          snapshotHeld.resolve();
        };

        if (worker) {
          const token = crypto.randomUUID();

          gate = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            async fetch(request) {
              const owner = active;

              if (request.method !== "POST" || new URL(request.url).pathname !== "/" + token)
                return new Response(null, { status: 404 });

              const capture = (await request.json()) as {
                pid?: number;
                filename?: string;
                authored?: string;
                current?: string;
              };

              if (
                !armed ||
                held ||
                !owner?.signal ||
                owner !== active ||
                owner.signal.aborted ||
                capture.filename !== route ||
                capture.authored !== "" ||
                capture.current !== "" ||
                !Number.isInteger(capture.pid) ||
                capture.pid === process.pid ||
                capture.pid! <= 0
              )
                return new Response(null, { status: 409 });

              owner.sawEmpty = true;
              held = owner;
              holdRouteNotifications();
              await releaseSnapshot.promise;
              return new Response(null, { status: 204 });
            },
          });
          const rendezvous = new URL(token, gate.url).href;

          await withAbort(
            writeFile(
              join(root, "hesperia.config.ts"),
              [
                'export default { target: {version: 1, runtime: "browser", profile:"static"}, plugins: [{',
                '  name: "route-capture-gate",',
                "  async transformSource(input) {",
                "    if (input.filename !== " +
                  JSON.stringify(route) +
                  ' || input.authored !== "" || input.current !== "") return;',
                "    const answer = await fetch(" + JSON.stringify(rendezvous) + ", {",
                '      method: "POST", headers: { "content-type": "application/json" },',
                "      body: JSON.stringify({pid:process.pid,filename:input.filename,authored:input.authored,current:input.current}),",
                "      signal: AbortSignal.timeout(20000),",
                "    });",
                '    if (answer.status !== 204) throw new Error("Worker capture admission refused");',
                "  },",
                "}] };",
              ].join("\n"),
            ),
            signal,
          );
        } else {
          await withAbort(
            writeFile(
              join(root, "hesperia.config.json"),
              JSON.stringify({
                target: { version: 1, runtime: "browser", profile: "static" },
              }),
            ),
            signal,
          );
          const originalReadFile = filesystemPromises.readFile;

          readSpy = spyOn(filesystemPromises, "readFile").mockImplementation((async (
            ...args: Parameters<typeof filesystemPromises.readFile>
          ) => {
            const owner = active;
            const source: string | Buffer = await Reflect.apply(
              originalReadFile,
              filesystemPromises,
              args,
            );

            if (
              armed &&
              owner?.signal &&
              owner === active &&
              args[0] === route &&
              args[1] === "utf8" &&
              source === ""
            )
              owner.sawEmpty = true;

            return source;
          }) as typeof filesystemPromises.readFile);

          const originalSnapshot = API.prototype.updateSnapshot;

          snapshotSpy = spyOn(API.prototype, "updateSnapshot").mockImplementation(async function (
            this: API,
            ...args: Parameters<API["updateSnapshot"]>
          ) {
            const owner = active;
            const snapshot: Awaited<ReturnType<API["updateSnapshot"]>> = await Reflect.apply(
              originalSnapshot,
              this,
              args,
            );

            if (
              armed &&
              !held &&
              owner === active &&
              args[0]?.openProjects?.includes(join(root, ".hesperia", "check.tsconfig.json")) &&
              owner?.sawEmpty &&
              owner.signal &&
              !owner.signal.aborted
            ) {
              held = owner;
              holdRouteNotifications();
              await releaseSnapshot.promise;
            }

            return snapshot;
          });
        }

        async function observeAttempt<T>(
          projectRoot: string,
          ownerSignal: AbortSignal | undefined,
          run: () => Promise<T>,
        ): Promise<T> {
          expect(projectRoot).toBe(root);
          expect(active).toBeUndefined();
          const owner: Attempt = { signal: ownerSignal, sawEmpty: false };

          active = owner;

          try {
            return await run();
          } finally {
            active = undefined;
          }
        }

        const options = { port: 0, report: (message: string) => reports.push(message) };
        const start = worker ? workerServer.devProject : devProject;
        const client: typeof import("../../packages/tooling/dist/project-worker-client.js") =
          await import(new URL("project-worker-client.js", toolingEntry).href);

        if (managed) {
          if (worker) {
            const prepare = client.runDevelopmentProjectWorker;

            preparationSpy = spyOn(client, "runDevelopmentProjectWorker").mockImplementation(
              (...args: Parameters<typeof prepare>) =>
                observeAttempt(args[0], args[3], async () => {
                  const result = await prepare(...args);
                  const finalization = client.developmentBrowserWorkerFinalization(result);

                  if (result.kind !== "browser-worker-finalized" || !finalization)
                    throw new Error("Expected a finalized browser build from the project worker");

                  const prepared = finalization.preparedFrame.result;
                  const input = client.readDevelopmentWorkerBrowserPreparation(result.build);

                  expect(input?.requestId).toBe(args[1]);
                  expect(client.developmentWorkerSourceCapture(result.build)).toBeDefined();
                  expect(client.developmentWorkerUpdateCapture(result.build)?.capture).toEqual(
                    prepared.developmentUpdate,
                  );
                  await expect(
                    client.encodePreparedBuild(result.build, true, args[1], true, { ...prepared }),
                  ).rejects.toThrow(
                    "Browser build comparison lost its original worker preparation",
                  );
                  return result;
                }),
            );
          } else {
            const project = await import("../../packages/tooling/src/project.ts");
            const prepare = project.prepareDevelopmentProjectLocal;

            preparationSpy = spyOn(project, "prepareDevelopmentProjectLocal").mockImplementation(
              (...args: Parameters<typeof prepare>) =>
                observeAttempt(args[0], args[2], () => prepare(...args)),
            );
          }

          ready = start(root, options);
        } else {
          ready = start(root, options, (projectRoot, ownerSignal) =>
            observeAttempt(projectRoot, ownerSignal, () =>
              worker
                ? client.buildInProjectProcess(projectRoot, true, ownerSignal)
                : prepareBuildLocal(projectRoot, true, undefined, ownerSignal),
            ),
          );
        }

        server = await withAbort(ready, signal);
        const url = new URL("/nested", server.url);
        const endpoint = watchEndpoint(server.url);
        const connection = endpoint.searchParams.get("connection");

        if (connection === null) throw new Error("The development stream has no connection ID");

        const events = await fetch(endpoint, { signal });

        expect(events.status).toBe(200);
        reader = events.body!.getReader();
        const nextEvent = nextDevelopmentEvent(reader, signal);

        expect(await nextEvent()).toBe(": connected");

        const initial = decodeDevelopmentAuthorityEventTextV5(eventPayload(await nextEvent()));

        if (
          !initial ||
          typeof initial === "string" ||
          !("kind" in initial) ||
          initial.kind !== "resynchronize"
        )
          throw new Error("The development stream omitted its initial publication");

        expect(initial.connection).toBe(connection);
        const firstPublication = initial.current;

        const published = async () => {
          const response = await fetch(url, { headers: { accept: "text/html" }, signal });

          expect(response.status).toBe(200);
          return documentPublication(await response.text());
        };

        expect(await published()).toStrictEqual(firstPublication);
        armed = true;
        await withAbort(writeFile(route, ""), signal);
        await withAbort(snapshotHeld.promise, signal);
        expect(held).toBe(active);
        expect(held?.sawEmpty).toBe(true);
        expect(held?.signal?.aborted).toBe(false);
        expect((await readFile(route)).byteLength).toBe(0);
        expect(await published()).toStrictEqual(firstPublication);

        if (completeRoute) {
          await withAbort(writeFile(route, second), signal);
          expect((await withAbort(readFile(route), signal)).equals(second)).toBe(true);
          await withAbort(completedNotice.promise, signal);
        }

        expect(held).toBe(active);
        expect(held?.signal?.aborted).toBe(false);
        expect(await published()).toStrictEqual(firstPublication);
        releaseSnapshot.resolve();

        const payload = eventPayload(await nextEvent());
        const message: unknown = JSON.parse(payload);
        let expectedPublication = firstPublication;

        if (typeof message === "string") {
          expect(message.endsWith(routeDiagnostic)).toBe(true);
          expect(reports).toContain(message);
          actual = "route-diagnostic";
        } else {
          const reload = decodeDevelopmentAuthorityEventTextV5(payload);

          if (
            !reload ||
            typeof reload === "string" ||
            !("kind" in reload) ||
            reload.kind !== "reload-only"
          )
            throw new Error("The changed route did not produce a reload publication");

          expect(reload.connection).toBe(connection);
          expect(reload.base).toStrictEqual(firstPublication);
          expect(reload.candidate.epoch).toBe(firstPublication.epoch);
          expect(reload.candidate.sequence).toBe(firstPublication.sequence + 1);
          expect(reload.candidate.buildIdentity).not.toBe(firstPublication.buildIdentity);
          expectedPublication = reload.candidate;
          actual = "reload";
        }

        expect(actual).toBe(completeRoute ? "reload" : "route-diagnostic");
        expect(held?.signal?.aborted).toBe(false);
        expect(await published()).toStrictEqual(expectedPublication);
        browserStarted = chromium.launch(browserLaunchOptions("chromium"));
        browser = await withAbort(browserStarted, signal);
        const page = await withAbort(browser.newPage(), signal);
        const navigation = await withAbort(page.goto(url.href, { timeout: 10_000 }), signal);

        expect(navigation?.status()).toBe(200);
        expect(navigation?.url()).toBe(url.href);
        const documentBytes = await withAbort(navigation!.body(), signal);

        expect(documentPublication(documentBytes.toString())).toStrictEqual(expectedPublication);
        await withAbort(
          page.waitForFunction(
            (value) => document.querySelector("#version")?.textContent === value,
            completeRoute ? "second" : "first",
            { timeout: 10_000 },
          ),
          signal,
        );
        expect(page.url()).toBe(url.href);
        expect(await published()).toStrictEqual(expectedPublication);

        expect(noticeFailure).toBeUndefined();
        sampled = true;
      }, [
        () => releaseSnapshot.resolve(),
        () => {
          deadline.close();
          cleanup = createDeadline(15_000);
        },
        async () => {
          const results = await Promise.allSettled([closeBrowser(), closeControl()]);
          const errors: unknown[] = [];

          for (const result of results) {
            if (result.status === "rejected") errors.push(result.reason);
          }

          if (errors.length) throw new AggregateError(errors, "Browser or control cleanup failed");
        },
        () => {
          if (ready && !closed) throw new Error("Control closure was not verified");
          preparationSpy?.mockRestore();
          snapshotSpy?.mockRestore();
          readSpy?.mockRestore();
          watches?.restore();
        },
        async () => {
          if (gate) await withAbort(Promise.resolve(gate.stop(true)), cleanup!.signal);
        },
        async () => {
          if (
            !sampled ||
            !closed ||
            !readerClosed ||
            (browserStarted && !browserClosed) ||
            cleanup!.signal.aborted
          )
            throw new Error(`Control fixture retained after incomplete retirement: ${root}`);

          await withAbort(unlinkFrameworkPackages(root), cleanup!.signal);
          await withAbort(rm(root, { recursive: true, force: true }), cleanup!.signal);
        },
        () => cleanup?.close(),
      ]);
      expect(actual).toBe(completeRoute ? "reload" : "route-diagnostic");
    },
    90_000,
  );
}

test("a missing-watch report can close a real changed development build", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-real-report-close-"));

  const phase = createDeadline(150_000);
  let cleanup: ReturnType<typeof createDeadline> | undefined;
  let server: ProjectServer | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let readerTerminal:
    | Promise<{ readonly kind: "closed" } | { readonly kind: "errored"; readonly error: unknown }>
    | undefined;
  let matchedReaderError = false;
  let startupSucceeded = false;
  let closeSettled = false;
  let closeSucceeded = false;
  let closeObserved = false;
  let closing = false;
  let readerRetired = false;
  let bodyCompleted = false;
  let operationRejected = false;
  let streamSettledBeforeClose = false;
  let revisionSignal: AbortSignal | undefined;
  let signalWasLive = false;
  let signalAbortedDuringClose = false;
  const builds: {
    initial?: DevelopmentBuild;
    changed?: DevelopmentBuild;
  } = {};
  let shutdown: Promise<{ ok: true } | { ok: false; error: unknown }> | undefined;
  const pendingOperations = new Set<Promise<unknown>>();

  function track<T>(operation: Promise<T>): Promise<T> {
    pendingOperations.add(operation);
    void operation.then(
      () => pendingOperations.delete(operation),
      () => {
        pendingOperations.delete(operation);
        operationRejected = true;
      },
    );

    return operation;
  }

  const beginClose = () => {
    if (!server || shutdown) return;

    shutdown = server.close().then(
      () => {
        closeSettled = true;
        closeSucceeded = true;
        return { ok: true as const };
      },
      (error: unknown) => {
        closeSettled = true;
        return { ok: false as const, error };
      },
    );
  };

  const observeClose = async (signal: AbortSignal) => {
    beginClose();

    if (!shutdown || closeObserved) return;

    closeObserved = true;
    const result = await withAbort(shutdown, signal);

    if (!result.ok) throw result.error;
  };

  await withFixtureCleanup(async () => {
    await withAbort(track(linkFrameworkPackages(root)), phase.signal);
    await withAbort(track(mkdir(join(root, "src", "routes"), { recursive: true })), phase.signal);
    await withAbort(
      track(
        writeFile(
          join(root, "src", "routes", "+page.tsx"),
          "export default function Home() { return <main>Public file host</main>; }\n",
        ),
      ),
      phase.signal,
    );

    await withAbort(
      track(writeFile(join(root, "src", "routes", "+route.ts"), browserRouteSource)),
      phase.signal,
    );

    const canonicalRoot = await withAbort(track(filesystemPromises.realpath(root)), phase.signal);
    const app = join(root, "app.tsx");
    const replacement = join(root, "app.next");
    const trigger = join(root, "enable-watch");
    const parent = join(canonicalRoot, "dependency");
    const missing = join(parent, "later");
    const missingReport = `Development watch directory is missing: ${missing}; watching for its creation`;
    let reportReached!: () => void;
    const reported = new Promise<void>((resolve) => {
      reportReached = resolve;
    });
    const appSource = (value: string) =>
      `export default function App(props: { children: () => unknown }) { return <html><head></head><body><p>${value}</p>{props.children()}</body></html>; }\n`;

    await withAbort(track(mkdir(parent)), phase.signal);
    await withAbort(track(writeFile(app, appSource("initial"))), phase.signal);
    await withAbort(
      track(
        writeFile(
          join(root, "hesperia.config.ts"),
          `import { existsSync } from "node:fs";
import { defineConfig } from "@hesperia/tooling";
const trigger = ${JSON.stringify(trigger)};
const missing = ${JSON.stringify(missing)};
export default defineConfig({ target: { version: 1, runtime: "browser", profile: "static" }, plugins: [{ name: "real-report-close", analyzeProject() { return { watch: existsSync(trigger) ? [{ kind: "directory", dir: missing }] : [] }; } }] });
`,
        ),
      ),
      phase.signal,
    );

    const tooling = await import("@hesperia/tooling");
    const starting = track(
      workerServer
        .devProject(
          root,
          {
            port: 0,
            report: (message) => {
              if (message !== missingReport || !server || shutdown) return;

              signalWasLive = revisionSignal !== undefined && !revisionSignal.aborted;
              closing = true;
              beginClose();
              signalAbortedDuringClose = revisionSignal?.aborted === true;
              reportReached();
            },
          },
          async (project, signal) => {
            const build = await track(tooling.prepareBuild(project, true));

            if (!builds.initial) builds.initial = build;

            if (build.watch?.some((item) => item.kind === "directory" && item.dir === missing)) {
              builds.changed = build;
              revisionSignal = signal;
            }

            return build;
          },
        )
        .then((started) => {
          startupSucceeded = true;
          server = started;
          return started;
        }),
    );

    server = await withAbort(starting, phase.signal);
    const initial = await withAbort(
      track(fetch(server.url, { signal: phase.signal, headers: { accept: "text/html" } })),
      phase.signal,
    );

    expect(initial.status).toBe(200);
    await withAbort(track(initial.arrayBuffer()), phase.signal);

    const events = await withAbort(
      track(fetch(watchEndpoint(server.url), { signal: phase.signal })),
      phase.signal,
    );

    expect(events.status).toBe(200);

    reader = events.body!.getReader();
    readerTerminal = reader.closed.then(
      () => ({ kind: "closed" as const }),
      (error: unknown) => ({ kind: "errored" as const, error }),
    );
    const nextEvent = nextDevelopmentEvent(reader, phase.signal);

    await track(expectInitialWatchEvents(nextEvent));

    const pendingStream = track(
      nextEvent().then(
        (event) => {
          if (!closing) streamSettledBeforeClose = true;

          return { event };
        },
        (error: unknown) => {
          if (!closing) streamSettledBeforeClose = true;

          return { error };
        },
      ),
    );

    await withAbort(track(writeFile(trigger, "enabled")), phase.signal);
    await withAbort(track(writeFile(replacement, appSource("changed"))), phase.signal);
    await withAbort(track(rename(replacement, app)), phase.signal);
    await withAbort(reported, phase.signal);

    const initialBuild = builds.initial;
    const changedBuild = builds.changed;

    expect(initialBuild).toBeDefined();
    expect(changedBuild).toBeDefined();

    if (!initialBuild || !changedBuild) throw new Error("Real build evidence was not retained");

    expect(JSON.stringify(changedBuild.hosting.assets)).not.toBe(
      JSON.stringify(initialBuild.hosting.assets),
    );
    expect(signalWasLive).toBe(true);
    expect(signalAbortedDuringClose).toBe(true);

    await observeClose(phase.signal);
    const finalEvent = await withAbort(pendingStream, phase.signal);

    expect(streamSettledBeforeClose).toBe(false);
    expect("error" in finalEvent).toBe(true);

    if (!readerTerminal || !("error" in finalEvent))
      throw new Error("Development event reader has no observed terminal error");

    const terminal = await withAbort(track(readerTerminal), phase.signal);

    if (terminal.kind === "errored") {
      if (!Object.is(terminal.error, finalEvent.error))
        throw new AggregateError(
          [finalEvent.error, terminal.error],
          "Development event and reader terminal errors differ",
        );

      matchedReaderError = true;
    }

    if (phase.signal.aborted) throw phase.signal.reason;

    const stopped = await withAbort(
      track(
        fetch(server.url, { signal: phase.signal }).then(
          () => false,
          () => true,
        ),
      ),
      phase.signal,
    );

    if (phase.signal.aborted) throw phase.signal.reason;

    expect(stopped).toBe(true);
    bodyCompleted = true;
  }, [
    () => {
      phase.close();
      cleanup = createDeadline(15_000);
    },
    () => observeClose(cleanup!.signal),
    async () => {
      if (!reader) return;

      if (!matchedReaderError) await withAbort(track(reader.cancel()), cleanup!.signal);

      reader.releaseLock();
      readerRetired = true;
    },
    async () => {
      if (
        !bodyCompleted ||
        !startupSucceeded ||
        !closeSettled ||
        !closeSucceeded ||
        !readerRetired ||
        phase.signal.aborted ||
        cleanup!.signal.aborted ||
        operationRejected ||
        pendingOperations.size > 0
      )
        throw new Error(`Report-close fixture retained after failure or unsettled work: ${root}`);

      await withAbort(track(unlinkFrameworkPackages(root)), cleanup!.signal);

      if (cleanup!.signal.aborted || operationRejected || pendingOperations.size > 0)
        throw new Error(`Report-close fixture retained after incomplete unlink: ${root}`);

      cleanup!.close();
      await rm(root, { recursive: true, force: true });
    },
    () => cleanup?.close(),
  ]);
}, 240_000);

test("public dependency replacement and rollback use the existing native watcher boundary", async () => {
  const root = await createProjectRoot("hesperia-public-watch-order-", "json");
  const publicRoot = join(root, "public");
  const directories = Object.fromEntries(
    ["a", "b", "aa-addition", "zz-addition", "failed-one", "failed-two", "held-failure"].map(
      (name) => [name, join(root, name)],
    ),
  );
  const bytes = (value: string) => new TextEncoder().encode(value);
  const initial = bytes("same bytes");
  const changed = bytes("B changed");
  const recovered = bytes("registration recovered");
  const repaired = bytes("missing target repaired");
  const final = bytes("current root-file target");
  const alias = join(publicRoot, "live.bin");
  const rootFile = join(root, "root-target.bin");

  await mkdir(publicRoot);

  for (const directory of Object.values(directories)) await mkdir(directory);

  for (const name of ["a", "b", "aa-addition", "zz-addition"])
    await writeFile(join(directories[name]!, "live.bin"), initial);

  await writeFile(rootFile, final);

  await symlink(join(directories.a!, "live.bin"), alias, "file");

  const watches = observePublicWatches(root);

  watches.holdNotifications(publicRoot, rootFile, ...Object.values(directories));
  const heldFailureStarted = completion();
  const releaseFailure = completion();
  const obsoleteAborted = completion();
  const reports: string[] = [];
  const reportWaiters: { after: number; match(message: string): boolean; resolve(): void }[] = [];
  let preparations = 0;
  let holdFailure = false;
  let server: ProjectServer | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const deadline = createDeadline(210_000);
  const signal = deadline.signal;

  const nextReport = (after: number, match: (message: string) => boolean): Promise<void> =>
    withAbort(
      reports.slice(after).some(match)
        ? Promise.resolve()
        : new Promise<void>((resolve) => reportWaiters.push({ after, match, resolve })),
      signal,
    );

  const index = roots.indexOf(root);

  if (index < 0) throw new Error(`Missing public watcher fixture: ${root}`);

  roots.splice(index, 1);

  async function exercise() {
    server = await devProject(
      root,
      {
        port: 0,
        report(message) {
          reports.push(message);

          for (const waiter of reportWaiters)
            if (reports.length > waiter.after && waiter.match(message)) waiter.resolve();
        },
      },
      async (project, attemptSignal) => {
        preparations++;
        const held = holdFailure;

        holdFailure = false;

        if (held) attemptSignal?.addEventListener("abort", obsoleteAborted.resolve, { once: true });

        try {
          return await prepareBuild(project, true);
        } catch (error) {
          if (held) {
            heldFailureStarted.resolve();

            await releaseFailure.promise;
          }

          throw error;
        }
      },
    );
    logServerLifecycle("public-watch-order", server, "open");
    reader = (await fetch(watchEndpoint(server.url), { signal })).body!.getReader();
    const nextEvent = nextDevelopmentEvent(reader, signal);

    await expectInitialWatchEvents(nextEvent);

    const liveURL = new URL("/live.bin", server.url);
    const oldWatch = watches.registration(directories.a!);
    const beforeRetarget = watches.records.length;

    await unlink(alias);

    await symlink(join(directories.b!, "live.bin"), alias, "file");

    watches.registration(publicRoot).notify("live.bin");

    const currentWatch = await withAbort(watches.waitFor(directories.b!, beforeRetarget), signal);

    expect(oldWatch.closed).toBe(true);

    expect([
      ...new Uint8Array(await (await fetch(liveURL, { signal })).arrayBuffer()),
    ]).toStrictEqual([...initial]);

    const beforeOldNotification = preparations;

    await writeFile(join(directories.a!, "live.bin"), bytes("obsolete A"));

    oldWatch.notify("live.bin");

    watches.registration(root).notify("a");

    expect(preparations).toBe(beforeOldNotification);

    await writeFile(join(directories.b!, "live.bin"), changed);

    currentWatch.notify(null);

    await waitForPublicBytes(nextEvent, liveURL, changed, signal);

    const beforeUnrelated = preparations;
    const afterUnrelated = bytes("B after unrelated notification");

    await writeFile(join(directories.b!, "live.bin"), afterUnrelated);

    watches.registration(directories.b!).notify("unrelated.bin");

    expect(preparations).toBe(beforeUnrelated);

    watches.registration(directories.b!).notify("live.bin");

    await waitForPublicBytes(nextEvent, liveURL, afterUnrelated, signal);

    const gapDirectory = join(root, "read-watch-gap");
    const gapTarget = join(gapDirectory, "live.bin");
    const gapCaptured = bytes("captured before registration");
    const gapLatest = bytes("changed before registration");
    const beforeGap = watches.records.length;
    let changedBeforeRegistration = false;

    await mkdir(gapDirectory);

    await writeFile(gapTarget, gapCaptured);

    watches.holdNotifications(gapDirectory);
    watches.beforeRegistration(gapDirectory, () => {
      filesystem.writeFileSync(gapTarget, gapLatest);

      changedBeforeRegistration = true;
    });

    await unlink(alias);

    await symlink(gapTarget, alias, "file");

    watches.registration(publicRoot).notify("live.bin");

    await withAbort(watches.waitFor(gapDirectory, beforeGap), signal);

    expect(changedBeforeRegistration).toBe(true);

    await waitForPublicBytes(nextEvent, liveURL, gapLatest, signal);

    const sharedLatest = bytes("root target changed before binding");
    const sharedRootWatch = watches.registration(root);
    const beforeSharedTarget = watches.records.length;
    let changedBeforeBinding = false;

    watches.afterRead(rootFile, () => {
      filesystem.writeFileSync(rootFile, sharedLatest);

      changedBeforeBinding = true;
    });

    await unlink(alias);

    await symlink(rootFile, alias, "file");

    watches.registration(publicRoot).notify("live.bin");

    await waitForPublicBytes(nextEvent, liveURL, sharedLatest, signal);

    expect(changedBeforeBinding).toBe(true);

    expect(watches.registration(root)).toBe(sharedRootWatch);

    expect(
      watches.records
        .slice(beforeSharedTarget)
        .some((record) => record.directory === sharedRootWatch.directory),
    ).toBe(false);

    await writeFile(rootFile, final);

    await unlink(alias);

    await symlink(join(directories.b!, "live.bin"), alias, "file");

    watches.registration(publicRoot).notify("live.bin");

    await waitForPublicBytes(nextEvent, liveURL, afterUnrelated, signal);

    const beforeAdditions = watches.records.length;
    const oldRegistrations = watches.records.filter((record) => !record.closed);
    const reportsBeforeRollback = reports.length;
    const directoryLinkType = process.platform === "win32" ? "junction" : "dir";

    await symlink(directories["aa-addition"]!, join(publicRoot, "0-left"), directoryLinkType);

    await symlink(directories["zz-addition"]!, join(publicRoot, "1-right"), directoryLinkType);

    watches.failAt(directories["zz-addition"]!);
    watches.notifyDuringRegistration(directories["aa-addition"]!);
    watches.registration(publicRoot).notify("0-left");

    await nextReport(reportsBeforeRollback, (message) =>
      message.includes("Controlled Q10 watch registration failure"),
    );

    const openedAdditions = watches.records.slice(beforeAdditions);

    expect(openedAdditions.length).toBeGreaterThan(0);

    expect(openedAdditions.every((record) => record.closed)).toBe(true);

    expect(oldRegistrations.every((record) => !record.closed)).toBe(true);

    const beforeRetiredAdditions = preparations;

    for (const record of openedAdditions) record.notify(null);

    expect(preparations).toBe(beforeRetiredAdditions);

    expect([
      ...new Uint8Array(await (await fetch(liveURL, { signal })).arrayBuffer()),
    ]).toStrictEqual([...afterUnrelated]);

    expect(
      (
        await fetch(new URL("/0-left/live.bin", server.url), {
          headers: { accept: "application/octet-stream" },
          signal,
        })
      ).status,
    ).toBe(404);

    watches.failAt();

    await unlink(join(publicRoot, "0-left"));

    await unlink(join(publicRoot, "1-right"));

    await writeFile(join(directories.b!, "live.bin"), recovered);

    watches.registration(directories.b!).notify("live.bin");

    await waitForPublicBytes(nextEvent, liveURL, recovered, signal);

    const beforeFirstFailure = watches.records.length;
    const reportsBeforeFirstFailure = reports.length;
    const preparationsBeforeFirstFailure = preparations;

    await unlink(alias);

    await symlink(
      join(directories["failed-one"]!, "nested", "deeper", "missing.bin"),
      alias,
      "file",
    );

    watches.registration(publicRoot).notify("live.bin");

    const firstFailureWatch = await withAbort(
      watches.waitFor(directories["failed-one"]!, beforeFirstFailure),
      signal,
    );

    await nextReport(reportsBeforeFirstFailure + 1, (message) => message.includes("public source"));

    expect(preparations - preparationsBeforeFirstFailure).toBe(2);

    const beforeSecondFailure = watches.records.length;

    await unlink(alias);

    await symlink(join(directories["failed-two"]!, "missing.bin"), alias, "file");

    watches.registration(publicRoot).notify("live.bin");

    const secondFailureWatch = await withAbort(
      watches.waitFor(directories["failed-two"]!, beforeSecondFailure),
      signal,
    );

    expect(firstFailureWatch.closed).toBe(true);

    const beforeObsoleteFailure = preparations;

    firstFailureWatch.notify("missing.bin");

    watches.registration(root).notify("failed-one");

    expect(preparations).toBe(beforeObsoleteFailure);

    expect([
      ...new Uint8Array(await (await fetch(liveURL, { signal })).arrayBuffer()),
    ]).toStrictEqual([...recovered]);

    await writeFile(join(directories["failed-two"]!, "missing.bin"), repaired);

    secondFailureWatch.notify("missing.bin");

    await waitForPublicBytes(nextEvent, liveURL, repaired, signal);

    const beforeStaleFailure = watches.records.length;

    holdFailure = true;

    await unlink(alias);

    await symlink(join(directories["held-failure"]!, "missing.bin"), alias, "file");

    watches.registration(publicRoot).notify("live.bin");

    await withAbort(heldFailureStarted.promise, signal);

    await unlink(alias);

    await symlink(rootFile, alias, "file");

    watches.registration(publicRoot).notify("live.bin");

    await withAbort(obsoleteAborted.promise, signal);

    releaseFailure.resolve();

    await waitForPublicBytes(nextEvent, liveURL, final, signal);

    expect(
      watches.records
        .slice(beforeStaleFailure)
        .some(
          (record) =>
            record.directory === String(filesystem.realpathSync(directories["held-failure"]!)),
        ),
    ).toBe(false);

    const finalChanged = bytes("root-file changed");

    await writeFile(rootFile, finalChanged);

    watches.registration(root).notify("root-target.bin");

    await waitForPublicBytes(nextEvent, liveURL, finalChanged, signal);
  }

  let retired = false;

  async function retire() {
    releaseFailure.resolve();
    deadline.close();

    if (!server) throw new Error(`Public watcher startup unconfirmed: ${root}`);

    const active = server;
    const cleanup = createDeadline(240_000 - 210_000, "Public watcher cleanup timed out");

    try {
      await retireDevelopmentServer(
        () => (reader ? withAbort(reader.cancel(), cleanup.signal) : undefined),
        () => withAbort(closeServer("public-watch-order", active), cleanup.signal),
      );

      retired = true;
    } finally {
      cleanup.close();
    }
  }

  async function remove() {
    if (!retired) return;

    await unlinkFrameworkPackages(root);

    await rm(root, { recursive: true, force: true });
  }

  await withFixtureCleanup(exercise, [retire, () => watches.restore(), remove]);
}, 240_000);
