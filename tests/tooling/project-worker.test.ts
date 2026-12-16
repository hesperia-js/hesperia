import { checkProject, prepareBuild } from "@hesperia/tooling/project-service";
import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, realpath, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  editorInProjectProcess,
  runProjectWorker,
} from "../../packages/tooling/dist/project-worker-client.js";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "./fixture-dependencies.ts";
import { observeProjectWorkerCall } from "./fixtures/project-worker-timing.ts";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await unlinkFrameworkPackages(root);

    await rm(root, { recursive: true, force: true });
  }
});

test.each([
  {
    name: "a failed project worker request waits for exit and both output pipes",
    failure: "write",
  },
  {
    name: "a project worker reader failure signals termination before a pending input flush",
    failure: "read",
  },
] as const)("$name", async ({ failure }) => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-worker-retirement-"));

  roots.push(root);

  const exited = Promise.withResolvers<number>();
  const stopped = Promise.withResolvers<void>();
  const stdoutClosed = Promise.withResolvers<void>();
  const stderrClosed = Promise.withResolvers<void>();
  const stdoutRequested = Promise.withResolvers<void>();
  const flushStarted = Promise.withResolvers<void>();
  const flush = Promise.withResolvers<number>();
  const originalError = new Error(
    failure === "write" ? "Worker request write failed" : "Worker stdout setup failed",
  );
  const originalSpawn = Bun.spawn;
  const workerPath = await realpath(
    resolve(import.meta.dir, "../../packages/tooling/dist/project-worker.js"),
  );
  const output = (closed: Promise<void>) =>
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        await closed;

        controller.close();
      },
    });
  const stdout = output(stdoutClosed.promise);
  let killCalls = 0;

  const worker = {
    exited: exited.promise,
    get stdout() {
      stdoutRequested.resolve();

      if (failure === "read") throw originalError;

      return stdout;
    },
    stderr: output(stderrClosed.promise),
    stdin: {
      write() {
        if (failure === "write") throw originalError;
      },
      end() {
        flushStarted.resolve();

        return flush.promise;
      },
    },
    kill() {
      killCalls++;
      stopped.resolve();
    },
  };
  const spawnSpy = spyOn(Bun, "spawn").mockImplementation(((...args: unknown[]) => {
    const [command, options] = args;

    if (
      Array.isArray(command) &&
      command[0] === process.execPath &&
      command.at(-1) === workerPath &&
      typeof options === "object" &&
      options !== null &&
      "cwd" in options &&
      options.cwd === resolve(root) &&
      "stdin" in options &&
      options.stdin === "pipe" &&
      "stdout" in options &&
      options.stdout === "pipe" &&
      "stderr" in options &&
      options.stderr === "pipe"
    )
      return worker;

    return Reflect.apply(originalSpawn, Bun, args);
  }) as typeof Bun.spawn);
  let settled = false;
  const request = runProjectWorker(root, { kind: "check" }).finally(() => {
    settled = true;
  });

  void request.catch(() => undefined);

  try {
    const reachedWorker =
      failure === "read"
        ? Promise.all([flushStarted.promise, stdoutRequested.promise])
        : stopped.promise;

    await Promise.race([reachedWorker, request]);

    await Bun.sleep(0);

    expect(killCalls).toBe(1);
    expect(settled).toBe(false);

    exited.resolve(1);
    await Bun.sleep(0);

    expect(settled).toBe(false);

    stdoutClosed.resolve();
    await Bun.sleep(0);

    expect(settled).toBe(false);

    stderrClosed.resolve();
    await expect(request).rejects.toBe(originalError);
    expect(killCalls).toBe(1);
  } finally {
    flush.resolve(0);
    exited.resolve(1);
    stdoutClosed.resolve();
    stderrClosed.resolve();
    spawnSpy.mockRestore();

    await request.catch(() => undefined);
  }
});

async function writeWorkerRoutes(root: string): Promise<void> {
  await mkdir(join(root, "src/routes"), { recursive: true });

  await writeFile(
    join(root, "src/routes/+page.tsx"),
    "export default function Page() { return <main>Project worker fixture</main>; }\n",
  );

  await writeFile(
    join(root, "src/routes/+route.ts"),
    `import { route } from "hesperia/routing";

export default route({
  render: {
    clientRender: "required",
    ssr: "forbidden",
    stream: "forbidden",
    ssg: "forbidden",
    hydration: "forbidden",
  },
});
`,
  );
}

test("a configured development build refuses a changed plugin import and can rebuild", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-worker-plugin-input-"));

  roots.push(root);

  await linkFrameworkPackages(root);
  await writeWorkerRoutes(root);
  await writeFile(
    join(root, "app.tsx"),
    'import palette from "./palette.dat" with { type: "palette" }; export default function App(props: { children: () => unknown }) { return <html><head></head><body>{palette}{props.children()}</body></html>; }',
  );

  const asset = join(root, "palette.dat");

  await writeFile(asset, "captured-before-change");
  await writeFile(
    join(root, "hesperia.config.ts"),
    `
import { writeFile } from "node:fs/promises";
import { defineConfig } from "@hesperia/tooling";

export default defineConfig({
  target: { version: 1, runtime: "browser", profile: "static" },
  plugins: [{
    name: "palette",
    importTypes: {
      async palette(input) {
        const value = await input.file.blob.text();
        if (value === "captured-before-change")
          await writeFile(input.file.filename, "captured-after-change");

        return {
          declaration: { code: "declare const value: string; export default value;", origin: input.importSpan },
          browser: { code: "export default " + JSON.stringify(value) + ";", origin: input.importSpan },
        };
      },
    },
  }],
});
`,
  );

  await expect(
    observeProjectWorkerCall(root, "plugin.changed.development", () => prepareBuild(root, true)),
  ).rejects.toMatchObject({
    message: "A captured plugin input changed during browser development preparation: " + asset,
    watch: expect.arrayContaining([{ kind: "file", file: asset }]),
  });
  expect(await readFile(asset, "utf8")).toBe("captured-after-change");

  const current = await observeProjectWorkerCall(root, "plugin.recovered.development", () =>
    prepareBuild(root, true),
  );
  const scripts = (
    await Promise.all(
      [...current.files]
        .filter(([path]) => path.endsWith(".js"))
        .map(([, script]) => script.text()),
    )
  ).join("\n");

  expect(scripts).toContain("captured-after-change");
  expect(scripts).not.toContain("captured-before-change");
  expect(current.hosting.mode).toBe("development");
  expect(Object.hasOwn(current, "control")).toBe(false);

  const production = await observeProjectWorkerCall(root, "plugin.recovered.production", () =>
    prepareBuild(root),
  );

  expect(production.hosting.mode).toBe("production");
  expect(production.control.kind).toBe("browser");
}, 60_000);

test("the configured worker refuses a development build after its configuration changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-worker-config-"));

  roots.push(root);

  await linkFrameworkPackages(root);
  await writeWorkerRoutes(root);
  await writeFile(
    join(root, "app.tsx"),
    "export default function App(props: { children: () => unknown }) { return <html><head></head><body>Hello{props.children()}</body></html>; }",
  );

  const filename = join(root, "hesperia.config.ts");
  const config = (change: boolean) => `
import { appendFile } from "node:fs/promises";
import { defineConfig } from "@hesperia/tooling";
export default defineConfig({
  target: { version: 1, runtime: "browser", profile: "static" },
  plugins: [{
    name: "edit-config",
    async transformSource(input) {
      if (${change} && input.filename.endsWith("app.tsx")) {
        await appendFile(new URL(import.meta.url), "\\n// edited during compilation\\n");
      }
      return { code: input.current };
    },
  }],
});
`;

  await writeFile(filename, config(false));

  expect((await prepareBuild(root, true)).files.size).toBeGreaterThan(0);

  await writeFile(filename, config(true));

  await expect(prepareBuild(root, true)).rejects.toThrow(
    "The original project configuration changed during browser development preparation",
  );

  expect((await readFile(filename, "utf8")).endsWith("// edited during compilation\n")).toBe(true);
}, 60_000);

for (const changeConfig of [false, true]) {
  test(
    changeConfig
      ? "a stale browser route cannot carry an edited configuration into its retry"
      : "the project worker stops after one stale route retry and a fresh request accepts a named default",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "hesperia-worker-route-retry-"));

      roots.push(root);

      await linkFrameworkPackages(root);
      await writeWorkerRoutes(root);
      await writeFile(
        join(root, "app.tsx"),
        await readFile(join(import.meta.dir, "fixtures/applications/development-browser/app.tsx")),
      );
      const page = join(root, "src/routes/+page.tsx");
      const config = join(root, "hesperia.config.ts");
      const incomplete = "// incomplete";
      const valid =
        "function Page() { return <main>Retry completed</main>; } export { Page as default };";

      await writeFile(page, "");
      await writeFile(
        config,
        [
          'import { appendFile, writeFile } from "node:fs/promises";',
          'import { defineConfig } from "@hesperia/tooling";',
          'export default defineConfig({ target: { version: 1, runtime: "browser", profile: "static" }, plugins: [{',
          '  name: "edit-route-after-capture",',
          "  async transformSource(input) {",
          "    if (input.filename !== " + JSON.stringify(page) + ") return;",
          '    if (input.authored === "") {',
          "      await writeFile(input.filename, " + JSON.stringify(incomplete) + ");",
          changeConfig
            ? '      await appendFile(new URL(import.meta.url), "\\n// configuration changed\\n");'
            : "",
          "    } else if (input.authored === " + JSON.stringify(incomplete) + ") {",
          "      await writeFile(input.filename, " + JSON.stringify(valid) + ");",
          "    }",
          "  }",
          "}] });",
        ].join("\n"),
      );

      if (changeConfig) {
        await expect(prepareBuild(root, true)).rejects.toThrow(
          "The original project configuration changed during browser development preparation",
        );
        expect((await readFile(config, "utf8")).endsWith("// configuration changed\n")).toBe(true);
        expect(await readFile(page, "utf8")).toBe(incomplete);
      } else {
        const message = "Route module src/routes/+page.tsx must default-export a component";

        await expect(prepareBuild(root, true)).rejects.toMatchObject({
          message,
          diagnostics: [
            { code: "HES-ROUTE-COMPONENT", severity: "error", filename: page, message },
          ],
        });
        expect(await readFile(page, "utf8")).toBe(valid);
        const next = await prepareBuild(root, true);
        const scripts = await Promise.all(
          [...next.files].filter(([path]) => path.endsWith(".js")).map(([, file]) => file.text()),
        );

        expect(scripts.join("\n")).toContain("Retry completed");
      }
    },
    60_000,
  );
}

test("project-root worker reloads changed config and ignores plugin logging", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-worker-"));

  roots.push(root);

  await linkFrameworkPackages(root);

  await mkdir(join(root, "src/routes"), { recursive: true });

  const source =
    'import type { Component, Rendered } from "hesperia"; import { LABEL } from "hesperia/config/public"; export default function App(props: Component.Props<{ children: Rendered }>) { return <html><head></head><body>{LABEL}{props.children()}</body></html>; }';

  await writeFile(join(root, "app.tsx"), source);

  await writeFile(
    join(root, "src/routes/+page.tsx"),
    "export default function Page() { return <main>Project worker fixture</main>; }\n",
  );

  await writeFile(
    join(root, "src/routes/+route.ts"),
    `import { route } from "hesperia/routing";

const guard = () => true;

export default route({
  guard,
  render: {
    clientRender: "required",
    ssr: "forbidden",
    stream: "forbidden",
    ssg: "forbidden",
    hydration: "forbidden",
  },
});
`,
  );

  const config = (label: string) => `
import { defineConfig } from "@hesperia/tooling";
console.log("config log ${label}");
export default defineConfig({
  mountURL: "/worker",
  target: { version: 1, runtime: "browser", profile: "static" },
  public: { LABEL: "${label}", SPECIAL: { values: [undefined, Infinity, -Infinity, NaN, -0] } },
  plugins: [{ name: "logging", transformSource(input) {
    console.log("plugin log ${label}");
    return { code: input.current };
  } }],
});`;

  await writeFile(join(root, "hesperia.config.ts"), config("first"));

  const first = await observeProjectWorkerCall(root, "reload.first.editor", () =>
    editorInProjectProcess(root, new Map([[join(root, "app.tsx"), source]])),
  );

  expect(first.configuration.public?.LABEL).toBe("first");

  expect(first.configuration.mountURL).toBe("/worker");

  expect(first.modules.some((item) => item.filename.endsWith("app.tsx"))).toBe(true);

  await writeFile(join(root, "hesperia.config.ts"), config("second"));

  const second = await observeProjectWorkerCall(root, "reload.second.editor", () =>
    editorInProjectProcess(root, new Map([[join(root, "app.tsx"), source]])),
  );

  expect(second.configuration.public?.LABEL).toBe("second");

  const special = second.configuration.public?.SPECIAL as { values: number[] };

  expect(special.values[0]).toBeUndefined();

  expect(special.values[1]).toBe(Infinity);

  expect(special.values[2]).toBe(-Infinity);

  expect(Number.isNaN(special.values[3])).toBe(true);

  expect(Object.is(special.values[4], -0)).toBe(true);

  const diagnostics = await observeProjectWorkerCall(root, "reload.second.check", () =>
    checkProject(root),
  );

  expect(diagnostics.some((item) => item.severity === "error")).toBe(false);

  const build = await observeProjectWorkerCall(root, "reload.second.production", () =>
    prepareBuild(root),
  );

  if (build.buildKind !== "production-browser-v1" && build.buildKind !== "production-browser-v2")
    throw new Error("The project worker fixture must produce a browser build");

  expect(build.hosting.standaloneMountURL).toBe("/worker");

  expect(build.hosting.assets.map((asset) => asset.path)).toStrictEqual(
    [...build.files.keys()].filter((path) => path.startsWith("/assets/")).sort(),
  );

  const scripts = (
    await Promise.all(
      [...build.files]
        .filter(([name]) => name.endsWith(".js"))
        .map(async ([, blob]) => blob.text()),
    )
  ).join("\n");

  expect(scripts.includes("second")).toBe(true);

  expect(build.files.size).toBeGreaterThan(0);

  await writeFile(
    join(root, "hesperia.config.ts"),
    `setInterval(() => {}, 3_600_000);\n${config("third")}`,
  );

  const third = await observeProjectWorkerCall(root, "reload.third.editor", () =>
    editorInProjectProcess(root, new Map([[join(root, "app.tsx"), source]])),
  );

  expect(third.configuration.public?.LABEL).toBe("third");

  await writeFile(
    join(root, "hesperia.config.ts"),
    "setInterval(() => {}, 3_600_000); export default { unsupported: true };",
  );

  await expect(
    observeProjectWorkerCall(root, "reload.invalid.editor", () =>
      editorInProjectProcess(root, new Map([[join(root, "app.tsx"), source]])),
    ),
  ).rejects.toThrow("Unknown Hesperia configuration option");

  const started = join(root, "editor-config-started.txt");

  await writeFile(
    join(root, "hesperia.config.ts"),
    `import { writeFile } from "node:fs/promises"; await writeFile(${JSON.stringify(started)}, "yes"); setInterval(() => {}, 3_600_000); await new Promise(() => {});`,
  );

  const controller = new AbortController();
  const pending = observeProjectWorkerCall(root, "reload.blocked.editor", () =>
    editorInProjectProcess(root, new Map([[join(root, "app.tsx"), source]]), controller.signal),
  );

  void pending.catch(() => undefined);

  try {
    const deadline = Date.now() + 10_000;

    while (!existsSync(started) && Date.now() < deadline) await Bun.sleep(20);

    expect(existsSync(started)).toBe(true);
  } finally {
    controller.abort();
    await pending.catch(() => undefined);
  }

  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
}, 60_000);
