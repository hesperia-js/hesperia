import { verifyPreviewInstall } from "../../scripts/ci/aeolia-preview.ts";
import { expect } from "bun:test";
import { readdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { readAeoliaInstallSource } from "./package-manifest.ts";
import { suppliedReleaseArchive } from "./release-candidate.ts";

export const packageRoot = resolve(
  process.env.HESPERIA_PACKAGE_TEST_ROOT ?? resolve(import.meta.dir, "../.."),
);

export interface CommandResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

export async function expectFileDiagnostic(
  stderr: string,
  filename: string,
  diagnostic: string,
): Promise<void> {
  const suffix = `: ${diagnostic}`;
  const reportedPaths = stderr
    .split(/\r?\n/u)
    .filter((line) => line.endsWith(suffix))
    .map((line) => line.slice(0, -suffix.length));
  const reportedFiles = await Promise.all(reportedPaths.map((path) => realpath(path)));

  expect(reportedFiles).toContain(await realpath(filename));
}

export async function runResult(cwd: string, ...args: string[]): Promise<CommandResult> {
  const child = Bun.spawn([process.execPath, ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });

  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  return { status, stdout, stderr };
}

export async function run(cwd: string, ...args: string[]): Promise<string> {
  const result = await runResult(cwd, ...args);

  if (result.status !== 0)
    throw new Error(
      `${args.join(" ")} failed (${result.status})\n${result.stdout}\n${result.stderr}`,
    );

  if (args[0] === "install") await verifyPreviewInstall(cwd);

  return result.stdout;
}

export async function pack(workspace: string, root: string): Promise<string> {
  const supplied = await suppliedReleaseArchive(root);

  if (supplied) return supplied;

  const before = new Set(await readdir(workspace));

  await run(root, "pm", "pack", "--destination", workspace, "--ignore-scripts", "--quiet");

  const [name] = (await readdir(workspace)).filter(
    (item) => item.endsWith(".tgz") && !before.has(item),
  );

  if (!name) throw new Error(`Packing ${root} produced no new tarball`);

  return join(workspace, name).replaceAll("\\", "/");
}

export async function resolveInstalledCheckDependencies(workspace: string) {
  const tarballs = {
    hesperia: await pack(workspace, resolve(packageRoot, "packages/hesperia")),
    compiler: await pack(workspace, resolve(packageRoot, "packages/compiler")),
    hosting: await pack(workspace, resolve(packageRoot, "packages/hosting")),
    languageServer: await pack(workspace, resolve(packageRoot, "packages/language-server")),
    postcss: await pack(workspace, resolve(packageRoot, "packages/postcss")),
    stylex: await pack(workspace, resolve(packageRoot, "packages/stylex")),
    tailwind: await pack(workspace, resolve(packageRoot, "packages/tailwind")),
    tooling: await pack(workspace, resolve(packageRoot, "packages/tooling")),
    creator: await pack(workspace, resolve(packageRoot, "packages/create-hesperia")),
  };

  return {
    aeolia: await readAeoliaInstallSource(packageRoot),
    hesperia: tarballs.hesperia,
    "@hesperia/compiler": tarballs.compiler,
    "@hesperia/hosting": tarballs.hosting,
    "@hesperia/language-server": tarballs.languageServer,
    "@hesperia/postcss": tarballs.postcss,
    "@hesperia/stylex": tarballs.stylex,
    "@hesperia/tailwind": tarballs.tailwind,
    "@hesperia/tooling": tarballs.tooling,
    "create-hesperia": tarballs.creator,
    postcss: "8.5.28",
    "@stylexjs/stylex": "0.19.1",
  };
}
