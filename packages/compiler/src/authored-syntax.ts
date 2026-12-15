import { parseSync, type ParseResult } from "oxc-parser";

export interface AuthoredSyntaxNode {
  readonly type: string;
  /** Parser-provided source coordinate, preserved without conversion. */
  readonly start: number;
  /** Parser-provided source coordinate, preserved without conversion. */
  readonly end: number;
  readonly [key: string]: unknown;
}

export interface AuthoredSyntaxRole {
  readonly node: AuthoredSyntaxNode;
  readonly parent?: AuthoredSyntaxNode;
  readonly parentField?: string;
  readonly nearestElement?: AuthoredSyntaxNode;
}

/** Parse syntax with the checking view's original filename, mode, ranges, and module settings. */
export function parseAuthoredSyntax(source: string, filename: string): ParseResult {
  return parseSync(filename, source, {
    lang: filename.endsWith(".tsx") ? "tsx" : "ts",
    astType: "ts",
    range: true,
    sourceType: "module",
  });
}

/** Index actual AST nodes with their immediate parent and nearest JSX element. */
export function indexAuthoredSyntaxRoles(root: unknown): readonly AuthoredSyntaxRole[] {
  const roles: AuthoredSyntaxRole[] = [];
  const seen = new WeakSet<object>();

  const visit = (
    value: unknown,
    parent?: AuthoredSyntaxNode,
    parentField?: string,
    nearestElement?: AuthoredSyntaxNode,
  ): void => {
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) {
        visit(value[index], parent, parentField, nearestElement);
      }

      return;
    }

    if (!isAuthoredSyntaxNode(value) || seen.has(value)) return;

    seen.add(value);

    const element = value.type === "JSXElement" ? value : nearestElement;

    roles.push({
      node: value,
      ...(parent ? { parent } : {}),
      ...(parentField ? { parentField } : {}),
      ...(element ? { nearestElement: element } : {}),
    });

    for (const [field, child] of Object.entries(value)) {
      if (field === "type" || field === "start" || field === "end" || field === "range") continue;

      visit(child, value, field, element);
    }
  };

  visit(root);

  return roles;
}

function isAuthoredSyntaxNode(value: unknown): value is AuthoredSyntaxNode {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;

  const candidate = value as Record<string, unknown>;

  return (
    typeof candidate.type === "string" &&
    typeof candidate.start === "number" &&
    typeof candidate.end === "number"
  );
}
