import { existsSync, watch, type FSWatcher } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve, relative, isAbsolute, dirname, basename, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  createConnection,
  TextDocuments,
  TextDocumentSyncKind,
  DiagnosticSeverity,
  type Connection,
  type Diagnostic,
  type TextDocumentPositionParams,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import {
  readProject,
  readConfiguration,
  preparePluginEditor,
  hasBuiltinAssetImports,
  hydratePluginEditor,
  editorInProjectProcess,
  writeProjectTypes,
  type PreparedPluginEditor,
} from "@hesperia/tooling/project-service";
import {
  type ProjectCheckingOptions,
  type ProjectCheckingResult,
  type VirtualModule,
} from "@hesperia/compiler/editor";
import { EditorProject, type Completion, type Hover, type SourceLocation } from "./project.ts";
import { extractDocumentSymbols } from "./symbols.ts";
import { normalizeAbsolutePath as normalize } from "./utils.ts";

interface ServerProject {
  readonly diagnostics: ProjectCheckingResult;

  hover(filename: string, offset: number): Promise<Hover | undefined>;

  completions(filename: string, offset: number): Promise<readonly Completion[]>;

  definitions(filename: string, offset: number): Promise<readonly SourceLocation[]>;

  dispose(): Promise<void>;
}

type ProjectFactory = (
  modules: readonly VirtualModule[],
  options: ProjectCheckingOptions,
) => Promise<ServerProject>;

interface ServerRequest {
  readonly document: TextDocument;
  readonly filename: string;
  readonly offset: number;
  readonly revision: number;
  readonly project: ServerProject;
  readonly version: number;
}

function sameProjectSources(
  current: ReadonlyMap<string, VirtualModule>,
  saved: ReadonlyMap<string, VirtualModule>,
  except?: string,
): boolean {
  let remaining = saved.size;

  if (except !== undefined && saved.has(except)) remaining--;

  for (const [key, input] of current) {
    if (key === except) continue;
    const previous = saved.get(key);

    if (previous?.filename !== input.filename || previous.source !== input.source) return false;
    remaining--;
  }

  return remaining === 0;
}

function pluginServerProject(
  project: ServerProject,
  prepared: PreparedPluginEditor,
): ServerProject {
  const grouped = new Map<
    string,
    ProjectCheckingResult["modules"][number]["diagnostics"][number][]
  >();

  for (const diagnostic of prepared.diagnostics) {
    const filename = diagnostic.filename;

    if (filename === undefined) continue;

    const prior = grouped.get(filename) ?? [];

    prior.push(diagnostic);

    grouped.set(filename, prior);
  }

  const moduleDiagnostics = new Set(
    project.diagnostics.modules.flatMap((module) => module.diagnostics),
  );
  const projectDiagnostics = project.diagnostics.diagnostics.filter(
    (diagnostic) => !moduleDiagnostics.has(diagnostic),
  );
  const modules = [
    ...prepared.modules.map(({ filename }) => ({
      filename,
      diagnostics: grouped.get(filename) ?? [],
    })),
    ...[...grouped]
      .filter(([filename]) => !prepared.modules.some((module) => module.filename === filename))
      .map(([filename, diagnostics]) => ({ filename, diagnostics })),
  ];

  return {
    diagnostics: {
      ...project.diagnostics,
      modules,
      diagnostics: [...prepared.diagnostics, ...projectDiagnostics],
    },

    hover(filename, offset) {
      return project.hover(filename, prepared.generatedOffset(filename, offset));
    },

    async completions(filename, offset) {
      const entries = await project.completions(
        filename,
        prepared.generatedOffset(filename, offset),
      );

      return entries.map((entry) =>
        entry.replacement
          ? {
              ...entry,
              replacement: {
                start: prepared.authoredOffset(filename, entry.replacement.start),
                end: prepared.authoredOffset(filename, entry.replacement.end),
              },
            }
          : entry,
      );
    },

    async definitions(filename, offset) {
      const locations = await project.definitions(
        filename,
        prepared.generatedOffset(filename, offset),
      );

      return locations.map((location) => {
        const mapped = prepared.declarationLocation(
          location.filename,
          location.start,
          location.end,
        );

        if (mapped) return mapped;

        const origin = prepared.declarationOrigin(location.filename);

        if (origin) return origin;

        return {
          ...location,
          start: prepared.authoredOffset(location.filename, location.start),
          end: prepared.authoredOffset(location.filename, location.end),
        };
      });
    },

    dispose() {
      return project.dispose();
    },
  };
}

/**
 * Serve Hesperia diagnostics and source navigation over standard input/output.
 * Unsaved authored documents override captured disk source. Each refresh owns a
 * revision; only its current project can publish diagnostics or return requests.
 *
 * @param connection - LSP connection, defaulting to process standard input/output.
 * @param createProject - Project factory used by the server; callers normally omit it.
 * @param readSources - Project source reader; test harnesses can hold a read boundary.
 * @param prepareEditor - Project-root worker adapter; test harnesses can observe worker starts.
 */
export function startLanguageServer(
  connection: Connection = createConnection(process.stdin, process.stdout),
  createProject: ProjectFactory = EditorProject.create,
  readSources: typeof readProject = readProject,
  prepareEditor: typeof editorInProjectProcess = editorInProjectProcess,
): void {
  const documents = new TextDocuments(TextDocument);
  let root = process.cwd();
  let project: ServerProject | undefined;
  let projectRevision: number | undefined;
  let fallbackSources: ReadonlyMap<string, VirtualModule> | undefined;
  let lastConfiguration: Awaited<ReturnType<typeof readConfiguration>> | undefined;
  let lastPluginInputs: PreparedPluginEditor | undefined;
  let lastConfigSourceOnly = false;
  let lastPluginSources: ReadonlyMap<string, VirtualModule> | undefined;
  let revision = 0;
  let pending: Promise<void> = Promise.resolve();
  let stopped = false;
  let published = new Set<string>();
  let disposal: Promise<void> | undefined;
  let workerAbort: AbortController | undefined;
  const pluginWatchers = new Map<string, FSWatcher>();

  function onlyCapturedConfig(filename: string): boolean {
    const key = normalize(filename);

    return (
      lastConfigSourceOnly &&
      key === normalize(resolve(root, "hesperia.config.ts")) &&
      lastPluginSources?.has(key) === true
    );
  }

  function pluginInputChanged(): void {
    // A plugin may depend on files outside the project source map.
    lastPluginSources = undefined;
    void refresh();
  }

  function watchPluginInputs(
    inputs: PreparedPluginEditor["watch"],
    recovering: boolean,
  ): "missing" | "added" | "ready" {
    const requested = new Set<string>();
    let added = false;

    for (const input of inputs) {
      const target = resolve(input.kind === "file" ? input.file : input.dir);
      const key = `${input.kind}:${normalize(target)}`;

      requested.add(key);

      // A persistently failing watcher must not start its own refresh loop.
      if (pluginWatchers.has(key) || recovering) continue;

      try {
        const watcher =
          input.kind === "file" ? watch(dirname(target)) : watch(target, { recursive: true });
        const current = () => !stopped && pluginWatchers.get(key) === watcher;
        const lost = () => {
          if (!current()) return;

          pluginWatchers.delete(key);
          lastPluginSources = undefined;
          void refresh("watch-lost");
        };

        watcher.on("change", (_event, changed) => {
          if (!current()) return;

          if (input.kind !== "file" || !changed) {
            pluginInputChanged();
            return;
          }

          if (normalize(String(changed)) !== normalize(basename(target))) return;

          if (onlyCapturedConfig(target)) void refresh();
          else pluginInputChanged();
        });
        watcher.on("close", lost);
        watcher.on("error", (error) => {
          if (!current()) return;

          lost();
          watcher.close();
          connection.console.warn(error.message);
        });

        pluginWatchers.set(key, watcher);
        added = true;
      } catch (error) {
        connection.console.warn(error instanceof Error ? error.message : String(error));
      }
    }

    for (const [key, watcher] of pluginWatchers)
      if (!requested.has(key)) {
        pluginWatchers.delete(key);
        lastPluginSources = undefined;
        watcher.close();
      }

    if (requested.size !== pluginWatchers.size) return "missing";

    return added ? "added" : "ready";
  }

  function belongs(filename: string): boolean {
    const path = relative(root, filename).replaceAll("\\", "/");

    if (path === ".." || path.startsWith("../") || isAbsolute(path)) return false;

    return !path
      .split("/")
      .some(
        (segment) =>
          segment.toLowerCase() === "node_modules" || segment.toLowerCase() === ".hesperia",
      );
  }

  async function documentFor(filename: string): Promise<TextDocument | undefined> {
    const uri = pathToFileURL(filename).href;
    const open = documents
      .all()
      .find(
        (document) =>
          document.uri.startsWith("file:") &&
          normalize(fileURLToPath(document.uri)) === normalize(filename),
      );

    if (open) return open;

    try {
      return TextDocument.create(uri, "typescriptreact", 0, await readFile(filename, "utf8"));
    } catch {
      return undefined;
    }
  }

  function current(request: ServerRequest): boolean {
    return (
      !stopped &&
      revision === request.revision &&
      project === request.project &&
      documents.get(request.document.uri)?.version === request.version
    );
  }

  async function refresh(reason: "change" | "watch-lost" | "confirm" = "change"): Promise<void> {
    const requested = ++revision;

    workerAbort?.abort();

    pending = pending
      .then(async () => {
        if (stopped || requested !== revision) return;

        const sources = new Map(
          [...(await readSources(root))].map(([filename, source]) => [
            normalize(filename),
            { filename, source },
          ]),
        );
        const versions = new Map<string, number>();

        for (const document of documents.all()) {
          if (!document.uri.startsWith("file:")) continue;

          const filename = fileURLToPath(document.uri);

          if (!belongs(filename)) continue;

          sources.set(normalize(filename), { filename, source: document.getText() });

          versions.set(normalize(filename), document.version);
        }

        if (stopped || requested !== revision) return;

        let configuration = lastConfiguration;
        let configurationError: string | undefined;
        let pluginInputs: PreparedPluginEditor | undefined;
        let configSourceOnly = false;
        const typescriptConfiguration = existsSync(resolve(root, "hesperia.config.ts"));

        try {
          if (typescriptConfiguration) {
            const controller = new AbortController();

            workerAbort = controller;
            let wire: Awaited<ReturnType<typeof editorInProjectProcess>>;

            try {
              wire = await prepareEditor(
                root,
                new Map([...sources.values()].map(({ filename, source }) => [filename, source])),
                controller.signal,
              );
            } finally {
              if (workerAbort === controller) workerAbort = undefined;
            }

            pluginInputs = hydratePluginEditor(wire);
            configSourceOnly = wire.configurationSourceOnly === true;
            configuration = wire.configuration;
          } else configuration = await readConfiguration(root);
        } catch (error) {
          const fallback =
            typescriptConfiguration && lastPluginInputs
              ? "the last valid project snapshot"
              : configuration
                ? "the last valid configuration"
                : "default configuration";

          configurationError = `${error instanceof Error ? error.message : String(error)}. Editor checking uses ${fallback} until this file is repaired.`;

          if (typescriptConfiguration) pluginInputs = lastPluginInputs;
        }

        if (stopped || requested !== revision) return;

        if (typescriptConfiguration && configurationError && !pluginInputs) {
          const filename = resolve(root, "hesperia.config.ts");
          const document =
            (await documentFor(filename)) ??
            TextDocument.create(pathToFileURL(filename).href, "typescript", 0, "");

          if (stopped || requested !== revision) return;

          await connection.sendDiagnostics({
            uri: document.uri,
            diagnostics: [
              {
                code: "HES-CONFIG",
                source: "hesperia",
                message: configurationError,
                severity: DiagnosticSeverity.Error,
                range: {
                  start: document.positionAt(0),
                  end: document.positionAt(document.getText().length),
                },
              },
            ],
          });

          published.add(document.uri);

          for (const uri of published) {
            if (stopped || requested !== revision) return;
            if (uri === document.uri) continue;

            await connection.sendDiagnostics({ uri, diagnostics: [] });

            published.delete(uri);
          }

          return;
        }

        try {
          await writeProjectTypes(
            root,
            new Map([...sources.values()].map(({ filename, source }) => [filename, source])),
            configuration,
          );
        } catch (error) {
          connection.console.warn(error instanceof Error ? error.message : String(error));
        }

        if (stopped || requested !== revision) return;

        let candidate: ServerProject | undefined;

        try {
          const editorSources = new Map(
            [...sources.values()].map(({ filename, source }) => [filename, source]),
          );

          pluginInputs ??=
            configuration &&
            (configuration.plugins?.length ||
              configuration.public !== undefined ||
              hasBuiltinAssetImports(editorSources))
              ? await preparePluginEditor(editorSources, root, configuration)
              : undefined;

          if (stopped || requested !== revision) return;

          const watching = watchPluginInputs(pluginInputs?.watch ?? [], reason === "watch-lost");

          // The worker read new dependencies before they were watched. Confirm once under watch.
          if (
            typescriptConfiguration &&
            !configurationError &&
            watching === "added" &&
            reason === "change"
          ) {
            void refresh("confirm");
            return;
          }

          const checked = await createProject(pluginInputs?.modules ?? [...sources.values()], {
            root,
            ...configuration,
            documentShell: true,
            ...(pluginInputs
              ? {
                  additionalFiles: pluginInputs.additionalFiles,
                  checkingRoots: pluginInputs.checkingRoots,
                  resolution: pluginInputs.resolution,
                }
              : {}),
          });

          candidate = pluginInputs ? pluginServerProject(checked, pluginInputs) : checked;

          if (stopped || requested !== revision) {
            await candidate.dispose();

            candidate = undefined;
            return;
          }

          const outgoingProject = candidate;
          const previous = project;

          project = outgoingProject;

          if (!typescriptConfiguration || !configurationError) {
            lastConfiguration = configuration;
            lastConfigSourceOnly = configSourceOnly;
            lastPluginInputs = typescriptConfiguration ? pluginInputs : undefined;
            lastPluginSources = lastPluginInputs && watching === "ready" ? sources : undefined;
          }

          // A diagnostic on an unchanged asset can depend on an edited importer.
          const fallback = typescriptConfiguration && configurationError !== undefined;
          const saved = watching === "ready" ? lastPluginSources : undefined;
          const matchingSources =
            fallback && saved !== undefined && sameProjectSources(sources, saved);

          // The broken configuration can be open while the application still matches the snapshot.
          const canNavigate =
            !fallback ||
            matchingSources ||
            (saved !== undefined &&
              sameProjectSources(sources, saved, normalize(resolve(root, "hesperia.config.ts"))));

          fallbackSources = fallback ? saved : undefined;
          projectRevision = canNavigate ? requested : undefined;
          candidate = undefined;

          if (previous) {
            try {
              await previous.dispose();
            } catch (error) {
              connection.console.error(error instanceof Error ? error.message : String(error));
            }
          }

          if (stopped || requested !== revision || project !== outgoingProject) return;

          const outgoing = new Map<string, { diagnostics: Diagnostic[]; version?: number }>();

          if (configurationError) {
            const filename = resolve(
              root,
              typescriptConfiguration ? "hesperia.config.ts" : "hesperia.config.json",
            );
            const document =
              (await documentFor(filename)) ??
              TextDocument.create(pathToFileURL(filename).href, "json", 0, "");

            outgoing.set(document.uri, {
              diagnostics: [
                {
                  code: "HES-CONFIG",
                  source: "hesperia",
                  message: configurationError,
                  severity: DiagnosticSeverity.Error,
                  range: {
                    start: document.positionAt(0),
                    end: document.positionAt(document.getText().length),
                  },
                },
              ],
            });
          }

          const moduleDiagnostics = new Set(
            outgoingProject.diagnostics.modules.flatMap((module) => module.diagnostics),
          );

          // Worker diagnostics without a filename still describe the saved source revision.
          const staleWorkerDiagnostics =
            fallback && !matchingSources ? new Set(pluginInputs?.diagnostics) : undefined;

          for (const diagnostic of outgoingProject.diagnostics.diagnostics) {
            if (moduleDiagnostics.has(diagnostic) || staleWorkerDiagnostics?.has(diagnostic))
              continue;

            if (stopped || requested !== revision || project !== outgoingProject) return;

            const message = `Hesperia project diagnostic ${diagnostic.code}: ${diagnostic.message}`;

            if (diagnostic.severity === "error") connection.console.error(message);
            else if (diagnostic.severity === "warning") connection.console.warn(message);
            else connection.console.info(message);
          }

          for (const module of outgoingProject.diagnostics.modules) {
            if (stopped || requested !== revision || project !== outgoingProject) return;

            const filename = resolve(root, module.filename);
            const document = await documentFor(filename);

            if (!document) continue;

            const key = normalize(filename);
            const diagnostics =
              fallback && (!matchingSources || saved?.get(key)?.source !== document.getText())
                ? []
                : module.diagnostics;

            outgoing.set(document.uri, {
              ...(versions.has(key) ? { version: versions.get(key)! } : {}),
              diagnostics: [
                ...(outgoing.get(document.uri)?.diagnostics ?? []),
                ...diagnostics.map((item) => {
                  const end = document.positionAt(document.getText().length);

                  return {
                    code: item.code,
                    source: "hesperia",
                    message: item.span
                      ? item.message
                      : item.message.includes("location unavailable")
                        ? item.message
                        : `${item.message} (Source location unavailable.)`,
                    severity:
                      item.severity === "error"
                        ? DiagnosticSeverity.Error
                        : item.severity === "warning"
                          ? DiagnosticSeverity.Warning
                          : DiagnosticSeverity.Information,
                    range: item.span
                      ? {
                          start: document.positionAt(item.span.start),
                          end: document.positionAt(item.span.end),
                        }
                      : { start: end, end },
                  };
                }),
              ],
            });
          }

          if (stopped || requested !== revision || project !== outgoingProject) return;

          for (const uri of published) {
            if (stopped || requested !== revision || project !== outgoingProject) return;

            if (!outgoing.has(uri)) await connection.sendDiagnostics({ uri, diagnostics: [] });
          }

          for (const [uri, result] of outgoing) {
            if (stopped || requested !== revision || project !== outgoingProject) return;

            await connection.sendDiagnostics({ uri, ...result });

            published.add(uri);
          }

          published = new Set(outgoing.keys());
        } catch (error) {
          await candidate?.dispose();

          throw error;
        }
      })
      .catch((error) => {
        if (!stopped && requested === revision)
          connection.console.error(error instanceof Error ? error.message : String(error));
      });
    await pending;
  }

  function matchesFallback(filename: string, document: TextDocument): boolean {
    return (
      !fallbackSources ||
      !belongs(filename) ||
      fallbackSources.get(normalize(filename))?.source === document.getText()
    );
  }

  async function requestFor(
    params: TextDocumentPositionParams,
  ): Promise<ServerRequest | undefined> {
    while (!stopped) {
      const work = pending;

      await work;

      if (work === pending) break;
    }

    const document = documents.get(params.textDocument.uri);

    if (!document || !params.textDocument.uri.startsWith("file:")) return undefined;

    const filename = fileURLToPath(params.textDocument.uri);

    if (!belongs(filename) || !project || projectRevision !== revision) return undefined;
    if (!matchesFallback(filename, document)) return undefined;

    return {
      document,
      filename,
      offset: document.offsetAt(params.position),
      revision: projectRevision,
      project,
      version: document.version,
    };
  }

  function dispose(): Promise<void> {
    if (disposal) return disposal;

    stopped = true;
    revision++;

    workerAbort?.abort();

    disposal = (async () => {
      await pending;
      const currentProject = project;

      project = undefined;

      for (const watcher of pluginWatchers.values()) watcher.close();

      pluginWatchers.clear();

      if (currentProject) await currentProject.dispose();
    })();
    return disposal;
  }

  connection.onInitialize((params) => {
    const uri = params.workspaceFolders?.[0]?.uri ?? params.rootUri;

    if (uri?.startsWith("file:")) root = fileURLToPath(uri);

    return {
      capabilities: {
        textDocumentSync: TextDocumentSyncKind.Incremental,
        hoverProvider: true,
        completionProvider: { triggerCharacters: [".", ":"] },
        definitionProvider: true,
        documentSymbolProvider: true,
      },
    };
  });

  connection.onInitialized(() => {
    void refresh();
  });

  connection.onHover(async (params) => {
    const request = await requestFor(params);

    if (!request) return null;

    const value = await request.project.hover(request.filename, request.offset);

    if (!current(request) || !value) return null;

    return {
      contents: [
        { language: "typescript", value: value.type },
        ...(value.documentation ? [value.documentation] : []),
      ],
    };
  });

  connection.onCompletion(async (params) => {
    const request = await requestFor(params);

    if (!request) return [];

    const completions = await request.project.completions(request.filename, request.offset);

    if (!current(request)) return [];

    return completions.map(({ replacement, ...item }) => ({
      ...item,
      ...(replacement
        ? {
            textEdit: {
              newText: item.insertText,
              range: {
                start: request.document.positionAt(replacement.start),
                end: request.document.positionAt(replacement.end),
              },
            },
          }
        : {}),
    }));
  });

  connection.onDefinition(async (params) => {
    const request = await requestFor(params);

    if (!request) return [];

    const locations = await request.project.definitions(request.filename, request.offset);

    if (!current(request)) return [];

    const results = await Promise.all(
      locations.map(async (location) => {
        const document = await documentFor(location.filename);

        return document && matchesFallback(location.filename, document)
          ? {
              uri: document.uri,
              range: {
                start: document.positionAt(location.start),
                end: document.positionAt(location.end),
              },
            }
          : undefined;
      }),
    );

    return current(request) ? results.filter((location) => location !== undefined) : [];
  });

  connection.onDocumentSymbol(async (params) => {
    if (!params.textDocument.uri.startsWith("file:")) return [];

    const filename = fileURLToPath(params.textDocument.uri);

    if (!belongs(filename)) return [];

    const document = await documentFor(filename);

    return document ? extractDocumentSymbols(filename, document.getText()) : [];
  });

  connection.onDidChangeWatchedFiles(({ changes }) => {
    for (const { uri } of changes) {
      if (!uri.startsWith("file:") || !lastPluginSources) continue;

      const filename = fileURLToPath(uri);

      if (onlyCapturedConfig(filename)) continue;

      const affected = lastPluginInputs?.watch.some((input) => {
        if (input.kind === "file") return normalize(input.file) === normalize(filename);

        const path = relative(input.dir, filename);

        return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
      });

      if (affected) {
        pluginInputChanged();
        return;
      }
    }

    void refresh();
  });

  documents.onDidChangeContent(() => {
    void refresh();
  });

  documents.onDidClose(() => {
    void refresh();
  });

  connection.onShutdown(dispose);

  connection.onExit(() => {
    void dispose();
  });

  documents.listen(connection);

  connection.listen();
}
