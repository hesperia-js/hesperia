import { readFile, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ProjectDiagnostic } from "./project.ts";
import { isNonArrayObject } from "./utils.ts";

interface EslintInstallation {
  readonly node: string;
  readonly bin: string;
  readonly nodeVersion: string;
  readonly version: string;
}

async function readManifest(filename: string): Promise<Record<string, unknown>> {
  const data: unknown = JSON.parse(await readFile(filename, "utf8"));

  if (!isNonArrayObject(data)) throw new TypeError(`Expected a package manifest at ${filename}`);

  return data;
}

function declaresEslint(manifest: Record<string, unknown>): boolean {
  return ["dependencies", "devDependencies", "optionalDependencies"].some((name) => {
    const dependencies = manifest[name];

    return (
      isNonArrayObject(dependencies) &&
      Object.hasOwn(dependencies, "eslint") &&
      typeof dependencies.eslint === "string" &&
      dependencies.eslint.length > 0
    );
  });
}

async function toolVersion(root: string, command: readonly string[]): Promise<string> {
  const child = Bun.spawn([...command, "--version"], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  if (code !== 0)
    throw new Error(
      `${command[command.length - 1]} --version failed: ${stderr.trim() || stdout.trim() || `exit ${code}`}`,
    );

  return stdout.trim();
}

export async function resolveProjectEslint(root: string): Promise<EslintInstallation> {
  const appManifest = join(root, "package.json");

  if (!declaresEslint(await readManifest(appManifest)))
    throw new Error(
      `Declare eslint as a dependency in ${appManifest} and install the project dependencies`,
    );

  const requireFromProject = createRequire(appManifest);
  let manifestPath: string;

  try {
    manifestPath = await realpath(requireFromProject.resolve("eslint/package.json"));
  } catch (cause) {
    throw new Error(`Install eslint in ${root} to use the selected lint engine`, { cause });
  }

  const manifest = await readManifest(manifestPath);
  const version = manifest.version;
  const binEntry = isNonArrayObject(manifest.bin) ? manifest.bin.eslint : manifest.bin;
  const nodeRange = isNonArrayObject(manifest.engines) ? manifest.engines.node : undefined;

  if (
    manifest.name !== "eslint" ||
    typeof version !== "string" ||
    typeof binEntry !== "string" ||
    !binEntry.length ||
    isAbsolute(binEntry) ||
    typeof nodeRange !== "string" ||
    !nodeRange.length
  )
    throw new TypeError(`Invalid eslint manifest at ${manifestPath}`);

  const packageRoot = dirname(manifestPath);
  const bin = await realpath(resolve(packageRoot, binEntry));
  const relativeBin = relative(packageRoot, bin);

  if (
    !relativeBin ||
    relativeBin === ".." ||
    relativeBin.startsWith(`..${sep}`) ||
    isAbsolute(relativeBin) ||
    !(await stat(bin)).isFile()
  )
    throw new Error(`The declared eslint CLI must be a file inside ${packageRoot}`);

  const nodePath = Bun.which("node");

  if (!nodePath) throw new Error(`Install Node.js ${nodeRange} and make node available on PATH`);

  const node = await realpath(nodePath);
  const nodeVersion = await toolVersion(root, [node]);

  if (!Bun.semver.satisfies(nodeVersion.replace(/^v/u, ""), nodeRange))
    throw new Error(
      `ESLint ${version} requires Node.js ${nodeRange}; ${node} reports ${nodeVersion}`,
    );

  const cliVersion = await toolVersion(root, [node, bin]);

  if (cliVersion !== `v${version}`)
    throw new Error(`The eslint CLI at ${bin} reports ${cliVersion}; expected v${version}`);

  return { node, bin, nodeVersion, version };
}

export function parseEslintOutput(root: string, stdout: string): ProjectDiagnostic[] {
  const files: unknown = JSON.parse(stdout);

  if (!Array.isArray(files)) throw new TypeError("Expected ESLint JSON file results");

  const diagnostics: ProjectDiagnostic[] = [];

  for (const file of files as unknown[]) {
    if (
      !isNonArrayObject(file) ||
      typeof file.filePath !== "string" ||
      !file.filePath.length ||
      !Array.isArray(file.messages)
    )
      throw new TypeError("Invalid ESLint JSON file result");

    const filename = resolve(root, file.filePath);

    for (const issue of file.messages as unknown[]) {
      if (
        !isNonArrayObject(issue) ||
        typeof issue.message !== "string" ||
        (issue.ruleId !== null && typeof issue.ruleId !== "string") ||
        (issue.severity !== 1 && issue.severity !== 2)
      )
        throw new TypeError("Invalid ESLint JSON diagnostic");

      const position =
        typeof issue.line === "number" && typeof issue.column === "number"
          ? `${issue.line}:${issue.column}: `
          : "";

      diagnostics.push({
        filename,
        code: issue.ruleId ?? "ESLINT",
        severity: issue.severity === 1 ? "warning" : "error",
        message: position + issue.message,
      });
    }
  }

  return diagnostics;
}
