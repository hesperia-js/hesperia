import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { readReleaseCandidate } from "../../scripts/ci/release-candidate.ts";

/** Validate all supplied archives once per consumer. Invalid candidates never fall back to packing. */
export async function suppliedReleaseArchives(
  packageRoots: readonly string[],
): Promise<ReadonlyMap<string, string> | undefined> {
  const directory = process.env.HESPERIA_RELEASE_CANDIDATE_DIR;

  if (!directory) return undefined;

  const candidate = await readReleaseCandidate(directory);
  const archives = new Map<string, string>();

  for (const root of packageRoots) {
    const source = JSON.parse(await readFile(resolve(root, "package.json"), "utf8")) as {
      name: string;
      version: string;
    };
    const package_ = candidate.packages.find((entry) => entry.name === source.name);

    assert.ok(package_, `Candidate is missing ${source.name}`);
    assert.equal(
      package_.version,
      source.version,
      "Candidate archive version differs from the package fixture",
    );

    archives.set(root, resolve(directory, package_.file).replaceAll("\\", "/"));
  }

  return archives;
}

type PackageInput = string | { readonly root: string; readonly builtFile: string };

function packageInput(entry: PackageInput) {
  return typeof entry === "string" ? { root: entry, builtFile: undefined } : entry;
}

export async function packageArchives<Key extends string>(
  workspace: string,
  run: (cwd: string, ...args: string[]) => Promise<string>,
  packages: Readonly<Record<Key, PackageInput>>,
): Promise<Record<Key, string>> {
  const inputs = (Object.keys(packages) as Key[]).map((key) => ({
    key,
    ...packageInput(packages[key]),
  }));
  const supplied = await suppliedReleaseArchives(inputs.map(({ root }) => root));
  const archives = {} as Record<Key, string>;

  if (supplied) {
    for (const { key, root } of inputs) {
      const file = supplied.get(root);
      assert.ok(file, `Missing supplied archive for ${root}`);
      archives[key] = file;
    }
    return archives;
  }

  const batchSize = 3;

  for (let start = 0; start < inputs.length; start += batchSize) {
    const results = await Promise.allSettled(
      inputs.slice(start, start + batchSize).map(async ({ key, root, builtFile }) => {
        if (builtFile) await stat(join(root, builtFile));

        const destination = await mkdtemp(join(workspace, "pack-"));
        await run(root, "pm", "pack", "--destination", destination, "--ignore-scripts", "--quiet");

        const files = (await readdir(destination)).filter((name) => name.endsWith(".tgz"));
        assert.ok(files.length === 1, `Expected one tarball when packing ${root}`);
        return { key, file: join(destination, files[0]!).replaceAll("\\", "/") };
      }),
    );

    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      archives[result.value.key] = result.value.file;
    }
  }

  return archives;
}
