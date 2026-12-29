import { parseSync } from "oxc-parser";

export interface SourceImport {
  readonly kind: "static" | "re-export" | "dynamic";
  readonly specifier: string;
  readonly start: number;
  readonly end: number;
  readonly typeOnly: boolean;
  readonly reExports?: readonly { readonly imported: string; readonly exported: string }[];
  readonly exportAll?: boolean;
}

interface ModuleImportCoverage {
  readonly imports: readonly SourceImport[];
  readonly dynamicImports: readonly (string | undefined)[];
  readonly complete: boolean;
}

export function moduleImportCoverage(
  filename: string,
  source: string,
  nativeESM: boolean | "browser" = false,
  allowNonliteralDynamic = false,
): ModuleImportCoverage {
  if (/\.d\.\w+$/iu.test(filename)) return { imports: [], dynamicImports: [], complete: true };

  let parsed: ReturnType<typeof parseSync>;

  try {
    const isTypeScript = /\.(?:ts|tsx|mts|cts)$/iu.test(filename);

    parsed = parseSync(filename, source, {
      lang:
        nativeESM === "browser"
          ? "js"
          : filename.endsWith(".tsx")
            ? "tsx"
            : isTypeScript
              ? "ts"
              : "jsx",
      astType: isTypeScript ? "ts" : "js",
      range: true,
      sourceType: "module",
    });
  } catch {
    return { imports: [], dynamicImports: [], complete: false };
  }

  const imports: SourceImport[] = [];
  const dynamicImports: (string | undefined)[] = [];
  let complete = true;

  const add = (
    node: Record<string, unknown>,
    specifierNode: unknown,
    typeOnly: boolean,
    kind: SourceImport["kind"],
    reExports?: readonly { readonly imported: string; readonly exported: string }[],
    exportAll?: boolean,
  ): void => {
    if (!specifierNode || typeof specifierNode !== "object") return;

    const value = specifierNode as { value?: unknown; start?: unknown; end?: unknown };

    if (
      typeof value.value === "string" &&
      typeof value.start === "number" &&
      typeof value.end === "number"
    )
      imports.push({
        kind,
        specifier: value.value,
        start: Number(node.start ?? value.start),
        end: Number(node.end ?? value.end),
        typeOnly,
        ...(reExports ? { reExports } : {}),
        ...(exportAll ? { exportAll: true } : {}),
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
      nativeESM &&
      node.type === "Identifier" &&
      (node.name === "require" ||
        (nativeESM === "browser" &&
          (node.name === "exports" || node.name === "eval" || node.name === "Function")))
    )
      complete = false;

    if (nativeESM && node.type === "MemberExpression") {
      const object = node.object as Record<string, unknown> | undefined;
      const property = node.property as Record<string, unknown> | undefined;

      if (
        object?.type === "Identifier" &&
        object.name === "module" &&
        (property?.name === "require" ||
          property?.name === "exports" ||
          property?.value === "require" ||
          property?.value === "exports")
      )
        complete = false;

      const objectName = object?.name;
      const propertyName = property?.name ?? property?.value;

      if (
        nativeESM === "browser" &&
        object?.type === "Identifier" &&
        (objectName === "global" ||
          objectName === "globalThis" ||
          objectName === "self" ||
          objectName === "window" ||
          objectName === "module") &&
        ((node.computed && property?.type !== "Literal") ||
          propertyName === "require" ||
          propertyName === "exports" ||
          propertyName === "eval" ||
          propertyName === "Function")
      )
        complete = false;

      if (
        (objectName === "global" ||
          objectName === "globalThis" ||
          objectName === "self" ||
          objectName === "window" ||
          objectName === "module") &&
        (propertyName === "eval" || propertyName === "Function")
      )
        complete = false;
    }

    if (node.type === "ImportDeclaration") {
      const specifiers = Array.isArray(node.specifiers)
        ? (node.specifiers as readonly Record<string, unknown>[])
        : [];
      const typeOnly =
        node.importKind === "type" ||
        (specifiers.length > 0 && specifiers.every((specifier) => specifier.importKind === "type"));

      add(node, node.source, typeOnly, "static");
    } else if (node.type === "ExportAllDeclaration" || node.type === "ExportNamedDeclaration") {
      const specifiers = Array.isArray(node.specifiers)
        ? (node.specifiers as readonly Record<string, unknown>[])
        : [];
      const exportName = (value: unknown): string | undefined => {
        if (!value || typeof value !== "object") return;

        const item = value as { readonly name?: unknown; readonly value?: unknown };

        if (typeof item.name === "string") return item.name;
        if (typeof item.value === "string") return item.value;
      };
      const reExports = Object.freeze(
        specifiers.flatMap((specifier) => {
          if (specifier.type !== "ExportSpecifier") return [];

          const imported = exportName(specifier.local);
          const exported = exportName(specifier.exported);

          return imported && exported ? [Object.freeze({ imported, exported })] : [];
        }),
      );

      add(
        node,
        node.source,
        node.exportKind === "type" ||
          (specifiers.length > 0 &&
            specifiers.every((specifier) => specifier.exportKind === "type")),
        "re-export",
        reExports,
        node.type === "ExportAllDeclaration" && node.exported === undefined,
      );
    } else if (node.type === "ImportExpression") {
      const importedSource = node.source as { value?: unknown } | undefined;

      if (!importedSource || typeof importedSource.value !== "string") {
        dynamicImports.push(undefined);
        if (!allowNonliteralDynamic) complete = false;
      } else {
        dynamicImports.push(importedSource.value);
        add(node, node.source, false, "dynamic");
      }
    }

    for (const child of Object.values(node)) visit(child);
  };

  visit(parsed.program.body);

  const parserErrors = (parsed as typeof parsed & { errors?: readonly unknown[] }).errors;

  if (parserErrors?.length) return { imports: [], dynamicImports: [], complete: false };

  return { imports, dynamicImports, complete };
}
