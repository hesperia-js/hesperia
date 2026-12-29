import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { decodeResumeGraph, type ResumeGraph } from "hesperia/runtime";
import { createBunHostServer } from "../../packages/hosting/src/adapters/bun.ts";
import { createTargetedHost, readTargetedBuild } from "../../packages/hosting/src/index.ts";
import { ProjectError, prepareBuild, writeBuild } from "../../packages/tooling/src/project.ts";

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

interface ApiRequestGate {
  readonly request: Request;
  readonly sequence: number;
  readonly released: boolean;
  release(): void;
}

interface ApiGateServer {
  readonly origin: string;
  holdNext(
    resource: "a" | "b" | "feed",
    key: string,
    side: "server" | "browser",
    count?: number,
  ): void;
  waitForRequest(
    resource: "a" | "b" | "feed",
    key: string,
    side: "server" | "browser",
  ): Promise<ApiRequestGate>;
  countRequests(resource: "a" | "b" | "feed", key: string, side: "server" | "browser"): number;
  lastRequestSequence(): number;
  releaseAll(): void;
  close(): Promise<void>;
}

interface DriverEvent {
  readonly kind: string;
  readonly [key: string]: unknown;
}

interface BrowserDriver {
  readonly child: Bun.PipedSubprocess;
  readonly stderr: Promise<string>;
  nextEvent(): Promise<DriverEvent>;
  sendCommand(command: string): Promise<void>;
}

function withFailureDeadline<T>(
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
  capture: Awaited<ReturnType<typeof readTargetedBuild>>,
): capture is Exclude<
  Awaited<ReturnType<typeof readTargetedBuild>>,
  { readonly control: { readonly version: 1 } }
> {
  return capture.control.version === 3;
}

const applicationFixture = join(
  import.meta.dir,
  "fixtures/applications/progressive-application-routing",
);
const applicationFiles = [
  "hesperia.config.ts",
  "tsconfig.json",
  "app.tsx",
  "api.ts",
  "api-base.ts",
  "src/routes/+route.ts",
  "src/routes/shared/+page.tsx",
  "src/routes/pending/[id]/+layout.tsx",
  "src/routes/pending/[id]/+route.ts",
  "src/routes/pending/[id]/+page.tsx",
  "src/routes/pending/[id]/+loading.tsx",
  "src/routes/layout-pending/[id]/+layout.tsx",
  "src/routes/layout-pending/[id]/+page.tsx",
  "src/routes/layout-pending/[id]/+loading.tsx",
] as const;

test("progressive routing preserves sibling identity, layout ranges across reset, and pending Page inputs", async () => {
  const projectParent = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(projectParent, { recursive: true });

  const root = await mkdtemp(join(projectParent, "progressive-application-routing-"));
  const api = createApiGateServer();
  let nativeServer: Awaited<ReturnType<typeof createBunHostServer>> | undefined;
  let driver: BrowserDriver | undefined;

  api.holdNext("a", "shared-a", "server");
  api.holdNext("b", "shared-b", "server");
  api.holdNext("a", "loading-observer", "browser", 2);
  api.holdNext("a", "shared-a", "browser", 2);

  let failure: { readonly value: unknown } | undefined;

  try {
    for (const filename of applicationFiles) {
      const target = join(root, filename);

      await mkdir(resolve(target, ".."), { recursive: true });

      await copyFile(join(applicationFixture, filename), target);
    }

    const routeRootBefore = [
      '  if (url.pathname === "/pending/route-42") {',
      "    routeLoadRequests.add(request);",
      "",
      '    await waitForRouteDataGate("a", "guard-load-root", request);',
      "",
      "    return undefined;",
      "  }",
    ].join("\n");
    const routeRootAfter = [
      '  if (url.pathname === "/pending/route-42") {',
      "    routeLoadRequests.add(request);",
      "",
      '    const refreshing = url.searchParams.get("term") === "refresh";',
      "    await waitForRouteDataGate(",
      '      "a",',
      '      refreshing ? "route-42-refresh-root" : "guard-load-root",',
      "      request,",
      "    );",
      "",
      "    if (!refreshing) return undefined;",
      "    return sharedRouteValue;",
      "  }",
    ].join("\n");
    const routeChildBefore = [
      '  if (params.id === "route-42") {',
      "    if (!hasRecordedRouteLoadRequest(request))",
      "      throw new Error(",
      '        "The root and child route loaders did not receive the same Request reference",',
      "      );",
      "",
      '    await waitForRouteDataGate("b", "guard-load-child", request);',
      "",
      "    return undefined;",
      "  }",
    ].join("\n");
    const routeChildAfter = [
      '  if (params.id === "route-42") {',
      "    if (!hasRecordedRouteLoadRequest(request))",
      "      throw new Error(",
      '        "The root and child route loaders did not receive the same Request reference",',
      "      );",
      "",
      '    const refreshing = new URL(request.url).searchParams.get("term") === "refresh";',
      "    await waitForRouteDataGate(",
      '      "b",',
      '      refreshing ? "route-42-refresh-own" : "guard-load-child",',
      "      request,",
      "    );",
      "",
      "    if (!refreshing) return undefined;",
      "",
      "    return {",
      '      marker: "route-42-own",',
      '      unused: "route-42-own-unused",',
      "      undefinedMember: undefined,",
      "      shared: sharedRouteValue,",
      "    };",
      "  }",
    ].join("\n");
    const route42RootFilename = join(root, "src/routes/+route.ts");
    const route42RootOriginal = await readFile(route42RootFilename, "utf8");
    const route42RootSource = route42RootOriginal.replace(routeRootBefore, routeRootAfter);

    if (route42RootSource === route42RootOriginal)
      throw new Error("The route-42 root loader has no complete-data proof insertion point");

    await writeFile(route42RootFilename, route42RootSource);

    const route42ChildFilename = join(root, "src/routes/pending/[id]/+route.ts");
    const route42ChildOriginal = await readFile(route42ChildFilename, "utf8");
    const route42ChildSource = route42ChildOriginal.replace(routeChildBefore, routeChildAfter);

    if (route42ChildSource === route42ChildOriginal)
      throw new Error("The route-42 child loader has no whole-undefined proof insertion point");

    await writeFile(route42ChildFilename, route42ChildSource);

    const route42PageFilename = join(root, "src/routes/pending/[id]/+page.tsx");
    const route42PageOriginal = await readFile(route42PageFilename, "utf8");
    let route42PageSource = route42PageOriginal;

    if (!route42PageSource.includes('import * as client from "hesperia/client";'))
      route42PageSource = route42PageSource.replace(
        'import type { Page } from "hesperia";',
        'import type { Page } from "hesperia";' +
          String.fromCharCode(10) +
          'import * as client from "hesperia/client";',
      );

    route42PageSource = route42PageSource.replace(
      '  const ownRouteDataReader = props.routeData["/pending/[id]"];',
      '  const ownRouteDataReader = props.routeData["/pending/[id]"];' +
        String.fromCharCode(10) +
        "  const localState = client.state(0);",
    );
    route42PageSource = route42PageSource.replace(
      '      {routeId === "route-data" ? (',
      '      {(routeId === "route-data" || routeId === "route-42") ? (',
    );
    route42PageSource = route42PageSource.replace(
      '          <button id="read-route-data" on:click={readRouteData}>\n            Read route data\n          </button>\n          <output id="route-data-observation" data-checked="false" />',
      '          <button id="read-route-data" on:click={readRouteData}>\n            Read route data\n          </button>\n          <button\n            id="route-data-local-state"\n            on:click={() => localState.update((current) => current + 1)}\n          >\n            {localState()}\n          </button>\n          <output id="route-data-observation" data-checked="false" />',
    );

    if (
      route42PageSource === route42PageOriginal ||
      !route42PageSource.includes("client.state(0)") ||
      !route42PageSource.includes('routeId === "route-42"') ||
      !route42PageSource.includes("route-data-local-state")
    )
      throw new Error("The route-42 Page has no local-state and routeData proof controls");

    await writeFile(route42PageFilename, route42PageSource);

    const route42LayoutFilename = join(root, "src/routes/pending/[id]/+layout.tsx");
    const route42LayoutOriginal = await readFile(route42LayoutFilename, "utf8");
    const route42LayoutSource = route42LayoutOriginal.replace(
      '      {props.params.id === "route-data" ? (',
      '      {(props.params.id === "route-data" || props.params.id === "route-42") ? (',
    );

    if (route42LayoutSource === route42LayoutOriginal)
      throw new Error("The route-42 layout has no routeData reader insertion point");

    await writeFile(route42LayoutFilename, route42LayoutSource);
    const cacheRouteDirectory = join(root, "src/routes/cached/[id]");

    await mkdir(cacheRouteDirectory, { recursive: true });

    for (const filename of ["+route.ts", "+page.tsx", "+layout.tsx", "+loading.tsx"]) {
      const original = await readFile(
        join(applicationFixture, "src/routes/pending/[id]", filename),
        "utf8",
      );
      let source = original.replaceAll("/pending/[id]", "/cached/[id]");

      if (filename === "+route.ts")
        source = source
          .replace(
            '    "x-route-child": "pending",',
            '    "x-route-child": "pending",\n    "cache-control": "public,max-age=600",\n    "vary": "Accept-Language",',
          )
          .replace(
            '    marker: "route-data-own",',
            '    marker: "route-data-own-" + new URL(request.url).searchParams.get("cacheKey"),',
          );

      await writeFile(join(cacheRouteDirectory, filename), source);
    }

    const cacheRootFilename = join(root, "src/routes/+route.ts");
    const cacheRootOriginal = await readFile(cacheRootFilename, "utf8");
    const cacheRootSource = cacheRootOriginal.replace(
      '  if (url.pathname !== "/pending/route-data") return undefined;',
      '  if (url.pathname !== "/pending/route-data" && url.pathname !== "/cached/route-data") return undefined;',
    );

    if (cacheRootSource === cacheRootOriginal)
      throw new Error("The route-data cache fixture has no root loader insertion point");

    await writeFile(cacheRootFilename, cacheRootSource);

    await writeFile(
      join(root, "api-base.ts"),
      `export const apiOrigin = ${JSON.stringify(api.origin)};\n`,
    );

    const build = await prepareBuild(root).catch((cause: unknown) => {
      if (cause instanceof ProjectError)
        throw new Error(JSON.stringify(cause.diagnostics, null, 2), { cause });

      throw cause;
    });

    const buildDirectory = await writeBuild(root, build);
    const capture = await readTargetedBuild(buildDirectory);

    if (!isInProcessTargetedCapture(capture) || capture.control.kind !== "server")
      throw new TypeError("The progressive fixture requires a captured native server build");

    const resource = await createTargetedHost(capture);

    if (resource.kind !== "server")
      throw new TypeError("The native fixture requires a server host");

    nativeServer = await createBunHostServer(resource, {
      hostname: "127.0.0.1",
      port: 0,
    });

    const progressiveLimitFault = {
      name: "RenderFault",
      kind: "server-progressive-limit",
      message: "A progressive boundary frame or control output exceeded its resolved byte limit",
    };
    const templateTextContentFault = {
      name: "RenderFault",
      kind: "server-output",
      message:
        "A nonempty template.textContent write creates ordinary childNodes " +
        "that cannot roundtrip through template.content serialization",
    };
    const templateServerCases = [
      { name: "text-under-limit", fault: undefined },
      { name: "text-over-limit", fault: progressiveLimitFault },
      { name: "bytes-under-limit", fault: undefined },
      { name: "bytes-over-limit", fault: progressiveLimitFault },
      { name: "content-empty", fault: undefined },
      { name: "content-null", fault: undefined },
      { name: "content-nonempty", fault: templateTextContentFault },
      { name: "content-dynamic-nonempty", fault: templateTextContentFault },
    ] as const;

    for (const sample of templateServerCases) {
      const key = "native-template-proof-" + sample.name;

      api.holdNext("a", key, "server");

      const pendingResponse = resource.host.handle(
        new Request(new URL("/shared?phase=" + key, nativeServer.server.url)),
      );
      const terminal = await withFailureDeadline(
        api.waitForRequest("a", key, "server"),
        "The template proof did not reach its real server query gate: " + sample.name,
      );
      const response = await withFailureDeadline(
        pendingResponse,
        "The template proof did not publish its progressive shell: " + sample.name,
      );

      if (!response) throw new Error("The captured host did not handle the template proof request");

      expect(response.status).toBe(200);
      expect(api.countRequests("a", key, "server")).toBe(1);

      if (sample.fault) {
        const body = response.text();
        const rejected = body.then(
          () => {
            throw new Error(
              "The template region body resolved instead of rejecting: " + sample.name,
            );
          },
          (cause: unknown) => {
            expect(cause).toMatchObject(sample.fault);
          },
        );

        terminal.release();

        await withFailureDeadline(
          rejected,
          "The actual template region body did not reject for its expected fault: " + sample.name,
        );
      } else {
        const body = response.text();

        terminal.release();

        const html = await withFailureDeadline(
          body,
          "The under-limit template response did not finish: " + sample.name,
        );

        expect(html).toContain('id="native-template-proof"');

        if (sample.name === "text-under-limit")
          expect(html.includes("x".repeat(65_536))).toBe(true);
        else if (sample.name === "bytes-under-limit")
          expect(html.includes('data-budget="' + "x".repeat(131_072) + '"')).toBe(true);
        else expect(html).toContain("template proof child");
      }
    }

    api.holdNext("a", "guard-load-root", "server");
    api.holdNext("b", "guard-load-child", "server");
    const guardedRequest = fetch(
      new URL("/pending/route-42?term=retained", nativeServer.server.url),
    );
    const rootGuardLoad = await withFailureDeadline(
      api.waitForRequest("a", "guard-load-root", "server"),
      "The guarded route's root load did not reach its native Request gate",
    );

    expect(api.countRequests("b", "guard-load-child", "server")).toBe(0);
    rootGuardLoad.release();

    const childGuardLoad = await withFailureDeadline(
      api.waitForRequest("b", "guard-load-child", "server"),
      "The guarded route's child load did not follow the root load",
    );

    expect(childGuardLoad.sequence).toBeGreaterThan(rootGuardLoad.sequence);
    childGuardLoad.release();

    const guardedResponse = await withFailureDeadline(
      guardedRequest,
      "The guarded route's native Request did not complete",
    );

    expect(guardedResponse.status).toBe(200);
    expect(guardedResponse.headers.get("x-route-root")).toBe("root");
    expect(guardedResponse.headers.get("x-route-child")).toBe("pending");
    await withFailureDeadline(
      guardedResponse.text(),
      "The guarded route's native response body did not finish",
    );
    expect(api.countRequests("a", "guard-load-root", "server")).toBe(1);
    expect(api.countRequests("b", "guard-load-child", "server")).toBe(1);
    expect(api.countRequests("a", "guard-load-root", "browser")).toBe(0);
    expect(api.countRequests("b", "guard-load-child", "browser")).toBe(0);

    driver = startBrowserDriver(nativeServer.server.url.href);

    const shell = await driver.nextEvent();

    expect(shell.kind).toBe("shared-shell");

    const [serverA, serverB, initialBrowserObserver] = await Promise.all([
      waitForRequestOrDriverExit(api, driver, "a", "shared-a", "server"),
      waitForRequestOrDriverExit(api, driver, "b", "shared-b", "server"),
      waitForRequestOrDriverExit(api, driver, "a", "loading-observer", "browser"),
    ]);

    expect(new URL(serverA.request.url).pathname).toBe("/api/progressive/a/shared-a");
    expect(new URL(serverB.request.url).pathname).toBe("/api/progressive/b/shared-b");
    expect(new URL(initialBrowserObserver.request.url).searchParams.get("side")).toBe("browser");

    const beforeResetSequence = api.lastRequestSequence();

    await driver.sendCommand("reset-shared-a");

    const reset = await driver.nextEvent();

    expect(reset.kind).toBe("shared-reset");

    initialBrowserObserver.release();

    const browserObserverRefresh = await waitForRequestAfter(
      api,
      driver,
      "a",
      "loading-observer",
      "browser",
      beforeResetSequence,
    );

    expect(browserObserverRefresh.sequence).toBeGreaterThan(beforeResetSequence);
    expect(new URL(browserObserverRefresh.request.url).pathname).toBe(
      "/api/progressive/a/loading-observer",
    );

    serverA.release();

    const sharedADefinition = await driver.nextEvent();

    expect(sharedADefinition.kind).toBe("shared-a-definition-delivered");
    expect(typeof sharedADefinition.responseIdentity).toBe("string");
    expect(sharedADefinition.regionHasServerValue).toBe(true);
    expect(typeof sharedADefinition.sharedDefinitionId).toBe("number");
    expect(sharedADefinition.responseIdentity).toBe(sharedADefinition.commitResponseIdentity);
    expect(sharedADefinition.sequence).toBe(sharedADefinition.commitSequence);
    expect(sharedADefinition.boundaryKey).toBe(sharedADefinition.regionKey);
    expect(serverB.released).toBe(false);

    await driver.sendCommand("release-shared-b");
    serverB.release();

    const oldTerminals = await driver.nextEvent();

    expect(oldTerminals.kind).toBe("shared-old-terminals");
    expect(oldTerminals.resultB).toContain("server:shared-b");
    expect(oldTerminals.resultB).toContain("shared-O");
    expect(oldTerminals.oldServerAPublished).toBe(false);
    expect(oldTerminals.aRegionHasServerValue).toBe(true);
    expect(oldTerminals.aRegionHasSharedMarker).toBe(true);
    expect(oldTerminals.bRegionHasServerValue).toBe(true);
    expect(typeof oldTerminals.aSequence).toBe("number");
    expect(typeof oldTerminals.bSequence).toBe("number");
    expect(oldTerminals.aSequence as number).toBeLessThan(oldTerminals.bSequence as number);
    expect(oldTerminals.sharedDefinitionStartsInA).toBe(true);
    expect(oldTerminals.bReferencesAdefinition).toBe(true);
    expect(oldTerminals.bRedefinesSharedValue).toBe(false);
    expect(oldTerminals.wireCompleteFramePresent).toBe(true);

    browserObserverRefresh.release();

    const browserRecovery = await waitForRequestAfter(
      api,
      driver,
      "a",
      "shared-a",
      "browser",
      beforeResetSequence,
    );

    expect(browserRecovery.sequence).toBeGreaterThan(beforeResetSequence);
    expect(new URL(browserRecovery.request.url).searchParams.get("side")).toBe("browser");
    expect(new URL(browserRecovery.request.url).pathname).toBe("/api/progressive/a/shared-a");

    browserRecovery.release();
    await driver.sendCommand("release-browser-recovery");

    const recovered = await driver.nextEvent();

    expect(recovered.kind).toBe("shared-recovered");
    expect(recovered.resultA).toContain("browser:shared-a");
    expect(recovered.resultA).toContain("shared-O");
    expect(recovered.resultB).toContain("server:shared-b");
    expect(recovered.resultB).toContain("shared-O");
    expect(recovered.oldServerAPublishedThroughRecovery).toBe(false);

    api.holdNext("a", "sibling-a", "server");
    api.holdNext("b", "sibling-b", "server");
    api.holdNext("a", "sibling-observer", "browser", 2);
    api.holdNext("a", "sibling-a", "browser", 2);
    await driver.sendCommand("start-sibling-liveness");

    const siblingShell = await driver.nextEvent();

    expect(siblingShell.kind).toBe("sibling-shell");

    const [siblingServerA, siblingServerB, initialSiblingObserver] = await Promise.all([
      waitForRequestOrDriverExit(api, driver, "a", "sibling-a", "server"),
      waitForRequestOrDriverExit(api, driver, "b", "sibling-b", "server"),
      waitForRequestOrDriverExit(api, driver, "a", "sibling-observer", "browser"),
    ]);

    expect(new URL(siblingServerA.request.url).pathname).toBe("/api/progressive/a/sibling-a");
    expect(new URL(siblingServerB.request.url).pathname).toBe("/api/progressive/b/sibling-b");
    expect(new URL(initialSiblingObserver.request.url).searchParams.get("side")).toBe("browser");

    const beforeSiblingReset = api.lastRequestSequence();

    await driver.sendCommand("reset-sibling-a");

    const siblingReset = await driver.nextEvent();

    expect(siblingReset.kind).toBe("sibling-reset");
    initialSiblingObserver.release();

    const siblingObserverRefresh = await waitForRequestAfter(
      api,
      driver,
      "a",
      "sibling-observer",
      "browser",
      beforeSiblingReset,
    );

    expect(siblingObserverRefresh.sequence).toBeGreaterThan(beforeSiblingReset);
    expect(new URL(siblingObserverRefresh.request.url).searchParams.get("side")).toBe("browser");

    siblingServerB.release();

    const siblingBFirst = await driver.nextEvent();

    expect(siblingBFirst.kind).toBe("sibling-b-before-a");
    expect(siblingBFirst.resultB).toContain("server:sibling-b");
    expect(siblingBFirst.resultAVisible).toBe(false);
    expect(siblingBFirst.oldServerAPublished).toBe(false);
    expect(siblingServerB.released).toBe(true);
    expect(siblingServerA.released).toBe(false);

    siblingServerA.release();
    await driver.sendCommand("release-sibling-a-terminal");

    const siblingATerminal = await driver.nextEvent();

    expect(siblingATerminal.kind).toBe("sibling-a-terminal-delivered");
    expect(typeof siblingATerminal.responseIdentity).toBe("string");
    expect(siblingATerminal.regionHasServerValue).toBe(true);
    expect(siblingATerminal.responseIdentity).toBe(siblingATerminal.commitResponseIdentity);
    expect(siblingATerminal.sequence).toBe(siblingATerminal.commitSequence);
    expect(siblingATerminal.boundaryKey).toBe(siblingATerminal.regionKey);
    expect(siblingATerminal.resumeEntryJoined).toBe(true);
    expect(siblingATerminal.resultAVisible).toBe(false);
    expect(siblingATerminal.oldServerAPublished).toBe(false);

    siblingObserverRefresh.release();
    await driver.sendCommand("release-sibling-browser-recovery");

    const siblingBrowserRecovery = await waitForRequestAfter(
      api,
      driver,
      "a",
      "sibling-a",
      "browser",
      beforeSiblingReset,
    );

    expect(siblingBrowserRecovery.sequence).toBeGreaterThan(beforeSiblingReset);
    expect(new URL(siblingBrowserRecovery.request.url).searchParams.get("side")).toBe("browser");
    expect(new URL(siblingBrowserRecovery.request.url).pathname).toBe(
      "/api/progressive/a/sibling-a",
    );

    siblingBrowserRecovery.release();

    const siblingRecovered = await driver.nextEvent();

    expect(siblingRecovered.kind).toBe("sibling-recovered");
    expect(siblingRecovered.resultA).toContain("browser:sibling-a");
    expect(siblingRecovered.resultB).toContain("server:sibling-b");
    expect(siblingRecovered.oldServerAPublishedThroughRecovery).toBe(false);

    api.holdNext("a", "layout-content", "server");
    api.holdNext("b", "layout-sibling", "server");
    api.holdNext("a", "layout-observer", "browser", 2);
    api.holdNext("a", "layout-content", "browser");
    await driver.sendCommand("start-layout");

    const layoutShell = await withFailureDeadline(
      driver.nextEvent(),
      "The browser driver did not report the pending layout shell",
    );

    expect(layoutShell.kind).toBe("layout-shell");
    expect(layoutShell.layoutRangeCandidates as number).toBeGreaterThan(0);
    expect(layoutShell.applicationOrigin).toBe("server");
    expect(layoutShell.pendingUrl).toBe("/layout-pending/route-73?term=kept");

    const [layoutServerContent, layoutServerSibling, initialLayoutObserver] =
      await withFailureDeadline(
        Promise.all([
          waitForRequestOrDriverExit(api, driver, "a", "layout-content", "server"),
          waitForRequestOrDriverExit(api, driver, "b", "layout-sibling", "server"),
          waitForRequestOrDriverExit(api, driver, "a", "layout-observer", "browser"),
        ]),
        "The layout shell did not start its real server and observer requests",
      );

    expect(new URL(layoutServerContent.request.url).pathname).toBe(
      "/api/progressive/a/layout-content",
    );
    expect(new URL(layoutServerSibling.request.url).pathname).toBe(
      "/api/progressive/b/layout-sibling",
    );
    expect(new URL(initialLayoutObserver.request.url).searchParams.get("side")).toBe("browser");

    const beforeLayoutReset = api.lastRequestSequence();

    expect(layoutServerContent.sequence).toBeLessThanOrEqual(beforeLayoutReset);
    expect(initialLayoutObserver.sequence).toBeLessThanOrEqual(beforeLayoutReset);

    await driver.sendCommand("reset-layout-first");

    const firstLayoutReset = await withFailureDeadline(
      driver.nextEvent(),
      "The browser driver did not report the first layout reset",
    );

    expect(firstLayoutReset.kind).toBe("layout-first-reset");
    initialLayoutObserver.release();

    const layoutObserverRefresh = await withFailureDeadline(
      waitForRequestAfter(api, driver, "a", "layout-observer", "browser", beforeLayoutReset),
      "The first layout reset did not issue its observer refresh",
    );

    expect(layoutObserverRefresh.sequence).toBeGreaterThan(beforeLayoutReset);
    expect(new URL(layoutObserverRefresh.request.url).searchParams.get("side")).toBe("browser");

    layoutServerSibling.release();

    const layoutSiblingProgress = await withFailureDeadline(
      driver.nextEvent(),
      "The independent layout sibling did not become visible",
    );

    expect(layoutSiblingProgress.kind).toBe("layout-sibling-before-a");
    expect(layoutSiblingProgress.result).toContain("server:layout-sibling");
    expect(layoutSiblingProgress.layoutLoadingVisible).toBe(true);
    expect(layoutSiblingProgress.layoutRangeCandidatesRetained).toBe(true);
    expect(layoutSiblingProgress.oldServerLayoutPublished).toBe(false);
    expect(layoutServerSibling.released).toBe(true);
    expect(layoutServerContent.released).toBe(false);

    await driver.sendCommand("release-layout-a-terminal");
    layoutServerContent.release();

    const oldLayoutTerminal = await withFailureDeadline(
      driver.nextEvent(),
      "The browser driver did not join the old layout terminal",
    );

    expect(oldLayoutTerminal.kind).toBe("layout-old-terminal-consumed");
    expect(oldLayoutTerminal.outcome).toBe("fulfilled");
    expect(oldLayoutTerminal.regionHasExpectedValue).toBe(true);
    expect(oldLayoutTerminal.responseIdentity).toBe(oldLayoutTerminal.commitResponseIdentity);
    expect(oldLayoutTerminal.sequence).toBe(oldLayoutTerminal.commitSequence);
    expect(typeof oldLayoutTerminal.boundaryKey).toBe("string");
    expect(oldLayoutTerminal.rangeKey).toBe(oldLayoutTerminal.boundaryKey);
    expect(oldLayoutTerminal.resumeEntryJoined).toBe(true);
    expect(oldLayoutTerminal.rangeRetained).toBe(true);
    expect(oldLayoutTerminal.oldServerLayoutPublished).toBe(false);
    expect(oldLayoutTerminal.layoutContentVisible).toBe(false);
    expect(oldLayoutTerminal.layoutLoadingVisible).toBe(true);

    layoutObserverRefresh.release();

    const firstLayoutBrowserContent = await withFailureDeadline(
      waitForRequestAfter(api, driver, "a", "layout-content", "browser", beforeLayoutReset),
      "The first recovered layout did not issue its browser content request",
    );

    expect(firstLayoutBrowserContent.sequence).toBeGreaterThan(beforeLayoutReset);
    expect(new URL(firstLayoutBrowserContent.request.url).pathname).toBe(
      "/api/progressive/a/layout-content",
    );

    firstLayoutBrowserContent.release();
    await driver.sendCommand("release-layout-first-browser");

    const firstLayoutRecovery = await withFailureDeadline(
      driver.nextEvent(),
      "The first browser layout generation did not publish",
    );

    expect(firstLayoutRecovery.kind).toBe("layout-first-recovered");
    expect(firstLayoutRecovery.value).toContain("browser:layout-content");
    expect(firstLayoutRecovery.page).toBe("route-73|kept");
    expect(firstLayoutRecovery.url).toBe("/layout-pending/route-73?term=kept");
    expect(firstLayoutRecovery.pageCount).toBe(1);
    expect(firstLayoutRecovery.layoutCount).toBe(1);
    expect(firstLayoutRecovery.navigationRetained).toBe(true);
    expect(firstLayoutRecovery.rangeRetained).toBe(true);
    expect(firstLayoutRecovery.oldServerLayoutPublished).toBe(false);
    expect(firstLayoutRecovery.contentEffectCount as number).toBeGreaterThan(0);
    expect(firstLayoutRecovery.pageErrors).toEqual([]);

    const beforeSecondLayoutReset = api.lastRequestSequence();

    api.holdNext("a", "layout-content", "browser");
    await driver.sendCommand("reset-layout-second");

    const secondLayoutReset = await withFailureDeadline(
      driver.nextEvent(),
      "The browser driver did not report the second layout reset",
    );

    expect(secondLayoutReset.kind).toBe("layout-second-reset");
    expect(secondLayoutReset.layoutLoadingVisible).toBe(true);
    expect(secondLayoutReset.layoutContentVisible).toBe(false);

    const secondLayoutBrowserContent = await withFailureDeadline(
      waitForRequestAfter(api, driver, "a", "layout-content", "browser", beforeSecondLayoutReset),
      "The second layout reset did not issue a new browser content request",
    );

    expect(secondLayoutBrowserContent.sequence).toBeGreaterThan(beforeSecondLayoutReset);
    expect(new URL(secondLayoutBrowserContent.request.url).searchParams.get("side")).toBe(
      "browser",
    );

    secondLayoutBrowserContent.release();
    await driver.sendCommand("release-layout-second-content");

    const secondLayoutRecovery = await withFailureDeadline(
      driver.nextEvent(),
      "The second browser layout generation did not publish",
    );

    expect(secondLayoutRecovery.kind).toBe("layout-second-recovered");
    expect(secondLayoutRecovery.value).toContain("browser:layout-content");
    expect(secondLayoutRecovery.page).toBe("route-73|kept");
    expect(secondLayoutRecovery.url).toBe("/layout-pending/route-73?term=kept");
    expect(secondLayoutRecovery.pageCount).toBe(1);
    expect(secondLayoutRecovery.layoutCount).toBe(1);
    expect(secondLayoutRecovery.navigationRetained).toBe(true);
    expect(secondLayoutRecovery.rangeRetained).toBe(true);
    expect(secondLayoutRecovery.firstLayoutDisconnected).toBe(true);
    expect(secondLayoutRecovery.layoutNodeReplaced).toBe(true);
    expect(secondLayoutRecovery.oldServerLayoutPublished).toBe(false);
    expect(secondLayoutRecovery.contentEffectCount as number).toBeGreaterThan(
      firstLayoutRecovery.contentEffectCount as number,
    );
    expect(secondLayoutRecovery.contentCleanupCount as number).toBeGreaterThan(0);
    expect(secondLayoutRecovery.pageErrors).toEqual([]);

    const layoutShellKey = await withFailureDeadline(
      driver.nextEvent(),
      "The actual layout shell boundary could not be matched to its terminal range",
    );

    expect(layoutShellKey.kind).toBe("layout-shell-key-confirmed");
    expect(layoutShellKey.shellResponseIdentity).toBe(layoutShellKey.terminalResponseIdentity);
    expect(layoutShellKey.shellSequence as number).toBeLessThan(
      layoutShellKey.terminalSequence as number,
    );
    expect(layoutShellKey.shellDeclaresLayoutBoundary).toBe(true);
    expect(layoutShellKey.shellListsLayoutHost).toBe(true);

    api.holdNext("a", "pending:route-42:retained", "server");
    await driver.sendCommand("start-pending");

    const pendingShell = await driver.nextEvent();

    expect(pendingShell.kind).toBe("pending-shell");
    expect(pendingShell.routeDataObservationAbsent).toBe(true);
    expect(pendingShell.routeDataLocalStateAbsent).toBe(true);

    const [pendingServerPage, pendingUiReady] = await Promise.all([
      waitForRequestOrDriverExit(api, driver, "a", "pending:route-42:retained", "server"),
      driver.nextEvent(),
    ]);

    expect(new URL(pendingServerPage.request.url).searchParams.get("side")).toBe("server");
    expect(
      decodeURIComponent(new URL(pendingServerPage.request.url).pathname.split("/").at(-1)!),
    ).toBe("pending:route-42:retained");
    expect(pendingUiReady.kind).toBe("pending-ui-ready");

    const beforePendingReset = api.lastRequestSequence();

    api.holdNext("a", "pending-observer", "browser");
    api.holdNext("a", "pending:route-42:retained", "browser");
    await driver.sendCommand("reset-pending");

    const pendingReset = await driver.nextEvent();

    expect(pendingReset.kind).toBe("pending-reset");

    const [pendingBrowserObserverRefresh, pendingImportQueued] = await Promise.all([
      waitForRequestAfter(api, driver, "a", "pending-observer", "browser", beforePendingReset),
      driver.nextEvent(),
    ]);

    expect(pendingBrowserObserverRefresh.sequence).toBeGreaterThan(beforePendingReset);
    expect(new URL(pendingBrowserObserverRefresh.request.url).searchParams.get("side")).toBe(
      "browser",
    );
    expect(pendingImportQueued.kind).toBe("pending-entry-join-queued");

    await driver.sendCommand("release-pending-server");
    pendingServerPage.release();

    const oldPendingTerminal = await driver.nextEvent();

    expect(oldPendingTerminal.kind).toBe("pending-old-terminal-consumed");
    expect(oldPendingTerminal.oldTerminalOutcome).toBe("fulfilled");
    expect(oldPendingTerminal.oldTerminalHasServerValue).toBe(true);
    expect(oldPendingTerminal.wireCompleteFramePresent).toBe(true);
    expect(oldPendingTerminal.applicationOrigin).toBe("server");
    expect(oldPendingTerminal.layoutOrigin).toBe("server");
    expect(oldPendingTerminal.sameNavigationNode).toBe(true);
    expect(oldPendingTerminal.sameLayoutNode).toBe(true);
    expect(oldPendingTerminal.sameLoadingNode).toBe(true);
    expect(oldPendingTerminal.pendingLayoutCleanupCount).toBe(0);
    expect(oldPendingTerminal.pendingResultVisible).toBe(false);

    const requestSequenceBeforeFreshPage = api.lastRequestSequence();

    pendingBrowserObserverRefresh.release();
    await driver.sendCommand("release-pending-observer");

    const freshBrowserPage = await waitForRequestOrDriverExit(
      api,
      driver,
      "a",
      "pending:route-42:retained",
      "browser",
    );

    expect(freshBrowserPage.sequence).toBeGreaterThan(requestSequenceBeforeFreshPage);
    expect(new URL(freshBrowserPage.request.url).searchParams.get("side")).toBe("browser");
    expect(
      decodeURIComponent(new URL(freshBrowserPage.request.url).pathname.split("/").at(-1)!),
    ).toBe("pending:route-42:retained");

    freshBrowserPage.release();

    const pendingRecovered = await driver.nextEvent();

    expect(pendingRecovered.kind).toBe("pending-recovered");
    expect(pendingRecovered.value).toBe("route-42|retained|browser:pending:route-42:retained");
    expect(pendingRecovered.applicationOrigin).toBe("server");
    expect(pendingRecovered.sameNavigationNode).toBe(true);
    expect(pendingRecovered.sameLayoutNode).toBe(true);
    expect(pendingRecovered.pendingLayoutCleanupCount).toBe(0);
    expect(pendingRecovered.pendingUrl).toBe("/pending/route-42?term=retained");

    expect(api.countRequests("a", "guard-load-root", "server")).toBe(2);
    expect(api.countRequests("b", "guard-load-child", "server")).toBe(2);
    expect(api.countRequests("a", "guard-load-root", "browser")).toBe(0);
    expect(api.countRequests("b", "guard-load-child", "browser")).toBe(0);

    const beforeRoute42Refresh = api.lastRequestSequence();

    api.holdNext("a", "route-42-refresh-root", "server");
    api.holdNext("b", "route-42-refresh-own", "server");
    await driver.sendCommand("route-42-refresh");

    const route42RefreshRoot = await withFailureDeadline(
      waitForRequestAfter(
        api,
        driver,
        "a",
        "route-42-refresh-root",
        "server",
        beforeRoute42Refresh,
      ),
      "The adopted Page refresh did not reach its original route-42 root loader Request",
    );

    expect(route42RefreshRoot.request.signal.aborted).toBe(false);
    expect(api.countRequests("b", "route-42-refresh-own", "server")).toBe(0);

    const staleRoute42 = await withFailureDeadline(
      driver.nextEvent(),
      "The adopted Page did not expose its complete Map while its refresh was held",
    );

    expect(staleRoute42).toMatchObject({
      kind: "route-42-refresh-stale",
      page: {
        rootReaderIdentity: "true",
        ownReaderIdentity: "true",
        rootMarker: "missing",
        ownAvailable: "true",
        ownMarker: "whole-undefined",
      },
      layout: {
        rootReaderIdentity: "true",
        ownReaderIdentity: "true",
        rootMarker: "missing",
        ownAvailable: "true",
        ownMarker: "whole-undefined",
      },
      retainedIdentity: {
        samePageNode: true,
        sameLayoutNode: true,
        sameNavigationNode: true,
      },
      pendingLoadingVisible: false,
      localStateCount: "1",
    });
    expect(route42RefreshRoot.request.signal.aborted).toBe(false);
    route42RefreshRoot.release();

    const route42RefreshOwn = await withFailureDeadline(
      waitForRequestAfter(
        api,
        driver,
        "b",
        "route-42-refresh-own",
        "server",
        route42RefreshRoot.sequence,
      ),
      "The route-42 refresh child loader did not follow its root loader",
    );

    expect(route42RefreshOwn.sequence).toBeGreaterThan(route42RefreshRoot.sequence);
    expect(route42RefreshOwn.request.signal.aborted).toBe(false);
    route42RefreshOwn.release();

    const revalidatedRoute42 = await withFailureDeadline(
      driver.nextEvent(),
      "The adopted Page did not expose the completed route-42 refresh",
    );

    expect(revalidatedRoute42).toMatchObject({
      kind: "route-42-revalidated",
      status: 200,
      contentType: "application/vnd.hesperia.route-data+json;version=1",
      page: {
        rootReaderIdentity: "true",
        ownReaderIdentity: "true",
        rootMarker: "route-data-root",
        ownAvailable: "true",
        ownMarker: "route-42-own",
        sharedAlias: "true",
      },
      layout: {
        rootReaderIdentity: "true",
        ownReaderIdentity: "true",
        rootMarker: "route-data-root",
        ownAvailable: "true",
        ownMarker: "route-42-own",
        sharedAlias: "true",
      },
      retainedIdentity: {
        samePageNode: true,
        sameLayoutNode: true,
        sameNavigationNode: true,
      },
      pendingLoadingVisible: false,
      localStateCount: "1",
    });
    expect(revalidatedRoute42.url).toContain("/pending/route-42?term=refresh");
    expect(api.countRequests("a", "route-42-refresh-root", "server")).toBe(1);
    expect(api.countRequests("b", "route-42-refresh-own", "server")).toBe(1);
    expect(api.countRequests("a", "route-42-refresh-root", "browser")).toBe(0);
    expect(api.countRequests("b", "route-42-refresh-own", "browser")).toBe(0);

    api.holdNext("a", "route-data-root-complete", "server");
    api.holdNext("b", "route-data-own-complete", "server");
    await driver.sendCommand("route-data-complete");

    const completeRoot = await withFailureDeadline(
      waitForRequestOrDriverExit(api, driver, "a", "route-data-root-complete", "server"),
      "The root route loader did not reach its complete-value API gate",
    );

    expect(api.countRequests("a", "route-data-root-complete", "server")).toBe(1);
    completeRoot.release();

    const completeOwn = await withFailureDeadline(
      waitForRequestOrDriverExit(api, driver, "b", "route-data-own-complete", "server"),
      "The child route loader did not follow the completed root loader",
    );

    expect(completeOwn.sequence).toBeGreaterThan(completeRoot.sequence);
    completeOwn.release();

    const completedRouteData = await withFailureDeadline(
      driver.nextEvent(),
      "The browser did not read completed route data after resuming",
    );

    expect(completedRouteData.kind).toBe("route-data-observed");
    expect(completedRouteData.scenario).toBe("complete");
    expect(api.countRequests("a", "route-data-root-complete", "server")).toBe(1);
    expect(api.countRequests("b", "route-data-own-complete", "server")).toBe(1);
    expect(api.countRequests("a", "route-data-root-complete", "browser")).toBe(0);
    expect(api.countRequests("b", "route-data-own-complete", "browser")).toBe(0);
    expect(completedRouteData.page).toEqual({
      rootReaderIdentity: "true",
      ownReaderIdentity: "true",
      rootMarker: "route-data-root",
      rootUnused: "root-unused-preserved",
      rootUndefinedMember: "true",
      rootCycle: "true",
      ownAvailable: "true",
      ownMarker: "route-data-own",
      ownUnused: "child-unused-preserved",
      ownUndefinedMember: "true",
      sharedAlias: "true",
    });
    expect(completedRouteData.layout).toEqual(completedRouteData.page);

    api.holdNext("a", "route-data-root-undefined", "server");
    api.holdNext("b", "route-data-own-undefined", "server");
    await driver.sendCommand("route-data-undefined");

    const undefinedRoot = await withFailureDeadline(
      waitForRequestOrDriverExit(api, driver, "a", "route-data-root-undefined", "server"),
      "The root route loader did not reach its whole-undefined case",
    );

    const staleRouteData = await withFailureDeadline(
      driver.nextEvent(),
      "The retained page did not expose stale values while the original loader request was held",
    );

    expect(staleRouteData.kind).toBe("route-data-refresh-stale");
    expect(staleRouteData.samePageNode).toBe(true);
    expect(staleRouteData.sameLayoutNode).toBe(true);
    expect(staleRouteData.sameNavigationNode).toBe(true);
    expect(staleRouteData.pageMarker).toBe("route-data-own");
    expect(staleRouteData.layoutMarker).toBe("route-data-own");
    expect(staleRouteData.sharedAlias).toBe("true");
    expect(api.countRequests("b", "route-data-own-undefined", "server")).toBe(0);
    undefinedRoot.release();

    const undefinedOwn = await withFailureDeadline(
      waitForRequestOrDriverExit(api, driver, "b", "route-data-own-undefined", "server"),
      "The child route loader did not reach its whole-undefined case",
    );

    expect(undefinedOwn.sequence).toBeGreaterThan(undefinedRoot.sequence);
    undefinedOwn.release();

    const undefinedRouteData = await withFailureDeadline(
      driver.nextEvent(),
      "The browser did not read the completed undefined route result after resuming",
    );

    expect(undefinedRouteData.kind).toBe("route-data-observed");
    expect(undefinedRouteData.scenario).toBe("undefined");
    expect(api.countRequests("a", "route-data-root-undefined", "server")).toBe(1);
    expect(api.countRequests("b", "route-data-own-undefined", "server")).toBe(1);
    expect(api.countRequests("a", "route-data-root-undefined", "browser")).toBe(0);
    expect(api.countRequests("b", "route-data-own-undefined", "browser")).toBe(0);
    expect(undefinedRouteData.page).toEqual({
      rootReaderIdentity: "true",
      ownReaderIdentity: "true",
      rootMarker: "route-data-root",
      rootUnused: "root-unused-preserved",
      rootUndefinedMember: "true",
      rootCycle: "true",
      ownAvailable: "true",
      ownMarker: "whole-undefined",
      ownUnused: "whole-undefined",
      ownUndefinedMember: "false",
      sharedAlias: "false",
    });
    expect(undefinedRouteData.layout).toEqual(undefinedRouteData.page);
    expect(undefinedRouteData.retainedIdentity).toEqual({
      samePageNode: true,
      sameLayoutNode: true,
      sameNavigationNode: true,
    });

    const beforeCompleteRefresh = api.lastRequestSequence();

    api.holdNext("a", "route-data-root-complete", "server");
    api.holdNext("b", "route-data-own-complete", "server");
    await driver.sendCommand("route-data-complete-refresh");

    const refreshedRoot = await withFailureDeadline(
      waitForRequestAfter(
        api,
        driver,
        "a",
        "route-data-root-complete",
        "server",
        beforeCompleteRefresh,
      ),
      "The rich route-data refresh did not reach its original root loader",
    );
    const staleUndefinedData = await withFailureDeadline(
      driver.nextEvent(),
      "The retained page did not expose its undefined value during the rich refresh",
    );

    expect(staleUndefinedData.kind).toBe("route-data-refresh-stale");
    expect(staleUndefinedData.samePageNode).toBe(true);
    expect(staleUndefinedData.sameLayoutNode).toBe(true);
    expect(staleUndefinedData.sameNavigationNode).toBe(true);
    expect(staleUndefinedData.pageMarker).toBe("whole-undefined");
    expect(staleUndefinedData.layoutMarker).toBe("whole-undefined");
    expect(staleUndefinedData.sharedAlias).toBe("false");
    expect(api.countRequests("b", "route-data-own-complete", "server")).toBe(1);
    refreshedRoot.release();

    const refreshedOwn = await withFailureDeadline(
      waitForRequestAfter(
        api,
        driver,
        "b",
        "route-data-own-complete",
        "server",
        beforeCompleteRefresh,
      ),
      "The rich route-data refresh did not reach its child loader after the root",
    );

    expect(refreshedOwn.sequence).toBeGreaterThan(refreshedRoot.sequence);
    refreshedOwn.release();

    const refreshedRouteData = await withFailureDeadline(
      driver.nextEvent(),
      "The browser did not read the rich graph from its later data response",
    );

    expect(refreshedRouteData.kind).toBe("route-data-observed");
    expect(refreshedRouteData.scenario).toBe("complete-refresh");
    expect(refreshedRouteData.page).toEqual(completedRouteData.page);
    expect(refreshedRouteData.layout).toEqual(completedRouteData.page);
    expect(refreshedRouteData.retainedIdentity).toEqual({
      samePageNode: true,
      sameLayoutNode: true,
      sameNavigationNode: true,
    });
    expect(api.countRequests("a", "route-data-root-complete", "server")).toBe(2);
    expect(api.countRequests("b", "route-data-own-complete", "server")).toBe(2);
    expect(api.countRequests("a", "route-data-root-complete", "browser")).toBe(0);
    expect(api.countRequests("b", "route-data-own-complete", "browser")).toBe(0);

    let warmedCacheTag: unknown;

    for (const [index, step] of [
      { command: "start", marker: "a" },
      { command: "warm-b", marker: "b" },
      { command: "warm-c", marker: "c" },
    ].entries()) {
      const beforeCacheRequest = api.lastRequestSequence();

      api.holdNext("a", "route-data-root-cache", "server");
      api.holdNext("b", "route-data-own-cache", "server");
      await driver.sendCommand("route-data-cache-" + step.command);

      const cacheRoot = await withFailureDeadline(
        waitForRequestAfter(
          api,
          driver,
          "a",
          "route-data-root-cache",
          "server",
          beforeCacheRequest,
        ),
        "The native cache fixture did not reach its original root loader",
      );

      expect(api.countRequests("b", "route-data-own-cache", "server")).toBe(index);
      cacheRoot.release();

      const cacheOwn = await withFailureDeadline(
        waitForRequestAfter(api, driver, "b", "route-data-own-cache", "server", beforeCacheRequest),
        "The native cache fixture did not reach its child loader after the root",
      );

      expect(cacheOwn.sequence).toBeGreaterThan(cacheRoot.sequence);
      cacheOwn.release();

      const cacheEvent = await withFailureDeadline(
        driver.nextEvent(),
        "The browser did not consume the native cache fixture result",
      );
      const observation = index === 0 ? cacheEvent : cacheEvent.observation;

      expect(cacheEvent.kind).toBe(
        index === 0 ? "route-data-cache-ready" : "route-data-cache-observed",
      );
      expect(observation).toMatchObject({
        ownMarker: "route-data-own-" + step.marker,
        sharedAlias: "true",
        rootCycle: "true",
        rootReaderIdentity: "true",
        ownReaderIdentity: "true",
      });

      if (index > 0) {
        expect(cacheEvent.phase).toBe(step.command);
        expect(cacheEvent.retainedIdentity).toEqual({
          samePageNode: true,
          sameLayoutNode: true,
          sameNavigationNode: true,
        });
        expect(cacheEvent.timing).toMatchObject({ initiatorType: "fetch" });
        expect(typeof cacheEvent.etag).toBe("string");

        if (step.command === "warm-b") warmedCacheTag = cacheEvent.etag;
      }

      expect(api.countRequests("a", "route-data-root-cache", "server")).toBe(index + 1);
      expect(api.countRequests("b", "route-data-own-cache", "server")).toBe(index + 1);
    }

    await driver.sendCommand("route-data-cache-reuse-b");

    const reusedCacheData = await withFailureDeadline(
      driver.nextEvent(),
      "The browser did not consume the fresh cached route-data representation",
    );

    expect(reusedCacheData.kind).toBe("route-data-cache-observed");
    expect(reusedCacheData.phase).toBe("reuse-b");
    expect(reusedCacheData.observation).toEqual({
      ownMarker: "route-data-own-b",
      sharedAlias: "true",
      rootCycle: "true",
      rootReaderIdentity: "true",
      ownReaderIdentity: "true",
    });
    expect(reusedCacheData.retainedIdentity).toEqual({
      samePageNode: true,
      sameLayoutNode: true,
      sameNavigationNode: true,
    });
    expect(reusedCacheData.timing).toMatchObject({
      entryCount: 1,
      transferSize: 0,
      initiatorType: "fetch",
    });
    expect(typeof reusedCacheData.fetchStarted).toBe("number");
    expect(reusedCacheData.etag).toBe(warmedCacheTag);
    expect(api.countRequests("a", "route-data-root-cache", "server")).toBe(3);
    expect(api.countRequests("b", "route-data-own-cache", "server")).toBe(3);
    expect(api.countRequests("a", "route-data-root-cache", "browser")).toBe(0);
    expect(api.countRequests("b", "route-data-own-cache", "browser")).toBe(0);

    await driver.sendCommand("required-transfer");

    const requiredTransfer = await driver.nextEvent();

    expect(requiredTransfer.kind).toBe("required-transfer-observed");
    expect(requiredTransfer.value).toBe("server:required-transfer");
    expect(requiredTransfer.observation).toBe("server:required-transfer");
    expect(requiredTransfer.sameRequiredNode).toBe(true);
    expect(api.countRequests("a", "required-transfer", "server")).toBe(1);
    expect(api.countRequests("a", "required-transfer", "browser")).toBe(0);

    api.holdNext("a", "route-data-root-invalid", "server");
    const invalidResponsePromise = fetch(
      new URL("/pending/route-data?routeData=invalid", nativeServer.server.url),
    );
    const invalidRoot = await withFailureDeadline(
      api.waitForRequest("a", "route-data-root-invalid", "server"),
      "The invalid route result did not reach its actual API gate",
    );

    expect(api.countRequests("a", "route-data-root-invalid", "server")).toBe(1);
    invalidRoot.release();

    const invalidResponse = await withFailureDeadline(
      invalidResponsePromise,
      "The invalid route result did not settle its document request",
    );
    const invalidBody = await withFailureDeadline(
      invalidResponse.text(),
      "The invalid route result response body did not finish",
    );

    expect(api.countRequests("a", "route-data-root-invalid", "server")).toBe(1);
    expect(api.countRequests("a", "route-data-root-invalid", "browser")).toBe(0);
    expect(api.countRequests("b", "route-data-own-invalid", "server")).toBe(0);
    expect(api.countRequests("b", "route-data-own-invalid", "browser")).toBe(0);
    expect(invalidBody).not.toContain('id="pending-result"');

    api.holdNext("a", "observed-a-gate", "server");
    api.holdNext("a", "graphql:observed-shared", "server");
    api.holdNext("a", "graphql:observed-shared", "browser", 2);
    await driver.sendCommand("start-observed-graphql");

    const observedShell = await withFailureDeadline(
      driver.nextEvent(),
      "The observed GraphQL shell did not reach its public controls",
    );

    expect(observedShell.kind).toBe("observed-graphql-shell");

    const [observedAGate, observedGraphQL] = await withFailureDeadline(
      Promise.all([
        waitForRequestOrDriverExit(api, driver, "a", "observed-a-gate", "server"),
        waitForRequestOrDriverExit(api, driver, "a", "graphql:observed-shared", "server"),
      ]),
      "The observed GraphQL journey did not reach its actual HTTP gates",
    );

    expect(observedGraphQL.request.method).toBe("POST");
    expect(new URL(observedGraphQL.request.url).pathname).toBe("/graphql/progressive");
    expect(new URL(observedGraphQL.request.url).searchParams.get("side")).toBe("server");
    expect(api.countRequests("a", "graphql:observed-shared", "server")).toBe(1);
    expect(api.countRequests("a", "graphql:observed-shared", "browser")).toBe(0);
    expect(observedAGate.released).toBe(false);
    observedGraphQL.release();

    const observedB = await withFailureDeadline(
      driver.nextEvent(),
      "The real observed B query did not adopt while A stayed gated",
    );

    expect(observedB.kind).toBe("observed-graphql-b-adopted");
    expect(observedB.value).toBe("server:observed-shared");
    expect(observedB.aLoadingVisible).toBe(true);
    expect(observedB.stats).toEqual({ starts: 1, active: 1, stops: 0, coldCache: true });
    expect(observedAGate.released).toBe(false);
    expect(api.countRequests("a", "graphql:observed-shared", "browser")).toBe(0);

    await driver.sendCommand("write-observed-before");

    const observedBefore = await withFailureDeadline(
      driver.nextEvent(),
      "The real browser cache did not update B before A cancellation",
    );

    expect(observedBefore.kind).toBe("observed-graphql-before-cancel");
    expect(observedBefore.value).toBe("browser:observed-before-cancel");
    expect(observedBefore.sameBNode).toBe(true);
    expect(observedBefore.stats).toMatchObject({ starts: 1, active: 1, stops: 0 });
    expect(api.countRequests("a", "graphql:observed-shared", "browser")).toBe(0);

    await driver.sendCommand("prepare-observed-a");

    const observedArmed = await withFailureDeadline(
      driver.nextEvent(),
      "The actual observed A preparation cut was not armed",
    );

    expect(observedArmed.kind).toBe("observed-graphql-a-armed");
    observedAGate.release();

    const observedCancelled = await withFailureDeadline(
      driver.nextEvent(),
      "The prepared observed A candidate did not follow its public cancellation",
    );

    expect(observedCancelled.kind).toBe("observed-graphql-a-cancelled");
    expect(observedCancelled.responseIdentity).toBe(observedCancelled.commitResponseIdentity);
    expect(observedCancelled.sequence).toBe(observedCancelled.commitSequence);
    expect(observedCancelled.boundaryKey).toBe(observedCancelled.regionKey);
    expect(observedCancelled.regionHasExpectedValue).toBe(true);
    expect(observedCancelled.resumeEntryJoined).toBe(true);
    expect(observedCancelled.aVisible).toBe(false);
    expect(observedCancelled.aLoadingVisible).toBe(false);
    expect(observedCancelled.staleAPublished).toBe(false);
    expect(observedCancelled.sameBNode).toBe(true);
    expect(observedCancelled.value).toBe("browser:observed-before-cancel");
    expect(observedCancelled.stats).toMatchObject({ starts: 1, active: 1, stops: 0 });
    expect(api.countRequests("a", "graphql:observed-shared", "server")).toBe(1);
    expect(api.countRequests("a", "graphql:observed-shared", "browser")).toBe(0);

    await driver.sendCommand("write-observed-after");

    const observedAfter = await withFailureDeadline(
      driver.nextEvent(),
      "The surviving real publisher did not update B after A cancellation",
    );

    expect(observedAfter.kind).toBe("observed-graphql-after-cancel");
    expect(observedAfter.value).toBe("browser:observed-after-cancel");
    expect(observedAfter.sameBNode).toBe(true);
    expect(observedAfter.staleAPublished).toBe(false);
    expect(observedAfter.stats).toMatchObject({ starts: 1, active: 1, stops: 0 });
    expect(api.countRequests("a", "graphql:observed-shared", "browser")).toBe(0);

    await driver.sendCommand("remove-observed-b");

    const observedDisposed = await withFailureDeadline(
      driver.nextEvent(),
      "The final observed B removal did not join its actual Resource completion",
    );

    expect(observedDisposed.kind).toBe("observed-graphql-disposed");
    const observedPrivateProof = observedDisposed.privateProof;

    console.log(
      JSON.stringify({
        kind: "observed-graphql-private-proof",
        privateProof: observedPrivateProof,
      }),
    );
    expect(observedPrivateProof).toMatchObject({
      defaultRealm: true,
      nativeRetiredIdentity: true,
      resourceCompletionIdentity: true,
      resourcePendingWhileBActive: true,
      resourceSettledAfterBRemoval: true,
      aRevokedBeforePublication: true,
      independentCandidateCohort: true,
      sharedPublishedResource: true,
      aClaimRetiredAfterDiscard: true,
      bClaimRetiredAfterPublication: true,
    });

    if (
      typeof observedPrivateProof !== "object" ||
      observedPrivateProof === null ||
      Array.isArray(observedPrivateProof)
    )
      throw new Error("The actual observed GraphQL private proof is not a record");

    const privateProof = observedPrivateProof as Record<string, unknown>;

    expect(Number.isInteger(privateProof.contextId)).toBe(true);
    expect(privateProof.contextId as number).toBeGreaterThan(0);

    const scripts = privateProof.scripts;

    if (!Array.isArray(scripts) || scripts.length === 0)
      throw new Error("The actual observed GraphQL proof has no qualified scripts");

    const qualifiedScriptIds = new Set<string>();

    for (const value of scripts) {
      if (typeof value !== "object" || value === null || Array.isArray(value))
        throw new Error("A qualified observed GraphQL script is not a record");

      const script = value as Record<string, unknown>;

      expect(typeof script.url).toBe("string");
      expect((script.url as string).length).toBeGreaterThan(0);
      expect(typeof script.scriptId).toBe("string");
      expect((script.scriptId as string).length).toBeGreaterThan(0);
      expect(script.sha256).toMatch(/^[a-f0-9]{64}$/iu);
      expect(typeof script.v8Hash).toBe("string");
      expect((script.v8Hash as string).length).toBeGreaterThan(0);
      expect(Number.isInteger(script.bytes)).toBe(true);
      expect(script.bytes as number).toBeGreaterThan(0);
      qualifiedScriptIds.add(script.scriptId as string);
    }

    const locations = privateProof.locations;

    if (!Array.isArray(locations))
      throw new Error("The actual observed GraphQL proof has no qualified locations");

    for (const phase of ["F1B", "F2B", "F1A"]) {
      const matches = locations.filter(
        (value) =>
          typeof value === "object" &&
          value !== null &&
          (value as Record<string, unknown>).phase === phase,
      );

      expect(matches).toHaveLength(1);

      const location = matches[0] as Record<string, unknown>;

      expect(qualifiedScriptIds.has(location.scriptId as string)).toBe(true);
      expect(Number.isInteger(location.lineNumber)).toBe(true);
      expect(location.lineNumber as number).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(location.columnNumber)).toBe(true);
      expect(location.columnNumber as number).toBeGreaterThanOrEqual(0);
    }

    expect(observedDisposed.bDisconnected).toBe(true);
    expect(observedDisposed.aVisible).toBe(false);
    expect(observedDisposed.staleAPublished).toBe(false);
    expect(observedDisposed.stats).toMatchObject({ starts: 1, active: 0, stops: 1 });
    expect(api.countRequests("a", "graphql:observed-shared", "server")).toBe(1);
    expect(api.countRequests("a", "graphql:observed-shared", "browser")).toBe(0);

    const expectedReaderData = {
      "data-checked": "true",
      "data-root-reader-identity": "true",
      "data-own-reader-identity": "true",
      "data-root-marker": "route-data-root",
      "data-root-unused": "root-unused-preserved",
      "data-root-undefined-member": "true",
      "data-root-cycle": "true",
      "data-own-available": "true",
      "data-own-marker": "route-data-own",
      "data-own-unused": "child-unused-preserved",
      "data-own-undefined-member": "true",
      "data-shared-alias": "true",
    };

    const assertGuardOperation = (
      value: unknown,
      phase: string,
      modes: string[],
      status: string,
      target: string,
      guardCallCount: number,
    ) => {
      if (typeof value !== "object" || value === null || Array.isArray(value))
        throw new Error("The browser driver did not return a guard operation record");

      const operation = value as Record<string, unknown>;
      const result = operation.result as Record<string, unknown>;

      expect(operation.phase).toBe(phase);

      if (typeof operation.mode !== "string")
        throw new Error("The browser driver returned a non-string navigation mode");

      expect(modes).toContain(operation.mode);
      expect(operation.target).toContain(target);
      expect(result.status).toBe(status);
      if (phase !== "redirect") expect(result.url).toContain(target);
      expect(operation.routerIdentityMatched).toBe(true);
      expect(typeof operation.promiseObjectId).toBe("string");

      const invocation = operation.invocation as Record<string, unknown>;

      expect(invocation.routerIdentityMatched).toBe(true);
      expect(invocation.target).toBe(operation.target);
      expect(typeof invocation.receiverObjectId).toBe("string");

      if (operation.mode === "navigation-api") {
        expect(typeof invocation.eventObjectId).toBe("string");
        expect(typeof invocation.afterCommitObjectId).toBe("string");
      } else if (operation.mode === "fallback-link") {
        expect(typeof invocation.callerRouterObjectId).toBe("string");
        expect(typeof invocation.targetArgumentObjectId).toBe("string");
        expect(typeof invocation.callerTargetObjectId).toBe("string");
        expect(typeof invocation.optionsObjectId).toBe("string");
        expect(typeof invocation.onCommitObjectId).toBe("string");
      } else {
        expect(operation.mode).toBe("history-adapter");
        expect(typeof invocation.entryObjectId).toBe("string");
        expect(typeof invocation.callerEntryObjectId).toBe("string");
        expect(typeof invocation.signalObjectId).toBe("string");
        expect(typeof invocation.callerSignalObjectId).toBe("string");
      }

      const assertSource = (source: unknown) => {
        if (typeof source !== "object" || source === null || Array.isArray(source))
          throw new Error("A guard operation source record is missing");

        const record = source as Record<string, unknown>;

        expect(typeof record.url).toBe("string");
        expect(typeof record.scriptId).toBe("string");
        expect(record.sha256).toMatch(/^[a-f0-9]{64}$/iu);
        expect(typeof record.v8Hash).toBe("string");
        expect(Number.isInteger(record.bytes)).toBe(true);
        expect(record.bytes as number).toBeGreaterThan(0);
        expect(Number.isInteger(record.lineNumber)).toBe(true);
        expect(record.lineNumber as number).toBeGreaterThanOrEqual(0);
        expect(Number.isInteger(record.columnNumber)).toBe(true);
        expect(record.columnNumber as number).toBeGreaterThanOrEqual(0);
      };

      assertSource(operation.owner);
      assertSource(operation.caller);
      assertSource(operation.methodEntry);

      const methodEntry = operation.methodEntry as Record<string, unknown>;

      expect(methodEntry.mode).toBe(operation.mode);
      expect(methodEntry.target).toBe(operation.target);
      expect(methodEntry.method).toBe(
        operation.mode === "navigation-api"
          ? "handleNavigationEvent"
          : operation.mode === "fallback-link"
            ? "navigateWithCommit"
            : "navigateFromHistory",
      );

      if (!Array.isArray(operation.guardCalls))
        throw new Error("The original operation has no qualified guard calls");

      expect(operation.guardCalls).toHaveLength(guardCallCount);

      const controllerObjectIds = new Set<string>();

      for (const call of operation.guardCalls) {
        if (typeof call !== "object" || call === null || Array.isArray(call))
          throw new Error("A qualified guard call is not a record");

        const guard = call as Record<string, unknown>;

        expect(guard.sha256).toMatch(/^[a-f0-9]{64}$/iu);
        expect(typeof guard.scriptId).toBe("string");
        expect(typeof guard.v8Hash).toBe("string");
        expect(typeof guard.controllerObjectId).toBe("string");
        controllerObjectIds.add(guard.controllerObjectId as string);
        expect(Number.isInteger(guard.bytes)).toBe(true);
        expect(guard.bytes as number).toBeGreaterThan(0);
        expect(Number.isInteger(guard.lineNumber)).toBe(true);
        expect(Number.isInteger(guard.columnNumber)).toBe(true);
        assertSource(guard.guardLoop);
        assertSource(guard.wait);
      }

      expect(controllerObjectIds.size).toBe(1);
    };

    const readGuardLoadCounts = () => ({
      rootServer: api.countRequests("a", "guard-load-root", "server"),
      childServer: api.countRequests("b", "guard-load-child", "server"),
      rootBrowser: api.countRequests("a", "guard-load-root", "browser"),
      childBrowser: api.countRequests("b", "guard-load-child", "browser"),
    });

    await driver.sendCommand("generated-guard-navigation");

    const parentDenialReady = await withFailureDeadline(
      driver.nextEvent(),
      "The parent-denial phase did not reach its count boundary",
    );

    expect(parentDenialReady.kind).toBe("guard-parent-denial-ready");
    const parentDeniedCountsBefore = readGuardLoadCounts();

    await driver.sendCommand("guard-parent-denial-go");

    const parentDenialDone = await withFailureDeadline(
      driver.nextEvent(),
      "The parent-denial operation did not finish its original result and Reader checks",
    );

    expect(parentDenialDone.kind).toBe("guard-parent-denial-done");
    expect(parentDenialDone.parentDenied).toMatchObject({
      pagePreserved: true,
      layoutPreserved: true,
      readersPreserved: true,
      readerData: {
        page: expectedReaderData,
        layout: expectedReaderData,
      },
      urlPreserved: true,
      historyPreserved: true,
    });
    const parentOwner = parentDenialDone.owner as Record<string, unknown>;

    assertGuardOperation(
      parentOwner,
      "parent-denial",
      ["navigation-api", "fallback-link"],
      "denied",
      "/pending/route-42?term=retained",
      1,
    );
    expect(parentOwner.guardCalls).toMatchObject([
      { kind: "root", value: false, valueType: "boolean" },
    ]);
    expect(readGuardLoadCounts()).toEqual(parentDeniedCountsBefore);
    await driver.sendCommand("guard-parent-denial-continue");

    const allowedPageReady = await withFailureDeadline(
      driver.nextEvent(),
      "The allowed Page navigation did not reach its separate query boundary",
    );

    expect(allowedPageReady.kind).toBe("guard-allowed-page-ready");
    const allowedPageCountsBefore = {
      server: api.countRequests("a", "pending:route-42:retained", "server"),
      browser: api.countRequests("a", "pending:route-42:retained", "browser"),
    };

    await driver.sendCommand("guard-allowed-page-go");

    const allowedPageDone = await withFailureDeadline(
      driver.nextEvent(),
      "The allowed Page navigation did not finish its original operation and query",
    );

    expect(allowedPageDone.kind).toBe("guard-allowed-page-done");
    const allowedOwner = allowedPageDone.owner as Record<string, unknown>;

    assertGuardOperation(
      allowedOwner,
      "allowed-page",
      ["navigation-api", "fallback-link"],
      "committed",
      "/pending/route-42?term=retained",
      2,
    );
    expect(allowedOwner.guardCalls).toMatchObject([
      { kind: "root", value: true, valueType: "boolean" },
      { kind: "child", value: true, valueType: "boolean" },
    ]);
    expect(allowedPageDone.value).toBe("route-42|retained|browser:pending:route-42:retained");
    expect(api.countRequests("a", "pending:route-42:retained", "server")).toBe(
      allowedPageCountsBefore.server,
    );
    expect(api.countRequests("a", "pending:route-42:retained", "browser")).toBe(
      allowedPageCountsBefore.browser + 1,
    );
    await driver.sendCommand("guard-allowed-page-continue");

    const cachedBackReady = await withFailureDeadline(
      driver.nextEvent(),
      "The cached Back denial did not reach its separate count boundary",
    );

    expect(cachedBackReady.kind).toBe("guard-cached-back-ready");
    const cachedBackCountsBefore = readGuardLoadCounts();

    await driver.sendCommand("guard-cached-back-go");

    const cachedBackDone = await withFailureDeadline(
      driver.nextEvent(),
      "The cached Back operation did not finish its original result and restoration checks",
    );

    expect(cachedBackDone.kind).toBe("guard-cached-back-done");
    expect(cachedBackDone.cachedDenied).toMatchObject({
      currentUrlPreserved: true,
      historyPreserved: true,
      currentPagePreserved: true,
      cachedPageNotRestored: true,
    });
    const cachedOwner = (cachedBackDone.cachedDenied as Record<string, unknown>).owner as Record<
      string,
      unknown
    >;

    assertGuardOperation(
      cachedOwner,
      "cached-back-denial",
      ["navigation-api", "history-adapter"],
      "denied",
      "/pending/route-42?term=retained",
      2,
    );
    expect(cachedOwner.guardCalls).toMatchObject([
      { kind: "root", value: true, valueType: "boolean" },
      { kind: "child", value: false, valueType: "boolean" },
    ]);
    expect(readGuardLoadCounts()).toEqual(cachedBackCountsBefore);
    await driver.sendCommand("guard-cached-back-continue");

    const guardedNavigation = await withFailureDeadline(
      driver.nextEvent(),
      "The generated browser guards did not complete their navigation journey",
    );

    expect(guardedNavigation).toMatchObject({
      kind: "generated-guard-navigation",
      initialGuardTrace: "guard-initial-deny",
      parentDenied: {
        pagePreserved: true,
        layoutPreserved: true,
        readersPreserved: true,
        readerData: {
          page: expectedReaderData,
          layout: expectedReaderData,
        },
        urlPreserved: true,
        historyPreserved: true,
      },
      redirected: {
        url: expect.stringContaining("/shared?phase=feed-live-negative&guard-redirect=1"),
        owner: {
          phase: "redirect",
          result: { status: "committed" },
        },
      },
      allowedPage: {
        trace: "guard-allow-child|root:/pending/route-42|child:/pending/route-42",
        value: "route-42|retained|browser:pending:route-42:retained",
        owner: { phase: "allowed-page", result: { status: "committed" } },
      },
      cachedDenied: {
        currentUrlPreserved: true,
        historyPreserved: true,
        currentPagePreserved: true,
        cachedPageNotRestored: true,
        owner: { phase: "cached-back-denial", result: { status: "denied" } },
      },
      supersession: {
        owner: { phase: "supersession", result: { status: "cancelled" } },
        childGuardPromise: {
          state: "fulfilled",
          result: true,
          objectId: expect.any(String),
        },
        aborted: true,
        releasedLateGuard: true,
        latestPagePreserved: true,
        latePendingInstalled: false,
      },
    });

    const redirected = guardedNavigation.redirected as Record<string, unknown>;
    const allowedPage = guardedNavigation.allowedPage as Record<string, unknown>;
    const finalCachedDenied = guardedNavigation.cachedDenied as Record<string, unknown>;
    const supersession = guardedNavigation.supersession as Record<string, unknown>;

    assertGuardOperation(
      redirected.owner,
      "redirect",
      ["navigation-api", "fallback-link"],
      "committed",
      "/pending/route-42?term=retained",
      1,
    );
    expect((redirected.owner as Record<string, unknown>).result).toMatchObject({
      url: expect.stringContaining("/shared?phase=feed-live-negative&guard-redirect=1"),
    });
    assertGuardOperation(
      allowedPage.owner,
      "allowed-page",
      ["navigation-api", "fallback-link"],
      "committed",
      "/pending/route-42?term=retained",
      2,
    );
    assertGuardOperation(
      finalCachedDenied.owner,
      "cached-back-denial",
      ["navigation-api", "history-adapter"],
      "denied",
      "/pending/route-42?term=retained",
      2,
    );
    assertGuardOperation(
      supersession.owner,
      "supersession",
      ["navigation-api", "fallback-link"],
      "cancelled",
      "/pending/route-42?term=retained",
      2,
    );
    const supersessionOwner = supersession.owner as Record<string, unknown>;
    const supersessionCalls = supersessionOwner.guardCalls as Record<string, unknown>[];
    const heldGuard = supersession.childGuardPromise as Record<string, unknown>;

    expect(supersessionCalls).toMatchObject([
      { kind: "root", value: true, valueType: "boolean" },
      { kind: "child", valueType: "promise", promiseObjectId: heldGuard.objectId },
    ]);
    const status = await driver.child.exited;
    const errors = await driver.stderr;

    if (status !== 0) throw new Error(`The browser driver failed (${status})\n${errors}`);
    if (errors.length) throw new Error(`The browser driver wrote to stderr\n${errors}`);

    api.holdNext("a", "native-standards-template", "server");
    api.holdNext("a", "native-standards-table", "server");
    const standardsResponsePending = fetch(
      new URL("/shared?phase=native-standards", nativeServer.server.url),
    );
    const [templateServerRequest, tableServerRequest] = await Promise.all([
      withFailureDeadline(
        api.waitForRequest("a", "native-standards-template", "server"),
        "The component-local template state did not reach its real server query gate",
      ),
      withFailureDeadline(
        api.waitForRequest("a", "native-standards-table", "server"),
        "The late native table row did not reach its real server query gate",
      ),
    ]);
    const standardsResponse = await withFailureDeadline(
      standardsResponsePending,
      "The progressive native standards shell did not reach its response headers",
    );

    expect(standardsResponse.status).toBe(200);
    expect(api.countRequests("a", "native-standards-template", "server")).toBe(1);
    expect(api.countRequests("a", "native-standards-table", "server")).toBe(1);

    templateServerRequest.release();
    tableServerRequest.release();
    const standardsDocument = await withFailureDeadline(
      standardsResponse.text(),
      "The fulfilled progressive template response did not finish",
    );

    const nodeLimitCases = [
      {
        phase: "native-template-node-limit-within",
        gateKey: "native-template-node-limit-within",
        templateId: "native-template-node-limit-within",
        elementCount: 4_087,
        outcome: "fulfilled",
      },
      {
        phase: "native-template-node-limit-over",
        gateKey: "native-template-node-limit-over",
        templateId: "native-template-node-limit-over",
        elementCount: 4_088,
        outcome: "server-progressive-limit",
      },
    ] as const;

    for (const nodeLimitCase of nodeLimitCases) {
      api.holdNext("a", nodeLimitCase.gateKey, "server");
      const nodeLimitResponsePending = resource.host.handle(
        new Request(new URL("/shared?phase=" + nodeLimitCase.phase, nativeServer.server.url)),
      );
      const nodeLimitRequestGate = await withFailureDeadline(
        api.waitForRequest("a", nodeLimitCase.gateKey, "server"),
        "The template-node case did not reach its real server query gate",
      );
      const nodeLimitResponse = await withFailureDeadline(
        nodeLimitResponsePending,
        "The captured host did not return its progressive shell while the query was held",
      );

      if (!nodeLimitResponse)
        throw new Error("The captured server host did not claim the template-node route");

      expect(nodeLimitResponse.status).toBe(200);
      expect(api.countRequests("a", nodeLimitCase.gateKey, "server")).toBe(1);
      const nodeLimitBody = nodeLimitResponse.text();

      if (nodeLimitCase.outcome === "server-progressive-limit") {
        const rejected = nodeLimitBody.then(
          () => {
            throw new Error("The node-limit region body resolved instead of rejecting");
          },
          (cause: unknown) => {
            expect(cause).toMatchObject({
              name: "RenderFault",
              kind: "server-progressive-limit",
              message:
                "A progressive boundary frame or control output exceeded its resolved byte limit",
            });
          },
        );

        nodeLimitRequestGate.release();

        await withFailureDeadline(
          rejected,
          "The actual node-limit region body did not reject for its expected fault",
        );

        continue;
      }

      nodeLimitRequestGate.release();

      const nodeLimitDocument = await withFailureDeadline(
        nodeLimitBody,
        "The within-limit template response did not finish after releasing its query gate",
      );
      const templateMarker = "<template id=" + JSON.stringify(nodeLimitCase.templateId) + ">";

      expect(nodeLimitDocument).toContain(templateMarker);
      expect(nodeLimitDocument.split("<x></x>").length - 1).toBe(nodeLimitCase.elementCount);
      expect(nodeLimitDocument).not.toContain("<x data-hesperia-key=");
    }

    const resumeScripts = [
      ...standardsDocument.matchAll(
        /<script type="module" src="([^"]+)"[^>]*data-hesperia-resume-entry="([^"]+)"[^>]*>/gu,
      ),
    ];

    expect(resumeScripts).toHaveLength(1);

    const resumeEntryURL = new URL(resumeScripts[0]![1]!, standardsResponse.url).href;

    for (const [browserIndex, browserName] of (
      ["chromium", "firefox", "webkit"] as const
    ).entries()) {
      api.holdNext("a", "native-standards-template", "server");
      api.holdNext("a", "native-standards-table", "server");
      driver = startBrowserDriver(
        nativeServer.server.url.href,
        "native-standards",
        resumeEntryURL,
        browserName,
      );

      const standardsShell = await withFailureDeadline(
        driver.nextEvent(),
        "The " + browserName + " native standards document did not reach its emitted-entry shell",
        30_000,
      );

      expect(standardsShell).toMatchObject({
        kind: "native-standards-shell-ready",
        entryURL: resumeEntryURL,
        entryRequestCount: 1,
        outerTemplatePresent: true,
        outerContentIsInert: true,
      });

      const [innerTemplateTerminal, tableTerminal] = await Promise.all([
        withFailureDeadline(
          api.waitForRequest("a", "native-standards-template", "server"),
          "The later inner-template output did not reach its real server gate",
        ),
        withFailureDeadline(
          api.waitForRequest("a", "native-standards-table", "server"),
          "The native table row did not reach its real server gate",
        ),
      ]);

      expect(api.countRequests("a", "native-standards-template", "server")).toBe(browserIndex + 2);
      expect(api.countRequests("a", "native-standards-table", "server")).toBe(browserIndex + 2);

      tableTerminal.release();
      await driver.sendCommand("release-native-standards-table");
      const entryReady = await withFailureDeadline(
        driver.nextEvent(),
        "The native table terminal did not arrive before the entry claim",
      );

      expect(entryReady).toMatchObject({
        kind: "native-standards-entry-ready",
        entryURL: resumeEntryURL,
        entryRequestCount: 1,
        tableLateRowPresent: true,
      });

      await driver.sendCommand("release-native-standards-entry");
      const outerClaimed = await withFailureDeadline(
        driver.nextEvent(),
        "The exact emitted entry did not claim and bind the outer template",
      );

      expect(outerClaimed).toMatchObject({
        kind: "native-standards-outer-claimed",
        entryURL: resumeEntryURL,
        entryJoined: true,
        templateRetained: true,
        contentRetained: true,
        nestedTemplateAbsent: true,
      });
      expect(innerTemplateTerminal.released).toBe(false);

      innerTemplateTerminal.release();
      await driver.sendCommand("release-native-standards-template");
      const observation = await withFailureDeadline(
        driver.nextEvent(),
        "The " + browserName + " native standards SSR scenario did not report its completed claim",
        30_000,
      );

      expect(observation.kind).toBe("native-standards-claimed");
      expect(observation.browser).toBe(browserName);
      expect(observation.rangeMarkerCount).toBeGreaterThan(0);
      expect(observation.templateContentRangeCount).toBeGreaterThan(0);
      expect(observation.nativeTableRangeCount).toBeGreaterThan(0);
      expect(observation.nativeTablePlacementMutationCount).toBe(0);
      expect(observation.nativeTableRangesRetained).toBe(true);
      expect(observation.nativeTableIdentities).toMatchObject({ sourceCountRetained: true });
      expect(observation.innerTemplateAdoption).toMatchObject({
        sameTemplate: true,
        adoptedAcrossDocuments: true,
        ownerDocumentIsCurrent: true,
        contentRetained: true,
        outerContentRetained: true,
        innerContentInert: true,
        innerContentOwnerDocumentDiffersFromOuter: true,
        tableRetained: true,
        rowsRetained: true,
        sourceCountRetained: true,
        adoptedDocumentContainsTemplate: true,
        adoptedDocumentIsSeparate: true,
      });
      expect(observation.innerNativeCreation).toMatchObject({
        nodePresent: true,
        value: "created after adoption",
        allocationObserved: true,
        allocationReturnedFinalNode: true,
        allocationReceiverMatchesContentDocument: true,
        allocationOwnerDocumentMatchesContent: true,
        allAllocationsUseContentDocument: true,
        allocationCount: expect.any(Number),
        finalOwnerDocumentMatchesContent: true,
        contentIsInert: true,
        restored: true,
      });
      expect(
        (observation.innerNativeCreation as Record<string, unknown>).methodsObserved,
      ).toContain("createTextNode");
      expect(observation.nestedTableRangeInitial).toEqual({
        rowAAndBShareImplicitBody: true,
        rangeRContainsRowAAndE: true,
        rangeRExcludesSiblingRowB: true,
        emptyEStartsBetweenAAndB: true,
        emptyEHasNoRow: true,
        emptyParentPContainsNestedQ: true,
        emptyQHasNoRow: true,
        nonemptyAncestorContainsRowBAndPAndQ: true,
        nonemptyAncestorHasActualRow: true,
        nonemptyAncestorPrecedesExplicitGroups: true,
        nonemptyAncestorMarkersShareActualParent: true,
        emptyParentsUseRecursiveAncestorSegmentParent: true,
        emptyParentsEndBeforeRecursiveAncestorSegmentEnd: true,
        rangeRAndEUseSameActualParent: true,
        emptyParentPrecedesExplicitGroups: true,
        explicitGroupsAreActualTbodySiblings: true,
      });
      expect(observation.nestedRowEAllocation).toMatchObject({
        rowPresent: true,
        allocationObserved: true,
        allocationReturnedFinalRow: true,
        receiverMatchesContentDocument: true,
        ownerDocumentMatchesContent: true,
        rowBetweenASiblingB: true,
      });
      const rowEAllocation = observation.nestedRowEAllocation;

      if (
        typeof rowEAllocation !== "object" ||
        rowEAllocation === null ||
        !("allocationMethod" in rowEAllocation) ||
        typeof rowEAllocation.allocationMethod !== "string"
      )
        throw new Error("The nested row E allocation omitted its method");

      expect(["createElement", "createElementNS"]).toContain(rowEAllocation.allocationMethod);
      expect(observation.nestedEmptyParentRowAllocation).toMatchObject({
        rowPresent: true,
        allocationObserved: true,
        allocationReturnedFinalRow: true,
        receiverMatchesContentDocument: true,
        ownerDocumentMatchesContent: true,
        rowAfterSiblingBeforeExplicitGroup: true,
      });
      const emptyParentRowAllocation = observation.nestedEmptyParentRowAllocation;

      if (
        typeof emptyParentRowAllocation !== "object" ||
        emptyParentRowAllocation === null ||
        !("allocationMethod" in emptyParentRowAllocation) ||
        typeof emptyParentRowAllocation.allocationMethod !== "string"
      )
        throw new Error("The nested empty parent allocation omitted its method");

      expect(["createElement", "createElementNS"]).toContain(
        emptyParentRowAllocation.allocationMethod,
      );
      expect(observation.nestedEmptyRangeTransitions).toEqual({
        rowERemoved: true,
        rowQRemoved: true,
        eRangeRetainedAndEmpty: true,
        rRangeRetainsAAndNestedE: true,
        pRangeRetainsNestedQ: true,
        nonemptyAncestorRetainsRowBAndEmptyParent: true,
        qRangeRetainedAndEmpty: true,
        rowAAndBShareOriginalImplicitBody: true,
        emptyParentStillBeforeBothExplicitGroups: true,
      });
      expect(observation.nestedTableAfterUpdate).toEqual({
        tableRetained: true,
        groupsRetained: true,
        groupOrderReversed: true,
        rowsRetained: true,
        sourceCountRetained: true,
        markersRetained: true,
      });
      expect(observation.nativeTableInputBefore).toEqual({
        value: "preclaim table edit",
        selectionStart: 2,
        selectionEnd: 9,
      });
      expect(observation.nativeTableInputAfter).toEqual(observation.nativeTableInputBefore);
      expect(observation.stableRangesRetained).toBe(true);
      expect(observation.scalarChildrenHaveNoMarkers).toBe(true);
      expect(observation).toMatchObject({
        documentStatus: 200,
        entryURL: resumeEntryURL,
        entryRequestCount: 1,
        preclaimText: "preclaim native edit",
        postclaimText: "preclaim native edit",
        textContentAttribute: null,
        afterUpdate: "updated after claim",
        templateContentRangeCount: expect.any(Number),
        nativeTableIdentities: {
          table: true,
          groups: true,
          rows: true,
          sourceCountRetained: true,
        },
        templateValues: {
          updated: "updated template-local state",
          nestedUpdated: "updated template-local state",
          lateText: "created after claim",
          lateTextOwnerDocumentMatches: true,
          templateContentUsesInertDocument: true,
        },
        templateIdentities: {
          template: true,
          content: true,
          value: true,
          lateOutput: true,
          lateText: true,
          updateButton: true,
          nestedTemplate: true,
          nestedContent: true,
          nestedValue: true,
          valueText: true,
          nestedValueText: true,
          customElement: true,
          inertScript: true,
          cloneIsDistinct: true,
          importIsDistinct: true,
          clonedNodesUseDocument: true,
          importedNodesUseDocument: true,
          cloneProbeConnected: "true",
          importProbeConnected: "true",
          originalProbeRemainsInert: null,
          cloneScriptRetained: true,
          importScriptRetained: true,
          cloneScriptData: true,
          importScriptData: true,
        },
        identities: {
          nativeRoot: true,
          headTitle: true,
          headStyle: true,
          headScript: true,
          aria: true,
          label: true,
          output: true,
          textContent: true,
          svg: true,
          svgTitle: true,
          textarea: true,
          explicitTable: true,
          explicitBody: true,
          explicitRow: true,
          impliedTable: true,
          impliedBody: true,
          impliedRow: true,
        },
        aria: { hidden: "false", busy: "true", labelPresent: false },
        label: { for: "native-standards-input", htmlFor: "native-standards-input" },
        output: { for: "native-standards-input", htmlFor: "native-standards-input" },
        nativeHeadBeforeClaim: {
          title: "Native managed <title> & initial",
          titleText: "Native managed <title> & initial",
          managedMeta: ["first", "second"],
          managedLink: [
            {
              rel: "alternate",
              href: "/native-managed.json",
              type: "application/json",
            },
          ],
          conditionalMetaCount: 0,
          activationFixedMeta: ["first-registered", "second-registered"],
          activationReactiveMeta: [
            "first: Native managed <title> & initial",
            "second: Native managed <title> & initial",
          ],
          sharedState: "Native managed <title> & initial",
          literalMeta: {
            id: "native-literal-meta",
            name: "native-literal",
            content: "preserved",
          },
          literalLink: {
            id: "native-literal-link",
            rel: "alternate",
            href: "/native-literal.json",
            type: "application/json",
          },
        },
        callbackRunsAfterClaim: 0,
        conditionalCallbackRunsAfterClaim: 0,
        activationCallbackRunsAfterClaim: 0,
        metadataArgumentEvaluationsAfterClaim: 0,
        callbackRunsAfterUpdate: 1,
        conditionalCallbackRunsAfterUpdate: 0,
        activationCallbackRunsAfterUpdate: 2,
        metadataArgumentEvaluationsAfterUpdate: 0,
        callbackRunsAfterWithdrawal: 2,
        conditionalCallbackRunsAfterWithdrawal: 0,
        activationCallbackRunsAfterWithdrawal: 4,
        metadataArgumentEvaluationsAfterWithdrawal: 0,
        titleAnchorRetainedAfterWithdrawal: true,
        managedHeadAfterUpdate: {
          title: "Native managed <title> & updated",
          titleText: "Native managed <title> & updated",
          managedMeta: ["first", "second"],
          managedLinkCount: 1,
          activationFixedMeta: ["first-registered", "second-registered"],
          activationReactiveMeta: [
            "first: Native managed <title> & updated",
            "second: Native managed <title> & updated",
          ],
          sharedState: "Native managed <title> & updated",
          conditionalMetaCount: 0,
          literalMeta: {
            id: "native-literal-meta",
            name: "native-literal",
            content: "preserved",
          },
          literalLink: {
            id: "native-literal-link",
            rel: "alternate",
            href: "/native-literal.json",
            type: "application/json",
          },
        },
        managedNodeIdentityAfterUpdate: {
          title: true,
          meta: [true, true],
          link: true,
          activationFixed: [true, true],
          activationReactive: [true, true],
          sharedState: true,
          literalMeta: true,
          literalLink: true,
        },
        title: "Authored prefix:Progressive <route> & adoption",
        styleText: "#native-standards { --source: <style>&native; }",
        jsonText: '{"payload":"<script>&native"}',
        textareaText: "\n<initial>&tail",
        rowParents: { explicit: "TBODY", implied: "TBODY" },
        svgNamespace: "http://www.w3.org/2000/svg",
        svgClass: "native-svg-class",
        svgTitleText: "SVG <title> & marker",
      });

      const standardsStatus = await driver.child.exited;
      const standardsErrors = await driver.stderr;

      if (standardsStatus !== 0 || standardsErrors.length)
        throw new Error(
          "The " +
            browserName +
            " native standards browser scenario failed (" +
            standardsStatus +
            ")\n" +
            standardsErrors,
        );
    }
  } catch (cause) {
    failure = { value: cause };
  } finally {
    const cleanupFailures: unknown[] = [];

    try {
      api.releaseAll();
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    if (driver && driver.child.exitCode === null) {
      try {
        driver.child.kill();
      } catch (cause) {
        cleanupFailures.push(cause);
      }

      try {
        await driver.child.exited;
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    if (driver) {
      try {
        const status = await driver.child.exited;
        const errors = await driver.stderr;

        if (status !== 0 && !failure)
          cleanupFailures.push(new Error(`The browser driver exited during cleanup (${status})`));

        if (errors.length) cleanupFailures.push(new Error(`Browser driver stderr:\n${errors}`));
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    try {
      await nativeServer?.close();
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    try {
      await api.close();
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    try {
      await rm(root, { recursive: true, force: true });
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    if (failure && cleanupFailures.length) {
      // oxlint-disable-next-line no-unsafe-finally -- Preserve the original failure alongside cleanup failures.
      throw new AggregateError(
        [failure.value, ...cleanupFailures],
        "The progressive fixture failed and cleanup also failed",
        { cause: failure.value },
      );
    }

    if (cleanupFailures.length)
      // oxlint-disable-next-line no-unsafe-finally -- Report cleanup failures after the fixture finishes.
      throw new AggregateError(cleanupFailures, "The progressive fixture cleanup failed");
  }

  if (failure) throw failure.value;
}, 180_000);

test("progressive route outcomes resume checked errors and dynamic not-found views", async () => {
  const projectParent = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(projectParent, { recursive: true });

  const root = await mkdtemp(join(projectParent, "progressive-route-outcomes-"));
  const api = createApiGateServer();
  let nativeServer: Awaited<ReturnType<typeof createBunHostServer>> | undefined;
  let driver: BrowserDriver | undefined;
  let failure: { readonly value: unknown } | undefined;
  const notFoundRequests: {
    readonly controller: AbortController;
    readonly completion: Promise<
      | { readonly kind: "response"; readonly response: Response; readonly body: string }
      | { readonly kind: "failure"; readonly cause: unknown }
    >;
  }[] = [];

  try {
    for (const filename of applicationFiles) {
      const target = join(root, filename);

      await mkdir(resolve(target, ".."), { recursive: true });
      await copyFile(join(applicationFixture, filename), target);
    }

    await writeFile(
      join(root, "api-base.ts"),
      "export const apiOrigin = " + JSON.stringify(api.origin) + ";\n",
    );

    const outcomePageFilename = join(root, "src/routes/pending/[id]/+page.tsx");
    const outcomePageOriginal = await readFile(outcomePageFilename, "utf8");
    let outcomePageSource = outcomePageOriginal;

    if (!outcomePageSource.includes('import * as client from "hesperia/client";'))
      outcomePageSource = outcomePageSource.replace(
        'import type { Page } from "hesperia";',
        'import type { Page } from "hesperia";' +
          String.fromCharCode(10) +
          'import * as client from "hesperia/client";',
      );

    outcomePageSource = outcomePageSource.replace(
      '  const ownRouteDataReader = props.routeData["/pending/[id]"];',
      '  const ownRouteDataReader = props.routeData["/pending/[id]"];' +
        String.fromCharCode(10) +
        "  const localState = client.state(0);",
    );
    outcomePageSource = outcomePageSource.replace(
      '      {routeId === "route-data" ? (',
      '      {(routeId === "route-data" || routeId === "route-outcome") ? (',
    );
    outcomePageSource = outcomePageSource.replace(
      [
        '          <button id="read-route-data" on:click={readRouteData}>',
        "            Read route data",
        "          </button>",
        '          <output id="route-data-observation" data-checked="false" />',
      ].join(String.fromCharCode(10)),
      [
        '          <button id="read-route-data" on:click={readRouteData}>',
        "            Read route data",
        "          </button>",
        '          <button id="route-data-local-state" on:click={() => localState.update((current) => current + 1)}>{localState()}</button>',
        '          <output id="route-data-observation" data-checked="false" />',
      ].join(String.fromCharCode(10)),
    );
    outcomePageSource = outcomePageSource.replace(
      "  const readRouteData = () => {",
      [
        '  if (routeId === "route-outcome" && (term === "cancel" || term === "cancel-registered"))',
        '    await apiA.message("pending:route-outcome-page-metadata-after-registration:" + term);',
        "",
        "  const readRouteData = () => {",
      ].join(String.fromCharCode(10)),
    );

    if (
      !outcomePageSource.includes("client.state(0)") ||
      !outcomePageSource.includes('routeId === "route-outcome"') ||
      !outcomePageSource.includes("route-data-local-state")
    )
      throw new Error("The route-outcome Page has no local-state and routeData proof controls");

    if (!outcomePageSource.includes("pending:route-outcome-page-metadata-after-registration:"))
      throw new Error("The route-outcome Page has no post-registration cancellation await");

    await writeFile(outcomePageFilename, outcomePageSource);

    const outcomeLayoutFilename = join(root, "src/routes/pending/[id]/+layout.tsx");
    const outcomeLayoutOriginal = await readFile(outcomeLayoutFilename, "utf8");
    let outcomeLayoutSource = outcomeLayoutOriginal.replace(
      '  const ownRouteDataReader = props.routeData["/pending/[id]"];',
      '  const ownRouteDataReader = props.routeData["/pending/[id]"];' +
        String.fromCharCode(10) +
        "  const metadataRevision = client.state(props.params.id);",
    );

    outcomeLayoutSource = outcomeLayoutSource.replace(
      '      {props.params.id === "route-data" ? (',
      '      {(props.params.id === "route-data" || props.params.id === "route-outcome") ? (',
    );
    outcomeLayoutSource = outcomeLayoutSource.replace(
      '        meta: [{ name: "pending-layout-owner", content: props.params.id }],',
      '        meta: [{ name: "pending-layout-owner", content: metadataRevision() }],',
    );
    outcomeLayoutSource = outcomeLayoutSource.replace(
      "      {props.children()}",
      [
        '      {props.params.id === "route-outcome" ? (',
        '        <button id="pending-layout-metadata-update" on:click={() => metadataRevision.update((value) => value + "-updated")}>',
        "          Update layout metadata",
        "        </button>",
        "      ) : null}",
        "      {props.children()}",
      ].join(String.fromCharCode(10)),
    );

    if (
      !outcomeLayoutSource.includes("metadataRevision()") ||
      !outcomeLayoutSource.includes("pending-layout-metadata-update") ||
      !outcomeLayoutSource.includes("const metadataRevision = client.state(props.params.id);")
    )
      throw new Error("The route-outcome layout has no retained metadata State proof");

    await writeFile(outcomeLayoutFilename, outcomeLayoutSource);

    const rootRouteFilename = join(root, "src/routes/+route.ts");
    const rootRouteOriginal = await readFile(rootRouteFilename, "utf8");
    const rootOutcomeLoad = [
      '  if (url.pathname.startsWith("/pending/route-outcome")) {',
      "    routeLoadRequests.add(request);",
      '    const mode = url.searchParams.get("mode") ?? "nearest";',
      '    await waitForRouteDataGate("a", "route-outcome-root-" + mode, request);',
      '    return url.searchParams.get("root") === "undefined" ? undefined : sharedRouteValue;',
      "  }",
      "",
      '  if (url.pathname !== "/pending/route-data") return undefined;',
    ].join("\n");
    const rootRouteSource = rootRouteOriginal.replace(
      '  if (url.pathname !== "/pending/route-data") return undefined;',
      rootOutcomeLoad,
    );

    if (rootRouteSource === rootRouteOriginal)
      throw new Error("The root route fixture has no checked route-data insertion point");

    await writeFile(rootRouteFilename, rootRouteSource);

    const childRouteFilename = join(root, "src/routes/pending/[id]/+route.ts");
    const childRouteOriginal = await readFile(childRouteFilename, "utf8");
    const childOutcomeLoad = [
      '  if (params.id === "route-outcome") {',
      "    const url = new URL(request.url);",
      '    const mode = url.searchParams.get("mode") ?? "nearest";',
      "    if (!hasRecordedRouteLoadRequest(request)) {",
      '      await waitForRouteDataGate("b", "route-outcome-request-mismatch", request);',
      '      throw new Error("The root and child loaders received different Request references");',
      "    }",
      '    await waitForRouteDataGate("b", "route-outcome-own-" + mode, request);',
      '    if (mode !== "not-found" && mode !== "page") throw new Error("ROUTE_OUTCOME_LOADER_FAILURE:" + mode);',
      '    return { marker: mode === "page" ? "route-outcome-page" : "route-outcome-own", shared: sharedRouteValue };',
      "  }",
      "",
      '  if (params.id === "route-42") {',
    ].join("\n");
    const childRouteSource = childRouteOriginal.replace(
      '  if (params.id === "route-42") {',
      childOutcomeLoad,
    );

    if (childRouteSource === childRouteOriginal)
      throw new Error("The child route fixture has no checked Request loader insertion point");

    await writeFile(childRouteFilename, childRouteSource);

    const writeAuthoredSource = async (filename: string, lines: readonly string[]) => {
      const target = join(root, filename);

      await mkdir(resolve(target, ".."), { recursive: true });
      await writeFile(target, lines.join("\n") + "\n");
    };

    await writeAuthoredSource("src/routes/+layout.tsx", [
      'import type { Page, Rendered } from "hesperia";',
      "",
      "export default function OutcomeRootLayout(props: Page.Props<{ children: Rendered }>) {",
      '  return <section id="outcome-root-layout">{props.children()}</section>;',
      "}",
    ]);

    await writeAuthoredSource("src/routes/+error.tsx", [
      'import type { Page } from "hesperia";',
      "",
      "export default function OutcomeRootError(",
      "  props: Page.Props<{ queryParams: { mode?: string; term?: string }; error: unknown }>,",
      ") {",
      '  const rootReader = props.routeData["/"];',
      "  const read = () => {",
      "    const rootValue = rootReader?.();",
      '    const output = document.querySelector<HTMLOutputElement>("#outcome-observation");',
      '    if (!output) throw new Error("The root error observation output is missing");',
      '    output.dataset.checked = "true";',
      '    output.dataset.rootPresent = String(Object.hasOwn(props.routeData, "/"));',
      '    output.dataset.rootReaderIdentity = String(rootReader === props.routeData["/"]);',
      "    output.dataset.rootWholeUndefined = String(rootReader !== undefined && rootValue === undefined);",
      '    output.dataset.term = props.queryParams().get("term") ?? "missing";',
      "  };",
      "",
      "  return (",
      '    <main id="outcome-root-error">',
      '      <button id="outcome-read" on:click={read}>Read root error data</button>',
      '      <output id="outcome-observation" data-checked="false" />',
      "    </main>",
      "  );",
      "}",
    ]);

    await writeAuthoredSource("src/routes/pending/+error.tsx", [
      'import type { Page } from "hesperia";',
      "",
      "export default function OutcomePendingError(",
      "  props: Page.Props<{ queryParams: { mode?: string; term?: string }; error: unknown }>,",
      ") {",
      '  if (props.queryParams().get("mode") === "default")',
      '    throw new Error("ROUTE_OUTCOME_OUTER_FAILURE");',
      '  const rootReader = props.routeData["/"];',
      "  const read = () => {",
      "    const rootValue = rootReader?.();",
      '    const output = document.querySelector<HTMLOutputElement>("#outcome-observation");',
      '    if (!output) throw new Error("The pending error observation output is missing");',
      '    output.dataset.checked = "true";',
      '    output.dataset.rootPresent = String(Object.hasOwn(props.routeData, "/"));',
      '    output.dataset.rootReaderIdentity = String(rootReader === props.routeData["/"]);',
      "    output.dataset.rootWholeUndefined = String(rootReader !== undefined && rootValue === undefined);",
      '    output.dataset.term = props.queryParams().get("term") ?? "missing";',
      "  };",
      "",
      "  return (",
      '    <main id="outcome-pending-error">',
      '      <button id="outcome-read" on:click={read}>Read pending error data</button>',
      '      <output id="outcome-observation" data-checked="false" />',
      "    </main>",
      "  );",
      "}",
    ]);

    await writeAuthoredSource("src/routes/pending/[id]/+error.tsx", [
      'import type { Page } from "hesperia";',
      'import * as client from "hesperia/client";',
      "",
      "export default function OutcomeChildError(",
      "  props: Page.Props<{ queryParams: { mode?: string; term?: string }; error: unknown }>,",
      ") {",
      '  const mode = props.queryParams().get("mode");',
      '  if (mode === "empty") return null;',
      '  if (mode === "outer" || mode === "default")',
      '    throw new Error("ROUTE_OUTCOME_CHILD_VIEW_FAILURE:" + mode);',
      "  client.metadata({",
      '    title: "Route outcome child Error: " + props.params.id + " | " + (props.queryParams().get("term") ?? "missing"),',
      '    meta: [{ name: "route-outcome-selection", content: "child-error" }],',
      "  });",
      '  const rootReader = props.routeData["/"];',
      '  const ownReader = props.routeData["/pending/[id]"];',
      "  const localState = client.state(0);",
      "  const read = () => {",
      "    const rootValue = rootReader?.();",
      "    const ownValue = ownReader?.();",
      '    const output = document.querySelector<HTMLOutputElement>("#outcome-observation");',
      '    if (!output) throw new Error("The child error observation output is missing");',
      '    output.dataset.checked = "true";',
      '    output.dataset.rootPresent = String(Object.hasOwn(props.routeData, "/"));',
      '    output.dataset.rootReaderIdentity = String(rootReader === props.routeData["/"]);',
      "    output.dataset.rootWholeUndefined = String(rootReader !== undefined && rootValue === undefined);",
      '    output.dataset.ownPresent = String(Object.hasOwn(props.routeData, "/pending/[id]"));',
      '    output.dataset.ownReaderIdentity = String(ownReader !== undefined && ownReader === props.routeData["/pending/[id]"]);',
      '    output.dataset.ownMarker = ownValue && typeof ownValue === "object" && "marker" in ownValue ? String(ownValue.marker) : "missing";',
      '    output.dataset.sharedAlias = String(typeof ownValue === "object" && ownValue !== null && "shared" in ownValue && ownValue.shared === rootValue);',
      "    output.dataset.routeParam = props.params.id;",
      '    output.dataset.term = props.queryParams().get("term") ?? "missing";',
      "  };",
      "",
      "  return (",
      '    <main id="outcome-child-error" data-route-param={props.params.id} data-route-term={props.queryParams().get("term") ?? "missing"}>',
      '      <button id="route-outcome-local-state" on:click={() => localState.update((current) => current + 1)}>{localState()}</button>',
      '      <a id="route-outcome-page-link" href="/pending/route-outcome?mode=page&amp;term=kept">Continue to the completed Page</a>',
      '      <button id="outcome-read" on:click={read}>Read child error data</button>',
      '      <output id="outcome-observation" data-checked="false" />',
      "    </main>",
      "  );",
      "}",
    ]);

    await writeAuthoredSource("src/routes/pending/[id]/+not-found.tsx", [
      'import type { Page } from "hesperia";',
      "",
      "export default function OutcomeNotFound(",
      "  props: Page.Props<{ queryParams: { term?: string } }>,",
      ") {",
      '  const rootReader = props.routeData["/"];',
      '  const ownReader = props.routeData["/pending/[id]"];',
      "  const read = () => {",
      "    const rootValue = rootReader();",
      "    const ownValue = ownReader();",
      '    const output = document.querySelector<HTMLOutputElement>("#outcome-observation");',
      '    if (!output) throw new Error("The not-found observation output is missing");',
      '    output.dataset.checked = "true";',
      '    output.dataset.rootPresent = String(Object.hasOwn(props.routeData, "/"));',
      '    output.dataset.rootReaderIdentity = String(rootReader === props.routeData["/"]);',
      "    output.dataset.rootWholeUndefined = String(rootValue === undefined);",
      '    output.dataset.ownPresent = String(Object.hasOwn(props.routeData, "/pending/[id]"));',
      '    output.dataset.ownReaderIdentity = String(ownReader === props.routeData["/pending/[id]"]);',
      '    output.dataset.ownMarker = ownValue && typeof ownValue === "object" && "marker" in ownValue ? String(ownValue.marker) : "missing";',
      '    output.dataset.sharedAlias = String(typeof ownValue === "object" && ownValue !== null && "shared" in ownValue && ownValue.shared === rootValue);',
      "    output.dataset.routeParam = props.params.id;",
      '    output.dataset.term = props.queryParams().get("term") ?? "missing";',
      "  };",
      "",
      "  return (",
      '    <main id="outcome-not-found" data-route-param={props.params.id}>',
      '      <button id="outcome-read" on:click={read}>Read not-found data</button>',
      '      <output id="outcome-observation" data-checked="false" />',
      "    </main>",
      "  );",
      "}",
    ]);

    const build = await prepareBuild(root).catch((cause: unknown) => {
      if (cause instanceof ProjectError)
        throw new Error(JSON.stringify(cause.diagnostics, null, 2), { cause });

      throw cause;
    });
    const capture = await readTargetedBuild(await writeBuild(root, build));

    if (!isInProcessTargetedCapture(capture))
      throw new TypeError("The route outcome fixture requires its native server host");

    const resource = await createTargetedHost(capture);

    if (resource.kind !== "server")
      throw new TypeError("The route outcome fixture requires its native server host");

    nativeServer = await createBunHostServer(resource, {
      hostname: "127.0.0.1",
      port: 0,
    });
    driver = startBrowserDriver(nativeServer.server.url.href, "route-outcomes");

    const visit = async (mode: string) => {
      const rootKey = "route-outcome-root-" + mode;
      const ownKey = "route-outcome-own-" + mode;

      api.holdNext("a", rootKey, "server");
      api.holdNext("b", ownKey, "server");
      await driver!.sendCommand("route-outcome-" + mode);

      const rootGate = await withFailureDeadline(
        waitForRequestOrDriverExit(api, driver!, "a", rootKey, "server"),
        "The route outcome root loader did not reach its held original Request",
      );

      expect(api.countRequests("b", ownKey, "server")).toBe(0);
      expect(rootGate.request.signal.aborted).toBe(false);
      rootGate.release();

      const ownGate = await withFailureDeadline(
        waitForRequestOrDriverExit(api, driver!, "b", ownKey, "server"),
        "The route outcome child loader did not follow the root loader",
      );

      expect(ownGate.sequence).toBeGreaterThan(rootGate.sequence);
      expect(ownGate.request.signal.aborted).toBe(false);
      ownGate.release();

      const event = await withFailureDeadline(
        driver!.nextEvent(),
        "The resumed route outcome view did not report its live observation",
      );

      expect(event.kind).toBe("route-outcome-observed");
      expect(event.mode).toBe(mode);
      expect(event.status).toBe(mode === "not-found" ? 404 : 500);
      expect(api.countRequests("b", "route-outcome-request-mismatch", "server")).toBe(0);
      expect(api.countRequests("a", rootKey, "browser")).toBe(0);
      expect(api.countRequests("b", ownKey, "browser")).toBe(0);

      return event;
    };

    const visitRefusal = async (refusal: "declaration" | "boundary" | "query") => {
      const rootKey = "route-outcome-root-nearest";
      const ownKey = "route-outcome-own-nearest";
      const previousRootCount = api.countRequests("a", rootKey, "server");
      const previousOwnCount = api.countRequests("b", ownKey, "server");

      api.holdNext("a", rootKey, "server");
      api.holdNext("b", ownKey, "server");
      await driver!.sendCommand("route-outcome-refuse-" + refusal);

      const rootGate = await withFailureDeadline(
        waitForRequestOrDriverExit(api, driver!, "a", rootKey, "server"),
        "A refusal case did not reach its original root loader Request",
      );

      expect(api.countRequests("b", ownKey, "server")).toBe(previousOwnCount);
      expect(rootGate.request.signal.aborted).toBe(false);
      rootGate.release();

      const ownGate = await withFailureDeadline(
        waitForRequestOrDriverExit(api, driver!, "b", ownKey, "server"),
        "A refusal case did not reach its original child loader Request",
      );

      expect(ownGate.sequence).toBeGreaterThan(rootGate.sequence);
      expect(api.countRequests("a", rootKey, "server")).toBe(previousRootCount + 1);
      expect(api.countRequests("b", ownKey, "server")).toBe(previousOwnCount + 1);
      expect(ownGate.request.signal.aborted).toBe(false);
      ownGate.release();

      const event = await withFailureDeadline(
        driver!.nextEvent(),
        "A crossed route declaration, boundary or query authority was not refused",
      );

      expect(event.kind).toBe("route-outcome-refused");
      expect(event.refusal).toBe(refusal);
      expect(event.status).toBe(500);
      expect(event.pageUrl).toContain("mode=nearest&term=kept&root=undefined");
      expect(api.countRequests("b", "route-outcome-request-mismatch", "server")).toBe(0);
      expect(api.countRequests("a", rootKey, "browser")).toBe(0);
      expect(api.countRequests("b", ownKey, "browser")).toBe(0);
      return event;
    };

    const nearest = await visit("nearest");

    expect(nearest).toMatchObject({
      rootLayoutCount: 1,
      childLayoutCount: 0,
      childErrorCount: 1,
      pendingErrorCount: 0,
      rootErrorCount: 0,
      metadataHead: {
        title: "Route outcome child Error: route-outcome | kept",
        selectedErrorMeta: "child-error",
        selectedErrorMetaCount: 1,
        pageMeta: null,
      },
      observation: {
        rootPresent: "true",
        rootReaderIdentity: "true",
        rootWholeUndefined: "true",
        ownPresent: "false",
        ownReaderIdentity: "false",
        ownMarker: "missing",
        sharedAlias: "false",
        routeParam: "route-outcome",
        term: "kept",
      },
    });

    const pageRootKey = "route-outcome-root-page";
    const pageOwnKey = "route-outcome-own-page";
    const pageTerminalKey = "pending:route-outcome-page-refresh:kept";
    const beforePageRefresh = api.lastRequestSequence();

    api.holdNext("a", pageRootKey, "server");
    api.holdNext("b", pageOwnKey, "server");
    api.holdNext("a", pageTerminalKey, "browser");
    await driver.sendCommand("route-outcome-refresh-page");

    const pageRootGate = await withFailureDeadline(
      waitForRequestAfter(api, driver, "a", pageRootKey, "server", beforePageRefresh),
      "The Error-to-Page navigation did not reach its original root loader Request",
    );

    expect(pageRootGate.request.signal.aborted).toBe(false);
    expect(api.countRequests("b", pageOwnKey, "server")).toBe(0);

    const staleError = await withFailureDeadline(
      driver.nextEvent(),
      "The selected Error view did not remain visible while the destination root loader was held",
    );

    expect(staleError.kind).toBe("route-outcome-refresh-stale");
    expect(staleError.sameErrorNode).toBe(true);
    expect(staleError.errorConnected).toBe(true);
    expect(staleError.rootWholeUndefined).toBe(true);
    expect(staleError.ownPresent).toBe(false);
    expect(staleError.ownMarker).toBe("missing");
    expect(staleError.observation).toMatchObject({
      rootWholeUndefined: "true",
      ownPresent: "false",
      ownMarker: "missing",
    });
    expect(staleError.localStateCount).toBe("1");
    expect(staleError.metadata).toEqual({
      title: "Route outcome child Error: route-outcome | kept",
      selectedErrorMeta: "child-error",
      pageMeta: null,
    });

    pageRootGate.release();

    const pageOwnGate = await withFailureDeadline(
      waitForRequestAfter(api, driver, "b", pageOwnKey, "server", pageRootGate.sequence),
      "The successful Page child loader did not follow its root loader on the same refresh",
    );

    expect(pageOwnGate.sequence).toBeGreaterThan(pageRootGate.sequence);
    expect(pageOwnGate.request.signal.aborted).toBe(false);
    pageOwnGate.release();

    const pageTerminalGate = await withFailureDeadline(
      api.waitForRequest("a", pageTerminalKey, "browser"),
      "The actual Page did not reach its held asynchronous terminal",
    );

    expect(pageTerminalGate.request.signal.aborted).toBe(false);
    await driver.sendCommand("inspect-route-outcome-page-metadata-pending");
    const pendingPageMetadata = await withFailureDeadline(
      driver.nextEvent(),
      "The selected layout metadata was not observed while the Page remained pending",
    );

    expect(pendingPageMetadata).toMatchObject({
      kind: "route-outcome-page-metadata-pending",
      title: "Pending layout <route> & waiting",
      loadingCount: 1,
      pageCount: 0,
      layoutMeta: "route-outcome",
      pageMeta: null,
      errorMeta: null,
      layoutLinkCount: 1,
      pageLinkCount: 0,
    });
    pageTerminalGate.release();
    await driver.sendCommand("release-route-outcome-page-query");

    const completedPage = await withFailureDeadline(
      driver.nextEvent(),
      "The completed Page did not report the result of its actual route-loader Request",
    );

    expect(completedPage).toMatchObject({
      kind: "route-outcome-observed",
      mode: "page",
      status: 200,
      contentType: "application/vnd.hesperia.route-data+json;version=1",
      pageCount: 1,
      layoutCount: 1,
      errorCount: 0,
      page: {
        rootReaderIdentity: "true",
        ownReaderIdentity: "true",
        rootMarker: "route-data-root",
        ownAvailable: "true",
        ownMarker: "route-outcome-page",
        sharedAlias: "true",
      },
      layout: {
        rootReaderIdentity: "true",
        ownReaderIdentity: "true",
        rootMarker: "route-data-root",
        ownAvailable: "true",
        ownMarker: "route-outcome-page",
        sharedAlias: "true",
      },
      metadata: {
        title: "Pending Page: route-outcome | kept",
        selectedErrorMetaCount: 0,
        layoutMeta: "route-outcome",
        layoutMetaCount: 1,
        sameLayoutMetadataNodeAfterPage: true,
        pageMeta: "route-outcome",
        pageLink: "/pending/route-outcome.json",
        sameTitleTextAnchorDuringPage: true,
      },
    });
    expect(completedPage.url).toContain("/pending/route-outcome?mode=page&term=kept");
    expect(api.countRequests("a", pageRootKey, "server")).toBe(1);
    expect(api.countRequests("b", pageOwnKey, "server")).toBe(1);
    expect(api.countRequests("a", pageRootKey, "browser")).toBe(0);
    expect(api.countRequests("b", pageOwnKey, "browser")).toBe(0);

    const pageMetadataUpdated = await withFailureDeadline(
      driver.nextEvent(),
      "The existing layout and Page metadata sources did not remain reactive after Page growth",
    );

    expect(pageMetadataUpdated).toEqual({
      kind: "route-outcome-page-metadata-updated",
      title: "Pending Page: route-outcome | kept updated",
      layoutMeta: "route-outcome-updated",
      layoutMetaCount: 1,
      pageMeta: "route-outcome",
      pageMetaCount: 1,
      pageLink: "/pending/route-outcome.json",
      pageLinkCount: 1,
      sameLayoutMetadataNode: true,
      samePageMetadataNode: true,
      samePageMetadataLink: true,
      sameTitleElement: true,
      sameTitleTextAnchor: true,
      announcements: ["Pending layout <route> & waiting"],
    });

    const historyRestored = await withFailureDeadline(
      driver.nextEvent(),
      "Browser history did not restore the selected Error metadata owner",
    );

    expect(historyRestored).toEqual({
      kind: "route-outcome-history-restored",
      title: "Route outcome child Error: route-outcome | kept",
      selectedErrorMetaCount: 1,
      sameErrorMetadataNode: true,
      sameTitleElement: true,
      sameTitleTextAnchor: true,
      pageMetadataNodeDisconnected: true,
      pageMetadataLinkDisconnected: true,
    });

    const beforeMetadataError = api.lastRequestSequence();

    api.holdNext("a", pageRootKey, "server");
    api.holdNext("b", pageOwnKey, "server");
    await driver.sendCommand("route-outcome-metadata-read-failure");
    const metadataErrorRootGate = await withFailureDeadline(
      waitForRequestAfter(api, driver, "a", pageRootKey, "server", beforeMetadataError),
      "The metadata-read-failure Page did not reach its root route-loader Request",
    );

    expect(metadataErrorRootGate.request.signal.aborted).toBe(false);
    metadataErrorRootGate.release();
    const metadataErrorOwnGate = await withFailureDeadline(
      waitForRequestAfter(api, driver, "b", pageOwnKey, "server", metadataErrorRootGate.sequence),
      "The metadata-read-failure Page did not reach its child route-loader Request",
    );

    expect(metadataErrorOwnGate.request.signal.aborted).toBe(false);
    metadataErrorOwnGate.release();
    const metadataReadFailure = await withFailureDeadline(
      driver.nextEvent(),
      "The failing metadata callback did not select its real Error view",
    );

    expect(metadataReadFailure).toEqual({
      kind: "route-outcome-metadata-read-failed",
      title: "Route outcome child Error: route-outcome | metadata-error",
      routeTerm: "metadata-error",
      selectedErrorMeta: "child-error",
      pageMetaCount: 0,
      presentation: {
        order: expect.arrayContaining(["title", "announcement"]),
        announcements: ["Route outcome child Error: route-outcome | metadata-error"],
      },
    });
    const metadataErrorPresentation = metadataReadFailure.presentation as {
      readonly order: readonly string[];
      readonly announcements: readonly string[];
    };

    expect(metadataErrorPresentation.order.indexOf("title")).toBeLessThan(
      metadataErrorPresentation.order.indexOf("announcement"),
    );

    const cancelledPageKey = "pending:route-outcome-page-refresh:cancel";

    api.holdNext("a", cancelledPageKey, "browser");
    await driver.sendCommand("route-outcome-cancel-page-metadata");
    const cancelledPageRequest = await withFailureDeadline(
      api.waitForRequest("a", cancelledPageKey, "browser"),
      "The real Page continuation did not reach its held API request",
    );

    expect(cancelledPageRequest.request.signal.aborted).toBe(false);

    const pendingMetadata = await withFailureDeadline(
      driver.nextEvent(),
      "The selected Loading view did not report its layout-only metadata",
    );

    expect(pendingMetadata).toMatchObject({
      kind: "route-outcome-page-metadata-cancel-pending",
      title: "Pending layout <route> & waiting",
      loadingCount: 1,
      layoutMeta: "route-outcome",
      pageMeta: null,
      errorMeta: null,
      layoutLinkCount: 1,
      pageLinkCount: 0,
    });

    await driver.sendCommand("cancel-route-outcome-page-metadata");
    const pageRequestCancellation = cancelledPageRequest.request.signal.aborted
      ? Promise.resolve()
      : new Promise<void>((resolveAbort) => {
          cancelledPageRequest.request.signal.addEventListener("abort", () => resolveAbort(), {
            once: true,
          });
        });

    await withFailureDeadline(
      pageRequestCancellation,
      "Cancelling the actual Page Owner did not abort its pending producer Request",
    );
    expect(cancelledPageRequest.request.signal.aborted).toBe(true);
    cancelledPageRequest.release();

    const cancelledPageMetadata = await withFailureDeadline(
      driver.nextEvent(),
      "The cancelled Page Owner left stale metadata after navigation",
    );

    expect(cancelledPageMetadata).toEqual({
      kind: "route-outcome-page-metadata-cancelled",
      title: "Authored prefix:Progressive <route> & adoption",
      pendingLayoutMeta: 0,
      pendingPageMeta: 0,
      errorMeta: 0,
      pendingLayoutLinks: 0,
      pendingPageLinks: 0,
      cleanup: "|child:/pending/route-outcome|pending-metadata-disposed",
    });

    const registeredMetadataPageKey =
      "pending:route-outcome-page-metadata-after-registration:cancel-registered";

    api.holdNext("a", registeredMetadataPageKey, "browser");
    await driver.sendCommand("route-outcome-cancel-after-metadata-registration");
    const registeredMetadataPageRequest = await withFailureDeadline(
      api.waitForRequest("a", registeredMetadataPageKey, "browser"),
      "The Page did not reach its actual API request after registering metadata",
    );

    expect(registeredMetadataPageRequest.request.signal.aborted).toBe(false);

    await driver.sendCommand("inspect-route-outcome-page-metadata-registered-pending");
    const registeredPendingMetadata = await withFailureDeadline(
      driver.nextEvent(),
      "The registered Page metadata source changed the selected Loading head",
    );

    expect(registeredPendingMetadata).toEqual({
      kind: "route-outcome-page-metadata-registered-pending",
      title: "Pending layout <route> & waiting",
      loadingCount: 1,
      pageCount: 0,
      layoutMeta: "route-outcome",
      pageMeta: null,
      errorMeta: null,
      layoutLinkCount: 1,
      pageLinkCount: 0,
    });

    await driver.sendCommand("cancel-route-outcome-page-metadata-after-registration");
    const registeredPageRequestCancellation = registeredMetadataPageRequest.request.signal.aborted
      ? Promise.resolve()
      : new Promise<void>((resolveAbort) => {
          registeredMetadataPageRequest.request.signal.addEventListener(
            "abort",
            () => resolveAbort(),
            {
              once: true,
            },
          );
        });

    await withFailureDeadline(
      registeredPageRequestCancellation,
      "Cancelling the Page after metadata registration did not abort its producer Request",
    );
    expect(registeredMetadataPageRequest.request.signal.aborted).toBe(true);
    registeredMetadataPageRequest.release();

    const registeredPageCancelledMetadata = await withFailureDeadline(
      driver.nextEvent(),
      "The cancelled registered Page metadata source remained visible after navigation",
    );

    expect(registeredPageCancelledMetadata).toEqual({
      kind: "route-outcome-page-metadata-aborted-after-registration",
      title: "Authored prefix:Progressive <route> & adoption",
      pendingLayoutMeta: 0,
      pendingPageMeta: 0,
      errorMeta: 0,
      pendingLayoutLinks: 0,
      pendingPageLinks: 0,
      cleanup: "|child:/pending/route-outcome|pending-metadata-disposed",
    });

    const empty = await visit("empty");

    expect(empty).toMatchObject({
      rootLayoutCount: 1,
      childLayoutCount: 0,
      childErrorCount: 0,
      pendingErrorCount: 0,
      rootErrorCount: 0,
    });

    const outer = await visit("outer");

    expect(outer).toMatchObject({
      rootLayoutCount: 1,
      childLayoutCount: 0,
      childErrorCount: 0,
      pendingErrorCount: 1,
      rootErrorCount: 0,
      observation: {
        rootPresent: "true",
        rootReaderIdentity: "true",
        rootWholeUndefined: "false",
        term: "kept",
      },
    });

    const defaultRoot = await visit("default");

    expect(defaultRoot).toMatchObject({
      rootLayoutCount: 0,
      childLayoutCount: 0,
      childErrorCount: 0,
      pendingErrorCount: 0,
      rootErrorCount: 1,
      observation: {
        rootPresent: "true",
        rootReaderIdentity: "true",
        rootWholeUndefined: "false",
        term: "kept",
      },
    });

    const notFound = await visit("not-found");

    expect(notFound).toMatchObject({
      status: 404,
      rootLayoutCount: 1,
      childLayoutCount: 1,
      notFoundCount: 1,
      observation: {
        rootPresent: "true",
        rootReaderIdentity: "true",
        rootWholeUndefined: "false",
        ownPresent: "true",
        ownReaderIdentity: "true",
        ownMarker: "route-outcome-own",
        sharedAlias: "true",
        routeParam: "route-outcome",
        term: "kept",
      },
    });

    for (const requestCase of [
      "GET",
      "GET-if-none-match",
      "GET-if-match",
      "HEAD-if-match",
    ] as const) {
      const method = requestCase === "HEAD-if-match" ? "HEAD" : "GET";
      const headers = new Headers({
        accept: "application/vnd.hesperia.route-data+json;version=1",
      });

      if (requestCase === "GET-if-none-match") headers.set("if-none-match", "*");

      if (requestCase === "GET-if-match" || requestCase === "HEAD-if-match")
        headers.set("if-match", '"deliberately-mismatching-route-data"');

      const rootKey = "route-outcome-root-not-found";
      const ownKey = "route-outcome-own-not-found";
      const beforeRequest = api.lastRequestSequence();
      const beforeChild = api.countRequests("b", ownKey, "server");
      const controller = new AbortController();

      api.holdNext("a", rootKey, "server");
      api.holdNext("b", ownKey, "server");

      const completion = fetch(
        new URL("pending/route-outcome/extra?mode=not-found&term=kept", nativeServer.server.url),
        { method, headers, signal: controller.signal },
      )
        .then(async (response) => ({
          kind: "response" as const,
          response,
          body: await response.text(),
        }))
        .catch((cause: unknown) => ({ kind: "failure" as const, cause }));

      notFoundRequests.push({ controller, completion });
      const responseBeforeGate = completion.then((outcome) => {
        if (outcome.kind === "failure") throw outcome.cause;

        throw new Error("The not-found route-data response completed before its held loaders");
      });
      const rootGate = await withFailureDeadline(
        Promise.race([
          waitForRequestAfter(api, driver, "a", rootKey, "server", beforeRequest),
          responseBeforeGate,
        ]),
        "The not-found route-data request did not reach its root loader",
      );

      expect(rootGate.request.signal.aborted).toBe(false);
      expect(api.countRequests("b", ownKey, "server")).toBe(beforeChild);
      rootGate.release();

      const ownGate = await withFailureDeadline(
        Promise.race([
          waitForRequestAfter(api, driver, "b", ownKey, "server", rootGate.sequence),
          responseBeforeGate,
        ]),
        "The not-found route-data child loader did not follow its root loader",
      );

      expect(ownGate.sequence).toBeGreaterThan(rootGate.sequence);
      expect(ownGate.request.signal.aborted).toBe(false);
      ownGate.release();

      const outcome = await withFailureDeadline(
        completion,
        "The generated not-found route-data response and body did not complete",
      );

      if (outcome.kind === "failure") throw outcome.cause;

      const { response, body } = outcome;

      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toBe(
        "application/vnd.hesperia.route-data+json;version=1",
      );
      expect(
        response.headers
          .get("vary")
          ?.split(",")
          .map((value) => value.trim().toLowerCase()),
      ).toContain("accept");
      expect(response.headers.get("etag")).toMatch(/^"[a-f0-9]{64}"$/u);
      expect(Number(response.headers.get("content-length"))).toBeGreaterThan(0);
      expect(api.countRequests("b", ownKey, "server")).toBe(beforeChild + 1);
      expect(api.countRequests("b", "route-outcome-request-mismatch", "server")).toBe(0);

      if (method === "HEAD") {
        expect(body).toBe("");
        continue;
      }

      expect(Number(response.headers.get("content-length"))).toBe(
        new TextEncoder().encode(body).length,
      );
      expect(response.headers.get("etag")).toBe(
        '"' + createHash("sha256").update(body).digest("hex") + '"',
      );
      const envelope = JSON.parse(body) as {
        readonly transfer: { readonly graph: ResumeGraph };
        readonly failure?: unknown;
      };

      expect(envelope).toMatchObject({
        version: 1,
        kind: "route-data",
        view: "not-found",
        status: 404,
        params: { id: "route-outcome" },
        querySearch: "?mode=not-found&term=kept",
      });
      expect(envelope.failure).toBeUndefined();
      const values = decodeResumeGraph(envelope.transfer.graph) as readonly {
        readonly value: unknown;
      }[];

      expect(Array.isArray(values)).toBe(true);
      expect(values).toHaveLength(2);
      const rootValue = values[0]!.value as { readonly self: unknown };
      const ownValue = values[1]!.value as { readonly shared: unknown };

      expect(rootValue).toMatchObject({
        marker: "route-data-root",
        unused: "root-unused-preserved",
      });
      expect(ownValue).toMatchObject({ marker: "route-outcome-own" });
      expect(rootValue.self).toBe(rootValue);
      expect(ownValue.shared).toBe(rootValue);
    }

    for (const refusal of ["declaration", "boundary", "query"] as const) {
      const refused = await visitRefusal(refusal);

      expect(refused.message).toBe(
        refusal === "declaration"
          ? "The selected terminal error is not a checked composition declaration"
          : refusal === "boundary"
            ? "A progressive Owner has another actual parent"
            : "The progressive shell graph does not match its admitted request identity",
      );
    }

    api.holdNext("a", "route-outcome-root-cancel", "server");
    await driver.sendCommand("route-outcome-cancel");
    const cancelledRoot = await withFailureDeadline(
      waitForRequestOrDriverExit(api, driver, "a", "route-outcome-root-cancel", "server"),
      "The held route outcome did not retain its original Request work",
    );

    expect(api.countRequests("b", "route-outcome-own-cancel", "server")).toBe(0);
    await driver.sendCommand("cancel-route-outcome-request");
    const cancellation = cancelledRoot.request.signal.aborted
      ? Promise.resolve()
      : new Promise<void>((resolveAbort) => {
          cancelledRoot.request.signal.addEventListener("abort", () => resolveAbort(), {
            once: true,
          });
        });

    await withFailureDeadline(
      cancellation,
      "Browser navigation did not cancel the held original route-loader Request",
    );
    expect(cancelledRoot.request.signal.aborted).toBe(true);
    cancelledRoot.release();

    const cancelled = await withFailureDeadline(
      driver.nextEvent(),
      "The cancelled original route body did not settle under its native owner",
    );

    expect(cancelled.kind).toBe("route-outcome-cancelled");
    expect(cancelled.status).toBe(200);
    expect(cancelled.head).toEqual({
      title: "Authored prefix:Progressive <route> & adoption",
      pendingLayoutMeta: 0,
      pendingPageMeta: 0,
      errorMeta: 0,
      pendingLayoutLinks: 0,
      pendingPageLinks: 0,
    });
  } catch (cause) {
    failure = { value: cause };
  } finally {
    const cleanupFailures: unknown[] = [];

    for (const request of notFoundRequests) request.controller.abort();

    try {
      api.releaseAll();
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    const requestCleanup = await Promise.allSettled(
      notFoundRequests.map(async ({ completion }) => {
        const outcome = await withFailureDeadline(
          completion,
          "The not-found route-data fetch and body did not settle during cleanup",
        );

        if (outcome.kind === "failure" && !failure) throw outcome.cause;
      }),
    );

    for (const outcome of requestCleanup) {
      if (outcome.status === "rejected") cleanupFailures.push(outcome.reason);
    }

    if (driver && driver.child.exitCode === null) {
      try {
        driver.child.kill();
      } catch (cause) {
        cleanupFailures.push(cause);
      }

      try {
        await driver.child.exited;
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    try {
      await nativeServer?.close();
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    try {
      await api.close();
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    try {
      await rm(root, { recursive: true, force: true });
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    if (failure && cleanupFailures.length)
      // oxlint-disable-next-line no-unsafe-finally -- Preserve the original failure alongside cleanup failures.
      throw new AggregateError(
        [failure.value, ...cleanupFailures],
        "The route outcome browser journey and cleanup failed",
        { cause: failure.value },
      );

    if (cleanupFailures.length)
      // oxlint-disable-next-line no-unsafe-finally -- Report cleanup failures after the journey finishes.
      throw new AggregateError(cleanupFailures, "The route outcome browser cleanup failed");
  }

  if (failure) throw failure.value;
}, 90_000);

test("complete delivery adopts the guarded Request-backed route without invoking browser guards", async () => {
  const projectParent = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(projectParent, { recursive: true });

  const root = await mkdtemp(join(projectParent, "complete-guarded-route-adoption-"));
  const api = createApiGateServer();
  let nativeServer: Awaited<ReturnType<typeof createBunHostServer>> | undefined;
  let driver: BrowserDriver | undefined;
  const cleanupFailures: unknown[] = [];
  let failure: { readonly value: unknown } | undefined;

  try {
    for (const filename of applicationFiles) {
      const target = join(root, filename);

      await mkdir(resolve(target, ".."), { recursive: true });
      await copyFile(join(applicationFixture, filename), target);
    }

    const guardPageFilename = join(root, "src/routes/pending/[id]/+page.tsx");
    const guardPageOriginal = await readFile(guardPageFilename, "utf8");
    let guardPageSource = guardPageOriginal;

    if (!guardPageSource.includes('import * as client from "hesperia/client";'))
      guardPageSource = guardPageSource.replace(
        'import type { Page } from "hesperia";',
        'import type { Page } from "hesperia";' +
          String.fromCharCode(10) +
          'import * as client from "hesperia/client";',
      );

    guardPageSource = guardPageSource.replace(
      '  const ownRouteDataReader = props.routeData["/pending/[id]"];',
      '  const ownRouteDataReader = props.routeData["/pending/[id]"];' +
        String.fromCharCode(10) +
        "  const localState = client.state(0);",
    );
    guardPageSource = guardPageSource.replace(
      [
        '          <button id="read-route-data" on:click={readRouteData}>',
        "            Read route data",
        "          </button>",
        '          <output id="route-data-observation" data-checked="false" />',
      ].join(String.fromCharCode(10)),
      [
        '          <button id="read-route-data" on:click={readRouteData}>',
        "            Read route data",
        "          </button>",
        '          <button id="route-data-local-state" on:click={() => localState.update((current) => current + 1)}>{localState()}</button>',
        '          <output id="route-data-observation" data-checked="false" />',
      ].join(String.fromCharCode(10)),
    );

    if (
      !guardPageSource.includes("client.state(0)") ||
      !guardPageSource.includes("route-data-local-state")
    )
      throw new Error("The guarded Page has no local-state control for retained refresh");

    await writeFile(guardPageFilename, guardPageSource);

    await writeFile(
      join(root, "api-base.ts"),
      "export const apiOrigin = " + JSON.stringify(api.origin) + ";\n",
    );

    const routeFilename = join(root, "src/routes/+route.ts");
    const routeSource = await readFile(routeFilename, "utf8");

    if (!routeSource.includes('stream: "required"'))
      throw new Error("The complete-delivery fixture lost its progressive route policy");

    await writeFile(
      routeFilename,
      routeSource.replace('stream: "required"', 'stream: "forbidden"'),
    );

    const build = await prepareBuild(root).catch((cause: unknown) => {
      if (cause instanceof ProjectError)
        throw new Error(JSON.stringify(cause.diagnostics, null, 2), { cause });

      throw cause;
    });
    const buildDirectory = await writeBuild(root, build);
    const capture = await readTargetedBuild(buildDirectory);

    if (!isInProcessTargetedCapture(capture) || capture.control.kind !== "server")
      throw new TypeError(
        "The complete-delivery guard fixture requires a captured native server build",
      );

    const resource = await createTargetedHost(capture);

    if (resource.kind !== "server")
      throw new TypeError("The complete-delivery guard fixture requires a native server host");

    nativeServer = await createBunHostServer(resource, {
      hostname: "127.0.0.1",
      port: 0,
    });
    api.holdNext("a", "route-data-root-complete", "server");
    api.holdNext("b", "route-data-own-complete", "server");
    driver = startBrowserDriver(nativeServer.server.url.href, "guard-complete-delivery");

    const completeRoot = await withFailureDeadline(
      api.waitForRequest("a", "route-data-root-complete", "server"),
      "The complete-delivery root loader did not reach its native Request gate",
    );

    expect(api.countRequests("a", "route-data-root-complete", "server")).toBe(1);
    expect(api.countRequests("b", "route-data-own-complete", "server")).toBe(0);
    completeRoot.release();

    const completeOwn = await withFailureDeadline(
      api.waitForRequest("b", "route-data-own-complete", "server"),
      "The complete-delivery child loader did not follow the root loader",
    );

    expect(completeOwn.sequence).toBeGreaterThan(completeRoot.sequence);
    completeOwn.release();

    const adopted = await withFailureDeadline(
      driver.nextEvent(),
      "The browser did not adopt the complete guarded document",
    );

    expect(adopted).toMatchObject({
      kind: "guard-complete-adopted",
      status: 200,
      rootHeader: "root",
      childHeader: "pending",
      guardTrace: "guard-initial-deny",
      pageChecked: "true",
      pageRootReaderIdentity: "true",
      pageOwnReaderIdentity: "true",
      layoutChecked: "true",
      layoutRootReaderIdentity: "true",
      layoutOwnReaderIdentity: "true",
    });
    expect(api.countRequests("a", "route-data-root-complete", "server")).toBe(1);
    expect(api.countRequests("b", "route-data-own-complete", "server")).toBe(1);
    expect(api.countRequests("a", "route-data-root-complete", "browser")).toBe(0);
    expect(api.countRequests("b", "route-data-own-complete", "browser")).toBe(0);

    const beforeUndefinedDocument = api.lastRequestSequence();

    api.holdNext("a", "route-data-root-undefined", "server");
    api.holdNext("b", "route-data-own-undefined", "server");
    await driver.sendCommand("guard-complete-initial-undefined");

    const initialUndefinedRoot = await withFailureDeadline(
      waitForRequestAfter(
        api,
        driver,
        "a",
        "route-data-root-undefined",
        "server",
        beforeUndefinedDocument,
      ),
      "The second full-document delivery did not reach its original root loader Request",
    );

    expect(initialUndefinedRoot.request.signal.aborted).toBe(false);
    expect(api.countRequests("b", "route-data-own-undefined", "server")).toBe(0);
    initialUndefinedRoot.release();

    const initialUndefinedOwn = await withFailureDeadline(
      waitForRequestAfter(
        api,
        driver,
        "b",
        "route-data-own-undefined",
        "server",
        initialUndefinedRoot.sequence,
      ),
      "The second full-document delivery did not follow its root loader with the child",
    );

    expect(initialUndefinedOwn.sequence).toBeGreaterThan(initialUndefinedRoot.sequence);
    expect(initialUndefinedOwn.request.signal.aborted).toBe(false);
    initialUndefinedOwn.release();

    const initialUndefined = await withFailureDeadline(
      driver.nextEvent(),
      "The full-document Page did not expose its actual successful undefined child result",
    );

    expect(initialUndefined).toMatchObject({
      kind: "guard-complete-initial-undefined",
      status: 200,
      guardTrace: "guard-initial-deny",
      page: {
        rootReaderIdentity: "true",
        ownReaderIdentity: "true",
        rootMarker: "route-data-root",
        ownAvailable: "true",
        ownMarker: "whole-undefined",
      },
      layout: {
        rootReaderIdentity: "true",
        ownReaderIdentity: "true",
        rootMarker: "route-data-root",
        ownAvailable: "true",
        ownMarker: "whole-undefined",
      },
      localStateCount: "0",
    });
    expect(api.countRequests("a", "route-data-root-undefined", "server")).toBe(1);
    expect(api.countRequests("b", "route-data-own-undefined", "server")).toBe(1);
    expect(api.countRequests("a", "route-data-root-undefined", "browser")).toBe(0);
    expect(api.countRequests("b", "route-data-own-undefined", "browser")).toBe(0);

    const beforeRetainedRefresh = api.lastRequestSequence();

    api.holdNext("a", "route-data-root-complete", "server");
    api.holdNext("b", "route-data-own-complete", "server");
    await driver.sendCommand("guard-complete-revalidate");

    const retainedRefreshRoot = await withFailureDeadline(
      waitForRequestAfter(
        api,
        driver,
        "a",
        "route-data-root-complete",
        "server",
        beforeRetainedRefresh,
      ),
      "The retained Page refresh did not reach its original root loader Request",
    );

    expect(retainedRefreshRoot.request.signal.aborted).toBe(false);
    expect(api.countRequests("b", "route-data-own-complete", "server")).toBe(1);

    const staleUndefinedPage = await withFailureDeadline(
      driver.nextEvent(),
      "The active Page did not retain its whole-undefined Map while revalidation was held",
    );

    expect(staleUndefinedPage).toMatchObject({
      kind: "guard-complete-refresh-stale",
      page: {
        rootReaderIdentity: "true",
        ownReaderIdentity: "true",
        ownAvailable: "true",
        ownMarker: "whole-undefined",
      },
      layout: {
        rootReaderIdentity: "true",
        ownReaderIdentity: "true",
        ownAvailable: "true",
        ownMarker: "whole-undefined",
      },
      retainedIdentity: {
        samePageNode: true,
        sameLayoutNode: true,
        sameNavigationNode: true,
      },
      localStateCount: "1",
    });
    expect(api.countRequests("b", "route-data-own-complete", "server")).toBe(1);
    retainedRefreshRoot.release();

    const retainedRefreshOwn = await withFailureDeadline(
      waitForRequestAfter(
        api,
        driver,
        "b",
        "route-data-own-complete",
        "server",
        retainedRefreshRoot.sequence,
      ),
      "The retained Page child loader did not follow the refresh root loader",
    );

    expect(retainedRefreshOwn.sequence).toBeGreaterThan(retainedRefreshRoot.sequence);
    expect(retainedRefreshOwn.request.signal.aborted).toBe(false);
    retainedRefreshOwn.release();

    const revalidatedPage = await withFailureDeadline(
      driver.nextEvent(),
      "The retained Page did not expose the completed route-data refresh",
    );

    expect(revalidatedPage).toMatchObject({
      kind: "guard-complete-revalidated",
      status: 200,
      contentType: "application/vnd.hesperia.route-data+json;version=1",
      page: {
        rootReaderIdentity: "true",
        ownReaderIdentity: "true",
        rootMarker: "route-data-root",
        ownAvailable: "true",
        ownMarker: "route-data-own",
        sharedAlias: "true",
      },
      layout: {
        rootReaderIdentity: "true",
        ownReaderIdentity: "true",
        rootMarker: "route-data-root",
        ownAvailable: "true",
        ownMarker: "route-data-own",
        sharedAlias: "true",
      },
      retainedIdentity: {
        samePageNode: true,
        sameLayoutNode: true,
        sameNavigationNode: true,
      },
      localStateCount: "1",
    });
    expect(revalidatedPage.url).toContain(
      "/pending/route-data?routeData=complete&term=guard-refresh",
    );
    expect(api.countRequests("a", "route-data-root-complete", "server")).toBe(2);
    expect(api.countRequests("b", "route-data-own-complete", "server")).toBe(2);
    expect(api.countRequests("a", "route-data-root-complete", "browser")).toBe(0);
    expect(api.countRequests("b", "route-data-own-complete", "browser")).toBe(0);

    const status = await driver.child.exited;
    const errors = await driver.stderr;

    if (status !== 0)
      throw new Error("The complete guard browser driver failed (" + status + ")\n" + errors);

    if (errors.length)
      throw new Error("The complete guard browser driver wrote to stderr\n" + errors);
  } catch (cause) {
    failure = { value: cause };
  } finally {
    try {
      api.releaseAll();
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    if (driver && driver.child.exitCode === null) {
      try {
        driver.child.kill();
      } catch (cause) {
        cleanupFailures.push(cause);
      }

      try {
        await driver.child.exited;
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    if (driver) {
      try {
        const status = await driver.child.exited;
        const errors = await driver.stderr;

        if (status !== 0 && !failure)
          cleanupFailures.push(
            new Error("The complete guard browser driver exited with " + status),
          );

        if (errors.length)
          cleanupFailures.push(new Error("Complete guard browser driver stderr:\n" + errors));
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    try {
      await nativeServer?.close();
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    try {
      await api.close();
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    try {
      await rm(root, { recursive: true, force: true });
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  if (failure && cleanupFailures.length)
    throw new AggregateError(
      [failure.value, ...cleanupFailures],
      "The complete guard fixture failed and cleanup also failed",
      { cause: failure.value },
    );

  if (failure) throw failure.value;

  if (cleanupFailures.length)
    throw new AggregateError(cleanupFailures, "The complete guard fixture cleanup failed");
}, 240_000);

test("eager required transfer preserves the cached closure without acquiring its excluded query in the browser", async () => {
  const projectParent = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(projectParent, { recursive: true });

  const root = await mkdtemp(join(projectParent, "eager-required-transfer-"));
  const api = createApiGateServer();
  let nativeServer: Awaited<ReturnType<typeof createBunHostServer>> | undefined;
  let driver: BrowserDriver | undefined;
  let failure: { readonly value: unknown } | undefined;

  try {
    for (const filename of applicationFiles) {
      const target = join(root, filename);

      await mkdir(resolve(target, ".."), { recursive: true });
      await copyFile(join(applicationFixture, filename), target);
    }

    const ordinaryPath = join(root, "src/routes/shared/d308-ordinary.js");
    const sharedPagePath = join(root, "src/routes/shared/+page.tsx");
    const ordinarySource = `export const d308Value = eval('"d308-transfer-value"');
`;

    await writeFile(ordinaryPath, ordinarySource);
    await writeFile(
      join(root, "src/routes/shared/d308-ordinary.d.ts"),
      "export declare const d308Value: string;\n",
    );

    const sharedPageOriginal = await readFile(sharedPagePath, "utf8");
    const originalShared =
      '  const shared = { marker: "required-shared", undefinedMember: undefined };';

    if (sharedPageOriginal.split(originalShared).length !== 2)
      throw new Error("The exact required-transfer shared value changed");

    const sharedPage = sharedPageOriginal.replace(
      originalShared,
      originalShared.replace(" };", ", d308Value };"),
    );
    const requiredValue =
      '      <output id="required-transfer-value">{required().message}</output>\n';
    const originalObservation = [
      "          observation.set(",
      '            first === second && first.shared === shared ? first.message : "lost-alias",',
      "          );",
    ].join("\n");
    const observationUpdate = [
      '          const d308Output = document.getElementById("d308-browser-values");',
      "          if (d308Output) d308Output.textContent = first.shared.d308Value;",
    ].join("\n");

    if (
      sharedPage.split(requiredValue).length !== 2 ||
      sharedPage.split(originalObservation).length !== 2
    )
      throw new Error("The exact required-transfer page source changed");

    await writeFile(
      sharedPagePath,
      'import { d308Value } from "./d308-ordinary.js";\n' +
        sharedPage
          .replace(
            requiredValue,
            requiredValue +
              '      <output id="d308-values">{required().shared.d308Value}</output>\n' +
              '      <output id="d308-browser-values"></output>\n',
          )
          .replace(originalObservation, originalObservation + "\n" + observationUpdate),
    );

    await writeFile(
      join(root, "api-base.ts"),
      "export const apiOrigin = " + JSON.stringify(api.origin) + ";\n",
    );

    const routePath = join(root, "src/routes/+route.ts");
    const route = await readFile(routePath, "utf8");

    if (!route.includes('stream: "required"'))
      throw new Error("The fixture has no selected streaming policy");

    await writeFile(routePath, route.replace('stream: "required"', 'stream: "forbidden"'));

    const build = await prepareBuild(root);
    const capture = await readTargetedBuild(await writeBuild(root, build));

    if (!isInProcessTargetedCapture(capture))
      throw new TypeError("The eager fixture requires its native server host");

    const resource = await createTargetedHost(capture);

    if (resource.kind !== "server")
      throw new TypeError("The eager fixture requires its native server host");

    nativeServer = await createBunHostServer(resource, { hostname: "127.0.0.1", port: 0 });
    driver = startBrowserDriver(nativeServer.server.url.href, "required-transfer-only");

    const observed = await driver.nextEvent();

    expect(observed.kind).toBe("required-transfer-observed");
    expect(observed.value).toBe("server:required-transfer");
    expect(observed.observation).toBe("server:required-transfer");
    expect(observed.sameRequiredNode).toBe(true);
    expect(observed.d308Value).toBe("d308-transfer-value");
    expect(observed.d308BrowserValue).toBe("d308-transfer-value");
    expect(api.countRequests("a", "required-transfer", "server")).toBe(1);
    expect(api.countRequests("a", "required-transfer", "browser")).toBe(0);

    const status = await driver.child.exited;
    const errors = await driver.stderr;

    if (status !== 0 || errors.length)
      throw new Error("The eager browser proof failed (" + status + ")\n" + errors);
  } catch (cause) {
    failure = { value: cause };
  } finally {
    const cleanupFailures: unknown[] = [];

    api.releaseAll();

    if (driver) {
      try {
        if (driver.child.exitCode === null) driver.child.kill();
      } catch (cause) {
        cleanupFailures.push(cause);
      }

      try {
        await driver.child.exited;
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    for (const cleanup of [
      () => nativeServer?.close(),
      () => api.close(),
      () => rm(root, { recursive: true, force: true }),
    ]) {
      try {
        await cleanup();
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    if (cleanupFailures.length)
      // oxlint-disable-next-line no-unsafe-finally -- Report cleanup failures and retain any original cause.
      throw new AggregateError(
        failure ? [failure.value, ...cleanupFailures] : cleanupFailures,
        "The eager proof cleanup failed",
        failure ? { cause: failure.value } : undefined,
      );
  }

  if (failure) throw failure.value;
}, 90_000);

test("progressive required transfer refuses an eval-produced function with only no-eval disabled", async () => {
  const projectParent = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(projectParent, { recursive: true });

  const root = await mkdtemp(join(projectParent, "progressive-invalid-required-transfer-"));
  const lintRoot = await mkdtemp(join(tmpdir(), "hesperia-d308-lint-helper-"));
  const api = createApiGateServer();
  let nativeServer: Awaited<ReturnType<typeof createBunHostServer>> | undefined;
  let failure: { readonly value: unknown } | undefined;

  try {
    for (const filename of applicationFiles) {
      const target = join(root, filename);

      await mkdir(resolve(target, ".."), { recursive: true });
      await copyFile(join(applicationFixture, filename), target);
    }

    const ordinaryPath = join(root, "src/routes/shared/d308-ordinary.js");
    const ordinarySource = [
      `export const d308Value = eval('"d308-transfer-value"');`,
      `export const d308InvalidValue = eval('() => "d308-invalid-transfer-value"');`,
      "",
    ].join("\n");

    await writeFile(ordinaryPath, ordinarySource);
    await writeFile(
      join(root, "src/routes/shared/d308-ordinary.d.ts"),
      [
        "export declare const d308Value: string;",
        "export declare const d308InvalidValue: () => string;",
        "",
      ].join("\n"),
    );

    const lintHelper = join(lintRoot, "d308-ordinary.js");

    await writeFile(lintHelper, ordinarySource);
    expect(
      createHash("sha256")
        .update(await readFile(lintHelper))
        .digest("hex"),
    ).toBe(
      createHash("sha256")
        .update(await readFile(ordinaryPath))
        .digest("hex"),
    );

    const repositoryRoot = resolve(import.meta.dir, "../..");
    const defaultLintConfiguration = resolve(repositoryRoot, ".oxlintrc.json");
    const runOxlint = async (configuration: string) => {
      const child = Bun.spawn(
        [process.execPath, "run", "lint", "--", "--config", configuration, lintHelper],
        { cwd: repositoryRoot, stdout: "pipe", stderr: "pipe" },
      );
      const [status, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);

      return { status, output: `${stdout}\n${stderr}` };
    };

    const lintEnabled = await runOxlint(defaultLintConfiguration);

    expect(lintEnabled.status).toBe(1);
    expect(lintEnabled.output).toContain("no-eval");

    const lintOffConfiguration = {
      extends: [defaultLintConfiguration],
      rules: { "no-eval": "off" },
    };
    const lintOffConfigurationPath = join(lintRoot, ".oxlintrc.json");

    await writeFile(lintOffConfigurationPath, JSON.stringify(lintOffConfiguration) + "\n");

    const lintDisabled = await runOxlint(lintOffConfigurationPath);

    expect(lintDisabled.status).toBe(0);

    const sharedPagePath = join(root, "src/routes/shared/+page.tsx");
    const sharedPageOriginal = await readFile(sharedPagePath, "utf8");
    const componentSignature = "async function RequiredTransferContent() {";
    const caller = '  const defaultCaller = requiredApi.message("required-transfer");';
    const zeroCaller =
      '  const zeroCaller = requiredApi.message("required-transfer", { revalidateAfterMs: 0 });';
    const fractionalCaller =
      '  const fractionalCaller = requiredApi.message("required-transfer", { revalidateAfterMs: 0.5 });';
    const sharedValue =
      '  const shared = { marker: "required-shared", undefinedMember: undefined };';
    const transferPhase = [
      '  if (props.queryParams().get("phase") === "required-transfer") {',
      "    return (",
      "      <AsyncBoundary",
      '        fallback={<section id="required-transfer-loading">Waiting for required cache</section>}',
      "      >",
      "        <RequiredTransferContent />",
      "      </AsyncBoundary>",
      "    );",
      "  }",
    ].join("\n");

    if (
      sharedPageOriginal.split(componentSignature).length !== 2 ||
      sharedPageOriginal.split(caller).length !== 2 ||
      sharedPageOriginal.split(zeroCaller).length !== 2 ||
      sharedPageOriginal.split(fractionalCaller).length !== 2 ||
      sharedPageOriginal.split(sharedValue).length !== 2 ||
      sharedPageOriginal.split(transferPhase).length !== 2
    )
      throw new Error("The exact progressive required-transfer fixture changed");

    const sharedPage = sharedPageOriginal
      .replace(
        'import { AsyncBoundary, type Component, type Page } from "hesperia";',
        'import { d308InvalidValue, d308Value } from "./d308-ordinary.js";\n' +
          'import { AsyncBoundary, type Component, type Page } from "hesperia";',
      )
      .replace(
        componentSignature,
        [
          "async function RequiredTransferContent(",
          "  props: Component.Props<{ invalidTransfer: boolean }>,",
          ") {",
        ].join("\n"),
      )
      .replace(
        caller,
        [
          '  const transferKey = props.invalidTransfer() ? "required-transfer-invalid" : "required-transfer";',
          "  const defaultCaller = requiredApi.message(transferKey);",
        ].join("\n"),
      )
      .replace(
        zeroCaller,
        "  const zeroCaller = requiredApi.message(transferKey, { revalidateAfterMs: 0 });",
      )
      .replace(
        fractionalCaller,
        "  const fractionalCaller = requiredApi.message(transferKey, { revalidateAfterMs: 0.5 });",
      )
      .replace(
        sharedValue,
        [
          "  const shared = {",
          '    marker: "required-shared",',
          "    undefinedMember: undefined,",
          "    d308Value: props.invalidTransfer() ? d308InvalidValue : d308Value,",
          "  };",
        ].join("\n"),
      )
      .replace(
        '      <output id="required-transfer-value">{required().message}</output>\n',
        '      <output id="required-transfer-value">{required().message}</output>\n' +
          '      <output id="required-transfer-d308-kind">{typeof required().shared.d308Value}</output>\n',
      )
      .replace(
        transferPhase,
        [
          '  const requiredTransferPhase = props.queryParams().get("phase");',
          "  if (",
          '    requiredTransferPhase === "required-transfer" ||',
          '    requiredTransferPhase === "required-transfer-invalid"',
          "  ) {",
          "    return (",
          "      <AsyncBoundary",
          '        fallback={<section id="required-transfer-loading">Waiting for required cache</section>}',
          "      >",
          "        <RequiredTransferContent",
          '          invalidTransfer={requiredTransferPhase === "required-transfer-invalid"}',
          "        />",
          "      </AsyncBoundary>",
          "    );",
          "  }",
        ].join("\n"),
      );

    await writeFile(sharedPagePath, sharedPage);

    await writeFile(
      join(root, "api-base.ts"),
      "export const apiOrigin = " + JSON.stringify(api.origin) + ";\n",
    );

    const build = await prepareBuild(root);
    const capture = await readTargetedBuild(await writeBuild(root, build));

    if (!isInProcessTargetedCapture(capture) || capture.control.kind !== "server")
      throw new TypeError("The progressive refusal requires the actual native server capture");

    const resource = await createTargetedHost(capture);

    if (resource.kind !== "server")
      throw new TypeError("The progressive refusal requires the actual native server Host");

    nativeServer = await createBunHostServer(resource, { hostname: "127.0.0.1", port: 0 });
    const decoder = new TextDecoder();

    api.holdNext("a", "required-transfer", "server");
    const safeDocument = fetch(
      new URL("/shared?phase=required-transfer", nativeServer.server.url),
      {
        headers: { accept: "text/html" },
      },
    );
    const safeQuery = await withFailureDeadline(
      api.waitForRequest("a", "required-transfer", "server"),
      "The safe required-transfer content did not reach its actual server query",
    );
    const safeResponse = await withFailureDeadline(
      safeDocument,
      "The progressive safe-transfer shell was not published",
    );

    expect(safeResponse.status).toBe(200);
    expect(safeResponse.headers.get("content-type")).toContain("text/html");
    const safeReader = safeResponse.body?.getReader();

    if (!safeReader) throw new TypeError("The safe progressive transfer has no body reader");
    const safeShell = await withFailureDeadline(
      safeReader.read(),
      "The safe progressive response did not deliver its pending shell",
    );

    if (safeShell.done || safeShell.value === undefined)
      throw new Error("The safe progressive response ended before its pending shell");

    let safeBody = decoder.decode(safeShell.value, { stream: true });

    expect(safeBody).toContain('id="required-transfer-loading"');
    safeQuery.release();

    while (true) {
      const next = await withFailureDeadline(
        safeReader.read(),
        "The safe required-transfer body did not complete before its deadline",
      );

      if (next.done) break;
      safeBody += decoder.decode(next.value, { stream: true });
    }

    safeBody += decoder.decode();
    expect(safeBody).toContain('id="required-transfer-d308-kind">string</output>');
    expect(safeBody).toContain('id="required-transfer-value"');
    expect(api.countRequests("a", "required-transfer", "server")).toBe(1);
    expect(api.countRequests("a", "required-transfer", "browser")).toBe(0);

    api.holdNext("a", "required-transfer-invalid", "server");
    const pendingDocument = fetch(
      new URL("/shared?phase=required-transfer-invalid", nativeServer.server.url),
      { headers: { accept: "text/html" } },
    );
    const query = await withFailureDeadline(
      api.waitForRequest("a", "required-transfer-invalid", "server"),
      "The invalid required-transfer content did not reach its actual server query",
    );
    const response = await withFailureDeadline(
      pendingDocument,
      "The progressive invalid-transfer shell was not published",
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");

    const reader = response.body?.getReader();

    if (!reader) throw new TypeError("The progressive refusal has no native body reader");

    let body = "";
    let bodyFailure: unknown;

    const shell = await withFailureDeadline(
      reader.read(),
      "The progressive response did not deliver its actual pending shell",
    );

    if (shell.done || shell.value === undefined)
      throw new Error("The progressive response ended before its pending shell");

    body += decoder.decode(shell.value, { stream: true });
    expect(body).toContain('id="required-transfer-loading"');
    expect(body).not.toContain('id="required-transfer-value"');
    query.release();

    while (bodyFailure === undefined) {
      try {
        const next = await withFailureDeadline(
          reader.read(),
          "The required-transfer body neither refused nor completed before its deadline",
        );

        if (next.done) break;

        body += decoder.decode(next.value, { stream: true });
      } catch (cause) {
        if (
          cause instanceof Error &&
          cause.message ===
            "The required-transfer body neither refused nor completed before its deadline"
        )
          throw cause;

        bodyFailure = cause;
      }
    }

    body += decoder.decode();
    expect(bodyFailure).toBeDefined();
    expect(body).not.toContain('id="required-transfer-value"');
    expect(api.countRequests("a", "required-transfer-invalid", "server")).toBe(1);
    expect(api.countRequests("a", "required-transfer-invalid", "browser")).toBe(0);

    let hostCloseFailure: unknown;

    try {
      await nativeServer.close();
    } catch (cause) {
      hostCloseFailure = cause;
    }

    nativeServer = undefined;

    const pending: unknown[] = hostCloseFailure === undefined ? [] : [hostCloseFailure];
    const visited = new Set<object>();
    let transferFault:
      | { readonly kind: unknown; readonly message: string; readonly name: string }
      | undefined;

    while (pending.length > 0 && !transferFault) {
      const current = pending.pop();

      if (typeof current !== "object" || current === null || visited.has(current)) continue;

      visited.add(current);

      if (current instanceof Error) {
        const candidate = current as Error & { readonly kind?: unknown };

        if (
          candidate.name === "RenderFault" &&
          candidate.kind === "resume-transfer" &&
          candidate.message === "Required resume data contains an unsupported function value"
        )
          transferFault = {
            kind: candidate.kind,
            message: candidate.message,
            name: candidate.name,
          };

        if (current instanceof AggregateError) pending.push(...current.errors);

        const cause = Object.getOwnPropertyDescriptor(current, "cause");

        if (cause && "value" in cause) pending.push(cause.value);
      }
    }

    expect(transferFault).toEqual({
      kind: "resume-transfer",
      message: "Required resume data contains an unsupported function value",
      name: "RenderFault",
    });
  } catch (cause) {
    failure = { value: cause };
  }

  const cleanupFailures: unknown[] = [];

  for (const cleanup of [
    () => api.releaseAll(),
    () => nativeServer?.close(),
    () => api.close(),
    () => rm(root, { recursive: true, force: true }),
    () => rm(lintRoot, { recursive: true, force: true }),
  ]) {
    try {
      await cleanup();
    } catch (cause) {
      cleanupFailures.push(cause);
    }
  }

  if (cleanupFailures.length)
    throw new AggregateError(
      failure ? [failure.value, ...cleanupFailures] : cleanupFailures,
      "The invalid required-transfer owner cleanup failed",
      failure ? { cause: failure.value } : undefined,
    );

  if (failure) throw failure.value;
}, 120_000);

test("progressive route prepares real positioned Feeds and retires their actual reader work", async () => {
  const projectParent = resolve(import.meta.dir, "../../.hesperia");

  await mkdir(projectParent, { recursive: true });

  const root = await mkdtemp(join(projectParent, "progressive-positioned-feed-"));
  const api = createApiGateServer();
  let nativeServer: Awaited<ReturnType<typeof createBunHostServer>> | undefined;
  const drivers: BrowserDriver[] = [];
  let failure: { readonly value: unknown } | undefined;

  try {
    for (const filename of applicationFiles) {
      const target = join(root, filename);

      await mkdir(resolve(target, ".."), { recursive: true });
      await copyFile(join(applicationFixture, filename), target);
    }

    await writeFile(
      join(root, "api-base.ts"),
      "export const apiOrigin = " + JSON.stringify(api.origin) + ";\n",
    );

    const build = await prepareBuild(root).catch((cause: unknown) => {
      if (cause instanceof ProjectError)
        throw new Error(JSON.stringify(cause.diagnostics, null, 2), { cause });

      throw cause;
    });
    const capture = await readTargetedBuild(await writeBuild(root, build));

    if (!isInProcessTargetedCapture(capture))
      throw new TypeError("The positioned Feed fixture requires its native server host");

    const resource = await createTargetedHost(capture);

    if (resource.kind !== "server")
      throw new TypeError("The positioned Feed fixture requires its native server host");

    nativeServer = await createBunHostServer(resource, { hostname: "127.0.0.1", port: 0 });

    api.holdNext("a", "feed-terminal-missing", "server");
    const missingHookDriver = startBrowserDriver(nativeServer.server.url.href, "feed-missing-hook");

    drivers.push(missingHookDriver);
    expect((await missingHookDriver.nextEvent()).kind).toBe("feed-route-shell");

    const missingTerminal = await withFailureDeadline(
      waitForRequestOrDriverExit(api, missingHookDriver, "a", "feed-terminal-missing", "server"),
      "The missing-hook Feed terminal did not reach its real server query gate",
    );

    missingTerminal.release();
    await missingHookDriver.sendCommand("release-feed-terminal");

    const missingHook = await withFailureDeadline(
      missingHookDriver.nextEvent(),
      "The public route did not report its missing acquisition hook",
    );

    expect(missingHook.kind).toBe("feed-missing-hook");
    expect(String(missingHook.message)).toContain(
      "Required automatic Feed resumption needs acquireReader",
    );

    expect(api.countRequests("feed", "positioned-acquire", "browser")).toBe(0);
    expect(api.countRequests("feed", "positioned-open", "browser")).toBe(0);

    const missingStatus = await missingHookDriver.child.exited;
    const missingErrors = await missingHookDriver.stderr;

    if (missingStatus !== 0 || missingErrors.length)
      throw new Error(
        "The missing-hook browser scenario failed (" + missingStatus + ")\n" + missingErrors,
      );

    api.holdNext("a", "feed-terminal-late", "server");
    api.holdNext("feed", "positioned-acquire", "browser");
    api.holdNext("feed", "positioned-release", "browser");
    const lateDriver = startBrowserDriver(nativeServer.server.url.href, "feed-late-cancel");

    drivers.push(lateDriver);
    expect((await lateDriver.nextEvent()).kind).toBe("feed-route-shell");

    const lateTerminal = await withFailureDeadline(
      waitForRequestOrDriverExit(api, lateDriver, "a", "feed-terminal-late", "server"),
      "The late-acquisition Feed terminal did not reach its real server query gate",
    );

    lateTerminal.release();
    await lateDriver.sendCommand("release-feed-terminal");

    const acquisition = await withFailureDeadline(
      waitForRequestOrDriverExit(api, lateDriver, "feed", "positioned-acquire", "browser"),
      "The browser did not start the provider's genuine reader acquisition",
    );

    await lateDriver.sendCommand("cancel-positioned-feed");

    const cancelled = await withFailureDeadline(
      lateDriver.nextEvent(),
      "The public cancel control did not discard the actual Feed boundary",
    );

    expect(cancelled.kind).toBe("feed-candidate-cancelled");

    acquisition.release();

    const lateReaderRelease = await withFailureDeadline(
      waitForRequestOrDriverExit(api, lateDriver, "feed", "positioned-release", "browser"),
      "The late provider reader was not released after candidate cancellation",
    );

    expect(api.countRequests("feed", "positioned-open", "browser")).toBe(0);
    expect(api.countRequests("feed", "positioned-release", "browser")).toBe(1);
    lateReaderRelease.release();

    const lateReleaseSettled = await withFailureDeadline(
      lateDriver.nextEvent(),
      "The late reader's original cleanup promise did not settle in the browser owner",
    );

    expect(lateReleaseSettled.kind).toBe("feed-late-release-settled");

    const lateStatus = await lateDriver.child.exited;
    const lateErrors = await lateDriver.stderr;

    if (lateStatus !== 0 || lateErrors.length)
      throw new Error(
        "The late-cancellation browser scenario failed (" + lateStatus + ")\n" + lateErrors,
      );

    api.holdNext("a", "feed-terminal-handoff", "server");
    api.holdNext("feed", "positioned-acquire", "browser");
    api.holdNext("feed", "positioned-open", "browser");
    api.holdNext("feed", "positioned-release", "browser");
    const handoffDriver = startBrowserDriver(nativeServer.server.url.href, "feed-native-handoff");

    drivers.push(handoffDriver);
    expect((await handoffDriver.nextEvent()).kind).toBe("feed-route-shell");

    const handoffTerminal = await withFailureDeadline(
      waitForRequestOrDriverExit(api, handoffDriver, "a", "feed-terminal-handoff", "server"),
      "The native-handoff Feed terminal did not reach its real server query gate",
    );

    handoffTerminal.release();
    await handoffDriver.sendCommand("release-feed-terminal");

    const handoffAcquisition = await withFailureDeadline(
      waitForRequestOrDriverExit(api, handoffDriver, "feed", "positioned-acquire", "browser"),
      "The Native candidate did not request its provider reader",
    );
    const acquisitionURL = new URL(handoffAcquisition.request.url);
    const acquiredAfter = acquisitionURL.searchParams.get("after");

    expect(acquiredAfter).not.toBeNull();
    handoffAcquisition.release();

    const browserOpen = await withFailureDeadline(
      waitForRequestOrDriverExit(api, handoffDriver, "feed", "positioned-open", "browser"),
      "The acquired reader was not passed into the actual Native open",
    );
    const browserOpenURL = new URL(browserOpen.request.url);

    expect(browserOpenURL.searchParams.get("after")).toBe(acquiredAfter);
    expect(browserOpenURL.searchParams.get("reader")).toContain("reader:");
    expect(api.countRequests("feed", "positioned-acquire", "browser")).toBe(2);
    browserOpen.release();

    const handoffReady = await withFailureDeadline(
      handoffDriver.nextEvent(),
      "The public Feed did not receive its native-restored browser event",
    );

    expect(handoffReady.kind).toBe("feed-native-handoff-ready");
    expect(handoffReady.value).toBe("browser:handoff-feed");
    expect(handoffReady.responseFinished).toBe(true);
    expect(handoffReady.entryJoined).toBe(true);

    await handoffDriver.sendCommand("dispose-positioned-feed");
    const disposed = await withFailureDeadline(
      handoffDriver.nextEvent(),
      "The public owner did not remove the native-restored Feed",
    );

    expect(disposed.kind).toBe("feed-owner-disposed");

    const nativeRelease = await withFailureDeadline(
      waitForRequestOrDriverExit(api, handoffDriver, "feed", "positioned-release", "browser"),
      "The native-owned provider reader was not released on actual Feed disposal",
    );

    expect(api.countRequests("feed", "positioned-release", "browser")).toBe(2);
    const nativeReleaseURL = new URL(nativeRelease.request.url);

    expect(nativeReleaseURL.searchParams.get("reader")).toBe(
      browserOpenURL.searchParams.get("reader"),
    );
    await handoffDriver.sendCommand("inspect-application-disposal-while-release-held");

    const disposalStarted = await withFailureDeadline(
      handoffDriver.nextEvent(),
      "The captured MountedApplication did not start its real dispose method",
    );

    expect(disposalStarted.kind).toBe("feed-application-disposal-started");
    expect(typeof disposalStarted.applicationObjectId).toBe("string");
    expect(typeof disposalStarted.disposePromiseObjectId).toBe("string");
    expect(disposalStarted.feedRemoved).toBe(true);

    if (
      typeof disposalStarted.bootstrapSource !== "object" ||
      disposalStarted.bootstrapSource === null
    )
      throw new Error("The generated bootstrap source evidence is missing");

    const bootstrapSource = disposalStarted.bootstrapSource as Record<string, unknown>;

    expect(bootstrapSource.sha256).toMatch(/^[a-f0-9]{64}$/iu);
    expect(Number.isInteger(bootstrapSource.bytes)).toBe(true);
    expect(bootstrapSource.bytes as number).toBeGreaterThan(0);
    expect(Number.isInteger(bootstrapSource.lineNumber)).toBe(true);
    expect(Number.isInteger(bootstrapSource.columnNumber)).toBe(true);

    const disposalPending = await withFailureDeadline(
      handoffDriver.nextEvent(),
      "The original application disposal Promise did not remain pending across the held release",
    );

    expect(disposalPending.kind).toBe("feed-application-disposal-pending");
    expect(disposalPending.state).toBe("pending");
    expect(disposalPending.disposePromiseObjectId).toBe(disposalStarted.disposePromiseObjectId);

    nativeRelease.release();
    await handoffDriver.sendCommand("release-feed-provider");

    const nativeReleaseSettled = await withFailureDeadline(
      handoffDriver.nextEvent(),
      "The native Feed cleanup promise did not settle after provider release",
    );

    expect(nativeReleaseSettled.kind).toBe("feed-release-settled");

    const applicationDisposed = await withFailureDeadline(
      handoffDriver.nextEvent(),
      "The same MountedApplication.dispose Promise did not settle after provider release",
    );

    expect(applicationDisposed.kind).toBe("feed-application-disposal-settled");
    expect(applicationDisposed.state).toBe("fulfilled");
    expect(applicationDisposed.disposePromiseObjectId).toBe(disposalStarted.disposePromiseObjectId);
    const handoffStatus = await handoffDriver.child.exited;
    const handoffErrors = await handoffDriver.stderr;

    if (handoffStatus !== 0 || handoffErrors.length)
      throw new Error(
        "The native-handoff browser scenario failed (" + handoffStatus + ")\n" + handoffErrors,
      );

    const liveDriver = startBrowserDriver(nativeServer.server.url.href, "feed-live-negative");

    drivers.push(liveDriver);
    const live = await withFailureDeadline(
      liveDriver.nextEvent(),
      "The ordinary live Feed did not open through its public client control",
    );

    expect(live.kind).toBe("feed-live-ready");
    expect(live.value).toBe("browser:ordinary-live");
    expect(api.countRequests("feed", "positioned-acquire", "browser")).toBe(2);
    expect(api.countRequests("feed", "positioned-open", "browser")).toBe(2);

    const liveStatus = await liveDriver.child.exited;
    const liveErrors = await liveDriver.stderr;

    if (liveStatus !== 0 || liveErrors.length)
      throw new Error(
        "The ordinary-live browser scenario failed (" + liveStatus + ")\n" + liveErrors,
      );

    api.holdNext("a", "native-table-template", "server");
    api.holdNext("a", "feed-terminal-template-handoff", "server");
    const templateDocumentPending = fetch(
      new URL("/shared?phase=feed-template-handoff", nativeServer.server.url),
    );
    const templateTableDocumentGate = await withFailureDeadline(
      api.waitForRequest("a", "native-table-template", "server"),
      "The template table content did not reach its real async-body server gate",
    );
    const templateDocument = await withFailureDeadline(
      templateDocumentPending,
      "The template Feed preflight did not return its progressive document",
    );

    expect(templateDocument.status).toBe(200);
    expect(api.countRequests("a", "native-table-template", "server")).toBe(1);
    templateTableDocumentGate.release();
    const templateDocumentGate = await withFailureDeadline(
      api.waitForRequest("a", "feed-terminal-template-handoff", "server"),
      "The template Feed preflight did not reach its real server query gate",
    );

    expect(api.countRequests("a", "feed-terminal-template-handoff", "server")).toBe(1);
    templateDocumentGate.release();
    const templateDocumentText = await withFailureDeadline(
      templateDocument.text(),
      "The completed template Feed preflight body did not finish",
    );
    const templateResumeScripts = [
      ...templateDocumentText.matchAll(
        /<script type="module" src="([^"]+)"[^>]*data-hesperia-resume-entry="([^"]+)"[^>]*>/gu,
      ),
    ];

    expect(templateResumeScripts).toHaveLength(1);
    const templateResumeEntryURL = new URL(templateResumeScripts[0]![1]!, templateDocument.url)
      .href;

    api.holdNext("a", "native-table-template", "server");
    api.holdNext("a", "feed-terminal-template-handoff", "server");
    api.holdNext("feed", "positioned-acquire", "browser");
    api.holdNext("feed", "positioned-open", "browser");
    api.holdNext("feed", "positioned-release", "browser");
    const templateDriver = startBrowserDriver(
      nativeServer.server.url.href,
      "feed-template-native-handoff",
      templateResumeEntryURL,
    );

    drivers.push(templateDriver);

    const templateShell = await withFailureDeadline(
      templateDriver.nextEvent(),
      "The exact-entry template Feed browser scenario did not reach its static shell",
    );

    expect(templateShell.kind).toBe("feed-template-shell");
    expect(templateShell.entryURL).toBe(templateResumeEntryURL);
    expect(templateShell.entryRequestCount).toBe(1);

    const templateTableTerminal = await withFailureDeadline(
      waitForRequestOrDriverExit(api, templateDriver, "a", "native-table-template", "server"),
      "The table parent did not reach its late native row gate",
    );

    expect(api.countRequests("a", "native-table-template", "server")).toBe(2);
    templateTableTerminal.release();
    await templateDriver.sendCommand("release-template-table-terminal");

    const templateTablePreclaim = await withFailureDeadline(
      templateDriver.nextEvent(),
      "The late table row did not arrive before the entry release",
    );

    expect(templateTablePreclaim).toMatchObject({
      kind: "feed-template-table-preclaim",
      entryURL: templateResumeEntryURL,
      entryRequestCount: 1,
      tableLateRowPresent: true,
      tableContentIsInert: true,
      tableGroupsRetained: true,
      slotRowsRetained: true,
      sourceCountRetained: true,
    });

    const templateTerminal = await withFailureDeadline(
      waitForRequestOrDriverExit(
        api,
        templateDriver,
        "a",
        "feed-terminal-template-handoff",
        "server",
      ),
      "The browser template Feed did not reach its real server terminal gate",
    );

    expect(api.countRequests("a", "feed-terminal-template-handoff", "server")).toBe(2);
    templateTerminal.release();
    await templateDriver.sendCommand("release-feed-template-terminal");

    const templatePreclaim = await withFailureDeadline(
      templateDriver.nextEvent(),
      "The server-rendered template Feed did not arrive before entry release",
    );

    expect(templatePreclaim).toMatchObject({
      kind: "feed-template-preclaim",
      entryURL: templateResumeEntryURL,
      entryRequestCount: 1,
      serverTerminalPresent: true,
    });

    const templateAcquisition = await withFailureDeadline(
      waitForRequestOrDriverExit(api, templateDriver, "feed", "positioned-acquire", "browser"),
      "The resumed template Feed did not acquire its real browser reader",
    );
    const templateAcquisitionURL = new URL(templateAcquisition.request.url);
    const templateAcquiredAfter = templateAcquisitionURL.searchParams.get("after");

    expect(templateAcquisitionURL.searchParams.get("id")).toBe("template-handoff-feed");
    expect(templateAcquiredAfter).not.toBeNull();
    expect(api.countRequests("feed", "positioned-acquire", "browser")).toBe(3);
    templateAcquisition.release();

    const templateOpen = await withFailureDeadline(
      waitForRequestOrDriverExit(api, templateDriver, "feed", "positioned-open", "browser"),
      "The resumed template Feed did not pass its reader to the actual open",
    );
    const templateOpenURL = new URL(templateOpen.request.url);

    expect(templateOpenURL.searchParams.get("after")).toBe(templateAcquiredAfter);
    expect(templateOpenURL.searchParams.get("reader")).toContain("reader:");
    expect(api.countRequests("feed", "positioned-open", "browser")).toBe(3);
    templateOpen.release();

    const templateReady = await withFailureDeadline(
      templateDriver.nextEvent(),
      "The claimed template Feed did not reach its resumed browser value",
    );

    expect(templateReady).toMatchObject({
      kind: "feed-template-native-handoff-ready",
      value: "browser:template-handoff-feed",
      responseFinished: true,
      entryJoined: true,
      entryRequestCount: 1,
      templateIdentities: {
        template: true,
        content: true,
        host: true,
        feedSection: true,
      },
    });

    await templateDriver.sendCommand("dispose-template-feed");
    const templateDisposalStarted = await withFailureDeadline(
      templateDriver.nextEvent(),
      "The captured MountedApplication did not start template Feed disposal",
    );

    expect(templateDisposalStarted.kind).toBe("feed-template-application-disposal-started");
    expect(typeof templateDisposalStarted.applicationObjectId).toBe("string");
    expect(typeof templateDisposalStarted.disposePromiseObjectId).toBe("string");

    if (
      typeof templateDisposalStarted.bootstrapSource !== "object" ||
      templateDisposalStarted.bootstrapSource === null
    )
      throw new Error("The generated template bootstrap source evidence is missing");

    const templateBootstrapSource = templateDisposalStarted.bootstrapSource as Record<
      string,
      unknown
    >;

    expect(templateBootstrapSource.sha256).toMatch(/^[a-f0-9]{64}$/iu);
    expect(Number.isInteger(templateBootstrapSource.bytes)).toBe(true);
    expect(templateBootstrapSource.bytes as number).toBeGreaterThan(0);
    expect(Number.isInteger(templateBootstrapSource.lineNumber)).toBe(true);
    expect(Number.isInteger(templateBootstrapSource.columnNumber)).toBe(true);

    const templateProviderRelease = await withFailureDeadline(
      waitForRequestOrDriverExit(api, templateDriver, "feed", "positioned-release", "browser"),
      "Disposing the resumed template Feed did not release its actual reader",
    );

    expect(api.countRequests("feed", "positioned-release", "browser")).toBe(3);
    const templateProviderReleaseURL = new URL(templateProviderRelease.request.url);

    expect(templateProviderReleaseURL.searchParams.get("reader")).toBe(
      templateOpenURL.searchParams.get("reader"),
    );

    await templateDriver.sendCommand("inspect-application-disposal-while-release-held");

    const templateDisposalPending = await withFailureDeadline(
      templateDriver.nextEvent(),
      "The original template MountedApplication.dispose Promise did not stay pending",
    );

    expect(templateDisposalPending).toMatchObject({
      kind: "feed-template-application-disposal-pending",
      state: "pending",
      disposePromiseObjectId: templateDisposalStarted.disposePromiseObjectId,
    });

    templateProviderRelease.release();
    await templateDriver.sendCommand("release-template-feed-provider");

    const templateReleaseSettled = await withFailureDeadline(
      templateDriver.nextEvent(),
      "The real template Feed provider release response did not settle",
    );

    expect(templateReleaseSettled.kind).toBe("feed-template-release-settled");

    const templateApplicationDisposed = await withFailureDeadline(
      templateDriver.nextEvent(),
      "The same template MountedApplication.dispose Promise did not settle",
    );

    expect(templateApplicationDisposed).toMatchObject({
      kind: "feed-template-application-disposal-settled",
      state: "fulfilled",
      disposePromiseObjectId: templateDisposalStarted.disposePromiseObjectId,
    });

    const templateStatus = await templateDriver.child.exited;
    const templateErrors = await templateDriver.stderr;

    if (templateStatus !== 0 || templateErrors.length)
      throw new Error(
        "The resumed template Feed scenario failed (" + templateStatus + ")\n" + templateErrors,
      );

    api.holdNext("a", "native-table-cancel", "server");
    const cancelDocumentPending = fetch(
      new URL("/shared?phase=native-table-cancel", nativeServer.server.url),
    );
    const cancelPreflightGate = await withFailureDeadline(
      api.waitForRequest("a", "native-table-cancel", "server"),
      "The cancelable table preflight did not reach its real async-body gate",
    );
    const cancelDocument = await withFailureDeadline(
      cancelDocumentPending,
      "The cancelable table preflight did not publish its shell",
    );

    expect(cancelDocument.status).toBe(200);
    cancelPreflightGate.release();
    const cancelDocumentText = await withFailureDeadline(
      cancelDocument.text(),
      "The cancelable table preflight did not finish after its source settled",
    );
    const cancelResumeScripts = [
      ...cancelDocumentText.matchAll(
        /<script type="module" src="([^"]+)"[^>]*data-hesperia-resume-entry="([^"]+)"[^>]*>/gu,
      ),
    ];

    expect(cancelResumeScripts).toHaveLength(1);
    const cancelResumeEntryURL = new URL(cancelResumeScripts[0]![1]!, cancelDocument.url).href;

    expect(api.countRequests("a", "native-table-cancel", "server")).toBe(1);

    api.holdNext("a", "native-table-cancel", "server");
    const cancelDriver = startBrowserDriver(
      nativeServer.server.url.href,
      "native-table-cancel",
      cancelResumeEntryURL,
    );

    drivers.push(cancelDriver);
    const cancelShell = await withFailureDeadline(
      cancelDriver.nextEvent(),
      "The late-table invalidation case did not reach its held entry shell",
    );

    expect(cancelShell).toMatchObject({
      kind: "native-table-cancel-shell",
      entryURL: cancelResumeEntryURL,
      entryRequestCount: 1,
      tablePresent: true,
    });
    const cancelTableTerminal = await withFailureDeadline(
      waitForRequestOrDriverExit(api, cancelDriver, "a", "native-table-cancel", "server"),
      "The cancelable table source did not reach its actual server gate",
    );

    expect(api.countRequests("a", "native-table-cancel", "server")).toBe(2);
    await cancelDriver.sendCommand("release-native-table-entry");
    const cancelEntryClaimed = await withFailureDeadline(
      cancelDriver.nextEvent(),
      "The exact native table entry did not finish its initial claim while the source stayed held",
    );

    expect(cancelEntryClaimed).toMatchObject({
      kind: "native-table-cancel-entry-claimed",
      entryURL: cancelResumeEntryURL,
      entryJoined: true,
      entryRequestCount: 1,
    });
    await cancelDriver.sendCommand("cancel-native-table");
    const tableCancelled = await withFailureDeadline(
      cancelDriver.nextEvent(),
      "The public table removal did not invalidate its late boundary",
    );

    expect(tableCancelled).toMatchObject({
      kind: "native-table-cancelled",
      entryJoined: true,
      templateRemoved: true,
      lateRowPresent: false,
      staticRowRetained: true,
      entryRequestCount: 1,
    });
    cancelTableTerminal.release();
    const cancelTerminalIgnored = await withFailureDeadline(
      cancelDriver.nextEvent(),
      "A retired table owner was not settled after its late source fulfillment",
    );

    expect(cancelTerminalIgnored).toMatchObject({
      kind: "native-table-cancel-terminal-ignored",
      templateRemoved: true,
      lateRowPresent: false,
      staticRowRetained: true,
      responseFinished: true,
      entryRequestCount: 1,
    });
    const cancelStatus = await cancelDriver.child.exited;
    const cancelErrors = await cancelDriver.stderr;

    if (cancelStatus !== 0 || cancelErrors.length)
      throw new Error(
        "The late-table invalidation scenario failed (" + cancelStatus + ")\n" + cancelErrors,
      );
  } catch (cause) {
    failure = { value: cause };
  } finally {
    const cleanupFailures: unknown[] = [];

    api.releaseAll();

    for (const driver of drivers) {
      if (driver.child.exitCode === null) {
        try {
          driver.child.kill();
        } catch (cause) {
          cleanupFailures.push(cause);
        }
      }

      try {
        await driver.child.exited;
        const errors = await driver.stderr;

        if (errors.length) cleanupFailures.push(new Error("Browser driver stderr:\n" + errors));
      } catch (cause) {
        cleanupFailures.push(cause);
      }
    }

    try {
      await nativeServer?.close();
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    try {
      await api.close();
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    try {
      await rm(root, { recursive: true, force: true });
    } catch (cause) {
      cleanupFailures.push(cause);
    }

    if (failure && cleanupFailures.length)
      // oxlint-disable-next-line no-unsafe-finally -- Preserve the original failure alongside cleanup failures.
      throw new AggregateError(
        [failure.value, ...cleanupFailures],
        "The Feed owner test and cleanup both failed",
        {
          cause: failure.value,
        },
      );

    if (cleanupFailures.length)
      // oxlint-disable-next-line no-unsafe-finally -- Report cleanup failures after the test finishes.
      throw new AggregateError(cleanupFailures, "The Feed owner test cleanup failed");
  }

  if (failure) throw failure.value;
}, 120_000);

function createApiGateServer(): ApiGateServer {
  const heldCounts = new Map<string, number>();
  const requestCounts = new Map<string, number>();
  const queued = new Map<string, ApiRequestGate[]>();
  const waiters = new Map<string, ((gate: ApiRequestGate) => void)[]>();
  const active = new Set<ApiRequestGate>();
  let releasedAll = false;
  let requestSequence = 0;
  const positionedReaders = new Set<string>();
  const corsHeaders = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      if (request.method === "OPTIONS")
        return new Response(null, { status: 204, headers: corsHeaders });

      const url = new URL(request.url);
      const isGraphQL = url.pathname === "/graphql/progressive";
      const positioned = /^\/api\/positioned-feed\/(open|acquire|release)$/u.exec(url.pathname);
      let graphQLId: string | undefined;

      if (isGraphQL) {
        if (request.method !== "POST")
          return new Response("GraphQL requires POST", { status: 405, headers: corsHeaders });

        let body: unknown;

        try {
          body = await request.json();
        } catch {
          return new Response("Invalid GraphQL JSON", { status: 400, headers: corsHeaders });
        }

        const operation = body as { readonly query?: unknown; readonly variables?: unknown } | null;
        const variables = operation?.variables as { readonly id?: unknown } | null;

        if (
          typeof operation?.query !== "string" ||
          typeof variables?.id !== "string" ||
          !variables.id
        )
          return new Response("Invalid GraphQL operation", { status: 400, headers: corsHeaders });

        graphQLId = variables.id;
      }

      const match = /^\/api\/progressive\/(a|b)\/([^/]+)$/u.exec(url.pathname);

      if (!isGraphQL && !match && !positioned)
        return new Response("Not found", { status: 404, headers: corsHeaders });

      const resource = positioned ? "feed" : isGraphQL ? "a" : (match![1] as "a" | "b" | "feed");
      const key = positioned
        ? "positioned-" + positioned[1]
        : isGraphQL
          ? "graphql:" + graphQLId
          : decodeURIComponent(match![2]!);
      const side = url.searchParams.get("side");

      if (side !== "server" && side !== "browser")
        return new Response("Invalid request side", { status: 400, headers: corsHeaders });

      const requestKey = gateKey(resource, key, side);
      const sequence = ++requestSequence;

      requestCounts.set(requestKey, (requestCounts.get(requestKey) ?? 0) + 1);
      const remaining = heldCounts.get(requestKey) ?? 0;

      if (!releasedAll && remaining > 0) {
        heldCounts.set(requestKey, remaining - 1);

        const released = deferred<void>();
        let isReleased = false;
        const gate: ApiRequestGate = {
          request,
          sequence,
          get released() {
            return isReleased;
          },
          release() {
            if (isReleased) return;

            isReleased = true;
            active.delete(gate);
            released.resolve(undefined);
          },
        };

        active.add(gate);
        publishGate(queued, waiters, requestKey, gate);

        await released.promise;
      }

      if (positioned?.[1] === "acquire") {
        const id = url.searchParams.get("id");
        const after = Number(url.searchParams.get("after"));

        if (!id || !Number.isSafeInteger(after) || after < 0)
          return new Response("Invalid positioned reader request", {
            status: 400,
            headers: corsHeaders,
          });

        const readerId = "reader:" + id + ":" + sequence;

        positionedReaders.add(readerId);
        return Response.json(
          { reader: { id: readerId, inputId: id, after } },
          { headers: corsHeaders },
        );
      }

      if (positioned?.[1] === "open") {
        const id = url.searchParams.get("id");
        const after = Number(url.searchParams.get("after") ?? "0");

        if (!id || !Number.isSafeInteger(after) || after < 0)
          return new Response("Invalid positioned stream request", {
            status: 400,
            headers: corsHeaders,
          });

        const readerId = url.searchParams.get("reader");

        if (readerId && !positionedReaders.has(readerId))
          return new Response("The positioned reader was not issued by this provider", {
            status: 403,
            headers: corsHeaders,
          });

        return Response.json(
          {
            events: [{ position: after + 1, value: { message: side + ":" + id } }],
          },
          { headers: corsHeaders },
        );
      }

      if (positioned?.[1] === "release") {
        const readerId = url.searchParams.get("reader");

        if (!readerId || !positionedReaders.delete(readerId))
          return new Response("The positioned reader was not released exactly once", {
            status: 410,
            headers: corsHeaders,
          });

        return new Response(null, { status: 204, headers: corsHeaders });
      }

      return Response.json(
        isGraphQL ? { data: { gate: side + ":" + graphQLId } } : { message: side + ":" + key },
        { headers: corsHeaders },
      );
    },
  });

  return {
    origin: server.url.origin,
    holdNext(resource, key, side, count = 1) {
      const requestKey = gateKey(resource, key, side);

      heldCounts.set(requestKey, (heldCounts.get(requestKey) ?? 0) + count);
    },
    waitForRequest(resource, key, side) {
      const requestKey = gateKey(resource, key, side);
      const pending = queued.get(requestKey) ?? [];

      if (pending.length) return Promise.resolve(pending.shift()!);

      return new Promise((resolve) => {
        const requestWaiters = waiters.get(requestKey) ?? [];

        requestWaiters.push(resolve);
        waiters.set(requestKey, requestWaiters);
      });
    },
    countRequests(resource, key, side) {
      return requestCounts.get(gateKey(resource, key, side)) ?? 0;
    },
    lastRequestSequence() {
      return requestSequence;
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

async function waitForRequestAfter(
  api: ApiGateServer,
  driver: BrowserDriver,
  resource: "a" | "b" | "feed",
  key: string,
  side: "server" | "browser",
  sequence: number,
): Promise<ApiRequestGate> {
  while (true) {
    const gate = await waitForRequestOrDriverExit(api, driver, resource, key, side);

    if (gate.sequence > sequence) return gate;

    gate.release();
  }
}

function waitForRequestOrDriverExit(
  api: ApiGateServer,
  driver: BrowserDriver,
  resource: "a" | "b" | "feed",
  key: string,
  side: "server" | "browser",
): Promise<ApiRequestGate> {
  const request = api.waitForRequest(resource, key, side);
  const driverExit = driver.child.exited.then(async (status) => {
    const errors = await driver.stderr;

    throw new Error(
      `The browser driver exited while waiting for ${resource}/${key}/${side} (${status})` +
        (errors.length ? `\n${errors}` : ""),
    );
  });

  return Promise.race([request, driverExit]);
}

function publishGate(
  queued: Map<string, ApiRequestGate[]>,
  waiters: Map<string, ((gate: ApiRequestGate) => void)[]>,
  key: string,
  gate: ApiRequestGate,
): void {
  const requestWaiters = waiters.get(key);

  if (requestWaiters?.length) {
    const resolve = requestWaiters.shift()!;

    if (!requestWaiters.length) waiters.delete(key);

    resolve(gate);

    return;
  }

  const requests = queued.get(key) ?? [];

  requests.push(gate);
  queued.set(key, requests);
}

function gateKey(resource: "a" | "b" | "feed", key: string, side: "server" | "browser"): string {
  return `${resource}:${key}:${side}`;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });

  return { promise, resolve };
}

function startBrowserDriver(
  applicationURL: string,
  scenario?:
    | "native-standards"
    | "required-transfer-only"
    | "feed-missing-hook"
    | "feed-late-cancel"
    | "feed-native-handoff"
    | "feed-template-native-handoff"
    | "native-table-cancel"
    | "feed-live-negative"
    | "guard-complete-delivery"
    | "route-outcomes",
  entryURL?: string,
  browserName?: "chromium" | "firefox" | "webkit",
): BrowserDriver {
  const chromeExecutablePath = process.env.HESPERIA_CHROME_EXECUTABLE_PATH;

  if (
    chromeExecutablePath !== undefined &&
    (!chromeExecutablePath || !isAbsolute(chromeExecutablePath))
  )
    throw new Error("HESPERIA_CHROME_EXECUTABLE_PATH must be a nonempty absolute path");

  const child = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      "--no-install",
      join(import.meta.dir, "fixtures/drivers/progressive-application-routing-browser.mjs"),
      pathToFileURL(resolve(import.meta.dir, "../../node_modules/playwright/index.mjs")).href,
      applicationURL,
      ...(scenario ? [scenario] : []),
      ...(entryURL ? [entryURL] : []),
      ...(browserName ? [browserName] : []),
    ],
    {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 80_000,
      ...(chromeExecutablePath === undefined
        ? {}
        : { env: { ...process.env, HESPERIA_CHROME_EXECUTABLE_PATH: chromeExecutablePath } }),
    },
  );
  const reader = child.stdout.getReader();
  const stderr = new Response(child.stderr).text();
  const decoder = new TextDecoder();
  let buffered = "";

  return {
    child,
    stderr,
    async nextEvent() {
      while (true) {
        const newline = buffered.indexOf("\n");

        if (newline >= 0) {
          const line = buffered.slice(0, newline);

          buffered = buffered.slice(newline + 1);

          return JSON.parse(line) as DriverEvent;
        }

        const result = await reader.read();

        if (result.done) {
          const [status, errors] = await Promise.all([child.exited, stderr]);

          throw new Error(
            `The browser driver exited before reporting its next event (${status})` +
              (errors.length ? `\n${errors}` : ""),
          );
        }

        buffered += decoder.decode(result.value, { stream: true });
      }
    },
    async sendCommand(command) {
      const stdin = child.stdin;

      if (!stdin) throw new TypeError("The browser driver has no command input");

      stdin.write(JSON.stringify({ command }) + "\n");
      await stdin.flush();
    },
  };
}
