import {
  assertExactKeys,
  assertSafeServerArtifactPath,
  dataArray,
  isRecord,
  snapshotJsonData,
} from "./hosting-record.ts";
import type { ServerControlV3 } from "./build-control.ts";
import { snapshotCapturedProductionTarget } from "./target.ts";
import type { WorkerdBinding } from "./target.ts";

/** Reserved private server artifact containing the completed Workerd module inventory. */
export const WORKERD_OUTPUT_ARTIFACT_PATH = "workerd-output.json";

/** Fixed Workerd runtime and module-resolution cohort accepted by the source-free reader. */
export const WORKERD_OUTPUT_COHORT = Object.freeze({
  platformVersion: "1.20261024.1",
  compatibilityDate: "2026-10-24",
  compatibilityFlags: Object.freeze(["no_nodejs_compat_v2", "nodejs_als"] as const),
  conditions: Object.freeze(["workerd", "worker", "browser", "import", "default"] as const),
  nativeExternals: Object.freeze(["node:async_hooks", "node:util/types"] as const),
});

/** The Cloudflare-selected cohort adds only its provider runtime builtin. @internal */
export const CLOUDFLARE_WORKERD_OUTPUT_COHORT = Object.freeze({
  ...WORKERD_OUTPUT_COHORT,
  nativeExternals: Object.freeze([
    ...WORKERD_OUTPUT_COHORT.nativeExternals,
    "cloudflare:workers",
  ] as const),
});

type WorkerdOutputCohortV1 = typeof WORKERD_OUTPUT_COHORT | typeof CLOUDFLARE_WORKERD_OUTPUT_COHORT;

/** A literal module request and its captured artifact destination. */
export interface WorkerdOutputModuleImportV1 {
  /** Import row discriminator. */
  readonly kind: "module";
  /** Exact emitted import specifier; the reader does not rewrite or resolve it. */
  readonly specifier: string;
  /** Associated artifact path; the reader checks closure, not specifier-to-path resolution. */
  readonly artifactPath: string;
}

/** A module request retained as one of the fixed Workerd external imports. */
export interface WorkerdOutputExternalImportV1 {
  /** Import row discriminator. */
  readonly kind: "external";
  /** One of the supported native external specifiers. */
  readonly specifier: "node:async_hooks" | "node:util/types" | "cloudflare:workers";
}

/** A literal import row in a Workerd output artifact. */
export type WorkerdOutputImportV1 = WorkerdOutputModuleImportV1 | WorkerdOutputExternalImportV1;

/** One private server artifact and its persisted Workerd module registration. */
export interface WorkerdOutputArtifactV1 {
  /** Slash-relative path shared with the completed Hosting server inventory. */
  readonly artifactPath: string;
  /** Executable module kind, or an unexecuted source anchor pending framework authentication. */
  readonly kind: "esModule" | "json" | "anchor";
  /** Exact synthetic module name derived from `artifactPath`. */
  readonly moduleName: string;
  /** Executable imports; JSON and non-executed anchor rows have none. */
  readonly imports: readonly WorkerdOutputImportV1[];
}

/** Source-free Workerd output metadata stored as the reserved server JSON artifact.
 * The record does not prove source origin, compilation or actual runtime module registration.
 */
export interface WorkerdOutputRecordV1 {
  /** Record schema version. */
  readonly version: 1;
  /** Identity shared with every captured server page. */
  readonly buildIdentity: string;
  /** Exact outer production target binding for the module-worker profile. */
  readonly productionTarget: WorkerdBinding;
  /** Fixed runtime, conditions, and native external cohort. */
  readonly cohort: WorkerdOutputCohortV1;
  /** Captured dispatcher path and selected export name. */
  readonly entry: {
    /** Slash-relative path of the registered dispatcher module. */
    readonly artifactPath: string;
    /** Export selected by every captured server page. */
    readonly exportName: string;
  };
  /** Exhaustive set of private server artifacts, including this record itself. */
  readonly artifacts: readonly WorkerdOutputArtifactV1[];
}

const workerdModulePrefix = "__hesperia_application__/";

/**
 * Encode one Workerd server-output record using its fixed, ordered JSON representation.
 * The output inventory must include `workerd-output.json` itself as a JSON artifact; the outer
 * Hosting server-artifact digest binds these bytes without a self-hash inside the record.
 *
 * @param value - Record data to normalize before inserting it into the server artifact map.
 * @returns Canonical two-space JSON followed by one LF.
 * @throws TypeError for malformed fields, target/cohort data, artifact paths, imports or graph
 * links. Encoding validates the record shape; it does not attest the source or producer.
 */
export function encodeWorkerdOutputRecord(value: unknown): string {
  return `${JSON.stringify(snapshotWorkerdOutputRecord(value), null, 2)}\n`;
}

/**
 * Read and verify the reserved Workerd output record against its validated server capture.
 * This checks persisted target, page, artifact inventory and closed import references only. It
 * does not prove source origin, specifier resolution, runtime module registration or recreate the
 * producer's final compilation session.
 *
 * @param control - Already validated server control from the completed capture.
 * @param verifiedServerFiles - Same-capture server blobs already checked against Hosting digests.
 * @returns The canonical immutable Workerd output record.
 * @throws TypeError for a missing or malformed record, noncanonical UTF-8/JSON, mismatched target,
 * pages, artifact inventory, module graph, or invalid JSON module bytes. Blob read failures retain
 * their original rejection.
 */
export async function readWorkerdOutputRecord(
  control: ServerControlV3,
  verifiedServerFiles: ReadonlyMap<string, Blob>,
): Promise<WorkerdOutputRecordV1> {
  if (control.hosting.version !== 3)
    throw new TypeError("Workerd output requires a Hosting V3 server control");

  const outerPaths = control.hosting.serverArtifacts.map((artifact) => artifact.path);
  const outerPathSet = new Set(outerPaths);

  if (
    outerPathSet.size !== outerPaths.length ||
    verifiedServerFiles.size !== outerPaths.length ||
    outerPaths.some((path) => !verifiedServerFiles.has(path)) ||
    [...verifiedServerFiles.keys()].some((path) => !outerPathSet.has(path))
  )
    throw new TypeError("Workerd server artifact files do not match the Hosting inventory");

  const outputBlob = verifiedServerFiles.get(WORKERD_OUTPUT_ARTIFACT_PATH);

  if (!outputBlob)
    throw new TypeError(`Workerd server artifact is missing: ${WORKERD_OUTPUT_ARTIFACT_PATH}`);

  const outputBytes = new Uint8Array(await outputBlob.arrayBuffer());
  let source: string;

  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(outputBytes);
  } catch {
    throw new TypeError("workerd-output.json must contain valid UTF-8");
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(source);
  } catch {
    throw new TypeError("workerd-output.json must contain valid JSON");
  }

  const record = snapshotWorkerdOutputRecord(parsed);
  const canonicalBytes = new TextEncoder().encode(`${JSON.stringify(record, null, 2)}\n`);

  if (!sameBytes(outputBytes, canonicalBytes))
    throw new TypeError("workerd-output.json must use canonical UTF-8 JSON encoding");

  assertMatchesControl(record, control);
  assertCompleteArtifactInventory(record, verifiedServerFiles);

  for (const artifact of record.artifacts) {
    if (artifact.kind !== "json" || artifact.artifactPath === WORKERD_OUTPUT_ARTIFACT_PATH)
      continue;

    const blob = verifiedServerFiles.get(artifact.artifactPath)!;
    const bytes = new Uint8Array(await blob.arrayBuffer());

    try {
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw new TypeError(`Workerd JSON module is not valid UTF-8 JSON: ${artifact.artifactPath}`);
    }
  }

  return record;
}

function snapshotWorkerdOutputRecord(value: unknown): WorkerdOutputRecordV1 {
  const data = snapshotJsonData(value, "Workerd output record");
  const record = exactRecord(
    data,
    ["version", "buildIdentity", "productionTarget", "cohort", "entry", "artifacts"],
    "Workerd output record",
  );

  if (record.version !== 1) throw new TypeError("unsupported Workerd output record version");

  const buildIdentity = nonemptyString(record.buildIdentity, "Workerd output buildIdentity");
  const productionTarget = snapshotWorkerdTarget(record.productionTarget);
  const cohort = snapshotCohort(record.cohort);
  const rawEntry = exactRecord(
    record.entry,
    ["artifactPath", "exportName"],
    "Workerd output entry",
  );
  const entryPath = safeArtifactPath(rawEntry.artifactPath, "Workerd output entry artifactPath");
  const exportName = nonemptyString(rawEntry.exportName, "Workerd output entry exportName");
  const artifacts = snapshotArtifacts(record.artifacts, cohort);
  const byPath = new Map(artifacts.map((artifact) => [artifact.artifactPath, artifact]));
  const entryArtifact = byPath.get(entryPath);
  const recordArtifact = byPath.get(WORKERD_OUTPUT_ARTIFACT_PATH);

  if (!entryArtifact || entryArtifact.kind !== "esModule")
    throw new TypeError("Workerd output entry must name an esModule artifact");

  if (!recordArtifact || recordArtifact.kind !== "json" || recordArtifact.imports.length !== 0)
    throw new TypeError("workerd-output.json must be a JSON artifact with no imports");

  assertClosedImports(artifacts, byPath);

  return Object.freeze({
    version: 1,
    buildIdentity,
    productionTarget,
    cohort,
    entry: Object.freeze({ artifactPath: entryPath, exportName }),
    artifacts,
  });
}

function snapshotWorkerdTarget(value: unknown): WorkerdBinding {
  const target = snapshotCapturedProductionTarget(value);

  if (
    target.declaration.runtime !== "workerd" ||
    target.declaration.profile !== "module-worker" ||
    target.descriptorIdentity !== "hesperia.target/workerd-module-worker/1" ||
    target.descriptorRevision !== 1
  )
    throw new TypeError("Workerd output requires the exact module-worker binding");

  return target;
}

function snapshotCohort(value: unknown): WorkerdOutputCohortV1 {
  const cohort = exactRecord(
    value,
    ["platformVersion", "compatibilityDate", "compatibilityFlags", "conditions", "nativeExternals"],
    "Workerd output cohort",
  );
  const compatibilityFlags = stringArray(cohort.compatibilityFlags, "compatibilityFlags");
  const conditions = stringArray(cohort.conditions, "conditions");
  const nativeExternals = stringArray(cohort.nativeExternals, "nativeExternals");

  if (
    cohort.platformVersion !== WORKERD_OUTPUT_COHORT.platformVersion ||
    cohort.compatibilityDate !== WORKERD_OUTPUT_COHORT.compatibilityDate ||
    !sameStrings(compatibilityFlags, WORKERD_OUTPUT_COHORT.compatibilityFlags) ||
    !sameStrings(conditions, WORKERD_OUTPUT_COHORT.conditions)
  )
    throw new TypeError("Workerd output cohort does not match the supported platform profile");

  if (sameStrings(nativeExternals, WORKERD_OUTPUT_COHORT.nativeExternals))
    return WORKERD_OUTPUT_COHORT;

  if (sameStrings(nativeExternals, CLOUDFLARE_WORKERD_OUTPUT_COHORT.nativeExternals))
    return CLOUDFLARE_WORKERD_OUTPUT_COHORT;

  throw new TypeError("Workerd output cohort does not match the supported platform profile");
}

function snapshotArtifacts(
  value: unknown,
  cohort: WorkerdOutputCohortV1,
): readonly WorkerdOutputArtifactV1[] {
  const rows = dataArray(value, "Workerd output artifacts");
  const artifacts = rows.map((row, index) => {
    const label = `Workerd output artifacts[${index}]`;
    const base = exactRecord(row, ["artifactPath", "kind", "moduleName", "imports"], label);
    const artifactPath = safeArtifactPath(base.artifactPath, `${label}.artifactPath`);

    if (base.kind !== "esModule" && base.kind !== "json" && base.kind !== "anchor")
      throw new TypeError(`${label}.kind must be esModule, json, or anchor`);

    const moduleName = nonemptyString(base.moduleName, `${label}.moduleName`);

    if (moduleName !== `${workerdModulePrefix}${artifactPath}`)
      throw new TypeError(`${label}.moduleName does not match its artifactPath`);

    const imports = snapshotImports(base.imports, label, cohort);

    if ((base.kind === "json" || base.kind === "anchor") && imports.length !== 0)
      throw new TypeError(`${label} JSON and anchor artifacts cannot declare imports`);

    return Object.freeze({ artifactPath, kind: base.kind, moduleName, imports });
  });
  const paths = new Set(artifacts.map((artifact) => artifact.artifactPath));
  const names = new Set(artifacts.map((artifact) => artifact.moduleName));

  if (paths.size !== artifacts.length || names.size !== artifacts.length)
    throw new TypeError("Workerd output artifact paths and module names must be unique");

  return Object.freeze(
    artifacts.sort((left, right) => compareStrings(left.artifactPath, right.artifactPath)),
  );
}

function snapshotImports(
  value: unknown,
  label: string,
  cohort: WorkerdOutputCohortV1,
): readonly WorkerdOutputImportV1[] {
  const rows = dataArray(value, `${label}.imports`);
  const imports = rows.map((item, index): WorkerdOutputImportV1 => {
    const importLabel = `${label}.imports[${index}]`;

    if (!isRecord(item)) throw new TypeError(`${importLabel} must be a record`);

    const preliminary = item;
    const specifier = nonemptyString(preliminary.specifier, `${importLabel}.specifier`);

    if (preliminary.kind === "external") {
      if (
        (specifier !== "node:async_hooks" &&
          specifier !== "node:util/types" &&
          specifier !== "cloudflare:workers") ||
        !cohort.nativeExternals.some((external) => external === specifier)
      )
        throw new TypeError(`${importLabel} names an unsupported Workerd external`);

      exactRecord(item, ["kind", "specifier"], importLabel);

      return Object.freeze({ kind: "external", specifier });
    }

    if (preliminary.kind !== "module")
      throw new TypeError(`${importLabel}.kind must be module or external`);

    const moduleImport = exactRecord(item, ["kind", "specifier", "artifactPath"], importLabel);

    return Object.freeze({
      kind: "module",
      specifier,
      artifactPath: safeArtifactPath(moduleImport.artifactPath, `${importLabel}.artifactPath`),
    });
  });
  const specifiers = imports.map((item) => item.specifier);

  if (new Set(specifiers).size !== specifiers.length)
    throw new TypeError(`${label}.imports must not repeat a specifier`);

  return Object.freeze(
    imports.sort((left, right) => compareStrings(left.specifier, right.specifier)),
  );
}

function assertClosedImports(
  artifacts: readonly WorkerdOutputArtifactV1[],
  byPath: ReadonlyMap<string, WorkerdOutputArtifactV1>,
): void {
  for (const artifact of artifacts) {
    for (const item of artifact.imports) {
      if (item.kind === "external") continue;

      if (!byPath.has(item.artifactPath) || byPath.get(item.artifactPath)?.kind === "anchor")
        throw new TypeError(
          `Workerd module import is not closed over the captured artifact inventory: ${item.specifier}`,
        );
    }
  }
}

function assertMatchesControl(record: WorkerdOutputRecordV1, control: ServerControlV3): void {
  if (JSON.stringify(record.productionTarget) !== JSON.stringify(control.productionTarget))
    throw new TypeError("Workerd output target does not match the completed server control");

  const pages = [...control.hosting.serverPages, ...(control.hosting.staticServingPages ?? [])];

  if (pages.length === 0)
    throw new TypeError("Workerd output requires at least one captured server page");

  for (const page of pages) {
    if (
      page.buildIdentity !== record.buildIdentity ||
      page.serverEntry.path !== record.entry.artifactPath ||
      page.serverEntry.exportName !== record.entry.exportName
    )
      throw new TypeError("Workerd output entry does not match every captured server page");
  }
}

function assertCompleteArtifactInventory(
  record: WorkerdOutputRecordV1,
  serverFiles: ReadonlyMap<string, Blob>,
): void {
  if (
    record.artifacts.length !== serverFiles.size ||
    record.artifacts.some((artifact) => !serverFiles.has(artifact.artifactPath)) ||
    [...serverFiles.keys()].some(
      (path) => !record.artifacts.some((artifact) => artifact.artifactPath === path),
    )
  )
    throw new TypeError("Workerd output artifacts do not match the complete server file inventory");
}

function exactRecord(value: unknown, keys: string[], label: string): Record<PropertyKey, unknown> {
  if (!isRecord(value)) throw new TypeError(`${label} must be a record`);

  assertExactKeys(value, keys, label);

  return value;
}

function safeArtifactPath(value: unknown, label: string): string {
  assertSafeServerArtifactPath(value, label);

  return value;
}

function nonemptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`${label} must be a non-empty string`);

  return value;
}

function stringArray(value: unknown, label: string): readonly string[] {
  return dataArray(value, label).map((item, index) => nonemptyString(item, `${label}[${index}]`));
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
