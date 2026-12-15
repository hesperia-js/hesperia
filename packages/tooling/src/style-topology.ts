import { isAbsolute, relative, resolve, sep } from "node:path";
import { parseSync } from "oxc-parser";
import type { CompileResult, ModuleResolver, ProjectCompilation } from "@hesperia/compiler/tooling";
import type { BundledCssRoot } from "./css-bundling.ts";
import type {
  PreparedMarkupStyleImport,
  PreparedStyleImport,
  TransformedPluginSource,
} from "./plugin-pipeline.ts";
import type { PluginStyleArtifact } from "./plugins.ts";

export interface StyleTopology {
  readonly entries: readonly {
    readonly entryId: string;
    readonly closure: readonly string[];
  }[];
  readonly owners: readonly {
    readonly ownerId: string;
    readonly styles: readonly string[];
  }[];
}

type Event = { readonly position: number; readonly order: number } & (
  | {
      readonly kind: "style";
      readonly id: string;
      readonly ownerIds?: readonly string[];
    }
  | { readonly kind: "module"; readonly filename: string }
);

type EventInput = { readonly position: number } & (
  | {
      readonly kind: "style";
      readonly id: string;
      readonly ownerIds?: readonly string[];
    }
  | { readonly kind: "module"; readonly filename: string }
);

/** Compute static preload closure independently from active definition ownership. */
export function buildStyleTopology(
  root: string,
  sources: ReadonlyMap<string, TransformedPluginSource>,
  compilation: ProjectCompilation,
  resolution: ModuleResolver,
  imports: readonly PreparedStyleImport[],
  generated: readonly PluginStyleArtifact[],
  bundled: readonly BundledCssRoot[],
  authoredOffset: (filename: string, generatedOffset: number) => number,
  markupImports: readonly PreparedMarkupStyleImport[] = [],
): StyleTopology {
  const sourceNames = new Map([...sources.keys()].map((name) => [key(name), name]));

  const ids = new Map(bundled.map((root) => [key(root.source), root.id]));

  const events = new Map<string, Event[]>();

  const add = (filename: string, event: EventInput): void => {
    const keyName = key(filename);
    const row = events.get(keyName) ?? [];

    row.push({ ...event, order: row.length } as Event);

    events.set(keyName, row);
  };

  for (const item of imports) {
    const id = ids.get(key(item.filename));

    if (!id) throw new TypeError(`Stylesheet was not bundled: ${item.filename}`);

    add(item.importer, { kind: "style", id, position: item.origin.start });
  }

  const ownersByModule = new Map<string, readonly { id: string; name?: string }[]>();

  for (const [filename, module] of compilation.modules)
    ownersByModule.set(key(filename), module.styleOwners ?? []);

  const directGenerated = new Map<string, string[]>();

  for (const style of generated) {
    const id = `generated:${style.id}`;

    if (!bundled.some((root) => root.id === id))
      throw new TypeError(`Generated stylesheet was not bundled: ${style.id}`);

    let ownerIds: string[];
    let ownerFilename: string | undefined;

    if (style.owner.kind === "component") {
      const separator = style.owner.id.lastIndexOf("#");
      const filename = style.owner.id.slice(0, separator);
      const name = style.owner.id.slice(separator + 1);

      ownerFilename = filename;

      ownerIds =
        name === "__markup"
          ? [style.owner.id]
          : (ownersByModule.get(key(filename)) ?? [])
              .filter((item) => item.name === name)
              .map((item) => item.id);
    } else {
      const shell = [...compilation.modules].find(([filename]) => filename.endsWith("app.tsx"));

      const filename = shell?.[0];

      ownerFilename = filename;
      const rootName = shell && defaultExportName(shell[1]);

      ownerIds = filename
        ? (ownersByModule.get(key(filename)) ?? [])
            .filter((item) => item.name === rootName)
            .map((item) => item.id)
        : [];
    }

    if (ownerIds.length !== 1)
      throw new TypeError(
        `Generated stylesheet ${style.id} must identify exactly one compiled owner; found ${ownerIds.length}`,
      );

    if (!ownerFilename)
      throw new TypeError(`Generated stylesheet ${style.id} has no owning module`);

    add(ownerFilename, {
      kind: "style",
      id,
      position:
        key(style.origin.filename) === key(ownerFilename)
          ? style.origin.start
          : Number.MAX_SAFE_INTEGER,
      ownerIds,
    });

    for (const ownerId of ownerIds) {
      const row = directGenerated.get(ownerId) ?? [];

      row.push(id);

      directGenerated.set(ownerId, row);
    }
  }

  const generatedIds = new Set(generated.map((style) => `generated:${style.id}`));

  for (const item of markupImports) {
    for (const styleId of item.styleIds) {
      const id = `generated:${styleId}`;

      if (!generatedIds.has(id))
        throw new TypeError(`Markup stylesheet was not bundled: ${styleId}`);

      add(item.importer, {
        kind: "style",
        id,
        position: item.origin.start,
        ownerIds: [item.ownerId],
      });
    }
  }

  const bridgeSources = new Map<string, ModuleResolver["capturedSources"][number]>();
  let captured: ReadonlyMap<string, ModuleResolver["capturedSources"][number]> | undefined;

  const styleSource = (filename: string, digest: string): string | undefined => {
    const canonical = key(filename);
    const transformed = sourceNames.get(canonical);

    if (transformed) return transformed;

    const projectPath = relative(root, filename);
    const components = projectPath.split(sep);

    if (
      !/\.mjs$/iu.test(filename) ||
      isAbsolute(projectPath) ||
      components[0] === ".." ||
      components.some((part) => part.toLowerCase() === "node_modules")
    )
      return undefined;

    captured ??= new Map(resolution.capturedSources.map((row) => [key(row.filename), row]));

    const bytes = captured.get(canonical);

    if (!bytes || bytes.digest !== digest)
      throw new TypeError(`Missing captured stylesheet bridge source: ${filename}`);

    bridgeSources.set(canonical, bytes);
    return bytes.filename;
  };

  for (const [filename, source] of sources) {
    for (const { position, specifier } of staticStyleImports(filename, source.current, false)) {
      const target = resolution.resolve(filename, specifier);

      if (target.kind !== "resolved") continue;

      const actual = styleSource(target.filename, target.digest);

      if (actual)
        add(filename, {
          kind: "module",
          filename: actual,
          position: authoredOffset(filename, position),
        });
    }
  }

  for (const bridge of bridgeSources.values()) {
    for (const { position, specifier } of staticStyleImports(
      bridge.filename,
      bridge.source,
      true,
    )) {
      const target = resolution.capturedResolution(bridge.filename, specifier);

      if (target?.kind !== "resolved")
        throw new TypeError(
          "Missing captured stylesheet bridge request: " + bridge.filename + " → " + specifier,
        );

      const actual = styleSource(target.filename, target.digest);

      if (actual) add(bridge.filename, { kind: "module", filename: actual, position });
      else if (target.filename.endsWith(".css"))
        throw new TypeError(
          "A captured stylesheet bridge has no prepared owner for " + target.filename,
        );
    }
  }

  for (const row of events.values())
    row.sort((a, b) => a.position - b.position || a.order - b.order);

  const walk = (
    filename: string,
    styles: string[],
    seenStyles: Set<string>,
    seenModules: Set<string>,
    stopAtComponents: boolean,
    ownerId?: string,
  ): void => {
    const moduleKey = key(filename);

    if (seenModules.has(moduleKey)) return;

    seenModules.add(moduleKey);

    for (const event of events.get(moduleKey) ?? []) {
      if (event.kind === "style") {
        if (ownerId && event.ownerIds && !event.ownerIds.includes(ownerId)) continue;

        if (!seenStyles.has(event.id)) {
          seenStyles.add(event.id);

          styles.push(event.id);
        }
      } else if (!stopAtComponents || !ownersByModule.get(key(event.filename))?.length)
        walk(event.filename, styles, seenStyles, seenModules, stopAtComponents, ownerId);
    }
  };

  const entries = [...compilation.modules.keys()].map((filename) => {
    const closure: string[] = [];

    walk(filename, closure, new Set(), new Set(), false);

    return { entryId: relative(root, filename).replaceAll("\\", "/"), closure };
  });

  const markupEntries = [...directGenerated]
    .filter(([ownerId]) => ownerId.endsWith("#__markup"))
    .map(([entryId, closure]) => ({ entryId, closure: [...closure] }));

  const owners = [...compilation.modules].flatMap(([filename, compiled]) =>
    (compiled.styleOwners ?? []).map(({ id }) => {
      const styles: string[] = [];

      walk(filename, styles, new Set(), new Set(), true, id);

      for (const generatedId of directGenerated.get(id) ?? [])
        if (!styles.includes(generatedId)) styles.push(generatedId);

      return { ownerId: id, styles };
    }),
  );
  const knownOwners = new Set(owners.map((item) => item.ownerId));

  const markupOwners = [...directGenerated]
    .filter(([ownerId]) => ownerId.endsWith("#__markup") && !knownOwners.has(ownerId))
    .map(([ownerId, styles]) => ({ ownerId, styles: [...styles] }));

  return {
    entries: [...entries, ...markupEntries],
    owners: [...owners, ...markupOwners],
  };
}

function staticStyleImports(filename: string, source: string, bridge: boolean) {
  const parsed = parseSync(filename, source, {
    lang: bridge ? "js" : filename.endsWith(".tsx") ? "tsx" : "ts",
    astType: bridge ? "js" : "ts",
    range: true,
    sourceType: "module",
  });

  if (bridge && parsed.errors.length)
    throw new TypeError(`Invalid captured stylesheet bridge source: ${filename}`);

  const imports: { position: number; specifier: string }[] = [];

  for (const node of parsed.program.body as readonly {
    readonly type: string;
    readonly start: number;
    readonly importKind?: string;
    readonly exportKind?: string;
    readonly phase?: string | null;
    readonly attributes?: readonly unknown[];
    readonly source?: { readonly value?: unknown } | null;
  }[]) {
    if (
      node.type !== "ImportDeclaration" &&
      node.type !== "ExportNamedDeclaration" &&
      node.type !== "ExportAllDeclaration"
    )
      continue;

    if (node.importKind === "type" || node.exportKind === "type") continue;
    if (bridge && node.phase === "defer") continue;

    const specifier = node.source?.value;

    if (typeof specifier !== "string") continue;

    if (bridge && (node.phase || node.attributes?.length))
      throw new TypeError(
        `Unsupported captured stylesheet bridge request: ${filename} → ${specifier}`,
      );

    imports.push({ position: node.start, specifier });
  }

  return imports;
}

function defaultExportName(module: CompileResult): string | undefined {
  for (const item of module.ir.body) {
    if (item.kind !== "export" || item.exportKind !== "default") continue;

    if (item.declaration.kind === "function") return item.declaration.name;

    if (item.declaration.kind === "expression") return "default";
  }

  return undefined;
}

function key(filename: string): string {
  const normalized = resolve(filename).replaceAll("\\", "/");

  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}
