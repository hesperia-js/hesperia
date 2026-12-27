import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { $ } from "bun";
import { releaseVersion, releaseWorkspace } from "./check-release.ts";
import { packedFile, readReleaseCandidate, releaseNotices } from "./release-candidate.ts";

/** Check the archives, provenance, documentation, notices, exports, and dependency pins. */
export async function verifyReleaseCandidate(workspaceRoot: string, directory: string) {
  const candidate = await readReleaseCandidate(directory);
  const release = await releaseWorkspace(workspaceRoot);

  assert.deepEqual(
    releaseVersion(candidate.version),
    { version: candidate.version, channel: candidate.channel },
    "Candidate channel differs from its version",
  );

  assert.equal(candidate.version, release.version, "Candidate version differs from checkout");

  assert.equal(
    candidate.commit,
    (await $`git rev-parse HEAD`.cwd(workspaceRoot).quiet().text()).trim(),
    "Candidate commit differs from checkout",
  );

  assert.deepEqual(
    candidate.packages.map((package_) => package_.name),
    release.plan.map((target) => target.name),
    "Candidate package inventory or dependency order differs",
  );

  const names = new Set(candidate.packages.map((package_) => package_.name));

  for (const [index, package_] of candidate.packages.entries()) {
    const archive = resolve(directory, package_.file);
    const paths = (
      await $`tar -tf ${`./${basename(archive)}`}`.cwd(dirname(archive)).quiet().text()
    )
      .trim()
      .split(/\r?\n/);
    const files = new Set(paths);
    const namesToRead = ["package.json", "README.md", ...releaseNotices];
    const metadata = await new Bun.Archive(await readFile(archive)).files(
      namesToRead.map((file) => `package/${file}`),
    );

    async function readMetadata(file: string): Promise<Uint8Array> {
      const path = `package/${file}`;
      const entry = metadata.get(path);

      if (!entry || !files.has(path) || files.size !== paths.length)
        return packedFile(archive, file);

      return new Uint8Array(await entry.arrayBuffer());
    }

    const manifest = JSON.parse(
      new TextDecoder().decode(await readMetadata("package.json")),
    ) as Record<string, unknown>;

    assert.ok(
      manifest.name === package_.name &&
        manifest.version === candidate.version &&
        manifest.private !== true,
      `Packed identity differs for ${package_.name}`,
    );

    assert.equal(
      manifest.license,
      "MPL-2.0",
      `Packed license metadata differs for ${package_.name}`,
    );

    assert.deepEqual(
      manifest.repository,
      release.packages[index]!.repository,
      `Packed repository metadata differs for ${package_.name}`,
    );

    const readme = Buffer.from(await readMetadata("README.md"));

    assert.ok(
      readme.toString("utf8").trim().length > 0,
      `${package_.name} archive README is empty`,
    );

    assert.deepEqual(
      readme,
      await readFile(resolve(release.plan[index]!.packageRoot, "README.md")),
      `${package_.name} archive README differs from its package`,
    );

    for (const notice of releaseNotices)
      assert.deepEqual(
        Buffer.from(await readMetadata(notice)),
        await readFile(resolve(workspaceRoot, notice)),
        `${package_.name} archive notice differs: ${notice}`,
      );

    for (const section of ["dependencies", "optionalDependencies", "peerDependencies"] as const) {
      for (const [name, value] of Object.entries(
        (manifest[section] ?? {}) as Record<string, unknown>,
      )) {
        assert.ok(
          typeof value === "string" && !/^(workspace:|file:|link:|\.\.?[/\\])/.test(value),
          `${package_.name} packed a local ${section} dependency on ${name}`,
        );

        if (names.has(name))
          assert.equal(
            value,
            candidate.version,
            `${package_.name} packed an incorrect internal version for ${name}`,
          );

        if (name === "aeolia")
          assert.equal(
            value,
            release.aeolia,
            `${package_.name} packed an incorrect Aeolia version`,
          );
      }
    }

    const target = release.plan[index]!;

    for (const file of [...target.exportTargets, ...target.binTargets])
      assert.ok(files.has(`package/${file.slice(2)}`), `${package_.name} archive omits ${file}`);
  }

  console.log(`Verified ${candidate.packages.length} supplied archives for ${candidate.commit}`);

  return candidate;
}

if (import.meta.main) {
  assert.equal(process.argv[2], "--candidate-dir", "Supply --candidate-dir <directory>");

  assert.ok(process.argv[3], "Supply a candidate directory");

  await verifyReleaseCandidate(resolve(import.meta.dir, "../.."), resolve(process.argv[3]));
}
