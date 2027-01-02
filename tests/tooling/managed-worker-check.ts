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
const {
  createManagedDevelopmentHost,
  devProject,
}: typeof import("../../packages/tooling/dist/server.js") = await import(
  new URL("server.js", development).href
);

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

async function writeManagedWorkerProject(root: string): Promise<void> {
  const fixture = join(import.meta.dir, "fixtures/applications/development-browser");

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
}

async function checkManagedWorkerFailure(stage: "host" | "finalization") {
  const root = await mkdtemp(join(tmpdir(), "hesperia-managed-worker-host-"));
  const failure = new Error("Host refused the prepared browser build");
  const requestId = randomUUID();
  let prepared: DevelopmentBuild | undefined;

  try {
    await writeManagedWorkerProject(root);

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

async function checkManagedWorkerClose(mode: "close-stale-preparation" | "close-host-failure") {
  const root = await mkdtemp(join(tmpdir(), "hesperia-managed-worker-close-"));
  const entered = Promise.withResolvers<Bun.Subprocess>();
  const release = Promise.withResolvers<void>();
  const failure = new TypeError("managed browser preparation no longer belongs to this build");
  const runSpawn = Bun.spawn;
  const readBytes = Blob.prototype.arrayBuffer;
  const workers: Bun.Subprocess[] = [];
  let listener: Awaited<ReturnType<typeof devProject>> | undefined;
  let closing:
    | Promise<{ readonly ok: true } | { readonly ok: false; readonly error: unknown }>
    | undefined;
  let armed = false;
  let held = false;
  let closeSettled = false;
  let closeVerified = false;
  const failures: unknown[] = [];

  function close(): NonNullable<typeof closing> {
    assert.ok(listener);
    closing ??= listener
      .close()
      .then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      )
      .finally(() => {
        closeSettled = true;
      });

    return closing;
  }

  try {
    await writeManagedWorkerProject(root);
    Object.assign(Bun, {
      spawn: (...args: unknown[]) => {
        const child = Reflect.apply(runSpawn, Bun, args) as Bun.Subprocess;
        const [command, options] = args;
        const entry: unknown = Array.isArray(command) ? command.at(-1) : undefined;

        if (
          typeof entry === "string" &&
          entry.replaceAll("\\", "/").endsWith("/dist/development/project-worker.js") &&
          typeof options === "object" &&
          options !== null &&
          "cwd" in options &&
          options.cwd === root &&
          "ipc" in options &&
          typeof options.ipc === "function"
        )
          workers.push(child);

        return child;
      },
    });
    Blob.prototype.arrayBuffer = async function (this: Blob) {
      const stack = armed && !held ? new Error().stack : undefined;

      if (
        stack?.includes("validateAssets") &&
        stack.includes("createBrowserHostBundle") &&
        stack.includes("createHostForManagedBrowserDevelopment")
      ) {
        const worker = workers.at(-1);

        assert.ok(worker && workers.length > 1, "Expected a real follow-up development worker");
        held = true;
        entered.resolve(worker);
        await release.promise;

        if (mode === "close-host-failure") throw failure;
      }

      return readBytes.call(this);
    };

    listener = await devProject(root, { port: 0 });
    armed = true;
    const response = await fetch(listener.url, { headers: { accept: "text/html" } });

    assert.equal(response.status, 200);
    const html = await response.text();
    const publication = /<meta name="hesperia-development-publication" content="([^"]+)">/u.exec(
      html,
    )?.[1];

    assert.ok(publication, "Expected the active development publication");

    const { epoch, sequence, buildIdentity } = JSON.parse(
      publication.replaceAll("&quot;", '"'),
    ) as {
      epoch: string;
      sequence: number;
      buildIdentity: string;
    };

    assert.match(epoch, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u);

    assert.ok(Number.isSafeInteger(sequence) && sequence >= 0);

    assert.match(buildIdentity, /^sha256-[0-9a-f]{64}$/u);

    assert.ok(
      html.includes('<meta name="hesperia-development-events" content="/_hesperia/events">'),
    );

    assert.ok(html.includes('<script type="module" src="/_hesperia/client.js"></script>'));

    assert.ok(
      html.includes(
        '<script type="module" crossorigin="anonymous" src="/_hesperia/startup.js"></script>',
      ),
    );

    const worker = await entered.promise;
    const outcome = close();

    assert.notEqual(await worker.exited, 0);
    assert.equal(worker.killed, true);
    assert.equal(worker.signalCode, "SIGTERM");
    assert.equal(
      closeSettled,
      false,
      "Close must join the pending Host task after its worker exits",
    );
    release.resolve();

    const result = await outcome;

    if (mode === "close-stale-preparation") {
      if (!result.ok) throw result.error;
    } else {
      assert.equal(result.ok, false);
      assert.ok(!result.ok && result.error instanceof AggregateError);
      assert.ok(result.error.errors.includes(failure));
    }

    closeVerified = true;
  } catch (error) {
    failures.push(error);
  } finally {
    release.resolve();

    if (listener) {
      const result = await close();

      if (!result.ok && !closeVerified && !failures.includes(result.error))
        failures.push(result.error);
    }

    Blob.prototype.arrayBuffer = readBytes;
    Object.assign(Bun, { spawn: runSpawn });

    try {
      await unlinkFrameworkPackages(root);
      await rm(root, { recursive: true, force: true });
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Managed worker close control failed");
}

const mode = process.argv[2];

if (mode === "cancel" || mode === "exit") await checkFirstFrame(mode);
else if (mode === "watch-cancel") await checkFirstFrame("cancel", true);
else if (mode === "watch-exit") await checkFirstFrame("exit", true);
else if (mode === "watch-reject") await checkFirstFrame("reject", true);
else if (mode === "host" || mode === "finalization") await checkManagedWorkerFailure(mode);
else if (mode === "close-stale-preparation" || mode === "close-host-failure")
  await checkManagedWorkerClose(mode);
else throw new Error("Expected a managed worker check");

console.log("Verified managed development worker " + mode);
