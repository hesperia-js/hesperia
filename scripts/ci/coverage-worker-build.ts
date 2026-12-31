import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import remapping, { type EncodedSourceMap } from "@jridgewell/remapping";
import {
  decodedMappings,
  encodedMappings,
  TraceMap,
  type SourceMapSegment,
} from "@jridgewell/trace-mapping";
import { parseSync } from "oxc-parser";
import { specializeAssertions } from "../assertion-specialization.ts";
import { projectProfileJavaScript } from "../build-profiles.ts";
import {
  seedCoverageSources,
  type CoverageFile,
  type CoveragePopulation,
  type PreparedCoverageSource,
  type SourceMapData,
} from "./coverage-collector.ts";

const defaultCoveragePackages = ["tooling", "compiler", "hosting"] as const;

export const elysiaWorkerCoveragePackages = [...defaultCoveragePackages, "elysia"] as const;
const coveragePackages = [...elysiaWorkerCoveragePackages, "hesperia", "language-server"] as const;
const editorProfilePackages = ["language-server", "tooling", "compiler", "hosting", "hesperia"];
const browserProfilePackages = [...defaultCoveragePackages, "hesperia"] as const;

export interface WorkerCoverageOutput {
  readonly originalPath: string;
  readonly compiledPath: string;
}

export interface CreatorCoverageOutput extends WorkerCoverageOutput {
  readonly originalRealPath: string;
  readonly originalSha256: string;
  readonly originalMapRealPath: string;
  readonly originalMapSha256: string;
  readonly compiledRealPath: string;
  readonly compiledSha256: string;
  readonly compiledMapRealPath: string;
  readonly compiledMapSha256: string;
}

export interface WorkerCoverageSourceOutput {
  readonly originalPath: string;
  readonly preparedPath: string;
}

export interface WorkerCoverageBuildSubstitution {
  readonly originalPath: string;
  readonly path: string;
  readonly realPath: string;
  readonly compiledPath?: string;
}

export interface WorkerCoverageBuildRecord {
  readonly kind: "fixture" | "project" | "route-guard";
  readonly entrypoints: readonly string[];
  readonly substitutions: readonly WorkerCoverageBuildSubstitution[];
}

export interface WorkerCoverageFixtureBuildOptions<T> {
  readonly buildDirectory: string;
  readonly repoPath: string;
  readonly packageNames: readonly string[];
  readonly outputs: readonly WorkerCoverageOutput[];
  readonly expectedEntrypoints: readonly (readonly string[])[];
  readonly expectedRouteGuard?: { readonly root: string; readonly entrypoint: string };
  readonly requiredSourcePaths: readonly string[];
  readonly build: () => Promise<T>;
}

function canonicalPath(path: string): string {
  const absolute = resolve(path);

  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

function coverageCompilerEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...process.env };

  delete environment.BUN_OPTIONS;
  delete environment.NODE_OPTIONS;

  for (const key of Object.keys(environment)) {
    if (
      key.startsWith("HESPERIA_COVERAGE_") ||
      key.startsWith("HESPERIA_BROWSER_COVERAGE_") ||
      key.startsWith("HESPERIA_EDITOR_COVERAGE_")
    ) {
      delete environment[key];
    }
  }

  return environment;
}

function filesBelow(directory: string, extension: string, requirePhysical = false): string[] {
  if (!existsSync(directory)) return [];

  const files: string[] = [];

  const visit = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);

      if (
        requirePhysical &&
        ((!entry.isDirectory() && !entry.isFile()) ||
          canonicalPath(realpathSync(path)) !== canonicalPath(path))
      ) {
        throw new Error(`Coverage profile inventory contains a non-physical path: ${path}`);
      }

      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && path.endsWith(extension)) files.push(path);
    }
  };

  visit(directory);

  return files.sort();
}

const toolingCommonJavaScript = new Set([
  "cli.js",
  "cli-child.js",
  "cli-startup.js",
  "cli-arguments.js",
]);

function readPairedRuntimeMap(
  javaScriptPath: string,
  code: string,
  mapBytes?: Uint8Array,
): EncodedSourceMap {
  const mapPath = `${javaScriptPath}.map`;
  const map = JSON.parse(
    mapBytes === undefined ? readFileSync(mapPath, "utf8") : Buffer.from(mapBytes).toString("utf8"),
  ) as EncodedSourceMap;

  if (
    !code.trimEnd().endsWith(`\n//# sourceMappingURL=${basename(mapPath)}`) ||
    map?.version !== 3 ||
    typeof map.file !== "string" ||
    new URL(map.file, pathToFileURL(mapPath)).href !== pathToFileURL(javaScriptPath).href ||
    !Array.isArray(map.sources) ||
    map.sources.length !== 1 ||
    typeof map.sources[0] !== "string" ||
    !Array.isArray(map.sourcesContent) ||
    map.sourcesContent.length !== 1 ||
    typeof map.sourcesContent[0] !== "string" ||
    !Array.isArray(map.names) ||
    typeof map.mappings !== "string"
  ) {
    throw new Error(`Native worker coverage has an unpaired JavaScript map: ${mapPath}`);
  }

  decodedMappings(new TraceMap(map, pathToFileURL(mapPath).href));

  return map;
}

function privateDeclarationName(packageName: string): string | undefined {
  if (packageName === "hosting") return "render-comparison.native.d.ts";
  if (packageName === "elysia") return "package-resources.d.ts";

  return undefined;
}

interface CoveragePrivateInputs {
  readonly manifestPath: string;
  readonly manifestBytes: Buffer;
  readonly stagedManifest: string;
  readonly declarationPath: string;
  readonly declarationBytes: Buffer;
  readonly stagedDeclaration: string;
}

function assertCoveragePrivateInputs(inputs: CoveragePrivateInputs): void {
  if (
    !readFileSync(inputs.manifestPath).equals(inputs.manifestBytes) ||
    !readFileSync(inputs.stagedManifest).equals(inputs.manifestBytes) ||
    !readFileSync(inputs.declarationPath).equals(inputs.declarationBytes) ||
    !readFileSync(inputs.stagedDeclaration).equals(inputs.declarationBytes)
  ) {
    throw new Error("Coverage worker changed its private import inputs");
  }
}

function uniqueExactSegment(line: readonly SourceMapSegment[], column: number) {
  let start = 0;
  let end = line.length;

  while (start < end) {
    const middle = (start + end) >>> 1;

    if (line[middle]![0] < column) start = middle + 1;
    else end = middle;
  }

  const exact = line[start];

  return exact?.[0] === column && line[start + 1]?.[0] !== column ? exact : undefined;
}

function retainExactCoverageSegments(
  composed: EncodedSourceMap,
  emitted: EncodedSourceMap,
  cooked: TraceMap,
): EncodedSourceMap {
  const composedLines = decodedMappings(new TraceMap(composed));
  const cookedLines = decodedMappings(cooked);
  const emittedLines = decodedMappings(new TraceMap(emitted));
  let changed = false;
  const mappings = composedLines.map((line, index) => {
    const emittedLine = emittedLines[index];

    if (!emittedLine || line.length === 0) return line;

    const retained: SourceMapSegment[] = [];
    let next = 0;

    for (const [i, segment] of emittedLine.entries()) {
      const [column] = segment;

      while (next < line.length && line[next]![0] < column) retained.push(line[next++]!);

      const previous = line[next - 1];

      if (
        line[next]?.[0] === column ||
        emittedLine[i - 1]?.[0] === column ||
        emittedLine[i + 1]?.[0] === column ||
        segment.length === 1 ||
        segment[1] !== 0 ||
        !previous ||
        previous.length === 1 ||
        previous[1] !== 0
      ) {
        continue;
      }

      const target = uniqueExactSegment(cookedLines[segment[2]] ?? [], segment[3]);

      if (!target || target.length === 1 || target[1] !== 0) continue;

      const name =
        target.length === 5
          ? cooked.names[target[4]]
          : segment.length === 5
            ? emitted.names[segment[4]]
            : undefined;

      // Reinsert only a redundant row at an exact two-hop boundary. Keep the
      // active composed row's source, coordinates and name, including no name.
      if (
        previous[2] === target[2] &&
        previous[3] === target[3] &&
        (previous.length === 5 ? composed.names[previous[4]] : undefined) === (name || undefined)
      ) {
        retained.push(
          previous.length === 5
            ? [column, previous[1], previous[2], previous[3], previous[4]]
            : [column, previous[1], previous[2], previous[3]],
        );
        changed = true;
      }
    }

    return [...retained, ...line.slice(next)];
  });

  return changed
    ? { ...composed, mappings: encodedMappings(new TraceMap({ ...composed, mappings })) }
    : composed;
}

function composeCoverageRuntimeMap(
  item: PreparedCoverageSource,
  emittedMap: EncodedSourceMap,
  cooked: SourceMapData | undefined,
  cookedUrl: string,
  authoredUrl: string,
  authored: string | null | undefined,
  javaScript: string,
  preserveExactSegments = false,
): EncodedSourceMap {
  const inputMap = { ...emittedMap, sources: [cookedUrl], sourceRoot: undefined };
  let composed: EncodedSourceMap;
  let authoredTrace: TraceMap | undefined;

  if (cooked) {
    const authoredMap = {
      ...cooked,
      version: 3 as const,
      names: [...(cooked.names ?? [])],
      sources: [...cooked.sources],
      sourcesContent: [...(cooked.sourcesContent ?? [])],
      file: cookedUrl,
    };
    const result = remapping([inputMap, authoredMap], () => null);

    if (typeof result.mappings !== "string")
      throw new Error(
        `Native worker coverage remapping returned decoded mappings for ${javaScript}`,
      );

    composed = { ...result, mappings: result.mappings };
    if (preserveExactSegments) authoredTrace = new TraceMap(authoredMap, cookedUrl);
  } else {
    if (item.instrumentedCode !== authored) {
      throw new Error(`Native worker coverage lacks the cooked-to-authored map for ${item.path}`);
    }

    composed = { ...inputMap, sources: [authoredUrl] };
  }

  if (
    composed.sources.length !== 1 ||
    composed.sources[0] !== authoredUrl ||
    composed.sourcesContent?.length !== 1 ||
    composed.sourcesContent[0] !== authored
  ) {
    throw new Error(`Native worker coverage composed map lost its authored input: ${javaScript}`);
  }

  if (
    authoredTrace?.resolvedSources.length === 1 &&
    authoredTrace.resolvedSources[0] === authoredUrl &&
    authoredTrace.sourcesContent?.[0] === authored
  ) {
    return retainExactCoverageSegments(composed, inputMap, authoredTrace);
  }

  return composed;
}

function stageStockCoverageProfiles(options: {
  readonly packageName: string;
  readonly packagePath: string;
  readonly buildDirectory: string;
  readonly currentDist: string;
  readonly flatDirectory: string;
  readonly privateInputs: CoveragePrivateInputs | undefined;
  readonly outDirectory: string;
  readonly prepared: ReadonlyMap<string, PreparedCoverageSource>;
  readonly cookedSourceMaps: ReadonlyMap<string, SourceMapData>;
}): void {
  const { packageName, packagePath, buildDirectory, currentDist, flatDirectory, outDirectory } =
    options;

  if (canonicalPath(flatDirectory) === canonicalPath(outDirectory))
    throw new Error("Stock coverage requires a separate flat TypeScript output directory");

  const key = (directory: string, path: string) => relative(directory, path).split(sep).join("/");
  const stock = filesBelow(currentDist, "", true);
  const stockPaths = new Set(stock.map((path) => key(currentDist, path)));
  const flat = filesBelow(flatDirectory, "", true);
  const flatJavaScript = flat.filter((path) => path.endsWith(".js"));
  const flatPaths = new Set(flat.map((path) => key(flatDirectory, path)));
  const expectedDefault = [...stockPaths].filter(
    (path) => path.endsWith(".js") && !path.startsWith("development/"),
  );

  if (
    flatJavaScript.length === 0 ||
    flatJavaScript.length !== expectedDefault.length ||
    flat.length !== 2 * flatJavaScript.length ||
    expectedDefault.some((path) => !flatPaths.has(path) || !flatPaths.has(`${path}.map`))
  ) {
    throw new Error(
      `Stock coverage default inventory differs from the stock ${packageName} profile`,
    );
  }

  const projectedPaths = new Set<string>();
  const manifest = JSON.parse(readFileSync(join(packagePath, "package.json"), "utf8")) as {
    readonly name: string;
  };

  const expectedPackageName = packageName === "hesperia" ? packageName : `@hesperia/${packageName}`;

  if (manifest.name !== expectedPackageName)
    throw new Error(`Stock coverage package manifest changed its name: ${packagePath}`);

  for (const javaScript of flatJavaScript) {
    const relativePath = key(flatDirectory, javaScript);
    const stockDefault = join(currentDist, relativePath);
    const defaultMap = readPairedRuntimeMap(stockDefault, readFileSync(stockDefault, "utf8"));
    const stockTrace = new TraceMap(defaultMap, pathToFileURL(`${stockDefault}.map`).href);
    const authoredPath = fileURLToPath(stockTrace.resolvedSources[0]!);
    const item = options.prepared.get(canonicalPath(authoredPath));
    const authored = item?.sourceMap.sourcesContent?.[0];

    if (
      !item ||
      !item.relativePath.startsWith(`packages/${packageName}/src/`) ||
      authored !== readFileSync(item.path, "utf8") ||
      stockTrace.sourcesContent?.[0] !== authored
    ) {
      throw new Error(`Stock coverage stock output lost its authored source: ${stockDefault}`);
    }

    const bytes = readFileSync(javaScript);
    const emittedMap = readPairedRuntimeMap(javaScript, bytes.toString("utf8"));
    const emittedTrace = new TraceMap(emittedMap, pathToFileURL(`${javaScript}.map`).href);
    const cookedPath = join(buildDirectory, "src", relative(join(packagePath, "src"), item.path));
    const cookedUrl = pathToFileURL(cookedPath).href;

    if (
      canonicalPath(fileURLToPath(emittedTrace.resolvedSources[0]!)) !==
        canonicalPath(cookedPath) ||
      emittedTrace.sourcesContent?.[0] !== item.instrumentedCode ||
      readFileSync(cookedPath, "utf8") !== item.instrumentedCode
    ) {
      throw new Error(`Stock coverage emit lost its exact cooked source: ${javaScript}`);
    }

    const authoredUrl = pathToFileURL(item.path).href;
    const hasAssertionCoverage =
      packageName === "hesperia" &&
      (relativePath === "client.js" ||
        relativePath === "runtime/owner.js" ||
        relativePath === "runtime/dom.js");
    const sourceMap = composeCoverageRuntimeMap(
      item,
      emittedMap,
      options.cookedSourceMaps.get(item.relativePath),
      cookedUrl,
      authoredUrl,
      authored,
      javaScript,
      hasAssertionCoverage,
    );
    const projection = projectProfileJavaScript({
      packageName: manifest.name,
      relativePath,
      originalPath: javaScript,
      outputRoot: outDirectory,
      normalJavaScriptBytes: bytes,
      sourceMap: { ...sourceMap, file: basename(javaScript) },
      ...(packageName === "tooling" && relativePath === "project-worker-client.js"
        ? {
            workerLauncherCoverage: {
              code: item.instrumentedCode,
              statements: item.seed.statementMap,
            },
          }
        : {}),
      ...(packageName === "hesperia" && relativePath === "runtime/application.js"
        ? { coverage: { code: item.instrumentedCode, branches: item.seed.branchMap } }
        : {}),
      ...(hasAssertionCoverage ? { assertionCoverage: item } : {}),
    });

    for (const output of projection.development
      ? [projection.production, projection.development]
      : [projection.production]) {
      const profilePath = key(outDirectory, output.path);
      const original = join(currentDist, profilePath);

      if (
        projectedPaths.has(profilePath) ||
        !stockPaths.has(profilePath) ||
        !stockPaths.has(`${profilePath}.map`)
      ) {
        throw new Error(`Stock coverage projected an undeclared profile module: ${original}`);
      }

      const originalCode = readFileSync(original, "utf8");
      const originalMap = readPairedRuntimeMap(original, originalCode);
      const originalTrace = new TraceMap(originalMap, pathToFileURL(`${original}.map`).href);
      const projectedTrace = new TraceMap(output.map, pathToFileURL(`${output.path}.map`).href);

      if (
        originalTrace.resolvedSources[0] !== stockTrace.resolvedSources[0] ||
        originalTrace.sourcesContent?.[0] !== authored ||
        projectedTrace.resolvedSources.length !== 1 ||
        projectedTrace.resolvedSources[0] !== authoredUrl ||
        projectedTrace.sourcesContent?.[0] !== authored ||
        moduleSpecifierGraph(output.path, output.code, true) !==
          moduleSpecifierGraph(original, originalCode, true)
      ) {
        throw new Error(
          `Stock coverage changed stock profile provenance or module edges: ${original}`,
        );
      }

      projectedPaths.add(profilePath);
      projectedPaths.add(`${profilePath}.map`);

      mkdirSync(dirname(output.path), { recursive: true });
      writeFileSync(output.path, output.code);
      writeFileSync(`${output.path}.map`, JSON.stringify(output.map));
    }
  }

  for (const original of stock) {
    const path = key(currentDist, original);

    if (path.endsWith(".js") || path.endsWith(".js.map")) {
      if (!projectedPaths.has(path))
        throw new Error(`Stock coverage omitted a stock runtime output: ${original}`);

      continue;
    }

    const destination = join(outDirectory, path);
    const bytes = readFileSync(original);

    // The private declaration already participated in strict checking and emit.
    if (options.privateInputs && destination === options.privateInputs.stagedDeclaration) {
      assertCoveragePrivateInputs(options.privateInputs);
    } else {
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, bytes, { flag: "wx" });
    }

    if (!readFileSync(destination).equals(bytes))
      throw new Error(`Stock coverage changed a stock non-runtime output: ${original}`);
  }

  const assembled = filesBelow(outDirectory, "", true);

  if (
    assembled.length !== stockPaths.size ||
    assembled.some((path) => !stockPaths.has(key(outDirectory, path)))
  ) {
    throw new Error(
      `Stock coverage assembled inventory differs from the stock ${packageName} package`,
    );
  }
}

function stageNativeWorkerProfiles(options: {
  readonly packageName: string;
  readonly packagePath: string;
  readonly buildDirectory: string;
  readonly currentDist: string;
  readonly outDirectory: string;
  readonly prepared: ReadonlyMap<string, PreparedCoverageSource>;
  readonly cookedSourceMaps: ReadonlyMap<string, SourceMapData>;
  readonly privateInputs: CoveragePrivateInputs | undefined;
}): ReadonlySet<string> {
  const { packageName, packagePath, buildDirectory, currentDist, outDirectory } = options;
  const stock = filesBelow(currentDist, "", true);
  const emitted = filesBelow(outDirectory, "", true);
  const relativeTo = (root: string, path: string) => relative(root, path).split(sep).join("/");
  const stockPaths = new Set(stock.map((path) => relativeTo(currentDist, path)));
  const emittedPaths = new Set(emitted.map((path) => relativeTo(outDirectory, path)));
  const emittedJavaScript = emitted.filter((path) => path.endsWith(".js"));
  const stockJavaScript = stock.filter((path) => path.endsWith(".js"));
  const stockDefault = stockJavaScript
    .map((path) => relativeTo(currentDist, path))
    .filter((path) => !path.startsWith("development/"));
  const retained = new Set<string>();
  const authoredPairs = new Map<string, string>();
  const common = packageName === "tooling" ? toolingCommonJavaScript : new Set<string>();
  const privateInputs = options.privateInputs;
  const declaration = privateDeclarationName(packageName);
  const stagedManifest = join(buildDirectory, "package.json");
  const stockManifest = join(packagePath, "package.json");

  if (
    (declaration !== undefined) !== (privateInputs !== undefined) ||
    (privateInputs &&
      (!declaration ||
        privateInputs.stagedManifest !== stagedManifest ||
        privateInputs.manifestPath !== stockManifest ||
        privateInputs.stagedDeclaration !== join(outDirectory, declaration) ||
        privateInputs.declarationPath !== join(currentDist, declaration) ||
        !emittedPaths.has(declaration) ||
        !stockPaths.has(declaration)))
  ) {
    throw new Error("Native worker coverage has inconsistent private import inputs");
  }

  if (privateInputs) assertCoveragePrivateInputs(privateInputs);

  const compilerInputCount = privateInputs ? 1 : 0;

  if (
    emittedJavaScript.length === 0 ||
    emittedJavaScript.length !== stockDefault.length ||
    emitted.length !== 2 * emittedJavaScript.length + compilerInputCount ||
    stockDefault.some((path) => !emittedPaths.has(path) || !emittedPaths.has(`${path}.map`)) ||
    [...common].some((path) => !stockPaths.has(path))
  ) {
    throw new Error(
      `Native worker coverage default inventory differs from the stock ${packageName} profile`,
    );
  }

  for (const stockPath of stockJavaScript) {
    const relativePath = relativeTo(currentDist, stockPath);
    const development = relativePath.startsWith("development/");
    const defaultPath = development ? relativePath.slice("development/".length) : relativePath;
    const stockMap = readPairedRuntimeMap(stockPath, readFileSync(stockPath, "utf8"));
    const stockTrace = new TraceMap(stockMap, pathToFileURL(`${stockPath}.map`).href);
    const authoredPath = fileURLToPath(stockTrace.resolvedSources[0]!);
    const item = options.prepared.get(canonicalPath(authoredPath));
    const authored = item?.sourceMap.sourcesContent?.[0];
    const pairedSource = authoredPairs.get(defaultPath);

    if (
      !item ||
      !item.relativePath.startsWith(`packages/${packageName}/src/`) ||
      stockTrace.sourcesContent?.[0] !== authored ||
      authored !== readFileSync(item.path, "utf8") ||
      !emittedPaths.has(defaultPath) ||
      (pairedSource !== undefined && pairedSource !== item.path)
    ) {
      throw new Error(`Native worker coverage stock profile lost its authored pair: ${stockPath}`);
    }

    authoredPairs.set(defaultPath, item.path);

    if (development) {
      if (common.has(defaultPath) && defaultPath !== "cli-arguments.js") {
        throw new Error(
          `Native worker coverage found a development copy of a common-only file: ${stockPath}`,
        );
      }

      retained.add(relativePath);

      continue;
    }

    if (
      (!common.has(defaultPath) || defaultPath === "cli-arguments.js") &&
      !stockPaths.has(`development/${defaultPath}`)
    ) {
      throw new Error(
        `Native worker coverage default is missing its development pair: ${stockPath}`,
      );
    }

    const javaScript = join(outDirectory, defaultPath);
    const javaScriptMap = `${javaScript}.map`;
    const cookedPath = join(buildDirectory, "src", relative(join(packagePath, "src"), item.path));
    const bytes = readFileSync(javaScript);
    const code = bytes.toString("utf8");
    const emittedMap = readPairedRuntimeMap(javaScript, code);
    const emittedTrace = new TraceMap(emittedMap, pathToFileURL(javaScriptMap).href);
    const cookedUrl = pathToFileURL(cookedPath).href;
    const authoredUrl = pathToFileURL(item.path).href;

    if (
      canonicalPath(fileURLToPath(emittedTrace.resolvedSources[0]!)) !==
        canonicalPath(cookedPath) ||
      emittedTrace.sourcesContent?.[0] !== item.instrumentedCode ||
      readFileSync(cookedPath, "utf8") !== item.instrumentedCode
    ) {
      throw new Error(`Native worker coverage emit lost its exact cooked input: ${javaScript}`);
    }

    if (common.has(defaultPath)) {
      retained.add(relativePath);

      continue;
    }

    // A default that needs a semantic profile edit cannot use this direct coverage projection.
    const production = specializeAssertions({
      filename: stockPath,
      sourceBytes: bytes,
      sourceMap: emittedMap,
      originalJavaScriptUrl: pathToFileURL(javaScript).href,
      originalMapUrl: pathToFileURL(javaScriptMap).href,
      productionJavaScriptUrl: pathToFileURL(stockPath).href,
      productionMapUrl: pathToFileURL(`${stockPath}.map`).href,
      developmentJavaScriptUrl: pathToFileURL(join(currentDist, "development", defaultPath)).href,
      developmentMapUrl: pathToFileURL(join(currentDist, "development", `${defaultPath}.map`)).href,
    }).production;

    if (production.code !== code) {
      throw new Error(
        `Native worker coverage does not support the default profile edit for ${stockPath}`,
      );
    }

    const composed = composeCoverageRuntimeMap(
      item,
      emittedMap,
      options.cookedSourceMaps.get(item.relativePath),
      cookedUrl,
      authoredUrl,
      authored,
      javaScript,
    );

    writeFileSync(javaScriptMap, JSON.stringify({ ...composed, file: basename(javaScript) }));
  }

  for (const stockPath of stock) {
    const relativePath = relativeTo(currentDist, stockPath);
    const retainedJavaScript = relativePath.endsWith(".map")
      ? relativePath.slice(0, -".map".length)
      : relativePath;

    if (relativePath.endsWith(".js.map") && !stockPaths.has(retainedJavaScript)) {
      throw new Error(
        `Native worker coverage stock profile contains an unpaired map: ${stockPath}`,
      );
    }

    if (!emittedPaths.has(relativePath) || retained.has(retainedJavaScript)) {
      const target = join(outDirectory, relativePath);

      mkdirSync(dirname(target), { recursive: true });

      copyFileSync(stockPath, target);

      if (!readFileSync(target).equals(readFileSync(stockPath))) {
        throw new Error(
          `Native worker coverage failed to preserve a stock profile file: ${stockPath}`,
        );
      }
    }
  }

  const assembled = filesBelow(outDirectory, "", true);

  if (
    assembled.length !== stockPaths.size ||
    assembled.some((path) => !stockPaths.has(relativeTo(outDirectory, path)))
  ) {
    throw new Error(
      `Native worker coverage assembled inventory differs from the stock ${packageName} package`,
    );
  }

  if (!privateInputs) copyFileSync(stockManifest, stagedManifest);

  if (!readFileSync(stagedManifest).equals(readFileSync(stockManifest))) {
    throw new Error(`Native worker coverage changed the stock ${packageName} manifest`);
  }

  return retained;
}

function declarationShape(path: string, source: string): string {
  const parsed = parseSync(path, source, { lang: "ts", sourceType: "module" });

  if (parsed.errors.length > 0) {
    throw new Error(
      `Unable to parse emitted declaration ${path}: ${parsed.errors.map((error) => error.message).join("; ")}`,
    );
  }

  const isFunctionType = (value: unknown): boolean =>
    value !== null &&
    typeof value === "object" &&
    "type" in value &&
    value.type === "TSFunctionType";

  const stripPositions = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stripPositions);

    if (value === null || typeof value !== "object") return value;

    if (
      "type" in value &&
      value.type === "TSParenthesizedType" &&
      "typeAnnotation" in value &&
      isFunctionType(value.typeAnnotation)
    ) {
      return stripPositions(value.typeAnnotation);
    }

    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== "start" && key !== "end")
        .map(([key, item]) => [key, stripPositions(item)]),
    );
  };

  const directives = source
    .split(/\r?\n/u)
    .filter((line) => /^\s*\/\/\//u.test(line))
    .map((line) => line.trim());

  return JSON.stringify({
    syntax: stripPositions(parsed.program),
    directives,
  });
}

function stableModuleExpression(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableModuleExpression);
  if (value === null || typeof value !== "object") return value;

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "start" && key !== "end" && key !== "range" && key !== "raw")
      .map(([key, child]) => [key, stableModuleExpression(child)]),
  );
}

function moduleSpecifierGraph(
  path: string,
  source: string,
  compareStockExpressions = false,
): string {
  const parsed = parseSync(path, source, { lang: "js", sourceType: "module" });

  if (parsed.errors.length > 0) {
    throw new Error(
      `Unable to parse emitted module ${path}: ${parsed.errors.map((error) => error.message).join("; ")}`,
    );
  }

  const edges: { kind: string; source: string }[] = [];

  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry);

      return;
    }

    if (value === null || typeof value !== "object") return;

    const node = value as Record<string, unknown>;

    if (
      (node.type === "ImportDeclaration" ||
        node.type === "ExportNamedDeclaration" ||
        node.type === "ExportAllDeclaration") &&
      node.source !== null &&
      typeof node.source === "object"
    ) {
      const specifier = (node.source as Record<string, unknown>).value;

      if (typeof specifier !== "string") throw new Error(`Non-literal module specifier in ${path}`);

      edges.push({ kind: String(node.type), source: specifier });
    } else if (
      node.type === "ImportExpression" &&
      node.source !== null &&
      typeof node.source === "object"
    ) {
      const specifier = (node.source as Record<string, unknown>).value;

      if (typeof specifier !== "string" && !compareStockExpressions)
        throw new Error(`Non-literal dynamic import in ${path}`);

      edges.push({
        kind: "ImportExpression",
        source: compareStockExpressions
          ? JSON.stringify(stableModuleExpression(node))
          : String(specifier),
      });
    }

    for (const [key, child] of Object.entries(node)) {
      if (key !== "parent" && key !== "comments" && key !== "tokens") visit(child);
    }
  };

  visit(parsed.program);

  return JSON.stringify(edges);
}

function linkPackageDependencies(packagePath: string, destination: string): void {
  const source = join(packagePath, "node_modules");

  if (!existsSync(source)) return;

  mkdirSync(destination, { recursive: true });

  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (entry.name === ".bin") continue;

    const sourcePath = join(source, entry.name);
    const destinationPath = join(destination, entry.name);

    if (entry.isDirectory()) {
      mkdirSync(destinationPath, { recursive: true });

      for (const child of readdirSync(sourcePath, { withFileTypes: true })) {
        const childPath = join(sourcePath, child.name);

        symlinkSync(
          realpathSync(childPath),
          join(destinationPath, child.name),
          process.platform === "win32" ? "junction" : "dir",
        );
      }

      continue;
    }

    symlinkSync(
      realpathSync(sourcePath),
      destinationPath,
      process.platform === "win32" ? "junction" : "dir",
    );
  }
}

export async function buildCoverageWorkerGraph(options: {
  readonly repoPath: string;
  readonly directory: string;
  readonly sources: readonly string[];
  readonly packages?: readonly (typeof coveragePackages)[number][];
  readonly additionalSeededSources?: readonly string[];
  readonly exposePreparedSourcePaths?: readonly string[];
  readonly nativeWorkerDefaultProfile?: true;
  readonly editorStockProfiles?: true;
  readonly stockProfileOwner?: "browser" | "installed-cli";
}): Promise<{
  readonly outputs: readonly WorkerCoverageOutput[];
  readonly seedCoverage: Record<string, CoverageFile>;
  readonly canonicalSeedCoverage: Record<string, CoverageFile>;
  readonly sourcePaths: readonly string[];
  readonly sourceOutputs: readonly WorkerCoverageSourceOutput[];
  readonly sourcePopulation: CoveragePopulation;
  readonly preparedCoverageSources?: readonly PreparedCoverageSource[];
}> {
  const repoPath = resolve(options.repoPath);
  const directory = resolve(options.directory);
  const relativeDirectory = relative(repoPath, directory);

  if (
    relativeDirectory === ".." ||
    relativeDirectory.startsWith(`..${sep}`) ||
    relativeDirectory === ""
  ) {
    throw new Error("Coverage worker build directory must be a child of the repository");
  }

  mkdirSync(directory, { recursive: true });

  const packageNames = options.packages ?? defaultCoveragePackages;

  if (
    packageNames.length === 0 ||
    new Set(packageNames).size !== packageNames.length ||
    packageNames.some((name) => !coveragePackages.includes(name))
  ) {
    throw new Error("Coverage graph package selection is empty, duplicated, or unsupported");
  }

  const packageSources = options.sources.filter((source) =>
    packageNames.some((name) => source.startsWith(`packages/${name}/src/`)),
  );

  if (packageSources.length === 0) throw new Error("Coverage worker source graph is empty");

  const additionalSeededSources = options.additionalSeededSources ?? [];
  const additionalSeededSourceSet = new Set(additionalSeededSources);

  if (
    additionalSeededSourceSet.size !== additionalSeededSources.length ||
    additionalSeededSources.some((source) => !options.sources.includes(source))
  ) {
    throw new Error("Coverage worker additional seed selection is duplicated or unknown");
  }

  const nativeWorkerDefaultProfile = options.nativeWorkerDefaultProfile === true;
  const editorProfiles = options.editorStockProfiles === true;

  if (
    editorProfiles &&
    (nativeWorkerDefaultProfile ||
      packageNames.length !== editorProfilePackages.length ||
      editorProfilePackages.some((name, index) => name !== packageNames[index]))
  ) {
    throw new Error("Editor stock coverage requires the exact editor package graph");
  }

  const stockProfileOwner = options.stockProfileOwner;
  const stockProfilePackages =
    stockProfileOwner === "browser"
      ? browserProfilePackages
      : stockProfileOwner === "installed-cli"
        ? defaultCoveragePackages
        : undefined;

  if (
    stockProfileOwner !== undefined &&
    (nativeWorkerDefaultProfile ||
      editorProfiles ||
      !stockProfilePackages ||
      packageNames.length !== stockProfilePackages.length ||
      stockProfilePackages.some((name, index) => name !== packageNames[index]))
  ) {
    throw new Error("Stock coverage requires the selected browser or installed CLI package graph");
  }

  const fullStockProfiles = editorProfiles || stockProfilePackages !== undefined;
  const profiles = nativeWorkerDefaultProfile || fullStockProfiles;

  if (
    nativeWorkerDefaultProfile &&
    (!packageSources.includes("packages/tooling/src/project-worker.ts") ||
      (options.packages !== undefined &&
        (packageNames.length !== elysiaWorkerCoveragePackages.length ||
          packageNames.some((name, index) => name !== elysiaWorkerCoveragePackages[index]))))
  ) {
    throw new Error(
      "Native default worker coverage requires the focused or Elysia worker package graph",
    );
  }

  const seeded = await seedCoverageSources(
    options.sources,
    repoPath,
    profiles ? new Set(packageSources) : undefined,
  );
  const preparedByRelativePath = new Map(
    seeded.prepared.map((item) => [item.relativePath, item] as const),
  );
  const additionalPreparedSources = additionalSeededSources.map((source) => {
    const item = preparedByRelativePath.get(source);

    if (!item) {
      throw new Error(`Coverage worker additional seed source was not prepared: ${source}`);
    }

    return item;
  });
  const packageSourceSet = new Set(packageSources);
  const exposePreparedSourcePaths = options.exposePreparedSourcePaths;

  if (
    exposePreparedSourcePaths !== undefined &&
    (new Set(exposePreparedSourcePaths).size !== exposePreparedSourcePaths.length ||
      exposePreparedSourcePaths.some((source) => !packageSourceSet.has(source)))
  ) {
    throw new Error(
      "Coverage worker prepared-source exposure is duplicated or outside its package graph",
    );
  }

  const preparedSources = seeded.prepared.filter((item) => packageSourceSet.has(item.relativePath));
  const ownerPreparedSources = [
    ...preparedSources,
    ...additionalPreparedSources.filter((item) => !packageSourceSet.has(item.relativePath)),
  ];
  const ownerSourcePaths = [
    ...packageSources,
    ...additionalSeededSources.filter((source) => !packageSourceSet.has(source)),
  ];
  const prepared = new Map(
    preparedSources.map((item) => [canonicalPath(item.path), item] as const),
  );
  const preparedCoverageSources = exposePreparedSourcePaths?.map((source) => {
    const item = preparedSources.find((preparedSource) => preparedSource.relativePath === source);

    if (!item)
      throw new Error(`Coverage worker prepared-source exposure is not prepared: ${source}`);

    return item;
  });
  const seedCoverage: Record<string, CoverageFile> = Object.fromEntries(
    ownerPreparedSources.map((item) => [item.path, item.seed]),
  );
  const outputs: WorkerCoverageOutput[] = [];
  const sourceOutputs: WorkerCoverageSourceOutput[] = [];
  const compilerEnvironment = coverageCompilerEnvironment();

  for (const packageName of packageNames) {
    const packagePath = join(repoPath, "packages", packageName);
    const packageSources = new Set(
      [...prepared.values()]
        .filter((item) => item.relativePath.startsWith(`packages/${packageName}/src/`))
        .map((item) => canonicalPath(item.path)),
    );

    if (packageSources.size === 0) continue;

    const buildDirectory = join(directory, "packages", packageName);
    const sourceDirectory = join(buildDirectory, "src");
    const outDirectory = join(buildDirectory, "dist");
    const flatDirectory = fullStockProfiles ? join(buildDirectory, "coverage-flat") : outDirectory;

    mkdirSync(sourceDirectory, { recursive: true });

    const dependencyDirectory = join(buildDirectory, "node_modules");

    if (!existsSync(dependencyDirectory)) {
      linkPackageDependencies(packagePath, dependencyDirectory);
    }

    for (const sourcePath of packageSources) {
      const item = prepared.get(sourcePath)!;
      const relativeSource = relative(join(packagePath, "src"), item.path);

      if (relativeSource === ".." || relativeSource.startsWith(`..${sep}`)) {
        throw new Error(`Coverage worker source escaped package ${packageName}: ${item.path}`);
      }

      const destination = join(sourceDirectory, relativeSource);

      mkdirSync(dirname(destination), { recursive: true });

      writeFileSync(destination, item.instrumentedCode);

      const cookedSourceMap = seeded.cookedSourceMaps?.get(item.relativePath);

      if (cookedSourceMap) {
        writeFileSync(`${destination}.cooked.map`, JSON.stringify(cookedSourceMap), { flag: "wx" });
      }

      if (packageName === "elysia") {
        sourceOutputs.push({
          originalPath: resolve(item.path),
          preparedPath: resolve(destination),
        });
      }
    }

    const authoredSourceDirectory = join(packagePath, "src");

    for (const declarationPath of filesBelow(authoredSourceDirectory, ".d.ts")) {
      const relativeDeclaration = relative(authoredSourceDirectory, declarationPath);
      const destination = join(sourceDirectory, relativeDeclaration);

      mkdirSync(dirname(destination), { recursive: true });

      writeFileSync(destination, readFileSync(declarationPath));
    }

    const privateInputs = ((): CoveragePrivateInputs | undefined => {
      const declaration = privateDeclarationName(packageName);

      if (!declaration) return undefined;

      const manifestPath = join(packagePath, "package.json");
      const manifestBytes = readFileSync(manifestPath);
      const manifest = JSON.parse(manifestBytes.toString("utf8")) as {
        readonly name?: unknown;
        readonly imports?: Readonly<
          Record<string, { readonly types?: unknown; readonly default?: unknown }>
        >;
      };

      if (packageName === "hosting") {
        // Conditional imports are ordered. The Native and Workerd outputs must stay separate.
        const expected = {
          types: "./dist/render-comparison.native.d.ts",
          development: {
            workerd: "./dist/development/render-comparison.workerd.js",
            default: "./dist/development/render-comparison.native.js",
          },
          workerd: "./dist/render-comparison.workerd.js",
          default: "./dist/render-comparison.native.js",
        };

        if (
          manifest.name !== "@hesperia/hosting" ||
          JSON.stringify(manifest.imports?.["#hesperia-render-comparison"]) !==
            JSON.stringify(expected)
        )
          throw new Error("Coverage worker Hosting comparison import changed its targets");

        for (const name of ["render-comparison.native.ts", "render-comparison.workerd.ts"]) {
          const item = prepared.get(canonicalPath(join(packagePath, "src", name)));

          if (!item || readFileSync(join(sourceDirectory, name), "utf8") !== item.instrumentedCode)
            throw new Error("Coverage worker omitted a prepared Hosting comparison source");
        }
      } else {
        const resource = manifest.imports?.["#hesperia-elysia-resources"];

        if (
          manifest.name !== "@hesperia/elysia" ||
          resource?.types !== "./dist/package-resources.d.ts" ||
          resource.default !== "./dist/package-resources.js"
        ) {
          throw new Error(
            "Coverage worker Elysia private resource import changed its package-owned targets",
          );
        }

        const originalSource = join(packagePath, "src", "package-resources.ts");
        const resourceSource = prepared.get(canonicalPath(originalSource));
        const preparedSource = join(sourceDirectory, "package-resources.ts");

        if (
          !resourceSource ||
          !existsSync(preparedSource) ||
          readFileSync(preparedSource, "utf8") !== resourceSource.instrumentedCode ||
          !sourceOutputs.some(
            (item) =>
              canonicalPath(item.originalPath) === canonicalPath(originalSource) &&
              canonicalPath(item.preparedPath) === canonicalPath(preparedSource),
          )
        ) {
          throw new Error("Coverage worker omitted the actual instrumented Elysia resource source");
        }
      }

      const declarationPath = join(packagePath, "dist", declaration);
      const declarationBytes = readFileSync(declarationPath);
      const stagedManifest = join(buildDirectory, "package.json");
      const stagedDeclaration = join(outDirectory, declaration);

      mkdirSync(outDirectory, { recursive: true });
      writeFileSync(stagedManifest, manifestBytes, { flag: "wx" });
      writeFileSync(stagedDeclaration, declarationBytes, { flag: "wx" });

      return Object.freeze({
        manifestPath,
        manifestBytes,
        stagedManifest,
        declarationPath,
        declarationBytes,
        stagedDeclaration,
      });
    })();

    const configPath = join(buildDirectory, "tsconfig.json");

    writeFileSync(
      configPath,
      JSON.stringify(
        {
          extends: join(packagePath, "tsconfig.build.json"),
          compilerOptions: {
            noEmit: false,
            noEmitOnError: true,
            declaration: false,
            declarationMap: false,
            sourceMap: profiles,
            ...(profiles ? { inlineSources: true } : {}),
            inlineSourceMap: false,
            rootDir: "./src",
            outDir: fullStockProfiles ? "./coverage-flat" : "./dist",
          },
          include: ["src/**/*.ts", "src/**/*.tsx"],
          exclude: [],
        },
        null,
        2,
      ),
    );

    const instrumentedDeclarationDirectory = join(buildDirectory, "instrumented-declarations");

    if (packageName !== "hesperia" && packageName !== "language-server")
      mkdirSync(instrumentedDeclarationDirectory, { recursive: true });

    if (packageName !== "hesperia" && packageName !== "language-server") {
      const compiler = spawnSync(
        process.execPath,
        [
          "x",
          "tsc",
          "-p",
          configPath,
          "--pretty",
          "false",
          "--declaration",
          "--emitDeclarationOnly",
          packageName === "elysia" ? "--declarationDir" : "--outDir",
          instrumentedDeclarationDirectory,
        ],
        {
          cwd: repoPath,
          encoding: "utf8",
          maxBuffer: 16 * 1024 * 1024,
          env: compilerEnvironment,
        },
      );

      if (compiler.error) throw compiler.error;

      if (compiler.status !== 0) {
        throw new Error(
          `Coverage worker strict declaration build failed for ${packageName} (exit ${compiler.status}):\n${compiler.stdout}\n${compiler.stderr}`,
        );
      }
    }

    const currentDist = join(packagePath, "dist");
    const declarationDirectory = join(buildDirectory, "declarations");

    mkdirSync(declarationDirectory, { recursive: true });

    const declarationBuild = spawnSync(
      process.execPath,
      [
        "x",
        "tsc",
        "-p",
        join(packagePath, "tsconfig.build.json"),
        "--pretty",
        "false",
        "--emitDeclarationOnly",
        "--outDir",
        declarationDirectory,
      ],
      {
        cwd: repoPath,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        env: compilerEnvironment,
      },
    );

    if (declarationBuild.error) throw declarationBuild.error;

    if (declarationBuild.status !== 0) {
      throw new Error(
        `Authored declaration verification failed for ${packageName} (exit ${declarationBuild.status}):\n${declarationBuild.stdout}\n${declarationBuild.stderr}`,
      );
    }

    const currentDeclarations = filesBelow(currentDist, ".d.ts");
    const emittedDeclarations = filesBelow(declarationDirectory, ".d.ts");
    const instrumentedDeclarations =
      packageName === "hesperia" || packageName === "language-server"
        ? []
        : filesBelow(instrumentedDeclarationDirectory, ".d.ts");
    const relativeCurrent = currentDeclarations.map((path) =>
      relative(currentDist, path).split(sep).join("/"),
    );
    const relativeEmitted = emittedDeclarations.map((path) =>
      relative(declarationDirectory, path).split(sep).join("/"),
    );
    const relativeInstrumented = instrumentedDeclarations.map((path) =>
      relative(instrumentedDeclarationDirectory, path).split(sep).join("/"),
    );

    if (
      relativeCurrent.length !== relativeEmitted.length ||
      relativeCurrent.some(
        (path) =>
          !relativeEmitted.includes(path) ||
          (packageName !== "hesperia" &&
            packageName !== "language-server" &&
            !relativeInstrumented.includes(path)),
      ) ||
      (packageName !== "hesperia" &&
        packageName !== "language-server" &&
        relativeCurrent.length !== relativeInstrumented.length)
    ) {
      throw new Error(`Coverage worker declaration inventory changed for ${packageName}`);
    }

    for (const relativeDeclaration of relativeEmitted) {
      const generated = readFileSync(join(declarationDirectory, relativeDeclaration));
      const current = readFileSync(join(currentDist, relativeDeclaration));

      if (!generated.equals(current)) {
        throw new Error(
          `Coverage worker changed published declarations for ${packageName}/${relativeDeclaration}`,
        );
      }

      if (packageName !== "hesperia" && packageName !== "language-server") {
        const instrumented = readFileSync(
          join(instrumentedDeclarationDirectory, relativeDeclaration),
          "utf8",
        );

        if (
          declarationShape(relativeDeclaration, generated.toString("utf8")) !==
          declarationShape(relativeDeclaration, instrumented)
        ) {
          throw new Error(
            `Coverage instrumentation changed declaration syntax or directives for ${packageName}/${relativeDeclaration}`,
          );
        }
      }
    }

    const runtimeArgs =
      packageName === "hesperia" || packageName === "language-server"
        ? ["x", "tsc", "-p", configPath, "--noCheck", "--pretty", "false"]
        : ["x", "tsc", "-p", configPath, "--pretty", "false"];
    const runtimeBuild = spawnSync(process.execPath, runtimeArgs, {
      cwd: repoPath,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      env: compilerEnvironment,
    });

    if (runtimeBuild.error) throw runtimeBuild.error;

    if (runtimeBuild.status !== 0) {
      throw new Error(
        `Coverage worker ${packageName === "hesperia" || packageName === "language-server" ? "noCheck instrumented JavaScript emit" : "strict instrumented JavaScript emit"} failed for ${packageName} (exit ${runtimeBuild.status}):\n${runtimeBuild.stdout}\n${runtimeBuild.stderr}`,
      );
    }

    const retainedProfileFiles = nativeWorkerDefaultProfile
      ? stageNativeWorkerProfiles({
          packageName,
          packagePath,
          buildDirectory,
          currentDist,
          outDirectory,
          prepared,
          cookedSourceMaps: seeded.cookedSourceMaps!,
          privateInputs,
        })
      : undefined;

    if (fullStockProfiles) {
      stageStockCoverageProfiles({
        packageName,
        packagePath,
        buildDirectory,
        currentDist,
        flatDirectory,
        privateInputs,
        outDirectory,
        prepared,
        cookedSourceMaps: seeded.cookedSourceMaps!,
      });
    }

    const outputJs = filesBelow(outDirectory, ".js");
    const currentJs = filesBelow(currentDist, ".js");
    const relativeOutputs = outputJs.map((path) =>
      relative(outDirectory, path).split(sep).join("/"),
    );
    const relativeCurrentJs = currentJs.map((path) =>
      relative(currentDist, path).split(sep).join("/"),
    );

    if (
      outputJs.length === 0 ||
      outputJs.length !== currentJs.length ||
      relativeOutputs.some((path) => !relativeCurrentJs.includes(path))
    ) {
      throw new Error(`Coverage worker JavaScript inventory changed for ${packageName}`);
    }

    for (let index = 0; index < outputJs.length; index += 1) {
      const compiledPath = outputJs[index]!;
      const relativeOutput = relative(outDirectory, compiledPath);
      const originalPath = join(currentDist, relativeOutput);

      if (
        !fullStockProfiles &&
        (packageName === "elysia" ||
          packageName === "hesperia" ||
          packageName === "language-server")
      ) {
        const emittedGraph = moduleSpecifierGraph(compiledPath, readFileSync(compiledPath, "utf8"));
        const currentGraph = moduleSpecifierGraph(originalPath, readFileSync(originalPath, "utf8"));

        if (emittedGraph !== currentGraph) {
          throw new Error(
            `Coverage instrumentation changed module import/export graph for ${packageName}/${relativeOutputs[index]}`,
          );
        }
      }

      if (!retainedProfileFiles?.has(relativeOutput.split(sep).join("/"))) {
        outputs.push({ originalPath: resolve(originalPath), compiledPath: resolve(compiledPath) });
      }
    }

    if (privateInputs) {
      assertCoveragePrivateInputs(privateInputs);

      const targets =
        packageName === "hosting"
          ? ["render-comparison.native.js", "render-comparison.workerd.js"]
          : ["package-resources.js"];

      for (const name of targets) {
        const original = canonicalPath(join(currentDist, name));
        const compiled = canonicalPath(join(outDirectory, name));
        const matches = outputs.filter(
          (item) =>
            canonicalPath(item.originalPath) === original &&
            canonicalPath(item.compiledPath) === compiled,
        );

        if (matches.length !== 1)
          throw new Error("Coverage worker changed a private import output mapping");
      }
    }
  }

  if (outputs.length === 0) throw new Error("Coverage worker emitted no JavaScript modules");

  writeFileSync(
    join(directory, "worker-seed-template.json"),
    JSON.stringify({
      seedCoverage,
      sourcePaths: ownerSourcePaths,
      sourceOutputs,
      sourcePopulation: seeded.population,
    }),
  );

  writeFileSync(join(directory, "worker-output-map.json"), JSON.stringify(outputs));

  return {
    outputs,
    seedCoverage,
    canonicalSeedCoverage: seeded.coverage,
    sourcePaths: ownerSourcePaths,
    sourceOutputs,
    sourcePopulation: seeded.population,
    ...(preparedCoverageSources === undefined ? {} : { preparedCoverageSources }),
  };
}

export function assertCreatorExecutableBytes(path: string, expected: Uint8Array): Buffer {
  if (!lstatSync(path).isFile() || canonicalPath(realpathSync(path)) !== canonicalPath(path)) {
    throw new Error("Creator executable is not a physical file: " + path);
  }

  const actual = readFileSync(path);

  if (!actual.equals(Buffer.from(expected))) {
    throw new Error("Creator executable differs from its expected bytes: " + path);
  }

  return actual;
}

function creatorExecutableSha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Build the Creator's authored counters for both actual runtime profiles. */
export async function buildCreatorCoverageGraph(options: {
  readonly repoPath: string;
  readonly directory: string;
}): Promise<{
  readonly outputs: readonly CreatorCoverageOutput[];
  readonly preparedSources: readonly PreparedCoverageSource[];
}> {
  const repoPath = resolve(options.repoPath);
  const directory = resolve(options.directory);
  const relativeDirectory = relative(repoPath, directory);

  if (
    !relativeDirectory ||
    relativeDirectory === ".." ||
    relativeDirectory.startsWith(`..${sep}`) ||
    isAbsolute(relativeDirectory)
  ) {
    throw new Error("Creator coverage build directory must be inside the repository");
  }

  if (canonicalPath(realpathSync(repoPath)) !== canonicalPath(repoPath)) {
    throw new Error("Creator coverage repository must be physical");
  }

  let ancestor = directory;

  while (canonicalPath(ancestor) !== canonicalPath(repoPath)) {
    try {
      const entry = lstatSync(ancestor);

      if (
        entry.isSymbolicLink() ||
        canonicalPath(realpathSync(ancestor)) !== canonicalPath(ancestor)
      ) {
        throw new Error("Creator coverage directory contains a redirect: " + ancestor);
      }
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    }

    const parent = dirname(ancestor);

    if (parent === ancestor) throw new Error("Creator coverage directory escaped its repository");
    ancestor = parent;
  }

  const packageRoot = join(repoPath, "packages", "create-hesperia");
  const sourceRoot = join(packageRoot, "src");
  const stockRoot = join(packageRoot, "dist");
  const sources = [
    "packages/create-hesperia/src/creator.ts",
    "packages/create-hesperia/src/templates/elysia.ts",
    "packages/create-hesperia/src/templates/frontend.ts",
  ];
  const seeded = await seedCoverageSources(sources, repoPath, new Set(sources));
  const prepared = new Map(seeded.prepared.map((item) => [canonicalPath(item.path), item]));
  const buildRoot = join(directory, "creator-cli-graph");
  const cookedRoot = join(buildRoot, "src");
  const emittedRoot = join(buildRoot, "emit");
  const projectedRoot = join(buildRoot, "dist");
  const baselineRoot = join(buildRoot, "baseline-src");
  const baselineEmit = join(buildRoot, "baseline-emit");

  mkdirSync(directory, { recursive: true });

  if (canonicalPath(realpathSync(directory)) !== canonicalPath(directory)) {
    throw new Error("Creator coverage directory changed physical identity");
  }

  mkdirSync(buildRoot);

  if (canonicalPath(realpathSync(buildRoot)) !== canonicalPath(buildRoot)) {
    throw new Error("Creator coverage build root changed physical identity");
  }

  // Resolve the package's private type routes against the same published declarations.
  const manifest = readFileSync(join(packageRoot, "package.json"));

  writeFileSync(join(buildRoot, "package.json"), manifest, { flag: "wx" });
  linkPackageDependencies(packageRoot, join(buildRoot, "node_modules"));
  const declarationPins = new Map<string, Buffer>();

  for (const declaration of filesBelow(stockRoot, ".d.ts", true)) {
    const target = join(projectedRoot, relative(stockRoot, declaration));
    const bytes = readFileSync(declaration);

    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes, { flag: "wx" });
    declarationPins.set(declaration, bytes);
  }

  const sourcePins = new Map<string, Buffer>();

  for (const source of [
    ...filesBelow(sourceRoot, ".ts", true),
    ...filesBelow(sourceRoot, ".tsx", true),
  ]) {
    const relativeSource = relative(sourceRoot, source);
    const target = join(cookedRoot, relativeSource);
    const baseline = join(baselineRoot, relativeSource);
    const item = prepared.get(canonicalPath(source));
    const original = readFileSync(source);

    sourcePins.set(source, original);
    mkdirSync(dirname(target), { recursive: true });
    mkdirSync(dirname(baseline), { recursive: true });
    writeFileSync(target, item?.instrumentedCode ?? original, { flag: "wx" });
    writeFileSync(baseline, original, { flag: "wx" });
  }

  const configPath = join(buildRoot, "tsconfig.json");

  writeFileSync(
    configPath,
    JSON.stringify({
      extends: join(packageRoot, "tsconfig.build.json"),
      compilerOptions: {
        noEmit: false,
        noEmitOnError: true,
        strict: true,
        noCheck: false,
        declaration: true,
        declarationMap: false,
        sourceMap: true,
        inlineSources: true,
        rootDir: cookedRoot,
        outDir: emittedRoot,
      },
      files: sources.map((source) =>
        join(cookedRoot, relative(sourceRoot, resolve(repoPath, source))),
      ),
      include: [],
      exclude: [],
    }),
    { flag: "wx" },
  );

  const baselineConfig = join(buildRoot, "baseline-tsconfig.json");

  writeFileSync(
    baselineConfig,
    JSON.stringify({
      extends: configPath,
      compilerOptions: { rootDir: baselineRoot, outDir: baselineEmit },
      files: sources.map((source) =>
        join(baselineRoot, relative(sourceRoot, resolve(repoPath, source))),
      ),
      include: [],
      exclude: [],
    }),
    { flag: "wx" },
  );

  const baselineCompiler = spawnSync(
    process.execPath,
    ["x", "tsc", "-p", baselineConfig, "--pretty", "false"],
    {
      cwd: repoPath,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      env: coverageCompilerEnvironment(),
    },
  );

  if (baselineCompiler.error) throw baselineCompiler.error;

  if (baselineCompiler.status !== 0) {
    throw new Error(
      "Creator baseline emit failed: " + baselineCompiler.stdout + "\n" + baselineCompiler.stderr,
    );
  }

  const compiler = spawnSync(
    process.execPath,
    ["x", "tsc", "-p", configPath, "--pretty", "false"],
    {
      cwd: repoPath,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      env: coverageCompilerEnvironment(),
    },
  );

  if (compiler.error) throw compiler.error;

  if (compiler.status !== 0) {
    throw new Error(
      `Creator coverage emit failed (${compiler.status}): ${compiler.stdout}\n${compiler.stderr}`,
    );
  }

  if (
    !readFileSync(join(packageRoot, "package.json")).equals(manifest) ||
    !readFileSync(join(buildRoot, "package.json")).equals(manifest)
  ) {
    throw new Error("Creator coverage changed its package manifest during compilation");
  }

  for (const [source, bytes] of sourcePins) {
    if (
      !readFileSync(source).equals(bytes) ||
      !readFileSync(join(baselineRoot, relative(sourceRoot, source))).equals(bytes)
    ) {
      throw new Error("Creator coverage changed its baseline source: " + source);
    }
  }

  for (const [declaration, bytes] of declarationPins) {
    const staged = join(projectedRoot, relative(stockRoot, declaration));

    if (!readFileSync(declaration).equals(bytes) || !readFileSync(staged).equals(bytes)) {
      throw new Error(`Creator coverage changed its private declaration input: ${declaration}`);
    }
  }

  const outputs: CreatorCoverageOutput[] = [];

  for (const source of sources) {
    const item = prepared.get(canonicalPath(resolve(repoPath, source)));
    const cookedMap = seeded.cookedSourceMaps?.get(source);

    if (!item?.bootstrapHash || !cookedMap) {
      throw new Error(`Creator coverage omitted the prepared source map: ${source}`);
    }

    const relativeSource = relative(sourceRoot, item.path);
    const relativeOutput = relativeSource.replace(/\.ts$/u, ".js");
    const emitted = join(emittedRoot, relativeOutput);
    const declarationOutput = relativeOutput.replace(/\.js$/u, ".d.ts");
    const emittedDeclaration = readFileSync(join(emittedRoot, declarationOutput), "utf8");
    const stockDeclaration = readFileSync(join(stockRoot, declarationOutput), "utf8");

    if (
      declarationShape(declarationOutput, emittedDeclaration) !==
      declarationShape(declarationOutput, stockDeclaration)
    ) {
      throw new Error(`Creator coverage changed the published declaration: ${source}`);
    }

    const cookedPath = join(cookedRoot, relativeSource);
    const emittedBytes = readFileSync(emitted);
    const emittedMap = readPairedRuntimeMap(emitted, emittedBytes.toString("utf8"));
    const emittedTrace = new TraceMap(emittedMap, pathToFileURL(`${emitted}.map`).href);
    const authored = item.sourceMap.sourcesContent?.[0];
    const authoredUrl = pathToFileURL(item.path).href;

    if (
      typeof authored !== "string" ||
      authored !== readFileSync(item.path, "utf8") ||
      canonicalPath(fileURLToPath(emittedTrace.resolvedSources[0]!)) !==
        canonicalPath(cookedPath) ||
      emittedTrace.sourcesContent?.[0] !== item.instrumentedCode ||
      readFileSync(cookedPath, "utf8") !== item.instrumentedCode
    ) {
      throw new Error(`Creator coverage emit lost its exact authored input: ${source}`);
    }

    const sourceMap = composeCoverageRuntimeMap(
      item,
      emittedMap,
      cookedMap,
      pathToFileURL(cookedPath).href,
      authoredUrl,
      authored,
      emitted,
    );
    const projection = projectProfileJavaScript({
      packageName: "create-hesperia",
      relativePath: relativeOutput,
      originalPath: emitted,
      outputRoot: projectedRoot,
      normalJavaScriptBytes: emittedBytes,
      sourceMap: { ...sourceMap, file: basename(emitted) },
    });

    if (!projection.development) {
      throw new Error(`Creator coverage omitted its development profile: ${source}`);
    }

    const baselineEmitted = join(baselineEmit, relativeOutput);
    const baselineBytes = readFileSync(baselineEmitted);
    const baselineMap = readPairedRuntimeMap(baselineEmitted, baselineBytes.toString("utf8"));
    const baselineProjection = projectProfileJavaScript({
      packageName: "create-hesperia",
      relativePath: relativeOutput,
      originalPath: baselineEmitted,
      outputRoot: join(buildRoot, "baseline-dist"),
      normalJavaScriptBytes: baselineBytes,
      sourceMap: baselineMap,
    });

    if (!baselineProjection.development) {
      throw new Error("Creator baseline omitted its development profile: " + source);
    }

    for (const [stockPath, output, baselineOutput] of [
      [join(stockRoot, relativeOutput), projection.production, baselineProjection.production],
      [
        join(stockRoot, "development", relativeOutput),
        projection.development,
        baselineProjection.development,
      ],
    ] as const) {
      const stockBytes = assertCreatorExecutableBytes(stockPath, Buffer.from(baselineOutput.code));
      const stockCode = stockBytes.toString("utf8");
      const stockMapPath = stockPath + ".map";
      const stockMapBytes = readFileSync(stockMapPath);

      assertCreatorExecutableBytes(stockMapPath, stockMapBytes);
      const stockMap = readPairedRuntimeMap(stockPath, stockCode, stockMapBytes);
      const stockTrace = new TraceMap(stockMap, pathToFileURL(`${stockPath}.map`).href);

      if (
        canonicalPath(fileURLToPath(stockTrace.resolvedSources[0]!)) !== canonicalPath(item.path) ||
        stockTrace.sourcesContent?.[0] !== authored ||
        moduleSpecifierGraph(stockPath, stockCode) !==
          moduleSpecifierGraph(output.path, output.code)
      ) {
        throw new Error(`Creator coverage changed its stock profile or source: ${stockPath}`);
      }

      mkdirSync(dirname(output.path), { recursive: true });
      const compiledBytes = Buffer.from(output.code);
      const compiledMapPath = output.path + ".map";
      const compiledMapBytes = Buffer.from(JSON.stringify(output.map));

      writeFileSync(output.path, compiledBytes, { flag: "wx" });
      writeFileSync(compiledMapPath, compiledMapBytes, { flag: "wx" });
      assertCreatorExecutableBytes(stockMapPath, stockMapBytes);
      assertCreatorExecutableBytes(output.path, compiledBytes);
      assertCreatorExecutableBytes(compiledMapPath, compiledMapBytes);
      outputs.push({
        originalPath: stockPath,
        originalRealPath: realpathSync(stockPath),
        originalSha256: creatorExecutableSha256(stockBytes),
        originalMapRealPath: realpathSync(stockMapPath),
        originalMapSha256: creatorExecutableSha256(stockMapBytes),
        compiledPath: output.path,
        compiledRealPath: realpathSync(output.path),
        compiledSha256: creatorExecutableSha256(compiledBytes),
        compiledMapRealPath: realpathSync(compiledMapPath),
        compiledMapSha256: creatorExecutableSha256(compiledMapBytes),
      });
    }
  }

  for (const output of outputs) {
    for (const [path, realPath, sha256] of [
      [output.originalPath, output.originalRealPath, output.originalSha256],
      [output.originalPath + ".map", output.originalMapRealPath, output.originalMapSha256],
      [output.compiledPath, output.compiledRealPath, output.compiledSha256],
      [output.compiledPath + ".map", output.compiledMapRealPath, output.compiledMapSha256],
    ] as const) {
      if (
        canonicalPath(realpathSync(path)) !== canonicalPath(realPath) ||
        creatorExecutableSha256(assertCreatorExecutableBytes(path, readFileSync(path))) !== sha256
      ) {
        throw new Error("Creator coverage output changed before return: " + path);
      }
    }
  }

  return { outputs, preparedSources: seeded.prepared };
}

/** Run each project-scoped bundle with the exact dist-to-instrumented map prepared for its owner. */
export async function withCoverageWorkerBuild<T>(options: {
  readonly buildDirectory: string;
  readonly repoPath: string;
  readonly projectRoot: string;
  readonly packageNames: readonly string[];
  readonly outputs: readonly WorkerCoverageOutput[];
  readonly build: () => Promise<T>;
}): Promise<{ readonly result: T; readonly builds: readonly WorkerCoverageBuildRecord[] }> {
  const repoRoot = resolve(options.repoPath);
  const buildDirectory = resolve(options.buildDirectory);
  const projectRoot = resolve(options.projectRoot);
  const packageNames = [...options.packageNames];

  if (
    packageNames.length === 0 ||
    new Set(packageNames).size !== packageNames.length ||
    packageNames.some(
      (name) => !coveragePackages.includes(name as (typeof coveragePackages)[number]),
    )
  ) {
    throw new Error("Coverage build package selection is empty, duplicated, or unsupported");
  }

  const outputs = new Map<string, WorkerCoverageOutput>();

  for (const output of options.outputs) {
    const originalPath = resolve(output.originalPath);
    const compiledPath = resolve(output.compiledPath);
    const originalRelative = relative(repoRoot, originalPath);
    const compiledRelative = relative(buildDirectory, compiledPath);
    const segments = originalRelative.split(sep);

    if (
      !existsSync(originalPath) ||
      !existsSync(compiledPath) ||
      originalRelative === ".." ||
      originalRelative.startsWith(".." + sep) ||
      segments[0] !== "packages" ||
      !packageNames.includes(segments[1] ?? "") ||
      segments[2] !== "dist" ||
      !originalPath.endsWith(".js") ||
      isAbsolute(compiledRelative) ||
      compiledRelative === ".." ||
      compiledRelative.startsWith(".." + sep) ||
      outputs.has(canonicalPath(originalPath))
    ) {
      throw new Error(
        "Coverage build output map contains an invalid or duplicate path: " + output.originalPath,
      );
    }

    outputs.set(canonicalPath(originalPath), { originalPath, compiledPath });
  }

  if (outputs.size === 0) throw new Error("Coverage build output map is empty");

  const namesPattern = packageNames
    .map((name) => name.replace(/[-/\\^$*+?.()|[\]{}]/gu, "\\$&"))
    .join("|");
  const packageDistFilter = new RegExp(
    "[\\\\/](?:packages[\\\\/](?:" +
      namesPattern +
      ")|node_modules[\\\\/](?:@hesperia[\\\\/])?(?:" +
      namesPattern +
      "))[\\\\/]dist[\\\\/].+\\.js$",
    "iu",
  );

  const loadInstrumentedOutput = (
    path: string,
    scopedSubstitutions: WorkerCoverageBuildSubstitution[],
  ) => {
    const realPath = realpathSync(path);
    const output = outputs.get(canonicalPath(path)) ?? outputs.get(canonicalPath(realPath));

    if (!output) {
      throw new Error("Coverage build matched an unmapped package dist module: " + path);
    }

    scopedSubstitutions.push({
      originalPath: output.originalPath,
      path,
      realPath,
    });

    return { contents: readFileSync(output.compiledPath, "utf8"), loader: "js" as const };
  };

  const expectedProjectEntrypoints = [
    canonicalPath(join(projectRoot, ".hesperia", "main.ts")),
    canonicalPath(join(projectRoot, ".hesperia", "route-table.ts")),
  ].sort();
  const scopedBuilds: WorkerCoverageBuildRecord[] = [];
  const originalBuild = Bun.build;
  let wrappedBuild!: typeof Bun.build;

  wrappedBuild = ((buildOptions: Parameters<typeof Bun.build>[0]) => {
    if (
      typeof buildOptions.root !== "string" ||
      canonicalPath(resolve(buildOptions.root)) !== canonicalPath(projectRoot)
    ) {
      return Reflect.apply(originalBuild, Bun, [buildOptions]);
    }

    const entrypoints = buildOptions.entrypoints;

    if (!Array.isArray(entrypoints) || !entrypoints.every((entry) => typeof entry === "string")) {
      throw new Error(
        "Coverage build encountered a project-scoped bundle without explicit entrypoints",
      );
    }

    const isRouteGuardBuild =
      entrypoints.length === 1 && entrypoints[0]!.startsWith("hesperia-route-entry:");
    const normalizedEntrypoints = entrypoints
      .map((entry) => canonicalPath(resolve(projectRoot, entry)))
      .sort();
    const isProjectBuild =
      normalizedEntrypoints.length === expectedProjectEntrypoints.length &&
      normalizedEntrypoints.every((entry, index) => entry === expectedProjectEntrypoints[index]);

    if (!isProjectBuild && !isRouteGuardBuild) {
      const plugins = buildOptions.plugins;
      const cssCapture =
        buildOptions.target === "browser" &&
        buildOptions.metafile === true &&
        entrypoints.length === 1 &&
        plugins?.length === 1 &&
        (plugins[0]?.name === "hesperia-css-capture" ||
          plugins[0]?.name === "hesperia-native-css-context");

      if (cssCapture) return Reflect.apply(originalBuild, Bun, [buildOptions]);

      throw new Error("Coverage build encountered an unsupported project-scoped bundle");
    }

    const kind = isProjectBuild ? "project" : "route-guard";
    const scopedSubstitutions: WorkerCoverageBuildSubstitution[] = [];
    const plugin: Bun.BunPlugin = {
      name: "hesperia-coverage-worker-build-map",

      setup(build) {
        const onLoad = ({ path }: { path: string }) =>
          loadInstrumentedOutput(path, scopedSubstitutions);

        build.onLoad({ filter: packageDistFilter }, onLoad);

        build.onLoad({ filter: packageDistFilter, namespace: "hesperia-resolved" }, onLoad);
      },
    };
    const promise = Reflect.apply(originalBuild, Bun, [
      { ...buildOptions, plugins: [plugin, ...(buildOptions.plugins ?? [])] },
    ]) as ReturnType<typeof Bun.build>;

    return promise.then((result) => {
      scopedBuilds.push({
        kind,
        entrypoints: [...entrypoints],
        substitutions: scopedSubstitutions,
      });

      return result;
    });
  }) as typeof Bun.build;

  if (!Reflect.set(Bun, "build", wrappedBuild) || Bun.build !== wrappedBuild) {
    throw new Error("Coverage build could not install its project-scoped Bun.build wrapper");
  }

  let operationFailed = false;
  let operationError: unknown;
  let result!: T;
  let restorationFailed = false;
  let restorationError: unknown;

  try {
    result = await options.build();
    const projectBuildCount = scopedBuilds.filter((build) => build.kind === "project").length;

    if (projectBuildCount !== 1) {
      throw new Error(
        "Coverage build expected one main project bundle, received " + projectBuildCount,
      );
    }

    if (
      !scopedBuilds.some((build) =>
        build.substitutions.some((item) =>
          item.originalPath.includes(sep + "packages" + sep + "hesperia" + sep + "dist" + sep),
        ),
      )
    ) {
      throw new Error("Coverage build did not substitute a Hesperia dist module");
    }
  } catch (error) {
    operationFailed = true;
    operationError = error;
  } finally {
    let wrapperWasCurrent = false;

    try {
      wrapperWasCurrent = Bun.build === wrappedBuild;
    } catch (error) {
      restorationFailed = true;
      restorationError = error;
    }

    let restored = false;

    try {
      restored = Reflect.set(Bun, "build", originalBuild);
    } catch (error) {
      restorationFailed = true;
      restorationError ??= error;
    }

    let originalWasRestored = false;

    try {
      originalWasRestored = Bun.build === originalBuild;
    } catch (error) {
      restorationFailed = true;
      restorationError ??= error;
    }

    if (!wrapperWasCurrent || !restored || !originalWasRestored) {
      restorationFailed = true;
      restorationError ??= new Error(
        "Coverage build could not restore Bun.build after its scoped build",
      );
    }
  }

  if (operationFailed && restorationFailed) {
    throw new AggregateError(
      [operationError, restorationError],
      "Coverage build and restoration failed",
    );
  }

  if (operationFailed) throw operationError;

  if (restorationFailed) throw restorationError;

  return { result, builds: scopedBuilds };
}

/** Substitute authored fixture imports with this run's already-instrumented package graph. */
export async function withCoverageWorkerFixtureBuild<T>(
  options: WorkerCoverageFixtureBuildOptions<T>,
): Promise<{ readonly result: T; readonly builds: readonly WorkerCoverageBuildRecord[] }> {
  const repoRoot = resolve(options.repoPath);
  const buildDirectory = resolve(options.buildDirectory);
  const packageNames = [...options.packageNames];

  if (
    packageNames.length === 0 ||
    new Set(packageNames).size !== packageNames.length ||
    packageNames.some(
      (name) => !coveragePackages.includes(name as (typeof coveragePackages)[number]),
    )
  ) {
    throw new Error("Fixture coverage package selection is empty, duplicated, or unsupported");
  }

  if (
    options.expectedEntrypoints.length === 0 ||
    options.expectedEntrypoints.some((entries) => entries.length === 0)
  ) {
    throw new Error("Fixture coverage build requires exact entrypoint sets");
  }

  const outputs = new Map<string, WorkerCoverageOutput>();

  for (const output of options.outputs) {
    const originalPath = resolve(output.originalPath);
    const compiledPath = resolve(output.compiledPath);
    const originalRelative = relative(repoRoot, originalPath);
    const compiledRelative = relative(buildDirectory, compiledPath);
    const segments = originalRelative.split(sep);

    if (
      !existsSync(originalPath) ||
      !existsSync(compiledPath) ||
      originalRelative === ".." ||
      originalRelative.startsWith(".." + sep) ||
      segments[0] !== "packages" ||
      !packageNames.includes(segments[1] ?? "") ||
      segments[2] !== "dist" ||
      !originalPath.endsWith(".js") ||
      isAbsolute(compiledRelative) ||
      compiledRelative === ".." ||
      compiledRelative.startsWith(".." + sep) ||
      outputs.has(canonicalPath(originalPath))
    ) {
      throw new Error(
        "Fixture coverage output map contains an invalid or duplicate path: " + output.originalPath,
      );
    }

    outputs.set(canonicalPath(originalPath), { originalPath, compiledPath });
  }

  if (outputs.size === 0) throw new Error("Fixture coverage output map is empty");

  const expectedBuilds = options.expectedEntrypoints.map((entrypoints) => {
    const normalized = entrypoints.map((entry) => canonicalPath(resolve(entry))).sort();

    if (new Set(normalized).size !== normalized.length) {
      throw new Error("Fixture coverage entrypoint set contains duplicates");
    }

    return JSON.stringify(normalized);
  });

  if (new Set(expectedBuilds).size !== expectedBuilds.length) {
    throw new Error("Fixture coverage entrypoint sets contain duplicates");
  }

  const requiredSources = new Set(
    options.requiredSourcePaths.map((source) => {
      const path = resolve(repoRoot, source);
      const sourceRelative = relative(repoRoot, path);

      if (sourceRelative === ".." || sourceRelative.startsWith(".." + sep)) {
        throw new Error("Required fixture coverage source escaped the repository: " + source);
      }

      return canonicalPath(path);
    }),
  );

  if (requiredSources.size !== options.requiredSourcePaths.length) {
    throw new Error("Required fixture coverage sources contain duplicates");
  }

  const namesPattern = packageNames
    .map((name) => name.replace(/[-/\\^$*+?.()|[\]{}]/gu, "\\$&"))
    .join("|");
  const packageSourceFilter =
    /[\\/](?:packages[\\/][^\\/]+|node_modules[\\/]@hesperia[\\/][^\\/]+)[\\/]src[\\/].+\.(?:tsx?|mtsx?|ctsx?)$/iu;
  const packageDistFilter = new RegExp(
    "[\\\\/](?:packages[\\\\/][^\\\\/]+|node_modules[\\\\/](?:@hesperia[\\\\/][^\\\\/]+|(?:" +
      namesPattern +
      ")))[\\\\/]dist[\\\\/].+\\.js$",
    "iu",
  );
  const scopedBuilds: WorkerCoverageBuildRecord[] = [];
  const attemptedEntrypoints: string[][] = [];
  const originalBuild = Bun.build;
  const expectedRouteGuard = options.expectedRouteGuard;
  let routeGuardAttempted = false;
  let routeGuardCompleted = false;

  const sourceToOutput = (path: string) => {
    const realPath = realpathSync(path);
    const sourceRelative = relative(repoRoot, realPath);
    const segments = sourceRelative.split(sep);
    const extension = extname(realPath).toLowerCase();
    const compiledExtension = extension === ".mts" ? ".mjs" : extension === ".cts" ? ".cjs" : ".js";

    if (
      segments[0] !== "packages" ||
      !packageNames.includes(segments[1] ?? "") ||
      segments[2] !== "src" ||
      ![".ts", ".tsx", ".mts", ".cts"].includes(extension)
    ) {
      throw new Error("Fixture coverage encountered an unsupported authored source: " + path);
    }

    const outputPath = resolve(
      repoRoot,
      "packages",
      segments[1]!,
      "dist",
      segments.slice(3).join(sep).slice(0, -extension.length) + compiledExtension,
    );
    const output = outputs.get(canonicalPath(outputPath));

    if (!output) {
      throw new Error("Fixture coverage source has no instrumented output mapping: " + realPath);
    }

    return { output, realPath };
  };

  const wrappedBuild = ((buildOptions: Parameters<typeof Bun.build>[0]) => {
    const entrypoints = buildOptions.entrypoints;

    if (!Array.isArray(entrypoints) || !entrypoints.every((entry) => typeof entry === "string")) {
      throw new Error("Fixture coverage build lacks explicit entrypoints");
    }

    if (
      expectedRouteGuard &&
      entrypoints.length === 1 &&
      entrypoints[0] === expectedRouteGuard.entrypoint
    ) {
      const plugins = buildOptions.plugins;

      if (
        routeGuardAttempted ||
        typeof buildOptions.root !== "string" ||
        !isAbsolute(buildOptions.root) ||
        canonicalPath(buildOptions.root) !== canonicalPath(expectedRouteGuard.root) ||
        buildOptions.target !== "browser" ||
        buildOptions.format !== "esm" ||
        buildOptions.splitting !== false ||
        buildOptions.sourcemap !== "external" ||
        buildOptions.metafile !== true ||
        plugins?.length !== 1 ||
        plugins[0]?.name !== "hesperia-route-guard"
      ) {
        throw new Error("Fixture coverage encountered an unexpected route guard build");
      }

      routeGuardAttempted = true;

      // The route guard retains its original resolver, loaded bytes and output.
      // Substituting its captured modules here would change that producer's proof.
      const result = Reflect.apply(originalBuild, Bun, [buildOptions]) as ReturnType<
        typeof Bun.build
      >;

      return result.then((buildResult) => {
        routeGuardCompleted = buildResult.success;
        return buildResult;
      });
    }

    const normalizedEntrypoints = entrypoints.map((entry) => canonicalPath(resolve(entry))).sort();
    const entrypointKey = JSON.stringify(normalizedEntrypoints);

    attemptedEntrypoints.push(normalizedEntrypoints);

    if (!expectedBuilds.includes(entrypointKey)) {
      throw new Error(
        "Fixture coverage encountered an unapproved entrypoint set: " + entrypoints.join(", "),
      );
    }

    if (
      scopedBuilds.some(
        (build) => JSON.stringify(build.entrypoints.map(canonicalPath).sort()) === entrypointKey,
      )
    ) {
      throw new Error("Fixture coverage entrypoint set was built more than once");
    }

    const substitutions: WorkerCoverageBuildSubstitution[] = [];

    const loadOutput = (path: string) => {
      const realPath = realpathSync(path);
      const output = outputs.get(canonicalPath(path)) ?? outputs.get(canonicalPath(realPath));

      if (!output) {
        throw new Error("Fixture coverage encountered an unmapped package dist module: " + path);
      }

      substitutions.push({
        originalPath: output.originalPath,
        path,
        realPath,
        compiledPath: output.compiledPath,
      });

      return { contents: readFileSync(output.compiledPath, "utf8"), loader: "js" as const };
    };

    const loadSource = (path: string) => {
      const { output, realPath } = sourceToOutput(path);

      substitutions.push({
        originalPath: realPath,
        path,
        realPath,
        compiledPath: output.compiledPath,
      });

      return {
        contents: readFileSync(output.compiledPath, "utf8"),
        loader: "js" as const,
        resolveDir: dirname(output.compiledPath),
      };
    };

    const plugin: Bun.BunPlugin = {
      name: "hesperia-coverage-fixture-source-map",

      setup(build) {
        build.onLoad({ filter: packageSourceFilter }, ({ path }) => loadSource(path));

        build.onLoad({ filter: packageDistFilter }, ({ path }) => loadOutput(path));

        build.onLoad({ filter: packageDistFilter, namespace: "hesperia-resolved" }, ({ path }) =>
          loadOutput(path),
        );
      },
    };
    const promise = Reflect.apply(originalBuild, Bun, [
      { ...buildOptions, plugins: [plugin, ...(buildOptions.plugins ?? [])] },
    ]) as ReturnType<typeof Bun.build>;

    return promise.then((result) => {
      scopedBuilds.push({ kind: "fixture", entrypoints: [...entrypoints], substitutions });

      return result;
    });
  }) as typeof Bun.build;

  if (!Reflect.set(Bun, "build", wrappedBuild) || Bun.build !== wrappedBuild) {
    throw new Error("Fixture coverage could not install its scoped Bun.build wrapper");
  }

  let operationFailed = false;
  let operationError: unknown;
  let result!: T;
  let restorationError: unknown;

  try {
    result = await options.build();

    if (expectedRouteGuard && !routeGuardCompleted)
      throw new Error("Fixture coverage did not complete its exact route guard build");

    const actualBuilds = scopedBuilds.map((build) =>
      JSON.stringify(build.entrypoints.map((entry) => canonicalPath(resolve(entry))).sort()),
    );

    if (
      scopedBuilds.length !== expectedBuilds.length ||
      new Set(actualBuilds).size !== expectedBuilds.length ||
      expectedBuilds.some((expected) => !actualBuilds.includes(expected))
    ) {
      throw new Error(
        "Fixture coverage did not build every exact approved entrypoint set: " +
          JSON.stringify({
            expected: expectedBuilds.map((build) => JSON.parse(build)),
            attempted: attemptedEntrypoints,
            successful: scopedBuilds.map((build) => build.entrypoints.map(canonicalPath).sort()),
          }),
      );
    }

    for (const source of requiredSources) {
      if (
        !scopedBuilds.some((build) =>
          build.substitutions.some(
            (substitution) => canonicalPath(substitution.originalPath) === source,
          ),
        )
      ) {
        throw new Error("Fixture coverage omitted required authored substitution: " + source);
      }
    }

    const hesperiaSourcePrefix = canonicalPath(join(repoRoot, "packages", "hesperia", "src")) + sep;
    const hesperiaDistPrefix = canonicalPath(join(repoRoot, "packages", "hesperia", "dist")) + sep;
    const hasMappedHesperiaSubstitution = scopedBuilds.some((build) =>
      build.substitutions.some((substitution) => {
        const originalPath = canonicalPath(substitution.originalPath);
        let output: WorkerCoverageOutput | undefined;

        try {
          output = originalPath.startsWith(hesperiaSourcePrefix)
            ? sourceToOutput(substitution.originalPath).output
            : outputs.get(originalPath);
        } catch {
          return false;
        }

        return (
          output !== undefined &&
          canonicalPath(output.originalPath).startsWith(hesperiaDistPrefix) &&
          typeof substitution.compiledPath === "string" &&
          canonicalPath(substitution.compiledPath) === canonicalPath(output.compiledPath)
        );
      }),
    );

    if (!hasMappedHesperiaSubstitution) {
      throw new Error("Fixture coverage did not substitute a Hesperia source module");
    }
  } catch (error) {
    operationFailed = true;
    operationError = error;
  } finally {
    let wrapperWasCurrent = false;

    try {
      wrapperWasCurrent = Bun.build === wrappedBuild;
    } catch (error) {
      restorationError = error;
    }

    let restored = false;

    try {
      restored = Reflect.set(Bun, "build", originalBuild);
    } catch (error) {
      restorationError ??= error;
    }

    let originalWasRestored = false;

    try {
      originalWasRestored = Bun.build === originalBuild;
    } catch (error) {
      restorationError ??= error;
    }

    if (!wrapperWasCurrent || !restored || !originalWasRestored) {
      restorationError ??= new Error("Fixture coverage could not restore Bun.build");
    }
  }

  if (operationFailed && restorationError) {
    throw new AggregateError(
      [operationError, restorationError],
      "Fixture coverage build and restoration failed",
    );
  }

  if (operationFailed) throw operationError;

  if (restorationError) throw restorationError;

  return { result, builds: scopedBuilds };
}
