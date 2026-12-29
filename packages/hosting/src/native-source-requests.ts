import { posix } from "node:path";
import { parseSync } from "oxc-parser";

interface SourceRequest {
  readonly specifier: string;
  readonly kind: "import-statement" | "dynamic-import";
}

/** Read runtime import occurrences from the retained issuer, including repeated imports. */
export function capturedSourceRequests(filename: string, source: string): readonly SourceRequest[] {
  const extension = posix.extname(filename).toLowerCase();
  const lang =
    extension === ".tsx"
      ? "tsx"
      : extension === ".jsx"
        ? "jsx"
        : extension === ".ts" || extension === ".mts" || extension === ".cts"
          ? "ts"
          : extension === ".js" || extension === ".mjs" || extension === ".cjs"
            ? "js"
            : undefined;

  if (!lang)
    throw new TypeError(
      `Development captured framework importer has an unsupported source extension: ${filename}`,
    );

  const parsed = parseSync(filename, source, {
    lang,
    astType: lang === "ts" || lang === "tsx" ? "ts" : "js",
    range: false,
    sourceType: "module",
  });

  if (parsed.errors.length)
    throw new TypeError(`Development captured framework importer has invalid syntax: ${filename}`);

  const specifiers: SourceRequest[] = [];
  const literal = (value: unknown): string | undefined => {
    if (!value || typeof value !== "object") return undefined;
    const node = value as { readonly type?: unknown; readonly value?: unknown };

    return node.type === "Literal" && typeof node.value === "string" ? node.value : undefined;
  };
  const hasValueSpecifiers = (value: unknown, kind: "importKind" | "exportKind"): boolean => {
    if (!Array.isArray(value)) return true;
    if (value.length === 0) return true;

    return value.some((candidate) => {
      if (!candidate || typeof candidate !== "object") return false;
      return (candidate as Record<string, unknown>)[kind] !== "type";
    });
  };
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;

    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }

    const node = value as Record<string, unknown>;

    if (
      node.type === "ImportDeclaration" &&
      node.importKind !== "type" &&
      hasValueSpecifiers(node.specifiers, "importKind")
    ) {
      const specifier = literal(node.source);

      if (specifier !== undefined) specifiers.push({ specifier, kind: "import-statement" });
    } else if (
      (node.type === "ExportAllDeclaration" || node.type === "ExportNamedDeclaration") &&
      node.exportKind !== "type" &&
      hasValueSpecifiers(node.specifiers, "exportKind")
    ) {
      const specifier = literal(node.source);

      if (specifier !== undefined) specifiers.push({ specifier, kind: "import-statement" });
    } else if (node.type === "ImportExpression") {
      const specifier = literal(node.source);

      if (specifier !== undefined) specifiers.push({ specifier, kind: "dynamic-import" });
    }

    for (const child of Object.values(node)) visit(child);
  };

  visit(parsed.program.body);
  return Object.freeze(specifiers);
}
