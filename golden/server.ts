import { spawn } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createTargetedHost, readTargetedBuild, type ApplicationHost } from "@hesperia/hosting";
import {
  BROWSER_MODULE_PRELOADS_ASSET,
  BROWSER_STATIC_ROUTING_ASSET,
} from "@hesperia/hosting/internal";
import type { CompileResult, VirtualModule } from "@hesperia/compiler/tooling";
import { prepareBuild, writeBuild } from "@hesperia/tooling/project-service";
import { verifyAeoliaInputs } from "./verify-aeolia-inputs";
import { verifyWorkspacePackages } from "./verify-packages";

const port = Number(process.env.HESPERIA_GOLDEN_PORT ?? "4189");

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("HESPERIA_GOLDEN_PORT must be an integer between 1 and 65535");
}

const fixtureResources: {
  resource: { close(): Promise<void> };
  label:
    | "development"
    | "component-css"
    | "checklist"
    | "public-values"
    | "optional-styling"
    | "other";
}[] = [];
let server: ReturnType<typeof Bun.serve> | undefined;
let closing: Promise<void> | undefined;
let shuttingDown = false;
let startupFailed = false;
let stopDevelopment: (() => void) | undefined;
let signalShutdown: Promise<void> | undefined;
const ownerPipeEnabled = process.env.HESPERIA_GOLDEN_OWNER_PIPE === "1";
const traceEnabled =
  process.env.HESPERIA_GOLDEN_STARTUP_TRACE === "1" ||
  (process.env.HESPERIA_GOLDEN_STARTUP_TRACE === undefined &&
    process.env.GITHUB_ACTIONS === "true" &&
    Boolean(process.env.GOLDEN_PROJECT));
const startupTraceOrigin = ownerPipeEnabled && traceEnabled ? performance.now() : undefined;
let startupTraceSequence = 0;
const startupInterrupted = new Error("Golden server startup interrupted");
let finishStartup!: () => void;
const startupFinished = new Promise<void>((resolveStartup) => {
  finishStartup = resolveStartup;
});

function assertStartupActive(): void {
  if (shuttingDown || startupFailed) throw startupInterrupted;
}

function traceStartup(
  phase: string,
  event: "begin" | "complete" | "interrupted" | "failed",
  fixture?: string,
): void {
  if (startupTraceOrigin === undefined || startupTraceSequence >= 48) return;

  startupTraceSequence++;

  try {
    console.error(
      `[hesperia-golden-startup] ${JSON.stringify({
        pid: process.pid,
        sequence: startupTraceSequence,
        elapsedMs: Math.round(performance.now() - startupTraceOrigin),
        phase,
        event,
        fixture,
      })}`,
    );
  } catch {
    // Diagnostic output should never change startup or cleanup.
  }
}

function openDevelopmentListener(): Promise<URL> {
  const child = spawn(
    process.execPath,
    ["--conditions=development", resolve(import.meta.dir, "optional-styling-development.ts")],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const ready = Promise.withResolvers<URL>();
  const joined = Promise.withResolvers<void>();
  let failure: Error | undefined;
  let reported = false;
  let stopping = false;
  let exited = false;
  let closed = false;

  function stop() {
    if (stopping) return;
    stopping = true;
    traceStartup("development-stop", "begin");
    if (!reported) ready.reject(startupInterrupted);
    if (!child.stdin.destroyed) child.stdin.end();
  }

  function fail() {
    failure ??= new Error("Golden development listener failed");
    ready.reject(failure);
    stop();
    if (reported && !shuttingDown && !startupFailed) requestShutdown(false);
  }

  stopDevelopment = stop;
  fixtureResources.push({
    label: "development",
    resource: {
      async close() {
        stop();
        await joined.promise;
        if (failure) throw failure;
      },
    },
  });

  child.on("error", fail);
  child.stdin.on("error", fail);
  child.stdout.on("error", fail);
  const lines = createInterface({ input: child.stdout });

  lines.on("error", fail);
  lines.on("line", (line) => {
    if (!child.pid) return fail();
    if (line === `closed ${child.pid}` && stopping && !closed) {
      traceStartup("development-closed-marker", "complete");
      closed = true;
      return;
    }

    const match = /^listening (\d+) (\d{1,5})$/.exec(line);

    if (!match || Number(match[1]) !== child.pid || reported || closed) return fail();
    const selectedPort = Number(match[2]);

    if (selectedPort < 1 || selectedPort > 65535) return fail();
    reported = true;

    if (stopping || exited || child.exitCode !== null || child.signalCode !== null) {
      if (!stopping) fail();
      return;
    }

    traceStartup("development-port-admitted", "complete");
    ready.resolve(new URL(`http://127.0.0.1:${selectedPort}/`));
  });
  child.once("exit", (code, signal) => {
    traceStartup(
      "development-exit",
      stopping && code === 0 && signal === null ? "complete" : "failed",
    );
    exited = true;
    if (!stopping || code !== 0 || signal !== null) fail();
  });
  child.once("close", (code, signal) => {
    traceStartup(
      "development-pipes-close",
      stopping && exited && closed && code === 0 && signal === null ? "complete" : "failed",
    );
    stopDevelopment = undefined;
    if (!stopping || !exited || !closed || code !== 0 || signal !== null) fail();
    joined.resolve();
  });

  return ready.promise;
}

function closeFixtureResources(): Promise<void> {
  if (closing) return closing;

  closing = (async () => {
    const failures: unknown[] = [];

    try {
      if (server) {
        traceStartup("server-stop", "begin");
        await server.stop(false);
        traceStartup("server-stop", "complete");
      }
    } catch (cause) {
      traceStartup("server-stop", "failed");
      failures.push(cause);
    }

    traceStartup("fixture-resources-close", "begin");
    const results = await Promise.allSettled(
      fixtureResources.map(({ resource, label }) =>
        Promise.resolve()
          .then(() => {
            traceStartup("fixture-resource-close", "begin", label);
            return resource.close();
          })
          .then(
            (value) => {
              traceStartup("fixture-resource-close", "complete", label);
              return value;
            },
            (cause: unknown) => {
              traceStartup("fixture-resource-close", "failed", label);
              throw cause;
            },
          ),
      ),
    );

    traceStartup(
      "fixture-resources-close",
      results.some((result) => result.status === "rejected") ? "failed" : "complete",
    );
    for (const result of results) if (result.status === "rejected") failures.push(result.reason);

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1) throw new AggregateError(failures, "Golden fixture shutdown failed");
  })();

  return closing;
}

function removeShutdownSignalHandlers(): void {
  process.off("SIGINT", handleShutdownSignal);
  process.off("SIGTERM", handleShutdownSignal);
}

function requestShutdown(fromOwnerPipe: boolean): void {
  shuttingDown = true;
  if (signalShutdown) return;
  stopDevelopment?.();

  signalShutdown = startupFinished
    .then(closeFixtureResources)
    .then(() => {
      if (fromOwnerPipe)
        console.log(`[hesperia-golden-owner] production hosts closed pid=${process.pid}`);
    })
    .catch((cause: unknown) => {
      if (!startupFailed) {
        console.error("[hesperia-golden] Failed to close fixture hosts", cause);
        process.exitCode = 1;
      }
    })
    .finally(() => {
      removeShutdownSignalHandlers();

      if (ownerPipeEnabled) {
        process.stdin.off("end", handleOwnerPipeEnd);
        process.stdin.pause();
        process.stdin.destroy();
      }
    });
}

function handleShutdownSignal(): void {
  requestShutdown(false);
}

function handleOwnerPipeEnd(): void {
  traceStartup("owner-eof", "complete");
  requestShutdown(true);
}

process.on("SIGINT", handleShutdownSignal);
process.on("SIGTERM", handleShutdownSignal);

if (ownerPipeEnabled) {
  process.stdin.once("end", handleOwnerPipeEnd);
  process.stdin.resume();
}

try {
  assertStartupActive();

  traceStartup("workspace-packages", "begin");

  await verifyWorkspacePackages();

  assertStartupActive();

  traceStartup("workspace-packages", "complete");

  traceStartup("compiler-tooling", "begin");

  const compilerTools = await realpath(
    fileURLToPath(import.meta.resolve("@hesperia/compiler/tooling")),
  );
  const expectedTools = await realpath(
    resolve(import.meta.dir, "../packages/compiler/dist/tooling.js"),
  );

  if (relative(expectedTools, compilerTools) !== "")
    throw new Error(
      `Golden compiler tools resolved to ${compilerTools}, expected ${expectedTools}`,
    );

  const { emitAnalysis, openCheckingProject } = await import("@hesperia/compiler/tooling");

  assertStartupActive();

  traceStartup("compiler-tooling", "complete");

  async function openNamedFixture(name: string) {
    assertStartupActive();
    const generatedBase = `/_hesperia/golden/${name}/`;
    const fixture = await openProductionFixture(
      resolve(import.meta.dir, "fixtures", name),
      "/",
      generatedBase,
      name,
    );

    return { basePath: `/${name}`, generatedBase, ...fixture };
  }

  async function openLocalFixtures() {
    const component = await openNamedFixture("component-css");
    const checklist = await openNamedFixture("checklist");

    return [component, checklist];
  }

  async function openStylingFixtures() {
    assertStartupActive();
    traceStartup("optional-styling-development-listener", "begin");

    const development = await openDevelopmentListener();

    assertStartupActive();
    traceStartup("optional-styling-development-listener", "complete");

    const production = await openProductionFixture(
      resolve(import.meta.dir, "fixtures/optional-styling"),
      "/optional-styling/production",
      "/optional-styling/production/_hesperia/",
      "optional-styling",
    );

    return { development, production: production.host };
  }

  const startupFailures: unknown[] = [];

  function observeStartup<T>(operation: Promise<T>): Promise<T> {
    return operation.catch((cause: unknown) => {
      if (cause !== startupInterrupted) startupFailures.push(cause);
      throw cause;
    });
  }

  // Separate project workers can overlap the serial in-process builds. Keep each root sequential.
  const startup = [
    observeStartup(openStylingFixtures()),
    observeStartup(openNamedFixture("public-values")),
    observeStartup(openLocalFixtures()),
  ] as const;
  const stopFailedStartup = async (cause: unknown): Promise<never> => {
    startupFailed = true;
    stopDevelopment?.();

    // A late Host acquisition must register its resource before cleanup takes the snapshot.
    await Promise.allSettled(startup);

    if (startupFailures.length > 1)
      throw new AggregateError(startupFailures, "Golden fixture startup failed", {
        cause: startupFailures[0],
      });

    throw startupFailures.length === 1 ? startupFailures[0] : cause;
  };
  const [styling, publicValues, localFixtures] =
    await Promise.all(startup).catch(stopFailedStartup);

  assertStartupActive();
  const fixtureHosts = [...localFixtures, publicValues];
  const optionalStylingDevelopment = styling.development;
  const optionalStylingProductionHost = styling.production;
  const componentCssFrame =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Component CSS mount document</title></head><body><section id="first-target"></section><section id="second-target"></section><section id="control-target"></section></body></html>';
  const assetContentTypes: Readonly<Record<string, string>> = {
    css: "text/css; charset=utf-8",
    js: "text/javascript; charset=utf-8",
    json: "application/json; charset=utf-8",
    map: "application/json; charset=utf-8",
  };

  async function openProductionFixture(
    root: string,
    mountURL: string,
    generatedBase: string,
    fixtureName: string,
  ) {
    assertStartupActive();

    traceStartup("production-build", "begin", fixtureName);

    const prepared = await prepareBuild(root);

    assertStartupActive();

    traceStartup("production-build", "complete", fixtureName);

    traceStartup("production-publication", "begin", fixtureName);

    const publicationRoot = await mkdtemp(join(tmpdir(), "hesperia-golden-publication-"));

    let fixture: { host: ApplicationHost; files: ReadonlyMap<string, Blob> };

    try {
      assertStartupActive();
      const output = await writeBuild(publicationRoot, prepared, {
        mountURL,
        generatedAssets: { baseURL: generatedBase },
      });
      const captured = await readTargetedBuild(output);

      if (
        !("deployment" in captured) ||
        captured.version !== 4 ||
        captured.control.kind !== "browser" ||
        captured.deployment.mountPathname !== mountURL ||
        captured.deployment.generatedAssets.root.kind !== "path" ||
        captured.deployment.generatedAssets.root.pathname !== generatedBase
      )
        throw new Error(`Golden production fixture has an unexpected deployment: ${root}`);

      assertStartupActive();
      const resource = await createTargetedHost(captured);

      const label =
        fixtureName === "component-css" ||
        fixtureName === "checklist" ||
        fixtureName === "public-values" ||
        fixtureName === "optional-styling"
          ? fixtureName
          : "other";

      fixtureResources.push({ resource, label });

      if (resource.kind !== "browser")
        throw new Error(`Golden production fixture returned a non-browser host: ${root}`);

      fixture = { host: resource.host, files: captured.inventory.files };
    } catch (cause) {
      try {
        await rm(publicationRoot, { recursive: true, force: true });
      } catch (cleanupError) {
        throw new AggregateError(
          [cause, cleanupError],
          "Golden fixture publication cleanup failed",
        );
      }

      throw cause;
    }

    await rm(publicationRoot, { recursive: true, force: true });
    assertStartupActive();

    traceStartup("production-publication", "complete", fixtureName);

    return fixture;
  }

  const browserAssets = new Map<string, Blob>();

  for (const { files } of fixtureHosts) {
    for (const [pathname, asset] of files) {
      // The target hosts own these fixed-name, fixture-specific manifests.
      if (pathname === BROWSER_MODULE_PRELOADS_ASSET || pathname === BROWSER_STATIC_ROUTING_ASSET)
        continue;

      const previous = browserAssets.get(pathname);

      if (previous) {
        const [priorBytes, nextBytes] = await Promise.all([
          previous.arrayBuffer(),
          asset.arrayBuffer(),
        ]);

        if (!Buffer.from(priorBytes).equals(Buffer.from(nextBytes))) {
          throw new Error(`Golden projects emitted different content at ${pathname}`);
        }
      } else {
        browserAssets.set(pathname, asset);
      }
    }
  }

  function browserAsset(pathname: string): Response | undefined {
    const asset = browserAssets.get(pathname);

    if (!asset) return undefined;

    const extension = pathname.split(".").at(-1) ?? "";

    return new Response(asset, {
      headers: {
        "cache-control": "no-store",
        "content-type": asset.type || assetContentTypes[extension] || "application/octet-stream",
      },
    });
  }

  function fixtureHostForPath(pathname: string) {
    return fixtureHosts.find(
      ({ basePath }) => pathname === basePath || pathname.startsWith(`${basePath}/`),
    );
  }

  function withoutCaching(response: Response): Response {
    const headers = new Headers(response.headers);

    headers.set("cache-control", "no-store");

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  const entrypoints = new Map([
    [
      "blob-attributes",
      resolve(import.meta.dir, "fixtures/blob-attributes/blob-attributes.fixture.ts"),
    ],
    ["identity", resolve(import.meta.dir, "fixtures/native-identity/identity.fixture.ts")],
    ["native-events", resolve(import.meta.dir, "fixtures/native-events/native-events.fixture.ts")],
    [
      "task-cancellation",
      resolve(import.meta.dir, "fixtures/task-cancellation/task-cancellation.fixture.ts"),
    ],
    [
      "embed-security",
      resolve(import.meta.dir, "fixtures/embed-security/embed-security.fixture.ts"),
    ],
    ["lifecycle", resolve(import.meta.dir, "fixtures/lifecycle/lifecycle.fixture.ts")],
  ]);

  async function compileFixtures(modules: VirtualModule[]) {
    assertStartupActive();
    const results = new Map<string, CompileResult>();
    const session = await openCheckingProject(modules);

    try {
      assertStartupActive();

      for (const { filename } of modules) {
        const analysis = session.analyses.get(filename);

        if (!analysis) throw new Error(`Golden TSX input was not analyzed: ${filename}`);

        results.set(
          filename,
          emitAnalysis(analysis, {
            filename,
            allowUnsafeEmbed: filename.toLowerCase().endsWith("embedsecurity.tsx"),
          }),
        );
      }

      return results;
    } finally {
      await session.dispose();
    }
  }

  assertStartupActive();

  traceStartup("fixture-bundle", "begin");

  const built = await Bun.build({
    entrypoints: [...entrypoints.values()],
    target: "browser",
    format: "esm",
    metafile: true,
    sourcemap: "inline",
    plugins: [
      {
        name: "hesperia-golden-tsx",

        setup(builder) {
          type Batch = { modules: VirtualModule[]; results?: ReturnType<typeof compileFixtures> };
          let pending: Batch = { modules: [] };

          builder.onLoad({ filter: /\.tsx$/u }, async ({ path, defer }) => {
            const source = await Bun.file(path).text();
            const batch = pending;

            // Let Bun collect the other TSX imports before opening the checker.
            batch.modules.push({ filename: path, source });
            await defer();

            // Imports discovered in emitted TSX belong to a later checking session.
            if (!batch.results) {
              pending = { modules: [] };
              batch.results = compileFixtures(batch.modules);
            }

            const result = (await batch.results).get(path);

            if (!result) throw new Error(`Golden TSX input was not emitted: ${path}`);

            const errors = result.diagnostics.filter(({ severity }) => severity === "error");

            if (errors.length > 0) {
              throw new Error(errors.map(({ message }) => `${path}: ${message}`).join("\n"));
            }

            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });

  if (!built.success) {
    throw new AggregateError(built.logs, "Golden application compilation failed");
  }

  if (!built.metafile) throw new Error("Bun did not return golden build metadata");

  traceStartup("fixture-bundle", "complete");

  traceStartup("bundle-identity", "begin");

  const scripts = new Map<string, string>();
  const expectedEntryPoints = new Map(
    await Promise.all(
      [...entrypoints].map(async ([name, path]) => [await realpath(path), name] as const),
    ),
  );
  const mappedEntryPoints = new Set<string>();

  for (const artifact of built.outputs) {
    if (artifact.kind !== "entry-point") continue;

    const outputMetadata =
      built.metafile.outputs[artifact.path] ??
      Object.entries(built.metafile.outputs).find(
        ([path]) => resolve(import.meta.dir, path) === resolve(import.meta.dir, artifact.path),
      )?.[1];

    if (!outputMetadata?.entryPoint) {
      throw new Error(`Bun emitted ${artifact.path} without entrypoint metadata`);
    }

    const emittedEntryPoint = await realpath(resolve(import.meta.dir, outputMetadata.entryPoint));
    const name = expectedEntryPoints.get(emittedEntryPoint);

    if (!name)
      throw new Error(`Bun emitted an unrecognized golden entrypoint: ${emittedEntryPoint}`);

    if (mappedEntryPoints.has(name))
      throw new Error(`Bun emitted golden entry ${name} more than once`);

    mappedEntryPoints.add(name);

    scripts.set(`/${name}.js`, await artifact.text());
  }

  for (const name of entrypoints.keys()) {
    if (!mappedEntryPoints.has(name))
      throw new Error(`Golden application entry ${name} produced no browser bundle`);
  }

  const aeoliaRoot = await realpath(resolve(import.meta.dir, "..", "node_modules", "aeolia"));

  await verifyAeoliaInputs(
    Object.keys(built.metafile.inputs).map((path) => resolve(import.meta.dir, path)),
    aeoliaRoot,
  );

  console.log(
    `[hesperia-golden] entrypoint output mapping verified: ${[...mappedEntryPoints].join(", ")}`,
  );

  console.log(`[hesperia-golden] Aeolia inputs share one emitted package root: ${aeoliaRoot}`);

  traceStartup("bundle-identity", "complete");

  const embedChild =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Controlled embed child</title></head><body><script>const caseId = new URLSearchParams(location.search).get("case") ?? "missing"; document.documentElement.dataset.embedScriptRan = "true"; let parentAccess = "denied"; try { parent.document.documentElement.dataset.embedChildAccess = caseId; parentAccess = "allowed"; } catch {} parent.postMessage({ type: "hesperia-embed-child", caseId, childOrigin: location.origin, parentAccess }, "*");</script></body></html>';

  const pages = new Map([
    ["/", await Bun.file(resolve(import.meta.dir, "index.html")).text()],
    [
      "/blob-attributes",
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Blob attributes</title></head><body><div id="app"></div><script type="module" src="/blob-attributes.js"></script></body></html>`,
    ],
    [
      "/identity",
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Native identity</title></head><body><div id="app"></div><script type="module" src="/identity.js"></script></body></html>`,
    ],
    [
      "/native-events",
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Native events</title></head><body><div id="app"></div><script type="module" src="/native-events.js"></script></body></html>`,
    ],
    [
      "/task-cancellation",
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Task cancellation</title></head><body><div id="app"></div><script type="module" src="/task-cancellation.js"></script></body></html>`,
    ],
    [
      "/embed-security",
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Embed security</title></head><body><div id="app"></div><script type="module" src="/embed-security.js"></script></body></html>',
    ],
    [
      "/lifecycle",
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Lifecycle</title></head><body><div id="app"></div><script type="module" src="/lifecycle.js"></script></body></html>',
    ],
  ]);

  assertStartupActive();

  traceStartup("listener", "begin");

  server = Bun.serve({
    hostname: "127.0.0.1",
    port,

    fetch(request) {
      const { pathname } = new URL(request.url);

      if (pathname === "/health") return new Response("hesperia-golden-ready");

      // The development listener owns the document metadata, assets and update stream together.
      if (pathname === "/optional-styling/development") {
        const destination = new URL(optionalStylingDevelopment);

        destination.search = new URL(request.url).search;
        return new Response(null, {
          status: 307,
          headers: { location: destination.href, "cache-control": "no-store" },
        });
      }

      const optionalStylingResponse = optionalStylingProductionHost.handle(request);

      if (optionalStylingResponse) return optionalStylingResponse;

      const managedFixture = fixtureHosts.find(({ generatedBase }) =>
        pathname.startsWith(generatedBase),
      );

      if (managedFixture) {
        const response = managedFixture.host.handle(request);

        return response ? withoutCaching(response) : new Response(null, { status: 404 });
      }

      if (pathname === "/_hesperia" || pathname.startsWith("/_hesperia/"))
        return new Response(null, { status: 404 });

      const fixture = fixtureHostForPath(pathname);

      if (fixture) {
        const response = fixture.host.handle(request);

        if (response) return withoutCaching(response);
      }

      if (pathname === "/component-css-frame") {
        return new Response(componentCssFrame, {
          headers: { "cache-control": "no-store", "content-type": "text/html; charset=utf-8" },
        });
      }

      const assetResponse = browserAsset(pathname);

      if (assetResponse) return assetResponse;

      if (pathname === "/embed-child") {
        return new Response(embedChild, {
          headers: {
            "cache-control": "no-store",
            "content-type": "text/html; charset=utf-8",
            "x-content-type-options": "nosniff",
          },
        });
      }

      const script = scripts.get(pathname);

      if (script !== undefined) {
        return new Response(script, {
          headers: { "content-type": "text/javascript; charset=utf-8" },
        });
      }

      const page = pages.get(pathname);

      if (page !== undefined) {
        return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
      }

      return new Response("Not found", { status: 404 });
    },
  });

  console.log(`[hesperia-golden] Browse fixtures at ${server.url}`);

  traceStartup("listener", "complete");
} catch (cause) {
  startupFailed = true;

  traceStartup("startup", cause === startupInterrupted ? "interrupted" : "failed");

  try {
    await closeFixtureResources();
  } catch (cleanupError) {
    throw new AggregateError([cause, cleanupError], "Golden server startup and cleanup failed");
  }

  if (cause !== startupInterrupted) throw cause;
} finally {
  finishStartup();

  if (startupFailed && !shuttingDown) {
    removeShutdownSignalHandlers();

    if (ownerPipeEnabled) {
      process.stdin.pause();
      process.stdin.destroy();
    }
  }
}
