import { parseSync } from "oxc-parser";
import { GenMapping, addSegment, setSourceContent, toEncodedMap } from "@jridgewell/gen-mapping";
import remapping, { type EncodedSourceMap } from "@jridgewell/remapping";
import { decodedMappings, TraceMap } from "@jridgewell/trace-mapping";
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { CoverageFile } from "./ci/coverage-collector.ts";

const DEVELOPMENT_IDENTIFIER = "__HESPERIA_DEV__";
const WARNING_SELECTOR_OWNER_DIGEST =
  "5DDA2D6579F830275C6933DC91684EB1BFC23BF919D5F3EDE023C88B6F024107";
const WARNING_SELECTOR_OWNER_ROLE = "packages/hesperia/src/runtime/dom.ts";
const coverageAssertionOwners = new Map([
  [
    "packages/hesperia/src/client.ts",
    "C4EC3B8068227AFBA34A5263B08A42C8F7EBE7ADBE4BC23CC96A248201788CA7",
  ],
  [
    "packages/hesperia/src/runtime/owner.ts",
    "3A00F18D4B73F949B1B2E4AC2B94A963F21B9BF47552F6626EEFF1D7146A5CF4",
  ],
  [WARNING_SELECTOR_OWNER_ROLE, WARNING_SELECTOR_OWNER_DIGEST],
]);

interface AstNode extends Record<string, unknown> {
  readonly type: string;
}

interface ParsedComment {
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

interface ParsedModule {
  readonly program: AstNode;
  readonly comments: readonly ParsedComment[];
}

interface SourceMapV3 extends Readonly<EncodedSourceMap> {
  readonly x_google_ignoreList?: number[];
}

interface OriginalTypeScriptSourceMap extends SourceMapV3 {
  readonly file: string;
  readonly sources: string[];
  readonly sourcesContent: string[];
}

interface AssertionCoverageEvidence {
  readonly path: string;
  readonly instrumentedCode: string;
  readonly seed: Pick<CoverageFile, "path" | "s" | "f" | "b">;
}

export interface AssertionSpecializationInput {
  /** Path used in source-located admission errors. */
  readonly filename: string;
  /** UTF-8 bytes from the normal TypeScript JavaScript output. */
  readonly sourceBytes: Uint8Array;
  /** The genuine normal-TypeScript source map object or its JSON text. */
  readonly sourceMap: SourceMapV3 | string;
  /** Absolute file URL of the original normal-TypeScript JavaScript. */
  readonly originalJavaScriptUrl: string;
  /** Absolute file URL of the original normal-TypeScript map. */
  readonly originalMapUrl: string;
  /** Absolute file URL for the development JavaScript output. */
  readonly developmentJavaScriptUrl: string;
  /** Absolute file URL for the development map output. */
  readonly developmentMapUrl: string;
  /** Absolute file URL for the production JavaScript output. */
  readonly productionJavaScriptUrl: string;
  /** Absolute file URL for the production map output. */
  readonly productionMapUrl: string;
  /** Genuine same-file Istanbul input from the editor coverage stage. */
  readonly coverage?: AssertionCoverageEvidence;
}

export interface AssertionSpecializationOutput {
  readonly code: string;
  /** Map from specialized JavaScript back to the original TypeScript JavaScript. */
  readonly editMap: SourceMapV3;
  /** Map composed through the original TypeScript JavaScript-to-TypeScript map. */
  readonly composedMap: SourceMapV3;
}

export interface AssertionSpecializationResult {
  readonly development: AssertionSpecializationOutput;
  readonly production: AssertionSpecializationOutput;
}

interface TextPosition {
  readonly line: number;
  readonly column: number;
}

interface Range {
  readonly start: number;
  readonly end: number;
}

interface AstVisit {
  readonly node: AstNode;
  readonly parent: AstNode | undefined;
  readonly key: string | undefined;
  readonly index: number | undefined;
  readonly path: string;
  readonly parentPath: string;
}

interface GuardRecord {
  readonly node: AstNode;
  readonly range: Range;
  readonly testRange: Range;
  readonly statementKey: string;
  readonly conditionIdentifiers: readonly AstNode[];
}

interface WarningSelectorRecord {
  readonly node: AstNode;
  readonly range: Range;
  readonly testRange: Range;
  readonly statementKey: string;
  readonly conditionIdentifiers: readonly AstNode[];
}

interface WarningOwnerSource {
  readonly index: number;
  readonly content: string;
}

interface PlannedEdit extends Range {
  readonly replacement: string;
  readonly ownerKey: string;
  readonly kind:
    | "condition"
    | "erased-guard"
    | "warning-condition"
    | "erased-warning-selector"
    | "source-map-link";
}

interface MappingEvent {
  readonly generatedOffset: number;
  readonly originalOffset: number | undefined;
  readonly priority: number;
  readonly unmapped: boolean;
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
      throw new Error(`Invalid generated source-map position ${line}:${column}`);
    }

    return start + column;
  }

  positionAt(offset: number): TextPosition {
    if (offset < 0 || offset > this.text.length) {
      throw new Error(`Invalid source offset ${offset}`);
    }

    let low = 0;
    let high = this.lineStarts.length;

    while (low < high) {
      const middle = (low + high) >>> 1;
      const start = this.lineStarts[middle];

      if (start !== undefined && start <= offset) low = middle + 1;
      else high = middle;
    }

    const line = Math.max(0, low - 1);
    const start = this.lineStarts[line] ?? 0;

    return { line, column: offset - start };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function isEncodedSourceMap(value: unknown): value is SourceMapV3 {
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

function isOriginalTypeScriptSourceMap(value: unknown): value is OriginalTypeScriptSourceMap {
  return (
    isEncodedSourceMap(value) &&
    typeof value.file === "string" &&
    isStringArray(value.sources) &&
    isStringArray(value.sourcesContent) &&
    value.sourcesContent.length === value.sources.length
  );
}

function asNode(value: unknown): AstNode | undefined {
  if (!isRecord(value) || typeof value.type !== "string") return undefined;

  return value as AstNode;
}

function nodeRange(node: AstNode, filename: string, source: string): Range {
  const range = node.range;

  if (
    !Array.isArray(range) ||
    range.length !== 2 ||
    typeof range[0] !== "number" ||
    typeof range[1] !== "number"
  ) {
    return reject(filename, source, 0, `${node.type} is missing parser source ranges`);
  }

  return { start: range[0], end: range[1] };
}

function sourceLocation(index: PositionIndex, offset: number): TextPosition {
  const position = index.positionAt(offset);

  return { line: position.line + 1, column: position.column + 1 };
}

function reject(filename: string, source: string, offset: number, reason: string): never {
  const location = sourceLocation(new PositionIndex(source), offset);

  throw new Error(`${filename}:${location.line}:${location.column}: ${reason}`);
}

function parserMessage(error: unknown): string {
  if (isRecord(error) && typeof error.message === "string") return error.message;

  return "unknown parser error";
}

function parserErrorOffset(error: unknown, source: string): number {
  if (!isRecord(error) || !Array.isArray(error.labels)) return 0;

  for (const label of error.labels) {
    if (!isRecord(label) || typeof label.start !== "number" || typeof label.end !== "number")
      continue;

    if (label.start < 0 || label.end < label.start || label.end > source.length) continue;

    return label.start;
  }

  return 0;
}

function parseModule(filename: string, source: string): ParsedModule {
  let parsed: ReturnType<typeof parseSync>;

  try {
    parsed = parseSync(filename, source, {
      lang: "js",
      astType: "js",
      sourceType: "module",
      range: true,
    });
  } catch (error) {
    return reject(
      filename,
      source,
      0,
      `Oxc could not parse the emitted module: ${parserMessage(error)}`,
    );
  }

  if (parsed.errors.length > 0) {
    const first = parsed.errors[0];
    const offset = parserErrorOffset(first, source);

    return reject(
      filename,
      source,
      offset,
      `Oxc rejected the emitted module: ${parserMessage(first)}`,
    );
  }

  const program = asNode(parsed.program);

  if (!program || program.sourceType !== "module") {
    return reject(filename, source, 0, "Oxc did not return an ESM Program for the emitted module");
  }

  const rawComments = (parsed as unknown as { readonly comments?: unknown }).comments;
  const comments: ParsedComment[] = [];

  if (Array.isArray(rawComments)) {
    for (const comment of rawComments) {
      if (!isRecord(comment) || typeof comment.value !== "string") continue;

      const range = Array.isArray(comment.range) ? comment.range : undefined;
      const start = typeof comment.start === "number" ? comment.start : range?.[0];
      const end = typeof comment.end === "number" ? comment.end : range?.[1];

      if (typeof start !== "number" || typeof end !== "number") continue;

      comments.push({
        value: comment.value,
        start,
        end,
      });
    }
  }

  return { program, comments };
}

function visitAst(root: AstNode, callback: (visit: AstVisit) => void): void {
  const visit = (
    value: unknown,
    parent: AstNode | undefined,
    key: string | undefined,
    index: number | undefined,
    path: string,
    parentPath: string,
  ): void => {
    const node = asNode(value);

    if (!node) return;

    callback({ node, parent, key, index, path, parentPath });

    for (const [childKey, child] of Object.entries(node)) {
      if (childKey === "type" || childKey === "range" || childKey === "loc") continue;

      if (Array.isArray(child)) {
        child.forEach((item, childIndex) => {
          visit(
            item,
            node,
            childKey,
            childIndex,
            `${path}/${node.type}.${childKey}[${childIndex}]`,
            path,
          );
        });
      } else {
        visit(child, node, childKey, undefined, `${path}/${node.type}.${childKey}`, path);
      }
    }
  };

  visit(root, undefined, undefined, undefined, root.type, "");
}

function isStatementList(parent: AstNode, key: string | undefined): boolean {
  if (key === "body" && (parent.type === "Program" || parent.type === "BlockStatement"))
    return true;

  if (key === "body" && parent.type === "StaticBlock") return true;

  return key === "consequent" && parent.type === "SwitchCase";
}

function statementKey(visit: AstVisit): string | undefined {
  if (!visit.parent || visit.index === undefined || !isStatementList(visit.parent, visit.key))
    return undefined;

  return `${visit.parentPath}/${visit.parent.type}.${visit.key}[${visit.index}]`;
}

function identifier(node: unknown, name?: string): AstNode | undefined {
  const candidate = asNode(node);

  if (
    candidate?.type !== "Identifier" ||
    typeof candidate.name !== "string" ||
    (name !== undefined && candidate.name !== name)
  ) {
    return undefined;
  }

  return candidate;
}

function literalValue(node: unknown): unknown {
  const candidate = asNode(node);

  if (
    !candidate ||
    candidate.type !== "Literal" ||
    (typeof candidate.raw !== "string" && candidate.raw !== null)
  ) {
    return undefined;
  }

  const value = candidate.value;
  const bigint = candidate.bigint;
  const regex = candidate.regex;
  const hasBigintMetadata = bigint !== undefined;
  const hasRegexMetadata = regex !== undefined;

  if (typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return hasBigintMetadata || hasRegexMetadata ? undefined : value;
  }

  if (value === null) {
    if (hasBigintMetadata) return undefined;

    if (!hasRegexMetadata) return value;

    if (isRecord(regex) && typeof regex.pattern === "string" && typeof regex.flags === "string") {
      return value;
    }

    return undefined;
  }

  if (typeof value === "bigint" && typeof bigint === "string" && !hasRegexMetadata) {
    return value;
  }

  if (
    value instanceof RegExp &&
    !hasBigintMetadata &&
    isRecord(regex) &&
    typeof regex.pattern === "string" &&
    typeof regex.flags === "string"
  ) {
    return value;
  }

  return undefined;
}

function isLiteral(node: unknown): boolean {
  return literalValue(node) !== undefined;
}

function isStringLiteral(node: unknown, value?: string): boolean {
  const actual = literalValue(node);

  return typeof actual === "string" && (value === undefined || actual === value);
}

function isNullLiteral(nodeValue: unknown): boolean {
  const node = asNode(nodeValue);

  return Boolean(
    node?.type === "Literal" &&
    node.value === null &&
    node.raw === "null" &&
    node.bigint === undefined &&
    node.regex === undefined,
  );
}

function isCanonicalCondition(test: AstNode): readonly AstNode[] | undefined {
  const logicalLeft = asNode(test.left);
  const logicalRight = identifier(test.right, DEVELOPMENT_IDENTIFIER);

  if (
    test.type !== "LogicalExpression" ||
    test.operator !== "&&" ||
    !logicalLeft ||
    !logicalRight
  ) {
    return undefined;
  }

  if (logicalLeft.type !== "BinaryExpression" || logicalLeft.operator !== "!==") return undefined;

  const typeofExpression = asNode(logicalLeft.left);
  const undefinedLiteral = logicalLeft.right;

  if (
    typeofExpression?.type !== "UnaryExpression" ||
    typeofExpression.operator !== "typeof" ||
    !identifier(typeofExpression.argument, DEVELOPMENT_IDENTIFIER) ||
    !isStringLiteral(undefinedLiteral, "undefined")
  ) {
    return undefined;
  }

  return [typeofExpression.argument as AstNode, logicalRight];
}

// A release callback's type check can precede the development marker so valid
// registrations never read that marker. Erase the enclosing check only when
// it is a pure typeof of this method's own simple parameter and contains the
// exact admitted guard. Other enclosing statements retain their original shape.
function releaseGuardWrappers(
  program: AstNode,
  guards: readonly GuardRecord[],
  filename: string,
  source: string,
): ReadonlyMap<AstNode, GuardRecord> {
  const visits = new Map<AstNode, AstVisit>();

  visitAst(program, (visit) => visits.set(visit.node, visit));
  const parent = (node: AstNode | undefined) => node && visits.get(node)?.parent;
  const wrappers = new Map<AstNode, GuardRecord>();

  for (const guard of guards) {
    const block = parent(guard.node);
    const wrapper = parent(block);
    const methodBody = parent(wrapper);
    const methodFunction = parent(methodBody);
    const method = parent(methodFunction);
    const classBody = parent(method);
    const owner = parent(classBody);
    const test = wrapper && asNode(wrapper.test);
    const typeofOperand = test && asNode(asNode(test.left)?.argument);
    const body = block?.body;
    const params = methodFunction?.params;
    const innerBody = asNode(guard.node.consequent)?.body;
    const thrown = Array.isArray(innerBody) ? asNode(innerBody[0]) : undefined;
    const construction = thrown && asNode(thrown.argument);
    const args = construction?.arguments;

    if (
      block?.type !== "BlockStatement" ||
      !Array.isArray(body) ||
      body.length !== 1 ||
      body[0] !== guard.node ||
      wrapper?.type !== "IfStatement" ||
      wrapper.consequent !== block ||
      (wrapper.alternate !== null && wrapper.alternate !== undefined) ||
      !isTypeofFunctionTest(test) ||
      !identifier(typeofOperand, "release") ||
      methodBody?.type !== "BlockStatement" ||
      !Array.isArray(methodBody.body) ||
      !methodBody.body.includes(wrapper) ||
      methodFunction?.type !== "FunctionExpression" ||
      methodFunction.body !== methodBody ||
      methodFunction.async === true ||
      methodFunction.generator === true ||
      !Array.isArray(params) ||
      params.length !== 1 ||
      !identifier(params[0], "release") ||
      method?.type !== "MethodDefinition" ||
      method.value !== methodFunction ||
      method.computed === true ||
      method.static === true ||
      method.kind !== "method" ||
      !identifier(method.key, "onRelease") ||
      classBody?.type !== "ClassBody" ||
      owner?.type !== "ClassDeclaration" ||
      !identifier(owner.id, "Owner") ||
      !Array.isArray(innerBody) ||
      innerBody.length !== 1 ||
      thrown?.type !== "ThrowStatement" ||
      construction?.type !== "NewExpression" ||
      !identifier(construction.callee, "TypeError") ||
      !Array.isArray(args) ||
      args.length !== 1 ||
      !isStringLiteral(
        args[0],
        "HES-DEV-OWNER-RELEASE: onRelease() expects release to be a function",
      )
    )
      continue;

    const visit = visits.get(wrapper);
    const key = visit && statementKey(visit);

    if (!key)
      return reject(filename, source, guard.range.start, "release wrapper lost its statement slot");

    wrappers.set(guard.node, {
      ...guard,
      node: wrapper,
      range: nodeRange(wrapper, filename, source),
      statementKey: key,
    });
  }

  return wrappers;
}

function collectGuards(program: AstNode, filename: string, source: string): GuardRecord[] {
  const guards: GuardRecord[] = [];

  visitAst(program, (visit) => {
    if (visit.node.type !== "IfStatement") return;

    const test = asNode(visit.node.test);
    const identifiers = test ? isCanonicalCondition(test) : undefined;

    if (!identifiers) return;

    const fullRange = nodeRange(visit.node, filename, source);
    const testRange = nodeRange(test!, filename, source);
    const key = statementKey(visit);

    if (!key) {
      return reject(
        filename,
        source,
        fullRange.start,
        "canonical guard must be a direct statement-list member",
      );
    }

    const consequent = asNode(visit.node.consequent);

    if (!consequent || consequent.type !== "BlockStatement") {
      return reject(
        filename,
        source,
        fullRange.start,
        "canonical guard must have a block consequent",
      );
    }

    if (visit.node.alternate !== null && visit.node.alternate !== undefined) {
      return reject(
        filename,
        source,
        fullRange.start,
        "canonical guard cannot have an else clause",
      );
    }

    guards.push({
      node: visit.node,
      range: fullRange,
      testRange,
      statementKey: key,
      conditionIdentifiers: identifiers,
    });
  });

  return guards;
}

function bindingPatternNames(
  patternValue: unknown,
  filename: string,
  source: string,
  names: Map<string, AstNode>,
): void {
  const pattern = asNode(patternValue);

  if (!pattern)
    return reject(filename, source, 0, "unmodeled binding pattern prevents safe flag admission");

  if (pattern.type === "Identifier") {
    if (typeof pattern.name !== "string") {
      return reject(
        filename,
        source,
        nodeRange(pattern, filename, source).start,
        "binding identifier has no name",
      );
    }

    names.set(pattern.name, pattern);

    return;
  }

  if (pattern.type === "AssignmentPattern") {
    return bindingPatternNames(pattern.left, filename, source, names);
  }

  if (pattern.type === "RestElement") {
    return bindingPatternNames(pattern.argument, filename, source, names);
  }

  if (pattern.type === "ArrayPattern") {
    const elements = pattern.elements;

    if (!Array.isArray(elements)) {
      return reject(
        filename,
        source,
        nodeRange(pattern, filename, source).start,
        "unmodeled array binding pattern",
      );
    }

    for (const element of elements) {
      if (element !== null) bindingPatternNames(element, filename, source, names);
    }

    return;
  }

  if (pattern.type === "ObjectPattern") {
    const properties = pattern.properties;

    if (!Array.isArray(properties)) {
      return reject(
        filename,
        source,
        nodeRange(pattern, filename, source).start,
        "unmodeled object binding pattern",
      );
    }

    for (const propertyValue of properties) {
      const property = asNode(propertyValue);

      if (property?.type === "RestElement") {
        bindingPatternNames(property.argument, filename, source, names);
        continue;
      }

      if (property?.type !== "Property") {
        return reject(
          filename,
          source,
          nodeRange(pattern, filename, source).start,
          "unmodeled object binding pattern",
        );
      }

      bindingPatternNames(property.value, filename, source, names);
    }

    return;
  }

  return reject(
    filename,
    source,
    nodeRange(pattern, filename, source).start,
    `unsupported binding pattern ${pattern.type}`,
  );
}

function collectBindings(program: AstNode, filename: string, source: string): Map<string, AstNode> {
  const names = new Map<string, AstNode>();

  visitAst(program, ({ node }) => {
    if (node.type === "VariableDeclarator") {
      bindingPatternNames(node.id, filename, source, names);
    }

    if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression") {
      if (node.id !== null && node.id !== undefined)
        bindingPatternNames(node.id, filename, source, names);

      if (!Array.isArray(node.params)) {
        return reject(
          filename,
          source,
          nodeRange(node, filename, source).start,
          "function parameters could not be checked",
        );
      }

      for (const parameter of node.params) bindingPatternNames(parameter, filename, source, names);
    }

    if (node.type === "ArrowFunctionExpression") {
      if (!Array.isArray(node.params)) {
        return reject(
          filename,
          source,
          nodeRange(node, filename, source).start,
          "arrow parameters could not be checked",
        );
      }

      for (const parameter of node.params) bindingPatternNames(parameter, filename, source, names);
    }

    if (node.type === "ClassDeclaration" || node.type === "ClassExpression") {
      if (node.id !== null && node.id !== undefined)
        bindingPatternNames(node.id, filename, source, names);
    }

    if (node.type === "CatchClause" && node.param !== null && node.param !== undefined) {
      bindingPatternNames(node.param, filename, source, names);
    }

    if (
      node.type === "ImportDefaultSpecifier" ||
      node.type === "ImportNamespaceSpecifier" ||
      node.type === "ImportSpecifier"
    ) {
      bindingPatternNames(node.local, filename, source, names);
    }
  });

  return names;
}

function isNonReferenceIdentifier(parent: AstNode | undefined, key: string | undefined): boolean {
  if (!parent) return false;

  if (parent.type === "MemberExpression" && key === "property" && parent.computed !== true)
    return true;

  if (
    (parent.type === "Property" ||
      parent.type === "MethodDefinition" ||
      parent.type === "PropertyDefinition") &&
    key === "key" &&
    parent.computed !== true &&
    parent.shorthand !== true
  ) {
    return true;
  }

  if (
    (parent.type === "LabeledStatement" && key === "label") ||
    ((parent.type === "BreakStatement" || parent.type === "ContinueStatement") &&
      key === "label") ||
    (parent.type === "MetaProperty" && (key === "meta" || key === "property")) ||
    (parent.type === "ImportSpecifier" && key === "imported") ||
    (parent.type === "ExportSpecifier" && key === "exported")
  ) {
    return true;
  }

  return false;
}

function validateReservedName(
  program: AstNode,
  guards: readonly GuardRecord[],
  warningSelector: WarningSelectorRecord | undefined,
  filename: string,
  source: string,
): void {
  const bindings = collectBindings(program, filename, source);
  let requiresGlobalTypeError = false;

  for (const guard of guards) {
    const consequent = asNode(guard.node.consequent);

    if (!consequent) continue;

    visitAst(consequent, ({ node }) => {
      if (node.type === "NewExpression" && identifier(node.callee, "TypeError")) {
        requiresGlobalTypeError = true;
      }
    });
  }

  for (const name of requiresGlobalTypeError
    ? [DEVELOPMENT_IDENTIFIER, "TypeError"]
    : [DEVELOPMENT_IDENTIFIER]) {
    const binding = bindings.get(name);

    if (binding) {
      return reject(
        filename,
        source,
        nodeRange(binding, filename, source).start,
        `${name} is bound in this module; canonical assertion admission requires the unshadowed global`,
      );
    }
  }

  const allowed = new Set([
    ...guards.flatMap((guard) => guard.conditionIdentifiers),
    ...(warningSelector?.conditionIdentifiers ?? []),
  ]);

  visitAst(program, ({ node, parent, key }) => {
    if (node.type !== "Identifier" || node.name !== DEVELOPMENT_IDENTIFIER) return;
    if (isNonReferenceIdentifier(parent, key)) return;
    if (allowed.has(node)) return;

    return reject(
      filename,
      source,
      nodeRange(node, filename, source).start,
      "reserved flag reference is outside an admitted assertion guard or owner-bound warning selector",
    );
  });
}

function collectWarningSelector(
  program: AstNode,
  owner: WarningOwnerSource,
  originalMap: TraceMap,
  filename: string,
  source: string,
): WarningSelectorRecord {
  const visits = new Map<AstNode, AstVisit>();

  visitAst(program, (visit) => visits.set(visit.node, visit));

  const helperDeclarations = [...visits.values()].filter(
    ({ node }) => node.type === "FunctionDeclaration" && identifier(node.id, "warningsEnabled"),
  );

  if (helperDeclarations.length !== 1) {
    return reject(
      filename,
      source,
      0,
      "reviewed DOM owner must emit one private warningsEnabled function",
    );
  }

  const helper = helperDeclarations[0]!.node;
  const helperIdentifier = identifier(helper.id, "warningsEnabled");
  const programBody = program.body;

  if (!helperIdentifier || !Array.isArray(programBody) || !programBody.includes(helper)) {
    return reject(
      filename,
      source,
      nodeRange(helper, filename, source).start,
      "warningsEnabled must be a direct Program function",
    );
  }

  const calls = [...visits.values()].filter(
    ({ node }) => node.type === "CallExpression" && identifier(node.callee, "warningsEnabled"),
  );

  if (calls.length !== 1) {
    return reject(
      filename,
      source,
      nodeRange(helper, filename, source).start,
      "reviewed DOM owner must have one warningsEnabled call",
    );
  }

  const call = calls[0]!.node;
  const callIdentifier = identifier(call.callee, "warningsEnabled");

  if (!callIdentifier)
    return reject(
      filename,
      source,
      nodeRange(call, filename, source).start,
      "warning helper call is malformed",
    );

  for (const { node } of visits.values()) {
    if (
      node.type === "Identifier" &&
      node.name === "warningsEnabled" &&
      node !== helperIdentifier &&
      node !== callIdentifier
    ) {
      return reject(
        filename,
        source,
        nodeRange(node, filename, source).start,
        "warning helper has an extra binding or reference",
      );
    }
  }

  const parameters = helper.params;
  const body = asNode(helper.body);

  if (
    helper.async === true ||
    helper.generator === true ||
    !Array.isArray(parameters) ||
    parameters.length !== 1 ||
    !identifier(parameters[0], "development") ||
    body?.type !== "BlockStatement" ||
    !Array.isArray(body.body) ||
    body.body.length !== 3 ||
    (Array.isArray(body.directives) && body.directives.length !== 0)
  ) {
    return reject(
      filename,
      source,
      nodeRange(helper, filename, source).start,
      "warningsEnabled does not match the reviewed synchronous helper shape",
    );
  }

  const override = asNode(body.body[0]);
  const overrideTest = override && asNode(override.test);
  const overrideLeft = overrideTest && asNode(overrideTest.left);
  const overrideRight = overrideTest && asNode(overrideTest.right);
  const overrideLeftName = overrideLeft && identifier(overrideLeft.left, "development");
  const overrideRightName = overrideRight && identifier(overrideRight.left, "development");
  const overrideReturn = override && asNode(override.consequent);

  if (
    override?.type !== "IfStatement" ||
    overrideTest?.type !== "LogicalExpression" ||
    overrideTest.operator !== "&&" ||
    overrideLeft?.type !== "BinaryExpression" ||
    overrideLeft.operator !== "!==" ||
    !overrideLeftName ||
    !identifier(overrideLeft.right, "undefined") ||
    overrideRight?.type !== "BinaryExpression" ||
    overrideRight.operator !== "!==" ||
    !overrideRightName ||
    !isNullLiteral(overrideRight.right) ||
    overrideReturn?.type !== "ReturnStatement" ||
    !identifier(overrideReturn.argument, "development") ||
    (override.alternate !== null && override.alternate !== undefined)
  ) {
    return reject(
      filename,
      source,
      nodeRange(override ?? helper, filename, source).start,
      "warningsEnabled must retain the exact strict nullish override",
    );
  }

  const selector = asNode(body.body[1]);
  const selectorTest = selector && asNode(selector.test);
  const selectorLeft = selectorTest && asNode(selectorTest.left);
  const selectorTypeof = selectorLeft && asNode(selectorLeft.left);
  const selectorBlock = selector && asNode(selector.consequent);
  const selectorStatements = selectorBlock && selectorBlock.body;
  const selectorReturn = Array.isArray(selectorStatements)
    ? asNode(selectorStatements[0])
    : undefined;
  const markerFromTypeof =
    selectorTypeof && identifier(selectorTypeof.argument, DEVELOPMENT_IDENTIFIER);
  const markerFromOr = selectorTest && identifier(selectorTest.right, DEVELOPMENT_IDENTIFIER);

  if (
    selector?.type !== "IfStatement" ||
    selectorTest?.type !== "LogicalExpression" ||
    selectorTest.operator !== "||" ||
    selectorLeft?.type !== "BinaryExpression" ||
    selectorLeft.operator !== "===" ||
    selectorTypeof?.type !== "UnaryExpression" ||
    selectorTypeof.operator !== "typeof" ||
    !markerFromTypeof ||
    !isStringLiteral(selectorLeft.right, "undefined") ||
    !markerFromOr ||
    selectorBlock?.type !== "BlockStatement" ||
    !Array.isArray(selectorStatements) ||
    selectorStatements.length !== 1 ||
    selectorReturn?.type !== "ReturnStatement" ||
    literalValue(selectorReturn.argument) !== true ||
    (selector.alternate !== null && selector.alternate !== undefined)
  ) {
    return reject(
      filename,
      source,
      nodeRange(selector ?? helper, filename, source).start,
      "warningsEnabled selector must be the exact owner-bound OR with return true",
    );
  }

  const fallback = asNode(body.body[2]);

  if (fallback?.type !== "ReturnStatement" || literalValue(fallback.argument) !== false) {
    return reject(
      filename,
      source,
      nodeRange(fallback ?? helper, filename, source).start,
      "warningsEnabled must end with return false",
    );
  }

  const parentOf = (node: AstNode): AstNode | undefined => visits.get(node)?.parent;
  const conditional = parentOf(call);
  const warningProperty = conditional && parentOf(conditional);
  const contextObject = warningProperty && parentOf(warningProperty);
  const contextDeclarator = contextObject && parentOf(contextObject);
  const contextDeclaration = contextDeclarator && parentOf(contextDeclarator);
  const contextBlock = contextDeclaration && parentOf(contextDeclaration);
  const rootFunctions = [...visits.values()].filter(
    ({ node }) => node.type === "FunctionDeclaration" && identifier(node.id, "createRuntimeRoot"),
  );
  const rootFunctionBody =
    rootFunctions.length === 1 ? asNode(rootFunctions[0]!.node.body) : undefined;
  const rootFunctionStatements = rootFunctionBody && rootFunctionBody.body;
  const rootFunction = rootFunctions[0]?.node;
  const rootFunctionVisit = rootFunction && visits.get(rootFunction);
  const rootFunctionParent = rootFunctionVisit?.parent;
  const rootFunctionTopLevel = Boolean(
    rootFunction &&
    Array.isArray(programBody) &&
    (programBody.includes(rootFunction) ||
      (rootFunctionParent?.type === "ExportNamedDeclaration" &&
        rootFunctionParent.declaration === rootFunction &&
        programBody.includes(rootFunctionParent))),
  );

  if (
    conditional?.type !== "ConditionalExpression" ||
    conditional.test !== call ||
    warningProperty?.type !== "Property" ||
    warningProperty.value !== conditional ||
    warningProperty.computed === true ||
    !identifier(warningProperty.key, "warn") ||
    contextObject?.type !== "ObjectExpression" ||
    contextDeclarator?.type !== "VariableDeclarator" ||
    contextDeclarator.init !== contextObject ||
    !identifier(contextDeclarator.id, "context") ||
    contextDeclaration?.type !== "VariableDeclaration" ||
    !Array.isArray(contextObject.properties) ||
    rootFunctions.length !== 1 ||
    !rootFunctionTopLevel ||
    contextBlock !== rootFunctionBody
  ) {
    return reject(
      filename,
      source,
      nodeRange(call, filename, source).start,
      "warningsEnabled call is outside createRuntimeRoot's warn property",
    );
  }

  const contextProperties = contextObject.properties.map(asNode);
  const onErrorIndexes = contextProperties.flatMap((property, index) =>
    property?.type === "Property" && identifier(property.key, "onError") ? [index] : [],
  );
  const warnPropertyIndexes = contextProperties.flatMap((property, index) =>
    property?.type === "Property" && identifier(property.key, "warn") ? [index] : [],
  );
  const warningIndexes = contextProperties.flatMap((property, index) =>
    property === warningProperty ? [index] : [],
  );
  const callArguments = call.arguments;
  const callArgument = Array.isArray(callArguments) ? asNode(callArguments[0]) : undefined;
  const callArgumentProperty = callArgument && identifier(callArgument.property, "development");
  const callArgumentObject = callArgument && identifier(callArgument.object, "options");

  if (
    onErrorIndexes.length !== 1 ||
    warnPropertyIndexes.length !== 1 ||
    warningIndexes.length !== 1 ||
    warningIndexes[0]! <= onErrorIndexes[0]! ||
    !Array.isArray(contextDeclaration.declarations) ||
    !contextDeclaration.declarations.includes(contextDeclarator) ||
    contextDeclaration.kind !== "const" ||
    contextDeclaration.declarations.length !== 1 ||
    !Array.isArray(rootFunctionStatements) ||
    !rootFunctionStatements.includes(contextDeclaration) ||
    call.optional === true ||
    !Array.isArray(callArguments) ||
    callArguments.length !== 1 ||
    callArgument?.type !== "MemberExpression" ||
    callArgument.computed === true ||
    callArgument.optional === true ||
    !callArgumentObject ||
    !callArgumentProperty
  ) {
    return reject(
      filename,
      source,
      nodeRange(call, filename, source).start,
      "warningsEnabled call must be the sole warn predicate after onError",
    );
  }

  const helperSourceStart = uniqueSourceOffset(
    owner.content,
    "function warningsEnabled(development?: boolean): boolean {",
    filename,
    source,
    "warningsEnabled declaration",
  );
  const helperCallAnchor = uniqueSourceOffset(
    owner.content,
    "warningsEnabled(options.development)",
    filename,
    source,
    "createRuntimeRoot helper call",
  );

  if (helperCallAnchor <= helperSourceStart) {
    return reject(
      filename,
      source,
      nodeRange(call, filename, source).start,
      "reviewed helper source precedes its createRuntimeRoot call",
    );
  }

  const helperSourceEnd = helperCallAnchor;
  const overrideAnchor = uniqueSourceOffsetInRange(
    owner.content,
    "if (development !== undefined && development !== null) return development;",
    helperSourceStart,
    helperSourceEnd,
    filename,
    source,
    "strict override if",
  );
  const selectorText = 'if (typeof __HESPERIA_DEV__ === "undefined" || __HESPERIA_DEV__) {';
  const selectorAnchor = uniqueSourceOffsetInRange(
    owner.content,
    selectorText,
    helperSourceStart,
    helperSourceEnd,
    filename,
    source,
    "warning selector if",
  );
  const trueReturnAnchor =
    uniqueSourceOffsetInRange(
      owner.content,
      "    return true;",
      helperSourceStart,
      helperSourceEnd,
      filename,
      source,
      "warning selector return true",
    ) + "    ".length;
  const falseReturnAnchor =
    uniqueSourceOffsetInRange(
      owner.content,
      "  return false;",
      helperSourceStart,
      helperSourceEnd,
      filename,
      source,
      "warning selector return false",
    ) + "  ".length;
  const helperDeclarationAnchor = helperSourceStart + "function ".length;
  const anchors = [
    {
      generatedNode: helperIdentifier,
      sourceOffset: helperDeclarationAnchor,
      description: "helper identifier",
    },
    { generatedNode: override!, sourceOffset: overrideAnchor, description: "strict override if" },
    { generatedNode: selector, sourceOffset: selectorAnchor, description: "selector if" },
    {
      generatedNode: selectorTest!,
      sourceOffset: selectorAnchor + "if (".length,
      description: "selector test",
    },
    {
      generatedNode: markerFromTypeof,
      sourceOffset: selectorAnchor + "if (typeof ".length,
      description: "typeof marker identifier",
    },
    {
      generatedNode: markerFromOr,
      sourceOffset: selectorAnchor + 'if (typeof __HESPERIA_DEV__ === "undefined" || '.length,
      description: "OR marker identifier",
    },
    { generatedNode: selectorReturn!, sourceOffset: trueReturnAnchor, description: "return true" },
    { generatedNode: fallback!, sourceOffset: falseReturnAnchor, description: "return false" },
    {
      generatedNode: callIdentifier,
      sourceOffset: helperCallAnchor,
      description: "warn property helper call",
    },
  ] as const;

  assertExactOwnerMapAnchors(source, owner.content, owner.index, originalMap, anchors, filename);

  const selectorVisit = visits.get(selector);
  const statementKeyForSelector = selectorVisit && statementKey(selectorVisit);

  if (!selectorVisit || !statementKeyForSelector) {
    return reject(
      filename,
      source,
      nodeRange(selector, filename, source).start,
      "warning selector must own a direct helper statement slot",
    );
  }

  return {
    node: selector,
    range: nodeRange(selector, filename, source),
    testRange: nodeRange(selectorTest!, filename, source),
    statementKey: statementKeyForSelector,
    conditionIdentifiers: [markerFromTypeof, markerFromOr],
  };
}

function isTypeofFunctionTest(testValue: unknown): boolean {
  const test = asNode(testValue);
  const left = test && asNode(test.left);
  const right = test && asNode(test.right);
  const operand = left && asNode(left.argument);

  return Boolean(
    test?.type === "BinaryExpression" &&
    test.operator === "!==" &&
    left?.type === "UnaryExpression" &&
    left.operator === "typeof" &&
    identifier(operand) &&
    identifier(operand)?.name !== DEVELOPMENT_IDENTIFIER &&
    isStringLiteral(right, "function"),
  );
}

function isDocumentCategoryTest(testValue: unknown): boolean {
  const test = asNode(testValue);
  const nullCheck = test && asNode(test.left);
  const parenthesizedCategories = test && asNode(test.right);
  const categories =
    parenthesizedCategories?.type === "ParenthesizedExpression"
      ? asNode(parenthesizedCategories.expression)
      : undefined;
  const objectCheck = categories && asNode(categories.left);
  const functionCheck = categories && asNode(categories.right);
  const objectTypeof = objectCheck && asNode(objectCheck.left);
  const functionTypeof = functionCheck && asNode(functionCheck.left);
  const documentIdentifier = nullCheck && identifier(nullCheck.left);
  const objectIdentifier = objectTypeof && identifier(objectTypeof.argument);
  const functionIdentifier = functionTypeof && identifier(functionTypeof.argument);

  return Boolean(
    test?.type === "LogicalExpression" &&
    test.operator === "||" &&
    nullCheck?.type === "BinaryExpression" &&
    nullCheck.operator === "===" &&
    documentIdentifier &&
    documentIdentifier.name !== DEVELOPMENT_IDENTIFIER &&
    isNullLiteral(nullCheck.right) &&
    categories?.type === "LogicalExpression" &&
    categories.operator === "&&" &&
    objectCheck?.type === "BinaryExpression" &&
    objectCheck.operator === "!==" &&
    objectTypeof?.type === "UnaryExpression" &&
    objectTypeof.operator === "typeof" &&
    objectIdentifier?.name === documentIdentifier.name &&
    isStringLiteral(objectCheck.right, "object") &&
    functionCheck?.type === "BinaryExpression" &&
    functionCheck.operator === "!==" &&
    functionTypeof?.type === "UnaryExpression" &&
    functionTypeof.operator === "typeof" &&
    functionIdentifier?.name === documentIdentifier.name &&
    isStringLiteral(functionCheck.right, "function"),
  );
}

function isPlainTemplate(nodeValue: unknown): boolean {
  const node = asNode(nodeValue);

  return Boolean(
    node?.type === "TemplateLiteral" &&
    Array.isArray(node.expressions) &&
    node.expressions.length === 0,
  );
}

function validateTypeErrorConstruction(
  expression: AstNode,
  filename: string,
  source: string,
): void {
  const callee = identifier(expression.callee, "TypeError");
  const args = expression.arguments;

  if (!callee || !Array.isArray(args) || args.length !== 1 || !isStringLiteral(args[0])) {
    return reject(
      filename,
      source,
      nodeRange(expression, filename, source).start,
      "assertion throw must construct a TypeError with one literal string message",
    );
  }
}

function validateBindingInitializer(
  expressionValue: unknown,
  filename: string,
  source: string,
): void {
  const expression = asNode(expressionValue);

  if (!expression) return reject(filename, source, 0, "assertion initializer is not an AST node");

  if (isLiteral(expression) || isPlainTemplate(expression)) return;

  if (
    expression.type === "UnaryExpression" &&
    expression.operator === "typeof" &&
    identifier(expression.argument) &&
    identifier(expression.argument)?.name !== DEVELOPMENT_IDENTIFIER
  ) {
    return;
  }

  return reject(
    filename,
    source,
    nodeRange(expression, filename, source).start,
    `unsupported assertion binding initializer ${expression.type}`,
  );
}

function validateVariableDeclaration(node: AstNode, filename: string, source: string): void {
  if (node.kind === "var") {
    return reject(
      filename,
      source,
      nodeRange(node, filename, source).start,
      "var inside a removable guard can change hoisted bindings",
    );
  }

  if (node.kind !== "let" && node.kind !== "const") {
    return reject(
      filename,
      source,
      nodeRange(node, filename, source).start,
      "unmodeled declaration kind inside assertion guard",
    );
  }

  if (!Array.isArray(node.declarations)) {
    return reject(
      filename,
      source,
      nodeRange(node, filename, source).start,
      "assertion declaration list is malformed",
    );
  }

  for (const declarationValue of node.declarations) {
    const declaration = asNode(declarationValue);
    const id = declaration && identifier(declaration.id);

    if (!declaration || !id) {
      return reject(
        filename,
        source,
        nodeRange(node, filename, source).start,
        "only simple let/const bindings are admitted inside assertion guards",
      );
    }

    if (node.kind === "const" && declaration.init === null) {
      return reject(
        filename,
        source,
        nodeRange(declaration, filename, source).start,
        "const assertion binding requires an initializer",
      );
    }

    if (declaration.init !== null && declaration.init !== undefined) {
      validateBindingInitializer(declaration.init, filename, source);
    }
  }
}

function preflightGuardSubtree(guard: GuardRecord, filename: string, source: string): void {
  const consequent = asNode(guard.node.consequent);

  if (!consequent)
    return reject(filename, source, guard.range.start, "canonical guard has no consequent");

  visitAst(consequent, ({ node }) => {
    const range = nodeRange(node, filename, source);

    if (node.type === "VariableDeclaration" && node.kind === "var") {
      return reject(
        filename,
        source,
        range.start,
        "var inside a removable guard can change hoisted bindings",
      );
    }

    if (
      node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression"
    ) {
      return reject(
        filename,
        source,
        range.start,
        "function syntax inside a removable guard is outside the admitted grammar",
      );
    }

    if (node.type === "AwaitExpression") {
      return reject(
        filename,
        source,
        range.start,
        "await inside a removable guard can change ESM asynchronous evaluation",
      );
    }

    if (node.type === "ForOfStatement" && node.await === true) {
      return reject(
        filename,
        source,
        range.start,
        "for-await inside a removable guard can change ESM asynchronous evaluation",
      );
    }
  });
}

function validateStatement(
  statementValue: unknown,
  guardsByNode: WeakMap<object, GuardRecord>,
  filename: string,
  source: string,
): void {
  const statement = asNode(statementValue);

  if (!statement)
    return reject(filename, source, 0, "assertion body contains a non-statement node");

  if (statement.type === "EmptyStatement") return;

  if (statement.type === "BlockStatement") {
    if (!Array.isArray(statement.body)) {
      return reject(
        filename,
        source,
        nodeRange(statement, filename, source).start,
        "assertion block body is malformed",
      );
    }

    for (const child of statement.body) validateStatement(child, guardsByNode, filename, source);

    return;
  }

  if (statement.type === "IfStatement") {
    const nestedGuard = guardsByNode.get(statement);

    if (nestedGuard) {
      validateStatement(nestedGuard.node.consequent, guardsByNode, filename, source);

      return;
    }

    if (!isTypeofFunctionTest(statement.test) && !isDocumentCategoryTest(statement.test)) {
      return reject(
        filename,
        source,
        nodeRange(statement, filename, source).start,
        "ordinary nested if must use an admitted typeof-function or document-category check",
      );
    }

    validateStatement(statement.consequent, guardsByNode, filename, source);

    if (statement.alternate !== null && statement.alternate !== undefined) {
      validateStatement(statement.alternate, guardsByNode, filename, source);
    }

    return;
  }

  if (statement.type === "ThrowStatement") {
    const argument = asNode(statement.argument);

    if (argument?.type !== "NewExpression") {
      return reject(
        filename,
        source,
        nodeRange(statement, filename, source).start,
        "assertion throw must construct a TypeError",
      );
    }

    validateTypeErrorConstruction(argument, filename, source);

    return;
  }

  if (statement.type === "VariableDeclaration") {
    validateVariableDeclaration(statement, filename, source);

    return;
  }

  if (statement.type === "ForOfStatement" && statement.await === true) {
    return reject(
      filename,
      source,
      nodeRange(statement, filename, source).start,
      "for-await inside a removable guard can change ESM asynchronous evaluation",
    );
  }

  return reject(
    filename,
    source,
    nodeRange(statement, filename, source).start,
    `unsupported assertion statement ${statement.type}`,
  );
}

function validateGuards(guards: readonly GuardRecord[], filename: string, source: string): void {
  const guardsByNode = new WeakMap<object, GuardRecord>();

  const outermostGuards = guards.filter(
    (guard) =>
      !guards.some(
        (outer) =>
          outer !== guard &&
          outer.range.start <= guard.range.start &&
          outer.range.end >= guard.range.end,
      ),
  );

  for (const guard of outermostGuards) {
    preflightGuardSubtree(guard, filename, source);
  }

  for (const guard of guards) guardsByNode.set(guard.node, guard);

  for (const guard of guards) {
    const consequent = asNode(guard.node.consequent);

    if (!consequent || !Array.isArray(consequent.body)) {
      return reject(filename, source, guard.range.start, "canonical guard block body is malformed");
    }

    for (const statement of consequent.body)
      validateStatement(statement, guardsByNode, filename, source);
  }
}

function isSurrogateBoundary(source: string, offset: number): boolean {
  if (offset <= 0 || offset >= source.length) return true;

  const before = source.charCodeAt(offset - 1);
  const after = source.charCodeAt(offset);

  return !(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff);
}

function assertEditPlan(edits: readonly PlannedEdit[], source: string, filename: string): void {
  const sorted = [...edits].sort((left, right) => left.start - right.start || left.end - right.end);
  let cursor = 0;

  for (const edit of sorted) {
    if (
      edit.start < cursor ||
      edit.start < 0 ||
      edit.end < edit.start ||
      edit.end > source.length
    ) {
      return reject(
        filename,
        source,
        Math.max(0, edit.start),
        "specialization produced overlapping or invalid edit ranges",
      );
    }

    if (!isSurrogateBoundary(source, edit.start) || !isSurrogateBoundary(source, edit.end)) {
      return reject(
        filename,
        source,
        edit.start,
        "specialization range splits a UTF-16 surrogate pair",
      );
    }

    cursor = edit.end;
  }
}

function applyEdits(source: string, edits: readonly PlannedEdit[]): string {
  const ordered = [...edits].sort((left, right) => left.start - right.start);
  const parts: string[] = [];
  let cursor = 0;

  for (const edit of ordered) {
    parts.push(source.slice(cursor, edit.start), edit.replacement);
    cursor = edit.end;
  }

  parts.push(source.slice(cursor));

  return parts.join("");
}

function outputOffsetForOriginal(
  offset: number,
  edits: readonly PlannedEdit[],
): number | undefined {
  let delta = 0;

  for (const edit of edits) {
    if (offset < edit.start) return offset + delta;
    if (offset < edit.end) return undefined;

    delta += edit.replacement.length - (edit.end - edit.start);
  }

  return offset + delta;
}

interface ModuleDeclarationRange extends Range {
  readonly type: string;
}

function moduleDeclarations(
  program: AstNode,
  source: string,
  filename: string,
): ModuleDeclarationRange[] {
  if (!Array.isArray(program.body)) return [];

  return program.body.flatMap((statementValue) => {
    const statement = asNode(statementValue);

    if (
      !statement ||
      ![
        "ImportDeclaration",
        "ExportNamedDeclaration",
        "ExportDefaultDeclaration",
        "ExportAllDeclaration",
      ].includes(statement.type)
    ) {
      return [];
    }

    return [{ ...nodeRange(statement, filename, source), type: statement.type }];
  });
}

function validateModuleDeclarations(
  sourceProgram: AstNode,
  outputProgram: AstNode,
  source: string,
  output: string,
  edits: readonly PlannedEdit[],
  filename: string,
): void {
  const original = moduleDeclarations(sourceProgram, source, filename);
  const transformed = moduleDeclarations(outputProgram, output, filename);

  if (original.length !== transformed.length) {
    return reject(
      filename,
      source,
      0,
      "specialization changed the number of top-level ESM requests or exports",
    );
  }

  for (let index = 0; index < original.length; index += 1) {
    const declaration = original[index]!;
    const outputDeclaration = transformed[index]!;
    const intersecting = edits.filter(
      (edit) => edit.start < declaration.end && edit.end > declaration.start,
    );

    if (outputDeclaration.type !== declaration.type) {
      return reject(
        filename,
        source,
        declaration.start,
        "specialization changed a top-level ESM request or export kind",
      );
    }

    for (const edit of intersecting) {
      if (edit.start < declaration.start || edit.end > declaration.end) {
        return reject(
          filename,
          source,
          edit.start,
          "an assertion edit crosses an ESM request or export boundary",
        );
      }
    }

    const expectedDeclaration = applyEdits(
      source.slice(declaration.start, declaration.end),
      intersecting.map((edit) => ({
        ...edit,
        start: edit.start - declaration.start,
        end: edit.end - declaration.start,
      })),
    );

    if (output.slice(outputDeclaration.start, outputDeclaration.end) !== expectedDeclaration) {
      return reject(
        filename,
        source,
        declaration.start,
        "specialization changed ESM request or export syntax outside planned edits",
      );
    }
  }
}

function statementSlots(program: AstNode): Map<string, AstNode> {
  const slots = new Map<string, AstNode>();

  visitAst(program, (visit) => {
    const key = statementKey(visit);

    if (key) slots.set(key, visit.node);
  });

  return slots;
}

function validateOutput(
  sourceProgram: AstNode,
  outputModule: ParsedModule,
  source: string,
  output: string,
  filename: string,
  profile: "development" | "production",
  outputJavaScriptUrl: string,
  outputMapUrl: string,
  allGuards: readonly GuardRecord[],
  edits: readonly PlannedEdit[],
  erasedGuards: readonly GuardRecord[],
  warningSelectors: readonly WarningSelectorRecord[],
): void {
  const outputProgram = outputModule.program;

  validateModuleDeclarations(sourceProgram, outputProgram, source, output, edits, filename);

  const slots = statementSlots(outputProgram);
  const expected = profile === "development" ? allGuards : erasedGuards;

  for (const guard of expected) {
    const statement = slots.get(guard.statementKey);

    if (profile === "development") {
      const test = statement && asNode(statement.test);

      if (
        statement?.type !== "IfStatement" ||
        !test ||
        literalValue(test) !== true ||
        asNode(statement.consequent)?.type !== "BlockStatement" ||
        (statement.alternate !== null && statement.alternate !== undefined)
      ) {
        return reject(
          filename,
          source,
          guard.range.start,
          "development edit changed guard statement ownership or shape",
        );
      }
    } else if (statement?.type !== "EmptyStatement") {
      return reject(
        filename,
        source,
        guard.range.start,
        "production edit did not preserve the erased guard statement slot",
      );
    }
  }

  for (const warningSelector of warningSelectors) {
    const statement = slots.get(warningSelector.statementKey);

    if (profile === "development") {
      const test = statement && asNode(statement.test);

      if (
        statement?.type !== "IfStatement" ||
        !test ||
        literalValue(test) !== true ||
        asNode(statement.consequent)?.type !== "BlockStatement" ||
        (statement.alternate !== null && statement.alternate !== undefined)
      ) {
        return reject(
          filename,
          source,
          warningSelector.range.start,
          "development edit changed warning-selector statement ownership or shape",
        );
      }
    } else if (statement?.type !== "EmptyStatement") {
      return reject(
        filename,
        source,
        warningSelector.range.start,
        "production edit did not preserve the erased warning-selector statement slot",
      );
    }
  }

  const generatedReservedReferences: number[] = [];
  const generatedBindings = collectBindings(outputProgram, filename, output);

  if (generatedBindings.has(DEVELOPMENT_IDENTIFIER)) {
    const binding = generatedBindings.get(DEVELOPMENT_IDENTIFIER)!;

    return reject(
      filename,
      output,
      nodeRange(binding, filename, output).start,
      "specialized module still binds the reserved flag",
    );
  }

  visitAst(outputProgram, ({ node, parent, key }) => {
    if (
      node.type === "Identifier" &&
      node.name === DEVELOPMENT_IDENTIFIER &&
      !isNonReferenceIdentifier(parent, key)
    ) {
      generatedReservedReferences.push(nodeRange(node, filename, output).start);
    }
  });

  if (generatedReservedReferences.length > 0) {
    return reject(
      filename,
      output,
      generatedReservedReferences[0]!,
      "specialized module retains an unowned reserved flag reference",
    );
  }

  if (outputProgram.sourceType !== "module") {
    return reject(filename, output, 0, "specialization changed the emitted module classification");
  }

  sourceMapLinkRange(outputModule.comments, output, filename, outputJavaScriptUrl, outputMapUrl);

  for (const edit of edits) {
    const generatedStart = outputOffsetForEditStart(edit, edits);
    const replacement = output.slice(generatedStart, generatedStart + edit.replacement.length);

    if (replacement !== edit.replacement) {
      return reject(
        filename,
        output,
        generatedStart,
        `post-edit ${edit.kind} replacement did not retain its planned text`,
      );
    }

    if (
      profile === "production" &&
      (edit.kind === "erased-guard" || edit.kind === "erased-warning-selector")
    ) {
      const slot = slots.get(edit.ownerKey);

      if (slot?.type !== "EmptyStatement") {
        return reject(
          filename,
          source,
          edit.start,
          "production semicolon moved from its original statement-list slot",
        );
      }

      const range = nodeRange(slot, filename, output);

      if (output.slice(range.start, range.end) !== ";") {
        return reject(
          filename,
          output,
          range.start,
          "production guard replacement is not one inert semicolon",
        );
      }
    }
  }
}

function outputOffsetForEditStart(edit: PlannedEdit, edits: readonly PlannedEdit[]): number {
  let delta = 0;

  for (const candidate of edits) {
    if (candidate === edit) return edit.start + delta;

    if (candidate.end <= edit.start)
      delta += candidate.replacement.length - (candidate.end - candidate.start);
  }

  throw new Error("specialization edit is missing from its edit plan");
}

function parseMap(
  value: SourceMapV3 | string,
  filename: string,
  source: string,
): OriginalTypeScriptSourceMap {
  let parsed: unknown;

  try {
    parsed = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  } catch (error) {
    return reject(
      filename,
      source,
      0,
      `original TypeScript map is invalid JSON: ${parserMessage(error)}`,
    );
  }

  if (
    !isEncodedSourceMap(parsed) ||
    typeof parsed.file !== "string" ||
    !isStringArray(parsed.sources)
  ) {
    return reject(
      filename,
      source,
      0,
      "kernel requires one encoded version-3 TypeScript JavaScript map with a file identity",
    );
  }

  if (!isOriginalTypeScriptSourceMap(parsed)) {
    return reject(
      filename,
      source,
      0,
      "original TypeScript map must retain content for every source",
    );
  }

  return parsed;
}

function sourceDigest(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex").toUpperCase();
}

function matchesWarningOwnerRole(identity: string): boolean {
  let url: URL;

  try {
    url = new URL(identity);
  } catch {
    return false;
  }

  if (url.protocol !== "file:" || url.search !== "" || url.hash !== "") return false;

  let path: string;

  try {
    path = fileURLToPath(url).replaceAll("\\", "/");
  } catch {
    return false;
  }

  const pathSegments = path.split("/").filter((segment) => segment.length > 0);
  const ownerSegments = WARNING_SELECTOR_OWNER_ROLE.split("/");
  const start = pathSegments.length - ownerSegments.length;

  return (
    start >= 0 && ownerSegments.every((segment, index) => pathSegments[start + index] === segment)
  );
}

function findWarningOwnerSource(
  sourceMap: SourceMapV3,
  originalMap: TraceMap,
  filename: string,
  source: string,
): WarningOwnerSource | undefined {
  if (originalMap.resolvedSources.length !== sourceMap.sources.length) {
    return reject(filename, source, 0, "original TypeScript map source identities are incomplete");
  }

  const pathMatches: number[] = [];
  const contentMatches: number[] = [];

  for (let index = 0; index < sourceMap.sources.length; index += 1) {
    const identity = originalMap.resolvedSources[index];
    const content = sourceMap.sourcesContent?.[index];

    if (identity === undefined || typeof content !== "string") {
      return reject(
        filename,
        source,
        0,
        "original TypeScript map source identity or content is incomplete",
      );
    }

    if (matchesWarningOwnerRole(identity)) pathMatches.push(index);
    if (sourceDigest(content) === WARNING_SELECTOR_OWNER_DIGEST) contentMatches.push(index);
  }

  if (pathMatches.length === 0 && contentMatches.length === 0) return undefined;

  if (
    pathMatches.length !== 1 ||
    contentMatches.length !== 1 ||
    pathMatches[0] !== contentMatches[0]
  ) {
    return reject(
      filename,
      source,
      0,
      "warning selector requires one uniquely resolved owner source with the reviewed DOM content digest",
    );
  }

  const index = pathMatches[0]!;
  const content = sourceMap.sourcesContent?.[index];

  if (originalMap.resolvedSources[index] === undefined || typeof content !== "string") {
    return reject(filename, source, 0, "warning selector owner source content is unavailable");
  }

  return { index, content };
}

function absoluteFileUrl(
  value: string,
  filename: string,
  source: string,
  description: string,
): string {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return reject(filename, source, 0, `${description} must be an absolute file URL`);
  }

  if (url.protocol !== "file:" || url.search !== "" || url.hash !== "") {
    return reject(filename, source, 0, `${description} must use the file: protocol`);
  }

  return url.href;
}

function resolveMapFile(file: string, mapUrl: string, filename: string, source: string): string {
  if (/^[a-z][a-z\d+.-]*:\/\//iu.test(file)) {
    try {
      return new URL(file).href;
    } catch {
      return reject(filename, source, 0, `source-map file identity is invalid: ${file}`);
    }
  }

  if (/^[a-z]:[\\/]/iu.test(file) || file.startsWith("/") || file.startsWith("\\\\")) {
    try {
      return pathToFileURL(file).href;
    } catch {
      return reject(filename, source, 0, `source-map file identity is invalid: ${file}`);
    }
  }

  try {
    const uriPath = file.replaceAll("\\", "/").split("/").map(encodeURIComponent).join("/");

    return new URL(uriPath, mapUrl).href;
  } catch {
    return reject(filename, source, 0, `source-map file identity is invalid: ${file}`);
  }
}

function filenameAtUrl(
  value: string,
  filename: string,
  source: string,
  description: string,
): string {
  try {
    return basename(fileURLToPath(value));
  } catch {
    return reject(filename, source, 0, `${description} must be a local file URL`);
  }
}

function assertMapUrls(
  input: AssertionSpecializationInput,
  map: SourceMapV3,
  source: string,
): {
  readonly oldJavaScriptUrl: string;
  readonly oldMapUrl: string;
  readonly developmentJavaScriptUrl: string;
  readonly developmentMapUrl: string;
  readonly productionJavaScriptUrl: string;
  readonly productionMapUrl: string;
} {
  const oldJavaScriptUrl = absoluteFileUrl(
    input.originalJavaScriptUrl,
    input.filename,
    source,
    "original JavaScript URL",
  );
  const oldMapUrl = absoluteFileUrl(
    input.originalMapUrl,
    input.filename,
    source,
    "original map URL",
  );
  const developmentJavaScriptUrl = absoluteFileUrl(
    input.developmentJavaScriptUrl,
    input.filename,
    source,
    "development JavaScript URL",
  );
  const developmentMapUrl = absoluteFileUrl(
    input.developmentMapUrl,
    input.filename,
    source,
    "development map URL",
  );
  const productionJavaScriptUrl = absoluteFileUrl(
    input.productionJavaScriptUrl,
    input.filename,
    source,
    "production JavaScript URL",
  );
  const productionMapUrl = absoluteFileUrl(
    input.productionMapUrl,
    input.filename,
    source,
    "production map URL",
  );

  if (
    resolveMapFile(map.file!, oldMapUrl, input.filename, source) !== oldJavaScriptUrl ||
    new URL(".", oldJavaScriptUrl).href !== new URL(".", oldMapUrl).href ||
    filenameAtUrl(oldMapUrl, input.filename, source, "original map URL") !==
      `${filenameAtUrl(oldJavaScriptUrl, input.filename, source, "original JavaScript URL")}.map`
  ) {
    return reject(
      input.filename,
      source,
      0,
      "original TypeScript map does not identify its emitted JavaScript and adjacent .map file",
    );
  }

  const profilePairs = [
    [developmentJavaScriptUrl, developmentMapUrl, "development"],
    [productionJavaScriptUrl, productionMapUrl, "production"],
  ] as const;

  for (const [javascriptUrl, mapUrl, profile] of profilePairs) {
    const javascriptFile = filenameAtUrl(
      javascriptUrl,
      input.filename,
      source,
      `${profile} JavaScript URL`,
    );
    const mapFile = filenameAtUrl(mapUrl, input.filename, source, `${profile} map URL`);

    if (
      mapFile !== `${javascriptFile}.map` ||
      new URL(".", javascriptUrl).href !== new URL(".", mapUrl).href
    ) {
      return reject(
        input.filename,
        source,
        0,
        `${profile} map must be adjacent and keep the normal .js.map filename`,
      );
    }
  }

  if (
    developmentJavaScriptUrl === productionJavaScriptUrl ||
    developmentMapUrl === productionMapUrl ||
    developmentJavaScriptUrl === oldJavaScriptUrl ||
    productionJavaScriptUrl === oldJavaScriptUrl ||
    developmentMapUrl === oldMapUrl ||
    productionMapUrl === oldMapUrl
  ) {
    return reject(
      input.filename,
      source,
      0,
      "normal TypeScript input and profile outputs must have separate file identities",
    );
  }

  return {
    oldJavaScriptUrl,
    oldMapUrl,
    developmentJavaScriptUrl,
    developmentMapUrl,
    productionJavaScriptUrl,
    productionMapUrl,
  };
}

function uniqueSourceOffset(
  sourceText: string,
  snippet: string,
  filename: string,
  generatedSource: string,
  description: string,
): number {
  const offset = sourceText.indexOf(snippet);

  if (offset < 0 || sourceText.indexOf(snippet, offset + 1) >= 0) {
    return reject(
      filename,
      generatedSource,
      0,
      `reviewed TypeScript owner has no unique ${description} source anchor`,
    );
  }

  return offset;
}

function uniqueSourceOffsetInRange(
  sourceText: string,
  snippet: string,
  start: number,
  end: number,
  filename: string,
  generatedSource: string,
  description: string,
): number {
  const rangeText = sourceText.slice(start, end);
  const relativeOffset = rangeText.indexOf(snippet);

  if (relativeOffset < 0 || rangeText.indexOf(snippet, relativeOffset + 1) >= 0) {
    return reject(
      filename,
      generatedSource,
      0,
      `reviewed TypeScript owner has no unique ${description} source anchor`,
    );
  }

  return start + relativeOffset;
}

function assertExactOwnerMapAnchors(
  generatedSource: string,
  ownerSource: string,
  ownerIndex: number,
  originalMap: TraceMap,
  anchors: readonly {
    readonly generatedNode: AstNode;
    readonly sourceOffset: number;
    readonly description: string;
  }[],
  filename: string,
): void {
  const generatedPositions = new PositionIndex(generatedSource);
  const ownerPositions = new PositionIndex(ownerSource);
  const mappings = decodedMappings(originalMap);

  for (const anchor of anchors) {
    const generatedOffset = nodeRange(anchor.generatedNode, filename, generatedSource).start;
    const generatedPosition = generatedPositions.positionAt(generatedOffset);
    const line = mappings[generatedPosition.line] ?? [];
    const exactSegments = line.filter((segment) => segment[0] === generatedPosition.column);
    const expectedPosition = ownerPositions.positionAt(anchor.sourceOffset);
    const segment = exactSegments[0];

    if (
      exactSegments.length !== 1 ||
      segment?.length === undefined ||
      (segment.length !== 4 && segment.length !== 5) ||
      segment[1] !== ownerIndex ||
      segment[2] !== expectedPosition.line ||
      segment[3] !== expectedPosition.column
    ) {
      return reject(
        filename,
        generatedSource,
        generatedOffset,
        `normal TypeScript map lacks the exact reviewed owner segment for ${anchor.description}`,
      );
    }
  }
}

function sourceMapLinkRange(
  comments: readonly ParsedComment[],
  source: string,
  filename: string,
  javascriptUrl: string,
  expectedMapUrl: string,
): Range {
  const directive = "# sourceMappingURL=";
  const candidates = comments.filter((comment) => comment.value.trimStart().startsWith(directive));

  if (candidates.length !== 1) {
    return reject(
      filename,
      source,
      source.length,
      "normal TypeScript output must have one final sourceMappingURL comment",
    );
  }

  const comment = candidates[0]!;

  if (comment.start < 0 || comment.end < comment.start || comment.end > source.length) {
    return reject(
      filename,
      source,
      source.length,
      "sourceMappingURL comment has invalid parser ranges",
    );
  }

  if (source.slice(comment.end).trim() !== "") {
    return reject(
      filename,
      source,
      comment.end,
      "sourceMappingURL comment must be the final non-whitespace source item",
    );
  }

  const raw = source.slice(comment.start, comment.end);
  const startsLine = raw.startsWith("//");
  const startsBlock = raw.startsWith("/*") && raw.endsWith("*/");

  if (!startsLine && !startsBlock) {
    return reject(
      filename,
      source,
      comment.start,
      "sourceMappingURL comment has an unsupported delimiter",
    );
  }

  const bodyStart = 2;
  const bodyEnd = startsBlock ? raw.length - 2 : raw.length;
  const body = raw.slice(bodyStart, bodyEnd);
  const normalizedBody = body.trim();
  const prefix = "# sourceMappingURL=";

  if (!normalizedBody.startsWith(prefix) || comment.value.trim() !== normalizedBody) {
    return reject(
      filename,
      source,
      comment.start,
      "sourceMappingURL comment must contain only the normal TypeScript map link",
    );
  }

  const valueStartInBody = body.indexOf(prefix) + prefix.length;
  const rawValue = body.slice(valueStartInBody);
  const link = rawValue.trim();

  let resolvedLink: string;

  try {
    resolvedLink = new URL(link, javascriptUrl).href;
  } catch {
    return reject(
      filename,
      source,
      comment.start + bodyStart + valueStartInBody,
      "sourceMappingURL is not a valid relative URL",
    );
  }

  if (resolvedLink !== expectedMapUrl) {
    return reject(
      filename,
      source,
      comment.start + bodyStart + valueStartInBody,
      "sourceMappingURL does not name the expected adjacent map",
    );
  }

  const leadingWhitespace = rawValue.length - rawValue.trimStart().length;
  const valueStart = comment.start + bodyStart + valueStartInBody + leadingWhitespace;

  return { start: valueStart, end: valueStart + link.length };
}

function sourceMapLinkEdit(
  comments: readonly ParsedComment[],
  source: string,
  filename: string,
  originalJavaScriptUrl: string,
  originalMapUrl: string,
  profileMapUrl: string,
): PlannedEdit {
  const range = sourceMapLinkRange(
    comments,
    source,
    filename,
    originalJavaScriptUrl,
    originalMapUrl,
  );
  const profileMapPath = new URL(profileMapUrl).pathname;

  return {
    ...range,
    replacement: profileMapPath.slice(profileMapPath.lastIndexOf("/") + 1),
    ownerKey: "source-map-link",
    kind: "source-map-link",
  };
}

function isLineBreak(character: string | undefined): boolean {
  return (
    character === "\r" || character === "\n" || character === "\u2028" || character === "\u2029"
  );
}

function isMappedBoundary(source: string, offset: number): boolean {
  return offset === source.length || !isLineBreak(source[offset]);
}

function mapEvents(
  inputMap: TraceMap,
  originalCode: string,
  outputCode: string,
  edits: readonly PlannedEdit[],
  filename: string,
): MappingEvent[] {
  const inputPositions = new PositionIndex(originalCode);
  const events: MappingEvent[] = [];
  const decoded = decodedMappings(inputMap);

  for (let line = 0; line < decoded.length; line += 1) {
    const segments = decoded[line];

    if (!segments) continue;

    for (const segment of segments) {
      const generatedColumn = segment[0];

      if (generatedColumn === undefined) {
        return reject(
          filename,
          originalCode,
          0,
          "original TypeScript map contains a malformed generated segment",
        );
      }

      if (segment.length !== 1) {
        const sourceIndex = segment[1];

        if (
          (segment.length !== 4 && segment.length !== 5) ||
          sourceIndex === undefined ||
          sourceIndex < 0 ||
          sourceIndex >= inputMap.resolvedSources.length
        ) {
          return reject(
            filename,
            originalCode,
            0,
            "original TypeScript map contains a malformed source segment",
          );
        }
      }

      let originalOffset: number;

      try {
        originalOffset = inputPositions.offsetAt(line, generatedColumn);
      } catch (error) {
        return reject(
          filename,
          originalCode,
          0,
          `original TypeScript map position is outside emitted JavaScript: ${parserMessage(error)}`,
        );
      }

      const outputOffset = outputOffsetForOriginal(originalOffset, edits);

      if (outputOffset === undefined) continue;

      events.push({
        generatedOffset: outputOffset,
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

    events.push({
      generatedOffset: generatedStart,
      originalOffset: undefined,
      priority: 2,
      unmapped: true,
    });

    if (isMappedBoundary(outputCode, generatedEnd) && isMappedBoundary(originalCode, edit.end)) {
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

  return unique;
}

function createMaps(
  code: string,
  originalJavaScriptCode: string,
  sourceMap: SourceMapV3,
  originalMap: TraceMap,
  originalJavaScriptUrl: string,
  outputJavaScriptUrl: string,
  outputMapUrl: string,
  edits: readonly PlannedEdit[],
  filename: string,
): { readonly editMap: SourceMapV3; readonly composedMap: SourceMapV3 } {
  const outputPositions = new PositionIndex(code);
  const originalJavaScriptPositions = new PositionIndex(originalJavaScriptCode);
  const map = new GenMapping({
    file: filenameAtUrl(outputJavaScriptUrl, filename, code, "profile JavaScript URL"),
  });
  const editMappingEvents = mapEvents(originalMap, originalJavaScriptCode, code, edits, filename);

  setSourceContent(map, originalJavaScriptUrl, originalJavaScriptCode);

  for (const event of editMappingEvents) {
    const generated = outputPositions.positionAt(event.generatedOffset);

    if (event.unmapped || event.originalOffset === undefined) {
      addSegment(map, generated.line, generated.column);
      continue;
    }

    const original = originalJavaScriptPositions.positionAt(event.originalOffset);

    addSegment(
      map,
      generated.line,
      generated.column,
      originalJavaScriptUrl,
      original.line,
      original.column,
    );
  }

  const generatedMap = toEncodedMap(map);
  const { names, sources, sourcesContent, ignoreList, ...generatedMapFields } = generatedMap;
  const encodedEditMap = {
    ...generatedMapFields,
    names: [...names],
    sources: [...sources],
    ...(sourcesContent === undefined ? {} : { sourcesContent: [...sourcesContent] }),
    ...(ignoreList === undefined ? {} : { ignoreList: [...ignoreList] }),
  };
  const normalizedOriginalMap: SourceMapV3 = {
    ...sourceMap,
    file: originalJavaScriptUrl,
    sources: [...originalMap.resolvedSources],
    sourceRoot: undefined,
  };
  const composedValue = remapping([encodedEditMap, normalizedOriginalMap], () => null);

  if (!isEncodedSourceMap(composedValue)) {
    return reject(
      filename,
      code,
      0,
      "source-map composition returned an invalid encoded version-3 map",
    );
  }

  const composedBase: SourceMapV3 = composedValue;
  const composedTraceMap = new TraceMap(composedBase, outputMapUrl);
  const composedSources = [...composedTraceMap.resolvedSources];
  const composedContents = [...(composedBase.sourcesContent ?? [])];

  while (composedContents.length < composedSources.length) composedContents.push(null);

  for (let index = 0; index < originalMap.resolvedSources.length; index += 1) {
    const sourceIdentity = originalMap.resolvedSources[index];
    const content = sourceMap.sourcesContent?.[index];

    if (sourceIdentity === undefined || content === undefined) {
      return reject(
        filename,
        code,
        0,
        "original TypeScript map source identity or content is incomplete",
      );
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

  const composedNames = [...(composedBase.names ?? [])];

  for (const name of sourceMap.names) {
    if (!composedNames.includes(name)) composedNames.push(name);
  }

  const normalizedComposedBase: SourceMapV3 = {
    ...composedBase,
    names: composedNames,
    sources: composedSources,
    sourcesContent: composedContents,
    sourceRoot: undefined,
  };
  const ignoreMetadata: { ignoreList?: number[]; x_google_ignoreList?: number[] } = {};

  for (const key of ["ignoreList", "x_google_ignoreList"] as const) {
    const values = sourceMap[key];

    if (values === undefined) continue;

    if (
      !Array.isArray(values) ||
      !values.every(
        (value) => Number.isInteger(value) && value >= 0 && value < sourceMap.sources.length,
      )
    ) {
      return reject(filename, code, 0, `original TypeScript map has invalid ${key} source indexes`);
    }

    const composedIndexes = values.flatMap((index) => {
      const resolvedSource = originalMap.resolvedSources[index];
      const composedIndex =
        resolvedSource === undefined ? -1 : composedSources.indexOf(resolvedSource);

      return composedIndex < 0 ? [] : [composedIndex];
    });

    ignoreMetadata[key] = [...new Set(composedIndexes)].sort((left, right) => left - right);
  }

  const composed: SourceMapV3 = { ...normalizedComposedBase, ...ignoreMetadata };

  if (
    typeof composed.file !== "string" ||
    resolveMapFile(composed.file, outputMapUrl, filename, code) !== outputJavaScriptUrl
  ) {
    return reject(
      filename,
      code,
      0,
      `composed map ${outputMapUrl} does not identify its profile JavaScript file`,
    );
  }

  return { editMap: encodedEditMap, composedMap: composed };
}

interface ValidatedAssertionCounters {
  readonly bootstrap: string;
  readonly warningOwner: boolean;
  readonly seed: AssertionCoverageEvidence["seed"];
}

interface CounterUpdate {
  readonly text: string;
  readonly family: "s" | "f" | "b";
  readonly unit: string;
  readonly slot: string | undefined;
}

function assertionCounter(node: AstNode, source: string, counters: ValidatedAssertionCounters) {
  if (node.type !== "UpdateExpression" || node.operator !== "++" || node.prefix !== false)
    return undefined;

  const { start, end } = nodeRange(node, counters.seed.path, source);
  const update = /^(cov_[a-z0-9]+)\(\)\.([sfb])\[(0|[1-9]\d*)\](?:\[(0|[1-9]\d*)\])?\+\+$/u.exec(
    source.slice(start, end).replaceAll(/\s/gu, ""),
  );
  const family = update?.[2];
  const unit = update?.[3];
  const slot = update?.[4];

  if (
    !update ||
    update[1] !== counters.bootstrap ||
    unit === undefined ||
    (family !== "s" && family !== "f" && family !== "b")
  ) {
    return undefined;
  }

  if (family === "b") {
    const value = counters.seed.b[unit];

    if (slot === undefined || value === undefined || !Object.hasOwn(value, slot)) return undefined;
  } else if (slot !== undefined || !Object.hasOwn(counters.seed[family], unit)) {
    return undefined;
  }

  return { text: update[0], family, unit, slot } satisfies CounterUpdate;
}

function counterInventory(
  program: AstNode,
  source: string,
  counters: ValidatedAssertionCounters,
): string[] {
  const inventory: string[] = [];

  visitAst(program, ({ node }) => {
    const counter = assertionCounter(node, source, counters);

    if (counter) inventory.push(counter.text);
  });

  return inventory;
}

function admitAssertionCounters(
  coverage: AssertionCoverageEvidence,
  program: AstNode,
  originalMap: TraceMap,
  filename: string,
  source: string,
): ValidatedAssertionCounters {
  const identity = originalMap.resolvedSources[0];
  const authored = originalMap.sourcesContent?.[0];
  const expected = [...coverageAssertionOwners].find(([role]) => identity?.endsWith(`/${role}`));
  const code = coverage.instrumentedCode;
  const bootstrap = /^var (cov_[a-z0-9]+)=  \(\)=>\{/u.exec(code)?.[1];

  if (
    !expected ||
    !identity ||
    originalMap.resolvedSources.length !== 1 ||
    identity !== pathToFileURL(coverage.path).href ||
    pathToFileURL(coverage.seed.path).href !== identity ||
    typeof authored !== "string" ||
    sourceDigest(authored) !== expected[1] ||
    !bootstrap
  ) {
    return reject(filename, source, 0, "coverage assertions require their pinned authored owner");
  }

  const counters = {
    bootstrap,
    warningOwner: expected[0] === WARNING_SELECTOR_OWNER_ROLE,
    seed: coverage.seed,
  };
  const input = parseSync(coverage.path, code, { lang: "ts", sourceType: "module", range: true });
  const cooked = asNode(input.program);
  const binding = collectBindings(program, filename, source).get(bootstrap);
  const output = counterInventory(program, source, counters);
  const before = cooked && counterInventory(cooked, code, counters);
  const authoredProgram = parseSync(coverage.path, authored, { lang: "ts", sourceType: "module" });
  let authoredCounterName = false;

  if (asNode(authoredProgram.program)) {
    visitAst(asNode(authoredProgram.program)!, ({ node }) => {
      if (identifier(node, bootstrap)) authoredCounterName = true;
    });
  }

  if (
    input.errors.length !== 0 ||
    authoredProgram.errors.length !== 0 ||
    authoredCounterName ||
    !binding ||
    !Array.isArray(program.body) ||
    !program.body.some(
      (entry) =>
        asNode(entry)?.type === "VariableDeclaration" &&
        Array.isArray(asNode(entry)?.declarations) &&
        (asNode(entry)!.declarations as unknown[]).some(
          (declaration) =>
            asNode(declaration)?.id === binding &&
            asNode(asNode(declaration)?.init)?.type === "ArrowFunctionExpression",
        ),
    ) ||
    !before ||
    before.length === 0 ||
    before.length !== output.length ||
    before.some((counter, index) => counter !== output[index])
  ) {
    return reject(filename, source, 0, "coverage assertions lost the same-file Istanbul counters");
  }

  return counters;
}

interface CoverageValidationView {
  readonly program: AstNode;
  readonly precedingStatement: ReadonlyMap<AstNode, AstNode>;
  readonly conditionCounters: ReadonlyMap<AstNode, readonly CounterUpdate[]>;
}

function coverageValidationView(
  program: AstNode,
  source: string,
  counters: ValidatedAssertionCounters,
): CoverageValidationView {
  const precedingStatement = new Map<AstNode, AstNode>();
  const conditionCounters = new Map<AstNode, readonly CounterUpdate[]>();

  const statementCounter = (value: unknown) => {
    const node = asNode(value);
    const expression = node?.type === "ExpressionStatement" && asNode(node.expression);

    return expression ? assertionCounter(expression, source, counters) : undefined;
  };

  const ownsCounterAlternate = (consequent: AstNode | undefined, alternate: unknown) => {
    const body = consequent?.type === "BlockStatement" && consequent.body;
    const first = Array.isArray(body) ? statementCounter(body[0]) : undefined;
    const second = statementCounter(alternate);

    return (
      first?.family === "b" &&
      first.slot === "0" &&
      second?.family === "b" &&
      second.slot === "1" &&
      first.unit === second.unit
    );
  };

  const normalize = (node: AstNode, inWarningHelper = false): AstNode => {
    const warningHelper =
      inWarningHelper ||
      (counters.warningOwner &&
        node.type === "FunctionDeclaration" &&
        Boolean(identifier(node.id, "warningsEnabled")));
    const expression = node.type === "ParenthesizedExpression" ? asNode(node.expression) : node;

    if (expression?.type === "SequenceExpression" && Array.isArray(expression.expressions)) {
      const children = expression.expressions.map(asNode);
      const last = children.at(-1);
      const leading = children
        .slice(0, -1)
        .map((item) => item && assertionCounter(item, source, counters));

      if (last && leading.length > 0 && leading.every((item) => item !== undefined)) {
        const normalized = normalize(last, warningHelper);
        const copies = [...leading, ...(conditionCounters.get(normalized) ?? [])];

        conditionCounters.set(normalized, copies);

        return normalized;
      }
    }

    const result: AstNode = { ...node };

    for (const [key, value] of Object.entries(node)) {
      if (key === "parent" || key === "comments" || key === "tokens") continue;

      if (Array.isArray(value)) {
        const values: unknown[] = [];
        let previous: AstNode | undefined;

        for (const item of value) {
          const child = asNode(item);
          const statement = key === "body" && statementCounter(child);

          if (statement && child) {
            previous = statement.family === "s" ? child : undefined;

            continue;
          }

          const normalized = child ? normalize(child, warningHelper) : item;

          if (previous && asNode(normalized)?.type === "IfStatement")
            precedingStatement.set(asNode(normalized)!, previous);

          previous = undefined;
          values.push(normalized);
        }

        result[key] = values;
      } else {
        const child = asNode(value);

        if (child) result[key] = normalize(child, warningHelper);
      }
    }

    if (result.type === "IfStatement") {
      const originalAlternate = asNode(node.alternate);
      const alternate = asNode(result.alternate);
      const consequent = asNode(result.consequent);

      if (
        originalAlternate?.type === "BlockStatement" &&
        Array.isArray(originalAlternate.body) &&
        originalAlternate.body.length === 1 &&
        ownsCounterAlternate(asNode(node.consequent), originalAlternate.body[0]) &&
        Array.isArray(alternate?.body) &&
        alternate.body.length === 0
      ) {
        result.alternate = null;
      }

      // The pinned warning helper's first return is the only unbraced override.
      if (
        warningHelper &&
        Array.isArray(consequent?.body) &&
        consequent.body.length === 1 &&
        asNode(consequent.body[0])?.type === "ReturnStatement" &&
        identifier(asNode(consequent.body[0])?.argument, "development")
      ) {
        result.consequent = consequent.body[0];
      }
    }

    return result;
  };

  return { program: normalize(program), precedingStatement, conditionCounters };
}

function coverageDevelopmentCondition(
  test: AstNode,
  view: CoverageValidationView,
  filename: string,
  source: string,
): string {
  const left = asNode(test.left);
  const right = asNode(test.right);
  const leftCounters = left && view.conditionCounters.get(left);
  const rightCounters = right && view.conditionCounters.get(right);
  const first = leftCounters?.[0];
  const second = rightCounters?.[0];

  if (
    leftCounters?.length !== 1 ||
    rightCounters?.length !== 1 ||
    first?.family !== "b" ||
    first.slot !== "0" ||
    second?.family !== "b" ||
    second.slot !== "1" ||
    first.unit !== second.unit
  ) {
    return reject(
      filename,
      source,
      nodeRange(test, filename, source).start,
      "coverage assertion guard lost its two logical operand counters",
    );
  }

  return `(${first.text}, ${second.text}, true)`;
}

function specializeProfile(
  profile: "development" | "production",
  source: string,
  sourceMap: SourceMapV3,
  originalMap: TraceMap,
  originalJavaScriptUrl: string,
  outputJavaScriptUrl: string,
  outputMapUrl: string,
  edits: readonly PlannedEdit[],
  sourceProgram: AstNode,
  guards: readonly GuardRecord[],
  erasedGuards: readonly GuardRecord[],
  warningSelectors: readonly WarningSelectorRecord[],
  filename: string,
  coverageCounters: ValidatedAssertionCounters | undefined,
): AssertionSpecializationOutput {
  const code = applyEdits(source, edits);
  const outputModule = parseModule(filename, code);
  const outputView = coverageCounters
    ? coverageValidationView(outputModule.program, code, coverageCounters)
    : undefined;

  validateOutput(
    sourceProgram,
    outputView ? { ...outputModule, program: outputView.program } : outputModule,
    source,
    code,
    filename,
    profile,
    outputJavaScriptUrl,
    outputMapUrl,
    guards,
    edits,
    erasedGuards,
    warningSelectors,
  );

  const maps = createMaps(
    code,
    source,
    sourceMap,
    originalMap,
    originalJavaScriptUrl,
    outputJavaScriptUrl,
    outputMapUrl,
    edits,
    filename,
  );

  return { code, ...maps };
}

export function specializeAssertions(
  input: AssertionSpecializationInput,
): AssertionSpecializationResult {
  let source: string;

  try {
    source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(input.sourceBytes);
  } catch {
    return reject(input.filename, "", 0, "normal TypeScript JavaScript output is not valid UTF-8");
  }

  const roundTrip = new TextEncoder().encode(source);

  if (
    roundTrip.length !== input.sourceBytes.length ||
    roundTrip.some((byte, index) => byte !== input.sourceBytes[index])
  ) {
    return reject(
      input.filename,
      source,
      0,
      "normal TypeScript JavaScript output fails the UTF-8 byte round trip",
    );
  }

  const sourceMap = parseMap(input.sourceMap, input.filename, source);
  const urls = assertMapUrls(input, sourceMap, source);
  const originalMap = new TraceMap(sourceMap, urls.oldMapUrl);
  const sourcesWithContent = originalMap.sourcesContent;

  if (
    originalMap.resolvedSources.length !== sourceMap.sources.length ||
    !sourcesWithContent ||
    sourcesWithContent.length !== sourceMap.sources.length
  ) {
    return reject(
      input.filename,
      source,
      0,
      "original TypeScript map source identities or contents are incomplete",
    );
  }

  const sourceModule = parseModule(input.filename, source);
  const coverageCounters = input.coverage
    ? admitAssertionCounters(
        input.coverage,
        sourceModule.program,
        originalMap,
        input.filename,
        source,
      )
    : undefined;
  const coverageView = coverageCounters
    ? coverageValidationView(sourceModule.program, source, coverageCounters)
    : undefined;
  const sourceProgram = coverageView?.program ?? sourceModule.program;
  const guards = collectGuards(sourceProgram, input.filename, source);
  const warningOwner = findWarningOwnerSource(sourceMap, originalMap, input.filename, source);
  const warningSelector = warningOwner
    ? collectWarningSelector(sourceProgram, warningOwner, originalMap, input.filename, source)
    : undefined;
  const warningSelectors = warningSelector ? [warningSelector] : [];

  validateReservedName(sourceProgram, guards, warningSelector, input.filename, source);
  validateGuards(guards, input.filename, source);
  const sortedGuards = [...guards].sort((left, right) => left.range.start - right.range.start);
  const releaseWrappers =
    originalMap.resolvedSources.length === 1 &&
    originalMap.resolvedSources[0]?.endsWith("/packages/hesperia/src/runtime/owner.ts")
      ? releaseGuardWrappers(sourceProgram, sortedGuards, input.filename, source)
      : new Map<AstNode, GuardRecord>();
  const erasedGuards = sortedGuards
    .filter(
      (guard) =>
        !sortedGuards.some(
          (outer) =>
            outer !== guard &&
            outer.range.start <= guard.range.start &&
            outer.range.end >= guard.range.end,
        ),
    )
    .map((guard) => releaseWrappers.get(guard.node) ?? guard);
  const developmentCondition = (guard: GuardRecord | WarningSelectorRecord) =>
    coverageView
      ? coverageDevelopmentCondition(asNode(guard.node.test)!, coverageView, input.filename, source)
      : "true";
  const erasedStart = (guard: GuardRecord | WarningSelectorRecord) => {
    const counter = coverageView?.precedingStatement.get(guard.node);

    if (coverageView && !counter)
      return reject(
        input.filename,
        source,
        guard.range.start,
        "coverage assertion guard lost its statement counter",
      );

    return counter ? nodeRange(counter, input.filename, source).start : guard.range.start;
  };
  const developmentEdits: PlannedEdit[] = [
    ...sortedGuards.map((guard) => ({
      start: guard.testRange.start,
      end: guard.testRange.end,
      replacement: developmentCondition(guard),
      ownerKey: guard.statementKey,
      kind: "condition" as const,
    })),
    ...warningSelectors.map((warning) => ({
      start: warning.testRange.start,
      end: warning.testRange.end,
      replacement: developmentCondition(warning),
      ownerKey: warning.statementKey,
      kind: "warning-condition" as const,
    })),
    sourceMapLinkEdit(
      sourceModule.comments,
      source,
      input.filename,
      urls.oldJavaScriptUrl,
      urls.oldMapUrl,
      urls.developmentMapUrl,
    ),
  ];
  const productionEdits: PlannedEdit[] = [
    ...erasedGuards.map((guard) => ({
      start: erasedStart(guard),
      end: guard.range.end,
      replacement: ";",
      ownerKey: guard.statementKey,
      kind: "erased-guard" as const,
    })),
    ...warningSelectors.map((warning) => ({
      start: erasedStart(warning),
      end: warning.range.end,
      replacement: ";",
      ownerKey: warning.statementKey,
      kind: "erased-warning-selector" as const,
    })),
    sourceMapLinkEdit(
      sourceModule.comments,
      source,
      input.filename,
      urls.oldJavaScriptUrl,
      urls.oldMapUrl,
      urls.productionMapUrl,
    ),
  ];

  assertEditPlan(developmentEdits, source, input.filename);
  assertEditPlan(productionEdits, source, input.filename);

  const development = specializeProfile(
    "development",
    source,
    sourceMap,
    originalMap,
    urls.oldJavaScriptUrl,
    urls.developmentJavaScriptUrl,
    urls.developmentMapUrl,
    developmentEdits,
    sourceProgram,
    guards,
    erasedGuards,
    warningSelectors,
    input.filename,
    coverageCounters,
  );
  const production = specializeProfile(
    "production",
    source,
    sourceMap,
    originalMap,
    urls.oldJavaScriptUrl,
    urls.productionJavaScriptUrl,
    urls.productionMapUrl,
    productionEdits,
    sourceProgram,
    guards,
    erasedGuards,
    warningSelectors,
    input.filename,
    coverageCounters,
  );

  return { development, production };
}
