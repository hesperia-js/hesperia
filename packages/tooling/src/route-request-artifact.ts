import { createHash } from "node:crypto";
import { join } from "node:path";
import type { analyzeRouteModule, VirtualModule } from "@hesperia/compiler/tooling";

type RouteHeaderProjection = NonNullable<ReturnType<typeof analyzeRouteModule>["headerProjection"]>;

/** One compiler-projected route header artifact and its source correlation labels. */
export interface RouteHeaderArtifactInput {
  /** Exact route identity selected by the caller's captured manifest. */
  readonly routeId: string;
  /** Authored route source filename from the caller's immutable snapshot. */
  readonly sourceFilename: string;
  /** Snapshot source digest retained for correlation only. */
  readonly sourceDigest: string;
  /** Compiler-owned static projection; absent data is refused. */
  readonly projection?: RouteHeaderProjection;
}

/** One generated literal header module associated with its captured route source. */
export interface RouteHeaderArtifact {
  /** Exact route identity selected by the caller's captured manifest. */
  readonly routeId: string;
  /** Authored route source filename from the caller's immutable snapshot. */
  readonly sourceFilename: string;
  /** Snapshot source digest retained for correlation only. */
  readonly sourceDigest: string;
  /** The actual generated module inserted into the caller's checked source population. */
  readonly module: VirtualModule;
}

/**
 * Generate static tuple exports for routes whose header projection is fully literal.
 *
 * @param root - Project root used only to name virtual module identities.
 * @param records - Route identities and compiler projections from one source snapshot.
 * @returns Frozen per-route module records for literal projections; proved absence emits no record.
 * @throws TypeError when an input projection is absent or unproved, identities are duplicated,
 *   or the source correlation is inconsistent.
 * This function does not read, parse, evaluate, or write authored files. Source digests are labels,
 * not authority.
 */
export function createRouteHeaderArtifacts(
  root: string,
  records: readonly RouteHeaderArtifactInput[],
): readonly RouteHeaderArtifact[] {
  if (root.length === 0) throw new TypeError("A route header artifact requires a project root");

  const routeIds = new Set<string>();
  const outputNames = new Set<string>();
  const literalRecords: {
    readonly routeId: string;
    readonly sourceFilename: string;
    readonly sourceDigest: string;
    readonly projection: Extract<RouteHeaderProjection, { kind: "literal" }>;
  }[] = [];

  for (const record of records) {
    if (
      record.routeId.length === 0 ||
      record.sourceFilename.length === 0 ||
      record.sourceDigest.length === 0
    )
      throw new TypeError("A route header artifact requires nonempty source identity fields");

    if (routeIds.has(record.routeId))
      throw new TypeError(`Duplicate route header artifact identity ${record.routeId}`);

    routeIds.add(record.routeId);

    const projection = record.projection;

    if (!projection || projection.version !== 1)
      throw new TypeError(`Route ${record.routeId} has no supported header projection`);

    if (projection.kind === "none") continue;

    if (projection.kind !== "literal")
      throw new TypeError(`Route ${record.routeId} has an unproved header projection`);

    const { declaration } = projection;

    if (
      declaration.filename !== record.sourceFilename ||
      declaration.span.start < 0 ||
      declaration.span.end < declaration.span.start ||
      declaration.source !==
        `${declaration.filename}:${declaration.span.start}-${declaration.span.end}`
    )
      throw new TypeError(`Route ${record.routeId} header source correlation is inconsistent`);

    if (
      !Array.isArray(projection.entries) ||
      projection.entries.some(
        (entry) =>
          !Array.isArray(entry) ||
          entry.length !== 2 ||
          typeof entry[0] !== "string" ||
          typeof entry[1] !== "string",
      )
    )
      throw new TypeError(`Route ${record.routeId} has an invalid literal header projection`);

    const filename = routeHeaderFilename(root, record.routeId);

    if (outputNames.has(filename))
      throw new TypeError(`Route header artifact filename collision for ${record.routeId}`);

    outputNames.add(filename);
    literalRecords.push({ ...record, projection });
  }

  return Object.freeze(
    literalRecords.map((record) =>
      Object.freeze({
        routeId: record.routeId,
        sourceFilename: record.sourceFilename,
        sourceDigest: record.sourceDigest,
        module: routeHeaderModule(routeHeaderFilename(root, record.routeId), record.projection),
      }),
    ),
  );
}

function routeHeaderFilename(root: string, routeId: string): string {
  const token = createHash("sha256").update(routeId).digest("hex");

  return join(root, ".hesperia", "generated", "route-request-artifacts", `${token}.ts`);
}

function routeHeaderModule(
  filename: string,
  projection: Extract<RouteHeaderProjection, { kind: "literal" }>,
): VirtualModule {
  const entries = projection.entries
    .map(
      ([name, value]) =>
        `  Object.freeze([${JSON.stringify(name)}, ${JSON.stringify(value)}] as const),`,
    )
    .join("\n");
  const source = `export const routeHeaderEntries: readonly (readonly [string, string])[] = Object.freeze([\n${entries}\n]);\n`;

  return Object.freeze({ filename, source });
}
