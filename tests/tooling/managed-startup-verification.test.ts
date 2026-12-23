import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import {
  prepareDevelopmentProjectLocal,
  readDevelopmentBrowserPreparation,
  type DevelopmentBuild,
  ProjectError,
} from "../../packages/tooling/src/project.ts";
import { createManagedDevelopmentHost } from "../../packages/tooling/src/server.ts";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "./fixture-dependencies.ts";

function replaceOnce(source: string, before: string, after: string): string {
  const start = source.indexOf(before);

  if (start < 0 || source.indexOf(before, start + before.length) >= 0)
    throw new Error("Expected one stock development Runtime edit site");

  return source.replace(before, after);
}

function removeInitializer(source: string): string {
  const call = "bootstrapApplicationCore(window, startupModules, coreOptions, ";
  const start = source.indexOf(call) + call.length;
  const last = source.indexOf('}, development.kind === "compatible" && initialFacts', start);

  if (start < call.length || !source.startsWith("(root) => {", start) || last < start)
    throw new Error("Expected the stock managed call and its original initializer");

  return replaceOnce(source, source.slice(start, last + 1), "undefined");
}

function shadowRouterPreload(source: string): string {
  const prefix = 'createStartupResource("router", ';
  const arrow = prefix + "() => createFilesystemRouter(";
  const anchor = source.indexOf(arrow);
  const suffix = "{ prepareModule }, routeUse)";
  const last = source.indexOf(suffix + ");", anchor);

  if (anchor < 0 || last < anchor)
    throw new Error("Expected the stock anonymous router factory and its preload argument");

  const start = anchor + prefix.length;
  const end = last + suffix.length;
  const call = source.slice(start + "() => ".length, end);

  return replaceOnce(
    source,
    source.slice(start, end),
    "function prepareModule() { return " + call + "; }",
  );
}

async function checkManagedRejections(
  file: "application.js" | "update-protocol.js",
  mutations: (original: string) => readonly (readonly [string, string])[],
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "hesperia-managed-startup-refusals-"));
  const workspace = resolve(import.meta.dir, "../..");
  const installedRuntime = join(root, "node_modules", "hesperia");
  const ownedRuntime = join(root, "fixture-runtime");
  const standardSchemaLink = join(root, "node_modules", "@standard-schema");
  const routeDirectory = join(root, "src", "routes");

  try {
    await linkFrameworkPackages(root, { hosting: true });
    await unlink(installedRuntime);
    await mkdir(ownedRuntime);
    await copyFile(
      join(workspace, "packages/hesperia/package.json"),
      join(ownedRuntime, "package.json"),
    );
    await cp(join(workspace, "packages/hesperia/dist"), join(ownedRuntime, "dist"), {
      recursive: true,
    });
    await mkdir(standardSchemaLink);
    await cp(
      await realpath(join(workspace, "node_modules/@standard-schema/spec")),
      join(standardSchemaLink, "spec"),
      { recursive: true },
    );
    await symlink(ownedRuntime, installedRuntime, "junction");

    await mkdir(routeDirectory, { recursive: true });
    await writeFile(
      join(root, "hesperia.config.json"),
      JSON.stringify({ target: { version: 1, runtime: "browser", profile: "static" } }),
    );
    await writeFile(
      join(root, "app.tsx"),
      'import type { Component, Rendered } from "hesperia"; export default function App(props: Component.Props<{ children: Rendered }>) { return <html><head></head><body>{props.children()}</body></html>; }',
    );
    await writeFile(
      join(routeDirectory, "+page.tsx"),
      'import "../marker.css"; export default function Page() { return <main id="marker">Managed</main>; }',
    );
    await writeFile(join(root, "src", "marker.css"), "#marker { color: red; }");

    const runtimeFilename = await realpath(
      join(ownedRuntime, "dist", "development", "runtime", "application.js"),
    );
    const editedFile = join(ownedRuntime, "dist", "development", "runtime", file);
    const original = await readFile(editedFile, "utf8");
    const load = (requestId = randomUUID()) =>
      prepareDevelopmentProjectLocal(root, {
        requestId,
        async continueWithSelection() {
          throw new Error("The browser fixture unexpectedly entered native SSR");
        },
      });
    const requestId = randomUUID();
    const baseline = await load(requestId);

    if (
      !("hosting" in baseline) ||
      "buildKind" in baseline ||
      baseline.hosting.mode !== "development"
    )
      throw new Error("Expected the stock managed browser build");

    const read = (build: DevelopmentBuild) => readDevelopmentBrowserPreparation(build, requestId);
    const preparation = read(baseline);
    const control = baseline.files.get("/hesperia-build.json");

    if (!preparation || !control) throw new Error("Expected the original project preparation");

    const { host, artifacts } = await createManagedDevelopmentHost(baseline, preparation, read);
    const serve = (path: string) => host.handle(new Request(new URL(path, "http://localhost")));
    const wrapper = serve(artifacts.managedStartupURL);

    expect(wrapper?.status).toBe(200);
    expect(await wrapper?.text()).toContain("import { start, Runtime }");
    const asset = serve(artifacts.assetPath + preparation.startupAsset);

    expect(asset?.status).toBe(200);
    expect(await asset?.arrayBuffer()).toStrictEqual(
      await baseline.files.get(preparation.startupAsset)!.arrayBuffer(),
    );
    expect(baseline.files.get("/hesperia-build.json")).toBe(control);
    expect(read(baseline)).toBe(preparation);
    await expect(createManagedDevelopmentHost({ ...baseline }, preparation, read)).rejects.toThrow(
      "managed browser preparation is unavailable for this build",
    );

    try {
      for (const [name, source] of mutations(original)) {
        await writeFile(editedFile, source);
        const failure = await load().then(
          () => undefined,
          (error: unknown) => error,
        );

        if (!(failure instanceof ProjectError))
          throw new Error(name + " missed the verifier", { cause: failure });

        expect(failure.message).toBe("Generated browser module checking failed");
        const diagnostics = failure.diagnostics.filter(
          ({ filename }) => filename !== undefined && relative(runtimeFilename, filename) === "",
        );

        expect(diagnostics).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              code: "HES-CAPABILITY-RESOLVE",
              message: expect.stringContaining(
                "The selected development bootstrap and physical Runtime closures",
              ),
            }),
            expect.objectContaining({ code: "HES-CAPABILITY-DYNAMIC" }),
          ]),
        );
      }
    } finally {
      await writeFile(editedFile, original);
    }
  } finally {
    await unlinkFrameworkPackages(root);
    await rm(root, { recursive: true, force: true });
  }
}

async function checkManagedWorkerFailure(stage: "host" | "finalization") {
  const root = await mkdtemp(join(tmpdir(), "hesperia-managed-worker-host-"));
  const fixture = join(import.meta.dir, "fixtures/applications/development-browser");
  const failure = new Error("Host refused the prepared browser build");
  const requestId = randomUUID();
  const client = await import("../../packages/tooling/src/project-worker-client.ts");
  let prepared: DevelopmentBuild | undefined;

  try {
    await linkFrameworkPackages(root, { hosting: true });
    await mkdir(join(root, "src/routes"), { recursive: true });
    await copyFile(join(fixture, "app.tsx"), join(root, "app.tsx"));
    await writeFile(
      join(root, "hesperia.config.ts"),
      'export default { target: { version: 1, runtime: "browser", profile: "static" } };',
    );
    await writeFile(
      join(root, "src/routes/+page.tsx"),
      'export default function Page() { return <main id="managed">Managed</main>; }',
    );

    const rejected = await client
      .runDevelopmentProjectWorker(
        root,
        requestId,
        async () => {
          throw new Error("Unexpected SSR preparation");
        },
        undefined,
        undefined,
        async (input) => {
          prepared = input.build;
          expect(input.requestId).toBe(requestId);
          expect(client.readDevelopmentWorkerBrowserPreparation(input.build)).toBe(input);
          const hostArtifactsBundle = await createManagedDevelopmentHost(
            input.build,
            input.preparation,
            (build) => client.readDevelopmentWorkerBrowserPreparation(build)?.preparation,
          );
          const { host, artifacts } = hostArtifactsBundle;
          const response = host.handle(
            new Request(new URL(artifacts.managedStartupURL, "http://localhost")),
          );

          expect(response?.status).toBe(200);
          expect(await response?.text()).toContain("import { start, Runtime }");
          if (stage === "host") throw failure;

          return { hostArtifactsBundle, finalizationData: {} };
        },
      )
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    if (!prepared)
      throw new Error("The worker did not reach Host preparation", { cause: rejected });

    expect(client.readDevelopmentWorkerBrowserPreparation(prepared)).toBeUndefined();

    const cause = rejected instanceof AggregateError ? rejected.cause : rejected;

    if (rejected instanceof AggregateError) {
      expect(rejected.errors[0]).toBe(cause);
      expect(rejected.errors.length).toBeGreaterThan(1);
    }

    if (stage === "host") {
      expect(cause).toBe(failure);
    } else {
      expect(cause).toBeInstanceOf(ProjectError);
      expect((cause as ProjectError).message).toBe(
        "managed browser finalization data has unknown or missing fields",
      );
    }
  } finally {
    await unlinkFrameworkPackages(root);
    await rm(root, { recursive: true, force: true });
  }
}

test("managed worker keeps the Host failure when the cancelled child retires", async () => {
  await checkManagedWorkerFailure("host");
}, 90_000);

test("managed worker propagates the original rejection of incomplete finalization data", async () => {
  await checkManagedWorkerFailure("finalization");
}, 90_000);

test("managed development rejects changed initializer and preload ownership", async () => {
  await checkManagedRejections("application.js", (original) => {
    const routeLoad =
      "const [shell, table] = await Promise.all([modules.shell(), modules.routes()]);";

    return [
      ["undefined initializer", removeInitializer(original)],
      [
        "replacement router preload",
        replaceOnce(
          original,
          "{ prepareModule }, routeUse)",
          "{ prepareModule: undefined }, routeUse)",
        ),
      ],
      [
        "fourth preload",
        replaceOnce(original, routeLoad, routeLoad + '\n        prepareModule?.("routes");'),
      ],
      ["named router factory shadows preload", shadowRouterPreload(original)],
    ] as const;
  });
}, 90_000);

test("managed development rejects altered wire array validation", async () => {
  await checkManagedRejections("update-protocol.js", (original) => {
    const callback = "items.some((item) => !wireString(item))";
    const guard = callback + ")\n        return undefined;";

    return [
      [
        "asynchronous predicate",
        replaceOnce(original, callback, "items.some(async (item) => !wireString(item))"),
      ],
      [
        "extra predicate parameter",
        replaceOnce(original, callback, "items.some((item, index) => !wireString(item))"),
      ],
      ["alternate return", replaceOnce(original, guard, guard + "\n    else return [];")],
    ];
  });
}, 90_000);
