import {
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, parse, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "oxc-parser";
import {
  WORKERD_OUTPUT_ARTIFACT_PATH,
  WORKERD_OUTPUT_COHORT,
  CLOUDFLARE_WORKERD_OUTPUT_COHORT,
  encodeWorkerdOutputRecord,
  readWorkerdOutputRecord,
  resolveNativeTargetPolicy,
  resolveCloudflareNativeTargetPolicy,
  rewriteNativeWorkerdSpecifiers,
  validateTargetedDeploymentCapturedBuild,
  verifyNativeClosureRecords,
  verifyNativePairedClosureRecords,
  verifyNativeFrameworkCapture,
  type WorkerdOutputRecordV1,
} from "@hesperia/hosting/internal";
import type {
  CapturedProductionTargetV1,
  ServerControlV3,
  TargetedDeploymentCapturedBuildV4,
  WorkerCaptureDataV2,
} from "@hesperia/hosting";
import { filesystemNativeOwnerBridgeArtifactPath } from "./server-composition.ts";

const WORKER_RUNTIME_SPECIFIER = "@hesperia/hosting/worker-runtime";
const WORKER_RUNTIME_PACKAGE = "@hesperia/hosting";
const WORKER_RUNTIME_EXPORT = "./worker-runtime";
const WORKER_RUNTIME_TARGET = "./dist/worker-runtime.js";
const GENERATED_ASSETS_SPECIFIER = "hesperia/runtime/generated-assets";
const GENERATED_ASSETS_PACKAGE = "hesperia";
const GENERATED_ASSETS_EXPORT = "./runtime/generated-assets";
const GENERATED_ASSETS_TARGET = "./dist/runtime/generated-assets.js";
const WORKER_MODULE_PREFIX = "__hesperia_internal__/";
const APPLICATION_MODULE_PREFIX = "__hesperia_application__/";
const MAIN_MODULE_NAME = `${WORKER_MODULE_PREFIX}main.mjs`;
const CLOUDFLARE_MAIN_MODULE_NAME = "main.mjs";
const CAPTURE_MODULE_NAME = `${WORKER_MODULE_PREFIX}capture-data.mjs`;
const SOCKET_NAME = "hesperia-http";
const CONFIG_FILENAME = "workerd.capnp";
const PACKAGE_KIND = "workerd-package";
const HOST_ONLY_GLOBAL_NAMES: ReadonlySet<string> = new Set([
  "Bun",
  "Deno",
  "Buffer",
  "process",
  "require",
  "__dirname",
  "__filename",
]);

type WorkerdProductionBinding = Extract<
  CapturedProductionTargetV1,
  { readonly declaration: { readonly runtime: "workerd"; readonly profile: "module-worker" } }
>;

/** Opaque, single-use package token consumed by the Workerd preview owner. */
export interface WorkerdPackage {
  readonly kind: typeof PACKAGE_KIND;
}

/** Owned paths and cleanup for one package after its final pre-launch verification. */
export interface WorkerdLaunchLease {
  readonly directory: string;
  readonly configPath: string;
  readonly socketName: string;
  release(): Promise<void>;
}

interface FileIdentity {
  readonly device: bigint;
  readonly inode: bigint;
}

interface PackageExportSnapshot {
  readonly specifier: string;
  readonly packageName: string;
  readonly exportKey: string;
  readonly packageRoot: string;
  readonly manifestPath: string;
  readonly manifestBytes: Uint8Array;
  readonly target: string;
  readonly entryPath: string;
}

interface RuntimeModuleSource {
  readonly moduleName: string;
  readonly bytes: Uint8Array;
  readonly digest: string;
  readonly exports: readonly string[];
  readonly packageRoot: string;
  readonly sourcePath: string;
}

interface RuntimeModuleInspection {
  readonly specifiers: readonly string[];
  readonly exports: readonly string[];
}

interface ApplicationModuleInspection {
  readonly specifiers: readonly string[];
  readonly exports: readonly string[];
}

interface StagedModule {
  readonly moduleName: string;
  readonly relativePath: string;
  readonly kind: "esModule" | "json";
  readonly bytes: Uint8Array;
  readonly originPath?: string;
}

interface WorkerdApplicationModule {
  readonly artifactPath: string;
  readonly moduleName: string;
  readonly kind: "esModule" | "json" | "anchor";
  readonly bytes: Uint8Array;
  readonly digest: string;
  readonly exports: readonly string[];
  readonly imports: WorkerdOutputRecordV1["artifacts"][number]["imports"];
}

interface WorkerdApplicationOutput {
  readonly cohort: WorkerdOutputRecordV1["cohort"];
  readonly modules: readonly WorkerdApplicationModule[];
  readonly entry: WorkerdOutputRecordV1["entry"];
  readonly bridgeArtifactPath: typeof filesystemNativeOwnerBridgeArtifactPath;
}

interface WorkerdServerBootstrapBase {
  readonly buildIdentity: string;
  readonly bridgeArtifactPath: typeof filesystemNativeOwnerBridgeArtifactPath;
  readonly closureBindings: Awaited<ReturnType<typeof verifyNativeClosureRecords>>;
  readonly providerDurableObjectPath?: string;
  readonly providerWorkerPath?: string;
  readonly cloudflareSetup?: Awaited<
    ReturnType<typeof verifyNativePairedClosureRecords>
  >["cloudflareSetup"];
  readonly invalidationPolicy?: Awaited<
    ReturnType<typeof verifyNativePairedClosureRecords>
  >["invalidationPolicy"];
}

type WorkerdServerBootstrap =
  | (WorkerdServerBootstrapBase & Readonly<{ kind: "standalone" }>)
  | (WorkerdServerBootstrapBase &
      Readonly<{
        kind: "request";
        perOwnerInputPath: string;
        ownerPath: string;
        perOwnerInputSpecifier: string;
        ownerSpecifier: string;
        providerDurableObjectPath: string;
        providerWorkerPath: string;
        cloudflareSetup: NonNullable<WorkerdServerBootstrapBase["cloudflareSetup"]>;
        invalidationPolicy: NonNullable<WorkerdServerBootstrapBase["invalidationPolicy"]>;
      }>)
  | (WorkerdServerBootstrapBase &
      Readonly<{
        kind: "static-provider";
        staticClosureBindings: Extract<
          Awaited<ReturnType<typeof verifyNativePairedClosureRecords>>,
          { readonly kind: "static-provider" }
        >["staticClosureBindings"];
        staticProviderInputPath: string;
        staticOwnerPath: string;
        staticProviderInputSpecifier: string;
        staticOwnerSpecifier: string;
        staticRoleProof: Extract<
          Awaited<ReturnType<typeof verifyNativePairedClosureRecords>>,
          { readonly kind: "static-provider" }
        >["staticRoleProof"];
        regenerationBuildObservation: Extract<
          Awaited<ReturnType<typeof verifyNativePairedClosureRecords>>,
          { readonly kind: "static-provider" }
        >["regenerationBuildObservation"];
        providerDurableObjectPath: string;
        providerWorkerPath: string;
        cloudflareSetup: NonNullable<WorkerdServerBootstrapBase["cloudflareSetup"]>;
        invalidationPolicy: NonNullable<WorkerdServerBootstrapBase["invalidationPolicy"]>;
      }>);

type CloudflareWranglerBootstrap = Extract<
  WorkerdServerBootstrap,
  { readonly kind: "request" | "static-provider" }
>;

interface OwnedDirectoryState {
  readonly directory: string;
  readonly parentDirectory: string;
  readonly parentIdentity: FileIdentity;
  readonly directoryIdentity: FileIdentity;
}

interface PackageState extends OwnedDirectoryState {
  readonly configBytes: Uint8Array;
  readonly modules: readonly StagedModule[];
  readonly origins: readonly PackageExportSnapshot[];
  readonly runtimeSources: readonly RuntimeModuleSource[];
  claimed: boolean;
  disposed: boolean;
  disposePromise?: Promise<void>;
  releasePromise?: Promise<void>;
}

const packageStates = new WeakMap<WorkerdPackage, PackageState>();

/**
 * Build a verified Workerd package from a completed browser/public build or Workerd artifact record.
 *
 * The completed outer-V4 record is revalidated before any staging directory is created. Hosting
 * V3 requires the canonical completed artifact record and its exact captured module bytes.
 * Its framework source and final closure pair are verified before generating bridge admission;
 * packaging does not evaluate the captured application.
 * The package contains a fixed host entry, the base64 carrier, and the emitted JavaScript closure
 * of the selected Hosting worker-runtime export. Hosting V3 also registers its captured application
 * modules with the ESM or JSON kind recorded by the completed Workerd artifact contract.
 *
 * @param captured - A completed outer-V4 capture returned by the Hosting completed-build reader.
 * @param stagingParent - Existing absolute directory that owns the fresh package directory.
 * @param applicationRoot - Caller-selected application root required for paired provider captures.
 * @returns An opaque package token for one final verification and preview acquisition.
 * @throws TypeError for unsupported captures, malformed emitted package exports, or an incomplete
 * Workerd module graph. Filesystem and source parsing failures retain their original cause.
 */
export async function prepareWorkerdPackage(
  captured: unknown,
  stagingParent: string,
  applicationRoot?: string,
): Promise<WorkerdPackage> {
  const { application, bootstrap, carrier, graph } = await prepareWorkerdPackageInputs(
    captured,
    stagingParent,
    applicationRoot,
  );
  const mainBytes = encodeUtf8(createMainModuleSource(application?.entry, bootstrap));
  const captureBytes = encodeUtf8(`export default ${JSON.stringify(carrier)};\n`);
  const registrations = buildRegistrations(
    mainBytes,
    captureBytes,
    graph.modules,
    application?.modules ?? [],
  );
  const configBytes = encodeUtf8(createWorkerdConfig(registrations));
  const parentDirectory = await resolveExistingDirectory(stagingParent, "Workerd staging parent");
  const parentIdentity = await readDirectoryIdentity(parentDirectory, "Workerd staging parent");
  const directory = await mkdtemp(join(parentDirectory, "hesperia-workerd-"));
  let directoryIdentity: FileIdentity;

  try {
    directoryIdentity = await readDirectoryIdentity(directory, "new Workerd staging directory");
  } catch (error) {
    throw new AggregateError(
      [error],
      `New Workerd staging directory could not be safely verified and was retained: ${directory}`,
    );
  }

  const state: PackageState = {
    directory,
    parentDirectory,
    parentIdentity,
    directoryIdentity,
    configBytes,
    modules: registrations,
    origins: graph.origins,
    runtimeSources: graph.modules,
    claimed: false,
    disposed: false,
  };

  try {
    await mkdir(join(directory, "modules"));

    for (const module of registrations)
      await writeFreshFile(join(directory, module.relativePath), module.bytes);

    await writeFreshFile(join(directory, CONFIG_FILENAME), configBytes);
    await verifyStagedPackage(state);
    const token = Object.freeze({ kind: PACKAGE_KIND });

    packageStates.set(token, state);

    return token;
  } catch (error) {
    try {
      await removeOwnedDirectory(state);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Workerd package preparation failed and its owned staging directory could not be removed",
      );
    }

    throw error;
  }
}

async function prepareWorkerdPackageInputs(
  captured: unknown,
  stagingParent: string,
  applicationRoot?: string,
): Promise<{
  readonly application: WorkerdApplicationOutput | undefined;
  readonly bootstrap: WorkerdServerBootstrap | undefined;
  readonly carrier: WorkerCaptureDataV2;
  readonly graph: Awaited<ReturnType<typeof readWorkerRuntimeGraph>>;
}> {
  const completed = await validateTargetedDeploymentCapturedBuild(captured);
  const hosting = completed.control.hosting;
  const productionTarget = completed.control.productionTarget;

  if (!isWorkerdProductionBinding(productionTarget))
    throw new TypeError("Workerd packaging requires the exact module-worker descriptor");

  if (hosting.mode !== "production")
    throw new TypeError("Workerd package input must be a production capture");

  let application: WorkerdApplicationOutput | undefined;
  let bootstrap: WorkerdServerBootstrap | undefined;

  if (hosting.version === 3) {
    if (completed.control.kind !== "server" || !("serverFiles" in completed.inventory))
      throw new TypeError("Workerd Hosting V3 requires its completed server artifact map");

    const serverControl = completed.control;
    const serverFiles = completed.inventory.serverFiles;
    const output = await readWorkerdOutputRecord(serverControl, serverFiles);

    application = await inspectWorkerdApplicationOutput(output, serverControl, serverFiles);
    bootstrap = await verifyWorkerdServerBootstrap(
      application,
      serverControl,
      completed.inventory.files,
      stagingParent,
      applicationRoot,
    );
  } else if (completed.control.kind !== "browser")
    throw new TypeError("Workerd Hosting V1/V2 packaging requires a browser capture");

  const carrier = await createCaptureCarrier(
    completed,
    productionTarget,
    application?.modules ?? [],
  );
  const graph = await readWorkerRuntimeGraph(application !== undefined);

  await verifyPackageOrigins(graph.origins, graph.modules);

  return { application, bootstrap, carrier, graph };
}

/** Verified inputs for a Cloudflare deployment writer, before generating its entry. @internal */
export interface CloudflareWranglerGraph {
  readonly files: ReadonlyMap<string, Readonly<{ kind: "esModule" | "json"; bytes: Uint8Array }>>;
  readonly carrier: WorkerCaptureDataV2;
  readonly bootstrap: CloudflareWranglerBootstrap;
  readonly entry: WorkerdOutputRecordV1["entry"];
}

/**
 * Select the executable closure of the same verified paired capture for a filesystem module graph.
 * The caller still owns entry generation, configuration, publication, and runtime qualification.
 * @internal
 */
export async function prepareCloudflareWranglerGraph(
  captured: unknown,
  stagingParent: string,
  applicationRoot: string,
): Promise<CloudflareWranglerGraph> {
  const { application, bootstrap, carrier, graph } = await prepareWorkerdPackageInputs(
    captured,
    stagingParent,
    applicationRoot,
  );

  if (
    !application ||
    application.cohort !== CLOUDFLARE_WORKERD_OUTPUT_COHORT ||
    !bootstrap ||
    bootstrap.kind === "standalone" ||
    !bootstrap.cloudflareSetup ||
    !bootstrap.invalidationPolicy ||
    !bootstrap.providerDurableObjectPath ||
    !bootstrap.providerWorkerPath
  )
    throw new TypeError("Cloudflare output requires the verified paired provider capture");

  const verifiedBootstrap: CloudflareWranglerBootstrap = bootstrap;
  const providerInputPath =
    verifiedBootstrap.kind === "request"
      ? verifiedBootstrap.perOwnerInputPath
      : verifiedBootstrap.staticProviderInputPath;
  const providerOwnerPath =
    verifiedBootstrap.kind === "request"
      ? verifiedBootstrap.ownerPath
      : verifiedBootstrap.staticOwnerPath;

  const applicationByPath = new Map(
    application.modules.map((module) => [module.artifactPath, module]),
  );
  const pending = [
    application.entry.artifactPath,
    bootstrap.bridgeArtifactPath,
    providerInputPath,
    providerOwnerPath,
    bootstrap.providerDurableObjectPath,
    bootstrap.providerWorkerPath,
  ];
  const visited = new Set<string>();
  const files = new Map<string, Readonly<{ kind: "esModule" | "json"; bytes: Uint8Array }>>();

  while (pending.length) {
    const path = pending.pop()!;

    if (visited.has(path)) continue;
    const module = applicationByPath.get(path);

    if (!module || module.kind === "anchor")
      throw new TypeError(`Cloudflare executable closure has no module: ${path}`);

    visited.add(path);
    files.set(module.moduleName, Object.freeze({ kind: module.kind, bytes: module.bytes }));
    for (const edge of module.imports) if (edge.kind === "module") pending.push(edge.artifactPath);
  }

  const runtimeByName = new Map(graph.modules.map((module) => [module.moduleName, module]));
  const generatedAssetsPath = `${WORKER_MODULE_PREFIX}generated-assets.js`;

  for (const module of graph.modules) {
    const destination =
      module.moduleName === GENERATED_ASSETS_SPECIFIER ? generatedAssetsPath : module.moduleName;
    const source = decodeExactUtf8(module.bytes, module.sourcePath);
    const destinations = new Map<string, string>();

    for (const specifier of inspectRuntimeModule(module.sourcePath, source).specifiers) {
      const targetName =
        specifier === GENERATED_ASSETS_SPECIFIER
          ? GENERATED_ASSETS_SPECIFIER
          : posix.normalize(posix.join(posix.dirname(module.moduleName), specifier));
      const target = runtimeByName.get(targetName);

      if (!target)
        throw new TypeError(`Cloudflare runtime import has no verified target: ${specifier}`);

      const targetPath =
        target.moduleName === GENERATED_ASSETS_SPECIFIER ? generatedAssetsPath : target.moduleName;
      let relativePath = posix.relative(posix.dirname(destination), targetPath);

      if (!relativePath.startsWith(".")) relativePath = `./${relativePath}`;
      destinations.set(specifier, relativePath);
    }

    if (files.has(destination))
      throw new TypeError(`Cloudflare module path collides: ${destination}`);

    files.set(
      destination,
      Object.freeze({
        kind: "esModule",
        bytes: encodeUtf8(rewriteNativeWorkerdSpecifiers(module.sourcePath, source, destinations)),
      }),
    );
  }

  await verifyPackageOrigins(graph.origins, graph.modules);
  return Object.freeze({ files, carrier, bootstrap: verifiedBootstrap, entry: application.entry });
}

/** Write the selected Cloudflare graph inside its still-owned publication capture. @internal */
export async function writeCloudflareWranglerPackage(
  captured: TargetedDeploymentCapturedBuildV4,
  captureDirectory: string,
  applicationRoot: string,
): Promise<void> {
  if (
    captured.control.kind !== "server" ||
    !("serverFiles" in captured.inventory) ||
    !isWorkerdProductionBinding(captured.control.productionTarget)
  )
    return;

  const output = await readWorkerdOutputRecord(captured.control, captured.inventory.serverFiles);

  if (output.cohort !== CLOUDFLARE_WORKERD_OUTPUT_COHORT) return;

  const graph = await prepareCloudflareWranglerGraph(captured, captureDirectory, applicationRoot);

  if ([...graph.files.values()].some((file) => file.kind !== "esModule"))
    throw new TypeError("Cloudflare Wrangler packaging cannot yet preserve a captured JSON module");

  const directory = join(captureDirectory, "cloudflare");
  const files = new Map(graph.files);

  if (files.has(CLOUDFLARE_MAIN_MODULE_NAME) || files.has(CAPTURE_MODULE_NAME))
    throw new TypeError("Cloudflare generated modules collide with the verified graph");

  files.set(CLOUDFLARE_MAIN_MODULE_NAME, {
    kind: "esModule",
    bytes: encodeUtf8(createMainModuleSource(graph.entry, graph.bootstrap, true)),
  });
  files.set(CAPTURE_MODULE_NAME, {
    kind: "esModule",
    bytes: encodeUtf8(`export default ${JSON.stringify(graph.carrier)};\n`),
  });

  await mkdir(directory);

  for (const [name, file] of files) {
    if (
      name.startsWith("/") ||
      name.includes("\\") ||
      !/\.(?:js|mjs)$/u.test(name) ||
      name.split("/").some((part) => !part || part === "." || part === "..")
    )
      throw new TypeError("Cloudflare module path is not a supported captured ES module");

    const destination = join(directory, ...name.split("/"));

    await mkdir(dirname(destination), { recursive: true });
    await writeFreshFile(destination, file.bytes);

    if (!bytesEqual(await readFile(destination), file.bytes))
      throw new TypeError(`Cloudflare staged module differs from its verified bytes: ${name}`);
  }

  const setup = graph.bootstrap.cloudflareSetup;
  const config = {
    name: setup.resources.workerName,
    account_id: setup.resources.accountId,
    main: CLOUDFLARE_MAIN_MODULE_NAME,
    compatibility_date: WORKERD_OUTPUT_COHORT.compatibilityDate,
    compatibility_flags: WORKERD_OUTPUT_COHORT.compatibilityFlags,
    no_bundle: true,
    base_dir: ".",
    find_additional_modules: true,
    preserve_file_names: true,
    rules: [{ type: "ESModule", globs: ["**/*.js", "**/*.mjs"] }],
    durable_objects: {
      bindings: [{ name: "STATIC_AUTHORITY", class_name: "StaticAuthorityDurableObject" }],
    },
    r2_buckets: [{ binding: "STATIC_ARTIFACTS", bucket_name: setup.resources.r2BucketName }],
    version_metadata: { binding: "CF_VERSION_METADATA" },
    cache: { enabled: false },
    exports: { ArtifactCache: { type: "worker", cache: { enabled: true } } },
  };

  const configPath = join(directory, "wrangler.json");
  const configBytes = encodeUtf8(JSON.stringify(config, null, 2) + "\n");

  await writeFreshFile(configPath, configBytes);

  if (!bytesEqual(await readFile(configPath), configBytes))
    throw new TypeError("Cloudflare staged configuration changed while it was written");
}

/**
 * Recheck and lease one prepared package immediately before the preview process is started.
 *
 * The package token is single-use. This function rereads installed package manifests and emitted
 * runtime modules, then checks every staged module and the exact config registration bytes. The
 * preview owner must call `release()` only after it confirms that the native child has exited.
 *
 * @param pkg - The opaque package returned by `prepareWorkerdPackage`.
 * @returns A frozen launch lease containing only the owned stage paths and socket name.
 * @throws TypeError if the token is unknown, has already been claimed, or fails final verification.
 * Verification failures retain the staging directory for diagnosis.
 */
export async function acquireWorkerdPackageForPreview(
  pkg: WorkerdPackage,
): Promise<WorkerdLaunchLease> {
  const state = packageStates.get(pkg);

  if (!state || state.disposed || state.claimed)
    throw new TypeError("Workerd package is unknown, disposed, or already claimed");

  state.claimed = true;
  await verifyPackageOrigins(state.origins, state.runtimeSources);
  await verifyStagedPackage(state);

  return Object.freeze({
    directory: state.directory,
    configPath: join(state.directory, CONFIG_FILENAME),
    socketName: SOCKET_NAME,
    release: () => {
      state.releasePromise ??= removeOwnedDirectory(state);

      return state.releasePromise;
    },
  });
}

/**
 * Remove a prepared package only when preview setup failed before package acquisition.
 *
 * @param pkg - The opaque package returned by `prepareWorkerdPackage`.
 * @throws TypeError if the token is unknown or acquisition has started. Cleanup failures retain
 * their original cause and the directory is not replaced or followed through links.
 */
export async function disposePreparedWorkerdPackage(pkg: WorkerdPackage): Promise<void> {
  const state = packageStates.get(pkg);

  if (!state || state.claimed)
    throw new TypeError("Only an unclaimed Workerd package can be disposed before preview");

  if (state.disposed) {
    await state.disposePromise;

    return;
  }

  state.disposed = true;
  state.disposePromise ??= removeOwnedDirectory(state);

  await state.disposePromise;
}

async function createCaptureCarrier(
  completed: TargetedDeploymentCapturedBuildV4,
  productionTarget: WorkerdProductionBinding,
  applicationModules: readonly WorkerdApplicationModule[],
): Promise<WorkerCaptureDataV2> {
  const deployment = completed.deployment;

  if (deployment.version !== 1) throw new TypeError("Workerd requires deployment version 1");

  const hosting = completed.control.hosting;
  const managed = await Promise.all(
    hosting.assets.map(async (asset) => {
      const blob = completed.inventory.files.get(asset.path);

      if (!blob) throw new TypeError(`Workerd managed asset is missing: ${asset.path}`);

      return {
        path: asset.path,
        contentType: asset.contentType,
        sha256: asset.sha256,
        bytesBase64: await encodeVerifiedBlob(blob, asset.sha256, `managed asset ${asset.path}`),
      };
    }),
  );
  const publicRows =
    hosting.version === 2 || hosting.version === 3
      ? await Promise.all(
          hosting.publicFiles.map(async (file) => {
            const publicFiles =
              "publicFiles" in completed.inventory ? completed.inventory.publicFiles : undefined;

            if (!publicFiles)
              throw new TypeError("Workerd Hosting V2 capture has no public-file map");

            const blob = publicFiles.get(file.urlPath);

            if (!blob) throw new TypeError(`Workerd public file is missing: ${file.urlPath}`);

            return {
              urlPath: file.urlPath,
              contentType: file.contentType,
              sha256: file.sha256,
              bytesBase64: await encodeVerifiedBlob(
                blob,
                file.sha256,
                `public file ${file.urlPath}`,
              ),
            };
          }),
        )
      : [];

  const serverModules =
    hosting.version === 3
      ? applicationModules.map((module) => ({
          path: module.artifactPath,
          moduleName: module.moduleName,
          sha256: module.digest,
        }))
      : [];

  return Object.freeze({
    version: 2,
    productionTarget,
    hosting,
    deployment,
    managed: Object.freeze(managed),
    public: Object.freeze(publicRows),
    serverModules: Object.freeze(serverModules),
  });
}

async function inspectWorkerdApplicationOutput(
  output: WorkerdOutputRecordV1,
  control: ServerControlV3,
  serverFiles: ReadonlyMap<string, Blob>,
): Promise<WorkerdApplicationOutput> {
  const hosting = control.hosting;
  const outerArtifacts = new Map(
    hosting.serverArtifacts.map((artifact) => [artifact.path, artifact]),
  );

  if (
    outerArtifacts.size !== hosting.serverArtifacts.length ||
    output.artifacts.length !== hosting.serverArtifacts.length ||
    serverFiles.size !== hosting.serverArtifacts.length
  )
    throw new TypeError(
      "Workerd output artifacts do not cover the exact completed server file map",
    );

  const modules: WorkerdApplicationModule[] = [];
  const modulesByPath = new Map<string, WorkerdApplicationModule>();
  let foundOutputRecord = false;

  for (const artifact of output.artifacts) {
    const outerArtifact = outerArtifacts.get(artifact.artifactPath);
    const blob = serverFiles.get(artifact.artifactPath);

    if (!outerArtifact || !blob)
      throw new TypeError(
        `Workerd output artifact is missing from the completed server map: ${artifact.artifactPath}`,
      );

    if (artifact.moduleName !== `${APPLICATION_MODULE_PREFIX}${artifact.artifactPath}`)
      throw new TypeError(
        `Workerd module name does not match its artifact path: ${artifact.artifactPath}`,
      );

    const bytes = new Uint8Array(await blob.arrayBuffer());
    const digest = sha256(bytes);

    if (digest !== outerArtifact.sha256)
      throw new TypeError(
        `Workerd module bytes differ from the completed artifact digest: ${artifact.artifactPath}`,
      );

    const source = decodeExactUtf8(bytes, artifact.artifactPath);
    let exports: readonly string[];

    if (artifact.kind === "anchor") {
      if (artifact.imports.length !== 0)
        throw new TypeError("Non-executed Workerd anchors cannot declare imports");

      exports = Object.freeze([]);
    } else if (artifact.kind === "json") {
      if (artifact.imports.length !== 0)
        throw new TypeError(
          `Workerd JSON modules cannot declare imports: ${artifact.artifactPath}`,
        );

      try {
        JSON.parse(source);
      } catch (cause) {
        throw new TypeError(
          `Workerd JSON module does not contain valid JSON: ${artifact.artifactPath}`,
          { cause },
        );
      }

      exports = Object.freeze([]);
    } else {
      const inspection = inspectApplicationModule(artifact.artifactPath, source);
      const actualSpecifiers = [...new Set(inspection.specifiers)].sort(compareStrings);
      const expectedSpecifiers = artifact.imports.map((edge) => edge.specifier);

      if (
        actualSpecifiers.length !== expectedSpecifiers.length ||
        actualSpecifiers.some((specifier, index) => specifier !== expectedSpecifiers[index])
      )
        throw new TypeError(
          `Workerd application imports differ from the completed output record: ${artifact.artifactPath}`,
        );

      exports = inspection.exports;
    }

    if (artifact.artifactPath === WORKERD_OUTPUT_ARTIFACT_PATH) {
      if (artifact.kind !== "json" || artifact.imports.length !== 0)
        throw new TypeError("The Workerd output record must be a JSON module without imports");

      if (!bytesEqual(bytes, encodeUtf8(encodeWorkerdOutputRecord(output))))
        throw new TypeError("The captured Workerd output record is not its canonical encoding");

      foundOutputRecord = true;
    }

    const module = Object.freeze({
      artifactPath: artifact.artifactPath,
      moduleName: artifact.moduleName,
      kind: artifact.kind,
      bytes,
      digest,
      exports,
      imports: artifact.imports,
    });

    modules.push(module);
    modulesByPath.set(module.artifactPath, module);
  }

  if (!foundOutputRecord)
    throw new TypeError("The Workerd output record is absent from its artifact registration table");

  for (const artifact of output.artifacts) {
    for (const edge of artifact.imports) {
      if (edge.kind === "external") {
        if (!output.cohort.nativeExternals.some((specifier) => specifier === edge.specifier))
          throw new TypeError(`Unsupported Workerd native external: ${edge.specifier}`);

        continue;
      }

      if (edge.artifactPath === WORKERD_OUTPUT_ARTIFACT_PATH)
        throw new TypeError("Workerd application modules cannot import the packaging record");

      const target = modulesByPath.get(edge.artifactPath);

      if (target?.kind === "anchor")
        throw new TypeError("A Workerd executable module cannot import an anchor");

      if (!target)
        throw new TypeError(`Workerd module import target is not registered: ${edge.artifactPath}`);

      if (
        (!edge.specifier.startsWith("./") && !edge.specifier.startsWith("../")) ||
        edge.specifier.includes("\\") ||
        edge.specifier.includes("?") ||
        edge.specifier.includes("#")
      )
        throw new TypeError(
          `Workerd module import is not a portable relative literal: ${edge.specifier}`,
        );

      const resolvedArtifactPath = posix.normalize(
        posix.join(posix.dirname(artifact.artifactPath), edge.specifier),
      );

      if (
        resolvedArtifactPath === ".." ||
        resolvedArtifactPath.startsWith("../") ||
        resolvedArtifactPath !== target.artifactPath
      )
        throw new TypeError(
          `Workerd module import resolves to a different artifact: ${edge.specifier}`,
        );
    }
  }

  const entry = modulesByPath.get(output.entry.artifactPath);

  if (!entry || entry.kind !== "esModule" || !entry.exports.includes(output.entry.exportName))
    throw new TypeError("Workerd selected entry does not name an exported ESM binding");

  const pages = [...hosting.serverPages, ...(hosting.staticServingPages ?? [])];

  if (
    pages.length === 0 ||
    pages.some(
      (page) =>
        page.serverEntry.path !== output.entry.artifactPath ||
        page.serverEntry.exportName !== output.entry.exportName,
    )
  )
    throw new TypeError("Workerd selected entry differs from the completed server-page selection");

  const bridge = modulesByPath.get(filesystemNativeOwnerBridgeArtifactPath);
  const bridgeExports = [
    "__hesperia_native_owner_v1",
    "version",
    "buildIdentity",
    "entryCapability",
    "moduleCustody",
    "admitRequestScope",
    "admitClosureBindings",
    "failEntryBootstrap",
    "acquireGraphConstruction",
    "runRequestSessionLifetime",
    "createEntry",
    "ownerForEntry",
    "__hesperiaResumeDescriptors",
  ];
  const hasSelectedRequestObservation = bridge?.exports.includes("observeSelectedRequest") ?? false;
  const entryArtifact = output.artifacts.find(
    (artifact) => artifact.artifactPath === output.entry.artifactPath,
  );

  if (
    !bridge ||
    bridge.kind !== "esModule" ||
    bridge.exports.length !== bridgeExports.length + (hasSelectedRequestObservation ? 1 : 0) ||
    (output.cohort === CLOUDFLARE_WORKERD_OUTPUT_COHORT && !hasSelectedRequestObservation) ||
    bridgeExports.some((name) => !bridge.exports.includes(name)) ||
    !entry.exports.includes("__hesperia_native_entry_owner_v1") ||
    !entryArtifact?.imports.some(
      (edge) =>
        edge.kind === "module" && edge.artifactPath === filesystemNativeOwnerBridgeArtifactPath,
    )
  )
    throw new TypeError("Workerd selected entry has no exact captured native-owner bridge");

  return Object.freeze({
    cohort: output.cohort,
    modules: Object.freeze(modules),
    entry: output.entry,
    bridgeArtifactPath: filesystemNativeOwnerBridgeArtifactPath,
  });
}

async function verifyWorkerdServerBootstrap(
  application: WorkerdApplicationOutput,
  control: ServerControlV3,
  browserFiles: ReadonlyMap<string, Blob>,
  stagingParent: string,
  applicationRoot?: string,
): Promise<WorkerdServerBootstrap> {
  const pages = [...control.hosting.serverPages, ...(control.hosting.staticServingPages ?? [])];
  const firstPage = pages[0];

  if (!firstPage || pages.some((page) => page.buildIdentity !== firstPage.buildIdentity))
    throw new TypeError("Workerd server pages require one captured build identity");

  const buildIdentity = firstPage.buildIdentity;
  const cloudflareCandidate = application.cohort === CLOUDFLARE_WORKERD_OUTPUT_COHORT;
  const policy = cloudflareCandidate
    ? resolveCloudflareNativeTargetPolicy(control.productionTarget.declaration)
    : resolveNativeTargetPolicy(control.productionTarget.declaration);
  const parentDirectory = await resolveExistingDirectory(
    stagingParent,
    "Workerd verification parent",
  );
  const parentIdentity = await readDirectoryIdentity(
    parentDirectory,
    "Workerd verification parent",
  );
  const directory = await mkdtemp(join(parentDirectory, "hesperia-workerd-verification-"));
  let directoryIdentity: FileIdentity;

  try {
    directoryIdentity = await readDirectoryIdentity(
      directory,
      "new Workerd verification directory",
    );
  } catch (error) {
    throw new AggregateError(
      [error],
      `New Workerd verification directory could not be safely verified and was retained: ${directory}`,
    );
  }

  const state: OwnedDirectoryState = {
    directory,
    parentDirectory,
    parentIdentity,
    directoryIdentity,
  };
  let bootstrap: WorkerdServerBootstrap;

  try {
    const files = new Map<string, Uint8Array>();

    for (const module of application.modules) {
      const destination = join(directory, ...module.artifactPath.split("/"));

      if (!isContainedPath(directory, destination))
        throw new TypeError("Workerd verification artifact escaped its owner");

      await mkdir(dirname(destination), { recursive: true });
      await assertDirectoryWithin(
        directory,
        dirname(destination),
        "Workerd verification module parent",
      );
      await writeFreshFile(destination, module.bytes);
      files.set(module.artifactPath, module.bytes);
    }

    if (!files.has(WORKERD_OUTPUT_ARTIFACT_PATH))
      throw new TypeError("The verified Workerd packaging record is missing from staging");

    const closureFiles = new Map(files);

    closureFiles.delete(WORKERD_OUTPUT_ARTIFACT_PATH);
    const closureEvidence = closureFiles.get("closure-evidence.json");

    if (!closureEvidence) throw new TypeError("The Workerd closure evidence is missing");

    const parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(closureEvidence),
    ) as {
      outputCapture?: { native?: { bundle?: { sourceEmission?: unknown } } };
    };
    const emission = parsed?.outputCapture?.native?.bundle?.sourceEmission;
    const paired =
      emission !== null &&
      typeof emission === "object" &&
      (Object.hasOwn(emission, "selection") || Object.hasOwn(emission, "staticProvider"));

    if (paired !== cloudflareCandidate)
      throw new TypeError("Workerd output cohort and paired Cloudflare capture do not match");

    const browser = { files: browserFiles, hosting: control.hosting };
    let verifiedPair: Awaited<ReturnType<typeof verifyNativePairedClosureRecords>> | undefined;
    let closureBindings: Awaited<ReturnType<typeof verifyNativeClosureRecords>>;
    let anchorPaths: readonly string[];

    if (paired) {
      if (!applicationRoot)
        throw new TypeError("Paired Workerd verification requires the actual application root");

      verifiedPair = await verifyNativePairedClosureRecords(
        closureFiles,
        directory,
        application.entry.artifactPath,
        policy,
        buildIdentity,
        browser,
        applicationRoot,
      );
      const inputPath =
        verifiedPair.kind === "request"
          ? verifiedPair.perOwnerInputPath
          : verifiedPair.staticProviderInputPath;
      const ownerPath =
        verifiedPair.kind === "request" ? verifiedPair.ownerPath : verifiedPair.staticOwnerPath;
      const inputModules = application.modules.filter(
        (module) => module.artifactPath === inputPath,
      );
      const ownerModules = application.modules.filter(
        (module) => module.artifactPath === ownerPath,
      );
      const providerModules = application.modules.filter(
        (module) => module.artifactPath === verifiedPair!.providerDurableObjectPath,
      );
      const workerModules = application.modules.filter(
        (module) => module.artifactPath === verifiedPair!.providerWorkerPath,
      );

      if (verifiedPair.kind === "static-provider" && !verifiedPair.requestClosureBindings)
        throw new TypeError("Workerd STATIC capture has no verified REQUEST closure binding");

      if (
        providerModules.length !== 1 ||
        providerModules[0]!.kind !== "esModule" ||
        !providerModules[0]!.exports.includes("StaticAuthorityDurableObject") ||
        workerModules.length !== 1 ||
        workerModules[0]!.kind !== "esModule" ||
        !workerModules[0]!.exports.includes("ArtifactCache") ||
        verifiedPair.providerDurableObjectPath === verifiedPair.providerWorkerPath
      )
        throw new TypeError(
          "Workerd provider roots do not name their authenticated packaged exports",
        );

      const expectedFactoryExport =
        verifiedPair.kind === "request"
          ? "__hesperia_create_per_owner_entry_input_v1"
          : "__hesperia_create_static_provider_entry_input_v1";

      if (
        inputModules.length !== 1 ||
        inputModules[0]!.kind !== "esModule" ||
        !inputModules[0]!.exports.includes(expectedFactoryExport) ||
        ownerModules.length !== 1 ||
        ownerModules[0]!.kind !== "esModule" ||
        !ownerModules[0]!.exports.includes("createNativeModuleEntryBridge") ||
        inputPath === ownerPath ||
        (verifiedPair.kind === "static-provider" &&
          (ownerModules[0]!.digest !== verifiedPair.staticRoleProof.staticOwnerDigest ||
            inputModules[0]!.digest !== verifiedPair.staticRoleProof.staticProviderInputDigest))
      )
        throw new TypeError(
          "Workerd paired input and role creator do not name their exact packaged exports",
        );

      closureBindings =
        verifiedPair.kind === "request"
          ? verifiedPair.closureBindings
          : verifiedPair.requestClosureBindings;
      anchorPaths = verifiedPair.anchorPaths;
    } else {
      if (application.cohort !== WORKERD_OUTPUT_COHORT)
        throw new TypeError("Standalone Workerd verification requires the ordinary output cohort");

      const framework = await verifyNativeFrameworkCapture(
        directory,
        application.entry.artifactPath,
        closureFiles,
        policy,
        buildIdentity,
        "standalone-workerd",
      );

      if (framework.bridgePath !== application.bridgeArtifactPath)
        throw new TypeError("Workerd framework verification selected another native-owner bridge");

      closureBindings = await verifyNativeClosureRecords(
        closureFiles,
        framework,
        policy,
        buildIdentity,
        browser,
        "standalone-workerd",
      );
      anchorPaths = [...framework.anchorPaths];
    }

    const anchors = application.modules.filter((module) => module.kind === "anchor");
    const expectedAnchors = new Set(anchorPaths);

    if (
      expectedAnchors.size !== anchorPaths.length ||
      anchors.length !== expectedAnchors.size ||
      anchors.some((anchor) => !expectedAnchors.has(anchor.artifactPath))
    )
      throw new TypeError("Workerd anchors differ from the authenticated framework anchors");

    if (!verifiedPair) {
      bootstrap = Object.freeze({
        kind: "standalone",
        buildIdentity,
        bridgeArtifactPath: application.bridgeArtifactPath,
        closureBindings,
      });
    } else if (verifiedPair.kind === "request") {
      bootstrap = Object.freeze({
        kind: "request",
        buildIdentity,
        bridgeArtifactPath: application.bridgeArtifactPath,
        closureBindings,
        perOwnerInputPath: verifiedPair.perOwnerInputPath,
        ownerPath: verifiedPair.ownerPath,
        perOwnerInputSpecifier: workerdApplicationSpecifier(verifiedPair.perOwnerInputPath),
        ownerSpecifier: workerdApplicationSpecifier(verifiedPair.ownerPath),
        providerDurableObjectPath: verifiedPair.providerDurableObjectPath,
        providerWorkerPath: verifiedPair.providerWorkerPath,
        cloudflareSetup: verifiedPair.cloudflareSetup,
        invalidationPolicy: verifiedPair.invalidationPolicy,
      });
    } else {
      bootstrap = Object.freeze({
        kind: "static-provider",
        buildIdentity,
        bridgeArtifactPath: application.bridgeArtifactPath,
        closureBindings,
        staticClosureBindings: verifiedPair.staticClosureBindings,
        staticProviderInputPath: verifiedPair.staticProviderInputPath,
        staticOwnerPath: verifiedPair.staticOwnerPath,
        staticProviderInputSpecifier: workerdApplicationSpecifier(
          verifiedPair.staticProviderInputPath,
        ),
        staticOwnerSpecifier: workerdApplicationSpecifier(verifiedPair.staticOwnerPath),
        staticRoleProof: verifiedPair.staticRoleProof,
        regenerationBuildObservation: verifiedPair.regenerationBuildObservation,
        providerDurableObjectPath: verifiedPair.providerDurableObjectPath,
        providerWorkerPath: verifiedPair.providerWorkerPath,
        cloudflareSetup: verifiedPair.cloudflareSetup,
        invalidationPolicy: verifiedPair.invalidationPolicy,
      });
    }
  } catch (error) {
    try {
      await removeOwnedDirectory(state);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Workerd bootstrap verification failed and its owned directory could not be removed",
      );
    }

    throw error;
  }

  await removeOwnedDirectory(state);

  return bootstrap;
}

function isWorkerdProductionBinding(
  value: CapturedProductionTargetV1,
): value is WorkerdProductionBinding {
  return (
    value.declaration.runtime === "workerd" &&
    value.declaration.profile === "module-worker" &&
    value.descriptorIdentity === "hesperia.target/workerd-module-worker/1" &&
    value.descriptorRevision === 1
  );
}

async function encodeVerifiedBlob(
  blob: Blob,
  expectedDigest: string,
  label: string,
): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const actualDigest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

  if (actualDigest !== expectedDigest)
    throw new TypeError(`${label} changed after capture validation`);

  const encoded = Buffer.from(bytes).toString("base64");
  const decoded = Buffer.from(encoded, "base64");

  if (!bytesEqual(bytes, decoded) || decoded.toString("base64") !== encoded)
    throw new TypeError(`${label} could not be encoded as canonical base64`);

  return encoded;
}

function workerdApplicationSpecifier(artifactPath: string): string {
  const moduleName = APPLICATION_MODULE_PREFIX + artifactPath;
  const importerDirectory = posix.dirname(MAIN_MODULE_NAME);
  const specifier = posix.relative(importerDirectory, moduleName);

  if (
    !specifier.startsWith("../") ||
    posix.normalize(posix.join(importerDirectory, specifier)) !== moduleName
  )
    throw new TypeError("Verified Workerd module does not have its portable application specifier");

  return specifier;
}

function createMainModuleSource(
  entry?: WorkerdOutputRecordV1["entry"],
  bootstrap?: WorkerdServerBootstrap,
  cloudflare = false,
): string {
  if (entry) {
    if (!bootstrap)
      throw new TypeError("Workerd server packaging requires verified native bootstrap bindings");

    if (bootstrap.kind === "request") {
      if (
        bootstrap.perOwnerInputSpecifier !==
          workerdApplicationSpecifier(bootstrap.perOwnerInputPath) ||
        bootstrap.ownerSpecifier !== workerdApplicationSpecifier(bootstrap.ownerPath)
      )
        throw new TypeError(
          "Workerd request bootstrap lost its verified portable module specifiers",
        );

      if (!cloudflare)
        throw new TypeError("Workerd request receiver and Runtime transaction are not connected");
    }

    if (bootstrap.kind === "static-provider") {
      if (
        bootstrap.staticProviderInputSpecifier !==
          workerdApplicationSpecifier(bootstrap.staticProviderInputPath) ||
        bootstrap.staticOwnerSpecifier !== workerdApplicationSpecifier(bootstrap.staticOwnerPath) ||
        bootstrap.staticRoleProof.staticProviderInputPath !== bootstrap.staticProviderInputPath ||
        bootstrap.staticRoleProof.staticOwnerPath !== bootstrap.staticOwnerPath
      )
        throw new TypeError(
          "Workerd STATIC bootstrap lost its verified portable modules or role proof",
        );

      if (!cloudflare)
        throw new TypeError(
          "Workerd STATIC Durable Object constructor and Runtime transaction are not connected",
        );
    }

    const mainDirectory = posix.dirname(
      cloudflare ? CLOUDFLARE_MAIN_MODULE_NAME : MAIN_MODULE_NAME,
    );
    const fromMain = (moduleName: string): string => {
      const path = posix.relative(mainDirectory, moduleName);

      return path.startsWith("../") ? path : "./" + path;
    };
    const fromApplication = (artifactPath: string): string => {
      const portableSpecifier = workerdApplicationSpecifier(artifactPath);

      return cloudflare ? fromMain(APPLICATION_MODULE_PREFIX + artifactPath) : portableSpecifier;
    };
    const applicationSpecifier = fromApplication(entry.artifactPath);
    const bridgeSpecifier = fromApplication(bootstrap.bridgeArtifactPath);
    const captureSpecifier = fromMain(CAPTURE_MODULE_NAME);
    const hostingSpecifier = fromMain(WORKER_MODULE_PREFIX + "hosting/worker-runtime.js");

    const cloudflareBootstrap = bootstrap.kind === "standalone" ? undefined : bootstrap;

    if (cloudflare && !cloudflareBootstrap)
      throw new TypeError("Cloudflare main requires its verified provider bootstrap");

    const cloudflareSetup = cloudflareBootstrap?.cloudflareSetup;
    const stableConfiguration = cloudflareSetup && {
      schemaVersion: 1,
      ...cloudflareSetup.scope,
      resources: {
        provider: "cloudflare",
        ...cloudflareSetup.resources,
        durableObjectClassName: "StaticAuthorityDurableObject",
      },
    };
    const providerWorkerSpecifier =
      cloudflareBootstrap && fromApplication(cloudflareBootstrap.providerWorkerPath);
    const providerAuthoritySpecifier =
      cloudflareBootstrap && fromApplication(cloudflareBootstrap.providerDurableObjectPath);

    return [
      `import capture from ${JSON.stringify(captureSpecifier)};`,
      `import { createWorkerServerHost, decodeWorkerCaptureDataV2 } from ${JSON.stringify(hostingSpecifier)};`,
      'import { AsyncLocalStorage } from "node:async_hooks";',
      ...(cloudflare
        ? [
            `import { bindCloudflareWorkerReadProvider, resolveCloudflareWorkerConfiguration } from ${JSON.stringify(providerWorkerSpecifier)};`,
            `export { ArtifactCache } from ${JSON.stringify(providerWorkerSpecifier)};`,
            `import { StaticAuthorityDurableObject as CloudflareAuthority } from ${JSON.stringify(providerAuthoritySpecifier)};`,
          ]
        : []),
      "",
      `const expectedBuildIdentity = ${JSON.stringify(bootstrap.buildIdentity)};`,
      "const nativeReflectApply = Reflect.apply;",
      "const nativeScopeRun = AsyncLocalStorage.prototype.run;",
      "const nativeScopeGetStore = AsyncLocalStorage.prototype.getStore;",
      "const decoded = await decodeWorkerCaptureDataV2(capture);",
      "const originalImports = [];",
      "const transactionFailures = [];",
      "let bridge;",
      "let nativeRuntime;",
      "let entryImportStarted = false;",
      "let entry;",
      "let host;",
      ...(cloudflare
        ? [
            `const stableConfiguration = ${JSON.stringify(stableConfiguration)};`,
            "Object.freeze(stableConfiguration.resources);",
            "Object.freeze(stableConfiguration);",
            "const invocationScope = new AsyncLocalStorage();",
            "let installedConfiguration;",
            "let installedProvider;",
            "let installationAttempted = false;",
            "const resourcesForRequest = () => nativeReflectApply(nativeScopeGetStore, invocationScope, []);",
            ...(cloudflareBootstrap?.kind === "static-provider"
              ? [
                  `const requestPolicyBuild = ${JSON.stringify({ invalidationPolicy: cloudflareBootstrap.invalidationPolicy, regenerationBuildObservation: cloudflareBootstrap.regenerationBuildObservation })};`,
                  "const freezeRequestPolicy = (value) => {",
                  '  if (value && typeof value === "object") {',
                  "    for (const child of Object.values(value)) freezeRequestPolicy(child);",
                  "    Object.freeze(value);",
                  "  }",
                  "  return value;",
                  "};",
                  "freezeRequestPolicy(requestPolicyBuild);",
                ]
              : []),
          ]
        : []),
      "",
      "try {",
      `  const originalBridgeImport = import(${JSON.stringify(bridgeSpecifier)});`,
      "  originalImports.push(originalBridgeImport);",
      "  bridge = await originalBridgeImport;",
      "  nativeRuntime = bridge.__hesperia_native_owner_v1;",
      "",
      "  if (",
      "    bridge.version !== 3 ||",
      "    bridge.buildIdentity !== expectedBuildIdentity ||",
      "    nativeRuntime === null ||",
      '    typeof nativeRuntime !== "object" ||',
      "    nativeRuntime.buildIdentity !== expectedBuildIdentity ||",
      "    bridge.entryCapability !== nativeRuntime.entryCapability ||",
      '    typeof bridge.admitRequestScope !== "function" ||',
      ...(cloudflare ? ['    typeof bridge.observeSelectedRequest !== "function" ||'] : []),
      '    typeof bridge.admitClosureBindings !== "function" ||',
      '    typeof bridge.failEntryBootstrap !== "function" ||',
      '    typeof nativeRuntime.beginEntryImport !== "function" ||',
      '    typeof nativeRuntime.ownerForEntry !== "function" ||',
      '    typeof nativeRuntime.acquireHttpRequestUse !== "function" ||',
      '    typeof nativeRuntime.beginClose !== "function" ||',
      '    typeof nativeRuntime.drain !== "function"',
      "  )",
      '    throw new TypeError("The captured Workerd bridge has a mismatched native Runtime");',
      "",
      "  bridge.admitRequestScope(() => {",
      "    const scope = new AsyncLocalStorage();",
      "",
      "    return Object.freeze({",
      "      run(store, operation) {",
      "        return nativeReflectApply(nativeScopeRun, scope, [store, operation]);",
      "      },",
      "      getStore() {",
      "        return nativeReflectApply(nativeScopeGetStore, scope, []);",
      "      },",
      "    });",
      "  });",
      `  bridge.admitClosureBindings(${JSON.stringify(bootstrap.closureBindings)});`,
      "",
      "  entryImportStarted = true;",
      "  const entryImportUse = nativeRuntime.beginEntryImport();",
      "  let originalEntryImport;",
      "",
      "  try {",
      `    originalEntryImport = import(${JSON.stringify(applicationSpecifier)});`,
      "  } catch (reason) {",
      "    try {",
      "      entryImportUse.fail(reason);",
      "    } catch (failure) {",
      "      transactionFailures.push(failure);",
      "    }",
      "",
      "    throw reason;",
      "  }",
      "",
      "  originalImports.push(originalEntryImport);",
      "  entryImportUse.observe(originalEntryImport);",
      "  const entryNamespace = await originalEntryImport;",
      `  entry = entryNamespace[${JSON.stringify(entry.exportName)}];`,
      "",
      '  if (entry === null || typeof entry !== "object" || Array.isArray(entry))',
      '    throw new TypeError("The captured Workerd export must be its request-entry record");',
      "",
      "  const prototype = Object.getPrototypeOf(entry);",
      '  const identity = Object.getOwnPropertyDescriptor(entry, "buildIdentity");',
      '  const render = Object.getOwnPropertyDescriptor(entry, "renderRequest");',
      "",
      "  if (",
      "    (prototype !== Object.prototype && prototype !== null) ||",
      "    !identity ||",
      '    !("value" in identity) ||',
      "    identity.value !== expectedBuildIdentity ||",
      "    !render ||",
      '    !("value" in render) ||',
      '    typeof render.value !== "function"',
      "  )",
      '    throw new TypeError("The captured Workerd entry does not match its build");',
      "",
      "  const owner = nativeRuntime.ownerForEntry(entry);",
      "",
      "  if (",
      "    owner === null ||",
      '    typeof owner !== "object" ||',
      "    entryNamespace.__hesperia_native_entry_owner_v1 !== owner",
      "  )",
      '    throw new TypeError("The captured Workerd entry and Runtime do not share their exact owner");',
      "",
      "  host = createWorkerServerHost(decoded, entry);",
      "} catch (reason) {",
      "  const failures = [reason, ...transactionFailures];",
      "  let originalDrain;",
      "",
      '  if (bridge && !entryImportStarted && typeof bridge.failEntryBootstrap === "function") {',
      "    try {",
      "      bridge.failEntryBootstrap(reason);",
      "    } catch (failure) {",
      "      failures.push(failure);",
      "    }",
      "  }",
      "",
      "  if (nativeRuntime) {",
      "    try {",
      "      nativeRuntime.beginClose();",
      "    } catch (failure) {",
      "      failures.push(failure);",
      "    }",
      "",
      "    try {",
      "      originalDrain = nativeRuntime.drain();",
      "    } catch (failure) {",
      "      failures.push(failure);",
      "    }",
      "  }",
      "",
      "  const imports = await Promise.allSettled(originalImports);",
      "",
      "  for (const result of imports)",
      '    if (result.status === "rejected" && !Object.is(result.reason, reason))',
      "      failures.push(result.reason);",
      "",
      "  if (originalDrain) {",
      "    try {",
      "      await originalDrain;",
      "    } catch (failure) {",
      "      failures.push(failure);",
      "    }",
      "  }",
      "",
      "  if (failures.length === 1) throw reason;",
      "",
      '  throw new AggregateError(failures, "Workerd entry bootstrap and cleanup failed");',
      "}",
      "",
      ...(cloudflare && cloudflareBootstrap
        ? [
            "export class StaticAuthorityDurableObject extends CloudflareAuthority {",
            "  constructor(state, environment) {",
            ...(cloudflareBootstrap.kind === "request"
              ? [
                  `    const closureBindings = ${JSON.stringify(cloudflareBootstrap.closureBindings)};`,
                  `    const invalidationPolicy = ${JSON.stringify(cloudflareBootstrap.invalidationPolicy)};`,
                  "    const freeze = (value) => {",
                  '      if (value && typeof value === "object") {',
                  "        for (const child of Object.values(value)) freeze(child);",
                  "        Object.freeze(value);",
                  "      }",
                  "      return value;",
                  "    };",
                  "    super(state, environment, Object.freeze({",
                  `      buildIdentity: ${JSON.stringify(cloudflareBootstrap.buildIdentity)},`,
                  "      closureBindings: freeze(closureBindings),",
                  `      importNativeOwner: () => import(${JSON.stringify(fromApplication(cloudflareBootstrap.ownerPath))}),`,
                  `      importPerOwnerInput: () => import(${JSON.stringify(fromApplication(cloudflareBootstrap.perOwnerInputPath))}),`,
                  "      configuration: stableConfiguration,",
                  "      invalidationPolicy: freeze(invalidationPolicy),",
                  "      bucket: environment.STATIC_ARTIFACTS,",
                  "    }), stableConfiguration);",
                ]
              : [
                  `    const closureBindings = ${JSON.stringify(cloudflareBootstrap.staticClosureBindings)};`,
                  `    const invalidationPolicy = ${JSON.stringify(cloudflareBootstrap.invalidationPolicy)};`,
                  `    const regenerationBuildObservation = ${JSON.stringify(cloudflareBootstrap.regenerationBuildObservation)};`,
                  "    const freeze = (value) => {",
                  '      if (value && typeof value === "object") {',
                  "        for (const child of Object.values(value)) freeze(child);",
                  "        Object.freeze(value);",
                  "      }",
                  "      return value;",
                  "    };",
                  "    super(state, environment, Object.freeze({",
                  `      kind: "static-provider",`,
                  `      buildIdentity: ${JSON.stringify(cloudflareBootstrap.buildIdentity)},`,
                  "      staticClosureBindings: freeze(closureBindings),",
                  "      regenerationBuildObservation: freeze(regenerationBuildObservation),",
                  `      importNativeOwner: () => import(${JSON.stringify(fromApplication(cloudflareBootstrap.staticOwnerPath))}),`,
                  `      importStaticProviderInput: () => import(${JSON.stringify(fromApplication(cloudflareBootstrap.staticProviderInputPath))}),`,
                  "      configuration: stableConfiguration,",
                  "      invalidationPolicy: freeze(invalidationPolicy),",
                  "      bucket: environment.STATIC_ARTIFACTS,",
                  "    }), stableConfiguration);",
                ]),
            "  }",
            "}",
            "",
          ]
        : []),
      "export default {",
      `  async fetch(request, ${cloudflare ? "environment" : "_environment"}, context) {`,
      '    if (!context || typeof context.waitUntil !== "function")',
      '      throw new TypeError("Workerd request handling requires its actual ExecutionContext");',
      "",
      ...(cloudflare
        ? [
            "    const observation = bridge.observeSelectedRequest(entry, request);",
            "    try {",
            "    const resources = Object.freeze({",
            "      namespace: environment.STATIC_AUTHORITY,",
            "      bucket: environment.STATIC_ARTIFACTS,",
            "      artifactCache: context.exports.ArtifactCache,",
            "      platformContext: context,",
            "    });",
            "    return await nativeReflectApply(nativeScopeRun, invocationScope, [resources, async () => {",
            "      const configuration = await resolveCloudflareWorkerConfiguration(",
            "        stableConfiguration, resources.namespace, resources.bucket, environment.CF_VERSION_METADATA,",
            "      );",
            '      if (!configuration) throw new TypeError("Cloudflare deployment is not current");',
            "      if (!installedConfiguration) {",
            '        if (installationAttempted) throw new TypeError("Cloudflare provider installation failed");',
            "        installationAttempted = true;",
            "        try {",
            "          installedProvider = bindCloudflareWorkerReadProvider(",
            "            nativeRuntime, entry, bridge.moduleCustody, configuration, resourcesForRequest,",
            ...(cloudflareBootstrap?.kind === "static-provider"
              ? [
                  "            {",
                  "              invalidationPolicy: requestPolicyBuild.invalidationPolicy,",
                  "              regenerationBuildObservation: requestPolicyBuild.regenerationBuildObservation,",
                  '              deployedOverrides: "HESPERIA_STATIC_POLICY_OVERRIDES" in environment',
                  '                ? { kind: "present", value: environment.HESPERIA_STATIC_POLICY_OVERRIDES }',
                  '                : { kind: "absent" },',
                  "            },",
                ]
              : []),
            "          );",
            "        } catch (reason) {",
            "          const failures = [reason];",
            "          try {",
            "            nativeRuntime.beginClose();",
            "          } catch (failure) {",
            "            failures.push(failure);",
            "          }",
            "          try {",
            "            await nativeRuntime.drain();",
            "          } catch (failure) {",
            "            failures.push(failure);",
            "          }",
            "          if (failures.length === 1) throw reason;",
            '          throw new AggregateError(failures, "Cloudflare provider installation and cleanup failed");',
            "        }",
            "        installedConfiguration = configuration;",
            "      } else if (installedConfiguration.publicationRevision !== configuration.publicationRevision) {",
            '        throw new TypeError("Cloudflare deployment revision changed after provider installation");',
            "      }",
            "      if (!installedProvider || installedProvider.driver.configuration !== installedConfiguration)",
            '        throw new TypeError("Cloudflare provider lost its original installation");',
            "",
          ]
        : []),
      '    const use = nativeRuntime.acquireHttpRequestUse(entry, request, "platform-handoff");',
      "",
      "    try {",
      "      const responseRetired = use.retired;",
      "      const requestScopeRetired = use.requestScopeRetired;",
      "      const retirement = Promise.allSettled([responseRetired, requestScopeRetired]).then((results) => {",
      "        const failures = results",
      '          .filter((result) => result.status === "rejected")',
      "          .map((result) => result.reason);",
      "",
      "        if (failures.length === 1) throw failures[0];",
      "        if (failures.length > 1)",
      '          throw new AggregateError(failures, "Workerd request and scope retirement failed");',
      "      });",
      "      context.waitUntil(retirement);",
      "      context.waitUntil(use.lateEncodingSettled);",
      "",
      "      const originalResponse = host.handle(request, use);",
      "      use.observeResponse(originalResponse);",
      "      const outcome = await originalResponse;",
      '      const response = outcome ?? new Response("Not Found", { status: 404 });',
      "",
      "      return use.recordPlatformResponseHandoff(response);",
      "    } catch (reason) {",
      "      try {",
      "        use.failDispatch(reason);",
      "      } catch (failure) {",
      '        throw new AggregateError([reason, failure], "Workerd request dispatch and cleanup failed");',
      "      }",
      "",
      "      throw reason;",
      "    }",
      ...(cloudflare
        ? ["    }]);", "    } finally {", "      observation?.release();", "    }"]
        : []),
      "  },",
      "};",
      "",
    ].join("\n");
  }

  return [
    'import capture from "./capture-data.mjs";',
    'import { createWorkerBrowserHost, decodeWorkerCaptureDataV2 } from "./hosting/worker-runtime.js";',
    "",
    "const decoded = await decodeWorkerCaptureDataV2(capture);",
    "const host = createWorkerBrowserHost(decoded);",
    "",
    "export default {",
    "  fetch(request) {",
    '    return host.handle(request) ?? new Response("Not Found", { status: 404 });',
    "  },",
    "};",
    "",
  ].join("\n");
}

function buildRegistrations(
  mainBytes: Uint8Array,
  captureBytes: Uint8Array,
  runtimeModules: readonly RuntimeModuleSource[],
  applicationModules: readonly WorkerdApplicationModule[],
): readonly StagedModule[] {
  const modules: StagedModule[] = [
    {
      moduleName: MAIN_MODULE_NAME,
      relativePath: "modules/0000.mjs",
      kind: "esModule",
      bytes: mainBytes,
    },
    {
      moduleName: CAPTURE_MODULE_NAME,
      relativePath: "modules/0001.mjs",
      kind: "esModule",
      bytes: captureBytes,
    },
    ...[...runtimeModules]
      .sort((left, right) => compareStrings(left.moduleName, right.moduleName))
      .map((module, index) => ({
        moduleName: module.moduleName,
        relativePath: `modules/${String(index + 2).padStart(4, "0")}.mjs`,
        kind: "esModule" as const,
        bytes: module.bytes,
        originPath: module.sourcePath,
      })),
  ];
  const orderedApplicationModules = [...applicationModules].sort((left, right) =>
    compareStrings(left.artifactPath, right.artifactPath),
  );

  for (const module of orderedApplicationModules) {
    if (module.kind === "anchor") continue;
    const index = modules.length;
    const extension = module.kind === "json" ? ".json" : ".mjs";

    modules.push({
      moduleName: module.moduleName,
      relativePath: `modules/${String(index).padStart(4, "0")}${extension}`,
      kind: module.kind,
      bytes: module.bytes,
    });
  }

  const names = new Set<string>();
  const paths = new Set<string>();

  for (const module of modules) {
    if (names.has(module.moduleName) || paths.has(module.relativePath))
      throw new TypeError("Workerd package contains a duplicate module registration");

    names.add(module.moduleName);
    paths.add(module.relativePath);
  }

  if (
    runtimeModules.some(
      (module) =>
        !module.moduleName.startsWith(WORKER_MODULE_PREFIX) &&
        module.moduleName !== GENERATED_ASSETS_SPECIFIER,
    )
  )
    throw new TypeError("Workerd host closure escaped its reserved module namespace");

  if (
    orderedApplicationModules.some(
      (module) => module.moduleName !== `${APPLICATION_MODULE_PREFIX}${module.artifactPath}`,
    )
  )
    throw new TypeError(
      "Workerd application module names must match their canonical artifact paths",
    );

  return Object.freeze(modules.map((module) => Object.freeze(module)));
}

function createWorkerdConfig(modules: readonly StagedModule[]): string {
  const moduleRows = modules.map((module) => {
    const kind = module.kind === "json" ? "json" : "esModule";

    return `      (name = ${JSON.stringify(module.moduleName)}, ${kind} = embed ${JSON.stringify(module.relativePath)}),`;
  });

  return [
    'using Workerd = import "/workerd/workerd.capnp";',
    "",
    "const config :Workerd.Config = (",
    "  services = [",
    '    (name = "hesperia", worker = (',
    `      compatibilityDate = ${JSON.stringify(WORKERD_OUTPUT_COHORT.compatibilityDate)},`,
    "      compatibilityFlags = [",
    ...WORKERD_OUTPUT_COHORT.compatibilityFlags.map((flag) => `        ${JSON.stringify(flag)},`),
    "      ],",
    "      modules = [",
    ...moduleRows,
    "      ],",
    "    )),",
    "  ],",
    "  sockets = [",
    `    (name = ${JSON.stringify(SOCKET_NAME)}, address = "127.0.0.1:0", http = (), service = "hesperia"),`,
    "  ],",
    ");",
    "",
  ].join("\n");
}

async function readWorkerRuntimeGraph(requireServerHost: boolean): Promise<{
  readonly origins: readonly PackageExportSnapshot[];
  readonly modules: readonly RuntimeModuleSource[];
}> {
  const hosting = await readPackageExport(
    WORKER_RUNTIME_SPECIFIER,
    WORKER_RUNTIME_PACKAGE,
    WORKER_RUNTIME_EXPORT,
  );
  const generatedAssets = await readPackageExport(
    GENERATED_ASSETS_SPECIFIER,
    GENERATED_ASSETS_PACKAGE,
    GENERATED_ASSETS_EXPORT,
  );
  const origins = Object.freeze([hosting, generatedAssets]);
  const modulesByName = new Map<string, RuntimeModuleSource>();
  const modulesByPath = new Map<string, RuntimeModuleSource>();
  let reachedGeneratedAssets = false;

  const visit = async (
    origin: PackageExportSnapshot,
    sourcePath: string,
    moduleName: string,
    isGeneratedAssetsLeaf: boolean,
  ): Promise<void> => {
    const canonicalPath = await resolveRegularFile(origin.packageRoot, sourcePath);
    const previous = modulesByPath.get(canonicalPath);

    if (previous) {
      if (previous.moduleName !== moduleName)
        throw new TypeError("One emitted Workerd host source resolved to multiple module names");

      return;
    }

    const bytes = await readRegularFile(origin.packageRoot, canonicalPath);
    const source = decodeExactUtf8(bytes, canonicalPath);
    const inspection = inspectRuntimeModule(canonicalPath, source);

    if (isGeneratedAssetsLeaf && inspection.specifiers.length !== 0)
      throw new TypeError(
        "hesperia/runtime/generated-assets must remain an import-free Workerd leaf",
      );

    const record: RuntimeModuleSource = Object.freeze({
      moduleName,
      bytes,
      digest: sha256(bytes),
      exports: inspection.exports,
      packageRoot: origin.packageRoot,
      sourcePath: canonicalPath,
    });

    const colliding = modulesByName.get(moduleName);

    if (colliding && colliding.sourcePath !== canonicalPath)
      throw new TypeError(`Workerd host module name collides: ${moduleName}`);

    modulesByName.set(moduleName, record);
    modulesByPath.set(canonicalPath, record);

    for (const specifier of inspection.specifiers) {
      if (
        specifier === GENERATED_ASSETS_SPECIFIER &&
        origin.packageName === WORKER_RUNTIME_PACKAGE
      ) {
        reachedGeneratedAssets = true;
        await visit(generatedAssets, generatedAssets.entryPath, GENERATED_ASSETS_SPECIFIER, true);

        continue;
      }

      if (specifier.startsWith("./") || specifier.startsWith("../")) {
        if (origin.packageName !== WORKER_RUNTIME_PACKAGE)
          throw new TypeError("The Hesperia generated-assets leaf cannot import other modules");

        const resolved = await resolveRelativeModule(origin, canonicalPath, specifier);

        await visit(origin, resolved, hostingModuleName(hosting, resolved), false);

        continue;
      }

      throw new TypeError(
        `Unsupported Workerd runtime import ${JSON.stringify(specifier)} in ${canonicalPath}`,
      );
    }
  };

  await visit(hosting, hosting.entryPath, hostingModuleName(hosting, hosting.entryPath), false);

  const runtimeEntry = modulesByName.get(hostingModuleName(hosting, hosting.entryPath));

  const requiredHost = requireServerHost ? "createWorkerServerHost" : "createWorkerBrowserHost";

  if (
    !runtimeEntry?.exports.includes(requiredHost) ||
    !runtimeEntry?.exports.includes("decodeWorkerCaptureDataV2")
  )
    throw new TypeError("Selected worker-runtime export is missing a required host binding");

  if (!reachedGeneratedAssets)
    throw new TypeError(
      "The selected worker-runtime closure does not reach its generated-assets leaf",
    );

  return Object.freeze({
    origins,
    modules: Object.freeze(
      [...modulesByName.values()].sort((left, right) =>
        compareStrings(left.moduleName, right.moduleName),
      ),
    ),
  });
}

function hostingModuleName(origin: PackageExportSnapshot, sourcePath: string): string {
  const distRoot = join(origin.packageRoot, "dist");
  const relativePath = relative(distRoot, sourcePath);

  if (!isContainedPath(distRoot, sourcePath) || !relativePath.endsWith(".js"))
    throw new TypeError(
      "Workerd Hosting runtime modules must remain inside the emitted dist JavaScript closure",
    );

  const normalized = relativePath.split(sep).join("/");

  if (
    normalized
      .split("/")
      .some((segment) => segment === "" || segment === "." || segment === "..") ||
    !/^[A-Za-z0-9_@./-]+$/u.test(normalized)
  )
    throw new TypeError("Emitted Hosting module path is not a safe Workerd registration name");

  return `${WORKER_MODULE_PREFIX}hosting/${normalized}`;
}

async function resolveRelativeModule(
  origin: PackageExportSnapshot,
  importerPath: string,
  specifier: string,
): Promise<string> {
  if (specifier.includes("\\") || specifier.includes("?") || specifier.includes("#"))
    throw new TypeError(`Unsupported Workerd relative import ${JSON.stringify(specifier)}`);

  const candidate = resolve(dirname(importerPath), specifier);
  const distRoot = join(origin.packageRoot, "dist");

  if (!isContainedPath(distRoot, candidate) || !candidate.endsWith(".js"))
    throw new TypeError(
      `Workerd runtime import escapes the emitted JavaScript closure: ${specifier}`,
    );

  return resolveRegularFile(origin.packageRoot, candidate);
}

function inspectRuntimeModule(filename: string, source: string): RuntimeModuleInspection {
  const parsed = parseSync(filename, source, {
    astType: "js",
    lang: "js",
    range: true,
    sourceType: "module",
  });

  if (parsed.errors.length)
    throw new TypeError(`Emitted Workerd runtime module does not parse: ${filename}`);

  const specifiers: string[] = [];
  const exports = new Set<string>();
  const seenNodes = new WeakSet<object>();

  const visit = (value: unknown, parent?: Record<string, unknown>): void => {
    if (!value || typeof value !== "object" || seenNodes.has(value)) return;

    seenNodes.add(value);

    if (Array.isArray(value)) {
      for (const child of value) visit(child, parent);

      return;
    }

    const node = value as Record<string, unknown>;

    assertNoUntrackedLoaderAccess(node, parent, filename);

    if (
      node.type === "Identifier" &&
      HOST_ONLY_GLOBAL_NAMES.has(String(node.name)) &&
      !isNoncomputedPropertyName(node, parent)
    )
      throw new TypeError(
        `Emitted Workerd runtime module references a host-only global in ${filename}`,
      );

    if (isMemberExpression(node)) {
      const object = node.object as Record<string, unknown> | undefined;
      const property = node.property as Record<string, unknown> | undefined;

      if (
        object?.type === "Identifier" &&
        object.name === "module" &&
        (node.computed === true || property?.name === "require" || property?.name === "exports")
      )
        throw new TypeError(`Emitted Workerd runtime module uses CommonJS loading in ${filename}`);
    }

    if (
      node.type === "ImportDeclaration" ||
      node.type === "ExportAllDeclaration" ||
      node.type === "ExportNamedDeclaration"
    ) {
      const attributes = node.attributes;
      const assertions = node.assertions;

      if (
        (Array.isArray(attributes) && attributes.length > 0) ||
        (Array.isArray(assertions) && assertions.length > 0)
      )
        throw new TypeError(`Emitted Workerd runtime module uses import attributes in ${filename}`);

      const sourceNode = node.source as { value?: unknown } | undefined;

      if (typeof sourceNode?.value === "string") specifiers.push(sourceNode.value);
      else if (
        node.type !== "ExportNamedDeclaration" ||
        (node.source !== undefined && node.source !== null)
      )
        throw new TypeError(
          `Emitted Workerd runtime module has a nonliteral import in ${filename}`,
        );

      if (node.type === "ExportNamedDeclaration") {
        const declaration = node.declaration as Record<string, unknown> | undefined;

        if (declaration && typeof declaration === "object")
          for (const name of declarationExportNames(declaration)) exports.add(name);

        if (Array.isArray(node.specifiers)) {
          for (const candidate of node.specifiers) {
            if (!candidate || typeof candidate !== "object") continue;

            const exported = (candidate as Record<string, unknown>).exported;
            const name = moduleIdentifierName(exported);

            if (name) exports.add(name);
          }
        }
      }
    } else if (node.type === "ImportExpression") {
      const sourceNode = node.source as { value?: unknown } | undefined;

      if (
        typeof sourceNode?.value !== "string" ||
        (node.options !== undefined && node.options !== null) ||
        (Array.isArray(node.attributes) && node.attributes.length > 0)
      )
        throw new TypeError(
          `Emitted Workerd runtime module has a nonliteral dynamic import in ${filename}`,
        );

      specifiers.push(sourceNode.value);
    }

    if (node.type === "ExportDefaultDeclaration") exports.add("default");

    for (const child of Object.values(node)) visit(child, node);
  };

  visit(parsed.program.body);

  return Object.freeze({
    specifiers: Object.freeze(specifiers),
    exports: Object.freeze([...exports]),
  });
}

function inspectApplicationModule(filename: string, source: string): ApplicationModuleInspection {
  const parsed = parseSync(filename, source, {
    astType: "js",
    lang: "js",
    range: true,
    sourceType: "module",
  });

  if (parsed.errors.length)
    throw new TypeError(`Emitted Workerd application module does not parse: ${filename}`);

  const specifiers: string[] = [];
  const exports = new Set<string>();
  const seenNodes = new WeakSet<object>();

  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object" || seenNodes.has(value)) return;

    seenNodes.add(value);

    if (Array.isArray(value)) {
      for (const child of value) visit(child);

      return;
    }

    const node = value as Record<string, unknown>;

    if (
      node.type === "ImportDeclaration" ||
      node.type === "ExportAllDeclaration" ||
      node.type === "ExportNamedDeclaration"
    ) {
      const attributes = node.attributes;
      const assertions = node.assertions;

      if (
        (Array.isArray(attributes) && attributes.length > 0) ||
        (Array.isArray(assertions) && assertions.length > 0)
      )
        throw new TypeError(
          `Emitted Workerd application module uses import attributes in ${filename}`,
        );

      const sourceNode = node.source as { value?: unknown } | undefined;

      if (typeof sourceNode?.value === "string") specifiers.push(sourceNode.value);
      else if (
        node.type !== "ExportNamedDeclaration" ||
        (node.source !== undefined && node.source !== null)
      )
        throw new TypeError(
          `Emitted Workerd application module has a nonliteral import in ${filename}`,
        );

      if (node.type === "ExportNamedDeclaration") {
        const declaration = node.declaration as Record<string, unknown> | undefined;

        if (declaration)
          for (const name of applicationDeclarationExportNames(declaration)) exports.add(name);

        if (Array.isArray(node.specifiers)) {
          for (const candidate of node.specifiers) {
            if (!candidate || typeof candidate !== "object") continue;

            const name = moduleIdentifierName((candidate as Record<string, unknown>).exported);

            if (name) exports.add(name);
          }
        }
      } else if (node.type === "ExportAllDeclaration") {
        const name = moduleIdentifierName(node.exported);

        if (name) exports.add(name);
      }
    } else if (node.type === "ImportExpression") {
      const sourceNode = node.source as { value?: unknown } | undefined;

      if (typeof sourceNode?.value !== "string")
        throw new TypeError(
          `Emitted Workerd application module has a nonliteral dynamic import in ${filename}`,
        );

      if (
        (node.options !== undefined && node.options !== null) ||
        (Array.isArray(node.attributes) && node.attributes.length > 0)
      )
        throw new TypeError(
          `Emitted Workerd application module uses dynamic import options in ${filename}`,
        );

      specifiers.push(sourceNode.value);
    }

    if (node.type === "ExportDefaultDeclaration") exports.add("default");

    for (const child of Object.values(node)) visit(child);
  };

  visit(parsed.program.body);

  return Object.freeze({
    specifiers: Object.freeze(specifiers),
    exports: Object.freeze([...exports]),
  });
}

function applicationDeclarationExportNames(
  declaration: Record<string, unknown>,
): readonly string[] {
  if (declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") {
    const name = moduleIdentifierName(declaration.id);

    return name ? [name] : [];
  }

  if (declaration.type !== "VariableDeclaration" || !Array.isArray(declaration.declarations))
    return [];

  return declaration.declarations.flatMap((item) => {
    if (!item || typeof item !== "object") return [];

    return applicationBindingNames((item as Record<string, unknown>).id);
  });
}

function applicationBindingNames(value: unknown): readonly string[] {
  if (!value || typeof value !== "object") return [];

  const node = value as Record<string, unknown>;

  if (node.type === "Identifier" && typeof node.name === "string") return [node.name];

  if (node.type === "RestElement") return applicationBindingNames(node.argument);

  if (node.type === "AssignmentPattern") return applicationBindingNames(node.left);

  if (node.type === "ArrayPattern" && Array.isArray(node.elements))
    return node.elements.flatMap(applicationBindingNames);

  if (node.type === "ObjectPattern" && Array.isArray(node.properties))
    return node.properties.flatMap((property) => {
      if (!property || typeof property !== "object") return [];

      const item = property as Record<string, unknown>;

      return item.type === "RestElement"
        ? applicationBindingNames(item.argument)
        : applicationBindingNames(item.value);
    });

  return [];
}

function declarationExportNames(declaration: Record<string, unknown>): readonly string[] {
  if (declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") {
    const name = moduleIdentifierName(declaration.id);

    return name ? [name] : [];
  }

  if (declaration.type !== "VariableDeclaration" || !Array.isArray(declaration.declarations))
    return [];

  return declaration.declarations.flatMap((item) => {
    if (!item || typeof item !== "object") return [];

    const name = moduleIdentifierName((item as Record<string, unknown>).id);

    return name ? [name] : [];
  });
}

function moduleIdentifierName(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;

  const node = value as Record<string, unknown>;

  if (typeof node.name === "string") return node.name;

  if (typeof node.value === "string") return node.value;

  return undefined;
}

function assertNoUntrackedLoaderAccess(
  node: Record<string, unknown>,
  parent: Record<string, unknown> | undefined,
  filename: string,
): void {
  if (node.type === "MetaProperty") {
    const meta = node.meta as Record<string, unknown> | undefined;
    const property = node.property as Record<string, unknown> | undefined;

    if (meta?.name === "import" && property?.name === "meta")
      throw new TypeError(`Emitted Workerd runtime module uses import.meta in ${filename}`);
  }

  if (node.type === "Identifier") {
    const name = node.name;

    if (
      [
        "eval",
        "Function",
        "AsyncFunction",
        "GeneratorFunction",
        "AsyncGeneratorFunction",
        "importScripts",
        "Worker",
        "SharedWorker",
      ].includes(String(name)) &&
      !isNoncomputedPropertyName(node, parent)
    )
      throw new TypeError(
        `Emitted Workerd runtime module can create or load untracked code in ${filename}`,
      );

    if (
      ["globalThis", "self", "window"].includes(String(name)) &&
      !isNoncomputedPropertyName(node, parent)
    ) {
      const isStaticGlobalObject = isMemberExpression(parent) && parent.object === node;

      if (!isStaticGlobalObject)
        throw new TypeError(
          `Emitted Workerd runtime module escapes the fixed global namespace in ${filename}`,
        );
    }
  }

  if (isMemberExpression(node)) {
    const property = node.property as Record<string, unknown> | undefined;
    const namespaceRoot = globalNamespaceRoot(node.object);
    const globalRoot = globalObjectRoot(node.object);
    const propertyName =
      node.computed === true
        ? literalString(property)
        : typeof property?.name === "string"
          ? property.name
          : undefined;

    if (
      namespaceRoot !== undefined &&
      propertyName !== undefined &&
      HOST_ONLY_GLOBAL_NAMES.has(propertyName)
    )
      throw new TypeError(
        `Emitted Workerd runtime module references a host-only global in ${filename}`,
      );

    if (
      globalRoot !== undefined &&
      ((propertyName !== undefined &&
        [
          "eval",
          "Function",
          "AsyncFunction",
          "GeneratorFunction",
          "AsyncGeneratorFunction",
          "importScripts",
          "Worker",
          "SharedWorker",
        ].includes(propertyName)) ||
        (node.computed === true && propertyName === undefined))
    )
      throw new TypeError(
        `Emitted Workerd runtime module has a dynamic global loader lookup in ${filename}`,
      );

    if (propertyName === "constructor")
      throw new TypeError(
        `Emitted Workerd runtime module can construct untracked code in ${filename}`,
      );

    if (
      globalRoot !== undefined &&
      ["globalThis", "self", "window"].includes(String(propertyName)) &&
      !(isMemberExpression(parent) && parent.object === node)
    )
      throw new TypeError(
        `Emitted Workerd runtime module aliases the global namespace in ${filename}`,
      );
  }
}

function isMemberExpression(
  node: Record<string, unknown> | undefined,
): node is Record<string, unknown> {
  return node?.type === "MemberExpression" || node?.type === "OptionalMemberExpression";
}

function isNoncomputedPropertyName(
  node: Record<string, unknown>,
  parent: Record<string, unknown> | undefined,
): boolean {
  return (
    (isMemberExpression(parent) && parent.property === node && parent.computed !== true) ||
    ((parent?.type === "Property" || parent?.type === "MethodDefinition") &&
      parent.key === node &&
      parent.computed !== true)
  );
}

function globalNamespaceRoot(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;

  let node = value as Record<string, unknown>;

  while (node.type === "ChainExpression" || node.type === "ParenthesizedExpression") {
    const expression = node.expression;

    if (!expression || typeof expression !== "object") return undefined;

    node = expression as Record<string, unknown>;
  }

  if (node.type === "Identifier" && ["globalThis", "self", "window"].includes(String(node.name)))
    return String(node.name);

  if (isMemberExpression(node)) {
    const property = node.property as Record<string, unknown> | undefined;
    const propertyName =
      node.computed === true
        ? literalString(property)
        : typeof property?.name === "string"
          ? property.name
          : undefined;

    if (["globalThis", "self", "window"].includes(String(propertyName)))
      return globalNamespaceRoot(node.object);
  }

  return undefined;
}

function globalObjectRoot(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;

  let node = value as Record<string, unknown>;

  while (node.type === "ChainExpression" || node.type === "ParenthesizedExpression") {
    const expression = node.expression;

    if (!expression || typeof expression !== "object") return undefined;

    node = expression as Record<string, unknown>;
  }

  if (node.type === "Identifier" && ["globalThis", "self", "window"].includes(String(node.name)))
    return String(node.name);

  if (isMemberExpression(node)) return globalObjectRoot(node.object);

  return undefined;
}

function literalString(value: Record<string, unknown> | undefined): string | undefined {
  return (value?.type === "Literal" || value?.type === "StringLiteral") &&
    typeof value.value === "string"
    ? value.value
    : undefined;
}

async function readPackageExport(
  specifier: string,
  packageName: string,
  exportKey: string,
): Promise<PackageExportSnapshot> {
  const resolvedSpecifier = import.meta.resolve(specifier);
  const resolvedUrl = new URL(resolvedSpecifier);

  if (resolvedUrl.protocol !== "file:" || resolvedUrl.search || resolvedUrl.hash)
    throw new TypeError(`Selected package export is not a local JavaScript file: ${specifier}`);

  const resolvedPath = await realpath(fileURLToPath(resolvedUrl));
  const located = await findPackageRoot(resolvedPath, packageName);
  const manifestPath = join(located.packageRoot, "package.json");
  const manifestBytes = await readRegularFile(located.packageRoot, manifestPath);
  const manifestSource = decodeExactUtf8(manifestBytes, manifestPath);
  const manifest = parseJsonRecord(manifestSource, manifestPath);

  if (manifest.name !== packageName)
    throw new TypeError(`Selected package manifest has the wrong name: ${packageName}`);

  const expectedTarget =
    specifier === WORKER_RUNTIME_SPECIFIER ? WORKER_RUNTIME_TARGET : GENERATED_ASSETS_TARGET;
  const target = readImportDefaultExport(manifest, exportKey, specifier, expectedTarget);
  const entryPath = await resolveExportTarget(located.packageRoot, target);

  if (!samePath(entryPath, resolvedPath))
    throw new TypeError(
      `Selected package export does not match its import/default target: ${specifier}`,
    );

  return Object.freeze({
    specifier,
    packageName,
    exportKey,
    packageRoot: located.packageRoot,
    manifestPath,
    manifestBytes,
    target,
    entryPath,
  });
}

async function findPackageRoot(
  entryPath: string,
  expectedName: string,
): Promise<{ readonly packageRoot: string }> {
  let directory = dirname(entryPath);

  while (true) {
    const manifestPath = join(directory, "package.json");
    const stat = await lstat(manifestPath, { bigint: true }).catch((error: unknown) => {
      if (isMissingFile(error)) return undefined;

      throw error;
    });

    if (stat) {
      if (!stat.isFile() || stat.isSymbolicLink())
        throw new TypeError(`Selected package manifest is not a regular file: ${manifestPath}`);

      const manifestBytes = Uint8Array.from(await readFile(manifestPath));
      const manifest = parseJsonRecord(decodeExactUtf8(manifestBytes, manifestPath), manifestPath);

      if (manifest.name === expectedName) {
        const packageRoot = await realpath(directory);

        return Object.freeze({ packageRoot });
      }
    }

    const parent = dirname(directory);

    if (samePath(parent, directory)) break;

    directory = parent;
  }

  throw new TypeError(`Unable to locate the installed package root for ${expectedName}`);
}

function readImportDefaultExport(
  manifest: Record<string, unknown>,
  exportKey: string,
  specifier: string,
  expectedTarget: string,
): string {
  const exports = manifest.exports;

  if (!isRecord(exports)) throw new TypeError(`Selected package has no export map: ${specifier}`);

  const selected = exports[exportKey];

  if (!isRecord(selected))
    throw new TypeError(`Selected package export is not a condition map: ${specifier}`);

  if (Object.keys(selected).some((key) => !["types", "import", "default"].includes(key)))
    throw new TypeError(`Selected package export has unsupported conditions: ${specifier}`);

  const importTarget = selected.import;
  const defaultTarget = selected.default;

  if (typeof importTarget !== "string" || importTarget !== defaultTarget)
    throw new TypeError(
      `Selected package import and default targets must be identical: ${specifier}`,
    );

  if (importTarget !== expectedTarget)
    throw new TypeError(`Selected package export target changed: ${specifier}`);

  return importTarget;
}

async function resolveExportTarget(packageRoot: string, target: string): Promise<string> {
  if (!target.startsWith("./"))
    throw new TypeError("Selected package export target must be package-relative");

  const segments = target.slice(2).split("/");

  if (
    segments.length === 0 ||
    segments.some((segment) => segment.length === 0 || segment === "." || segment === "..") ||
    target.includes("\\")
  )
    throw new TypeError("Selected package export target is not a canonical relative path");

  const targetPath = join(packageRoot, ...segments);

  return resolveRegularFile(packageRoot, targetPath);
}

async function verifyPackageOrigins(
  origins: readonly PackageExportSnapshot[],
  runtimeSources: readonly RuntimeModuleSource[],
): Promise<void> {
  for (const origin of origins) {
    const current = await readPackageExport(origin.specifier, origin.packageName, origin.exportKey);

    if (
      !samePath(current.packageRoot, origin.packageRoot) ||
      !samePath(current.manifestPath, origin.manifestPath) ||
      !samePath(current.entryPath, origin.entryPath) ||
      current.target !== origin.target ||
      !bytesEqual(current.manifestBytes, origin.manifestBytes)
    )
      throw new TypeError(
        `Installed Workerd runtime origin changed after packaging: ${origin.specifier}`,
      );
  }

  for (const module of runtimeSources) {
    const bytes = await readRegularFile(module.packageRoot, module.sourcePath);

    if (sha256(bytes) !== module.digest || !bytesEqual(bytes, module.bytes))
      throw new TypeError(
        `Installed Workerd runtime source changed after packaging: ${module.sourcePath}`,
      );
  }
}

async function verifyStagedPackage(state: PackageState): Promise<void> {
  await assertDirectoryIdentity(
    state.parentDirectory,
    state.parentIdentity,
    "Workerd staging parent",
  );
  await assertDirectoryIdentity(
    state.directory,
    state.directoryIdentity,
    "Workerd staging directory",
  );

  if (!isContainedPath(state.parentDirectory, state.directory))
    throw new TypeError("Workerd package staging directory escaped its owner");

  const rootEntries = await readdir(state.directory, { withFileTypes: true });
  const rootNames = rootEntries.map((entry) => entry.name).sort();

  if (
    rootNames.length !== 2 ||
    rootNames[0] !== "modules" ||
    rootNames[1] !== CONFIG_FILENAME ||
    rootEntries.some((entry) => entry.isSymbolicLink())
  )
    throw new TypeError("Workerd package staging directory contains unexpected entries");

  const moduleDirectory = join(state.directory, "modules");

  await assertDirectoryWithin(state.directory, moduleDirectory, "Workerd module directory");

  const moduleEntries = await readdir(moduleDirectory, { withFileTypes: true });
  const expectedNames = state.modules
    .map((module) => relative(moduleDirectory, join(state.directory, module.relativePath)))
    .sort();
  const actualNames = moduleEntries.map((entry) => entry.name).sort();

  if (
    expectedNames.length !== actualNames.length ||
    expectedNames.some((name, index) => name !== actualNames[index]) ||
    moduleEntries.some((entry) => entry.isSymbolicLink() || !entry.isFile())
  )
    throw new TypeError("Workerd module registrations do not match staged files");

  const actualConfig = await readRegularFile(
    state.directory,
    join(state.directory, CONFIG_FILENAME),
  );

  if (!bytesEqual(actualConfig, state.configBytes))
    throw new TypeError("Workerd config changed after package generation");

  for (const module of state.modules) {
    const sourcePath = join(state.directory, module.relativePath);
    const bytes = await readRegularFile(state.directory, sourcePath);

    if (!bytesEqual(bytes, module.bytes))
      throw new TypeError(`Workerd registered module bytes changed: ${module.moduleName}`);
  }
}

async function writeFreshFile(path: string, bytes: Uint8Array): Promise<void> {
  await writeFile(path, bytes, { flag: "wx" });

  const stat = await lstat(path, { bigint: true });

  if (!stat.isFile() || stat.isSymbolicLink())
    throw new TypeError(`Workerd package output is not a regular file: ${path}`);
}

async function removeOwnedDirectory(state: OwnedDirectoryState): Promise<void> {
  await assertDirectoryIdentity(
    state.parentDirectory,
    state.parentIdentity,
    "Workerd staging parent",
  );
  await assertDirectoryIdentity(
    state.directory,
    state.directoryIdentity,
    "owned Workerd staging directory",
  );

  if (!isContainedPath(state.parentDirectory, state.directory))
    throw new TypeError("Refusing to remove a Workerd directory outside its staging parent");

  await rm(state.directory, { recursive: true, force: false });
}

async function resolveExistingDirectory(path: string, label: string): Promise<string> {
  if (!isAbsolute(path)) throw new TypeError(`${label} must be absolute`);

  const absolute = resolve(path);
  const root = parse(absolute).root;
  let current = root;

  for (const segment of absolute.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, segment);

    const stat = await lstat(current, { bigint: true });

    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new TypeError(`${label} cannot contain symbolic links or non-directory components`);
  }

  const canonical = await realpath(absolute);

  if (!samePath(canonical, absolute))
    throw new TypeError(`${label} must resolve without symbolic links`);

  return canonical;
}

async function resolveRegularFile(root: string, path: string): Promise<string> {
  const candidate = resolve(path);

  if (!isContainedPath(root, candidate))
    throw new TypeError("Workerd runtime file escaped its package root");

  const relativePath = relative(root, candidate);
  let current = root;
  const segments = relativePath.split(sep).filter(Boolean);

  if (segments.length === 0) throw new TypeError("Workerd runtime file path must name a file");

  for (let index = 0; index < segments.length; index++) {
    current = join(current, segments[index]!);

    const stat = await lstat(current, { bigint: true });

    if (stat.isSymbolicLink() || (index < segments.length - 1 && !stat.isDirectory()))
      throw new TypeError(`Workerd runtime path contains a link or non-directory: ${current}`);

    if (index === segments.length - 1 && !stat.isFile())
      throw new TypeError(`Workerd runtime source is not a regular file: ${current}`);
  }

  const canonical = await realpath(candidate);

  if (!isContainedPath(root, canonical))
    throw new TypeError("Workerd runtime real path escaped its package root");

  return canonical;
}

async function readRegularFile(root: string, path: string): Promise<Uint8Array> {
  const canonical = await resolveRegularFile(root, path);
  const before = await lstat(canonical, { bigint: true });
  const bytes = Uint8Array.from(await readFile(canonical));
  const after = await lstat(canonical, { bigint: true });

  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    !after.isFile() ||
    after.isSymbolicLink() ||
    !sameIdentity(identityOf(before), identityOf(after))
  )
    throw new TypeError(`File changed while reading Workerd package bytes: ${canonical}`);

  return bytes;
}

async function assertDirectoryWithin(root: string, path: string, label: string): Promise<void> {
  const canonical = await resolveDirectoryWithin(root, path);
  const stat = await lstat(canonical, { bigint: true });

  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new TypeError(`${label} is not a regular directory`);
}

async function resolveDirectoryWithin(root: string, path: string): Promise<string> {
  const candidate = resolve(path);

  if (!isContainedPath(root, candidate)) throw new TypeError("Workerd directory escaped its owner");

  const relativePath = relative(root, candidate);
  let current = root;

  for (const segment of relativePath.split(sep).filter(Boolean)) {
    current = join(current, segment);

    const stat = await lstat(current, { bigint: true });

    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new TypeError(`Workerd directory contains a link or non-directory: ${current}`);
  }

  const canonical = await realpath(candidate);

  if (!isContainedPath(root, canonical))
    throw new TypeError("Workerd directory real path escaped its owner");

  return canonical;
}

async function readDirectoryIdentity(path: string, label: string): Promise<FileIdentity> {
  const stat = await lstat(path, { bigint: true });

  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new TypeError(`${label} is not a regular directory`);

  return identityOf(stat);
}

async function assertDirectoryIdentity(
  path: string,
  expected: FileIdentity,
  label: string,
): Promise<void> {
  const canonical = await realpath(path);
  const stat = await lstat(path, { bigint: true });

  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    !samePath(canonical, path) ||
    !sameIdentity(identityOf(stat), expected)
  )
    throw new TypeError(`${label} changed identity or became a link`);
}

function identityOf(stat: { readonly dev: bigint; readonly ino: bigint }): FileIdentity {
  return Object.freeze({ device: stat.dev, inode: stat.ino });
}

function sameIdentity(left: FileIdentity, right: FileIdentity): boolean {
  return left.device === right.device && left.inode === right.inode;
}

function isContainedPath(root: string, candidate: string): boolean {
  const path = relative(root, candidate);

  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

function samePath(left: string, right: string): boolean {
  const leftFromRight = relative(resolve(left), resolve(right));
  const rightFromLeft = relative(resolve(right), resolve(left));

  return leftFromRight === "" && rightFromLeft === "";
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function parseJsonRecord(source: string, label: string): Record<string, unknown> {
  const value: unknown = JSON.parse(source);

  if (!isRecord(value)) throw new TypeError(`${label} must contain a JSON object`);

  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeExactUtf8(bytes: Uint8Array, label: string): string {
  const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);

  if (!bytesEqual(encodeUtf8(source), bytes))
    throw new TypeError(`Workerd source does not round-trip as exact UTF-8: ${label}`);

  return source;
}

function encodeUtf8(source: string): Uint8Array {
  return new TextEncoder().encode(source);
}

function sha256(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  return left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);
}

function isMissingFile(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}
