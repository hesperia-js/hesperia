import { previewArchive, verifyPreviewInstall } from "./aeolia-preview.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import {
  completeInstalledEditorCoverage,
  recordInstalledEditorChild,
  startInstalledEditorCoverage,
  type InstalledEditorCoverage,
} from "./coverage-installed-editor.ts";
import { readEditorCandidate } from "./editor-package.ts";
import { packedFile } from "./release-candidate.ts";
import { verifyReleaseCandidate } from "./verify-release-candidate.ts";

const nativeEslintVsixSha256 = "ca708f1739dee184b858d8d04a61a4cbe7b621a13748bc63e859232b22cf700b";
const nativeOxlintVsixSha256 = "71ee8da00a2d4c5d6ee6f17387c4a59b383a3c865c8003eb31ce88b07ecc85d0";
const nativeEslintVersion = "3.0.34";
const nativeEslintPackageVersion = "10.16.0";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function installEditorFixture(
  project: string,
  manifest: object,
  coverage: InstalledEditorCoverage | undefined,
  role: "install-editor-project" | "install-native-eslint-project",
): Promise<void> {
  await writeFile(
    join(project, "package.json"),
    `${JSON.stringify(manifest, null, 2)}
`,
  );
  const argv = [process.execPath, "install", "--ignore-scripts"];
  const install = Bun.spawn(argv, {
    cwd: project,
    env: coverage?.childEnvironment,
    stdout: "inherit",
    stderr: "inherit",
  });

  const status = await install.exited;

  recordInstalledEditorChild(coverage, role, argv, project, install.pid, status);
  assert.equal(status, 0, "Candidate npm installation failed");
  await verifyPreviewInstall(project);
}

async function readFixturePackage(
  project: string,
  directory: string,
  name: string,
  version: string,
): Promise<string> {
  const installedRoot = await realpath(directory);
  const local = relative(project, installedRoot);

  assert.ok(
    local !== "" && local !== ".." && !local.startsWith(`..${sep}`) && !isAbsolute(local),
    `${name} escaped the installed fixture`,
  );

  const installed = JSON.parse(await readFile(join(installedRoot, "package.json"), "utf8"));

  assert.equal(installed.name, name);
  assert.equal(installed.version, version);

  return installedRoot;
}

/** Install the candidate packages and run the real editor against the exact candidate VSIX. */
async function testEditorPackage() {
  assert.equal(process.platform, "win32", "The installed VSIX gate requires Windows VS Code");

  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      "candidate-dir": { type: "string", default: ".hesperia/release-candidate" },
      "editor-candidate-dir": { type: "string", default: ".hesperia/editor-candidate" },
      "evidence-dir": { type: "string", default: ".hesperia/editor-package-evidence" },
      "native-eslint-vsix": { type: "string" },
      "native-oxlint-vsix": { type: "string" },
      "code-path": { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  const workspaceRoot = resolve(import.meta.dir, "../..");
  const packageDirectory = resolve(values["candidate-dir"]!);
  const editorDirectory = resolve(values["editor-candidate-dir"]!);
  const evidenceDirectory = resolve(values["evidence-dir"]!);
  const nativeEslintVsix = values["native-eslint-vsix"]
    ? resolve(values["native-eslint-vsix"])
    : undefined;
  const nativeOxlintVsix = values["native-oxlint-vsix"]
    ? resolve(values["native-oxlint-vsix"])
    : undefined;
  const coverage = await startInstalledEditorCoverage("scripts/ci/test-editor-package.ts");

  assert.ok(
    !(coverage && nativeOxlintVsix),
    "Native Oxlint evidence cannot be merged into the existing coverage capture",
  );

  if (coverage) {
    assert.ok(nativeEslintVsix, "Installed editor coverage requires the pinned Marketplace VSIX");
  }

  const candidate = await verifyReleaseCandidate(workspaceRoot, packageDirectory);
  const editor = await readEditorCandidate(editorDirectory);

  if (nativeEslintVsix) {
    assert.equal(
      sha256(await readFile(nativeEslintVsix)),
      nativeEslintVsixSha256,
      "The native ESLint test requires the retained Marketplace ESLint 3.0.34 VSIX",
    );
  }

  if (nativeOxlintVsix)
    assert.equal(
      sha256(await readFile(nativeOxlintVsix)),
      nativeOxlintVsixSha256,
      "The native Oxlint case requires the pinned Oxc VSIX",
    );

  assert.equal(
    editor.commit,
    candidate.commit,
    "Editor and npm candidates use different revisions",
  );

  const archives = Object.fromEntries(
    candidate.packages.map((entry) => [
      entry.name,
      resolve(packageDirectory, entry.file).replaceAll("\\", "/"),
    ]),
  );
  const rootManifest = JSON.parse(await readFile(join(workspaceRoot, "package.json"), "utf8"));
  const project = await realpath(
    await mkdtemp(join(tmpdir(), "hesperia-installed-editor-packages-")),
  );
  const aeolia = await previewArchive(workspaceRoot, rootManifest.devDependencies.aeolia);
  const fixtureManifest = {
    name: "hesperia-installed-editor-consumer",
    private: true,
    type: "module",
    dependencies: {
      hesperia: archives.hesperia,
      "@hesperia/language-server": archives["@hesperia/language-server"],
      aeolia,
    },
    overrides: { ...archives, aeolia },
  };

  let nativeProject: string | undefined;
  let oxlintProject: string | undefined;
  let passed = false;

  try {
    await mkdir(evidenceDirectory, { recursive: true });

    for (const file of [
      "editor-result.json",
      "candidate.json",
      ...(nativeEslintVsix ? ["native-eslint-cold-editor-result.json"] : []),
      ...(nativeOxlintVsix ? ["native-oxlint-cold-editor-result.json"] : []),
    ]) {
      await rm(join(evidenceDirectory, file), { force: true });
    }

    await installEditorFixture(project, fixtureManifest, coverage, "install-editor-project");

    for (const name of [
      "hesperia",
      "@hesperia/language-server",
      "@hesperia/compiler",
      "@hesperia/tooling",
    ]) {
      await readFixturePackage(
        project,
        join(project, "node_modules", name),
        name,
        candidate.version,
      );
    }

    const arguments_ = [
      "powershell",
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      join(workspaceRoot, "editors/vscode/test.ps1"),
      "-VsixPath",
      join(editorDirectory, editor.file),
      "-InstalledProjectPath",
      project,
      "-ReceiptPath",
      join(evidenceDirectory, "editor-result.json"),
    ];
    const codePath = values["code-path"] ?? process.env.VSCODE_CODE_PATH;

    if (codePath) arguments_.push("-CodePath", codePath);

    const test = Bun.spawn(arguments_, {
      cwd: workspaceRoot,
      env: coverage?.childEnvironment,
      stdout: "inherit",
      stderr: "inherit",
    });

    const editorExit = await test.exited;

    recordInstalledEditorChild(coverage, "editor", arguments_, workspaceRoot, test.pid, editorExit);
    assert.equal(editorExit, 0, "Installed VSIX acceptance failed");

    const receipt = JSON.parse(
      await readFile(join(evidenceDirectory, "editor-result.json"), "utf8"),
    );

    assert.equal(receipt.passed, true);

    assert.equal(receipt.installedArtifact?.id, `${editor.publisher}.${editor.name}`);

    assert.equal(receipt.installedArtifact?.version, editor.version);

    assert.equal(receipt.installedArtifact?.vsixSha256, editor.sha256);

    assert.equal(receipt.checks?.length, 19);

    if (nativeEslintVsix) {
      nativeProject = await realpath(
        await mkdtemp(join(tmpdir(), "hesperia-native-eslint-editor-packages-")),
      );
      await installEditorFixture(
        nativeProject,
        {
          ...fixtureManifest,
          devDependencies: {
            "@typescript-eslint/parser": "8.71.2",
            eslint: nativeEslintPackageVersion,
            typescript: "6.0.3",
          },
        },
        coverage,
        "install-native-eslint-project",
      );

      const modules = join(nativeProject, "node_modules");
      const serverRoot = await readFixturePackage(
        nativeProject,
        join(modules, "@hesperia/language-server"),
        "@hesperia/language-server",
        candidate.version,
      );
      const parserRoot = await readFixturePackage(
        nativeProject,
        join(modules, "@typescript-eslint/parser"),
        "@typescript-eslint/parser",
        "8.71.2",
      );

      await readFixturePackage(
        nativeProject,
        join(modules, "hesperia"),
        "hesperia",
        candidate.version,
      );
      await readFixturePackage(
        nativeProject,
        join(modules, "eslint"),
        "eslint",
        nativeEslintPackageVersion,
      );

      const fromServer = createRequire(join(serverRoot, "package.json"));
      const fromParser = createRequire(join(parserRoot, "package.json"));
      const typescriptFrom = async (issuer: ReturnType<typeof createRequire>, version: string) =>
        readFixturePackage(
          nativeProject!,
          dirname(issuer.resolve("typescript/package.json")),
          "typescript",
          version,
        );
      const serverTypeScript = await typescriptFrom(fromServer, "7.0.2");
      const parserTypeScript = await typescriptFrom(fromParser, "6.0.3");
      const serverModules = [];

      for (const [name, specifier, entry] of [
        ["@hesperia/compiler", "@hesperia/compiler", "dist/index.js"],
        ["@hesperia/tooling", "@hesperia/tooling/project-service", "dist/project-service.js"],
      ] as const) {
        const filename = await realpath(fromServer.resolve(specifier));
        const installedRoot = await readFixturePackage(
          nativeProject,
          dirname(dirname(filename)),
          name,
          candidate.version,
        );
        const digest = sha256(await readFile(filename));
        const archive = archives[name];

        assert.ok(archive, `${name} is missing from the verified package archives`);
        assert.equal(relative(installedRoot, filename).replaceAll("\\", "/"), entry);
        assert.equal(
          digest,
          sha256(await packedFile(archive, entry)),
          `${name} server module differs from its verified archive`,
        );
        const typescriptRoot = await typescriptFrom(createRequire(filename), "7.0.2");

        serverModules.push({ name, filename, sha256: digest, typescriptRoot });
      }

      const nativeLock = await readFile(join(nativeProject, "bun.lock"));

      await writeFile(join(evidenceDirectory, "native-eslint-consumer.bun.lock"), nativeLock);
      await writeFile(
        join(evidenceDirectory, "native-eslint-consumer-dependencies.json"),
        JSON.stringify(
          { serverTypeScript, parserTypeScript, serverModules, lockSha256: sha256(nativeLock) },
          null,
          2,
        ),
      );

      const nativeReceiptPath = join(evidenceDirectory, "native-eslint-cold-editor-result.json");
      const nativeArguments = [
        "powershell",
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        join(workspaceRoot, "editors/vscode/test.ps1"),
        "-VsixPath",
        join(editorDirectory, editor.file),
        "-InstalledProjectPath",
        nativeProject,
        "-ReceiptPath",
        nativeReceiptPath,
        "-TestHostPath",
        join(workspaceRoot, "editors/vscode/tests/native-eslint-host.cjs"),
        "-NativeEslintVsixPath",
        nativeEslintVsix,
      ];

      if (codePath) nativeArguments.push("-CodePath", codePath);

      const nativeTest = Bun.spawn(nativeArguments, {
        cwd: workspaceRoot,
        env: coverage?.childEnvironment,
        stdout: "inherit",
        stderr: "inherit",
      });

      const nativeExit = await nativeTest.exited;

      recordInstalledEditorChild(
        coverage,
        "native-eslint-editor",
        nativeArguments,
        workspaceRoot,
        nativeTest.pid,
        nativeExit,
      );
      assert.equal(nativeExit, 0, "Installed native ESLint cold editor case failed");

      const nativeReceipt = JSON.parse(await readFile(nativeReceiptPath, "utf8"));

      assert.equal(nativeReceipt.state, "cold-native-eslint-installed-passed");
      assert.equal(nativeReceipt.eslint.version, nativeEslintVersion);
      assert.equal(nativeReceipt.eslint.vsixSha256, nativeEslintVsixSha256);
      assert.equal(nativeReceipt.loadedEslint.version, nativeEslintPackageVersion);
      assert.equal(nativeReceipt.host.openedLanguage, "hesperia-tsx");
      assert.equal(nativeReceipt.host.fix.observedExactEdit, true);
      assert.equal(nativeReceipt.host.navigation, true);
      assert(
        nativeReceipt.host.beforeFix.some(
          (row: { source: string; code: string }) =>
            row.source === "eslint" && row.code === "object-shorthand",
        ),
      );
      assert(
        nativeReceipt.host.beforeFix.some(
          (row: { source: string; code: string }) =>
            row.source === "hesperia" && row.code === "TS2322",
        ),
      );
      assert(
        nativeReceipt.host.afterFix.some(
          (row: { source: string; code: string }) =>
            row.source === "hesperia" && row.code === "TS2322",
        ),
      );
      assert(
        !nativeReceipt.host.afterFix.some(
          (row: { source: string; code: string }) =>
            row.source === "eslint" && row.code === "object-shorthand",
        ),
      );
    }

    if (nativeOxlintVsix) {
      oxlintProject = await realpath(
        await mkdtemp(join(tmpdir(), "hesperia-native-oxlint-editor-packages-")),
      );
      await installEditorFixture(
        oxlintProject,
        { ...fixtureManifest, devDependencies: { oxlint: "1.82.0" } },
        undefined,
        "install-editor-project",
      );
      await readFixturePackage(
        oxlintProject,
        join(oxlintProject, "node_modules", "oxlint"),
        "oxlint",
        "1.82.0",
      );

      for (const name of [
        "hesperia",
        "@hesperia/language-server",
        "@hesperia/compiler",
        "@hesperia/tooling",
      ]) {
        await readFixturePackage(
          oxlintProject,
          join(oxlintProject, "node_modules", name),
          name,
          candidate.version,
        );
      }

      const receiptPath = join(evidenceDirectory, "native-oxlint-cold-editor-result.json");
      const args = [
        "powershell",
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        join(workspaceRoot, "editors/vscode/test.ps1"),
        "-VsixPath",
        join(editorDirectory, editor.file),
        "-InstalledProjectPath",
        oxlintProject,
        "-ReceiptPath",
        receiptPath,
        "-TestHostPath",
        join(workspaceRoot, "editors/vscode/tests/native-eslint-host.cjs"),
        "-NativeOxlintVsixPath",
        nativeOxlintVsix,
      ];

      if (codePath) args.push("-CodePath", codePath);
      const test = Bun.spawn(args, { cwd: workspaceRoot, stdout: "inherit", stderr: "inherit" });

      assert.equal(await test.exited, 0, "Installed native Oxlint cold editor case failed");
      const result = JSON.parse(await readFile(receiptPath, "utf8"));

      assert.equal(result.state, "cold-native-oxlint-installed-passed");
      assert.equal(result.oxlint.vsixSha256, nativeOxlintVsixSha256);
      assert.equal(result.applicationOxlint.version, "1.82.0");
      assert.equal(result.nativeProcessEvidence.linterPid, result.host.observedOxlintPid);
      assert.equal(result.nativeProcessEvidence.exitCode, 0);
      assert.equal(result.host.openedLanguage, "hesperia-tsx");
      assert.equal(result.host.fix.observedExactEdit, true);
      assert.equal(result.host.navigation, true);
      assert(
        result.host.beforeFix.some(
          (row: { source: string; code: string }) =>
            row.source === "oxc" && row.code === "eslint(object-shorthand)",
        ),
      );
      assert(
        result.host.beforeFix.some(
          (row: { source: string; code: string }) =>
            row.source === "hesperia" && row.code === "TS2322",
        ),
      );
      assert(
        result.host.afterFix.some(
          (row: { source: string; code: string }) =>
            row.source === "hesperia" && row.code === "TS2322",
        ),
      );
      assert(
        !result.host.afterFix.some(
          (row: { source: string; code: string }) =>
            row.source === "oxc" && row.code === "eslint(object-shorthand)",
        ),
      );
    }

    await writeFile(
      join(evidenceDirectory, "candidate.json"),
      `${JSON.stringify({ editor, packages: candidate, verifiedAt: new Date().toISOString() }, null, 2)}\n`,
    );

    passed = true;

    console.log(
      `Installed VSIX accepted: ${editor.publisher}.${editor.name}@${editor.version} (${editor.sha256})`,
    );
  } finally {
    if (passed) {
      await rm(project, { recursive: true, force: true });

      if (nativeProject) await rm(nativeProject, { recursive: true, force: true });
      if (oxlintProject) await rm(oxlintProject, { recursive: true, force: true });
    } else {
      console.error(`Installed npm fixture retained at ${project}`);

      if (nativeProject) console.error(`Native ESLint npm fixture retained at ${nativeProject}`);
      if (oxlintProject) console.error(`Native Oxlint npm fixture retained at ${oxlintProject}`);
    }
  }

  await completeInstalledEditorCoverage(coverage, evidenceDirectory);
}

if (import.meta.main) await testEditorPackage();
