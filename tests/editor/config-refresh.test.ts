import { editorInProjectProcess } from "@hesperia/tooling/project-service";
import { afterEach, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { existsSync, watch, writeSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  CancellationToken,
  createConnection,
  createProtocolConnection,
  HoverRequest,
  DefinitionRequest,
  InitializeRequest,
  PublishDiagnosticsNotification,
  StreamMessageReader,
  StreamMessageWriter,
  type PublishDiagnosticsParams,
} from "vscode-languageserver/node";
import { startLanguageServer } from "../../packages/language-server/src/server.ts";
import { linkFrameworkPackages, unlinkFrameworkPackages } from "../tooling/fixture-dependencies.ts";

const refreshCleanups = new Set<() => Promise<void>>();

afterEach(async () => {
  const results = await Promise.allSettled([...refreshCleanups].map((cleanup) => cleanup()));
  const failures = results.flatMap((item) => (item.status === "rejected" ? [item.reason] : []));

  throwRefreshFailures(failures, "Config refresh cleanup failed");
});

function throwRefreshFailures(failures: unknown[], message: string): void {
  if (failures.length === 1) throw failures[0];

  if (failures.length > 1) throw new AggregateError(failures, message, { cause: failures[0] });
}

function observeOrdinaryRefresh(): boolean {
  return (
    process.platform === "win32" &&
    process.env.GITHUB_ACTIONS === "true" &&
    process.env.HESPERIA_COVERAGE_CONTEXT === "coverage-runner" &&
    process.env.HESPERIA_COVERAGE_OWNER_ID === "bun-tests" &&
    process.env.HESPERIA_COVERAGE_WORKER_CAPTURE === undefined
  );
}

function reportRefreshState(phase: string): void {
  if (!observeOrdinaryRefresh()) return;

  try {
    writeSync(2, `HESPERIA_EDITOR_REFRESH_V1 ${phase}\n`);
  } catch {
    return;
  }
}

function createRefreshFixture(root: string) {
  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();
  const client = createProtocolConnection(serverToClient, clientToServer);
  const server = createConnection(
    new StreamMessageReader(clientToServer),
    new StreamMessageWriter(serverToClient),
  );
  const lifetime = new AbortController();
  const registerShutdown = server.onShutdown.bind(server);
  let shutdownHandler: Parameters<typeof server.onShutdown>[0] | undefined;
  let initialized = false;
  let shutdownTask: Promise<void> | undefined;
  let closeTask: Promise<void> | undefined;
  let phase = "setup";
  let running = true;

  server.onShutdown = (handler) => {
    shutdownHandler = handler;

    return registerShutdown(handler);
  };

  async function initialize(): Promise<void> {
    client.listen();

    await client.sendRequest(InitializeRequest.type, {
      processId: process.pid,
      rootUri: pathToFileURL(root).href,
      capabilities: {},
    });

    lifetime.signal.throwIfAborted();
    initialized = true;

    await client.sendNotification("initialized", {});
  }

  function shutdown(): Promise<void> {
    shutdownTask ??= (async () => {
      expect(await client.sendRequest("shutdown")).toBeNull();

      await client.sendNotification("exit");
    })();

    return shutdownTask;
  }

  function close(): Promise<void> {
    closeTask ??= (async () => {
      const failures: unknown[] = [];
      let retired = false;

      lifetime.abort();

      if (running) reportRefreshState(`external-close-${phase}`);

      try {
        if (initialized) await shutdown();
        else await shutdownHandler?.(CancellationToken.None);

        retired = true;
      } catch (error) {
        failures.push(error);

        if (initialized && shutdownHandler) {
          try {
            await shutdownHandler(CancellationToken.None);
            retired = true;
          } catch (cleanup) {
            if (cleanup !== error) failures.push(cleanup);
          }
        }
      }

      for (const release of [
        () => client.dispose(),
        () => server.dispose(),
        () => clientToServer.destroy(),
        () => serverToClient.destroy(),
      ]) {
        try {
          release();
        } catch (error) {
          failures.push(error);
        }
      }

      if (retired) {
        try {
          await unlinkFrameworkPackages(root);

          await rm(root, { recursive: true, force: true });
        } catch (error) {
          failures.push(error);
        }
      }

      throwRefreshFailures(failures, "Config refresh shutdown and cleanup failed");
    })().finally(() => {
      refreshCleanups.delete(close);
    });

    return closeTask;
  }

  refreshCleanups.add(close);

  return {
    root,
    client,
    server,
    signal: lifetime.signal,
    recordPhase(value: string) {
      phase = value;
    },
    finishCase(failed: boolean) {
      running = false;
      if (failed && phase !== "intentional-failure") reportRefreshState(`failure-${phase}`);
    },
    transportOpen: () => !clientToServer.destroyed && !serverToClient.destroyed,
    initialize,
    shutdown,
    close,
  };
}

async function withRefreshFixture(
  run: (fixture: ReturnType<typeof createRefreshFixture>) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "hesperia-editor-config-"));
  const fixture = createRefreshFixture(root);
  const failures: unknown[] = [];

  try {
    await run(fixture);
    fixture.finishCase(false);
  } catch (error) {
    failures.push(error);
    fixture.finishCase(true);
  }

  try {
    await fixture.close();
  } catch (error) {
    reportRefreshState("cleanup-failed");
    failures.push(error);
  }

  throwRefreshFailures(failures, "Config refresh case and cleanup failed");
}

async function waitForWorkerStart(
  root: string,
  marker: string,
  signal: AbortSignal,
  start: () => Promise<void>,
): Promise<void> {
  signal.throwIfAborted();

  let seen = false;
  const started = Promise.withResolvers<void>();
  const watcher = watch(root, () => {
    if (existsSync(marker)) {
      seen = true;
      started.resolve(undefined);
    }
  });
  const timeout = setTimeout(() => {
    started.reject(new Error("Editor worker did not start"));
    if (!observeOrdinaryRefresh()) return;

    if (seen) {
      reportRefreshState("marker-before-start-pair");
      return;
    }

    try {
      reportRefreshState(existsSync(marker) ? "deadline-present" : "deadline-unseen");
    } catch {
      reportRefreshState("deadline-unknown");
    }
  }, 10_000);
  const abort = () => started.reject(signal.reason);

  signal.addEventListener("abort", abort, { once: true });

  try {
    await Promise.all([started.promise, start()]);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
    watcher.close();
  }
}

test("language server reloads TypeScript configuration without restart", async () => {
  await withRefreshFixture(
    async ({ root, client, server, signal, initialize, shutdown, recordPhase }) => {
      const events: PublishDiagnosticsParams[] = [];
      const configErrors: string[] = [];
      const logs: string[] = [];

      client.onNotification("window/logMessage", (event: { message: string }) => {
        logs.push(event.message);
      });

      const waiters = new Set<() => void>();

      client.onNotification(PublishDiagnosticsNotification.type, (event) => {
        events.push(event);

        if (event.uri.endsWith("hesperia.config.ts"))
          configErrors.push(...event.diagnostics.map((diagnostic) => String(diagnostic.message)));

        for (const notify of waiters) notify();
      });

      const filename = join(root, "app.tsx");
      const configFilename = join(root, "hesperia.config.ts");
      const inputFilename = join(root, "extra.txt");
      const inputDirectory = join(root, "assets");
      const paletteFilename = join(root, "palette.dat");
      const source =
        'import { LABEL } from "hesperia/config/public"; import palette from "./palette.dat" with { type: "palette" }; export default function App() { return <html><head></head><body>{LABEL}{palette}</body></html>; }';

      const config = (label: string) =>
        `import { defineConfig } from "@hesperia/tooling"; export default defineConfig({ public: { LABEL: "${label}", SPECIAL: [undefined, Infinity] }, plugins: [{ name: "watch-inputs", importTypes: { palette: async (input) => ({ declaration: { code: "declare const value: string; export default value;", origin: input.importSpan }, browser: { code: "export default " + JSON.stringify(await input.file.blob.text()) + ";", origin: input.importSpan } }) }, transformSource(input) { return { code: input.current, watch: [{ kind: "file", file: ${JSON.stringify(inputFilename)} }, { kind: "directory", dir: ${JSON.stringify(inputDirectory)} }] }; } }] });`;

      await linkFrameworkPackages(root);

      await mkdir(join(root, "src"));

      await mkdir(inputDirectory);

      await writeFile(inputFilename, "first");

      await writeFile(paletteFilename, "red,blue");

      await writeFile(filename, source);

      await writeFile(configFilename, config("first"));

      startLanguageServer(server);

      recordPhase("initialize");
      await initialize();

      const uri = pathToFileURL(filename).href;
      const configUri = pathToFileURL(configFilename).href;

      function published(count: number, ready: () => boolean = () => true): Promise<void> {
        recordPhase(`publication-${count}`);

        return new Promise((accept, reject) => {
          function retire(): void {
            clearTimeout(timeout);
            signal.removeEventListener("abort", closed);
            waiters.delete(check);
          }

          function closed(): void {
            retire();
            reject(signal.reason);
          }

          function check(): void {
            if (events.filter((event) => event.uri === uri).length < count || !ready()) return;

            retire();
            recordPhase(`after-publication-${count}`);
            accept();
          }

          const timeout = setTimeout(() => {
            retire();
            reject(new Error(`No editor revision ${count}: ${logs.join(" | ")}`));
          }, 10_000);

          if (signal.aborted) {
            closed();
            return;
          }

          signal.addEventListener("abort", closed, { once: true });
          waiters.add(check);
          check();
        });
      }

      await client.sendNotification("textDocument/didOpen", {
        textDocument: { uri, languageId: "hesperia-tsx", version: 1, text: source },
      });

      await published(1);

      const request = {
        textDocument: { uri },
        position: { line: 0, character: source.indexOf("LABEL") + 2 },
      };
      const first = await client.sendRequest(HoverRequest.type, request);

      expect(JSON.stringify(first)).toContain("first");

      const paletteHover = await client.sendRequest(HoverRequest.type, {
        textDocument: { uri },
        position: { line: 0, character: source.indexOf("palette from") + 2 },
      });

      expect(JSON.stringify(paletteHover)).toContain("string");

      await writeFile(configFilename, config("second"));

      await client.sendNotification("workspace/didChangeWatchedFiles", {
        changes: [{ uri: pathToFileURL(configFilename).href, type: 2 }],
      });

      await published(2);

      const second = await client.sendRequest(HoverRequest.type, request);

      expect(JSON.stringify(second)).toContain("second");

      expect(JSON.stringify(second)).not.toContain("first");

      await writeFile(inputFilename, "second");

      await published(3);

      await writeFile(join(inputDirectory, "new.txt"), "created");

      await published(4);

      const beforeInvalid = events.length;

      await writeFile(configFilename, "export default { public:");

      await client.sendNotification("workspace/didChangeWatchedFiles", {
        changes: [{ uri: pathToFileURL(configFilename).href, type: 2 }],
      });

      await published(5, () => {
        const invalid = events.slice(beforeInvalid);
        const fallback = invalid.findLastIndex(
          (event) =>
            event.uri === configUri &&
            event.diagnostics.some(
              (item) =>
                item.code === "HES-CONFIG" &&
                typeof item.message === "string" &&
                item.message.includes("last valid project snapshot"),
            ),
        );

        return fallback !== -1 && invalid.slice(fallback + 1).some((event) => event.uri === uri);
      });

      expect(configErrors.some((message) => message.includes("last valid project snapshot"))).toBe(
        true,
      );

      const beforeRepair = events.length;

      await writeFile(configFilename, config("third"));

      await client.sendNotification("workspace/didChangeWatchedFiles", {
        changes: [{ uri: pathToFileURL(configFilename).href, type: 2 }],
      });

      await published(6, () => {
        const repaired = events.slice(beforeRepair);

        return (
          repaired.some((event) => event.uri === uri) &&
          repaired.filter((event) => event.uri === configUri).at(-1)?.diagnostics.length === 0
        );
      });

      expect(JSON.stringify(await client.sendRequest(HoverRequest.type, request))).toContain(
        "third",
      );

      async function startPending(marker: string): Promise<void> {
        await waitForWorkerStart(root, marker, signal, async () => {
          await writeFile(
            configFilename,
            `import { defineConfig } from "@hesperia/tooling"; setInterval(() => {}, 3_600_000); export default defineConfig({ plugins: [{ name: "pending", importTypes: { palette: (input) => ({ declaration: { code: "declare const value: string; export default value;", origin: input.importSpan }, browser: { code: "export default 'red';", origin: input.importSpan } }) }, async transformSource() { await Bun.write(${JSON.stringify(marker)}, "started"); await new Promise(() => {}); } }] });`,
          );

          await client.sendNotification("workspace/didChangeWatchedFiles", {
            changes: [{ uri: pathToFileURL(configFilename).href, type: 2 }],
          });
        });
      }

      recordPhase("supersede-marker");
      await startPending(join(root, "superseded-worker-started"));

      await writeFile(configFilename, config("fourth"));

      await client.sendNotification("workspace/didChangeWatchedFiles", {
        changes: [{ uri: pathToFileURL(configFilename).href, type: 2 }],
      });

      await published(7);

      expect(JSON.stringify(await client.sendRequest(HoverRequest.type, request))).toContain(
        "fourth",
      );

      recordPhase("shutdown-marker");
      await startPending(join(root, "shutdown-worker-started"));

      recordPhase("shutdown");
      await shutdown();
    },
  );
}, 20_000);

test("failed config refresh retires the real worker before closing the transport", async () => {
  const failure = new Error("configuration refresh assertion failed");
  let fixtureRoot: string | undefined;
  let retirement:
    | {
        errorName: string | undefined;
        originalAbort: boolean;
        transportOpen: boolean;
        rootPresent: boolean;
      }
    | undefined;

  await expect(
    withRefreshFixture(async (fixture) => {
      const { root, server, signal, initialize } = fixture;
      const marker = join(root, "failed-test-worker-started");

      fixtureRoot = root;

      await linkFrameworkPackages(root);

      await writeFile(
        join(root, "hesperia.config.ts"),
        [
          'import { writeFile } from "node:fs/promises";',
          `await writeFile(${JSON.stringify(marker)}, "started");`,
          "setInterval(() => {}, 3_600_000);",
          "await new Promise(() => {});",
          "export default {};",
        ].join("\n"),
      );

      startLanguageServer(server, undefined, undefined, async (...args) => {
        try {
          return await editorInProjectProcess(...args);
        } catch (error) {
          retirement = {
            errorName: error instanceof Error ? error.name : undefined,
            originalAbort: args[2]?.aborted === true && error === args[2].reason,
            transportOpen: fixture.transportOpen(),
            rootPresent: existsSync(root),
          };

          if (!retirement.originalAbort) reportRefreshState("unexpected-rejection");
          if (!retirement.transportOpen) reportRefreshState("transport-closed");
          if (!retirement.rootPresent) reportRefreshState("root-absent");

          throw error;
        }
      });

      fixture.recordPhase("real-worker-marker");
      await waitForWorkerStart(root, marker, signal, initialize);
      fixture.recordPhase("intentional-failure");

      throw failure;
    }),
  ).rejects.toBe(failure);

  if (!retirement) reportRefreshState("no-retirement-observed");
  else if (retirement.errorName !== "AbortError") reportRefreshState("unexpected-error-name");

  expect(retirement).toMatchObject({
    errorName: "AbortError",
    originalAbort: true,
    transportOpen: true,
    rootPresent: true,
  });
  expect(fixtureRoot).toBeDefined();
  expect(existsSync(fixtureRoot!)).toBe(false);
}, 20_000);

test("an open configuration keeps semantic errors alongside fallback editor service until repaired", async () => {
  const root = await mkdtemp(join(tmpdir(), "hesperia editor %config-"));
  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();
  const client = createProtocolConnection(serverToClient, clientToServer);
  const server = createConnection(
    new StreamMessageReader(clientToServer),
    new StreamMessageWriter(serverToClient),
  );
  const diagnostics: PublishDiagnosticsParams[] = [];
  const filename = join(root, "app.tsx");
  const configFilename = join(root, "hesperia.config.ts");
  const definitionFilename = join(root, "src", "label.ts");
  const uri = pathToFileURL(filename).href;
  const configURI = pathToFileURL(configFilename).href.replace(
    "hesperia.config.ts",
    "hesperia%2Econfig.ts",
  );
  const source =
    'import { LABEL } from "hesperia/config/public"; import { formatLabel } from "./src/label.ts"; export default function App() { return <html><head></head><body>{formatLabel(LABEL)}</body></html>; }';
  const config = (label: string, mountURL = "/") =>
    `export default { mountURL: ${JSON.stringify(mountURL)}, public: { LABEL: ${JSON.stringify(label)} } };`;
  const request = {
    textDocument: { uri },
    position: { line: 0, character: source.indexOf("LABEL") + 2 },
  };
  let initialized = false;

  client.onNotification(PublishDiagnosticsNotification.type, (event) => {
    diagnostics.push(event);
  });

  try {
    await linkFrameworkPackages(root);

    await mkdir(join(root, "src"));

    await writeFile(filename, source);

    await writeFile(
      definitionFilename,
      "export function formatLabel(value: string): string { return value; }",
    );

    await writeFile(configFilename, config("first"));

    startLanguageServer(server);

    client.listen();

    await client.sendRequest(InitializeRequest.type, {
      processId: process.pid,
      rootUri: pathToFileURL(root).href,
      capabilities: {},
    });

    initialized = true;

    await client.sendNotification("initialized", {});

    await client.sendNotification("textDocument/didOpen", {
      textDocument: { uri: configURI, languageId: "typescript", version: 1, text: config("first") },
    });

    await client.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId: "hesperia-tsx", version: 1, text: source },
    });

    expect(JSON.stringify(await client.sendRequest(HoverRequest.type, request))).toContain("first");

    expect(diagnostics.filter((event) => event.uri === configURI).at(-1)).toMatchObject({
      version: 1,
      diagnostics: [],
    });

    const invalid = config("invalid", "https://example.invalid");

    await writeFile(configFilename, invalid);

    await client.sendNotification("textDocument/didChange", {
      textDocument: { uri: configURI, version: 2 },
      contentChanges: [{ text: invalid }],
    });

    await client.sendNotification("textDocument/didSave", { textDocument: { uri: configURI } });

    const fallback = await client.sendRequest(HoverRequest.type, request);

    expect(JSON.stringify(fallback)).toContain("first");

    expect(JSON.stringify(fallback)).not.toContain("invalid");

    const published = diagnostics.filter((event) => event.uri === configURI).at(-1);

    expect(published?.version).toBe(2);

    expect(published?.diagnostics.filter((item) => item.code === "HES-CONFIG")).toEqual([
      expect.objectContaining({ severity: 1, message: expect.stringContaining("mountURL") }),
    ]);

    expect(published?.diagnostics[0]?.message).toContain("last valid project snapshot");

    const definitions = await client.sendRequest(DefinitionRequest.type, {
      textDocument: { uri },
      position: { line: 0, character: source.lastIndexOf("formatLabel") + 2 },
    });

    expect(definitions).toContainEqual(
      expect.objectContaining({ uri: pathToFileURL(definitionFilename).href }),
    );

    expect(diagnostics.filter((event) => event.uri === configURI).at(-1)).toEqual(published);

    await client.sendNotification("workspace/didChangeWatchedFiles", {
      changes: [{ uri: configURI, type: 2 }],
    });

    const notified = await client.sendRequest(HoverRequest.type, request);

    expect(JSON.stringify(notified)).toContain("first");

    expect(JSON.stringify(notified)).not.toContain("invalid");

    // A second watched input in the same notification still invalidates the saved project.
    await client.sendNotification("workspace/didChangeWatchedFiles", {
      changes: [
        { uri: configURI, type: 2 },
        { uri: pathToFileURL(definitionFilename).href, type: 2 },
      ],
    });

    expect(await client.sendRequest(HoverRequest.type, request)).toBeNull();

    await writeFile(configFilename, config("repaired"));

    await client.sendNotification("textDocument/didChange", {
      textDocument: { uri: configURI, version: 3 },
      contentChanges: [{ text: config("repaired") }],
    });

    await client.sendNotification("textDocument/didSave", { textDocument: { uri: configURI } });

    expect(JSON.stringify(await client.sendRequest(HoverRequest.type, request))).toContain(
      "repaired",
    );

    expect(diagnostics.filter((event) => event.uri === configURI).at(-1)).toMatchObject({
      version: 3,
      diagnostics: [],
    });

    expect(diagnostics.some((event) => event.uri === pathToFileURL(configFilename).href)).toBe(
      false,
    );
  } finally {
    try {
      if (initialized) {
        await client.sendRequest("shutdown");

        await client.sendNotification("exit");
      }
    } finally {
      client.dispose();

      server.dispose();

      await unlinkFrameworkPackages(root);

      await rm(root, { recursive: true, force: true });
    }
  }
}, 20_000);
