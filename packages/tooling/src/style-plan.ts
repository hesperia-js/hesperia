import { basename } from "node:path";
import {
  readBundledCssBuildOrigins,
  type BundledCss,
  type BundledCssRoot,
} from "./css-bundling.ts";
import type { StyleTopology } from "./style-topology.ts";
import type { RouteStyleMetadata } from "./route-style-topology.ts";

export interface StyleRevisionPlan {
  readonly assets: readonly {
    readonly id: string;
    readonly revision: string;
    readonly path: string;
    readonly link?: StyleLinkMetadata;
  }[];
  readonly owners: StyleTopology["owners"];
  readonly entries: StyleTopology["entries"];
  readonly compositions: RouteStyleMetadata["compositions"];
}

export interface StyleLinkMetadata {
  readonly rel: string;
  readonly media?: string;
  readonly disabled?: boolean;
  readonly title?: string;
  readonly requestAttributes?: Readonly<Record<string, string>>;
}

export interface StylePlanReferenceSource {
  readonly source: string;
  readonly plan: StyleRevisionPlan;
  readonly sites: readonly {
    readonly declarationKey: string;
    readonly role: "style-href";
    readonly resourceOriginKey: string;
    readonly sourceCoordinateUnit: "utf16";
    readonly span: { readonly start: number; readonly end: number };
    readonly decodedValue: string;
    readonly assetIndex: number;
    readonly root: BundledCssRoot;
  }[];
}

const stylePlanReferenceSources = new WeakMap<
  BundledCss,
  Map<string, { readonly source: StylePlanReferenceSource; readonly planSnapshot: string }>
>();

/** Read the original source and typed path relation from a genuine unchanged CSS bundle. */
export function readStylePlanReferenceSource(
  bundled: BundledCss,
  source: string,
): StylePlanReferenceSource | undefined {
  const retained = stylePlanReferenceSources.get(bundled)?.get(source);

  if (!retained || !readBundledCssBuildOrigins(bundled)) return undefined;

  try {
    if (
      JSON.stringify(retained.source.plan) !== retained.planSnapshot ||
      !retained.source.sites.every(
        (site) =>
          bundled.roots[site.assetIndex] === site.root &&
          retained.source.plan.assets[site.assetIndex]?.path === site.decodedValue,
      )
    )
      return undefined;
  } catch {
    return undefined;
  }

  return retained.source;
}

export function styleRevisionPlan(
  bundled: BundledCss,
  topology: StyleTopology,
  compositions: RouteStyleMetadata["compositions"] = [],
  linkMetadata: ReadonlyMap<string, StyleLinkMetadata> = new Map(),
): StyleRevisionPlan {
  return {
    assets: bundled.roots.map((root) => ({
      id: root.id,
      revision: root.revision,
      path: root.href ?? `./${basename(root.path)}`,
      ...(linkMetadata.has(root.id) ? { link: linkMetadata.get(root.id)! } : {}),
    })),
    owners: topology.owners,
    entries: topology.entries,
    compositions,
  };
}

/** Emit one shared module so every generated definition uses the same style runtime. */
export function stylePlanSource(
  bundled: BundledCss,
  topology: StyleTopology,
  runtimeModule: string,
  generatedFilename: string,
  development = false,
  compositions: RouteStyleMetadata["compositions"] = [],
  linkMetadata: ReadonlyMap<string, StyleLinkMetadata> = new Map(),
): string {
  const plan = styleRevisionPlan(bundled, topology, compositions, linkMetadata);
  const sites: StylePlanReferenceSource["sites"][number][] = [];
  const typeChecked = generatedFilename.endsWith(".ts");

  type RuntimeStylePlanIdentityPath =
    | '["assets"][number]["id"]'
    | '["owners"][number]["ownerId"]'
    | '["owners"][number]["styles"][number]'
    | '["entries"][number]["entryId"]'
    | '["entries"][number]["closure"][number]'
    | '["compositions"][number]["compositionId"]'
    | '["compositions"][number]["entries"][number]'
    | '["compositions"][number]["styles"][number]';
  const identity = (value: string, planPath: RuntimeStylePlanIdentityPath): string =>
    `${JSON.stringify(value)}${typeChecked ? ` as Parameters<typeof createInternalStyleRuntime>[0]${planPath}` : ""}`;
  const owners = typeChecked
    ? `[${plan.owners
        .map(
          ({ ownerId, styles }) =>
            `{ownerId:${identity(ownerId, '["owners"][number]["ownerId"]')},styles:[${styles
              .map((id) => identity(id, '["owners"][number]["styles"][number]'))
              .join(",")}]}`,
        )
        .join(",")}]`
    : JSON.stringify(plan.owners);
  const entries = typeChecked
    ? `[${plan.entries
        .map(
          ({ entryId, closure }) =>
            `{entryId:${identity(entryId, '["entries"][number]["entryId"]')},closure:[${closure
              .map((id) => identity(id, '["entries"][number]["closure"][number]'))
              .join(",")}]}`,
        )
        .join(",")}]`
    : JSON.stringify(plan.entries);
  const styleCompositions = typeChecked
    ? `[${plan.compositions
        .map(
          ({ compositionId, entries, styles }) =>
            `{compositionId:${identity(compositionId, '["compositions"][number]["compositionId"]')},entries:[${entries
              .map((id) => identity(id, '["compositions"][number]["entries"][number]'))
              .join(",")}],styles:[${styles
              .map((id) => identity(id, '["compositions"][number]["styles"][number]'))
              .join(",")}]}`,
        )
        .join(",")}]`
    : JSON.stringify(plan.compositions);
  let source =
    `import { createInternalStyleRuntime } from ${JSON.stringify(runtimeModule)};\n` +
    "export const styles = createInternalStyleRuntime({assets:[";

  for (const [assetIndex, asset] of plan.assets.entries()) {
    const root = bundled.roots[assetIndex]!;
    const path = asset.path;
    const relative = path.startsWith("./") || path.startsWith("../");

    if (assetIndex !== 0) source += ",";

    source += `{id:${identity(asset.id, '["assets"][number]["id"]')},revision:${JSON.stringify(asset.revision)},href:${relative ? "new URL(" : ""}`;
    const start = source.length;

    source += JSON.stringify(path);
    sites.push(
      Object.freeze({
        declarationKey: `style:${asset.id}`,
        role: "style-href",
        resourceOriginKey: `style:${asset.id}`,
        sourceCoordinateUnit: "utf16",
        span: Object.freeze({ start, end: source.length }),
        decodedValue: path,
        assetIndex,
        root,
      }),
    );
    source += `${relative ? ",import.meta.url).href" : ""}${asset.link ? `,link:${JSON.stringify(asset.link)}` : ""}}`;
  }

  source += `],owners:${owners},entries:${entries},compositions:${styleCompositions}});`;
  const suffix = development
    ? [
        `addEventListener("hesperia:style-revision", event => {`,
        `  const detail = event.detail;`,
        `  if (!detail || !detail.plan || !detail.resolve || !detail.reject) return;`,
        `  event.preventDefault();`,
        `  const next = {...detail.plan, assets: detail.plan.assets.map(asset => ({id: asset.id, revision: asset.revision, href: asset.path.startsWith("./") || asset.path.startsWith("../") ? new URL(asset.path, import.meta.url).href : asset.path, ...(asset.link ? {link: asset.link} : {})}))};`,
        `  void styles.prepareRevision(next, document.head).then(revision => { try { revision.publish(); detail.resolve(); } finally { revision.release(); } }, detail.reject).catch(detail.reject);`,
        `});`,
      ].join("\n")
    : "";

  if (suffix.length !== 0) source += `\n${suffix}`;

  let sources = stylePlanReferenceSources.get(bundled);

  if (!sources) stylePlanReferenceSources.set(bundled, (sources = new Map()));

  if (!sources.has(source))
    sources.set(source, {
      source: Object.freeze({ source, plan, sites: Object.freeze(sites) }),
      planSnapshot: JSON.stringify(plan),
    });

  return source;
}
