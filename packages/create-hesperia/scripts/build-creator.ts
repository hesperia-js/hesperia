import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { GenMapping, addSegment, setSourceContent, toEncodedMap } from "@jridgewell/gen-mapping";
import remapping, { type SourceMapInput } from "@jridgewell/remapping";
import { decodedMappings, TraceMap } from "@jridgewell/trace-mapping";
import { parseSync } from "oxc-parser";
import { specializeAssertions } from "../../../scripts/assertion-specialization.ts";
import type {
  PreparedStagedPrivateTypeConfig,
  StagedPrivateTypeEmittedDeclarationAssociation,
} from "../../../scripts/staged-private-types.ts";

type JsonRecord = Record<string, unknown>;

interface SourceMapV3 extends JsonRecord {
  readonly version: 3;
  readonly file?: string;
  readonly names: string[];
  readonly sources: string[];
  readonly sourcesContent?: (string | null)[];
  readonly mappings: string;
  readonly sourceRoot?: string;
}

interface AstNode extends JsonRecord {
  readonly type: string;
  readonly range?: readonly [number, number];
}

interface TextRange {
  readonly start: number;
  readonly end: number;
}

interface TextEdit extends TextRange {
  readonly replacement: string;
}

interface TextPosition {
  readonly line: number;
  readonly column: number;
}

interface MappingEvent {
  readonly generatedOffset: number;
  readonly originalOffset: number | undefined;
  readonly priority: number;
  readonly unmapped: boolean;
}

interface TypeInputPin {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

type StagedPrivateTypePreparation = PreparedStagedPrivateTypeConfig;

interface CreatorBuildCallbacks {
  listFiles(root: string): Promise<string[]>;
  copyCommonOutputs(files: readonly string[]): Promise<void>;
  specializeOutputs(files: readonly string[]): Promise<void>;
}

interface CreatorBuildInput extends CreatorBuildCallbacks {
  readonly workspaceRoot: string;
  readonly packageRoot: string;
  readonly buildConfigPath: string;
  readonly tscPath: string;
  readonly stageRoot: string;
  readonly normalOutputRoot: string;
  readonly commonOutputRoot: string;
}

export interface CreatorBuildPreparation {
  verifyInputs(publishedOutputRoot: string): Promise<void>;
  dispose(): Promise<void>;
}

interface CompilerDiagnostic {
  readonly code: string;
  readonly severity: string;
  readonly message: string;
}

interface CompilerCompileResult {
  readonly code: string;
  readonly map: unknown;
  readonly diagnostics: readonly CompilerDiagnostic[];
}

interface CompilerProjectCompilation {
  readonly checking: {
    readonly diagnostics: readonly CompilerDiagnostic[];
  };
  readonly modules: ReadonlyMap<string, CompilerCompileResult>;
}

interface CompilerCheckingSession {
  readonly result: {
    readonly diagnostics: readonly CompilerDiagnostic[];
  };
  readonly views: ReadonlyMap<
    string,
    {
      readonly source: string;
      readonly generatedOffset: (offset: number) => number;
    }
  >;
  printCheckedJSDocType?: (request: {
    readonly filename: string;
    readonly start: number;
    readonly end: number;
    readonly kind: "identifier" | "parameter";
    readonly expectedText?: string;
  }) => Promise<
    | {
        readonly kind: "printed";
        readonly jsDocType: string;
        readonly templates: readonly string[];
      }
    | { readonly kind: "unresolved"; readonly reason: string }
  >;
  dispose(): Promise<void>;
}

interface CreatorCompilerApi {
  openTerminalCliProject(
    modules: readonly { readonly filename: string; readonly source: string }[],
    options: { readonly root: string },
  ): Promise<CompilerCheckingSession>;
  emitTerminalCliSession(session: CompilerCheckingSession): Promise<CompilerProjectCompilation>;
}

interface CreatorGeneratedView {
  readonly intermediatePath: string;
  readonly intermediateMapPath: string;
}

const CREATOR_VIEW_RUNTIME_MODULE = "hesperia:creator-terminal-runtime:v1";
const CREATOR_VIEW_RUNTIME_IMPORT = "./terminal/runtime.js";
const CREATOR_VIEW_TYPE_ROUTE = "#creator-view";
const CREATOR_VIEW_CONTRACT_TYPE_ROUTE = "#creator-view-contract";
const CREATOR_VIEW_FILE = "creator-view.js";
const CREATOR_VIEW_DECLARATION = "./dist/creator-view.d.ts";
const CREATOR_VIEW_CONTRACT_DECLARATION = "./dist/creator-view-contract.d.ts";
const CREATOR_CLI_MAIN_TYPE_ROUTE = "#hesperia-cli-main";
const CREATOR_CLI_MAIN_DECLARATION = "./dist/cli-main.d.ts";
const CREATOR_PACKAGE_RESOURCES_TYPE_ROUTE = "#hesperia-package-resources";
const CREATOR_PACKAGE_RESOURCES_DECLARATION = "./dist/package-resources.d.ts";
const CREATOR_PACKAGE_RESOURCES_RUNTIME = "./dist/package-resources.js";
const UPSTREAM_SOURCES = Object.freeze([
  "creator.ts",
  "package-resources.ts",
  "installer.ts",
  "creator-view-contract.ts",
  "terminal/runtime.ts",
]);

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNode(value: unknown): AstNode | undefined {
  return isRecord(value) && typeof value.type === "string" ? (value as AstNode) : undefined;
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex").toUpperCase();
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);
}

function samePath(left: string, right: string): boolean {
  const resolvedLeft = resolve(left);
  const resolvedRight = resolve(right);

  return process.platform === "win32"
    ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
    : resolvedLeft === resolvedRight;
}

function isInside(parent: string, child: string): boolean {
  const path = relative(resolve(parent), resolve(child));

  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function fail(message: string): never {
  throw new Error(`Creator profile build: ${message}`);
}

function nodeRange(node: AstNode, filename: string, source: string): TextRange {
  const range = node.range;

  if (
    !Array.isArray(range) ||
    range.length !== 2 ||
    !Number.isInteger(range[0]) ||
    !Number.isInteger(range[1]) ||
    range[0] < 0 ||
    range[1] < range[0] ||
    range[1] > source.length
  ) {
    fail(`${filename}: ${node.type} has an invalid parser range`);
  }

  return { start: range[0], end: range[1] };
}

function nodeArray(value: unknown): AstNode[] {
  return Array.isArray(value)
    ? value.map(asNode).filter((node): node is AstNode => node !== undefined)
    : [];
}

function childNodes(node: AstNode): AstNode[] {
  const children: AstNode[] = [];

  for (const [key, value] of Object.entries(node)) {
    if (key === "type" || key === "range" || key === "loc") continue;

    if (Array.isArray(value)) children.push(...nodeArray(value));
    else {
      const child = asNode(value);

      if (child) children.push(child);
    }
  }

  return children;
}

function descendants(root: AstNode): AstNode[] {
  const result: AstNode[] = [];
  const visit = (node: AstNode): void => {
    result.push(node);
    for (const child of childNodes(node)) visit(child);
  };

  visit(root);

  return result;
}

function identifierName(node: unknown): string | undefined {
  const value = asNode(node);

  return value?.type === "Identifier" && typeof value.name === "string" ? value.name : undefined;
}

function memberName(
  node: unknown,
): { readonly object: AstNode; readonly property: string } | undefined {
  const member = asNode(node);
  const object = asNode(member?.object);
  const property = identifierName(member?.property);

  if (member?.type !== "MemberExpression" || member.computed !== false || !object || !property)
    return undefined;

  return { object, property };
}

function parseModule(filename: string, source: string): AstNode {
  const parsed = parseSync(filename, source, {
    lang: "js",
    astType: "js",
    range: true,
    sourceType: "module",
  });

  if (parsed.errors.length > 0) {
    const first = parsed.errors[0];
    const label = first?.labels[0];
    const offset = label?.start;
    const location =
      typeof offset === "number" &&
      Number.isInteger(offset) &&
      offset >= 0 &&
      offset <= source.length
        ? offset
        : 0;

    fail(
      `${filename}:${location}: Oxc rejected emitted Creator JavaScript: ${first?.message ?? "unknown parser error"}`,
    );
  }

  const program = asNode(parsed.program);

  if (!program || program.type !== "Program" || program.sourceType !== "module") {
    fail(`${filename}: Oxc did not return an ECMAScript module`);
  }

  return program;
}

function mapObject(value: unknown, filename: string): SourceMapV3 {
  let parsed: unknown = value;

  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch (error) {
      fail(
        `${filename}: Compiler source map is invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (
    !isRecord(parsed) ||
    parsed.version !== 3 ||
    typeof parsed.mappings !== "string" ||
    !Array.isArray(parsed.sources) ||
    !parsed.sources.every((source) => typeof source === "string") ||
    !Array.isArray(parsed.names) ||
    !parsed.names.every((name) => typeof name === "string")
  ) {
    fail(`${filename}: Compiler did not provide a complete Source Map v3 object`);
  }

  if (parsed.sourceRoot !== undefined && typeof parsed.sourceRoot !== "string") {
    fail(filename + ": Compiler source map has an invalid sourceRoot");
  }

  if (
    !Array.isArray(parsed.sourcesContent) ||
    parsed.sourcesContent.length !== parsed.sources.length ||
    !parsed.sourcesContent.every((content) => typeof content === "string")
  ) {
    fail(`${filename}: Compiler map does not retain every authored source`);
  }

  return parsed as unknown as SourceMapV3;
}

function isWindowsRootRelativePath(value: string): boolean {
  if (process.platform !== "win32") return false;

  const first = value.charCodeAt(0);
  const second = value.charCodeAt(1);
  const startsWithSeparator = first === 47 || first === 92;

  if (!startsWithSeparator) return false;

  const hasUncPrefix = (first === 47 && second === 47) || (first === 92 && second === 92);

  if (!hasUncPrefix) return true;

  const uncParts = value.slice(2).replaceAll(String.fromCharCode(92), "/").split("/");

  return uncParts.length < 2 || uncParts[0]?.length === 0 || uncParts[1]?.length === 0;
}

function sourceMapPath(identity: string, filename: string): string {
  let sourcePath: string;

  if (/^file:/iu.test(identity)) {
    let sourceUrl: URL;

    try {
      sourceUrl = new URL(identity);
    } catch {
      fail(filename + ": Compiler map source identity is not a valid file URL");
    }

    if (
      sourceUrl.protocol !== "file:" ||
      sourceUrl.search.length > 0 ||
      sourceUrl.hash.length > 0
    ) {
      fail(
        filename +
          ": Compiler map source file URL must identify one local file without a query or fragment",
      );
    }

    try {
      sourcePath = fileURLToPath(sourceUrl);
    } catch {
      fail(filename + ": Compiler map source file URL cannot be converted to a local path");
    }
  } else {
    if (isWindowsRootRelativePath(identity)) {
      fail(
        filename +
          ": Compiler map source is a Windows root-relative path, not an absolute file identity",
      );
    }

    if (!isAbsolute(identity)) {
      fail(filename + ": Compiler map source must be an absolute native path or a valid file URL");
    }

    sourcePath = resolve(identity);
  }

  if (isWindowsRootRelativePath(sourcePath)) {
    fail(filename + ": Compiler map source file URL resolves to a Windows root-relative path");
  }

  if (!isAbsolute(sourcePath)) {
    fail(filename + ": Compiler map source does not resolve to an absolute native path");
  }

  return resolve(sourcePath);
}

function normalizeCompilerMapSourceIdentity(
  compilerMap: SourceMapV3,
  authoredPath: string,
  filename: string,
): SourceMapV3 {
  if (compilerMap.sourceRoot !== undefined && compilerMap.sourceRoot.length > 0) {
    fail(filename + ": Compiler map sourceRoot is not admitted; refusing to guess a source base");
  }

  if (compilerMap.sources.length !== 1) {
    fail(filename + ": terminal Compiler map must contain exactly one authored source");
  }

  const identity = compilerMap.sources[0];

  if (identity === undefined || identity.length === 0) {
    fail(filename + ": terminal Compiler map has no authored source identity");
  }

  const verifiedPath = sourceMapPath(identity, filename);

  if (!samePath(verifiedPath, authoredPath)) {
    fail(
      filename +
        ": terminal Compiler map source identity does not match the selected authored path",
    );
  }

  return {
    ...compilerMap,
    sources: [pathToFileURL(verifiedPath).href],
    sourceRoot: undefined,
  };
}

class PositionIndex {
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
      fail(`source map position ${line}:${column} is outside generated Creator JavaScript`);
    }

    return start + column;
  }

  positionAt(offset: number): TextPosition {
    if (!Number.isInteger(offset) || offset < 0 || offset > this.text.length) {
      fail(`generated Creator offset ${offset} is outside its source`);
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

function validateEdits(source: string, edits: readonly TextEdit[], filename: string): TextEdit[] {
  const sorted = [...edits].sort((left, right) => left.start - right.start || left.end - right.end);
  let cursor = 0;

  for (const edit of sorted) {
    if (
      !Number.isInteger(edit.start) ||
      !Number.isInteger(edit.end) ||
      edit.start < cursor ||
      edit.start < 0 ||
      edit.end < edit.start ||
      edit.end > source.length
    ) {
      fail(`${filename}: generated Creator edits overlap or have invalid UTF-16 ranges`);
    }

    cursor = edit.end;
  }

  return sorted;
}

function applyEdits(source: string, edits: readonly TextEdit[]): string {
  const parts: string[] = [];
  let cursor = 0;

  for (const edit of edits) {
    parts.push(source.slice(cursor, edit.start), edit.replacement);
    cursor = edit.end;
  }

  parts.push(source.slice(cursor));

  return parts.join("");
}

function outputOffsetForInput(offset: number, edits: readonly TextEdit[]): number | undefined {
  let delta = 0;

  for (const edit of edits) {
    if (offset < edit.start) return offset + delta;
    if (offset < edit.end) return undefined;

    delta += edit.replacement.length - (edit.end - edit.start);
  }

  return offset + delta;
}

function mapEvents(
  trace: TraceMap,
  inputCode: string,
  outputCode: string,
  edits: readonly TextEdit[],
  filename: string,
): MappingEvent[] {
  const inputPositions = new PositionIndex(inputCode);
  const outputPositions = new PositionIndex(outputCode);
  const events: MappingEvent[] = [];
  const decoded = decodedMappings(trace);

  for (let line = 0; line < decoded.length; line += 1) {
    for (const segment of decoded[line] ?? []) {
      const generatedColumn = segment[0];

      if (generatedColumn === undefined)
        fail(`${filename}: Compiler map has a missing generated column`);

      if (segment.length !== 1) {
        const sourceIndex = segment[1];

        if (
          (segment.length !== 4 && segment.length !== 5) ||
          sourceIndex === undefined ||
          sourceIndex < 0 ||
          sourceIndex >= trace.resolvedSources.length
        ) {
          fail(`${filename}: Compiler map has a malformed source segment`);
        }
      }

      const originalOffset = inputPositions.offsetAt(line, generatedColumn);
      const generatedOffset = outputOffsetForInput(originalOffset, edits);

      if (generatedOffset === undefined) continue;

      events.push({
        generatedOffset,
        originalOffset,
        priority: 0,
        unmapped: segment.length === 1,
      });
    }
  }

  let delta = 0;

  for (const edit of edits) {
    const generatedStart = edit.start + delta;
    const generatedEnd = generatedStart + edit.replacement.length;

    if (edit.end > edit.start || edit.replacement.length > 0) {
      events.push({
        generatedOffset: generatedStart,
        originalOffset: undefined,
        priority: 2,
        unmapped: true,
      });
    }

    if (edit.end > edit.start && generatedEnd <= outputCode.length) {
      events.push({
        generatedOffset: generatedEnd,
        originalOffset: edit.end,
        priority: 1,
        unmapped: false,
      });
    }

    delta += edit.replacement.length - (edit.end - edit.start);
  }

  events.sort(
    (left, right) => left.generatedOffset - right.generatedOffset || right.priority - left.priority,
  );
  const unique: MappingEvent[] = [];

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

function transformMap(
  inputCode: string,
  outputCode: string,
  inputMap: SourceMapV3,
  inputJavaScriptUrl: string,
  inputMapUrl: string,
  outputJavaScriptUrl: string,
  outputMapUrl: string,
  edits: readonly TextEdit[],
  filename: string,
): SourceMapV3 {
  const inputTrace = new TraceMap(inputMap as SourceMapInput, inputMapUrl);
  const inputContents = inputTrace.sourcesContent;

  if (
    inputTrace.resolvedSources.length !== inputMap.sources.length ||
    !inputContents ||
    inputContents.length !== inputTrace.resolvedSources.length ||
    !inputContents.every((content) => typeof content === "string")
  ) {
    fail(`${filename}: Compiler map lost an authored source during URL resolution`);
  }

  const mapping = new GenMapping({ file: outputJavaScriptUrl });

  setSourceContent(mapping, inputJavaScriptUrl, inputCode);
  const outputPositions = new PositionIndex(outputCode);
  const inputPositions = new PositionIndex(inputCode);

  for (const event of mapEvents(inputTrace, inputCode, outputCode, edits, filename)) {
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

  const editMap = toEncodedMap(mapping) as SourceMapV3;
  const originalMap: SourceMapV3 = {
    ...inputMap,
    file: inputJavaScriptUrl,
    sources: [...inputTrace.resolvedSources],
    sourceRoot: undefined,
  };
  const composed = remapping(
    [editMap as SourceMapInput, originalMap as SourceMapInput],
    () => null,
  );
  const result: SourceMapV3 = {
    ...mapObject(composed, filename),
    file: outputJavaScriptUrl,
    sourceRoot: undefined,
  };
  const resultTrace = new TraceMap(result as SourceMapInput, outputMapUrl);
  const resultContents = resultTrace.sourcesContent;

  if (
    !resultContents ||
    resultContents.length !== resultTrace.resolvedSources.length ||
    !resultContents.every((content) => typeof content === "string")
  ) {
    fail(`${filename}: transformed Compiler map does not retain every original source`);
  }

  return result;
}

function uniqueBinding(program: AstNode, base: string): string {
  const names = new Set(
    descendants(program).flatMap((node) => {
      return node.type === "Identifier" && typeof node.name === "string" ? [node.name] : [];
    }),
  );
  let candidate = base;
  let suffix = 0;

  while (names.has(candidate)) {
    suffix += 1;
    candidate = `${base}${suffix}`;
  }

  return candidate;
}

function importedRuntimeNamespace(program: AstNode, source: string, filename: string): string {
  const body = nodeArray(program.body);
  const runtimeImports = body.filter((node) => {
    if (node.type !== "ImportDeclaration") return false;
    const importedSource = asNode(node.source);

    return importedSource?.value === CREATOR_VIEW_RUNTIME_MODULE;
  });

  if (runtimeImports.length !== 1) {
    fail(
      `${filename}: terminal Compiler output must contain exactly one fixed Creator runtime import`,
    );
  }

  const specifiers = nodeArray(runtimeImports[0]!.specifiers);
  const namespaceBindings = specifiers.flatMap((specifier) => {
    if (specifier.type !== "ImportNamespaceSpecifier") return [];
    const name = identifierName(specifier.local);

    return name ? [name] : [];
  });

  if (namespaceBindings.length !== 1) {
    fail(`${filename}: fixed Creator runtime import must be one namespace import`);
  }

  const sourceNode = asNode(runtimeImports[0]!.source);

  if (!sourceNode) fail(`${filename}: fixed Creator runtime import has no source literal`);
  nodeRange(sourceNode, filename, source);

  return namespaceBindings[0]!;
}

async function generatedParameterJSDocEdits(input: {
  readonly filename: string;
  readonly generatedSource: string;
  readonly authoredSource: string;
  readonly sourceMap: TraceMap;
  readonly session: CompilerCheckingSession;
  readonly nodes: readonly AstNode[];
  readonly excludedFunctions: ReadonlySet<AstNode>;
}): Promise<TextEdit[]> {
  const viewEntries = [...input.session.views.entries()].filter(([filename]) =>
    samePath(filename, input.filename),
  );

  if (viewEntries.length !== 1) {
    fail(
      `${input.filename}: Creator checking session does not retain one exact authored checking view`,
    );
  }

  const view = viewEntries[0]![1];

  const printCheckedJSDocType = input.session.printCheckedJSDocType;

  if (typeof printCheckedJSDocType !== "function") {
    fail(`${input.filename}: Creator checking session cannot transfer authored parameter types`);
  }

  if (input.sourceMap.resolvedSources.length !== 1) {
    fail(`${input.filename}: Creator parameter mapping requires one exact authored source`);
  }

  const decoded = decodedMappings(input.sourceMap);
  const generatedPositions = new PositionIndex(input.generatedSource);
  const authoredPositions = new PositionIndex(input.authoredSource);
  const edits: TextEdit[] = [];
  const docs = new Map<
    AstNode,
    { readonly templates: string[]; readonly parameters: { name: string; type: string }[] }
  >();
  const authoredParameterOffsets = new Set<number>();

  for (const owner of input.nodes) {
    if (
      input.excludedFunctions.has(owner) ||
      (owner.type !== "ArrowFunctionExpression" &&
        owner.type !== "FunctionDeclaration" &&
        owner.type !== "FunctionExpression")
    ) {
      continue;
    }

    const ownerParameters = nodeArray(owner.params);

    if (ownerParameters.length === 0) continue;

    for (const parameter of ownerParameters) {
      const name = identifierName(parameter);

      if (name === undefined) continue;

      const range = nodeRange(parameter, input.filename, input.generatedSource);
      const position = generatedPositions.positionAt(range.start);
      const exactSegments = (decoded[position.line] ?? []).filter(
        (segment) => segment[0] === position.column,
      );

      if (exactSegments.length > 1) {
        fail(
          `${input.filename}: generated Creator parameter at ${position.line + 1}:${position.column + 1} has ambiguous source-map associations`,
        );
      }

      const segment = exactSegments[0];

      if (!segment || segment.length === 1) continue;

      if (
        (segment.length !== 4 && segment.length !== 5) ||
        segment[1] !== 0 ||
        !Number.isInteger(segment[2]) ||
        !Number.isInteger(segment[3])
      ) {
        fail(`${input.filename}: generated Creator parameter has a malformed source-map entry`);
      }

      const authoredOffset = authoredPositions.offsetAt(segment[2]!, segment[3]!);

      if (input.authoredSource.slice(authoredOffset, authoredOffset + name.length) !== name) {
        continue;
      }

      if (authoredParameterOffsets.has(authoredOffset)) {
        fail(
          `${input.filename}: authored Creator parameter at offset ${authoredOffset} maps to multiple generated parameters`,
        );
      }

      const checkedOffset = view.generatedOffset(authoredOffset);

      if (view.source.slice(checkedOffset, checkedOffset + name.length) !== name) {
        fail(
          `${input.filename}: authored Creator parameter at offset ${authoredOffset} has no exact checking-view association`,
        );
      }

      const result = await printCheckedJSDocType.call(input.session, {
        filename: input.filename,
        start: checkedOffset,
        end: checkedOffset + name.length,
        kind: "parameter",
        expectedText: name,
      });

      if (result.kind === "unresolved") {
        fail(`${input.filename}: cannot transfer authored parameter ${name}: ${result.reason}`);
      }

      if (
        result.kind !== "printed" ||
        typeof result.jsDocType !== "string" ||
        result.jsDocType.length === 0 ||
        !Array.isArray(result.templates) ||
        !result.templates.every(
          (template) => typeof template === "string" && template.length > 0,
        ) ||
        result.jsDocType.includes("*/") ||
        result.templates.some((template) => template.includes("*/"))
      ) {
        fail(`${input.filename}: Creator checker returned an invalid portable JSDoc type`);
      }

      const doc = docs.get(owner) ?? { templates: [], parameters: [] };

      for (const template of result.templates) {
        if (!doc.templates.includes(template)) doc.templates.push(template);
      }

      doc.parameters.push({ name, type: result.jsDocType });
      docs.set(owner, doc);
      authoredParameterOffsets.add(authoredOffset);
    }
  }

  for (const [owner, doc] of docs) {
    const range = nodeRange(owner, input.filename, input.generatedSource);
    const lines = [
      "/**",
      ...doc.templates.map((template) => ` * @template ${template}`),
      ...doc.parameters.map((parameter) => ` * @param {${parameter.type}} ${parameter.name}`),
      " */",
    ];

    edits.push({
      start: range.start,
      end: range.start,
      replacement: `${lines.join("\n")}\n`,
    });
  }

  return edits;
}

async function rewriteGeneratedView(
  source: string,
  filename: string,
  authoredSource: string,
  sourceMap: TraceMap,
  session: CompilerCheckingSession,
): Promise<{ readonly code: string; readonly edits: readonly TextEdit[] }> {
  const program = parseModule(filename, source);
  const runtimeName = importedRuntimeNamespace(program, source, filename);
  const nodes = descendants(program);
  const helperCalls = nodes.filter((node) => {
    if (node.type !== "CallExpression") return false;
    const member = memberName(node.callee);

    return member?.property === "defineComponent" && identifierName(member.object) === runtimeName;
  });
  const policyCalls = nodes.filter((node) => {
    if (node.type !== "CallExpression") return false;
    const member = memberName(node.callee);

    return (
      member?.property === "registerProjectPolicy" && identifierName(member.object) === runtimeName
    );
  });
  const defaultExports = nodeArray(program.body).filter(
    (node) => node.type === "ExportDefaultDeclaration",
  );

  if (helperCalls.length !== 1 || policyCalls.length !== 1 || defaultExports.length !== 1) {
    fail(
      `${filename}: generated Creator module must have one default export, component definition, and project-policy wrapper`,
    );
  }

  const helperCall = helperCalls[0]!;
  const policyCall = policyCalls[0]!;
  const exportNode = defaultExports[0]!;
  const helperArgs = nodeArray(helperCall.arguments);
  const policyArgs = nodeArray(policyCall.arguments);
  const factory = asNode(helperArgs[0]);
  const factoryParams = factory ? nodeArray(factory.params) : [];
  const exportDeclaration = asNode(exportNode.declaration);

  if (
    factory?.type !== "ArrowFunctionExpression" ||
    factory.async === true ||
    factoryParams.length !== 2 ||
    !factoryParams.every((parameter) => identifierName(parameter) !== undefined) ||
    policyArgs[0] !== helperCall ||
    !exportDeclaration ||
    !descendants(exportDeclaration).includes(helperCall) ||
    !descendants(exportDeclaration).includes(policyCall)
  ) {
    fail(
      `${filename}: generated component factory and policy wrapper differ from the selected Compiler shape`,
    );
  }

  const helperRange = nodeRange(helperCall, filename, source);
  const factoryRange = nodeRange(factory, filename, source);
  const exportRange = nodeRange(exportNode, filename, source);
  const declarationRange = nodeRange(exportDeclaration, filename, source);
  const runtimeSource = asNode(
    nodeArray(program.body).find(
      (node) =>
        node.type === "ImportDeclaration" &&
        asNode(node.source)?.value === CREATOR_VIEW_RUNTIME_MODULE,
    )?.source,
  );

  if (!runtimeSource) fail(`${filename}: fixed Creator runtime import source is missing`);

  const runtimeRange = nodeRange(runtimeSource, filename, source);
  const parameterTypingEdits = await generatedParameterJSDocEdits({
    filename,
    generatedSource: source,
    authoredSource,
    sourceMap,
    session,
    nodes,
    excludedFunctions: new Set([factory]),
  });
  const factoryName = uniqueBinding(program, "__hesperiaCreatorViewFactory");
  const definitionName = uniqueBinding(program, "__hesperiaCreatorViewDefinition");
  const prefix = source.slice(exportRange.start, declarationRange.start);

  if (!/^export\s+default\s*$/u.test(prefix)) {
    fail(`${filename}: default export prefix is not the selected ordinary ESM form`);
  }

  const factoryType =
    '(owner: import("hesperia/runtime").Owner<import("hesperia/runtime").RuntimeServices>, props: import("hesperia/runtime").ComponentProps<import("#creator-view-contract").CreatorViewProps>) => unknown';
  const definitionType =
    'import("hesperia/runtime").RuntimeComponent<import("#creator-view-contract").CreatorViewProps, unknown>';
  const edits: TextEdit[] = [
    ...parameterTypingEdits,
    {
      start: runtimeRange.start,
      end: runtimeRange.end,
      replacement: JSON.stringify(CREATOR_VIEW_RUNTIME_IMPORT),
    },
    {
      start: exportRange.start,
      end: declarationRange.start,
      replacement: `/** @type {${factoryType}} */\nlet ${factoryName};\n/** @type {${definitionType}} */\nlet ${definitionName};\nexport default `,
    },
    { start: helperRange.start, end: helperRange.start, replacement: `(${definitionName} = ` },
    { start: helperRange.end, end: helperRange.end, replacement: ")" },
    { start: factoryRange.start, end: factoryRange.start, replacement: `(${factoryName} = (` },
    { start: factoryRange.end, end: factoryRange.end, replacement: "))" },
  ];
  const ordered = validateEdits(source, edits, filename);
  const code = applyEdits(source, ordered);

  return { code, edits: ordered };
}

function sourceMapFooter(source: string, filename: string): string {
  const parsed = parseSync(filename, source, {
    lang: "js",
    astType: "js",
    range: true,
    sourceType: "module",
  });

  if (parsed.errors.length > 0) fail(`${filename}: cannot inspect Compiler map comments`);

  const comments = Array.isArray((parsed as unknown as JsonRecord).comments)
    ? (parsed as unknown as { readonly comments: readonly JsonRecord[] }).comments
    : [];
  const directives = comments.filter(
    (comment) =>
      typeof comment.value === "string" &&
      comment.value.trimStart().startsWith("# sourceMappingURL="),
  );

  if (directives.length > 0) {
    fail(`${filename}: terminal Compiler output already contains a sourceMappingURL directive`);
  }

  const separator =
    source.endsWith("\n") ||
    source.endsWith("\r") ||
    source.endsWith("\u2028") ||
    source.endsWith("\u2029")
      ? ""
      : "\n";

  return `${separator}//# sourceMappingURL=${CREATOR_VIEW_FILE}.map`;
}

async function emitCompilerView(
  workspaceRoot: string,
  packageRoot: string,
  viewSourcePath: string,
  sourceText: string,
  stageRoot: string,
  commonOutputRoot: string,
): Promise<CreatorGeneratedView> {
  const compilerPackageRoot = resolve(workspaceRoot, "packages", "compiler");
  const actualCompilerPackageRoot = await realpath(compilerPackageRoot);

  if (actualCompilerPackageRoot !== compilerPackageRoot) {
    fail(`Compiler package root resolves through a reparse path: ${compilerPackageRoot}`);
  }

  const compilerPackageManifestPath = join(compilerPackageRoot, "package.json");
  const compilerPackageManifestValue = JSON.parse(
    await readFile(compilerPackageManifestPath, "utf8"),
  ) as unknown;

  if (!isRecord(compilerPackageManifestValue))
    fail(`${compilerPackageManifestPath} is not a package manifest`);

  const compilerPackageManifest = compilerPackageManifestValue;

  if (compilerPackageManifest.name !== "@hesperia/compiler") {
    fail(`${compilerPackageManifestPath} is not the selected Hesperia Compiler package`);
  }

  let compilerUrl: string;

  try {
    compilerUrl = import.meta.resolve("@hesperia/compiler");
  } catch (error) {
    fail(
      `cannot resolve the dependency-ordered public @hesperia/compiler entry: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!compilerUrl.startsWith("file:"))
    fail(`Compiler entry is not a local file URL: ${compilerUrl}`);

  const compilerEntryPath = fileURLToPath(compilerUrl);
  const compilerEntry = await stat(compilerEntryPath).catch(() => undefined);

  if (!compilerEntry?.isFile()) {
    fail(`the dependency-ordered @hesperia/compiler stage has no emitted ${compilerEntryPath}`);
  }

  const actualCompilerEntryPath = await realpath(compilerEntryPath);
  const compilerDistRoot = resolve(compilerPackageRoot, "dist");

  if (!isInside(compilerDistRoot, actualCompilerEntryPath)) {
    fail(`resolved Compiler entry escapes its emitted dist: ${actualCompilerEntryPath}`);
  }

  compilerUrl = pathToFileURL(actualCompilerEntryPath).href;
  const compiler = (await import(compilerUrl)) as CreatorCompilerApi;

  if (
    typeof compiler.openTerminalCliProject !== "function" ||
    typeof compiler.emitTerminalCliSession !== "function"
  ) {
    fail("the emitted public Compiler entry does not expose the selected terminal project API");
  }

  const session = await compiler.openTerminalCliProject(
    [{ filename: viewSourcePath, source: sourceText }],
    { root: packageRoot },
  );

  let generatedView: CreatorGeneratedView | undefined;
  let operationError: unknown;
  let operationFailed = false;

  try {
    const blocking = session.result.diagnostics.filter((item) => item.severity === "error");

    if (blocking.length > 0) {
      fail(
        `terminal Compiler rejected the authored Creator view: ${blocking.map((item) => `${item.code}: ${item.message}`).join("; ")}`,
      );
    }

    const compilation = await compiler.emitTerminalCliSession(session);
    const diagnostics = compilation.checking.diagnostics.filter(
      (item) => item.severity === "error",
    );

    if (diagnostics.length > 0) {
      fail(
        `terminal Compiler rejected Creator view emission: ${diagnostics.map((item) => `${item.code}: ${item.message}`).join("; ")}`,
      );
    }

    const emitted = compilation.modules.get(viewSourcePath);

    if (
      !emitted ||
      emitted.code.length === 0 ||
      emitted.diagnostics.some((item) => item.severity === "error")
    ) {
      fail(`terminal Compiler did not emit the selected authored view ${viewSourcePath}`);
    }

    const compilerMap = normalizeCompilerMapSourceIdentity(
      mapObject(emitted.map, viewSourcePath),
      viewSourcePath,
      viewSourcePath,
    );
    const compilerOutputPath = join(stageRoot, "creator-view-compiler", CREATOR_VIEW_FILE);
    const compilerOutputMapPath = `${compilerOutputPath}.map`;
    const compilerOutputUrl = pathToFileURL(compilerOutputPath).href;
    const compilerMapUrl = pathToFileURL(compilerOutputMapPath).href;
    const trace = new TraceMap(compilerMap as SourceMapInput, compilerMapUrl);
    const compilerSourceContents = trace.sourcesContent;

    if (
      trace.resolvedSources.length !== 1 ||
      !compilerSourceContents ||
      compilerSourceContents.length !== 1 ||
      compilerSourceContents[0] !== sourceText
    ) {
      fail(
        `${viewSourcePath}: terminal Compiler map does not identify the exact authored view source`,
      );
    }

    let mappedSourcePath: string;

    try {
      const identity = trace.resolvedSources[0]!;

      mappedSourcePath = identity.startsWith("file:")
        ? fileURLToPath(identity)
        : isAbsolute(identity)
          ? resolve(identity)
          : resolve(dirname(viewSourcePath), identity);
    } catch {
      fail(`${viewSourcePath}: terminal Compiler map has an unsupported authored source identity`);
    }

    if (resolve(mappedSourcePath).toLowerCase() !== resolve(viewSourcePath).toLowerCase()) {
      fail(
        `${viewSourcePath}: terminal Compiler map does not resolve to the selected authored view path`,
      );
    }

    const runtimeRewritten = await rewriteGeneratedView(
      emitted.code,
      viewSourcePath,
      sourceText,
      trace,
      session,
    );
    const footer = sourceMapFooter(runtimeRewritten.code, viewSourcePath);
    const withFooter = `${runtimeRewritten.code}${footer}`;
    const allEdits = [
      ...runtimeRewritten.edits,
      { start: emitted.code.length, end: emitted.code.length, replacement: footer },
    ];
    const editInputPath = join(stageRoot, "creator-view-input", CREATOR_VIEW_FILE);
    const editInputMapPath = `${editInputPath}.map`;
    const editInputUrl = pathToFileURL(editInputPath).href;
    const editInputMapUrl = pathToFileURL(editInputMapPath).href;
    const editedMap = transformMap(
      emitted.code,
      withFooter,
      compilerMap,
      compilerOutputUrl,
      compilerMapUrl,
      editInputUrl,
      editInputMapUrl,
      validateEdits(emitted.code, allEdits, viewSourcePath),
      viewSourcePath,
    );

    await mkdir(dirname(compilerOutputPath), { recursive: true });
    await writeFile(compilerOutputPath, emitted.code, "utf8");
    await writeFile(compilerOutputMapPath, JSON.stringify(compilerMap), "utf8");
    await mkdir(dirname(editInputPath), { recursive: true });
    await writeFile(editInputPath, withFooter, "utf8");
    await writeFile(editInputMapPath, JSON.stringify(editedMap), "utf8");

    const devViewPath = join(commonOutputRoot, "development", CREATOR_VIEW_FILE);
    const devMapPath = `${devViewPath}.map`;
    const productionViewPath = join(commonOutputRoot, CREATOR_VIEW_FILE);
    const productionMapPath = `${productionViewPath}.map`;
    const result = specializeAssertions({
      filename: "create-hesperia/src/creator-view.tsx",
      sourceBytes: new TextEncoder().encode(withFooter),
      sourceMap: editedMap,
      originalJavaScriptUrl: editInputUrl,
      originalMapUrl: editInputMapUrl,
      developmentJavaScriptUrl: pathToFileURL(devViewPath).href,
      developmentMapUrl: pathToFileURL(devMapPath).href,
      productionJavaScriptUrl: pathToFileURL(productionViewPath).href,
      productionMapUrl: pathToFileURL(productionMapPath).href,
    });

    await mkdir(dirname(devViewPath), { recursive: true });
    await writeFile(devViewPath, result.development.code, "utf8");
    await writeFile(devMapPath, JSON.stringify(result.development.composedMap), "utf8");
    await writeFile(productionViewPath, result.production.code, "utf8");
    await writeFile(productionMapPath, JSON.stringify(result.production.composedMap), "utf8");

    generatedView = {
      intermediatePath: editInputPath,
      intermediateMapPath: editInputMapPath,
    };
  } catch (error) {
    operationError = error;
    operationFailed = true;
  }

  let disposeError: unknown;
  let disposeFailed = false;

  try {
    await session.dispose();
  } catch (error) {
    disposeError = error;
    disposeFailed = true;
  }

  if (operationFailed) {
    if (disposeFailed) {
      throw new AggregateError(
        [operationError, disposeError],
        "Creator Compiler emission failed and terminal session disposal also failed",
      );
    }

    throw operationError;
  }

  if (disposeFailed) throw disposeError;
  if (!generatedView) fail("Creator Compiler emission completed without a generated view result");

  return generatedView;
}

async function capturePin(filename: string): Promise<TypeInputPin> {
  const path = resolve(filename);
  const info = await stat(path).catch(() => undefined);

  if (!info?.isFile()) fail(`required Creator build input is not a regular file: ${path}`);

  const canonical = await realpath(path);

  if (canonical !== path) fail(`Creator build input resolves through a reparse path: ${path}`);

  const bytes = await readFile(path);

  return { path, bytes: bytes.byteLength, sha256: digest(bytes) };
}

async function readPinnedText(
  filename: string,
): Promise<{ readonly text: string; readonly bytes: Uint8Array; readonly pin: TypeInputPin }> {
  const pin = await capturePin(filename);
  const bytes = await readFile(pin.path);

  if (bytes.byteLength !== pin.bytes || digest(bytes) !== pin.sha256) {
    fail(`Creator build input changed while it was being read: ${pin.path}`);
  }

  let text: string;

  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail(`${pin.path} is not valid UTF-8`);
  }

  return { text, bytes, pin };
}

function addPin(pins: Map<string, TypeInputPin>, pin: TypeInputPin): void {
  const previous = pins.get(pin.path);

  if (previous && (previous.bytes !== pin.bytes || previous.sha256 !== pin.sha256)) {
    fail(`Creator build input changed while it was being captured: ${pin.path}`);
  }

  pins.set(pin.path, pin);
}

function selectedCommonDeclarationRoute(
  manifest: JsonRecord,
  key: string,
  declarationTarget: string,
  runtimeTarget: string,
): JsonRecord {
  const imports = manifest.imports;
  const route = isRecord(imports) ? imports[key] : undefined;

  if (
    !isRecord(route) ||
    Object.keys(route).length !== 2 ||
    route.types !== declarationTarget ||
    route.default !== runtimeTarget
  ) {
    fail(
      "Creator package imports[" +
        JSON.stringify(key) +
        "] must keep its selected common declaration and runtime routes",
    );
  }

  return route;
}

function selectedDeclarationRoute(manifest: JsonRecord, key: string, target: string): JsonRecord {
  const imports = manifest.imports;
  const route = isRecord(imports) ? imports[key] : undefined;

  if (
    !isRecord(route) ||
    route.types !== target ||
    typeof route.development !== "string" ||
    typeof route.default !== "string"
  ) {
    fail(
      `Creator package imports[${JSON.stringify(key)}] must keep its selected common declaration route ${target}`,
    );
  }

  const runtimePath =
    target.startsWith("./dist/") && target.endsWith(".d.ts")
      ? target.slice("./dist/".length).slice(0, -".d.ts".length) + ".js"
      : undefined;

  if (
    !runtimePath ||
    route.development !== `./dist/development/${runtimePath}` ||
    route.default !== `./dist/${runtimePath}`
  ) {
    fail(`Creator package imports[${JSON.stringify(key)}] has a mismatched runtime profile route`);
  }

  return route;
}

function requireSelectedCreatorSourceAlias(
  preparation: StagedPrivateTypePreparation,
  key: string,
  sourcePath: string,
  declarationTarget: string,
): void {
  const alias = preparation.selectedAliases.find((candidate) => candidate.key === key);

  if (
    alias === undefined ||
    alias.declarationTarget !== declarationTarget ||
    !samePath(alias.sourcePath, sourcePath)
  ) {
    fail(
      "Creator " +
        preparation.provenance.creatorPhase +
        " phase did not bind " +
        key +
        " to its selected package source",
    );
  }
}

async function creatorSourceInputs(
  packageRoot: string,
  stageRoot: string,
): Promise<{
  readonly sourceRoot: string;
  readonly viewPath: string;
  readonly viewText: string;
  readonly viewBytes: Uint8Array;
  readonly contractPath: string;
  readonly contractBytes: Uint8Array;
  readonly pins: Map<string, TypeInputPin>;
}> {
  const sourceRoot = join(packageRoot, "src");
  const pins = new Map<string, TypeInputPin>();
  const paths = [
    ...UPSTREAM_SOURCES.map((entry) => join(sourceRoot, entry)),
    join(sourceRoot, "creator-view.tsx"),
    join(sourceRoot, "creator-ui.ts"),
    join(sourceRoot, "terminal/host.ts"),
    join(sourceRoot, "terminal/session.ts"),
  ];
  const captured = new Map<string, string>();
  const capturedBytes = new Map<string, Uint8Array>();

  for (const filename of paths) {
    const { text, bytes, pin } = await readPinnedText(filename);

    addPin(pins, pin);
    captured.set(pin.path, text);
    capturedBytes.set(pin.path, bytes);
  }

  const viewPath = join(sourceRoot, "creator-view.tsx");
  const contractPath = join(sourceRoot, "creator-view-contract.ts");
  const stagePrefix = resolve(packageRoot, ".hesperia-profile-stage-");

  if (!isInside(packageRoot, stageRoot) || !stageRoot.startsWith(stagePrefix)) {
    fail(`Creator stage ${stageRoot} is not owned by the selected package build`);
  }

  return {
    sourceRoot,
    viewPath,
    viewText: captured.get(viewPath)!,
    viewBytes: capturedBytes.get(viewPath)!,
    contractPath,
    contractBytes: capturedBytes.get(contractPath)!,
    pins,
  };
}

async function writeBuildConfig(
  filename: string,
  extendsPath: string,
  options: {
    readonly files?: readonly string[];
    readonly rootDir: string;
    readonly outDir: string;
    readonly declarationDir: string;
    readonly sourceMap?: boolean;
    readonly inlineSources?: boolean;
    readonly declaration?: boolean;
    readonly emitDeclarationOnly?: boolean;
    readonly allowJs?: boolean;
    readonly checkJs?: boolean;
    readonly strict?: boolean;
    readonly noEmit?: boolean;
    readonly noEmitOnError?: boolean;
    readonly declarationMap?: boolean;
  },
): Promise<string> {
  const compilerOptions: JsonRecord = {
    rootDir: resolve(options.rootDir),
    outDir: resolve(options.outDir),
    declarationDir: resolve(options.declarationDir),
  };

  for (const key of [
    "sourceMap",
    "inlineSources",
    "declaration",
    "emitDeclarationOnly",
    "allowJs",
    "checkJs",
    "strict",
    "noEmit",
    "noEmitOnError",
    "declarationMap",
  ] as const) {
    const value = options[key];

    if (value !== undefined) compilerOptions[key] = value;
  }

  const config: JsonRecord = {
    extends: resolve(extendsPath),
    compilerOptions,
    include: options.files ? [] : undefined,
    files: options.files?.map((filename) => resolve(filename)),
    exclude: [],
  };

  await mkdir(dirname(filename), { recursive: true });
  await writeFile(filename, JSON.stringify(config, null, 2), { flag: "wx" });

  return filename;
}

async function runPinnedTypeScript(
  packageRoot: string,
  tscPath: string,
  configPath: string,
  flags: readonly string[] = [],
): Promise<void> {
  const compilerPath = resolve(tscPath);
  const compilerInfo = await stat(compilerPath).catch(() => undefined);

  if (!compilerInfo?.isFile()) fail(`pinned TypeScript CLI is missing: ${compilerPath}`);

  const process_ = Bun.spawn(
    [process.execPath, "run", compilerPath, "-p", configPath, "--pretty", "false", ...flags],
    { cwd: packageRoot, stdout: "inherit", stderr: "inherit" },
  );
  const status = await process_.exited;

  if (status !== 0)
    fail(`pinned TypeScript Creator stage ${configPath} exited with status ${status}`);
}

async function prepareTypeConfig(
  packageRoot: string,
  buildConfigPath: string,
  generatedConfigPath: string,
  creatorPhase: "creator-upstream" | "creator-view" | "creator-controller",
  emittedDeclarationAssociations: readonly StagedPrivateTypeEmittedDeclarationAssociation[] = [],
): Promise<StagedPrivateTypePreparation> {
  const mapper = await import("../../../scripts/staged-private-types.ts");

  return mapper.prepareStagedPrivateTypeConfig({
    packageRoot,
    buildConfigPath,
    generatedConfigPath,
    creatorPhase,
    ...(emittedDeclarationAssociations.length > 0 ? { emittedDeclarationAssociations } : {}),
  });
}

async function copyFiles(
  files: readonly string[],
  sourceRoot: string,
  outputRoot: string,
  filter: (relativePath: string) => boolean,
): Promise<void> {
  for (const sourcePath of files) {
    const relativePath = relative(sourceRoot, sourcePath);

    if (!filter(relativePath)) continue;

    const target = resolve(outputRoot, relativePath);

    if (!isInside(outputRoot, target))
      fail(`Creator staged copy escapes its output root: ${relativePath}`);

    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, await readFile(sourcePath));
  }
}

function declarationPathForTarget(root: string, target: string): string {
  if (!target.startsWith("./dist/") || !target.endsWith(".d.ts")) {
    fail(`selected Creator declaration target is not a common .d.ts under dist: ${target}`);
  }

  const output = resolve(root, target.slice("./dist/".length));

  if (!isInside(root, output))
    fail(`Creator declaration target escapes its staged root: ${target}`);

  return output;
}

async function readDeclaration(
  filename: string,
): Promise<{ readonly bytes: Uint8Array; readonly pin: TypeInputPin }> {
  const pin = await capturePin(filename);
  const bytes = await readFile(pin.path);

  return { bytes, pin };
}

function associationFromOutput(input: {
  readonly key: string;
  readonly declarationTarget: string;
  readonly producerStageRoot: string;
  readonly producerConfigPath: string;
  readonly producerOutputRoot: string;
  readonly producerInputPath: string;
  readonly producerSourcePath: string;
  readonly stagedDeclarationPath: string;
  readonly declarationBytes: Uint8Array;
  readonly sourceBytes: Uint8Array;
  readonly inputBytes: Uint8Array;
  readonly configBytes: Uint8Array;
}): StagedPrivateTypeEmittedDeclarationAssociation {
  return {
    key: input.key,
    declarationTarget: input.declarationTarget,
    producerStageRoot: input.producerStageRoot,
    producerConfigPath: input.producerConfigPath,
    producerConfigBytes: input.configBytes.byteLength,
    producerConfigSha256: digest(input.configBytes),
    producerOutputRoot: input.producerOutputRoot,
    producerInputPath: input.producerInputPath,
    producerInputBytes: input.inputBytes.byteLength,
    producerInputSha256: digest(input.inputBytes),
    producerSourcePath: input.producerSourcePath,
    producerSourceBytes: input.sourceBytes.byteLength,
    producerSourceSha256: digest(input.sourceBytes),
    stagedDeclarationPath: input.stagedDeclarationPath,
    declarationBytes: input.declarationBytes.byteLength,
    declarationSha256: digest(input.declarationBytes),
  };
}

async function copyProfileCheckTree(
  commonRoot: string,
  profileRoot: string,
  profileName: "development" | "production",
  checkRoot: string,
  files: readonly string[],
): Promise<string> {
  await mkdir(checkRoot, { recursive: true });
  const prefix = profileName === "development" ? "development/" : "";

  for (const filename of files) {
    const rel = relative(commonRoot, filename).replaceAll(sep, "/");
    const isDevelopment = rel.startsWith("development/");

    const isCommonDeclaration = rel.endsWith(".d.ts") && !isDevelopment;

    if (!isCommonDeclaration && profileName === "development" && !isDevelopment) continue;
    if (!isCommonDeclaration && profileName === "production" && isDevelopment) continue;

    let targetRelative: string;

    if (isDevelopment && !isCommonDeclaration) targetRelative = rel.slice(prefix.length);
    else targetRelative = rel;

    if (
      !(targetRelative.endsWith(".js") || targetRelative.endsWith(".js.map") || isCommonDeclaration)
    ) {
      continue;
    }

    const target = resolve(checkRoot, targetRelative);

    if (!isInside(checkRoot, target))
      fail(`Creator profile check file escapes its root: ${targetRelative}`);

    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, await readFile(filename));
  }

  const viewInput = join(checkRoot, CREATOR_VIEW_FILE);

  if (!(await stat(viewInput).catch(() => undefined))?.isFile()) {
    fail(`Creator ${profileName} profile check tree has no actual specialized view module`);
  }

  return viewInput;
}

function rebaseOutputPath(
  path: string,
  stagedOutputRoot: string,
  publishedOutputRoot: string,
): string {
  if (!isInside(stagedOutputRoot, path)) return path;

  return resolve(publishedOutputRoot, relative(stagedOutputRoot, path));
}

async function verifyPins(
  pins: Iterable<TypeInputPin>,
  label: string,
  stagedOutputRoot: string,
  publishedOutputRoot: string,
): Promise<void> {
  for (const expected of pins) {
    const path = rebaseOutputPath(expected.path, stagedOutputRoot, publishedOutputRoot);
    const bytes = await readFile(path).catch(() => undefined);

    if (!bytes || bytes.byteLength !== expected.bytes || digest(bytes) !== expected.sha256) {
      fail(`${label} input changed while verifying the staged or published output: ${path}`);
    }
  }
}

function retainPreparationInputs(
  preparations: readonly StagedPrivateTypePreparation[],
  pins: Map<string, TypeInputPin>,
): void {
  for (const preparation of preparations) {
    for (const pin of preparation.provenance.inputs) addPin(pins, pin);
  }
}

async function disposePreparations(
  preparations: readonly StagedPrivateTypePreparation[],
): Promise<void> {
  const failures: unknown[] = [];

  for (const preparation of [...preparations].reverse()) {
    try {
      await preparation.dispose();
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length > 0) {
    throw new AggregateError(
      failures,
      "Creator profile build could not dispose every staged type configuration",
    );
  }
}

async function associationForProducedDeclaration(input: {
  readonly key: string;
  readonly target: string;
  readonly stageRoot: string;
  readonly producer: StagedPrivateTypePreparation;
  readonly outputRoot: string;
  readonly producerInputPath: string;
  readonly producerSourcePath: string;
  readonly producerSourceBytes: Uint8Array;
  readonly producerInputBytes?: Uint8Array;
  readonly declarationPath: string;
}): Promise<StagedPrivateTypeEmittedDeclarationAssociation> {
  const [configuration, currentInput, declaration] = await Promise.all([
    readFile(input.producer.configPath),
    input.producerInputBytes
      ? Promise.resolve(input.producerInputBytes)
      : readFile(input.producerInputPath),
    readFile(input.declarationPath),
  ]);
  const producerInput = input.producerInputBytes ?? currentInput;
  const producerSource = input.producerSourceBytes;

  return associationFromOutput({
    key: input.key,
    declarationTarget: input.target,
    producerStageRoot: input.stageRoot,
    producerConfigPath: input.producer.configPath,
    producerOutputRoot: input.outputRoot,
    producerInputPath: input.producerInputPath,
    producerSourcePath: input.producerSourcePath,
    stagedDeclarationPath: input.declarationPath,
    declarationBytes: declaration,
    sourceBytes: producerSource,
    inputBytes: producerInput,
    configBytes: configuration,
  });
}

async function checkCreatorProfileView(input: {
  readonly build: CreatorBuildInput;
  readonly packageRoot: string;
  readonly stageRoot: string;
  readonly profileName: "development" | "production";
  readonly commonOutputRoot: string;
  readonly upstreamContractAssociation: StagedPrivateTypeEmittedDeclarationAssociation;
  readonly pins: Map<string, TypeInputPin>;
  readonly preparations: StagedPrivateTypePreparation[];
}): Promise<{
  readonly inputPath: string;
  readonly outputRoot: string;
  readonly declarationPath: string;
  readonly preparation: StagedPrivateTypePreparation;
}> {
  const checkRoot = join(input.stageRoot, "creator-view-check", input.profileName);
  const viewInput = await copyProfileCheckTree(
    input.commonOutputRoot,
    input.commonOutputRoot,
    input.profileName,
    checkRoot,
    await input.build.listFiles(input.commonOutputRoot),
  );
  const profileViewPath =
    input.profileName === "development"
      ? join(input.commonOutputRoot, "development", CREATOR_VIEW_FILE)
      : join(input.commonOutputRoot, CREATOR_VIEW_FILE);
  const profileMapPath = `${profileViewPath}.map`;
  const checkMapPath = `${viewInput}.map`;
  const [profileViewBytes, profileMapBytes, checkViewBytes, checkMapBytes] = await Promise.all([
    readFile(profileViewPath),
    readFile(profileMapPath),
    readFile(viewInput),
    readFile(checkMapPath),
  ]);

  if (!sameBytes(profileViewBytes, checkViewBytes) || !sameBytes(profileMapBytes, checkMapBytes)) {
    fail(
      `Creator ${input.profileName} profile checker did not receive the exact selected view JavaScript and map bytes`,
    );
  }

  for (const path of [profileViewPath, profileMapPath, viewInput, checkMapPath]) {
    addPin(input.pins, await capturePin(path));
  }

  const declarationRoot = join(input.stageRoot, "creator-view-types", input.profileName);
  const baseConfigPath = join(input.stageRoot, "creator-view-config", `${input.profileName}.json`);
  const generatedConfigPath = join(
    input.stageRoot,
    "creator-view-config",
    `${input.profileName}.generated.json`,
  );
  const baseConfig = await writeBuildConfig(baseConfigPath, input.build.buildConfigPath, {
    files: [viewInput],
    rootDir: checkRoot,
    outDir: declarationRoot,
    declarationDir: declarationRoot,
    allowJs: true,
    checkJs: true,
    strict: true,
    declaration: true,
    emitDeclarationOnly: true,
    noEmit: false,
    noEmitOnError: true,
    sourceMap: false,
    declarationMap: false,
  });
  const preparation = await prepareTypeConfig(
    input.packageRoot,
    baseConfig,
    generatedConfigPath,
    "creator-view",
    [input.upstreamContractAssociation],
  );

  input.preparations.push(preparation);

  if (
    preparation.selectedAliases.some(
      (alias) =>
        alias.key === CREATOR_CLI_MAIN_TYPE_ROUTE ||
        alias.key === CREATOR_PACKAGE_RESOURCES_TYPE_ROUTE,
    )
  ) {
    fail(
      "Creator " +
        input.profileName +
        " view checker selected a source alias outside its actual view program",
    );
  }

  retainPreparationInputs([preparation], input.pins);

  if (
    !preparation.selectedAliases.some(
      (alias) =>
        alias.key === CREATOR_VIEW_CONTRACT_TYPE_ROUTE &&
        alias.declarationTarget === CREATOR_VIEW_CONTRACT_DECLARATION,
    )
  ) {
    fail(
      `Creator ${input.profileName} view checker did not bind the selected emitted contract declaration`,
    );
  }

  const expectedTerminalDeclaration = join(dirname(viewInput), "terminal", "runtime.d.ts");
  const selectedTerminalJavaScript = join(dirname(viewInput), "terminal", "runtime.js");

  if (
    !preparation.provenance.programFiles.some((path) =>
      samePath(path, expectedTerminalDeclaration),
    ) ||
    preparation.provenance.programFiles.some((path) => samePath(path, selectedTerminalJavaScript))
  ) {
    fail(
      `Creator ${input.profileName} view checker must resolve ./terminal/runtime.js to the selected emitted terminal/runtime.d.ts`,
    );
  }

  if (
    preparation.provenance.deferredEmittedDeclarations.length !== 1 ||
    preparation.provenance.deferredEmittedDeclarations[0]?.key !== CREATOR_VIEW_TYPE_ROUTE
  ) {
    fail(
      `Creator ${input.profileName} view checker did not defer only the not-yet-produced view declaration`,
    );
  }

  await runPinnedTypeScript(input.packageRoot, input.build.tscPath, preparation.configPath);
  const declarationPath = join(declarationRoot, CREATOR_VIEW_FILE.replace(/\.js$/u, ".d.ts"));
  const declaration = await capturePin(declarationPath);

  addPin(input.pins, declaration);
  const producerInput = await capturePin(viewInput);

  addPin(input.pins, producerInput);

  return {
    inputPath: viewInput,
    outputRoot: declarationRoot,
    declarationPath,
    preparation,
  };
}

async function buildCreatorProfiles(input: CreatorBuildInput): Promise<CreatorBuildPreparation> {
  const packageRoot = await realpath(resolve(input.packageRoot));
  const workspaceRoot = await realpath(resolve(input.workspaceRoot));
  const stageRoot = resolve(input.stageRoot);

  if (
    packageRoot !== resolve(input.packageRoot) ||
    workspaceRoot !== resolve(input.workspaceRoot) ||
    !isInside(packageRoot, stageRoot) ||
    !stageRoot.startsWith(join(packageRoot, ".hesperia-profile-stage-"))
  ) {
    fail("Creator build roots must be canonical and package-owned");
  }

  const sourceInputs = await creatorSourceInputs(packageRoot, stageRoot);
  const packageManifestPath = join(packageRoot, "package.json");
  const manifestRead = await readPinnedText(packageManifestPath);
  let manifest: JsonRecord;

  try {
    manifest = JSON.parse(manifestRead.text) as JsonRecord;
  } catch {
    fail(`${packageManifestPath} is not valid UTF-8 JSON`);
  }

  if (manifest.name !== "create-hesperia")
    fail(`${packageManifestPath} changed Creator package identity`);

  selectedDeclarationRoute(manifest, CREATOR_VIEW_TYPE_ROUTE, CREATOR_VIEW_DECLARATION);
  selectedDeclarationRoute(
    manifest,
    CREATOR_VIEW_CONTRACT_TYPE_ROUTE,
    CREATOR_VIEW_CONTRACT_DECLARATION,
  );
  selectedDeclarationRoute(manifest, CREATOR_CLI_MAIN_TYPE_ROUTE, CREATOR_CLI_MAIN_DECLARATION);
  selectedCommonDeclarationRoute(
    manifest,
    CREATOR_PACKAGE_RESOURCES_TYPE_ROUTE,
    CREATOR_PACKAGE_RESOURCES_DECLARATION,
    CREATOR_PACKAGE_RESOURCES_RUNTIME,
  );

  const pins = new Map(sourceInputs.pins);

  addPin(pins, manifestRead.pin);
  const preparations: StagedPrivateTypePreparation[] = [];
  const upstreamDeclarationRoot = join(stageRoot, "creator-upstream-declarations");
  const upstreamDeclarationConfigPath = join(stageRoot, "creator-upstream-declarations.json");
  const upstreamDeclarationGeneratedConfigPath = join(
    stageRoot,
    "creator-upstream-declarations.generated.json",
  );
  const upstreamDeclarationBase = await writeBuildConfig(
    upstreamDeclarationConfigPath,
    input.buildConfigPath,
    {
      files: UPSTREAM_SOURCES.map((filename) => join(sourceInputs.sourceRoot, filename)),
      rootDir: sourceInputs.sourceRoot,
      outDir: upstreamDeclarationRoot,
      declarationDir: upstreamDeclarationRoot,
      declaration: true,
      emitDeclarationOnly: true,
      noEmit: false,
      noEmitOnError: true,
      sourceMap: false,
    },
  );
  let disposed = false;

  try {
    const upstreamDeclarationPreparation = await prepareTypeConfig(
      packageRoot,
      upstreamDeclarationBase,
      upstreamDeclarationGeneratedConfigPath,
      "creator-upstream",
    );

    preparations.push(upstreamDeclarationPreparation);
    requireSelectedCreatorSourceAlias(
      upstreamDeclarationPreparation,
      CREATOR_PACKAGE_RESOURCES_TYPE_ROUTE,
      join(sourceInputs.sourceRoot, "package-resources.ts"),
      CREATOR_PACKAGE_RESOURCES_DECLARATION,
    );

    if (
      upstreamDeclarationPreparation.selectedAliases.some(
        (alias) => alias.key === CREATOR_CLI_MAIN_TYPE_ROUTE,
      )
    ) {
      fail(
        "Creator upstream phase must leave the later CLI main source outside its configured program",
      );
    }

    retainPreparationInputs([upstreamDeclarationPreparation], pins);

    if (
      upstreamDeclarationPreparation.provenance.deferredEmittedDeclarations.length !== 2 ||
      !upstreamDeclarationPreparation.provenance.deferredEmittedDeclarations.some(
        (item) => item.key === CREATOR_VIEW_TYPE_ROUTE,
      ) ||
      !upstreamDeclarationPreparation.provenance.deferredEmittedDeclarations.some(
        (item) => item.key === CREATOR_VIEW_CONTRACT_TYPE_ROUTE,
      )
    ) {
      fail(
        "Creator upstream checker must defer exactly the view and contract emitted declarations",
      );
    }

    await runPinnedTypeScript(
      packageRoot,
      input.tscPath,
      upstreamDeclarationPreparation.configPath,
    );
    const upstreamContractDeclarationPath = declarationPathForTarget(
      upstreamDeclarationRoot,
      CREATOR_VIEW_CONTRACT_DECLARATION,
    );
    const upstreamContractDeclaration = await readDeclaration(upstreamContractDeclarationPath);

    addPin(pins, upstreamContractDeclaration.pin);

    const upstreamCompilerConfigPath = join(stageRoot, "creator-upstream-javascript.json");
    const upstreamCompilerGeneratedConfigPath = join(
      stageRoot,
      "creator-upstream-javascript.generated.json",
    );
    const upstreamCompilerBase = await writeBuildConfig(
      upstreamCompilerConfigPath,
      input.buildConfigPath,
      {
        files: UPSTREAM_SOURCES.map((filename) => join(sourceInputs.sourceRoot, filename)),
        rootDir: sourceInputs.sourceRoot,
        outDir: input.normalOutputRoot,
        declarationDir: upstreamDeclarationRoot,
        declaration: true,
        emitDeclarationOnly: false,
        noEmit: false,
        noEmitOnError: true,
        sourceMap: true,
        inlineSources: true,
      },
    );
    const upstreamCompilerPreparation = await prepareTypeConfig(
      packageRoot,
      upstreamCompilerBase,
      upstreamCompilerGeneratedConfigPath,
      "creator-upstream",
    );

    preparations.push(upstreamCompilerPreparation);
    retainPreparationInputs([upstreamCompilerPreparation], pins);
    await rm(input.normalOutputRoot, { recursive: true, force: true });
    await mkdir(input.normalOutputRoot, { recursive: true });
    await runPinnedTypeScript(packageRoot, input.tscPath, upstreamCompilerPreparation.configPath);

    const repeatedContract = await readDeclaration(upstreamContractDeclarationPath);

    if (
      repeatedContract.pin.sha256 !== upstreamContractDeclaration.pin.sha256 ||
      repeatedContract.pin.bytes !== upstreamContractDeclaration.pin.bytes
    ) {
      fail("Creator normal upstream TSC output changed the declaration-only contract bytes");
    }

    const upstreamDeclarations = await input.listFiles(upstreamDeclarationRoot);

    await copyFiles(
      upstreamDeclarations,
      upstreamDeclarationRoot,
      input.commonOutputRoot,
      (relativePath) => relativePath.endsWith(".d.ts"),
    );
    const upstreamNormalFiles = await input.listFiles(input.normalOutputRoot);

    await input.copyCommonOutputs(upstreamNormalFiles);
    await input.specializeOutputs(upstreamNormalFiles);

    const upstreamProfilePins: TypeInputPin[] = [];

    for (const filename of await input.listFiles(input.commonOutputRoot)) {
      const relativePath = relative(input.commonOutputRoot, filename).replaceAll(sep, "/");

      if (relativePath.endsWith(".js") || relativePath.endsWith(".js.map")) {
        const pin = await capturePin(filename);

        upstreamProfilePins.push(pin);
      }
    }

    const generatedView = await emitCompilerView(
      workspaceRoot,
      packageRoot,
      sourceInputs.viewPath,
      sourceInputs.viewText,
      stageRoot,
      input.commonOutputRoot,
    );

    addPin(pins, await capturePin(generatedView.intermediatePath));
    addPin(pins, await capturePin(generatedView.intermediateMapPath));

    const upstreamContractAssociation = await associationForProducedDeclaration({
      key: CREATOR_VIEW_CONTRACT_TYPE_ROUTE,
      target: CREATOR_VIEW_CONTRACT_DECLARATION,
      stageRoot,
      producer: upstreamDeclarationPreparation,
      outputRoot: upstreamDeclarationRoot,
      producerInputPath: sourceInputs.contractPath,
      producerSourcePath: sourceInputs.contractPath,
      producerInputBytes: sourceInputs.contractBytes,
      producerSourceBytes: sourceInputs.contractBytes,
      declarationPath: upstreamContractDeclarationPath,
    });

    const developmentView = await checkCreatorProfileView({
      build: input,
      packageRoot,
      stageRoot,
      profileName: "development",
      commonOutputRoot: input.commonOutputRoot,
      upstreamContractAssociation,
      pins,
      preparations,
    });
    const productionView = await checkCreatorProfileView({
      build: input,
      packageRoot,
      stageRoot,
      profileName: "production",
      commonOutputRoot: input.commonOutputRoot,
      upstreamContractAssociation,
      pins,
      preparations,
    });
    const developmentDeclaration = await readFile(developmentView.declarationPath);
    const productionDeclaration = await readFile(productionView.declarationPath);

    if (!sameBytes(developmentDeclaration, productionDeclaration)) {
      fail(
        "Creator development and default view JavaScript emitted different common declaration bytes",
      );
    }

    const commonViewDeclarationPath = declarationPathForTarget(
      input.commonOutputRoot,
      CREATOR_VIEW_DECLARATION,
    );

    await mkdir(dirname(commonViewDeclarationPath), { recursive: true });
    await writeFile(commonViewDeclarationPath, productionDeclaration);
    const commonViewDeclaration = await capturePin(commonViewDeclarationPath);

    addPin(pins, commonViewDeclaration);

    const productionInputBytes = await readFile(productionView.inputPath);
    const viewDeclarationAssociation = await associationForProducedDeclaration({
      key: CREATOR_VIEW_TYPE_ROUTE,
      target: CREATOR_VIEW_DECLARATION,
      stageRoot,
      producer: productionView.preparation,
      outputRoot: productionView.outputRoot,
      producerInputPath: productionView.inputPath,
      producerSourcePath: sourceInputs.viewPath,
      producerSourceBytes: sourceInputs.viewBytes,
      producerInputBytes: productionInputBytes,
      declarationPath: productionView.declarationPath,
    });

    addPin(pins, {
      path: productionView.inputPath,
      bytes: productionInputBytes.byteLength,
      sha256: digest(productionInputBytes),
    });

    await rm(input.normalOutputRoot, { recursive: true, force: true });
    await mkdir(input.normalOutputRoot, { recursive: true });
    const controllerBaseConfigPath = join(stageRoot, "creator-controller.json");
    const controllerGeneratedConfigPath = join(stageRoot, "creator-controller.generated.json");
    const controllerBaseConfig = await writeBuildConfig(
      controllerBaseConfigPath,
      input.buildConfigPath,
      {
        rootDir: sourceInputs.sourceRoot,
        outDir: input.normalOutputRoot,
        declarationDir: input.normalOutputRoot,
        declaration: true,
        emitDeclarationOnly: false,
        noEmit: false,
        noEmitOnError: true,
        sourceMap: true,
        inlineSources: true,
      },
    );
    const controllerPreparation = await prepareTypeConfig(
      packageRoot,
      controllerBaseConfig,
      controllerGeneratedConfigPath,
      "creator-controller",
      [viewDeclarationAssociation, upstreamContractAssociation],
    );

    preparations.push(controllerPreparation);
    requireSelectedCreatorSourceAlias(
      controllerPreparation,
      CREATOR_CLI_MAIN_TYPE_ROUTE,
      join(sourceInputs.sourceRoot, "cli-main.ts"),
      CREATOR_CLI_MAIN_DECLARATION,
    );
    requireSelectedCreatorSourceAlias(
      controllerPreparation,
      CREATOR_PACKAGE_RESOURCES_TYPE_ROUTE,
      join(sourceInputs.sourceRoot, "package-resources.ts"),
      CREATOR_PACKAGE_RESOURCES_DECLARATION,
    );
    retainPreparationInputs([controllerPreparation], pins);

    const expectedAliasKeys = new Set(
      controllerPreparation.selectedAliases.map((alias) => alias.key),
    );

    if (
      !expectedAliasKeys.has(CREATOR_VIEW_TYPE_ROUTE) ||
      !expectedAliasKeys.has(CREATOR_VIEW_CONTRACT_TYPE_ROUTE) ||
      controllerPreparation.provenance.deferredEmittedDeclarations.length !== 0
    ) {
      fail("Creator controller TSC must consume both completed common emitted declarations");
    }

    await runPinnedTypeScript(packageRoot, input.tscPath, controllerPreparation.configPath);
    const finalFiles = await input.listFiles(input.normalOutputRoot);
    const finalJavaScript = finalFiles.filter((filename) => extname(filename) === ".js");

    if (
      !finalJavaScript.some(
        (filename) => relative(input.normalOutputRoot, filename) === "creator-ui.js",
      )
    ) {
      fail("ordinary Creator TSC did not emit the selected controller module creator-ui.js");
    }

    if (
      finalJavaScript.some(
        (filename) => relative(input.normalOutputRoot, filename) === CREATOR_VIEW_FILE,
      )
    ) {
      fail("authored creator-view.tsx entered the ordinary TypeScript source program");
    }

    const finalContractDeclarationPath = join(input.normalOutputRoot, "creator-view-contract.d.ts");
    const finalContractDeclaration = await readFile(finalContractDeclarationPath).catch(
      () => undefined,
    );

    if (
      !finalContractDeclaration ||
      !sameBytes(finalContractDeclaration, upstreamContractDeclaration.bytes)
    ) {
      fail("ordinary Creator TSC did not preserve the upstream common contract declaration bytes");
    }

    await input.copyCommonOutputs(finalFiles);
    await input.specializeOutputs(finalFiles);

    for (const expected of upstreamProfilePins) {
      const actual = await capturePin(expected.path);

      if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
        fail(
          `final Creator TSC changed an already checked same-profile upstream module: ${expected.path}`,
        );
      }
    }

    const finalViewDeclaration = await capturePin(commonViewDeclarationPath);

    if (
      finalViewDeclaration.bytes !== commonViewDeclaration.bytes ||
      finalViewDeclaration.sha256 !== commonViewDeclaration.sha256
    ) {
      fail("ordinary Creator emission overwrote the checked common view declaration");
    }

    const generatedStageFiles = await input.listFiles(stageRoot);

    for (const filename of generatedStageFiles) addPin(pins, await capturePin(filename));

    const retainedPins = [...pins.values()];
    const preparation: CreatorBuildPreparation = {
      async verifyInputs(publishedOutputRoot) {
        await verifyPins(
          retainedPins,
          "Creator profile",
          input.commonOutputRoot,
          publishedOutputRoot,
        );
      },
      async dispose() {
        if (disposed) return;
        disposed = true;
        await disposePreparations(preparations);
      },
    };

    return preparation;
  } catch (error) {
    if (!disposed) {
      disposed = true;

      try {
        await disposePreparations(preparations);
      } catch (disposeError) {
        throw new AggregateError(
          [error, disposeError],
          "Creator profile build failed and staged config cleanup was incomplete",
        );
      }
    }

    throw error;
  }
}

export { buildCreatorProfiles };
