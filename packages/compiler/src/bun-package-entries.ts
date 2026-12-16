import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { absolutePathKey as pathKey } from "./utils.ts";

export interface BunEntryRequest {
  readonly from: string;
  readonly source: string;
  readonly specifier: string;
  readonly manifest: string;
  readonly manifestSource: string;
  readonly allowed: readonly string[];
  readonly kinds: ("import-statement" | "dynamic-import")[];
}

export interface BunEntrySelection {
  readonly from: string;
  readonly issuerSource: string;
  readonly manifest: string;
  readonly manifestSource: string;
  readonly filename: string;
  readonly source: string;
  readonly conditionPath: readonly string[];
}

export function bunRequestKey(from: string, specifier: string): string {
  return pathKey(from) + "\0" + specifier;
}

// The runtime resolver can pick CommonJS even when the Bun server build selects ESM.
// Preserve every original issuer and let Bun resolve the eligible edges itself.
export async function observeBunPackageEntries(
  requests: ReadonlyMap<string, BunEntryRequest>,
): Promise<Map<string, BunEntrySelection>> {
  const selected = new Map<string, BunEntrySelection>();

  if (!requests.size || typeof Bun === "undefined") return selected;
  const issuers = new Map<string, string>();
  const allowed = new Set<string>();

  for (const request of requests.values()) {
    issuers.set(request.from, request.source);
    for (const target of request.allowed) allowed.add(target);
  }

  const starts = new Set<string>();
  const sources = new Map<string, string>();
  const calls = new Map<string, string[]>();
  const targets = new Map<string, { filename: string; kinds: string[] }>();
  const cwd = process.cwd();
  const build = await Bun.build({
    entrypoints: [...issuers.keys()],
    throw: false,
    target: "bun",
    format: "esm",
    splitting: true,
    metafile: true,
    plugins: [
      {
        name: "hesperia-bun-package-entries",
        setup(builder) {
          builder.onResolve({ filter: /./ }, (args) => {
            if (
              !args.importer &&
              ["entry-point-build", "entry-point"].includes(args.kind) &&
              issuers.has(args.path)
            ) {
              starts.add(args.path);
              return;
            }

            const key = bunRequestKey(args.importer, args.path);

            if (args.namespace === "file" && requests.has(key)) {
              const kinds = calls.get(key) ?? [];

              kinds.push(args.kind);
              calls.set(key, kinds);
              return;
            }

            // Only this preliminary lookup excludes unrelated edges. The server bundle
            // and Native graph still walk and verify their complete inputs.
            return { path: args.path, external: true };
          });
          builder.onLoad({ filter: /./ }, (args) => {
            if (
              args.namespace !== "file" ||
              (!issuers.has(args.path) && !allowed.has(args.path)) ||
              realpathSync(args.path) !== args.path
            )
              throw new Error("Bun selected a noncanonical package input");

            const source = readFileSync(args.path, "utf8");

            if (sources.has(args.path) && sources.get(args.path) !== source)
              throw new Error("A Bun package input changed during selection");

            sources.set(args.path, source);
          });
        },
      },
    ],
  });

  if (!build.success || !build.metafile || cwd !== process.cwd()) return selected;

  for (const [name, input] of Object.entries(build.metafile.inputs)) {
    const from = resolve(cwd, name);

    for (const edge of input.imports) {
      if (!edge.original) continue;
      const key = bunRequestKey(from, edge.original);

      if (!requests.has(key)) continue;
      const filename = resolve(cwd, edge.path);
      const target = targets.get(key) ?? { filename, kinds: [] };

      if (edge.external || target.filename !== filename) return selected;
      target.kinds.push(edge.kind);
      targets.set(key, target);
    }
  }

  for (const [key, request] of requests) {
    const { from, source: issuerSource, manifest, manifestSource } = request;
    const target = targets.get(key);
    const kinds = [...request.kinds].sort();

    if (
      !target ||
      !request.allowed.includes(target.filename) ||
      !starts.has(from) ||
      issuerSource !== sources.get(from) ||
      JSON.stringify(kinds) !== JSON.stringify(calls.get(key)?.sort()) ||
      JSON.stringify(kinds) !== JSON.stringify(target.kinds.sort())
    )
      continue;

    const filename = target.filename;
    const source = sources.get(filename);

    if (
      source === undefined ||
      readFileSync(manifest, "utf8") !== manifestSource ||
      readFileSync(from, "utf8") !== issuerSource ||
      readFileSync(filename, "utf8") !== source
    )
      continue;

    selected.set(
      key,
      Object.freeze({
        from,
        issuerSource,
        manifest,
        manifestSource,
        filename,
        source,
        conditionPath: Object.freeze(["bun-build", ...kinds]),
      }),
    );
  }

  return selected;
}
