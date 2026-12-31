import { isAbsolute, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parseSync } from "oxc-parser";
import type {
  CompileResult,
  ModuleResolver,
  ProjectCompilation,
  VirtualModule,
} from "@hesperia/compiler/tooling";
import type { BundledCssRoot } from "./css-bundling.ts";
import type {
  PreparedMarkupStyleImport,
  PreparedStyleImport,
  TransformedPluginSource,
} from "./plugin-pipeline.ts";
import type { PluginStyleArtifact } from "./plugins.ts";

type StyleOwnerInput = { readonly id: string; readonly name?: string };

export interface StyleTopologyComparison {
  readonly discovery: {
    readonly topology: StyleTopology;
    readonly compilation: ReturnType<typeof readStyleCompilationInputs>;
  };
  readonly orderedModules: readonly string[];
  readonly generatedOwners: readonly {
    readonly filename: string;
    readonly owners: readonly StyleOwnerInput[];
  }[];
  readonly verified: () => void;
}

interface GeneratedBrowserStyleSources {
  readonly roots: readonly VirtualModule[];
  readonly modules: readonly VirtualModule[];
}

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

/** Compare role entries after excluding empty, role-exclusive generated modules. */
export function sameCloudflareRoleStyleEntries(
  requestEntries: StyleTopology["entries"],
  requestGenerated: ReadonlySet<string>,
  staticProviderEntries: StyleTopology["entries"],
  staticProviderGenerated: ReadonlySet<string>,
): boolean {
  const retainedEntries = (
    entries: StyleTopology["entries"],
    generated: ReadonlySet<string>,
    peerEntries: StyleTopology["entries"],
    peerGenerated: ReadonlySet<string>,
  ): StyleTopology["entries"] => {
    const peerIds = new Set([...peerGenerated, ...peerEntries.map(({ entryId }) => entryId)]);

    return entries.filter(
      ({ entryId, closure }) =>
        closure.length !== 0 || !generated.has(entryId) || peerIds.has(entryId),
    );
  };

  return isDeepStrictEqual(
    retainedEntries(
      requestEntries,
      requestGenerated,
      staticProviderEntries,
      staticProviderGenerated,
    ),
    retainedEntries(
      staticProviderEntries,
      staticProviderGenerated,
      requestEntries,
      requestGenerated,
    ),
  );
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
  generatedBrowser?: GeneratedBrowserStyleSources,
  comparison?: StyleTopologyComparison,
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

  type CapturedSource = ModuleResolver["capturedSources"][number];
  const capturedStyles = new Map<
    string,
    { readonly source: CapturedSource; readonly kind: "bridge" | "generated" }
  >();
  let captured: ReadonlyMap<string, CapturedSource> | undefined;
  const generatedByName = new Map<string, VirtualModule>();
  const emitted = generatedBrowser && new Set([...compilation.modules.keys()].map(key));

  for (const module of generatedBrowser?.modules ?? []) {
    const canonical = key(module.filename);
    const previous = generatedByName.get(canonical);

    if (previous && (previous.filename !== module.filename || previous.source !== module.source))
      throw new TypeError(`Conflicting generated stylesheet source: ${module.filename}`);

    generatedByName.set(canonical, module);
  }

  const capturedSource = (filename: string): CapturedSource | undefined => {
    captured ??= new Map(resolution.capturedSources.map((row) => [key(row.filename), row]));
    return captured.get(key(filename));
  };

  const enrollGenerated = (module: VirtualModule, digest?: string): string => {
    const canonical = key(module.filename);
    const original = capturedSource(module.filename);

    if (
      !emitted?.has(canonical) ||
      sourceNames.has(canonical) ||
      !original ||
      original.source !== module.source ||
      (digest !== undefined && original.digest !== digest)
    )
      throw new TypeError(`Missing checked generated stylesheet source: ${module.filename}`);

    capturedStyles.set(canonical, { source: original, kind: "generated" });
    return original.filename;
  };

  for (const root of generatedBrowser?.roots ?? []) {
    const registered = generatedByName.get(key(root.filename));

    if (!registered || registered.filename !== root.filename || registered.source !== root.source)
      throw new TypeError(`Missing generated browser stylesheet root: ${root.filename}`);

    enrollGenerated(registered);
  }

  const styleSource = (filename: string, digest: string): string | undefined => {
    const canonical = key(filename);
    const transformed = sourceNames.get(canonical);

    if (transformed) return transformed;

    const generatedModule = generatedByName.get(canonical);

    if (generatedModule) return enrollGenerated(generatedModule, digest);

    const projectPath = relative(root, filename);
    const components = projectPath.split(sep);

    if (
      !/\.mjs$/iu.test(filename) ||
      isAbsolute(projectPath) ||
      components[0] === ".." ||
      components.some((part) => part.toLowerCase() === "node_modules")
    )
      return undefined;

    const bytes = capturedSource(filename);

    if (!bytes || bytes.digest !== digest)
      throw new TypeError(`Missing captured stylesheet bridge source: ${filename}`);

    capturedStyles.set(canonical, { source: bytes, kind: "bridge" });
    return bytes.filename;
  };

  for (const [filename, source] of sources) {
    for (const { position, specifier } of staticStyleImports(
      filename,
      source.current,
      "transformed",
    )) {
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

  for (const { source, kind } of capturedStyles.values()) {
    for (const { position, specifier } of staticStyleImports(
      source.filename,
      source.source,
      kind,
    )) {
      const edge = resolution.capturedRequestEdge(source.filename, specifier);

      if (
        edge?.outcome !== "resolved" ||
        edge.from !== source.filename ||
        edge.specifier !== specifier
      )
        throw new TypeError(
          `Missing captured stylesheet request: ${source.filename} → ${specifier}`,
        );

      const actual = styleSource(edge.resolvedFilename, edge.resolvedDigest);

      if (actual) add(source.filename, { kind: "module", filename: actual, position });
      else if (edge.resolvedFilename.endsWith(".css"))
        throw new TypeError(
          `A captured stylesheet request has no prepared owner for ${edge.resolvedFilename}`,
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

  const entryId = (filename: string) => relative(root, filename).replaceAll("\\", "/");
  const entryFor = (filename: string): StyleTopology["entries"][number] => {
    const closure: string[] = [];

    walk(filename, closure, new Set(), new Set(), false);

    return { entryId: entryId(filename), closure };
  };
  const entries = [...compilation.modules.keys()].map(entryFor);

  const markupEntries = [...directGenerated]
    .filter(([ownerId]) => ownerId.endsWith("#__markup"))
    .map(([entryId, closure]) => ({ entryId, closure: [...closure] }));

  const ownerFor = (filename: string, id: string): StyleTopology["owners"][number] => {
    const styles: string[] = [];

    walk(filename, styles, new Set(), new Set(), true, id);

    for (const generatedId of directGenerated.get(id) ?? [])
      if (!styles.includes(generatedId)) styles.push(generatedId);

    return { ownerId: id, styles };
  };
  const owners = [...compilation.modules].flatMap(([filename, compiled]) =>
    (compiled.styleOwners ?? []).map(({ id }) => ownerFor(filename, id)),
  );
  const knownOwners = new Set(owners.map((item) => item.ownerId));

  const markupOwners = [...directGenerated]
    .filter(([ownerId]) => ownerId.endsWith("#__markup") && !knownOwners.has(ownerId))
    .map(([ownerId, styles]) => ({ ownerId, styles: [...styles] }));

  const topology = {
    entries: [...entries, ...markupEntries],
    owners: [...owners, ...markupOwners],
  };

  if (comparison) {
    const expected = readExpectedStyleTopology(
      comparison,
      readStyleCompilationInputs(compilation),
      entryId,
      entryFor,
      ownerFor,
    );

    if (expected && isDeepStrictEqual(topology, expected)) comparison.verified();
  }

  return topology;
}

/**
 * Keep each discovery row and use the checked generated population to derive new rows
 * from the admitted stylesheet events. The observed topology is only the comparison target.
 */
function readExpectedStyleTopology(
  comparison: StyleTopologyComparison,
  actual: ReturnType<typeof readStyleCompilationInputs>,
  entryId: (filename: string) => string,
  entryFor: (filename: string) => StyleTopology["entries"][number],
  ownerFor: (filename: string, id: string) => StyleTopology["owners"][number],
): StyleTopology | undefined {
  const { discovery, orderedModules, generatedOwners } = comparison;
  const oldModules = new Map(discovery.compilation.modules.map((row) => [row.filename, row]));
  const newModules = new Map(
    generatedOwners.map(({ filename, owners }) => [
      filename,
      { filename, owners: owners.map(({ id, name }) => ({ id, name })) },
    ]),
  );
  const expectedEntries = new Map(discovery.topology.entries.map((row) => [row.entryId, row]));
  const expectedOwners = new Map(discovery.topology.owners.map((row) => [row.ownerId, row]));

  if (
    oldModules.size !== discovery.compilation.modules.length ||
    newModules.size !== generatedOwners.length ||
    expectedEntries.size !== discovery.topology.entries.length ||
    expectedOwners.size !== discovery.topology.owners.length ||
    new Set(orderedModules).size !== orderedModules.length ||
    oldModules.size + newModules.size !== orderedModules.length ||
    !isDeepStrictEqual(
      orderedModules.filter((filename) => oldModules.has(filename)),
      [...oldModules.keys()],
    ) ||
    !isDeepStrictEqual(
      orderedModules.filter((filename) => !oldModules.has(filename)),
      [...newModules.keys()],
    ) ||
    actual.appDefaultExport !== discovery.compilation.appDefaultExport
  )
    return undefined;

  const entries: StyleTopology["entries"][number][] = [];
  const owners: StyleTopology["owners"][number][] = [];
  const usedEntries = new Set<string>();
  const usedOwners = new Set<string>();
  const expectedModules: (typeof actual.modules)[number][] = [];

  for (const filename of orderedModules) {
    const old = oldModules.get(filename);
    const next = old ?? newModules.get(filename);
    const id = entryId(filename);

    if (!next || usedEntries.has(id)) return undefined;

    expectedModules.push(next);
    usedEntries.add(id);

    if (old) {
      const row = expectedEntries.get(id);

      if (!row) return undefined;

      entries.push(row);
    } else {
      if (expectedEntries.has(id)) return undefined;

      entries.push(entryFor(filename));
    }

    for (const owner of next.owners ?? []) {
      if (usedOwners.has(owner.id)) return undefined;

      usedOwners.add(owner.id);

      if (old) {
        const row = expectedOwners.get(owner.id);

        if (!row) return undefined;

        owners.push(row);
      } else {
        if (expectedOwners.has(owner.id)) return undefined;

        owners.push(ownerFor(filename, owner.id));
      }
    }
  }

  if (!isDeepStrictEqual(expectedModules, actual.modules)) return undefined;

  entries.push(...discovery.topology.entries.filter((row) => !usedEntries.has(row.entryId)));
  owners.push(...discovery.topology.owners.filter((row) => !usedOwners.has(row.ownerId)));

  if (
    !isDeepStrictEqual(
      entries.filter((row) => expectedEntries.has(row.entryId)),
      discovery.topology.entries,
    ) ||
    !isDeepStrictEqual(
      owners.filter((row) => expectedOwners.has(row.ownerId)),
      discovery.topology.owners,
    )
  )
    return undefined;

  return { entries, owners };
}

function staticStyleImports(
  filename: string,
  source: string,
  kind: "transformed" | "bridge" | "generated",
) {
  const bridge = kind === "bridge";
  const captured = kind !== "transformed";
  const parsed = parseSync(filename, source, {
    lang: bridge ? "js" : filename.endsWith(".tsx") ? "tsx" : "ts",
    astType: bridge ? "js" : "ts",
    range: true,
    sourceType: "module",
  });

  if (captured && parsed.errors.length)
    throw new TypeError(`Invalid captured stylesheet source: ${filename}`);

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
    if (captured && node.phase === "defer") continue;

    const specifier = node.source?.value;

    if (typeof specifier !== "string") continue;

    if (captured && (node.phase || node.attributes?.length))
      throw new TypeError(`Unsupported captured stylesheet request: ${filename} → ${specifier}`);

    imports.push({ position: node.start, specifier });
  }

  return imports;
}

export function readStyleCompilationInputs(compilation: ProjectCompilation) {
  const modules = [...compilation.modules];
  const app = modules.find(([filename]) => filename.endsWith("app.tsx"));

  return {
    modules: modules.map(([filename, module]) => ({
      filename,
      owners:
        module.styleOwners &&
        Array.from(module.styleOwners, (owner) => {
          if (
            !owner ||
            typeof owner.id !== "string" ||
            (owner.name !== undefined && typeof owner.name !== "string")
          )
            throw new TypeError("Expected an emitted stylesheet owner");

          return { id: owner.id, name: owner.name };
        }),
    })),
    appDefaultExport: app && defaultExportName(app[1]),
  };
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
