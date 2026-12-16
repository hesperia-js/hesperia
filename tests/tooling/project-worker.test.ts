import { checkProject, prepareBuild } from "@hesperia/tooling/project-service";
import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, realpath, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  buildInProjectProcess,
  editorInProjectProcess,
  runProjectWorker,
} from "../../packages/tooling/dist/project-worker-client.js";
import {
  productionProtocolEarlyExitConfig,
  registerProductionProtocolControl,
} from "../../scripts/ci/fixtures/coverage-worker-protocol-controls.ts";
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

  const publicRoot = join(root, "public");
  const publicPath = join(publicRoot, "multi-chunk.bin");
  const emptyPath = join(publicRoot, "empty.bin");
  const publicBytes = new Uint8Array(600_013);

  for (let index = 0; index < publicBytes.length; index++)
    publicBytes[index] = (index + Math.floor(index / 8191)) % 251;

  await mkdir(publicRoot, { recursive: true });
  await writeFile(publicPath, publicBytes);
  await writeFile(emptyPath, new Uint8Array());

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

  if (!("publicFiles" in build)) throw new Error("Expected the production public file inventory");

  await rm(publicPath);
  await rm(emptyPath);

  const publicBlob = build.publicFiles.get("/multi-chunk.bin");
  const emptyBlob = build.publicFiles.get("/empty.bin");

  if (!publicBlob) throw new Error("Missing the returned multichunk public Blob");

  expect(publicBlob.type).toBe("application/octet-stream");
  expect(publicBlob.size).toBe(publicBytes.length);
  expect(new Uint8Array(await publicBlob.arrayBuffer())).toEqual(publicBytes);
  expect(emptyBlob?.size).toBe(0);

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

test("configured production build rejects an installed worker that exits before its response", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-production-worker-exit-"));

  roots.push(root);

  await writeFile(join(root, "hesperia.config.ts"), productionProtocolEarlyExitConfig);

  const originalSpawn = Bun.spawn;
  const workerPath = await realpath(
    resolve(import.meta.dir, "../../packages/tooling/dist/project-worker.js"),
  );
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
      "ipc" in options &&
      typeof options.ipc === "function"
    ) {
      registerProductionProtocolControl(command, {
        kind: "early-exit",
        directory: root,
        source: productionProtocolEarlyExitConfig,
      });
    }

    return Reflect.apply(originalSpawn, Bun, args);
  }) as typeof Bun.spawn);

  try {
    await expect(prepareBuild(root)).rejects.toThrow(
      "Project worker returned no production result (exit 23)",
    );
  } finally {
    spawnSpy.mockRestore();
  }
}, 60_000);

test.each([
  { name: "an aborted production response retires with its exact reason", mode: "abort" },
  { name: "an unexpected partial production response is refused", mode: "truncate" },
  { name: "an abort does not hide a corrupt production response", mode: "abort-corrupt" },
  { name: "a production ProjectError retains diagnostics and watch", mode: "project-error" },
  { name: "an invalid production diagnostic is refused", mode: "invalid-diagnostic" },
  { name: "a valid extra production frame blocks retirement", mode: "extra-frame" },
  {
    name: "a sealed binary body outside production assets is refused",
    mode: "binary-outside-assets",
  },
  { name: "the production sender rejects a non-Blob body", mode: "raw-sender" },
] as const)(
  "$name",
  async ({ mode }) => {
    const root = await mkdtemp(join(tmpdir(), "hesperia-production-worker-frame-"));

    roots.push(root);

    const fixture = join(root, "worker.mjs");
    const watched = join(root, "watched.css");
    const diagnostic = {
      code: "HES-FIXTURE",
      severity: "error",
      message: "fixture diagnostic",
      filename: watched,
      span: { start: 2, end: 4 },
    };
    const watch = [{ kind: "file", file: watched }];
    const transport = new URL(
      "../../packages/tooling/dist/project-worker-client.js",
      import.meta.url,
    );
    const partial = mode === "abort" || mode === "truncate" || mode === "abort-corrupt";

    const fixtureSource = [
      'import { on } from "node:events";',
      "import { writeDevelopmentWorkerIpcFrame } from " + JSON.stringify(transport.href) + ";",
      "const { requestId, selectedWorkerUrl } = JSON.parse(await Bun.stdin.text());",
      ...(partial
        ? [
            'const sha256 = new Bun.CryptoHasher("sha256").digest("hex");',
            'process.send({kind:"development-worker-wire-begin-v1",requestId,frameId:0,bodyCount:1,metadataByteLength:0,metadataSha256:sha256});',
            ...(mode === "abort-corrupt"
              ? [
                  'process.send({kind:"development-worker-wire-body-begin-v1",requestId,frameId:0,bodyId:1,encoding:"bytes",byteLength:0,sha256});',
                ]
              : mode === "abort"
                ? [
                    'process.send({kind:"development-worker-wire-body-begin-v1",requestId,frameId:0,bodyId:0,encoding:"bytes",byteLength:1,sha256});',
                  ]
                : []),
            "setInterval(() => {}, 3_600_000);",
          ]
        : [
            'const acknowledgements = on(process, "message");',
            'const error = { name: "ProjectError", message: "fixture ProjectError", watch: ' +
              JSON.stringify(watch) +
              ", diagnostics: " +
              (mode === "binary-outside-assets" || mode === "raw-sender"
                ? "[new Uint8Array([41, 42])]"
                : JSON.stringify([
                    mode === "invalid-diagnostic" ? { ...diagnostic, code: 17 } : diagnostic,
                  ])) +
              " };",
            'await writeDevelopmentWorkerIpcFrame(requestId, 0, { ok: false, workerUrl: selectedWorkerUrl, error }, (frame) => process.send(frame), async () => (await acknowledgements.next()).value[0], undefined, "worker", undefined, ' +
              (mode === "binary-outside-assets" ? "undefined" : "new Map()") +
              ");",
            ...(mode === "extra-frame"
              ? [
                  'const sha256 = new Bun.CryptoHasher("sha256").digest("hex");',
                  'process.send({kind:"development-worker-wire-begin-v1",requestId,frameId:0,bodyCount:0,metadataByteLength:0,metadataSha256:sha256});',
                ]
              : []),
            mode === "extra-frame" ? "setInterval(() => {}, 3_600_000);" : "process.exit(1);",
          ]),
    ].join("\n");

    await writeFile(fixture, fixtureSource);

    const controller = new AbortController();
    const abortReason = new Error("stop the original production worker transfer");
    const progress = Promise.withResolvers<void>();
    const originalSpawn = Bun.spawn;
    const workerPath = await realpath(
      resolve(import.meta.dir, "../../packages/tooling/dist/project-worker.js"),
    );
    const worker: { child?: ReturnType<typeof Bun.spawn> } = {};
    let admittedHeader = false;
    let admittedBodyHeader = false;
    let headerCount = 0;
    const spawnSpy = spyOn(Bun, "spawn").mockImplementation(((...args: unknown[]) => {
      const [command, options] = args;

      if (
        !Array.isArray(command) ||
        command[0] !== process.execPath ||
        command.at(-1) !== workerPath ||
        typeof options !== "object" ||
        options === null ||
        !("cwd" in options) ||
        options.cwd !== resolve(root) ||
        !("ipc" in options) ||
        typeof options.ipc !== "function"
      )
        return Reflect.apply(originalSpawn, Bun, args);

      const receive = options.ipc;
      const fixtureCommand = [...command.slice(0, -1), fixture];

      registerProductionProtocolControl(fixtureCommand, {
        kind: mode,
        directory: root,
        source: fixtureSource,
      });

      const child = Reflect.apply(originalSpawn, Bun, [
        fixtureCommand,
        {
          ...options,
          ipc(message: unknown, sender: unknown) {
            Reflect.apply(receive, undefined, [message, sender]);
            if (typeof message !== "object" || message === null || !("kind" in message)) return;

            if (message.kind === "development-worker-wire-begin-v1") {
              admittedHeader = true;
              headerCount++;

              if (mode === "truncate" || (mode === "extra-frame" && headerCount === 2))
                progress.resolve();
            }

            if (message.kind === "development-worker-wire-body-begin-v1") {
              admittedBodyHeader = true;

              if (mode === "abort-corrupt") controller.abort(abortReason);
              if (mode === "abort" || mode === "abort-corrupt") progress.resolve();
            }
          },
        },
      ]) as ReturnType<typeof Bun.spawn>;

      worker.child = child;

      return child;
    }) as typeof Bun.spawn);
    const pending = buildInProjectProcess(root, false, controller.signal);

    void pending.catch(() => undefined);

    try {
      if (partial) {
        await Promise.race([progress.promise, pending]);
        expect(admittedHeader).toBe(true);

        if (mode === "abort") {
          expect(admittedBodyHeader).toBe(true);
          controller.abort(abortReason);
        }

        if (mode === "truncate") worker.child?.kill();

        if (mode === "abort") await expect(pending).rejects.toBe(abortReason);
        else if (mode === "truncate")
          await expect(pending).rejects.toThrow(
            "Production project worker disconnected before its response was complete",
          );
        else {
          expect(admittedBodyHeader).toBe(true);
          const failure: unknown = await pending.catch((error: unknown) => error);

          expect(failure).toBeInstanceOf(AggregateError);

          if (!(failure instanceof AggregateError)) throw new Error("Expected both failures");

          expect(failure.cause).toBe(abortReason);
          expect(failure.errors).toEqual([
            abortReason,
            expect.objectContaining({
              message: "Development IPC body header crossed its frame or declared invalid bytes",
            }),
          ]);
        }
      } else if (mode === "extra-frame") {
        await Promise.race([progress.promise, pending]);
        expect(headerCount).toBe(2);
        worker.child?.kill();

        const failure: unknown = await pending.catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(AggregateError);

        if (!(failure instanceof AggregateError))
          throw new Error("Expected the retirement failure");

        expect(failure.cause).toMatchObject({
          name: "ProjectError",
          message: "fixture ProjectError",
        });
        expect(failure.errors).toContainEqual(
          expect.objectContaining({
            message: "Development worker retired with unread validated IPC messages",
          }),
        );
      } else if (mode === "project-error") {
        await expect(pending).rejects.toMatchObject({
          name: "ProjectError",
          message: "fixture ProjectError",
          diagnostics: [diagnostic],
          watch,
        });
      } else {
        const message =
          mode === "raw-sender"
            ? "Production build binary bodies must be sealed Blobs"
            : mode === "binary-outside-assets"
              ? "Production build binary body is outside its asset inventory"
              : "Project worker diagnostic[0] has invalid fields";

        await expect(pending).rejects.toThrow(message);
        expect(admittedHeader).toBe(mode !== "raw-sender");
      }

      const child = worker.child;

      if (!child) throw new Error("Expected the retained Bun fixture child");

      expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    } finally {
      spawnSpy.mockRestore();
      const child = worker.child;

      if (child && child.exitCode === null && child.signalCode === null) child.kill();

      await pending.catch(() => undefined);
      await child?.exited;
    }
  },
  60_000,
);

test("the project worker selector rejects a nonboolean build flag", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia-production-worker-flag-"));

  roots.push(root);

  await expect(
    runProjectWorker(root, {
      kind: "build",
      development: 0 as unknown as boolean,
      requestId: crypto.randomUUID(),
    }),
  ).rejects.toThrow("A project worker build requires a boolean development flag");
}, 60_000);
