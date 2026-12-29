import { createHash } from "node:crypto";

type JsonRecord = Record<string, unknown>;
type NeutralMainGate = "tooling-main" | "creator-main" | "language-server-main";

interface IdentifierReference {
  readonly node: JsonRecord;
  readonly parent: JsonRecord | undefined;
  readonly key: string | undefined;
}

interface TopLevelHelperBinding {
  readonly declaration: JsonRecord;
  readonly declarator: JsonRecord;
  readonly identifier: JsonRecord;
}

interface BootstrapProperty {
  readonly member: JsonRecord;
  readonly property: JsonRecord;
}

const helperName = "__rewriteRelativeImportExtension";
const pinnedHelperInitializerSha256 =
  "2D79ACCC818ED2D745BB70E2DB4E498A1ABADCA46117CC62D4E5923BE55C0D6D";

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function identifierName(value: unknown): string | undefined {
  return isRecord(value) && value.type === "Identifier" && typeof value.name === "string"
    ? value.name
    : undefined;
}

function walkAst(
  root: unknown,
  visit: (node: JsonRecord, parent: JsonRecord | undefined, key: string | undefined) => void,
): void {
  const seen = new Set<object>();

  const walk = (value: unknown, parent?: JsonRecord, key?: string): void => {
    if (typeof value !== "object" || value === null || seen.has(value)) return;

    seen.add(value);

    if (Array.isArray(value)) {
      for (const child of value) walk(child, parent, key);

      return;
    }

    if (!isRecord(value)) return;

    const node = value;

    if (typeof node.type === "string") visit(node, parent, key);

    for (const [childKey, child] of Object.entries(node)) walk(child, node, childKey);
  };

  walk(root);
}

function containsNode(root: unknown, target: unknown): boolean {
  let found = false;

  walkAst(root, (node) => {
    if (node === target) found = true;
  });

  return found;
}

function identifierReferences(root: unknown, name: string): IdentifierReference[] {
  const references: IdentifierReference[] = [];

  walkAst(root, (node, parent, key) => {
    if (identifierName(node) === name) references.push({ node, parent, key });
  });

  return references;
}

function normalizedAst(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizedAst);
  if (!isRecord(value)) return value;

  const normalized: JsonRecord = {};

  for (const key of Object.keys(value).sort()) {
    if (key === "start" || key === "end" || key === "range" || key === "loc") continue;

    normalized[key] = normalizedAst(value[key]);
  }

  return normalized;
}

// SHA-256 of the canonical OXC AST for the pinned TypeScript 7.0.2 helper initializer.
function matchesPinnedHelperInitializer(value: unknown): boolean {
  if (!isRecord(value)) return false;

  const serialized = JSON.stringify(normalizedAst(value));

  if (typeof serialized !== "string") return false;

  return (
    createHash("sha256").update(serialized).digest("hex").toUpperCase() ===
    pinnedHelperInitializerSha256
  );
}

function topLevelHelperBinding(program: JsonRecord): TopLevelHelperBinding | undefined {
  if (!Array.isArray(program.body)) return undefined;

  const bindings: TopLevelHelperBinding[] = [];

  for (const statement of program.body) {
    if (
      !isRecord(statement) ||
      statement.type !== "VariableDeclaration" ||
      !Array.isArray(statement.declarations)
    )
      continue;

    for (const declarator of statement.declarations) {
      if (!isRecord(declarator)) continue;
      const name = identifierName(declarator.id);

      if (name === helperName && isRecord(declarator.id)) {
        bindings.push({ declaration: statement, declarator, identifier: declarator.id });
      }
    }
  }

  return bindings.length === 1 ? bindings[0] : undefined;
}

function bootstrapProperty(initializer: unknown): BootstrapProperty | undefined {
  if (
    !isRecord(initializer) ||
    initializer.type !== "LogicalExpression" ||
    initializer.operator !== "||" ||
    !isRecord(initializer.left) ||
    initializer.left.type !== "ParenthesizedExpression" ||
    !isRecord(initializer.left.expression) ||
    initializer.left.expression.type !== "LogicalExpression" ||
    initializer.left.expression.operator !== "&&" ||
    !isRecord(initializer.left.expression.left) ||
    initializer.left.expression.left.type !== "ThisExpression" ||
    !isRecord(initializer.left.expression.right) ||
    initializer.left.expression.right.type !== "MemberExpression"
  ) {
    return undefined;
  }

  const member = initializer.left.expression.right;

  if (
    member.computed !== false ||
    member.optional !== false ||
    !isRecord(member.object) ||
    member.object.type !== "ThisExpression" ||
    identifierName(member.property) !== helperName ||
    !isRecord(member.property)
  ) {
    return undefined;
  }

  return { member, property: member.property };
}

function topLevelReferencesMatch(program: JsonRecord, call: JsonRecord): boolean {
  const binding = topLevelHelperBinding(program);
  const bootstrap = binding ? bootstrapProperty(binding.declarator.init) : undefined;
  const callee = isRecord(call.callee) ? call.callee : undefined;

  if (
    !binding ||
    !bootstrap ||
    !callee ||
    identifierName(callee) !== helperName ||
    binding.declaration.kind !== "var" ||
    !Array.isArray(binding.declaration.declarations) ||
    binding.declaration.declarations.length !== 1 ||
    !matchesPinnedHelperInitializer(binding.declarator.init)
  ) {
    return false;
  }

  const references = identifierReferences(program, helperName);

  if (references.length !== 3) return false;

  const expected: IdentifierReference[] = [
    { node: binding.identifier, parent: binding.declarator, key: "id" },
    { node: bootstrap.property, parent: bootstrap.member, key: "property" },
    { node: callee, parent: call, key: "callee" },
  ];

  return (
    expected.every((reference) =>
      references.some(
        (actual) =>
          actual.node === reference.node &&
          actual.parent === reference.parent &&
          actual.key === reference.key,
      ),
    ) &&
    references.every((actual) =>
      expected.some(
        (reference) =>
          actual.node === reference.node &&
          actual.parent === reference.parent &&
          actual.key === reference.key,
      ),
    )
  );
}

function matchesExpectedImportSource(value: unknown, gate: NeutralMainGate): boolean {
  if (gate === "tooling-main") return identifierName(value) === "admittedMainURL";
  if (gate === "creator-main") return identifierName(value) === "mainUrl";

  if (gate === "language-server-main") {
    return (
      isRecord(value) &&
      value.type === "CallExpression" &&
      identifierName(value.callee) === "resolveAdmittedMain"
    );
  }

  return false;
}

/**
 * Matches the direct admitted import or the pinned TypeScript 7.0.2 rewrite helper.
 */
export function matchesNeutralMainImport(
  program: unknown,
  importExpression: unknown,
  gate: NeutralMainGate,
): boolean {
  if (
    !isRecord(program) ||
    program.type !== "Program" ||
    program.sourceType !== "module" ||
    !isRecord(importExpression) ||
    importExpression.type !== "ImportExpression" ||
    !containsNode(program, importExpression)
  ) {
    return false;
  }

  const source = importExpression.source;

  if (matchesExpectedImportSource(source, gate)) return true;

  if (
    !isRecord(source) ||
    source.type !== "CallExpression" ||
    source.optional !== false ||
    identifierName(source.callee) !== helperName ||
    !Array.isArray(source.arguments) ||
    source.arguments.length !== 2 ||
    !matchesExpectedImportSource(source.arguments[0], gate) ||
    !isRecord(source.arguments[1]) ||
    source.arguments[1].type !== "Literal" ||
    source.arguments[1].value !== true
  ) {
    return false;
  }

  return topLevelReferencesMatch(program, source);
}
