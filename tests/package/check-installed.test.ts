import { expect, test } from "bun:test";
import { readAeoliaInstallSource } from "./package-manifest.ts";
import {
  expectFileDiagnostic,
  packageRoot,
  pack,
  resolveInstalledCheckDependencies,
  run,
  runResult,
  type CommandResult,
} from "./installed-check-fixture.ts";
import { createRequire } from "node:module";
import { writeSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const isolatedToolingFixture = join(import.meta.dir, "fixtures/applications/isolated-tooling");

async function runInstalledCliResult(
  cwd: string,
  cli: string,
  ...args: string[]
): Promise<CommandResult> {
  const adapterPath = process.env.HESPERIA_CLI_CAPTURE_ADAPTER;

  if (!adapterPath) return runResult(cwd, cli, ...args);

  const adapter = (await import(pathToFileURL(resolve(adapterPath)).href)) as {
    runInstalledCli(input: {
      readonly cwd: string;
      readonly execPath: string;
      readonly args: readonly string[];
    }): Promise<CommandResult>;
  };

  return adapter.runInstalledCli({ cwd, execPath: process.execPath, args: [cli, ...args] });
}

function digest(source: string): string {
  return new Bun.CryptoHasher("sha256").update(source).digest("hex");
}

test("installed hesperia check preserves sources, fixes configured Oxc issues, and keeps compiler errors", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "hesperia-check-installed-"));

  const application = join(workspace, "external app");

  let phase = "setup";
  let cleaned = false;

  try {
    const dependencies = await resolveInstalledCheckDependencies(workspace);

    await mkdir(join(application, "src", "routes"), { recursive: true });

    await writeFile(
      join(application, "package.json"),
      `${JSON.stringify(
        {
          name: "installed-check-consumer",
          private: true,
          type: "module",
          dependencies,
          devDependencies: { eslint: "10.16.0" },
          overrides: dependencies,
        },
        null,
        2,
      )}\n`,
    );

    phase = "install";
    await run(application, "install", "--ignore-scripts");
    phase = "fixture";

    const cli = join(application, "node_modules", "@hesperia", "tooling", "dist", "cli.js");

    const require = createRequire(join(application, "package.json"));

    expect(require.resolve("@hesperia/tooling")).toContain(
      join("node_modules", "@hesperia", "tooling"),
    );

    expect(require.resolve("oxlint")).toContain(join("node_modules", "oxlint"));

    expect(require.resolve("oxfmt")).toContain(join("node_modules", "oxfmt"));

    const toolingRequire = createRequire(require.resolve("@hesperia/tooling"));
    const oxcVersion = async (name: "oxlint" | "oxfmt"): Promise<string> => {
      const entry = toolingRequire.resolve(name);
      const manifest = JSON.parse(
        await readFile(join(dirname(dirname(entry)), "package.json"), "utf8"),
      ) as {
        name: string;
        version: string;
      };

      expect(manifest.name).toBe(name);
      expect(manifest.version).not.toBe("");

      return manifest.version;
    };
    const oxlintVersion = await oxcVersion("oxlint");
    const oxfmtVersion = await oxcVersion("oxfmt");

    await writeFile(
      join(application, "app.tsx"),
      'import "./app.css";\nexport default function App(props: { children: () => unknown }) { return <html><head><title>Installed app</title></head><body>{props.children()}</body></html>; }\n',
    );

    await writeFile(join(application, "app.css"), "body { margin: 0; }\n");

    await writeFile(
      join(application, "src", "routes", "+page.tsx"),
      'import { copiedValue } from "../../api.ts";\nexport default function Page() { return <main>{copiedValue}</main>; }\n',
    );

    await writeFile(
      join(application, "api.ts"),
      "export const apiValue = 'packed API';\nlet copied = apiValue;\nexport const copiedValue = copied;\n",
    );

    await writeFile(
      join(application, ".oxlintrc.json"),
      `${JSON.stringify({ rules: { "prefer-const": "error" } }, null, 2)}\n`,
    );

    await writeFile(
      join(application, ".oxfmtrc.json"),
      `${JSON.stringify({ singleQuote: false }, null, 2)}\n`,
    );

    await writeFile(join(application, ".eslintignore"), "src/ignored.ts\n");

    await writeFile(join(application, ".prettierignore"), "src/ignored-format.ts\n");

    await writeFile(join(application, "src", "ignored.ts"), "let ignored = true;\n");

    await writeFile(
      join(application, "src", "ignored-format.ts"),
      "export const ignored='format';\n",
    );

    const authoredFiles = [
      "app.tsx",
      "api.ts",
      "src/routes/+page.tsx",
      ".oxlintrc.json",
      ".oxfmtrc.json",
      "src/ignored.ts",
      "src/ignored-format.ts",
    ];

    const before = new Map(
      await Promise.all(
        authoredFiles.map(async (path) => {
          const filename = join(application, path);

          return [filename, digest(await readFile(filename, "utf8"))] as const;
        }),
      ),
    );

    const eslintConfig = join(application, "eslint.config.mjs");

    await writeFile(
      eslintConfig,
      'console.log("HESPERIA_D310_STDOUT_CONTROL");\nexport default [{ ignores: ["**/*.ts", "**/*.tsx"] }, { files: ["src/native-lint.js"], rules: { "object-shorthand": "error", curly: "error", "no-debugger": "warn" } }];\n',
    );

    phase = "call-1-attempt";
    const check = await runInstalledCliResult(application, cli, "check");

    phase = "call-1-returned";

    const checkText = `${check.stdout}\n${check.stderr}`;

    expect(check.status).toBe(1);

    expect(checkText).toContain("eslint(prefer-const)");

    expect(check.stdout).not.toContain("ESLint 10.16.0 (Node.js ");
    expect(check.stdout).toContain(`Oxlint ${oxlintVersion}`);
    expect(check.stdout).toContain(`Oxfmt ${oxfmtVersion}`);

    expect(checkText).toContain("OXFMT");

    for (const [filename, sourceDigest] of before)
      expect(digest(await readFile(filename, "utf8"))).toBe(sourceDigest);

    await writeFile(
      join(application, "api.ts"),
      `${await readFile(join(application, "api.ts"), "utf8")}export const invalid: string = 1;\n`,
    );

    phase = "call-2-attempt";
    const fixedWithCompilerError = await runInstalledCliResult(application, cli, "check", "--fix");

    phase = "call-2-returned";

    const fixedText = `${fixedWithCompilerError.stdout}\n${fixedWithCompilerError.stderr}`;

    expect(fixedWithCompilerError.status).toBe(1);

    expect(fixedText).toContain("TS2322");

    expect(fixedText).not.toContain("OXFMT");

    expect(fixedText).not.toContain("eslint(prefer-const)");
    expect(fixedWithCompilerError.stdout.split(`Oxlint ${oxlintVersion}`).length).toBe(2);
    expect(fixedWithCompilerError.stdout.split(`Oxfmt ${oxfmtVersion}`).length).toBe(2);

    const fixedApi = await readFile(join(application, "api.ts"), "utf8");

    expect(fixedApi).toContain('"packed API"');

    expect(fixedApi).toContain("const copied = apiValue;");

    expect(await readFile(join(application, "src", "ignored.ts"), "utf8")).toBe(
      "let ignored = true;\n",
    );

    expect(await readFile(join(application, "src", "ignored-format.ts"), "utf8")).toBe(
      "export const ignored='format';\n",
    );

    await writeFile(
      join(application, "api.ts"),
      fixedApi.replace(
        "export const invalid: string = 1;",
        'export const invalid: string = "fixed";',
      ),
    );

    const lintSource = join(application, "src", "native-lint.js");
    const api = join(application, "api.ts");
    const checkedApi = await readFile(api, "utf8");
    const unfixedNativeSource = [
      "let label='native';",
      "",
      "export function describe() {",
      "  return { label: label };",
      "}",
      "",
      "debugger;",
      "",
      "export function hasLabel() {",
      "  if (label) return true;",
      "",
      "  return false;",
      "}",
      "",
    ].join("\n");

    await writeFile(
      join(application, "hesperia.config.ts"),
      'export default { lint: { engine: "eslint" } };\n',
    );

    await writeFile(lintSource, unfixedNativeSource);

    await writeFile(api, `${checkedApi}export const invalidNative: string = 1;\n`);

    phase = "call-3-attempt";
    const nativeCheck = await runInstalledCliResult(application, cli, "check");

    phase = "call-3-returned";

    expect(nativeCheck.status).toBe(1);

    expect(nativeCheck.stdout).toContain("ESLint 10.16.0 (Node.js ");
    expect(nativeCheck.stdout).toContain(`Oxfmt ${oxfmtVersion}`);
    expect(nativeCheck.stdout).not.toContain("Oxlint ");
    expect(nativeCheck.stderr).not.toContain("eslint(prefer-const)");

    await expectFileDiagnostic(
      nativeCheck.stderr,
      lintSource,
      "object-shorthand: 4:12: Expected property shorthand.",
    );

    await expectFileDiagnostic(nativeCheck.stderr, lintSource, "OXFMT: File is not formatted.");

    expect(nativeCheck.stderr).toContain("TS2322");

    expect(await readFile(lintSource, "utf8")).toBe(unfixedNativeSource);

    await writeFile(api, checkedApi);

    phase = "call-4-attempt";
    const nativeFix = await runInstalledCliResult(application, cli, "check", "--fix");

    phase = "call-4-returned";

    if (nativeFix.status !== 0)
      throw new Error(
        `Installed ESLint fix and recheck failed (${nativeFix.status})\n${nativeFix.stdout}\n${nativeFix.stderr}`,
      );

    expect(nativeFix.stdout).toContain("ESLint 10.16.0 (Node.js ");

    expect(nativeFix.stdout).toContain("Hesperia checking passed");
    expect(nativeFix.stdout.split(`Oxfmt ${oxfmtVersion}`).length).toBe(2);
    expect(nativeFix.stdout).not.toContain("Oxlint ");

    await expectFileDiagnostic(
      nativeFix.stderr,
      lintSource,
      "no-debugger: 7:1: Unexpected 'debugger' statement.",
    );

    const fixedNativeSource = [
      'let label = "native";',
      "",
      "export function describe() {",
      "  return { label };",
      "}",
      "",
      "debugger;",
      "",
      "export function hasLabel() {",
      "  if (label) {",
      "    return true;",
      "  }",
      "",
      "  return false;",
      "}",
      "",
    ].join("\n");

    expect(await readFile(lintSource, "utf8")).toBe(fixedNativeSource);

    expect(await readFile(api, "utf8")).toBe(checkedApi);

    await writeFile(
      eslintConfig,
      'import "@hesperia-installed-check/missing-eslint-plugin";\nexport default [];\n',
    );

    await writeFile(
      join(application, "api.ts"),
      `${await readFile(join(application, "api.ts"), "utf8")}export const invalidAgain: string = 1;\n`,
    );

    await writeFile(join(application, ".oxfmtrc.json"), "{ invalid configuration\n");

    phase = "call-5-attempt";
    const toolFailure = await runInstalledCliResult(application, cli, "check", "--fix");

    phase = "call-5-returned";

    const toolFailureText = `${toolFailure.stdout}\n${toolFailure.stderr}`;

    expect(toolFailure.status).toBe(1);

    expect(toolFailureText).toContain("TS2322");

    expect(toolFailureText).toContain("OXFMT");

    expect(toolFailureText).toContain("ESLINT: eslint failed:");

    expect(toolFailureText).toContain("ERR_MODULE_NOT_FOUND");

    expect(toolFailureText).toContain("@hesperia-installed-check/missing-eslint-plugin");

    expect(await readFile(lintSource, "utf8")).toBe(fixedNativeSource);
    phase = "complete";
  } finally {
    try {
      await rm(workspace, { recursive: true, force: true });
      cleaned = true;
    } finally {
      if (
        (phase !== "complete" || !cleaned) &&
        process.platform === "win32" &&
        process.env.GITHUB_ACTIONS === "true" &&
        process.env.HESPERIA_COVERAGE_CONTEXT === "coverage-runner" &&
        process.env.HESPERIA_COVERAGE_OWNER_ID === "bun-tests" &&
        process.env.HESPERIA_COVERAGE_WORKER_CAPTURE === undefined
      ) {
        try {
          writeSync(2, `HESPERIA_CHECK_PHASE_V1 ${phase} cleanup=${Number(cleaned)}\n`);
        } catch {
          // Preserve the original test or cleanup error if the observer is unavailable.
        }
      }
    }
  }
});

test("isolated tooling consumer resolves runtime imports and public project types", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "hesperia-tooling-isolated-consumer-"));

  const application = join(workspace, "consumer app");

  try {
    const tarballs = {
      hesperia: await pack(workspace, resolve(packageRoot, "packages/hesperia")),
      compiler: await pack(workspace, resolve(packageRoot, "packages/compiler")),
      hosting: await pack(workspace, resolve(packageRoot, "packages/hosting")),
      tooling: await pack(workspace, resolve(packageRoot, "packages/tooling")),
    };

    await mkdir(join(application, "src", "routes"), { recursive: true });

    const dependencies = {
      aeolia: await readAeoliaInstallSource(packageRoot),
      hesperia: tarballs.hesperia,
      "@hesperia/tooling": tarballs.tooling,
    };

    const devDependencies = { "@types/bun": "1.4.2" };

    const overrides = {
      aeolia: await readAeoliaInstallSource(packageRoot),
      hesperia: tarballs.hesperia,
      "@hesperia/compiler": tarballs.compiler,
      "@hesperia/hosting": tarballs.hosting,
    };

    await writeFile(
      join(application, "package.json"),
      `${JSON.stringify(
        {
          name: "tooling-isolated-consumer",
          private: true,
          type: "module",
          dependencies,
          devDependencies,
          overrides,
        },
        null,
        2,
      )}\n`,
    );

    const bunfig = join(application, "bunfig.toml");

    await writeFile(
      bunfig,
      [
        "[install]",
        'auto = "disable"',
        'linker = "isolated"',
        "hoist = false",
        "publicHoistPattern = []",
        "peer = true",
        "",
      ].join("\n"),
    );

    await copyFile(join(isolatedToolingFixture, "app.tsx"), join(application, "app.tsx"));

    await copyFile(join(isolatedToolingFixture, "app.css"), join(application, "app.css"));

    await copyFile(
      join(isolatedToolingFixture, "src/routes/+page.tsx"),
      join(application, "src", "routes", "+page.tsx"),
    );

    await copyFile(join(isolatedToolingFixture, "api.ts"), join(application, "api.ts"));

    await copyFile(join(isolatedToolingFixture, "consumer.ts"), join(application, "consumer.ts"));

    await writeFile(
      join(application, "tsconfig.consumer.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ESNext",
          lib: ["ESNext", "DOM"],
          module: "ESNext",
          moduleResolution: "Bundler",
          noEmit: true,
          skipLibCheck: false,
          strict: true,
        },
        files: ["consumer.ts"],
      }),
    );

    await run(
      application,
      "install",
      "--ignore-scripts",
      "--linker",
      "isolated",
      `--config=${bunfig}`,
    );

    const cli = join(application, "node_modules", "@hesperia", "tooling", "dist", "cli.js");

    await run(
      packageRoot,
      "run",
      "fmt",
      "--",
      join(application, "package.json"),
      join(application, "app.tsx"),
      join(application, "app.css"),
      join(application, "src", "routes", "+page.tsx"),
      join(application, "api.ts"),
      join(application, "consumer.ts"),
      join(application, "tsconfig.consumer.json"),
    );

    const runtime = await runResult(application, cli, "check");

    const tsc = join(packageRoot, "node_modules", "typescript", "bin", "tsc");

    const typecheck = await runResult(
      application,
      tsc,
      "--noEmit",
      "--project",
      "tsconfig.consumer.json",
    );

    const failures: string[] = [];

    if (runtime.status !== 0)
      failures.push(
        `Installed tooling check failed (${runtime.status})\n${runtime.stdout}\n${runtime.stderr}`,
      );
    else if (!runtime.stdout.includes("Hesperia checking passed"))
      failures.push(`Installed tooling check did not pass\n${runtime.stdout}\n${runtime.stderr}`);

    if (typecheck.status !== 0)
      failures.push(
        `Installed tooling declaration consumer failed (${typecheck.status})\n${typecheck.stdout}\n${typecheck.stderr}`,
      );

    expect(failures).toStrictEqual([]);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
