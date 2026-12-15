import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  expectFileDiagnostic,
  resolveInstalledCheckDependencies,
  run,
  runResult,
} from "./installed-check-fixture.ts";
import { writePackageManifest } from "./package-manifest.ts";

test("installed hesperia check fails when ESLint fix writes no report", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "hesperia-check-installed-"));

  const application = join(workspace, "external app");

  try {
    const dependencies = await resolveInstalledCheckDependencies(workspace);

    await mkdir(join(application, "src", "routes"), { recursive: true });

    await writePackageManifest(join(application, "package.json"), {
      name: "installed-check-consumer",
      private: true,
      type: "module",
      dependencies,
      devDependencies: { eslint: "10.16.0" },
      overrides: dependencies,
    });

    await run(application, "install", "--ignore-scripts");

    const cli = join(application, "node_modules", "@hesperia", "tooling", "dist", "cli.js");

    const require = createRequire(join(application, "package.json"));

    expect(require.resolve("@hesperia/tooling")).toContain(
      join("node_modules", "@hesperia", "tooling"),
    );

    expect(require.resolve("oxfmt")).toContain(join("node_modules", "oxfmt"));

    await writeFile(
      join(application, "app.tsx"),
      [
        'import "./app.css";',
        "",
        "export default function App(props: { children: () => unknown }) {",
        "  return (",
        "    <html>",
        "      <head>",
        "        <title>Installed app</title>",
        "      </head>",
        "      <body>{props.children()}</body>",
        "    </html>",
        "  );",
        "}",
        "",
      ].join("\n"),
    );
    await writeFile(join(application, "app.css"), "body {\n  margin: 0;\n}\n");

    await writeFile(
      join(application, "src", "routes", "+page.tsx"),
      [
        'import { copiedValue } from "../../api.ts";',
        "",
        "export default function Page() {",
        "  return <main>{copiedValue}</main>;",
        "}",
        "",
      ].join("\n"),
    );

    const api = join(application, "api.ts");
    const checkedApi = [
      'export const apiValue = "packed API";',
      "const copied = apiValue;",
      "export const copiedValue = copied;",
      'export const invalid: string = "fixed";',
      "",
    ].join("\n");

    await writeFile(api, checkedApi);
    await writeFile(
      join(application, ".oxfmtrc.json"),
      `${JSON.stringify({ singleQuote: false }, null, 2)}\n`,
    );
    await writeFile(
      join(application, "hesperia.config.ts"),
      'export default { lint: { engine: "eslint" } };\n',
    );

    const eslintConfig = join(application, "eslint.config.mjs");

    await writeFile(
      eslintConfig,
      'export default [{ ignores: ["**/*.ts", "**/*.tsx"] }, { files: ["src/native-lint.js"], rules: { "object-shorthand": "error", "no-debugger": "warn" } }];\n',
    );

    const lintSource = join(application, "src", "native-lint.js");
    const fixedNativeSource = [
      'let label = "native";',
      "",
      "export function describe() {",
      "  return { label };",
      "}",
      "",
      "debugger;",
      "",
    ].join("\n");

    await writeFile(lintSource, fixedNativeSource);

    const generated = join(application, "hesperia.d.ts");

    expect(await Bun.file(generated).exists()).toBe(false);

    const ordinary = await runResult(application, cli, "check");
    const ordinaryOutput = `Exit ${ordinary.status}\n${ordinary.stdout}\n${ordinary.stderr}`;

    expect(ordinary.status, ordinaryOutput).toBe(0);
    expect(ordinary.stdout, ordinaryOutput).toContain("ESLint 10.16.0 (Node.js ");
    expect(ordinary.stdout, ordinaryOutput).toContain("Hesperia checking passed");
    await expectFileDiagnostic(
      ordinary.stderr,
      lintSource,
      "no-debugger: 7:1: Unexpected 'debugger' statement.",
    );

    const generatedBeforeFault = await readFile(generated);

    expect(generatedBeforeFault.byteLength).toBeGreaterThan(0);

    await rm(generated);

    await writeFile(
      eslintConfig,
      [
        'import { existsSync, writeSync } from "node:fs";',
        'if (process.argv.includes("--fix")) {',
        '  writeSync(2, "D310_FIX_NO_REPORT_CONTROL\\n");',
        "  process.exit(0);",
        "}",
        'if (existsSync(new URL("./hesperia.d.ts", import.meta.url))) {',
        '  throw new Error("The Compiler ran before the ESLint recheck");',
        "}",
        'writeSync(2, "D310_RECHECK_BEFORE_COMPILER_CONTROL\\n");',
        'export default [{ ignores: ["**/*.ts", "**/*.tsx"] }, { files: ["src/native-lint.js"], rules: { "object-shorthand": "error", "no-debugger": "warn" } }];',
        "",
      ].join("\n"),
    );

    const fault = await runResult(application, cli, "check", "--fix");
    const faultOutput = `Exit ${fault.status}\n${fault.stdout}\n${fault.stderr}`;

    expect(fault.stdout, faultOutput).toContain("ESLint 10.16.0 (Node.js ");

    expect(fault.stderr, faultOutput).toContain("D310_FIX_NO_REPORT_CONTROL");

    expect(fault.stderr, faultOutput).toContain("D310_RECHECK_BEFORE_COMPILER_CONTROL");

    expect(fault.stderr.indexOf("D310_FIX_NO_REPORT_CONTROL"), faultOutput).toBeLessThan(
      fault.stderr.indexOf("D310_RECHECK_BEFORE_COMPILER_CONTROL"),
    );

    await expectFileDiagnostic(
      fault.stderr,
      lintSource,
      "no-debugger: 7:1: Unexpected 'debugger' statement.",
    );

    expect(await readFile(generated)).toEqual(generatedBeforeFault);

    expect(await readFile(lintSource, "utf8")).toBe(fixedNativeSource);

    expect(await readFile(api, "utf8")).toBe(checkedApi);

    expect(fault.stderr, faultOutput).toContain(
      "ESLINT: eslint failed: ESLint did not write its JSON report",
    );

    expect(fault.status, faultOutput).toBe(1);

    expect(fault.stdout, faultOutput).not.toContain("Hesperia checking passed");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}, 45_000);
