import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  editorLanguageServerCliLoadsFile,
  editorLanguageServerCliPaths,
  readEditorCoverageConfig,
  splitEditorOwnerCoverage,
  writeEditorOwnerCaptureError,
  writeEditorOwnerExit,
  writeEditorOwnerSupportCoverage,
  writeEditorOwnerStart,
} from "./coverage-editor-process.ts";

const config = readEditorCoverageConfig();
const role = process.env.HESPERIA_EDITOR_COVERAGE_ROLE;

if (role !== "language-server")
  throw new Error("Editor coverage preload ran outside the server owner");

const outputs = new Map(
  config.outputs.map((output) => [canonicalPath(output.originalPath), output] as const),
);

if (outputs.size === 0)
  throw new Error("Editor language-server instrumented module graph is empty");

const cliPaths = editorLanguageServerCliPaths(config.repoPath);
const observedCliPaths = new Set(
  [
    cliPaths.entry,
    cliPaths.default.main,
    cliPaths.default.server,
    cliPaths.development.main,
    cliPaths.development.server,
  ].map(canonicalPath),
);
const cliLoads = new Map<
  string,
  { readonly originalPath: string; readonly compiledPath: string; readonly sha256: string }
>();

const exactPaths = [...outputs.values()].map((output) => output.originalPath);
const escaped = exactPaths.map((path) => path.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
const filter = new RegExp(`^(?:${escaped.join("|")})$`, process.platform === "win32" ? "iu" : "u");

Bun.plugin({
  name: "hesperia-editor-language-server-coverage",

  setup(build) {
    build.onLoad({ filter }, ({ path }) => {
      const key = canonicalPath(path);
      const output = outputs.get(key);

      if (!output)
        throw new Error(`Editor coverage matched an unknown language-server module: ${path}`);

      const contents = readFileSync(output.compiledPath, "utf8");

      if (observedCliPaths.has(key)) {
        const sha256 = createHash("sha256").update(contents).digest("hex");
        const previous = cliLoads.get(key);

        if (previous && previous.sha256 !== sha256)
          throw new Error(`Editor language-server module changed between loads: ${path}`);

        cliLoads.set(key, { originalPath: path, compiledPath: output.compiledPath, sha256 });
      }

      return { contents, loader: "js" };
    });
  },
});

const start = writeEditorOwnerStart(config, "language-server");

process.once("exit", (exitCode) => {
  try {
    const raw = Reflect.get(globalThis, "__hesperiaCoverage__") as
      | Record<string, Record<string, unknown>>
      | undefined;
    const { packageCoverage, supportCoverage } = splitEditorOwnerCoverage(
      config,
      "language-server",
      raw ?? {},
    );

    if (exitCode === 0 && config.verificationControl === undefined) {
      writeFileSync(
        join(config.outputDirectory, editorLanguageServerCliLoadsFile),
        JSON.stringify({
          format: "hesperia-editor-language-server-cli-loads",
          version: 1,
          runId: start.runId,
          populationFingerprint: start.populationFingerprint,
          ownerId: start.ownerId,
          pid: start.pid,
          ppid: start.ppid,
          startedAt: start.startedAt,
          loads: [...cliLoads.values()],
        }),
        { flag: "wx" },
      );
    }

    writeEditorOwnerExit(config, start, exitCode, packageCoverage);

    writeEditorOwnerSupportCoverage(config, start, supportCoverage);
  } catch (error) {
    try {
      writeEditorOwnerCaptureError(config, start, error);
    } catch {}
  }
});

function canonicalPath(path: string): string {
  const absolute = resolve(path);

  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}
