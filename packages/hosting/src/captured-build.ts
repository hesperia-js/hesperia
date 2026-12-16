import { canonicalizeMountURL } from "./internal/mount.ts";
import {
  assertCanonicalAssetPath,
  assertExactKeys,
  assertSafeServerArtifactPath,
  assertString,
  dataArray,
  dataProperties,
  digestHex,
  immutableBlobMap,
  isRecord,
  jsonRecord,
  ownDataFields,
  sha256Pattern,
  snapshotJsonData,
  snapshotPublicFileMetadata,
  snapshotTargetedHosting,
  snapshotTargetedStaticHosting,
  validateContentType,
} from "./hosting-record.ts";
import type {
  CapturedBuild,
  CapturedServerBuild,
  CapturedStaticBuildV1,
  HostingStaticRecordV1,
  HostSelection,
  HostingRecordV2,
  HostingServerArtifactRecord,
  HostingServerPagePlan,
  HostingStaticServingPagePlanV1,
  HostingRouteLoadProgramV1,
  HostingRouteDataEntryV1,
} from "./index.ts";
import type {
  TargetedCapturedBuild,
  TargetedControlRecordV3,
  TargetedDeploymentCapturedBuildV4,
  StaticControlV1,
  TargetedStaticCapturedBuildV1,
} from "./build-control.ts";
import { snapshotCapturedProductionTarget } from "./target.ts";
import { snapshotHostSelection } from "./host-selection.ts";
import type { GeneratedAssetSelection } from "./generated-assets.ts";
import { snapshotDeployment } from "./deployment.ts";
import type { HostingPublicFileMetadataSnapshot } from "./hosting-record.ts";
import { readWorkerdOutputRecord } from "./workerd-output.ts";

export {
  assertCanonicalAssetPath,
  assertSafeServerArtifactPath,
  isRecord,
  snapshotPublicFileMetadata,
};

interface HostingAssetSnapshot {
  readonly path: unknown;
  readonly sha256: unknown;
  readonly contentType: unknown;
  readonly blob: Blob;
}

interface HostingPublicFileSnapshot extends HostingPublicFileMetadataSnapshot {
  readonly blob: Blob;
}

interface CapturedSnapshot {
  readonly version: unknown;
  readonly mode: unknown;
  readonly standaloneMountURL: unknown;
  readonly startupAsset: unknown;
  readonly assets: readonly HostingAssetSnapshot[];
  readonly publicFiles: readonly HostingPublicFileSnapshot[];
  readonly selectedMountURL: unknown;
  readonly generatedAssetSelection: GeneratedAssetSelection | undefined;
}

type HostingServerArtifactSnapshot = HostingServerArtifactRecord;

interface TargetedClosureEvidenceBlobAuthority {
  readonly path: "closure-evidence.json";
  readonly sha256: string;
  readonly size: number;
  readonly type: string;
}

const targetedClosureEvidenceBlobAuthorities = new WeakMap<
  Blob,
  TargetedClosureEvidenceBlobAuthority
>();
const NativeBlob = Blob;

/** Mint the one Tooling-owned closure artifact with digest authority tied to its exact bytes. */
export async function createTargetedClosureEvidenceBlob(
  source: string,
): Promise<{ readonly blob: Blob; readonly sha256: string }> {
  const bytes = new TextEncoder().encode(source);
  const sha256 = await digestHex(bytes.buffer as ArrayBuffer);
  const blob = Object.freeze(new NativeBlob([bytes], { type: "application/json" }));
  const authority = Object.freeze({
    path: "closure-evidence.json" as const,
    sha256,
    size: blob.size,
    type: blob.type,
  });

  targetedClosureEvidenceBlobAuthorities.set(blob, authority);
  return Object.freeze({ blob, sha256 });
}

/** One synchronous V3 admission snapshot used by the managed, public, and private validators. */
export interface CapturedServerSnapshot {
  /** Strict V2 projection with the original captured managed/public maps and selection. */
  readonly browserInput: CapturedSnapshot;
  /** Deep copies of the admitted per-route SSR plans. */
  readonly serverPages: readonly HostingServerPagePlan[];
  /** Deep copies of the selected request-served static plans, when present. */
  readonly staticServingPages?: readonly HostingStaticServingPagePlanV1[];
  /** Build identity shared by the separate data-only entry, when selected. */
  readonly buildIdentity?: string;
  /** Actual captured dispatcher for route data without an SSR page plan. */
  readonly routeData?: HostingRouteDataEntryV1;
  /** Complete checked data-only Host capability, when the capture proves it. */
  readonly routeLoadPrograms?: readonly HostingRouteLoadProgramV1[];
  /** Deep copies of the exact private artifact inventory. */
  readonly serverArtifacts: readonly HostingServerArtifactSnapshot[];
  /** Copy of the private artifact map keyed by its raw slash-relative storage path. */
  readonly serverFiles: ReadonlyMap<unknown, unknown>;
}

interface VerifiedAsset {
  readonly blob: Blob;
  readonly contentType: string;
}

/**
 * Copy an in-memory outer-V3 control using only own data properties.
 *
 * Nested provenance and hosting records are copied and frozen before returning.
 * This validates an artifact contract, not provider availability or source provenance.
 * Proxy reflection traps retain their native synchronous behavior.
 *
 * @param value - Control without persisted capture-directory fields.
 * @returns A fresh control with its correlated target and production hosting record.
 * @throws TypeError for accessors, non-JSON data, unknown fields or crossed variants.
 */
export function snapshotTargetedControl(value: unknown): TargetedControlRecordV3 {
  const control = jsonRecord(snapshotJsonData(value, "control"), "control");

  if (control.version === 1 && control.kind === "static") {
    assertExactKeys(control, ["version", "kind", "productionTarget", "hosting"], "static control");
    const productionTarget = snapshotCapturedProductionTarget(control.productionTarget);

    if (
      productionTarget.descriptorIdentity !== "hesperia.target/bun-hono/1" ||
      productionTarget.declaration.runtime !== "bun" ||
      productionTarget.declaration.profile !== "hono"
    )
      throw new TypeError("static control requires the Bun/Hono production target");

    const hosting = snapshotTargetedStaticHosting(control.hosting);

    return Object.freeze({
      version: 1,
      kind: "static",
      productionTarget,
      hosting,
    });
  }

  if (control.version !== 3 || (control.kind !== "browser" && control.kind !== "server"))
    throw new TypeError("unsupported targeted control version or kind");

  const productionTarget = snapshotCapturedProductionTarget(control.productionTarget);
  const hosting = snapshotTargetedHosting(control.hosting);

  if (control.kind === "server") {
    assertExactKeys(control, ["version", "kind", "productionTarget", "hosting"], "server control");

    if (hosting.version !== 3 || productionTarget.declaration.runtime === "browser")
      throw new TypeError("server control requires server hosting and a server-capable target");
  } else {
    assertExactKeys(
      control,
      [
        "version",
        "kind",
        "productionTarget",
        "hosting",
        "target",
        "resolution",
        "checkingInputs",
        "configuration",
        "modules",
        "routeGuards",
        "routeTable",
      ],
      "browser control",
    );

    if (hosting.version === 3) throw new TypeError("browser control cannot contain server hosting");

    validateBrowserProvenance(control);
  }

  return Object.freeze({ ...control, productionTarget, hosting }) as TargetedControlRecordV3;
}

/** A validated static source snapshot with its four exact captured maps. */
export interface CapturedStaticSnapshotV1 {
  readonly hosting: HostingStaticRecordV1;
  readonly files: ReadonlyMap<string, Blob>;
  readonly publicFiles: ReadonlyMap<string, Blob>;
  readonly serverFiles: ReadonlyMap<string, Blob>;
  readonly staticFiles: ReadonlyMap<string, Blob>;
}

/** Narrow a validated targeted control to its Bun/Hono static branch. */
export function snapshotTargetedStaticControl(value: unknown): StaticControlV1 {
  const control = snapshotTargetedControl(value);

  if (control.kind !== "static")
    throw new TypeError("A production-static-v1 capture requires a static control");

  return control;
}

/** Snapshot static Hosting metadata and retain only the exact four-map inventory. */
export function captureStaticInput(build: CapturedStaticBuildV1): CapturedStaticSnapshotV1 {
  return snapshotCapturedStaticInput(build);
}

function snapshotCapturedStaticInput(value: unknown): CapturedStaticSnapshotV1 {
  const input = ownDataFields(value, "captured static build");

  assertExactKeys(
    input,
    ["hosting", "files", "publicFiles", "serverFiles", "staticFiles"],
    "captured static build",
  );

  const hosting = snapshotTargetedStaticHosting(
    snapshotJsonData(input.hosting, "captured static hosting"),
  );
  const files = snapshotBlobMap(input.files, "files");
  const publicFiles = snapshotBlobMap(input.publicFiles, "publicFiles");
  const serverFiles = snapshotBlobMap(input.serverFiles, "serverFiles");
  const staticFiles = snapshotBlobMap(input.staticFiles, "staticFiles");

  assertStaticMapKeys(
    files,
    hosting.managedFiles.map((file) => file.path),
    "managed asset",
  );
  assertStaticMapKeys(
    publicFiles,
    hosting.publicFiles.map((file) => file.urlPath),
    "public file",
  );
  assertStaticMapKeys(
    serverFiles,
    hosting.serverArtifacts.map((file) => file.path),
    "server artifact",
  );
  assertStaticMapKeys(
    staticFiles,
    hosting.staticPages.map((page) => page.path),
    "static page",
  );

  return Object.freeze({
    hosting,
    files: immutableBlobMap(files),
    publicFiles: immutableBlobMap(publicFiles),
    serverFiles: immutableBlobMap(serverFiles),
    staticFiles: immutableBlobMap(staticFiles),
  });
}

function assertStaticMapKeys(
  files: ReadonlyMap<string, Blob>,
  expectedKeys: readonly string[],
  label: string,
): void {
  const expected = new Set(expectedKeys);

  if (
    expected.size !== expectedKeys.length ||
    files.size !== expected.size ||
    [...expected].some((key) => !files.has(key))
  )
    throw new TypeError(label + " inventory and file map do not match");
}

/**
 * Encode the normalized in-memory control as two-space JSON followed by one newline.
 *
 * @param value - A control accepted by snapshotTargetedControl.
 * @returns The exact normalized control text, retaining provenance ordering and omission.
 * @throws TypeError synchronously when control validation fails.
 */
export function encodeTargetedControlRecord(value: unknown): string {
  return JSON.stringify(snapshotTargetedControl(value), null, 2) + "\n";
}

/**
 * Decode canonical in-memory control text without evaluating application code.
 *
 * @param source - Exact text produced by encodeTargetedControlRecord.
 * @returns A fresh validated, frozen control.
 * @throws SyntaxError for invalid JSON; TypeError for invalid or noncanonical controls,
 * including duplicate JSON keys and omitted final newlines.
 */
export function decodeTargetedControlRecord(source: string): TargetedControlRecordV3 {
  if (typeof source !== "string") throw new TypeError("control source must be a string");

  const control = snapshotTargetedControl(JSON.parse(source));

  if (JSON.stringify(control, null, 2) + "\n" !== source)
    throw new TypeError("targeted control must use its canonical JSON encoding");

  return control;
}

/**
 * Verify the distinct static wrapper and all four byte maps without executing private modules.
 */
export async function validateTargetedStaticCapturedBuild(
  value: unknown,
): Promise<TargetedStaticCapturedBuildV1> {
  const wrapper = ownDataFields(value, "targeted static captured build");

  assertExactKeys(wrapper, ["control", "inventory"], "targeted static captured build");

  const control = snapshotTargetedStaticControl(wrapper.control);

  const snapshot = snapshotCapturedStaticInput(wrapper.inventory);

  if (JSON.stringify(control.hosting) !== JSON.stringify(snapshot.hosting))
    throw new TypeError("targeted static control and inventory hosting records do not match");

  const verifiedFiles = await verifyStaticBlobRows(
    control.hosting.managedFiles,
    control.hosting.managedFiles.map((file) => file.path),
    snapshot.files,
    "managed asset",
    control.hosting.managedFiles.map((file) => file.contentType),
  );
  const verifiedPublicFiles = await verifyStaticBlobRows(
    control.hosting.publicFiles,
    control.hosting.publicFiles.map((file) => file.urlPath),
    snapshot.publicFiles,
    "public file",
    control.hosting.publicFiles.map((file) => file.contentType),
  );
  const verifiedServerFiles = await verifyStaticBlobRows(
    control.hosting.serverArtifacts,
    control.hosting.serverArtifacts.map((file) => file.path),
    snapshot.serverFiles,
    "server artifact",
  );

  for (const page of control.hosting.staticPages) {
    const blob = snapshot.staticFiles.get(page.path);

    if (page.terminalResponse?.body === "null" && blob && blob.size !== 0)
      throw new TypeError("A null-body terminal response has captured body bytes: " + page.path);
  }

  const verifiedStaticFiles = await verifyStaticBlobRows(
    control.hosting.staticPages,
    control.hosting.staticPages.map((page) => page.path),
    snapshot.staticFiles,
    "static page",
    control.hosting.staticPages.map((page) =>
      page.terminalResponse === undefined ? "text/html; charset=utf-8" : undefined,
    ),
  );

  const normalizedInventory: CapturedStaticBuildV1 = Object.freeze({
    hosting: control.hosting,
    files: verifiedFiles,
    publicFiles: verifiedPublicFiles,
    serverFiles: verifiedServerFiles,
    staticFiles: verifiedStaticFiles,
  });

  return Object.freeze({ control, inventory: normalizedInventory });
}

async function verifyStaticBlobRows(
  rows: readonly { readonly sha256: string }[],
  keys: readonly string[],
  files: ReadonlyMap<string, Blob>,
  label: string,
  contentTypes?: readonly (string | undefined)[],
): Promise<ReadonlyMap<string, Blob>> {
  if (
    keys.length !== rows.length ||
    files.size !== rows.length ||
    rows.some((_, index) => !files.has(keys[index]!))
  )
    throw new TypeError(label + " inventory and file map do not match");

  const verified = new Map<string, Blob>();

  for (const [index, row] of rows.entries()) {
    const key = keys[index]!;
    const blob = files.get(key);

    if (!(blob instanceof Blob))
      throw new TypeError(label + " is missing or is not a Blob: " + key);

    const bytes = await blob.arrayBuffer();

    if ((await digestHex(bytes)) !== row.sha256)
      throw new TypeError(label + " digest mismatch: " + key);

    const contentType = contentTypes?.[index];

    verified.set(key, new Blob([bytes], contentType ? { type: contentType } : undefined));
  }

  return immutableBlobMap(verified);
}

/**
 * Verify a source-free targeted wrapper and return its owned artifact snapshot.
 *
 * The exact wrapper, both hosting records and every map entry are captured before
 * the first byte read. All byte verification uses the existing inventory validators.
 * Returned maps expose no mutation methods and contain only verified Blob copies.
 * No entry is imported and no deployment profile becomes available.
 *
 * @param value - Exactly control and its matching strict captured inventory.
 * @returns A frozen wrapper whose control and inventory share one hosting record.
 * @throws TypeError through rejection for malformed, crossed or corrupt artifacts.
 * Blob and digest failures retain their original asynchronous rejection.
 */
export async function validateTargetedCapturedBuild(
  value: unknown,
): Promise<TargetedCapturedBuild> {
  const wrapper = ownDataFields(value, "targeted captured build");

  assertExactKeys(wrapper, ["control", "inventory"], "targeted captured build");

  const control = snapshotTargetedControl(wrapper.control);

  if (control.kind === "static")
    throw new TypeError("static captures require the production-static-v1 validator");

  const inventory = ownDataFields(wrapper.inventory, "targeted inventory");
  const inventoryHosting = snapshotTargetedHosting(
    snapshotJsonData(inventory.hosting, "inventory.hosting"),
  );

  if (JSON.stringify(control.hosting) !== JSON.stringify(inventoryHosting))
    throw new TypeError("targeted control and inventory hosting records do not match");

  const hosting = control.hosting;
  const inventoryKeys = ["hosting", "files"];

  if (hosting.version !== 1) inventoryKeys.push("publicFiles");

  if (hosting.version === 3) inventoryKeys.push("serverFiles");

  assertExactKeys(inventory, inventoryKeys, "targeted inventory");

  const files = snapshotBlobMap(inventory.files, "files");
  let serverSnapshot: CapturedServerSnapshot | undefined;
  let browserSnapshot: CapturedSnapshot;

  if (hosting.version === 1) {
    browserSnapshot = captureInput({ hosting, files });
  } else {
    const publicFiles = snapshotBlobMap(inventory.publicFiles, "publicFiles");

    if (hosting.version === 2) {
      browserSnapshot = captureInput({ hosting, files, publicFiles });
    } else {
      const serverFiles = snapshotBlobMap(inventory.serverFiles, "serverFiles");

      serverSnapshot = captureServerInput({ hosting, files, publicFiles, serverFiles });
      browserSnapshot = serverSnapshot.browserInput;
    }
  }

  resolveMountPath(browserSnapshot);

  const assets = await validateAssets(browserSnapshot);
  const verifiedFiles = immutableBlobMap(
    new Map([...assets].map(([path, asset]) => [path, asset.blob] as const)),
  );

  if (control.kind === "server" && serverSnapshot) {
    const verifiedPublic = await validatePublicFiles(browserSnapshot);
    const verifiedServer = await validateServerFiles(serverSnapshot);

    if (control.productionTarget.declaration.runtime === "workerd")
      await readWorkerdOutputRecord(control, verifiedServer);

    return Object.freeze({
      control,
      inventory: Object.freeze({
        hosting: control.hosting,
        files: verifiedFiles,
        publicFiles: immutableBlobMap(
          new Map([...verifiedPublic].map(([path, file]) => [path, file.blob] as const)),
        ),
        serverFiles: immutableBlobMap(new Map(verifiedServer)),
      }),
    });
  }

  if (control.kind === "browser" && control.hosting.version === 1) {
    return Object.freeze({
      control: Object.freeze({ ...control, hosting: control.hosting }),
      inventory: Object.freeze({ hosting: control.hosting, files: verifiedFiles }),
    });
  }

  if (control.kind === "browser" && control.hosting.version === 2) {
    const verifiedPublic = await validatePublicFiles(browserSnapshot);

    return Object.freeze({
      control: Object.freeze({ ...control, hosting: control.hosting }),
      inventory: Object.freeze({
        hosting: control.hosting,
        files: verifiedFiles,
        publicFiles: immutableBlobMap(
          new Map([...verifiedPublic].map(([path, file]) => [path, file.blob] as const)),
        ),
      }),
    });
  }

  throw new TypeError("targeted control and inventory variants do not match");
}

/**
 * Verify a V4 targeted wrapper while retaining its explicit resolved deployment.
 *
 * The exact outer fields and deployment are snapshotted before the existing artifact validator
 * reaches its first byte read. V4 adds no selector alias or compatibility default; the inner V3
 * control and inventory retain their existing correlation and digest rules.
 *
 * @param value - Exactly V4 version, correlated control and inventory, and resolved deployment.
 * @returns A frozen V4 wrapper containing the existing validated inventory and captured deployment.
 * @throws TypeError through rejection for malformed wrappers, deployment bindings, or artifacts.
 * Blob and digest failures retain their original asynchronous rejection.
 */
export async function validateTargetedDeploymentCapturedBuild(
  value: unknown,
): Promise<TargetedDeploymentCapturedBuildV4> {
  const wrapper = ownDataFields(value, "targeted deployment captured build");

  assertExactKeys(
    wrapper,
    ["version", "control", "inventory", "deployment"],
    "targeted deployment captured build",
  );

  if (wrapper.version !== 4)
    throw new TypeError("unsupported targeted deployment captured build version");

  const control = snapshotTargetedControl(wrapper.control);

  if (control.kind === "static")
    throw new TypeError("static captures use the production-static-v1 record branch");

  const deployment = snapshotDeployment(wrapper.deployment);

  if (control.kind !== "browser" && deployment.version !== 1)
    throw new TypeError("Application origin requires a browser deployment");

  const captured = await validateTargetedCapturedBuild({
    control,
    inventory: wrapper.inventory,
  });

  return Object.freeze({
    version: 4 as const,
    ...captured,
    deployment,
  });
}

export function captureInput(build: CapturedBuild, selection?: HostSelection): CapturedSnapshot {
  const selected = snapshotHostSelection(selection);

  if (!isRecord(build)) throw new TypeError("build must be a captured browser build");

  const hosting = build.hosting;

  if (!isRecord(hosting)) throw new TypeError("hosting must be a record");

  const version = hosting.version;
  const mode = hosting.mode;
  const standaloneMountURL = hosting.standaloneMountURL;
  const startupAsset = hosting.startupAsset;

  if (version !== 1 && version !== 2) throw new TypeError("unsupported hosting record version");

  const hostingKeys = ["version", "mode", "standaloneMountURL", "startupAsset", "assets"];

  if (version === 2) hostingKeys.push("publicFiles");

  assertExactKeys(hosting, hostingKeys, "hosting record");
  assertExactKeys(
    build,
    version === 1 ? ["hosting", "files"] : ["hosting", "files", "publicFiles"],
    "captured browser build",
  );

  if (!Array.isArray(hosting.assets)) throw new TypeError("hosting.assets must be an array");

  const assets = hosting.assets.map((asset, index): HostingAssetSnapshot => {
    if (!isRecord(asset)) throw new TypeError(`hosting.assets[${index}] must be a record`);

    assertExactKeys(asset, ["path", "sha256", "contentType"], `hosting.assets[${index}]`);

    return {
      path: asset.path,
      sha256: asset.sha256,
      contentType: asset.contentType,
      blob: undefined as unknown as Blob,
    };
  });

  const publicMetadata = version === 2 ? snapshotPublicFileMetadata(hosting.publicFiles) : [];
  const publicFiles = publicMetadata.map((file): HostingPublicFileSnapshot => ({
    ...file,
    blob: undefined as unknown as Blob,
  }));

  const sourceFiles = build.files;

  if (
    typeof sourceFiles !== "object" ||
    sourceFiles === null ||
    typeof sourceFiles[Symbol.iterator] !== "function"
  )
    throw new TypeError("files must be a ReadonlyMap");

  const fileEntries = Array.from(sourceFiles);
  const files = new Map(fileEntries);

  if (assets.some((asset) => typeof asset.path !== "string"))
    throw new TypeError("asset path must be a string");

  const inventoryPaths = new Set(assets.map((asset) => asset.path as string));

  if (
    inventoryPaths.size !== assets.length ||
    files.size !== assets.length ||
    assets.some((asset) => !files.has(asset.path as string)) ||
    [...files.keys()].some((path) => !inventoryPaths.has(path))
  )
    throw new TypeError("asset inventory and file map do not match");

  let publicFileEntries: [unknown, unknown][] = [];
  let publicFileMap = new Map<unknown, unknown>();

  if (version === 2) {
    const sourcePublicFiles = "publicFiles" in build ? build.publicFiles : undefined;

    if (
      typeof sourcePublicFiles !== "object" ||
      sourcePublicFiles === null ||
      !(Symbol.iterator in sourcePublicFiles) ||
      typeof sourcePublicFiles[Symbol.iterator] !== "function"
    )
      throw new TypeError("publicFiles must be a ReadonlyMap");

    publicFileEntries = Array.from(sourcePublicFiles as ReadonlyMap<unknown, unknown>);
    publicFileMap = new Map(publicFileEntries);

    const inventoryURLs = new Set(publicFiles.map((file) => file.urlPath));

    if (
      inventoryURLs.size !== publicFiles.length ||
      publicFileEntries.length !== publicFiles.length ||
      publicFileMap.size !== publicFiles.length ||
      publicFiles.some((file) => !publicFileMap.has(file.urlPath)) ||
      [...publicFileMap.keys()].some(
        (urlPath) => typeof urlPath !== "string" || !inventoryURLs.has(urlPath),
      )
    )
      throw new TypeError("public file inventory and file map do not match");
  }

  return {
    version,
    mode,
    standaloneMountURL,
    startupAsset,
    assets: assets.map((asset) => ({ ...asset, blob: files.get(asset.path as string) as Blob })),
    publicFiles: publicFiles.map((file) => ({
      ...file,
      blob: publicFileMap.get(file.urlPath) as Blob,
    })),
    selectedMountURL: selected?.mountURL,
    generatedAssetSelection: selected?.generatedAssets,
  };
}

/**
 * Snapshot one strictly admitted server build before any asynchronous byte verification.
 * The browser projection is an explicit V2 record so existing managed and public validators
 * retain their exact admission rules.
 *
 * @throws {TypeError} If the V3 record, route plans, artifact paths, or three captured maps do
 * not have the exact required shape and membership.
 */
export function captureServerInput(
  build: CapturedServerBuild,
  selection?: HostSelection,
): CapturedServerSnapshot {
  const selected = snapshotHostSelection(selection);

  if (!isRecord(build)) throw new TypeError("build must be a captured server build");

  assertExactKeys(
    build,
    ["hosting", "files", "publicFiles", "serverFiles"],
    "captured server build",
  );

  const hosting = snapshotTargetedHosting(build.hosting);

  if (hosting.version !== 3) throw new TypeError("unsupported hosting record version");

  const serverPages = hosting.serverPages;
  const staticServingPages = hosting.staticServingPages;
  const buildIdentity = hosting.buildIdentity;
  const routeData = hosting.routeData;
  const routeLoadPrograms = hosting.routeLoadPrograms;
  const serverArtifacts = hosting.serverArtifacts;
  const serverFileSource = build.serverFiles;

  if (
    typeof serverFileSource !== "object" ||
    serverFileSource === null ||
    typeof serverFileSource[Symbol.iterator] !== "function"
  )
    throw new TypeError("serverFiles must be a ReadonlyMap");

  const serverFileEntries = Array.from(serverFileSource as ReadonlyMap<unknown, unknown>);
  const serverFiles = new Map(serverFileEntries);
  const artifactPaths = new Set(serverArtifacts.map((artifact) => artifact.path));

  if (
    artifactPaths.size !== serverArtifacts.length ||
    serverFileEntries.length !== serverFiles.size ||
    serverFiles.size !== serverArtifacts.length ||
    serverArtifacts.some((artifact) => !serverFiles.has(artifact.path)) ||
    [...serverFiles.keys()].some((path) => typeof path !== "string" || !artifactPaths.has(path))
  )
    throw new TypeError("server artifact inventory and file map do not match");

  const projectedHosting: HostingRecordV2 = {
    version: 2,
    mode: hosting.mode,
    standaloneMountURL: hosting.standaloneMountURL,
    startupAsset: hosting.startupAsset,
    assets: hosting.assets,
    publicFiles: hosting.publicFiles,
  };
  const browserInput = captureInput(
    {
      hosting: projectedHosting,
      files: build.files,
      publicFiles: build.publicFiles,
    },
    selected,
  );

  return Object.freeze({
    browserInput,
    serverPages,
    ...(staticServingPages ? { staticServingPages } : {}),
    ...(buildIdentity ? { buildIdentity } : {}),
    ...(routeData ? { routeData } : {}),
    ...(routeLoadPrograms ? { routeLoadPrograms } : {}),
    serverArtifacts,
    serverFiles,
  });
}

/**
 * Verify the exact private artifact inventory and return copied, digest-checked bytes.
 *
 * @throws {TypeError} If the private map differs from the inventory, an artifact is missing, or
 * its captured bytes do not match the recorded SHA-256 digest.
 */
export async function validateServerFiles(
  snapshot: CapturedServerSnapshot,
): Promise<ReadonlyMap<string, Blob>> {
  const files = new Map(snapshot.serverFiles);

  if (
    files.size !== snapshot.serverArtifacts.length ||
    snapshot.serverArtifacts.some((artifact) => !files.has(artifact.path))
  )
    throw new TypeError("server artifact inventory and file map do not match");

  const verified = new Map<string, Blob>();

  for (const artifact of snapshot.serverArtifacts) {
    const blob = files.get(artifact.path);

    if (!(blob instanceof Blob))
      throw new TypeError(`server artifact is missing or is not a Blob: ${artifact.path}`);

    const authority = targetedClosureEvidenceBlobAuthorities.get(blob);

    if (authority && authority.path === artifact.path) {
      if (
        authority.size !== blob.size ||
        authority.type !== blob.type ||
        authority.sha256 !== artifact.sha256
      )
        throw new TypeError(`server artifact digest mismatch: ${artifact.path}`);

      // Bun inherits the source MIME type when slice receives an empty type.
      const verifiedBlob = new NativeBlob([blob], { type: "" });

      if (verifiedBlob.size !== authority.size || verifiedBlob.type !== "")
        throw new TypeError(`server artifact digest mismatch: ${artifact.path}`);

      verified.set(artifact.path, verifiedBlob);
      continue;
    }

    const bytes = await blob.arrayBuffer();
    const digest = await digestHex(bytes);

    if (digest !== artifact.sha256)
      throw new TypeError(`server artifact digest mismatch: ${artifact.path}`);

    verified.set(artifact.path, new Blob([bytes]));
  }

  return verified;
}

export function resolveMountPath(snapshot: CapturedSnapshot): string {
  if (snapshot.version !== 1 && snapshot.version !== 2)
    throw new TypeError("unsupported hosting record version");

  if (snapshot.mode !== "development" && snapshot.mode !== "production")
    throw new TypeError("hosting.mode must be development or production");

  if (typeof snapshot.standaloneMountURL !== "string")
    throw new TypeError("standaloneMountURL must be a string");

  const saved = canonicalizeMountURL(snapshot.standaloneMountURL);

  if (saved !== snapshot.standaloneMountURL)
    throw new TypeError("standaloneMountURL must already be canonical");

  if (snapshot.selectedMountURL === undefined) return saved;

  if (typeof snapshot.selectedMountURL !== "string")
    throw new TypeError("mountURL must be a string");

  return canonicalizeMountURL(snapshot.selectedMountURL);
}

export async function validateAssets(
  snapshot: CapturedSnapshot,
): Promise<Map<string, VerifiedAsset>> {
  if (typeof snapshot.startupAsset !== "string")
    throw new TypeError("startupAsset must be a string");

  assertCanonicalAssetPath(snapshot.startupAsset, "startupAsset");

  const assets = new Map<string, VerifiedAsset>();

  for (const row of snapshot.assets) {
    if (typeof row.path !== "string") throw new TypeError("asset path must be a string");

    assertCanonicalAssetPath(row.path, "asset path");

    if (assets.has(row.path)) throw new TypeError(`duplicate asset path: ${row.path}`);

    if (typeof row.sha256 !== "string" || !sha256Pattern.test(row.sha256))
      throw new TypeError(`asset digest must be lowercase SHA-256 hex: ${row.path}`);

    const contentType = validateContentType(row.contentType, row.path);

    if (!(row.blob instanceof Blob))
      throw new TypeError(`asset file is missing or is not a Blob: ${row.path}`);

    const bytes = await row.blob.arrayBuffer();
    const digest = await digestHex(bytes);

    if (digest !== row.sha256) throw new TypeError(`asset digest mismatch: ${row.path}`);

    assets.set(row.path, { blob: new Blob([bytes], { type: contentType }), contentType });
  }

  if (assets.size === 0) throw new TypeError("asset inventory cannot be empty");

  if (snapshot.assets.some((asset) => !(asset.blob instanceof Blob)))
    throw new TypeError("asset inventory and file map do not match");

  return assets;
}

export async function validatePublicFiles(
  snapshot: CapturedSnapshot,
): Promise<Map<string, VerifiedAsset>> {
  if (snapshot.version === 1) return new Map();

  if (snapshot.version !== 2) throw new TypeError("unsupported hosting record version");

  const files = new Map<string, VerifiedAsset>();

  for (const row of snapshot.publicFiles) {
    if (typeof row.relativePath !== "string" || typeof row.urlPath !== "string")
      throw new TypeError("public file paths must be strings");

    if (typeof row.sha256 !== "string" || !sha256Pattern.test(row.sha256))
      throw new TypeError(`public file digest must be lowercase SHA-256 hex: ${row.urlPath}`);

    const contentType = validateContentType(row.contentType, row.urlPath, "public file");

    if (!(row.blob instanceof Blob))
      throw new TypeError(`public file is missing or is not a Blob: ${row.urlPath}`);

    const bytes = await row.blob.arrayBuffer();
    const digest = await digestHex(bytes);

    if (digest !== row.sha256) throw new TypeError(`public file digest mismatch: ${row.urlPath}`);

    files.set(row.urlPath, { blob: new Blob([bytes], { type: contentType }), contentType });
  }

  if (snapshot.publicFiles.some((file) => !(file.blob instanceof Blob)))
    throw new TypeError("public file inventory and file map do not match");

  return files;
}

function validateBrowserProvenance(control: Record<PropertyKey, unknown>): void {
  if (control.target !== "browser")
    throw new TypeError("browser control must retain its browser compilation marker");

  const resolution = jsonRecord(control.resolution, "resolution");

  assertExactKeys(
    resolution,
    [
      "mode",
      "activeConditions",
      "overrides",
      "runtimeKeyRegistry",
      "capturedSources",
      "capturedManifests",
      "edges",
      "generatedSources",
    ],
    "resolution",
  );

  if (resolution.mode !== "development" && resolution.mode !== "production")
    throw new TypeError("unsupported browser resolution mode");

  stringArray(resolution.activeConditions, "resolution.activeConditions");

  const overrides = jsonRecord(resolution.overrides, "resolution.overrides");

  assertExactKeys(overrides, ["browser"], "resolution.overrides");
  stringDictionary(overrides.browser, "resolution.overrides.browser");
  stringRow(
    resolution.runtimeKeyRegistry,
    ["source", "revision", "digest"],
    [],
    "runtimeKeyRegistry",
  );

  for (const row of dataArray(resolution.capturedSources, "resolution.capturedSources"))
    stringRow(row, ["filename", "digest"], [], "resolution.capturedSources");

  for (const row of dataArray(resolution.capturedManifests, "resolution.capturedManifests")) {
    const manifest = stringRow(
      row,
      ["filename", "digest"],
      ["packageName"],
      "resolution.capturedManifests",
      ["exportsPresent", "importsPresent"],
    );

    if (
      (Object.hasOwn(manifest, "packageName") ||
        Object.hasOwn(manifest, "exportsPresent") ||
        Object.hasOwn(manifest, "importsPresent")) &&
      (typeof manifest.exportsPresent !== "boolean" || typeof manifest.importsPresent !== "boolean")
    )
      throw new TypeError("resolution.capturedManifests has invalid manifest fields");
  }

  const failureCodes = [
    "HOST_IMPORT",
    "PACKAGE_IMPORT_UNSUPPORTED",
    "MODULE_NOT_FOUND",
    "PACKAGE_NOT_FOUND",
    "INVALID_PACKAGE",
    "INVALID_PACKAGE_TARGET",
    "EXPORTS_NO_MATCH",
    "EXPORTS_BLOCKED",
  ];

  for (const item of dataArray(resolution.edges, "resolution.edges")) {
    const edge = stringRow(
      item,
      ["from", "specifier", "outcome"],
      ["resolvedFilename", "failureCode"],
      "resolution edge",
      ["conditionPath"],
    );

    if (edge.outcome !== "resolved" && edge.outcome !== "failed")
      throw new TypeError("unsupported resolution edge outcome");

    if (Object.hasOwn(edge, "failureCode") && !failureCodes.includes(edge.failureCode as string))
      throw new TypeError("unsupported resolution failure code");

    if (Object.hasOwn(edge, "conditionPath")) stringArray(edge.conditionPath, "conditionPath");
  }

  for (const row of dataArray(resolution.generatedSources, "resolution.generatedSources"))
    stringRow(
      row,
      ["filename", "semantic", "semanticHash"],
      ["authoredFilename", "digest", "sourceMapDigest"],
      "generated source",
    );

  for (const key of ["checkingInputs", "modules"]) {
    for (const row of dataArray(control[key], key)) stringRow(row, ["filename", "digest"], [], key);
  }

  jsonRecord(control.configuration, "configuration");
  stringDictionary(control.routeGuards, "routeGuards");
  assertString(control.routeTable, "routeTable");
}

function stringRow(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
  label: string,
  otherOptional: readonly string[] = [],
): Record<PropertyKey, unknown> {
  const record = jsonRecord(value, label);
  const allowed = [...required, ...optional, ...otherOptional];

  if (
    required.some((key) => !Object.hasOwn(record, key)) ||
    Reflect.ownKeys(record).some((key) => typeof key !== "string" || !allowed.includes(key))
  )
    throw new TypeError(`${label} has unexpected or missing fields`);

  for (const key of [...required, ...optional]) {
    if (Object.hasOwn(record, key)) assertString(record[key], `${label}.${key}`);
  }

  return record;
}

function stringArray(value: unknown, label: string): void {
  for (const item of dataArray(value, label)) assertString(item, label);
}

function stringDictionary(value: unknown, label: string): void {
  for (const item of Object.values(jsonRecord(value, label))) assertString(item, label);
}

function snapshotBlobMap(value: unknown, label: string): Map<string, Blob> {
  if (typeof value !== "object" || value === null)
    throw new TypeError(`${label} must be a ReadonlyMap`);

  const iterator = (value as { [Symbol.iterator]?: unknown })[Symbol.iterator];

  if (typeof iterator !== "function") throw new TypeError(`${label} must be a ReadonlyMap`);

  const iterable: Iterable<unknown> = {
    [Symbol.iterator]: () => Reflect.apply(iterator, value, []),
  };
  const files = new Map<string, Blob>();

  for (const entry of iterable) {
    if (!Array.isArray(entry)) throw new TypeError(`${label} entries must be pairs`);

    const fields = dataProperties(entry, `${label} entry`);

    assertExactKeys(fields, ["0", "1", "length"], `${label} entry`);

    if (fields.length !== 2 || typeof fields[0] !== "string" || !(fields[1] instanceof Blob))
      throw new TypeError(`${label} entries must contain a path and Blob`);

    if (files.has(fields[0])) throw new TypeError(`${label} must not repeat artifact keys`);

    files.set(fields[0], fields[1]);
  }

  return files;
}
