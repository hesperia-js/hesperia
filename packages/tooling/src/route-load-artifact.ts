import { createHash } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { VirtualModule } from "@hesperia/compiler/tooling";

/** One prospective route-loader module and its source-correlation labels. */
export interface RouteLoadArtifactInput {
  /** Exact declaring route identity selected by the caller's captured manifest. */
  readonly routeId: string;
  /** Authored route source filename nominated by the caller's immutable snapshot. */
  readonly sourceFilename: string;
  /** Snapshot source digest retained for correlation only. */
  readonly sourceDigest: string;
}

/** One prospective static import of an authored route loader. */
export interface RouteLoadArtifact {
  /** Exact declaring route identity selected by the caller's captured manifest. */
  readonly routeId: string;
  /** Authored route source filename retained for correlation only. */
  readonly sourceFilename: string;
  /** Snapshot source digest retained for correlation only. */
  readonly sourceDigest: string;
  /** Static importer module to include in the prospective checked source population. */
  readonly module: VirtualModule;
}

/**
 * Generate prospective static imports of each candidate route file's actual default `load` member.
 *
 * @param root Project root used to name generated module identities and bound source imports.
 * @param records Declaring route identities and source-correlation labels nominated by the caller.
 * @returns One frozen module record per input candidate; an empty input makes no absence claim.
 * @throws TypeError when identity fields are empty, duplicated, or outside the project root.
 *
 * This function does not read, parse, evaluate, or write authored files. The generated non-null
 * assertion does not prove callability or server eligibility; the final retained native
 * CheckingSession must validate the actual member and complete evaluated import closure before
 * emission or use. Source digests
 * are labels, not authority.
 */
export function createRouteLoadArtifacts(
  root: string,
  records: readonly RouteLoadArtifactInput[],
): readonly RouteLoadArtifact[] {
  if (root.length === 0) throw new TypeError("A route-load artifact requires a project root");

  const projectRoot = resolve(root);
  const routeIds = new Set<string>();
  const outputNames = new Set<string>();
  const artifacts: RouteLoadArtifact[] = [];

  for (const record of records) {
    if (
      record.routeId.length === 0 ||
      record.sourceFilename.length === 0 ||
      record.sourceDigest.length === 0
    )
      throw new TypeError("A route-load artifact requires nonempty source identity fields");

    if (routeIds.has(record.routeId))
      throw new TypeError(`Duplicate route-load artifact identity ${record.routeId}`);

    routeIds.add(record.routeId);

    const sourceFilename = resolve(projectRoot, record.sourceFilename);
    const sourceRelative = relative(projectRoot, sourceFilename);

    if (
      sourceRelative.length === 0 ||
      sourceRelative === ".." ||
      sourceRelative.startsWith(`..${sep}`) ||
      isAbsolute(sourceRelative)
    )
      throw new TypeError(`Route ${record.routeId} loader source is outside the project root`);

    const filename = routeLoadFilename(projectRoot, record.routeId);

    if (outputNames.has(filename))
      throw new TypeError(`Route-load artifact filename collision for ${record.routeId}`);

    outputNames.add(filename);
    artifacts.push(
      Object.freeze({
        routeId: record.routeId,
        sourceFilename: record.sourceFilename,
        sourceDigest: record.sourceDigest,
        module: routeLoadModule(filename, sourceFilename),
      }),
    );
  }

  return Object.freeze(artifacts);
}

function routeLoadFilename(root: string, routeId: string): string {
  const token = createHash("sha256").update(routeId).digest("hex");

  return join(root, ".hesperia", "generated", "route-request-artifacts", `route-load-${token}.ts`);
}

function routeLoadModule(filename: string, sourceFilename: string): VirtualModule {
  const relativeSource = relative(dirname(filename), sourceFilename).replaceAll("\\", "/");
  const specifier = relativeSource.startsWith(".") ? relativeSource : `./${relativeSource}`;
  const source = `import routeConfiguration from ${JSON.stringify(specifier)};\nexport const routeLoad = routeConfiguration.load!;\n`;

  return Object.freeze({ filename, source });
}

/** One prospective static import of the authored route declaration's entries function. */
export interface StaticEntriesArtifactInput {
  /** Exact declaring route identity selected by the caller's captured manifest. */
  readonly routeId: string;
  /** Authored route source filename nominated by the immutable snapshot. */
  readonly sourceFilename: string;
  /** Snapshot source digest retained for correlation only. */
  readonly sourceDigest: string;
  /** Exact authored entries property range retained for correlation only. */
  readonly declarationSpan: { readonly start: number; readonly end: number };
}

/** A distinct prospective entries import; it is not a route-loader artifact. */
export interface StaticEntriesArtifact {
  /** Exact declaring route identity selected by the caller's captured manifest. */
  readonly routeId: string;
  /** Authored route source filename retained for correlation only. */
  readonly sourceFilename: string;
  /** Snapshot source digest retained for correlation only. */
  readonly sourceDigest: string;
  /** Authored entries property range retained for correlation only. */
  readonly declarationSpan: { readonly start: number; readonly end: number };
  /** Generated export name containing the exact authored entries member. */
  readonly generatedExportName: "entries";
  /** Static importer module to include in the same prospective checked source population. */
  readonly module: VirtualModule;
}

/**
 * Generate prospective static imports of the exact authored entries member.
 *
 * The import stays separate from route-load artifacts. Digests and declaration spans are
 * correlation metadata; the final retained native checking session must authenticate the
 * original declaration, its resolved binding and the complete evaluated import closure.
 *
 * @param root Project root used to name generated module identities and bound source imports.
 * @param records Scanner-selected route identities with one authored entries declaration each.
 * @returns One frozen importer per record.
 * @throws TypeError for duplicate route identities, malformed spans or source paths outside root.
 */
export function createStaticEntriesArtifacts(
  root: string,
  records: readonly StaticEntriesArtifactInput[],
): readonly StaticEntriesArtifact[] {
  if (root.length === 0) throw new TypeError("A static-entries artifact requires a project root");

  const projectRoot = resolve(root);
  const routeIds = new Set<string>();
  const outputNames = new Set<string>();
  const artifacts: StaticEntriesArtifact[] = [];

  for (const record of records) {
    if (typeof record.routeId !== "string")
      throw new TypeError("A static-entries artifact requires a route identity");

    if (record.sourceFilename.length === 0 || record.sourceDigest.length === 0)
      throw new TypeError("A static-entries artifact requires nonempty source identity fields");

    if (
      !Number.isSafeInteger(record.declarationSpan.start) ||
      !Number.isSafeInteger(record.declarationSpan.end) ||
      record.declarationSpan.start < 0 ||
      record.declarationSpan.end <= record.declarationSpan.start
    )
      throw new TypeError(
        "A static-entries artifact requires a nonempty authored declaration span",
      );

    if (routeIds.has(record.routeId))
      throw new TypeError("Duplicate static-entries artifact identity " + record.routeId);

    routeIds.add(record.routeId);

    const sourceFilename = resolve(projectRoot, record.sourceFilename);
    const sourceRelative = relative(projectRoot, sourceFilename);

    if (
      sourceRelative.length === 0 ||
      sourceRelative === ".." ||
      sourceRelative.startsWith(".." + sep) ||
      isAbsolute(sourceRelative)
    )
      throw new TypeError(
        "Route " + record.routeId + " entries source is outside the project root",
      );

    const filename = routeEntriesFilename(projectRoot, record.routeId);

    if (outputNames.has(filename))
      throw new TypeError("Static-entries artifact filename collision for " + record.routeId);

    outputNames.add(filename);
    artifacts.push(
      Object.freeze({
        routeId: record.routeId,
        sourceFilename: record.sourceFilename,
        sourceDigest: record.sourceDigest,
        declarationSpan: Object.freeze({
          start: record.declarationSpan.start,
          end: record.declarationSpan.end,
        }),
        generatedExportName: "entries" as const,
        module: routeEntriesModule(filename, sourceFilename),
      }),
    );
  }

  return Object.freeze(artifacts);
}

function routeEntriesFilename(root: string, routeId: string): string {
  const token = createHash("sha256").update(routeId).digest("hex");

  return join(
    root,
    ".hesperia",
    "generated",
    "static-entry-artifacts",
    "static-entries-" + token + ".ts",
  );
}

function routeEntriesModule(filename: string, sourceFilename: string): VirtualModule {
  const relativeSource = relative(dirname(filename), sourceFilename).replaceAll("\\", "/");
  const specifier = relativeSource.startsWith(".") ? relativeSource : "./" + relativeSource;
  const source =
    "import routeConfiguration from " +
    JSON.stringify(specifier) +
    ";\n" +
    "export const entries = routeConfiguration.entries!;\n";

  return Object.freeze({ filename, source });
}

/** One prospective static import of the authored route declaration's inputs member. */
export interface RouteInputsArtifactInput {
  /** Exact declaring route identity selected by the caller's captured manifest. */
  readonly routeId: string;
  /** Authored route source filename nominated by the immutable snapshot. */
  readonly sourceFilename: string;
  /** Snapshot source digest retained for correlation only. */
  readonly sourceDigest: string;
  /** Exact authored inputs property range retained for correlation only. */
  readonly declarationSpan: { readonly start: number; readonly end: number };
}

/** A distinct prospective import of the authored route declaration's inputs member. */
export interface RouteInputsArtifact {
  /** Exact declaring route identity selected by the caller's captured manifest. */
  readonly routeId: string;
  /** Authored route source filename retained for correlation only. */
  readonly sourceFilename: string;
  /** Snapshot source digest retained for correlation only. */
  readonly sourceDigest: string;
  /** Authored inputs property range retained for correlation only. */
  readonly declarationSpan: { readonly start: number; readonly end: number };
  /** Generated export name containing the authored inputs member value. */
  readonly generatedExportName: "routeInputs";
  /** Static importer module to include in the prospective checked source population. */
  readonly module: VirtualModule;
}

/**
 * Generate prospective static imports of each route module's actual default `.inputs` member.
 *
 * The artifact carries source-correlation labels and reads the member from the imported route
 * default without interpreting its descriptor or schema behavior. The final retained native
 * checking session must authenticate the own member, exact binding, and complete evaluated import
 * closure before the value can be used. Empty input does not prove that no route declared inputs.
 *
 * @param root Project root used to name generated module identities and bound source imports.
 * @param records Scanner-selected route identities with one authored inputs declaration each.
 * @returns One frozen importer per record.
 * @throws TypeError for duplicate route identities, malformed spans or source paths outside root.
 */
export function createRouteInputsArtifacts(
  root: string,
  records: readonly RouteInputsArtifactInput[],
): readonly RouteInputsArtifact[] {
  if (root.length === 0) throw new TypeError("A route-input artifact requires a project root");

  const projectRoot = resolve(root);
  const routeIds = new Set<string>();
  const outputNames = new Set<string>();
  const artifacts: RouteInputsArtifact[] = [];

  for (const record of records) {
    if (typeof record.routeId !== "string")
      throw new TypeError("A route-input artifact requires a route identity");

    if (record.sourceFilename.length === 0 || record.sourceDigest.length === 0)
      throw new TypeError("A route-input artifact requires nonempty source identity fields");

    if (
      !Number.isSafeInteger(record.declarationSpan.start) ||
      !Number.isSafeInteger(record.declarationSpan.end) ||
      record.declarationSpan.start < 0 ||
      record.declarationSpan.end <= record.declarationSpan.start
    )
      throw new TypeError("A route-input artifact requires a nonempty authored declaration span");

    if (routeIds.has(record.routeId))
      throw new TypeError("Duplicate route-input artifact identity " + record.routeId);

    routeIds.add(record.routeId);

    const sourceFilename = resolve(projectRoot, record.sourceFilename);
    const sourceRelative = relative(projectRoot, sourceFilename);

    if (
      sourceRelative.length === 0 ||
      sourceRelative === ".." ||
      sourceRelative.startsWith(".." + sep) ||
      isAbsolute(sourceRelative)
    )
      throw new TypeError("Route " + record.routeId + " inputs source is outside the project root");

    const filename = routeInputsFilename(projectRoot, record.routeId);

    if (outputNames.has(filename))
      throw new TypeError("Route-input artifact filename collision for " + record.routeId);

    outputNames.add(filename);
    const generatedExportName = "routeInputs";
    const artifact: RouteInputsArtifact = Object.freeze({
      routeId: record.routeId,
      sourceFilename: record.sourceFilename,
      sourceDigest: record.sourceDigest,
      declarationSpan: Object.freeze({
        start: record.declarationSpan.start,
        end: record.declarationSpan.end,
      }),
      generatedExportName,
      module: routeInputsModule(filename, sourceFilename),
    });

    artifacts.push(artifact);
  }

  return Object.freeze(artifacts);
}

function routeInputsFilename(root: string, routeId: string): string {
  const token = createHash("sha256").update(routeId).digest("hex");

  return join(
    root,
    ".hesperia",
    "generated",
    "route-input-artifacts",
    "route-inputs-" + token + ".ts",
  );
}

function routeInputsModule(filename: string, sourceFilename: string): VirtualModule {
  const relativeSource = relative(dirname(filename), sourceFilename).replaceAll("\\", "/");
  const specifier = relativeSource.startsWith(".") ? relativeSource : "./" + relativeSource;
  const source =
    "import routeConfiguration from " +
    JSON.stringify(specifier) +
    ";\n" +
    "export const routeInputs = routeConfiguration.inputs;\n";

  return Object.freeze({ filename, source });
}
