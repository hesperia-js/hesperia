import { verifyPreviewInstall, previewArchive } from "../../scripts/ci/aeolia-preview.ts";
import { browserLaunchOptions } from "../support/browser-launch.mjs";
import { expect, test } from "bun:test";
import { chromium } from "playwright";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { archiveIntegrity } from "../../scripts/ci/release-candidate.ts";
import { suppliedReleaseArchive } from "./release-candidate.ts";

const root = resolve(import.meta.dir, "../..");
const grpcRoot = join(root, "packages/grpc");
const hesperiaRoot = join(root, "packages/hesperia");

function inside(parent: string, child: string): boolean {
  const path = relative(parent, child);

  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function run(command: string[], cwd: string, timeoutMs: number): Promise<string> {
  const child = Bun.spawn(command, { cwd, stdout: "pipe", stderr: "pipe" });
  const stdout = new Response(child.stdout).text();
  const stderr = new Response(child.stderr).text();
  let timedOut = false;
  let forceTimer: ReturnType<typeof setTimeout> | undefined;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
    forceTimer = setTimeout(() => child.kill("SIGKILL"), 2_000);
  }, timeoutMs);

  try {
    const [status, out, err] = await Promise.all([child.exited, stdout, stderr]);

    if (timedOut || status !== 0)
      throw new Error(
        `${command.join(" ")} ${timedOut ? "timed out" : `exited ${status}`}\n${out}\n${err}`,
      );

    return out;
  } finally {
    clearTimeout(timer);
    if (forceTimer) clearTimeout(forceTimer);
  }
}

async function browserChannels(app: string, installed: string) {
  const entry = join(app, "emitted/package/fixtures/grpc-browser.mjs");
  // The workspace and the consumer can be on different Windows drives.
  // Build from the consumer so Bun's metafile paths share its working directory.
  const builder = join(import.meta.dir, "fixtures/grpc-browser-build.ts");
  const result = await run(
    [process.execPath, "--no-env-file", "--no-install", builder],
    app,
    35_000,
  );
  const build = JSON.parse(result) as {
    metafile: { inputs: Record<string, unknown>; outputs: Record<string, { imports: unknown[] }> };
    script: string;
  };
  const files = Object.keys(build.metafile.inputs);
  const inputs = await Promise.all(files.map((file) => realpath(resolve(app, file))));
  const consumer = await realpath(app);
  const actualEntry = await realpath(entry);

  expect(inputs.filter((input) => input === actualEntry)).toHaveLength(1);

  const entries = inputs.filter(
    (input) => inside(installed, input) && input.endsWith(sep + "browser.js"),
  );

  expect(entries).toHaveLength(1);

  const browserEntry = entries[0]!;

  expect([
    join(installed, "dist/browser.js"),
    join(installed, "dist/development/browser.js"),
  ]).toContain(browserEntry);

  for (const input of inputs) {
    expect(inside(consumer, input)).toBe(true);
    expect(input.replaceAll("\\", "/")).not.toContain("/@connectrpc/connect-node/");

    if (inside(installed, input)) expect(input.endsWith(sep + "native.js")).toBe(false);
  }

  for (const output of Object.values(build.metafile.outputs))
    expect(output.imports).toHaveLength(0);

  const script = build.script;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === "/app.js")
        return new Response(script, { headers: { "Content-Type": "text/javascript" } });

      return new Response(
        `<!doctype html><div id="chat"></div><div id="peer"></div><div id="upload"></div><output></output>
        <script type="module">
          import { exercise } from "/app.js";
          document.querySelector("output").textContent = JSON.stringify(await exercise());
        </script>`,
        { headers: { "Content-Type": "text/html" } },
      );
    },
  });

  const failures: unknown[] = [];
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let receipt;

  try {
    browser = await chromium.launch({ ...browserLaunchOptions("chromium"), timeout: 10_000 });
    const page = await browser.newPage();
    const errors: string[] = [];

    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto(server.url.href, { waitUntil: "domcontentloaded", timeout: 5_000 });

    try {
      await page
        .locator("output")
        .filter({ hasText: /\S/u })
        .waitFor({ state: "visible", timeout: 10_000 });
    } catch (cause) {
      throw new Error(`Browser Channel failed to finish: ${JSON.stringify(errors)}`, { cause });
    }

    const result = JSON.parse(await page.locator("output").innerText());

    expect(errors).toEqual([]);
    expect(result).toEqual({
      chats: ["hi", "hello"],
      uploads: ["one", "three"],
      rendered: ["waiting", "2", "5"],
      peerText: "2",
      chatHandlers: 1,
      cancelled: [true, true],
      cancelledByLastPanel: true,
      aborted: true,
      size: 8,
    });

    receipt = { browserEntry, chromium: browser.version(), result };
  } catch (cause) {
    failures.push(cause);
  }

  try {
    await browser?.close();
  } catch (cause) {
    failures.push(cause);
  }

  try {
    await server.stop(true);
  } catch (cause) {
    failures.push(cause);
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length) throw new AggregateError(failures, "Browser Channel and cleanup failed");

  return receipt;
}

test("installed gRPC archive serves the native HTTP/2 consumer and browser Channels", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "hesperia-grpc-installed-"));
  const workspaceReal = await realpath(workspace);
  const tempReal = await realpath(tmpdir());
  const checkoutReal = await realpath(root);

  if (
    !inside(tempReal, workspaceReal) ||
    inside(checkoutReal, workspaceReal) ||
    inside(workspaceReal, checkoutReal)
  )
    throw new Error(`Installed consumer is not in an independent temp directory: ${workspaceReal}`);

  const app = join(workspace, "consumer");
  let passed = false;

  try {
    await mkdir(app);
    let archive = await suppliedReleaseArchive(grpcRoot);

    if (!archive) {
      await run(
        [process.execPath, "pm", "pack", "--destination", workspace, "--ignore-scripts", "--quiet"],
        grpcRoot,
        20_000,
      );
      const archives = (await readdir(workspace)).filter((name) => name.endsWith(".tgz"));

      if (archives.length !== 1) throw new Error(`Expected one archive, found ${archives.length}`);
      archive = join(workspace, archives[0]!);
    }

    let hesperiaArchive = await suppliedReleaseArchive(hesperiaRoot);

    if (!hesperiaArchive) {
      const before = new Set(await readdir(workspace));

      await run(
        [process.execPath, "pm", "pack", "--destination", workspace, "--ignore-scripts", "--quiet"],
        hesperiaRoot,
        20_000,
      );
      const archives = (await readdir(workspace)).filter(
        (name) => name.endsWith(".tgz") && !before.has(name),
      );

      if (archives.length !== 1)
        throw new Error(`Expected one Hesperia archive, found ${archives.length}`);

      hesperiaArchive = join(workspace, archives[0]!);
    }

    const rootManifest = await Bun.file(join(root, "package.json")).json();
    const versions = rootManifest.devDependencies as Record<string, string>;
    const names = [
      "@bufbuild/protobuf",
      "@connectrpc/connect",
      "@connectrpc/connect-node",
      "@types/node",
      "aeolia",
      "happy-dom",
    ];
    const dependencies: Record<string, string> = {
      "@hesperia/grpc": archive,
      hesperia: hesperiaArchive,
    };

    for (const name of names) {
      const version = versions[name];

      if (!version || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u.test(version))
        throw new Error(`Expected exact ${name} version`);

      dependencies[name] = version;
    }

    const aeolia = await previewArchive(root, dependencies.aeolia!);

    dependencies.aeolia = aeolia;

    await writeFile(
      join(app, "package.json"),
      `${JSON.stringify({ name: "grpc-installed-consumer", private: true, type: "module", dependencies, overrides: { aeolia } }, null, 2)}\n`,
    );
    await run(
      [process.execPath, "install", "--ignore-scripts", "--backend", "copyfile"],
      app,
      90_000,
    );

    await verifyPreviewInstall(app);

    const consumer = join(app, "tests/package/fixtures");
    const fixture = join(app, "tests/data/fixtures");

    await mkdir(consumer, { recursive: true });
    await mkdir(join(fixture, "grpc"), { recursive: true });
    await copyFile(
      join(root, "tests/package/fixtures/grpc-browser.mts"),
      join(consumer, "grpc-browser.mts"),
    );
    await copyFile(
      join(root, "tests/package/fixtures/grpc-native.mts"),
      join(consumer, "grpc-native.mts"),
    );
    await copyFile(
      join(root, "tests/data/fixtures/grpc/service-all_pb.ts"),
      join(fixture, "grpc/service-all_pb.ts"),
    );
    await copyFile(
      join(root, "tests/data/fixtures/grpc-server.fixture.mjs"),
      join(fixture, "grpc-server.fixture.mjs"),
    );
    await copyFile(
      join(root, "tests/data/fixtures/grpc-channel-server.fixture.mjs"),
      join(fixture, "grpc-channel-server.fixture.mjs"),
    );
    const config = join(app, "tsconfig.json");

    await writeFile(
      config,
      `${JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmitOnError: true, skipLibCheck: false, types: ["node"], rootDir: "tests", outDir: "emitted" }, files: ["tests/package/fixtures/grpc-native.mts", "tests/package/fixtures/grpc-browser.mts", "tests/data/fixtures/grpc/service-all_pb.ts"] }, null, 2)}\n`,
    );
    await run(
      [process.execPath, join(root, "node_modules/typescript/bin/tsc"), "--project", config],
      app,
      35_000,
    );

    const override = process.env.HESPERIA_GRPC_NODE;

    if (override && !isAbsolute(override))
      throw new Error("HESPERIA_GRPC_NODE must be an absolute path");

    const node = override ?? "node";
    const output = await run(
      [
        node,
        join(app, "emitted/package/fixtures/grpc-native.mjs"),
        join(fixture, "grpc-server.fixture.mjs"),
        join(fixture, "grpc-channel-server.fixture.mjs"),
      ],
      app,
      35_000,
    );
    const records = output
      .trim()
      .split(/\r?\n/u)
      .map((line) => JSON.parse(line));
    const ready = records.filter((record) => record.event === "server-ready");
    const completed = records.filter((record) => record.event === "completed");

    expect(ready).toHaveLength(1);
    expect(completed).toHaveLength(1);
    const result = completed[0];

    expect(result.nodeVersion).toBe("22.23.2");
    if (override) expect(await realpath(result.nodeExecutable)).toBe(await realpath(override));
    expect(result.clientSessionState).toBe("closed");
    expect(result.serverCleanup).toBe("complete");

    for (const check of [
      "query-mutation-effects",
      "hesperia-owned-query",
      "error-details",
      "deadline",
      "unary-cancel",
      "stream",
      "late-error",
      "early-return",
      "cancelled-opening-returns-original-response",
      "hesperia-owned-client-streaming-channel",
      "channel-shared-standalone",
      "channel-foreign-member-before-key",
      "channel-sibling-during-cleanup",
    ])
      expect(result.checks).toContain(check);

    expect(result.channel.originalIteratorReturns).toBe(1);
    expect(result.channel.siblingResult).toBe(8);
    expect(result.channel.calls.map(({ closeCode }: { closeCode: number }) => closeCode)).toEqual([
      0, 8, 0,
    ]);
    expect(result.channel.calls.map(({ label }: { label: string }) => label)).toEqual([
      "success",
      "held",
      "isolated",
    ]);
    expect(result.channel.calls[0]).toMatchObject({
      path: "/spec.ServiceAll/ClientStream",
      requestFrames: ["00000000070a056669727374", "00000000030a0143", "00000000080a067365636f6e64"],
      responseFrames: ["00000000020807"],
      requestErrors: [],
    });
    expect(result.channel.calls[2]).toMatchObject({
      path: "/spec.ServiceAll/ClientStream",
      requestFrames: ["00000000030a0143", "00000000030a0153"],
      responseFrames: ["00000000020808"],
      requestErrors: [],
    });

    const installed = await realpath(join(app, "node_modules/@hesperia/grpc"));

    expect(inside(await realpath(app), installed)).toBe(true);
    expect(await realpath(fileURLToPath(result.moduleResolutions.hesperiaGrpc))).toBe(
      await realpath(join(installed, "dist/index.js")),
    );
    expect(await realpath(fileURLToPath(result.moduleResolutions.hesperiaGrpcNative))).toBe(
      await realpath(join(installed, "dist/native.js")),
    );
    expect(await realpath(fileURLToPath(result.moduleResolutions.hesperiaGrpcBrowser))).toBe(
      await realpath(join(installed, "dist/browser.js")),
    );
    const installedHesperia = await realpath(join(app, "node_modules/hesperia"));

    expect(inside(await realpath(app), installedHesperia)).toBe(true);
    expect(await realpath(fileURLToPath(result.moduleResolutions.hesperiaRuntime))).toBe(
      await realpath(join(installedHesperia, "dist/runtime/index.js")),
    );
    expect(await realpath(fileURLToPath(result.moduleResolutions.hesperiaAeolia))).toBe(
      await realpath(join(installedHesperia, "dist/aeolia/index.js")),
    );
    const installedAeolia = await realpath(fileURLToPath(result.moduleResolutions.aeolia));

    expect(inside(await realpath(app), installedAeolia)).toBe(true);
    const browser = await browserChannels(await realpath(app), installed);
    const receipt = {
      browser,
      hesperiaArchiveIntegrity: archiveIntegrity(await readFile(hesperiaArchive)),
      archiveIntegrity: archiveIntegrity(await readFile(archive)),
      consumerLockIntegrity: archiveIntegrity(await readFile(join(app, "bun.lock"))),
      nodeExecutable: result.nodeExecutable,
      nodeVersion: result.nodeVersion,
      moduleResolutions: result.moduleResolutions,
      checks: result.checks,
      channel: result.channel,
      clientSessionState: result.clientSessionState,
      serverCleanup: result.serverCleanup,
    };
    const evidenceRoot = process.env.HESPERIA_GRPC_PACKAGE_EVIDENCE_DIR;

    if (evidenceRoot) {
      if (!isAbsolute(evidenceRoot))
        throw new Error("HESPERIA_GRPC_PACKAGE_EVIDENCE_DIR must be absolute");

      const evidenceRootReal = await realpath(evidenceRoot);

      if (evidenceRootReal === workspaceReal || inside(workspaceReal, evidenceRootReal))
        throw new Error("Installed evidence directory must be outside the consumer workspace");

      const evidence = await mkdtemp(join(evidenceRootReal, "grpc-installed-"));

      await copyFile(archive, join(evidence, "hesperia-grpc.tgz"));
      await copyFile(hesperiaArchive, join(evidence, "hesperia.tgz"));
      await copyFile(join(app, "package.json"), join(evidence, "package.json"));
      await copyFile(join(app, "bun.lock"), join(evidence, "bun.lock"));
      await writeFile(
        join(evidence, "receipt.json"),
        `${JSON.stringify({ ...receipt, records }, null, 2)}\n`,
      );
      console.info(`Installed gRPC evidence: ${evidence}`);
    }

    console.info(`Installed gRPC receipt: ${JSON.stringify(receipt)}`);
    passed = true;
  } finally {
    if (passed) await rm(workspaceReal, { recursive: true, force: true });
    else console.error(`Retained failed installed gRPC consumer: ${workspace}`);
  }
}, 180_000);
