import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { parseSync } from "oxc-parser";
import { decodedMappings, originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { Window as HappyDomWindow } from "happy-dom";
import {
  discoverPackageBuildPlan,
  validatePackageBuildOutputs,
} from "../../scripts/build-packages.ts";
import { matchesNeutralMainImport } from "../../scripts/neutral-main-import.ts";
import { specializeAssertions } from "../../scripts/assertion-specialization.ts";
import { prepareCoverageSource } from "../../scripts/ci/coverage-collector.ts";
import { prepareStagedPrivateTypeConfig } from "../../scripts/staged-private-types.ts";

function isInside(parent: string, child: string): boolean {
  const path = relative(resolve(parent), resolve(child));

  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`);
}

async function withWorkspace<T>(action: (root: string) => Promise<T>): Promise<T> {
  const tempRoot = resolve(tmpdir());
  const workspaceRoot = await mkdtemp(join(tempRoot, "hesperia-package-build-"));

  try {
    await mkdir(join(workspaceRoot, "packages"));

    return await action(workspaceRoot);
  } finally {
    if (isInside(tempRoot, workspaceRoot)) {
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  }
}

async function writePackage(
  workspaceRoot: string,
  directory: string,
  manifest: Record<string, unknown>,
): Promise<void> {
  const packageRoot = join(workspaceRoot, "packages", directory);

  await mkdir(packageRoot, { recursive: true });

  await writeFile(join(packageRoot, "package.json"), JSON.stringify(manifest));
}

async function copySourceTree(sourceRoot: string, destinationRoot: string): Promise<void> {
  await mkdir(destinationRoot, { recursive: true });

  for (const entry of await readdir(sourceRoot, { withFileTypes: true })) {
    const sourcePath = join(sourceRoot, entry.name);
    const destinationPath = join(destinationRoot, entry.name);

    if (entry.isDirectory()) {
      await copySourceTree(sourcePath, destinationPath);
    } else if (entry.isFile()) {
      await copyFile(sourcePath, destinationPath);
    } else {
      throw new Error(`Hesperia source fixture contains an unsupported entry at ${sourcePath}`);
    }
  }
}

async function linkInstalledDependencies(
  sourceRoot: string,
  destinationRoot: string,
): Promise<void> {
  await mkdir(destinationRoot, { recursive: true });

  for (const entry of await readdir(sourceRoot, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "hesperia") continue;

    const sourcePath = join(sourceRoot, entry.name);
    const destinationPath = join(destinationRoot, entry.name);

    if (entry.name.startsWith("@")) {
      await mkdir(destinationPath, { recursive: true });

      for (const scopedEntry of await readdir(sourcePath, { withFileTypes: true })) {
        if (!scopedEntry.isDirectory() && !scopedEntry.isSymbolicLink()) continue;

        await symlink(
          join(sourcePath, scopedEntry.name),
          join(destinationPath, scopedEntry.name),
          "junction",
        );
      }

      continue;
    }

    if (entry.isDirectory() || entry.isSymbolicLink()) {
      await symlink(sourcePath, destinationPath, "junction");
    }
  }
}

function sourcePosition(
  source: string,
  offset: number,
): { readonly line: number; readonly column: number } {
  let line = 0;
  let column = 0;

  for (let index = 0; index < offset; index += 1) {
    const character = source[index];

    if (character === "\r") {
      line += 1;
      column = 0;
      if (source[index + 1] === "\n") index += 1;
      continue;
    }

    if (character === "\n" || character === "\u2028" || character === "\u2029") {
      line += 1;
      column = 0;
      continue;
    }

    column += 1;
  }

  return { line, column };
}

interface CompiledAssertionFixture {
  readonly source: string;
  readonly javascriptPath: string;
  readonly javascript: string;
  readonly map: Parameters<typeof specializeAssertions>[0]["sourceMap"];
}

async function compileAssertionFixtures(
  workspaceRoot: string,
): Promise<Map<string, CompiledAssertionFixture>> {
  const sourceRoot = join(workspaceRoot, "assertion-ts");
  const outputRoot = join(workspaceRoot, "assertion-js");
  const sources = new Map<string, string>([
    ...[
      ["owner-release", 'typeof release !== "function"', ""],
      ["owner-release-binding", 'typeof other !== "function"', ""],
      ["owner-release-extra", 'typeof release !== "function"', 'throw new TypeError("extra");'],
      ["owner-release-effect", 'typeof observed !== "function"', ""],
      ["owner-release-else", 'typeof release !== "function"', ""],
      ["owner-release-other-class", 'typeof release !== "function"', ""],
    ].map(([name, condition, extra]): [string, string] => [
      name!,
      `declare const __HESPERIA_DEV__: boolean | undefined;
declare function observe(): { release: unknown };
declare const other: unknown;
declare const observed: unknown;
export class ${name === "owner-release-other-class" ? "Other" : "Owner"} {
  onRelease(release: unknown): void {
    if (${condition}) {
      if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
        throw new TypeError("HES-DEV-OWNER-RELEASE: onRelease() expects release to be a function");
        ${extra}
      }
    }${name === "owner-release-else" ? " else { observe(); }" : ""}
  }
}
`,
    ]),
    ["no-guard", `export const retained = "plain 😀";\n`],
    [
      "accepted",
      `declare const __HESPERIA_DEV__: boolean | undefined;
export const sentinel = "retained 😀";

export function check(compute: unknown, schedule: unknown): string {
  if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
    const label = \`plain template\`;
    if (typeof compute !== "function") {
      /* 😀 */ throw new TypeError("HES-DEV-CLIENT-DERIVED: compute must be a function");
    }
    if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
      if (typeof schedule !== "function") {
        throw new TypeError("HES-DEV-CLIENT-EFFECT: schedule must be a function");
      }
    }
  }
  return "retained";
}
`,
    ],
    [
      "var-guard",
      `declare const __HESPERIA_DEV__: boolean | undefined;
export function check(): void {
  if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
    var leaked: number;
  }
}
`,
    ],
    [
      "await-guard",
      `declare const __HESPERIA_DEV__: boolean | undefined;
export {};
if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
  await Promise.resolve();
}
`,
    ],
    [
      "shadowed-type-error",
      `declare const __HESPERIA_DEV__: boolean | undefined;
const TypeError = globalThis.TypeError;
if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
  throw new TypeError("shadowed");
}
export {};
`,
    ],
    [
      "shadowed-flag",
      `const __HESPERIA_DEV__ = true;
if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
  throw new TypeError("shadowed flag");
}
export {};
`,
    ],
    [
      "function-guard",
      `declare const __HESPERIA_DEV__: boolean | undefined;
if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
  function hidden(): void {}
}
export {};
`,
    ],
    [
      "unsupported-call",
      `declare const __HESPERIA_DEV__: boolean | undefined;
declare function mutate(): void;
if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
  mutate();
}
export {};
`,
    ],
    [
      "document-category",
      `declare const __HESPERIA_DEV__: boolean | undefined;
export function check(document: unknown): string {
  if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
    if (document === null || (typeof document !== "object" && typeof document !== "function")) {
      throw new TypeError("HES-DEV-GRAPHQL-DOCUMENT: document must be a non-null object or function");
    }
  }
  return "retained";
}
`,
    ],
    [
      "loose-null-document-category",
      `declare const __HESPERIA_DEV__: boolean | undefined;
export function check(document: unknown): void {
  if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
    if (document == null || (typeof document !== "object" && typeof document !== "function")) {
      throw new TypeError("invalid document");
    }
  }
}
`,
    ],
    [
      "wrong-literal-document-category",
      `declare const __HESPERIA_DEV__: boolean | undefined;
export function check(document: unknown): void {
  if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
    if (document === null || (typeof document !== "object" && typeof document !== "number")) {
      throw new TypeError("invalid document");
    }
  }
}
`,
    ],
    [
      "mismatched-document-category",
      `declare const __HESPERIA_DEV__: boolean | undefined;
declare const candidate: unknown;
export function check(document: unknown): void {
  if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
    if (document === null || (typeof candidate !== "object" && typeof document !== "function")) {
      throw new TypeError("invalid document");
    }
  }
}
`,
    ],
    [
      "member-document-category",
      `declare const __HESPERIA_DEV__: boolean | undefined;
export function check(document: { readonly kind: unknown } | null): void {
  if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
    if (document === null || (typeof document.kind !== "object" && typeof document !== "function")) {
      throw new TypeError("invalid document");
    }
  }
}
`,
    ],
    [
      "template-call-initializer",
      `declare const __HESPERIA_DEV__: boolean | undefined;
declare const sideEffect: any;
if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__) {
  const interpolated = \`\${sideEffect()}\`;
}
export {};
`,
    ],
  ]);

  await mkdir(sourceRoot, { recursive: true });

  for (const [name, source] of sources) await writeFile(join(sourceRoot, `${name}.ts`), source);

  const repositoryRoot = resolve(import.meta.dir, "../..");
  const require = createRequire(import.meta.url);
  const typeScriptManifestPath = require.resolve("typescript/package.json");
  const typeScriptRoot = dirname(typeScriptManifestPath);
  const rootManifest = JSON.parse(await readFile(join(repositoryRoot, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const expectedTypeScript =
    rootManifest.dependencies?.typescript ?? rootManifest.devDependencies?.typescript;
  const typeScriptManifest = JSON.parse(await readFile(typeScriptManifestPath, "utf8")) as {
    version: string;
    bin?: string | Record<string, string>;
  };

  if (!expectedTypeScript || typeScriptManifest.version !== expectedTypeScript) {
    throw new Error(
      `Installed TypeScript ${typeScriptManifest.version} does not match the root pin ${expectedTypeScript ?? "<missing>"}`,
    );
  }

  const configPath = join(workspaceRoot, "assertion-tsconfig.json");

  await writeFile(
    configPath,
    JSON.stringify({
      compilerOptions: {
        target: "ESNext",
        module: "ESNext",
        moduleResolution: "bundler",
        newLine: "crlf",
        sourceMap: true,
        inlineSources: true,
        rootDir: "./assertion-ts",
        outDir: "./assertion-js",
      },
      files: [...sources.keys()].map((name) => `./assertion-ts/${name}.ts`),
    }),
  );

  const typeScriptBin =
    typeof typeScriptManifest.bin === "string"
      ? typeScriptManifest.bin
      : typeScriptManifest.bin?.tsc;

  if (!typeScriptBin) throw new Error("Installed TypeScript package does not expose its tsc CLI");

  const typeScriptCli = resolve(typeScriptRoot, typeScriptBin);
  const compile = Bun.spawnSync(
    [process.execPath, typeScriptCli, "-p", configPath, "--pretty", "false"],
    {
      cwd: workspaceRoot,
      stdout: "pipe",
      stderr: "pipe",
    },
  );

  if (!compile.success) {
    throw new Error(
      `Pinned TypeScript CLI failed to emit assertion fixtures:\n${new TextDecoder().decode(compile.stdout)}\n${new TextDecoder().decode(compile.stderr)}`,
    );
  }

  const fixtures = new Map<string, CompiledAssertionFixture>();

  for (const [name, source] of sources) {
    const javascriptPath = join(outputRoot, `${name}.js`);
    const javascript = await readFile(javascriptPath, "utf8");
    const sourceMap = JSON.parse(await readFile(`${javascriptPath}.map`, "utf8")) as Parameters<
      typeof specializeAssertions
    >[0]["sourceMap"];

    fixtures.set(name, { source, javascriptPath, javascript, map: sourceMap });
  }

  return fixtures;
}

interface EmittedRuntimeDom {
  readonly outputRoot: string;
  readonly source: string;
  readonly javascriptPath: string;
  readonly javascript: string;
  readonly sourceMap: Parameters<typeof specializeAssertions>[0]["sourceMap"];
}

interface MutableSourceMap extends Record<string, unknown> {
  readonly version: 3;
  readonly file: string;
  readonly sources: string[];
  readonly names: string[];
  readonly sourcesContent: string[];
  readonly mappings: string;
  readonly sourceRoot?: string;
}

async function compileRuntimeDom(workspaceRoot: string): Promise<EmittedRuntimeDom> {
  const repositoryRoot = resolve(import.meta.dir, "../..");
  const packageRoot = join(repositoryRoot, "packages", "hesperia");
  const sourcePath = join(packageRoot, "src", "runtime", "dom.ts");
  const source = await readFile(sourcePath, "utf8");
  const outputRoot = join(workspaceRoot, "hesperia-runtime");
  const runtimeDirectory = join(outputRoot, "dist", "runtime");
  const require = createRequire(import.meta.url);
  const typeScriptManifestPath = require.resolve("typescript/package.json");
  const typeScriptRoot = dirname(typeScriptManifestPath);
  const rootManifest = JSON.parse(await readFile(join(repositoryRoot, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const expectedTypeScript =
    rootManifest.dependencies?.typescript ?? rootManifest.devDependencies?.typescript;
  const typeScriptManifest = JSON.parse(await readFile(typeScriptManifestPath, "utf8")) as {
    version: string;
    bin?: string | Record<string, string>;
  };

  if (!expectedTypeScript || typeScriptManifest.version !== expectedTypeScript) {
    throw new Error(
      `Installed TypeScript ${typeScriptManifest.version} does not match the root pin ${expectedTypeScript ?? "<missing>"}`,
    );
  }

  const typeScriptBin =
    typeof typeScriptManifest.bin === "string"
      ? typeScriptManifest.bin
      : typeScriptManifest.bin?.tsc;

  if (!typeScriptBin) throw new Error("Installed TypeScript package does not expose its tsc CLI");

  await mkdir(runtimeDirectory, { recursive: true });
  await symlink(
    join(repositoryRoot, "node_modules"),
    join(workspaceRoot, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await writeFile(
    join(outputRoot, "package.json"),
    await readFile(join(packageRoot, "package.json")),
  );

  const configPath = join(workspaceRoot, "hesperia-runtime-tsconfig.json");

  await writeFile(
    configPath,
    JSON.stringify({
      extends: join(packageRoot, "tsconfig.build.json"),
      compilerOptions: {
        outDir: join(outputRoot, "dist"),
        sourceMap: true,
        inlineSources: true,
        declaration: false,
      },
    }),
  );

  const compile = Bun.spawnSync(
    [
      process.execPath,
      resolve(typeScriptRoot, typeScriptBin),
      "-p",
      configPath,
      "--pretty",
      "false",
    ],
    {
      cwd: repositoryRoot,
      stdout: "pipe",
      stderr: "pipe",
    },
  );

  if (!compile.success) {
    throw new Error(
      `Pinned TypeScript CLI failed to emit the real runtime DOM module:\n${new TextDecoder().decode(compile.stdout)}\n${new TextDecoder().decode(compile.stderr)}`,
    );
  }

  const javascriptPath = join(runtimeDirectory, "dom.js");
  const javascript = await readFile(javascriptPath, "utf8");
  const sourceMap = JSON.parse(await readFile(`${javascriptPath}.map`, "utf8")) as Parameters<
    typeof specializeAssertions
  >[0]["sourceMap"];

  return { outputRoot, source, javascriptPath, javascript, sourceMap };
}

async function writeRuntimeWarningProfiles(
  outputRoot: string,
  developmentPackageRoot: string,
  productionPackageRoot: string,
): Promise<void> {
  const manifest = JSON.parse(await readFile(join(outputRoot, "package.json"), "utf8")) as Record<
    string,
    unknown
  >;
  const selectConditions = (value: unknown, development: boolean): unknown => {
    if (Array.isArray(value)) return value.map((entry) => selectConditions(entry, development));
    if (value === null || typeof value !== "object") return value;

    const conditions = value as Record<string, unknown>;

    if (development && Object.hasOwn(conditions, "development")) {
      return selectConditions(conditions.development, development);
    }

    return Object.fromEntries(
      Object.entries(conditions)
        .filter(([condition]) => condition !== "development")
        .map(([condition, entry]) => [condition, selectConditions(entry, development)]),
    );
  };
  const normalRoot = join(outputRoot, "dist");
  const developmentRoot = join(developmentPackageRoot, "dist", "development");
  const productionRoot = join(productionPackageRoot, "dist");

  for (const [packageRoot, development] of [
    [developmentPackageRoot, true],
    [productionPackageRoot, false],
  ] as const) {
    await mkdir(packageRoot, { recursive: true });
    await writeFile(
      join(packageRoot, "package.json"),
      JSON.stringify({
        ...manifest,
        imports: selectConditions(manifest.imports, development),
        exports: selectConditions(manifest.exports, development),
      }),
    );
  }

  await copySourceTree(normalRoot, developmentRoot);
  await copySourceTree(normalRoot, productionRoot);

  const specializeDirectory = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const originalPath = join(directory, entry.name);

      if (entry.isDirectory()) {
        await specializeDirectory(originalPath);
        continue;
      }

      if (!entry.isFile() || !entry.name.endsWith(".js")) continue;

      const relativePath = relative(normalRoot, originalPath);
      const developmentPath = join(developmentRoot, relativePath);
      const productionPath = join(productionRoot, relativePath);
      const result = specializeAssertions({
        filename: originalPath,
        sourceBytes: await readFile(originalPath),
        sourceMap: JSON.parse(await readFile(`${originalPath}.map`, "utf8")) as Parameters<
          typeof specializeAssertions
        >[0]["sourceMap"],
        originalJavaScriptUrl: pathToFileURL(originalPath).href,
        originalMapUrl: pathToFileURL(`${originalPath}.map`).href,
        developmentJavaScriptUrl: pathToFileURL(developmentPath).href,
        developmentMapUrl: pathToFileURL(`${developmentPath}.map`).href,
        productionJavaScriptUrl: pathToFileURL(productionPath).href,
        productionMapUrl: pathToFileURL(`${productionPath}.map`).href,
      });

      await writeFile(developmentPath, result.development.code);
      await writeFile(`${developmentPath}.map`, JSON.stringify(result.development.composedMap));
      await writeFile(productionPath, result.production.code);
      await writeFile(`${productionPath}.map`, JSON.stringify(result.production.composedMap));
    }
  };

  await specializeDirectory(normalRoot);
}

interface RuntimeWarningOptions {
  readonly development?: boolean | null;
  readonly onError?: (error: unknown) => void;
  readonly warn?: (message: string) => void;
}

interface RuntimeWarningModule {
  createRuntimeRoot(
    container: HappyDomWindow["document"],
    options: RuntimeWarningOptions,
  ): {
    readonly context: { readonly warn: (message: string) => void };
    readonly owner: { dispose(reason?: unknown): void };
  };
}

function invokeRuntimeWarning(
  module: RuntimeWarningModule,
  window: HappyDomWindow,
  options: RuntimeWarningOptions,
  message: string,
  afterCreate?: () => void,
  sequence: string[] = [],
): string[] {
  const eventMessages: string[] = [];
  const listener = (event: InstanceType<HappyDomWindow["Event"]>) => {
    if (event instanceof window.CustomEvent && typeof event.detail === "string") {
      eventMessages.push(event.detail);
    }

    sequence.push("event");
  };

  window.addEventListener("hesperia:warning", listener);

  let root: ReturnType<RuntimeWarningModule["createRuntimeRoot"]> | undefined;
  const failures: unknown[] = [];

  try {
    root = module.createRuntimeRoot(window.document, options);
    afterCreate?.();
    root.context.warn(message);
  } catch (error) {
    failures.push(error);
  }

  try {
    root?.owner.dispose();
  } catch (error) {
    failures.push(error);
  }

  try {
    window.removeEventListener("hesperia:warning", listener);
  } catch (error) {
    failures.push(error);
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Runtime warning operation and cleanup failed", {
      cause: failures[0],
    });

  return eventMessages;
}

function replaceDevelopmentMarker(descriptor: PropertyDescriptor | undefined): () => void {
  const target = globalThis as typeof globalThis & Record<string, unknown>;
  const previous = Object.getOwnPropertyDescriptor(target, "__HESPERIA_DEV__");

  if (previous && !previous.configurable)
    throw new Error("The development marker cannot be safely isolated for this test");

  if (descriptor) Object.defineProperty(target, "__HESPERIA_DEV__", descriptor);
  else Reflect.deleteProperty(target, "__HESPERIA_DEV__");

  return () => {
    if (previous) Object.defineProperty(target, "__HESPERIA_DEV__", previous);
    else Reflect.deleteProperty(target, "__HESPERIA_DEV__");
  };
}

function packageManifest(
  name: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    name,
    files: ["dist"],
    exports: {
      ".": { types: "./dist/index.d.ts", import: "./dist/index.js" },
    },
    scripts: { build: "bunx --bun --no-install tsc -p tsconfig.build.json" },
    ...overrides,
  };
}

type NeutralMainGate = "tooling-main" | "creator-main" | "language-server-main";

interface ParsedNeutralMainFixture {
  readonly program: unknown;
  readonly importExpression: Record<string, unknown>;
}

// This is the emitted helper initializer captured from pinned TypeScript 7.0.2 output.
const pinnedTypeScriptHelper = [
  "var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {",
  '    if (typeof path === "string" && /^\\.\\.?\\//.test(path)) {',
  "        return path.replace(/\\.(tsx)$|((?:\\.d)?)((?:\\.[^./]+?)?)\\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {",
  '            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");',
  "        });",
  "    }",
  "    return path;",
  "};",
].join("\n");

function isNeutralFixtureRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function visitNeutralFixtureAst(
  value: unknown,
  visit: (node: Record<string, unknown>) => void,
  seen: Set<object>,
): void {
  if (typeof value !== "object" || value === null || seen.has(value)) return;

  seen.add(value);

  if (Array.isArray(value)) {
    for (const child of value) visitNeutralFixtureAst(child, visit, seen);

    return;
  }

  if (!isNeutralFixtureRecord(value)) return;

  const node = value;

  if (typeof node.type === "string") visit(node);

  for (const child of Object.values(node)) visitNeutralFixtureAst(child, visit, seen);
}

function parseNeutralMainFixture(
  source: string,
  sourceType: "module" | "script" = "module",
): ParsedNeutralMainFixture {
  const parsed = parseSync("neutral-main-emitted-fixture.js", source, {
    lang: "js",
    sourceType,
    range: true,
  });

  if (parsed.errors.length > 0) {
    throw new Error("Expected a syntactically valid OXC-parsed neutral main fixture");
  }

  const imports: Record<string, unknown>[] = [];

  visitNeutralFixtureAst(
    parsed.program,
    (node) => {
      if (node.type === "ImportExpression") imports.push(node);
    },
    new Set(),
  );

  if (imports.length !== 1) {
    throw new Error("Expected exactly one dynamic import in the neutral main fixture");
  }

  const [importExpression] = imports;

  if (!importExpression) {
    throw new Error("Expected the neutral main fixture import expression");
  }

  return { program: parsed.program, importExpression };
}

function neutralMainSource(importSource: string, helper = "", extra = ""): string {
  const helperSource = helper.length > 0 ? helper + "\n" : "";

  return (
    helperSource +
    'const admittedMainURL = "file:///application/main.js";\n' +
    'const mainUrl = "file:///application/main.js";\n' +
    "async function loadMain() {\n" +
    "  const implementation = await import(" +
    importSource +
    ");\n" +
    "  return implementation;\n" +
    "}\n" +
    extra
  );
}

function replaceNeutralFixtureOnce(source: string, original: string, replacement: string): string {
  const index = source.indexOf(original);

  if (index < 0 || source.indexOf(original, index + original.length) >= 0) {
    throw new Error("Expected one fixture segment to replace");
  }

  return source.slice(0, index) + replacement + source.slice(index + original.length);
}

function matchesNeutralFixture(
  source: string,
  gate: NeutralMainGate,
  sourceType: "module" | "script" = "module",
): boolean {
  const fixture = parseNeutralMainFixture(source, sourceType);

  return matchesNeutralMainImport(fixture.program, fixture.importExpression, gate);
}

test("neutral main matcher authenticates the pinned TypeScript helper and rejects malformed wrappers", () => {
  const accepted = [
    {
      name: "Tooling direct admitted URL",
      gate: "tooling-main",
      source: neutralMainSource("admittedMainURL"),
    },
    {
      name: "Tooling direct form ignores an unrelated helper declaration",
      gate: "tooling-main",
      source: neutralMainSource("admittedMainURL", pinnedTypeScriptHelper),
    },
    {
      name: "Creator direct admitted URL",
      gate: "creator-main",
      source: neutralMainSource("mainUrl"),
    },
    {
      name: "language server direct resolver call preserves its existing argument behavior",
      gate: "language-server-main",
      source: neutralMainSource('resolveAdmittedMain("legacy")'),
    },
    {
      name: "Tooling pinned TypeScript helper",
      gate: "tooling-main",
      source: neutralMainSource(
        "__rewriteRelativeImportExtension(admittedMainURL, true)",
        pinnedTypeScriptHelper,
      ),
    },
    {
      name: "Creator pinned TypeScript helper",
      gate: "creator-main",
      source: neutralMainSource(
        "__rewriteRelativeImportExtension(mainUrl, true)",
        pinnedTypeScriptHelper,
      ),
    },
    {
      name: "language server pinned helper preserves inner resolver call arity",
      gate: "language-server-main",
      source: neutralMainSource(
        '__rewriteRelativeImportExtension(resolveAdmittedMain("legacy"), true)',
        pinnedTypeScriptHelper,
      ),
    },
  ] as const;
  const acceptedResults = accepted.map((fixture) => ({
    name: fixture.name,
    matches: matchesNeutralFixture(fixture.source, fixture.gate),
  }));

  expect(acceptedResults).toEqual(
    accepted.map((fixture) => ({
      name: fixture.name,
      matches: true,
    })),
  );

  const toolingImport = "__rewriteRelativeImportExtension(admittedMainURL, true)";
  const toolingHelper = neutralMainSource(toolingImport, pinnedTypeScriptHelper);
  const changedBody = replaceNeutralFixtureOnce(
    pinnedTypeScriptHelper,
    "    return path;",
    '    return path + ".js";',
  );
  const changedBootstrap = replaceNeutralFixtureOnce(
    pinnedTypeScriptHelper,
    "this.__rewriteRelativeImportExtension",
    "this.__rewriteRelativeImportExtensionChanged",
  );
  const invalid = [
    {
      name: "changed compiler helper body",
      source: neutralMainSource(toolingImport, changedBody),
    },
    {
      name: "changed compiler bootstrap binding",
      source: neutralMainSource(toolingImport, changedBootstrap),
    },
    {
      name: "helper declared with a different binding kind",
      source: replaceNeutralFixtureOnce(
        toolingHelper,
        "var __rewriteRelativeImportExtension",
        "const __rewriteRelativeImportExtension",
      ),
    },
    {
      name: "duplicate helper declaration",
      source: neutralMainSource(
        toolingImport,
        pinnedTypeScriptHelper,
        "\nvar __rewriteRelativeImportExtension = function () { return undefined; };\n",
      ),
    },
    {
      name: "helper declared only in a nested scope",
      source:
        "function declareHelper() {\n" +
        pinnedTypeScriptHelper +
        "\n}\n" +
        neutralMainSource(toolingImport),
    },
    {
      name: "helper aliased",
      source: neutralMainSource(
        toolingImport,
        pinnedTypeScriptHelper,
        "\nconst rewriteAlias = __rewriteRelativeImportExtension;\n",
      ),
    },
    {
      name: "helper shadowed in a nested function",
      source: neutralMainSource(
        toolingImport,
        pinnedTypeScriptHelper,
        "\nfunction shadow(__rewriteRelativeImportExtension) { return __rewriteRelativeImportExtension; }\n",
      ),
    },
    {
      name: "helper reassigned",
      source: neutralMainSource(
        toolingImport,
        pinnedTypeScriptHelper,
        "\n__rewriteRelativeImportExtension = undefined;\n",
      ),
    },
    {
      name: "helper updated",
      source: neutralMainSource(
        toolingImport,
        pinnedTypeScriptHelper,
        "\n__rewriteRelativeImportExtension++;\n",
      ),
    },
    {
      name: "helper call has no arguments",
      source: neutralMainSource("__rewriteRelativeImportExtension()", pinnedTypeScriptHelper),
    },
    {
      name: "helper call is missing its preserve flag",
      source: neutralMainSource(
        "__rewriteRelativeImportExtension(admittedMainURL)",
        pinnedTypeScriptHelper,
      ),
    },
    {
      name: "helper call has an extra argument",
      source: neutralMainSource(
        "__rewriteRelativeImportExtension(admittedMainURL, true, false)",
        pinnedTypeScriptHelper,
      ),
    },
    {
      name: "helper call has the wrong preserve flag",
      source: neutralMainSource(
        "__rewriteRelativeImportExtension(admittedMainURL, false)",
        pinnedTypeScriptHelper,
      ),
    },
    {
      name: "helper call has a nonliteral preserve flag",
      source: neutralMainSource(
        "__rewriteRelativeImportExtension(admittedMainURL, preserveJsx)",
        pinnedTypeScriptHelper,
      ),
    },
    {
      name: "helper call is nested inside another compiler helper call",
      source: neutralMainSource(
        "__rewriteRelativeImportExtension(__rewriteRelativeImportExtension(admittedMainURL, true), true)",
        pinnedTypeScriptHelper,
      ),
    },
    {
      name: "helper call receives a different admitted URL expression",
      source: neutralMainSource(
        "__rewriteRelativeImportExtension(otherURL, true)",
        pinnedTypeScriptHelper,
      ),
    },
    {
      name: "helper call is optional",
      source: neutralMainSource(
        "__rewriteRelativeImportExtension?.(admittedMainURL, true)",
        pinnedTypeScriptHelper,
      ),
    },
    {
      name: "helper call is inside a general wrapper",
      source: neutralMainSource(
        "wrap(__rewriteRelativeImportExtension(admittedMainURL, true))",
        pinnedTypeScriptHelper,
      ),
    },
  ] as const;
  const rejectedResults = invalid.map((fixture) => ({
    name: fixture.name,
    matches: matchesNeutralFixture(fixture.source, "tooling-main"),
  }));

  expect(rejectedResults).toEqual(
    invalid.map((fixture) => ({
      name: fixture.name,
      matches: false,
    })),
  );

  expect(
    matchesNeutralFixture(
      neutralMainSource(toolingImport, pinnedTypeScriptHelper),
      "tooling-main",
      "script",
    ),
  ).toBe(false);

  const callerMismatches = [
    {
      name: "Creator helper receives the Tooling URL binding",
      gate: "creator-main",
      source: neutralMainSource(
        "__rewriteRelativeImportExtension(admittedMainURL, true)",
        pinnedTypeScriptHelper,
      ),
    },
    {
      name: "language server helper receives a different resolver call",
      gate: "language-server-main",
      source: neutralMainSource(
        "__rewriteRelativeImportExtension(resolveOtherMain(), true)",
        pinnedTypeScriptHelper,
      ),
    },
    {
      name: "Creator direct import uses the Tooling URL binding",
      gate: "creator-main",
      source: neutralMainSource("admittedMainURL"),
    },
    {
      name: "language server direct import uses a different resolver",
      gate: "language-server-main",
      source: neutralMainSource("resolveOtherMain()"),
    },
  ] as const;
  const callerMismatchResults = callerMismatches.map((fixture) => ({
    name: fixture.name,
    matches: matchesNeutralFixture(fixture.source, fixture.gate),
  }));

  expect(callerMismatchResults).toEqual(
    callerMismatches.map((fixture) => ({
      name: fixture.name,
      matches: false,
    })),
  );
});

test("the integrated check shares its build and standalone editor checks build first", async () => {
  const { scripts } = await Bun.file(new URL("../../package.json", import.meta.url)).json();
  const steps = scripts.check.split(" && ");

  expect(steps[0]).toBe("bun run build");
  expect(steps.filter((step: string) => step === "bun run build")).toHaveLength(1);

  for (const command of ["test:editor", "test:editor:installed"]) {
    const built = `${command}:built`;

    expect(scripts[command]).toBe(`bun run build && bun run ${built}`);
    expect(scripts[built]).not.toContain("bun run build");
    expect(steps).toContain(`bun run ${built}`);
    expect(steps).not.toContain(`bun run ${command}`);
  }
});

test("root build inventory includes every immediate publishable package and emitted output", async () => {
  const workspaceRoot = resolve(import.meta.dir, "../..");
  const rootManifest = JSON.parse(await readFile(join(workspaceRoot, "package.json"), "utf8")) as {
    scripts?: Record<string, string>;
  };

  expect(rootManifest.scripts?.build).toBe("bun run scripts/build-packages.ts");

  const packageDirectories = await readdir(join(workspaceRoot, "packages"), {
    withFileTypes: true,
  });
  const declaredPublicNames: string[] = [];

  for (const directory of packageDirectories) {
    if (!directory.isDirectory()) continue;

    const manifestPath = join(workspaceRoot, "packages", directory.name, "package.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      name: string;
      private?: boolean;
    };

    if (manifest.private !== true) declaredPublicNames.push(manifest.name);
  }

  const plan = await discoverPackageBuildPlan(workspaceRoot);

  expect(plan.map((target) => target.name).sort()).toStrictEqual(declaredPublicNames.sort());

  const languageServer = plan.find((target) => target.name === "@hesperia/language-server");

  expect(languageServer?.exportTargets).toContain("./dist/index.d.ts");

  expect(languageServer?.binTargets).toStrictEqual(["./dist/cli.js"]);

  for (let index = 0; index < plan.length; index += 1) {
    const target = plan[index];

    if (!target) throw new Error(`Missing package build target at ${index}`);

    for (const dependency of target.workspaceDependencies) {
      expect(plan.findIndex((candidate) => candidate.name === dependency)).toBeLessThan(index);
    }

    await validatePackageBuildOutputs(target);
  }
});

test(
  "staged type mapping compiles an actual package self-export with dist absent",
  async () => {
    await withWorkspace(async (workspaceRoot) => {
      const repositoryRoot = resolve(import.meta.dir, "../..");
      const sourcePackageRoot = join(repositoryRoot, "packages", "hesperia");
      const packageRoot = join(workspaceRoot, "packages", "hesperia");

      await mkdir(packageRoot, { recursive: true });
      await copyFile(join(repositoryRoot, "tsconfig.json"), join(workspaceRoot, "tsconfig.json"));
      await copyFile(join(sourcePackageRoot, "package.json"), join(packageRoot, "package.json"));
      await copyFile(
        join(sourcePackageRoot, "tsconfig.build.json"),
        join(packageRoot, "tsconfig.build.json"),
      );
      await copySourceTree(join(sourcePackageRoot, "src"), join(packageRoot, "src"));
      const isolatedNodeModules = join(workspaceRoot, "node_modules");

      await linkInstalledDependencies(join(repositoryRoot, "node_modules"), isolatedNodeModules);
      expect(await readdir(isolatedNodeModules)).not.toContain("hesperia");

      expect(await readdir(packageRoot)).not.toContain("dist");

      const require = createRequire(import.meta.url);
      const typeScriptManifestPath = require.resolve("typescript/package.json");
      const typeScriptRoot = dirname(typeScriptManifestPath);
      const rootManifest = JSON.parse(
        await readFile(join(repositoryRoot, "package.json"), "utf8"),
      ) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const expectedTypeScript =
        rootManifest.dependencies?.typescript ?? rootManifest.devDependencies?.typescript;
      const typeScriptManifest = JSON.parse(await readFile(typeScriptManifestPath, "utf8")) as {
        version: string;
        bin?: string | Record<string, string>;
      };

      if (!expectedTypeScript || typeScriptManifest.version !== expectedTypeScript) {
        throw new Error(
          `Installed TypeScript ${typeScriptManifest.version} does not match the root pin ${expectedTypeScript ?? "<missing>"}`,
        );
      }

      const typeScriptBin =
        typeof typeScriptManifest.bin === "string"
          ? typeScriptManifest.bin
          : typeScriptManifest.bin?.tsc;

      if (!typeScriptBin)
        throw new Error("Installed TypeScript package does not expose its tsc CLI");

      const typeScriptCli = resolve(typeScriptRoot, typeScriptBin);
      const outputRoot = join(packageRoot, ".hesperia-profile-stage-self-export", "dist");
      const generatedConfigParent = join(packageRoot, ".hesperia");

      await mkdir(generatedConfigParent, { recursive: true });

      const prepared = await prepareStagedPrivateTypeConfig({
        packageRoot,
        buildConfigPath: "tsconfig.build.json",
        generatedConfigPath: ".hesperia/staged-self-export-types.json",
      });

      try {
        const compile = Bun.spawnSync(
          [
            process.execPath,
            "run",
            typeScriptCli,
            "-p",
            prepared.configPath,
            "--outDir",
            outputRoot,
            "--sourceMap",
            "--inlineSources",
            "--pretty",
            "false",
          ],
          {
            cwd: packageRoot,
            stdout: "pipe",
            stderr: "pipe",
          },
        );

        if (!compile.success) {
          throw new Error(
            `Pinned TypeScript failed to compile Hesperia from staged source with dist absent:\n` +
              `${new TextDecoder().decode(compile.stdout)}\n${new TextDecoder().decode(compile.stderr)}`,
          );
        }

        const runtimeOutput = join(outputRoot, "runtime");
        const retirementJavaScript = await readFile(join(runtimeOutput, "retirement.js"), "utf8");

        expect((await stat(join(runtimeOutput, "retirement.d.ts"))).isFile()).toBe(true);
        expect((await stat(join(runtimeOutput, "server-intrinsics.native.d.ts"))).isFile()).toBe(
          true,
        );
        expect(retirementJavaScript).toContain('from "hesperia/internal/server-intrinsics"');
        expect(await readdir(packageRoot)).not.toContain("dist");
      } finally {
        await prepared.dispose();
      }
    });
  },
  { timeout: 30_000 },
);

test("build order follows workspace dependencies and development dependencies", async () => {
  await withWorkspace(async (workspaceRoot) => {
    await writePackage(workspaceRoot, "application", {
      ...packageManifest("@fixture/application"),
      dependencies: { "@fixture/adapter": "workspace:*" },
    });

    await writePackage(workspaceRoot, "adapter", {
      ...packageManifest("@fixture/adapter"),
      devDependencies: { "@fixture/base": "workspace:*" },
    });

    await writePackage(workspaceRoot, "base", packageManifest("@fixture/base"));

    const plan = await discoverPackageBuildPlan(workspaceRoot);

    expect(plan.map((target) => target.name)).toStrictEqual([
      "@fixture/base",
      "@fixture/adapter",
      "@fixture/application",
    ]);
  });
});

test("a publishable package without a build script fails inventory discovery", async () => {
  await withWorkspace(async (workspaceRoot) => {
    await writePackage(workspaceRoot, "missing-build", {
      ...packageManifest("@fixture/missing-build"),
      scripts: {},
    });

    await expect(discoverPackageBuildPlan(workspaceRoot)).rejects.toThrow(
      "Publishable package @fixture/missing-build is missing a build script",
    );
  });
});

test("a publishable package without exports or a bin command fails inventory discovery", async () => {
  await withWorkspace(async (workspaceRoot) => {
    await writePackage(workspaceRoot, "missing-exports", {
      ...packageManifest("@fixture/missing-exports"),
      exports: undefined,
    });

    await expect(discoverPackageBuildPlan(workspaceRoot)).rejects.toThrow(
      "Publishable package @fixture/missing-exports must declare exports or a bin command",
    );
  });
});

test("a command-only package can declare a string bin target without exports", async () => {
  await withWorkspace(async (workspaceRoot) => {
    await writePackage(workspaceRoot, "command", {
      name: "@fixture/command",
      private: false,
      files: ["dist"],
      bin: "./dist/cli.js",
      scripts: { build: "bun build" },
    });

    const [target] = await discoverPackageBuildPlan(workspaceRoot);

    if (!target) throw new Error("Expected one package build target");

    expect(target.exportTargets).toStrictEqual([]);

    expect(target.binTargets).toStrictEqual(["./dist/cli.js"]);

    await expect(validatePackageBuildOutputs(target)).rejects.toThrow(
      "Build for @fixture/command did not emit bin target ./dist/cli.js",
    );

    await mkdir(join(target.packageRoot, "dist"), { recursive: true });

    await writeFile(join(target.packageRoot, "dist/cli.js"), "#!/usr/bin/env node\n");

    await expect(validatePackageBuildOutputs(target)).resolves.toBeUndefined();
  });
});

test("a command-only package accepts npm bin maps and rejects targets outside dist", async () => {
  await withWorkspace(async (workspaceRoot) => {
    await writePackage(workspaceRoot, "commands", {
      name: "@fixture/commands",
      files: ["dist"],
      bin: { "fixture-command": "./dist/cli.js" },
      scripts: { build: "bun build" },
    });

    const [target] = await discoverPackageBuildPlan(workspaceRoot);

    expect(target?.binTargets).toStrictEqual(["./dist/cli.js"]);
  });
});

test("bin targets must be explicit dist files contained by dist", async () => {
  await withWorkspace(async (workspaceRoot) => {
    await writePackage(workspaceRoot, "commands", {
      name: "@fixture/commands",
      files: ["dist"],
      bin: { "fixture-command": "./dist/../outside/cli.js" },
      scripts: { build: "bun build" },
    });

    await expect(discoverPackageBuildPlan(workspaceRoot)).rejects.toThrow(
      "Bin target ./dist/../outside/cli.js for @fixture/commands escapes its dist directory",
    );
  });
});

test("a publishable package must include dist in its packed files", async () => {
  await withWorkspace(async (workspaceRoot) => {
    await writePackage(workspaceRoot, "missing-dist", {
      ...packageManifest("@fixture/missing-dist"),
      files: ["README.md"],
    });

    await expect(discoverPackageBuildPlan(workspaceRoot)).rejects.toThrow(
      "Publishable package @fixture/missing-dist must include dist in files",
    );
  });
});

test("a publishable package must declare root export types", async () => {
  await withWorkspace(async (workspaceRoot) => {
    await writePackage(workspaceRoot, "missing-types", {
      ...packageManifest("@fixture/missing-types"),
      exports: { ".": { import: "./dist/index.js" } },
    });

    await expect(discoverPackageBuildPlan(workspaceRoot)).rejects.toThrow(
      'Publishable package @fixture/missing-types must declare exports["."].types',
    );
  });
});

test("package build discovery validates conditional declaration targets", async () => {
  await withWorkspace(async (workspaceRoot) => {
    await writePackage(workspaceRoot, "workerd", {
      ...packageManifest("@fixture/workerd"),
      exports: {
        ".": {
          types: { workerd: "./dist/index.d.ts", default: null },
          workerd: "./dist/index.js",
          default: null,
        },
      },
    });

    const [target] = await discoverPackageBuildPlan(workspaceRoot);

    if (!target) throw new Error("Expected the Workerd package build target");

    await mkdir(join(target.packageRoot, "dist"), { recursive: true });

    await expect(validatePackageBuildOutputs(target)).rejects.toThrow(
      "Build for @fixture/workerd did not emit ./dist/index.d.ts",
    );

    await writeFile(join(target.packageRoot, "dist/index.d.ts"), "export {};\n");

    await expect(validatePackageBuildOutputs(target)).rejects.toThrow(
      "Build for @fixture/workerd did not emit ./dist/index.js",
    );

    await writeFile(join(target.packageRoot, "dist/index.js"), "export {};\n");
    await expect(validatePackageBuildOutputs(target)).resolves.toBeUndefined();

    await writePackage(workspaceRoot, "no-conditional-types", {
      ...packageManifest("@fixture/no-conditional-types"),
      exports: { ".": { types: { workerd: null, default: null }, workerd: "./dist/index.js" } },
    });

    await expect(discoverPackageBuildPlan(workspaceRoot)).rejects.toThrow(
      'Publishable package @fixture/no-conditional-types must declare exports["."].types',
    );
  });
});

test("cyclic workspace build dependencies fail inventory discovery", async () => {
  await withWorkspace(async (workspaceRoot) => {
    await writePackage(workspaceRoot, "left", {
      ...packageManifest("@fixture/left"),
      dependencies: { "@fixture/right": "workspace:*" },
    });

    await writePackage(workspaceRoot, "right", {
      ...packageManifest("@fixture/right"),
      devDependencies: { "@fixture/left": "workspace:*" },
    });

    await expect(discoverPackageBuildPlan(workspaceRoot)).rejects.toThrow(
      "Cyclic workspace build dependencies: @fixture/left, @fixture/right",
    );
  });
});

test("post-build validation requires every declared export file under dist", async () => {
  await withWorkspace(async (workspaceRoot) => {
    await writePackage(workspaceRoot, "missing-output", packageManifest("@fixture/missing-output"));

    const [target] = await discoverPackageBuildPlan(workspaceRoot);

    if (!target) throw new Error("Expected one package build target");

    await expect(validatePackageBuildOutputs(target)).rejects.toThrow(
      "Build for @fixture/missing-output did not emit ./dist/index.d.ts",
    );

    await mkdir(join(target.packageRoot, "dist"), { recursive: true });

    await writeFile(join(target.packageRoot, "dist/index.d.ts"), "export {};");

    await writeFile(join(target.packageRoot, "dist/index.js"), "export {};");

    await expect(validatePackageBuildOutputs(target)).resolves.toBeUndefined();
  });
});

test("packages with exports and a bin validate both emitted interfaces", async () => {
  await withWorkspace(async (workspaceRoot) => {
    await writePackage(workspaceRoot, "both", {
      ...packageManifest("@fixture/both"),
      bin: { "fixture-both": "./dist/cli.js" },
    });

    const [target] = await discoverPackageBuildPlan(workspaceRoot);

    if (!target) throw new Error("Expected one package build target");

    await mkdir(join(target.packageRoot, "dist"), { recursive: true });

    await writeFile(join(target.packageRoot, "dist/index.d.ts"), "export {};");

    await writeFile(join(target.packageRoot, "dist/index.js"), "export {};");

    await expect(validatePackageBuildOutputs(target)).rejects.toThrow(
      "Build for @fixture/both did not emit bin target ./dist/cli.js",
    );

    await writeFile(join(target.packageRoot, "dist/cli.js"), "#!/usr/bin/env node\n");

    await expect(validatePackageBuildOutputs(target)).resolves.toBeUndefined();
  });
});

test("assertion specialization preserves admitted behavior and rejects unsafe emitted guards", async () => {
  await withWorkspace(async (workspaceRoot) => {
    const fixtures = await compileAssertionFixtures(workspaceRoot);
    const accepted = fixtures.get("accepted");

    if (!accepted) throw new Error("Expected the accepted TypeScript fixture");

    const outputPaths = (
      fixture: CompiledAssertionFixture,
      profile: "development" | "production",
    ) => {
      const javascriptPath = join(
        workspaceRoot,
        "specialized",
        profile,
        `${basename(fixture.javascriptPath, ".js")} #1.${profile === "development" ? "dev" : "prod"}.mjs`,
      );

      return {
        javascriptPath,
        mapPath: `${javascriptPath}.map`,
      };
    };
    const inputFor = (
      fixture: CompiledAssertionFixture,
      sourceMap: CompiledAssertionFixture["map"] = fixture.map,
    ) => {
      const development = outputPaths(fixture, "development");
      const production = outputPaths(fixture, "production");

      return {
        filename: fixture.javascriptPath,
        sourceBytes: new TextEncoder().encode(fixture.javascript),
        sourceMap,
        originalJavaScriptUrl: pathToFileURL(fixture.javascriptPath).href,
        originalMapUrl: pathToFileURL(`${fixture.javascriptPath}.map`).href,
        developmentJavaScriptUrl: pathToFileURL(development.javascriptPath).href,
        developmentMapUrl: pathToFileURL(development.mapPath).href,
        productionJavaScriptUrl: pathToFileURL(production.javascriptPath).href,
        productionMapUrl: pathToFileURL(production.mapPath).href,
      };
    };

    const ownerInput = (name: string) => {
      const fixture = fixtures.get(name);

      if (!fixture || typeof fixture.map === "string" || fixture.map.sources.length !== 1) {
        throw new Error(`Expected a single-source ${name} fixture`);
      }

      return inputFor(fixture, {
        ...fixture.map,
        sources: [
          pathToFileURL(join(workspaceRoot, "packages/hesperia/src/runtime/owner.ts")).href,
        ],
      });
    };
    const ownerRelease = specializeAssertions(ownerInput("owner-release"));

    expect(ownerRelease.development.code).toContain('typeof release !== "function"');
    expect(ownerRelease.development.code).toContain("HES-DEV-OWNER-RELEASE");
    expect(ownerRelease.production.code).not.toContain('typeof release !== "function"');
    expect(ownerRelease.production.code).not.toContain("HES-DEV-OWNER-RELEASE");

    const ownerFixture = fixtures.get("owner-release")!;
    const ownerDevelopmentPath = outputPaths(ownerFixture, "development").javascriptPath;

    await mkdir(dirname(ownerDevelopmentPath), { recursive: true });
    await writeFile(ownerDevelopmentPath, ownerRelease.development.code);
    const ownerDevelopment = (await import(pathToFileURL(ownerDevelopmentPath).href)) as {
      Owner: new () => { onRelease(release: unknown): void };
    };
    const releaseOwner = new ownerDevelopment.Owner();

    expect(() => releaseOwner.onRelease(() => {})).not.toThrow();
    expect(() => releaseOwner.onRelease(0)).toThrow(
      new TypeError("HES-DEV-OWNER-RELEASE: onRelease() expects release to be a function"),
    );

    for (const name of ["owner-release-binding", "owner-release-extra"]) {
      const result = specializeAssertions(ownerInput(name));

      expect(result.production.code).not.toContain("HES-DEV-OWNER-RELEASE");
      expect(result.production.code).toContain(
        name === "owner-release-binding"
          ? 'typeof other !== "function"'
          : 'typeof release !== "function"',
      );
    }

    for (const [name, retained] of [
      ["owner-release-effect", 'typeof observed !== "function"'],
      ["owner-release-else", "observe()"],
      ["owner-release-other-class", 'typeof release !== "function"'],
    ] as const) {
      const result = specializeAssertions(ownerInput(name));

      expect(result.production.code).toContain(retained);
      expect(result.production.code).not.toContain("HES-DEV-OWNER-RELEASE");
    }

    if (typeof accepted.map === "string" || !accepted.map.sourcesContent) {
      throw new Error("Expected the TypeScript CLI map with inline source content");
    }

    const unusedSourceUrl = pathToFileURL(join(workspaceRoot, "unused.ts")).href;
    const sourceMapWithUnusedMetadata = {
      ...accepted.map,
      sources: [...accepted.map.sources, unusedSourceUrl],
      sourcesContent: [...accepted.map.sourcesContent, "export const unused = 1;"],
      names: [...accepted.map.names, "unusedOriginalName"],
      ignoreList: [accepted.map.sources.length],
      x_google_ignoreList: [accepted.map.sources.length],
    };
    const input = inputFor(accepted, sourceMapWithUnusedMetadata);
    const baselineMap = new TraceMap(accepted.map, input.originalMapUrl);
    const sourceFaultOffset = accepted.source.indexOf("throw new TypeError");
    const generatedFaultOffset = accepted.javascript.indexOf("throw new TypeError");

    expect(sourceFaultOffset).toBeGreaterThanOrEqual(0);
    expect(generatedFaultOffset).toBeGreaterThanOrEqual(0);
    expect(accepted.javascript).toContain("\r\n");
    expect(accepted.javascript).toContain("/* 😀 */ throw new TypeError");

    const expectedFault = sourcePosition(accepted.source, sourceFaultOffset);
    const baselineFault = sourcePosition(accepted.javascript, generatedFaultOffset);
    const baselineOriginal = originalPositionFor(baselineMap, {
      line: baselineFault.line + 1,
      column: baselineFault.column,
    });

    expect(baselineOriginal).toMatchObject({
      line: expectedFault.line + 1,
      column: expectedFault.column,
    });
    expect(baselineOriginal.source?.endsWith("accepted.ts")).toBe(true);

    const specialized = specializeAssertions(input);
    const developmentPaths = outputPaths(accepted, "development");
    const productionPaths = outputPaths(accepted, "production");

    expect(specialized.development.code).not.toContain("__HESPERIA_DEV__");
    expect(specialized.production.code).not.toContain("__HESPERIA_DEV__");
    expect(specialized.development.code).toContain("sourceMappingURL=accepted%20%231.dev.mjs.map");
    expect(specialized.production.code).toContain("sourceMappingURL=accepted%20%231.prod.mjs.map");
    expect(specialized.development.editMap.sourcesContent?.[0]).toBe(accepted.javascript);
    expect(specialized.development.composedMap.sourcesContent?.[0]).toContain(accepted.source);
    expect(specialized.development.composedMap.sources).toContain(unusedSourceUrl);
    expect(specialized.development.composedMap.sourcesContent).toContain(
      "export const unused = 1;",
    );
    expect(specialized.development.composedMap.names).toContain("unusedOriginalName");
    expect(specialized.development.composedMap.file).toBe("accepted #1.dev.mjs");
    expect(specialized.production.composedMap.file).toBe("accepted #1.prod.mjs");

    const unusedSourceIndex = specialized.development.composedMap.sources.indexOf(unusedSourceUrl);
    const developmentMapMetadata = specialized.development.composedMap;

    expect(unusedSourceIndex).toBeGreaterThanOrEqual(0);
    expect(developmentMapMetadata.ignoreList).toStrictEqual([unusedSourceIndex]);
    expect(developmentMapMetadata.x_google_ignoreList).toStrictEqual([unusedSourceIndex]);

    const noGuard = fixtures.get("no-guard");

    if (!noGuard) throw new Error("Expected the guard-free TypeScript fixture");

    const noGuardResult = specializeAssertions(inputFor(noGuard));

    expect(
      noGuardResult.development.code.replace(
        "sourceMappingURL=no-guard%20%231.dev.mjs.map",
        "sourceMappingURL=no-guard.js.map",
      ),
    ).toBe(noGuard.javascript);
    expect(
      noGuardResult.production.code.replace(
        "sourceMappingURL=no-guard%20%231.prod.mjs.map",
        "sourceMappingURL=no-guard.js.map",
      ),
    ).toBe(noGuard.javascript);

    await mkdir(dirname(developmentPaths.javascriptPath), { recursive: true });
    await mkdir(dirname(productionPaths.javascriptPath), { recursive: true });
    await writeFile(developmentPaths.javascriptPath, specialized.development.code);
    await writeFile(developmentPaths.mapPath, JSON.stringify(specialized.development.composedMap));
    await writeFile(productionPaths.javascriptPath, specialized.production.code);
    await writeFile(productionPaths.mapPath, JSON.stringify(specialized.production.composedMap));

    const developmentModule = (await import(
      pathToFileURL(developmentPaths.javascriptPath).href
    )) as {
      readonly sentinel: string;
      readonly check: (compute: unknown, schedule: unknown) => string;
    };
    const productionModule = (await import(pathToFileURL(productionPaths.javascriptPath).href)) as {
      readonly sentinel: string;
      readonly check: (compute: unknown, schedule: unknown) => string;
    };

    expect(developmentModule.sentinel).toBe("retained 😀");
    let callbackCalls = 0;
    const compute = () => {
      callbackCalls += 1;
      return "computed";
    };
    const schedule = () => {
      callbackCalls += 1;
    };

    expect(developmentModule.check(compute, schedule)).toBe("retained");
    expect(callbackCalls).toBe(0);
    expect(() => developmentModule.check(0, () => undefined)).toThrow(
      "HES-DEV-CLIENT-DERIVED: compute must be a function",
    );
    expect(() => developmentModule.check(() => undefined, 0)).toThrow(
      "HES-DEV-CLIENT-EFFECT: schedule must be a function",
    );
    expect(callbackCalls).toBe(0);
    expect(productionModule.sentinel).toBe("retained 😀");
    expect(productionModule.check(0, 0)).toBe("retained");
    expect(productionModule.check(compute, schedule)).toBe("retained");
    expect(callbackCalls).toBe(0);

    const developmentMap = new TraceMap(
      specialized.development.composedMap,
      pathToFileURL(developmentPaths.mapPath).href,
    );
    const developmentFaultOffset = specialized.development.code.indexOf("throw new TypeError");
    const developmentFault = sourcePosition(specialized.development.code, developmentFaultOffset);

    expect(developmentFaultOffset).toBeGreaterThanOrEqual(0);

    const developmentOriginal = originalPositionFor(developmentMap, {
      line: developmentFault.line + 1,
      column: developmentFault.column,
    });

    expect(developmentOriginal).toMatchObject({
      line: expectedFault.line + 1,
      column: expectedFault.column,
    });

    const developmentConditionStart = specialized.development.code.indexOf("if (true)");

    expect(developmentConditionStart).toBeGreaterThanOrEqual(0);

    const developmentConditionOffset = developmentConditionStart + "if (".length;
    const developmentCondition = sourcePosition(
      specialized.development.code,
      developmentConditionOffset,
    );

    expect(
      originalPositionFor(developmentMap, {
        line: developmentCondition.line + 1,
        column: developmentCondition.column,
      }).source,
    ).toBeNull();

    const productionMap = new TraceMap(
      specialized.production.composedMap,
      pathToFileURL(productionPaths.mapPath).href,
    );
    const productionReturnOffset = specialized.production.code.indexOf('return "retained"');
    const productionSemicolonOffset = specialized.production.code.lastIndexOf(
      ";",
      productionReturnOffset,
    );
    const sourceReturnOffset = accepted.source.indexOf('return "retained"');

    expect(productionSemicolonOffset).toBeGreaterThanOrEqual(0);
    expect(productionReturnOffset).toBeGreaterThanOrEqual(0);
    expect(sourceReturnOffset).toBeGreaterThanOrEqual(0);

    const productionSemicolon = sourcePosition(
      specialized.production.code,
      productionSemicolonOffset,
    );
    const productionReturn = sourcePosition(specialized.production.code, productionReturnOffset);
    const expectedReturn = sourcePosition(accepted.source, sourceReturnOffset);

    expect(
      originalPositionFor(productionMap, {
        line: productionSemicolon.line + 1,
        column: productionSemicolon.column,
      }).source,
    ).toBeNull();
    expect(
      originalPositionFor(productionMap, {
        line: productionReturn.line + 1,
        column: productionReturn.column,
      }),
    ).toMatchObject({
      line: expectedReturn.line + 1,
      column: expectedReturn.column,
    });

    const documentCategory = fixtures.get("document-category");

    if (!documentCategory) throw new Error("Expected the document-category TypeScript fixture");

    const documentCategorySpecialized = specializeAssertions(inputFor(documentCategory));
    const documentCategoryDevelopmentPaths = outputPaths(documentCategory, "development");
    const documentCategoryProductionPaths = outputPaths(documentCategory, "production");

    expect(documentCategorySpecialized.development.code).not.toContain("__HESPERIA_DEV__");
    expect(documentCategorySpecialized.production.code).not.toContain("__HESPERIA_DEV__");
    expect(documentCategorySpecialized.production.code).not.toContain("HES-DEV-GRAPHQL-DOCUMENT");
    expect(documentCategorySpecialized.production.code).not.toContain(
      'typeof document !== "object"',
    );
    expect(documentCategorySpecialized.production.code).not.toContain(
      'typeof document !== "function"',
    );

    await mkdir(dirname(documentCategoryDevelopmentPaths.javascriptPath), { recursive: true });
    await mkdir(dirname(documentCategoryProductionPaths.javascriptPath), { recursive: true });
    await writeFile(
      documentCategoryDevelopmentPaths.javascriptPath,
      documentCategorySpecialized.development.code,
    );
    await writeFile(
      documentCategoryDevelopmentPaths.mapPath,
      JSON.stringify(documentCategorySpecialized.development.composedMap),
    );
    await writeFile(
      documentCategoryProductionPaths.javascriptPath,
      documentCategorySpecialized.production.code,
    );
    await writeFile(
      documentCategoryProductionPaths.mapPath,
      JSON.stringify(documentCategorySpecialized.production.composedMap),
    );

    const documentCategoryDevelopment = (await import(
      pathToFileURL(documentCategoryDevelopmentPaths.javascriptPath).href
    )) as { readonly check: (document: unknown) => string };
    const documentCategoryProduction = (await import(
      pathToFileURL(documentCategoryProductionPaths.javascriptPath).href
    )) as { readonly check: (document: unknown) => string };
    let documentPropertyReads = 0;
    let documentCoercions = 0;
    let documentFunctionCalls = 0;
    const objectDocument = Object.defineProperties(
      {},
      {
        kind: {
          get() {
            documentPropertyReads += 1;

            return "Document";
          },
        },
        definitions: {
          get() {
            documentPropertyReads += 1;

            return [];
          },
        },
      },
    );
    const functionDocument = Object.defineProperties(
      () => {
        documentFunctionCalls += 1;
      },
      {
        kind: {
          get() {
            documentPropertyReads += 1;

            return "Document";
          },
        },
        definitions: {
          get() {
            documentPropertyReads += 1;

            return [];
          },
        },
      },
    );

    Object.defineProperty(objectDocument, Symbol.toPrimitive, {
      value() {
        documentCoercions += 1;

        return "document";
      },
    });
    Object.defineProperty(functionDocument, Symbol.toPrimitive, {
      value() {
        documentCoercions += 1;

        return "document";
      },
    });

    const invalidDocuments: readonly unknown[] = [null, undefined, 0, "primitive", false];

    for (const document of invalidDocuments) {
      expect(() => documentCategoryDevelopment.check(document)).toThrow(
        "HES-DEV-GRAPHQL-DOCUMENT: document must be a non-null object or function",
      );
      expect(documentCategoryProduction.check(document)).toBe("retained");
    }

    expect(documentCategoryDevelopment.check(objectDocument)).toBe("retained");
    expect(documentCategoryDevelopment.check(functionDocument)).toBe("retained");
    expect(documentCategoryProduction.check(objectDocument)).toBe("retained");
    expect(documentCategoryProduction.check(functionDocument)).toBe("retained");
    expect([documentPropertyReads, documentCoercions, documentFunctionCalls]).toStrictEqual([
      0, 0, 0,
    ]);

    const documentCategorySourceErrorOffset =
      documentCategory.source.indexOf("throw new TypeError");
    const documentCategoryDevelopmentErrorOffset =
      documentCategorySpecialized.development.code.indexOf("throw new TypeError");
    const documentCategorySourceReturnOffset = documentCategory.source.indexOf('return "retained"');
    const documentCategoryProductionReturnOffset =
      documentCategorySpecialized.production.code.indexOf('return "retained"');
    const documentCategoryProductionSemicolonOffset =
      documentCategorySpecialized.production.code.lastIndexOf(
        ";",
        documentCategoryProductionReturnOffset,
      );

    expect(documentCategorySourceErrorOffset).toBeGreaterThanOrEqual(0);
    expect(documentCategoryDevelopmentErrorOffset).toBeGreaterThanOrEqual(0);
    expect(documentCategorySourceReturnOffset).toBeGreaterThanOrEqual(0);
    expect(documentCategoryProductionReturnOffset).toBeGreaterThanOrEqual(0);
    expect(documentCategoryProductionSemicolonOffset).toBeGreaterThanOrEqual(0);

    const documentCategoryExpectedError = sourcePosition(
      documentCategory.source,
      documentCategorySourceErrorOffset,
    );
    const documentCategoryDevelopmentError = sourcePosition(
      documentCategorySpecialized.development.code,
      documentCategoryDevelopmentErrorOffset,
    );
    const documentCategoryExpectedReturn = sourcePosition(
      documentCategory.source,
      documentCategorySourceReturnOffset,
    );
    const documentCategoryProductionReturn = sourcePosition(
      documentCategorySpecialized.production.code,
      documentCategoryProductionReturnOffset,
    );
    const documentCategoryProductionSemicolon = sourcePosition(
      documentCategorySpecialized.production.code,
      documentCategoryProductionSemicolonOffset,
    );
    const documentCategoryDevelopmentMap = new TraceMap(
      documentCategorySpecialized.development.composedMap,
      pathToFileURL(documentCategoryDevelopmentPaths.mapPath).href,
    );
    const documentCategoryProductionMap = new TraceMap(
      documentCategorySpecialized.production.composedMap,
      pathToFileURL(documentCategoryProductionPaths.mapPath).href,
    );

    expect(
      originalPositionFor(documentCategoryDevelopmentMap, {
        line: documentCategoryDevelopmentError.line + 1,
        column: documentCategoryDevelopmentError.column,
      }),
    ).toMatchObject({
      line: documentCategoryExpectedError.line + 1,
      column: documentCategoryExpectedError.column,
    });
    expect(
      originalPositionFor(documentCategoryProductionMap, {
        line: documentCategoryProductionSemicolon.line + 1,
        column: documentCategoryProductionSemicolon.column,
      }).source,
    ).toBeNull();
    expect(
      originalPositionFor(documentCategoryProductionMap, {
        line: documentCategoryProductionReturn.line + 1,
        column: documentCategoryProductionReturn.column,
      }),
    ).toMatchObject({
      line: documentCategoryExpectedReturn.line + 1,
      column: documentCategoryExpectedReturn.column,
    });

    const rejected = [
      [
        "loose-null-document-category",
        "ordinary nested if must use an admitted typeof-function or document-category check",
      ],
      [
        "wrong-literal-document-category",
        "ordinary nested if must use an admitted typeof-function or document-category check",
      ],
      [
        "mismatched-document-category",
        "ordinary nested if must use an admitted typeof-function or document-category check",
      ],
      [
        "member-document-category",
        "ordinary nested if must use an admitted typeof-function or document-category check",
      ],
      ["var-guard", "var inside a removable guard can change hoisted bindings"],
      ["await-guard", "await inside a removable guard can change ESM asynchronous evaluation"],
      ["shadowed-type-error", "TypeError is bound in this module"],
      ["shadowed-flag", "__HESPERIA_DEV__ is bound in this module"],
      ["function-guard", "function syntax inside a removable guard"],
      ["unsupported-call", "unsupported assertion statement ExpressionStatement"],
      ["template-call-initializer", "unsupported assertion binding initializer TemplateLiteral"],
    ] as const;

    for (const [name, diagnostic] of rejected) {
      const fixture = fixtures.get(name);

      if (!fixture) throw new Error(`Expected the ${name} TypeScript fixture`);

      expect(() => specializeAssertions(inputFor(fixture))).toThrow(diagnostic);
    }
  });
});

test("published GraphQL client profiles retain document diagnostics and source maps", async () => {
  const repositoryRoot = resolve(import.meta.dir, "../..");
  const packageRoot = join(repositoryRoot, "packages", "graphql");
  const readRequiredText = async (path: string, description: string): Promise<string> => {
    try {
      return await readFile(path, "utf8");
    } catch {
      throw new Error(
        `Missing ${description} at ${path}; the selected P3 profile build must publish both GraphQL client profiles before this proof runs`,
      );
    }
  };
  const asRecord = (value: unknown): Record<string, unknown> | undefined => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;

    return value as Record<string, unknown>;
  };
  const manifest = asRecord(
    JSON.parse(
      await readRequiredText(join(packageRoot, "package.json"), "GraphQL package manifest"),
    ),
  );
  const exports = asRecord(manifest?.exports);
  const clientExport = asRecord(exports?.["./client"]);
  const developmentExport = asRecord(clientExport?.development);

  if (!clientExport || !developmentExport) {
    throw new Error("GraphQL package manifest has no selected ./client development export route");
  }

  expect(Object.keys(clientExport)).toStrictEqual(["types", "development", "import", "default"]);
  expect(Object.keys(developmentExport)).toStrictEqual(["import", "default"]);
  expect(clientExport.types).toBe("./dist/client.d.ts");
  expect(developmentExport.import).toBe("./dist/development/client.js");
  expect(developmentExport.default).toBe("./dist/development/client.js");
  expect(clientExport.import).toBe("./dist/client.js");
  expect(clientExport.default).toBe("./dist/client.js");

  const sourcePath = join(packageRoot, "src", "client.ts");
  const source = await readRequiredText(sourcePath, "GraphQL client source");
  const sourceUrl = pathToFileURL(sourcePath).href;
  const owners = [
    {
      message: "HES-DEV-GRAPHQL-QUERY-DOCUMENT: expected a non-null object or function",
      operation: "const result = createQuery",
      representation: "const representation = Object.freeze({ document, context });",
    },
    {
      message: "HES-DEV-GRAPHQL-MUTATION-DOCUMENT: expected a non-null object or function",
      operation: "const mutation = createMutation",
    },
    {
      message: "HES-DEV-GRAPHQL-SUBSCRIPTION-DOCUMENT: expected a non-null object or function",
      operation: "return createStream",
    },
  ] as const;
  const profiles = [
    { name: "development", target: developmentExport.import },
    { name: "default/off", target: clientExport.import },
  ] as const;

  const emittedProfiles = new Map<
    (typeof profiles)[number]["name"],
    { readonly javascript: string; readonly trace: TraceMap }
  >();

  for (const profile of profiles) {
    if (typeof profile.target !== "string" || !profile.target.startsWith("./dist/")) {
      throw new Error(`GraphQL ${profile.name} export does not select a dist JavaScript module`);
    }

    const javascriptPath = resolve(packageRoot, profile.target);

    if (!isInside(packageRoot, javascriptPath)) {
      throw new Error(`GraphQL ${profile.name} export escapes its package root`);
    }

    const mapPath = `${javascriptPath}.map`;
    const javascript = await readRequiredText(
      javascriptPath,
      `actual P3 GraphQL ${profile.name} client output`,
    );
    const mapText = await readRequiredText(
      mapPath,
      `actual P3 GraphQL ${profile.name} client source map`,
    );
    let mapValue: unknown;

    try {
      mapValue = JSON.parse(mapText) as unknown;
    } catch {
      throw new Error(`Actual P3 GraphQL ${profile.name} client map is not valid JSON: ${mapPath}`);
    }

    const mapRecord = asRecord(mapValue);

    if (
      !mapRecord ||
      mapRecord.version !== 3 ||
      typeof mapRecord.file !== "string" ||
      !Array.isArray(mapRecord.sources) ||
      !mapRecord.sources.every((item) => typeof item === "string" || item === null) ||
      !Array.isArray(mapRecord.sourcesContent) ||
      !mapRecord.sourcesContent.every((item) => typeof item === "string" || item === null) ||
      !Array.isArray(mapRecord.names) ||
      !mapRecord.names.every((item) => typeof item === "string") ||
      typeof mapRecord.mappings !== "string"
    ) {
      throw new Error(
        `Actual P3 GraphQL ${profile.name} client map has an invalid version-3 shape: ${mapPath}`,
      );
    }

    const mapUrl = pathToFileURL(mapPath).href;
    const javascriptUrl = pathToFileURL(javascriptPath).href;
    const sourceMap = mapValue as Parameters<typeof specializeAssertions>[0]["sourceMap"];

    if (typeof sourceMap === "string") {
      throw new Error(`Actual P3 GraphQL ${profile.name} client map was not parsed as an object`);
    }

    expect(new URL(mapRecord.file, mapUrl).href).toBe(javascriptUrl);

    const sourceMappingMarker = "//# sourceMappingURL=";
    const sourceMappingOffset = javascript.lastIndexOf(sourceMappingMarker);

    expect(sourceMappingOffset).toBeGreaterThanOrEqual(0);

    const sourceMappingReference = javascript
      .slice(sourceMappingOffset + sourceMappingMarker.length)
      .trim();

    expect(sourceMappingReference).not.toBe("");
    expect(sourceMappingReference).not.toMatch(/[\r\n]/u);
    expect(new URL(sourceMappingReference, javascriptUrl).href).toBe(mapUrl);

    const trace = new TraceMap(sourceMap, mapUrl);
    const sourceIndexes = trace.resolvedSources.flatMap((resolvedSource, index) =>
      resolvedSource === sourceUrl ? [index] : [],
    );

    expect(sourceIndexes).toHaveLength(1);
    expect(trace.sourcesContent?.[sourceIndexes[0]!]).toBe(source);
    emittedProfiles.set(profile.name, { javascript, trace });
  }

  const development = emittedProfiles.get("development");
  const assertionOff = emittedProfiles.get("default/off");

  if (!development || !assertionOff)
    throw new Error("Expected both actual GraphQL profile outputs");

  expect(development.javascript).not.toContain("__HESPERIA_DEV__");
  expect(assertionOff.javascript).not.toContain("__HESPERIA_DEV__");
  expect(assertionOff.javascript).not.toContain("document === null");
  expect(assertionOff.javascript).not.toContain('typeof document !== "object"');
  expect(assertionOff.javascript).not.toContain('typeof document !== "function"');

  const assertMapsToSource = (
    profile: { readonly javascript: string; readonly trace: TraceMap },
    generatedOffset: number,
    sourceOffset: number,
  ): void => {
    expect(generatedOffset).toBeGreaterThanOrEqual(0);
    expect(sourceOffset).toBeGreaterThanOrEqual(0);

    const generatedPosition = sourcePosition(profile.javascript, generatedOffset);
    const expectedPosition = sourcePosition(source, sourceOffset);

    expect(
      originalPositionFor(profile.trace, {
        line: generatedPosition.line + 1,
        column: generatedPosition.column,
      }),
    ).toMatchObject({
      source: sourceUrl,
      line: expectedPosition.line + 1,
      column: expectedPosition.column,
    });
  };

  const policy = "const policy = checkPolicy(errorPolicy);";

  for (const owner of owners) {
    const sourceMessageOffset = source.indexOf(owner.message);
    const sourceThrowOffset = source.lastIndexOf("throw new TypeError(", sourceMessageOffset);
    const sourceGuardOffset = source.lastIndexOf(
      'if (typeof __HESPERIA_DEV__ !== "undefined" && __HESPERIA_DEV__)',
      sourceThrowOffset,
    );
    const sourcePolicyOffset = source.lastIndexOf(policy, sourceGuardOffset);
    const sourceOperationOffset = source.indexOf(
      owner.operation,
      sourceMessageOffset + owner.message.length,
    );

    expect(sourceMessageOffset).toBeGreaterThanOrEqual(0);
    expect(sourcePolicyOffset).toBeGreaterThanOrEqual(0);
    expect(sourcePolicyOffset).toBeLessThan(sourceGuardOffset);
    expect(sourceGuardOffset).toBeLessThan(sourceThrowOffset);
    expect(sourceOperationOffset).toBeGreaterThan(sourceThrowOffset);

    const developmentMessageOffset = development.javascript.indexOf(owner.message);
    const developmentThrowOffset = development.javascript.lastIndexOf(
      "throw new TypeError(",
      developmentMessageOffset,
    );
    const developmentGuardOffset = development.javascript.lastIndexOf(
      "if (true)",
      developmentThrowOffset,
    );
    const developmentNullCheckOffset = development.javascript.lastIndexOf(
      "document === null",
      developmentThrowOffset,
    );
    const developmentObjectCheckOffset = development.javascript.indexOf(
      'typeof document !== "object"',
      developmentNullCheckOffset,
    );
    const developmentFunctionCheckOffset = development.javascript.indexOf(
      'typeof document !== "function"',
      developmentObjectCheckOffset,
    );
    const developmentOperationOffset = development.javascript.indexOf(
      owner.operation,
      developmentMessageOffset + owner.message.length,
    );

    expect(developmentMessageOffset).toBeGreaterThanOrEqual(0);
    expect(developmentGuardOffset).toBeGreaterThanOrEqual(0);
    expect(developmentNullCheckOffset).toBeGreaterThan(developmentGuardOffset);
    expect(developmentObjectCheckOffset).toBeGreaterThan(developmentNullCheckOffset);
    expect(developmentFunctionCheckOffset).toBeGreaterThan(developmentObjectCheckOffset);
    expect(developmentFunctionCheckOffset).toBeLessThan(developmentThrowOffset);
    expect(developmentOperationOffset).toBeGreaterThan(developmentThrowOffset);
    assertMapsToSource(development, developmentThrowOffset, sourceThrowOffset);
    assertMapsToSource(development, developmentOperationOffset, sourceOperationOffset);

    const developmentCondition = sourcePosition(
      development.javascript,
      developmentGuardOffset + "if (".length,
    );

    expect(
      originalPositionFor(development.trace, {
        line: developmentCondition.line + 1,
        column: developmentCondition.column,
      }).source,
    ).toBeNull();
    expect(assertionOff.javascript).not.toContain(owner.message);

    const assertionOffOperationOffset = assertionOff.javascript.indexOf(owner.operation);
    const policyOffset = assertionOff.javascript.lastIndexOf(policy, assertionOffOperationOffset);
    const afterPolicy = policyOffset + policy.length;
    const assertionOffSemicolonOffset = assertionOff.javascript.indexOf(";", afterPolicy);
    const representation = "representation" in owner ? owner.representation : "";

    expect(assertionOffOperationOffset).toBeGreaterThanOrEqual(0);
    assertMapsToSource(assertionOff, policyOffset, sourcePolicyOffset);
    expect(assertionOffSemicolonOffset).toBeLessThan(assertionOffOperationOffset);
    expect(assertionOffSemicolonOffset).toBeGreaterThanOrEqual(afterPolicy);
    expect(assertionOff.javascript.slice(afterPolicy, assertionOffSemicolonOffset).trim()).toBe("");
    expect(
      assertionOff.javascript
        .slice(assertionOffSemicolonOffset + 1, assertionOffOperationOffset)
        .trim(),
    ).toBe(representation);

    if (representation) {
      const sourceOffset = source.indexOf(representation, sourceMessageOffset);
      const end = representation.length - 1;

      expect(sourceOffset).toBeGreaterThan(sourceThrowOffset);
      expect(sourceOffset + end).toBeLessThan(sourceOperationOffset);

      for (const profile of [development, assertionOff]) {
        const offset = profile.javascript.indexOf(representation);

        assertMapsToSource(profile, offset, sourceOffset);
        assertMapsToSource(profile, offset + end, sourceOffset + end);
      }
    }

    assertMapsToSource(assertionOff, assertionOffOperationOffset, sourceOperationOffset);

    const assertionOffSeam = sourcePosition(assertionOff.javascript, assertionOffSemicolonOffset);

    expect(
      originalPositionFor(assertionOff.trace, {
        line: assertionOffSeam.line + 1,
        column: assertionOffSeam.column,
      }).source,
    ).toBeNull();
  }
});

test("warning selector specialization binds real runtime profiles to the reviewed DOM owner", async () => {
  await withWorkspace(async (workspaceRoot) => {
    const dom = await compileRuntimeDom(workspaceRoot);
    const sourceDigest = createHash("sha256")
      .update(dom.source, "utf8")
      .digest("hex")
      .toUpperCase();

    expect(sourceDigest).toBe("930429C417FC4D4D68A0BED089C99BBC60E1EE0CB936C206E7DA6C650C7BD5FC");

    if (typeof dom.sourceMap === "string")
      throw new Error("Expected the normal TypeScript source map object");

    const sourceMap = dom.sourceMap as unknown as MutableSourceMap;
    const repositoryRoot = resolve(import.meta.dir, "../..");
    const developmentPackageRoot = join(workspaceRoot, "hesperia-runtime-development");
    const productionPackageRoot = join(workspaceRoot, "hesperia-runtime-production");
    const developmentJavaScriptPath = join(
      developmentPackageRoot,
      "dist",
      "development",
      "runtime",
      "dom #1.dev.mjs",
    );
    const developmentMapPath = `${developmentJavaScriptPath}.map`;
    const productionJavaScriptPath = join(
      productionPackageRoot,
      "dist",
      "runtime",
      "dom #1.prod.mjs",
    );
    const productionMapPath = `${productionJavaScriptPath}.map`;
    const inputFor = (javascript: string = dom.javascript, map: MutableSourceMap = sourceMap) => ({
      filename: dom.javascriptPath,
      sourceBytes: new TextEncoder().encode(javascript),
      sourceMap: map,
      originalJavaScriptUrl: pathToFileURL(dom.javascriptPath).href,
      originalMapUrl: pathToFileURL(`${dom.javascriptPath}.map`).href,
      developmentJavaScriptUrl: pathToFileURL(developmentJavaScriptPath).href,
      developmentMapUrl: pathToFileURL(developmentMapPath).href,
      productionJavaScriptUrl: pathToFileURL(productionJavaScriptPath).href,
      productionMapUrl: pathToFileURL(productionMapPath).href,
    });
    const ownerSourceIndex = sourceMap.sourcesContent.findIndex(
      (content) => content === dom.source,
    );

    expect(ownerSourceIndex).toBeGreaterThanOrEqual(0);

    const specialized = specializeAssertions(inputFor());

    const baselineConsumer = new TraceMap(
      sourceMap,
      pathToFileURL(`${dom.javascriptPath}.map`).href,
    );
    const sourceHelperStart = dom.source.indexOf(
      "function warningsEnabled(development?: boolean): boolean {",
    );
    const sourceHelperName = sourceHelperStart + "function ".length;
    const generatedHelperName =
      dom.javascript.indexOf("function warningsEnabled(") + "function ".length;
    const expectedHelperName = sourcePosition(dom.source, sourceHelperName);
    const generatedHelperNamePosition = sourcePosition(dom.javascript, generatedHelperName);
    const mappedHelperName = originalPositionFor(baselineConsumer, {
      line: generatedHelperNamePosition.line + 1,
      column: generatedHelperNamePosition.column,
    });

    expect(sourceHelperStart).toBeGreaterThanOrEqual(0);
    expect(generatedHelperName).toBeGreaterThanOrEqual(0);
    expect(mappedHelperName).toMatchObject({
      line: expectedHelperName.line + 1,
      column: expectedHelperName.column,
    });
    expect(mappedHelperName.source?.replaceAll("\\", "/")).toContain(
      "/packages/hesperia/src/runtime/dom.ts",
    );

    expect(specialized.development.code).not.toContain("__HESPERIA_DEV__");
    expect(specialized.production.code).not.toContain("__HESPERIA_DEV__");
    expect(specialized.development.code).toContain("warningsEnabled(options.development)");
    expect(specialized.production.code).toContain("warningsEnabled(options.development)");
    expect(specialized.development.code).toContain("sourceMappingURL=dom%20%231.dev.mjs.map");
    expect(specialized.production.code).toContain("sourceMappingURL=dom%20%231.prod.mjs.map");
    expect(specialized.development.composedMap.sourcesContent).toContain(dom.source);

    const helperEnd = dom.source.indexOf("  return false;", sourceHelperStart);
    const sourceTrueReturn =
      dom.source.indexOf("    return true;", sourceHelperStart) + "    ".length;
    const sourceFalseReturn = helperEnd + "  ".length;
    const sourceHelperCall = dom.source.indexOf("warningsEnabled(options.development)");
    const sourceWarningOperation = dom.source.indexOf("console.warn(message);");

    expect(sourceTrueReturn).toBeGreaterThanOrEqual(sourceHelperStart);
    expect(sourceFalseReturn).toBeGreaterThanOrEqual(sourceTrueReturn);
    expect(sourceHelperCall).toBeGreaterThanOrEqual(0);
    expect(sourceWarningOperation).toBeGreaterThanOrEqual(0);

    const developmentMap = new TraceMap(
      specialized.development.composedMap,
      pathToFileURL(developmentMapPath).href,
    );
    const productionMap = new TraceMap(
      specialized.production.composedMap,
      pathToFileURL(productionMapPath).href,
    );
    const developmentHelperStart = specialized.development.code.indexOf(
      "function warningsEnabled(",
    );
    const developmentTrueReturn = specialized.development.code.indexOf(
      "return true;",
      developmentHelperStart,
    );
    const developmentHelperCall = specialized.development.code.indexOf(
      "warningsEnabled(options.development)",
    );
    const developmentWarningOperation =
      specialized.development.code.indexOf("console.warn(message);");
    const developmentConditionStart = specialized.development.code.indexOf(
      "if (true)",
      developmentHelperStart,
    );
    const productionHelperStart = specialized.production.code.indexOf("function warningsEnabled(");
    const productionFalseReturn = specialized.production.code.indexOf(
      "return false;",
      productionHelperStart,
    );
    const productionHelperCall = specialized.production.code.indexOf(
      "warningsEnabled(options.development)",
    );
    const productionWarningOperation =
      specialized.production.code.indexOf("console.warn(message);");
    const productionSemicolon = specialized.production.code.lastIndexOf(";", productionFalseReturn);

    for (const offset of [
      developmentTrueReturn,
      developmentHelperCall,
      developmentWarningOperation,
      developmentConditionStart,
      productionFalseReturn,
      productionHelperCall,
      productionWarningOperation,
      productionSemicolon,
    ]) {
      expect(offset).toBeGreaterThanOrEqual(0);
    }

    const assertMapsToOwner = (
      consumer: TraceMap,
      generatedCode: string,
      generatedOffset: number,
      sourceOffset: number,
    ) => {
      const generated = sourcePosition(generatedCode, generatedOffset);
      const expected = sourcePosition(dom.source, sourceOffset);
      const actual = originalPositionFor(consumer, {
        line: generated.line + 1,
        column: generated.column,
      });

      expect(actual).toMatchObject({ line: expected.line + 1, column: expected.column });
      expect(actual.source?.replaceAll("\\", "/")).toContain(
        "/packages/hesperia/src/runtime/dom.ts",
      );
    };

    assertMapsToOwner(
      developmentMap,
      specialized.development.code,
      developmentTrueReturn,
      sourceTrueReturn,
    );
    assertMapsToOwner(
      developmentMap,
      specialized.development.code,
      developmentHelperCall,
      sourceHelperCall,
    );
    assertMapsToOwner(
      developmentMap,
      specialized.development.code,
      developmentWarningOperation,
      sourceWarningOperation,
    );
    assertMapsToOwner(
      productionMap,
      specialized.production.code,
      productionFalseReturn,
      sourceFalseReturn,
    );
    assertMapsToOwner(
      productionMap,
      specialized.production.code,
      productionHelperCall,
      sourceHelperCall,
    );
    assertMapsToOwner(
      productionMap,
      specialized.production.code,
      productionWarningOperation,
      sourceWarningOperation,
    );

    const developmentCondition = sourcePosition(
      specialized.development.code,
      developmentConditionStart + "if (".length,
    );
    const productionErasePosition = sourcePosition(
      specialized.production.code,
      productionSemicolon,
    );

    expect(
      originalPositionFor(developmentMap, {
        line: developmentCondition.line + 1,
        column: developmentCondition.column,
      }).source,
    ).toBeNull();
    expect(
      originalPositionFor(productionMap, {
        line: productionErasePosition.line + 1,
        column: productionErasePosition.column,
      }).source,
    ).toBeNull();

    const appendBeforeMapLink = (code: string, addition: string): string => {
      const linkOffset = code.lastIndexOf("//# sourceMappingURL=");

      if (linkOffset < 0) throw new Error("Expected the normal TypeScript source-map link");

      return `${code.slice(0, linkOffset)}${addition}\n${code.slice(linkOffset)}`;
    };
    const helperStart = dom.javascript.indexOf("function warningsEnabled(");
    const helperFalseReturn = dom.javascript.indexOf("return false;", helperStart);
    const selectorCondition = 'typeof __HESPERIA_DEV__ === "undefined" || __HESPERIA_DEV__';
    const changedSelector = dom.javascript.replace(
      selectorCondition,
      'typeof __HESPERIA_DEV__ === "undefined" && __HESPERIA_DEV__',
    );
    const extraOrSelector = dom.javascript.replace(
      selectorCondition,
      'typeof __HESPERIA_DEV__ === "undefined" || false || __HESPERIA_DEV__',
    );
    const changedFallback =
      dom.javascript.slice(0, helperFalseReturn) +
      "return true;" +
      dom.javascript.slice(helperFalseReturn + "return false;".length);
    const extraReturn =
      dom.javascript.slice(0, helperFalseReturn) +
      "return true;\n  " +
      dom.javascript.slice(helperFalseReturn);
    const callOffset = dom.javascript.indexOf("warningsEnabled(options.development)");
    const warnPropertyOffset = dom.javascript.lastIndexOf("warn:", callOffset);
    const wrongWarnProperty =
      dom.javascript.slice(0, warnPropertyOffset) +
      "nope:" +
      dom.javascript.slice(warnPropertyOffset + "warn:".length);

    expect(changedSelector).not.toBe(dom.javascript);
    expect(extraOrSelector).not.toBe(dom.javascript);
    expect(helperFalseReturn).toBeGreaterThan(helperStart);
    expect(warnPropertyOffset).toBeGreaterThanOrEqual(0);

    const rejectMutatedModule = (code: string, diagnostic: string) => {
      expect(() => specializeAssertions(inputFor(code))).toThrow(diagnostic);
    };

    rejectMutatedModule(
      changedSelector,
      "warningsEnabled selector must be the exact owner-bound OR",
    );
    rejectMutatedModule(
      extraOrSelector,
      "warningsEnabled selector must be the exact owner-bound OR",
    );
    rejectMutatedModule(changedFallback, "warningsEnabled must end with return false");
    rejectMutatedModule(
      extraReturn,
      "warningsEnabled does not match the reviewed synchronous helper shape",
    );
    rejectMutatedModule(
      appendBeforeMapLink(dom.javascript, "void __HESPERIA_DEV__;"),
      "reserved flag reference is outside",
    );
    rejectMutatedModule(
      appendBeforeMapLink(dom.javascript, "const __HESPERIA_DEV__ = false;"),
      "__HESPERIA_DEV__ is bound",
    );
    rejectMutatedModule(
      appendBeforeMapLink(
        dom.javascript,
        "function extra(warningsEnabled) { return warningsEnabled; }",
      ),
      "warning helper has an extra binding or reference",
    );
    rejectMutatedModule(
      appendBeforeMapLink(
        dom.javascript,
        "function extra() { function warningsEnabled(development) { return false; } }",
      ),
      "reviewed DOM owner must emit one private warningsEnabled function",
    );
    rejectMutatedModule(
      appendBeforeMapLink(dom.javascript, "void warningsEnabled(undefined);"),
      "reviewed DOM owner must have one warningsEnabled call",
    );
    rejectMutatedModule(
      wrongWarnProperty,
      "warningsEnabled call is outside createRuntimeRoot's warn property",
    );

    const changedContents = [...sourceMap.sourcesContent];

    changedContents[ownerSourceIndex] = `${dom.source}\n`;
    const changedContentMap: MutableSourceMap = { ...sourceMap, sourcesContent: changedContents };

    expect(() => specializeAssertions(inputFor(dom.javascript, changedContentMap))).toThrow(
      "warning selector requires one uniquely resolved owner source",
    );

    const coverage = await prepareCoverageSource(
      "packages/hesperia/src/runtime/dom.ts",
      repositoryRoot,
    );
    const forgedGuard = dom.javascript.replace(
      'if (typeof __HESPERIA_DEV__ === "undefined" || __HESPERIA_DEV__)',
      'if ((++forgedGuardCount, typeof __HESPERIA_DEV__ === "undefined") || __HESPERIA_DEV__)',
    );

    expect(forgedGuard).not.toBe(dom.javascript);
    expect(() => specializeAssertions({ ...inputFor(forgedGuard), coverage })).toThrow(
      "coverage assertions lost the same-file Istanbul counters",
    );
    expect(() =>
      specializeAssertions({ ...inputFor(dom.javascript, changedContentMap), coverage }),
    ).toThrow("coverage assertions require their pinned authored owner");

    const wrongSources = [...sourceMap.sources];

    wrongSources[ownerSourceIndex] = pathToFileURL(
      join(repositoryRoot, "packages", "hesperia", "src", "runtime", "dom-copy.ts"),
    ).href;
    const wrongIdentityMap: MutableSourceMap = { ...sourceMap, sources: wrongSources };

    expect(() => specializeAssertions(inputFor(dom.javascript, wrongIdentityMap))).toThrow(
      "warning selector requires one uniquely resolved owner source",
    );

    const ambiguousMap: MutableSourceMap = {
      ...sourceMap,
      sources: [...sourceMap.sources, sourceMap.sources[ownerSourceIndex]!],
      sourcesContent: [...sourceMap.sourcesContent, dom.source],
    };

    expect(() => specializeAssertions(inputFor(dom.javascript, ambiguousMap))).toThrow(
      "warning selector requires one uniquely resolved owner source",
    );

    const missingAnchorMap: MutableSourceMap = { ...sourceMap, mappings: "" };

    expect(() => specializeAssertions(inputFor(dom.javascript, missingAnchorMap))).toThrow(
      "normal TypeScript map lacks the exact reviewed owner segment",
    );

    const helperNamePosition = sourcePosition(dom.javascript, generatedHelperName);
    const helperLineSegments = decodedMappings(baselineConsumer)[helperNamePosition.line] ?? [];
    const helperSegmentIndex = helperLineSegments.findIndex(
      (segment) => segment[0] === helperNamePosition.column,
    );

    expect(helperSegmentIndex).toBeGreaterThanOrEqual(0);

    const previousMappedSegmentIndex = helperLineSegments
      .slice(0, helperSegmentIndex)
      .findLastIndex((segment) => segment.length > 1);
    const encodedLines = sourceMap.mappings.split(";");
    const encodedHelperLine = encodedLines[helperNamePosition.line]?.split(",") ?? [];

    expect(previousMappedSegmentIndex).toBeGreaterThanOrEqual(0);
    expect(encodedHelperLine.length).toBe(helperLineSegments.length);

    const coarseLines = encodedLines.slice(0, helperNamePosition.line);

    coarseLines.push(encodedHelperLine.slice(0, previousMappedSegmentIndex + 1).join(","));

    while (coarseLines.length < encodedLines.length) coarseLines.push("");

    const coarseMap: MutableSourceMap = { ...sourceMap, mappings: coarseLines.join(";") };
    const coarseConsumer = new TraceMap(coarseMap, pathToFileURL(`${dom.javascriptPath}.map`).href);

    expect(
      originalPositionFor(coarseConsumer, {
        line: helperNamePosition.line + 1,
        column: helperNamePosition.column,
      }).source,
    ).not.toBeNull();
    expect(() => specializeAssertions(inputFor(dom.javascript, coarseMap))).toThrow(
      "normal TypeScript map lacks the exact reviewed owner segment for helper identifier",
    );

    await writeRuntimeWarningProfiles(
      dom.outputRoot,
      developmentPackageRoot,
      productionPackageRoot,
    );
    await writeFile(developmentJavaScriptPath, specialized.development.code);
    await writeFile(developmentMapPath, JSON.stringify(specialized.development.composedMap));
    await writeFile(productionJavaScriptPath, specialized.production.code);
    await writeFile(productionMapPath, JSON.stringify(specialized.production.composedMap));

    let sequence: string[] = [];
    let consoleFailure: Error | undefined;
    const warnSpy = spyOn(console, "warn").mockImplementation(() => {
      sequence.push("console");

      if (consoleFailure) throw consoleFailure;
    });
    let markerReads = 0;
    let markerValue = false;
    let restoreMarker: (() => void) | undefined;
    const withWindow = <Result>(operation: (window: HappyDomWindow) => Result): Result => {
      const window = new HappyDomWindow();

      try {
        return operation(window);
      } finally {
        window.close();
      }
    };
    const captureFailure = (operation: () => void): unknown => {
      try {
        operation();
      } catch (error) {
        return error;
      }

      return undefined;
    };
    const assertRuntimeFailure = (
      module: RuntimeWarningModule,
      options: RuntimeWarningOptions,
      error: Error,
      expectedSequence: readonly string[],
      failConsole = false,
    ) => {
      sequence = [];
      consoleFailure = failConsole ? error : undefined;

      try {
        withWindow((window) => {
          const caught = captureFailure(() => {
            invokeRuntimeWarning(module, window, options, "failure warning", undefined, sequence);
          });

          expect(caught).toBe(error);
          expect(sequence).toStrictEqual([...expectedSequence]);

          window.dispatchEvent(
            new window.CustomEvent("hesperia:warning", { detail: { message: "after failure" } }),
          );
          expect(sequence).toStrictEqual([...expectedSequence]);
        });
      } finally {
        consoleFailure = undefined;
      }
    };

    try {
      restoreMarker = replaceDevelopmentMarker({
        configurable: true,
        get() {
          markerReads += 1;
          sequence.push("marker");

          return markerValue;
        },
      });

      const developmentModule = (await import(
        pathToFileURL(developmentJavaScriptPath).href
      )) as RuntimeWarningModule;
      const productionModule = (await import(
        pathToFileURL(productionJavaScriptPath).href
      )) as RuntimeWarningModule;

      expect(markerReads).toBe(0);

      for (const markerState of [false, true]) {
        markerValue = markerState;

        for (const [profile, module, defaultEnabled] of [
          ["development", developmentModule, true],
          ["production", productionModule, false],
        ] as const) {
          for (const developmentValue of [undefined, null] as const) {
            sequence = [];
            const messages: string[] = [];
            let developmentReads = 0;
            let warnReads = 0;
            const options: RuntimeWarningOptions = {
              get onError() {
                sequence.push("onError:getter");

                return () => sequence.push("onError:callback");
              },
              get development() {
                developmentReads += 1;
                sequence.push("development:getter");

                return developmentValue;
              },
              get warn() {
                warnReads += 1;
                sequence.push("warn:getter");

                return (message: string) => {
                  messages.push(message);
                  sequence.push("warn:callback");
                };
              },
            };
            const warningMessage = `${profile} default ${String(developmentValue)} warning`;
            const eventMessages = withWindow((window) =>
              invokeRuntimeWarning(
                module,
                window,
                options,
                warningMessage,
                () => expect(sequence).toStrictEqual(["onError:getter", "development:getter"]),
                sequence,
              ),
            );
            const warningSequence = defaultEnabled
              ? ["console", "warn:getter", "warn:callback", "event"]
              : [];

            expect(developmentReads).toBe(1);
            expect(warnReads).toBe(defaultEnabled ? 1 : 0);
            expect(sequence).toStrictEqual([
              "onError:getter",
              "development:getter",
              ...warningSequence,
            ]);
            expect(messages).toStrictEqual(defaultEnabled ? [warningMessage] : []);
            expect(eventMessages).toStrictEqual(defaultEnabled ? [warningMessage] : []);
            expect(markerReads).toBe(0);
          }

          for (const override of [false, true]) {
            sequence = [];
            const overrideMessages: string[] = [];
            const overrideOptions: RuntimeWarningOptions = {
              get onError() {
                sequence.push("onError:getter");

                return () => sequence.push("onError:callback");
              },
              development: override,
              get warn() {
                sequence.push("warn:getter");

                return (message: string) => {
                  overrideMessages.push(message);
                  sequence.push("warn:callback");
                };
              },
            };
            const warningMessage = `${profile} explicit ${override}`;
            const overrideEvents = withWindow((window) =>
              invokeRuntimeWarning(
                module,
                window,
                overrideOptions,
                warningMessage,
                undefined,
                sequence,
              ),
            );
            const warningSequence = override
              ? ["console", "warn:getter", "warn:callback", "event"]
              : [];

            expect(sequence).toStrictEqual(["onError:getter", ...warningSequence]);
            expect(overrideMessages).toStrictEqual(override ? [warningMessage] : []);
            expect(overrideEvents).toStrictEqual(override ? [warningMessage] : []);
            expect(markerReads).toBe(0);
          }
        }
      }

      const restoreAbsentMarker = replaceDevelopmentMarker(undefined);

      try {
        expect("__HESPERIA_DEV__" in globalThis).toBe(false);

        for (const [profile, module, defaultEnabled] of [
          ["development", developmentModule, true],
          ["production", productionModule, false],
        ] as const) {
          for (const developmentValue of [undefined, null, false, true] as const) {
            sequence = [];
            const messages: string[] = [];
            const options: RuntimeWarningOptions = {
              get onError() {
                sequence.push("onError:getter");

                return () => undefined;
              },
              development: developmentValue,
              warn: (message) => {
                messages.push(message);
                sequence.push("warn:callback");
              },
            };
            const warningMessage = `${profile} absent ${String(developmentValue)} warning`;
            const eventMessages = withWindow((window) =>
              invokeRuntimeWarning(module, window, options, warningMessage, undefined, sequence),
            );
            const enabled = developmentValue ?? defaultEnabled;
            const warningSequence = enabled ? ["console", "warn:callback", "event"] : [];

            expect(sequence).toStrictEqual(["onError:getter", ...warningSequence]);
            expect(messages).toStrictEqual(enabled ? [warningMessage] : []);
            expect(eventMessages).toStrictEqual(enabled ? [warningMessage] : []);
          }
        }
      } finally {
        restoreAbsentMarker();
      }

      for (const [profile, module] of [
        ["development", developmentModule],
        ["production", productionModule],
      ] as const) {
        const onErrorFailure = new Error(`${profile} onError getter failure`);

        assertRuntimeFailure(
          module,
          {
            get onError(): never {
              sequence.push("onError:getter");
              throw onErrorFailure;
            },
            development: true,
          },
          onErrorFailure,
          ["onError:getter"],
        );

        const developmentFailure = new Error(`${profile} development getter failure`);

        assertRuntimeFailure(
          module,
          {
            get onError() {
              sequence.push("onError:getter");

              return () => undefined;
            },
            get development(): never {
              sequence.push("development:getter");
              throw developmentFailure;
            },
          },
          developmentFailure,
          ["onError:getter", "development:getter"],
        );

        const warnGetterFailure = new Error(`${profile} warn getter failure`);

        assertRuntimeFailure(
          module,
          {
            get onError() {
              sequence.push("onError:getter");

              return () => undefined;
            },
            development: true,
            get warn(): never {
              sequence.push("warn:getter");
              throw warnGetterFailure;
            },
          },
          warnGetterFailure,
          ["onError:getter", "console", "warn:getter"],
        );

        const warnCallbackFailure = new Error(`${profile} warn callback failure`);

        assertRuntimeFailure(
          module,
          {
            get onError() {
              sequence.push("onError:getter");

              return () => undefined;
            },
            development: true,
            get warn() {
              sequence.push("warn:getter");

              return () => {
                sequence.push("warn:callback");
                throw warnCallbackFailure;
              };
            },
          },
          warnCallbackFailure,
          ["onError:getter", "console", "warn:getter", "warn:callback"],
        );

        const consoleFailureError = new Error(`${profile} console warning failure`);

        assertRuntimeFailure(
          module,
          {
            get onError() {
              sequence.push("onError:getter");

              return () => undefined;
            },
            development: true,
            get warn() {
              sequence.push("warn:getter");

              return () => sequence.push("warn:callback");
            },
          },
          consoleFailureError,
          ["onError:getter", "console"],
          true,
        );
      }

      expect(markerReads).toBe(0);
    } finally {
      try {
        restoreMarker?.();
      } finally {
        warnSpy.mockRestore();
      }
    }
  });
});
