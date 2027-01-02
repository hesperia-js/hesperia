import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { GenMapping, addSegment, setSourceContent, toEncodedMap } from "@jridgewell/gen-mapping";
import remapping, { type EncodedSourceMap } from "@jridgewell/remapping";
import { decodedMappings, TraceMap } from "@jridgewell/trace-mapping";
import { parseSync } from "oxc-parser";
import { matchesNeutralMainImport } from "./neutral-main-import.ts";
import {
  specializeAssertions,
  type AssertionSpecializationInput,
} from "./assertion-specialization.ts";
import type { PackageBuildTarget } from "./build-packages.ts";
import type { PreparedStagedPrivateTypeConfig } from "./staged-private-types.ts";

type JsonRecord = Record<string, unknown>;

interface FilePin {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

interface SourceMapV3 extends Readonly<EncodedSourceMap> {
  readonly file?: string;
  readonly sources: string[];
  readonly sourcesContent: string[];
  readonly x_google_ignoreList?: number[];
}

interface SourceRange {
  readonly start: number;
  readonly end: number;
}

interface SourceEdit extends SourceRange {
  readonly replacement: string;
}

interface SourcePosition {
  readonly line: number;
  readonly column: number;
}

interface SourceMappingEvent {
  readonly generatedOffset: number;
  readonly originalOffset: number | undefined;
  readonly priority: number;
  readonly unmapped: boolean;
}

interface PackageManifest extends JsonRecord {
  readonly name: string;
  readonly private?: boolean;
  readonly scripts?: JsonRecord;
  readonly exports?: unknown;
  readonly imports?: unknown;
  readonly bin?: unknown;
  readonly dependencies?: unknown;
  readonly devDependencies?: unknown;
}

interface PackageInput {
  readonly target: PackageBuildTarget;
  readonly manifest: PackageManifest;
  readonly manifestPin: FilePin;
  readonly buildConfigPath: string;
  readonly buildConfigPin: FilePin;
}

interface PackageStage extends PackageInput {
  readonly stageRoot: string;
  readonly normalRoot: string;
  readonly distRoot: string;
  readonly generatedConfigPath: string;
  readonly neutralArtifactAssociations: NeutralArtifactAssociation[];
  publishedDistRoot?: string;
  typePreparation?: StagedPrivateTypePreparation;
  creatorBuild?: CreatorBuildPreparation;
}

interface NeutralArtifactAssociation {
  readonly relativePath: string;
  readonly normalPins: readonly FilePin[];
  readonly finalPins: readonly FilePin[];
}

interface CreatorBuildPreparation {
  verifyInputs(publishedOutputRoot: string): Promise<void>;
  dispose(): Promise<void>;
}

type StagedPrivateTypePreparation = PreparedStagedPrivateTypeConfig;

interface PublishedPackage {
  readonly name: string;
  readonly packageRoot: string;
  readonly distRoot: string;
  readonly backupRoot: string;
  readonly hadPreviousDist: boolean;
}

type OutputValidator = (target: PackageBuildTarget) => Promise<void>;

const TYPESCRIPT_VERSION = "7.0.2";
const REQUIRED_ROOT_TOOLS = Object.freeze({
  "@jridgewell/gen-mapping": "0.3.13",
  "@jridgewell/remapping": "2.3.5",
  "@jridgewell/trace-mapping": "0.3.31",
  "oxc-parser": "0.149.0",
  typescript: TYPESCRIPT_VERSION,
});

const CREATOR_VIEW_CONTRACT_TYPE_ROUTE = "#creator-view-contract";
const SERVER_ERROR_PROJECTION_ROUTE = "#server-error-projection";
const SERVER_ERROR_PROJECTION_OWNER = "hesperia";
const SERVER_ERROR_PROJECTION_TYPES = "./dist/runtime/server-error-contract.d.ts";
const SERVER_ERROR_PROJECTION_DEVELOPMENT =
  "./dist/development/runtime/server-error.development.js";
const SERVER_ERROR_PROJECTION_DEFAULT = "./dist/runtime/server-error.production.js";

const PROFILE_PRIVATE_ROUTES = Object.freeze([
  { packageName: "@hesperia/tooling", key: "#hesperia-cli-main" },
  { packageName: "@hesperia/tooling", key: "#hesperia-project-worker" },
  { packageName: "create-hesperia", key: "#hesperia-cli-main" },
  { packageName: "@hesperia/language-server", key: "#hesperia-cli-main" },
  { packageName: "create-hesperia", key: "#creator-view" },
  { packageName: "create-hesperia", key: "#creator-view-contract" },
]);

const STABLE_PRIVATE_ROUTES = Object.freeze([
  { packageName: "create-hesperia", key: "#hesperia-package-resources" },
  { packageName: "@hesperia/elysia", key: "#hesperia-elysia-resources" },
]);

interface NeutralImportBinding {
  readonly imported: string;
  readonly local: string;
}

interface NeutralImportContract {
  readonly specifier: string;
  readonly bindings: readonly string[];
}

interface NeutralModuleContract {
  readonly imports: readonly NeutralImportContract[];
  readonly output: "common" | "common-and-development";
  readonly gate?: "tooling-main" | "creator-main" | "language-server-main";
}

const NEUTRAL_MODULES: Readonly<Record<string, Readonly<Record<string, NeutralModuleContract>>>> =
  Object.freeze({
    "@hesperia/tooling": Object.freeze({
      "cli.js": Object.freeze({
        imports: Object.freeze([
          { specifier: "./cli-startup.js", bindings: Object.freeze(["runToolingStartup"]) },
        ]),
        output: "common" as const,
      }),
      "cli-child.js": Object.freeze({
        imports: Object.freeze([
          { specifier: "./cli-startup.js", bindings: Object.freeze(["runToolingStartup"]) },
        ]),
        output: "common" as const,
      }),
      "cli-startup.js": Object.freeze({
        imports: Object.freeze([
          {
            specifier: "node:fs/promises",
            bindings: Object.freeze(["readFile", "realpath", "stat"]),
          },
          {
            specifier: "node:path",
            bindings: Object.freeze([
              "basename",
              "dirname",
              "isAbsolute",
              "join",
              "relative",
              "resolve",
              "sep",
            ]),
          },
          { specifier: "node:url", bindings: Object.freeze(["fileURLToPath", "pathToFileURL"]) },
          {
            specifier: "./cli-arguments.js",
            bindings: Object.freeze(["isHelpRequest", "usage", "validateCommandArguments"]),
          },
        ]),
        output: "common" as const,
        gate: "tooling-main" as const,
      }),
      "cli-arguments.js": Object.freeze({
        imports: Object.freeze([]),
        output: "common-and-development" as const,
      }),
    }),
    "create-hesperia": Object.freeze({
      "cli.js": Object.freeze({
        imports: Object.freeze([
          {
            specifier: "node:fs/promises",
            bindings: Object.freeze(["readFile", "realpath", "stat"]),
          },
          {
            specifier: "node:path",
            bindings: Object.freeze(["dirname", "isAbsolute", "relative", "resolve", "sep"]),
          },
          { specifier: "node:url", bindings: Object.freeze(["fileURLToPath", "pathToFileURL"]) },
          {
            specifier: "./cli-arguments.js",
            bindings: Object.freeze(["creatorCliHelp", "preflightCreatorArguments"]),
          },
        ]),
        output: "common" as const,
        gate: "creator-main" as const,
      }),
      "cli-arguments.js": Object.freeze({
        imports: Object.freeze([]),
        output: "common-and-development" as const,
      }),
    }),
    "@hesperia/language-server": Object.freeze({
      "cli.js": Object.freeze({
        imports: Object.freeze([
          {
            specifier: "node:fs",
            bindings: Object.freeze(["readFileSync", "realpathSync", "statSync"]),
          },
          {
            specifier: "node:path",
            bindings: Object.freeze([
              "basename",
              "dirname",
              "isAbsolute",
              "relative",
              "resolve",
              "sep",
            ]),
          },
          { specifier: "node:url", bindings: Object.freeze(["fileURLToPath", "pathToFileURL"]) },
        ]),
        output: "common" as const,
        gate: "language-server-main" as const,
      }),
    }),
  });

interface SelectedNeutralSourcePin {
  readonly packageName: string;
  readonly sourcePath: string;
  readonly bytes: number;
  readonly sha256: string;
}

const SELECTED_NEUTRAL_SOURCE_PINS: readonly SelectedNeutralSourcePin[] = Object.freeze([
  {
    packageName: "@hesperia/tooling",
    sourcePath: "cli.ts",
    bytes: 106,
    sha256: "80F6CBDB18BD4ED2F4337EB2E36EAB1F25151353633D2C39892CF58B02E05B8D",
  },
  {
    packageName: "@hesperia/tooling",
    sourcePath: "cli-child.ts",
    bytes: 108,
    sha256: "1E8E62A518061503E86144B6B417BA16C5B48F3848B32C8BE4A1C205F4842D26",
  },
  {
    packageName: "@hesperia/tooling",
    sourcePath: "cli-startup.ts",
    bytes: 57541,
    sha256: "C483EA4232CE851F079D0911E1E311CC8C54D38538F6ADD205E9E24EDFD4BC7C",
  },
  {
    packageName: "@hesperia/tooling",
    sourcePath: "cli-main.ts",
    bytes: 6548,
    sha256: "244A34E2EA9390C6DF409B8C6D270C4E0DAEF86D352E08EA6462927FE2673FFE",
  },
  {
    packageName: "@hesperia/tooling",
    sourcePath: "cli-arguments.ts",
    bytes: 1402,
    sha256: "C51B27AE66483132893B628F4D74E2C95DF6BBB64547ED64F67793DDFD259D01",
  },
  {
    packageName: "@hesperia/tooling",
    sourcePath: "project-worker-client.ts",
    bytes: 265640,
    sha256: "4BED8A5959D8B7518DB214A6D1C277F0F7FF25C7E037908C3534F7BD7D4F063D",
  },
  {
    packageName: "@hesperia/tooling",
    sourcePath: "project-worker.ts",
    bytes: 26238,
    sha256: "1BC61E5B4B860FBDABB6101096E812F142A66DFE992B9CAE62F9B308F4BEABCE",
  },
  {
    packageName: "create-hesperia",
    sourcePath: "cli.ts",
    bytes: 15307,
    sha256: "84A39C009E2BA0965DD5938AD11314B393F0BD397270BA5E9E555858ACD1FCAD",
  },
  {
    packageName: "create-hesperia",
    sourcePath: "cli-main.ts",
    bytes: 15948,
    sha256: "4D6DA22B4B5E7613D166AFA27A788BBCF711C4A3A031F7B2C4C0FA4E57385F05",
  },
  {
    packageName: "create-hesperia",
    sourcePath: "cli-arguments.ts",
    bytes: 8771,
    sha256: "0D8D987B1FF9BF4D36FA58E2ED8DCCD49AEF5B7523DC436535AF4B225A5FF1E9",
  },
  {
    packageName: "@hesperia/language-server",
    sourcePath: "cli.ts",
    bytes: 4788,
    sha256: "7687E99D72DBF7A0F0DE5D78D24D18C660D7D5A40A2749E3994AAF277D465220",
  },
  {
    packageName: "@hesperia/language-server",
    sourcePath: "cli-main.ts",
    bytes: 126,
    sha256: "785E0F47D1BB0D84B7934BE02DD701FC56526B99804A1AF6E4F580CA539B6654",
  },
]);

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex").toUpperCase();
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.byteLength === right.byteLength && left.every((value, index) => value === right[index])
  );
}

function pinFile(path: string, bytes: Uint8Array): FilePin {
  return { path, bytes: bytes.byteLength, sha256: digest(bytes) };
}

async function captureFilePin(path: string): Promise<FilePin> {
  const canonicalPath = resolve(path);
  const info = await stat(canonicalPath).catch(() => undefined);

  if (!info?.isFile()) fail(`required build input is not a regular file: ${canonicalPath}`);

  const actualPath = await realpath(canonicalPath);

  if (actualPath !== canonicalPath)
    fail(`build input resolves through a reparse path: ${canonicalPath}`);

  return pinFile(canonicalPath, await readFile(canonicalPath));
}

async function verifyFilePins(pins: Iterable<FilePin>, label: string): Promise<void> {
  for (const expected of pins) {
    const bytes = await readFile(expected.path).catch(() => undefined);

    if (!bytes || bytes.byteLength !== expected.bytes || digest(bytes) !== expected.sha256) {
      fail(`${label} input changed before package publication: ${expected.path}`);
    }
  }
}

function isInside(parent: string, child: string): boolean {
  const path = relative(resolve(parent), resolve(child));

  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function fail(message: string): never {
  throw new Error(`P3 profile build: ${message}`);
}

function parseManifest(bytes: Uint8Array, filename: string): PackageManifest {
  let value: unknown;

  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch (error) {
    fail(
      `${filename} is not valid UTF-8 JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!isRecord(value) || typeof value.name !== "string" || value.name.length === 0) {
    fail(`${filename} must declare a nonempty package name`);
  }

  return value as PackageManifest;
}

function parseJsonRecord(bytes: Uint8Array, filename: string): JsonRecord {
  let value: unknown;

  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch (error) {
    fail(
      `${filename} is not valid UTF-8 JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!isRecord(value)) fail(`${filename} must contain a JSON object`);

  return value;
}

function expectedDevelopmentTree(value: unknown, context: string): unknown {
  if (typeof value === "string") {
    if (!value.startsWith("./dist/")) {
      fail(`${context} has a runtime target outside ./dist: ${value}`);
    }

    if (value.startsWith("./dist/development/")) {
      fail(`${context} has a development path in its production fallback: ${value}`);
    }

    return value.endsWith(".js") ? `./dist/development/${value.slice("./dist/".length)}` : value;
  }

  if (value === null) return null;

  if (!isRecord(value)) fail(`${context} has an unsupported conditional target`);

  const result: JsonRecord = {};

  for (const [key, child] of Object.entries(value)) {
    result[key] = key === "types" ? child : expectedDevelopmentTree(child, `${context}.${key}`);
  }

  return result;
}

function developmentMatchesRuntime(development: unknown, expected: unknown): boolean {
  if (sameJson(development, expected)) return true;
  if (typeof development !== "string" || !isRecord(expected)) return false;

  const leaves: unknown[] = [];
  const collectLeaves = (value: unknown): void => {
    if (typeof value === "string") leaves.push(value);
    else if (value !== null && isRecord(value)) {
      for (const child of Object.values(value)) collectLeaves(child);
    } else leaves.push(value);
  };

  collectLeaves(expected);

  return leaves.length > 0 && leaves.every((leaf) => leaf === development);
}

function sameJson(left: unknown, right: unknown): boolean {
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") {
    return left === right;
  }

  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameJson(value, right[index]))
    );
  }

  const leftRecord = left as JsonRecord;
  const rightRecord = right as JsonRecord;
  const leftKeys = Object.keys(leftRecord);
  const rightKeys = Object.keys(rightRecord);

  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key, index) => key === rightKeys[index] && sameJson(leftRecord[key], rightRecord[key]),
    )
  );
}

function validateProfileCondition(value: unknown, context: string): void {
  if (!isRecord(value)) fail(`${context} must preserve its conditional export object`);

  const entries = Object.entries(value);
  const typeIndex = entries.findIndex(([key]) => key === "types");
  const developmentIndex = entries.findIndex(([key]) => key === "development");

  if (developmentIndex < 0) fail(`${context} has no development condition`);

  const firstRuntimeIndex = entries.findIndex(([key]) => key !== "types" && key !== "development");

  if (firstRuntimeIndex >= 0 && developmentIndex > firstRuntimeIndex) {
    fail(`${context} must place development before its existing runtime fallbacks`);
  }

  if (typeIndex >= 0 && typeIndex > developmentIndex) {
    fail(`${context} must keep its types condition before development`);
  }

  const existingRuntime: JsonRecord = {};

  for (const [key, child] of entries) {
    if (key !== "types" && key !== "development") existingRuntime[key] = child;
  }

  if (Object.keys(existingRuntime).length === 0)
    fail(`${context} has no runtime fallback to profile`);

  const expected = expectedDevelopmentTree(existingRuntime, context);

  if (!developmentMatchesRuntime(value.development, expected)) {
    fail(`${context}.development must mirror its existing runtime branches under dist/development`);
  }
}

function validateExportProfiles(exportsValue: unknown, packageName: string): void {
  if (exportsValue === undefined) return;
  if (!isRecord(exportsValue)) fail(`${packageName} must retain its explicit export map`);

  for (const [subpath, conditions] of Object.entries(exportsValue)) {
    if (subpath === "./bin") {
      if (
        typeof conditions !== "string" ||
        !conditions.startsWith("./dist/") ||
        !conditions.endsWith(".js")
      ) {
        fail(
          `${packageName} exports["./bin"] must remain its neutral physical JavaScript entry under dist`,
        );
      }

      continue;
    }

    validateProfileCondition(conditions, `${packageName} exports[${JSON.stringify(subpath)}]`);
  }
}

function collectStrings(value: unknown, result: string[]): void {
  if (typeof value === "string") {
    result.push(value);

    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, result);

    return;
  }

  if (isRecord(value)) {
    for (const item of Object.values(value)) collectStrings(item, result);
  }
}

function importMap(manifest: PackageManifest): JsonRecord {
  if (manifest.imports === undefined) return {};

  if (!isRecord(manifest.imports))
    fail(`${manifest.name}.imports must remain an exact private-route object`);

  if (Object.keys(manifest.imports).some((key) => !key.startsWith("#"))) {
    fail(`${manifest.name}.imports contains a key outside the private # namespace`);
  }

  return manifest.imports;
}

function privateRouteEntries(input: PackageInput): readonly [string, unknown][] {
  return Object.entries(importMap(input.manifest));
}

function validatePrivateRoute(input: PackageInput, key: string, stable: boolean): void {
  const route = importMap(input.manifest)[key];

  if (!isRecord(route)) {
    fail(`${input.manifest.name} must declare its selected private import route ${key}`);
  }

  if (typeof route.types !== "string") {
    fail(`${input.manifest.name} ${key} must retain its selected types target`);
  }

  if (
    !route.types.startsWith("./dist/") ||
    !route.types.endsWith(".d.ts") ||
    route.types.startsWith("./dist/development/")
  ) {
    fail(`${input.manifest.name} ${key} types must target a common emitted declaration under dist`);
  }

  if (key === SERVER_ERROR_PROJECTION_ROUTE) {
    if (
      input.manifest.name !== SERVER_ERROR_PROJECTION_OWNER ||
      !sameJson(Object.keys(route), ["types", "development", "default"]) ||
      route.types !== SERVER_ERROR_PROJECTION_TYPES ||
      route.development !== SERVER_ERROR_PROJECTION_DEVELOPMENT ||
      route.default !== SERVER_ERROR_PROJECTION_DEFAULT
    ) {
      fail(
        `${input.manifest.name} ${key} must retain the selected production, development, and common declaration targets`,
      );
    }

    return;
  }

  if (stable) {
    if (typeof route.default !== "string" || !route.default.startsWith("./dist/")) {
      fail(`${input.manifest.name} ${key} must target its fixed package resource under dist`);
    }

    if (route.development !== undefined) {
      fail(
        `${input.manifest.name} ${key} is a stable resource route and must not be profile-switched`,
      );
    }

    return;
  }

  validateProfileCondition(route, `${input.manifest.name} imports[${JSON.stringify(key)}]`);
}

function binTargets(manifest: PackageManifest): string[] {
  if (typeof manifest.bin === "string") return [manifest.bin];
  if (!isRecord(manifest.bin)) return [];

  return Object.values(manifest.bin).filter((value): value is string => typeof value === "string");
}

function targetSet(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

function validateDiscoveredManifest(target: PackageBuildTarget, manifest: PackageManifest): void {
  const discoveredExports = targetSet(target.exportTargets);
  const actualExports: string[] = [];

  collectStrings(manifest.exports, actualExports);
  const currentExports = targetSet(actualExports);
  const discoveredBins = targetSet(target.binTargets);
  const actualBins = targetSet(binTargets(manifest));
  const actualDependencies = new Set<string>();

  for (const field of ["dependencies", "devDependencies"] as const) {
    const dependencies = manifest[field];

    if (dependencies === undefined) continue;
    if (!isRecord(dependencies)) fail(`${manifest.name}.package.json has invalid ${field}`);

    for (const [name, version] of Object.entries(dependencies)) {
      if (typeof version === "string" && version.startsWith("workspace:"))
        actualDependencies.add(name);
    }
  }

  const sortedDependencies = [...actualDependencies].sort();

  if (
    discoveredExports.length !== currentExports.length ||
    discoveredExports.some((value, index) => value !== currentExports[index]) ||
    discoveredBins.length !== actualBins.length ||
    discoveredBins.some((value, index) => value !== actualBins[index]) ||
    target.workspaceDependencies.length !== sortedDependencies.length ||
    target.workspaceDependencies.some((value, index) => value !== sortedDependencies[index])
  ) {
    fail(`${manifest.name} manifest changed after workspace package discovery`);
  }
}

function validateNeutralBinShape(input: Pick<PackageInput, "manifest">): void {
  for (const target of binTargets(input.manifest)) {
    if (!target.startsWith("./dist/") || !target.endsWith(".js")) {
      fail(
        `${input.manifest.name} bin target ${target} must remain a physical JavaScript entry under dist`,
      );
    }
  }
}

async function readPackageInputs(
  workspaceRoot: string,
  plan: readonly PackageBuildTarget[],
): Promise<PackageInput[]> {
  const inputs: PackageInput[] = [];
  const names = new Set<string>();

  for (const target of plan) {
    const packageRoot = resolve(target.packageRoot);
    const expectedRoot = resolve(workspaceRoot, target.directory);

    if (packageRoot !== expectedRoot || !isInside(workspaceRoot, packageRoot)) {
      fail(`package target ${target.name} is not owned by its discovered workspace path`);
    }

    const actualRoot = await realpath(packageRoot);

    if (actualRoot !== packageRoot) {
      fail(`package root ${target.name} resolves through a reparse or symlink path`);
    }

    const manifestPath = join(packageRoot, "package.json");
    const manifestPin = await captureFilePin(manifestPath);
    const manifestBytes = await readFile(manifestPath);

    if (
      manifestPin.bytes !== manifestBytes.byteLength ||
      manifestPin.sha256 !== digest(manifestBytes)
    ) {
      fail(`${manifestPath} changed while workspace inputs were captured`);
    }

    const manifest = parseManifest(manifestBytes, manifestPath);

    if (manifest.name !== target.name)
      fail(`${manifestPath} changed package identity during discovery`);

    validateDiscoveredManifest(target, manifest);

    if (names.has(manifest.name))
      fail(`duplicate package identity ${manifest.name} in the selected build plan`);

    names.add(manifest.name);

    if (manifest.private === true)
      fail(`private workspace package ${manifest.name} appeared in the publishable plan`);

    if (typeof manifest.scripts?.build !== "string") fail(`${manifest.name} has no build script`);

    if (manifest.scripts.build.trim() !== "bunx --bun --no-install tsc -p tsconfig.build.json") {
      fail(`${manifest.name} build script is not the selected normal TSC per-file ESM route`);
    }

    const buildConfigPath = join(packageRoot, "tsconfig.build.json");
    const buildConfigPin = await captureFilePin(buildConfigPath);

    validateExportProfiles(manifest.exports, manifest.name);
    validateNeutralBinShape({ manifest });

    inputs.push({
      target,
      manifest,
      manifestPin,
      buildConfigPath,
      buildConfigPin,
    });
  }

  return inputs;
}

interface PinnedBuildTools {
  readonly tscPath: string;
  readonly pins: readonly FilePin[];
}

async function resolveBuildToolManifest(
  workspaceRoot: string,
  name: string,
  expectedVersion: string,
): Promise<FilePin> {
  let entryUrl: string;

  try {
    entryUrl = import.meta.resolve(name);
  } catch (error) {
    fail(
      `cannot resolve pinned build tool ${name}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!entryUrl.startsWith("file:")) fail(`pinned build tool ${name} is not a local file entry`);

  let directory = dirname(fileURLToPath(entryUrl));

  for (let depth = 0; depth < 32; depth += 1) {
    const manifestPath = join(directory, "package.json");
    const bytes = await readFile(manifestPath).catch(() => undefined);

    if (bytes) {
      const manifest = parseManifest(bytes, manifestPath);

      if (manifest.name === name) {
        const canonicalPath = await realpath(manifestPath);

        if (
          canonicalPath !== manifestPath ||
          !isInside(join(workspaceRoot, "node_modules"), manifestPath)
        ) {
          fail(`pinned build tool ${name} resolved outside the workspace dependency tree`);
        }

        if (manifest.version !== expectedVersion) {
          fail(
            `installed build tool ${name} is ${String(manifest.version)}, expected ${expectedVersion}`,
          );
        }

        return pinFile(manifestPath, bytes);
      }
    }

    const parent = dirname(directory);

    if (parent === directory) break;
    directory = parent;
  }

  fail(`cannot locate the package-owned manifest for pinned build tool ${name}`);
}

async function resolvePinnedTypeScript(workspaceRoot: string): Promise<PinnedBuildTools> {
  const rootManifestPath = join(workspaceRoot, "package.json");
  const rootLockPath = join(workspaceRoot, "bun.lock");
  const rootManifestPin = await captureFilePin(rootManifestPath);
  const rootManifestBytes = await readFile(rootManifestPath);

  if (
    rootManifestPin.bytes !== rootManifestBytes.byteLength ||
    rootManifestPin.sha256 !== digest(rootManifestBytes)
  ) {
    fail(`${rootManifestPath} changed while root build pins were captured`);
  }

  const rootManifest = parseManifest(rootManifestBytes, rootManifestPath);
  const devDependencies = isRecord(rootManifest.devDependencies)
    ? rootManifest.devDependencies
    : {};

  if (devDependencies.typescript !== TYPESCRIPT_VERSION) {
    fail(`root TypeScript pin must remain ${TYPESCRIPT_VERSION}`);
  }

  for (const [name, version] of Object.entries(REQUIRED_ROOT_TOOLS)) {
    if (devDependencies[name] !== version)
      fail(`root build dependency ${name} must remain pinned to ${version}`);
  }

  const packageJsonPin = await resolveBuildToolManifest(
    workspaceRoot,
    "typescript",
    TYPESCRIPT_VERSION,
  );
  const packageJsonPath = packageJsonPin.path;
  const packageRoot = dirname(packageJsonPath);
  const compilerManifest = parseManifest(await readFile(packageJsonPath), packageJsonPath);

  const bin = isRecord(compilerManifest.bin) ? compilerManifest.bin.tsc : undefined;

  if (typeof bin !== "string" || !bin.startsWith("./")) {
    fail("pinned TypeScript package has no package-owned tsc bin entry");
  }

  const tscPath = resolve(packageRoot, bin);

  if (!isInside(packageRoot, tscPath) || !(await stat(tscPath).catch(() => undefined))?.isFile()) {
    fail("pinned TypeScript tsc entry is missing or escapes its package");
  }

  return {
    tscPath,
    pins: [
      rootManifestPin,
      await captureFilePin(rootLockPath),
      ...(await Promise.all(
        Object.entries(REQUIRED_ROOT_TOOLS).map(([name, version]) =>
          resolveBuildToolManifest(workspaceRoot, name, version),
        ),
      )),
      packageJsonPin,
      await captureFilePin(tscPath),
    ],
  };
}

function validateRequiredPrivateRoutes(inputs: readonly PackageInput[]): void {
  const byName = new Map(inputs.map((input) => [input.manifest.name, input]));

  for (const route of PROFILE_PRIVATE_ROUTES) {
    const input = byName.get(route.packageName);

    if (!input) fail(`selected build plan is missing route owner ${route.packageName}`);
    validatePrivateRoute(input, route.key, false);
  }

  for (const route of STABLE_PRIVATE_ROUTES) {
    const input = byName.get(route.packageName);

    if (!input) fail(`selected build plan is missing resource owner ${route.packageName}`);
    validatePrivateRoute(input, route.key, true);
  }

  const projectionOwners = inputs.flatMap((input) =>
    privateRouteEntries(input)
      .filter(([key]) => key === "#server-error-projection")
      .map(() => input),
  );

  if (projectionOwners.length !== 1) {
    fail(
      `selected package metadata must bind exactly one #server-error-projection owner; found ${projectionOwners.length}`,
    );
  }

  if (projectionOwners[0]?.manifest.name !== SERVER_ERROR_PROJECTION_OWNER) {
    fail(`#server-error-projection must remain owned by ${SERVER_ERROR_PROJECTION_OWNER}`);
  }

  for (const input of inputs) {
    for (const [key] of privateRouteEntries(input)) {
      if (key.includes("*"))
        fail(
          `${input.manifest.name} private route ${key} is not an exact selected package-owned route`,
        );

      const stable = STABLE_PRIVATE_ROUTES.some(
        (route) => route.packageName === input.manifest.name && route.key === key,
      );

      validatePrivateRoute(input, key, stable);
    }
  }
}

function validateCreatorCompilerOrder(inputs: readonly PackageInput[]): void {
  const creatorIndex = inputs.findIndex((input) => input.manifest.name === "create-hesperia");

  if (creatorIndex < 0) return;

  const compilerIndex = inputs.findIndex((input) => input.manifest.name === "@hesperia/compiler");
  const creator = inputs[creatorIndex]!;

  if (
    !creator.target.workspaceDependencies.includes("@hesperia/compiler") ||
    compilerIndex < 0 ||
    compilerIndex >= creatorIndex
  ) {
    fail(
      "Creator must declare the workspace Compiler build dependency before its terminal-view producer runs",
    );
  }
}

async function captureRequiredSourcePins(
  inputs: readonly PackageInput[],
  ownerName: string,
  paths: readonly string[],
  contract: string,
): Promise<FilePin[]> {
  const owner = inputs.find((input) => input.manifest.name === ownerName);

  if (!owner) fail(`${contract} is missing selected owner ${ownerName}`);

  const pins: FilePin[] = [];

  for (const path of paths) {
    const absolute = join(owner.target.packageRoot, "src", path);
    const pin = await captureFilePin(absolute).catch((error) => {
      fail(
        `${contract} requires ${ownerName}/${path}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });

    pins.push(pin);
  }

  return pins;
}

async function captureSelectedSourcePins(inputs: readonly PackageInput[]): Promise<FilePin[]> {
  const creator = await captureRequiredSourcePins(
    inputs,
    "create-hesperia",
    [
      "cli.ts",
      "cli-main.ts",
      "cli-arguments.ts",
      "creator.ts",
      "installer.ts",
      "creator-view-contract.ts",
      "terminal/runtime.ts",
      "creator-view.tsx",
      "creator-ui.ts",
      "terminal/host.ts",
      "terminal/session.ts",
    ],
    "Creator staged type and terminal-view construction",
  );
  const tooling = await captureRequiredSourcePins(
    inputs,
    "@hesperia/tooling",
    [
      "cli.ts",
      "cli-child.ts",
      "cli-startup.ts",
      "cli-main.ts",
      "cli-arguments.ts",
      "project-worker-client.ts",
      "project-worker.ts",
    ],
    "neutral CLI and worker package contract",
  );
  const languageServer = await captureRequiredSourcePins(
    inputs,
    "@hesperia/language-server",
    ["cli.ts", "cli-main.ts"],
    "neutral language-server package contract",
  );

  const pins = [...creator, ...tooling, ...languageServer];

  for (const expected of SELECTED_NEUTRAL_SOURCE_PINS) {
    const owner = inputs.find((input) => input.manifest.name === expected.packageName);

    if (!owner)
      fail(`selected neutral source owner ${expected.packageName} is absent from the build plan`);

    const expectedPath = join(owner.target.packageRoot, "src", expected.sourcePath);
    const pin = pins.find((candidate) => candidate.path === expectedPath);

    if (!pin || pin.bytes !== expected.bytes || pin.sha256 !== expected.sha256) {
      fail(
        `${expected.packageName}/${expected.sourcePath} does not match its selected neutral source pin`,
      );
    }
  }

  return pins;
}

function validateOutputPath(stageDist: string, target: string, packageName: string): string {
  if (!target.startsWith("./dist/"))
    fail(`${packageName} declares an output outside ./dist: ${target}`);

  const output = resolve(stageDist, target.slice("./dist/".length));

  if (!isInside(stageDist, output)) fail(`${packageName} output ${target} escapes its stage`);

  return output;
}

async function createStage(input: PackageInput): Promise<PackageStage> {
  const stageRoot = join(input.target.packageRoot, `.hesperia-profile-stage-${randomUUID()}`);
  const normalRoot = join(stageRoot, "normal");
  const distRoot = join(stageRoot, "dist");
  const generatedConfigPath = join(stageRoot, "tsconfig.profile.generated.json");

  await mkdir(stageRoot);
  await mkdir(normalRoot);
  await mkdir(distRoot);

  return {
    ...input,
    stageRoot,
    normalRoot,
    distRoot,
    generatedConfigPath,
    neutralArtifactAssociations: [],
  };
}

async function prepareStages(inputs: readonly PackageInput[]): Promise<PackageStage[]> {
  const stages: PackageStage[] = [];

  try {
    for (const input of inputs) stages.push(await createStage(input));

    return stages;
  } catch (error) {
    try {
      await disposeStages(stages);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "P3 stage creation failed and cleanup was incomplete",
      );
    }

    throw error;
  }
}

async function prepareStageTypes(stage: PackageStage): Promise<void> {
  if (stage.target.name === "create-hesperia") return;

  const mapper = await import("./staged-private-types.ts");

  stage.typePreparation = await mapper.prepareStagedPrivateTypeConfig({
    packageRoot: stage.target.packageRoot,
    buildConfigPath: stage.buildConfigPath,
    generatedConfigPath: stage.generatedConfigPath,
  });
}

async function runTypeScript(stage: PackageStage, tscPath: string): Promise<void> {
  const configPath = stage.typePreparation?.configPath ?? stage.buildConfigPath;
  const process_ = Bun.spawn(
    [
      process.execPath,
      "run",
      tscPath,
      "-p",
      configPath,
      "--outDir",
      stage.normalRoot,
      "--sourceMap",
      "--inlineSources",
      "--pretty",
      "false",
    ],
    {
      cwd: stage.target.packageRoot,
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  const status = await process_.exited;

  if (status !== 0)
    fail(`pinned TypeScript build for ${stage.target.name} exited with status ${status}`);
}

async function listFiles(root: string, directory = root): Promise<string[]> {
  const files: string[] = [];

  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name);

    if (entry.isSymbolicLink()) fail(`staged TSC output contains a symbolic link at ${absolute}`);

    if (entry.isDirectory()) files.push(...(await listFiles(root, absolute)));
    else if (entry.isFile()) files.push(absolute);
    else fail(`staged TSC output contains an unsupported filesystem entry at ${absolute}`);
  }

  return files;
}

async function copyCommonOutputs(stage: PackageStage, files: readonly string[]): Promise<void> {
  for (const inputPath of files) {
    const relativePath = relative(stage.normalRoot, inputPath);

    if (relativePath.endsWith(".js") || relativePath.endsWith(".js.map")) continue;

    const outputPath = resolve(stage.distRoot, relativePath);

    if (!isInside(stage.distRoot, outputPath))
      fail(`common output ${relativePath} escapes staged dist`);

    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, await readFile(inputPath));
  }
}

function assertCompleteSourceMap(map: unknown, mapPath: string): SourceMapV3 {
  if (
    !isEncodedSourceMap(map) ||
    map.file === null ||
    !isStringArray(map.sources) ||
    map.sources.length === 0 ||
    !isStringArray(map.names) ||
    (map.sourceRoot !== undefined && typeof map.sourceRoot !== "string")
  ) {
    fail(`source map ${mapPath} is not a complete Source Map v3 object`);
  }

  if (!isCompleteSourceMap(map)) {
    fail(`source map ${mapPath} does not preserve every original source byte string`);
  }

  return map;
}

interface ValidatedEncodedSourceMap extends Readonly<EncodedSourceMap> {
  readonly x_google_ignoreList?: number[];
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isNullableStringArray(value: unknown): value is (string | null)[] {
  return Array.isArray(value) && value.every((item) => item === null || typeof item === "string");
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => typeof item === "number");
}

function isEncodedSourceMap(value: unknown): value is ValidatedEncodedSourceMap {
  if (!isRecord(value)) return false;

  return (
    value.version === 3 &&
    (value.file === undefined || value.file === null || typeof value.file === "string") &&
    (value.sourceRoot === undefined || typeof value.sourceRoot === "string") &&
    isStringArray(value.names) &&
    isNullableStringArray(value.sources) &&
    typeof value.mappings === "string" &&
    (value.sourcesContent === undefined || isNullableStringArray(value.sourcesContent)) &&
    (value.ignoreList === undefined || isNumberArray(value.ignoreList)) &&
    (value.x_google_ignoreList === undefined || isNumberArray(value.x_google_ignoreList))
  );
}

function isCompleteSourceMap(value: ValidatedEncodedSourceMap): value is SourceMapV3 {
  return (
    value.file !== null &&
    isStringArray(value.sources) &&
    value.sources.length > 0 &&
    isStringArray(value.names) &&
    typeof value.mappings === "string" &&
    (value.sourceRoot === undefined || typeof value.sourceRoot === "string") &&
    isStringArray(value.sourcesContent) &&
    value.sourcesContent.length === value.sources.length
  );
}

function neutralModuleContract(
  packageName: string,
  relativePath: string,
): NeutralModuleContract | undefined {
  return NEUTRAL_MODULES[packageName]?.[relativePath.replaceAll(sep, "/")];
}

function selectedNeutralSourcePin(
  packageName: string,
  emittedRelativePath: string,
): SelectedNeutralSourcePin | undefined {
  if (!emittedRelativePath.endsWith(".js")) return undefined;
  const sourcePath = `${emittedRelativePath.replaceAll(sep, "/").slice(0, -3)}.ts`;

  return SELECTED_NEUTRAL_SOURCE_PINS.find(
    (pin) => pin.packageName === packageName && pin.sourcePath === sourcePath,
  );
}

async function verifySelectedNeutralSourceAssociation(
  packageName: string,
  packageRoot: string,
  emittedRelativePath: string,
  map: SourceMapV3,
  mapPath: string,
): Promise<void> {
  const selected = selectedNeutralSourcePin(packageName, emittedRelativePath);

  if (!selected) return;

  const sourcePath = join(packageRoot, "src", selected.sourcePath);
  const sourceBytes = await readFile(sourcePath);
  const sourcePin = pinFile(sourcePath, sourceBytes);

  if (sourcePin.bytes !== selected.bytes || sourcePin.sha256 !== selected.sha256) {
    fail(
      `${packageName}/${selected.sourcePath} changed after the selected source pin was captured`,
    );
  }

  const trace = new TraceMap(map, pathToFileURL(mapPath).href);
  const sourceContents = trace.sourcesContent;

  if (
    trace.resolvedSources.length !== 1 ||
    !sourceContents ||
    sourceContents.length !== 1 ||
    typeof sourceContents[0] !== "string" ||
    sourceContents[0] !== new TextDecoder("utf-8", { fatal: true }).decode(sourceBytes)
  ) {
    fail(
      `${packageName}/${emittedRelativePath} TSC map does not retain its exact selected TypeScript source`,
    );
  }

  const mappedSource = trace.resolvedSources[0];
  let mappedSourcePath: string;

  try {
    mappedSourcePath = mappedSource?.startsWith("file:")
      ? fileURLToPath(mappedSource)
      : mappedSource && isAbsolute(mappedSource)
        ? resolve(mappedSource)
        : "";
  } catch {
    mappedSourcePath = "";
  }

  if (!mappedSourcePath) {
    fail(`${packageName}/${emittedRelativePath} TSC map source is not a local file identity`);
  }

  const [actualSourcePath, expectedSourcePath] = await Promise.all([
    realpath(mappedSourcePath),
    realpath(sourcePath),
  ]);

  if (actualSourcePath !== expectedSourcePath) {
    fail(`${packageName}/${emittedRelativePath} TSC map does not identify ${selected.sourcePath}`);
  }
}

class SourcePositionIndex {
  readonly lineStarts: number[] = [0];
  readonly lineEnds: number[] = [];

  constructor(readonly text: string) {
    let offset = 0;

    while (offset < text.length) {
      const character = text[offset];

      if (character === "\r") {
        this.lineEnds.push(offset);
        offset += text[offset + 1] === "\n" ? 2 : 1;
        this.lineStarts.push(offset);
        continue;
      }

      if (character === "\n" || character === "\u2028" || character === "\u2029") {
        this.lineEnds.push(offset);
        offset += 1;
        this.lineStarts.push(offset);
        continue;
      }

      offset += 1;
    }

    this.lineEnds.push(text.length);
  }

  offsetAt(line: number, column: number): number {
    const start = this.lineStarts[line];
    const end = this.lineEnds[line];

    if (start === undefined || end === undefined || column < 0 || start + column > end) {
      fail(`source map position ${line}:${column} is outside generated neutral JavaScript`);
    }

    return start + column;
  }

  positionAt(offset: number): SourcePosition {
    if (!Number.isInteger(offset) || offset < 0 || offset > this.text.length) {
      fail(`generated neutral JavaScript offset ${offset} is outside its source`);
    }

    let low = 0;
    let high = this.lineStarts.length - 1;

    while (low < high) {
      const middle = Math.ceil((low + high) / 2);

      if (this.lineStarts[middle]! <= offset) low = middle;
      else high = middle - 1;
    }

    return { line: low, column: offset - this.lineStarts[low]! };
  }
}

function sourceRange(node: unknown, filename: string): SourceRange {
  if (
    !isRecord(node) ||
    !Array.isArray(node.range) ||
    node.range.length !== 2 ||
    !Number.isInteger(node.range[0]) ||
    !Number.isInteger(node.range[1])
  ) {
    fail(`${filename} has a source node without an exact UTF-16 range`);
  }

  return { start: node.range[0] as number, end: node.range[1] as number };
}

function applySourceEdit(source: string, edit: SourceEdit): string {
  if (edit.start < 0 || edit.end < edit.start || edit.end > source.length) {
    fail("neutral worker-client source edit is outside the emitted module");
  }

  return `${source.slice(0, edit.start)}${edit.replacement}${source.slice(edit.end)}`;
}

function outputOffsetForSource(offset: number, edit: SourceEdit): number | undefined {
  if (offset < edit.start) return offset;
  if (offset < edit.end) return undefined;

  return offset + edit.replacement.length - (edit.end - edit.start);
}

function sourceEditEvents(
  trace: TraceMap,
  inputCode: string,
  outputCode: string,
  edit: SourceEdit,
  filename: string,
): SourceMappingEvent[] {
  const inputPositions = new SourcePositionIndex(inputCode);
  const outputPositions = new SourcePositionIndex(outputCode);
  const events: SourceMappingEvent[] = [];
  const decoded = decodedMappings(trace);

  for (let line = 0; line < decoded.length; line += 1) {
    for (const segment of decoded[line] ?? []) {
      const generatedColumn = segment[0];

      if (generatedColumn === undefined) fail(`${filename}: map has a missing generated column`);

      if (segment.length !== 1) {
        const sourceIndex = segment[1];

        if (
          (segment.length !== 4 && segment.length !== 5) ||
          sourceIndex === undefined ||
          sourceIndex < 0 ||
          sourceIndex >= trace.resolvedSources.length
        ) {
          fail(`${filename}: map has a malformed source segment`);
        }
      }

      const inputOffset = inputPositions.offsetAt(line, generatedColumn);
      const generatedOffset = outputOffsetForSource(inputOffset, edit);

      if (generatedOffset === undefined) continue;

      events.push({
        generatedOffset,
        originalOffset: inputOffset,
        priority: 0,
        unmapped: segment.length === 1,
      });
    }
  }

  const generatedEnd = edit.start + edit.replacement.length;

  events.push({
    generatedOffset: edit.start,
    originalOffset: undefined,
    priority: 2,
    unmapped: true,
  });
  events.push({
    generatedOffset: generatedEnd,
    originalOffset: edit.end,
    priority: 1,
    unmapped: false,
  });
  events.sort(
    (left, right) => left.generatedOffset - right.generatedOffset || right.priority - left.priority,
  );
  const unique: SourceMappingEvent[] = [];

  for (const event of events) {
    const previous = unique[unique.length - 1];

    if (previous?.generatedOffset === event.generatedOffset) {
      if (event.priority > previous.priority) unique[unique.length - 1] = event;
      continue;
    }

    unique.push(event);
  }

  for (const event of unique) outputPositions.positionAt(event.generatedOffset);
  return unique;
}

function composeSourceEditMap(
  inputCode: string,
  outputCode: string,
  inputMap: SourceMapV3,
  inputJavaScriptUrl: string,
  inputMapUrl: string,
  outputJavaScriptUrl: string,
  outputMapUrl: string,
  edit: SourceEdit,
  filename: string,
): SourceMapV3 {
  const inputTrace = new TraceMap(inputMap, inputMapUrl);
  const inputContents = inputTrace.sourcesContent;

  if (
    inputTrace.resolvedSources.length !== inputMap.sources.length ||
    !inputContents ||
    inputContents.length !== inputTrace.resolvedSources.length ||
    !inputContents.every((content) => typeof content === "string")
  ) {
    fail(`${filename}: genuine map lost an original source during URL resolution`);
  }

  const outputPath = fileURLToPath(outputJavaScriptUrl);
  const outputMapPath = fileURLToPath(outputMapUrl);

  if (resolve(outputMapPath) !== resolve(`${outputPath}.map`)) {
    fail(`${filename}: relocated JavaScript and map URLs are not adjacent`);
  }

  const mapFile = relative(dirname(outputMapPath), outputPath).replaceAll(sep, "/");

  if (!mapFile || mapFile.startsWith("../") || mapFile.includes("\\")) {
    fail(`${filename}: relocated map does not name its adjacent JavaScript output`);
  }

  const mapping = new GenMapping({ file: mapFile });

  setSourceContent(mapping, inputJavaScriptUrl, inputCode);
  const inputPositions = new SourcePositionIndex(inputCode);
  const outputPositions = new SourcePositionIndex(outputCode);

  for (const event of sourceEditEvents(inputTrace, inputCode, outputCode, edit, filename)) {
    const generated = outputPositions.positionAt(event.generatedOffset);

    if (event.unmapped || event.originalOffset === undefined) {
      addSegment(mapping, generated.line, generated.column);
    } else {
      const original = inputPositions.positionAt(event.originalOffset);

      addSegment(
        mapping,
        generated.line,
        generated.column,
        inputJavaScriptUrl,
        original.line,
        original.column,
      );
    }
  }

  const { names, sources, sourcesContent, ignoreList, ...generatedMapFields } =
    toEncodedMap(mapping);
  const editMap = {
    ...generatedMapFields,
    names: [...names],
    sources: [...sources],
    ...(sourcesContent === undefined ? {} : { sourcesContent: [...sourcesContent] }),
    ...(ignoreList === undefined ? {} : { ignoreList: [...ignoreList] }),
  };
  const originalMap: SourceMapV3 = {
    ...inputMap,
    file: inputJavaScriptUrl,
    sources: [...inputTrace.resolvedSources],
    sourceRoot: undefined,
  };
  const composedValue = remapping([editMap, originalMap], () => null);

  if (!isEncodedSourceMap(composedValue)) {
    fail(`${filename}: source-map composition returned an invalid encoded version-3 map`);
  }

  const composedBase = composedValue;
  const composedTrace = new TraceMap(composedBase, outputMapUrl);
  const composedSources = [...composedTrace.resolvedSources];
  const composedContents = [...(composedBase.sourcesContent ?? [])];

  while (composedContents.length < composedSources.length) composedContents.push(null);

  for (let index = 0; index < inputTrace.resolvedSources.length; index += 1) {
    const sourceIdentity = inputTrace.resolvedSources[index];
    const content = inputContents[index];

    if (sourceIdentity === undefined || content === undefined) {
      fail(`${filename}: original TypeScript map source identity or content is incomplete`);
    }

    let sourceIndex = composedSources.indexOf(sourceIdentity);

    if (sourceIndex < 0) {
      sourceIndex = composedSources.length;
      composedSources.push(sourceIdentity);
      composedContents.push(content);
    } else {
      composedContents[sourceIndex] = content;
    }
  }

  const composedNames = [...composedBase.names];

  for (const name of inputMap.names) {
    if (!composedNames.includes(name)) composedNames.push(name);
  }

  const ignoreMetadata: { ignoreList?: number[]; x_google_ignoreList?: number[] } = {};

  for (const key of ["ignoreList", "x_google_ignoreList"] as const) {
    const values = inputMap[key];

    if (values === undefined) continue;

    if (
      !isNumberArray(values) ||
      values.some(
        (index) => !Number.isInteger(index) || index < 0 || index >= inputMap.sources.length,
      )
    ) {
      fail(`${filename}: original TypeScript map has invalid ${key} source indexes`);
    }

    const composedIndexes = values.flatMap((index) => {
      const sourceIdentity = inputTrace.resolvedSources[index];
      const composedIndex =
        sourceIdentity === undefined ? -1 : composedSources.indexOf(sourceIdentity);

      return composedIndex < 0 ? [] : [composedIndex];
    });

    ignoreMetadata[key] = [...new Set(composedIndexes)].sort((left, right) => left - right);
  }

  const finalValue = {
    ...composedBase,
    file: mapFile,
    names: composedNames,
    sources: composedSources,
    sourcesContent: composedContents,
    sourceRoot: undefined,
    ...ignoreMetadata,
  };

  if (!isEncodedSourceMap(finalValue)) {
    fail(`${filename}: restored source-map metadata is not a valid encoded version-3 map`);
  }

  const result = assertCompleteSourceMap(finalValue, outputMapPath);
  const resultTrace = new TraceMap(result, outputMapUrl);
  const resultContents = resultTrace.sourcesContent;

  if (
    resultTrace.resolvedSources.length !== result.sources.length ||
    !resultContents ||
    resultContents.length !== resultTrace.resolvedSources.length ||
    !resultContents.every((content) => typeof content === "string")
  ) {
    fail(`${filename}: relocated neutral import map did not retain every original source`);
  }

  for (let index = 0; index < inputTrace.resolvedSources.length; index += 1) {
    const sourceIdentity = inputTrace.resolvedSources[index];
    const content = inputContents[index];
    const resultIndex =
      sourceIdentity === undefined ? -1 : resultTrace.resolvedSources.indexOf(sourceIdentity);

    if (resultIndex < 0 || content === undefined || resultContents[resultIndex] !== content) {
      fail(`${filename}: relocated map changed an original source identity or content association`);
    }
  }

  return result;
}

function relativeModuleSpecifier(fromDirectory: string, targetPath: string): string {
  const relativePath = relative(fromDirectory, targetPath).replaceAll(sep, "/");

  return relativePath.startsWith(".") ? relativePath : `./${relativePath}`;
}

function exportedAsyncFunctionDeclaration(program: unknown, name: string): JsonRecord | undefined {
  const body = isRecord(program) && Array.isArray(program.body) ? program.body : [];
  const matches: JsonRecord[] = [];

  for (const statement of body) {
    if (
      !isRecord(statement) ||
      statement.type !== "ExportNamedDeclaration" ||
      !isRecord(statement.declaration) ||
      statement.declaration.type !== "FunctionDeclaration" ||
      statement.declaration.async !== true ||
      astIdentifier(statement.declaration.id) !== name
    )
      continue;

    matches.push(statement.declaration);
  }

  return matches.length === 1 ? matches[0] : undefined;
}

function bootstrapOptionsDefault(bootstrap: JsonRecord | undefined): JsonRecord | undefined {
  const parameter = Array.isArray(bootstrap?.params) ? bootstrap.params[3] : undefined;

  if (
    !isRecord(parameter) ||
    parameter.type !== "AssignmentPattern" ||
    astIdentifier(parameter.left) !== "options" ||
    !isRecord(parameter.right)
  ) {
    return undefined;
  }

  return parameter.right;
}

function isEmptyObjectLiteral(value: unknown): boolean {
  return (
    isRecord(value) &&
    value.type === "ObjectExpression" &&
    Array.isArray(value.properties) &&
    value.properties.length === 0
  );
}

function bootstrapDefaultCounter(value: JsonRecord, code: string, filename: string) {
  const expression = value.type === "ParenthesizedExpression" ? value.expression : value;

  if (
    !isRecord(expression) ||
    expression.type !== "SequenceExpression" ||
    !Array.isArray(expression.expressions) ||
    expression.expressions.length !== 2 ||
    !isEmptyObjectLiteral(expression.expressions[1])
  ) {
    return undefined;
  }

  const counter = expression.expressions[0];
  const range = sourceRange(counter, filename);

  return /^(cov_[0-9a-z]+)\(\)\.b\[(0|[1-9]\d*)\]\[0\]\+\+$/u.exec(
    code.slice(range.start, range.end).replaceAll(/\s/gu, ""),
  );
}

function hasInstrumentedBootstrapDefault(
  value: JsonRecord,
  code: string,
  filename: string,
  coverage: InstrumentedProfileDefault,
): boolean {
  const parsed = parseSync("application.ts", coverage.code, {
    lang: "ts",
    sourceType: "module",
    range: true,
  });
  const original = bootstrapOptionsDefault(
    exportedAsyncFunctionDeclaration(parsed.program, "bootstrapDevelopmentApplication"),
  );
  const prepared = original && bootstrapDefaultCounter(original, coverage.code, filename);
  const emitted = bootstrapDefaultCounter(value, code, filename);
  const bootstrap = /^(?:#![^\r\n]*\r?\n)?var (cov_[0-9a-z]+)=  \(\)=>\{/u.exec(coverage.code);

  return (
    parsed.errors.length === 0 &&
    prepared !== undefined &&
    prepared !== null &&
    emitted !== undefined &&
    emitted !== null &&
    prepared[1] === bootstrap?.[1] &&
    emitted[1] === prepared[1] &&
    emitted[2] === prepared[2] &&
    coverage.branches[prepared[2]!]?.type === "default-arg"
  );
}

function productionDevelopmentBootstrapEdits(
  code: string,
  filename: string,
  coverage?: InstrumentedProfileDefault,
): readonly SourceEdit[] {
  const parsed = parseSync(filename, code, { lang: "js", sourceType: "module", range: true });

  if (parsed.errors.length > 0) fail(`${filename} is not valid emitted ESM`);

  const bootstrap = exportedAsyncFunctionDeclaration(
    parsed.program,
    "bootstrapDevelopmentApplication",
  );
  const ordinary = exportedAsyncFunctionDeclaration(parsed.program, "bootstrapApplication");
  const core = functionDeclaration(parsed.program, "bootstrapApplicationCore");
  const parameters = bootstrap?.params;
  const optionsDefault = bootstrapOptionsDefault(bootstrap);
  const loader = "importDevelopmentDefinitions";
  const loaderImports = parsed.program.body.filter(
    (node) =>
      node.type === "ImportDeclaration" &&
      node.source.value === "#hesperia-development-definitions",
  );
  const loaderImport = loaderImports[0];
  const loaderBinding =
    loaderImport?.type === "ImportDeclaration" ? loaderImport.specifiers[0] : undefined;
  const loaderCalls: JsonRecord[] = [];
  let dynamicImports = 0;
  let bootstrapDeclarations = 0;

  walkAst(parsed.program, (node) => {
    if (node.type === "ImportExpression") dynamicImports += 1;

    if (node.type === "CallExpression" && astIdentifier(node.callee) === loader)
      loaderCalls.push(node);

    if (
      node.type === "FunctionDeclaration" &&
      astIdentifier(node.id) === "bootstrapDevelopmentApplication"
    )
      bootstrapDeclarations += 1;
  });

  if (
    !bootstrap ||
    bootstrapDeclarations !== 1 ||
    !ordinary ||
    !core ||
    !isRecord(bootstrap.body) ||
    bootstrap.body.type !== "BlockStatement" ||
    !Array.isArray(parameters) ||
    parameters.length !== 4 ||
    astIdentifier(parameters[0]) !== "window" ||
    astIdentifier(parameters[1]) !== "modules" ||
    astIdentifier(parameters[2]) !== "development" ||
    !optionsDefault ||
    !(coverage
      ? hasInstrumentedBootstrapDefault(optionsDefault, code, filename, coverage)
      : isEmptyObjectLiteral(optionsDefault)) ||
    countCalls(bootstrap, "bootstrapApplicationCore") !== 1 ||
    countCalls(ordinary, "bootstrapApplicationCore") !== 1 ||
    dynamicImports !== 0 ||
    loaderImports.length !== 1 ||
    loaderImport?.type !== "ImportDeclaration" ||
    sourceRange(loaderImport, filename).end > sourceRange(bootstrap.body, filename).start ||
    loaderImport.specifiers.length !== 1 ||
    loaderBinding?.type !== "ImportSpecifier" ||
    astIdentifier(loaderBinding.imported) !== loader ||
    astIdentifier(loaderBinding.local) !== loader ||
    loaderCalls.length !== 1 ||
    !nodeContains(bootstrap.body, loaderCalls[0])
  ) {
    fail(`${filename} lost the selected development bootstrap or browser definitions import`);
  }

  const arguments_ = loaderCalls[0]?.arguments;

  if (
    !Array.isArray(arguments_) ||
    arguments_.length !== 1 ||
    astIdentifier(arguments_[0]) !== "definitionsURL"
  ) {
    fail(`${filename} lost the selected managed definitions URL`);
  }

  return [
    {
      ...sourceRange(bootstrap.body, filename),
      replacement: `{\n    throw new Error("bootstrapDevelopmentApplication requires the development profile");\n}`,
    },
    { ...sourceRange(loaderImport, filename), replacement: "" },
  ];
}

function verifyDevelopmentDefinitionsProfile(code: string, filename: string, browser: boolean) {
  const parsed = parseSync(filename, code, { lang: "js", sourceType: "module", range: true });
  const loader = functionDeclaration(parsed.program, "importDevelopmentDefinitions");
  const imports: JsonRecord[] = [];

  walkAst(parsed.program, (node) => {
    if (node.type === "ImportExpression") imports.push(node);
  });

  if (
    parsed.errors.length > 0 ||
    !loader ||
    loader.async !== false ||
    loader.generator !== false ||
    imports.length !== (browser ? 1 : 0)
  )
    fail(`${filename} lost its development definitions profile`);

  if (!browser) return;

  const nativeImport = imports[0];
  const source = isRecord(nativeImport?.source) ? nativeImport.source : undefined;
  const arguments_ = source && Array.isArray(source.arguments) ? source.arguments : [];
  const member = arguments_[0];

  if (
    !nodeContains(loader.body, nativeImport) ||
    source?.type !== "CallExpression" ||
    astIdentifier(source.callee) !== "__rewriteRelativeImportExtension" ||
    arguments_.length !== 2 ||
    !isRecord(member) ||
    member.type !== "MemberExpression" ||
    member.computed !== false ||
    astIdentifier(member.object) !== "definitionsURL" ||
    astIdentifier(member.property) !== "href" ||
    !isRecord(arguments_[1]) ||
    arguments_[1].type !== "Literal" ||
    arguments_[1].value !== true
  )
    fail(`${filename} lost the selected managed definitions import shape`);
}

interface InstrumentedWorkerLauncher {
  readonly code: string;
  readonly statements: Readonly<Record<string, unknown>>;
}

function isWorkerLauncherAwait(value: unknown): boolean {
  return (
    isAwaitedNamedCall(value, "createProjectWorkerLauncher") &&
    isRecord(value) &&
    isRecord(value.argument) &&
    Array.isArray(value.argument.arguments) &&
    value.argument.arguments.length === 1 &&
    isImportMetaUrl(value.argument.arguments[0])
  );
}

function workerLauncherCounter(value: unknown, code: string, filename: string) {
  const sequence =
    isRecord(value) && value.type === "ParenthesizedExpression" ? value.expression : value;

  if (
    !isRecord(sequence) ||
    sequence.type !== "SequenceExpression" ||
    !Array.isArray(sequence.expressions) ||
    sequence.expressions.length !== 2 ||
    !isWorkerLauncherAwait(sequence.expressions[1])
  ) {
    return undefined;
  }

  const counter = sequence.expressions[0];

  if (!isRecord(counter) || counter.type !== "UpdateExpression" || counter.prefix !== false)
    return undefined;

  const range = sourceRange(counter, filename);

  return /^(cov_[a-z0-9]+)\(\)\.s\[(0|[1-9]\d*)\]\+\+$/u.exec(
    code.slice(range.start, range.end).replaceAll(/\s/gu, ""),
  );
}

function preparedWorkerLauncherCounters(
  callers: readonly string[],
  input: InstrumentedWorkerLauncher,
  filename: string,
): string[] {
  const parsed = parseSync("project-worker-client.ts", input.code, {
    lang: "ts",
    sourceType: "module",
    range: true,
  });
  const bootstrap = /^var (cov_[a-z0-9]+)=  \(\)=>\{/u.exec(input.code)?.[1];

  if (parsed.errors.length > 0 || !bootstrap)
    fail(`${filename} has no prepared worker-launcher coverage input`);

  const counters = callers.map((name) => {
    const caller = exportedAsyncFunctionDeclaration(parsed.program, name);
    const values = variableInitializers(caller, "launcher");
    const counter = workerLauncherCounter(values[0], input.code, filename);

    if (
      values.length !== 1 ||
      !counter ||
      counter[1] !== bootstrap ||
      !Object.hasOwn(input.statements, counter[2]!)
    ) {
      fail(`${filename} did not retain the prepared statement counter for ${name}`);
    }

    return counter[0];
  });

  if (new Set(counters).size !== counters.length)
    fail(`${filename} reused a worker launcher statement counter`);

  return counters;
}

function workerClientImportEdit(
  code: string,
  filename: string,
  sourceSpecifier: string,
  targetSpecifier: string,
  coverage?: InstrumentedWorkerLauncher,
): SourceEdit {
  const parsed = parseSync(filename, code, { lang: "js", sourceType: "module", range: true });

  if (parsed.errors.length > 0) fail(`${filename} is not valid emitted ESM`);
  const imports = collectImports(parsed.program);
  const importDeclaration = (
    isRecord(parsed.program) && Array.isArray(parsed.program.body) ? parsed.program.body : []
  ).find(
    (node) =>
      isRecord(node) &&
      node.type === "ImportDeclaration" &&
      isRecord(node.source) &&
      literalString(node.source) === sourceSpecifier,
  );

  if (
    !isRecord(importDeclaration) ||
    !isRecord(importDeclaration.source) ||
    literalString(importDeclaration.source) !== sourceSpecifier
  ) {
    fail(`${filename} lost its exact worker-launcher import declaration`);
  }

  const startupImports = imports.declarations.filter((item) => item.specifier === sourceSpecifier);
  const matches = startupImports.filter(
    (item) =>
      item.kind === "import" &&
      item.bindings.length === 1 &&
      item.bindings[0]?.imported === "createProjectWorkerLauncher" &&
      item.bindings[0]?.local === "createProjectWorkerLauncher",
  );

  if (startupImports.length !== 1 || matches.length !== 1) {
    fail(
      `${filename} must import only the selected createProjectWorkerLauncher binding from ${sourceSpecifier}`,
    );
  }

  const validCallRanges: SourceRange[] = [];
  let launcherCallCount = 0;
  let launcherReferenceCount = 0;

  walkAst(parsed.program, (node) => {
    if (
      node.type === "Identifier" &&
      node.name === "createProjectWorkerLauncher" &&
      !nodeContains(importDeclaration, node)
    ) {
      launcherReferenceCount += 1;
    }

    if (
      node.type === "CallExpression" &&
      astIdentifier(node.callee) === "createProjectWorkerLauncher"
    ) {
      launcherCallCount += 1;

      if (
        Array.isArray(node.arguments) &&
        node.arguments.length === 1 &&
        isImportMetaUrl(node.arguments[0])
      ) {
        validCallRanges.push(sourceRange(node, filename));
      }
    }
  });

  const callers = ["runProjectWorker", "runDevelopmentProjectWorker"];
  const counters = coverage && preparedWorkerLauncherCounters(callers, coverage, filename);
  const callerCallsMatch = callers.every((name, index) => {
    const caller = exportedAsyncFunctionDeclaration(parsed.program, name);

    return (
      caller !== undefined &&
      countCalls(caller, "createProjectWorkerLauncher") === 1 &&
      hasVariableInitializer(caller, "launcher", (value) =>
        counters
          ? workerLauncherCounter(value, code, filename)?.[0] === counters[index]
          : isWorkerLauncherAwait(value),
      )
    );
  });

  if (
    launcherCallCount !== 2 ||
    validCallRanges.length !== 2 ||
    launcherReferenceCount !== 2 ||
    !callerCallsMatch
  ) {
    fail(
      `${filename} must await one worker launcher call in each selected project-worker entry, passing each entry's import.meta.url`,
    );
  }

  const selectProjectWorker = functionDeclaration(parsed.program, "selectProjectWorker");
  const workerResolver = imports.resolverCalls[0];
  const workerResolverArguments = workerResolver?.node.arguments;

  if (
    !selectProjectWorker ||
    imports.resolverCalls.length !== 1 ||
    !hasMetaResolveForRoute(imports, selectProjectWorker, "#hesperia-project-worker") ||
    workerResolver?.argumentCount !== 1 ||
    !Array.isArray(workerResolverArguments) ||
    workerResolverArguments.length !== 1 ||
    literalString(workerResolverArguments[0]) !== "#hesperia-project-worker"
  ) {
    fail(
      `${filename} must retain the literal project-worker private-route resolution inside selectProjectWorker`,
    );
  }

  const edit = sourceRange(importDeclaration.source, filename);

  return { ...edit, replacement: JSON.stringify(targetSpecifier) };
}

type ToolingStartupConsumer = "client" | "worker";

function toolingStartupConsumer(
  packageName: string,
  relativePath: string,
): ToolingStartupConsumer | undefined {
  if (packageName !== "@hesperia/tooling") return undefined;
  if (relativePath === "project-worker-client.js") return "client";
  if (relativePath === "project-worker.js") return "worker";
  return undefined;
}

function workerMessageImportEdit(
  code: string,
  filename: string,
  sourceSpecifier: string,
  targetSpecifier: string,
): SourceEdit {
  const parsed = parseSync(filename, code, { lang: "js", sourceType: "module", range: true });

  if (parsed.errors.length > 0) fail(filename + " is not valid emitted ESM");
  const imports = collectImports(parsed.program);
  const declarations = imports.declarations.filter((item) => item.specifier === sourceSpecifier);
  const declaration = declarations[0];

  if (
    declarations.length !== 1 ||
    declaration?.kind !== "import" ||
    declaration.bindings.length !== 1 ||
    declaration.bindings[0]?.imported !== "validateDevelopmentWorkerIpcMessage" ||
    declaration.bindings[0]?.local !== "validateDevelopmentWorkerIpcMessage"
  ) {
    fail(filename + " must retain its exact common startup IPC-validator import");
  }

  const importDeclaration = (
    isRecord(parsed.program) && Array.isArray(parsed.program.body) ? parsed.program.body : []
  ).find(
    (node) =>
      isRecord(node) &&
      node.type === "ImportDeclaration" &&
      isRecord(node.source) &&
      literalString(node.source) === sourceSpecifier,
  );

  if (!isRecord(importDeclaration) || !isRecord(importDeclaration.source)) {
    fail(filename + " lost its exact common startup import declaration");
  }

  let referenceCount = 0;

  walkAst(parsed.program, (node) => {
    if (
      node.type === "Identifier" &&
      node.name === "validateDevelopmentWorkerIpcMessage" &&
      !nodeContains(importDeclaration, node)
    ) {
      referenceCount += 1;
    }
  });
  const callers = [
    ["enableDevelopmentIpc", "message"],
    ["readDevelopmentControl", "value"],
    ["writeWorkerFrame", "message"],
  ] as const;
  const callersMatch = callers.every(([name, argument]) => {
    const caller = functionDeclaration(parsed.program, name);

    if (!caller || countCalls(caller, "validateDevelopmentWorkerIpcMessage") !== 1) return false;
    let argumentMatches = false;

    walkAst(caller, (node) => {
      if (
        node.type === "CallExpression" &&
        astIdentifier(node.callee) === "validateDevelopmentWorkerIpcMessage" &&
        Array.isArray(node.arguments) &&
        node.arguments.length === 1 &&
        astIdentifier(node.arguments[0]) === argument
      ) {
        argumentMatches = true;
      }
    });
    return argumentMatches;
  });

  if (
    referenceCount !== 3 ||
    countCalls(parsed.program, "validateDevelopmentWorkerIpcMessage") !== 3 ||
    !callersMatch
  ) {
    fail(filename + " must retain the three selected worker IPC-validator callsites");
  }

  const edit = sourceRange(importDeclaration.source, filename);

  return { ...edit, replacement: JSON.stringify(targetSpecifier) };
}

function toolingStartupImportEdit(
  consumer: ToolingStartupConsumer,
  code: string,
  filename: string,
  sourceSpecifier: string,
  targetSpecifier: string,
  coverage?: InstrumentedWorkerLauncher,
): SourceEdit {
  return consumer === "client"
    ? workerClientImportEdit(code, filename, sourceSpecifier, targetSpecifier, coverage)
    : workerMessageImportEdit(code, filename, sourceSpecifier, targetSpecifier);
}

function validateToolingStartupProfileImport(
  consumer: ToolingStartupConsumer,
  outputRoot: string,
  filename: string,
  profile: "development" | "default",
  code: string,
): string {
  const commonStartupPath = resolve(outputRoot, "cli-startup.js");
  const expectedSpecifier = relativeModuleSpecifier(dirname(filename), commonStartupPath);

  if (
    !isInside(outputRoot, commonStartupPath) ||
    resolve(dirname(filename), expectedSpecifier) !== commonStartupPath ||
    (profile === "default" && expectedSpecifier !== "./cli-startup.js")
  ) {
    fail(
      `${filename} worker startup import does not resolve to the selected common startup module`,
    );
  }

  toolingStartupImportEdit(consumer, code, filename, expectedSpecifier, expectedSpecifier);
  return expectedSpecifier;
}

interface InstrumentedProfileDefault {
  readonly code: string;
  readonly branches: Readonly<Record<string, { readonly type: string }>>;
}

/** Project one normal TypeScript module and its genuine adjacent map into the stock profiles. */
export function projectProfileJavaScript(options: {
  readonly packageName: string;
  readonly relativePath: string;
  readonly originalPath: string;
  readonly outputRoot: string;
  readonly normalJavaScriptBytes: Uint8Array;
  readonly sourceMap: unknown;
  readonly coverage?: InstrumentedProfileDefault;
  readonly assertionCoverage?: NonNullable<AssertionSpecializationInput["coverage"]>;
  readonly workerLauncherCoverage?: InstrumentedWorkerLauncher;
}) {
  const { packageName, originalPath, outputRoot, normalJavaScriptBytes, sourceMap, coverage } =
    options;
  const relativePath = options.relativePath.replaceAll(sep, "/");

  const originalMapPath = `${originalPath}.map`;
  const productionPath = resolve(outputRoot, relativePath);
  const developmentPath = resolve(outputRoot, "development", relativePath);

  if (!isInside(outputRoot, productionPath) || !isInside(outputRoot, developmentPath)) {
    fail(`${packageName} module ${relativePath} escapes the profile output roots`);
  }

  const productionMapPath = `${productionPath}.map`;
  const developmentMapPath = `${developmentPath}.map`;
  const result = specializeAssertions({
    filename: `${packageName}/${relativePath.replaceAll(sep, "/")}`,
    sourceBytes: normalJavaScriptBytes,
    sourceMap: assertCompleteSourceMap(sourceMap, originalMapPath),
    originalJavaScriptUrl: pathToFileURL(originalPath).href,
    originalMapUrl: pathToFileURL(originalMapPath).href,
    productionJavaScriptUrl: pathToFileURL(productionPath).href,
    productionMapUrl: pathToFileURL(productionMapPath).href,
    developmentJavaScriptUrl: pathToFileURL(developmentPath).href,
    developmentMapUrl: pathToFileURL(developmentMapPath).href,
    ...(options.assertionCoverage === undefined ? {} : { coverage: options.assertionCoverage }),
  });

  const neutral = neutralModuleContract(packageName, relativePath);
  const startupConsumer = toolingStartupConsumer(packageName, relativePath);
  let productionCode = result.production.code;
  let productionMap = result.production.composedMap;
  let developmentCode = result.development.code;
  let developmentMap = result.development.composedMap;

  if (neutral || startupConsumer) {
    const expectedBytes = normalJavaScriptBytes;

    if (
      !sameBytes(new TextEncoder().encode(result.production.code), expectedBytes) ||
      !sameBytes(new TextEncoder().encode(result.development.code), expectedBytes)
    ) {
      fail(
        `${packageName}/${relativePath} neutral source changed beyond normal TypeScript output during assertion specialization`,
      );
    }
  }

  if (startupConsumer) {
    const commonStartupPath = resolve(outputRoot, "cli-startup.js");
    const productionSpecifier = relativeModuleSpecifier(dirname(productionPath), commonStartupPath);
    const developmentSpecifier = relativeModuleSpecifier(
      dirname(developmentPath),
      commonStartupPath,
    );

    if (
      !isInside(outputRoot, commonStartupPath) ||
      resolve(dirname(productionPath), productionSpecifier) !== commonStartupPath ||
      resolve(dirname(developmentPath), developmentSpecifier) !== commonStartupPath ||
      productionSpecifier !== "./cli-startup.js"
    ) {
      fail(
        `${packageName} worker startup imports do not resolve to the selected common startup module`,
      );
    }

    toolingStartupImportEdit(
      startupConsumer,
      result.production.code,
      productionPath,
      "./cli-startup.js",
      productionSpecifier,
      options.workerLauncherCoverage,
    );
    const edit = toolingStartupImportEdit(
      startupConsumer,
      result.development.code,
      developmentPath,
      "./cli-startup.js",
      developmentSpecifier,
      options.workerLauncherCoverage,
    );

    if (result.development.code.slice(edit.start, edit.end) !== edit.replacement) {
      developmentCode = applySourceEdit(result.development.code, edit);
      developmentMap = composeSourceEditMap(
        result.development.code,
        developmentCode,
        assertCompleteSourceMap(result.development.composedMap, developmentMapPath),
        pathToFileURL(developmentPath).href,
        pathToFileURL(developmentMapPath).href,
        pathToFileURL(developmentPath).href,
        pathToFileURL(developmentMapPath).href,
        edit,
        `${packageName}/${relativePath}`,
      );
    }
  }

  if (packageName === "hesperia" && relativePath === "runtime/application.js") {
    const edits = productionDevelopmentBootstrapEdits(productionCode, productionPath, coverage);

    productionDevelopmentBootstrapEdits(developmentCode, developmentPath, coverage);

    for (const edit of edits) {
      const previousCode = productionCode;

      productionCode = applySourceEdit(previousCode, edit);
      productionMap = composeSourceEditMap(
        previousCode,
        productionCode,
        assertCompleteSourceMap(productionMap, productionMapPath),
        pathToFileURL(productionPath).href,
        pathToFileURL(productionMapPath).href,
        pathToFileURL(productionPath).href,
        pathToFileURL(productionMapPath).href,
        edit,
        `${packageName}/${relativePath}`,
      );
    }
  }

  if (packageName === "hesperia") {
    if (relativePath === "runtime/development-definitions.browser.js")
      verifyDevelopmentDefinitionsProfile(developmentCode, developmentPath, true);

    if (relativePath === "runtime/development-definitions.native.js")
      verifyDevelopmentDefinitionsProfile(developmentCode, developmentPath, false);
  }

  if (neutral && result.production.code !== result.development.code) {
    fail(`${packageName} neutral module ${relativePath} changes between runtime profiles`);
  }

  return {
    production: { path: productionPath, code: productionCode, map: productionMap },
    development:
      !neutral || neutral.output === "common-and-development"
        ? { path: developmentPath, code: developmentCode, map: developmentMap }
        : undefined,
  };
}

async function specializeOutputs(stage: PackageStage, files: readonly string[]): Promise<void> {
  const sourceFiles = files.filter((filename) => extname(filename) === ".js");

  if (sourceFiles.length === 0) fail(`${stage.target.name} emitted no per-file JavaScript modules`);

  let projectedDevelopmentBootstrap = false;

  for (const originalPath of sourceFiles) {
    const relativePath = relative(stage.normalRoot, originalPath);
    const originalMapPath = `${originalPath}.map`;
    const originalMapBytes = await readFile(originalMapPath).catch(() => undefined);

    if (!originalMapBytes)
      fail(`${stage.target.name} TSC module ${relativePath} has no adjacent genuine map`);

    let sourceMap: unknown;

    try {
      sourceMap = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(originalMapBytes),
      ) as unknown;
    } catch (error) {
      fail(
        `${stage.target.name} map ${relativePath}.map is invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const checkedMap = assertCompleteSourceMap(sourceMap, originalMapPath);

    await verifySelectedNeutralSourceAssociation(
      stage.manifest.name,
      stage.target.packageRoot,
      relativePath,
      checkedMap,
      originalMapPath,
    );
    const normalJavaScriptBytes = await readFile(originalPath);
    const result = projectProfileJavaScript({
      packageName: stage.manifest.name,
      relativePath,
      originalPath,
      outputRoot: stage.distRoot,
      normalJavaScriptBytes,
      sourceMap: checkedMap,
    });
    const normalizedRelativePath = relativePath.replaceAll(sep, "/");
    const { production, development } = result;

    if (stage.manifest.name === "hesperia" && normalizedRelativePath === "runtime/application.js") {
      if (projectedDevelopmentBootstrap)
        fail(
          `${stage.manifest.name} emitted the selected runtime application module more than once`,
        );

      projectedDevelopmentBootstrap = true;
    }

    for (const output of development ? [production, development] : [production]) {
      await mkdir(dirname(output.path), { recursive: true });
      await writeFile(output.path, output.code, "utf8");
      await writeFile(`${output.path}.map`, JSON.stringify(output.map), "utf8");
    }

    const neutral = neutralModuleContract(stage.manifest.name, relativePath);
    const startupConsumer = toolingStartupConsumer(stage.manifest.name, normalizedRelativePath);

    if (neutral || startupConsumer) {
      const finalPaths = [production.path, `${production.path}.map`];

      if (development) finalPaths.push(development.path, `${development.path}.map`);

      const finalPins = await Promise.all(finalPaths.map((path) => captureFilePin(path)));

      stage.neutralArtifactAssociations.push({
        relativePath: normalizedRelativePath,
        normalPins: [
          pinFile(originalPath, normalJavaScriptBytes),
          pinFile(originalMapPath, originalMapBytes),
        ],
        finalPins,
      });
    }
  }

  if (stage.manifest.name === "hesperia" && !projectedDevelopmentBootstrap)
    fail("hesperia did not emit the selected runtime application module");
}

async function validateMaps(stage: PackageStage): Promise<void> {
  const files = await listFiles(stage.distRoot);
  const javascript = files.filter((filename) => extname(filename) === ".js");

  for (const filename of javascript) {
    const mapPath = `${filename}.map`;
    const mapBytes = await readFile(mapPath).catch(() => undefined);

    if (!mapBytes)
      fail(
        `${stage.target.name} final module ${relative(stage.distRoot, filename)} has no adjacent map`,
      );

    const map = assertCompleteSourceMap(parseJsonRecord(mapBytes, mapPath), mapPath);

    const mapUrl = pathToFileURL(mapPath).href;
    const outputUrl = pathToFileURL(filename).href;

    if (typeof map.file !== "string") {
      fail(
        `${stage.target.name} final map ${relative(stage.distRoot, mapPath)} has no JavaScript output identity`,
      );
    }

    let resolvedOutputUrl: string;

    try {
      resolvedOutputUrl = new URL(map.file, mapUrl).href;
    } catch (error) {
      fail(
        `${stage.target.name} final map ${relative(stage.distRoot, mapPath)} has an invalid JavaScript output identity: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (resolvedOutputUrl !== outputUrl) {
      fail(
        `${stage.target.name} final map ${relative(stage.distRoot, mapPath)} does not resolve to its adjacent JavaScript output`,
      );
    }

    let trace: TraceMap;

    try {
      trace = new TraceMap(map, mapUrl);
      decodedMappings(trace);
    } catch (error) {
      fail(
        `${stage.target.name} final map ${relative(stage.distRoot, mapPath)} cannot be decoded: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (
      trace.sourcesContent?.length !== trace.resolvedSources.length ||
      !trace.sourcesContent?.every((content) => typeof content === "string")
    ) {
      fail(
        `${stage.target.name} final map ${relative(stage.distRoot, mapPath)} lost original source content`,
      );
    }
  }
}

async function validateTargetsAtRoot(input: PackageInput, outputRoot: string): Promise<void> {
  const targets = [...input.target.exportTargets, ...input.target.binTargets];

  for (const target of targets) {
    const output = validateOutputPath(outputRoot, target, input.target.name);
    const info = await stat(output).catch(() => undefined);

    if (!info?.isFile())
      fail(`${input.target.name} profile output did not emit declared target ${target}`);
  }

  for (const [key, value] of privateRouteEntries(input)) {
    const declared: string[] = [];

    collectStrings(value, declared);

    for (const target of new Set(declared)) {
      if (!target.startsWith("./dist/")) continue;

      const output = validateOutputPath(outputRoot, target, input.manifest.name);
      const info = await stat(output).catch(() => undefined);

      if (!info?.isFile())
        fail(`${input.manifest.name} private route ${key} has no profile target ${target}`);
    }
  }
}

async function validateDeclaredStageTargets(stage: PackageStage): Promise<void> {
  await validateTargetsAtRoot(stage, stage.distRoot);

  const preparations = stage.typePreparation?.selectedAliases ?? [];

  for (const alias of preparations) {
    if (!alias.declarationTarget.startsWith("./dist/")) {
      fail(`${stage.target.name} private alias ${alias.key} has no common dist declaration target`);
    }

    const declarationPath = validateOutputPath(
      stage.distRoot,
      alias.declarationTarget,
      stage.target.name,
    );
    const declaration = await stat(declarationPath).catch(() => undefined);

    if (!declaration?.isFile()) {
      fail(
        `${stage.target.name} private alias ${alias.key} source ${alias.sourcePath} did not produce ${alias.declarationTarget}`,
      );
    }
  }
}

interface ImportInventory {
  readonly static: string[];
  readonly dynamic: string[];
  readonly resolved: string[];
  readonly computedDynamic: string[];
  readonly forbidden: string[];
  readonly declarations: readonly {
    readonly kind: "import" | "reexport";
    readonly specifier: string;
    readonly bindings: readonly NeutralImportBinding[];
  }[];
  readonly dynamicExpressions: readonly {
    readonly node: JsonRecord;
    readonly source: unknown;
    readonly awaited: boolean;
  }[];
  readonly resolverCalls: readonly {
    readonly kind: "import-meta" | "bun";
    readonly node: JsonRecord;
    readonly specifier: string | undefined;
    readonly argumentCount: number;
  }[];
}

function identifier(node: unknown, expected: string): boolean {
  return isRecord(node) && node.type === "Identifier" && node.name === expected;
}

function staticMember(node: unknown, objectName: string, propertyName: string): boolean {
  return (
    isRecord(node) &&
    node.type === "MemberExpression" &&
    node.computed === false &&
    identifier(node.object, objectName) &&
    identifier(node.property, propertyName)
  );
}

function isImportMetaResolve(node: unknown): boolean {
  if (
    !isRecord(node) ||
    node.type !== "MemberExpression" ||
    node.computed !== false ||
    !identifier(node.property, "resolve") ||
    !isRecord(node.object) ||
    node.object.type !== "MetaProperty"
  )
    return false;

  const meta = node.object.meta;
  const property = node.object.property;

  return identifier(meta, "import") && identifier(property, "meta");
}

function literalString(node: unknown): string | undefined {
  return isRecord(node) &&
    (node.type === "Literal" || node.type === "StringLiteral") &&
    typeof node.value === "string"
    ? node.value
    : undefined;
}

function astBindingName(node: unknown): string | undefined {
  if (!isRecord(node)) return undefined;
  if (node.type === "Identifier" && typeof node.name === "string") return node.name;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  return undefined;
}

function moduleStringBindings(program: unknown): ReadonlyMap<string, string> {
  const constants = new Map<string, string>();
  const body = isRecord(program) && Array.isArray(program.body) ? program.body : [];

  for (const statement of body) {
    const declaration =
      isRecord(statement) && statement.type === "ExportNamedDeclaration"
        ? statement.declaration
        : statement;

    if (
      !isRecord(declaration) ||
      declaration.type !== "VariableDeclaration" ||
      declaration.kind !== "const" ||
      !Array.isArray(declaration.declarations)
    )
      continue;

    for (const item of declaration.declarations) {
      if (
        !isRecord(item) ||
        !isRecord(item.id) ||
        item.id.type !== "Identifier" ||
        typeof item.id.name !== "string"
      )
        continue;

      const value = literalString(item.init);

      if (value !== undefined) constants.set(item.id.name, value);
    }
  }

  return constants;
}

function resolverSpecifier(
  value: unknown,
  constants: ReadonlyMap<string, string>,
): string | undefined {
  const literal = literalString(value);

  if (literal !== undefined) return literal;

  if (isRecord(value) && value.type === "Identifier" && typeof value.name === "string") {
    return constants.get(value.name);
  }

  return undefined;
}

function collectImports(program: unknown): ImportInventory {
  const staticSpecifiers: string[] = [];
  const dynamicSpecifiers: string[] = [];
  const resolvedSpecifiers: string[] = [];
  const computedDynamic: string[] = [];
  const forbidden: string[] = [];
  const declarations: {
    kind: "import" | "reexport";
    specifier: string;
    bindings: NeutralImportBinding[];
  }[] = [];
  const dynamicExpressions: { node: JsonRecord; source: unknown; awaited: boolean }[] = [];
  const resolverCalls: {
    kind: "import-meta" | "bun";
    node: JsonRecord;
    specifier: string | undefined;
    argumentCount: number;
  }[] = [];
  const constants = moduleStringBindings(program);
  const seen = new Set<object>();

  const visit = (value: unknown, parent?: JsonRecord): void => {
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);

    if (Array.isArray(value)) {
      for (const item of value) visit(item, parent);

      return;
    }

    const node = value as JsonRecord;
    const type = typeof node.type === "string" ? node.type : "";

    if (
      type === "ImportDeclaration" ||
      type === "ExportNamedDeclaration" ||
      type === "ExportAllDeclaration"
    ) {
      const source = node.source;

      if (source !== null && source !== undefined) {
        const specifier = literalString(source);

        if (specifier === undefined) {
          forbidden.push(`${type} has a nonliteral source`);
        } else {
          staticSpecifiers.push(specifier);
          const bindings: NeutralImportBinding[] = [];

          if (type === "ImportDeclaration" && Array.isArray(node.specifiers)) {
            for (const item of node.specifiers) {
              if (!isRecord(item)) {
                forbidden.push("static import has an unsupported binding");
                continue;
              }

              if (item.type === "ImportSpecifier") {
                const imported = astBindingName(item.imported);
                const local = astBindingName(item.local);

                if (imported === undefined || local === undefined) {
                  forbidden.push("static import has an unsupported named binding");
                } else {
                  bindings.push({ imported, local });
                }
              } else if (item.type === "ImportDefaultSpecifier") {
                const local = astBindingName(item.local);

                if (local === undefined)
                  forbidden.push("static import has an unsupported default binding");
                else bindings.push({ imported: "default", local });
              } else if (item.type === "ImportNamespaceSpecifier") {
                const local = astBindingName(item.local);

                if (local === undefined)
                  forbidden.push("static import has an unsupported namespace binding");
                else bindings.push({ imported: "*", local });
              } else {
                forbidden.push("static import has an unsupported binding kind");
              }
            }
          }

          declarations.push({
            kind: type === "ImportDeclaration" ? "import" : "reexport",
            specifier,
            bindings,
          });
        }
      }
    }

    if (type === "ImportExpression") {
      const source = node.source;
      const sourceText = literalString(source);

      dynamicExpressions.push({
        node,
        source,
        awaited: parent?.type === "AwaitExpression" && parent.argument === value,
      });

      if (sourceText !== undefined) dynamicSpecifiers.push(sourceText);
      else computedDynamic.push("dynamic import is not a string literal");
    }

    if (type === "CallExpression") {
      const callee = node.callee;
      const args = Array.isArray(node.arguments) ? node.arguments : [];
      const first = args[0];
      const resolverKind = isImportMetaResolve(callee)
        ? "import-meta"
        : staticMember(callee, "Bun", "resolveSync")
          ? "bun"
          : undefined;

      if (resolverKind) {
        const specifier = resolverSpecifier(first, constants);

        resolverCalls.push({ kind: resolverKind, node, specifier, argumentCount: args.length });

        if (specifier !== undefined) resolvedSpecifiers.push(specifier);
      }

      if (
        isRecord(callee) &&
        callee.type === "Identifier" &&
        (callee.name === "require" || callee.name === "eval")
      ) {
        forbidden.push(`${String(callee.name)} call is not admitted in a neutral entry`);
      }
    }

    if (type === "NewExpression") {
      const callee = node.callee;

      if (isRecord(callee) && callee.type === "Identifier" && callee.name === "Function") {
        forbidden.push("new Function is not admitted in a neutral entry");
      }
    }

    if (
      (isImportMetaResolve(node) || staticMember(node, "Bun", "resolveSync")) &&
      !(parent?.type === "CallExpression" && parent.callee === value)
    ) {
      forbidden.push("module resolver reference is not a direct call");
    }

    for (const child of Object.values(node)) visit(child, node);
  };

  visit(program);

  return {
    static: staticSpecifiers,
    dynamic: dynamicSpecifiers,
    resolved: resolvedSpecifiers,
    computedDynamic,
    forbidden,
    declarations,
    dynamicExpressions,
    resolverCalls,
  };
}

function walkAst(root: unknown, visit: (node: JsonRecord) => void): void {
  const seen = new Set<object>();

  const walk = (value: unknown): void => {
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);

    if (Array.isArray(value)) {
      for (const child of value) walk(child);
      return;
    }

    const node = value as JsonRecord;

    if (typeof node.type === "string") visit(node);

    for (const child of Object.values(node)) walk(child);
  };

  walk(root);
}

function astIdentifier(node: unknown): string | undefined {
  return isRecord(node) && node.type === "Identifier" && typeof node.name === "string"
    ? node.name
    : undefined;
}

function functionDeclaration(program: unknown, name: string): JsonRecord | undefined {
  const body = isRecord(program) && Array.isArray(program.body) ? program.body : [];

  for (const statement of body) {
    const declaration =
      isRecord(statement) && statement.type === "ExportNamedDeclaration"
        ? statement.declaration
        : statement;

    if (
      isRecord(declaration) &&
      declaration.type === "FunctionDeclaration" &&
      astIdentifier(declaration.id) === name
    )
      return declaration;
  }

  return undefined;
}

function variableInitializers(root: unknown, name: string): unknown[] {
  const initializers: unknown[] = [];

  walkAst(root, (node) => {
    if (node.type === "VariableDeclarator" && astIdentifier(node.id) === name) {
      initializers.push(node.init);
    }
  });

  return initializers;
}

function callName(node: unknown): string | undefined {
  if (!isRecord(node) || node.type !== "CallExpression") return undefined;
  return astIdentifier(node.callee);
}

function hasCall(root: unknown, name: string): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (callName(node) === name) found = true;
  });
  return found;
}

function nodeContains(root: unknown, target: unknown): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (node === target) found = true;
  });
  return found;
}

function memberAccess(node: unknown, object: string, property: string): boolean {
  return (
    isRecord(node) &&
    node.type === "MemberExpression" &&
    node.computed === false &&
    astIdentifier(node.object) === object &&
    astIdentifier(node.property) === property
  );
}

function hasMemberAccess(root: unknown, object: string, property: string): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (memberAccess(node, object, property)) found = true;
  });
  return found;
}

function hasStringLiteral(root: unknown, value: string): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (literalString(node) === value) found = true;
  });
  return found;
}

function hasThrow(root: unknown): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (node.type === "ThrowStatement") found = true;
  });
  return found;
}

function hasFailClosedPortCheck(root: unknown, guard: string, valueName: string): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (
      node.type !== "IfStatement" ||
      !isRecord(node.test) ||
      node.test.type !== "UnaryExpression" ||
      node.test.operator !== "!" ||
      !isRecord(node.test.argument) ||
      node.test.argument.type !== "CallExpression" ||
      astIdentifier(node.test.argument.callee) !== guard
    )
      return;

    const args = Array.isArray(node.test.argument.arguments) ? node.test.argument.arguments : [];

    if (astIdentifier(args[0]) === valueName && hasThrow(node.consequent)) found = true;
  });
  return found;
}

function hasCallableMemberTypeCheck(root: unknown, object: string, property: string): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (node.type !== "BinaryExpression" || (node.operator !== "===" && node.operator !== "!=="))
      return;

    const sides = [node.left, node.right];

    for (const side of sides) {
      if (
        !isRecord(side) ||
        side.type !== "UnaryExpression" ||
        side.operator !== "typeof" ||
        !memberAccess(side.argument, object, property)
      )
        continue;

      const other = sides.find((value) => value !== side);

      if (literalString(other) === "function") found = true;
    }
  });
  return found;
}

function hasTypeofIdentifierFailure(root: unknown, name: string): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (
      node.type !== "IfStatement" ||
      !isRecord(node.test) ||
      node.test.type !== "BinaryExpression" ||
      node.test.operator !== "!==" ||
      !isRecord(node.test.left) ||
      node.test.left.type !== "UnaryExpression" ||
      node.test.left.operator !== "typeof" ||
      astIdentifier(node.test.left.argument) !== name ||
      literalString(node.test.right) !== "function"
    )
      return;

    if (hasThrow(node.consequent)) found = true;
  });
  return found;
}

function sourceOffset(node: unknown): number | undefined {
  return isRecord(node) && Array.isArray(node.range) && typeof node.range[0] === "number"
    ? node.range[0]
    : undefined;
}

function hasMemberInvocationAfterPortCheck(
  root: unknown,
  guard: string,
  valueName: string,
  method: string,
): boolean {
  let guardEnd: number | undefined;
  let invocationStart: number | undefined;

  walkAst(root, (node) => {
    if (
      node.type === "IfStatement" &&
      isRecord(node.test) &&
      node.test.type === "UnaryExpression" &&
      node.test.operator === "!" &&
      isRecord(node.test.argument) &&
      node.test.argument.type === "CallExpression" &&
      astIdentifier(node.test.argument.callee) === guard
    ) {
      const args = Array.isArray(node.test.argument.arguments) ? node.test.argument.arguments : [];

      if (astIdentifier(args[0]) === valueName && hasThrow(node.consequent))
        guardEnd = sourceOffset(node);
    }

    if (node.type === "CallExpression" && memberAccess(node.callee, valueName, method)) {
      invocationStart = sourceOffset(node);
    }
  });

  return guardEnd !== undefined && invocationStart !== undefined && invocationStart > guardEnd;
}

function hasIdentifierInvocation(root: unknown, name: string): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (node.type === "CallExpression" && astIdentifier(node.callee) === name) found = true;
  });
  return found;
}

function hasAwaitedCall(root: unknown, name: string): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (
      node.type === "AwaitExpression" &&
      isRecord(node.argument) &&
      node.argument.type === "CallExpression" &&
      astIdentifier(node.argument.callee) === name
    )
      found = true;
  });
  return found;
}

function hasOrderedDirectCalls(root: unknown, names: readonly string[]): boolean {
  let previous = -1;

  for (const name of names) {
    const offsets: number[] = [];

    walkAst(root, (node) => {
      if (callName(node) !== name) return;
      const offset = sourceOffset(node);

      if (offset !== undefined) offsets.push(offset);
    });
    offsets.sort((left, right) => left - right);
    const next = offsets.find((offset) => offset > previous);

    if (next === undefined) return false;
    previous = next;
  }

  return true;
}

function hasObjectPropertyValue(
  root: unknown,
  propertyName: string,
  expectedValue: string,
): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (node.type !== "Property" || !isRecord(node.key) || !isRecord(node.value)) return;
    const key = astIdentifier(node.key) ?? literalString(node.key);

    if (key === propertyName && astIdentifier(node.value) === expectedValue) found = true;
  });
  return found;
}

function assertNeutralStaticImports(
  input: PackageInput,
  entryRelative: string,
  contract: NeutralModuleContract,
  imports: ImportInventory,
): void {
  const expected = contract.imports
    .map((item) => ({
      specifier: item.specifier,
      bindings: [...item.bindings].sort(),
    }))
    .sort((left, right) => left.specifier.localeCompare(right.specifier));
  const actual = imports.declarations
    .map((item) => ({
      kind: item.kind,
      specifier: item.specifier,
      bindings: item.bindings
        .map((binding) =>
          binding.imported === binding.local
            ? binding.imported
            : `${binding.imported} as ${binding.local}`,
        )
        .sort(),
    }))
    .sort((left, right) => left.specifier.localeCompare(right.specifier));

  if (
    actual.length !== expected.length ||
    actual.some((item, index) => {
      const want = expected[index];

      return (
        item.kind !== "import" ||
        !want ||
        item.specifier !== want.specifier ||
        item.bindings.length !== want.bindings.length ||
        item.bindings.some((binding, bindingIndex) => binding !== want.bindings[bindingIndex])
      );
    })
  ) {
    fail(
      `${input.manifest.name} neutral module ${entryRelative} has a static import surface outside its selected named bindings`,
    );
  }
}

function hasVariableInitializer(
  root: unknown,
  name: string,
  predicate: (value: unknown) => boolean,
): boolean {
  const initializers = variableInitializers(root, name);

  return initializers.length === 1 && predicate(initializers[0]);
}

function isPathToFileURLHref(
  node: unknown,
  argumentPredicate: (value: unknown) => boolean,
): boolean {
  return (
    isRecord(node) &&
    node.type === "MemberExpression" &&
    node.computed === false &&
    astIdentifier(node.property) === "href" &&
    isRecord(node.object) &&
    node.object.type === "CallExpression" &&
    callName(node.object) === "pathToFileURL" &&
    Array.isArray(node.object.arguments) &&
    node.object.arguments.length === 1 &&
    argumentPredicate(node.object.arguments[0])
  );
}

function hasCallAfterCondition(
  root: unknown,
  condition: (node: JsonRecord) => boolean,
  name: string,
): boolean {
  let conditionOffset: number | undefined;
  let callOffset: number | undefined;

  walkAst(root, (node) => {
    if (node.type === "IfStatement" && condition(node) && hasThrow(node.consequent)) {
      conditionOffset = sourceOffset(node);
    }

    if (callName(node) === name) callOffset = sourceOffset(node);
  });

  return conditionOffset !== undefined && callOffset !== undefined && callOffset > conditionOffset;
}

function hasObjectPropertyStringValue(
  root: unknown,
  objectName: string,
  propertyName: string,
  expectedValue: string,
): boolean {
  let found = false;

  for (const initializer of variableInitializers(root, objectName)) {
    if (
      !isRecord(initializer) ||
      initializer.type !== "ObjectExpression" ||
      !Array.isArray(initializer.properties)
    )
      continue;

    for (const property of initializer.properties) {
      if (!isRecord(property)) continue;
      const key = astIdentifier(property.key) ?? literalString(property.key);

      if (key === propertyName && literalString(property.value) === expectedValue) found = true;
    }
  }

  return found;
}

function hasArrayBinding(root: unknown, name: string, expected: readonly string[]): boolean {
  const initializers = variableInitializers(root, name);
  const initializer = initializers[0];

  return (
    initializers.length === 1 &&
    isRecord(initializer) &&
    initializer.type === "ArrayExpression" &&
    Array.isArray(initializer.elements) &&
    initializer.elements.length === expected.length &&
    initializer.elements.every((element, index) => literalString(element) === expected[index])
  );
}

function hasTargetSelectionComparisons(
  root: unknown,
  profile: "tooling" | "creator" | "language-server",
): boolean {
  if (profile === "tooling") {
    return (
      hasFunctionResultComparison(root, "normalizedPath", "selectedPath", "developmentKey") &&
      hasFunctionResultComparison(root, "normalizedPath", "selectedPath", "defaultKey") &&
      hasObjectPropertyValue(root, "selectedPath", "developmentPath") &&
      hasObjectPropertyValue(root, "selectedPath", "defaultPath")
    );
  }

  if (profile === "creator") {
    return (
      hasCallWithExactMemberArguments(root, "samePath", "resolvedPath", "targets", "development") &&
      hasCallWithExactMemberArguments(root, "samePath", "resolvedPath", "targets", "default") &&
      hasReturnMember(root, "targets", "development") &&
      hasReturnMember(root, "targets", "default")
    );
  }

  return (
    hasPathToFileURLTargetComparison(root, "canonicalResolvedUrl", "developmentTarget") &&
    hasPathToFileURLTargetComparison(root, "canonicalResolvedUrl", "defaultTarget") &&
    hasReturnIdentifier(root, "canonicalResolvedUrl")
  );
}

function hasCallWithIdentifierArgument(root: unknown, callee: string, argument: string): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (
      node.type !== "CallExpression" ||
      callName(node) !== callee ||
      !Array.isArray(node.arguments)
    )
      return;

    if (node.arguments.some((value) => astIdentifier(value) === argument)) found = true;
  });
  return found;
}

function exportedNames(program: unknown): string[] {
  const names: string[] = [];
  const body = isRecord(program) && Array.isArray(program.body) ? program.body : [];

  for (const statement of body) {
    if (!isRecord(statement) || statement.type !== "ExportNamedDeclaration") continue;

    if (isRecord(statement.declaration)) {
      const name = astIdentifier(statement.declaration.id);

      if (name) names.push(name);
    }

    if (Array.isArray(statement.specifiers)) {
      for (const specifier of statement.specifiers) {
        if (isRecord(specifier)) {
          const name = astIdentifier(specifier.exported);

          if (name) names.push(name);
        }
      }
    }
  }

  return names;
}

async function validateNeutralMainRoute(
  input: PackageInput,
  stageDist: string,
  profile: "development" | "default",
): Promise<void> {
  const routeKey = "#hesperia-cli-main";
  const route = importMap(input.manifest)[routeKey];

  if (
    !isRecord(route) ||
    !sameJson(Object.keys(route), ["types", "development", "default"]) ||
    route.types !== "./dist/cli-main.d.ts" ||
    route.development !== "./dist/development/cli-main.js" ||
    route.default !== "./dist/cli-main.js"
  ) {
    fail(
      `${input.manifest.name} neutral CLI main route no longer names its selected common declaration and profile files`,
    );
  }

  validatePrivateRoute(input, routeKey, false);
  const typePath = validateOutputPath(stageDist, route.types as string, input.manifest.name);

  await requireOutputFile(
    stageDist,
    typePath,
    `${input.manifest.name} neutral CLI main declaration`,
  );
  const target =
    profile === "development" ? (route.development as string) : (route.default as string);
  const mainPath = validateOutputPath(stageDist, target, input.manifest.name);

  await requireProfileFile(stageDist, profile, mainPath, `${input.manifest.name} neutral CLI main`);

  const code = await readFile(mainPath, "utf8");
  const parsed = parseSync(mainPath, code, { lang: "js", sourceType: "module", range: true });

  if (parsed.errors.length > 0)
    fail(`${input.manifest.name} selected ${profile} CLI main is not valid emitted ESM`);

  const expectedPort =
    input.manifest.name === "@hesperia/tooling"
      ? "runToolingMain"
      : input.manifest.name === "create-hesperia"
        ? "runCreatorMain"
        : "invokeLanguageServer";
  const actualPorts = exportedNames(parsed.program);

  if (actualPorts.length !== 1 || actualPorts[0] !== expectedPort) {
    fail(
      `${input.manifest.name} selected ${profile} CLI main does not export only its selected invocation port`,
    );
  }
}

async function validateNeutralProjectWorkerRoute(
  input: PackageInput,
  stageDist: string,
  profile: "development" | "default",
): Promise<void> {
  const routeKey = "#hesperia-project-worker";
  const route = importMap(input.manifest)[routeKey];

  if (
    input.manifest.name !== "@hesperia/tooling" ||
    !isRecord(route) ||
    !sameJson(Object.keys(route), ["types", "development", "default"]) ||
    route.types !== "./dist/project-worker.d.ts" ||
    route.development !== "./dist/development/project-worker.js" ||
    route.default !== "./dist/project-worker.js"
  ) {
    fail(
      `${input.manifest.name} worker route no longer names its selected common declaration and profile files`,
    );
  }

  validatePrivateRoute(input, routeKey, false);
  const declaration = validateOutputPath(stageDist, route.types as string, input.manifest.name);

  await requireOutputFile(
    stageDist,
    declaration,
    `${input.manifest.name} project-worker declaration`,
  );
  const selected =
    profile === "development" ? (route.development as string) : (route.default as string);
  const target = validateOutputPath(stageDist, selected, input.manifest.name);

  await requireProfileFile(stageDist, profile, target, `${input.manifest.name} project worker`);
}

function countCalls(root: unknown, name: string): number {
  let count = 0;

  walkAst(root, (node) => {
    if (callName(node) === name) count += 1;
  });
  return count;
}

function hasCallWithExactMemberArguments(
  root: unknown,
  callee: string,
  firstIdentifier: string,
  secondObject: string,
  secondProperty: string,
): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (
      node.type !== "CallExpression" ||
      callName(node) !== callee ||
      !Array.isArray(node.arguments)
    )
      return;

    if (
      astIdentifier(node.arguments[0]) === firstIdentifier &&
      memberAccess(node.arguments[1], secondObject, secondProperty)
    )
      found = true;
  });
  return found;
}

function hasFunctionResultComparison(
  root: unknown,
  callee: string,
  argument: string,
  result: string,
): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (node.type !== "BinaryExpression" || (node.operator !== "===" && node.operator !== "!=="))
      return;

    const sides = [node.left, node.right];

    for (const side of sides) {
      if (
        !isRecord(side) ||
        side.type !== "CallExpression" ||
        callName(side) !== callee ||
        !Array.isArray(side.arguments) ||
        !side.arguments.some((value) => astIdentifier(value) === argument)
      )
        continue;

      const other = sides.find((value) => value !== side);

      if (astIdentifier(other) === result) found = true;
    }
  });
  return found;
}

function hasReturnMember(root: unknown, object: string, property: string): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (node.type === "ReturnStatement" && memberAccess(node.argument, object, property))
      found = true;
  });
  return found;
}

function hasReturnIdentifier(root: unknown, name: string): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (node.type === "ReturnStatement" && astIdentifier(node.argument) === name) found = true;
  });
  return found;
}

function hasPathToFileURLTargetComparison(
  root: unknown,
  resolvedName: string,
  targetName: string,
): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (node.type !== "BinaryExpression" || (node.operator !== "===" && node.operator !== "!=="))
      return;

    const sides = [node.left, node.right];

    for (const side of sides) {
      if (
        !isRecord(side) ||
        side.type !== "MemberExpression" ||
        side.computed !== false ||
        astIdentifier(side.property) !== "href" ||
        !isRecord(side.object) ||
        side.object.type !== "CallExpression" ||
        callName(side.object) !== "pathToFileURL" ||
        !Array.isArray(side.object.arguments) ||
        astIdentifier(side.object.arguments[0]) !== targetName
      )
        continue;

      const other = sides.find((value) => value !== side);

      if (astIdentifier(other) === resolvedName) found = true;
    }
  });
  return found;
}

function hasMemberStringComparison(
  root: unknown,
  object: string,
  property: string,
  expected: string,
): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (node.type !== "BinaryExpression" || (node.operator !== "===" && node.operator !== "!=="))
      return;

    if (
      (memberAccess(node.left, object, property) && literalString(node.right) === expected) ||
      (memberAccess(node.right, object, property) && literalString(node.left) === expected)
    )
      found = true;
  });
  return found;
}

function hasMemberNumberComparison(
  root: unknown,
  object: string,
  property: string,
  expected: number,
): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (node.type !== "BinaryExpression" || (node.operator !== "===" && node.operator !== "!=="))
      return;

    const matches = (member: unknown, value: unknown): boolean =>
      memberAccess(member, object, property) &&
      isRecord(value) &&
      value.type === "Literal" &&
      value.value === expected;

    if (matches(node.left, node.right) || matches(node.right, node.left)) found = true;
  });
  return found;
}

function hasIndexedStringComparison(
  root: unknown,
  object: string,
  index: number,
  expected: string,
): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (node.type !== "BinaryExpression" || (node.operator !== "===" && node.operator !== "!=="))
      return;

    const matches = (member: unknown, value: unknown): boolean =>
      isRecord(member) &&
      member.type === "MemberExpression" &&
      member.computed === true &&
      astIdentifier(member.object) === object &&
      isRecord(member.property) &&
      member.property.type === "Literal" &&
      member.property.value === index &&
      literalString(value) === expected;

    if (matches(node.left, node.right) || matches(node.right, node.left)) found = true;
  });
  return found;
}

function hasIdentifierMemberComparison(
  root: unknown,
  identifierName: string,
  object: string,
  property: string,
): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (node.type !== "BinaryExpression" || (node.operator !== "===" && node.operator !== "!=="))
      return;

    if (
      (astIdentifier(node.left) === identifierName && memberAccess(node.right, object, property)) ||
      (astIdentifier(node.right) === identifierName && memberAccess(node.left, object, property))
    ) {
      found = true;
    }
  });
  return found;
}

function hasNewExpressionWithIdentifierArgument(
  root: unknown,
  constructor: string,
  argument: string,
): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (
      node.type === "NewExpression" &&
      astIdentifier(node.callee) === constructor &&
      Array.isArray(node.arguments) &&
      node.arguments.length === 1 &&
      astIdentifier(node.arguments[0]) === argument
    )
      found = true;
  });
  return found;
}

function hasPairedCallResultComparison(
  root: unknown,
  callee: string,
  leftArgument: string,
  rightArgument: string,
): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (node.type !== "BinaryExpression" || (node.operator !== "===" && node.operator !== "!=="))
      return;

    const calls = [node.left, node.right].filter(
      (value): value is JsonRecord =>
        isRecord(value) &&
        value.type === "CallExpression" &&
        callName(value) === callee &&
        Array.isArray(value.arguments) &&
        value.arguments.length === 1,
    );

    if (calls.length !== 2) return;
    const args = calls.map((value) => astIdentifier((value.arguments as unknown[])[0]));

    if (args.includes(leftArgument) && args.includes(rightArgument)) found = true;
  });
  return found;
}

function hasRouteComparisonAgainstExpectedMap(root: unknown): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (
      node.type !== "BinaryExpression" ||
      node.operator !== "!==" ||
      !isRecord(node.left) ||
      !isRecord(node.right) ||
      node.left.type !== "MemberExpression" ||
      node.right.type !== "MemberExpression" ||
      node.left.computed !== true ||
      node.right.computed !== true ||
      astIdentifier(node.left.object) !== "mainRoute" ||
      astIdentifier(node.left.property) !== "key" ||
      astIdentifier(node.right.object) !== "EXPECTED_MAIN_ROUTE" ||
      astIdentifier(node.right.property) !== "key"
    )
      return;

    found = true;
  });
  return found;
}

function hasMetaResolveForRoute(
  imports: ImportInventory,
  root: unknown,
  routeKey: string,
): boolean {
  const calls = imports.resolverCalls.filter((call) => nodeContains(root, call.node));

  return calls.length === 1 && calls[0]?.kind === "import-meta" && calls[0].specifier === routeKey;
}

function assertCanonicalMainResolver(
  packageName: string,
  gate: NeutralModuleContract["gate"],
  program: unknown,
  imports: ImportInventory,
  resolver: JsonRecord,
): void {
  const canonicalizerName =
    gate === "tooling-main" ? "requirePackageFile" : "canonicalPackageTarget";
  const canonicalizer = functionDeclaration(program, canonicalizerName);
  const routeProfile =
    gate === "tooling-main" ? "tooling" : gate === "creator-main" ? "creator" : "language-server";
  const realpathName = gate === "language-server-main" ? "realpathSync" : "realpath";
  const statName = gate === "language-server-main" ? "statSync" : "stat";
  const containmentName =
    gate === "tooling-main"
      ? "isContainedPath"
      : gate === "creator-main"
        ? "isInside"
        : "isPackageChild";
  const requiredCanonicalizerCalls = gate === "language-server-main" ? 2 : 3;

  if (
    !canonicalizer ||
    countCalls(resolver, canonicalizerName) !== requiredCanonicalizerCalls ||
    !hasCall(canonicalizer, realpathName) ||
    !hasCall(canonicalizer, statName) ||
    !hasCall(canonicalizer, containmentName) ||
    !hasCall(resolver, realpathName) ||
    !hasCall(resolver, "fileURLToPath") ||
    !hasMetaResolveForRoute(imports, resolver, "#hesperia-cli-main")
  ) {
    fail(
      `${packageName} neutral main gate no longer canonicalizes and bounds its native private-route result`,
    );
  }

  const expectedPaths = [
    "./dist/cli-main.d.ts",
    "./dist/development/cli-main.js",
    "./dist/cli-main.js",
  ];

  if (routeProfile === "language-server") {
    if (
      !expectedPaths.every((target, index) =>
        hasObjectPropertyStringValue(
          program,
          "EXPECTED_MAIN_ROUTE",
          ["types", "development", "default"][index]!,
          target,
        ),
      ) ||
      !hasArrayBinding(program, "MAIN_ROUTE_KEYS", ["types", "development", "default"]) ||
      !hasRouteComparisonAgainstExpectedMap(resolver)
    ) {
      fail(
        `${packageName} neutral main route constants differ from the selected common type and profile targets`,
      );
    }
  } else if (
    !hasStringLiteral(resolver, expectedPaths[0]!) ||
    !hasMemberStringComparison(resolver, "route", "types", expectedPaths[0]!) ||
    !hasMemberStringComparison(resolver, "route", "development", expectedPaths[1]!) ||
    !hasMemberStringComparison(resolver, "route", "default", expectedPaths[2]!)
  ) {
    fail(
      `${packageName} neutral main gate does not check every selected common type and profile target`,
    );
  }

  if (!hasTargetSelectionComparisons(resolver, routeProfile)) {
    fail(
      `${packageName} neutral main gate no longer returns only a canonical native-resolved profile target`,
    );
  }
}

function assertCanonicalProjectWorkerResolver(
  packageName: string,
  program: unknown,
  imports: ImportInventory,
  profile: "development" | "default",
): void {
  const resolver = functionDeclaration(program, "resolveProjectWorkerRoute");
  const actualClientURLChecks =
    resolver &&
    hasNewExpressionWithIdentifierArgument(resolver, "URL", "actualClientURL") &&
    hasMemberStringComparison(resolver, "clientURL", "protocol", "file:") &&
    hasMemberAccess(resolver, "clientURL", "search") &&
    hasMemberAccess(resolver, "clientURL", "hash");
  const expectedClientTarget =
    profile === "development"
      ? "./dist/development/project-worker-client.js"
      : "./dist/project-worker-client.js";

  if (
    !resolver ||
    !hasMetaResolveForRoute(imports, resolver, "#hesperia-project-worker") ||
    !hasAwaitedCall(resolver, "resolveRuntimeRoute") ||
    countCalls(resolver, "requirePackageFile") !== 4 ||
    !hasMemberStringComparison(resolver, "route", "types", "./dist/project-worker.d.ts") ||
    !hasMemberStringComparison(
      resolver,
      "route",
      "development",
      "./dist/development/project-worker.js",
    ) ||
    !hasMemberStringComparison(resolver, "route", "default", "./dist/project-worker.js") ||
    !hasMemberNumberComparison(resolver, "routeKeys", "length", 3) ||
    !hasIndexedStringComparison(resolver, "routeKeys", 0, "types") ||
    !hasIndexedStringComparison(resolver, "routeKeys", 1, "development") ||
    !hasIndexedStringComparison(resolver, "routeKeys", 2, "default") ||
    !hasCall(resolver, "realpath") ||
    !hasCall(resolver, "fileURLToPath") ||
    !hasFunctionResultComparison(resolver, "normalizedPath", "selectedPath", "developmentKey") ||
    !hasFunctionResultComparison(resolver, "normalizedPath", "selectedPath", "defaultKey") ||
    !hasIdentifierMemberComparison(resolver, "profile", "mainRoute", "profile") ||
    !hasStringLiteral(resolver, expectedClientTarget) ||
    !actualClientURLChecks ||
    !hasPairedCallResultComparison(
      resolver,
      "normalizedPath",
      "actualClientPath",
      "expectedClientPath",
    )
  ) {
    fail(
      `${packageName} neutral startup worker guard no longer binds its literal private route to the native profile and evaluated client`,
    );
  }
}

function isAwaitedNamedCall(node: unknown, name: string): boolean {
  return (
    isRecord(node) &&
    node.type === "AwaitExpression" &&
    isRecord(node.argument) &&
    node.argument.type === "CallExpression" &&
    astIdentifier(node.argument.callee) === name
  );
}

function isAwaitedImportExpression(node: unknown, expression: JsonRecord): boolean {
  return isRecord(node) && node.type === "AwaitExpression" && node.argument === expression;
}

function countMemberCalls(root: unknown, object: string, property: string): number {
  let count = 0;

  walkAst(root, (node) => {
    if (node.type === "CallExpression" && memberAccess(node.callee, object, property)) count += 1;
  });
  return count;
}

async function validateNeutralMainGate(
  input: PackageInput,
  entryRelative: string,
  profile: "development" | "default",
  stageDist: string,
  program: unknown,
  imports: ImportInventory,
): Promise<void> {
  const contract = neutralModuleContract(input.manifest.name, entryRelative);
  const gate = contract?.gate;

  if (!gate) fail(`${input.manifest.name} neutral gate was attached to an unselected module`);
  await validateNeutralMainRoute(input, stageDist, profile);

  const resolverCalls = imports.resolverCalls;
  const dynamicImports = imports.dynamicExpressions;
  const expectedRoutes =
    gate === "tooling-main"
      ? ["#hesperia-cli-main", "#hesperia-project-worker"]
      : ["#hesperia-cli-main"];

  if (
    resolverCalls.length !== expectedRoutes.length ||
    resolverCalls.some((call) => call.kind !== "import-meta" || call.argumentCount !== 1) ||
    !sameJson([...imports.resolved].sort(), [...expectedRoutes].sort()) ||
    imports.dynamic.length !== 0 ||
    imports.computedDynamic.length !== 1 ||
    dynamicImports.length !== 1 ||
    dynamicImports[0]?.awaited !== true
  ) {
    fail(
      `${input.manifest.name} neutral main gate must contain its selected private resolves and one awaited computed import`,
    );
  }

  const dynamic = dynamicImports[0]!;
  const routeName =
    gate === "tooling-main"
      ? "resolveRuntimeRoute"
      : gate === "creator-main"
        ? "resolveCreatorMainTarget"
        : "resolveAdmittedMain";
  const resolver = functionDeclaration(program, routeName);

  if (!resolver || !hasMetaResolveForRoute(imports, resolver, "#hesperia-cli-main")) {
    fail(
      `${input.manifest.name} neutral main gate does not resolve its literal private route inside the selected owner guard`,
    );
  }

  assertCanonicalMainResolver(input.manifest.name, gate, program, imports, resolver);

  if (gate === "tooling-main") {
    const workerResolver = functionDeclaration(program, "resolveProjectWorkerRoute");

    if (
      !workerResolver ||
      !hasMetaResolveForRoute(imports, workerResolver, "#hesperia-project-worker")
    ) {
      fail(
        `${input.manifest.name} neutral startup does not resolve its literal project-worker route inside its admitted client guard`,
      );
    }

    assertCanonicalProjectWorkerResolver(input.manifest.name, program, imports, profile);
    await validateNeutralProjectWorkerRoute(input, stageDist, profile);
  }

  if (gate === "tooling-main") {
    const startup = functionDeclaration(program, "runToolingStartup");
    const invoke = functionDeclaration(program, "invokeMain");
    const portGuard = functionDeclaration(program, "isToolingMainPort");
    const initializerMatches = hasVariableInitializer(invoke, "admittedMainURL", (value) =>
      isPathToFileURLHref(value, (argument) => memberAccess(argument, "route", "selectedPath")),
    );
    const implementationBound = hasVariableInitializer(invoke, "implementation", (value) =>
      isAwaitedImportExpression(value, dynamic.node),
    );

    if (
      !startup ||
      !invoke ||
      !portGuard ||
      !nodeContains(invoke, dynamic.node) ||
      !matchesNeutralMainImport(program, dynamic.node, "tooling-main") ||
      !dynamic.node.source ||
      !initializerMatches ||
      !implementationBound ||
      !hasOrderedDirectCalls(startup, [
        "isHelpRequest",
        "validateCommandArguments",
        "resolveRuntimeRoute",
        "invokeMain",
      ]) ||
      !hasVariableInitializer(startup, "route", (value) =>
        isAwaitedNamedCall(value, "resolveRuntimeRoute"),
      ) ||
      !hasCallWithIdentifierArgument(startup, "invokeMain", "route") ||
      !hasAwaitedCall(startup, "invokeMain") ||
      !hasCallWithIdentifierArgument(portGuard, "isRecord", "value") ||
      !hasCallableMemberTypeCheck(portGuard, "value", "runToolingMain") ||
      !hasFailClosedPortCheck(invoke, "isToolingMainPort", "implementation") ||
      !hasMemberInvocationAfterPortCheck(
        invoke,
        "isToolingMainPort",
        "implementation",
        "runToolingMain",
      ) ||
      countMemberCalls(invoke, "implementation", "runToolingMain") !== 1
    ) {
      fail(
        `${input.manifest.name} neutral main gate no longer imports its admitted target and checks one explicit Tooling main call`,
      );
    }

    return;
  }

  if (gate === "creator-main") {
    const invoke = functionDeclaration(program, "runAdmittedCreator");
    const entry = functionDeclaration(program, "main");
    const portGuard = functionDeclaration(program, "isCreatorMainModule");
    const targetBound = hasVariableInitializer(invoke, "mainTarget", (value) =>
      isAwaitedNamedCall(value, "resolveCreatorMainTarget"),
    );
    const urlBound = hasVariableInitializer(invoke, "mainUrl", (value) =>
      isPathToFileURLHref(value, (argument) => astIdentifier(argument) === "mainTarget"),
    );
    const implementationBound = hasVariableInitializer(invoke, "loaded", (value) =>
      isAwaitedImportExpression(value, dynamic.node),
    );

    if (
      !invoke ||
      !entry ||
      !portGuard ||
      !nodeContains(invoke, dynamic.node) ||
      !matchesNeutralMainImport(program, dynamic.node, "creator-main") ||
      !targetBound ||
      !urlBound ||
      !implementationBound ||
      !hasOrderedDirectCalls(entry, [
        "preflightCreatorArguments",
        "readPackageVersion",
        "writeJsonResult",
        "installSignalOwner",
        "runAdmittedCreator",
        "writeJsonResult",
      ]) ||
      !hasAwaitedCall(invoke, "resolveCreatorMainTarget") ||
      !hasCallWithIdentifierArgument(portGuard, "isRecord", "value") ||
      !hasCallableMemberTypeCheck(portGuard, "value", "runCreatorMain") ||
      !hasFailClosedPortCheck(invoke, "isCreatorMainModule", "loaded") ||
      !hasMemberInvocationAfterPortCheck(
        invoke,
        "isCreatorMainModule",
        "loaded",
        "runCreatorMain",
      ) ||
      countMemberCalls(invoke, "loaded", "runCreatorMain") !== 1
    ) {
      fail(
        `${input.manifest.name} neutral main gate no longer imports its admitted target and checks one explicit Creator main call`,
      );
    }

    return;
  }

  const mainModuleBound = hasVariableInitializer(program, "mainModule", (value) =>
    isAwaitedImportExpression(value, dynamic.node),
  );
  const invocationBound = variableInitializers(program, "invokeLanguageServer").some((value) => {
    let recordAccess = false;

    walkAst(value, (node) => {
      if (memberAccess(node, "mainModule", "invokeLanguageServer")) recordAccess = true;
    });
    return recordAccess;
  });

  if (
    !matchesNeutralMainImport(program, dynamic.node, "language-server-main") ||
    !mainModuleBound ||
    !invocationBound ||
    !hasCallWithIdentifierArgument(program, "isRecord", "mainModule") ||
    !hasTypeofIdentifierFailure(program, "invokeLanguageServer") ||
    !hasIdentifierInvocation(program, "invokeLanguageServer") ||
    !hasCallAfterCondition(
      program,
      (node) =>
        isRecord(node.test) &&
        node.test.type === "BinaryExpression" &&
        node.test.operator === "!==" &&
        isRecord(node.test.left) &&
        node.test.left.type === "UnaryExpression" &&
        node.test.left.operator === "typeof" &&
        astIdentifier(node.test.left.argument) === "invokeLanguageServer" &&
        literalString(node.test.right) === "function",
      "invokeLanguageServer",
    )
  ) {
    fail(
      `${input.manifest.name} neutral main gate no longer imports its admitted target and checks one explicit language-server call`,
    );
  }
}

async function validateNeutralClosure(
  input: PackageInput,
  stageDist: string,
  profile: "development" | "default",
  entryRelative: string,
  visited: Set<string>,
): Promise<ImportInventory> {
  const normalizedEntry = entryRelative.replaceAll(sep, "/");
  const entryPath = resolve(stageDist, normalizedEntry);
  const contract = neutralModuleContract(input.manifest.name, normalizedEntry);

  if (!contract)
    fail(
      `${input.manifest.name} neutral CLI closure reached an unselected module ${normalizedEntry}`,
    );

  if (!isInside(stageDist, entryPath))
    fail(`${input.manifest.name} neutral entry escapes its common dist tree`);

  if (visited.has(entryPath)) {
    return {
      static: [],
      dynamic: [],
      resolved: [],
      computedDynamic: [],
      forbidden: [],
      declarations: [],
      dynamicExpressions: [],
      resolverCalls: [],
    };
  }

  visited.add(entryPath);

  const code = await readFile(entryPath, "utf8").catch(() => undefined);

  if (code === undefined)
    fail(`${input.manifest.name} neutral bin closure is missing ${entryRelative}`);

  const parsed = parseSync(entryPath, code, { lang: "js", sourceType: "module", range: true });

  if (parsed.errors.length > 0) {
    fail(`${input.manifest.name} neutral entry ${entryRelative} is not valid emitted ESM`);
  }

  const imports = collectImports(parsed.program);

  if (imports.forbidden.length > 0) {
    fail(`${input.manifest.name} neutral entry ${entryRelative}: ${imports.forbidden.join("; ")}`);
  }

  assertNeutralStaticImports(input, normalizedEntry, contract, imports);

  if (contract.gate) {
    await validateNeutralMainGate(
      input,
      normalizedEntry,
      profile,
      stageDist,
      parsed.program,
      imports,
    );
  } else if (
    imports.dynamicExpressions.length > 0 ||
    imports.resolverCalls.length > 0 ||
    imports.resolved.length > 0 ||
    imports.computedDynamic.length > 0
  ) {
    fail(
      `${input.manifest.name} neutral helper ${normalizedEntry} contains an unselected computed import or module resolver`,
    );
  }

  for (const specifier of imports.static) {
    if (specifier.startsWith("node:") || specifier.startsWith("bun:")) continue;

    if (!specifier.startsWith(".") || !specifier.endsWith(".js")) {
      fail(
        `${input.manifest.name} neutral module ${normalizedEntry} has an unsupported local import ${specifier}`,
      );
    }

    const childPath = resolve(dirname(entryPath), specifier);
    const childRelative = relative(stageDist, childPath).replaceAll(sep, "/");

    if (
      !isInside(stageDist, childPath) ||
      !neutralModuleContract(input.manifest.name, childRelative)
    ) {
      fail(
        `${input.manifest.name} neutral module ${normalizedEntry} imports an unselected common module ${specifier}`,
      );
    }

    await validateNeutralClosure(input, stageDist, profile, childRelative, visited);
  }

  return imports;
}

function isCloudflareWorkersModule(input: PackageInput, specifier: string): boolean {
  if (specifier !== "cloudflare:workers" || input.manifest.name !== "@hesperia/hosting-cloudflare")
    return false;

  const exportsValue = input.manifest.exports;

  if (!isRecord(exportsValue) || Object.keys(exportsValue).length !== 2) return false;

  const workerdOnly = (value: unknown): boolean =>
    isRecord(value) &&
    Object.keys(value).length === 2 &&
    typeof value.workerd === "string" &&
    value.default === null;

  return [".", "./worker"].every((key) => {
    const route = exportsValue[key];

    return (
      isRecord(route) &&
      Object.keys(route).length === 4 &&
      typeof route.workerd === "string" &&
      route.default === null &&
      workerdOnly(route.types) &&
      workerdOnly(route.development)
    );
  });
}

function isDeclaredExternalDependency(manifest: PackageManifest, specifier: string): boolean {
  const segments = specifier.split("/");
  const packageName = specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];

  if (!packageName) return false;

  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
    const dependencies = manifest[field];

    if (isRecord(dependencies) && Object.hasOwn(dependencies, packageName)) return true;
  }

  return false;
}

function runtimeTargets(
  value: unknown,
  profile: "development" | "default",
  context: string,
): string[] {
  if (typeof value === "string") return [value];
  if (value === null) return [];
  if (!isRecord(value)) fail(`${context} has an unsupported runtime target`);

  if (profile === "development" && Object.hasOwn(value, "development")) {
    return runtimeTargets(value.development, "default", `${context}.development`);
  }

  const targets: string[] = [];

  for (const [key, child] of Object.entries(value)) {
    if (key === "types" || key === "development") continue;
    targets.push(...runtimeTargets(child, "default", `${context}.${key}`));
  }

  return targets;
}

function workspaceSpecifier(
  specifier: string,
): { readonly name: string; readonly subpath: string } | undefined {
  const segments = specifier.split("/");
  const name = specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];

  if (!name) return undefined;

  return {
    name,
    subpath:
      segments.length > (specifier.startsWith("@") ? 2 : 1)
        ? `./${segments.slice(specifier.startsWith("@") ? 2 : 1).join("/")}`
        : ".",
  };
}

function assertRuntimeTargetPath(
  outputRoot: string,
  target: string,
  context: string,
  javascript: boolean,
): string {
  if (!target.startsWith("./dist/") || (javascript && !target.endsWith(".js"))) {
    fail(`${context} has an unsupported runtime target ${target}`);
  }

  const output = resolve(outputRoot, target.slice("./dist/".length));

  if (!isInside(outputRoot, output))
    fail(`${context} target ${target} escapes its selected profile root`);

  return output;
}

async function requireProfileFile(
  outputRoot: string,
  profile: "development" | "default",
  filename: string,
  context: string,
): Promise<void> {
  const profileRoot = profile === "development" ? join(outputRoot, "development") : outputRoot;
  const resolved = resolve(filename);

  if (
    !isInside(profileRoot, resolved) ||
    (profile === "default" && isInside(join(outputRoot, "development"), resolved))
  ) {
    fail(`${context} resolves outside its ${profile} package output: ${resolved}`);
  }

  const info = await stat(resolved).catch(() => undefined);

  if (!info?.isFile()) fail(`${context} has no emitted ${profile} target at ${resolved}`);
}

async function requireOutputFile(
  outputRoot: string,
  filename: string,
  context: string,
): Promise<void> {
  const resolved = resolve(filename);

  if (!isInside(outputRoot, resolved))
    fail(`${context} resolves outside its package output: ${resolved}`);

  const info = await stat(resolved).catch(() => undefined);

  if (!info?.isFile()) fail(`${context} has no emitted target at ${resolved}`);
}

const ELYSIA_CLIENT_PLUGIN_MODULE_IDS = new Set([
  "hesperia:plugin/elysia/app-routes",
  "hesperia:plugin/elysia/app-effects",
]);

function isSelectedElysiaClientPluginModule(
  input: PackageInput,
  ownerPath: string,
  specifier: string,
  requireJavaScript: boolean,
  profile: "development" | "default",
  outputRoot: string,
): boolean {
  if (
    !requireJavaScript ||
    input.manifest.name !== "@hesperia/elysia" ||
    input.target.name !== "@hesperia/elysia" ||
    !ELYSIA_CLIENT_PLUGIN_MODULE_IDS.has(specifier) ||
    resolve(input.manifestPin.path) !== resolve(input.target.packageRoot, "package.json")
  ) {
    return false;
  }

  const relativeEntry = profile === "development" ? "development/client.js" : "client.js";
  const resolvedOutputRoot = resolve(outputRoot);
  const resolvedOwner = resolve(ownerPath);

  if (
    !isInside(resolvedOutputRoot, resolvedOwner) ||
    resolvedOwner !== resolve(resolvedOutputRoot, relativeEntry)
  ) {
    return false;
  }

  const expectedExportTarget = "./dist/" + relativeEntry;

  if (!input.target.exportTargets.includes(expectedExportTarget)) return false;

  const exportsValue = input.manifest.exports;

  if (!isRecord(exportsValue) || exportsValue["./client"] === undefined) return false;

  const selectedClientTargets = runtimeTargets(
    exportsValue["./client"],
    profile,
    input.manifest.name + ' exports["./client"]',
  );

  return (
    selectedClientTargets.length > 0 &&
    selectedClientTargets.every((target) => target === expectedExportTarget)
  );
}

async function resolveModuleSpecifier(
  input: PackageInput,
  ownerPath: string,
  specifier: string,
  requireJavaScript: boolean,
  profile: "development" | "default",
  outputRoots: ReadonlyMap<string, string>,
  workspaceInputs: ReadonlyMap<string, PackageInput>,
  allowToolingCommonStartup: boolean,
): Promise<void> {
  if (
    specifier.startsWith("node:") ||
    specifier.startsWith("bun:") ||
    isCloudflareWorkersModule(input, specifier)
  )
    return;

  if (specifier.startsWith(".")) {
    if (requireJavaScript && !specifier.endsWith(".js")) {
      fail(
        `${input.manifest.name} ${relative(outputRoots.get(input.manifest.name)!, ownerPath)} has a nonexplicit relative import ${specifier}`,
      );
    }

    const outputRoot = outputRoots.get(input.manifest.name)!;
    const profileRoot = profile === "development" ? join(outputRoot, "development") : outputRoot;
    const target = resolve(dirname(ownerPath), specifier);

    if (allowToolingCommonStartup) {
      const commonStartup = resolve(outputRoot, "cli-startup.js");
      const ownerRelative = relative(outputRoot, ownerPath).replaceAll(sep, "/");

      if (
        input.manifest.name !== "@hesperia/tooling" ||
        profile !== "development" ||
        (ownerRelative !== "development/project-worker-client.js" &&
          ownerRelative !== "development/project-worker.js") ||
        target !== commonStartup ||
        isInside(profileRoot, target)
      ) {
        fail(
          `${input.manifest.name} common-startup import exception is outside its admitted development worker callsite`,
        );
      }

      await requireOutputFile(
        outputRoot,
        target,
        `${input.manifest.name} development worker common startup`,
      );
      return;
    }

    await requireProfileFile(
      outputRoot,
      profile,
      target,
      `${input.manifest.name} relative import ${specifier}`,
    );

    if (!isInside(profileRoot, target))
      fail(`${input.manifest.name} relative import ${specifier} crosses profiles`);

    return;
  }

  const ownerOutputRoot = outputRoots.get(input.manifest.name)!;

  if (
    isSelectedElysiaClientPluginModule(
      input,
      ownerPath,
      specifier,
      requireJavaScript,
      profile,
      ownerOutputRoot,
    )
  )
    return;

  let targetInput = input;
  let targetRoot = ownerOutputRoot;
  let profileNeutral = false;
  let selectedTargets: string[];
  let context: string;

  if (specifier.startsWith("#")) {
    const route = importMap(input.manifest)[specifier];

    if (route === undefined)
      fail(
        `${input.manifest.name} ${relative(ownerOutputRoot, ownerPath)} uses unbound private import ${specifier}`,
      );

    profileNeutral = STABLE_PRIVATE_ROUTES.some(
      (item) => item.packageName === input.manifest.name && item.key === specifier,
    );
    selectedTargets = runtimeTargets(
      route,
      profile,
      `${input.manifest.name} imports[${JSON.stringify(specifier)}]`,
    );
    context = `${input.manifest.name} private import ${specifier}`;
  } else {
    const parsed = workspaceSpecifier(specifier);

    if (!parsed) fail(`${input.manifest.name} has an invalid module specifier ${specifier}`);
    const dependency = workspaceInputs.get(parsed.name);

    if (!dependency) {
      if (isDeclaredExternalDependency(input.manifest, specifier)) return;
      fail(`${input.manifest.name} imports undeclared external package ${specifier}`);
    }

    if (
      parsed.name !== input.manifest.name &&
      !isDeclaredExternalDependency(input.manifest, specifier)
    ) {
      fail(
        `${input.manifest.name} uses workspace package ${parsed.name} without a runtime dependency declaration`,
      );
    }

    const exportsValue = dependency.manifest.exports;
    const exportTarget = isRecord(exportsValue)
      ? exportsValue[parsed.subpath]
      : parsed.subpath === "."
        ? exportsValue
        : undefined;

    if (exportTarget === undefined) {
      fail(
        `${input.manifest.name} imports ${specifier}, but ${parsed.name} has no selected export ${parsed.subpath}`,
      );
    }

    targetInput = dependency;
    const dependencyRoot = outputRoots.get(parsed.name);

    if (!dependencyRoot) {
      fail(
        `${input.manifest.name} imports ${parsed.name} before its selected package output is available`,
      );
    }

    targetRoot = dependencyRoot;
    profileNeutral = parsed.subpath === "./bin" && typeof exportTarget === "string";
    selectedTargets = runtimeTargets(
      exportTarget,
      profile,
      `${parsed.name} exports[${JSON.stringify(parsed.subpath)}]`,
    );
    context = `${input.manifest.name} package import ${specifier}`;
  }

  if (selectedTargets.length === 0) fail(`${context} has no ${profile} runtime target`);

  for (const target of new Set(selectedTargets)) {
    const resolved = assertRuntimeTargetPath(targetRoot, target, context, requireJavaScript);

    if (profileNeutral) await requireOutputFile(targetRoot, resolved, context);
    else await requireProfileFile(targetRoot, profile, resolved, context);
  }

  if (
    targetInput.manifest.name !== input.manifest.name &&
    !outputRoots.has(targetInput.manifest.name)
  ) {
    fail(`${context} does not belong to the selected built graph`);
  }
}

function isImportMetaUrl(node: unknown): boolean {
  if (
    !isRecord(node) ||
    node.type !== "MemberExpression" ||
    node.computed !== false ||
    !identifier(node.property, "url") ||
    !isRecord(node.object) ||
    node.object.type !== "MetaProperty"
  )
    return false;

  return identifier(node.object.meta, "import") && identifier(node.object.property, "meta");
}

function moduleUrlTargets(program: unknown): string[] {
  const targets: string[] = [];
  const seen = new Set<object>();

  const visit = (value: unknown): void => {
    if (typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);

    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }

    const node = value as JsonRecord;

    if (
      node.type === "NewExpression" &&
      identifier(node.callee, "URL") &&
      Array.isArray(node.arguments) &&
      isRecord(node.arguments[0]) &&
      typeof node.arguments[0].value === "string" &&
      isImportMetaUrl(node.arguments[1])
    ) {
      targets.push(node.arguments[0].value);
    }

    for (const child of Object.values(node)) visit(child);
  };

  visit(program);

  return targets;
}

async function validateProfileModuleGraph(
  inputs: readonly PackageInput[],
  outputRoots: ReadonlyMap<string, string>,
): Promise<void> {
  const workspaceInputs = new Map(inputs.map((input) => [input.manifest.name, input]));
  const routeUsages = new Map<string, Set<string>>();

  for (const input of inputs) {
    const outputRoot = outputRoots.get(input.manifest.name);

    if (!outputRoot) continue;

    const files = await listFiles(outputRoot);
    const javascriptFiles = files.filter((filename) => extname(filename) === ".js");

    for (const filename of javascriptFiles) {
      const relativePath = relative(outputRoot, filename).replaceAll(sep, "/");
      const development = relativePath.startsWith("development/");
      const profile = development ? "development" : "default";
      const profileRoot = development ? join(outputRoot, "development") : outputRoot;
      const code = await readFile(filename, "utf8");
      const parsed = parseSync(filename, code, { lang: "js", sourceType: "module", range: true });

      if (parsed.errors.length > 0)
        fail(`${input.manifest.name} ${relativePath} is not valid emitted ESM`);

      const imports = collectImports(parsed.program);
      const importSpecifiers = new Set([...imports.static, ...imports.dynamic]);
      const startupConsumer = toolingStartupConsumer(
        input.manifest.name,
        development ? relativePath.slice("development/".length) : relativePath,
      );
      const workerStartupSpecifier = startupConsumer
        ? validateToolingStartupProfileImport(startupConsumer, outputRoot, filename, profile, code)
        : undefined;

      for (const specifier of importSpecifiers) {
        const commonStartupImport =
          profile === "development" &&
          startupConsumer !== undefined &&
          specifier === workerStartupSpecifier;

        await resolveModuleSpecifier(
          input,
          filename,
          specifier,
          true,
          profile,
          outputRoots,
          workspaceInputs,
          commonStartupImport,
        );
      }

      for (const specifier of new Set(imports.resolved)) {
        await resolveModuleSpecifier(
          input,
          filename,
          specifier,
          false,
          profile,
          outputRoots,
          workspaceInputs,
          false,
        );
      }

      for (const specifier of new Set([...importSpecifiers, ...imports.resolved])) {
        if (!specifier.startsWith("#")) continue;
        const ownerRoutes = routeUsages.get(input.manifest.name) ?? new Set<string>();

        ownerRoutes.add(specifier);
        routeUsages.set(input.manifest.name, ownerRoutes);
      }

      for (const urlTarget of moduleUrlTargets(parsed.program)) {
        if (!urlTarget.endsWith(".js") || !urlTarget.startsWith(".")) continue;
        const target = resolve(dirname(filename), urlTarget);

        if (!isInside(profileRoot, target)) {
          fail(
            `${input.manifest.name} ${relativePath} resolves a module URL across its ${profile} profile: ${urlTarget}`,
          );
        }

        await requireProfileFile(
          outputRoot,
          profile,
          target,
          `${input.manifest.name} module URL ${urlTarget}`,
        );
      }
    }
  }

  for (const route of [...PROFILE_PRIVATE_ROUTES, ...STABLE_PRIVATE_ROUTES]) {
    if (route.key === CREATOR_VIEW_CONTRACT_TYPE_ROUTE || !outputRoots.has(route.packageName))
      continue;

    if (!routeUsages.get(route.packageName)?.has(route.key)) {
      fail(`${route.packageName} private route ${route.key} has no emitted runtime caller`);
    }
  }

  for (const input of inputs) {
    if (!outputRoots.has(input.manifest.name)) continue;

    for (const [key] of privateRouteEntries(input)) {
      if (key === CREATOR_VIEW_CONTRACT_TYPE_ROUTE) continue;

      if (!routeUsages.get(input.manifest.name)?.has(key)) {
        fail(`${input.manifest.name} private route ${key} has no emitted runtime caller`);
      }
    }
  }
}

async function validateNeutralBins(input: PackageInput, stageDist: string): Promise<void> {
  const modules = NEUTRAL_MODULES[input.manifest.name];
  const targets = binTargets(input.manifest);

  if (!modules) {
    if (targets.length > 0)
      fail(`${input.manifest.name} has a bin but no selected neutral CLI module contract`);

    return;
  }

  if (targets.length === 0 || targets.some((target) => target !== "./dist/cli.js")) {
    fail(
      `${input.manifest.name} neutral CLI must retain its selected physical ./dist/cli.js entry`,
    );
  }

  for (const [relativePath, contract] of Object.entries(modules)) {
    const commonPath = resolve(stageDist, relativePath);
    const commonInfo = await stat(commonPath).catch(() => undefined);
    const declarationPath = commonPath.replace(/\.js$/u, ".d.ts");
    const declarationInfo = await stat(declarationPath).catch(() => undefined);

    if (!commonInfo?.isFile() || !declarationInfo?.isFile()) {
      fail(
        `${input.manifest.name} neutral module ${relativePath} needs its common emitted JavaScript and declaration`,
      );
    }

    const developmentPath = resolve(stageDist, "development", relativePath);
    const developmentInfo = await stat(developmentPath).catch(() => undefined);

    if (contract.output === "common") {
      if (
        developmentInfo?.isFile() ||
        (await stat(`${developmentPath}.map`).catch(() => undefined))
      ) {
        fail(
          `${input.manifest.name} neutral module ${relativePath} must remain in common dist, not development dist`,
        );
      }
    } else {
      if (!developmentInfo?.isFile()) {
        fail(
          `${input.manifest.name} shared pure helper ${relativePath} has no development-relative copy`,
        );
      }

      const [commonBytes, developmentBytes] = await Promise.all([
        readFile(commonPath),
        readFile(developmentPath),
      ]);

      if (
        digest(commonBytes) !== digest(developmentBytes) ||
        !sameBytes(commonBytes, developmentBytes)
      ) {
        fail(
          `${input.manifest.name} shared pure helper ${relativePath} changes between output locations`,
        );
      }
    }
  }

  for (const profile of ["default", "development"] as const) {
    await validateNeutralClosure(input, stageDist, profile, "cli.js", new Set());

    if (input.manifest.name === "@hesperia/tooling") {
      await validateNeutralClosure(input, stageDist, profile, "cli-child.js", new Set());
    }
  }
}

function publishedInputPath(
  inputPath: string,
  stagedOutputRoot: string,
  publishedOutputRoot: string,
): string {
  if (!isInside(stagedOutputRoot, inputPath)) return inputPath;

  return resolve(publishedOutputRoot, relative(stagedOutputRoot, inputPath));
}

async function verifyTypeInputs(
  preparation: StagedPrivateTypePreparation | undefined,
  stagedOutputRoot: string,
  publishedOutputRoot: string,
): Promise<void> {
  if (!preparation) return;

  for (const input of preparation.provenance.inputs) {
    const path = publishedInputPath(input.path, stagedOutputRoot, publishedOutputRoot);
    const bytes = await readFile(path).catch(() => undefined);

    if (!bytes || bytes.byteLength !== input.bytes || digest(bytes) !== input.sha256) {
      fail(`staged type input changed while verifying the staged or published output: ${path}`);
    }
  }
}

async function verifyStageInputs(stage: PackageStage): Promise<void> {
  const publishedOutputRoot = stage.publishedDistRoot ?? stage.distRoot;

  await verifyTypeInputs(stage.typePreparation, stage.distRoot, publishedOutputRoot);
  await stage.creatorBuild?.verifyInputs(publishedOutputRoot);

  for (const association of stage.neutralArtifactAssociations) {
    await verifyFilePins(
      association.normalPins,
      `${stage.target.name} ${association.relativePath} normal TSC artifact`,
    );
    const finalPins = association.finalPins.map((pin) => ({
      ...pin,
      path: publishedInputPath(pin.path, stage.distRoot, publishedOutputRoot),
    }));

    await verifyFilePins(
      finalPins,
      `${stage.target.name} ${association.relativePath} final profile artifacts`,
    );
  }
}

async function verifyBuildGraphInputs(
  inputs: readonly PackageInput[],
  toolPins: readonly FilePin[],
  sourcePins: readonly FilePin[],
  label: string,
): Promise<void> {
  const pins = new Map<string, FilePin>();

  for (const input of inputs) {
    for (const pin of [input.manifestPin, input.buildConfigPin]) {
      const previous = pins.get(pin.path);

      if (previous && (previous.bytes !== pin.bytes || previous.sha256 !== pin.sha256)) {
        fail(`selected graph input was captured with conflicting bytes: ${pin.path}`);
      }

      pins.set(pin.path, pin);
    }
  }

  for (const pin of [...toolPins, ...sourcePins]) {
    const previous = pins.get(pin.path);

    if (previous && (previous.bytes !== pin.bytes || previous.sha256 !== pin.sha256)) {
      fail(`selected build tool was captured with conflicting bytes: ${pin.path}`);
    }

    pins.set(pin.path, pin);
  }

  await verifyFilePins(pins.values(), label);
}

async function publishStage(stage: PackageStage): Promise<PublishedPackage> {
  const packageRoot = stage.target.packageRoot;
  const distRoot = join(packageRoot, "dist");
  const backupRoot = join(packageRoot, `.hesperia-profile-backup-${randomUUID()}`);
  const previous = await stat(distRoot).catch(() => undefined);

  if (previous && !previous.isDirectory())
    fail(`${stage.target.name} dist path is not a directory`);

  if (previous) await rename(distRoot, backupRoot);

  try {
    await rename(stage.distRoot, distRoot);
  } catch (error) {
    if (previous) {
      try {
        await rename(backupRoot, distRoot);
      } catch (restoreError) {
        throw new AggregateError(
          [error, restoreError],
          `P3 profile build could not restore ${stage.target.name} after its swap failed`,
        );
      }
    }

    throw error;
  }

  return {
    name: stage.manifest.name,
    packageRoot,
    distRoot,
    backupRoot,
    hadPreviousDist: previous !== undefined,
  };
}

async function rollback(published: readonly PublishedPackage[]): Promise<void> {
  const failures: string[] = [];

  for (const item of [...published].reverse()) {
    try {
      await rm(item.distRoot, { recursive: true, force: true });

      if (item.hadPreviousDist) await rename(item.backupRoot, item.distRoot);
    } catch (error) {
      failures.push(
        `${item.packageRoot}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (failures.length > 0) {
    throw new AggregateError(
      failures.map((message) => new Error(message)),
      "P3 profile rollback could not restore every package dist",
    );
  }
}

async function disposeStages(stages: readonly PackageStage[]): Promise<void> {
  const failures: unknown[] = [];

  for (const stage of [...stages].reverse()) {
    try {
      await stage.creatorBuild?.dispose();
    } catch (error) {
      failures.push(error);
    }

    try {
      await stage.typePreparation?.dispose();
    } catch (error) {
      failures.push(error);
    }

    try {
      await rm(stage.stageRoot, { recursive: true, force: true });
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length > 0) {
    throw new AggregateError(failures, "P3 profile staging cleanup failed");
  }
}

async function validateWholeGraph(
  inputs: readonly PackageInput[],
  outputRoots: ReadonlyMap<string, string>,
  validateOutputTargets: OutputValidator,
): Promise<void> {
  for (const input of inputs) {
    const outputRoot = outputRoots.get(input.manifest.name);

    if (!outputRoot)
      fail(`selected whole graph has no validated output for ${input.manifest.name}`);

    await validateTargetsAtRoot(input, outputRoot);
    await validateOutputTargets(input.target);
    await validateNeutralBins(input, outputRoot);
  }

  await validateProfileModuleGraph(inputs, outputRoots);
}

/**
 * Emit both runtime profiles through normal TypeScript output and the selected AST specializer.
 *
 * This build-only operation keeps the existing dependency order and swaps each complete package
 * only after its declarations, profile modules, maps, private routes, and neutral bins validate.
 * Any later failure restores already swapped packages in reverse order.
 */
export async function buildProfilePackages(
  workspaceRoot: string,
  plan: readonly PackageBuildTarget[],
  validateOutputTargets: OutputValidator,
): Promise<void> {
  const canonicalWorkspaceRoot = await realpath(workspaceRoot);

  if (canonicalWorkspaceRoot !== resolve(workspaceRoot)) {
    fail("workspace root resolves through a reparse or symlink path");
  }

  const inputs = await readPackageInputs(canonicalWorkspaceRoot, plan);

  validateCreatorCompilerOrder(inputs);
  validateRequiredPrivateRoutes(inputs);
  const sourcePins = await captureSelectedSourcePins(inputs);
  const buildTools = await resolvePinnedTypeScript(canonicalWorkspaceRoot);

  await verifyBuildGraphInputs(inputs, buildTools.pins, sourcePins, "selected graph preflight");
  const builtStages: PackageStage[] = [];
  const stages = await prepareStages(inputs);
  const published: PublishedPackage[] = [];
  let committed = false;
  let hasFailure = false;
  let failure: unknown;

  try {
    console.log(`Building ${stages.length} publishable workspace packages in dependency order`);

    for (const stage of stages) {
      console.log(`Building ${stage.target.name} (${stage.target.directory})`);
      await prepareStageTypes(stage);

      if (stage.target.name === "create-hesperia") {
        const creator = await import("../packages/create-hesperia/scripts/build-creator.ts");

        stage.creatorBuild = await creator.buildCreatorProfiles({
          workspaceRoot: canonicalWorkspaceRoot,
          packageRoot: stage.target.packageRoot,
          buildConfigPath: stage.buildConfigPath,
          tscPath: buildTools.tscPath,
          stageRoot: stage.stageRoot,
          normalOutputRoot: stage.normalRoot,
          commonOutputRoot: stage.distRoot,
          listFiles,
          copyCommonOutputs: (files: readonly string[]) => copyCommonOutputs(stage, files),
          specializeOutputs: (files: readonly string[]) => specializeOutputs(stage, files),
        });
      } else {
        await runTypeScript(stage, buildTools.tscPath);

        const normalFiles = await listFiles(stage.normalRoot);

        await copyCommonOutputs(stage, normalFiles);

        const generatedFiles = await listFiles(stage.normalRoot);

        await specializeOutputs(stage, generatedFiles);
      }

      await validateMaps(stage);
      await validateDeclaredStageTargets(stage);
      const outputRoots = new Map(published.map((item) => [item.name, item.distRoot]));

      outputRoots.set(stage.manifest.name, stage.distRoot);
      const availableInputs = inputs.filter((input) => outputRoots.has(input.manifest.name));

      await validateProfileModuleGraph(availableInputs, outputRoots);
      await validateNeutralBins(stage, stage.distRoot);

      await verifyStageInputs(stage);
      builtStages.push(stage);
      await verifyBuildGraphInputs(
        inputs,
        buildTools.pins,
        sourcePins,
        `selected graph before ${stage.manifest.name} publication`,
      );
      for (const built of builtStages) await verifyStageInputs(built);
      const publication = await publishStage(stage);

      stage.publishedDistRoot = publication.distRoot;
      published.push(publication);
      await validateOutputTargets(stage.target);
    }

    const finalOutputRoots = new Map(published.map((item) => [item.name, item.distRoot]));

    await verifyBuildGraphInputs(
      inputs,
      buildTools.pins,
      sourcePins,
      "complete graph final barrier",
    );
    for (const stage of builtStages) await verifyStageInputs(stage);
    await validateWholeGraph(inputs, finalOutputRoots, validateOutputTargets);
    await verifyBuildGraphInputs(
      inputs,
      buildTools.pins,
      sourcePins,
      "complete graph success barrier",
    );
    for (const stage of builtStages) await verifyStageInputs(stage);
    committed = true;
  } catch (error) {
    hasFailure = true;
    failure = error;

    try {
      await rollback(published);
    } catch (rollbackError) {
      failure = new AggregateError(
        [error, rollbackError],
        "P3 profile build failed and rollback was incomplete",
      );
    }
  }

  const cleanupFailures: unknown[] = [];

  if (committed) {
    for (const item of published) {
      if (!item.hadPreviousDist) continue;

      try {
        await rm(item.backupRoot, { recursive: true, force: true });
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
  }

  try {
    await disposeStages(stages);
  } catch (error) {
    cleanupFailures.push(error);
  }

  if (hasFailure) {
    if (cleanupFailures.length > 0) {
      throw new AggregateError(
        [failure, ...cleanupFailures],
        "P3 profile build failed and cleanup was incomplete",
      );
    }

    throw failure;
  }

  if (cleanupFailures.length > 0) {
    throw new AggregateError(
      cleanupFailures,
      "P3 profile build completed but cleanup was incomplete",
    );
  }
}
