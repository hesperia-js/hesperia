import type { ApplicationHost } from "@hesperia/hosting";
import { randomUUID } from "node:crypto";
import { writeSync, type BigIntStats } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  type BrowserControlV3,
  type CapturedBrowserBuild,
  type CapturedBuild,
  type CapturedPublicBuild,
  type CapturedProductionTargetV1,
  type CapturedServerBuild,
  type HostSelection,
  type HostingPublicFileRecord,
  type HostingRecordV1,
  type HostingRecordV2,
  type PersistedTargetedBuildV3,
  type PersistedTargetedDeploymentV4,
  type ServerControlV3,
  type TargetedCapturedBuild,
  type TargetedDeploymentCapturedBuildV4,
  type TargetedStaticCapturedBuildV1,
} from "@hesperia/hosting";
import { promisify } from "node:util";
import { brotliCompress, constants } from "node:zlib";
import type { ResolvedStaticInstanceV1 } from "./static-instances.ts";
import {
  createBrowserArtifacts,
  encodeTargetedControlRecord,
  createHostForDeployment,
  readBrowserStaticRouting,
  resolveCapturedDeployment,
  readCompletedBuildDirectory,
  readDevelopmentBuildRecord,
  readManagedBuildRecord,
  readRetainedManagedCapture,
  snapshotHostSelection,
  type DeploymentOriginV1,
  type ResolvedDeployment,
  type ManagedBuildCapture,
  type BrowserStaticRoutingV1,
  BROWSER_STATIC_ROUTING_ASSET,
  BROWSER_MODULE_PRELOADS_ASSET,
  readBrowserModulePreloads,
  classifyBrowserStaticPath,
  snapshotTargetedControl,
  validateTargetedCapturedBuild,
  validateTargetedStaticCapturedBuild,
} from "@hesperia/hosting/internal";

// Only disk storage changes. Larger inputs retain the existing representation.
const compressedEvidenceName = "closure-evidence.v1.json.br";
const maxEvidenceBytes = 1024 * 1024 * 1024;
const compressEvidence = promisify(brotliCompress);
const controlPath = "/hesperia-build.json";
const captureIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;

type ServerBuildStep =
  | "sources"
  | "discovery"
  | "guards"
  | "final-configured"
  | "validation"
  | "replace"
  | "artifacts";

type ServerBuildPhase = `${ServerBuildStep}-${"entered" | "returned"}` | "publication-acquired";

export function serverBuildObserver(binding: CapturedProductionTargetV1) {
  if (
    binding.descriptorIdentity !== "hesperia.target/bun-elysia/1" ||
    binding.declaration.version !== 1 ||
    binding.declaration.runtime !== "bun" ||
    binding.declaration.profile !== "elysia"
  )
    return;

  try {
    const key = Symbol.for("hesperia.tooling.server-build.v1");
    const flag = Object.getOwnPropertyDescriptor(process, key);

    if (!flag || flag.enumerable || flag.writable || !Object.hasOwn(flag, "value")) return;

    const value: unknown = flag.value;

    if (value !== "complete" && value !== "progressive") return;

    let remaining = 7;

    return (phase: ServerBuildPhase) => {
      if (remaining === 0) return;

      remaining--;

      try {
        writeSync(2, `HESPERIA_SERVER_BUILD_V1 ${value} ${phase}\n`);
      } catch {
        // Preserve the build if stderr is unavailable.
      }
    };
  } catch {
    return;
  }
}

type StaticPublicationCapture = {
  readonly kind: "static";
  readonly captured: TargetedStaticCapturedBuildV1;
};

type TargetedPublicationCapture = {
  readonly kind: "targeted";
  readonly captured: TargetedCapturedBuild;
};

type VerifiedPublicationCapture = StaticPublicationCapture | TargetedPublicationCapture;

type TargetedBrowserV1Capture = Extract<
  TargetedCapturedBuild,
  {
    readonly control: BrowserControlV3<HostingRecordV1>;
    readonly inventory: CapturedBrowserBuild;
  }
>;

type TargetedBrowserV2Capture = Extract<
  TargetedCapturedBuild,
  {
    readonly control: BrowserControlV3<HostingRecordV2>;
    readonly inventory: CapturedPublicBuild;
  }
>;

type TargetedServerV3Capture = Extract<
  TargetedCapturedBuild,
  {
    readonly control: ServerControlV3;
    readonly inventory: CapturedServerBuild;
  }
>;

function isTargetedBrowserV1Capture(
  captured: TargetedCapturedBuild,
): captured is TargetedBrowserV1Capture {
  return (
    captured.control.kind === "browser" &&
    captured.control.hosting.version === 1 &&
    captured.inventory.hosting.version === 1 &&
    !("publicFiles" in captured.inventory) &&
    !("serverFiles" in captured.inventory)
  );
}

function isTargetedBrowserV2Capture(
  captured: TargetedCapturedBuild,
): captured is TargetedBrowserV2Capture {
  return (
    captured.control.kind === "browser" &&
    captured.control.hosting.version === 2 &&
    captured.inventory.hosting.version === 2 &&
    "publicFiles" in captured.inventory &&
    !("serverFiles" in captured.inventory)
  );
}

function isTargetedServerV3Capture(
  captured: TargetedCapturedBuild,
): captured is TargetedServerV3Capture {
  return (
    captured.control.kind === "server" &&
    captured.control.hosting.version === 3 &&
    captured.inventory.hosting.version === 3 &&
    "publicFiles" in captured.inventory &&
    "serverFiles" in captured.inventory
  );
}

function resolvePublicationDeployment(
  inventory: CapturedBuild | CapturedServerBuild,
  selected: HostSelection | undefined,
  inherited: ResolvedDeployment | undefined,
  previousOrigin: DeploymentOriginV1 | undefined,
): { deployment: ResolvedDeployment; deploymentOrigin: DeploymentOriginV1 } {
  const configuredMount = inventory.hosting.standaloneMountURL;
  const mount =
    selected?.mountURL !== undefined
      ? "explicit"
      : inherited
        ? (previousOrigin?.mount ?? "unknown")
        : "configuration";
  const inheritedAssetRoot = inherited
    ? (previousOrigin?.generatedAssetRoot ?? "unknown")
    : "default";
  const generatedAssetRoot =
    selected?.generatedAssets !== undefined ||
    (selected?.mountURL !== undefined && inherited && inheritedAssetRoot === "default")
      ? "explicit"
      : inheritedAssetRoot;
  const deploymentOrigin = { mount, generatedAssetRoot } satisfies DeploymentOriginV1;

  if (!inherited || mount !== "configuration" || inherited.mountPathname === configuredMount)
    return {
      deployment: resolveCapturedDeployment(inventory, selected, inherited),
      deploymentOrigin,
    };

  const generatedAssets =
    selected?.generatedAssets ??
    (generatedAssetRoot === "default"
      ? { moduleCredentials: inherited.generatedAssets.moduleCredentials }
      : undefined);

  return {
    deployment: resolveCapturedDeployment(
      inventory,
      {
        ...selected,
        mountURL: configuredMount,
        ...(generatedAssets ? { generatedAssets } : {}),
      },
      inherited,
    ),
    deploymentOrigin,
  };
}

type RetainedManagedBuild = ManagedBuildCapture;

interface ObservedPublication {
  readonly source: string;
  readonly assetDirectory: string;
  readonly deployment?: ResolvedDeployment;
  readonly deploymentOrigin?: DeploymentOriginV1;
  readonly managed?: RetainedManagedBuild;
}

/** The validated prior publication and exclusive ownership of its replacement. @internal */
export interface BuildPublication {
  /** Absolute, real completed-build directory. */
  readonly output: string;
  /** Validated managed inventories from previously published captures. */
  readonly history: readonly RetainedManagedBuild[];
  /** Prior validated asset directory, relative to the completed-build directory. */
  readonly previousDirectory?: string;
  /** Prior validated V4 deployment, inherited unless the caller replaces generated settings. */
  readonly deployment?: ResolvedDeployment;
  /** Prior recorded origin, absent for older V4 records. */
  readonly deploymentOrigin?: DeploymentOriginV1;
  /** Capture IDs whose published assets cannot be removed by staging cleanup. */
  readonly retainedCaptureIds: ReadonlySet<string>;
  /**
   * Archive the observed production record, then replace its pointer with owned staging.
   * @param temporary - Absolute owned temporary record path in the completed-build directory.
   * @returns Completion after the pointer has been replaced.
   * @throws Through rejection for changed publication, archival or replacement failure.
   */
  replace(temporary: string): Promise<void>;
}

/**
 * Admit one cooperating build writer before it observes or changes completed output.
 *
 * @param root - Project whose real build directory receives the publication.
 * @param operation - Writer that validates staging and cleans its own failed attempt.
 * @returns The writer's result after its exclusive admission has been released.
 * @throws Through rejection for existing admission, invalid history, publication or release
 * failures. An existing admission is never guessed stale or removed automatically.
 * @internal
 */
export async function withBuildPublication<T>(
  root: string,
  operation: (publication: BuildPublication) => Promise<T>,
): Promise<T> {
  const output = resolve(root, ".hesperia", "build");

  await ensureRealDirectory(dirname(output));

  await ensureRealDirectory(output);

  const lockPath = join(output, ".publication.lock");
  const token = `${randomUUID()}\n`;
  let lock: FileHandle;

  try {
    lock = await open(lockPath, "wx");
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "EEXIST")
      throw new TypeError(
        "Build publication is already admitted or a previous writer left its admission file; resolve that writer before retrying",
        { cause },
      );

    throw cause;
  }

  const failures: unknown[] = [];
  let identity: BigIntStats | undefined;
  let result: T | undefined;

  try {
    identity = await lock.stat({ bigint: true });

    await lock.writeFile(token);

    const previous = await observePublishedRecord(output);
    const history = await readRetainedManagedHistory(output);
    const previousManaged = previous?.managed;

    if (previousManaged && !history.some((item) => item.captureId === previousManaged.captureId))
      history.push(previousManaged);

    const destination = join(output, "hesperia-build.json");
    let replaced = false;

    result = await operation({
      output,
      history,
      ...(previous ? { previousDirectory: previous.assetDirectory } : {}),
      ...(previous?.deployment ? { deployment: previous.deployment } : {}),
      ...(previous?.deploymentOrigin ? { deploymentOrigin: previous.deploymentOrigin } : {}),
      retainedCaptureIds: new Set(history.map((item) => item.captureId)),
      async replace(temporary) {
        if (replaced)
          throw new TypeError("A publication admission can replace its record only once");

        if (
          dirname(temporary) !== output ||
          !/^\.hesperia-build\.[0-9a-f-]{36}\.tmp$/u.test(temporary.slice(output.length + 1))
        )
          throw new TypeError(
            "The replacement record must be owned staging in the completed-build directory",
          );

        await assertRecordDestination(temporary);

        if ((await readOptionalRecordSource(destination)) !== previous?.source)
          throw new TypeError("The published build changed outside its exclusive admission");

        if (previous?.managed)
          await archivePublishedRecord(output, previous.managed.captureId, previous.source);

        if ((await readOptionalRecordSource(destination)) !== previous?.source)
          throw new TypeError("The published build changed before replacement");

        await rename(temporary, destination);
        replaced = true;
      },
    });
  } catch (cause) {
    failures.push(cause);
  }

  try {
    const current = await lstat(lockPath, { bigint: true });

    if (
      !identity ||
      !current.isFile() ||
      current.isSymbolicLink() ||
      current.dev !== identity.dev ||
      current.ino !== identity.ino ||
      (await readFile(lockPath, "utf8")) !== token
    )
      throw new TypeError("Publication admission ownership changed; its path was retained");

    await rm(lockPath);
  } catch (cause) {
    failures.push(cause);
  }

  try {
    await lock.close();
  } catch (cause) {
    failures.push(cause);
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1)
    throw new AggregateError(failures, "Build publication and admission release failed");

  return result!;
}

/**
 * Publish one targeted production build after capturing its control and byte inventories.
 *
 * Required fields, map entries and control data are captured before the first byte await.
 * The control Blob must be the canonical encoding of the typed control. Publication writes
 * an isolated capture and atomically replaces the completed record only after validation.
 * Failed attempts remove only their own staging; previous published captures are retained.
 *
 * @param root - Project whose `.hesperia/build` directory receives the completed capture.
 * @param build - Untrusted selected production prepared-build variant, including its control Blob.
 * @param selection - Optional Hosting deployment selection for deployment-bearing V4 records.
 * The distinct static V3 record keeps its captured mount and has no deployment binding.
 * @returns The absolute build directory after the completed record is replaced.
 * @throws {TypeError} Through rejection for malformed, untargeted, crossed or unchecked inputs.
 * Byte and filesystem failures retain their cause; cleanup failures aggregate with the original.
 * This artifact writer does not establish renderer, source-provenance or profile availability.
 */
export async function publishTargetedBuild(
  root: string,
  build: unknown,
  selection?: HostSelection,
  writeCloudflarePackage?: (
    capture: TargetedDeploymentCapturedBuildV4,
    captureDirectory: string,
  ) => Promise<void>,
): Promise<string> {
  const selected = snapshotHostSelection(selection);
  const fields = preparedFields(build);

  if (!fields.has("buildKind") || !fields.has("control"))
    throw new TypeError(
      "missing-production-target: Publication requires a targeted prepared build; rebuild with an explicit production target",
    );

  const buildKind = fields.get("buildKind");
  const control = snapshotTargetedControl(fields.get("control"));
  const staticBuild = buildKind === "production-static-v1";
  const expectedVersion =
    staticBuild || buildKind === "production-browser-v1"
      ? 1
      : buildKind === "production-browser-v2"
        ? 2
        : buildKind === "production-server-v3"
          ? 3
          : undefined;
  const expectedKind = staticBuild ? "static" : expectedVersion === 3 ? "server" : "browser";

  if (
    expectedVersion === undefined ||
    control.hosting.version !== expectedVersion ||
    control.kind !== expectedKind
  )
    throw new TypeError("Prepared build kind does not match its typed control");

  if (control.kind === "browser" && control.resolution.mode !== "production")
    throw new TypeError("Production publication requires production browser resolution");

  const hasPublic = fields.has("publicFiles");
  const hasServer = fields.has("serverFiles");
  const hasStatic = fields.has("staticFiles");

  if (
    hasPublic !== (expectedVersion !== 1 || staticBuild) ||
    hasServer !== (expectedVersion === 3 || staticBuild) ||
    hasStatic !== staticBuild
  )
    throw new TypeError("Prepared build maps do not match its targeted variant");

  if (!Array.isArray(fields.get("sources")))
    throw new TypeError("Prepared build sources must be an array");

  assertCheckedDiagnostics(fields.get("diagnostics"));

  const files = snapshotPreparedMap(fields.get("files"), "files");
  const record = files.get(controlPath);

  if (!record) throw new TypeError("Prepared build has no completed control Blob");

  const managed = new Map<string, Blob>();

  for (const [path, blob] of files) {
    if (path === controlPath) continue;

    if (!path.startsWith("/assets/"))
      throw new TypeError(`Prepared build contains an undeclared artifact: ${path}`);

    managed.set(path, blob);
  }

  const inventory = {
    hosting: fields.get("hosting"),
    files: managed,
    ...(hasPublic
      ? { publicFiles: snapshotPreparedMap(fields.get("publicFiles"), "publicFiles") }
      : {}),
    ...(hasServer
      ? { serverFiles: snapshotPreparedMap(fields.get("serverFiles"), "serverFiles") }
      : {}),
    ...(hasStatic
      ? { staticFiles: snapshotPreparedMap(fields.get("staticFiles"), "staticFiles") }
      : {}),
  };
  const source = encodeTargetedControlRecord(control);
  const expectedBytes = new TextEncoder().encode(source);
  const tagStatic = (captured: TargetedStaticCapturedBuildV1): StaticPublicationCapture => ({
    kind: "static",
    captured,
  });
  const tagTargeted = (captured: TargetedCapturedBuild): TargetedPublicationCapture => ({
    kind: "targeted",
    captured,
  });
  const reportServerBuild =
    control.kind === "server" ? serverBuildObserver(control.productionTarget) : undefined;

  reportServerBuild?.("validation-entered");

  const verification: Promise<VerifiedPublicationCapture> =
    control.kind === "static"
      ? validateTargetedStaticCapturedBuild({ control, inventory }).then(tagStatic)
      : validateTargetedCapturedBuild({ control, inventory }).then(tagTargeted);
  const controlVerification = (async () => {
    const bytes = new Uint8Array(await record.arrayBuffer());

    if (
      bytes.length !== expectedBytes.length ||
      bytes.some((byte, index) => byte !== expectedBytes[index])
    )
      throw new TypeError("Prepared control Blob does not match its typed canonical control");
  })();
  const [captured] = await Promise.all([verification, controlVerification]);

  reportServerBuild?.("validation-returned");
  const browserStaticInventory: CapturedBuild | undefined =
    captured.kind === "targeted" &&
    captured.captured.control.productionTarget.descriptorIdentity ===
      "hesperia.target/browser-static/1" &&
    !("serverFiles" in captured.captured.inventory)
      ? captured.captured.inventory
      : undefined;

  if (!browserStaticInventory && selected?.applicationOrigin !== undefined)
    throw new TypeError("Application origin requires a browser deployment");

  return withBuildPublication(root, async (publication) => {
    reportServerBuild?.("publication-acquired");

    const { output } = publication;
    let deployment: ResolvedDeployment | undefined;
    let deploymentOrigin: DeploymentOriginV1 | undefined;
    let browserFiles: Map<string, Blob> | undefined;

    if (captured.kind === "targeted") {
      const ordinary = captured.captured;
      const previous = publication.deployment;
      const inherited =
        !browserStaticInventory && previous?.version === 2
          ? Object.freeze({
              version: 1 as const,
              mountPathname: previous.mountPathname,
              generatedAssets: previous.generatedAssets,
            })
          : previous;

      ({ deployment, deploymentOrigin } = resolvePublicationDeployment(
        ordinary.inventory,
        selected,
        inherited,
        publication.deploymentOrigin,
      ));
      browserFiles = browserStaticInventory
        ? await browserStaticFiles(browserStaticInventory, deployment, publication.history)
        : undefined;
    }

    if (browserFiles && captured.kind === "targeted")
      includeRetainedStaticFiles(
        browserFiles,
        captured.captured.inventory.files,
        publication.history,
      );

    const captures = join(output, ".captures");

    await ensureRealDirectory(captures);

    const destination = join(output, "hesperia-build.json");

    await assertRecordDestination(destination);

    const captureId = randomUUID();
    const capture = containedDestination(captures, captureId);
    const assetRoot = join(capture, "assets");
    const publicRoot = join(capture, "public");
    const serverRoot = join(capture, "server");
    const staticRoot = join(capture, "static");
    const temporary = containedDestination(output, `.hesperia-build.${randomUUID()}.tmp`);
    let captureCreated = false;
    let temporaryCreated = false;
    let temporaryHandle: FileHandle | undefined;

    try {
      reportServerBuild?.("artifacts-entered");
      await mkdir(capture);
      captureCreated = true;

      await ensureRealDirectory(assetRoot);

      const inventory = captured.captured.inventory;
      const managedAssets =
        captured.kind === "static"
          ? captured.captured.inventory.hosting.managedFiles
          : captured.captured.inventory.hosting.assets;

      for (const asset of managedAssets)
        await writeArtifact(
          assetRoot,
          asset.path.slice("/assets/".length),
          inventory.files.get(asset.path)!,
        );

      if ("publicFiles" in inventory) {
        await ensureRealDirectory(publicRoot);

        for (const file of inventory.hosting.publicFiles)
          await writeArtifact(
            publicRoot,
            file.relativePath,
            inventory.publicFiles.get(file.urlPath)!,
          );
      }

      if ("serverFiles" in inventory) {
        await ensureRealDirectory(serverRoot);

        const storageAvailable = !inventory.hosting.serverArtifacts.some(
          ({ path }) => path.split("/", 1)[0]?.toLowerCase() === compressedEvidenceName,
        );

        for (const artifact of inventory.hosting.serverArtifacts) {
          const blob = inventory.serverFiles.get(artifact.path)!;

          if (
            storageAvailable &&
            artifact.path === "closure-evidence.json" &&
            blob.size <= maxEvidenceBytes
          ) {
            const compressed = await compressEvidence(new Uint8Array(await blob.arrayBuffer()), {
              params: {
                [constants.BROTLI_PARAM_QUALITY]: 4,
                [constants.BROTLI_PARAM_LGWIN]: 24,
              },
            });

            if (compressed.byteLength < blob.size) {
              await writeArtifact(serverRoot, compressedEvidenceName, new Blob([compressed]));
              continue;
            }
          }

          await writeArtifact(serverRoot, artifact.path, blob);
        }
      }

      if (browserFiles) {
        await ensureRealDirectory(staticRoot);

        for (const [path, blob] of browserFiles) await writeArtifact(staticRoot, path, blob);
      }

      if (captured.kind === "static") {
        await ensureRealDirectory(staticRoot);

        for (const [path, blob] of captured.captured.inventory.staticFiles)
          await writeArtifact(staticRoot, path, blob);
      }

      if (captured.kind === "targeted" && deployment && writeCloudflarePackage)
        await writeCloudflarePackage(
          {
            ...captured.captured,
            version: 4,
            deployment,
          },
          capture,
        );

      reportServerBuild?.("artifacts-returned");

      let completed:
        | PersistedTargetedBuildV3
        | (PersistedTargetedDeploymentV4 & { readonly deploymentOrigin: DeploymentOriginV1 });

      if (captured.kind === "static") {
        const staticCapture = captured.captured;

        completed = {
          version: 3 as const,
          buildKind: "production-static-v1" as const,
          control: staticCapture.control,
          assetDirectory: ".captures/" + captureId + "/assets",
          publicDirectory: ".captures/" + captureId + "/public",
          serverDirectory: ".captures/" + captureId + "/server",
          staticDirectory: ".captures/" + captureId + "/static",
        };
      } else {
        if (!deployment || !deploymentOrigin)
          throw new TypeError("Targeted deployment and origin were not resolved");

        const ordinary = captured.captured;
        const resolvedDeployment = deployment;

        if (isTargetedBrowserV1Capture(ordinary)) {
          completed = {
            version: 4 as const,
            control: ordinary.control,
            deployment: resolvedDeployment,
            deploymentOrigin,
            assetDirectory: ".captures/" + captureId + "/assets",
          };
        } else if (isTargetedBrowserV2Capture(ordinary)) {
          completed = {
            version: 4 as const,
            control: ordinary.control,
            deployment: resolvedDeployment,
            deploymentOrigin,
            assetDirectory: ".captures/" + captureId + "/assets",
            publicDirectory: ".captures/" + captureId + "/public",
          };
        } else if (isTargetedServerV3Capture(ordinary)) {
          if (resolvedDeployment.version !== 1)
            throw new TypeError("Application origin requires a browser deployment");

          completed = {
            version: 4 as const,
            control: ordinary.control,
            deployment: resolvedDeployment,
            deploymentOrigin,
            assetDirectory: ".captures/" + captureId + "/assets",
            publicDirectory: ".captures/" + captureId + "/public",
            serverDirectory: ".captures/" + captureId + "/server",
          };
        } else {
          throw new TypeError("Validated targeted capture has no supported persisted branch");
        }
      }

      const completedBytes = new TextEncoder().encode(JSON.stringify(completed, null, 2) + "\n");

      temporaryHandle = await open(temporary, "wx");
      temporaryCreated = true;

      await temporaryHandle.writeFile(completedBytes);

      await temporaryHandle.close();
      temporaryHandle = undefined;

      reportServerBuild?.("replace-entered");
      await publication.replace(temporary);
      temporaryCreated = false;
      reportServerBuild?.("replace-returned");
    } catch (cause) {
      const failures = [cause];

      if (temporaryHandle) {
        try {
          await temporaryHandle.close();
        } catch (cleanup) {
          failures.push(cleanup);
        }
      }

      if (temporaryCreated) {
        try {
          await rm(temporary, { force: true });
        } catch (cleanup) {
          failures.push(cleanup);
        }
      }

      if (captureCreated) {
        try {
          await rm(capture, { recursive: true, force: true });
        } catch (cleanup) {
          failures.push(cleanup);
        }
      }

      if (failures.length > 1)
        throw new AggregateError(failures, "Targeted publication and owned staging cleanup failed");

      throw cause;
    }

    return output;
  });
}

/**
 * Read retained managed inventories only from real, canonical publication receipts.
 * @param buildDirectory - Completed build root with same-capture receipt files.
 * @returns Validated managed-only captures; an unreceipted staging directory is ignored.
 * @throws TypeError through rejection for linked, malformed or corrupt retained records/bytes.
 * This reader does not consult application sources or retire captures.
 * @internal
 */
export async function readRetainedManagedHistory(
  buildDirectory: string,
): Promise<RetainedManagedBuild[]> {
  const output = resolve(buildDirectory);

  if (!(await existingRealDirectory(dirname(output))) || !(await existingRealDirectory(output)))
    return [];

  const captures = join(output, ".captures");

  if (!(await existingRealDirectory(captures))) return [];

  const directories = await readdir(captures, { withFileTypes: true });
  const history: RetainedManagedBuild[] = [];

  for (const directory of directories.sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  )) {
    if (!captureIdPattern.test(directory.name)) continue;

    if (!directory.isDirectory() || directory.isSymbolicLink())
      throw new TypeError("A retained capture must be a real directory");

    const receipt = join(captures, directory.name, "hesperia-build.json");

    if ((await readOptionalRecordSource(receipt)) === undefined) continue;

    history.push(await readRetainedManagedCapture(output, directory.name));
  }

  return history;
}

async function observePublishedRecord(output: string): Promise<ObservedPublication | undefined> {
  if (!(await existingRealDirectory(dirname(output))) || !(await existingRealDirectory(output)))
    return undefined;

  const recordPath = join(output, "hesperia-build.json");

  for (let attempt = 0; attempt < 3; attempt++) {
    const source = await readOptionalRecordSource(recordPath);

    if (source === undefined) return undefined;

    const record: unknown = JSON.parse(source);

    if (record === null || typeof record !== "object" || Array.isArray(record))
      throw new TypeError("The previous completed build record must be an object");

    const recordVersion = Reflect.getOwnPropertyDescriptor(record, "version")?.value;
    const targeted = recordVersion === 3 || recordVersion === 4;
    const hosting = Reflect.getOwnPropertyDescriptor(record, "hosting")?.value;
    const development =
      hosting !== null &&
      typeof hosting === "object" &&
      Reflect.getOwnPropertyDescriptor(hosting, "mode")?.value === "development";
    let managed: RetainedManagedBuild | undefined;
    let deployment: ResolvedDeployment | undefined;
    let deploymentOrigin: DeploymentOriginV1 | undefined;
    let assetDirectory: string;

    if (targeted) {
      if (
        recordVersion === 3 &&
        Reflect.getOwnPropertyDescriptor(record, "buildKind")?.value === "production-static-v1"
      ) {
        const captured = await readCompletedBuildDirectory(output);

        if (!("control" in captured) || captured.control.kind !== "static")
          throw new TypeError(
            "The current production-static-v1 record did not read back as static",
          );

        const staticAssetDirectory = Reflect.getOwnPropertyDescriptor(
          record,
          "assetDirectory",
        )?.value;

        if (typeof staticAssetDirectory !== "string")
          throw new TypeError("The static asset directory must be a string");

        assetDirectory = staticAssetDirectory;
      } else {
        managed = await readManagedBuildRecord(output, source);
        assetDirectory = `.captures/${managed.captureId}/assets`;

        deployment = managed.deployment;
        deploymentOrigin = managed.deploymentOrigin;
      }
    } else if (development) {
      await readDevelopmentBuildRecord(output, source);

      const directory =
        Reflect.getOwnPropertyDescriptor(record, "assetDirectory")?.value ?? "assets";

      if (typeof directory !== "string")
        throw new TypeError("The previous development asset directory must be a string");

      assetDirectory = directory;
    } else {
      await readCompletedBuildDirectory(output);

      throw new TypeError(
        "The legacy production record cannot be retained by this publication format; replacement was refused",
      );
    }

    if ((await readOptionalRecordSource(recordPath)) === source)
      return {
        source,
        assetDirectory,
        ...(deployment ? { deployment } : {}),
        ...(deploymentOrigin ? { deploymentOrigin } : {}),
        ...(managed ? { managed } : {}),
      };
  }

  throw new TypeError("The published build changed while capturing its managed history");
}

async function archivePublishedRecord(
  output: string,
  captureId: string,
  source: string,
): Promise<void> {
  const directory = containedDestination(join(output, ".captures"), captureId);

  if (!(await existingRealDirectory(directory)))
    throw new TypeError("The previously published capture is missing before archival");

  const destination = join(directory, "hesperia-build.json");
  const archived = await readOptionalRecordSource(destination);

  if (archived !== undefined) {
    if (archived !== source)
      throw new TypeError("The retained publication receipt disagrees with its original record");

    return;
  }

  const temporary = containedDestination(directory, `.hesperia-build.${randomUUID()}.tmp`);
  let handle: FileHandle | undefined;
  let created = false;

  try {
    handle = await open(temporary, "wx");
    created = true;

    await handle.writeFile(source);

    await handle.close();
    handle = undefined;

    await rename(temporary, destination);
    created = false;
  } catch (cause) {
    const failures = [cause];

    if (handle) {
      try {
        await handle.close();
      } catch (cleanup) {
        failures.push(cleanup);
      }
    }

    if (created) {
      try {
        await rm(temporary, { force: true });
      } catch (cleanup) {
        failures.push(cleanup);
      }
    }

    if (failures.length > 1)
      throw new AggregateError(failures, "Publication receipt archival and owned cleanup failed");

    throw cause;
  }
}

async function readOptionalRecordSource(path: string): Promise<string | undefined> {
  try {
    const stats = await lstat(path);

    if (!stats.isFile() || stats.isSymbolicLink())
      throw new TypeError("The published or retained build record must be a regular file");

    return await readFile(path, "utf8");
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined;

    throw cause;
  }
}

async function existingRealDirectory(path: string): Promise<boolean> {
  try {
    const stats = await lstat(path);

    if (!stats.isDirectory() || stats.isSymbolicLink())
      throw new TypeError(`Captured output must be a real directory: ${path}`);

    return true;
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return false;

    throw cause;
  }
}

/**
 * Resolve the fixed variant-to-physical layout for already admitted static instances.
 *
 * This checks exact application-relative URL collisions against authored public files and file/directory
 * collisions inside the generated static directory. Public files live in a sibling directory, so their
 * storage paths are not compared with generated output paths. Managed application URLs must be checked
 * by the caller using the actual resolved hosting binding.
 *
 * @param instances Canonical instances produced by the shared static instance resolver.
 * @param publicFiles Captured authored public-file inventory with resolved application-relative URLs.
 * @returns A map from canonical variant identity to its generated static-relative path.
 * @throws {TypeError} If route identities, canonical paths, output identities or exact public URLs collide.
 * @internal
 */
export function createStaticOutputLayout(
  instances: readonly ResolvedStaticInstanceV1[],
  publicFiles: readonly HostingPublicFileRecord[],
): ReadonlyMap<string, string> {
  if (!Array.isArray(instances) || !Array.isArray(publicFiles))
    throw new TypeError("Static layout inputs must be arrays");

  const publicByURL = new Map<string, HostingPublicFileRecord>();

  for (const file of publicFiles) {
    if (!file || typeof file.urlPath !== "string" || !file.urlPath.startsWith("/"))
      throw new TypeError("Static layout public file URL must be an absolute application path");

    if (publicByURL.has(file.urlPath))
      throw new TypeError("Static layout repeats public URL " + file.urlPath);

    publicByURL.set(file.urlPath, file);
  }

  const variantToPhysical = new Map<string, string>();
  const physicalOwners = new Map<string, string>();

  for (const instance of instances) {
    if (
      !instance ||
      instance.version !== 1 ||
      !instance.variant ||
      instance.variant.pageId !== instance.variant.routeId ||
      instance.routeNodeId !== instance.variant.routeId ||
      instance.variant.renderTarget?.producer !== "ssg"
    )
      throw new TypeError("Static layout instance has an invalid route identity or render target");

    const logicalPath = instance.destinationPath;
    const variantId = instance.variant.variantId;

    if (
      typeof logicalPath !== "string" ||
      !logicalPath.startsWith("/") ||
      logicalPath.includes(String.fromCharCode(92)) ||
      logicalPath.includes("?") ||
      logicalPath.includes("#") ||
      typeof variantId !== "string" ||
      !/^[0-9a-f]{64}$/u.test(variantId)
    )
      throw new TypeError("Static layout instance has an invalid logical path or variant identity");

    const parsed = new URL(logicalPath, "https://hesperia.invalid");

    if (
      parsed.origin !== "https://hesperia.invalid" ||
      parsed.pathname !== logicalPath ||
      parsed.search.length !== 0 ||
      parsed.hash.length !== 0
    )
      throw new TypeError("Static layout logical path must already be canonical");

    if (publicByURL.has(logicalPath))
      throw new TypeError("Static page conflicts with authored public URL " + logicalPath);

    const physicalPath = "pages/" + variantId + ".html";
    const previousOwner = physicalOwners.get(physicalPath);

    if (previousOwner)
      throw new TypeError(
        "Static instances " +
          previousOwner +
          " and " +
          instance.variant.routeId +
          " share output " +
          physicalPath,
      );

    physicalOwners.set(physicalPath, instance.variant.routeId);
    variantToPhysical.set(variantId, physicalPath);
  }

  const physicalPaths = new Set(physicalOwners.keys());

  for (const physicalPath of physicalPaths) {
    const segments = physicalPath.split("/");

    for (let end = 1; end < segments.length; end++) {
      const ancestor = segments.slice(0, end).join("/");

      if (physicalPaths.has(ancestor))
        throw new TypeError("Static output has a file/directory collision at " + ancestor);
    }
  }

  return variantToPhysical;
}

function includeRetainedStaticFiles(
  files: Map<string, Blob>,
  current: ReadonlyMap<string, Blob>,
  history: readonly RetainedManagedBuild[],
): void {
  const retained = new Map<string, { readonly sha256: string; readonly contentType: string }>();

  for (const build of history) {
    for (const asset of build.inventory.hosting.assets) {
      if (
        asset.path === BROWSER_STATIC_ROUTING_ASSET ||
        asset.path === BROWSER_MODULE_PRELOADS_ASSET ||
        current.has(asset.path)
      )
        continue;

      const previous = retained.get(asset.path);

      if (
        previous &&
        (previous.sha256 !== asset.sha256 || previous.contentType !== asset.contentType)
      )
        throw new TypeError(
          `Retained generated URL has conflicting bytes or media type: ${asset.path}`,
        );

      retained.set(asset.path, asset);
      files.set(staticManagedPath(asset.path), build.inventory.files.get(asset.path)!);
    }
  }

  assertStaticDestinations(files);
}

function staticManagedPath(path: string): string {
  return `_hesperia/assets/${path.slice("/assets/".length).split("/").map(decodeURIComponent).join("/")}`;
}

export function assertRetainedBrowserAssetDestination(
  routing: BrowserStaticRoutingV1 | undefined,
  mount: ApplicationHost["mount"],
  destination: { readonly pathname: string; readonly origin: string | undefined },
  applicationOrigin: string | undefined,
): void {
  if (
    destination.origin !== undefined &&
    applicationOrigin !== undefined &&
    destination.origin !== applicationOrigin
  )
    return;

  const url = new URL(destination.origin ?? applicationOrigin ?? "https://hesperia.invalid");

  url.pathname = destination.pathname;

  if (routing) {
    const location = classifyBrowserStaticPath(routing, url, mount.pathname);

    if (location.kind !== "page" && location.kind !== "public") return;
  } else {
    const { pathname } = url;
    const inMount =
      mount.pathname === "/" ||
      pathname === mount.pathname ||
      pathname.startsWith(mount.pathname + "/");
    const managed = pathname === mount.assetPath || pathname.startsWith(mount.assetPath + "/");

    if (!inMount || managed) return;
  }

  throw new TypeError(`Retained generated asset collides with application path: ${url.pathname}`);
}

export function assertRetainedBrowserAssetsFit(
  mount: ApplicationHost["mount"],
  routing: BrowserStaticRoutingV1 | undefined,
  applicationOrigin: string | undefined,
  history: readonly RetainedManagedBuild[],
): void {
  for (const capture of history) {
    const previous = capture.deployment ?? resolveCapturedDeployment(capture.inventory);
    const root = previous.generatedAssets.root;
    const absolute = root.kind === "url" ? new URL(root.href) : undefined;
    const directory = root.kind === "path" ? root.pathname : absolute!.pathname;
    const origin =
      absolute?.origin ?? (previous.version === 2 ? previous.applicationOrigin : undefined);

    for (const asset of capture.inventory.hosting.assets) {
      if (
        asset.path === BROWSER_STATIC_ROUTING_ASSET ||
        asset.path === BROWSER_MODULE_PRELOADS_ASSET
      )
        continue;

      assertRetainedBrowserAssetDestination(
        routing,
        mount,
        { pathname: directory + asset.path.slice(1), origin },
        applicationOrigin,
      );
    }
  }
}

async function browserStaticFiles(
  inventory: CapturedBuild,
  deployment: ResolvedDeployment,
  history: readonly RetainedManagedBuild[],
): Promise<Map<string, Blob>> {
  const routing = await readBrowserStaticRouting(inventory);
  const host = await createHostForDeployment(inventory, deployment, routing);
  const applicationOrigin = deployment.version === 2 ? deployment.applicationOrigin : undefined;

  assertRetainedBrowserAssetsFit(host.mount, routing, applicationOrigin, history);

  if (
    host.mount.pathname !== deployment.mountPathname ||
    host.generatedAssets !== deployment.generatedAssets
  )
    throw new TypeError(
      "Static artifacts and the persisted deployment must use one resolved binding",
    );

  const artifacts = createBrowserArtifacts(
    host.mount.pathname,
    inventory.hosting.startupAsset,
    host.generatedAssets,
    undefined,
    undefined,
    await readBrowserModulePreloads(
      inventory.files.get(BROWSER_MODULE_PRELOADS_ASSET),
      inventory.hosting.startupAsset,
      inventory.files,
    ),
  );
  const files = new Map<string, Blob>([
    ["index.html", artifacts.document],
    ["_hesperia/startup.js", artifacts.startupWrapper],
  ]);

  for (const asset of inventory.hosting.assets) {
    files.set(staticManagedPath(asset.path), inventory.files.get(asset.path)!);
  }

  if ("publicFiles" in inventory) {
    for (const file of inventory.hosting.publicFiles) {
      if (files.has(file.relativePath))
        throw new TypeError(`Static export has a file destination collision: ${file.relativePath}`);

      files.set(file.relativePath, inventory.publicFiles.get(file.urlPath)!);
    }
  }

  assertStaticDestinations(files);

  return files;
}

function assertStaticDestinations(files: ReadonlyMap<string, Blob>): void {
  for (const path of files.keys()) {
    const segments = path.split("/");

    for (let end = 1; end < segments.length; end++) {
      const ancestor = segments.slice(0, end).join("/");

      if (files.has(ancestor))
        throw new TypeError(
          `Static export has a file/directory destination collision: ${ancestor}`,
        );
    }
  }
}

function preparedFields(value: unknown): ReadonlyMap<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Prepared build must be an object with own data fields");

  const allowed = new Set([
    "buildKind",
    "control",
    "hosting",
    "files",
    "publicFiles",
    "serverFiles",
    "staticFiles",
    "sources",
    "diagnostics",
    "styles",
    "watch",
    "styleRevision",
    "developmentDependencies",
  ]);
  const fields = new Map<string, unknown>();

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !allowed.has(key))
      throw new TypeError(`Prepared build has an unknown field: ${String(key)}`);

    const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

    if (!descriptor || !("value" in descriptor))
      throw new TypeError(`Prepared build ${key} must be an own data field`);

    fields.set(key, descriptor.value);
  }

  return fields;
}

function snapshotPreparedMap(value: unknown, label: string): ReadonlyMap<string, Blob> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof (value as ReadonlyMap<unknown, unknown>).entries !== "function" ||
    typeof (value as ReadonlyMap<unknown, unknown>).get !== "function"
  )
    throw new TypeError(`Prepared ${label} must be a ReadonlyMap`);

  const result = new Map<string, Blob>();

  for (const entry of (value as ReadonlyMap<unknown, unknown>).entries()) {
    const [path, blob] = entry;

    if (typeof path !== "string" || !(blob instanceof Blob))
      throw new TypeError(`Prepared ${label} must map string paths to Blobs`);

    if (result.has(path)) throw new TypeError(`Prepared ${label} repeats artifact ${path}`);

    result.set(path, blob);
  }

  return result;
}

function assertCheckedDiagnostics(value: unknown): void {
  if (!Array.isArray(value)) throw new TypeError("Prepared build diagnostics must be an array");

  for (const diagnostic of value) {
    if (diagnostic === null || typeof diagnostic !== "object")
      throw new TypeError("Prepared build has an invalid checking diagnostic");

    const severity = Reflect.getOwnPropertyDescriptor(diagnostic, "severity");

    if (
      !severity ||
      !("value" in severity) ||
      (severity.value !== "error" && severity.value !== "warning" && severity.value !== "info")
    )
      throw new TypeError("Checking diagnostic severity must be an own valid data field");

    if (severity.value === "error")
      throw new TypeError("Cannot publish a build with checking errors");
  }
}

function containedDestination(root: string, path: string): string {
  const destination = resolve(root, ...path.split("/"));
  const fromRoot = relative(root, destination);

  if (!fromRoot || isAbsolute(fromRoot) || fromRoot === ".." || fromRoot.startsWith(`..${sep}`))
    throw new TypeError("Captured artifact destination must remain within its owned directory");

  return destination;
}

async function ensureRealDirectory(path: string): Promise<void> {
  try {
    await mkdir(path);
  } catch (cause) {
    if (!(cause instanceof Error) || !("code" in cause) || cause.code !== "EEXIST") throw cause;
  }

  const stats = await lstat(path);

  if (!stats.isDirectory() || stats.isSymbolicLink())
    throw new TypeError(`Captured output must be a real directory: ${path}`);
}

async function assertRecordDestination(path: string): Promise<void> {
  try {
    const stats = await lstat(path);

    if (!stats.isFile() || stats.isSymbolicLink())
      throw new TypeError("The published build record must be a regular file");
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return;

    throw cause;
  }
}

async function* artifactChunks(blob: Blob) {
  const chunkSize = 1024 * 1024;

  for (let offset = 0; offset < blob.size; offset += chunkSize)
    yield new Uint8Array(await blob.slice(offset, offset + chunkSize).arrayBuffer());
}

async function writeArtifact(root: string, path: string, blob: Blob): Promise<void> {
  const destination = containedDestination(root, path);
  const directories = relative(root, dirname(destination)).split(sep).filter(Boolean);
  let parent = root;

  for (const directory of directories) {
    parent = join(parent, directory);

    await ensureRealDirectory(parent);
  }

  await writeFile(destination, artifactChunks(blob), { flag: "wx" });

  const stats = await lstat(destination);

  if (!stats.isFile() || stats.isSymbolicLink() || stats.size !== blob.size)
    throw new TypeError(`Captured output must be the complete regular file: ${destination}`);
}
