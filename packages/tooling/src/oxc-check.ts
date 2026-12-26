import { createRequire } from "node:module";
import { access, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { PAGE_DECLARATION_MARKER } from "@hesperia/compiler/tooling";
import { readProject, type ProjectDiagnostic } from "./project.ts";
import { isMissingFile, isNonArrayObject } from "./utils.ts";
import type { ProjectLintEngine } from "./configuration.ts";
import { parseEslintOutput, resolveProjectEslint } from "./eslint-check.ts";

const require = createRequire(import.meta.url);
const codeExtensions = new Set([".cjs", ".cts", ".js", ".jsx", ".mjs", ".mts", ".ts", ".tsx"]);
const styleExtensions = new Set([".css"]);
const formatExtensions = new Set([
  ...codeExtensions,
  ".json",
  ".json5",
  ".jsonc",
  ...styleExtensions,
]);

interface OxcProjectFiles {
  readonly lint: readonly string[];
  readonly format: readonly string[];
}

export interface OxcProjectCheck {
  readonly diagnostics: readonly ProjectDiagnostic[];
  readonly failed: boolean;
}

interface ProjectToolsCheck extends OxcProjectCheck {
  readonly eslint?: { readonly version: string; readonly nodeVersion: string };
  readonly oxlint?: string;
  readonly oxfmt?: string;
}

type CheckTool = ProjectLintEngine | "oxfmt";

interface ToolOutput {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly report?: string;
}

type ToolBatchResult =
  | { readonly files: readonly string[]; readonly output: ToolOutput }
  | { readonly files: readonly string[]; readonly error: unknown };

const maxWindowsCommandLineLength = 30_000;

function isExcluded(filename: string): boolean {
  return filename
    .split(/[\\/]/u)
    .some((part) => part.toLowerCase() === "node_modules" || part.toLowerCase() === ".hesperia");
}

function normalized(filename: string): string {
  const path = resolve(filename).replaceAll("\\", "/");

  return process.platform === "win32" ? path.toLowerCase() : path;
}

function toolDiagnostic(root: string, tool: CheckTool, message: string): ProjectDiagnostic {
  return {
    filename: root,
    code: tool.toUpperCase(),
    severity: "error",
    message: `${tool} failed: ${message.trim() || "unknown tool failure"}`,
  };
}

function nativeEslintWarning(root: string, stderr: string): ProjectDiagnostic {
  return { filename: root, code: "ESLINT", severity: "warning", message: stderr };
}

function eslintFailed(output: ToolOutput): boolean {
  return output.code !== 0 && output.code !== 1;
}

function readEslintReport(root: string, output: ToolOutput): ProjectDiagnostic[] {
  if (output.report === undefined) throw new Error("ESLint did not write its JSON report");

  return parseEslintOutput(root, output.report);
}

function eslintFixCompletionDiagnostic(
  root: string,
  output: ToolOutput,
): ProjectDiagnostic | undefined {
  try {
    const diagnostics = readEslintReport(root, output);

    if (output.code === 1 && !diagnostics.some((item) => item.severity === "error"))
      return toolDiagnostic(root, "eslint", "The fix CLI exited 1 without an error diagnostic");
  } catch (error) {
    return toolDiagnostic(root, "eslint", error instanceof Error ? error.message : String(error));
  }
}

function eslintCheckDiagnostics(root: string, output: ToolOutput): ProjectDiagnostic[] {
  const native = output.stderr.trim();
  const failed = eslintFailed(output);
  let diagnostics: ProjectDiagnostic[];

  try {
    diagnostics = readEslintReport(root, output);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);

    return [
      toolDiagnostic(
        root,
        "eslint",
        native || (failed ? output.stdout.trim() || `exit ${output.code}` : detail),
      ),
    ];
  }

  if (failed) {
    diagnostics.push(toolDiagnostic(root, "eslint", native || `exit ${output.code}`));
  } else {
    if (native) diagnostics.push(nativeEslintWarning(root, native));

    if (output.code === 1 && !diagnostics.some((item) => item.severity === "error"))
      diagnostics.push(
        toolDiagnostic(root, "eslint", "The CLI exited 1 without an error diagnostic"),
      );
  }

  return diagnostics;
}

function isConfigurationFile(name: string): boolean {
  return (
    name === "app.config.ts" ||
    name === "hesperia.config.ts" ||
    name === "hesperia.config.json" ||
    name === "package.json" ||
    name === "jsconfig.json" ||
    /^tsconfig(?:\..+)?\.jsonc?$/iu.test(name) ||
    /^\.?oxlintrc(?:\..+)?$/iu.test(name) ||
    /^oxlint\.config\..+$/iu.test(name) ||
    /^\.?oxfmtrc(?:\..+)?$/iu.test(name) ||
    /^oxfmt\.config\..+$/iu.test(name)
  );
}

function skipCssComment(source: string, start: number): number {
  const end = source.indexOf("*/", start + 2);

  return end < 0 ? source.length : end + 2;
}

function skipCssString(source: string, start: number): number {
  const quote = source[start];

  for (let index = start + 1; index < source.length; index += 1) {
    const character = source[index]!;

    if (character === "\\") {
      index += 1;
    } else if (character === quote) {
      return index + 1;
    } else if (character === "\n" || character === "\r" || character === "\f") {
      return index;
    }
  }

  return source.length;
}

function cssImportRequests(source: string): string[] {
  const pattern =
    /^@import\s+(?:url\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s]+))\s*\)|"([^"]+)"|'([^']+)')/iu;
  const requests: string[] = [];
  let index = 0;
  let blockDepth = 0;

  while (index < source.length) {
    if (source.startsWith("/*", index)) {
      index = skipCssComment(source, index);
      continue;
    }

    const character = source[index]!;

    if (character === "'" || character === '"') {
      index = skipCssString(source, index);
      continue;
    }

    if (character === "{") blockDepth += 1;
    else if (character === "}") blockDepth = Math.max(0, blockDepth - 1);

    if (
      blockDepth === 0 &&
      source.slice(index, index + "@import".length).toLowerCase() === "@import" &&
      !/[-_a-z\d]/iu.test(source[index + "@import".length] ?? "")
    ) {
      const imported = pattern.exec(source.slice(index));
      const request =
        imported?.[1] ?? imported?.[2] ?? imported?.[3] ?? imported?.[4] ?? imported?.[5];

      if (request) requests.push(request);

      index += imported?.[0].length ?? "@import".length;
    } else {
      index += 1;
    }
  }

  return requests;
}

/** Collect authored compiler inputs and their local imports without scanning generated folders. */
async function collectOxcProjectFiles(
  root: string,
  sources: ReadonlyMap<string, string>,
): Promise<OxcProjectFiles> {
  root = resolve(root);
  const lint = new Map<string, string>();
  const format = new Map<string, string>();
  const scanned = new Set<string>();
  const pending: Array<{ filename: string; source: string }> = [];
  const transpiler = new Bun.Transpiler({ loader: "tsx" });

  function isGeneratedPageTypes(filename: string, source: string): boolean {
    return (
      normalized(filename) === normalized(resolve(root, "hesperia.d.ts")) &&
      source.startsWith(PAGE_DECLARATION_MARKER)
    );
  }

  function addCode(filename: string, source?: string): void {
    const path = resolve(filename);

    if (isExcluded(path) || !codeExtensions.has(extname(path).toLowerCase())) return;

    if (source !== undefined && isGeneratedPageTypes(path, source)) return;

    const key = normalized(path);

    lint.set(key, path);

    format.set(key, path);

    if (source !== undefined && !scanned.has(key)) {
      scanned.add(key);

      pending.push({ filename: path, source });
    }
  }

  async function addStyle(filename: string): Promise<void> {
    const path = resolve(filename);

    if (isExcluded(path) || !styleExtensions.has(extname(path).toLowerCase())) return;

    const key = normalized(path);

    if (format.has(key)) return;

    format.set(key, path);

    let source: string;

    try {
      source = await readFile(path, "utf8");
    } catch {
      return;
    }

    for (const request of cssImportRequests(source)) {
      if (!request || (!request.startsWith(".") && !request.startsWith("/"))) continue;

      try {
        const dependency = Bun.resolveSync(request, dirname(path));

        await addStyle(dependency);
      } catch {
        // The Hesperia build reports unresolved CSS imports with authored locations.
      }
    }
  }

  async function addDiscovered(filename: string): Promise<void> {
    const path = resolve(filename);

    if (isExcluded(path)) return;

    const extension = extname(path).toLowerCase();

    if (codeExtensions.has(extension)) {
      const key = normalized(path);

      if (!lint.has(key)) {
        try {
          const source = await readFile(path, "utf8");

          addCode(path, source);
        } catch {
          // Unresolved or unreadable project imports remain the compiler's diagnostic.
        }
      }
    } else if (styleExtensions.has(extension)) await addStyle(path);
    else if (formatExtensions.has(extension)) format.set(normalized(path), path);
  }

  for (const [filename, source] of sources) addCode(filename, source);

  async function visitSourceDirectory(directory: string): Promise<void> {
    let entries;

    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (isMissingFile(error)) return;

      throw error;
    }

    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      const filename = resolve(directory, entry.name);

      if (entry.isDirectory()) {
        if (!isExcluded(filename)) await visitSourceDirectory(filename);
      } else if (entry.isFile()) {
        const extension = extname(entry.name).toLowerCase();

        if (codeExtensions.has(extension)) {
          try {
            addCode(filename, await readFile(filename, "utf8"));
          } catch {
            // The compiler reports unreadable sources through its normal project pass.
          }
        } else if (styleExtensions.has(extension)) await addStyle(filename);
      }
    }
  }

  await visitSourceDirectory(resolve(root, "src"));

  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isFile() || !isConfigurationFile(entry.name)) continue;

    const filename = resolve(root, entry.name);

    if (isExcluded(filename)) continue;

    const extension = extname(filename).toLowerCase();

    if (!formatExtensions.has(extension)) continue;

    format.set(normalized(filename), filename);

    if (codeExtensions.has(extension)) {
      try {
        addCode(filename, await readFile(filename, "utf8"));
      } catch {
        // The project configuration loader reports unreadable configuration files.
      }
    }
  }

  for (let index = 0; index < pending.length; index += 1) {
    const { filename, source } = pending[index]!;
    let requests: ReturnType<typeof transpiler.scanImports>;

    try {
      requests = transpiler.scanImports(source);
    } catch {
      continue;
    }

    for (const request of requests) {
      if (!request.path.startsWith(".")) continue;

      try {
        await addDiscovered(Bun.resolveSync(request.path, dirname(filename)));
      } catch {
        // Package imports, unresolved modules, and compiler-managed inputs are handled elsewhere.
      }
    }
  }

  return {
    lint: [...lint.values()].sort((left, right) => left.localeCompare(right)),
    format: [...format.values()].sort((left, right) => left.localeCompare(right)),
  };
}

async function resolveOxc(tool: "oxlint" | "oxfmt"): Promise<{ binary: string; version: string }> {
  const entry = require.resolve(tool);
  const packageRoot = dirname(dirname(entry));
  const binary = resolve(packageRoot, "bin", tool);
  const manifest: unknown = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));

  if (
    !isNonArrayObject(manifest) ||
    manifest.name !== tool ||
    typeof manifest.version !== "string" ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.test(manifest.version) ||
    !isNonArrayObject(manifest.bin) ||
    typeof manifest.bin[tool] !== "string" ||
    isAbsolute(manifest.bin[tool]) ||
    resolve(packageRoot, manifest.bin[tool]) !== binary
  )
    throw new TypeError(`Invalid ${tool} manifest at ${join(packageRoot, "package.json")}`);

  return { binary, version: manifest.version };
}

async function runTool(
  root: string,
  command: readonly string[],
  args: readonly string[],
): Promise<ToolOutput> {
  const directory = await mkdtemp(join(tmpdir(), "hesperia-oxc-output-"));

  try {
    const stdoutFile = Bun.file(join(directory, "stdout"));
    const stderrFile = Bun.file(join(directory, "stderr"));

    // Capture native tool output in files so large reports survive process exit.
    const child = Bun.spawn([...command, ...args], {
      cwd: root,
      stdout: stdoutFile,
      stderr: stderrFile,
    });
    const code = await child.exited;
    const [stdout, stderr] = await Promise.all([stdoutFile.text(), stderrFile.text()]);

    return { code, stdout, stderr };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function estimateWindowsArgumentLength(argument: string): number {
  return argument.length * 2 + 3;
}

function splitToolFileBatches(
  commandPrefix: readonly string[],
  files: readonly string[],
): string[][] {
  if (!files.length) return [];

  if (process.platform !== "win32") return [[...files]];

  const prefixLength = commandPrefix.reduce(
    (length, argument) => length + estimateWindowsArgumentLength(argument),
    1,
  );
  const batches: string[][] = [];
  let batch: string[] = [];
  let commandLength = prefixLength;

  for (const filename of files) {
    const argumentLength = estimateWindowsArgumentLength(filename);

    if (batch.length && commandLength + argumentLength > maxWindowsCommandLineLength) {
      batches.push(batch);

      batch = [];
      commandLength = prefixLength;
    }

    batch.push(filename);

    commandLength += argumentLength;
  }

  if (batch.length) batches.push(batch);

  return batches;
}

async function runToolBatches(
  root: string,
  command: readonly string[],
  args: readonly string[],
  files: readonly string[],
  reportPath?: string,
): Promise<ToolBatchResult[]> {
  const batches = splitToolFileBatches([...command, ...args], files);
  const results: ToolBatchResult[] = [];

  for (const batch of batches) {
    try {
      if (reportPath) await rm(reportPath, { force: true });

      const output = await runTool(root, command, [...args, ...batch]);
      const reportFile = reportPath ? Bun.file(reportPath) : undefined;
      const report =
        reportFile && (await reportFile.exists()) ? await reportFile.text() : undefined;

      results.push({ files: batch, output: report === undefined ? output : { ...output, report } });
    } catch (error) {
      results.push({ files: batch, error });
    }
  }

  return results;
}

function parseOxlint(root: string, output: ToolOutput): ProjectDiagnostic[] {
  let value: {
    diagnostics?: readonly {
      code?: string;
      filename?: string;
      help?: string;
      labels?: readonly { span?: { offset?: number; length?: number } }[];
      message?: string;
      severity?: string;
    }[];
  };

  try {
    value = JSON.parse(output.stdout) as typeof value;
  } catch {
    if (output.code === 1 && /no files found to lint/iu.test(`${output.stdout}\n${output.stderr}`))
      return [];

    throw new Error(output.stderr.trim() || output.stdout.trim() || `exit ${output.code}`);
  }

  return (value.diagnostics ?? []).map((item) => {
    const sourceSpan = item.labels?.find((label) => label.span)?.span;
    const start = sourceSpan?.offset;
    const length = sourceSpan?.length;
    const filename = item.filename ? resolve(root, item.filename) : resolve(root, ".");

    return {
      filename,
      code: item.code ?? "OXLINT",
      severity:
        item.severity === "warning" ? "warning" : item.severity === "advice" ? "info" : "error",
      message: item.help
        ? `${item.message ?? "Lint issue"} ${item.help}`
        : (item.message ?? "Lint issue"),
      ...(start !== undefined && length !== undefined
        ? { span: { start, end: start + length } }
        : {}),
    };
  });
}

function parseOxfmt(
  root: string,
  files: readonly string[],
  output: ToolOutput,
): ProjectDiagnostic[] {
  if (output.code === 0) return [];

  const changedPaths = new Set<string>();

  for (const line of output.stdout.split(/\r?\n/u)) {
    const listed = line.trim().replace(/^(?:would format|would reformat|formatted):\s*/iu, "");

    if (!listed) continue;

    changedPaths.add(normalized(isAbsolute(listed) ? listed : resolve(root, listed)));
  }

  const changed = files.filter((filename) => changedPaths.has(normalized(filename)));

  if (changed.length)
    return changed.map((filename) => ({
      filename,
      code: "OXFMT",
      severity: "error",
      message: "File is not formatted.",
    }));

  if (
    /expected at least one target file|all matched files may have been excluded by ignore rules/iu.test(
      `${output.stdout}\n${output.stderr}`,
    )
  )
    return [];

  return [toolDiagnostic(root, "oxfmt", output.stderr || output.stdout || `exit ${output.code}`)];
}

function oxfmtArguments(mode: "check" | "fix"): string[] {
  return mode === "check" ? ["--list-different"] : ["--write"];
}

async function oxlintArguments(root: string, fix: boolean): Promise<string[]> {
  const args = [...(fix ? ["--fix"] : []), "--format=json"];

  try {
    const ignorePath = join(root, ".eslintignore");

    await access(ignorePath);

    args.push(`--ignore-path=${ignorePath}`);
  } catch {
    // Oxlint's normal project config still supplies its own ignore rules.
  }

  return args;
}

/** Run the configured lint engine and Oxfmt, including their ordinary fix and recheck. */
export async function checkProjectTools(
  root: string,
  sources: ReadonlyMap<string, string>,
  options: { readonly engine: ProjectLintEngine | undefined; readonly fix?: boolean },
): Promise<ProjectToolsCheck> {
  root = resolve(root);
  let files = await collectOxcProjectFiles(root, sources);
  const diagnostics: ProjectDiagnostic[] = [];
  let failed = false;
  let eslint: Awaited<ReturnType<typeof resolveProjectEslint>> | undefined;
  const lintTool = options.engine === "eslint" ? "eslint" : "oxlint";
  const resolvedOxc = new Map<"oxlint" | "oxfmt", ReturnType<typeof resolveOxc>>();
  const usedOxc = new Map<"oxlint" | "oxfmt", string>();

  const runOxcBatches = async (
    tool: "oxlint" | "oxfmt",
    args: readonly string[],
    paths: readonly string[],
  ): Promise<ToolBatchResult[]> => {
    let resolved = resolvedOxc.get(tool);

    if (!resolved) {
      resolved = resolveOxc(tool);
      resolvedOxc.set(tool, resolved);
    }

    const { binary, version } = await resolved;
    const results = await runToolBatches(root, [process.execPath, binary], args, paths);

    if (results.some((result) => "output" in result)) usedOxc.set(tool, version);

    return results;
  };

  if (options.engine === "eslint") {
    try {
      eslint = await resolveProjectEslint(root);
    } catch (error) {
      diagnostics.push(
        toolDiagnostic(root, "eslint", error instanceof Error ? error.message : String(error)),
      );

      failed = true;
    }
  }

  const runLint = async (
    lintFiles: readonly string[],
    fix: boolean,
  ): Promise<ToolBatchResult[]> => {
    if (!lintFiles.length) return [];

    if (eslint) {
      const command = [eslint.node, eslint.bin];

      const directory = await mkdtemp(resolve(tmpdir(), "hesperia-eslint-report-"));

      try {
        const reportPath = join(directory, "report.json");
        const args = [
          ...(fix ? ["--fix"] : []),
          "--format",
          "json",
          "--output-file",
          reportPath,
          "--",
        ];

        return await runToolBatches(root, command, args, lintFiles, reportPath);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }

    return options.engine === "oxlint"
      ? runOxcBatches("oxlint", await oxlintArguments(root, fix), lintFiles)
      : [];
  };

  if (options.fix) {
    const formatPaths = files.format;
    const lintPaths = files.lint;
    const fixTools = [
      {
        tool: lintTool,
        run: () => runLint(lintPaths, true),
        files: lintPaths,
      },
      {
        tool: "oxfmt" as const,
        run: () => runOxcBatches("oxfmt", oxfmtArguments("fix"), formatPaths),
        files: formatPaths,
      },
    ] as const;

    for (const { tool, run, files: toolFiles } of fixTools) {
      if (!toolFiles.length) continue;

      try {
        const batches = await run();

        for (const result of batches) {
          if ("error" in result) {
            diagnostics.push(
              toolDiagnostic(
                root,
                tool,
                result.error instanceof Error ? result.error.message : String(result.error),
              ),
            );

            failed = true;
            continue;
          }

          const output = result.output;
          const failedToFix =
            tool === "eslint"
              ? eslintFailed(output)
              : output.code > 1 &&
                !/expected at least one target file|all matched files may have been excluded by ignore rules|no files found to lint/iu.test(
                  `${output.stdout}\n${output.stderr}`,
                );

          if (failedToFix) {
            diagnostics.push(
              toolDiagnostic(root, tool, output.stderr || output.stdout || `exit ${output.code}`),
            );

            failed = true;
          } else if (tool === "eslint") {
            const native = output.stderr.trim();

            if (native) diagnostics.push(nativeEslintWarning(root, native));

            const incomplete = eslintFixCompletionDiagnostic(root, output);

            if (incomplete) {
              diagnostics.push(incomplete);
              failed = true;
            }
          }
        }
      } catch (error) {
        diagnostics.push(
          toolDiagnostic(root, tool, error instanceof Error ? error.message : String(error)),
        );

        failed = true;
      }
    }

    // Fixes may change import edges, so the final pass uses the new project snapshot.
    files = await collectOxcProjectFiles(root, await readProject(root));
  }

  const [lint, format] = await Promise.allSettled([
    runLint(files.lint, false),
    files.format.length
      ? runOxcBatches("oxfmt", oxfmtArguments("check"), files.format)
      : Promise.resolve([] as ToolBatchResult[]),
  ]);

  if (lint.status === "rejected") {
    diagnostics.push(
      toolDiagnostic(
        root,
        lintTool,
        lint.reason instanceof Error ? lint.reason.message : String(lint.reason),
      ),
    );

    failed = true;
  } else {
    for (const result of lint.value) {
      if ("error" in result) {
        diagnostics.push(
          toolDiagnostic(
            root,
            lintTool,
            result.error instanceof Error ? result.error.message : String(result.error),
          ),
        );

        failed = true;
        continue;
      }

      try {
        const output = result.output;

        if (lintTool === "eslint") {
          diagnostics.push(...eslintCheckDiagnostics(root, output));

          failed ||= output.code !== 0;
        } else {
          diagnostics.push(...parseOxlint(root, output));

          if (output.code !== 0 && !/no files found to lint/iu.test(output.stdout)) failed = true;
        }
      } catch (error) {
        diagnostics.push(
          toolDiagnostic(root, lintTool, error instanceof Error ? error.message : String(error)),
        );

        failed = true;
      }
    }
  }

  if (format.status === "rejected") {
    diagnostics.push(
      toolDiagnostic(
        root,
        "oxfmt",
        format.reason instanceof Error ? format.reason.message : String(format.reason),
      ),
    );

    failed = true;
  } else {
    for (const result of format.value) {
      if ("error" in result) {
        diagnostics.push(
          toolDiagnostic(
            root,
            "oxfmt",
            result.error instanceof Error ? result.error.message : String(result.error),
          ),
        );

        failed = true;
        continue;
      }

      const formatDiagnostics = parseOxfmt(root, result.files, result.output);

      diagnostics.push(...formatDiagnostics);

      if (result.output.code !== 0 && !formatDiagnostics.length) {
        if (
          !/expected at least one target file|all matched files may have been excluded by ignore rules/iu.test(
            `${result.output.stdout}\n${result.output.stderr}`,
          )
        )
          failed = true;
      }
    }
  }

  if (diagnostics.some((item) => item.severity === "error")) failed = true;

  return {
    diagnostics,
    failed,
    ...(eslint ? { eslint: { version: eslint.version, nodeVersion: eslint.nodeVersion } } : {}),
    ...(usedOxc.has("oxlint") ? { oxlint: usedOxc.get("oxlint")! } : {}),
    ...(usedOxc.has("oxfmt") ? { oxfmt: usedOxc.get("oxfmt")! } : {}),
  };
}

/** Run the default Oxc checks for callers that supply their own sources. */
export function checkOxcProject(
  root: string,
  sources: ReadonlyMap<string, string>,
  options: { readonly fix?: boolean } = {},
): Promise<OxcProjectCheck> {
  return checkProjectTools(root, sources, { ...options, engine: "oxlint" });
}
