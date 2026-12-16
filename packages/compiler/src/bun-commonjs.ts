import { readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { parseSync } from "oxc-parser";
import type { CapturedPackageManifest, ResolvedModule } from "./module-resolution.ts";

export interface BunCommonJsFile {
  readonly filename: string;
  readonly source: string;
  readonly requests: readonly string[];
  readonly targets: ReadonlyMap<string, string>;
}
export interface BunCommonJsPackage {
  readonly entry: string;
  readonly manifest: string;
  readonly manifestSource: string;
  readonly files: ReadonlyMap<string, BunCommonJsFile>;
}

function inside(root: string, path: string): boolean {
  const name = relative(root, path);

  return (
    !!name && !isAbsolute(name) && !name.split(sep).some((p) => p === ".." || p === "node_modules")
  );
}

export function commonJsEntry(
  selected: ResolvedModule,
  specifier: string,
  manifest: CapturedPackageManifest,
): boolean {
  if (
    !manifest.exportsPresent ||
    manifest.packageName !== specifier ||
    selected.provenance.packageSubpath !== "." ||
    selected.provenance.conditionPath.join("/") !== "./node" ||
    !manifest.filename
      .replaceAll("\\", "/")
      .endsWith("/node_modules/" + specifier + "/package.json") ||
    !/\.(?:c?js)$/u.test(selected.filename) ||
    !inside(dirname(manifest.filename), selected.filename)
  )
    return false;

  const data = JSON.parse(manifest.source) as { type?: unknown; exports?: Record<string, unknown> };
  const conditions = data.exports?.["."] as Record<string, unknown> | undefined;

  return (
    (selected.filename.endsWith(".cjs") || data.type !== "module") &&
    typeof conditions?.node === "string" &&
    conditions.node.startsWith("./") &&
    resolve(dirname(manifest.filename), conditions.node) === selected.filename &&
    /\brequire\s*\(/u.test(selected.source)
  );
}

export function closedPackageLeaf(filename: string, source: string): boolean {
  if (
    !/\.(?:m?js|cjs)$/u.test(filename) ||
    !/(?:module\.exports|Function\.prototype\.(?:toString|bind))\b/u.test(source)
  )
    return false;

  return literalRequests(filename, source, true)?.length === 0;
}

function literalRequests(
  filename: string,
  source: string,
  leaf = false,
): readonly string[] | undefined {
  const parsed = parseSync(filename, source, {
    lang: "js",
    sourceType: leaf ? "module" : "script",
    astType: "js",
  });

  if (parsed.errors.length) return;
  const requests: string[] = [];
  let valid = true;
  let exportsRead = false;
  const intrinsicReferences = new Set<object>();
  const visit = (value: unknown, parent?: Record<string, unknown>): void => {
    if (!valid || !value || typeof value !== "object") return;

    if (Array.isArray(value)) {
      for (const x of value) visit(x, parent);
      return;
    }

    const node = value as Record<string, unknown>;

    if (node.type === "MemberExpression" && node.computed) {
      const base = (node.object as { name?: string })?.name;
      const key = (node.property as { value?: string })?.value;

      if (
        base === "globalThis" ||
        base === "global" ||
        base === "window" ||
        base === "self" ||
        key === "require" ||
        key === "eval" ||
        key === "Function"
      ) {
        valid = false;
        return;
      }
    }

    if (node.type === "VariableDeclarator") {
      const init = node.init as Record<string, unknown> | undefined;
      const member = init?.object as Record<string, unknown> | undefined;
      const receiver = member?.object as Record<string, unknown> | undefined;
      const name = (init?.property as { name?: string } | undefined)?.name;

      if (
        init?.type === "MemberExpression" &&
        !init.computed &&
        !init.optional &&
        (name === "bind" || name === "toString") &&
        member?.type === "MemberExpression" &&
        !member.computed &&
        !member.optional &&
        (member.property as { name?: string })?.name === "prototype" &&
        receiver?.type === "Identifier" &&
        receiver.name === "Function"
      )
        intrinsicReferences.add(receiver);
    }

    if (
      node.type === "ImportExpression" ||
      node.type === "MetaProperty" ||
      node.type === "ImportDeclaration" ||
      node.type === "ExportAllDeclaration" ||
      (node.type === "ExportNamedDeclaration" && node.source)
    ) {
      valid = false;
      return;
    }

    if (node.type === "Identifier") {
      const directProperty =
        parent?.type === "MemberExpression" && !parent.computed && parent.object === node
          ? (parent.property as { name?: string }).name
          : undefined;

      if (node.name === "module" && directProperty === "exports") exportsRead = true;

      if (node.name === "require") {
        const args = parent?.arguments as { type: string; value: unknown }[] | undefined;

        if (
          parent?.type !== "CallExpression" ||
          parent.callee !== node ||
          parent.optional ||
          !args ||
          args.length !== 1 ||
          args[0]?.type !== "Literal" ||
          typeof args[0].value !== "string" ||
          !/^\.\.?\//u.test(args[0].value) ||
          /[\\?#%:\0]/u.test(args[0].value)
        ) {
          valid = false;
          return;
        }

        requests.push(args[0].value);
      } else if (
        node.name === "globalThis" ||
        node.name === "eval" ||
        (node.name === "module" &&
          directProperty !== "exports" &&
          !(
            parent?.type === "UnaryExpression" &&
            parent.operator === "typeof" &&
            parent.argument === node
          )) ||
        (node.name === "Function" && !intrinsicReferences.has(node))
      ) {
        valid = false;
        return;
      }
    }

    for (const x of Object.values(node)) visit(x, node);
  };

  visit(parsed.program.body);
  if (leaf && !exportsRead && !intrinsicReferences.size) return;
  return valid ? Object.freeze(requests) : undefined;
}

function occurrences(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
}

// Bun supplies every target. The source walk only establishes which literal
// calls have to be accounted for, including repeated calls in the same file.
export async function captureCommonJsPackage(
  selected: ResolvedModule,
  manifest: CapturedPackageManifest,
): Promise<BunCommonJsPackage | undefined> {
  const entry = selected.filename;
  const root = dirname(manifest.filename);
  const cwd = process.cwd();
  const files = new Map<string, BunCommonJsFile>();
  const calls = new Map<string, string[]>();
  const build = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    format: "esm",
    splitting: true,
    metafile: true,
    throw: false,
    plugins: [
      {
        name: "hesperia-commonjs-inputs",
        setup(builder) {
          builder.onLoad({ filter: /./ }, (args) => {
            const filename = args.path;

            if (
              args.namespace !== "file" ||
              !inside(root, filename) ||
              !/\.(?:js|cjs)$/u.test(filename) ||
              realpathSync(filename) !== filename
            )
              throw new Error("CommonJS input is outside the selected package");

            const source = readFileSync(filename, "utf8");
            const requests = literalRequests(filename, source);

            if (
              !requests ||
              files.has(filename) ||
              requests.some((s) => !inside(root, resolve(dirname(filename), s)))
            )
              throw new Error("Unsupported CommonJS package source");

            files.set(filename, { filename, source, requests, targets: new Map() });
            return { contents: source, loader: "js", resolveDir: dirname(filename) };
          });
          builder.onResolve({ filter: /./ }, (args) => {
            if (
              !args.importer &&
              args.path === entry &&
              ["entry-point-build", "entry-point"].includes(args.kind)
            )
              return;

            if (
              args.namespace !== "file" ||
              args.kind !== "require-call" ||
              !files.get(args.importer)?.requests.includes(args.path)
            )
              throw new Error("Unsupported CommonJS package request");

            const row = calls.get(args.importer) ?? [];

            row.push(args.path);
            calls.set(args.importer, row);
          });
        },
      },
    ],
  });

  if (
    !build.success ||
    !build.metafile ||
    process.cwd() !== cwd ||
    files.get(entry)?.source !== selected.source ||
    !files.get(entry)?.requests.length ||
    readFileSync(manifest.filename, "utf8") !== manifest.source
  )
    return;

  const verified = new Map<string, BunCommonJsFile>();

  for (const [name, input] of Object.entries(build.metafile.inputs)) {
    const filename = resolve(cwd, name);
    const file = files.get(filename);

    if (
      !file ||
      verified.has(filename) ||
      readFileSync(filename, "utf8") !== file.source ||
      !occurrences(file.requests, calls.get(filename) ?? [])
    )
      return;

    const targets = new Map<string, string>();
    const listed: string[] = [];

    for (const edge of input.imports) {
      if (edge.external || edge.kind !== "require-call" || !edge.original) return;
      const path = resolve(cwd, edge.path);

      if (!files.has(path) || (targets.has(edge.original) && targets.get(edge.original) !== path))
        return;

      targets.set(edge.original, path);
      listed.push(edge.original);
    }

    if (!occurrences(file.requests, listed)) return;
    verified.set(filename, { ...file, targets });
  }

  if (verified.size !== files.size) return;
  return { entry, manifest: manifest.filename, manifestSource: manifest.source, files: verified };
}
