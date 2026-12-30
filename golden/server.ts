import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createHost,
  createTargetedHost,
  readTargetedBuild,
  type ApplicationHost,
  type CapturedBuild,
  type TargetedHostResource,
} from "@hesperia/hosting";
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

const productionResources: TargetedHostResource[] = [];
let server: ReturnType<typeof Bun.serve> | undefined;
let closing: Promise<void> | undefined;
let shuttingDown = false;
let startupFailed = false;
let signalShutdown: Promise<void> | undefined;
const ownerPipeEnabled = process.env.HESPERIA_GOLDEN_OWNER_PIPE === "1";
const startupInterrupted = new Error("Golden server startup interrupted");
let finishStartup!: () => void;
const startupFinished = new Promise<void>((resolveStartup) => {
  finishStartup = resolveStartup;
});

function assertStartupActive(): void {
  if (shuttingDown || startupFailed) throw startupInterrupted;
}

function closeProductionResources(): Promise<void> {
  if (closing) return closing;

  closing = (async () => {
    const failures: unknown[] = [];

    try {
      if (server) await server.stop(false);
    } catch (cause) {
      failures.push(cause);
    }

    const results = await Promise.allSettled(
      productionResources.map((resource) => Promise.resolve().then(() => resource.close())),
    );

    for (const result of results) if (result.status === "rejected") failures.push(result.reason);

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, "Golden production host shutdown failed");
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

  signalShutdown = startupFinished
    .then(closeProductionResources)
    .then(() => {
      if (fromOwnerPipe)
        console.log(`[hesperia-golden-owner] production hosts closed pid=${process.pid}`);
    })
    .catch((cause: unknown) => {
      if (!startupFailed) {
        console.error("[hesperia-golden] Failed to close production hosts", cause);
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
  await verifyWorkspacePackages();
  assertStartupActive();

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

  async function openNamedFixture(name: string) {
    assertStartupActive();
    const generatedBase = `/_hesperia/golden/${name}/`;
    const fixture = await openProductionFixture(
      resolve(import.meta.dir, "fixtures", name),
      "/",
      generatedBase,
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
    const root = resolve(import.meta.dir, "fixtures/optional-styling");
    const build = await prepareBuild(root, true);

    assertStartupActive();
    const development = await createHost(captureHostingBuild(build), {
      mountURL: "/optional-styling/development",
    });
    const production = await openProductionFixture(
      root,
      "/optional-styling/production",
      "/optional-styling/production/_hesperia/",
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
  const optionalStylingDevelopmentHost = styling.development;
  const optionalStylingProductionHost = styling.production;
  const componentCssFrame =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Component CSS mount document</title></head><body><section id="first-target"></section><section id="second-target"></section><section id="control-target"></section></body></html>';
  const assetContentTypes: Readonly<Record<string, string>> = {
    css: "text/css; charset=utf-8",
    js: "text/javascript; charset=utf-8",
    json: "application/json; charset=utf-8",
    map: "application/json; charset=utf-8",
  };

  async function openProductionFixture(root: string, mountURL: string, generatedBase: string) {
    assertStartupActive();
    const prepared = await prepareBuild(root);

    assertStartupActive();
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

      productionResources.push(resource);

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
    return fixture;
  }

  function captureHostingBuild(build: Awaited<ReturnType<typeof prepareBuild>>): CapturedBuild {
    const files = new Map<string, Blob>();

    for (const asset of build.hosting.assets) {
      const file = build.files.get(asset.path);

      if (!file) throw new Error(`Golden browser build omitted ${asset.path}`);

      files.set(asset.path, file);
    }

    return "publicFiles" in build
      ? { hosting: build.hosting, files, publicFiles: build.publicFiles }
      : { hosting: build.hosting, files };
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
  server = Bun.serve({
    hostname: "127.0.0.1",
    port,

    fetch(request) {
      const { pathname } = new URL(request.url);

      if (pathname === "/health") return new Response("hesperia-golden-ready");

      const optionalStylingResponse =
        optionalStylingDevelopmentHost.handle(request) ??
        optionalStylingProductionHost.handle(request);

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
} catch (cause) {
  startupFailed = true;

  try {
    await closeProductionResources();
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
