import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

// Temporary until the reviewed Aeolia package is available through the registry.
export const previewLocator = "./.hesperia/aeolia-25c56987/aeolia.tgz";
export const previewIntegrity =
  "sha512-1EGH+3kLr1L9POctTiaOcnEAf68xLz+UAiVAR0fUGhJL/8paxD1+JJi0XmmKgi8JT6yQ/8AEpkOgMnVcqHXRIw==";

export async function previewArchive(workspace: string, version: string): Promise<string> {
  assert.equal(version, "1.0.0-alpha.2");
  const filename = resolve(workspace, previewLocator);
  const bytes = await readFile(filename);

  assert.equal("sha512-" + createHash("sha512").update(bytes).digest("base64"), previewIntegrity);

  return filename.replaceAll("\\", "/");
}

export async function verifyPreviewInstall(project: string): Promise<void> {
  const modules = await realpath(join(project, "node_modules"));
  const sdk = await realpath(join(modules, "aeolia"));
  const path = relative(modules, sdk);

  assert.ok(path && path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path));
  const files: [string, string][] = [];

  async function visit(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const name = join(directory, entry.name);

      if (entry.isDirectory()) {
        await visit(name);
        continue;
      }

      assert.ok(entry.isFile(), name);
      if (directory === sdk && entry.name === ".bun-tag") continue;
      files.push([
        relative(sdk, name).replaceAll("\\", "/"),
        createHash("sha256")
          .update(await readFile(name))
          .digest("hex"),
      ]);
    }
  }

  await visit(sdk);
  files.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  assert.equal(files.length, 64);
  assert.equal(
    createHash("sha256").update(JSON.stringify(files)).digest("hex"),
    "4ea5bb098e7390f635ca03d9cc7d9da6247d505a6a57852601c4feb4eed75b6d",
    "Installed Aeolia files differ from the pinned SDK",
  );
}

if (import.meta.main) {
  const workspace = resolve(import.meta.dir, "../..");

  await previewArchive(workspace, "1.0.0-alpha.2");
  if (process.argv.includes("--installed")) await verifyPreviewInstall(workspace);
}
