import { createHash } from "node:crypto";
import { open, readFile, realpath, stat, unlink } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { JSON5 } from "bun";
import { API, DiagnosticCategory } from "typescript/unstable/async";
import {
  SyntaxKind,
  type CallExpression,
  type ExportDeclaration,
  type ExternalModuleReference,
  type Identifier,
  type ImportDeclaration,
  type ImportTypeNode,
  type JSDocImportTag,
  type LiteralTypeNode,
  type Node,
  type SourceFile,
  type StringLiteralLikeNode,
} from "typescript/unstable/ast";

type JsonRecord = Record<string, unknown>;

interface TextPin {
  readonly path: string;
  readonly text: string;
  readonly bytes: number;
  readonly sha256: string;
}

interface RawConfigPin extends TextPin {
  readonly config: JsonRecord;
  readonly compilerOptions: JsonRecord;
  readonly extendsPath: string | undefined;
}

export interface StagedPrivateTypeAlias {
  readonly key: string;
  readonly sourcePath: string;
  readonly declarationTarget: string;
}

export interface StagedPrivateTypeTarget {
  readonly conditions: readonly string[];
  readonly target: string;
}

export interface StagedPrivateTypeAliasProvenance {
  readonly key: string;
  readonly binding: "source-input" | "emitted-declaration";
  readonly sourcePath: string;
  readonly sourceText: string;
  readonly sourceBytes: number;
  readonly sourceSha256: string;
  readonly declarationTarget: string;
  readonly declarationPath: string;
  readonly declarationBytes?: number;
  readonly declarationSha256?: string;
  readonly runtimeTargets: readonly StagedPrivateTypeTarget[];
  readonly typeTargets: readonly StagedPrivateTypeTarget[];
  readonly producer?: {
    readonly stageRoot: string;
    readonly configPath: string;
    readonly configChain: readonly RawConfigPin[];
    readonly rootDir: string;
    readonly outDir: string;
    readonly declarationDir: string | undefined;
    readonly inputPath: string;
    readonly inputBytes: number;
    readonly inputSha256: string;
    readonly outputRoot: string;
  };
}

export interface StagedPrivateTypeEmittedDeclarationAssociation {
  readonly key: string;
  readonly declarationTarget: string;
  readonly stagedDeclarationPath: string;
  readonly declarationBytes: number;
  readonly declarationSha256: string;
  readonly producerStageRoot: string;
  readonly producerConfigPath: string;
  readonly producerConfigBytes: number;
  readonly producerConfigSha256: string;
  readonly producerOutputRoot: string;
  readonly producerInputPath: string;
  readonly producerInputBytes: number;
  readonly producerInputSha256: string;
  readonly producerSourcePath: string;
  readonly producerSourceBytes: number;
  readonly producerSourceSha256: string;
}

export type StagedPrivateTypeCreatorPhase =
  | "creator-upstream"
  | "creator-view"
  | "creator-controller";

export interface StagedPrivateTypePathProvenance {
  readonly key: string;
  readonly declaredAt: string;
  readonly resolutionBase: string;
  readonly declaredTargets: readonly string[];
  readonly resolvedTargets: readonly string[];
}

export interface StagedPrivateTypeConfigProvenance {
  readonly version: 1;
  readonly creatorPhase: StagedPrivateTypeCreatorPhase | undefined;
  readonly deferredEmittedDeclarations: readonly {
    readonly key: (typeof CREATOR_EMITTED_DECLARATION_KEYS)[number];
    readonly declarationTarget: string;
    readonly deferredByPhase: StagedPrivateTypeCreatorPhase;
    readonly requiredByPhase: StagedPrivateTypeCreatorPhase;
  }[];
  readonly manifest: TextPin;
  readonly configChain: readonly RawConfigPin[];
  readonly effectivePaths: readonly StagedPrivateTypePathProvenance[];
  readonly effectiveRootDir: string | undefined;
  readonly effectiveOutDir: string | undefined;
  readonly effectiveDeclarationDir: string | undefined;
  readonly compilerInputs: readonly string[];
  readonly programFiles: readonly string[];
  readonly aliases: readonly StagedPrivateTypeAliasProvenance[];
  readonly inputs: readonly {
    readonly path: string;
    readonly bytes: number;
    readonly sha256: string;
  }[];
}

export interface PreparedStagedPrivateTypeConfig {
  readonly configPath: string;
  readonly selectedAliases: readonly StagedPrivateTypeAlias[];
  readonly provenance: StagedPrivateTypeConfigProvenance;
  dispose(): Promise<void>;
}

interface AliasTargets {
  readonly key: string;
  readonly subject: string;
  readonly runtimeTargets: StagedPrivateTypeTarget[];
  readonly typeTargets: StagedPrivateTypeTarget[];
}

const CREATOR_EMITTED_DECLARATION_KEYS = ["#creator-view", "#creator-view-contract"] as const;

type CreatorSourcePrivateImportKey = "#hesperia-cli-main" | "#hesperia-package-resources";

function isCreatorSourcePrivateImportKey(key: string): key is CreatorSourcePrivateImportKey {
  return key === "#hesperia-cli-main" || key === "#hesperia-package-resources";
}

interface EffectiveDirectory {
  readonly value: string;
  readonly declaredAt: string;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInside(parent: string, child: string): boolean {
  const path = relative(resolve(parent), resolve(child));

  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function samePath(left: string, right: string): boolean {
  const resolvedLeft = resolve(left);
  const resolvedRight = resolve(right);

  return process.platform !== "win32"
    ? resolvedLeft === resolvedRight
    : resolvedLeft.toLowerCase() === resolvedRight.toLowerCase();
}

function textPinFromBytes(path: string, bytes: Uint8Array): TextPin {
  let text: string;

  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new Error(`Cannot decode UTF-8 source at ${path}`, { cause: error });
  }

  return {
    path,
    text,
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex").toUpperCase(),
  };
}

async function captureText(path: string): Promise<TextPin> {
  const canonicalPath = await realpath(path);
  const bytes = await readFile(canonicalPath);

  return textPinFromBytes(canonicalPath, bytes);
}

function parseConfig(pin: TextPin): JsonRecord {
  let parsed: unknown;

  try {
    parsed = JSON5.parse(pin.text);
  } catch (error) {
    throw new Error(`Cannot parse TypeScript config ${pin.path}`, { cause: error });
  }

  if (!isRecord(parsed)) throw new Error(`TypeScript config ${pin.path} must be an object`);

  return parsed;
}

async function resolveRelativeExtends(fromConfig: string, value: unknown): Promise<string> {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`TypeScript config ${fromConfig} has an unsupported extends value`);
  }

  if (
    !isAbsolute(value) &&
    !value.startsWith("./") &&
    !value.startsWith("../") &&
    !value.startsWith(".\\") &&
    !value.startsWith("..\\")
  ) {
    throw new Error(
      `TypeScript config ${fromConfig} uses package-based extends ${value}; ` +
        "its origin cannot be preserved by this mapper",
    );
  }

  const candidate = resolve(dirname(fromConfig), value);

  if (extname(candidate).toLowerCase() !== ".json") {
    throw new Error(`TypeScript config ${fromConfig} extends a non-JSON path ${value}`);
  }

  const file = await realpath(candidate);
  const info = await stat(file);

  if (!info.isFile()) throw new Error(`TypeScript config extends target ${file} is not a file`);

  return file;
}

async function captureConfigChain(buildConfigPath: string): Promise<RawConfigPin[]> {
  const reverseChain: RawConfigPin[] = [];
  const seen = new Set<string>();
  let currentPath = await realpath(buildConfigPath);

  while (true) {
    const canonicalPath = await realpath(currentPath);

    if (seen.has(canonicalPath))
      throw new Error(`TypeScript config extends cycle includes ${canonicalPath}`);

    seen.add(canonicalPath);

    const pin = await captureText(canonicalPath);
    const config = parseConfig(pin);
    const compilerOptions = config.compilerOptions === undefined ? {} : config.compilerOptions;

    if (!isRecord(compilerOptions)) {
      throw new Error(`TypeScript config ${canonicalPath} has invalid compilerOptions`);
    }

    if (Array.isArray(config.extends)) {
      throw new Error(
        `TypeScript config ${canonicalPath} uses an extends array not admitted by this mapper`,
      );
    }

    const extendsPath =
      config.extends === undefined
        ? undefined
        : await resolveRelativeExtends(canonicalPath, config.extends);

    reverseChain.push({
      ...pin,
      config,
      compilerOptions,
      extendsPath,
    });

    if (extendsPath === undefined) break;

    currentPath = extendsPath;
  }

  return reverseChain.reverse();
}

interface ParsedNativeConfig {
  readonly options: JsonRecord;
  readonly fileNames: readonly string[];
  readonly programFiles: readonly string[];
  readonly referencedCreatorKeys: ReadonlySet<string>;
  readonly referencedSelfRequests: ReadonlySet<string>;
}

async function belongsToPackage(
  filePath: string,
  packageRoot: string,
  inputPins: Map<string, TextPin>,
): Promise<boolean> {
  if (!isInside(packageRoot, filePath)) return false;

  let directory = dirname(filePath);

  while (isInside(packageRoot, directory) || samePath(packageRoot, directory)) {
    try {
      const manifest = await captureText(join(directory, "package.json"));

      addInputPin(inputPins, manifest);

      return samePath(dirname(manifest.path), packageRoot);
    } catch (error) {
      if (!isRecord(error) || error.code !== "ENOENT") throw error;
    }

    if (samePath(directory, packageRoot)) break;

    const parent = dirname(directory);

    if (samePath(parent, directory)) break;

    directory = parent;
  }

  return false;
}

function stringLiteralValue(node: Node | undefined): string | undefined {
  if (
    node === undefined ||
    (node.kind !== SyntaxKind.StringLiteral &&
      node.kind !== SyntaxKind.NoSubstitutionTemplateLiteral)
  ) {
    return undefined;
  }

  return (node as StringLiteralLikeNode).text;
}

function findModuleSpecifierRequests(sourceFile: SourceFile): ReadonlySet<string> {
  const requests = new Set<string>();

  const recordSpecifier = (node: Node | undefined): void => {
    const value = stringLiteralValue(node);

    if (value !== undefined) requests.add(value);
  };

  const visit = (node: Node): void => {
    if (node.kind === SyntaxKind.ImportDeclaration) {
      recordSpecifier((node as ImportDeclaration).moduleSpecifier);
    } else if (node.kind === SyntaxKind.ExportDeclaration) {
      recordSpecifier((node as ExportDeclaration).moduleSpecifier);
    } else if (node.kind === SyntaxKind.ImportType) {
      const argument = (node as ImportTypeNode).argument;

      if (argument.kind === SyntaxKind.LiteralType) {
        recordSpecifier((argument as LiteralTypeNode).literal);
      }
    } else if (node.kind === SyntaxKind.CallExpression) {
      const call = node as CallExpression;
      const callee = call.expression;

      if (
        callee.kind === SyntaxKind.ImportKeyword ||
        (callee.kind === SyntaxKind.Identifier && (callee as Identifier).text === "require")
      ) {
        recordSpecifier(call.arguments[0]);
      }
    } else if (node.kind === SyntaxKind.ExternalModuleReference) {
      recordSpecifier((node as ExternalModuleReference).expression);
    } else if (node.kind === SyntaxKind.JSDocImportTag) {
      recordSpecifier((node as JSDocImportTag).moduleSpecifier);
    }

    node.forEachChild(visit);

    for (const jsDoc of node.jsDoc ?? []) visit(jsDoc);
  };

  visit(sourceFile);

  return requests;
}

function findCreatorPrivateReferences(sourceFile: SourceFile): ReadonlySet<string> {
  return new Set(
    [...findModuleSpecifierRequests(sourceFile)].filter(isCreatorEmittedDeclarationKey),
  );
}

function isPackageSelfRequest(packageName: string, request: string): boolean {
  return request === packageName || request.startsWith(`${packageName}/`);
}

function textWithoutBom(text: string): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

async function parseEffectiveConfig(
  configPath: string,
  packageRoot: string,
  inputPins: Map<string, TextPin>,
  scanCreatorReferences: boolean,
  captureProgramSources = true,
  selfPackageName?: string,
): Promise<ParsedNativeConfig> {
  const api = new API({ cwd: packageRoot });
  let failed = false;
  let failure: unknown;
  let result: ParsedNativeConfig | undefined;

  try {
    const parsed = await api.parseConfigFile(configPath);

    if (
      !isRecord(parsed.options) ||
      !Array.isArray(parsed.fileNames) ||
      !parsed.fileNames.every((name) => typeof name === "string")
    ) {
      throw new Error(`Native TypeScript returned an invalid config result for ${configPath}`);
    }

    const snapshot = await api.updateSnapshot({ openProjects: [configPath] });
    const project = snapshot.getProject(configPath);

    if (project === undefined)
      throw new Error(`Native TypeScript did not open project ${configPath}`);

    const configErrors = await project.program.getConfigFileParsingDiagnostics();

    if (configErrors.some((diagnostic) => diagnostic.category === DiagnosticCategory.Error)) {
      throw new Error(`Native TypeScript rejected config ${configPath}`);
    }

    const programFiles: string[] = [];
    const referencedCreatorKeys = new Set<string>();
    const referencedSelfRequests = new Set<string>();
    const programFileNames = await project.program.getSourceFileNames();

    for (const fileName of programFileNames) {
      const absoluteFileName = resolve(packageRoot, fileName);
      const packagePath = isInside(packageRoot, absoluteFileName);
      const packageSource =
        packagePath &&
        !isInside(resolve(packageRoot, "dist"), absoluteFileName) &&
        sourceDeclarationExtension(absoluteFileName, parsed.options.allowJs === true) !== undefined;
      const needsOwnership =
        packagePath && (scanCreatorReferences || (selfPackageName !== undefined && packageSource));

      if (!captureProgramSources && !needsOwnership) continue;

      const sourceFile = await project.program.getSourceFile(absoluteFileName);

      if (sourceFile === undefined) {
        throw new Error(
          `Native TypeScript program source ${fileName} disappeared during config capture`,
        );
      }

      const packageOwned =
        needsOwnership && (await belongsToPackage(absoluteFileName, packageRoot, inputPins));

      if (packageOwned && packageSource && selfPackageName !== undefined) {
        for (const request of findModuleSpecifierRequests(sourceFile)) {
          if (isPackageSelfRequest(selfPackageName, request)) referencedSelfRequests.add(request);
        }
      }

      if (!captureProgramSources) continue;

      const sourcePin = await captureText(absoluteFileName);

      if (textWithoutBom(sourceFile.text) !== textWithoutBom(sourcePin.text)) {
        throw new Error(
          `Native TypeScript program source ${fileName} changed during config capture`,
        );
      }

      addInputPin(inputPins, sourcePin);
      programFiles.push(sourcePin.path);

      if (scanCreatorReferences && packageOwned) {
        for (const key of findCreatorPrivateReferences(sourceFile)) referencedCreatorKeys.add(key);
      }
    }

    const configDirectory = dirname(await realpath(configPath));
    const fileNames: string[] = [];

    for (const fileName of parsed.fileNames) {
      fileNames.push(await realpath(resolve(configDirectory, fileName)));
    }

    result = {
      options: parsed.options,
      fileNames,
      programFiles: programFiles.sort(),
      referencedCreatorKeys,
      referencedSelfRequests,
    };
  } catch (error) {
    failed = true;
    failure = error;
  }

  let closeFailed = false;
  let closeFailure: unknown;

  try {
    await api.close();
  } catch (error) {
    closeFailed = true;
    closeFailure = error;
  }

  if (failed) {
    if (closeFailed)
      throw new AggregateError(
        [failure, closeFailure],
        "Native TypeScript config capture failed and its API did not close cleanly.",
        { cause: failure },
      );

    throw failure;
  }

  if (closeFailed) throw closeFailure;

  return result!;
}

function rawCompilerOption(
  chain: readonly RawConfigPin[],
  key: string,
):
  | {
      readonly value: unknown;
      readonly declaredAt: string;
    }
  | undefined {
  for (let index = chain.length - 1; index >= 0; index--) {
    const config = chain[index]!;

    if (Object.hasOwn(config.compilerOptions, key)) {
      return {
        value: config.compilerOptions[key],
        declaredAt: config.path,
      };
    }
  }

  return undefined;
}

function resolveEffectiveDirectory(
  chain: readonly RawConfigPin[],
  parsedValue: unknown,
  optionName: "rootDir" | "outDir" | "declarationDir" | "baseUrl",
): EffectiveDirectory | undefined {
  const raw = rawCompilerOption(chain, optionName);

  if (raw === undefined) {
    if (parsedValue !== undefined) {
      throw new Error(`TypeScript resolved ${optionName} without an admitted config origin`);
    }

    return undefined;
  }

  if (typeof raw.value !== "string" || raw.value.length === 0) {
    throw new Error(`TypeScript config ${raw.declaredAt} has an invalid ${optionName}`);
  }

  const resolved = resolve(dirname(raw.declaredAt), raw.value);

  const nativePath =
    typeof parsedValue === "string"
      ? isAbsolute(parsedValue)
        ? resolve(parsedValue)
        : resolve(dirname(raw.declaredAt), parsedValue)
      : undefined;

  if (nativePath === undefined || (!samePath(nativePath, resolved) && parsedValue !== raw.value)) {
    throw new Error(
      `Cannot preserve ${optionName} from ${raw.declaredAt}: ` +
        "the parsed effective value does not match its declaration origin",
    );
  }

  return { value: resolved, declaredAt: raw.declaredAt };
}

function sameStringArray(left: unknown, right: unknown): right is string[] {
  return (
    Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === right.length &&
    left.every((value, index) => typeof value === "string" && value === right[index])
  );
}

function hasSamePathMappings(
  actual: unknown,
  expected: Readonly<Record<string, string[]>>,
): boolean {
  if (!isRecord(actual)) return false;

  const actualKeys = Object.keys(actual).sort();
  const expectedKeys = Object.keys(expected).sort();

  return (
    sameStringArray(actualKeys, expectedKeys) &&
    expectedKeys.every((key) => sameStringArray(actual[key], expected[key]))
  );
}

function effectivePathMappings(
  chain: readonly RawConfigPin[],
  parsedPathsValue: unknown,
  parsedPathsBaseValue: unknown,
  baseUrl: EffectiveDirectory | undefined,
): {
  readonly provenance: StagedPrivateTypePathProvenance[];
  readonly generated: Record<string, string[]>;
} {
  const origins = new Map<string, { readonly declaredAt: string; readonly targets: unknown }>();

  for (const config of chain) {
    const rawPaths = config.compilerOptions.paths;

    if (rawPaths === undefined) continue;

    if (!isRecord(rawPaths)) throw new Error(`TypeScript config ${config.path} has invalid paths`);

    for (const [key, targets] of Object.entries(rawPaths)) {
      origins.set(key, { declaredAt: config.path, targets });
    }
  }

  if (parsedPathsValue === undefined) {
    if (origins.size > 0) throw new Error("Native TypeScript omitted inherited paths mappings");

    return { provenance: [], generated: {} };
  }

  if (!isRecord(parsedPathsValue))
    throw new Error("Native TypeScript returned invalid paths mappings");

  const parsedPaths = parsedPathsValue;
  const parsedPathsBase =
    typeof parsedPathsBaseValue === "string"
      ? isAbsolute(parsedPathsBaseValue)
        ? resolve(parsedPathsBaseValue)
        : resolve(dirname(chain[chain.length - 1]?.path ?? process.cwd()), parsedPathsBaseValue)
      : undefined;

  const provenance: StagedPrivateTypePathProvenance[] = [];
  const generated: Record<string, string[]> = {};

  for (const key of Object.keys(parsedPaths).sort()) {
    const origin = origins.get(key);
    const nativeTargets = parsedPaths[key];
    const declaredTargets = origin?.targets;

    if (
      origin === undefined ||
      !Array.isArray(declaredTargets) ||
      !declaredTargets.every((target) => typeof target === "string") ||
      !Array.isArray(nativeTargets) ||
      !nativeTargets.every((target) => typeof target === "string") ||
      declaredTargets.length !== nativeTargets.length
    ) {
      throw new Error(
        `Cannot preserve the original declaration origin for TypeScript paths key ${key}`,
      );
    }

    const declaredTargetList = declaredTargets as string[];
    const nativeTargetList = nativeTargets as string[];
    const resolutionBase = parsedPathsBase ?? baseUrl?.value ?? dirname(origin.declaredAt);
    const resolvedTargets = declaredTargetList.map((target) =>
      isAbsolute(target) ? resolve(target) : resolve(resolutionBase, target),
    );
    const nativeResolvedTargets = nativeTargetList.map((target) =>
      isAbsolute(target) ? resolve(target) : resolve(resolutionBase, target),
    );

    if (
      !sameStringArray(declaredTargetList, nativeTargetList) &&
      !resolvedTargets.every((target, index) => samePath(target, nativeResolvedTargets[index]!))
    ) {
      throw new Error(`Native TypeScript changed path targets for config key ${key}`);
    }

    provenance.push({
      key,
      declaredAt: origin.declaredAt,
      resolutionBase,
      declaredTargets: [...declaredTargetList],
      resolvedTargets,
    });
    generated[key] = resolvedTargets;
  }

  return { provenance, generated };
}

function collectAliasTargets(
  key: string,
  value: unknown,
  subject = `Private import ${key}`,
): AliasTargets {
  const runtimeTargets: StagedPrivateTypeTarget[] = [];
  const typeTargets: StagedPrivateTypeTarget[] = [];

  const visit = (target: unknown, conditions: readonly string[], underTypes: boolean): void => {
    if (target === null) return;

    if (typeof target === "string") {
      const record = { conditions, target };

      if (underTypes) typeTargets.push(record);
      else runtimeTargets.push(record);

      return;
    }

    if (Array.isArray(target)) {
      target.forEach((entry, index) => visit(entry, [...conditions, `[${index}]`], underTypes));

      return;
    }

    if (isRecord(target)) {
      for (const [condition, entry] of Object.entries(target)) {
        if (condition.startsWith("types@")) {
          throw new Error(`${subject} uses unsupported versioned types condition ${condition}`);
        }

        visit(entry, [...conditions, condition], underTypes || condition === "types");
      }

      return;
    }

    throw new Error(`${subject} has an unsupported target at ${conditions.join(".") || "root"}`);
  };

  visit(value, [], false);

  return { key, subject, runtimeTargets, typeTargets };
}

function packageExportKey(packageName: string, request: string): string | undefined {
  if (request === packageName) return ".";

  const prefix = `${packageName}/`;

  if (!request.startsWith(prefix)) return undefined;

  const subpath = request.slice(prefix.length);

  if (subpath.length === 0 || subpath.startsWith("/")) return undefined;

  return `./${subpath}`;
}

function wildcardExportMatches(pattern: string, exportKey: string): boolean {
  const segments = pattern.split("*");

  if (segments.length === 1) return false;

  const prefix = segments[0]!;

  if (!exportKey.startsWith(prefix)) return false;

  let cursor = prefix.length;

  for (const segment of segments.slice(1, -1)) {
    const match = exportKey.indexOf(segment, cursor);

    if (match === -1) return false;

    cursor = match + segment.length;
  }

  const suffix = segments[segments.length - 1]!;

  return exportKey.endsWith(suffix) && cursor <= exportKey.length - suffix.length;
}

function manifestExportValue(
  exports: unknown,
  exportKey: string,
  request: string,
): unknown | undefined {
  if (!isRecord(exports)) return exportKey === "." ? exports : undefined;

  const subpathMap = Object.keys(exports).some((key) => key === "." || key.startsWith("./"));

  if (!subpathMap) return exportKey === "." ? exports : undefined;
  if (Object.hasOwn(exports, exportKey)) return exports[exportKey];

  for (const key of Object.keys(exports)) {
    if (wildcardExportMatches(key, exportKey)) {
      throw new Error(
        `Package self export request ${request} matches wildcard export ${key}, which is not admitted by staged private type mapping`,
      );
    }
  }

  return undefined;
}

function packageTargetPath(packageRoot: string, target: string, label: string): string {
  if (!target.startsWith("./dist/") || target.includes("*") || target.includes("\\")) {
    throw new Error(`${label} must be a package-owned explicit dist path; received ${target}`);
  }

  const targetPath = resolve(packageRoot, target.slice(2));
  const distRoot = resolve(packageRoot, "dist");

  if (!isInside(distRoot, targetPath)) {
    throw new Error(`${label} escapes the package dist directory: ${target}`);
  }

  return targetPath;
}

function sourceDeclarationExtension(sourcePath: string, allowJs: boolean): string | undefined {
  const lowerPath = sourcePath.toLowerCase();

  if (lowerPath.endsWith(".d.ts") || lowerPath.endsWith(".d.mts") || lowerPath.endsWith(".d.cts")) {
    return undefined;
  }

  switch (extname(sourcePath).toLowerCase()) {
    case ".ts":
    case ".tsx":
      return ".d.ts";
    case ".mts":
      return ".d.mts";
    case ".cts":
      return ".d.cts";
    case ".js":
    case ".jsx":
      return allowJs ? ".d.ts" : undefined;
    case ".mjs":
      return allowJs ? ".d.mts" : undefined;
    case ".cjs":
      return allowJs ? ".d.cts" : undefined;
    default:
      return undefined;
  }
}

function declarationForInput(
  sourcePath: string,
  rootDir: string,
  declarationRoot: string,
  allowJs: boolean,
): string | undefined {
  const declarationExtension = sourceDeclarationExtension(sourcePath, allowJs);

  if (declarationExtension === undefined) return undefined;

  const sourceRelative = relative(rootDir, sourcePath);

  if (
    sourceRelative === ".." ||
    sourceRelative.startsWith(`..${sep}`) ||
    isAbsolute(sourceRelative)
  ) {
    return undefined;
  }

  const stem = sourceRelative.slice(0, -extname(sourceRelative).length);

  return resolve(declarationRoot, `${stem}${declarationExtension}`);
}

function competingPathKey(
  paths: Readonly<Record<string, string[]>>,
  aliasKey: string,
): string | undefined {
  for (const key of Object.keys(paths)) {
    if (key === aliasKey) return key;

    const starIndex = key.indexOf("*");

    if (starIndex === -1) continue;

    if (key.indexOf("*", starIndex + 1) !== -1) {
      throw new Error(`TypeScript paths key ${key} uses more than one wildcard`);
    }

    const prefix = key.slice(0, starIndex);
    const suffix = key.slice(starIndex + 1);

    if (
      aliasKey.startsWith(prefix) &&
      aliasKey.endsWith(suffix) &&
      aliasKey.length >= prefix.length + suffix.length
    ) {
      return key;
    }
  }

  return undefined;
}

function addInputPin(pins: Map<string, TextPin>, pin: TextPin): void {
  const pathKey = process.platform === "win32" ? pin.path.toLowerCase() : pin.path;
  const existing = pins.get(pathKey);

  if (existing !== undefined && existing.sha256 !== pin.sha256) {
    throw new Error(`Input ${pin.path} changed while staged private type provenance was captured`);
  }

  pins.set(pathKey, pin);
}

function isCreatorEmittedDeclarationKey(
  key: string,
): key is (typeof CREATOR_EMITTED_DECLARATION_KEYS)[number] {
  return CREATOR_EMITTED_DECLARATION_KEYS.some((candidate) => candidate === key);
}

function expectedCreatorPrivateTypePlan(phase: StagedPrivateTypeCreatorPhase): {
  readonly required: readonly (typeof CREATOR_EMITTED_DECLARATION_KEYS)[number][];
  readonly deferred: readonly (typeof CREATOR_EMITTED_DECLARATION_KEYS)[number][];
  readonly sourceInputs: readonly CreatorSourcePrivateImportKey[];
} {
  switch (phase) {
    case "creator-upstream":
      return {
        required: [],
        deferred: CREATOR_EMITTED_DECLARATION_KEYS,
        sourceInputs: ["#hesperia-package-resources"],
      };
    case "creator-view":
      return {
        required: ["#creator-view-contract"],
        deferred: ["#creator-view"],
        sourceInputs: [],
      };
    case "creator-controller":
      return {
        required: CREATOR_EMITTED_DECLARATION_KEYS,
        deferred: [],
        sourceInputs: ["#hesperia-cli-main", "#hesperia-package-resources"],
      };
  }
}

function isSha256(value: string): boolean {
  return /^[0-9a-f]{64}$/i.test(value);
}

function assertSuppliedPin(
  pin: TextPin,
  expectedBytes: number,
  expectedSha256: string,
  label: string,
): void {
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0 || !isSha256(expectedSha256)) {
    throw new Error(`${label} has invalid byte-count or SHA-256 metadata`);
  }

  if (pin.bytes !== expectedBytes || pin.sha256 !== expectedSha256.toUpperCase()) {
    throw new Error(`${label} changed after its producer association was recorded`);
  }
}

interface VerifiedEmittedAssociation {
  readonly sourcePin: TextPin;
  readonly inputPin: TextPin;
  readonly declarationPin: TextPin;
  readonly sourcePath: string;
  readonly inputPath: string;
  readonly declarationPath: string;
  readonly producer: NonNullable<StagedPrivateTypeAliasProvenance["producer"]>;
}

async function verifyEmittedAssociation(
  packageRoot: string,
  inputPins: Map<string, TextPin>,
  association: StagedPrivateTypeEmittedDeclarationAssociation,
  manifestDistRelative: string,
  aliasKey: string,
): Promise<VerifiedEmittedAssociation> {
  const selectedTarget =
    aliasKey === "#creator-view" ? "creator-view.d.ts" : "creator-view-contract.d.ts";
  const selectedSource =
    aliasKey === "#creator-view" ? "creator-view.tsx" : "creator-view-contract.ts";

  if (manifestDistRelative !== selectedTarget) {
    throw new Error(
      `Creator manifest target for ${aliasKey} is not the selected common declaration path`,
    );
  }

  const canonicalPackageRoot = await realpath(packageRoot);
  const canonicalSourceRoot = await realpath(resolve(packageRoot, "src"));
  const stageRoot = await realpath(resolve(packageRoot, association.producerStageRoot));
  const producerConfigPath = await realpath(resolve(packageRoot, association.producerConfigPath));
  const producerOutputRoot = await realpath(resolve(packageRoot, association.producerOutputRoot));
  const producerStageInfo = await stat(stageRoot);
  const producerOutputInfo = await stat(producerOutputRoot);

  if (!producerStageInfo.isDirectory() || !producerOutputInfo.isDirectory()) {
    throw new Error(
      `Creator declaration association for ${aliasKey} has a non-directory stage or output root`,
    );
  }

  if (
    !isInside(canonicalPackageRoot, stageRoot) ||
    !samePath(dirname(stageRoot), canonicalPackageRoot) ||
    !basename(stageRoot).startsWith(".hesperia-profile-stage-") ||
    samePath(stageRoot, canonicalSourceRoot) ||
    isInside(canonicalSourceRoot, stageRoot) ||
    samePath(producerOutputRoot, canonicalSourceRoot) ||
    isInside(canonicalSourceRoot, producerOutputRoot) ||
    (!samePath(stageRoot, producerOutputRoot) && !isInside(stageRoot, producerOutputRoot))
  ) {
    throw new Error(
      `Creator declaration association for ${aliasKey} places output outside its owned stage`,
    );
  }

  if (
    !isInside(canonicalPackageRoot, producerConfigPath) &&
    !isInside(stageRoot, producerConfigPath)
  ) {
    throw new Error(`Creator producer config for ${aliasKey} is outside its package or stage`);
  }

  if (
    isInside(canonicalSourceRoot, producerConfigPath) &&
    !isInside(stageRoot, producerConfigPath)
  ) {
    throw new Error(`Creator producer config for ${aliasKey} is inside the authored source tree`);
  }

  const producerConfigChain = await captureConfigChain(producerConfigPath);

  for (const configPin of producerConfigChain) addInputPin(inputPins, configPin);

  const producerConfigPin = producerConfigChain.find((pin) =>
    samePath(pin.path, producerConfigPath),
  );

  if (producerConfigPin === undefined) {
    throw new Error(`Creator producer config chain does not contain ${producerConfigPath}`);
  }

  assertSuppliedPin(
    producerConfigPin,
    association.producerConfigBytes,
    association.producerConfigSha256,
    `Creator producer config for ${aliasKey}`,
  );

  const producerParsed = await parseEffectiveConfig(
    producerConfigPath,
    packageRoot,
    inputPins,
    false,
  );
  const producerRootDir = resolveEffectiveDirectory(
    producerConfigChain,
    producerParsed.options.rootDir,
    "rootDir",
  );
  const producerOutDir = resolveEffectiveDirectory(
    producerConfigChain,
    producerParsed.options.outDir,
    "outDir",
  );
  const producerDeclarationDir = resolveEffectiveDirectory(
    producerConfigChain,
    producerParsed.options.declarationDir,
    "declarationDir",
  );

  if (producerRootDir === undefined || producerOutDir === undefined) {
    throw new Error(`Creator producer config for ${aliasKey} has no effective rootDir or outDir`);
  }

  if (producerParsed.options.declaration !== true || producerParsed.options.noEmit === true) {
    throw new Error(`Creator producer config for ${aliasKey} does not emit declarations`);
  }

  const effectiveProducerOutputRoot = producerDeclarationDir?.value ?? producerOutDir.value;

  if (!samePath(effectiveProducerOutputRoot, producerOutputRoot)) {
    throw new Error(
      `Creator producer output root for ${aliasKey} does not match its effective TSC config`,
    );
  }

  const producerSourcePath = await realpath(resolve(packageRoot, association.producerSourcePath));
  const expectedSourcePath = resolve(canonicalSourceRoot, selectedSource);

  if (
    !isInside(canonicalSourceRoot, producerSourcePath) ||
    !samePath(producerSourcePath, expectedSourcePath)
  ) {
    throw new Error(
      `Creator authored source for ${aliasKey} is outside the package source directory`,
    );
  }

  const sourcePin = await captureText(producerSourcePath);

  assertSuppliedPin(
    sourcePin,
    association.producerSourceBytes,
    association.producerSourceSha256,
    `Creator producer source for ${aliasKey}`,
  );

  const producerInputPath = await realpath(resolve(packageRoot, association.producerInputPath));

  if (
    !isInside(canonicalPackageRoot, producerInputPath) &&
    !isInside(stageRoot, producerInputPath)
  ) {
    throw new Error(`Creator producer input for ${aliasKey} is outside its package or stage`);
  }

  if (!producerParsed.programFiles.some((fileName) => samePath(fileName, producerInputPath))) {
    throw new Error(
      `Creator producer input for ${aliasKey} is absent from its actual TypeScript program`,
    );
  }

  if (
    (aliasKey === "#creator-view-contract" && !samePath(producerInputPath, producerSourcePath)) ||
    (aliasKey === "#creator-view" && extname(producerInputPath).toLowerCase() !== ".js")
  ) {
    throw new Error(
      `Creator producer input for ${aliasKey} does not match the selected declaration pipeline`,
    );
  }

  const inputPin = await captureText(producerInputPath);

  assertSuppliedPin(
    inputPin,
    association.producerInputBytes,
    association.producerInputSha256,
    `Creator producer input for ${aliasKey}`,
  );

  const declarationPath = await realpath(resolve(packageRoot, association.stagedDeclarationPath));
  const expectedDeclarationPath = resolve(producerOutputRoot, manifestDistRelative);

  if (
    !samePath(declarationPath, expectedDeclarationPath) ||
    !samePath(declarationPath, resolve(packageRoot, association.stagedDeclarationPath)) ||
    !isInside(producerOutputRoot, declarationPath)
  ) {
    throw new Error(
      `Creator staged declaration for ${aliasKey} does not match its manifest output path`,
    );
  }

  const emittedFromInput = declarationForInput(
    producerInputPath,
    producerRootDir.value,
    effectiveProducerOutputRoot,
    producerParsed.options.allowJs === true,
  );

  if (emittedFromInput === undefined || !samePath(emittedFromInput, declarationPath)) {
    throw new Error(
      `Creator producer input for ${aliasKey} does not emit its associated declaration`,
    );
  }

  const declarationInfo = await stat(declarationPath);

  if (!declarationInfo.isFile()) {
    throw new Error(`Creator emitted declaration for ${aliasKey} is not a regular file`);
  }

  const declarationPin = await captureText(declarationPath);

  assertSuppliedPin(
    declarationPin,
    association.declarationBytes,
    association.declarationSha256,
    `Creator emitted declaration for ${aliasKey}`,
  );

  addInputPin(inputPins, sourcePin);
  addInputPin(inputPins, inputPin);
  addInputPin(inputPins, declarationPin);

  return {
    sourcePin,
    inputPin,
    declarationPin,
    sourcePath: producerSourcePath,
    inputPath: producerInputPath,
    declarationPath,
    producer: {
      stageRoot,
      configPath: producerConfigPath,
      configChain: producerConfigChain,
      rootDir: producerRootDir.value,
      outDir: producerOutDir.value,
      declarationDir: producerDeclarationDir?.value,
      inputPath: producerInputPath,
      inputBytes: inputPin.bytes,
      inputSha256: inputPin.sha256,
      outputRoot: producerOutputRoot,
    },
  };
}

/**
 * Prepare one temporary TypeScript config for manifest-backed package-private type aliases.
 *
 * The generated config extends the actual package build config. Existing path targets are
 * rebased to their original effective locations before the selected aliases are added.
 */
export async function prepareStagedPrivateTypeConfig(options: {
  readonly packageRoot: string;
  readonly buildConfigPath: string;
  readonly generatedConfigPath: string;
  readonly creatorPhase?: StagedPrivateTypeCreatorPhase;
  readonly emittedDeclarationAssociations?: readonly StagedPrivateTypeEmittedDeclarationAssociation[];
}): Promise<PreparedStagedPrivateTypeConfig> {
  const packageRoot = await realpath(resolve(options.packageRoot));
  const manifestPath = await realpath(resolve(packageRoot, "package.json"));
  const manifestPin = await captureText(manifestPath);
  const parsedManifest: unknown = JSON.parse(manifestPin.text);

  if (!isRecord(parsedManifest) || typeof parsedManifest.name !== "string") {
    throw new Error(`Package manifest ${manifestPath} must declare its package name`);
  }

  const imports = parsedManifest.imports;

  if (imports !== undefined && !isRecord(imports)) {
    throw new Error(`Package manifest ${manifestPath} has an invalid imports map`);
  }

  if (options.creatorPhase !== undefined && parsedManifest.name !== "create-hesperia") {
    throw new Error(
      `Creator phase ${options.creatorPhase} is only valid for package create-hesperia`,
    );
  }

  const emittedAssociations = new Map<string, StagedPrivateTypeEmittedDeclarationAssociation>();

  for (const association of options.emittedDeclarationAssociations ?? []) {
    if (!isCreatorEmittedDeclarationKey(association.key)) {
      throw new Error(
        `Emitted declaration association key ${association.key} is not selected for Creator`,
      );
    }

    if (emittedAssociations.has(association.key)) {
      throw new Error(`Duplicate emitted declaration association for ${association.key}`);
    }

    emittedAssociations.set(association.key, association);
  }

  const phasePlan =
    options.creatorPhase === undefined
      ? undefined
      : expectedCreatorPrivateTypePlan(options.creatorPhase);

  if (
    parsedManifest.name === "create-hesperia" &&
    options.creatorPhase === undefined &&
    CREATOR_EMITTED_DECLARATION_KEYS.some((key) => Object.hasOwn(imports ?? {}, key))
  ) {
    throw new Error("Package create-hesperia must select an explicit Creator declaration phase");
  }

  if (phasePlan === undefined && emittedAssociations.size > 0) {
    throw new Error("Emitted declaration associations require a selected Creator phase");
  }

  for (const key of emittedAssociations.keys()) {
    if (!phasePlan?.required.includes(key as (typeof CREATOR_EMITTED_DECLARATION_KEYS)[number])) {
      throw new Error(
        `Creator phase ${options.creatorPhase} does not consume emitted declaration ${key}`,
      );
    }
  }

  for (const key of phasePlan?.required ?? []) {
    if (!emittedAssociations.has(key)) {
      throw new Error(
        `Creator phase ${options.creatorPhase} requires a completed emitted declaration for ${key}`,
      );
    }
  }

  if (phasePlan !== undefined && parsedManifest.name === "create-hesperia") {
    for (const key of CREATOR_EMITTED_DECLARATION_KEYS) {
      if (!Object.hasOwn(imports ?? {}, key)) {
        throw new Error(
          `Creator manifest ${manifestPath} is missing selected private import ${key}`,
        );
      }
    }
  }

  const aliases: AliasTargets[] = [];

  for (const [key, value] of Object.entries(imports ?? {}).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  )) {
    if (!key.startsWith("#") || key.length < 2) {
      throw new Error(`Package manifest ${manifestPath} has invalid private import key ${key}`);
    }

    const targets = collectAliasTargets(key, value);

    if (
      key.includes("*") &&
      (targets.typeTargets.length > 0 || targets.runtimeTargets.length > 0)
    ) {
      throw new Error(
        `Wildcard private import ${key} is not admitted by staged private type mapping`,
      );
    }

    if (targets.typeTargets.length === 0) {
      if (targets.runtimeTargets.length > 0) {
        throw new Error(`Private import ${key} has runtime targets but no common types target`);
      }

      continue;
    }

    if (phasePlan !== undefined) {
      if (!isCreatorEmittedDeclarationKey(key) && !isCreatorSourcePrivateImportKey(key)) {
        throw new Error(
          "Creator phase " +
            options.creatorPhase +
            " has no phase-owned private type binding for " +
            key,
        );
      }

      if (isCreatorSourcePrivateImportKey(key) && !phasePlan.sourceInputs.includes(key)) continue;
    }

    aliases.push(targets);
  }

  const inputPins = new Map<string, TextPin>();

  addInputPin(inputPins, manifestPin);

  const provenanceBase = {
    version: 1 as const,
    creatorPhase: options.creatorPhase,
    manifest: manifestPin,
  };

  const deferredEmittedDeclarations: StagedPrivateTypeConfigProvenance["deferredEmittedDeclarations"] =
    (phasePlan?.deferred ?? []).map((key) => {
      const value = (imports as JsonRecord)[key];
      const targets = collectAliasTargets(key, value);
      const declarationTargets = [...new Set(targets.typeTargets.map((target) => target.target))];

      if (declarationTargets.length !== 1) {
        throw new Error(
          `Deferred private import ${key} does not have one common declaration target`,
        );
      }

      return {
        key,
        declarationTarget: declarationTargets[0]!,
        deferredByPhase: options.creatorPhase!,
        requiredByPhase:
          key === "#creator-view" ? ("creator-controller" as const) : ("creator-view" as const),
      };
    });

  const buildConfigPath = await realpath(resolve(packageRoot, options.buildConfigPath));
  const packageName = parsedManifest.name;
  const parsed = await parseEffectiveConfig(
    buildConfigPath,
    packageRoot,
    inputPins,
    false,
    false,
    packageName,
  );
  const exports = parsedManifest.exports;

  for (const request of [...parsed.referencedSelfRequests].sort()) {
    if (request.includes("*")) {
      throw new Error(`Package self import request ${request} contains an unsupported wildcard`);
    }

    const exportKey = packageExportKey(packageName, request);

    if (exportKey === undefined) continue;

    const exportValue = manifestExportValue(exports, exportKey, request);

    if (exportValue === undefined) continue;

    const subject = `Package self export request ${request}`;
    const targets = collectAliasTargets(request, exportValue, subject);

    if (targets.typeTargets.length === 0) {
      throw new Error(`${subject} has no common manifest types target`);
    }

    aliases.push(targets);
  }

  for (const key of phasePlan?.sourceInputs ?? []) {
    if (!aliases.some((alias) => alias.key === key)) {
      throw new Error(
        "Creator phase " + options.creatorPhase + " has no common manifest types target for " + key,
      );
    }
  }

  for (const key of phasePlan?.required ?? []) {
    if (!aliases.some((alias) => alias.key === key)) {
      throw new Error(
        `Creator phase ${options.creatorPhase} has no common manifest types target for ${key}`,
      );
    }
  }

  if (aliases.length === 0) {
    return {
      configPath: resolve(packageRoot, options.buildConfigPath),
      selectedAliases: [],
      provenance: {
        ...provenanceBase,
        deferredEmittedDeclarations,
        configChain: [],
        effectivePaths: [],
        effectiveRootDir: undefined,
        effectiveOutDir: undefined,
        effectiveDeclarationDir: undefined,
        compilerInputs: [],
        programFiles: [],
        aliases: [],
        inputs: [...inputPins.values()].map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })),
      },
      async dispose() {},
    };
  }

  const generatedConfigPath = resolve(packageRoot, options.generatedConfigPath);

  if (samePath(buildConfigPath, generatedConfigPath)) {
    throw new Error(
      "Generated staged private type config must not overwrite the package build config",
    );
  }

  const generatedConfigParent = await realpath(dirname(generatedConfigPath));

  if (!isInside(packageRoot, generatedConfigParent)) {
    throw new Error(
      `Generated staged private type config escapes package root: ${generatedConfigPath}`,
    );
  }

  try {
    const sourceRoot = await realpath(join(packageRoot, "src"));

    if (
      samePath(generatedConfigParent, sourceRoot) ||
      isInside(sourceRoot, generatedConfigParent)
    ) {
      throw new Error(
        `Generated staged private type config is inside authored sources: ${generatedConfigPath}`,
      );
    }
  } catch (error) {
    if (!isRecord(error) || error.code !== "ENOENT") throw error;
  }

  const configChain = await captureConfigChain(buildConfigPath);

  for (const configPin of configChain) addInputPin(inputPins, configPin);

  const rootDir = resolveEffectiveDirectory(configChain, parsed.options.rootDir, "rootDir");
  const outDir = resolveEffectiveDirectory(configChain, parsed.options.outDir, "outDir");
  const declarationDir = resolveEffectiveDirectory(
    configChain,
    parsed.options.declarationDir,
    "declarationDir",
  );
  const baseUrl = resolveEffectiveDirectory(configChain, parsed.options.baseUrl, "baseUrl");

  if (rootDir === undefined || outDir === undefined) {
    throw new Error(
      `Package ${parsedManifest.name} must declare effective rootDir and outDir for private type mapping`,
    );
  }

  if (parsed.options.declaration !== true || parsed.options.noEmit === true) {
    throw new Error(
      `Package ${parsedManifest.name} does not emit declarations from its normal build config`,
    );
  }

  const declarationRoot = declarationDir?.value ?? outDir.value;

  const existingMappings = effectivePathMappings(
    configChain,
    parsed.options.paths,
    parsed.options.pathsBasePath,
    baseUrl,
  );
  const generatedPaths: Record<string, string[]> = { ...existingMappings.generated };
  const selectedAliases: StagedPrivateTypeAlias[] = [];
  const aliasProvenance: StagedPrivateTypeAliasProvenance[] = [];
  const canonicalPackageRoot = await realpath(packageRoot);
  const canonicalDistRoot = resolve(canonicalPackageRoot, "dist");

  try {
    const canonicalDist = await realpath(canonicalDistRoot);

    if (!isInside(canonicalPackageRoot, canonicalDist)) {
      throw new Error(`Package ${packageName} dist directory resolves outside its package root`);
    }
  } catch (error) {
    if (!isRecord(error) || error.code !== "ENOENT") throw error;
  }

  for (const alias of aliases) {
    const aliasLabel = alias.subject === `Private import ${alias.key}` ? alias.key : alias.subject;
    const distinctTypeTargets = [...new Set(alias.typeTargets.map((entry) => entry.target))];

    if (distinctTypeTargets.length !== 1) {
      throw new Error(`${alias.subject} does not have one common declaration target`);
    }

    const declarationTarget = distinctTypeTargets[0]!;
    const manifestDeclarationPath = packageTargetPath(
      packageRoot,
      declarationTarget,
      `Types target for ${aliasLabel}`,
    );

    if (!/\.d\.(?:ts|mts|cts)$/i.test(declarationTarget)) {
      throw new Error(
        `Types target for ${aliasLabel} is not an explicit declaration file: ${declarationTarget}`,
      );
    }

    const manifestDistRelative = relative(canonicalDistRoot, manifestDeclarationPath);

    if (
      manifestDistRelative === ".." ||
      manifestDistRelative.startsWith(`..${sep}`) ||
      isAbsolute(manifestDistRelative)
    ) {
      throw new Error(`Types target ${declarationTarget} for ${aliasLabel} escapes package dist`);
    }

    const consumerStagedDeclarationPath = resolve(declarationRoot, manifestDistRelative);

    for (const target of alias.runtimeTargets) {
      packageTargetPath(packageRoot, target.target, `Runtime target for ${aliasLabel}`);
    }

    if (competingPathKey(generatedPaths, alias.key) !== undefined) {
      const conflictTarget =
        alias.subject === `Private import ${alias.key}`
          ? `manifest private import ${alias.key}`
          : alias.subject;

      throw new Error(`Existing TypeScript paths mapping competes with ${conflictTarget}`);
    }

    if (isCreatorEmittedDeclarationKey(alias.key)) {
      if (phasePlan?.deferred.includes(alias.key)) continue;

      const association = emittedAssociations.get(alias.key);

      if (association === undefined || !phasePlan?.required.includes(alias.key)) {
        throw new Error(
          `Creator phase ${options.creatorPhase} has no selected completed declaration for ${alias.key}`,
        );
      }

      if (association.declarationTarget !== declarationTarget) {
        throw new Error(
          `Creator declaration association for ${alias.key} does not match manifest target ${declarationTarget}`,
        );
      }

      const verified = await verifyEmittedAssociation(
        packageRoot,
        inputPins,
        association,
        manifestDistRelative,
        alias.key,
      );

      selectedAliases.push({ key: alias.key, sourcePath: verified.sourcePath, declarationTarget });
      aliasProvenance.push({
        key: alias.key,
        binding: "emitted-declaration",
        sourcePath: verified.sourcePath,
        sourceText: verified.sourcePin.text,
        sourceBytes: verified.sourcePin.bytes,
        sourceSha256: verified.sourcePin.sha256,
        declarationTarget,
        declarationPath: verified.declarationPath,
        declarationBytes: verified.declarationPin.bytes,
        declarationSha256: verified.declarationPin.sha256,
        runtimeTargets: alias.runtimeTargets,
        typeTargets: alias.typeTargets,
        producer: verified.producer,
      });
      generatedPaths[alias.key] = [verified.declarationPath];

      continue;
    }

    if (!isInside(declarationRoot, consumerStagedDeclarationPath)) {
      throw new Error(
        `Types target ${declarationTarget} for ${aliasLabel} is outside the effective declaration output directory`,
      );
    }

    const candidates = parsed.fileNames
      .map((fileName) => resolve(fileName))
      .filter((fileName) => {
        const emittedDeclaration = declarationForInput(
          fileName,
          rootDir.value,
          declarationRoot,
          parsed.options.allowJs === true,
        );

        return (
          emittedDeclaration !== undefined &&
          samePath(emittedDeclaration, consumerStagedDeclarationPath)
        );
      });

    if (candidates.length !== 1) {
      throw new Error(
        `${alias.subject} must map to exactly one configured source for ${declarationTarget}; ` +
          `found ${candidates.length}`,
      );
    }

    const sourcePath = await realpath(candidates[0]!);

    if (!isInside(canonicalPackageRoot, sourcePath) || !isInside(rootDir.value, sourcePath)) {
      throw new Error(`${alias.subject} source escapes the package root or effective rootDir`);
    }

    const sourcePin = await captureText(sourcePath);

    addInputPin(inputPins, sourcePin);

    selectedAliases.push({ key: alias.key, sourcePath, declarationTarget });
    aliasProvenance.push({
      key: alias.key,
      binding: "source-input",
      sourcePath,
      sourceText: sourcePin.text,
      sourceBytes: sourcePin.bytes,
      sourceSha256: sourcePin.sha256,
      declarationTarget,
      declarationPath: consumerStagedDeclarationPath,
      runtimeTargets: alias.runtimeTargets,
      typeTargets: alias.typeTargets,
    });
    generatedPaths[alias.key] = [sourcePath];
  }

  const configContents =
    JSON.stringify(
      {
        extends: buildConfigPath,
        compilerOptions: {
          paths: generatedPaths,
        },
      },
      null,
      2,
    ) + "\n";
  const generatedConfigHandle = await open(generatedConfigPath, "wx");

  try {
    await generatedConfigHandle.writeFile(configContents, "utf8");
    await generatedConfigHandle.close();
  } catch (error) {
    await generatedConfigHandle.close().catch(() => undefined);
    await unlink(generatedConfigPath).catch(() => undefined);
    throw error;
  }

  let mappedParsed: ParsedNativeConfig;

  try {
    mappedParsed = await parseEffectiveConfig(
      generatedConfigPath,
      packageRoot,
      inputPins,
      true,
      true,
      packageName,
    );

    if (!hasSamePathMappings(mappedParsed.options.paths, generatedPaths)) {
      throw new Error("Native TypeScript did not retain the selected staged private type mappings");
    }

    const mappedRootDir = resolveEffectiveDirectory(
      configChain,
      mappedParsed.options.rootDir,
      "rootDir",
    );
    const mappedOutDir = resolveEffectiveDirectory(
      configChain,
      mappedParsed.options.outDir,
      "outDir",
    );
    const mappedDeclarationDir = resolveEffectiveDirectory(
      configChain,
      mappedParsed.options.declarationDir,
      "declarationDir",
    );
    const mappedBaseUrl = resolveEffectiveDirectory(
      configChain,
      mappedParsed.options.baseUrl,
      "baseUrl",
    );

    if (
      mappedRootDir === undefined ||
      mappedOutDir === undefined ||
      !samePath(mappedRootDir.value, rootDir.value) ||
      !samePath(mappedOutDir.value, outDir.value) ||
      (mappedDeclarationDir?.value === undefined) !== (declarationDir?.value === undefined) ||
      (mappedDeclarationDir !== undefined &&
        declarationDir !== undefined &&
        !samePath(mappedDeclarationDir.value, declarationDir.value)) ||
      (mappedBaseUrl?.value === undefined) !== (baseUrl?.value === undefined) ||
      (mappedBaseUrl !== undefined &&
        baseUrl !== undefined &&
        !samePath(mappedBaseUrl.value, baseUrl.value))
    ) {
      throw new Error(
        "Generated TypeScript config changed the package build's effective directory options",
      );
    }

    if (
      mappedParsed.options.declaration !== true ||
      mappedParsed.options.noEmit === true ||
      !sameStringArray([...mappedParsed.fileNames].sort(), [...parsed.fileNames].sort())
    ) {
      throw new Error(
        "Generated TypeScript config changed declaration emission or configured source inputs",
      );
    }

    if (
      mappedParsed.referencedSelfRequests.size !== parsed.referencedSelfRequests.size ||
      [...parsed.referencedSelfRequests].some(
        (request) => !mappedParsed.referencedSelfRequests.has(request),
      )
    ) {
      throw new Error(
        "Generated TypeScript config changed configured package self-import requests",
      );
    }

    for (const key of phasePlan?.deferred ?? []) {
      if (mappedParsed.referencedCreatorKeys.has(key)) {
        throw new Error(
          `Creator phase ${options.creatorPhase} references ${key} before its completed common declaration is available`,
        );
      }
    }
  } catch (error) {
    await unlink(generatedConfigPath).catch(() => undefined);
    throw error;
  }

  const disposed = { value: false };

  return {
    configPath: generatedConfigPath,
    selectedAliases,
    provenance: {
      ...provenanceBase,
      deferredEmittedDeclarations,
      configChain,
      effectivePaths: existingMappings.provenance,
      effectiveRootDir: rootDir.value,
      effectiveOutDir: outDir.value,
      effectiveDeclarationDir: declarationDir?.value,
      compilerInputs: [...mappedParsed.fileNames].sort(),
      programFiles: [...mappedParsed.programFiles],
      aliases: aliasProvenance,
      inputs: [...inputPins.values()]
        .sort((left, right) => left.path.localeCompare(right.path))
        .map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })),
    },
    async dispose() {
      if (disposed.value) return;

      disposed.value = true;

      try {
        await unlink(generatedConfigPath);
      } catch (error) {
        if (!isRecord(error) || error.code !== "ENOENT") throw error;
      }
    },
  };
}
