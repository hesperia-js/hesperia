import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DevelopmentBuild } from "../../packages/tooling/dist/project.js";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "./fixture-dependencies.ts";

const development = new URL("../../packages/tooling/dist/development/", import.meta.url);
const client: typeof import("../../packages/tooling/dist/project-worker-client.js") = await import(
  new URL("project-worker-client.js", development).href
);
const { ProjectError }: typeof import("../../packages/tooling/dist/project.js") = await import(
  new URL("project.js", development).href
);
const { createManagedDevelopmentHost }: typeof import("../../packages/tooling/dist/server.js") =
  await import(new URL("server.js", development).href);

async function checkFirstFrame(mode: "cancel" | "exit" | "reject", watched = false) {
  const root = await mkdtemp(join(tmpdir(), "hesperia-development-first-frame-"));
  const started = join(root, "started");
  const watchedFile = join(root, "app.tsx");
  const attempts: string[] = [];
  const controller = new AbortController();
  const reason = new Error("Owner retired during analysis");
  let outcome: Promise<unknown> | undefined;

  try {
    await linkFrameworkPackages(root, { hosting: true });
    await mkdir(join(root, "src/routes"), { recursive: true });
    await writeFile(
      join(root, "app.tsx"),
      "export default function App() { return <html><head></head><body>ok</body></html>; }",
    );
    await writeFile(
      join(root, "src/routes/+page.tsx"),
      "export default function Page() { return <main>Before first result</main>; }",
    );
    const firstPlugin = watched
      ? `{ name: "watch-before-result", analyzeProject() {
          return { watch: [{ kind: "file", file: ${JSON.stringify(watchedFile)} }] };
        } },`
      : "";

    await writeFile(
      join(root, "hesperia.config.ts"),
      `import { rename, writeFile } from "node:fs/promises";
  import { defineConfig } from "@hesperia/tooling";
  export default defineConfig({
    target: { version: 1, runtime: "browser", profile: "static" },
    plugins: [${firstPlugin}{ name: "first-frame", async analyzeProject() {
      if (process.pid === ${process.pid}) throw new Error("Expected a dedicated worker");
      const marker = ${JSON.stringify(started)};
      await writeFile(marker + ".pending", "entered");
      await rename(marker + ".pending", marker);
      ${mode !== "cancel" ? "process.exit(23);" : "await new Promise(() => {});"}
      return {};
    } }],
  });`,
    );

    let settled = false;

    outcome = client
      .runDevelopmentProjectWorker(
        root,
        randomUUID(),
        async () => {
          throw new Error("Unexpected SSR preparation");
        },
        controller.signal,
        watched
          ? async (watch) => {
              if (watch.kind !== "file") throw new Error("Expected the fixture file watch");

              attempts.push(watch.file);

              if (mode === "reject") throw undefined;
            }
          : undefined,
      )
      .then(
        () => undefined,
        (error: unknown) => error,
      )
      .finally(() => {
        settled = true;
      });

    const deadline = Date.now() + 30_000;

    while (!settled && !(await Bun.file(started).exists()) && Date.now() < deadline)
      await Bun.sleep(20);

    if (mode === "reject") {
      const failure = await outcome;

      assert.deepEqual(attempts, [watchedFile]);
      assert.equal(controller.signal.aborted, false);
      assert.equal(await Bun.file(started).exists(), false);
      assert.ok(failure instanceof ProjectError);
      assert.ok(
        failure.diagnostics.some(
          (item) =>
            item.code === "HES-PLUGIN" &&
            item.severity === "error" &&
            item.message ===
              "Plugin watch-before-result analyzeProject failed: The parent rejected a plugin watch",
        ),
      );
      return;
    }

    if (settled && !(await Bun.file(started).exists()))
      throw new Error("Worker did not enter project analysis", { cause: await outcome });

    assert.equal(await readFile(started, "utf8"), "entered");
    assert.deepEqual(attempts, watched ? [watchedFile] : []);

    if (mode === "cancel") {
      assert.equal(settled, false);
      controller.abort(reason);
      assert.equal(await outcome, reason);
    } else {
      const failure = await outcome;

      assert.equal(controller.signal.aborted, false);
      assert.ok(failure instanceof Error);
      assert.equal(failure.message, "Development project worker returned no framed result");
    }
  } finally {
    controller.abort(reason);
    await outcome;
    await unlinkFrameworkPackages(root);
    await rm(root, { recursive: true, force: true });
  }
}

async function checkManagedWorkerFailure(stage: "host" | "finalization") {
  const root = await mkdtemp(join(tmpdir(), "hesperia-managed-worker-host-"));
  const fixture = join(import.meta.dir, "fixtures/applications/development-browser");
  const failure = new Error("Host refused the prepared browser build");
  const requestId = randomUUID();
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
          assert.equal(input.requestId, requestId);
          assert.equal(client.readDevelopmentWorkerBrowserPreparation(input.build), input);
          const hostArtifactsBundle = await createManagedDevelopmentHost(
            input.build,
            input.preparation,
            (build) => client.readDevelopmentWorkerBrowserPreparation(build)?.preparation,
          );
          const { host, artifacts } = hostArtifactsBundle;
          const response = host.handle(
            new Request(new URL(artifacts.managedStartupURL, "http://localhost")),
          );

          assert.equal(response?.status, 200);
          assert.ok((await response?.text())?.includes("import { start, Runtime }"));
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

    assert.equal(client.readDevelopmentWorkerBrowserPreparation(prepared), undefined);

    const cause = rejected instanceof AggregateError ? rejected.cause : rejected;

    if (rejected instanceof AggregateError) {
      assert.equal(rejected.errors[0], cause);
      assert.ok(rejected.errors.length > 1);
    }

    if (stage === "host") {
      assert.equal(cause, failure);
    } else {
      assert.ok(cause instanceof ProjectError);
      assert.equal(
        cause.message,
        "managed browser finalization data has unknown or missing fields",
      );
    }
  } finally {
    await unlinkFrameworkPackages(root);
    await rm(root, { recursive: true, force: true });
  }
}

const mode = process.argv[2];

if (mode === "cancel" || mode === "exit") await checkFirstFrame(mode);
else if (mode === "watch-cancel") await checkFirstFrame("cancel", true);
else if (mode === "watch-exit") await checkFirstFrame("exit", true);
else if (mode === "watch-reject") await checkFirstFrame("reject", true);
else if (mode === "host" || mode === "finalization") await checkManagedWorkerFailure(mode);
else throw new Error("Expected a managed worker check");

console.log("Verified managed development worker " + mode);
