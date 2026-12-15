import { previewArchive, verifyPreviewInstall } from "./aeolia-preview.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
import { packedFile, type ReleaseCandidate } from "./release-candidate.ts";
import { readEditorCandidate, type EditorCandidate } from "./editor-package.ts";
import { verifyReleaseCandidate } from "./verify-release-candidate.ts";

interface LinuxInstalledOptions {
  candidateDirectory: string;
  editorCandidateDirectory: string;
  evidenceDirectory: string;
  nativeEslintVsix?: string;
  nativeOxlintVsix?: string;
  codePath?: string;
}

interface ConsumerManifest {
  name: string;
  private: true;
  type: "module";
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  overrides: Record<string, string>;
}

interface ServerModuleProvenance {
  name: string;
  filename: string;
  sha256: string;
  typescriptRoot: string;
}

export function parseLinuxInstalledOptions(args: readonly string[]): LinuxInstalledOptions {
  const { values } = parseArgs({
    args: [...args],
    options: {
      "candidate-dir": { type: "string", default: ".hesperia/release-candidate" },
      "editor-candidate-dir": { type: "string", default: ".hesperia/editor-candidate" },
      "evidence-dir": { type: "string", default: ".hesperia/editor-package-evidence-linux" },
      "native-eslint-vsix": { type: "string" },
      "native-oxlint-vsix": { type: "string" },
      "code-path": { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  const nativeEslintVsix = values["native-eslint-vsix"];
  const nativeOxlintVsix = values["native-oxlint-vsix"];

  assert.ok(
    Boolean(nativeEslintVsix) !== Boolean(nativeOxlintVsix),
    "Select exactly one native ESLint or Oxlint VSIX",
  );

  return {
    candidateDirectory: values["candidate-dir"] ?? ".hesperia/release-candidate",
    editorCandidateDirectory: values["editor-candidate-dir"] ?? ".hesperia/editor-candidate",
    evidenceDirectory: values["evidence-dir"] ?? ".hesperia/editor-package-evidence-linux",
    nativeEslintVsix,
    nativeOxlintVsix,
    codePath: values["code-path"],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readObject(value: unknown, description: string): Record<string, unknown> {
  assert.ok(isRecord(value), description);

  return value;
}

const eslintVsixSha256 = "ca708f1739dee184b858d8d04a61a4cbe7b621a13748bc63e859232b22cf700b";
const oxcVsixSha256 = "71ee8da00a2d4c5d6ee6f17387c4a59b383a3c865c8003eb31ce88b07ecc85d0";
const oxlintLinuxBindingSha256 = "956f76f478667f1bacf5b84c33ee8dd0bd030395ff1b8fab279584d39f169e62";
const eslintPackageVersion = "10.16.0";
const eslintExtensionVersion = "3.0.34";
const parserVersion = "8.71.2";
const parserTypeScriptVersion = "6.0.3";
const languageServerTypeScriptVersion = "7.0.2";
const coldHostSha256 = "a704f0f36d07004396d49084312c05871dd911fe156a416e4f5de462ceda1712";
const pageBeforeSha256 = "02a1ff39c54db3d07af65389d14fceda08fec00cd2269a02d9f97534cd50d7f7";
const pageAfterSha256 = "2d7caf8104734e502bd33cbaea1252e436a331ff5833172ecda5902115a37ba5";
const eslintConfigSha256 = "77e9af6851fadbb4f05a9a1569410c3b011af83c0e5b0ac2943cf93208d315a4";

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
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
    `${name} escaped the installed application`,
  );

  const installed = readObject(
    JSON.parse(await readFile(join(installedRoot, "package.json"), "utf8")) as unknown,
    `Invalid installed package manifest: ${name}`,
  );

  assert.equal(installed.name, name);
  assert.equal(installed.version, version);

  return installedRoot;
}

async function installApplication(
  project: string,
  manifest: ConsumerManifest,
  evidenceDirectory: string,
  coverage: InstalledEditorCoverage | undefined,
): Promise<void> {
  await writeFile(join(project, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  const argv = [process.execPath, "install", "--ignore-scripts"];
  const child = Bun.spawn(argv, {
    cwd: project,
    env: coverage?.childEnvironment,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  await writeFile(join(evidenceDirectory, "application-install.stdout.log"), stdout);
  await writeFile(join(evidenceDirectory, "application-install.stderr.log"), stderr);

  recordInstalledEditorChild(
    coverage,
    "install-native-eslint-project",
    argv,
    project,
    child.pid,
    status,
  );
  assert.equal(status, 0, `Installed ESLint application dependencies failed with exit ${status}`);
}

export function checkLinuxInstalledResult(
  value: unknown,
  code: { version: string; commit: string; archiveSha256: string },
  hesperiaVsixSha256: string,
  lintVsixSha256: string,
  engine: "eslint" | "oxlint" = "eslint",
): void {
  const result = readObject(value, "Invalid installed Linux native linter result");
  const checkoutResult = readObject(result["checkout"], "Missing Code checkout result");
  const hesperiaVsixResult = readObject(result["hesperiaVsix"], "Missing Hesperia VSIX result");
  const externalLintResult = readObject(
    result[engine === "eslint" ? "externalEslint" : "externalOxlint"],
    "Missing installed native linter result",
  );
  const hostResult = readObject(result["host"], "Missing native host result");
  const fixResult = readObject(hostResult["fix"], "Missing native fix result");

  assert.equal(result["state"], `installed-linux-native-${engine}-passed`);
  assert.equal(checkoutResult["version"], code.version, "Installed Code version differs");
  assert.equal(checkoutResult["commit"], code.commit, "Installed Code product commit differs");
  assert.equal(
    checkoutResult["archiveSha256"],
    code.archiveSha256,
    "Installed Code archive differs",
  );
  assert.equal(hesperiaVsixResult["sha256"], hesperiaVsixSha256, "Installed Hesperia VSIX differs");
  assert.equal(
    externalLintResult["sha256"],
    lintVsixSha256,
    engine === "eslint" ? "Installed ESLint VSIX differs" : "Installed Oxc VSIX differs",
  );
  assert.equal(hostResult["state"], `native-${engine}-cold-passed`);
  assert.equal(hostResult["openedLanguage"], "hesperia-tsx");
  assert.equal(fixResult["observedExactEdit"], true);
  assert.equal(hostResult["navigation"], true);

  if (engine === "oxlint") {
    const phases = result["processPhases"];

    assert.ok(Array.isArray(phases), "Missing installed Oxlint process phases");
    const editor = readObject(phases.at(-1), "Missing installed Oxlint editor phase");
    const owners = readObject(editor["ownerProcesses"], "Missing installed process owners");
    const linter = readObject(owners["oxlint-language-server"], "Missing Oxlint LSP process");
    const binding = readObject(linter["nativeBindingSample"], "Missing live Oxlint binding sample");

    assert.equal(binding["sha256"], oxlintLinuxBindingSha256);

    const extensionHost = readObject(owners["extension-host"], "Missing marked Extension Host");
    const stop = readObject(editor["nativeOxlintStop"], "Missing native Oxlint stop observation");
    const hostStop = readObject(hostResult["nativeStop"], "Missing installed host Oxlint stop");
    const beforeStop = readObject(stop["beforeStop"], "Missing live Oxlint stop image");
    const stopBinding = readObject(beforeStop["binding"], "Missing Oxlint addon before stop");
    const liveHost = readObject(
      stop["liveHostAfterNativeExit"],
      "Missing live host after Oxlint stop",
    );
    const issuance = readObject(stop["issuance"], "Missing live Oxlint stop request");
    const invocation = readObject(stop["invocation"], "Missing Oxlint stop command invocation");
    const invocationSha256 = invocation["sha256"];

    assert.equal(stopBinding["sha256"], oxlintLinuxBindingSha256);
    assert.equal(stopBinding["path"], binding["path"]);
    assert.equal(hostStop["command"], "oxc.toggleEnable");
    assert.match(String(issuance["issuedRequestSha256"]), /^[a-f0-9]{64}$/u);
    assert.equal(hostStop["issuedRequestSha256"], issuance["issuedRequestSha256"]);
    assert.ok(typeof invocationSha256 === "string" && /^[a-f0-9]{64}$/u.test(invocationSha256));
    assert.equal(hostStop["invocationSha256"], invocationSha256);
    assert.deepEqual(hostStop["generation"], stop["generation"]);
    assert.deepEqual(stop["generation"], {
      hostPid: extensionHost["pid"],
      hostStartTicks: extensionHost["procStarttimeTicks"],
      nativePid: linter["pid"],
      nativeStartTicks: linter["procStarttimeTicks"],
    });
    assert.equal(liveHost["pid"], extensionHost["pid"]);
    assert.equal(liveHost["startTicks"], extensionHost["procStarttimeTicks"]);
  }
}

export async function main(args: readonly string[] = process.argv.slice(2)): Promise<void> {
  assert.equal(process.platform, "linux", "Installed Linux editor acceptance requires Linux");

  const options = parseLinuxInstalledOptions(args);
  const useOxlint = options.nativeOxlintVsix !== undefined;
  const engine = useOxlint ? "oxlint" : "eslint";
  const nativeVsix = options.nativeOxlintVsix ?? options.nativeEslintVsix;

  assert.ok(nativeVsix, "Select a native linter VSIX");

  const coverage = await startInstalledEditorCoverage("scripts/ci/test-editor-package-linux.ts");

  assert.ok(!useOxlint || !coverage, "Oxlint acceptance cannot enter installed ESLint coverage");

  const workspaceRoot = resolve(import.meta.dir, "../..");
  const packageDirectory = resolve(options.candidateDirectory);
  const editorDirectory = resolve(options.editorCandidateDirectory);
  const evidenceRoot = resolve(options.evidenceDirectory);
  const lintVsix = resolve(nativeVsix);
  const lintVsixSha256 = useOxlint ? oxcVsixSha256 : eslintVsixSha256;
  const requestedCodePath = options.codePath ?? process.env.VSCODE_CODE_PATH;

  assert.ok(
    typeof requestedCodePath === "string",
    "The official setup-editor Code launcher is required",
  );

  const codePath = resolve(requestedCodePath);
  const codeVersion = process.env.VSCODE_CODE_VERSION;
  const codeCommit = process.env.VSCODE_CODE_COMMIT;
  const codeArchiveSha256 = process.env.VSCODE_CODE_SHA256;

  assert.ok(typeof codeVersion === "string" && /^\d+\.\d+\.\d+$/u.test(codeVersion));
  assert.ok(typeof codeCommit === "string" && /^[a-f0-9]{40}$/u.test(codeCommit));
  assert.ok(typeof codeArchiveSha256 === "string" && /^[a-f0-9]{64}$/u.test(codeArchiveSha256));

  const hostPath = join(workspaceRoot, "editors/vscode/tests/native-eslint-host.cjs");
  const fixtureRoot = join(workspaceRoot, "editors/vscode/tests/fixtures/installed-eslint-cold");

  const candidate: ReleaseCandidate = await verifyReleaseCandidate(workspaceRoot, packageDirectory);
  const editor: EditorCandidate = await readEditorCandidate(editorDirectory);
  const checkout = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: workspaceRoot,
    encoding: "utf8",
  });

  assert.ok(
    checkout.status === 0 && typeof checkout.stdout === "string",
    "Could not bind the checked-out source revision",
  );
  assert.equal(
    candidate.commit,
    checkout.stdout.trim(),
    "Package archive is not from this checkout",
  );
  assert.equal(
    editor.commit,
    candidate.commit,
    "Editor and package candidates use different revisions",
  );
  assert.equal(editor.sourceDirty, false, "Editor candidate was packaged from dirty source");
  assert.equal(editor.publisher, "hesperia");
  assert.equal(editor.name, "hesperia-vscode");
  assert.equal(sha256(await readFile(lintVsix)), lintVsixSha256);
  assert.equal(sha256(await readFile(hostPath)), coldHostSha256);
  assert.equal(sha256(await readFile(join(fixtureRoot, "page.before.tsx"))), pageBeforeSha256);
  assert.equal(sha256(await readFile(join(fixtureRoot, "page.after.tsx"))), pageAfterSha256);
  assert.equal(sha256(await readFile(join(fixtureRoot, "eslint.config.mjs"))), eslintConfigSha256);

  const archives = new Map(
    candidate.packages.map(
      (entry) => [entry.name, resolve(packageDirectory, entry.file).replaceAll("\\", "/")] as const,
    ),
  );
  const archiveFor = (name: string): string => {
    const archive = archives.get(name);

    assert.ok(archive, `Release candidate is missing ${name}`);

    return archive;
  };
  const rootManifest = readObject(
    JSON.parse(await readFile(join(workspaceRoot, "package.json"), "utf8")) as unknown,
    "Invalid workspace package manifest",
  );
  const rootDevDependencies = readObject(
    rootManifest["devDependencies"],
    "Workspace devDependencies are missing",
  );
  const aeoliaVersion = rootDevDependencies["aeolia"];

  assert.ok(typeof aeoliaVersion === "string", "Workspace Aeolia version is missing");

  await mkdir(evidenceRoot, { recursive: true });
  const evidenceDirectory = await mkdtemp(join(evidenceRoot, "run-"));

  await writeFile(
    join(evidenceDirectory, "candidate.json"),
    JSON.stringify(
      {
        revision: candidate.commit,
        version: candidate.version,
        releaseManifestSha256: sha256(await readFile(join(packageDirectory, "manifest.json"))),
        editor,
        editorManifestSha256: sha256(await readFile(join(editorDirectory, "manifest.json"))),
        [useOxlint ? "nativeOxlint" : "nativeEslint"]: {
          id: useOxlint ? "oxc.oxc-vscode" : "dbaeumer.vscode-eslint",
          version: useOxlint ? "1.64.1" : eslintExtensionVersion,
          vsixSha256: lintVsixSha256,
        },
        code: {
          launcher: codePath,
          version: codeVersion,
          commit: codeCommit,
          officialArchiveSha256: codeArchiveSha256,
        },
      },
      null,
      2,
    ) + "\n",
  );

  const project = await realpath(
    await mkdtemp(join(tmpdir(), `hesperia-linux-installed-${engine}-`)),
  );
  let passed = false;

  try {
    const aeolia = await previewArchive(workspaceRoot, aeoliaVersion);
    const fixtureManifest: ConsumerManifest = {
      name: `hesperia-installed-native-${engine}-consumer`,
      private: true,
      type: "module",
      dependencies: {
        hesperia: archiveFor("hesperia"),
        "@hesperia/language-server": archiveFor("@hesperia/language-server"),
        aeolia,
      },
      devDependencies: useOxlint
        ? { oxlint: "1.82.0" }
        : {
            "@typescript-eslint/parser": parserVersion,
            eslint: eslintPackageVersion,
            typescript: parserTypeScriptVersion,
          },
      overrides: { ...Object.fromEntries(archives), aeolia },
    };

    await installApplication(project, fixtureManifest, evidenceDirectory, coverage);
    await verifyPreviewInstall(project);

    const modules = join(project, "node_modules");
    const languageServerRoot = await readFixturePackage(
      project,
      join(modules, "@hesperia/language-server"),
      "@hesperia/language-server",
      candidate.version,
    );

    await readFixturePackage(project, join(modules, "hesperia"), "hesperia", candidate.version);

    const fromServer = createRequire(join(languageServerRoot, "package.json"));
    const typescriptFrom = async (
      issuer: ReturnType<typeof createRequire>,
      version: string,
    ): Promise<string> =>
      readFixturePackage(
        project,
        dirname(issuer.resolve("typescript/package.json")),
        "typescript",
        version,
      );
    const serverTypeScriptRoot = await typescriptFrom(fromServer, languageServerTypeScriptVersion);
    let lintDependencies;

    if (useOxlint) {
      const oxlintRoot = await readFixturePackage(
        project,
        join(modules, "oxlint"),
        "oxlint",
        "1.82.0",
      );

      lintDependencies = { oxlintRoot };
    } else {
      await readFixturePackage(project, join(modules, "eslint"), "eslint", eslintPackageVersion);
      const parserRoot = await readFixturePackage(
        project,
        join(modules, "@typescript-eslint/parser"),
        "@typescript-eslint/parser",
        parserVersion,
      );
      const issuer = createRequire(join(parserRoot, "package.json"));
      const parserTypeScriptRoot = await typescriptFrom(issuer, parserTypeScriptVersion);

      lintDependencies = { parserRoot, parserTypeScriptRoot };
    }

    const serverModules: ServerModuleProvenance[] = [];

    for (const [name, specifier, entry] of [
      ["@hesperia/compiler", "@hesperia/compiler", "dist/index.js"],
      ["@hesperia/tooling", "@hesperia/tooling/project-service", "dist/project-service.js"],
    ] as const) {
      const filename = await realpath(fromServer.resolve(specifier));
      const installedRoot = await readFixturePackage(
        project,
        dirname(dirname(filename)),
        name,
        candidate.version,
      );
      const digest = sha256(await readFile(filename));

      assert.equal(relative(installedRoot, filename).replaceAll("\\", "/"), entry);

      assert.equal(digest, sha256(await packedFile(archiveFor(name), entry)));
      const typescriptRoot = await typescriptFrom(
        createRequire(filename),
        languageServerTypeScriptVersion,
      );

      serverModules.push({ name, filename, sha256: digest, typescriptRoot });
    }

    const lock = await readFile(join(project, "bun.lock"));

    await writeFile(join(evidenceDirectory, `native-${engine}-consumer.bun.lock`), lock);
    const appDependencies = {
      fixtureManifest,
      lockSha256: sha256(lock),
      languageServerRoot,
      ...lintDependencies,
      serverTypeScriptRoot,
      serverModules,
    };

    await writeFile(
      join(evidenceDirectory, `native-${engine}-consumer-dependencies.json`),
      `${JSON.stringify(appDependencies, null, 2)}\n`,
    );

    const pythonArguments = [
      "python3",
      "-B",
      join(workspaceRoot, "editors/vscode/test-linux-installed-eslint.py"),
      "--code-launcher",
      codePath,
      "--code-version",
      codeVersion,
      "--code-commit",
      codeCommit,
      "--code-archive-sha256",
      codeArchiveSha256,
      "--application",
      project,
      "--hesperia-vsix",
      join(editorDirectory, editor.file),
      "--hesperia-id",
      `${editor.publisher}.${editor.name}`,
      "--hesperia-version",
      editor.version,
      "--hesperia-vsix-sha256",
      editor.sha256,
      `--${engine}-vsix`,
      lintVsix,
      "--host",
      hostPath,
      "--fixture-root",
      fixtureRoot,
      "--evidence-dir",
      evidenceDirectory,
    ];
    const python = Bun.spawn(pythonArguments, {
      cwd: workspaceRoot,
      env: coverage?.childEnvironment,
      stdout: "inherit",
      stderr: "inherit",
    });
    const editorExit = await python.exited;

    recordInstalledEditorChild(
      coverage,
      "native-eslint-editor",
      pythonArguments,
      workspaceRoot,
      python.pid,
      editorExit,
    );
    assert.equal(editorExit, 0, `Installed Linux native ${engine} editor acceptance failed`);

    const result: unknown = JSON.parse(
      await readFile(join(evidenceDirectory, `linux-installed-native-${engine}.json`), "utf8"),
    );

    checkLinuxInstalledResult(
      result,
      { version: codeVersion, commit: codeCommit, archiveSha256: codeArchiveSha256 },
      editor.sha256,
      lintVsixSha256,
      engine,
    );
    passed = true;
  } finally {
    if (passed) await rm(project, { recursive: true, force: true });
    else console.error(`Installed Linux native ${engine} application retained at ${project}`);
  }

  await completeInstalledEditorCoverage(coverage, evidenceDirectory);
}

if (import.meta.main) await main();
