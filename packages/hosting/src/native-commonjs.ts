import { posix, win32 } from "node:path";
import { parseSync } from "oxc-parser";
import type {
  NativeModuleResolutionGraphV2,
  ModuleResolutionResultV2,
} from "./native-closure-record-data.ts";

type Selection = Extract<ModuleResolutionResultV2, { kind: "resolved" }>;

function readCalls(filename: string, code: string): string[] {
  const input = parseSync(filename, code, { lang: "js", sourceType: "script", astType: "js" });

  if (input.errors.length) throw new TypeError("Invalid captured CommonJS package source");
  const calls: string[] = [];
  const intrinsicReferences = new Set<object>();

  function visit(value: unknown, parent?: Record<string, unknown>): void {
    if (!value || typeof value !== "object") return;

    if (Array.isArray(value)) {
      for (const item of value) visit(item, parent);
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
        throw new TypeError("Indirect CommonJS package loader");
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
    )
      throw new TypeError("Uncovered CommonJS module request");

    if (node.type === "Identifier") {
      const property =
        parent?.type === "MemberExpression" && parent.object === node && !parent.computed
          ? (parent.property as { name?: string }).name
          : undefined;

      if (
        node.name === "globalThis" ||
        node.name === "eval" ||
        (node.name === "Function" && !intrinsicReferences.has(node)) ||
        (node.name === "module" &&
          property !== "exports" &&
          !(
            parent?.type === "UnaryExpression" &&
            parent.operator === "typeof" &&
            parent.argument === node
          ))
      )
        throw new TypeError("Unsupported CommonJS package access");

      if (node.name === "require") {
        const args = parent?.arguments as { type: string; value?: unknown }[] | undefined;

        if (
          parent?.type !== "CallExpression" ||
          parent.callee !== node ||
          parent.optional ||
          args?.length !== 1 ||
          args[0]?.type !== "Literal" ||
          typeof args[0].value !== "string" ||
          !/^\.\.?\//u.test(args[0].value) ||
          /[\\?#%:\0]/u.test(args[0].value)
        )
          throw new TypeError("Unbounded CommonJS package request");

        calls.push(args[0].value);
      }
    }

    for (const child of Object.values(node)) visit(child, node);
  }
  visit(input.program.body);
  return calls;
}

export interface CapturedRequire {
  readonly from: string;
  readonly specifier: string;
  readonly filename: string;
}

export function readPackageCalls(graph: NativeModuleResolutionGraphV2): readonly CapturedRequire[] {
  const tagged = new Map<string, Map<string, Selection>>();

  for (const { observed, result } of graph.edges) {
    if (result.kind !== "resolved" || result.provenance.conditionPath[0] !== "bun-require")
      continue;

    if (graph.policy.binding.declaration.runtime !== "bun" || result.provenance.packageManifest)
      throw new TypeError("Invalid Bun require origin");

    const row = tagged.get(observed.from) ?? new Map<string, Selection>();

    if (row.has(observed.specifier)) throw new TypeError("Duplicate Bun require selection");
    row.set(observed.specifier, result);
    tagged.set(observed.from, row);
  }

  if (!tagged.size) return [];
  const queue = new Map<string, string>();

  for (const { observed, result } of graph.edges) {
    if (result.kind !== "resolved" || !tagged.has(result.filename)) continue;
    const proof = result.provenance;

    if (
      proof.conditionPath.length !== 2 ||
      proof.conditionPath[0] !== "." ||
      proof.conditionPath[1] !== "node" ||
      proof.packageSubpath !== "." ||
      proof.packageName !== observed.specifier
    )
      continue;

    const manifest = graph.manifests.find((row) => row.filename === proof.packageManifest);

    if (
      !manifest?.exportsPresent ||
      manifest.packageName !== observed.specifier ||
      !manifest.filename
        .replaceAll("\\", "/")
        .endsWith("/node_modules/" + observed.specifier + "/package.json")
    )
      continue;

    const path = manifest.filename.includes("\\") ? win32 : posix;
    const dir = path.dirname(manifest.filename);
    const fields = JSON.parse(manifest.source);
    const conditions = fields.exports?.["."];

    if (
      !conditions ||
      Object.keys(conditions).find((key) => graph.conditions.includes(key)) !== "node" ||
      typeof conditions.node !== "string" ||
      !conditions.node.startsWith("./") ||
      path.resolve(dir, conditions.node) !== result.filename ||
      (fields.type === "module" && !result.filename.endsWith(".cjs"))
    )
      continue;

    queue.set(result.filename, dir);
  }

  const sources = new Map(graph.sources.map((row) => [row.filename, row.source]));
  const captured: CapturedRequire[] = [];

  for (const [from, dir] of queue) {
    const path = dir.includes("\\") ? win32 : posix;
    const name = path.relative(dir, from);
    const code = sources.get(from);

    if (
      code === undefined ||
      !/\.(?:c?js)$/u.test(name) ||
      path.isAbsolute(name) ||
      name.split(path.sep).some((p) => p === ".." || p === "node_modules")
    )
      throw new TypeError("Bun require escaped its captured package");

    const requests = readCalls(from, code);
    const targets = tagged.get(from);
    const grouped = new Map<string, number>();

    for (const specifier of requests) grouped.set(specifier, (grouped.get(specifier) ?? 0) + 1);

    if (grouped.size !== (targets?.size ?? 0))
      throw new TypeError("Bun package require roster changed");

    for (const [specifier, count] of grouped) {
      const item = targets?.get(specifier);
      const stem = path.resolve(path.dirname(from), specifier);

      if (
        !item ||
        item.provenance.conditionPath.length !== 2 ||
        item.provenance.conditionPath[1] !== String(count) ||
        ![
          stem,
          stem + ".js",
          stem + ".cjs",
          path.join(stem, "index.js"),
          path.join(stem, "index.cjs"),
        ].includes(item.filename) ||
        (queue.has(item.filename) && queue.get(item.filename) !== dir)
      )
        throw new TypeError("The Bun require target or occurrence count changed");

      queue.set(item.filename, dir);
      for (let i = 0; i < count; i++) captured.push({ from, specifier, filename: item.filename });
    }

    tagged.delete(from);
  }

  if (tagged.size) throw new TypeError("Bun require has no captured package entry");
  return captured;
}
