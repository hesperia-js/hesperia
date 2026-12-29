import {
  BROWSER_MODULE_PRELOADS_ASSET,
  readBrowserModulePreloads,
} from "./browser-module-preloads.ts";
import type { BrowserStaticRoutingV1 } from "./static-routing.ts";
import {
  captureInput,
  captureServerInput,
  isRecord,
  resolveMountPath,
  validateAssets,
  validatePublicFiles,
  validateServerFiles,
} from "./captured-build.ts";
import { createBrowserFetchHost, createServerFetchHost } from "./fetch-host.ts";
import type { FetchHostAsset, NativeHostSealV1 } from "./fetch-host.ts";
import { createBrowserArtifacts, readManagedBrowserArtifactSource } from "./browser-artifacts.ts";
import type {
  BrowserArtifacts,
  ManagedBrowserDevelopmentPreparation,
  ManagedBrowserArtifactSource,
} from "./browser-artifacts.ts";
import type { ResolvedDeployment, ResolvedDeploymentV1 } from "./deployment.ts";
import { assertGeneratedAssetPublication } from "./generated-asset-publication.ts";
import { resolveGeneratedAssets } from "./generated-assets.ts";
import { snapshotHostSelection } from "./host-selection.ts";
import type { ResolvedGeneratedAssets } from "hesperia/runtime";
import type {
  ApplicationHost,
  AsyncServerApplicationHost,
  CapturedBuild,
  CapturedServerBuild,
  HostSelection,
  ServerEntryExecutor,
  ServerRequestEntry,
} from "./index.ts";

type CapturedSnapshot = ReturnType<typeof captureInput>;
type CapturedServerSnapshot = ReturnType<typeof captureServerInput>;

/** Reads the exact Tooling-issued preparation bound to one captured build object. */
export type ManagedBrowserDevelopmentPreparationReader = (
  actualBuild: CapturedBuild,
) => ManagedBrowserDevelopmentPreparation | undefined;

/** One internal Hosting host paired with the exact generated artifact bundle it serves. */
export interface ManagedBrowserDevelopmentHostArtifacts {
  readonly host: ApplicationHost;
  readonly artifacts: BrowserArtifacts;
}

/** Original resource object associated with one generated reference. */
export interface ManagedBrowserDevelopmentReferenceTargetV1 {
  readonly artifact: object;
  readonly artifactPath: string | null;
  readonly url: string | null;
  readonly mediaType: string;
  readonly assetAttemptId: string;
  readonly producerKind: "captured-startup" | "hosting-wrapper";
}

/** One exact Hosting-produced source reference in UTF-16 coordinates. */
export interface ManagedBrowserDevelopmentProducerReferenceV1 {
  readonly declarationKey: string;
  readonly role: string;
  readonly resourceOriginKey: string;
  readonly decodedValue: string;
  readonly sourceCoordinateUnit: "utf16";
  readonly start: number;
  readonly end: number;
  readonly target: ManagedBrowserDevelopmentReferenceTargetV1;
}

/** One complete Hosting-generated artifact with its original serving identity. */
export interface ManagedBrowserDevelopmentResourceV1 {
  readonly resourceOriginKey: string;
  readonly artifact: object;
  readonly artifactPath: string | null;
  readonly url: string | null;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
  readonly assetAttemptId: string;
  readonly producerKind: "hosting-document" | "hosting-wrapper";
}

/** Read the original Hosting observation only from the exact returned bundle object. */
export function readManagedBrowserDevelopmentArtifacts(
  actualHostArtifactsBundle: unknown,
): ManagedHostingDevelopmentOutputObservationV1 | undefined {
  if (!isRecord(actualHostArtifactsBundle)) return undefined;

  const record = managedBrowserDevelopmentBundles.get(
    actualHostArtifactsBundle as unknown as ManagedBrowserDevelopmentHostArtifacts,
  );

  if (!record) return undefined;

  try {
    const bundle = readFrozenDataRecord(
      actualHostArtifactsBundle,
      ["host", "artifacts"],
      "managed Hosting bundle",
    );

    if (bundle.host !== record.host || bundle.artifacts !== record.artifacts) return undefined;

    const currentPreparation = record.readPreparation(record.build);

    if (currentPreparation !== record.preparation) return undefined;

    const currentSnapshot = snapshotManagedBrowserDevelopmentPreparation(currentPreparation);

    if (!sameManagedBrowserDevelopmentPreparation(currentSnapshot, record.preparationSnapshot))
      return undefined;

    if (readManagedBrowserArtifactSource(record.artifacts) !== record.source) return undefined;

    return managedBrowserDevelopmentObservation(
      record,
      actualHostArtifactsBundle as unknown as ManagedBrowserDevelopmentHostArtifacts,
    );
  } catch {
    return undefined;
  }
}

/** Full Hosting producer observation read only from an authentic returned bundle. */
export interface ManagedHostingDevelopmentOutputObservationV1 {
  readonly kind: "managed-hosting-development-output";
  readonly version: 1;
  readonly assetAttemptId: string;
  readonly startupAsset: string;
  readonly hostArtifactsBundle: ManagedBrowserDevelopmentHostArtifacts;
  readonly host: ApplicationHost;
  readonly artifacts: BrowserArtifacts;
  readonly runtimeEntry: ManagedBrowserDevelopmentPreparation["runtimeEntry"];
  readonly resources: readonly ManagedBrowserDevelopmentResourceV1[];
  readonly wrapper: {
    readonly url: string;
    readonly managedURL: string;
    readonly mediaType: string;
    readonly source: string;
    readonly bytes: Uint8Array;
    readonly sourceCoordinateUnit: "utf16";
    readonly importSites: readonly {
      readonly binding: "start" | "Runtime";
      readonly start: number;
      readonly end: number;
      readonly moduleSpecifier: ManagedBrowserDevelopmentProducerReferenceV1;
    }[];
    readonly exportSites: readonly {
      readonly name: "Runtime" | "boot";
      readonly targetBinding: "Runtime" | "start";
      readonly start: number;
      readonly end: number;
      readonly sourceCoordinateUnit: "utf16";
      readonly initializerStart?: number;
      readonly initializerEnd?: number;
      readonly callStart?: number;
      readonly callEnd?: number;
    }[];
  };
  readonly document: {
    readonly url: null;
    readonly mediaType: string;
    readonly source: string;
    readonly bytes: Uint8Array;
    readonly sourceCoordinateUnit: "utf16";
    readonly scriptAttributeSites: readonly {
      readonly attribute: "src";
      readonly start: number;
      readonly end: number;
      readonly valueStart: number;
      readonly valueEnd: number;
      readonly value: string;
      readonly escapedValue: string;
      readonly sourceCoordinateUnit: "utf16";
      readonly reference: ManagedBrowserDevelopmentProducerReferenceV1;
    }[];
  };
}

interface ValidatedBrowserHostBundle extends ManagedBrowserDevelopmentHostArtifacts {
  readonly startupAsset: FetchHostAsset;
}

interface ManagedBrowserDevelopmentBundleRecord {
  readonly build: CapturedBuild;
  readonly readPreparation: ManagedBrowserDevelopmentPreparationReader;
  readonly preparation: ManagedBrowserDevelopmentPreparation;
  readonly preparationSnapshot: ManagedBrowserDevelopmentPreparation;
  readonly host: ApplicationHost;
  readonly artifacts: BrowserArtifacts;
  readonly source: ManagedBrowserArtifactSource;
  readonly startupAsset: FetchHostAsset;
}

const managedBrowserDevelopmentBundles = new WeakMap<
  ManagedBrowserDevelopmentHostArtifacts,
  ManagedBrowserDevelopmentBundleRecord
>();

/**
 * Capture, validate, and host one immutable browser build at a selected mount.
 *
 * With no selection, an empty selection object, or `mountURL: undefined`, the
 * saved canonical mount is used. A supplied mount override is canonicalized.
 * The build and selection are copied synchronously before the first digest
 * operation, so later caller changes cannot alter the host's inventory.
 * The generated-resource binding is resolved once before byte verification. It changes
 * generated references while the application mount and managed serving namespace stay fixed.
 *
 * Version 2 public files are served only at their exact mount-relative URL paths
 * for GET and HEAD requests. Public files stay separate from managed `/assets/...`
 * files under `/_hesperia/assets/...`. Public misses follow the existing HTML
 * document fallback or backend fallthrough policy; non-GET/HEAD methods remain
 * available to another host.
 *
 * The promise rejects with `TypeError` when the record version or mode is
 * unsupported, a mount or inventory path is unsafe or noncanonical, the startup
 * asset is absent, either inventory does not exactly match its file map, a media
 * type or digest is invalid, or the selection contains unknown fields.
 */
export function createHost(
  build: CapturedBuild,
  selection?: HostSelection,
): Promise<ApplicationHost>;

/**
 * Capture, validate, and host one request-time SSR build at a selected mount.
 *
 * The V3 build uses the same managed and public GET/HEAD precedence as a browser build, then
 * awaits its verified generated entry for HTML document requests. The entry must return a
 * captured route identity and a completed semantic outcome before the host creates a response.
 * If document headers omit content type or content length, the host supplies the HTML type and
 * UTF-8 byte length. HEAD preserves native response metadata and cancels the actual body first.
 * A native GET raw-response outcome enrolls its original body before returning that same Response.
 *
 * @param build - Captured V3 hosting metadata and separate managed, public, and server maps.
 * @param selection - Optional mount and generated-resource settings, captured before byte reads.
 * @param executor - Loads the selected export from verified server bytes once for this host.
 * @returns An asynchronous host that returns completed responses or `undefined` when unclaimed.
 * @throws {TypeError} If the V3 snapshot, identities, or completed outcome is invalid or has no
 * admitted HTTP projection.
 */
export function createHost(
  build: CapturedServerBuild,
  selection: HostSelection | undefined,
  executor: ServerEntryExecutor,
): Promise<AsyncServerApplicationHost>;
export async function createHost(
  build: CapturedBuild | CapturedServerBuild,
  selection?: HostSelection,
  executor?: ServerEntryExecutor,
): Promise<ApplicationHost | AsyncServerApplicationHost> {
  const selected = snapshotHostSelection(selection);

  return createApplicationHost(build, selected, executor);
}

/**
 * Create an application host from a deployment record already validated by its caller.
 *
 * The exact mount and generated-assets binding are reused by the host, browser wrapper, and SSR
 * request context. This function does not parse or resolve the deployment; it still snapshots and
 * verifies the captured build data before returning a host.
 *
 * @param build - Captured browser or request-time server build to validate and host.
 * @param deployment - Frozen resolved deployment supplied by a trusted internal owner.
 * @param executor - Required for a captured server build; loads its verified server entry.
 * @returns The host bound to the exact supplied deployment.
 * @internal
 */
export function createHostForDeployment(
  build: CapturedBuild,
  deployment: ResolvedDeployment,
  routing?: BrowserStaticRoutingV1,
): Promise<ApplicationHost>;
export function createHostForDeployment(
  build: CapturedServerBuild,
  deployment: ResolvedDeploymentV1,
  executor: ServerEntryExecutor,
): Promise<AsyncServerApplicationHost>;
export async function createHostForDeployment(
  build: CapturedBuild | CapturedServerBuild,
  deployment: ResolvedDeployment,
  executorOrRouting?: ServerEntryExecutor | BrowserStaticRoutingV1,
): Promise<ApplicationHost | AsyncServerApplicationHost> {
  return createApplicationHost(
    build,
    undefined,
    typeof executorOrRouting === "function" ? executorOrRouting : undefined,
    deployment,
    undefined,
    typeof executorOrRouting === "function" ? undefined : executorOrRouting,
  );
}

/** @internal Construct a native server Host with a private V3 sealer supplied after entry load. */
export async function createNativeApplicationHost(
  build: CapturedServerBuild,
  selection: HostSelection | undefined,
  executor: ServerEntryExecutor,
  deployment: ResolvedDeploymentV1 | undefined,
  hostSealForEntry: () => NativeHostSealV1 | undefined,
): Promise<AsyncServerApplicationHost> {
  const selected = deployment ? undefined : snapshotHostSelection(selection);

  return (await createApplicationHost(
    build,
    selected,
    executor,
    deployment,
    hostSealForEntry,
  )) as AsyncServerApplicationHost;
}

/**
 * Construct the one managed browser-development Host and retain its original artifacts.
 * The supplied Tooling reader must authenticate this exact build before construction and
 * remain current across byte validation. The returned bundle grants no serving admission.
 * @internal
 */
export async function createHostForManagedBrowserDevelopment(
  build: CapturedBuild,
  readPreparation: ManagedBrowserDevelopmentPreparationReader,
  selection?: HostSelection,
): Promise<ManagedBrowserDevelopmentHostArtifacts> {
  const preparation = readPreparation(build);

  if (!preparation)
    throw new TypeError("managed browser preparation is unavailable for this build");

  const preparationSnapshot = snapshotManagedBrowserDevelopmentPreparation(preparation);
  const selected = snapshotHostSelection(selection);
  const snapshot = captureInput(build, selected);
  const mountPathname = resolveMountPath(snapshot);
  const generatedAssets = resolveGeneratedAssets(mountPathname, snapshot.generatedAssetSelection);

  assertManagedBrowserPreparationMatchesBuild(preparationSnapshot, snapshot);

  const assertPreparationCurrent = (): void => {
    const current = readPreparation(build);

    if (current !== preparation)
      throw new TypeError("managed browser preparation no longer belongs to this build");

    const currentSnapshot = snapshotManagedBrowserDevelopmentPreparation(current);

    if (!sameManagedBrowserDevelopmentPreparation(currentSnapshot, preparationSnapshot))
      throw new TypeError("managed browser preparation changed while validating the build");
  };
  const validated = await createBrowserHostBundle(
    snapshot,
    mountPathname,
    generatedAssets,
    preparationSnapshot,
    assertPreparationCurrent,
  );

  assertPreparationCurrent();
  const { host, artifacts, startupAsset } = validated;
  const source = readManagedBrowserArtifactSource(artifacts);

  if (!source)
    throw new TypeError("managed browser artifact source was not retained by its producer");

  const bundle = Object.freeze({ host, artifacts });

  managedBrowserDevelopmentBundles.set(
    bundle,
    Object.freeze({
      build,
      readPreparation,
      preparation,
      preparationSnapshot,
      host,
      artifacts,
      source,
      startupAsset,
    }),
  );

  return bundle;
}

async function createApplicationHost(
  build: CapturedBuild | CapturedServerBuild,
  selection: HostSelection | undefined,
  executor: ServerEntryExecutor | undefined,
  deployment?: ResolvedDeployment,
  hostSealForEntry?: () => NativeHostSealV1 | undefined,
  routing?: BrowserStaticRoutingV1,
): Promise<ApplicationHost | AsyncServerApplicationHost> {
  if (isServerBuildVariant(build)) {
    if (deployment?.version === 2 || selection?.applicationOrigin !== undefined)
      throw new TypeError("Application origin requires a browser deployment");

    if (typeof executor !== "function")
      throw new TypeError("a server entry executor is required for a captured server build");

    const snapshot = captureServerInput(build, selection);
    const capturedMountPathname = resolveMountPath(snapshot.browserInput);
    const mountPathname = deployment?.mountPathname ?? capturedMountPathname;
    const generatedAssets =
      deployment === undefined
        ? resolveGeneratedAssets(mountPathname, snapshot.browserInput.generatedAssetSelection)
        : deployment.generatedAssets;

    return createServerHost(snapshot, mountPathname, generatedAssets, executor, hostSealForEntry);
  }

  if (executor !== undefined)
    throw new TypeError("a server entry executor is only accepted for a captured server build");

  const snapshot = captureInput(build, selection);
  const capturedMountPathname = resolveMountPath(snapshot);
  const mountPathname = deployment?.mountPathname ?? capturedMountPathname;
  const generatedAssets =
    deployment === undefined
      ? resolveGeneratedAssets(mountPathname, snapshot.generatedAssetSelection)
      : deployment.generatedAssets;

  return createBrowserHost(snapshot, mountPathname, generatedAssets, {
    applicationOrigin:
      deployment?.version === 2 ? deployment.applicationOrigin : selection?.applicationOrigin,
    routing,
  });
}

interface BrowserDeploymentRoutes {
  readonly applicationOrigin: string | undefined;
  readonly routing: BrowserStaticRoutingV1 | undefined;
}

async function createBrowserHost(
  snapshot: CapturedSnapshot,
  mountPathname: string,
  generatedAssets: ResolvedGeneratedAssets,
  routes: BrowserDeploymentRoutes,
): Promise<ApplicationHost> {
  return (
    await createBrowserHostBundle(
      snapshot,
      mountPathname,
      generatedAssets,
      undefined,
      undefined,
      routes,
    )
  ).host;
}

async function createBrowserHostBundle(
  snapshot: CapturedSnapshot,
  mountPathname: string,
  generatedAssets: ResolvedGeneratedAssets,
  managedPreparation?: ManagedBrowserDevelopmentPreparation,
  assertPreparationCurrent?: () => void,
  routes?: BrowserDeploymentRoutes,
): Promise<ValidatedBrowserHostBundle> {
  if ((managedPreparation === undefined) !== (assertPreparationCurrent === undefined))
    throw new TypeError("managed browser preparation and its currentness reader must be paired");

  let assets: Awaited<ReturnType<typeof validateAssets>>;
  let publicFiles: Awaited<ReturnType<typeof validatePublicFiles>>;

  if (managedPreparation && assertPreparationCurrent) {
    assets = await validateAssets(snapshot);
    assertPreparationCurrent();
    publicFiles = await validatePublicFiles(snapshot);
    assertPreparationCurrent();
  } else {
    [assets, publicFiles] = await Promise.all([
      validateAssets(snapshot),
      validatePublicFiles(snapshot),
    ]);
  }

  assertGeneratedAssetPublication(
    mountPathname,
    generatedAssets,
    assets,
    publicFiles,
    routes?.applicationOrigin,
    routes?.routing,
  );

  const startup = assets.get(snapshot.startupAsset as string);

  if (!startup) throw new TypeError("startupAsset is missing from the captured asset inventory");

  if (managedPreparation) {
    if (!assertPreparationCurrent)
      throw new TypeError("managed browser preparation reader is unavailable");

    assertPreparationCurrent();
    const runtimeEntry = assets.get(managedPreparation.runtimeEntry.artifactPath);
    const runtimeEntryMetadata = snapshot.assets.find(
      (asset) => asset.path === managedPreparation.runtimeEntry.artifactPath,
    );

    if (
      !runtimeEntry ||
      !runtimeEntryMetadata ||
      runtimeEntry.contentType !== managedPreparation.runtimeEntry.mediaType ||
      runtimeEntryMetadata.sha256 !== managedPreparation.runtimeEntry.sha256
    )
      throw new TypeError("managed Runtime entry does not match the validated captured inventory");

    const artifacts = createBrowserArtifacts(
      mountPathname,
      snapshot.startupAsset as string,
      generatedAssets,
      managedPreparation,
    );
    const host = createBrowserFetchHost(
      {
        mountPathname,
        generatedAssets,
        startupAsset: snapshot.startupAsset as string,
        assets,
        publicFiles,
      },
      artifacts,
    );

    return Object.freeze({ host, artifacts, startupAsset: startup });
  }

  const startupAsset = snapshot.startupAsset as string;
  const modulePreloads =
    routes && snapshot.mode === "production"
      ? await readBrowserModulePreloads(
          assets.get(BROWSER_MODULE_PRELOADS_ASSET)?.blob,
          startupAsset,
          assets,
        )
      : undefined;
  const artifacts = createBrowserArtifacts(
    mountPathname,
    startupAsset,
    generatedAssets,
    undefined,
    undefined,
    modulePreloads,
  );
  const host = createBrowserFetchHost(
    {
      mountPathname,
      generatedAssets,
      startupAsset: snapshot.startupAsset as string,
      assets,
      publicFiles,
      ...(routes ? { deploymentRoutes: routes } : {}),
    },
    artifacts,
  );

  return Object.freeze({ host, artifacts, startupAsset: startup });
}

function isServerBuildVariant(
  build: CapturedBuild | CapturedServerBuild,
): build is CapturedServerBuild {
  return isRecord(build) && isRecord(build.hosting) && build.hosting.version === 3;
}

function snapshotManagedBrowserDevelopmentPreparation(
  value: ManagedBrowserDevelopmentPreparation,
): ManagedBrowserDevelopmentPreparation {
  const record = readFrozenDataRecord(
    value,
    ["version", "requestId", "assetAttemptId", "startupAsset", "runtimeEntry"],
    "managed browser preparation",
  );
  const runtimeEntry = readFrozenDataRecord(
    record.runtimeEntry,
    ["artifactPath", "mediaType", "sha256", "source"],
    "managed Runtime entry",
  );
  const source = readFrozenDataRecord(
    runtimeEntry.source,
    ["filename", "digest"],
    "managed Runtime source",
  );

  if (
    record.version !== 1 ||
    typeof record.requestId !== "string" ||
    !lowercaseUuidV4Pattern.test(record.requestId) ||
    typeof record.assetAttemptId !== "string" ||
    typeof record.startupAsset !== "string" ||
    typeof runtimeEntry.artifactPath !== "string" ||
    runtimeEntry.artifactPath.length === 0 ||
    typeof runtimeEntry.mediaType !== "string" ||
    runtimeEntry.mediaType.length === 0 ||
    typeof runtimeEntry.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/u.test(runtimeEntry.sha256) ||
    typeof source.filename !== "string" ||
    source.filename.length === 0 ||
    typeof source.digest !== "string" ||
    source.digest.length === 0
  )
    throw new TypeError("managed browser preparation has invalid fields");

  return Object.freeze({
    version: 1,
    requestId: record.requestId,
    assetAttemptId: record.assetAttemptId,
    startupAsset: record.startupAsset,
    runtimeEntry: Object.freeze({
      artifactPath: runtimeEntry.artifactPath,
      mediaType: runtimeEntry.mediaType,
      sha256: runtimeEntry.sha256,
      source: Object.freeze({ filename: source.filename, digest: source.digest }),
    }),
  });
}

function readFrozenDataRecord(
  value: unknown,
  keys: readonly string[],
  label: string,
): Record<string, unknown> {
  if (!isRecord(value) || !Object.isFrozen(value))
    throw new TypeError(`${label} must be an immutable record`);

  const prototype = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError(`${label} must be a plain record`);

  const ownKeys = Reflect.ownKeys(value);

  if (
    ownKeys.length !== keys.length ||
    ownKeys.some((key) => typeof key !== "string" || !keys.includes(key))
  )
    throw new TypeError(`${label} has unknown or missing fields`);

  const record: Record<string, unknown> = {};

  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !descriptor.enumerable || !("value" in descriptor))
      throw new TypeError(`${label}.${key} must be an own data property`);

    record[key] = descriptor.value;
  }

  return record;
}

function assertManagedBrowserPreparationMatchesBuild(
  preparation: ManagedBrowserDevelopmentPreparation,
  snapshot: CapturedSnapshot,
): void {
  if (
    snapshot.mode !== "development" ||
    preparation.requestId !== preparation.assetAttemptId ||
    preparation.startupAsset !== snapshot.startupAsset
  )
    throw new TypeError("managed browser preparation does not match its development build");
}

function sameManagedBrowserDevelopmentPreparation(
  left: ManagedBrowserDevelopmentPreparation,
  right: ManagedBrowserDevelopmentPreparation,
): boolean {
  return (
    left.version === right.version &&
    left.requestId === right.requestId &&
    left.assetAttemptId === right.assetAttemptId &&
    left.startupAsset === right.startupAsset &&
    left.runtimeEntry.artifactPath === right.runtimeEntry.artifactPath &&
    left.runtimeEntry.mediaType === right.runtimeEntry.mediaType &&
    left.runtimeEntry.sha256 === right.runtimeEntry.sha256 &&
    left.runtimeEntry.source.filename === right.runtimeEntry.source.filename &&
    left.runtimeEntry.source.digest === right.runtimeEntry.source.digest
  );
}

const lowercaseUuidV4Pattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function managedBrowserDevelopmentObservation(
  record: ManagedBrowserDevelopmentBundleRecord,
  hostArtifactsBundle: ManagedBrowserDevelopmentHostArtifacts,
): ManagedHostingDevelopmentOutputObservationV1 {
  const source = record.source;
  const assetAttemptId = source.assetAttemptId;
  const wrapper = record.artifacts.startupWrapper;
  const document = record.artifacts.document;
  const startupTarget = Object.freeze({
    artifact: record.startupAsset.blob,
    artifactPath: source.startupAsset,
    url: source.startupAssetURL,
    mediaType: record.startupAsset.contentType,
    assetAttemptId,
    producerKind: "captured-startup" as const,
  });
  const wrapperTarget = Object.freeze({
    artifact: wrapper,
    artifactPath: source.managedStartupURL,
    url: source.startupURL,
    mediaType: wrapper.type,
    assetAttemptId,
    producerKind: "hosting-wrapper" as const,
  });
  const moduleSpecifier = Object.freeze({
    declarationKey: "hosting-wrapper:startup-module-import",
    role: "module-specifier",
    resourceOriginKey: "captured-startup",
    decodedValue: source.startupWrapper.moduleSpecifier.value,
    sourceCoordinateUnit: "utf16" as const,
    start: source.startupWrapper.moduleSpecifier.start,
    end: source.startupWrapper.moduleSpecifier.end,
    target: startupTarget,
  });
  const scriptAttributeReference = Object.freeze({
    declarationKey: "hosting-document:startup-script-src",
    role: "html-script-src",
    resourceOriginKey: "hosting-wrapper",
    decodedValue: source.document.scriptAttribute.value,
    sourceCoordinateUnit: "utf16" as const,
    start: source.document.scriptAttribute.start,
    end: source.document.scriptAttribute.end,
    target: wrapperTarget,
  });
  const wrapperBytes = new Uint8Array(source.startupWrapper.bytes);
  const documentBytes = new Uint8Array(source.document.bytes);
  const runtimeEntry = Object.freeze({
    artifactPath: record.preparationSnapshot.runtimeEntry.artifactPath,
    mediaType: record.preparationSnapshot.runtimeEntry.mediaType,
    sha256: record.preparationSnapshot.runtimeEntry.sha256,
    source: Object.freeze({
      filename: record.preparationSnapshot.runtimeEntry.source.filename,
      digest: record.preparationSnapshot.runtimeEntry.source.digest,
    }),
  });

  return Object.freeze({
    kind: "managed-hosting-development-output",
    version: 1,
    assetAttemptId,
    startupAsset: source.startupAsset,
    hostArtifactsBundle,
    host: record.host,
    artifacts: record.artifacts,
    runtimeEntry,
    resources: Object.freeze([
      Object.freeze({
        resourceOriginKey: "hosting-wrapper",
        artifact: wrapper,
        artifactPath: source.managedStartupURL,
        url: source.startupURL,
        mediaType: wrapper.type,
        bytes: wrapperBytes,
        assetAttemptId,
        producerKind: "hosting-wrapper" as const,
      }),
      Object.freeze({
        resourceOriginKey: "hosting-document",
        artifact: document,
        artifactPath: null,
        url: null,
        mediaType: document.type,
        bytes: documentBytes,
        assetAttemptId,
        producerKind: "hosting-document" as const,
      }),
    ]),
    wrapper: Object.freeze({
      url: source.startupURL,
      managedURL: source.managedStartupURL,
      mediaType: wrapper.type,
      source: source.startupWrapper.source,
      bytes: new Uint8Array(wrapperBytes),
      sourceCoordinateUnit: "utf16" as const,
      importSites: Object.freeze(
        source.startupWrapper.imports.map((site) =>
          Object.freeze({
            binding: site.name,
            start: site.start,
            end: site.end,
            moduleSpecifier,
          }),
        ),
      ),
      exportSites: Object.freeze(
        source.startupWrapper.exports.map((site) =>
          Object.freeze({
            name: site.name,
            targetBinding: site.targetBinding,
            start: site.start,
            end: site.end,
            sourceCoordinateUnit: "utf16" as const,
            ...(site.initializerStart === undefined
              ? {}
              : { initializerStart: site.initializerStart }),
            ...(site.initializerEnd === undefined ? {} : { initializerEnd: site.initializerEnd }),
            ...(site.callStart === undefined ? {} : { callStart: site.callStart }),
            ...(site.callEnd === undefined ? {} : { callEnd: site.callEnd }),
          }),
        ),
      ),
    }),
    document: Object.freeze({
      url: null,
      mediaType: document.type,
      source: source.document.source,
      bytes: new Uint8Array(documentBytes),
      sourceCoordinateUnit: "utf16" as const,
      scriptAttributeSites: Object.freeze([
        Object.freeze({
          attribute: source.document.scriptAttribute.attribute,
          start: source.document.scriptAttribute.start,
          end: source.document.scriptAttribute.end,
          valueStart: source.document.scriptAttribute.valueStart,
          valueEnd: source.document.scriptAttribute.valueEnd,
          value: source.document.scriptAttribute.value,
          escapedValue: source.document.scriptAttribute.escapedValue,
          sourceCoordinateUnit: "utf16" as const,
          reference: scriptAttributeReference,
        }),
      ]),
    }),
  });
}

async function createServerHost(
  snapshot: CapturedServerSnapshot,
  mountPathname: string,
  generatedAssets: ResolvedGeneratedAssets,
  executor: ServerEntryExecutor,
  hostSealForEntry?: () => NativeHostSealV1 | undefined,
): Promise<AsyncServerApplicationHost> {
  const [assets, publicFiles, verifiedServerFiles] = await Promise.all([
    validateAssets(snapshot.browserInput),
    validatePublicFiles(snapshot.browserInput),
    validateServerFiles(snapshot),
  ]);

  assertGeneratedAssetPublication(mountPathname, generatedAssets, assets, publicFiles);

  const startup = assets.get(snapshot.browserInput.startupAsset as string);

  if (!startup) throw new TypeError("startupAsset is missing from the captured asset inventory");

  const firstPage = snapshot.serverPages[0];
  const firstStaticPage = snapshot.staticServingPages?.[0];
  const serverEntry =
    firstPage?.serverEntry ?? firstStaticPage?.serverEntry ?? snapshot.routeData?.serverEntry;
  const buildIdentity =
    snapshot.buildIdentity ?? firstPage?.buildIdentity ?? firstStaticPage?.buildIdentity;

  if (!serverEntry || !buildIdentity)
    throw new TypeError("The server capture has no authenticated page or route-data entry");

  const entry = await executor({
    entry: serverEntry,
    verifiedServerFiles,
  });

  if (!isRecord(entry)) throw new TypeError("server entry executor returned an invalid entry");

  if (entry.buildIdentity !== buildIdentity)
    throw new TypeError("server entry build identity does not match the captured record");

  const renderMethod = entry.renderRequest;

  if (typeof renderMethod !== "function")
    throw new TypeError("server entry must provide a renderRequest function");

  const renderRequest = renderMethod as ServerRequestEntry["renderRequest"];
  const hostSeal = hostSealForEntry?.();
  const fetchHostInput = {
    mountPathname,
    generatedAssets,
    startupAsset: snapshot.browserInput.startupAsset as string,
    assets,
    publicFiles,
    serverPages: snapshot.serverPages,
    ...(snapshot.staticServingPages ? { staticServingPages: snapshot.staticServingPages } : {}),
    buildIdentity,
    ...(snapshot.routeData ? { routeData: snapshot.routeData } : {}),
    ...(snapshot.routeLoadPrograms ? { routeLoadPrograms: snapshot.routeLoadPrograms } : {}),
    entry: entry as ServerRequestEntry,
    renderRequest,
  };

  return hostSeal
    ? createServerFetchHost(fetchHostInput, hostSeal)
    : createServerFetchHost(fetchHostInput);
}
