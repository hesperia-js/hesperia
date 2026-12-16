import { packedFile } from "../../scripts/ci/release-candidate.ts";
import { expect, test } from "bun:test";
import { copyFile, cp, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pack, packageRoot, run } from "./installed-check-fixture.ts";
import { readAeoliaInstallSource, writePackageManifest } from "./package-manifest.ts";

const applicationFixture = resolve(
  import.meta.dir,
  "../tooling/fixtures/applications/progressive-application-routing",
);

test("packed GraphQL browser configuration builds both targets through the installed project worker", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "hesperia-installed-graphql-browser-"));
  const application = join(workspace, "progressive GraphQL application");

  try {
    const tarballs = {
      hesperia: await pack(workspace, resolve(packageRoot, "packages/hesperia")),
      "@hesperia/compiler": await pack(workspace, resolve(packageRoot, "packages/compiler")),
      "@hesperia/graphql": await pack(workspace, resolve(packageRoot, "packages/graphql")),
      "@hesperia/hosting": await pack(workspace, resolve(packageRoot, "packages/hosting")),
      "@hesperia/tooling": await pack(workspace, resolve(packageRoot, "packages/tooling")),
    };
    const aeolia = await readAeoliaInstallSource(packageRoot);

    await cp(applicationFixture, application, { recursive: true });
    await writePackageManifest(join(application, "package.json"), {
      name: "hesperia-installed-graphql-browser",
      private: true,
      type: "module",
      dependencies: {
        ...tarballs,
        "@apollo/client": "4.3.5",
        "@standard-schema/spec": "1.1.0",
        aeolia,
        graphql: "17.0.2",
        rxjs: "7.8.2",
      },
      devDependencies: { typescript: "7.0.2" },
      overrides: { ...tarballs, aeolia },
    });
    await run(application, "install", "--ignore-scripts");

    const installed = join(application, "node_modules");
    const cli = await realpath(join(installed, "@hesperia/tooling/dist/cli.js"));
    const adapter = await realpath(join(installed, "@hesperia/graphql/dist/browser-build.js"));

    expect(await realpath(Bun.resolveSync("@hesperia/tooling/bin", application))).toBe(cli);
    expect(await realpath(Bun.resolveSync("@hesperia/graphql/browser-build", application))).toBe(
      adapter,
    );
    expect(await readFile(cli)).toEqual(
      Buffer.from(await packedFile(tarballs["@hesperia/tooling"], "dist/cli.js")),
    );
    expect(await readFile(join(installed, "@hesperia/tooling/dist/project-worker.js"))).toEqual(
      Buffer.from(await packedFile(tarballs["@hesperia/tooling"], "dist/project-worker.js")),
    );
    expect(await readFile(adapter)).toEqual(
      Buffer.from(await packedFile(tarballs["@hesperia/graphql"], "dist/browser-build.js")),
    );

    expect(await run(application, "--no-env-file", "--no-install", cli, "build")).toContain(
      "Built browser application",
    );

    const readback = join(application, "graphql-browser-build-readback.mjs");

    await copyFile(join(import.meta.dir, "fixtures/graphql-browser-build-readback.mjs"), readback);
    await run(application, "--no-env-file", "--no-install", readback);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}, 300_000);
